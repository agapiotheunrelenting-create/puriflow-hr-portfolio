// Word templates (contracts and letters) in versions. A change is made in a draft (typed in the app, paragraph by
// paragraph, or a new Word file), compared with the final version and previewed with a real employee's details, then
// finalised. Documents are only ever made from the final version (doc_templates holds it); what was made before keeps
// the wording it was made with.
import type { Request } from "express";
import { placeholderLabel, templateKind } from "../../../shared/team.js";
import { db, one, q, tx } from "../db.js";
import { HttpError } from "../http.js";
import { audit } from "../audit.js";
import { placeholdersOf, renderTemplate, type Runner } from "../team/letters.js";
import { fillSignature, SIGNATURE_MARK } from "./wordtemplates.js";
import { wordToPdf } from "./wordpdf.js";
import { insertParagraphAfter, removeParagraph, setParagraphText, templateParagraphs } from "./templateedit.js";

export type TemplateVersionRow = {
  id: number;
  template_key: string;
  version: number;
  status: "draft" | "final" | "superseded";
  title: string;
  description: string | null;
  data: Buffer;
  placeholders: string[];
  note: string | null;
  created_by: number | null;
  created_at: Date;
  updated_by: number | null;
  updated_at: Date;
  finalised_by: number | null;
  finalised_at: Date | null;
};

const KEY_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
export const templateKeyOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);

/** The fill-ins of a Word file, or a plain refusal when a square bracket isn't closed. */
export function checkedPlaceholders(buf: Buffer) {
  try {
    return placeholdersOf(buf);
  } catch {
    throw new HttpError(400, "A square bracket isn't closed. Each fill-in needs both, like [Employee full name].");
  }
}

const SUMMARY = `v.id, v.template_key, v.version, v.status, v.title, v.description, v.placeholders, v.note, v.created_at, v.updated_at, v.finalised_at,
  cu.name as created_by_name, uu.name as updated_by_name, fu.name as finalised_by_name`;
const JOINS = `left join users cu on cu.id = v.created_by left join users uu on uu.id = v.updated_by left join users fu on fu.id = v.finalised_by`;

type Summary = Omit<TemplateVersionRow, "data" | "created_by" | "updated_by" | "finalised_by"> & { created_by_name: string | null; updated_by_name: string | null; finalised_by_name: string | null };

function present(v: Summary) {
  return {
    version: v.version,
    status: v.status,
    title: v.title,
    description: v.description ?? "",
    placeholders: v.placeholders.length,
    note: v.note,
    createdAt: v.created_at,
    createdBy: v.created_by_name,
    updatedAt: v.updated_at,
    updatedBy: v.updated_by_name,
    finalisedAt: v.finalised_at,
    finalisedBy: v.finalised_by_name,
  };
}

/** Every template with its final and draft versions (one with only a draft is new: nothing is made from it yet). */
export async function listTemplates() {
  const rows = (await q<Summary>(`select ${SUMMARY} from doc_template_versions v ${JOINS} where v.status in ('final', 'draft') order by v.template_key, v.version`)).rows;
  const byKey = new Map<string, { key: string; kind: "contract" | "letter"; title: string; final: ReturnType<typeof present> | null; draft: ReturnType<typeof present> | null }>();
  for (const r of rows) {
    const t = byKey.get(r.template_key) ?? { key: r.template_key, kind: templateKind(r.template_key, r.title), title: r.title, final: null, draft: null };
    if (r.status === "final") {
      t.final = present(r);
      t.title = r.title;
    } else t.draft = present(r);
    if (!t.final) t.title = r.title;
    byKey.set(r.template_key, t);
  }
  return [...byKey.values()].sort((a, b) => (a.kind === b.kind ? a.title.localeCompare(b.title) : a.kind === "contract" ? -1 : 1));
}

export async function loadVersion(key: string, which: number | "draft" | "final", runner: Runner = db(), lock = false) {
  if (!KEY_RE.test(key)) throw new HttpError(404, "Template not found");
  const cond = which === "draft" ? "status = 'draft'" : which === "final" ? "status = 'final'" : "version = $2";
  const r = await runner.query<TemplateVersionRow>(`select * from doc_template_versions where template_key = $1 and ${cond}${lock ? " for update" : ""}`, typeof which === "number" ? [key, which] : [key]);
  return r.rows[0] ?? null;
}

async function versionOr404(key: string, which: number | "draft" | "final", runner: Runner = db(), lock = false) {
  const v = await loadVersion(key, which, runner, lock);
  if (!v) throw new HttpError(404, which === "draft" ? "There's no draft of this template. Choose Edit to start one." : "That version of the template isn't there.");
  return v;
}

