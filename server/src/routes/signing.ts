// Documents sent to an employee to sign online through Puriflow Forms (the owner, 1 Nov 2026), and the signed copies
// coming back. HR's browser makes the Forms links itself (the document is encrypted on the device, with a key that is
// only in the link), so the server here only lists what can be sent, keeps a record of each link (sealed), matches a
// signed copy in the inbox to what was sent, and files it on the employee.
import { Router, type Request } from "express";
import { z } from "zod";
import { db, one, q, tx } from "../db.js";
import { decryptBuffer, seal, unseal } from "../crypto.js";
import { HttpError, idParam, parse } from "../http.js";
import { can, lockedError, mayUnlock, protectedRefusal, requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { CATEGORIES, saveDocument, upload } from "../documents.js";
import { hrForm } from "../../../shared/hrforms.js";
import { documentFileDifferences, letterValues, placeholderLabel } from "../../../shared/team.js";
import { layoutKey, rememberable, type Box } from "../../../shared/signing.js";
import { fmtAmount, fmtLongDate } from "../../../shared/team.js";
import { loadLetterhead } from "../docs/letterhead.js";
import { queueOnUpload } from "../ai/cvqueue.js";
import { findBoxes } from "../ai/signingboxes.js";
import { pdfText } from "../ai/documents.js";
import { correctLetter, fileValuesFor, latestLetters, syncDraftContracts, syncLetters } from "../team/filesync.js";
import { fileSignedContract, freezeSent, markSentIn } from "./contracts.js";
import { employeeDetailsRequest, employeeUploadRequest } from "./docrequests.js";
import { REPRESENTATIVE_FIELDS, contractValues } from "../team/contracts.js";
import { capsOf, employeeSource, loadCandidateOffer, loadCompany, loadTemplate, type EmpRow, type Runner } from "../team/letters.js";
import { moveStage } from "../pipeline.js";
import { PROBATION_TEMPLATE, letterGroup, newestOfEach } from "../../../shared/probation.js";

export const signingRouter = Router();

/** layoutKey: where HR's boxes for this kind of document are remembered (shared/signing.ts). */
type Option = {
  kind: "contract" | "hrdoc" | "letter" | "file" | "form";
  refId: number;
  title: string;
  detail: string;
  ticked: boolean;
  missing?: string[];
  layoutKey: string;
  /** details the document shows that the employee file now has differently (a letter made before the file was corrected) */
  differs?: string[];
  /** a Day-to-Day Probation Agreement: its terms, for the message that goes with it */
  brief?: ProbationBrief;
  /** the accountants' Employee Particulars: goes as the details link, which fills every box of it */
  viaDetails?: boolean;
};

const particularsSeen = new Map<number, boolean>();
/**
 * Is this company form the accountants' Employee Particulars (the owner, 24 Nov 2026: sent as a PDF it came back
 * without the date of birth, ID and tax numbers: those are rows of one-letter boxes)? Its title, or the form's own words.
 */
async function isParticularsForm(title: string, documentId: number | null) {
  if (/employee particulars/i.test(title)) return true;
  if (!documentId) return false;
  if (!particularsSeen.has(documentId)) {
    const d = await one<{ data: Buffer }>("select data from documents where id = $1", [documentId]);
    const text = d ? await pdfText(decryptBuffer(d.data)).then((r) => r.text).catch(() => "") : "";
    particularsSeen.set(documentId, /employee\s+particulars/i.test(text) && /income\s+tax/i.test(text));
  }
  return particularsSeen.get(documentId)!;
}

type ProbationBrief = { position: string; startDate: string; probationPeriod: string; reviewDate: string; dailyRate: string; monthlySalary: string };
/**
 * The terms of a Day-to-Day Probation Agreement as the letter was made (the owner, 24 Nov 2026: the message briefs them
 * on the terms). The pay figures only for people who see pay; otherwise HR fills them in.
 */
function probationBrief(req: Request, templateKey: string | null, valuesEnc: string | null): ProbationBrief | undefined {
  if (templateKey !== PROBATION_TEMPLATE) return undefined;
  const v = unseal<Record<string, string>>(valuesEnc) ?? {};
  const pay = can(req.user, "pay");
  return {
    position: v.Position ?? "",
    startDate: v["Start date"] ?? "",
    probationPeriod: v["Probation period"] ?? "",
    reviewDate: v["Review date"] ?? "",
    dailyRate: pay ? (v["Daily rate"] ?? "") : "",
    monthlySalary: pay ? (v["Monthly salary"] ?? "") : "",
  };
}

/**
 * Files in a personnel file that can go out to sign as they are (the owner, 10 Nov 2026, asked: "any PDF in the file"):
 * a PDF or Word file of these kinds that isn't already a contract's, an HR document's or a letter's (those go as their
 * own record, above) and isn't an older version. Never an ID, a payslip or a certificate.
 */
const SIGNABLE = ["contract", "letter", "undertaking", "duties", "appointment", "verification", "supporting", "sponsorship", "review", "warning", "final_warning", "disciplinary", "grievance", "termination", "other"];

/** Filled in by the employee on the copy they sign (docs/wordpdf.ts), or never needed before sending. */
const EMPLOYEE_GIVES = new Set(["ID number", "Residential address", "Cell number", "Email address", "SARS tax number", "Bank, account number, branch code", "Place", "Day", "Month", "YY", "Employee initials", "Representative signature"]);

/** The employer's details still blank in a contract: sending it would show the employee "[Amount]". */
async function missingInContract(templateKey: string | null, valuesEnc: string | null) {
  if (!templateKey) return [];
  const tpl = await loadTemplate(templateKey);
  if (!tpl) return [];
  const values = contractValues({ values_enc: valuesEnc } as Parameters<typeof contractValues>[0]);
  const blank = (tpl.placeholders ?? []).filter((k) => !EMPLOYEE_GIVES.has(k) && !/^Duty \d+$/.test(k) && !(values[k] ?? "").trim());
  // the representative's name, designation and initials come from choosing who signs for Puriflow
  const rep = blank.some((k) => (REPRESENTATIVE_FIELDS as readonly string[]).includes(k));
  return [...(rep ? ["Who signs for Puriflow"] : []), ...blank.filter((k) => !(REPRESENTATIVE_FIELDS as readonly string[]).includes(k)).map((k) => placeholderLabel(k))];
}

/** What can be sent to an employee to sign: the contract being sent, finalised forms and letters (latest versions). */
signingRouter.get("/employees/:id/to-sign", requireCap("team"), async (req, res) => {
  const id = idParam(req);
  const e = await one<{
    id: number;
    first_name: string;
    last_name: string;
    phone: string | null;
    email: string | null;
    job_title: string | null;
    status: string;
    start_date: string | null;
    employee_no: string | null;
    department: string | null;
    branch: string | null;
    salary_enc: string | null;
  }>("select id, first_name, last_name, phone, email, job_title, status, start_date, employee_no, department, branch, salary_enc from employees where id = $1", [id]);
  if (!e) throw new HttpError(404, "Employee not found");
  const contracts = (
    await q<{ id: number; title: string; version: number; status: string; template_key: string | null; values_enc: string | null }>(
      `select id, title, version, status, template_key, values_enc from employment_contracts
        where employee_id = $1 and status in ('draft', 'sent') and template_key is not null order by id desc`,
      [id],
    )
  ).rows;
  const forms = (
    await q<{ id: number; kind: string; title: string; version: number }>(
      "select id, kind, title, version from hr_documents where employee_id = $1 and status = 'final' order by finalised_at desc nulls last, id desc",
      [id],
    )
  ).rows;
  const files = (
    await q<{ id: number; category: string; filename: string; sensitive: boolean }>(
      `select d.id, d.category, d.filename, d.sensitive from documents d
        where d.owner_type = 'employee' and d.owner_id = $1 and d.category = any($2)
          and (d.mime = 'application/pdf' or d.mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
          and not exists (select 1 from employment_contracts c where c.document_id = d.id or c.signed_document_id = d.id)
          and not exists (select 1 from hr_documents h where h.docx_document_id = d.id or h.pdf_document_id = d.id)
          and not exists (select 1 from generated_letters g where g.document_id = d.id)
          and not exists (select 1 from signing_items s where s.signed_document_id = d.id)
        order by d.uploaded_at desc limit 30`,
      [id, SIGNABLE],
    )
  ).rows.filter((f) => (!f.sensitive || can(req.user, "sensitive")) && (!CATEGORIES[f.category]?.hrOnly || can(req.user, "team.edit")));
  // company forms to fill in (the payroll form): ticked for a new employee until one has come back
  const companyForms = (
    await q<{ id: number; title: string; category: string; for_new: boolean; returned: boolean; document_id: number | null }>(
      `select f.id, f.title, f.category, f.for_new, f.document_id,
              exists (select 1 from documents d where d.owner_type = 'employee' and d.owner_id = $1 and d.category = f.category) as returned
         from company_forms f where f.active and f.document_id is not null order by f.title`,
      [id],
    )
  ).rows;
  const particulars = new Set<number>();
  for (const f of companyForms) if (await isParticularsForm(f.title, f.document_id)) particulars.add(f.id);
  const isNew = !!e.start_date && Date.now() - new Date(e.start_date).getTime() < 90 * 86_400_000;
  const letters = (
    await q<{ id: number; title: string; version: number; template_key: string; values_enc: string | null }>(
      `select distinct on (family_id) id, title, version, template_key, values_enc from generated_letters
        where owner_type = 'employee' and owner_id = $1 order by family_id, version desc, id desc`,
      [id],
    )
  ).rows.sort((a, b) => b.id - a.id);
  // only the newest of each letter (the owner, 24 Nov 2026: a new probation agreement and the old one were both ticked)
  letters.splice(0, letters.length, ...newestOfEach(letters));
  // a letter or contract made before the file changed says what the file no longer does: shown before it goes out
  const caps = capsOf(req);
  const row = await one<EmpRow>("select * from employees where id = $1", [id]);
  const fresh = row ? letterValues(employeeSource(row, caps), await loadCompany()) : {};
  const shownBy = new Map(
    (
      await q<{ key: string; placeholders: string[] }>("select key, placeholders from doc_templates where key = any($1)", [
        [...new Set([...letters.map((l) => l.template_key), ...contracts.map((c) => c.template_key).filter((k): k is string => !!k)])],
      ])
    ).rows.map((t) => [t.key, t.placeholders]),
  );
  const differs = (valuesEnc: string | null, templateKey: string | null) => {
    const vals = unseal<Record<string, string>>(valuesEnc);
    if (!vals || !row) return undefined;
    const shown = templateKey ? shownBy.get(templateKey) : null;
    const d = documentFileDifferences(vals, fresh, caps, shown?.length ? shown : null).map(placeholderLabel);
    return d.length ? [...new Set(d)] : undefined;
  };
  // the owner's new-employee pack: the contract, the Duties & Responsibilities and the Letter of Employment, each
  // ticked only until it has been sent (the owner's review, 16 Nov 2026: sending again made duplicate links)
  const sentAlready = new Set(
    (await q<{ k: string }>("select kind || ':' || ref_id as k from signing_items where employee_id = $1", [id])).rows.map((r) => r.k),
  );
  const unsent = (kind: string, ref: number) => !sentAlready.has(`${kind}:${ref}`);
  const options: Option[] = [
    ...(await Promise.all(
      contracts.map(async (c, i) => {
        const missing = await missingInContract(c.template_key, c.values_enc);
        return {
          kind: "contract" as const,
          refId: c.id,
          title: c.title,
          detail: `v${c.version} · ${c.status}`,
          ticked: i === 0 && !missing.length && unsent("contract", c.id),
          missing,
          layoutKey: layoutKey("contract", c.template_key ?? c.id),
          differs: differs(c.values_enc, c.template_key),
        };
      }),
    )),
    ...forms.map((f) => ({
      kind: "hrdoc" as const,
      refId: f.id,
      title: f.title,
      detail: `${hrForm(f.kind)?.label ?? "Form"} · v${f.version}`,
      ticked: f.kind === "duties_responsibilities" && f.id === forms.find((x) => x.kind === "duties_responsibilities")?.id && unsent("hrdoc", f.id),
      layoutKey: layoutKey("hrdoc", f.kind),
    })),
    ...letters.map((l) => ({
      kind: "letter" as const,
      refId: l.id,
      title: l.title,
      detail: `Letter · v${l.version}`,
      ticked: /letter of employment/i.test(l.title) && l.id === letters.find((x) => /letter of employment/i.test(x.title))?.id && unsent("letter", l.id),
      layoutKey: layoutKey("letter", l.template_key),
      differs: differs(l.values_enc, l.template_key),
      brief: probationBrief(req, l.template_key, l.values_enc),
    })),
    ...companyForms.map((f) => ({
      kind: "form" as const,
      refId: f.id,
      title: f.title,
      detail: f.returned ? "Form to fill in · one is on file" : "Form to fill in",
      ticked: f.for_new && isNew && !f.returned,
      layoutKey: layoutKey("form", f.id),
      ...(particulars.has(f.id) ? { viaDetails: true } : {}),
    })),
    ...files.map((f) => ({
      kind: "file" as const,
      refId: f.id,
      title: f.filename.replace(/\.(pdf|docx)$/i, ""),
      detail: `${CATEGORIES[f.category]?.label ?? "File"} · uploaded`,
      ticked: false,
      layoutKey: layoutKey("file", f.id),
    })),
  ];
  // what HR's own boxes can be filled with from the file ("Me, now" boxes: the employer, the start date, the salary…)
  const head = await loadLetterhead().catch(() => null);
  const salary = can(req.user, "pay") ? unseal<number>(e.salary_enc) : null;
  const fileValues: Record<string, string> = Object.fromEntries(
    Object.entries({
      Employer: head ? `${head.legalName}${head.tradingName ? ` t/a ${head.tradingName}` : ""}` : "",
      "Employee full name": `${e.first_name} ${e.last_name}`.trim(),
      Surname: e.last_name,
      "First names": e.first_name,
      "Employee number": e.employee_no ?? "",
      "Job title": e.job_title ?? "",
      Department: e.department ?? "",
      Branch: e.branch ?? "",
      "Start date": e.start_date ? fmtLongDate(e.start_date) : "",
      "Gross monthly salary": salary != null ? `R${fmtAmount(salary)}` : "",
    }).filter(([, v]) => v),
  );
  res.json({
    employee: { id: e.id, firstName: e.first_name, lastName: e.last_name, phone: e.phone, email: e.email, position: e.job_title, status: e.status },
    fileValues,
    options,
    sent: await sentFor(req, id),
  });
});

/** What was sent. The links open the documents, so only people who send them see them (not a view-only role). */
async function sentFor(req: Request, employeeId: number, owner: "employee" | "candidate" = "employee") {
  const { rows } = await q<{ id: number; kind: string; ref_id: number; title: string; link_enc: string | null; sent_at: Date; sent_by_name: string | null; filed_at: Date | null; signed_document_id: number | null; cancelled_at: Date | null; expires_at: Date | null; returned_at: Date | null }>(
    `select s.id, s.kind, s.ref_id, s.title, s.link_enc, s.sent_at, u.name as sent_by_name, s.filed_at, s.signed_document_id, s.cancelled_at, s.expires_at, s.returned_at
       from signing_items s left join users u on u.id = s.sent_by where ${owner === "candidate" ? "s.candidate_id" : "s.employee_id"} = $1 order by s.sent_at desc, s.id limit 100`,
    [employeeId],
  );
  const mayOpen = can(req.user, "team.edit");
  return rows.map(({ link_enc, ...r }) => ({ ...r, link: mayOpen && link_enc ? unseal<string>(link_enc) : null }));
}

/**
 * What can be sent to a candidate to sign (the owner, 16 Nov 2026: "if I add a new candidate and I want to send the
 * trial probation quickly … get the link, send, done"): their letters (the newest version of each) and files on their
 * candidate file. The response has the employee route's shape (`employee` is the person) so one window sends both.
 */
signingRouter.get("/candidates/:id/to-sign", requireCap("team"), async (req, res) => {
  if (!can(req.user, "recruit")) throw new HttpError(403, "You don't have access to candidates");
  const id = idParam(req);
  const c = await loadCandidateOffer(id);
  if (!c) throw new HttpError(404, "Candidate not found");
  await refuseIfEmployee(id);
  const letters = (
    await q<{ id: number; title: string; version: number; template_key: string; values_enc: string | null }>(
      `select distinct on (family_id) id, title, version, template_key, values_enc from generated_letters
        where owner_type = 'candidate' and owner_id = $1 order by family_id, version desc, id desc`,
      [id],
    )
  ).rows.sort((a, b) => b.id - a.id);
  letters.splice(0, letters.length, ...newestOfEach(letters));
  const files = (
    await q<{ id: number; category: string; filename: string; sensitive: boolean }>(
      `select d.id, d.category, d.filename, d.sensitive from documents d
        where d.owner_type = 'candidate' and d.owner_id = $1 and d.category = any($2)
          and (d.mime = 'application/pdf' or d.mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
          and not exists (select 1 from generated_letters g where g.document_id = d.id)
          and not exists (select 1 from signing_items s where s.signed_document_id = d.id)
        order by d.uploaded_at desc limit 30`,
      [id, SIGNABLE],
    )
  ).rows.filter((f) => !f.sensitive || can(req.user, "sensitive"));
  const sentAlready = new Set(
    (await q<{ ref_id: number }>("select ref_id from signing_items where candidate_id = $1 and kind = 'letter'", [id])).rows.map((r) => Number(r.ref_id)),
  );
  const options: Option[] = [
    ...letters.map((l, i) => ({
      kind: "letter" as const,
      refId: l.id,
      title: l.title,
      detail: `Letter · v${l.version}`,
      ticked: i === 0 && !sentAlready.has(l.id),
      layoutKey: layoutKey("letter", l.template_key),
      brief: probationBrief(req, l.template_key, l.values_enc),
    })),
    ...files.map((f) => ({
      kind: "file" as const,
      refId: f.id,
      title: f.filename.replace(/\.(pdf|docx)$/i, ""),
      detail: `${CATEGORIES[f.category]?.label ?? "File"} · uploaded`,
      ticked: false,
      layoutKey: layoutKey("file", f.id),
    })),
  ];
  const head = await loadLetterhead().catch(() => null);
  const position = c.role_title ?? c.vacancy_title;
  const fileValues: Record<string, string> = Object.fromEntries(
    Object.entries({
      Employer: head ? `${head.legalName}${head.tradingName ? ` t/a ${head.tradingName}` : ""}` : "",
      "Employee full name": `${c.first_name} ${c.last_name}`.trim(),
      Surname: c.last_name,
      "First names": c.first_name,
      "Job title": position ?? "",
    }).filter(([, v]) => v),
  );
  res.json({
    employee: { id: c.id, firstName: c.first_name, lastName: c.last_name, phone: c.phone, email: c.email, position, status: "candidate" },
    fileValues,
    options,
    sent: await sentFor(req, id, "candidate"),
  });
});

const LINK = /^https?:\/\/[a-z0-9.-]+(:\d+)?\/\?r=[A-Za-z0-9_-]{8,64}#k=[A-Za-z0-9_-]{20,64}$/;

/** Records the links made for an employee or a candidate (one per document). */
signingRouter.post("/signing", requireCap("team.edit"), async (req, res) => {
  const b = parse(
    z.object({
      employeeId: z.number().int().positive().optional(),
      candidateId: z.number().int().positive().optional(),
      items: z
        .array(
          z.object({
            kind: z.enum(["contract", "hrdoc", "letter", "file", "form"]),
            refId: z.number().int().positive(),
            title: z.string().trim().min(1).max(200),
            rid: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
            linkId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
            link: z.string().max(400).regex(LINK, "That isn't a Puriflow Forms link."),
            /** when Forms stops opening it (a week) */
            expiresAt: z.string().datetime({ offset: true }).optional(),
          }),
        )
        .min(1)
        .max(10),
      /** draft contracts among the items: marked sent with the links, in the same transaction */
      markSent: z.array(z.number().int().positive()).max(10).optional(),
      /** documents asked for with the links: the upload link, made in the same transaction */
      ask: z.array(z.string().max(40)).max(20).optional(),
      /** the accountants' particulars ticked: the details link goes instead of an upload link (it asks for those too) */
      details: z.boolean().optional(),
    }),
    req.body,
  );
  if (!b.employeeId === !b.candidateId) throw new HttpError(400, "Choose an employee or a candidate.");
  if (b.candidateId) return void res.json(await sendToCandidate(req, b.candidateId, b.items));
  const employeeId = b.employeeId!;
  if (!(await one("select 1 from employees where id = $1", [employeeId]))) throw new HttpError(404, "Employee not found");
  // each document is this employee's
  for (const it of b.items) {
    const mine =
      it.kind === "contract"
        ? await one("select 1 from employment_contracts where id = $1 and employee_id = $2", [it.refId, employeeId])
        : it.kind === "hrdoc"
          ? await one("select 1 from hr_documents where id = $1 and employee_id = $2", [it.refId, employeeId])
          : it.kind === "letter"
            ? await one("select 1 from generated_letters where id = $1 and owner_type = 'employee' and owner_id = $2", [it.refId, employeeId])
            : true;
    if (!mine) throw new HttpError(404, `“${it.title}” isn't in this personnel file.`);
  }
  for (const cid of b.markSent ?? []) if (!b.items.some((i) => i.kind === "contract" && i.refId === cid)) throw new HttpError(400, "Only a contract being sent can be marked sent.");
  for (const it of b.items.filter((i) => i.kind === "form")) {
    const f = await one<{ title: string; document_id: number | null }>("select title, document_id from company_forms where id = $1 and active", [it.refId]);
    if (!f) throw new HttpError(404, "That form isn't in Settings any more.");
    if (await isParticularsForm(f.title, f.document_id)) throw new HttpError(400, `${f.title} goes as the details link, so every box of it is filled. Reload Send for signing.`);
  }
  // a file sent as it is: this employee's, and one this person may open
  for (const it of b.items.filter((i) => i.kind === "file")) {
    const d = await one<{ sensitive: boolean }>("select sensitive from documents where id = $1 and owner_type = 'employee' and owner_id = $2", [it.refId, b.employeeId]);
    if (!d) throw new HttpError(404, "That file isn't in this personnel file.");
    if (d.sensitive && !can(req.user, "sensitive")) throw protectedRefusal(req.user, "Only Directors and HR Managers can send protected files.");
  }
  // All or nothing (the owner's review, 16 Nov 2026): the upload link, the contracts marked sent and the record of
  // the links happen together, or none of them does. The Forms links were made first and are only sent once this
  // succeeds, so a failure leaves nothing half done.
  const { upload: uploadLink, freeze } = await tx(async (cl) => {
    const upload = b.details ? await employeeDetailsRequest(cl, req, employeeId, b.ask ?? []) : b.ask?.length ? await employeeUploadRequest(cl, req, employeeId, b.ask) : null;
    const freeze: number[] = [];
    for (const cid of b.markSent ?? []) if (await markSentIn(cl, cid, employeeId, req.user!.id, "Sent to sign online (Puriflow Forms)")) freeze.push(cid);
    await retireOlderLetters(cl, "employee", employeeId, b.items);
    for (const it of b.items)
      await cl.query(
        "insert into signing_items (employee_id, kind, ref_id, title, rid, link_id, link_enc, sent_by, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8, coalesce($9::timestamptz, now() + interval '7 days'))",
        [employeeId, it.kind, it.refId, it.title, it.rid, it.linkId, seal(it.link), req.user!.id, it.expiresAt ?? null],
      );
    return { upload, freeze };
  });
  for (const cid of b.markSent ?? []) await audit(req, "contract.status", "contract", cid, { to: "sent", by: "Send for signing" });
  if (uploadLink) await audit(req, "employee.documents_requested", "employee", employeeId, { wanted: uploadLink.wanted });
  await audit(req, "signing.sent", "employee", employeeId, { documents: b.items.map((i) => `${i.kind}:${i.refId}`) });
  const warnings: string[] = [];
  for (const cid of freeze) {
    const w = await freezeSent(cid, req.user!.id);
    if (w) warnings.push(w);
  }
  res.json({ ok: true, sent: await sentFor(req, employeeId), upload: uploadLink, warnings });
});

/**
 * Once hired, a candidate is sent documents as the employee (the owner's review, 16 Nov 2026: a link sent from the
 * candidate side after the hire came back to the candidate file, never the employee's).
 */
export async function refuseIfEmployee(candidateId: number) {
  const e = await one<{ id: number; first_name: string }>("select id, first_name from employees where candidate_id = $1 order by id limit 1", [candidateId]);
  if (e) throw new HttpError(409, `${e.first_name} is an employee now: send it from their employee file.`, { employeeId: e.id });
}

/** A candidate's letters and files (only theirs) sent to sign. */
/**
 * A newer letter going out replaces the older one's link (the owner, 24 Nov 2026: "only the latest versions must be
 * sent"): an older one of the same letter still out (not filed, not sent back) is marked replaced, so a copy signed on
 * it isn't filed as the signed one, and nothing chases it.
 */
async function retireOlderLetters(cl: Runner, ownerType: "employee" | "candidate", ownerId: number, items: { kind: string; refId: number }[]) {
  for (const it of items.filter((i) => i.kind === "letter")) {
    const me = (await cl.query<{ template_key: string; family_id: number }>("select template_key, family_id from generated_letters where id = $1", [it.refId])).rows[0];
    if (!me) continue;
    const older = (
      await cl.query<{ id: number; template_key: string }>(
        "select id, template_key from generated_letters where owner_type = $1 and owner_id = $2 and id < $3",
        [ownerType, ownerId, it.refId],
      )
    ).rows.filter((g) => letterGroup(g.template_key) === letterGroup(me.template_key)).map((g) => g.id);
    if (!older.length) continue;
    await cl.query(
      `update signing_items set returned_at = now(), return_note = 'Replaced by a newer version'
        where kind = 'letter' and ref_id = any($1) and filed_at is null and returned_at is null`,
      [older],
    );
  }
}

async function sendToCandidate(req: Request, candidateId: number, items: { kind: string; refId: number; title: string; rid: string; linkId: string; link: string; expiresAt?: string }[]) {
  if (!can(req.user, "recruit")) throw new HttpError(403, "You don't have access to candidates");
  if (!(await one("select 1 from candidates where id = $1", [candidateId]))) throw new HttpError(404, "Candidate not found");
  await refuseIfEmployee(candidateId);
  for (const it of items) {
    if (it.kind === "letter") {
      if (!(await one("select 1 from generated_letters where id = $1 and owner_type = 'candidate' and owner_id = $2", [it.refId, candidateId]))) throw new HttpError(404, "That letter isn't on this candidate's file.");
    } else if (it.kind === "file") {
      const d = await one<{ sensitive: boolean }>("select sensitive from documents where id = $1 and owner_type = 'candidate' and owner_id = $2", [it.refId, candidateId]);
      if (!d) throw new HttpError(404, "That file isn't on this candidate's file.");
      if (d.sensitive && !can(req.user, "sensitive")) throw protectedRefusal(req.user, "Only Directors and HR Managers can send protected files.");
    } else throw new HttpError(400, "A candidate can be sent letters and files to sign.");
  }
  await tx(async (cl) => {
    await retireOlderLetters(cl, "candidate", candidateId, items);
    for (const it of items)
      await cl.query(
        "insert into signing_items (candidate_id, kind, ref_id, title, rid, link_id, link_enc, sent_by, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8, coalesce($9::timestamptz, now() + interval '7 days'))",
        [candidateId, it.kind, it.refId, it.title, it.rid, it.linkId, seal(it.link), req.user!.id, it.expiresAt ?? null],
      );
  });
  await audit(req, "signing.sent", "candidate", candidateId, { documents: items.map((i) => `${i.kind}:${i.refId}`) });
  // the offer out for signing: Offer sent (the owner, 23 Nov 2026; forward only, never back from a later stage)
  if (await isOffer(items.filter((i) => i.kind === "letter").map((i) => i.refId)))
    await moveStage(candidateId, "offer_sent", { by: req.user!.id, automatic: true, note: "The offer was sent for signing" });
  return { ok: true, sent: await sentFor(req, candidateId, "candidate") };
}

/** Signed copies in the inbox matched to what was sent: by the request id each link carries. */
signingRouter.post("/signing/match", requireCap("team"), async (req, res) => {
  const { rids } = parse(z.object({ rids: z.array(z.string().max(64)).max(500) }), req.body);
  if (!rids.length) return res.json({ items: [] });
  const { rows } = await q(
    `-- sent to an employee, or to a candidate (on the employee once they're hired: filed there)
     select s.id, s.rid, s.kind, s.ref_id, s.title, s.employee_id, case when s.employee_id is null then s.candidate_id end as candidate_id,
            coalesce(e.first_name, c.first_name) as first_name, coalesce(e.last_name, c.last_name) as last_name, s.filed_at, s.signed_document_id,
            s.returned_at, s.link_id
       from signing_items s left join employees e on e.id = s.employee_id left join candidates c on c.id = s.candidate_id where s.rid = any($1)
     union all
     -- a candidate's details and documents (routes/candidaterequests.ts); on the employee once they're hired
     select r.id, r.rid, 'candidate', r.candidate_id, 'Personal details and documents', r.employee_id, case when r.employee_id is null then r.candidate_id end,
            coalesce(e.first_name, c.first_name), coalesce(e.last_name, c.last_name), r.filed_at, r.document_id, r.returned_at, r.link_id
       from candidate_requests r join candidates c on c.id = r.candidate_id left join employees e on e.id = r.employee_id where r.rid = any($1)`,
    [rids],
  );
  // a candidate's name only for people with access to candidates
  const mayRecruit = can(req.user, "recruit");
  res.json({ items: rows.filter((r: { candidate_id: number | null }) => mayRecruit || !r.candidate_id) });
});

/**
 * A copy that came back incomplete is sent back to be corrected (the owner, 16 Nov 2026: Joy's contract came back
 * signed but undated): it isn't filed, its link is stopped in Forms by HR's browser, and a new link goes out with the
 * note. Returns what the browser needs to stop the old link and send the new one.
 */
signingRouter.post("/signing/:id/return", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const { note } = parse(z.object({ note: z.string().trim().min(3, "Say what to correct.").max(500) }), req.body);
  const s = await one<{ employee_id: number | null; candidate_id: number | null; filed_at: Date | null }>("select employee_id, candidate_id, filed_at from signing_items where id = $1", [id]);
  if (!s) throw new HttpError(404, "That document wasn't sent from HR.");
  if (!s.employee_id && !can(req.user, "recruit")) throw new HttpError(403, "You don't have access to candidates");
  if (s.filed_at) throw new HttpError(409, "It's already filed.");
  const r = await one<{ link_id: string | null; kind: string; ref_id: number }>(
    "update signing_items set returned_at = now(), return_note = $2 where id = $1 and filed_at is null returning link_id, kind, ref_id",
    [id, note],
  );
  if (!r) throw new HttpError(409, "It's already filed.");
  await audit(req, "signing.sent_back", s.employee_id ? "employee" : "candidate", s.employee_id ?? s.candidate_id, { item: id, note });
  res.json({ ok: true, linkId: r.link_id, preselect: `${r.kind}:${r.ref_id}`, employeeId: s.employee_id, candidateId: s.employee_id ? null : s.candidate_id });
});

