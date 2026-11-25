// Versioned HR documents with protection (master spec §5, §8, §9, §41). A document starts as a draft
// that can be changed freely. Finalising checks it, freezes its data and the signatures (copies of
// the pictures as printed), makes the Word and PDF files and files both on the employee. A final
// document is never changed: corrections go through Revise (a reason is required), which makes the
// next version as a draft; when that is finalised the old version becomes "superseded". Nothing is
// deleted: a document can be voided with a reason. Every step is in hr_document_events with the
// field-level changes. The database enforces the same rules (migration 015), so a bug or a hand-
// written query can't change a signed document either.
import crypto from "node:crypto";
import type { Request } from "express";
import type pg from "pg";
import { canonicalJson, diffData, longDate, type DataChange, type DocModel, type HrDocStatus } from "../../../shared/docmodel.js";
import { config } from "../config.js";
import { db, q, tx } from "../db.js";
import { decryptBuffer, encryptBuffer, seal, unseal } from "../crypto.js";
import { HttpError, issueMessage } from "../http.js";
import { can, type Cap } from "../auth.js";
import { audit } from "../audit.js";
import { saveDocument } from "../documents.js";
import type { EmpRow } from "../team/letters.js";
import { docKind, employeeInitials, employeeName, type DocKind, type ResolvedSigner } from "./kinds.js";
import { getSignatory, signaturePngOf } from "./signatories.js";
import { loadLetterhead } from "./letterhead.js";
import { PDF_MIME, renderPdf } from "./pdf.js";
import { forEmployeeSigning } from "./signing.js";
import { DOCX_MIME, renderDocx } from "./docx.js";
import { defaultWording, wordingFor } from "./wording.js";
import { hrForm } from "../../../shared/hrforms.js";

type Runner = Pick<pg.PoolClient, "query">;

export type HrDocRow = {
  id: number;
  family_id: number;
  version: number;
  supersedes_id: number | null;
  kind: string;
  employee_id: number;
  status: HrDocStatus;
  title: string;
  data_enc: string | null;
  signers_enc: string | null;
  content_hash: string | null;
  docx_document_id: number | null;
  pdf_document_id: number | null;
  docx_sha256: string | null;
  pdf_sha256: string | null;
  revision_reason: string | null;
  void_reason: string | null;
  created_by: number | null;
  created_at: Date;
  updated_by: number | null;
  updated_at: Date;
  finalised_by: number | null;
  finalised_at: Date | null;
  superseded_at: Date | null;
  voided_by: number | null;
  voided_at: Date | null;
  /** the form wording version it was finalised with (null: the built-in wording) */
  wording_version: number | null;
};

/** A signer as frozen at finalising (the picture itself is in hr_document_signatures). */
export type FrozenSigner = Omit<ResolvedSigner, "image"> & { position: number; imageSha256: string | null };

export const MASK = "••••••";
const MAX_DATA_BYTES = 400_000;

export const sha256hex = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest("hex");
/** Today in South Africa, as 2026-10-11. */
export const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" });

// ---------------------------------------------------------------- rights and checks

export function kindOf(kind: string): DocKind {
  const def = docKind(kind);
  if (!def) throw new HttpError(400, `Unknown document type "${kind}"`);
  return def;
}

const viewCap = (def: DocKind): Cap => def.caps?.view ?? "team";
const editCap = (def: DocKind): Cap => def.caps?.edit ?? "team.edit";
export const canView = (req: Request, def: DocKind) => can(req.user, viewCap(def));
export const canEdit = (req: Request, def: DocKind) => can(req.user, editCap(def));

export function assertView(req: Request, def: DocKind) {
  if (!canView(req, def)) throw new HttpError(403, "You don't have access to this kind of document");
}
function assertEdit(req: Request, def: DocKind) {
  if (!canEdit(req, def)) throw new HttpError(403, "You can view but not change this kind of document");
}

