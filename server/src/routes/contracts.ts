// Employment contracts: versions, status (Draft → Sent → Signed → Active → Superseded), events.
// A draft is changed in place and every change is logged field by field; a sent, signed or
// active contract is never changed: "Edit" starts a new version, so nothing is silently overwritten.
import { Router, type Request } from "express";
import { z } from "zod";
import {
  CONTRACT_FLOW,
  CONTRACT_STATUS_IDS,
  allowedFor,
  canMoveContract,
  contractFamily,
  contractFileDifferences,
  contractToFile,
  fileFieldLabels,
  contractStatusInfo,
  latestVersion,
  letterValues,
  placeholderLabel,
  placeholderRestriction,
  currentContract,
  planNewVersion,
  planUpdate,
  type ContractLite,
  type ViewerCaps,
} from "../../../shared/team.js";
import { db, one, q, tx } from "../db.js";
import { seal } from "../crypto.js";
import { HttpError, idParam, parse, queryId } from "../http.js";
import { can, lockedError, mayUnlock, protectedRefusal, requireCap, type SessionUser } from "../auth.js";
import { audit } from "../audit.js";
import { ALLOWED_MIME, upload } from "../documents.js";
import { capsOf, dateField, employeeSource, fileDocument, hasSensitiveValues, loadCompany, loadTemplate, renderTemplate, type EmpRow, type Runner } from "../team/letters.js";
import { decryptBuffer } from "../crypto.js";
import { getSignatory, signaturePngOf } from "../docs/signatories.js";
import { SIGNATURE_MARK, fillSignature } from "../docs/wordtemplates.js";
import { wordToPdf } from "../docs/wordpdf.js";
import { plainEmployee, updateEmployee } from "./team.js";
import { syncLetters } from "../team/filesync.js";
import {
  AUTO_FIELDS,
  SIGNATURE_FIELD,
  representativeValues,
  activateContract,
  compareContracts,
  contractValues,
  createContract,
  createVersion,
  diffFields,
  maskValues,
  presentChanges,
  recordEvent,
  startsLater,
  todaySA,
  withdrawSent,
  type ContractChange,
  type ContractRow,
} from "../team/contracts.js";

export const contractsRouter = Router();

const label = (s: string) => contractStatusInfo(s).label;

async function load(id: number, runner: Runner = db(), lock = false) {
  const r = await runner.query<ContractRow>(`select * from employment_contracts where id = $1${lock ? " for update" : ""}`, [id]);
  const c = r.rows[0];
  if (!c) throw new HttpError(404, "Contract not found");
  return c;
}

/** All contracts of an employee (few rows), locked when about to change versions or statuses. */
async function employeeContracts(runner: Runner, employeeId: number, lock = false) {
  return (
    await runner.query<ContractLite & { title: string; effective_date: string | null; created_at: Date; updated_at: Date }>(
      `select id, employee_id, status, version, supersedes, title, effective_date, created_at, updated_at from employment_contracts where employee_id = $1 order by id${lock ? " for update" : ""}`,
      [employeeId],
    )
  ).rows;
}

/** Someone without access to ID/bank or pay details can't produce a document that contains them. */
function assertCanSeeAll(values: Record<string, string>, caps: ViewerCaps, user?: SessionUser) {
  const message = "This contract contains ID, bank or pay details you don't have access to. Ask a Director or HR Manager to create the document.";
  for (const [k, v] of Object.entries(values)) {
    const r = placeholderRestriction(k);
    if (v && !allowedFor(r, caps)) throw r === "sensitive" ? protectedRefusal(user, message) : new HttpError(403, message);
  }
}

const fileName = (c: Pick<ContractRow, "title" | "version">, name: string, suffix = "") => `${c.title} v${c.version} - ${name}${suffix}`.replace(/[^\w\- ]/g, "").slice(0, 150);

/**
 * Fill the template with the contract's values and file the Word document on the employee.
 * A draft's earlier copy (or the working copy of a contract that has just left draft) is
 * replaced rather than kept, so the file holds one copy per version.
 */
async function generateDocument(c: ContractRow, userId: number, replaceWorkingCopy = c.status === "draft", o: { freeze?: boolean } = {}) {
  if (!c.template_key) throw new HttpError(400, "This contract wasn't made from a Word template, so there is no document to create. Upload the signed copy instead.");
  const tpl = await loadTemplate(c.template_key);
  if (!tpl) throw new HttpError(400, "The Word template for this contract no longer exists.");
  const values = contractValues(c);
  const e = await one<{ first_name: string; last_name: string }>("select first_name, last_name from employees where id = $1", [c.employee_id]);
  // The representative's signature goes in only when they themselves send the contract (owner's rule): a draft, or a
  // contract sent by someone else, has a line to sign by hand.
  const rep = c.representative_id ? await getSignatory(c.representative_id) : null;
  const signs = !!o.freeze && !!rep && rep.user_id === userId;
  const data = fillSignature(renderTemplate(tpl.data, { ...values, [SIGNATURE_FIELD]: SIGNATURE_MARK }), signs ? signaturePngOf(rep!) : null);
  const name = fileName(c, `${e?.first_name ?? ""} ${e?.last_name ?? ""}`.trim());
  const documentId = await fileDocument({ ownerType: "employee", ownerId: c.employee_id, category: "contract", filename: `${name}.docx`, data, sensitive: hasSensitiveValues(values), userId });
  await q("update employment_contracts set document_id = $2, generated_at = now(), document_frozen = $3, employer_signed = $4 where id = $1", [c.id, documentId, !!o.freeze, signs]);
  if (replaceWorkingCopy && c.document_id && c.document_id !== documentId) await q("delete from documents where id = $1 and owner_type = 'employee' and owner_id = $2", [c.document_id, c.employee_id]);
  const signedNote = !o.freeze
    ? "Word document created and filed on the employee"
    : signs
      ? `Word document filed as sent, signed for the employer by ${rep!.first_name} ${rep!.last_name}`
      : rep
        ? `Word document filed as sent. ${rep.first_name} ${rep.last_name} signs it by hand: only they can apply their own signature.`
        : "Word document filed as sent, with no employer representative chosen: the employer signs by hand.";
  await recordEvent(db(), { contractId: c.id, by: userId, action: "generated", note: signedNote });
  return { documentId, data, name };
}