const CATEGORY = { hrdoc: (kind: string) => hrForm(kind)?.category ?? "other", letter: () => "letter" };

/**
 * Files a signed copy on the person it was sent to: a form or letter under its kind; a contract is marked signed with
 * it in the same step (team routes/contracts.ts fileSignedContract). Once per link: the link is claimed first, so two
 * people filing at once can't make two copies, and a failure releases it to try again.
 */
signingRouter.post("/signing/:id/file", requireCap("team.edit"), upload.single("file"), async (req, res) => {
  const id = idParam(req);
  const s = await one<{ id: number; kind: string; ref_id: number; title: string; employee_id: number | null; candidate_id: number | null; filed_at: Date | null }>(
    "select id, kind, ref_id, title, employee_id, candidate_id, filed_at from signing_items where id = $1",
    [id],
  );
  if (!s) throw new HttpError(404, "That document wasn't sent from HR.");
  if (s.filed_at) throw new HttpError(409, "The signed copy is already filed.");
  if (!req.file) throw new HttpError(400, "Choose the signed copy.");
  const owner = s.employee_id ? { type: "employee" as const, id: s.employee_id } : { type: "candidate" as const, id: s.candidate_id! };
  if (owner.type === "candidate" && !can(req.user, "recruit")) throw new HttpError(403, "You don't have access to candidates");
  const claimed = await db().query("update signing_items set filed_at = now(), filed_by = $2 where id = $1 and filed_at is null", [id, req.user!.id]);
  if (!claimed.rowCount) throw new HttpError(409, "The signed copy is already filed.");
  let docId: number;
  try {
    docId = await fileSignedCopy(req, s, owner, req.file.buffer);
  } catch (err) {
    await db().query("update signing_items set filed_at = null, filed_by = null where id = $1", [id]).catch(() => {});
    throw err;
  }
  await db().query("update signing_items set signed_document_id = $2 where id = $1", [id, docId]);
  await audit(req, "signing.filed", owner.type, owner.id, { item: id, documentId: docId });
  res.json({ ok: true, documentId: docId });
});