/** One template: its versions, and the paragraphs of the version asked for (the draft if there is one, else the final). */
export async function templateDetail(key: string, version?: number | null) {
  const all = (await q<Summary>(`select ${SUMMARY} from doc_template_versions v ${JOINS} where v.template_key = $1 order by v.version desc`, [key])).rows;
  if (!all.length) throw new HttpError(404, "Template not found");
  const shown = version ? await versionOr404(key, version) : ((await loadVersion(key, "draft")) ?? (await versionOr404(key, "final")));
  return {
    key,
    kind: templateKind(key, shown.title),
    versions: all.map(present),
    shown: { ...present(all.find((v) => v.version === shown.version)!), paragraphs: templateParagraphs(shown.data), placeholders: shown.placeholders.map((p) => ({ key: p, label: placeholderLabel(p) })) },
  };
}

/** Start a draft from the final version (or return the one already open). */
export async function startDraft(req: Request, key: string) {
  const out = await tx(async (c) => {
    const open = await loadVersion(key, "draft", c);
    if (open) return { version: open.version, existed: true };
    const fin = await versionOr404(key, "final", c, true);
    const next = (await c.query<{ v: number }>("select max(version)::int + 1 as v from doc_template_versions where template_key = $1", [key])).rows[0]!.v;
    await c.query(
      `insert into doc_template_versions (template_key, version, status, title, description, data, placeholders, created_by, updated_by)
       values ($1, $2, 'draft', $3, $4, $5, $6, $7, $7)`,
      [key, next, fin.title, fin.description, fin.data, JSON.stringify(fin.placeholders), req.user!.id],
    );
    return { version: next, existed: false };
  });
  if (!out.existed) await audit(req, "template.draft_started", "template", key, { version: out.version });
  return out;
}

export type DraftEdit =
  | { op: "set"; index: number; text: string }
  | { op: "insert"; index: number; text: string }
  | { op: "remove"; index: number }
  | { op: "details"; title?: string; description?: string; note?: string };

/** One change to the draft. `base` is when the editor last loaded it: someone else's newer save isn't overwritten. */
export async function editDraft(req: Request, key: string, edit: DraftEdit, base?: string | null) {
  return tx(async (c) => {
    const d = await versionOr404(key, "draft", c, true);
    if (base && new Date(base).getTime() !== new Date(d.updated_at).getTime())
      throw new HttpError(409, "Someone else changed this draft after you opened it. Reload it to see their changes.");
    if (edit.op === "details") {
      const r = await c.query<{ updated_at: Date }>(
        "update doc_template_versions set title = coalesce($2, title), description = coalesce($3, description), note = coalesce($4, note), updated_by = $5, updated_at = now() where id = $1 returning updated_at",
        [d.id, edit.title?.trim() || null, edit.description ?? null, edit.note ?? null, req.user!.id],
      );
      return { updatedAt: r.rows[0]!.updated_at, paragraphs: templateParagraphs(d.data) };
    }
    const data = edit.op === "set" ? setParagraphText(d.data, edit.index, edit.text) : edit.op === "insert" ? insertParagraphAfter(d.data, edit.index, edit.text) : removeParagraph(d.data, edit.index);
    const placeholders = checkedPlaceholders(data);
    const r = await c.query<{ updated_at: Date }>("update doc_template_versions set data = $2, placeholders = $3, updated_by = $4, updated_at = now() where id = $1 returning updated_at", [
      d.id,
      data,
      JSON.stringify(placeholders),
      req.user!.id,
    ]);
    return { updatedAt: r.rows[0]!.updated_at, paragraphs: templateParagraphs(data), placeholders: placeholders.map((p) => ({ key: p, label: placeholderLabel(p) })) };
  });
}

/**
 * A Word file as a draft: of a template that exists (replacing what the draft held) or of a new one. Nothing is made
 * from it until it is finalised.
 */