/** The contract as a PDF: made from its Word file (the one filed when it was sent), so both say and look the same. */
/** `signFor`: the copy the employee signs online, with boxes where they sign, date, initial and give missing details. */
/**
 * asSent: a draft as it will go out when this person sends it (no DRAFT mark, their own signature for Puriflow when
 * they're its representative), so boxes placed on it before sending land where the sent copy has them.
 */
async function contractPdf(c: ContractRow, userId: number, signFor?: string, o: { asSent?: boolean } = {}) {
  let docx: Buffer;
  const preview = !!o.asSent && c.status === "draft";
  if (c.document_frozen && c.document_id) {
    const d = await one<{ data: Buffer }>("select data from documents where id = $1", [c.document_id]);
    if (!d) throw new HttpError(404, "The Word document of this contract is missing.");
    docx = decryptBuffer(d.data);
  } else {
    if (!c.template_key) throw new HttpError(400, "This contract wasn't made from a Word template, so there is no PDF to make.");
    const tpl = await loadTemplate(c.template_key);
    if (!tpl) throw new HttpError(400, "The Word template for this contract no longer exists.");
    // as generateDocument files it when sent: the representative's signature only when they send it themselves
    const rep = preview && c.representative_id ? await getSignatory(c.representative_id) : null;
    const signs = !!rep && rep.user_id === userId;
    docx = fillSignature(renderTemplate(tpl.data, { ...contractValues(c), [SIGNATURE_FIELD]: SIGNATURE_MARK }), signs ? signaturePngOf(rep!) : null);
  }
  // the representative's signature is in the Word file only when they signed it themselves (when it was sent)
  return wordToPdf(docx, {
    title: c.title,
    author: `user ${userId}`,
    subject: c.title,
    watermark: c.status === "draft" && !preview ? "DRAFT" : null,
    sign: signFor !== undefined ? { name: signFor } : null,
  });
}

// ---------------------------------------------------------------- register

/**
 * The contracts register, by view (the owner, 21 Nov 2026: people who no longer work for Puriflow cluttered it):
 * current employees' contracts in progress or in force (the default); upcoming (a contract or a person starting later);
 * completed (ended, replaced or cancelled, for current employees); former employees (everything of people who have
 * left: the archive, kept in full); all. The status, employee, template and search filters work within each view.
 */
export const CONTRACT_VIEWS = ["current", "upcoming", "completed", "former", "all"] as const;
export type ContractView = (typeof CONTRACT_VIEWS)[number];
const TODAY = "(now() at time zone 'Africa/Johannesburg')::date";
// a date not given is not later (without coalesce, "not upcoming" would be unknown and drop the row)
const UPCOMING = `(e.status <> 'left' and c.status in ('draft','sent','signed','active') and (coalesce(c.effective_date > ${TODAY}, false) or coalesce(e.start_date > ${TODAY}, false)))`;
const VIEW_SQL: Record<ContractView, string> = {
  current: `(e.status <> 'left' and c.status in ('draft','sent','signed','active') and not ${UPCOMING})`,
  upcoming: UPCOMING,
  completed: `(e.status <> 'left' and c.status in ('ended','superseded','cancelled'))`,
  former: `(e.status = 'left')`,
  all: "true",
};

contractsRouter.get("/contracts", requireCap("team"), async (req, res) => {
  const status = String(req.query.status ?? "");
  const employee = queryId(req, "employee");
  const template = String(req.query.template ?? "");
  const search = String(req.query.q ?? "").trim().slice(0, 100);
  const view: ContractView = (CONTRACT_VIEWS as readonly string[]).includes(String(req.query.view)) ? (req.query.view as ContractView) : "current";
  // everything but the view and the status: what the counts are taken from
  const base = `from employment_contracts c join employees e on e.id = c.employee_id
      where ($1 = 0 or c.employee_id = $1)
        and ($2 = '' or ($2 = 'none' and c.template_key is null) or c.template_key = $2)
        and ($3 = '' or (e.first_name || ' ' || e.last_name || ' ' || coalesce(e.employee_no, '') || ' ' || c.title) ilike '%' || $3 || '%')`;
  const { rows } = await q(
    `select c.id, c.employee_id, c.template_key, c.title, c.status, c.version, c.effective_date, c.document_id, c.signed_document_id, c.supersedes,
            c.created_at, c.updated_at, e.first_name, e.last_name, e.employee_no, e.status as employee_status, e.job_title, e.end_date as employee_end_date,
            exists (select 1 from employment_contracts n where n.supersedes = c.id and n.status <> 'cancelled') as has_newer
       ${base}
        and ${VIEW_SQL[view]}
        and ($4 = '' or ($4 = 'open' and c.status in ('draft','sent','signed')) or c.status = $4)
      order by c.updated_at desc limit 500`,
    [employee, template, search, status],
  );
  // how many in each view, and by status within this view (with the same search)
  const views = (
    await q<Record<ContractView, number>>(`select ${CONTRACT_VIEWS.map((v) => `count(*) filter (where ${VIEW_SQL[v]})::int as "${v}"`).join(", ")} ${base}`, [employee, template, search])
  ).rows[0];
  const counts = Object.fromEntries(
    (await q<{ status: string; n: number }>(`select c.status, count(*)::int as n ${base} and ${VIEW_SQL[view]} group by c.status`, [employee, template, search])).rows.map((r) => [r.status, r.n]),
  );
  // current employees with no contract in force and none being prepared: the obvious next step
  const missing = (
    await q(
      `select e.id, e.first_name, e.last_name, e.employee_no from employees e
        where e.status <> 'left' and not exists (select 1 from employment_contracts c where c.employee_id = e.id and c.status in ('draft','sent','signed','active'))
        order by e.last_name, e.first_name`,
    )
  ).rows;
  res.json({ contracts: rows, counts, views, view, missing });
});