/** The signed copy saved where it belongs; its id. */
/**
 * The offer: the Letter of Appointment and the Day-to-Day Probation Agreement (the owner, 23 Nov 2026: "Offer +
 * probation agreement"). Sent for signing, the candidate is Offer sent; its signed copy filed, Offer accepted.
 */
const OFFER_TEMPLATES = ["letter-of-appointment", PROBATION_TEMPLATE];
async function isOffer(letterIds: number[]) {
  if (!letterIds.length) return false;
  return !!(await one("select 1 from generated_letters where id = any($1) and template_key = any($2)", [letterIds, OFFER_TEMPLATES]));
}

async function fileSignedCopy(
  req: Request,
  s: { id: number; kind: string; ref_id: number; title: string },
  owner: { type: "employee" | "candidate"; id: number },
  data: Buffer,
): Promise<number> {
  if (s.kind === "contract") {
    if (owner.type !== "employee") throw new HttpError(400, "A contract is an employee's.");
    const docId = await fileSignedContract(s.ref_id, { buffer: data, name: s.title }, req.user!.id, "Signed online (Puriflow Forms)");
    await audit(req, "contract.status", "contract", s.ref_id, { to: "signed", signedCopy: true, via: "Inbox" });
    return docId;
  }
  // the signed copy is protected when the document it came from was (a letter can carry the ID number)
  const source =
    s.kind === "hrdoc"
      ? await one<{ kind: string; sensitive: boolean }>("select h.kind, coalesce(d.sensitive, false) as sensitive from hr_documents h left join documents d on d.id = h.pdf_document_id where h.id = $1", [s.ref_id])
      : s.kind === "file"
        ? await one<{ kind: string; sensitive: boolean }>("select category as kind, sensitive from documents where id = $1", [s.ref_id])
        : s.kind === "form"
          ? // a company form comes back filled in: filed under its kind, protected when that kind is (the payroll form)
            await one<{ kind: string; sensitive: boolean }>("select category as kind, true as sensitive from company_forms where id = $1", [s.ref_id])
        : await one<{ kind: string; sensitive: boolean }>("select 'letter' as kind, coalesce(d.sensitive, false) as sensitive from generated_letters g left join documents d on d.id = g.document_id where g.id = $1", [s.ref_id]);
  // an uploaded file's signed copy goes under the same kind as the file
  const category =
    s.kind === "hrdoc" ? CATEGORY.hrdoc(source?.kind ?? "") : s.kind === "file" || s.kind === "form" ? (source?.kind && source.kind in CATEGORIES ? source.kind : "other") : CATEGORY.letter();
  const docId = await saveDocument({
    ownerType: owner.type,
    ownerId: owner.id,
    category,
    filename: `${s.title} (signed).pdf`,
    mime: "application/pdf",
    data,
    userId: req.user!.id,
  });
  if (source?.sensitive) await db().query("update documents set sensitive = true where id = $1", [docId]);
  // a payroll form (or any ID, bank or tax document) is read by the AI for HR to add its details to the file
  await queueOnUpload(docId, { ownerType: owner.type, category }).catch((e) => console.warn("Reading queue failed", (e as Error).message));
  // the signed offer back: Offer accepted (forward only)
  if (s.kind === "letter" && owner.type === "candidate" && (await isOffer([s.ref_id])))
    await moveStage(owner.id, "offer_accepted", { by: req.user!.id, automatic: true, note: "The signed offer came back" });
  return docId;
}