export async function uploadDraft(req: Request, o: { key?: string | null; title: string; description?: string | null; file: Buffer }) {
  const key = o.key || templateKeyOf(o.title);
  if (!KEY_RE.test(key)) throw new HttpError(400, "Give the template a name with letters or numbers in it.");
  const placeholders = checkedPlaceholders(o.file);
  templateParagraphs(o.file); // a Word file the editor can read
  const out = await tx(async (c) => {
    const open = await loadVersion(key, "draft", c, true);
    if (open) {
      await c.query(
        "update doc_template_versions set data = $2, placeholders = $3, title = $4, description = coalesce($5, description), updated_by = $6, updated_at = now() where id = $1",
        [open.id, o.file, JSON.stringify(placeholders), o.title.trim(), o.description ?? null, req.user!.id],
      );
      return { key, version: open.version, isNew: false };
    }
    const next = (await c.query<{ v: number | null }>("select max(version)::int + 1 as v from doc_template_versions where template_key = $1", [key])).rows[0]!.v ?? 1;
    await c.query(
      `insert into doc_template_versions (template_key, version, status, title, description, data, placeholders, note, created_by, updated_by)
       values ($1, $2, 'draft', $3, $4, $5, $6, 'Uploaded Word file', $7, $7)`,
      [key, next, o.title.trim(), o.description ?? "", o.file, JSON.stringify(placeholders), req.user!.id],
    );
    return { key, version: next, isNew: next === 1 };
  });
  await audit(req, "template.uploaded", "template", key, { version: out.version, draft: true });
  return { ...out, placeholders };
}

/** The draft becomes the final version: every document made from now on uses it. */
export async function finaliseDraft(req: Request, key: string, note?: string | null) {
  const out = await tx(async (c) => {
    const d = await versionOr404(key, "draft", c, true);
    const placeholders = checkedPlaceholders(d.data);
    const prev = await loadVersion(key, "final", c, true);
    if (prev) await c.query("update doc_template_versions set status = 'superseded' where id = $1", [prev.id]);
    await c.query("update doc_template_versions set status = 'final', note = coalesce($2, note), placeholders = $3, finalised_by = $4, finalised_at = now(), updated_at = now() where id = $1", [
      d.id,
      note?.trim() || null,
      JSON.stringify(placeholders),
      req.user!.id,
    ]);
    await c.query(
      `insert into doc_templates (key, title, description, data, placeholders, origin) values ($1, $2, $3, $4, $5, 'edited')
       on conflict (key) do update set title = excluded.title, description = excluded.description, data = excluded.data, placeholders = excluded.placeholders, origin = 'edited', updated_at = now()`,
      [key, d.title, d.description ?? "", d.data, JSON.stringify(placeholders)],
    );
    return { version: d.version, replaced: prev?.version ?? null };
  });
  await audit(req, "template.finalised", "template", key, out);
  return out;
}

export async function discardDraft(req: Request, key: string) {
  const r = await q<{ version: number }>("delete from doc_template_versions where template_key = $1 and status = 'draft' returning version", [key]);
  if (!r.rows[0]) throw new HttpError(404, "There's no draft of this template.");
  await audit(req, "template.draft_discarded", "template", key, { version: r.rows[0].version });
}

/**
 * The template files that come with Puriflow HR, kept up to date: a supplied template nobody has changed takes the new
 * wording as its next version. Templates someone uploaded or edited are left alone.
 */
export async function seedTemplate(runner: Runner, o: { key: string; title: string; description: string; data: Buffer; placeholders: string[] }) {
  const fin = await loadVersion(o.key, "final", runner, true);
  if (fin && fin.data.equals(o.data)) return;
  if (fin) await runner.query("update doc_template_versions set status = 'superseded' where id = $1", [fin.id]);
  const next = (await runner.query<{ v: number | null }>("select max(version)::int + 1 as v from doc_template_versions where template_key = $1", [o.key])).rows[0]!.v ?? 1;
  await runner.query(
    `insert into doc_template_versions (template_key, version, status, title, description, data, placeholders, note, finalised_at)
     values ($1, $2, 'final', $3, $4, $5, $6, $7, now())`,
    [o.key, next, o.title, o.description, o.data, JSON.stringify(o.placeholders), fin ? "Updated with Puriflow HR" : "Supplied with Puriflow HR"],
  );
}

/** A version as a PDF: as the template reads ([fill-ins] shown), or filled with the details given. */
export async function versionPdf(key: string, which: number | "draft" | "final", values: Record<string, string> | null) {
  const v = await versionOr404(key, which);
  const docx = fillSignature(renderTemplate(v.data, { ...(values ?? {}), "Representative signature": SIGNATURE_MARK }), null);
  const pdf = await wordToPdf(docx, { title: v.title, subject: v.title, watermark: v.status === "final" ? (values ? "Preview" : null) : "Draft" });
  return { buffer: pdf, filename: `${v.title} v${v.version}${v.status === "draft" ? " (draft)" : ""}.pdf` };
}

export const loadTemplateVersionData = async (key: string, which: number | "draft" | "final") => (await versionOr404(key, which)).data;

/** The newest version number and its status, for lists. */
export const finalVersionOf = async (key: string) => (await one<{ version: number }>("select version from doc_template_versions where template_key = $1 and status = 'final'", [key]))?.version ?? null;