const createSchema = z.object({
  employeeId: z.number().int().positive(),
  templateKey: z.string().max(80).nullable().optional(),
  title: z.string().trim().max(160).optional(),
  effectiveDate: dateField.nullable().optional(),
  notes: z.string().max(3000).optional(),
  representativeId: z.number().int().positive().nullable().optional(),
});

/** The employee's contract now (the one to update or make the next version of), as the screens show it. */
async function contractNow(runner: Runner, employeeId: number, lock = false) {
  const all = await employeeContracts(runner, employeeId, lock);
  return currentContract(all, employeeId);
}

/** An employee has one contract: a second is refused, naming the one there (the screen offers Update or New version). */
async function refuseSecondContract(runner: Runner, employeeId: number, lock = false) {
  const c = await contractNow(runner, employeeId, lock);
  if (!c) return;
  throw new HttpError(409, `They already have a contract: ${c.title} v${c.version} (${contractStatusInfo(c.status).label.toLowerCase()}). Update it or make a new version.`, {
    current: { id: c.id, title: c.title, version: c.version, status: c.status },
  });
}

/** The representative must be an active signatory. */
async function checkRepresentative(id: number | null | undefined) {
  if (!id) return null;
  const s = await getSignatory(id);
  if (!s || !s.active) throw new HttpError(400, "Choose an active authorised representative.");
  return s;
}

contractsRouter.post("/contracts", requireCap("team.edit"), async (req, res) => {
  const b = parse(createSchema, req.body);
  if (!b.templateKey && !b.title) throw new HttpError(400, "Give the contract a title, or choose a Word template.");
  await checkRepresentative(b.representativeId);
  // a draft of this contract is already there: that one is opened, never a second draft (the owner, 22 Nov 2026: "it
  // must not create more drafts, just save and use it")
  if (b.templateKey) {
    const draft = await one<{ id: number }>("select id from employment_contracts where employee_id = $1 and template_key = $2 and status = 'draft' order by id desc limit 1", [b.employeeId, b.templateKey]);
    if (draft) return void res.json({ id: draft.id, existed: true });
  }
  // one contract per employee (the owner, 22 Nov 2026): changed by updating it or making its next version, never a second
  await refuseSecondContract(db(), b.employeeId);
  const id = await tx(async (cl) => {
    await refuseSecondContract(cl, b.employeeId, true);
    return createContract(cl, {
      employeeId: b.employeeId,
      templateKey: b.templateKey || null,
      title: b.title,
      effectiveDate: b.effectiveDate || null,
      notes: b.notes,
      by: req.user!.id,
      // filled by role (nothing is shown here); seeing the contract's protected values still needs the unlock
      caps: { sensitive: mayUnlock(req.user), pay: can(req.user, "pay") },
      note: b.templateKey ? "Prefilled from the employee file" : "Created to hold an existing contract",
      representativeId: b.representativeId ?? null,
    });
  });
  await audit(req, "contract.created", "contract", id, { employeeId: b.employeeId, template: b.templateKey ?? null });
  res.json({ id });
});

/**
 * A contract already in the personnel file (uploaded, or kept from the offer stage) recorded as the employee's signed
 * contract, from the file that's there (the owner, 12 Nov 2026: "the contract of employment is there, but under
 * contract, it shows nothing"). It then shows under Contracts and can be made the one in force.
 */
contractsRouter.post("/contracts/from-file", requireCap("team.edit"), async (req, res) => {
  const b = parse(z.object({ documentId: z.number().int().positive(), title: z.string().trim().min(2).max(200).optional() }), req.body);
  const d = await one<{ owner_type: string; owner_id: number; category: string; filename: string; sensitive: boolean }>(
    "select owner_type, owner_id, category, filename, sensitive from documents where id = $1",
    [b.documentId],
  );
  if (!d || d.owner_type !== "employee") throw new HttpError(404, "File not found");
  if (d.category !== "contract") throw new HttpError(400, "Only a contract in the personnel file can be recorded as the contract.");
  if (d.sensitive && !can(req.user, "sensitive")) throw mayUnlock(req.user) ? lockedError() : protectedRefusal(req.user, "Only Directors and HR Managers can open protected files.");
  if (await one("select 1 from employment_contracts where document_id = $1 or signed_document_id = $1", [b.documentId]))
    throw new HttpError(409, "This file is already a contract's. Open it under Contracts.");
  await refuseSecondContract(db(), d.owner_id);
  const title =
    b.title ||
    d.filename
      .replace(/\.[a-z0-9]{2,5}$/i, "")
      .replace(/\s*\(?signed\)?\s*$/i, "")
      .trim()
      .slice(0, 200) ||
    "Contract of Employment";
  const id = await tx(async (cl) => {
    await refuseSecondContract(cl, d.owner_id, true);
    const cid = await createContract(cl, {
      employeeId: d.owner_id,
      templateKey: null,
      title,
      by: req.user!.id,
      caps: { sensitive: mayUnlock(req.user), pay: can(req.user, "pay") },
      note: "Recorded from the personnel file",
      representativeId: null,
    });
    await cl.query("update employment_contracts set status = 'signed', signed_document_id = $2, updated_at = now() where id = $1", [cid, b.documentId]);
    await recordEvent(cl, { contractId: cid, by: req.user!.id, action: "status", from: "draft", to: "signed", note: "Signed copy already in the personnel file" });
    // a signed contract carries the ID number and pay: kept protected, as an uploaded signed copy is
    await cl.query("update documents set sensitive = true where id = $1", [b.documentId]);
    return cid;
  });
  await audit(req, "contract.recorded_from_file", "contract", id, { employeeId: d.owner_id, documentId: b.documentId });
  res.json({ id });
});