// ---------------------------------------------------------------- documents follow the employee file (team/filesync.ts)

/**
 * Opening Send for signing first brings the employee's documents in line with the file (the owner, 12 Nov 2026:
 * "update all the existing details, so I don't have to constantly look back and forth"): draft contracts take the
 * file's details, and letters not yet sent get a corrected version. What changed is said in the window.
 */
signingRouter.post("/employees/:id/documents/sync", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  if (!(await one("select 1 from employees where id = $1", [id]))) throw new HttpError(404, "Employee not found");
  const contracts = await tx((cl) => syncDraftContracts(cl, req, id));
  const letters = await syncLetters(req, id);
  if (contracts.length) await audit(req, "contract.synced_from_file", "employee", id, { contracts });
  res.json({ contracts: contracts.length, letters });
});

/** Correct it (a letter already sent too): made again with the file's details, as its next version. */
signingRouter.post("/letters/:id/correct-from-file", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const g = await one<{ owner_type: string; owner_id: number }>("select owner_type, owner_id from generated_letters where id = $1", [id]);
  if (!g || g.owner_type !== "employee") throw new HttpError(404, "Letter not found");
  const l = (await latestLetters(g.owner_id, { sentToo: true, id }))[0];
  if (!l) throw new HttpError(409, "A newer version of this letter exists. Reload to see it.");
  const file = await fileValuesFor(req, g.owner_id);
  const r = file ? await correctLetter(req, l, file.values) : null;
  if (!r) throw new HttpError(409, "This letter already matches the employee file.");
  res.json(r);
});

