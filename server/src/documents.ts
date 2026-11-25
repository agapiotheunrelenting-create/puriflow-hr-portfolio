// Uploaded files (CVs, IDs, certificates, contracts…). Every file is encrypted
// before it is stored; ID documents, certificates and pay documents are
// "sensitive" and only visible to roles with the `sensitive` capability, once they
// have unlocked protected details with their password. Warnings are for HR only.
import { isParticulars } from "../../shared/onfile.js";
import { Router, type Request } from "express";
import multer from "multer";
import { z } from "zod";
import { one, q, tx } from "./db.js";
import { decryptBuffer, encryptBuffer, seal, unseal } from "./crypto.js";
import { HttpError, idParam, parse, isId } from "./http.js";
import { can, protectedRefusal, requireCap } from "./auth.js";
import { audit } from "./audit.js";
import { aiEnabled } from "./ai.js";
import { docxText } from "./ai/documents.js";
import { MANUAL_READS_PER_DAY, manualReadsToday, queueOnUpload, readStoredDocument } from "./ai/cvqueue.js";
import { filesOutOfView, isCalendarDate, type ContractFileRow, type HrDocFileRow } from "../../shared/team.js";
import { nameOnIdAgrees } from "../../shared/employeedetails.js";

// kept here so existing imports keep working
export { docxText };

/** sensitive: protected (role + unlock). hrOnly: only for people who manage the record (warnings, like warning notes). */
export const CATEGORIES: Record<string, { label: string; sensitive: boolean; hrOnly?: boolean }> = {
  cv: { label: "CV", sensitive: false },
  id: { label: "ID / passport", sensitive: true },
  certificate: { label: "Certificate", sensitive: true },
  licence: { label: "Driver's licence", sensitive: true },
  prdp: { label: "Professional driving permit (PrDP)", sensitive: true },
  bank: { label: "Bank confirmation", sensitive: true },
  tax: { label: "Tax number / IRP5", sensitive: true },
  address: { label: "Proof of address", sensitive: true },
  payslip: { label: "Payslip", sensitive: true },
  contract: { label: "Contract", sensitive: false },
  letter: { label: "Letter", sensitive: false },
  undertaking: { label: "Confidentiality undertaking", sensitive: false },
  warning: { label: "Written warning", sensitive: false, hrOnly: true },
  final_warning: { label: "Final written warning", sensitive: false, hrOnly: true },
  disciplinary: { label: "Disciplinary document", sensitive: false, hrOnly: true },
  grievance: { label: "Grievance", sensitive: false, hrOnly: true },
  termination: { label: "Termination", sensitive: false, hrOnly: true },
  // End Probation Early's day-by-day pay calculation (22 Nov 2026): pay, so protected
  final_pay: { label: "Final pay calculation", sensitive: true, hrOnly: true },
  duties: { label: "Duties & Responsibilities", sensitive: false },
  review: { label: "Performance review", sensitive: false },
  knowledge: { label: "Knowledge check", sensitive: false },
  appointment: { label: "Letter of appointment / employment", sensitive: false },
  verification: { label: "Employment verification letter", sensitive: false },
  qualification: { label: "Qualification", sensitive: true },
  work_permit: { label: "Work permit", sensitive: true },
  supporting: { label: "Supporting document", sensitive: false },
  sponsorship: { label: "Sponsorship letter", sensitive: false },
  medical: { label: "Medical certificate", sensitive: true },
  // the accountants' Employee Particulars, filled in by the employee (ID, tax and bank details): 11 Nov 2026
  payroll: { label: "Payroll form (employee particulars)", sensitive: true },
  // a candidate's details form with their documents attached (16 Nov 2026), moved to the employee file on hire
  particulars: { label: "Personal details & documents", sensitive: true },
  other: { label: "Other", sensitive: false },
};

export const ALLOWED_MIME = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const EXTENSIONS: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
  "application/msword": [".doc"],
  [DOCX]: [".docx"],
};