// ---------------------------------------------------------------- one contract

contractsRouter.get("/contracts/:id", requireCap("team"), async (req, res) => {
  const c = await load(idParam(req));
  const caps = capsOf(req);
  const employee = await one(
    "select id, first_name, last_name, employee_no, job_title, status, start_date, candidate_id from employees where id = $1",
    [c.employee_id],
  );
  const tpl = c.template_key ? await one<{ key: string; title: string; placeholders: string[] }>("select key, title, placeholders from doc_templates where key = $1", [c.template_key]) : null;
  const all = await employeeContracts(db(), c.employee_id);
  const versions = contractFamily(all, c.id);
  const latest = latestVersion(all, c.id);
  const events = (
    await q(
      `select ev.id, ev.at, ev.action, ev.from_status, ev.to_status, ev.changes, ev.note, u.name as by_name
         from contract_events ev left join users u on u.id = ev.by_user where ev.contract_id = $1 order by ev.at, ev.id`,
      [c.id],
    )
  ).rows.map((ev) => ({ ...ev, changes: ev.changes ? presentChanges(ev.changes, caps) : null }));
  const docIds = [c.document_id, c.signed_document_id].filter((x): x is number => !!x);
  const docs = docIds.length
    ? (await q<{ id: number; filename: string; mime: string; sensitive: boolean; uploaded_at: Date }>("select id, filename, mime, sensitive, uploaded_at from documents where id = any($1)", [docIds])).rows
    : [];
  const doc = (id: number | null) => {
    const d = docs.find((x) => x.id === id);
    return d ? { ...d, locked: d.sensitive && !caps.sensitive } : null;
  };
  const values = contractValues(c);
  const placeholders = (tpl?.placeholders ?? Object.keys(values)).filter((p) => p !== SIGNATURE_FIELD);
  const rep = c.representative_id ? await getSignatory(c.representative_id) : null;
  const representative = rep
    ? { id: rep.id, name: `${rep.first_name} ${rep.last_name}`, designation: rep.designation, initials: rep.initials, active: rep.active, mine: rep.user_id === req.user!.id }
    : null;
  const { values_enc: _v, ...rest } = c;
  const all_values_visible = Object.entries(values).every(([k, v]) => !v || allowedFor(placeholderRestriction(k), caps));
  // a signed or active contract and the employee file should agree; neither changes the other by itself
  let fileDiffers: string[] = [];
  // what the employee file lacks or has differently that this contract says (offered to copy onto the file)
  let fileCanTake: string[] = [];
  const e = await one<EmpRow>("select * from employees where id = $1", [c.employee_id]);
  if (e && (c.status === "signed" || c.status === "active"))
    fileDiffers = contractFileDifferences(values, letterValues(employeeSource(e, caps), await loadCompany()), caps).map(placeholderLabel);
  if (e && c.status !== "superseded" && c.status !== "cancelled") {
    const tf = contractToFile(values, plainEmployee(e), caps);
    fileCanTake = fileFieldLabels({ ...tf.fill, ...tf.differ });
  }
  if (caps.sensitive && hasSensitiveValues(values)) await audit(req, "contract.viewed_sensitive", "contract", c.id);
  res.json({
    contract: { ...rest, status_label: label(c.status) },
    employee,
    template: tpl ? { key: tpl.key, title: tpl.title } : null,
    placeholders,
    representative,
    autoFields: AUTO_FIELDS.filter((f) => placeholders.includes(f)),
    values: maskValues(values, caps),
    restricted: { sensitive: !caps.sensitive, pay: !caps.pay },
    documents: { generated: doc(c.document_id), signed: doc(c.signed_document_id) },
    staleDocument: c.status === "draft" && !!c.document_id && !!c.generated_at && c.updated_at > c.generated_at,
    fileDiffers,
    fileCanTake,
    versions,
    latestId: latest?.id ?? c.id,
    next: CONTRACT_FLOW[c.status as keyof typeof CONTRACT_FLOW] ?? [],
    events,
    can: { edit: can(req.user, "team.edit"), document: can(req.user, "team.edit") && all_values_visible, sensitive: caps.sensitive, pay: caps.pay },
  });
});

/** Old → new per field between this version and an earlier one (by default the version it replaced). */
contractsRouter.get("/contracts/:id/compare", requireCap("team"), async (req, res) => {
  const c = await load(idParam(req));
  const withId = queryId(req, "with") || c.supersedes;
  if (!withId) throw new HttpError(400, "This is the first version: there's nothing earlier to compare with.");
  const p = await load(withId);
  if (p.employee_id !== c.employee_id) throw new HttpError(400, "Those contracts belong to different employees.");
  const tpl = c.template_key ? await one<{ placeholders: string[] }>("select placeholders from doc_templates where key = $1", [c.template_key]) : null;
  const caps = capsOf(req);
  const changes = compareContracts({ ...p, values: contractValues(p) }, { ...c, values: contractValues(c) }, caps, tpl?.placeholders ?? []);
  if (caps.sensitive && changes.some((x) => x.restricted === "sensitive" && (x.old || x.new))) await audit(req, "contract.viewed_sensitive", "contract", c.id, { comparedWith: p.id });
  res.json({
    from: { id: p.id, version: p.version, status: p.status, title: p.title },
    to: { id: c.id, version: c.version, status: c.status, title: c.title },
    changes,
  });
});