// ---------------------------------------------------------------- the AI finds where to sign (a button per document)

const num = z.number().finite().min(-10).max(10_000);
signingRouter.post("/signing/find-boxes", requireCap("team.edit"), async (req, res) => {
  const b = parse(
    z.object({
      title: z.string().trim().max(200),
      pages: z
        .array(
          z.object({
            w: num,
            h: num,
            items: z.array(z.object({ t: z.string().max(400), x: num, y: num, w: num, h: num })).max(1500),
            // a page without words (a scan) as a JPEG picture
            image: z.string().regex(/^[A-Za-z0-9+/=]+$/).max(1_200_000).optional(),
          }),
        )
        .min(1)
        .max(40),
    }),
    req.body,
  );
  if (b.pages.filter((p) => p.image).length > 6) throw new HttpError(400, "The AI reads at most 6 scanned pages at a time.");
  const boxes = await findBoxes(b, { userId: req.user!.id });
  await audit(req, "signing.boxes_found", "document", null, { title: b.title, pages: b.pages.length, boxes: boxes.length });
  res.json({ boxes });
});

// ---------------------------------------------------------------- where HR's boxes go, remembered per kind of document

const KEY = /^(contract|hrdoc|letter|file|form):[\w.-]{1,120}$/;

/** The remembered boxes for these documents (as the to-sign options name them). */
signingRouter.get("/signing/layouts", requireCap("team.edit"), async (req, res) => {
  const keys = String(req.query.keys ?? "")
    .split(",")
    .filter((k) => KEY.test(k))
    .slice(0, 20);
  const rows = keys.length ? (await q<{ key: string; boxes: unknown }>("select key, boxes from signing_layouts where key = any($1)", [keys])).rows : [];
  res.json({ layouts: Object.fromEntries(rows.map((r) => [r.key, r.boxes])) });
});