/** What a file really is, from its first bytes (the browser's declared type can't be trusted). */
export function sniffMime(buf: Buffer): string | null {
  const head = (n: number) => buf.subarray(0, n);
  const is = (bytes: number[], at = 0) => buf.length >= at + bytes.length && bytes.every((b, i) => buf[at + i] === b);
  // a PDF may have a few bytes before its header
  if (head(1024).includes("%PDF-")) return "application/pdf";
  if (is([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (is([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (is([0x52, 0x49, 0x46, 0x46]) && is([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (is([0x50, 0x4b, 0x03, 0x04])) return DOCX;
  if (is([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "application/msword";
  return null;
}

/** The file name as stored: no folders, and an extension that matches what the file really is. */
export function storedFilename(name: string, mime: string) {
  const base = (name.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f]/g, "").trim() || "document";
  const ok = EXTENSIONS[mime] ?? [];
  const ext = ok.find((e) => base.toLowerCase().endsWith(e)) ?? ok[0] ?? "";
  const stem = base.replace(/\.[a-z0-9]{1,6}$/i, "") || "document";
  return `${stem.slice(0, 190)}${ext}`;
}

export async function saveDocument(opts: {
  ownerType: "candidate" | "employee" | "template";
  ownerId: number;
  category: string;
  filename: string;
  mime: string;
  data: Buffer;
  userId?: number | null;
}) {
  const cat = CATEGORIES[opts.category] ?? CATEGORIES.other;
  // every upload path ends here: the content must really be a PDF, Word document or photo
  const mime = sniffMime(opts.data);
  if (!mime || !ALLOWED_MIME.has(mime)) throw new HttpError(400, "That file isn't a PDF, Word document or photo (JPG, PNG or WebP). Please choose another file.");
  const r = await one<{ id: number }>(
    `insert into documents (owner_type, owner_id, category, filename, mime, size, sensitive, data, uploaded_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [opts.ownerType, opts.ownerId, opts.category in CATEGORIES ? opts.category : "other", storedFilename(opts.filename, mime), mime, opts.data.length, cat.sensitive, encryptBuffer(opts.data), opts.userId ?? null],
  );
  return r!.id;
}

const labelFor = (d: { category: string; filename: string }) => `${CATEGORIES[d.category]?.label ?? d.category} (${d.filename})`;

/** Read a stored document with AI now and save what was found (status and errors are kept on the document). */
export async function extractDocument(docId: number, userId?: number | null) {
  const d = await one<{ category: string; filename: string }>("select category, filename from documents where id = $1", [docId]);
  if (!d) throw new HttpError(404, "Document not found");
  return (await readStoredDocument(docId, { userId, label: labelFor(d) })).extracted;
}

function canSeeOwner(req: Request, ownerType: string) {
  if (ownerType === "candidate") return can(req.user, "recruit") || can(req.user, "assess") || can(req.user, "interview");
  if (ownerType === "employee") return can(req.user, "team");
  return can(req.user, "settings");
}

/** Changing a file (uploading, deleting it, or paying for an AI reading) is for HR, not for view-only roles. */
function canChangeOwner(req: Request, ownerType: string) {
  if (ownerType === "candidate") return can(req.user, "recruit.manage") || can(req.user, "assess");
  if (ownerType === "employee") return can(req.user, "team.edit");
  return can(req.user, "settings");
}

const PROTECTED_DOC = "Only Directors, HR Managers and the Senior Manager can open ID, certificate, bank, tax and medical documents.";
const HR_ONLY_DOC = "Only HR can open warnings and disciplinary records.";
const isHrOnly = (category: string) => !!CATEGORIES[category]?.hrOnly;

/**
 * What uses a stored file: the contract version and the HR document version it belongs to (a current one first) and
 * whether it is a knowledge check's result. An older version's file may be deleted (the owner, 10 Nov 2026, choosing
 * "Allow deleting any old version"); the database guards allow it only inside deleteDocument's transaction.
 */
const FILE_USE = `
  left join lateral (select ec.id, ec.title, ec.status, ec.template_key from employment_contracts ec where ec.document_id = d.id or ec.signed_document_id = d.id
                      order by ec.status in ('superseded','cancelled'), ec.id desc limit 1) fc on true
  left join lateral (select h.id, h.title, h.status from hr_documents h where h.docx_document_id = d.id or h.pdf_document_id = d.id
                      order by h.status in ('superseded','void'), h.id desc limit 1) fh on true`;
const FILE_USE_COLS = `fc.title as contract_title, fc.status as contract_status, fh.title as hr_title, fh.status as hr_status,
  exists (select 1 from knowledge_checks k where k.document_id = d.id) as knowledge_check`;
// where an employee's file came from, so the row can open it (to edit it) and send it for signing: the same
// documents as the employee's Send for signing (routes/signing.ts: a contract in draft or sent made from a template,
// a final HR document, the newest version of a letter)
const FILE_SOURCE_COLS = `fc.id as contract_id, fc.template_key as contract_template, fh.id as hr_id, fl.id as letter_id, fl.newest as letter_newest`;
const FILE_SOURCE = `
  left join lateral (select g.id, not exists (select 1 from generated_letters g2 where g2.family_id = g.family_id and g2.version > g.version) as newest
                       from generated_letters g where g.document_id = d.id order by g.id desc limit 1) fl on true`;
type FileSource = { contract_id: number | null; contract_template: string | null; hr_id: number | null; letter_id: number | null; letter_newest: boolean | null };

/** The record an employee's file came from, and whether it can go out for signing now. */
function sourceOf(u: FileUse & FileSource) {
  if (u.contract_id) return { kind: "contract" as const, id: u.contract_id, can_send: !!u.contract_template && (u.contract_status === "draft" || u.contract_status === "sent") };
  if (u.hr_id) return { kind: "hrdoc" as const, id: u.hr_id, can_send: u.hr_status === "final" };
  if (u.letter_id) return { kind: "letter" as const, id: u.letter_id, can_send: !!u.letter_newest };
  return null;
}
type FileUse = { contract_title: string | null; contract_status: string | null; hr_title: string | null; hr_status: string | null; knowledge_check: boolean };
const OLD_CONTRACT = ["superseded", "cancelled"];
const OLD_HR_DOC = ["superseded", "void"];
const CONTRACT_STATUS: Record<string, string> = { draft: "draft", sent: "sent for signing", signed: "signed", active: "active", ended: "ended" };

/** The file of a replaced (or cancelled / voided) version of a contract or HR document. */
export const isOldVersion = (u: FileUse) => (!!u.contract_status && OLD_CONTRACT.includes(u.contract_status)) || (!!u.hr_status && OLD_HR_DOC.includes(u.hr_status));

/** Why a file stays on file, or null when it may be deleted. */
export function keepReason(u: FileUse): string | null {
  if (u.contract_status && !OLD_CONTRACT.includes(u.contract_status))
    return `This file is the employment contract "${u.contract_title}" (${CONTRACT_STATUS[u.contract_status] ?? u.contract_status}), so it can't be deleted. Open the contract to replace or cancel it; an older version's file can then be deleted.`;
  if (u.hr_status && !OLD_HR_DOC.includes(u.hr_status))
    return `This file is "${u.hr_title}", the current version, so it can't be deleted. To change it, open the document and choose Revise (the older version can then be deleted); to withdraw it, Void.`;
  if (u.knowledge_check) return "This is the result of a knowledge check, so it stays on file.";
  return null;
}

/** Delete a stored file (its use already checked with keepReason): an older version's link to it is cleared. */
export async function deleteDocument(id: number) {
  await tx(async (c) => {
    await c.query("select set_config('puriflow.delete_old_file', 'on', true)");
    await c.query("delete from documents where id = $1", [id]);
  });
}

/** The employee's files that are an earlier version, or a second copy, of a contract or HR document (shared/team.ts). */
export async function employeeFilesOutOfView(employeeId: number): Promise<Set<number>> {
  const contracts = (
    await q<ContractFileRow>("select id, employee_id, status, version, supersedes, document_id, signed_document_id from employment_contracts where employee_id = $1", [employeeId])
  ).rows;
  const hrDocs = (await q<HrDocFileRow>("select status, docx_document_id, pdf_document_id from hr_documents where employee_id = $1", [employeeId])).rows;
  return filesOutOfView(contracts, hrDocs);
}

export const documentsRouter = Router();

documentsRouter.get("/categories", (_req, res) => res.json({ categories: CATEGORIES }));

documentsRouter.post("/", requireCap("recruit", "team", "settings"), upload.single("file"), async (req, res) => {
  const b = parse(
    z.object({
      ownerType: z.enum(["candidate", "employee", "template"]),
      ownerId: z.coerce.number().int().positive(),
      category: z.string().max(30),
      // a candidate's CV: "1" reads it with AI now, "0" leaves it unread; without it the AI settings decide
      read: z.enum(["0", "1"]).optional(),
    }),
    req.body,
  );
  if (!req.file) throw new HttpError(400, "Choose a file to upload.");
  if (!ALLOWED_MIME.has(req.file.mimetype)) throw new HttpError(400, "Upload a PDF, Word document or photo (JPG/PNG).");
  if (!canSeeOwner(req, b.ownerType)) throw new HttpError(403, "You don't have access to this record");
  // uploading changes the record (and a CV starts a paid AI reading), so view-only roles can't
  if (!canChangeOwner(req, b.ownerType))
    throw new HttpError(403, b.ownerType === "employee" ? "You can view but not change staff files" : "Only HR can add documents to a candidate");
  if (CATEGORIES[b.category]?.sensitive && !can(req.user, "sensitive")) throw protectedRefusal(req.user, "Only Directors and HR Managers can upload ID, certificate and pay documents");
  const owner =
    b.ownerType === "candidate"
      ? await one("select 1 from candidates where id = $1", [b.ownerId])
      : b.ownerType === "employee"
        ? await one("select 1 from employees where id = $1", [b.ownerId])
        : true;
  if (!owner) throw new HttpError(404, b.ownerType === "employee" ? "Employee not found" : "Candidate not found");
  // a hired candidate's documents are on their employee file now: one added from the candidate page goes there too
  const hiredAs = b.ownerType === "candidate" ? await one<{ id: number }>("select id from employees where candidate_id = $1 order by id limit 1", [b.ownerId]) : undefined;
  const to = hiredAs ? { type: "employee" as const, id: hiredAs.id } : { type: b.ownerType, id: b.ownerId };
  if (hiredAs && !canChangeOwner(req, "employee")) throw new HttpError(403, "You can view but not change staff files");
  const id = await saveDocument({ ownerType: to.type, ownerId: to.id, category: b.category, filename: req.file.originalname, mime: req.file.mimetype, data: req.file.buffer, userId: req.user!.id });
  if (hiredAs) await q("update documents set from_candidate = $2 where id = $1", [id, b.ownerId]);
  await audit(req, "document.uploaded", to.type, to.id, { documentId: id, category: b.category });
  const extractStatus = await queueOnUpload(id, { ownerType: to.type, category: b.category }, b.read === undefined ? {} : { read: b.read === "1" });
  res.json({ id, aiEnabled: aiEnabled(), extractStatus });
});

documentsRouter.get("/", async (req, res) => {
  const ownerType = String(req.query.ownerType ?? "");
  const ownerId = Number(req.query.ownerId);
  if (!isId(ownerId)) throw new HttpError(400, "Bad id");
  if (!canSeeOwner(req, ownerType)) throw new HttpError(403, "You don't have access to this record");
  const { rows } = await q<{ sensitive: boolean; category: string; sealed_identity?: string | null } & FileUse & FileSource & Record<string, unknown>>(
    `select d.id, d.category, d.filename, d.mime, d.size, d.sensitive, d.uploaded_at, d.extracted is not null as has_extract,
            d.extract_status, d.extract_error, d.extracted_at, u.name as uploaded_by, d.verified_at, vu.name as verified_by, d.expires_on,
            case when d.category = 'id' then d.extracted->>'sealedIdentity' end as sealed_identity,
            case when d.category = 'id' then d.extracted->>'fullName' end as name_on_id,
            d.category in ('payroll', 'particulars') and d.extracted->>'sealedIdentity' is not null as id_inside, ${FILE_USE_COLS}, ${FILE_SOURCE_COLS}
       from documents d left join users u on u.id = d.uploaded_by left join users vu on vu.id = d.verified_by ${FILE_USE} ${FILE_SOURCE}
      where ((d.owner_type = $1 and d.owner_id = $2)
         -- a hired candidate's documents moved to their employee file (one copy): still shown on the candidate page
         or ($1 = 'candidate' and d.from_candidate = $2 and $3))
        -- an earlier version of a letter never sent: in the letter's history (Letters), not in the file (22 Nov 2026)
        and not exists (
          select 1 from generated_letters g
           where g.document_id = d.id
             and g.version < (select max(x.version) from generated_letters x where x.family_id = g.family_id)
             and not exists (select 1 from signing_items s where s.kind = 'letter' and s.ref_id = g.id))
      order by d.uploaded_at desc`,
    [ownerType, ownerId, can(req.user, "team")],
  );
  const hidden = (r: { sensitive: boolean; category: string }) => (r.sensitive && !can(req.user, "sensitive")) || (isHrOnly(r.category) && !canChangeOwner(req, ownerType));
  // one contract, one copy (the owner, 22 Nov 2026): earlier versions and second copies are marked, kept out of the
  // file's main list (shown under "Earlier versions", where an old one can still be deleted, as chosen 10 Nov 2026)
  const outOfView = ownerType === "employee" ? await employeeFilesOutOfView(ownerId) : new Set<number>();
  // an ID document the AI has read: does its number match the one on the record? (only for people who may see both)
  const onFile = can(req.user, "sensitive") && rows.some((r) => r.sealed_identity) ? await ownerIdNumber(ownerType, ownerId) : null;
  // the name the AI read on an ID document against the name on file (the owner, 22 Nov 2026: "full names on ID, surname")
  const named = can(req.user, "sensitive") && rows.some((r) => r.name_on_id) ? await ownerName(ownerType, ownerId) : null;
  const nameMatch = (r: { name_on_id?: unknown }) => {
    if (!named || typeof r.name_on_id !== "string") return null;
    const agrees = nameOnIdAgrees(r.name_on_id, named.first, named.last);
    return agrees == null ? null : agrees ? "same" : "different";
  };
  const idMatch = (r: { sealed_identity?: string | null }) => {
    if (!onFile || !r.sealed_identity) return null;
    const read = digits(unseal<{ idNumber: string | null }>(r.sealed_identity)?.idNumber);
    return read ? (read === onFile ? "same" : "different") : null;
  };
  res.json({
    documents: rows.map(({ sealed_identity, name_on_id, contract_title, contract_status, hr_title, hr_status, knowledge_check, contract_id, contract_template, hr_id, letter_id, letter_newest, ...row }) => {
      const use = { contract_title, contract_status, hr_title, hr_status, knowledge_check };
      const source = ownerType === "employee" ? sourceOf({ ...use, contract_id, contract_template, hr_id, letter_id, letter_newest }) : null;
      // a letter that has been corrected is an older version too (it has always been deletable)
      const older = isOldVersion(use) || (!!letter_id && !letter_newest);
      // an earlier version or a second copy of one record: listed under "Earlier versions", not in the file's main list
      const r = { ...row, in_contract: !!contract_status, in_hr_document: !!hr_status, old_version: older, keep_reason: keepReason(use), source, earlier: outOfView.has(row.id as number) };
      return hidden(r)
        ? { ...r, filename: "Restricted document", locked: true, has_extract: false, extract_error: null, keep_reason: null, source: null }
        : { ...r, id_match: idMatch({ sealed_identity }), name_match: nameMatch({ name_on_id }) };
    }),
    aiEnabled: aiEnabled(),
    canChange: canChangeOwner(req, ownerType),
    readsPerDay: MANUAL_READS_PER_DAY,
  });
});

async function loadForUser(req: Request) {
  const id = idParam(req);
  const d = await one<{
    id: number;
    owner_type: string;
    owner_id: number;
    sensitive: boolean;
    filename: string;
    mime: string;
    data: Buffer;
    extracted: Record<string, unknown> | null;
    category: string;
    extract_status: string | null;
  }>("select * from documents where id = $1", [id]);
  if (!d) throw new HttpError(404, "Document not found");
  if (!canSeeOwner(req, d.owner_type)) throw new HttpError(403, "You don't have access to this document");
  if (isHrOnly(d.category) && !canChangeOwner(req, d.owner_type)) throw new HttpError(403, HR_ONLY_DOC);
  if (d.sensitive && !can(req.user, "sensitive")) throw protectedRefusal(req.user, PROTECTED_DOC);
  return d;
}

/**
 * What the AI read, as it may be shown. An ID number or date of birth only from an ID document,
 * and an address from any document, only to the `sensitive` cap (role and unlocked session).
 */
export function visibleExtract(x: Record<string, unknown> | null, category: string, sensitiveOk: boolean) {
  if (!x) return null;
  const { sealedIdentity, sealedFinance, idNumber: _id, dateOfBirth: _dob, bank: _bank, taxNumber: _tax, nextOfKin: _kin, address, ...rest } = x as {
    nextOfKin?: unknown;
    sealedIdentity?: string | null;
    sealedFinance?: string | null;
    idNumber?: unknown;
    dateOfBirth?: unknown;
    bank?: unknown;
    taxNumber?: unknown;
    address?: unknown;
  };
  const identity = (category === "id" || isParticulars(category)) && sensitiveOk && sealedIdentity ? unseal<{ idNumber: string | null; dateOfBirth: string | null }>(sealedIdentity) : null;
  // bank details (a bank letter) and a tax number (a tax document), for the same people as an ID number
  const finance = sensitiveOk && sealedFinance ? unseal<{ bank: unknown; taxNumber: string | null; nextOfKin?: unknown }>(sealedFinance) : null;
  return {
    kind: "document",
    ...rest,
    address: sensitiveOk ? (address ?? null) : null,
    idNumber: null,
    dateOfBirth: null,
    ...(identity ?? {}),
    bank: category === "bank" || isParticulars(category) ? (finance?.bank ?? null) : null,
    taxNumber: category === "tax" || isParticulars(category) ? (finance?.taxNumber ?? null) : null,
    nextOfKin: isParticulars(category) ? (finance?.nextOfKin ?? null) : null,
  };
}

/** A stored reading with any ID number or date of birth sealed (ID documents) or dropped (anything else). */
export function sealedReading(x: Record<string, unknown>, category: string) {
  const { idNumber, dateOfBirth, bank, taxNumber, nextOfKin, ...rest } = x as {
    nextOfKin?: unknown;
    idNumber?: string | null;
    dateOfBirth?: string | null;
    bank?: unknown;
    taxNumber?: string | null;
    sealedIdentity?: string | null;
    sealedFinance?: string | null;
    kind?: string;
  };
  const sealedIdentity = rest.sealedIdentity ?? ((category === "id" || isParticulars(category)) && (idNumber || dateOfBirth) ? seal({ idNumber: idNumber ?? null, dateOfBirth: dateOfBirth ?? null }) : null);
  const sealedFinance = rest.sealedFinance ?? (bank || taxNumber || nextOfKin ? seal({ bank: bank ?? null, taxNumber: taxNumber ?? null, nextOfKin: nextOfKin ?? null }) : null);
  return rest.kind === "cv" ? rest : { ...rest, idNumber: null, dateOfBirth: null, bank: null, taxNumber: null, nextOfKin: null, sealedIdentity, sealedFinance };
}

/**
 * Readings made before ID numbers were sealed (version 1) kept the ID number and date of birth
 * in plain JSON, and hiring copied them onto the employee. Seal them once at start-up (SQL
 * migrations can't: the key is only known here).
 */
export async function sealLegacyReadings() {
  const { rows } = await q<{ id: number; category: string; extracted: Record<string, unknown> }>(
    `select id, category, extracted from documents
      where extracted is not null and (coalesce(extracted->>'idNumber', '') <> '' or coalesce(extracted->>'dateOfBirth', '') <> '')`,
  );
  for (const r of rows) await q("update documents set extracted = $2 where id = $1", [r.id, JSON.stringify(sealedReading(r.extracted, r.category))]);
  if (rows.length) console.log(`Sealed the ID number or date of birth in ${rows.length} older document reading(s)`);
}

documentsRouter.get("/:id/download", async (req, res) => {
  const d = await loadForUser(req);
  const buf = decryptBuffer(d.data);
  await audit(req, d.sensitive ? "document.viewed_sensitive" : "document.viewed", d.owner_type, d.owner_id, { documentId: d.id });
  res.setHeader("Content-Type", d.mime);
  res.setHeader("Content-Length", String(buf.length));
  const inline = req.query.inline === "1" && /^(application\/pdf|image\/)/.test(d.mime);
  res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${d.filename.replace(/[^\w.\- ]/g, "_")}"`);
  res.setHeader("Cache-Control", "no-store");
  res.end(buf);
});

/** A Word file as a PDF, to look at in the app before downloading it (a PDF comes back as it is). */
documentsRouter.get("/:id/pdf", async (req, res) => {
  const d = await loadForUser(req);
  const isDocx = d.mime === DOCX || /\.docx$/i.test(d.filename);
  if (d.mime !== "application/pdf" && !isDocx) throw new HttpError(415, "Only Word and PDF files open here. Download it instead.");
  await audit(req, d.sensitive ? "document.viewed_sensitive" : "document.viewed", d.owner_type, d.owner_id, { documentId: d.id, asPdf: true });
  let buf = decryptBuffer(d.data);
  if (isDocx) {
    const title = d.filename.replace(/\.docx$/i, "");
    try {
      // laid out like the Word file itself (docs/wordpdf.ts)
      const { wordToPdf } = await import("./docs/wordpdf.js");
      buf = await wordToPdf(buf, { title, subject: title });
    } catch {
      // a Word file using parts of Word the layout doesn't know: its text, in the house style
      const { docxToBlocks } = await import("./docs/wordtemplates.js");
      const { renderPdf } = await import("./docs/pdf.js");
      const { loadLetterhead } = await import("./docs/letterhead.js");
      let blocks;
      try {
        blocks = docxToBlocks(buf);
      } catch {
        throw new HttpError(415, "This Word file can't be shown here. Download it instead.");
      }
      buf = await renderPdf({ letterhead: await loadLetterhead(), title, blocks, footer: { label: title } });
    }
  }
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Length", String(buf.length));
  res.setHeader("Content-Disposition", `${req.query.download === "1" ? "attachment" : "inline"}; filename="${d.filename.replace(/\.docx$/i, ".pdf").replace(/[^\w.\- ]/g, "_")}"`);
  res.setHeader("Cache-Control", "no-store");
  res.end(buf);
});

/** Read (or read again / retry) with AI now. HR only, and a few times per document per day. */
documentsRouter.post("/:id/read", async (req, res) => {
  const d = await loadForUser(req);
  if (!canChangeOwner(req, d.owner_type)) throw new HttpError(403, "Only HR can ask the AI to read a document");
  if (!aiEnabled()) throw new HttpError(503, "AI features are off. An administrator needs to add ANTHROPIC_API_KEY in Render (see AI Features).");
  if ((await manualReadsToday(d.id)) >= MANUAL_READS_PER_DAY)
    throw new HttpError(429, `This document has been read ${MANUAL_READS_PER_DAY} times today. Please try again tomorrow.`);
  await audit(req, "document.ai_read", d.owner_type, d.owner_id, { documentId: d.id });
  const r = await readStoredDocument(d.id, { userId: req.user!.id, label: labelFor(d) });
  if (r.kind === "cv") return res.json({ kind: "cv", extracted: r.extracted });
  // what this user may see: the same rules as a reading opened later
  const shown = visibleExtract(sealedReading(r.extracted as unknown as Record<string, unknown>, d.category), d.category, can(req.user, "sensitive"));
  await auditIdentity(req, d, shown);
  res.json({ kind: "document", extracted: shown });
});

/** Seeing an ID number or date of birth read from an ID document is a protected view. */
async function auditIdentity(req: Request, d: { id: number; owner_type: string; owner_id: number }, shown: { idNumber?: unknown; dateOfBirth?: unknown; bank?: unknown; taxNumber?: unknown; nextOfKin?: unknown } | null) {
  if (shown && (shown.idNumber || shown.dateOfBirth || shown.bank || shown.taxNumber || shown.nextOfKin))
    await audit(req, "document.reading_viewed_sensitive", d.owner_type, d.owner_id, { documentId: d.id });
}

documentsRouter.get("/:id/extracted", async (req, res) => {
  const d = await loadForUser(req);
  const x = d.extracted;
  if (x && (x as { kind?: string }).kind === "cv") return res.json({ kind: "cv", extracted: x });
  const shown = visibleExtract(x, d.category, can(req.user, "sensitive"));
  await auditIdentity(req, d, shown);
  res.json({ kind: "document", extracted: shown });
});

const digits = (v: unknown) => String(v ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
async function ownerName(ownerType: string, ownerId: number) {
  const table = ownerType === "candidate" ? "candidates" : ownerType === "employee" ? "employees" : null;
  if (!table) return null;
  const r = await one<{ first_name: string; last_name: string }>(`select first_name, last_name from ${table} where id = $1`, [ownerId]);
  return r ? { first: r.first_name, last: r.last_name } : null;
}

async function ownerIdNumber(ownerType: string, ownerId: number) {
  const table = ownerType === "candidate" ? "candidates" : ownerType === "employee" ? "employees" : null;
  if (!table) return null;
  const r = await one<{ id_number_enc: string | null }>(`select id_number_enc from ${table} where id = $1`, [ownerId]);
  return digits(unseal<string>(r?.id_number_enc ?? null)) || null;
}

/** Documents that run out: their expiry date drives the reminders (the owner, 5 Nov 2026). */
export const EXPIRING_CATEGORIES = ["licence", "prdp", "work_permit"];

documentsRouter.post("/:id/expiry", async (req, res) => {
  const d = await loadForUser(req);
  if (!canChangeOwner(req, d.owner_type)) throw new HttpError(403, "Only HR can record expiry dates");
  if (!EXPIRING_CATEGORIES.includes(d.category)) throw new HttpError(400, "Only a driver's licence, PrDP or work permit has an expiry date here.");
  const b = parse(z.object({ expiresOn: z.string().refine((v) => v === "" || isCalendarDate(v), "Choose a valid date") }), req.body);
  await q("update documents set expires_on = nullif($2, '')::date where id = $1", [d.id, b.expiresOn]);
  await audit(req, "document.expiry_set", d.owner_type, d.owner_id, { documentId: d.id, category: d.category, expiresOn: b.expiresOn || null });
  res.json({ ok: true, expires_on: b.expiresOn || null });
});

/** Ticked as checked against the original (the owner, 5 Nov 2026), or the tick taken off. */
documentsRouter.post("/:id/verify", async (req, res) => {
  const d = await loadForUser(req);
  if (!canChangeOwner(req, d.owner_type)) throw new HttpError(403, "Only HR can mark documents as verified");
  const b = parse(z.object({ verified: z.boolean() }), req.body);
  const r = await one<{ verified_at: string | null }>(
    "update documents set verified_by = $2, verified_at = case when $3 then now() end where id = $1 returning verified_at",
    [d.id, b.verified ? req.user!.id : null, b.verified],
  );
  await audit(req, b.verified ? "document.verified" : "document.unverified", d.owner_type, d.owner_id, { documentId: d.id, category: d.category });
  res.json({ ok: true, verified_at: r?.verified_at ?? null });
});

documentsRouter.delete("/:id", async (req, res) => {
  const d = await loadForUser(req);
  if (!canChangeOwner(req, d.owner_type))
    throw new HttpError(403, d.owner_type === "employee" ? "You can't delete staff documents" : "Only HR can delete documents");
  // a current contract or HR document, or a knowledge check's result, stays; an older version's file may go
  const use = (await one<FileUse>(`select ${FILE_USE_COLS} from documents d ${FILE_USE} where d.id = $1`, [d.id]))!;
  const keep = keepReason(use);
  if (keep) throw new HttpError(409, keep);
  await deleteDocument(d.id);
  await audit(req, "document.deleted", d.owner_type, d.owner_id, {
    documentId: d.id,
    filename: d.filename,
    ...(isOldVersion(use) ? { olderVersionOf: use.contract_status && OLD_CONTRACT.includes(use.contract_status) ? use.contract_title : use.hr_title } : {}),
  });
  res.json({ ok: true });
});