/** Check form data against the kind's schema (the stricter final schema when finalising). */
export function parseData<T>(def: DocKind<T>, data: unknown, final: boolean): T {
  const schema = final ? (def.finalSchema ?? def.draftSchema) : def.draftSchema;
  const r = schema.safeParse(data ?? {});
  if (!r.success) throw new HttpError(400, issueMessage(r.error.issues[0]));
  if (Buffer.byteLength(JSON.stringify(r.data)) > MAX_DATA_BYTES) throw new HttpError(413, "This document is too long to save. Shorten the longest sections.");
  return r.data;
}

/** Hide restricted top-level fields from someone without the right to see them. */
export function maskData(def: DocKind, data: Record<string, unknown>, req: Request) {
  if (!def.restricted) return data;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    const r = def.restricted(k);
    out[k] = r && !can(req.user, r) && v != null && v !== "" ? MASK : v;
  }
  return out;
}

/** Someone who can't see a restricted field can't change it either: their copy keeps the stored value. */
function keepRestricted(def: DocKind, before: Record<string, unknown>, after: Record<string, unknown>, req: Request) {
  if (!def.restricted) return after;
  const out = { ...after };
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const r = def.restricted(k);
    if (r && !can(req.user, r)) {
      if (k in before) out[k] = before[k];
      else delete out[k];
    }
  }
  return out;
}