const boxSchema = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/),
  kind: z.enum(["signature", "initials", "date", "text", "checkbox", "choice"]),
  who: z.enum(["her", "me", "witness"]),
  label: z.string().max(80),
  page: z.number().int().min(0).max(500),
  x: z.number().min(0).max(5000),
  y: z.number().min(0).max(5000),
  w: z.number().min(1).max(5000),
  h: z.number().min(1).max(5000),
  options: z.array(z.string().max(80)).max(10).optional(),
  value: z.union([z.string().max(200000), z.boolean()]).optional(),
  group: z.string().max(40).optional(),
  source: z.string().max(60).optional(),
});

/** Remember where the boxes went on this kind of document: the latest send's, with HR's plain text but never a signature. */
signingRouter.put("/signing/layouts/:key", requireCap("team.edit"), async (req, res) => {
  const key = String(req.params.key);
  if (!KEY.test(key)) throw new HttpError(400, "Not a document layout.");
  const { boxes } = parse(z.object({ boxes: z.array(boxSchema).max(200) }), req.body);
  await q(
    `insert into signing_layouts (key, boxes, updated_by, updated_at) values ($1, $2, $3, now())
     on conflict (key) do update set boxes = excluded.boxes, updated_by = excluded.updated_by, updated_at = now()`,
    [key, JSON.stringify(rememberable(boxes as Box[])), req.user!.id],
  );
  res.json({ ok: true });
});

