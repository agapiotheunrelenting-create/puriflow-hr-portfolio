// The printed wording of the HR forms (warnings, hearings, grievances, terminations, reviews, D&R): their labels, fixed
// notices and signing lines, in versions like the Word templates. A change is made in a draft, previewed and compared,
// then finalised; documents finalised after that print the new wording, and each one remembers the version it used.
import type { Request } from "express";
import { HR_FORMS, hrForm, type FormDef } from "../../../shared/hrforms.js";
import { db, q, tx } from "../db.js";
import { HttpError } from "../http.js";
import { audit } from "../audit.js";
import type { Runner } from "../team/letters.js";

export type WordingItem = { key: string; group: "Labels" | "Fixed wording" | "Signing lines"; what: string; default: string; long: boolean };

// the owner's Duties and Responsibilities (Retail Administrator, Oct 2026)
export const DR_DEFAULTS = {
  "para.intro":
    "This Duties and Responsibilities document sets out the principal functions, responsibilities and performance obligations associated with the employee’s appointed position within Demo Water Company (Pty) Ltd trading as Puriflow. The employee is expected to perform these duties diligently, professionally and in accordance with the Company’s policies, procedures, operational requirements and reasonable instructions issued by management.",
  "heading.details": "Employee details",
  "label.name": "Name and surname",
  "label.position": "Position",
  "label.natureOfEmployment": "Nature of employment",
  "label.reportsTo": "Reports to",
  "heading.duties": "Key duties and responsibilities",
  "para.listIntro":
    "The employee is responsible for the following principal duties. The list should be read together with the employee’s Contract of Employment, applicable Company policies and any lawful and reasonable instructions relevant to the position.",
  "heading.signatures": "Acknowledgement and signatures",
  "para.ack":
    "By signing below, the employee acknowledges that the duties and responsibilities set out in this document have been explained and understood. These responsibilities form part of the employee’s role and are to be performed in accordance with the Company’s policies, procedures, standards and reasonable operational instructions.",
} as const;

/** What can be reworded on a form, with the built-in wording. */
export function wordingItems(def: FormDef): WordingItem[] {
  const out: WordingItem[] = [];
  if (def.kind === "duties_responsibilities") {
    for (const [key, text] of Object.entries(DR_DEFAULTS)) {
      const long = key.startsWith("para.");
      out.push({ key, group: long ? "Fixed wording" : "Labels", what: long ? (key === "para.intro" ? "Opening paragraph" : key === "para.listIntro" ? "Before the duties" : "Acknowledgement") : text, default: text, long });
    }
  } else {
    for (const f of def.fields) {
      // not printed: who signs is in the signatures, and the witness is named there too
      if (f.type === "signatory" || f.type === "duties" || f.key === "witnessName") continue;
      out.push({ key: `label.${f.key}`, group: "Labels", what: f.label, default: f.label, long: false });
      if (f.type === "notice") out.push({ key: `notice.${f.key}`, group: "Fixed wording", what: f.label, default: f.text, long: true });
    }
  }
  out.push({ key: "role.employer", group: "Signing lines", what: "For Puriflow", default: def.employerRole, long: false });
  if (def.employeeRole) out.push({ key: "role.employee", group: "Signing lines", what: "Employee", default: def.employeeRole, long: false });
  return out;
}

export const defaultWording = (def: FormDef) => Object.fromEntries(wordingItems(def).map((i) => [i.key, i.default]));

function formOr404(kind: string) {
  const def = hrForm(kind);
  if (!def) throw new HttpError(404, "That form isn't there.");
  return def;
}

type Row = { id: number; kind: string; version: number; status: string; wording: Record<string, string>; note: string | null; created_at: Date; updated_at: Date; finalised_at: Date | null };

// the final wording of each form, read once and kept until it changes (a minute at most)
const cache = new Map<string, { at: number; version: number | null; wording: Record<string, string> }>();

/** The wording a form prints: of a given version, else the final one, else the built-in wording. */
export async function wordingFor(kind: string, version?: number | null, runner: Runner = db()): Promise<{ version: number | null; wording: Record<string, string> }> {
  const def = hrForm(kind);
  if (!def) return { version: null, wording: {} };
  const base = defaultWording(def);
  if (version) {
    const r = await runner.query<Row>("select * from form_wording_versions where kind = $1 and version = $2", [kind, version]);
    return { version, wording: { ...base, ...(r.rows[0]?.wording ?? {}) } };
  }
  const hit = cache.get(kind);
  if (hit && Date.now() - hit.at < 60_000) return { version: hit.version, wording: hit.wording };
  const r = await runner.query<Row>("select * from form_wording_versions where kind = $1 and status = 'final'", [kind]);
  const out = { version: r.rows[0]?.version ?? null, wording: { ...base, ...(r.rows[0]?.wording ?? {}) } };
  cache.set(kind, { at: Date.now(), ...out });
  return out;
}

/** Labels for the form editor: only those that differ from the built-in ones. */
export async function changedLabels(kind: string) {
  const def = hrForm(kind);
  if (!def) return {};
  const { wording } = await wordingFor(kind);
  const base = defaultWording(def);
  return Object.fromEntries(Object.entries(wording).filter(([k, v]) => base[k] !== undefined && base[k] !== v));
}

const SUMMARY = `v.version, v.status, v.note, v.created_at, v.updated_at, v.finalised_at, cu.name as created_by, uu.name as updated_by, fu.name as finalised_by`;
const JOINS = `left join users cu on cu.id = v.created_by left join users uu on uu.id = v.updated_by left join users fu on fu.id = v.finalised_by`;