function maskChanges(def: DocKind, changes: DataChange[], req: Request) {
  if (!def.restricted) return changes;
  return changes.map((c) => {
    const top = c.field.split(/[.[]/)[0]!;
    const r = def.restricted!(top);
    return r && !can(req.user, r) ? { field: c.field, old: c.old == null ? null : MASK, new: c.new == null ? null : MASK } : c;
  });
}

// ---------------------------------------------------------------- loading

export async function loadEmployee(id: number, runner: Runner = db()) {
  const r = await runner.query<EmpRow>("select * from employees where id = $1", [id]);
  if (!r.rows[0]) throw new HttpError(404, "Employee not found");
  return r.rows[0];
}

export async function loadRow(id: number, runner: Runner = db(), lock = false) {
  const r = await runner.query<HrDocRow>(`select * from hr_documents where id = $1${lock ? " for update" : ""}`, [id]);
  if (!r.rows[0]) throw new HttpError(404, "Document not found");
  return r.rows[0];
}

/** One step in a document's history. `dataEnc` is what the form held after it (sealed), for before & after. */
async function event(
  runner: Runner,
  documentId: number,
  userId: number | null,
  action: string,
  from: string | null,
  to: string | null,
  changes?: DataChange[] | null,
  note?: string | null,
  dataEnc?: string | null,
) {
  await runner.query("insert into hr_document_events (document_id, by_user, action, from_status, to_status, changes_enc, note, data_enc) values ($1,$2,$3,$4,$5,$6,$7,$8)", [
    documentId,
    userId,
    action,
    from,
    to,
    changes?.length ? seal(changes) : null,
    note ?? null,
    dataEnc ?? null,
  ]);
}

// ---------------------------------------------------------------- building the document

export const referenceOf = (def: DocKind, e: Pick<EmpRow, "employee_no">, familyId: number | null, version: number) =>
  `Ref ${e.employee_no || "PF"}/${def.code}${familyId ? `-${familyId}` : ""}  ·  Version ${version}`;

/** The signers as they would be printed now (live signatory details and signature pictures). */
export async function resolveSigners(
  def: DocKind,
  data: unknown,
  employee: EmpRow,
  date: string,
  opts: { forFinal: boolean; userId?: number | null; wording?: Record<string, string> },
  runner: Runner = db(),
): Promise<ResolvedSigner[]> {
  const out: ResolvedSigner[] = [];
  for (const slot of def.signers(data, employee, opts.wording)) {
    if (slot.party === "employer") {
      if (!slot.signatoryId) {
        if (opts.forFinal) throw new HttpError(400, `Choose the authorised signatory (${slot.role}).`);
        out.push({ party: "employer", role: slot.role, name: "", designation: null, initials: null, signatoryId: null, style: null, mode: null, date: slot.date ?? null, image: null });
        continue;
      }
      const s = await getSignatory(slot.signatoryId, runner);
      if (!s) throw new HttpError(400, "The chosen signatory no longer exists. Choose another.");
      if (opts.forFinal && !s.active) throw new HttpError(400, `${s.first_name} ${s.last_name} is no longer an active signatory. Choose another.`);
      // a signature is only ever applied by its owner, signed in as themselves (owner's rule, 11 Oct 2026)
      const own = !!s.user_id && s.user_id === opts.userId;
      if (opts.forFinal && !own) throw new HttpError(403, notYourSignature(s));
      out.push({
        party: "employer",
        role: slot.role,
        name: `${s.first_name} ${s.last_name}`,
        designation: s.designation,
        initials: s.initials,
        signatoryId: s.id,
        style: s.signature_style,
        mode: s.signature_mode,
        date: slot.date === undefined ? date : slot.date,
        // drafts and previews show someone else's name and title, never their signature
        image: own ? signaturePngOf(s) : null,
      });
    } else if (slot.party === "employee") {
      out.push({
        party: "employee",
        role: slot.role,
        name: employeeName(employee),
        designation: employee.job_title,
        initials: employeeInitials(employee),
        signatoryId: null,
        style: null,
        mode: null,
        date: slot.date ?? null,
        image: null,
      });
    } else {
      out.push({ party: slot.party, role: slot.role, name: slot.name ?? "", designation: slot.designation ?? null, initials: null, signatoryId: null, style: null, mode: null, date: slot.date ?? null, image: null });
    }
  }
  return out;
}

export type Prepared = { model: DocModel; signers: ResolvedSigner[]; title: string; date: string; wordingVersion: number | null };

/** Why someone can't finalise a document that carries another person's signature. */
export const notYourSignature = (s: { first_name: string; last_name: string; user_id: number | null }) =>
  s.user_id
    ? `Only ${s.first_name} ${s.last_name} can sign this document: they finalise it from their own login. To sign it yourself, choose yourself as the signatory.`
    : `${s.first_name} ${s.last_name} has no login linked to their signature yet, so nobody can sign with it. The Senior Manager links it in Settings › Signatories.`;

/** Voiding a final document is for a Director or the Senior Manager (owner, 11 Oct 2026); a draft can be voided by whoever may edit it. */
export const mayVoidFinal = (req: Request) => ["senior_manager", "director"].includes(req.user?.role ?? "");

/** Build the DocModel for a document (draft, preview or about to be finalised). */
export async function prepareModel<T>(
  def: DocKind<T>,
  data: T,
  employee: EmpRow,
  opts: {
    status: HrDocStatus | "preview";
    version: number;
    familyId: number | null;
    forFinal: boolean;
    userId?: number | null;
    /** the printed wording: a version's (a final document's own, or a draft of the wording being previewed); else the one in force */
    wording?: { version: number | null; wording: Record<string, string> } | null;
    /** a final document drawn again: its signers as they were frozen, and the date it was finalised */
    frozen?: { signers: ResolvedSigner[]; date: string } | null;
  },
  runner: Runner = db(),
): Promise<Prepared> {
  const wording = opts.wording ?? (await wordingFor(def.kind, null, runner));
  const date = longDate(def.dateOf?.(data) || opts.frozen?.date || todayIso());
  const signers = opts.frozen?.signers ?? (await resolveSigners(def, data, employee, date, { forFinal: opts.forFinal, userId: opts.userId, wording: wording.wording }, runner));
  const title = def.title(data, employee);
  const letterhead = await loadLetterhead(runner);
  const initials = {
    employer: signers.find((s) => s.party === "employer" && s.initials)?.initials ?? null,
    employee: employeeInitials(employee) || null,
  };
  const model = def.build({
    data,
    employee,
    letterhead,
    signers,
    status: opts.status,
    version: opts.version,
    title,
    reference: referenceOf(def, employee, opts.familyId, opts.version),
    date,
    initials,
    wording: wording.wording,
  });
  return { model, signers, title, date, wordingVersion: wording.version };
}

/** The wording a stored document prints with: its own once final, the one in force while it is a draft. */
export async function wordingOfRow(row: Pick<HrDocRow, "kind" | "finalised_at" | "wording_version">) {
  if (!row.finalised_at) return wordingFor(row.kind);
  if (row.wording_version) return wordingFor(row.kind, row.wording_version);
  // finalised before the wording had versions: the built-in wording
  const def = hrForm(row.kind);
  return { version: null, wording: def ? defaultWording(def) : {} };
}

const fileBase = (title: string, e: EmpRow, version: number) => `${title} - ${employeeName(e)} - v${version}`.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150);