/**
 * A form from the inbox that wasn't sent from HR (the new-employee details, a form sent from Puriflow Forms itself),
 * filed on the employee chosen. Marked protected when it holds ID, tax or bank details.
 */
signingRouter.post("/signing/inbox-file", requireCap("team.edit"), upload.single("file"), async (req, res) => {
  const b = parse(z.object({ employeeId: z.coerce.number().int().positive(), category: z.string().max(40), sensitive: z.enum(["0", "1"]).default("0") }), req.body);
  if (!req.file) throw new HttpError(400, "Choose the file.");
  const sensitive = b.sensitive === "1" || !!CATEGORIES[b.category]?.sensitive;
  if (sensitive && !can(req.user, "sensitive")) throw mayUnlock(req.user) ? lockedError() : protectedRefusal(req.user, "Only Directors and HR Managers can file documents with ID, tax or bank details.");
  if (!(await one("select 1 from employees where id = $1", [b.employeeId]))) throw new HttpError(404, "Employee not found");
  const docId = await saveDocument({ ownerType: "employee", ownerId: b.employeeId, category: b.category in CATEGORIES ? b.category : "other", filename: req.file.originalname, mime: "application/pdf", data: req.file.buffer, userId: req.user!.id });
  if (sensitive) await db().query("update documents set sensitive = true where id = $1", [docId]);
  await audit(req, "signing.inbox_filed", "employee", b.employeeId, { documentId: docId, category: b.category });
  // read like any ID, bank, tax or payroll document, for HR to add its details to the file
  await queueOnUpload(docId, { ownerType: "employee", category: b.category in CATEGORIES ? b.category : "other" }).catch((e) => console.warn("Reading queue failed", (e as Error).message));
  res.json({ ok: true, documentId: docId });
});

/** The contract's signed copy was filed with its status change: note it against the link. */
signingRouter.post("/signing/:id/filed", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const r = await db().query(
    `update signing_items s set filed_at = now(), filed_by = $2,
            signed_document_id = (select signed_document_id from employment_contracts where id = s.ref_id)
      where s.id = $1 and s.kind = 'contract' and s.filed_at is null returning s.employee_id`,
    [id, req.user!.id],
  );
  if (!r.rowCount) throw new HttpError(409, "Nothing to note: it's filed already, or it isn't a contract.");
  res.json({ ok: true });
});