/**
 * The contract's own details on the employee file (the owner, 10 Nov 2026: details filled in for the contract never
 * reached the profile). `overwrite` false: only the file's empty fields, after each save; true: every detail that
 * differs too (HR's "Update the file from the contract"). Each field goes in its own step, so one the file refuses (an
 * ID number that fails its check) doesn't hold the others back; the file's history records every change.
 */
async function detailsToFile(req: Request, contractId: number, employeeId: number, values: Record<string, string>, caps: ViewerCaps, overwrite: boolean) {
  const cur = await one<EmpRow>("select * from employees where id = $1", [employeeId]);
  if (!cur) return { added: [] as string[], refused: [] as string[] };
  const { fill, differ } = contractToFile(values, plainEmployee(cur), caps);
  const added: string[] = [];
  const refused: string[] = [];
  const fileKeys = new Set<string>();
  for (const [field, v] of Object.entries(overwrite ? { ...fill, ...differ } : fill)) {
    try {
      const changes = await tx((cl) => updateEmployee(cl, req, employeeId, { [field]: v }, null, `contract:${contractId}`));
      for (const k of changes.fileKeys ?? []) fileKeys.add(k);
      if (changes.length) added.push(...fileFieldLabels({ [field]: v }));
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      refused.push(`${fileFieldLabels({ [field]: v })[0]}: ${e.message.replace(/^[^:]+:\s*/, "")}`);
    }
  }
  if (added.length) await audit(req, "employee.updated", "employee", employeeId, { fields: added, fromContract: true });
  // the employee's letters not yet sent follow the file too (team/filesync.ts)
  if (fileKeys.size) await syncLetters(req, employeeId, [...fileKeys]);
  return { added, refused };
}

const editSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  effectiveDate: dateField.nullable().optional(),
  notes: z.string().max(3000).nullable().optional(),
  values: z.record(z.string().max(200), z.string().max(2000)).optional(),
  representativeId: z.number().int().positive().nullable().optional(),
  expectedUpdatedAt: z.string().max(40).nullable().optional(),
});

/** Change a draft in place. Every changed field is logged (old → new, encrypted). */
contractsRouter.put("/contracts/:id", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const b = parse(editSchema, req.body);
  const caps = capsOf(req);
  // protected details typed after the unlock ran out: ask to unlock again rather than dropping them without a word
  // (the owner, 1 Nov 2026: the contract "didn't allow me to save" until the page was opened again)
  if (!caps.sensitive && mayUnlock(req.user) && Object.keys(b.values ?? {}).some((k) => placeholderRestriction(k) === "sensitive")) throw lockedError();
  const changes = await tx(async (cl) => {
    const c = await load(id, cl, true);
    if (c.status !== "draft")
      throw new HttpError(409, `A ${label(c.status).toLowerCase()} contract can't be changed. Choose "Edit" to start a new version: this one stays as it is.`);
    if (b.expectedUpdatedAt && new Date(b.expectedUpdatedAt).getTime() !== c.updated_at.getTime())
      throw new HttpError(409, "Someone else changed this draft after you opened it. Reload to see their changes, then make yours again.");
    const tpl = c.template_key ? await loadTemplate(c.template_key, cl) : undefined;
    const before = contractValues(c);
    const after = { ...before };
    // the representative's details come from the chosen signatory, never typed in
    const repId = b.representativeId !== undefined ? b.representativeId : (c.representative_id ?? null);
    if (b.representativeId !== undefined && b.representativeId !== (c.representative_id ?? null)) await checkRepresentative(b.representativeId);
    for (const [k, v] of Object.entries(b.values ?? {})) {
      if (AUTO_FIELDS.includes(k)) continue;
      if (tpl && !tpl.placeholders.includes(k)) continue;
      if (!tpl && !(k in before)) continue;
      // restricted values the editor can't see are kept as they are, never overwritten with a mask
      if (!allowedFor(placeholderRestriction(k), caps)) continue;
      after[k] = v;
    }
    if (tpl) {
      const rv = (await representativeValues(cl, repId, c.employee_id)) as Record<string, string>;
      for (const k of Object.keys(rv)) if (tpl.placeholders.includes(k)) after[k] = rv[k]!;
    }
    const nextFields = {
      title: b.title ?? c.title,
      effective_date: b.effectiveDate !== undefined ? b.effectiveDate || null : c.effective_date,
      notes: b.notes !== undefined ? b.notes || null : c.notes,
    };
    const changes: ContractChange[] = [...diffFields(c, nextFields)];
    for (const k of new Set([...(tpl?.placeholders ?? []), ...Object.keys(after)])) {
      const o = before[k] || null;
      const n = after[k] || null;
      if (o !== n) changes.push({ field: k, old: o, new: n });
    }
    if (!changes.length && repId === (c.representative_id ?? null)) return changes;
    await cl.query("update employment_contracts set title = $2, effective_date = $3, notes = $4, values_enc = $5, representative_id = $6, updated_at = now() where id = $1", [
      id,
      nextFields.title,
      nextFields.effective_date,
      nextFields.notes,
      seal(after),
      repId,
    ]);
    await recordEvent(cl, { contractId: id, by: req.user!.id, action: "edited", changes });
    return changes;
  });
  if (changes.length) await audit(req, "contract.edited", "contract", id, { fields: changes.map((c) => c.field) });
  // what the contract now says that the file doesn't have yet goes on the file
  const saved = await load(id);
  const toFile = await detailsToFile(req, id, saved.employee_id, contractValues(saved), caps, false);
  res.json({ ok: true, changed: changes.length, addedToFile: toFile.added, refusedByFile: toFile.refused });
});