// ---------------------------------------------------------------- the workflow

export async function createDraft(req: Request, input: { kind: string; employeeId: number; data: unknown }) {
  const def = kindOf(input.kind);
  assertEdit(req, def);
  if (def.internal && config.isProd) throw new HttpError(400, `"${def.label}" is for checks and previews only.`);
  const data = parseData(def, input.data, false);
  const userId = req.user!.id;
  const id = await tx(async (c) => {
    const emp = await loadEmployee(input.employeeId, c);
    const nid = (await c.query<{ id: number }>("select nextval(pg_get_serial_sequence('hr_documents', 'id'))::int as id")).rows[0]!.id;
    const sealed = seal(data);
    await c.query(
      `insert into hr_documents (id, family_id, version, kind, employee_id, status, title, data_enc, created_by, updated_by)
       values ($1, $1, 1, $2, $3, 'draft', $4, $5, $6, $6)`,
      [nid, def.kind, emp.id, def.title(data, emp), sealed, userId],
    );
    await event(c, nid, userId, "created", null, "draft", diffData({}, data), null, sealed);
    return nid;
  });
  await audit(req, "hr_document.created", "hr_document", id, { kind: def.kind, employeeId: input.employeeId });
  return id;
}

export async function updateDraft(req: Request, id: number, input: { data: unknown; baseUpdatedAt?: string | null }) {
  const userId = req.user!.id;
  const out = await tx(async (c) => {
    const row = await loadRow(id, c, true);
    const def = kindOf(row.kind);
    assertEdit(req, def);
    if (row.status !== "draft") {
      throw new HttpError(
        409,
        row.status === "final"
          ? `This document is final (version ${row.version}) and can't be changed, and its signatures can't be removed or replaced. Use Revise to make version ${row.version + 1} with your corrections.`
          : `This version is ${row.status} and can't be changed.`,
      );
    }
    if (input.baseUpdatedAt && new Date(input.baseUpdatedAt).getTime() !== new Date(row.updated_at).getTime()) {
      throw new HttpError(409, "Someone else saved this draft after you opened it. Reload it to see their changes before saving yours.");
    }
    const before = (unseal<Record<string, unknown>>(row.data_enc) ?? {}) as Record<string, unknown>;
    const merged = keepRestricted(def, before, (input.data ?? {}) as Record<string, unknown>, req);
    const data = parseData(def, merged, false) as Record<string, unknown>;
    const emp = await loadEmployee(row.employee_id, c);
    const changes = diffData(before, data);
    const sealed = seal(data);
    const r = await c.query<{ updated_at: Date }>("update hr_documents set data_enc = $2, title = $3, updated_by = $4, updated_at = now() where id = $1 returning updated_at", [
      id,
      sealed,
      def.title(data, emp),
      userId,
    ]);
    if (changes.length) await event(c, id, userId, "edited", "draft", "draft", changes, null, sealed);
    return { updatedAt: r.rows[0]!.updated_at, changed: changes.length };
  });
  return out;
}