/** Every form with its final and draft wording versions. */
export async function listWording() {
  const rows = (await q<{ kind: string; version: number; status: string; finalised_at: Date | null; updated_at: Date }>("select kind, version, status, finalised_at, updated_at from form_wording_versions where status in ('final','draft')")).rows;
  return HR_FORMS.map((f) => ({
    kind: f.kind,
    label: f.label,
    group: f.group,
    final: rows.find((r) => r.kind === f.kind && r.status === "final") ?? null,
    draft: rows.find((r) => r.kind === f.kind && r.status === "draft") ?? null,
  }));
}

/** One form's wording: the items, the versions, and the text of the version shown (the draft if there is one). */
export async function wordingDetail(kind: string, version?: number | null) {
  const def = formOr404(kind);
  const versions = (await q(`select ${SUMMARY} from form_wording_versions v ${JOINS} where v.kind = $1 order by v.version desc`, [kind])).rows;
  const draft = (await q<Row>("select * from form_wording_versions where kind = $1 and status = 'draft'", [kind])).rows[0];
  const shown = version ? (await q<Row>("select * from form_wording_versions where kind = $1 and version = $2", [kind, version])).rows[0] : draft;
  if (version && !shown) throw new HttpError(404, "That version isn't there.");
  const current = shown ? { ...defaultWording(def), ...shown.wording } : (await wordingFor(kind)).wording;
  return {
    kind,
    label: def.label,
    items: wordingItems(def).map((i) => ({ ...i, text: current[i.key] ?? i.default })),
    versions,
    shown: shown ? { version: shown.version, status: shown.status } : null,
  };
}

export async function startWordingDraft(req: Request, kind: string) {
  formOr404(kind);
  const out = await tx(async (c) => {
    const open = (await c.query<Row>("select * from form_wording_versions where kind = $1 and status = 'draft'", [kind])).rows[0];
    if (open) return { version: open.version, existed: true };
    await c.query("select pg_advisory_xact_lock(hashtext('form_wording:' || $1))", [kind]);
    const { wording } = await wordingFor(kind, null, c);
    const next = (await c.query<{ v: number | null }>("select max(version)::int + 1 as v from form_wording_versions where kind = $1", [kind])).rows[0]!.v ?? 1;
    await c.query("insert into form_wording_versions (kind, version, status, wording, created_by, updated_by) values ($1, $2, 'draft', $3, $4, $4)", [kind, next, JSON.stringify(wording), req.user!.id]);
    return { version: next, existed: false };
  });
  if (!out.existed) await audit(req, "form_wording.draft_started", "form_wording", kind, { version: out.version });
  return out;
}

export async function saveWordingDraft(req: Request, kind: string, items: Record<string, string>, base?: string | null) {
  const def = formOr404(kind);
  const allowed = new Map(wordingItems(def).map((i) => [i.key, i]));
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(items)) {
    const item = allowed.get(k);
    if (!item) continue;
    const t = v.replace(/\r\n?/g, "\n").trim();
    if (!t) throw new HttpError(400, `${item.what}: this can't be blank.`);
    if (t.length > (item.long ? 4000 : 200)) throw new HttpError(400, `${item.what}: keep it under ${item.long ? 4000 : 200} characters.`);
    clean[k] = t;
  }
  return tx(async (c) => {
    const d = (await c.query<Row>("select * from form_wording_versions where kind = $1 and status = 'draft' for update", [kind])).rows[0];
    if (!d) throw new HttpError(404, "There's no draft of this wording. Choose Edit to start one.");
    if (base && new Date(base).getTime() !== new Date(d.updated_at).getTime()) throw new HttpError(409, "Someone else changed this draft after you opened it. Reload it to see their changes.");
    const r = await c.query<{ updated_at: Date }>("update form_wording_versions set wording = $2, updated_by = $3, updated_at = now() where id = $1 returning updated_at", [
      d.id,
      JSON.stringify({ ...defaultWording(def), ...d.wording, ...clean }),
      req.user!.id,
    ]);
    return { updatedAt: r.rows[0]!.updated_at };
  });
}

export async function finaliseWording(req: Request, kind: string, note?: string | null) {
  formOr404(kind);
  const out = await tx(async (c) => {
    const d = (await c.query<Row>("select * from form_wording_versions where kind = $1 and status = 'draft' for update", [kind])).rows[0];
    if (!d) throw new HttpError(404, "There's no draft of this wording.");
    const prev = (await c.query<Row>("select * from form_wording_versions where kind = $1 and status = 'final' for update", [kind])).rows[0];
    if (prev) await c.query("update form_wording_versions set status = 'superseded' where id = $1", [prev.id]);
    await c.query("update form_wording_versions set status = 'final', note = coalesce($2, note), finalised_by = $3, finalised_at = now(), updated_at = now() where id = $1", [d.id, note?.trim() || null, req.user!.id]);
    return { version: d.version, replaced: prev?.version ?? null };
  });
  cache.delete(kind);
  await audit(req, "form_wording.finalised", "form_wording", kind, out);
  return out;
}

export async function discardWordingDraft(req: Request, kind: string) {
  const r = await q<{ version: number }>("delete from form_wording_versions where kind = $1 and status = 'draft' returning version", [kind]);
  if (!r.rows[0]) throw new HttpError(404, "There's no draft of this wording.");
  await audit(req, "form_wording.draft_discarded", "form_wording", kind, { version: r.rows[0].version });
}

/** The wording of a draft (for its preview). */
export async function draftWording(kind: string) {
  const def = formOr404(kind);
  const d = (await q<Row>("select * from form_wording_versions where kind = $1 and status = 'draft'", [kind])).rows[0];
  if (!d) throw new HttpError(404, "There's no draft of this wording.");
  return { version: d.version, wording: { ...defaultWording(def), ...d.wording } };
}