/** "Update the file from the contract": every detail of the contract that the file lacks or has differently. */
contractsRouter.post("/contracts/:id/to-file", requireCap("team.edit"), async (req, res) => {
  const c = await load(idParam(req));
  const r = await detailsToFile(req, c.id, c.employee_id, contractValues(c), capsOf(req), true);
  res.json({ ok: true, addedToFile: r.added, refusedByFile: r.refused });
});

/** "Edit" on a sent, signed or active contract: start the next version as a draft (or open the one already started). */
contractsRouter.post("/contracts/:id/new-version", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  // another template for the new version (a permanent contract after probation): filled in from the employee file
  const b = parse(z.object({ templateKey: z.string().max(80).optional() }), req.body ?? {});
  const out = await tx(async (cl) => {
    const c = await load(id, cl);
    const all = await employeeContracts(cl, c.employee_id, true);
    const plan = planNewVersion(all, id);
    if (plan.kind === "refuse") throw new HttpError(409, plan.reason);
    if (plan.kind === "open") return { id: plan.id, existed: true };
    const fresh = await load(id, cl, true);
    // an exact copy to correct; from now on it follows the file's changes (team/filesync.ts), and Send for signing
    // brings it in line with the file before it goes out
    const template = b.templateKey && b.templateKey !== fresh.template_key ? { key: b.templateKey, caps: { sensitive: mayUnlock(req.user), pay: can(req.user, "pay") } } : undefined;
    return { id: await createVersion(cl, fresh, plan.version, req.user!.id, { template }), existed: false };
  });
  if (!out.existed) await audit(req, "contract.version_created", "contract", out.id, { from: id, template: b.templateKey ?? null });
  res.json(out);
});

/**
 * "Update vN" (the owner, 22 Nov 2026): the same version corrected, not a new number. A draft opens as it is; one sent
 * and not signed is withdrawn (its links are returned for HR's browser to stop in Forms); one signed or in force stays
 * in force until the corrected copy is signed and made active.
 */
contractsRouter.post("/contracts/:id/update", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const out = await tx(async (cl) => {
    const c = await load(id, cl);
    const all = await employeeContracts(cl, c.employee_id, true);
    const plan = planUpdate(all, id);
    if (plan.kind === "refuse") throw new HttpError(409, plan.reason);
    if (plan.kind === "open") return { id: plan.id, existed: true, stopLinks: [] as string[] };
    const fresh = await load(id, cl, true);
    const newId = await createVersion(cl, fresh, plan.version, req.user!.id);
    const stopLinks = plan.withdraw ? await withdrawSent(cl, fresh, req.user!.id, `Taken back to be updated: v${fresh.version} corrected in its place`) : [];
    return { id: newId, existed: false, stopLinks };
  });
  if (!out.existed) await audit(req, "contract.updated_in_place", "contract", out.id, { from: id, withdrawn: out.stopLinks.length > 0 });
  res.json(out);
});

/** The employee's contract now, for New contract to offer Update or New version instead of a second contract. */
contractsRouter.get("/employees/:id/contract-now", requireCap("team"), async (req, res) => {
  const c = await contractNow(db(), idParam(req));
  if (!c) return void res.json({ current: null });
  const row = await one<{ template_key: string | null }>("select template_key from employment_contracts where id = $1", [c.id]);
  const all = await employeeContracts(db(), c.employee_id);
  const family = contractFamily(all, c.id);
  res.json({
    current: { id: c.id, title: c.title, version: c.version, status: c.status, templateKey: row?.template_key ?? null },
    nextVersion: Math.max(...family.map((x) => x.version)) + 1,
  });
});