export async function finalise(req: Request, id: number) {
  const userId = req.user!.id;
  const row = await loadRow(id);
  const def = kindOf(row.kind);
  assertEdit(req, def);
  if (row.status !== "draft") throw new HttpError(409, row.status === "final" ? "This document is already final." : `This version is ${row.status} and can't be finalised.`);
  if (def.internal && config.isProd) throw new HttpError(400, `"${def.label}" is for checks and previews only.`);
  const data = parseData(def, unseal(row.data_enc) ?? {}, true);
  const emp = await loadEmployee(row.employee_id);
  const prep = await prepareModel(def, data, emp, { status: "final", version: row.version, familyId: row.family_id, forFinal: true, userId });
  const [docx, pdf] = await Promise.all([renderDocx(prep.model), renderPdf(prep.model)]);
  const frozen: FrozenSigner[] = prep.signers.map(({ image, ...s }, position) => ({ ...s, position, imageSha256: image ? sha256hex(image) : null }));
  const contentHash = sha256hex(canonicalJson({ kind: def.kind, title: prep.title, data, signers: frozen }));
  // The files are filed first (saveDocument is not part of this transaction) and removed again if finalising fails.
  const base = fileBase(prep.title, emp, row.version);
  const docxId = await saveDocument({ ownerType: "employee", ownerId: emp.id, category: def.category, filename: `${base}.docx`, mime: DOCX_MIME, data: docx, userId });
  const pdfId = await saveDocument({ ownerType: "employee", ownerId: emp.id, category: def.category, filename: `${base}.pdf`, mime: PDF_MIME, data: pdf, userId });
  try {
    await tx(async (c) => {
      const cur = await loadRow(id, c, true);
      if (cur.status !== "draft" || new Date(cur.updated_at).getTime() !== new Date(row.updated_at).getTime()) {
        throw new HttpError(409, "This draft was changed while it was being finalised. Check it and finalise again.");
      }
      for (const [i, s] of prep.signers.entries()) {
        await c.query(
          "insert into hr_document_signatures (document_id, position, party, signatory_id, details_enc, image, image_sha256) values ($1,$2,$3,$4,$5,$6,$7)",
          [id, i, s.party, s.signatoryId, seal(frozen[i]), s.image ? encryptBuffer(s.image) : null, frozen[i]!.imageSha256],
        );
      }
      // the version in force until now (if any) is superseded by this one
      const prev = await c.query<{ id: number; version: number }>("select id, version from hr_documents where family_id = $1 and status = 'final' and id <> $2 for update", [row.family_id, id]);
      for (const p of prev.rows) {
        await c.query("update hr_documents set status = 'superseded', superseded_at = now(), updated_by = $2, updated_at = now() where id = $1", [p.id, userId]);
        await event(c, p.id, userId, "superseded", "final", "superseded", null, `Replaced by version ${row.version}`);
      }
      await c.query(
        `update hr_documents set status = 'final', data_enc = $2, signers_enc = $3, title = $4, content_hash = $5, docx_document_id = $6, pdf_document_id = $7,
                docx_sha256 = $8, pdf_sha256 = $9, finalised_by = $10, finalised_at = now(), updated_by = $10, updated_at = now(), wording_version = $11 where id = $1`,
        [id, seal(data), seal(frozen), prep.title, contentHash, docxId, pdfId, sha256hex(docx), sha256hex(pdf), userId, prep.wordingVersion],
      );
      await event(c, id, userId, "finalised", "draft", "final", null, `Signed for the employer by ${frozen.filter((s) => s.party === "employer").map((s) => s.name).join(", ") || "nobody"}`);
    });
  } catch (e) {
    await q("delete from documents where id = any($1::int[])", [[docxId, pdfId]]).catch(() => {});
    throw e;
  }
  await audit(req, "hr_document.finalised", "hr_document", id, { kind: def.kind, employeeId: emp.id, version: row.version, docxId, pdfId });
  return { docxId, pdfId };
}

export async function revise(req: Request, id: number, reason: string) {
  const userId = req.user!.id;
  const why = reason.trim();
  if (why.length < 5) throw new HttpError(400, "Say why this document is being revised (at least a few words).");
  const out = await tx(async (c) => {
    const row = await loadRow(id, c, true);
    const def = kindOf(row.kind);
    assertEdit(req, def);
    if (row.status === "draft") throw new HttpError(409, "This is still a draft: change it directly.");
    if (row.status !== "final") throw new HttpError(409, row.status === "superseded" ? "A newer version of this document exists. Revise that one." : "A void document can't be revised.");
    const open = await c.query<{ id: number }>("select id from hr_documents where family_id = $1 and status = 'draft'", [row.family_id]);
    if (open.rows[0]) return { id: open.rows[0].id, existed: true };
    const next = (await c.query<{ v: number }>("select max(version)::int + 1 as v from hr_documents where family_id = $1", [row.family_id])).rows[0]!.v;
    const nid = (await c.query<{ id: number }>("select nextval(pg_get_serial_sequence('hr_documents', 'id'))::int as id")).rows[0]!.id;
    await c.query(
      `insert into hr_documents (id, family_id, version, supersedes_id, kind, employee_id, status, title, data_enc, revision_reason, created_by, updated_by)
       values ($1, $2, $3, $4, $5, $6, 'draft', $7, $8, $9, $10, $10)`,
      [nid, row.family_id, next, row.id, row.kind, row.employee_id, row.title, row.data_enc, why, userId],
    );
    await event(c, nid, userId, "revision_created", null, "draft", null, `Version ${next} of version ${row.version}: ${why}`, row.data_enc);
    await event(c, row.id, userId, "revision_started", "final", "final", null, `Version ${next} started: ${why}`);
    return { id: nid, existed: false };
  });
  if (!out.existed) await audit(req, "hr_document.revised", "hr_document", id, { newId: out.id, reason: why });
  return out;
}

export async function voidDocument(req: Request, id: number, reason: string) {
  const userId = req.user!.id;
  const why = reason.trim();
  if (why.length < 5) throw new HttpError(400, "Say why this document is being voided.");
  await tx(async (c) => {
    const row = await loadRow(id, c, true);
    const def = kindOf(row.kind);
    assertEdit(req, def);
    if (row.status !== "draft" && row.status !== "final") throw new HttpError(409, `A ${row.status} version can't be voided.`);
    if (row.status === "final" && !mayVoidFinal(req)) throw new HttpError(403, "Only a Director or the Senior Manager can void a final document.");
    await c.query("update hr_documents set status = 'void', void_reason = $2, voided_by = $3, voided_at = now(), updated_by = $3, updated_at = now() where id = $1", [id, why, userId]);
    await event(c, id, userId, "voided", row.status, "void", null, why);
  });
  await audit(req, "hr_document.voided", "hr_document", id, { reason: why });
}

// ---------------------------------------------------------------- reading

/** Does the stored content still match what was signed? */
export function contentIntact(row: HrDocRow) {
  if (!row.content_hash) return null;
  const data = unseal(row.data_enc);
  const signers = unseal<FrozenSigner[]>(row.signers_enc);
  return sha256hex(canonicalJson({ kind: row.kind, title: row.title, data, signers })) === row.content_hash;
}