/** Move a contract on (sent, signed, active, cancelled). Marking it signed takes the signed copy as an upload. */
contractsRouter.post("/contracts/:id/status", requireCap("team.edit"), upload.single("file"), async (req, res) => {
  const id = idParam(req);
  const b = parse(
    z.object({ status: z.enum(CONTRACT_STATUS_IDS), note: z.string().trim().max(1000).optional(), effectiveDate: dateField.optional() }),
    req.body,
  );
  const first = await load(id);
  if (!canMoveContract(first.status, b.status)) throw new HttpError(409, `A ${label(first.status).toLowerCase()} contract can't be marked ${label(b.status).toLowerCase()}.`);
  if (req.file && b.status !== "signed") throw new HttpError(400, "Upload the signed copy when you mark the contract as signed.");
  if (req.file && !ALLOWED_MIME.has(req.file.mimetype)) throw new HttpError(400, "Upload the signed copy as a PDF, Word document or photo.");
  const e = await one<{ first_name: string; last_name: string }>("select first_name, last_name from employees where id = $1", [first.employee_id]);
  const person = `${e?.first_name ?? ""} ${e?.last_name ?? ""}`.trim();

  // the signed copy is filed first; if the change then fails it is removed again
  let signedId: number | null = null;
  if (req.file) {
    const ext = (/\.[a-z0-9]{2,5}$/i.exec(req.file.originalname)?.[0] ?? "").toLowerCase();
    signedId = await fileDocument({
      ownerType: "employee",
      ownerId: first.employee_id,
      category: "contract",
      filename: `${fileName(first, person, " SIGNED")}${ext}`,
      data: req.file.buffer,
      mime: req.file.mimetype,
      // a signed contract carries the ID number and pay: keep it protected
      sensitive: true,
      userId: req.user!.id,
    });
  }
  let superseded: number[] = [];
  let scheduled: string | null = null;
  try {
    ({ superseded, scheduled } = await tx(async (cl) => {
      const c = await load(id, cl, true);
      if (!canMoveContract(c.status, b.status)) throw new HttpError(409, `This contract is now ${label(c.status).toLowerCase()}. Reload to see the latest.`);
      if (b.status === "active") {
        // a former employee's contract can be filed (signed) but never be the one in force
        const gone = (await cl.query<{ status: string }>("select status from employees where id = $1", [c.employee_id])).rows[0]?.status === "left";
        if (gone) throw new HttpError(409, `${person || "This employee"} has left, so no contract can be in force. Mark it signed to keep it on file.`);
        const effective = b.effectiveDate || c.effective_date || todaySA();
        // Terms that start later: it stays signed and becomes active on that date (hourly check), so the
        // contract in force now stays in force, and shown as such, until then.
        if (startsLater(effective)) {
          await cl.query("update employment_contracts set effective_date = $2, updated_at = now() where id = $1", [id, effective]);
          await recordEvent(cl, {
            contractId: id,
            by: req.user!.id,
            action: "activation_scheduled",
            note: [b.note, `Becomes active on ${effective}. The contract in force now stays in force until then.`].filter(Boolean).join(" · "),
          });
          return { superseded: [] as number[], scheduled: effective };
        }
        return { superseded: await activateContract(cl, c, { by: req.user!.id, effective, note: b.note || null }), scheduled: null };
      }
      const effective = b.effectiveDate || c.effective_date;
      await cl.query(
        "update employment_contracts set status = $2, effective_date = $3, signed_document_id = coalesce($4, signed_document_id), updated_at = now() where id = $1",
        [id, b.status, effective || null, signedId],
      );
      const extra = b.status === "signed" ? (signedId ? "Signed copy uploaded" : "No signed copy uploaded yet") : null;
      await recordEvent(cl, { contractId: id, by: req.user!.id, action: "status", from: c.status, to: b.status, note: [b.note, extra].filter(Boolean).join(" · ") || null });
      return { superseded: [] as number[], scheduled: null };
    }));
  } catch (err) {
    if (signedId) await q("delete from documents where id = $1", [signedId]).catch(() => {});
    throw err;
  }
  await audit(req, "contract.status", "contract", id, { from: first.status, to: scheduled ? "signed" : b.status, signedCopy: !!signedId, superseded, ...(scheduled ? { activeFrom: scheduled } : {}) });
  for (const sid of superseded) await audit(req, "contract.status", "contract", sid, { to: "superseded", replacedBy: id });

  // leaving draft freezes the values: file the document exactly as it was sent or signed
  let warning: string | null = null;
  if (first.status === "draft" && (b.status === "sent" || b.status === "signed") && first.template_key) {
    try {
      await generateDocument(await load(id), req.user!.id, true, { freeze: true });
    } catch (err) {
      warning = `Marked as ${label(b.status).toLowerCase()}, but the Word document couldn't be created: ${(err as Error).message}`;
    }
  }
  if (b.status === "signed" && !signedId)
    warning = [warning, "Marked as signed without the signed copy. Upload it when you have it, so there is proof of what was agreed."].filter(Boolean).join(" ");
  res.json({ ok: true, superseded, scheduled, warning });
});

// ---------------------------------------------------------------- Send for signing and the Inbox (routes/signing.ts)

/**
 * Marks a contract sent inside the caller's transaction, with the links that send it (the owner's review, 16 Nov 2026:
 * a contract showed Sent when the links failed to go out). True when its Word file must be frozen after the commit
 * (freezeSent). One already sent is left as it is.
 */
export async function markSentIn(cl: Runner, id: number, employeeId: number, by: number, note: string) {
  const c = await load(id, cl, true);
  if (c.employee_id !== employeeId) throw new HttpError(404, "That contract isn't this employee's.");
  if (c.status === "sent") return false;
  if (!canMoveContract(c.status, "sent")) throw new HttpError(409, `“${c.title}” is ${label(c.status).toLowerCase()}, so it can't be sent to sign. Reload to see the latest.`);
  await cl.query("update employment_contracts set status = 'sent', updated_at = now() where id = $1", [id]);
  await recordEvent(cl, { contractId: id, by, action: "status", from: c.status, to: "sent", note });
  return c.status === "draft" && !!c.template_key;
}

/** After markSentIn: the Word file exactly as sent. A failure is said, not thrown (the links are out). */
export async function freezeSent(id: number, by: number) {
  try {
    await generateDocument(await load(id), by, true, { freeze: true });
    return null;
  } catch (err) {
    return `The contract is marked sent, but its Word document couldn't be created: ${(err as Error).message}`;
  }
}

/**
 * A signed copy of a contract back through the Inbox, in one step (before, "Mark signed" made two calls and dead-ended
 * when the second failed): a draft or sent contract is marked signed with it; one already signed (or ended after being
 * signed) without a copy takes it as its signed copy; otherwise (signed again, replaced, cancelled) the copy is kept on
 * the personnel file and noted on the contract, never lost. Returns the copy's document id.
 */
export async function fileSignedContract(id: number, file: { buffer: Buffer; name: string }, by: number, note: string) {
  const first = await load(id);
  const e = await one<{ first_name: string; last_name: string }>("select first_name, last_name from employees where id = $1", [first.employee_id]);
  const person = `${e?.first_name ?? ""} ${e?.last_name ?? ""}`.trim();
  const docId = await fileDocument({
    ownerType: "employee",
    ownerId: first.employee_id,
    category: "contract",
    filename: `${fileName(first, person, " SIGNED")}.pdf`,
    data: file.buffer,
    mime: "application/pdf",
    sensitive: true,
    userId: by,
  });
  let freeze = false;
  try {
    freeze = await tx(async (cl) => {
      const c = await load(id, cl, true);
      if (c.status === "draft" || c.status === "sent") {
        await cl.query("update employment_contracts set status = 'signed', signed_document_id = $2, updated_at = now() where id = $1", [id, docId]);
        await recordEvent(cl, { contractId: id, by, action: "status", from: c.status, to: "signed", note: `${note} · Signed copy filed` });
        return c.status === "draft" && !!c.template_key;
      }
      const signedThenEnded =
        c.status === "ended" &&
        (await cl.query("select 1 from contract_events where contract_id = $1 and action = 'status' and to_status = 'ended' and from_status in ('signed','active')", [id])).rowCount! > 0;
      if ((c.status === "signed" || c.status === "active" || signedThenEnded) && !c.signed_document_id) {
        await cl.query("update employment_contracts set signed_document_id = $2, updated_at = now() where id = $1", [id, docId]);
        await recordEvent(cl, { contractId: id, by, action: "signed_copy", note: `${note} · Signed copy filed` });
        return false;
      }
      await recordEvent(cl, { contractId: id, by, action: "signed_copy", note: `${note} · A signed copy came back for this ${label(c.status).toLowerCase()} contract; it is on the personnel file` });
      return false;
    });
  } catch (err) {
    await q("delete from documents where id = $1", [docId]).catch(() => {});
    throw err;
  }
  if (freeze) await freezeSent(id, by);
  return docId;
}