export async function detail(req: Request, id: number) {
  const row = await loadRow(id);
  const def = kindOf(row.kind);
  assertView(req, def);
  const data = maskData(def, (unseal<Record<string, unknown>>(row.data_enc) ?? {}) as Record<string, unknown>, req);
  const signers = (unseal<FrozenSigner[]>(row.signers_enc) ?? []).map(({ imageSha256, ...s }) => ({ ...s, hasImage: !!imageSha256 }));
  const versions = (
    await q(
      `select d.id, d.version, d.status, d.title, d.created_at, d.finalised_at, d.revision_reason, d.void_reason, u.name as finalised_by
         from hr_documents d left join users u on u.id = d.finalised_by where d.family_id = $1 order by d.version desc`,
      [row.family_id],
    )
  ).rows;
  const events = (
    await q<{ id: number; at: string; action: string; from_status: string | null; to_status: string | null; changes_enc: string | null; note: string | null; by: string | null }>(
      `select e.id, e.at, e.action, e.from_status, e.to_status, e.changes_enc, e.note, u.name as by
         from hr_document_events e left join users u on u.id = e.by_user where e.document_id = $1 order by e.at, e.id`,
      [id],
    )
  ).rows.map(({ changes_enc, ...e }) => ({ ...e, changes: maskChanges(def, unseal<DataChange[]>(changes_enc) ?? [], req) }));
  const people = (await q<{ id: number; name: string }>("select id, name from users where id = any($1::int[])", [[row.created_by, row.finalised_by, row.voided_by].filter(Boolean)])).rows;
  const nameOf = (uid: number | null) => people.find((p) => p.id === uid)?.name ?? null;
  const edit = canEdit(req, def);
  // who may finalise: the document carries the employer signatures of the signatories chosen in it, and only they apply them
  let signBlock: string | null = null;
  if (edit && row.status === "draft") {
    try {
      const raw = parseData(def, unseal(row.data_enc) ?? {}, false);
      const ids = def
        .signers(raw, await loadEmployee(row.employee_id))
        .flatMap((slot) => (slot.party === "employer" && slot.signatoryId ? [slot.signatoryId] : []));
      for (const sid of ids) {
        const sg = await getSignatory(sid);
        if (sg && sg.user_id !== req.user!.id) {
          signBlock = notYourSignature(sg);
          break;
        }
      }
    } catch {
      signBlock = null; // an incomplete draft: finalising reports what is missing
    }
  }
  return {
    document: {
      id: row.id,
      familyId: row.family_id,
      version: row.version,
      supersedesId: row.supersedes_id,
      kind: row.kind,
      kindLabel: def.label,
      employeeId: row.employee_id,
      status: row.status,
      title: row.title,
      data,
      signers,
      revisionReason: row.revision_reason,
      voidReason: row.void_reason,
      createdAt: row.created_at,
      createdBy: nameOf(row.created_by),
      updatedAt: row.updated_at,
      finalisedAt: row.finalised_at,
      finalisedBy: nameOf(row.finalised_by),
      voidedAt: row.voided_at,
      voidedBy: nameOf(row.voided_by),
      files: { docx: row.docx_document_id, pdf: row.pdf_document_id },
      intact: contentIntact(row),
    },
    versions,
    events,
    // the labels and notices it prints with: its own once final, the ones in force while a draft
    wording: (await wordingOfRow(row)).wording,
    can: {
      edit: edit && row.status === "draft",
      finalise: edit && row.status === "draft" && !signBlock,
      finaliseBlocked: signBlock,
      revise: edit && row.status === "final",
      void: edit && (row.status === "draft" || (row.status === "final" && mayVoidFinal(req))),
    },
  };
}

export async function listForEmployee(req: Request, employeeId: number, kind?: string | null) {
  const rows = (
    await q<HrDocRow & { versions: number }>(
      `select d.*, count(*) over (partition by d.family_id)::int as versions
         from hr_documents d where d.employee_id = $1 and ($2::text is null or d.kind = $2) order by d.family_id desc, d.version desc`,
      [employeeId, kind ?? null],
    )
  ).rows;
  return rows
    .filter((r) => {
      const def = docKind(r.kind);
      return def ? canView(req, def) : can(req.user, "team");
    })
    .map((r) => ({
      id: r.id,
      familyId: r.family_id,
      version: r.version,
      versions: r.versions,
      kind: r.kind,
      kindLabel: docKind(r.kind)?.label ?? r.kind,
      status: r.status,
      title: r.title,
      updatedAt: r.updated_at,
      finalisedAt: r.finalised_at,
      files: { docx: r.docx_document_id, pdf: r.pdf_document_id },
    }));
}