/** Add the signed copy later, to a contract already marked signed or active (or one of those that ended when the employee left). */
contractsRouter.post("/contracts/:id/signed-copy", requireCap("team.edit"), upload.single("file"), async (req, res) => {
  const id = idParam(req);
  const c = await load(id);
  const { reason } = parse(z.object({ reason: z.string().trim().max(500).optional() }), req.body ?? {});
  // one that ended when the employee left still takes its signed copy, if it had been signed
  const signedThenEnded =
    c.status === "ended" &&
    !!(await one("select 1 from contract_events where contract_id = $1 and action = 'status' and to_status = 'ended' and from_status in ('signed','active')", [id]));
  if (c.status !== "signed" && c.status !== "active" && !signedThenEnded) throw new HttpError(409, "Mark the contract as signed first.");
  // a signed copy on file is evidence: replacing it (e.g. the wrong file was uploaded) is for a Director or the
  // Senior Manager, with a reason, and the earlier copy stays on the employee's file
  if (c.signed_document_id) {
    if (!["senior_manager", "director"].includes(req.user!.role)) throw new HttpError(403, "A signed copy is already on file. Only a Director or the Senior Manager can replace it, with a reason.");
    if (!reason || reason.length < 5) throw new HttpError(400, "Say why the signed copy on file is being replaced.");
  }
  if (!req.file) throw new HttpError(400, "Choose the signed copy to upload.");
  if (!ALLOWED_MIME.has(req.file.mimetype)) throw new HttpError(400, "Upload the signed copy as a PDF, Word document or photo.");
  const e = await one<{ first_name: string; last_name: string }>("select first_name, last_name from employees where id = $1", [c.employee_id]);
  const ext = (/\.[a-z0-9]{2,5}$/i.exec(req.file.originalname)?.[0] ?? "").toLowerCase();
  const docId = await fileDocument({
    ownerType: "employee",
    ownerId: c.employee_id,
    category: "contract",
    filename: `${fileName(c, `${e?.first_name ?? ""} ${e?.last_name ?? ""}`.trim(), " SIGNED")}${ext}`,
    data: req.file.buffer,
    mime: req.file.mimetype,
    sensitive: true,
    userId: req.user!.id,
  });
  try {
    await tx(async (cl) => {
      if (c.signed_document_id) await cl.query("select set_config('puriflow.replace_signed_copy', 'on', true)");
      await cl.query("update employment_contracts set signed_document_id = $2, updated_at = now() where id = $1", [id, docId]);
      await recordEvent(cl, {
        contractId: id,
        by: req.user!.id,
        action: "signed_copy",
        note: c.signed_document_id ? `Signed copy replaced (the earlier copy stays on the employee's file): ${reason}` : "Signed copy uploaded",
      });
    });
  } catch (err) {
    await q("delete from documents where id = $1", [docId]).catch(() => {});
    throw err;
  }
  await audit(req, "contract.signed_copy", "contract", id, { documentId: docId });
  res.json({ ok: true, documentId: docId });
});

/** The contract as a PDF (from its Word file), for viewing or sending. */
contractsRouter.get("/contracts/:id/pdf", requireCap("team"), async (req: Request, res) => {
  const c = await load(idParam(req));
  assertCanSeeAll(contractValues(c), capsOf(req), req.user);
  const e = await one<{ first_name: string; last_name: string }>("select first_name, last_name from employees where id = $1", [c.employee_id]);
  const name = `${e?.first_name ?? ""} ${e?.last_name ?? ""}`.trim();
  const sign = req.query.sign === "1";
  // preparing a draft for signing: the pages as they will be sent (only the team who may send it)
  const asSent = req.query.preview === "sent" && can(req.user, "team.edit");
  const pdf = await contractPdf(c, req.user!.id, sign ? name : undefined, { asSent });
  await audit(req, "contract.pdf", "contract", c.id, sign ? { toSign: true } : undefined);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `${req.query.inline ? "inline" : "attachment"}; filename="${fileName(c, name, c.status === "draft" ? " DRAFT" : "")}.pdf"`);
  res.setHeader("Cache-Control", "no-store");
  res.end(pdf);
});

/** Create the Word document from the contract's values, file it on the employee and download it. */
contractsRouter.post("/contracts/:id/document", requireCap("team.edit"), async (req: Request, res) => {
  const c = await load(idParam(req));
  assertCanSeeAll(contractValues(c), capsOf(req), req.user);
  if (c.status !== "draft" && c.document_id) {
    // a sent, signed or active contract never changes: give back the copy already filed
    return void res.json({ documentId: c.document_id, existed: true });
  }
  const out = await generateDocument(c, req.user!.id);
  await audit(req, "contract.generated", "contract", c.id, { documentId: out.documentId });
  res.json({ documentId: out.documentId, existed: false });
});