/** The Word or PDF file: the stored copy once final (checked against its fingerprint), or a DRAFT rendering. */
export async function documentFile(req: Request, id: number, format: "pdf" | "docx", opts: { sign?: boolean } = {}) {
  const row = await loadRow(id);
  const def = kindOf(row.kind);
  assertView(req, def);
  const emp = await loadEmployee(row.employee_id);
  // the copy the employee signs online: the final document drawn again from what was frozen, with their boxes (docs/signing.ts)
  if (opts.sign && format === "pdf" && row.status === "final") {
    const data = parseData(def, unseal(row.data_enc) ?? {}, true);
    const signers = (await frozenSignatures(id)).map((f) => ({ ...(f.details as Omit<ResolvedSigner, "image">), image: f.image }));
    const finalisedOn = new Date(row.finalised_at!).toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" });
    const prep = await prepareModel(def, data, emp, { status: "final", version: row.version, familyId: row.family_id, forFinal: true, wording: await wordingOfRow(row), frozen: { signers, date: finalisedOn } });
    const name = `${emp.first_name} ${emp.last_name}`.trim();
    const buf = await renderPdf({ ...prep.model, blocks: forEmployeeSigning(prep.model.blocks, name), fillable: { employee: true } });
    return { buffer: buf, mime: PDF_MIME, filename: `${fileBase(prep.title, emp, row.version)} (to sign).pdf` };
  }
  // a draft (or a draft that was voided before it was ever final) has no stored files: render it, marked
  if (row.status === "draft" || (row.status === "void" && !row.finalised_at)) {
    const data = parseData(def, unseal(row.data_enc) ?? {}, false);
    const prep = await prepareModel(def, data, emp, { status: row.status, version: row.version, familyId: row.family_id, forFinal: false, userId: req.user?.id });
    const buf = format === "pdf" ? await renderPdf(prep.model) : await renderDocx(prep.model);
    return { buffer: buf, mime: format === "pdf" ? PDF_MIME : DOCX_MIME, filename: `${fileBase(prep.title, emp, row.version)} (${row.status}).${format}` };
  }
  const docId = format === "pdf" ? row.pdf_document_id : row.docx_document_id;
  const expected = format === "pdf" ? row.pdf_sha256 : row.docx_sha256;
  // an older version's file may have been deleted from the personnel file (migration 051); its record stays
  if (!docId) throw new HttpError(404, row.status === "superseded" || row.status === "void" ? "This older version's file was deleted from the personnel file." : "The file of this version is missing.");
  const r = await q<{ data: Buffer; filename: string; mime: string }>("select data, filename, mime from documents where id = $1", [docId]);
  if (!r.rows[0]) throw new HttpError(404, "The file of this version is missing.");
  const buf = decryptBuffer(r.rows[0].data);
  if (expected && sha256hex(buf) !== expected) throw new HttpError(409, "The stored file doesn't match what was finalised. Please tell the administrator.");
  return { buffer: buf, mime: r.rows[0].mime, filename: r.rows[0].filename };
}

/** A preview of unsaved form data (not stored as a document). Internal kinds may use a sample employee. */
export async function previewPdf(
  req: Request,
  input: { kind: string; employeeId?: number | null; data: unknown; sample?: boolean },
  wording?: { version: number | null; wording: Record<string, string> } | null,
) {
  const def = kindOf(input.kind);
  assertEdit(req, def);
  const data = parseData(def, input.data, false);
  const emp: EmpRow = input.employeeId ? await loadEmployee(input.employeeId) : def.internal || input.sample ? sampleEmployee() : (() => { throw new HttpError(400, "Choose the employee"); })();
  const prep = await prepareModel(def, data, emp, { status: "preview", version: 1, familyId: null, forFinal: false, userId: req.user?.id, wording });
  return { buffer: await renderPdf(prep.model), title: prep.title };
}

export function sampleEmployee(): EmpRow {
  return {
    id: 0,
    candidate_id: null,
    employee_no: "PF-000",
    first_name: "Sample",
    last_name: "Employee",
    email: null,
    phone: null,
    date_of_birth: null,
    emergency_contact: null,
    address_enc: null,
    id_number_enc: null,
    tax_number_enc: null,
    bank_enc: null,
    salary_enc: null,
    job_title: "Store Assistant",
    department: "Retail",
    branch: "Fourways",
    manager: null,
    employment_type: "Permanent",
    start_date: todayIso(),
    probation_months: 2,
    working_hours: null,
    weekly_hours: null,
    pay_day: "last working day",
    commission: "Not applicable",
    duties: [],
    status: "active",
    end_date: null,
    end_reason: null,
    notes: null,
  };
}

/** The frozen signature pictures of a final document (as printed), for checks and reprints. */
export async function frozenSignatures(id: number) {
  const r = await q<{ position: number; party: string; details_enc: string; image: Buffer | null; image_sha256: string | null }>(
    "select position, party, details_enc, image, image_sha256 from hr_document_signatures where document_id = $1 order by position",
    [id],
  );
  return r.rows.map((s) => ({ position: s.position, party: s.party, details: unseal<FrozenSigner>(s.details_enc), image: s.image ? decryptBuffer(s.image) : null, imageSha256: s.image_sha256 }));
}
