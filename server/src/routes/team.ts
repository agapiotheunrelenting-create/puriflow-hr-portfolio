// Employees (with a change history), hiring candidates, leave, notes & warnings, pay figures,
// and letters from Word templates.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Router, type Request } from "express";
import { z } from "zod";
import {
  EMPLOYEE_FIELDS,
  MASK,
  diffValues,
  type FieldChange,
  employeeFieldRestriction,
  daysInHours,
  noticeWeeks,
  CURRENT_CONTRACT,
  longDateToIso,
  parseSalary,
  leaveBalances,
  letterValues,
  maskChanges,
  natureOfEmployment,
  normValue,
  payTotals,
  proRataPay,
  weekSchedule,
  templateKind,
  DEFAULT_WORKING_HOURS,
  type LeaveRecord,
  type PayFigures,
  type PaySettings,
  CONTRACT_TYPE_IDS,
  LEAVE_LABELS,
  fmtLongDate,
  type LeaveType,
  STANDARD_TITLES,
} from "../../../shared/team.js";
import { saMonth, saParts, saToday } from "../../../shared/sa-time.js";
import { checkSaId, saIdProblem } from "../../../shared/said.js";
import { DETAIL_QUESTIONS, MAX_AGE, cleanAnswers, detailsName, detailsProblems } from "../../../shared/employeedetails.js";
import { one, q, tx } from "../db.js";
import { seal, unseal } from "../crypto.js";
import { syncAcademyLearner } from "../academy/routes.js";
import { PARTICULARS, rowsFor, type FileKey, type FoundForFile } from "../../../shared/onfile.js";
import { visibleExtract } from "../documents.js";
import { particularsFromFile } from "../team/particularsfromfile.js";
import { loadLetterhead } from "../docs/letterhead.js";
import { fillEmployeeParticulars } from "../team/payrollform.js";
import { HttpError, idParam, parse, queryId, MONTH } from "../http.js";
import { RELOAD, assertFresh, assertUnchanged, sinceField, wasField } from "../fresh.js";
import { can, mayUnlock, protectedRefusal, requireCap, ROLE_LABELS } from "../auth.js";
import { audit } from "../audit.js";
import { repoPath } from "../paths.js";
import { saveDocument, sealedReading, upload } from "../documents.js";
import { closeOff, isClosedOff, moveStage } from "../pipeline.js";
import { ACTIVE_STAGES, canHire } from "../../../shared/stages.js";
import {
  DOCX_MIME,
  allowedValues,
  candidateSource,
  capsOf,
  dateField,
  employeeSource,
  fileLetter,
  hasSensitiveValues,
  loadCandidateOffer,
  loadCompany,
  loadTemplate,
  nextEmployeeNo,
  offerHints,
  placeholdersOf,
  renderTemplate,
  type EmpRow,
  type Runner,
} from "../team/letters.js";
import { createContract, endContracts, reinstateContracts } from "../team/contracts.js";
import { changedDetails, fileValuesFor, syncDraftContracts, syncLetters } from "../team/filesync.js";
import { seedTemplate, uploadDraft } from "../docs/templates.js";
import { approveWording, positionsWithApprovals, probationValuesFor } from "../team/probationroles.js";
import { suggestDuties } from "../ai/probationduties.js";
import { dailyRate, dutiesText, dutyItems } from "../../../shared/probation.js";
import { createDraft } from "../docs/hrdocs.js";
import { WEEKS_PER_MONTH } from "../../../shared/probationpay.js";
import { aiEnabled } from "../ai.js";

export const teamRouter = Router();

/** The employee has at least one protected detail on file (so showing the file is a protected view). */
const hasProtected = (e: EmpRow) => !!(e.address_enc || e.id_number_enc || e.tax_number_enc || e.bank_enc || e.date_of_birth || e.emergency_contact);

function present(e: EmpRow, req: Request) {
  const sens = can(req.user, "sensitive");
  const pay = can(req.user, "pay");
  const { address_enc, id_number_enc, tax_number_enc, bank_enc, salary_enc, ...rest } = e;
  return {
    ...rest,
    date_of_birth: sens ? e.date_of_birth : e.date_of_birth ? MASK : null,
    emergency_contact: sens ? e.emergency_contact : e.emergency_contact ? MASK : null,
    address: sens ? unseal<string>(address_enc) : address_enc ? MASK : null,
    id_number: sens ? unseal<string>(id_number_enc) : id_number_enc ? MASK : null,
    tax_number: sens ? unseal<string>(tax_number_enc) : tax_number_enc ? MASK : null,
    bank: sens ? unseal<string>(bank_enc) : bank_enc ? MASK : null,
    salary: pay ? unseal<number>(salary_enc) : null,
    can: { sensitive: sens, pay, edit: can(req.user, "team.edit") },
  };
}

const empSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(40).optional(),
  dateOfBirth: dateField.optional().nullable(),
  emergencyContact: z.string().trim().max(200).optional(),
  address: z.string().trim().max(400).optional(),
  idNumber: z.string().trim().max(40).optional(),
  taxNumber: z.string().trim().max(40).optional(),
  bank: z.string().trim().max(200).optional(),
  salary: z.number().min(0).max(10_000_000).nullable().optional(),
  jobTitle: z.string().trim().max(120).optional(),
  department: z.string().trim().max(120).optional(),
  branch: z.string().trim().max(120).optional(),
  manager: z.string().trim().max(160).optional(),
  employmentType: z.string().trim().max(120).optional(),
  contractType: z.enum(CONTRACT_TYPE_IDS).nullable().optional(),
  contractTypeOther: z.string().trim().max(120).optional(),
  startDate: dateField.optional().nullable(),
  probationMonths: z.number().int().min(0).max(12).optional(),
  probationEndDate: dateField.optional().nullable(),
  contractEndDate: dateField.optional().nullable(),
  daysPerWeek: z.number().int().min(1, "Days worked a week: 1 to 7").max(7, "Days worked a week: 1 to 7").nullable().optional(),
  workingHours: z.string().trim().max(200).optional(),
  weeklyHours: z.string().trim().max(200).optional(),
  payDay: z.string().trim().max(80).optional(),
  commission: z.string().trim().max(300).optional(),
  duties: z.array(z.string().trim().max(400)).max(10).optional(),
  notes: z.string().max(5000).optional(),
});

teamRouter.get("/employees", requireCap("team"), async (req, res) => {
  const status = String(req.query.status ?? "current");
  const { rows } = await q<EmpRow>(
    `select * from employees where ($1 = 'all') or ($1 = 'current' and status <> 'left') or ($1 = 'left' and status = 'left')
      order by status = 'left', last_name, first_name`,
    [status],
  );
  if (can(req.user, "sensitive") && rows.some(hasProtected)) await audit(req, "employees.viewed_sensitive", "employee", null, { count: rows.filter(hasProtected).length });
  res.json({ employees: rows.map((e) => present(e, req)) });
});

/** Job titles (and the standard ones), departments and managers already in use, to choose from (spec §21); a new one can still be typed. */
teamRouter.get("/employees/suggestions", requireCap("team"), async (_req, res) => {
  const list = (sql: string) => `array(select distinct v from (${sql}) x where coalesce(trim(v), '') <> '' order by v limit 200)`;
  const r = await one<{ titles: string[]; departments: string[]; managers: string[] }>(
    `select ${list("select trim(job_title) v from employees union select trim(title) from job_roles union select unnest($1::text[])")} as titles,
            ${list("select trim(department) v from employees union select trim(department) from job_roles")} as departments,
            ${list("select trim(manager) v from employees union select first_name || ' ' || last_name || coalesce(' — ' || nullif(trim(job_title), ''), '') from employees where status <> 'left'")} as managers`,
    [STANDARD_TITLES],
  );
  // the usual working days and hours, for a new file (the owner, 24 Nov 2026: Mon–Fri 09:00–18:00, Sat 09:00–17:00)
  const company = await loadCompany();
  res.json({ ...(r ?? { titles: [], departments: [], managers: [] }), defaultHours: company.defaultHours || DEFAULT_WORKING_HOURS });
});

/** Where a hired employee came from: candidate, vacancy, assessment and interviews (for people who work with recruitment). */
async function recruitmentOf(candidateId: number) {
  const c = await one(
    `select c.id, c.first_name, c.last_name, c.stage, c.source, c.applied_at, c.created_at, c.anonymised_at,
            v.id as vacancy_id, v.title as vacancy_title, r.title as role_title
       from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id where c.id = $1`,
    [candidateId],
  );
  if (!c) return null;
  const assessment = await one(
    `select a.id, a.submitted_at, (a.result->>'overall')::numeric as overall, a.result->>'recommendation' as recommendation, a.result->>'decision' as decision,
            a.outcome, a.review_status, r.title as role_title
       from attempts a join job_roles r on r.id = a.role_id
      where a.candidate_id = $1 and a.status = 'submitted' order by a.submitted_at desc nulls last limit 1`,
    [candidateId],
  );
  const interviews = (
    await q(
      `select i.id, i.kind, i.status, coalesce(i.scheduled_at::date, i.interview_date) as date, i.interviewers,
              (i.result->>'total')::numeric as total, i.result->>'decision' as decision, t.title as template_title
         from interviews i join interview_templates t on t.id = i.template_id
        where i.candidate_id = $1 and i.status <> 'cancelled' order by coalesce(i.scheduled_at, i.created_at)`,
      [candidateId],
    )
  ).rows;
  const hiredAt = await one<{ at: string }>("select at from candidate_stage_history where candidate_id = $1 and to_stage = 'hired' order by at desc limit 1", [candidateId]);
  return { candidate: c, assessment: assessment ?? null, interviews, hiredAt: hiredAt?.at ?? null };
}

teamRouter.get("/employees/:id", requireCap("team"), async (req, res) => {
  const id = idParam(req);
  const e = await one<EmpRow>("select * from employees where id = $1", [id]);
  if (!e) throw new HttpError(404, "Employee not found");
  const leave = (await q<LeaveRecord & { id: number; note: string | null }>("select * from leave_records where employee_id = $1 order by start_date desc", [id])).rows;
  const notes = can(req.user, "team.edit") || can(req.user, "sensitive")
    ? (await q("select n.*, u.name as author from employee_notes n left join users u on u.id = n.created_by where employee_id = $1 order by created_at desc", [id])).rows
    : [];
  // assessment and interview results are recruitment information: only for people who work with recruitment or edit staff files
  const showRecruitment = !!e.candidate_id && (can(req.user, "recruit") || can(req.user, "team.edit"));
  const recruitment = showRecruitment ? await recruitmentOf(e.candidate_id!) : null;
  const contracts = (
    await q("select id, title, status, version, effective_date, updated_at from employment_contracts where employee_id = $1 order by created_at desc", [id])
  ).rows;
  // contracts in the personnel file that aren't a contract record yet (uploaded, or kept from the offer): shown under
  // Contracts too, to open or record as the contract
  const contractFiles = (
    await q<{ id: number; filename: string; uploaded_at: string; sensitive: boolean }>(
      `select d.id, d.filename, d.uploaded_at, d.sensitive from documents d
        where d.owner_type = 'employee' and d.owner_id = $1 and d.category = 'contract'
          and not exists (select 1 from employment_contracts ec where ec.document_id = d.id or ec.signed_document_id = d.id)
        order by d.uploaded_at desc`,
      [id],
    )
  ).rows.map((d) => ({ ...d, locked: d.sensitive && !can(req.user, "sensitive") }));
  if (can(req.user, "sensitive") && hasProtected(e)) await audit(req, "employee.viewed_sensitive", "employee", id);
  res.json({
    contractFiles,
    employee: present(e, req),
    leave,
    balances: leaveBalances(e.start_date, leave, undefined, e.days_per_week),
    notes,
    recruitment: recruitment ? { ...recruitment, canOpen: can(req.user, "recruit") } : null,
    contracts,
  });
});

/** Employee row as plain values keyed like EMPLOYEE_FIELDS, for comparing before and after a change. */
export function plainEmployee(e: EmpRow): Record<string, unknown> {
  return {
    first_name: e.first_name,
    last_name: e.last_name,
    email: e.email,
    phone: e.phone,
    date_of_birth: e.date_of_birth,
    emergency_contact: e.emergency_contact,
    address: unseal<string>(e.address_enc),
    id_number: unseal<string>(e.id_number_enc),
    tax_number: unseal<string>(e.tax_number_enc),
    bank: unseal<string>(e.bank_enc),
    salary: unseal<number>(e.salary_enc),
    job_title: e.job_title,
    department: e.department,
    branch: e.branch,
    manager: e.manager,
    employment_type: e.employment_type,
    contract_type: e.contract_type ?? null,
    contract_type_other: e.contract_type_other ?? null,
    start_date: e.start_date,
    probation_months: e.probation_months,
    probation_end_date: e.probation_end_date ?? null,
    contract_end_date: e.contract_end_date ?? null,
    days_per_week: e.days_per_week ?? null,
    working_hours: e.working_hours,
    weekly_hours: e.weekly_hours,
    pay_day: e.pay_day,
    commission: e.commission,
    duties: e.duties ?? [],
    notes: e.notes,
    status: e.status,
    end_date: e.end_date,
    end_reason: e.end_reason,
    end_notice: (e as EmpRow & { end_notice?: string | null }).end_notice ?? null,
  };
}

/** Database column for each tracked field; encrypted ones are sealed on the way in. */
const COLUMN: Record<string, { col: string; sealed?: boolean; json?: boolean }> = {
  address: { col: "address_enc", sealed: true },
  id_number: { col: "id_number_enc", sealed: true },
  tax_number: { col: "tax_number_enc", sealed: true },
  bank: { col: "bank_enc", sealed: true },
  salary: { col: "salary_enc", sealed: true },
  duties: { col: "duties", json: true },
};

/**
 * Apply changes to an employee file and record every changed field in record_changes (old and
 * new values sealed; ID, tax, bank, address and pay flagged sensitive) in the same transaction.
 * Unchanged fields are not written. Returns the changed fields.
 */
/** Dates on a file that can't come the wrong way round; checked only when one of them is being saved, so an old file still edits. */
export function checkEmployeeDates(e: Record<string, unknown>, touched: string[], today = saToday()) {
  const d = (k: string) => (typeof e[k] === "string" ? (e[k] as string).slice(0, 10) : "");
  const start = d("start_date");
  const after: [string, string][] = [
    ["probation_end_date", "Probation end date: before the start date"],
    ["contract_end_date", "Contract end date: before the start date"],
    ["end_date", "Last day: before the start date"],
  ];
  for (const [k, message] of after) if ((touched.includes(k) || touched.includes("start_date")) && start && d(k) && d(k) < start) throw new HttpError(400, message);
  const born = d("date_of_birth");
  if (touched.includes("date_of_birth") && born) {
    if (born > today) throw new HttpError(400, "Date of birth: in the future");
    // a mistyped year (2016 for 1996) shows up as a child
    const fifteen = `${Number(born.slice(0, 4)) + 15}${born.slice(4)}`;
    if (fifteen > (start || today)) throw new HttpError(400, "Date of birth: check the year (that makes them under 15)");
    // the same limit as the details link (shared/employeedetails.ts MAX_AGE)
    if (`${Number(born.slice(0, 4)) + MAX_AGE + 1}${born.slice(4)}` <= today) throw new HttpError(400, `Date of birth: check the year (that makes them over ${MAX_AGE})`);
  }
}

/** source: where a change came from when it wasn't typed on the file ("contract:12", "document:40"), shown in the History. */
export async function updateEmployee(
  cl: Runner,
  req: Request,
  id: number,
  after: Record<string, unknown>,
  expectedUpdatedAt?: string | null,
  source?: string | null,
): Promise<FieldChange[] & { synced?: number[]; fileKeys?: string[] }> {
  const cur = (await cl.query<EmpRow>("select * from employees where id = $1 for update", [id])).rows[0];
  // what the file gives its documents before this save, to see which of those details it changes (team/filesync.ts)
  const docsBefore = (await fileValuesFor(req, id, cl))?.values ?? {};
  if (!cur) throw new HttpError(404, "Employee not found");
  if (expectedUpdatedAt && cur.updated_at && new Date(expectedUpdatedAt).getTime() !== cur.updated_at.getTime())
    throw new HttpError(409, "Someone else changed this employee file after you opened it. Reload to see their changes, then make yours again.");
  const before = plainEmployee(cur);
  if (typeof after.id_number === "string" && after.id_number.trim() !== String(before.id_number ?? "").trim()) {
    const problem = saIdProblem(after.id_number);
    if (problem) throw new HttpError(400, `ID number: ${problem}`);
    // the date of birth comes from a valid SA ID when the file has none
    const sa = checkSaId(after.id_number);
    if (sa.kind === "sa" && sa.ok && !before.date_of_birth && !after.date_of_birth) after = { ...after, date_of_birth: sa.dob };
  }
  const changes = diffValues(before, { ...before, ...after }, Object.keys(after));
  if (!changes.length) return changes;
  checkEmployeeDates({ ...before, end_date: cur.end_date ?? null, ...after }, changes.map((c) => c.field));
  // changing a protected detail needs the same access (and unlock) as seeing it
  if (changes.some((c) => employeeFieldRestriction(c.field) === "sensitive") && !can(req.user, "sensitive"))
    throw protectedRefusal(req.user, "Only Directors and HR Managers can change ID, tax, bank, address and personal contact details");
  const sets: string[] = [];
  const vals: unknown[] = [id];
  for (const c of changes) {
    const m = COLUMN[c.field] ?? { col: c.field };
    const v = after[c.field];
    vals.push(m.sealed ? seal(v) : m.json ? JSON.stringify(v ?? []) : (v ?? null));
    sets.push(`${m.col} = $${vals.length}`);
  }
  await cl.query(`update employees set ${sets.join(", ")}, updated_at = now() where id = $1`, vals);
  for (const c of changes)
    await cl.query("insert into record_changes (entity, entity_id, field, old_enc, new_enc, sensitive, by_user, source) values ('employee',$1,$2,$3,$4,$5,$6,$7)", [
      id,
      c.field,
      seal(c.old),
      seal(c.new),
      employeeFieldRestriction(c.field) !== null,
      req.user!.id,
      source ?? null,
    ]);
  // the employee file drives its documents: a draft contract takes the details this save changed, in the same save
  // (team/filesync.ts); the contract a change came from keeps its own values
  const fileKeys = changedDetails(docsBefore, (await fileValuesFor(req, id, cl))?.values ?? {});
  const from = /^contract:(\d+)$/.exec(source ?? "")?.[1];
  const synced = await syncDraftContracts(cl, req, id, { only: fileKeys, skip: from ? Number(from) : null });
  return Object.assign(changes, { synced, fileKeys });
}

teamRouter.post("/employees", requireCap("team.edit"), async (req, res) => {
  const b = parse(empSchema, req.body);
  const idProblem = saIdProblem(b.idNumber);
  if (idProblem) throw new HttpError(400, `ID number: ${idProblem}`);
  // the date of birth comes from a valid SA ID when none was given
  const fromId = checkSaId(b.idNumber);
  if (fromId.kind === "sa" && fromId.ok && !b.dateOfBirth) b.dateOfBirth = fromId.dob;
  checkEmployeeDates(
    { start_date: b.startDate, probation_end_date: b.probationEndDate, contract_end_date: b.contractEndDate, date_of_birth: b.dateOfBirth },
    ["start_date", "probation_end_date", "contract_end_date", "date_of_birth"],
  );
  // typing them in shows nothing, so a new file's protected details don't need the session unlocked; seeing them does
  if ([b.address, b.idNumber, b.taxNumber, b.bank, b.dateOfBirth, b.emergencyContact].some((x) => x) && !mayUnlock(req.user))
    throw new HttpError(403, "Only Directors and HR Managers can add ID, tax, bank and address details");
  if (b.salary != null && !can(req.user, "pay")) throw new HttpError(403, "You can't add salaries");
  const id = await tx(async (cl) => {
    const r = await cl.query<{ id: number }>(
      `insert into employees (employee_no, first_name, last_name, email, phone, date_of_birth, emergency_contact, address_enc, id_number_enc, tax_number_enc,
          bank_enc, salary_enc, job_title, department, branch, manager, employment_type, start_date, probation_months, working_hours, weekly_hours,
          pay_day, commission, duties, notes, created_by, contract_type, contract_type_other, probation_end_date, contract_end_date, days_per_week)
       values ($1,$2,$3,nullif($4,''),nullif($5,''),$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,coalesce($17,'Permanent — indefinite duration'),$18,coalesce($19,2),$20,$21,
          coalesce($22,'last working day'),coalesce($23,'Not applicable'),$24,$25,$26,$27,nullif($28,''),$29,$30,$31) returning id`,
      [
        await nextEmployeeNo(cl),
        b.firstName,
        b.lastName,
        b.email ?? "",
        b.phone ?? "",
        b.dateOfBirth || null,
        b.emergencyContact ?? null,
        b.address !== undefined ? seal(b.address) : null,
        b.idNumber !== undefined ? seal(b.idNumber) : null,
        b.taxNumber !== undefined ? seal(b.taxNumber) : null,
        b.bank !== undefined ? seal(b.bank) : null,
        b.salary !== undefined ? seal(b.salary) : null,
        b.jobTitle ?? null,
        b.department ?? null,
        b.branch ?? null,
        b.manager ?? null,
        natureOfEmployment({
          employment_type: b.employmentType,
          contract_type: b.contractType,
          contract_type_other: b.contractTypeOther,
          start_date: b.startDate,
          probation_months: b.probationMonths ?? 2,
          probation_end_date: b.probationEndDate,
          contract_end_date: b.contractEndDate,
        }),
        b.startDate || null,
        b.probationMonths ?? null,
        b.workingHours ?? null,
        b.weeklyHours ?? null,
        b.payDay || null,
        b.commission || null,
        JSON.stringify(b.duties ?? []),
        b.notes ?? null,
        req.user!.id,
        b.contractType ?? null,
        b.contractTypeOther ?? "",
        b.probationEndDate || null,
        b.contractEndDate || null,
        b.daysPerWeek ?? null,
      ],
    );
    return r.rows[0].id;
  });
  await audit(req, "employee.created", "employee", id);
  res.json({ id });
});

const BODY_FIELD: [keyof z.infer<typeof empSchema>, string][] = [
  ["firstName", "first_name"],
  ["lastName", "last_name"],
  ["email", "email"],
  ["phone", "phone"],
  ["dateOfBirth", "date_of_birth"],
  ["emergencyContact", "emergency_contact"],
  ["address", "address"],
  ["idNumber", "id_number"],
  ["taxNumber", "tax_number"],
  ["bank", "bank"],
  ["salary", "salary"],
  ["jobTitle", "job_title"],
  ["department", "department"],
  ["branch", "branch"],
  ["manager", "manager"],
  ["employmentType", "employment_type"],
  ["contractType", "contract_type"],
  ["contractTypeOther", "contract_type_other"],
  ["startDate", "start_date"],
  ["probationMonths", "probation_months"],
  ["probationEndDate", "probation_end_date"],
  ["contractEndDate", "contract_end_date"],
  ["daysPerWeek", "days_per_week"],
  ["workingHours", "working_hours"],
  ["weeklyHours", "weekly_hours"],
  ["payDay", "pay_day"],
  ["commission", "commission"],
  ["duties", "duties"],
  ["notes", "notes"],
];

teamRouter.put("/employees/:id", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  // a masked value sent back unchanged (the form showed •••) means "leave it as it is"
  if (req.body && typeof req.body === "object") for (const k of Object.keys(req.body)) if (req.body[k] === MASK) delete req.body[k];
  const b = parse(empSchema.partial(), req.body) as Partial<z.infer<typeof empSchema>>;
  const { expectedUpdatedAt, source } = parse(
    z.object({ expectedUpdatedAt: z.string().max(40).nullable().optional(), source: z.string().regex(/^document:\d{1,10}$/).optional() }),
    req.body,
  );
  if ("salary" in req.body && !can(req.user, "pay")) throw new HttpError(403, "You can't change salaries");
  const after: Record<string, unknown> = {};
  for (const [k, field] of BODY_FIELD) {
    if (!(k in req.body)) continue;
    const v = b[k];
    if (k === "dateOfBirth" || k === "startDate" || k === "probationEndDate" || k === "contractEndDate" || k === "contractType") after[field] = v || null;
    else if (k === "duties") after[field] = v ?? [];
    else if (k === "salary") after[field] = v ?? null;
    else if (v !== undefined) after[field] = v;
  }
  const changes = await tx((cl) => updateEmployee(cl, req, id, after, expectedUpdatedAt, source));
  if (changes.length) await audit(req, "employee.updated", "employee", id, { fields: changes.map((c) => c.field) });
  // name, branch or start date on Puriflow Academy (in the background; a failure is retried by the sweep)
  if (changes.some((c) => ["first_name", "last_name", "branch", "start_date", "status"].includes(c.field))) void syncAcademyLearner(id, req);
  // letters not yet sent for signing get a corrected version with the new details
  const letters = changes.length ? await syncLetters(req, id, changes.fileKeys ?? []) : [];
  res.json({ ok: true, changed: changes.map((c) => c.field), contractsUpdated: changes.synced?.length ?? 0, lettersCorrected: letters });
});

teamRouter.post("/employees/:id/end", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const b = parse(
    z.object({ status: z.enum(["notice", "left", "active"]), endDate: dateField.nullable().optional(), reason: z.string().max(300).optional(), notice: z.enum(["worked", "paid"]).nullable().optional() }),
    req.body,
  );
  // "has left" is for a last day that has come; until then they are serving notice (contracts, pay and Academy access carry on)
  if (b.status === "left" && b.endDate && b.endDate > saToday())
    throw new HttpError(400, `Their last day, ${fmtLongDate(b.endDate)}, is still to come: choose Serving notice for now.`);
  await tx(async (cl) => {
    await changeEmployment(cl, req, id, b);
    // worked or paid in lieu: Pay's "Fill this month" adds the notice pay for the last month
    await cl.query("update employees set end_notice = $2 where id = $1", [id, b.status === "active" ? null : (b.notice ?? null)]);
  });
  await audit(req, `employee.${b.status}`, "employee", id, { endDate: b.endDate, reason: b.reason, notice: b.notice ?? null });
  // someone who has left loses Academy access at once
  void syncAcademyLearner(id, req);
  res.json({ ok: true });
});

/**
 * Serving notice, left, or back at work, inside the caller's transaction: the file, and their contracts with it (ended
 * when they leave, restored if it was a mistake). Also used by End Probation Early (routes/probationend.ts).
 */
export async function changeEmployment(cl: Runner, req: Request, id: number, b: { status: "notice" | "left" | "active"; endDate?: string | null; reason?: string }) {
  const after = { status: b.status, end_date: b.status === "active" ? null : b.endDate || null, end_reason: b.status === "active" ? null : b.reason ?? null };
  const was = (await cl.query<{ status: string }>("select status from employees where id = $1 for update", [id])).rows[0]?.status;
  await updateEmployee(cl, req, id, after);
  // gone: their contract is no longer the one in force (it showed "Active" for someone who had left)
  if (b.status === "left" && was !== "left")
    await endContracts(cl, id, { by: req.user!.id, note: `Left${b.endDate ? ` on ${fmtLongDate(b.endDate)}` : ""}${b.reason ? `: ${b.reason}` : ""}` });
  // "Has left" was a mistake: what ended with it comes back
  if (b.status !== "left" && was === "left") await reinstateContracts(cl, id, { by: req.user!.id, note: "Back at work: no longer recorded as having left" });
}

/** Who changed what on an employee file, newest first. ID, bank, address and pay values are masked for people without access. */
teamRouter.get("/employees/:id/history", requireCap("team"), async (req, res) => {
  const id = idParam(req);
  const caps = capsOf(req);
  const { rows } = await q<{ id: number; field: string; old_enc: string | null; new_enc: string | null; sensitive: boolean; at: Date; by_name: string | null; source: string | null }>(
    `select rc.id, rc.field, rc.old_enc, rc.new_enc, rc.sensitive, rc.at, u.name as by_name, rc.source
       from record_changes rc left join users u on u.id = rc.by_user
      where rc.entity = 'employee' and rc.entity_id = $1 order by rc.at desc, rc.id limit 500`,
    [id],
  );
  const from = (src: string | null) => (src?.startsWith("contract:") ? "from the contract" : src?.startsWith("document:") ? "from a document the AI read" : null);
  const plain = rows.map((r) => ({ id: r.id, field: r.field, old: normValue(unseal(r.old_enc)), new: normValue(unseal(r.new_enc)), sensitive: r.sensitive, at: r.at, by: r.by_name, from: from(r.source) }));
  const changes = maskChanges(plain, (c) => employeeFieldRestriction(c.field) ?? (c.sensitive ? "sensitive" : null), caps).map(({ sensitive: _s, ...c }) => ({
    ...c,
    label: EMPLOYEE_FIELDS[c.field]?.label ?? c.field,
  }));
  if (caps.sensitive && rows.some((r) => r.sensitive || employeeFieldRestriction(r.field) === "sensitive")) await audit(req, "employee.history_viewed", "employee", id);
  res.json({ changes });
});

/** A detail the AI read from a details form → the employee file's field it fills (shared/onfile.ts rowsFor keys). */
const FILE_FIELD: Record<FileKey, string> = {
  idNumber: "id_number",
  dateOfBirth: "date_of_birth",
  bank: "bank",
  taxNumber: "tax_number",
  address: "address",
  phone: "phone",
  email: "email",
  emergencyContact: "emergency_contact",
};

/**
 * After someone's own details form is filed (the general details link, or their own): the empty details on their file
 * filled from it, never over a value nor a doubtful one (the owner, 24 Nov 2026: "instead of me having to fill that in
 * all the time"). Recorded in the history as from that form. From their own link nobody is signed in: done as the app.
 */
export async function fillEmptyFromDetails(employeeId: number, req: Request | null) {
  // done by the app, locked or not (only empty details, from the person's own form); who filed it is in the history
  const as = {
    ip: req?.ip,
    user: { id: req?.user?.id ?? null, email: "", name: "Puriflow HR", role: "senior_manager", theme: "system", must_change_password: false, sensitive_until: new Date(Date.now() + 60_000) },
  } as unknown as Request;
  await tx((cl) => detailsFromForms(cl, as, employeeId));
}

// ---------------------------------------------------------------- the payroll form from the file (24 Nov 2026)

/** What the file gives the accountants' Employee Particulars, where each came from, and what isn't on file. */
teamRouter.get("/employees/:id/particulars-from-file", requireCap("team.edit"), async (req, res) => {
  if (!can(req.user, "sensitive")) throw protectedRefusal(req.user, "Only Directors and HR Managers can see ID, tax and bank details");
  const e = await one<EmpRow>("select * from employees where id = $1", [idParam(req)]);
  if (!e) throw new HttpError(404, "Employee not found");
  res.json(await particularsFromFile(e, plainEmployee(e)));
});

/** The form made from the file, with what HR adds for the rows the file doesn't give, filed under Payroll. */
teamRouter.post("/employees/:id/particulars-from-file", requireCap("team.edit"), async (req, res) => {
  if (!can(req.user, "sensitive")) throw protectedRefusal(req.user, "Only Directors and HR Managers can see ID, tax and bank details");
  const id = idParam(req);
  const b = parse(z.object({ answers: z.record(z.string(), z.string().max(300)).default({}) }), req.body);
  const e = await one<EmpRow>("select * from employees where id = $1", [id]);
  if (!e) throw new HttpError(404, "Employee not found");
  const auto = await particularsFromFile(e, plainEmployee(e));
  const added = cleanAnswers(b.answers);
  // what HR typed is checked as the link checks it; blanks stay blank
  const wrong = detailsProblems({ ...auto.answers, ...added }).filter((p) => p.key in added && !/: required$/.test(p.problem));
  if (wrong.length) throw new HttpError(400, wrong.map((p) => p.problem).join(" · "));
  const answers = { ...auto.answers, ...added };
  const plain = plainEmployee(e);
  const lh = await loadLetterhead();
  const sources = [...new Set(Object.values(auto.from))];
  if (Object.keys(added).length) sources.push(`Entered by HR: ${Object.keys(added).map((k) => DETAIL_QUESTIONS.find((x) => x.key === k)?.label ?? k).join(", ")}`);
  const pdf = await fillEmployeeParticulars(
    answers,
    {
      employer: `${lh.legalName}${lh.tradingName ? ` t/a ${lh.tradingName}` : ""}`,
      startDate: e.start_date ? String(e.start_date).slice(0, 10) : null,
      occupation: e.job_title,
      jobDescription: (e.duties ?? []).filter(Boolean).slice(0, 4).join("; ").slice(0, 400) || null,
      salary: can(req.user, "pay") ? (plain.salary as number | null) ?? null : null,
    },
    { signature: null, signedAt: new Date(), consent: false, prepared: { by: req.user!.name, sources } },
  );
  const name = detailsName(answers) || `${e.first_name} ${e.last_name}`;
  const documentId = await saveDocument({ ownerType: "employee", ownerId: id, category: "payroll", filename: `Employee Particulars - ${name} (from the file).pdf`, mime: "application/pdf", data: pdf, userId: req.user!.id });
  // its reading, as a details form's: what the file is still missing (an ID number only on the ID copy) is filled from it
  const reading = sealedReading(
    {
      kind: "document",
      fullName: name,
      firstName: (answers.fullNames ?? "").split(/\s+/)[0] || null,
      lastName: answers.surname ?? null,
      email: answers.email ?? null,
      phone: answers.cell ?? null,
      address: answers.physical ?? null,
      summary: "Made by HR from the documents on the file.",
      issues: [],
      idNumber: answers.idNumber || answers.passport || null,
      dateOfBirth: answers.dateOfBirth ?? null,
      bank: answers.accountNumber ? { bankName: answers.bankName ?? null, accountHolder: name, accountNumber: answers.accountNumber, accountType: answers.accountType ?? null, branchCode: answers.branchCode ?? null } : null,
      taxNumber: answers.taxNumber ?? null,
      nextOfKin: answers.kin1Name ? { name: answers.kin1Name, cell: answers.kin1Cell ?? null, relationship: answers.kin1Relation ?? null } : null,
    },
    "payroll",
  );
  await q("update documents set extracted = $2, extract_status = 'done', extracted_at = now(), extract_error = null where id = $1", [documentId, JSON.stringify(reading)]);
  await fillEmptyFromDetails(id, req).catch((err) => console.warn("Details not added to the file", (err as Error).message));
  await audit(req, "employee.particulars_from_file", "employee", id, { documentId, fromHr: Object.keys(added), blank: auto.missing.filter((m) => !added[m.key]).map((m) => m.key) });
  res.json({ ok: true, documentId });
});

/** Empty details on a new employee file filled from the details forms read on it (never over a value, nor a doubtful one). */
async function detailsFromForms(cl: Runner, req: Request, employeeId: number) {
  const docs = (
    await cl.query<{ id: number; category: string; extracted: Record<string, unknown> | null }>(
      "select id, category, extracted from documents where owner_type = 'employee' and owner_id = $1 and category = any($2) and extracted is not null order by uploaded_at desc",
      [employeeId, PARTICULARS],
    )
  ).rows;
  for (const d of docs) {
    const e = (await cl.query<EmpRow>("select * from employees where id = $1", [employeeId])).rows[0]!;
    const plain = plainEmployee(e) as Record<string, string | null>;
    const rows = rowsFor(d.category, (visibleExtract(d.extracted, d.category, true) ?? {}) as FoundForFile, {
      id_number: plain.id_number ?? null,
      date_of_birth: plain.date_of_birth ? String(plain.date_of_birth).slice(0, 10) : null,
      bank: plain.bank ?? null,
      tax_number: plain.tax_number ?? null,
      last_name: e.last_name,
      address: plain.address ?? null,
      phone: plain.phone ?? null,
      email: plain.email ?? null,
      emergency_contact: plain.emergency_contact ?? null,
    });
    const after = Object.fromEntries(rows.filter((r) => !r.onFile && !r.warn).map((r) => [FILE_FIELD[r.key], r.found]));
    if (Object.keys(after).length) await updateEmployee(cl, req, employeeId, after, null, `document:${d.id}`);
  }
}

// Hire a candidate: their details, ID number and documents move into a new employee file, the
// job details come from the vacancy, and a draft contract of employment is prepared.
/**
 * What the hire starts with (the owner, 23 Nov 2026: "Hire pre-fills the start date and salary from the offer letter
 * instead of asking again"): from their newest offer, the Letter of Appointment or the Day-to-Day Probation Agreement,
 * with the position and the probation's last day from the agreement. The salary only for people who see pay.
 */
teamRouter.get("/candidates/:id/hire-defaults", requireCap("team.edit"), async (req, res) => {
  requireCandidateLetters(req);
  const l = await one<{ template_key: string; title: string; values_enc: string | null; created_at: Date }>(
    `select template_key, title, values_enc, created_at from generated_letters
      where owner_type = 'candidate' and owner_id = $1 and template_key in ('letter-of-appointment', 'probation-day-to-day')
      order by created_at desc, id desc limit 1`,
    [idParam(req)],
  );
  const v = l ? (unseal<Record<string, string>>(l.values_enc) ?? {}) : {};
  const amount = parseSalary(v["Monthly salary"] || v.Amount || "").amount;
  res.json({
    from: l ? { title: l.title, at: l.created_at } : null,
    startDate: v["Start date"] ? longDateToIso(v["Start date"]) : null,
    salary: can(req.user, "pay") ? amount : null,
    position: v.Position?.trim() || null,
    probationEndDate: l?.template_key === "probation-day-to-day" && v["Review date"] ? longDateToIso(v["Review date"]) : null,
  });
});

teamRouter.post("/candidates/:id/hire", requireCap("team.edit"), async (req, res) => {
  const cid = idParam(req);
  const b = parse(
    z.object({
      startDate: dateField.nullable().optional(),
      branch: z.string().trim().max(120).optional(),
      salary: z.number().min(0).max(10_000_000).nullable().optional(),
      // from the probation agreement: the position it's for, and its last day (the review)
      position: z.string().trim().max(120).nullable().optional(),
      probationEndDate: dateField.nullable().optional(),
    }),
    req.body,
  );
  if (b.salary != null && !can(req.user, "pay")) throw new HttpError(403, "You can't set salaries");
  // the draft contract is filled by role, not by whether protected details are unlocked right now:
  // nothing is shown here, and opening the contract later still needs the unlock
  const caps = { sensitive: mayUnlock(req.user), pay: can(req.user, "pay") };
  const hire = async () =>
    tx(async (cl) => {
      // the row lock makes a second, simultaneous hire wait here and then find the new file
      const c = (
        await cl.query<{ id: number; first_name: string; last_name: string; email: string | null; phone: string | null; id_number_enc: string | null; address_enc: string | null; role_id: number | null; stage: string; is_demo: boolean }>(
          "select id, first_name, last_name, email, phone, id_number_enc, address_enc, role_id, stage, is_demo from candidates where id = $1 for update",
          [cid],
        )
      ).rows[0];
      if (!c) throw new HttpError(404, "Candidate not found");
      const existing = (await cl.query<{ id: number }>("select id from employees where candidate_id = $1", [cid])).rows[0];
      if (existing) return { id: existing.id, existed: true as const };
      const history = (await cl.query<{ to_stage: string; automatic: boolean }>("select to_stage, automatic from candidate_stage_history where candidate_id = $1", [cid])).rows;
      if (!canHire(c.stage, history)) throw new HttpError(409, "Mark the offer as accepted first");
      const offer = await loadCandidateOffer(cid, cl);
      const role = c.role_id ? (await cl.query<{ department: string | null }>("select department from job_roles where id = $1", [c.role_id])).rows[0] : undefined;
      const company = await loadCompany(cl);
      const src = candidateSource(offer!, { sensitive: true, pay: true });
      // only the salary HR gives here goes on the file: an advertised figure isn't the agreed one (the owner, 10 Nov
      // 2026: "the app registers the … salary on payroll yet I did not provide or send that info")
      const salary = b.salary ?? null;
      const no = await nextEmployeeNo(cl);
      const r = await cl.query<{ id: number }>(
        `insert into employees (candidate_id, employee_no, first_name, last_name, email, phone, id_number_enc, salary_enc, job_title, department, branch,
            employment_type, start_date, working_hours, weekly_hours, duties, created_by, address_enc, date_of_birth, manager)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,coalesce($12,'Permanent — indefinite duration'),$13,$14,$15,$16,$17,$18,$19,$20) returning id`,
        [
          cid,
          no,
          c.first_name,
          c.last_name,
          c.email,
          c.phone,
          c.id_number_enc,
          seal(salary),
          b.position || src.jobTitle || null,
          role?.department ?? null,
          b.branch || src.branch || company.defaultBranch || "Fourways",
          src.employmentType || null,
          b.startDate || null,
          company.defaultHours || DEFAULT_WORKING_HOURS,
          company.defaultWeeklyHours ?? null,
          JSON.stringify(src.duties ?? []),
          req.user!.id,
          // on the employee file their address is a protected detail
          c.address_enc,
          // the date of birth from a valid SA ID
          (() => {
            const sa = checkSaId(unseal<string>(c.id_number_enc));
            return sa.kind === "sa" && sa.ok ? sa.dob : null;
          })(),
          // reporting to: the company's default manager (Settings), editable on the file
          company.reportingManager || null,
        ],
      );
      const eid = r.rows[0].id;
      // a day-to-day probation: its last day is the agreement's review (End probation early and the reminders use it)
      if (b.probationEndDate) await cl.query("update employees set probation_end_date = $2, probation_months = 0 where id = $1", [eid, b.probationEndDate]);
      // a sample candidate makes a sample employee, so "Remove sample data" takes both away
      if (c.is_demo) await cl.query("update employees set is_demo = true where id = $1", [eid]);
      // Their documents move to the employee file (the owner, 16 Nov 2026, asked: "Move them"): one copy, which the
      // candidate page still shows (from_candidate). Letters made for them go with them, so the employee's Letters and
      // Send for signing know them as letters.
      await cl.query("update documents set owner_type = 'employee', owner_id = $2, from_candidate = $1 where owner_type = 'candidate' and owner_id = $1", [cid, eid]);
      await cl.query("update generated_letters set owner_type = 'employee', owner_id = $2 where owner_type = 'candidate' and owner_id = $1", [cid, eid]);
      await cl.query("update candidates set keep_on_file = true where id = $1", [cid]);
      // links sent to them (letters to sign, the details form): what comes back now goes on the employee file
      await cl.query("update signing_items set employee_id = $2 where candidate_id = $1 and employee_id is null", [cid, eid]);
      await cl.query("update candidate_requests set employee_id = $2 where candidate_id = $1 and employee_id is null", [cid, eid]);
      // their details form (Puriflow Forms, 16 Nov 2026): what the AI read fills the new file's empty details, each
      // marked as from that document in the History (a protected detail only when protected details are unlocked)
      // locked: nothing protected is copied, and the hire says so (the owner's review, 16 Nov 2026: it was silent)
      const detailsLocked = !can(req.user, "sensitive") && (await cl.query("select 1 from documents where owner_type = 'employee' and owner_id = $1 and category = 'particulars'", [eid])).rowCount! > 0;
      if (can(req.user, "sensitive")) await detailsFromForms(cl, req, eid);
      await moveStage(cid, "hired", { by: req.user!.id, client: cl, note: `Employee file ${no} created` });
      const contractId = await createContract(cl, {
        employeeId: eid,
        templateKey: "contract-of-employment",
        title: "Contract of Employment",
        by: req.user!.id,
        caps,
        note: `Prepared when ${c.first_name} ${c.last_name} was hired, from the employee file and the vacancy`,
      });
      const advertised = offer?.salary && salary == null ? offer.salary : null;
      return { id: eid, contractId, employeeNo: no, existed: false as const, salaryToConfirm: advertised, detailsLocked };
    });
  let out: Awaited<ReturnType<typeof hire>>;
  try {
    out = await hire();
  } catch (e) {
    // a simultaneous hire that got past the lock: the unique index on employees(candidate_id) stops the second file
    if ((e as { code?: string }).code !== "23505") throw e;
    out = await hire();
  }
  if (out.existed) {
    const c = await one<{ id: number }>("select id from employment_contracts where employee_id = $1 order by created_at desc limit 1", [out.id]);
    return void res.json({ id: out.id, existed: true, contractId: c?.id ?? null });
  }
  await audit(req, "candidate.hired", "employee", out.id, { candidateId: cid, contractId: out.contractId });
  await audit(req, "contract.created", "contract", out.contractId, { employeeId: out.id, automatic: true });
  // an interview still booked or a test code not used goes: the hiring is done
  await closeOff(cid, "Candidate hired").catch((e) => console.error("closing off after hire failed", cid, (e as Error).message));
  // the post may now be filled: say whether the vacancy is still open, and who else is still in the running
  const vacancy = await one<{ id: number; title: string; open: boolean; others: number }>(
    `select v.id, v.title, v.status = 'open' as open,
            (select count(*)::int from candidates o where o.vacancy_id = v.id and o.id <> $1 and o.anonymised_at is null and o.stage = any($2::text[])) as others
       from vacancies v where v.id = (select vacancy_id from candidates where id = $1)`,
    [cid, ACTIVE_STAGES.filter((s) => !isClosedOff(s))],
  );
  res.json({ ...out, vacancy: vacancy ?? null });
});

// ---------------------------------------------------------------- leave

teamRouter.post("/employees/:id/leave", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const b = parse(
    z.object({
      type: z.enum(["annual", "sick", "family", "unpaid", "maternity", "parental", "study", "other"]),
      startDate: dateField.refine(Boolean, "Choose the first day"),
      endDate: dateField.refine(Boolean, "Choose the last day"),
      days: z.number().min(0.5).max(200),
      note: z.string().max(1000).optional(),
    }),
    req.body,
  );
  if (!(await one("select 1 from employees where id = $1", [id]))) throw new HttpError(404, "Employee not found");
  await tx(async (cl) => {
    await checkLeave(cl, id, b);
    await cl.query("insert into leave_records (employee_id, type, start_date, end_date, days, note, created_by) values ($1,$2,$3,$4,$5,$6,$7)", [
      id,
      b.type,
      b.startDate,
      b.endDate,
      b.days,
      b.note ?? null,
      req.user!.id,
    ]);
  });
  await audit(req, "leave.recorded", "employee", id, { type: b.type, days: b.days });
  res.json({ ok: true });
});

/**
 * Before leave is saved: the dates are the right way round, the days fit in them, and the same days aren't already
 * recorded for this person (recorded twice, the balance would go down twice).
 */
async function checkLeave(cl: Runner, employeeId: number, b: { startDate: string; endDate: string; days: number }, exceptId?: number) {
  if (b.endDate < b.startDate) throw new HttpError(400, "The end date is before the start date.");
  const span = Math.round((Date.parse(b.endDate) - Date.parse(b.startDate)) / 86400000) + 1;
  if (b.days > span) throw new HttpError(400, `That's more days than the dates cover (${span}).`);
  const e = (await cl.query<{ start_date: string | null; end_date: string | null; status: string }>("select start_date::text, end_date::text, status from employees where id = $1", [employeeId])).rows[0];
  if (e?.start_date && b.startDate < e.start_date) throw new HttpError(400, `The leave starts before their first day (${fmtLongDate(e.start_date)}).`);
  if (e?.end_date && e.status !== "active" && b.endDate > e.end_date) throw new HttpError(400, `The leave runs past their last day (${fmtLongDate(e.end_date)}).`);
  // one leave change per person at a time: two people saving the same days at once can't both get past the check
  await cl.query("select pg_advisory_xact_lock(hashtext('leave'), $1)", [employeeId]);
  const clash = (
    await cl.query<{ type: string; start_date: string; end_date: string }>(
      `select type, start_date::text, end_date::text from leave_records
        where employee_id = $1 and status = 'approved' and ($4::int is null or id <> $4) and start_date <= $3::date and end_date >= $2::date
        order by start_date limit 1`,
      [employeeId, b.startDate, b.endDate, exceptId ?? null],
    )
  ).rows[0];
  if (clash) {
    const when = clash.start_date === clash.end_date ? fmtLongDate(clash.start_date) : `${fmtLongDate(clash.start_date)} to ${fmtLongDate(clash.end_date)}`;
    throw new HttpError(409, `${LEAVE_LABELS[clash.type as LeaveType] ?? "Leave"} is already recorded for ${when}. Change that record instead.`);
  }
}

const leaveSchema = z.object({
  type: z.enum(["annual", "sick", "family", "unpaid", "maternity", "parental", "study", "other"]),
  startDate: dateField.refine(Boolean, "Choose the first day"),
  endDate: dateField.refine(Boolean, "Choose the last day"),
  days: z.number().min(0.5).max(200),
  note: z.string().max(1000).optional(),
});

/** A leave record corrected (wrong dates, days or type), instead of deleting it and recording it again. */
teamRouter.put("/leave/:id", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const b = parse(leaveSchema, req.body);
  // the record as the window showed it: a change someone made meanwhile is never overwritten
  const { was } = parse(z.object({ was: wasField }), req.body);
  const before = await one<{ employee_id: number; type: string; start_date: string; end_date: string; days: number }>(
    "select employee_id, type, start_date::text, end_date::text, days from leave_records where id = $1",
    [id],
  );
  if (!before) throw new HttpError(404, "That leave record wasn't found.");
  await tx(async (cl) => {
    if (was) assertUnchanged((await cl.query("select type, start_date, end_date, days, note from leave_records where id = $1 for update", [id])).rows[0], was, "This leave was changed after you opened it.");
    await checkLeave(cl, before.employee_id, b, id);
    await cl.query("update leave_records set type = $2, start_date = $3, end_date = $4, days = $5, note = $6 where id = $1", [id, b.type, b.startDate, b.endDate, b.days, b.note ?? null]);
  });
  await audit(req, "leave.changed", "employee", before.employee_id, {
    leaveId: id,
    from: { type: before.type, startDate: before.start_date, endDate: before.end_date, days: Number(before.days) },
    to: { type: b.type, startDate: b.startDate, endDate: b.endDate, days: b.days },
  });
  res.json({ ok: true });
});

teamRouter.delete("/leave/:id", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const r = await one<{ employee_id: number }>("delete from leave_records where id = $1 returning employee_id", [id]);
  if (r) await audit(req, "leave.deleted", "employee", r.employee_id, { leaveId: id });
  res.json({ ok: true });
});

teamRouter.get("/leave", requireCap("team"), async (_req, res) => {
  const emps = (
    await q<{ id: number; first_name: string; last_name: string; start_date: string | null; job_title: string | null; days_per_week: number | null }>(
      "select id, first_name, last_name, start_date, job_title, days_per_week from employees where status <> 'left' order by last_name",
    )
  ).rows;
  const recs = (await q<LeaveRecord & { id: number; employee_id: number; note: string | null }>("select * from leave_records where start_date > now() - interval '3 years' order by start_date desc")).rows;
  const today = saParts(new Date()).date;
  res.json({
    employees: emps.map((e) => ({ ...e, balances: leaveBalances(e.start_date, recs.filter((r) => r.employee_id === e.id), undefined, e.days_per_week) })),
    upcoming: recs
      .filter((r) => r.end_date >= today && r.status === "approved")
      .map((r) => ({ ...r, name: (() => { const e = emps.find((x) => x.id === r.employee_id); return e ? `${e.first_name} ${e.last_name}` : ""; })() }))
      .sort((a, b) => a.start_date.localeCompare(b.start_date)),
  });
});

// ---------------------------------------------------------------- notes & warnings

teamRouter.post("/employees/:id/notes", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const b = parse(
    z.object({
      kind: z.enum(["note", "commendation", "performance", "verbal_warning", "written_warning", "final_warning", "incident"]),
      title: z.string().trim().min(2).max(200),
      body: z.string().max(10000).optional(),
      validUntil: dateField.optional().nullable(),
    }),
    req.body,
  );
  await q("insert into employee_notes (employee_id, kind, title, body, valid_until, created_by) values ($1,$2,$3,$4,$5,$6)", [id, b.kind, b.title, b.body ?? null, b.validUntil || null, req.user!.id]);
  await audit(req, "employee.note_added", "employee", id, { kind: b.kind });
  res.json({ ok: true });
});

teamRouter.delete("/notes/:id", requireCap("team.edit"), async (req, res) => {
  const r = await one<{ employee_id: number }>("delete from employee_notes where id = $1 returning employee_id", [idParam(req)]);
  if (r) await audit(req, "employee.note_deleted", "employee", r.employee_id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- pay

const PAY_DEFAULTS: PaySettings = { uifCeiling: 17712, uifRate: 0.01, sdlEnabled: false, sdlRate: 0.01 };

export async function paySettings(): Promise<PaySettings> {
  const r = await one<{ value: PaySettings }>("select value from settings where key = 'payroll'");
  return { ...PAY_DEFAULTS, ...(r?.value ?? {}) };
}

const payFigures = z.object({
  basic: z.number().min(0).max(10_000_000),
  basicLabel: z.string().max(80).optional(),
  overtime: z.number().min(0).max(10_000_000).optional(),
  overtimeHours: z.number().min(0).max(744).optional(),
  sundayHours: z.number().min(0).max(744).optional(),
  commission: z.number().min(0).max(10_000_000).optional(),
  allowances: z.number().min(0).max(10_000_000).optional(),
  extra: z.array(z.object({ label: z.string().max(80), amount: z.number().min(0).max(10_000_000) })).max(10).optional(),
  paye: z.number().min(0).max(10_000_000),
  uifEmployee: z.number().min(0).max(100_000),
  other: z.array(z.object({ label: z.string().max(80), amount: z.number().min(-1_000_000).max(10_000_000) })).max(15).optional(),
  netAccountant: z.number().min(-1_000_000).max(10_000_000).nullable().optional(),
  notes: z.string().max(1000).optional(),
});

teamRouter.get("/pay", requireCap("pay"), async (req, res) => {
  const period = String(req.query.period ?? saMonth());
  if (!MONTH.test(period)) throw new HttpError(400, "Bad period");
  const settings = await paySettings();
  // only people employed at some point in the month: not those who left before it, nor those who start after it
  const emps = (
    await q<EmpRow>(
      `select * from employees
        where (status <> 'left' or end_date >= ($1 || '-01')::date)
          and (start_date is null or start_date < ($1 || '-01')::date + interval '1 month')
        order by last_name, first_name`,
      [period],
    )
  ).rows;
  const recs = (await q<{ employee_id: number; figures_enc: string; updated_at: string }>("select employee_id, figures_enc, updated_at from pay_records where period = $1", [period])).rows;
  const prev = (await q<{ employee_id: number }>("select distinct employee_id from pay_records where period < $1", [period])).rows.map((r) => r.employee_id);
  // payslips issued for the month: when, emailed when, and whether the figures changed after
  const slips = (
    await q<{ employee_id: number; issued_at: Date; emailed_at: Date | null; changed: boolean }>(
      `select s.employee_id, s.issued_at, s.emailed_at, coalesce(p.updated_at > s.issued_at, false) as changed
         from payslips s left join pay_records p on p.employee_id = s.employee_id and p.period = s.period where s.period = $1`,
      [period],
    )
  ).rows;
  const rows = emps.map((e) => {
    const rec = recs.find((r) => r.employee_id === e.id);
    const figures = rec ? unseal<PayFigures>(rec.figures_enc) : null;
    const salary = unseal<number>(e.salary_enc);
    return {
      employee: { id: e.id, name: `${e.first_name} ${e.last_name}`, employee_no: e.employee_no, job_title: e.job_title, salary },
      // a month not worked in full (started after the 1st, or left before the end): contract clause 6.5
      proRata: salary ? proRataPay({ salary, period, start: e.start_date, end: e.end_date, schedule: weekSchedule(e.working_hours, e.weekly_hours, e.days_per_week) }) : null,
      figures,
      totals: figures ? payTotals(figures, settings) : null,
      updated_at: rec?.updated_at ?? null,
      hasHistory: prev.includes(e.id),
      payslip: slips.find((x) => x.employee_id === e.id) ?? null,
    };
  });
  await audit(req, "pay.viewed", "pay", period);
  res.json({ period, settings, rows });
});

teamRouter.put("/pay/:period/:employeeId", requireCap("pay"), async (req, res) => {
  const period = String(req.params.period);
  if (!MONTH.test(period)) throw new HttpError(400, "Bad period");
  const eid = idParam(req, "employeeId");
  const f = parse(payFigures, req.body);
  const e = await one<{ first_name: string; status: string; start_date: string | null; end_date: string | null }>("select first_name, status, start_date, end_date from employees where id = $1", [eid]);
  if (!e) throw new HttpError(404, "Employee not found");
  const nextMonth = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 1)).toISOString().slice(0, 10);
  if (e.start_date && e.start_date >= nextMonth) throw new HttpError(400, `${e.first_name} starts on ${fmtLongDate(e.start_date)}, after this month.`);
  if (e.status === "left" && (!e.end_date || e.end_date < `${period}-01`)) throw new HttpError(400, `${e.first_name} had left before this month.`);
  // when the screen opened the figures (null: none were entered yet), so a second save can't overwrite a newer one
  const { expectedUpdatedAt } = parse(z.object({ expectedUpdatedAt: sinceField }), req.body);
  const stale = `These figures were changed after you opened them. ${RELOAD}`;
  const saved = await tx(async (cl) => {
    const cur = (await cl.query<{ updated_at: Date }>("select updated_at from pay_records where employee_id = $1 and period = $2 for update", [eid, period])).rows[0];
    assertFresh(cur?.updated_at ?? null, expectedUpdatedAt, "These figures were changed after you opened them.");
    // a screen that saw no figures only creates them: someone else's figures entered meanwhile are kept
    const r = await cl.query<{ updated_at: Date }>(
      `insert into pay_records (employee_id, period, figures_enc, created_by) values ($1,$2,$3,$4)
       on conflict (employee_id, period) do update set figures_enc = excluded.figures_enc, created_by = excluded.created_by, updated_at = now()
         where $5::boolean
       returning updated_at`,
      [eid, period, seal(f), req.user!.id, expectedUpdatedAt !== null],
    );
    if (!r.rowCount) throw new HttpError(409, stale);
    return r.rows[0];
  });
  await audit(req, "pay.saved", "employee", eid, { period });
  res.json({ totals: payTotals(f, await paySettings()), updatedAt: saved.updated_at });
});

/**
 * "Fill this month" (the owner, 23 Nov 2026, replacing "Copy last month", which carried a starter's pro rata or a
 * leaver's full month forward and skipped new starters): each person on file without figures for the month gets them
 * from the file. Basic: the salary, pro rata when they started or left in the month (contract clause 6.5). A leaver's
 * last month: the annual leave owing (BCEA s40) at a day's pay, and the notice paid in lieu when it was recorded so
 * (s37, s38). UIF: worked out. PAYE, allowances and the regular deductions: last month's, for HR to check.
 */
async function fillMonth(req: Request, period: string) {
  const settings = await paySettings();
  const monthEnd = new Date(Date.UTC(+period.slice(0, 4), +period.slice(5, 7), 0)).toISOString().slice(0, 10);
  const emps = (
    await q<EmpRow & { end_notice: string | null }>(
      `select * from employees e
        where (e.status <> 'left' or e.end_date >= ($1 || '-01')::date)
          and (e.start_date is null or e.start_date <= $2::date)
          and not exists (select 1 from pay_records p where p.employee_id = e.id and p.period = $1)
        order by e.last_name, e.first_name`,
      [period, monthEnd],
    )
  ).rows;
  const filled: number[] = [];
  const skipped: { id: number; name: string; reason: string }[] = [];
  for (const e of emps) {
    const name = `${e.first_name} ${e.last_name}`.trim();
    const salary = unseal<number>(e.salary_enc);
    if (!salary) {
      skipped.push({ id: e.id, name, reason: "No salary on file" });
      continue;
    }
    const schedule = weekSchedule(e.working_hours, e.weekly_hours, e.days_per_week);
    const pro = proRataPay({ salary, period, start: e.start_date, end: e.end_date, schedule });
    const last = (
      await q<{ figures_enc: string }>("select figures_enc from pay_records where employee_id = $1 and period < $2 order by period desc limit 1", [e.id, period])
    ).rows[0];
    const before = last ? unseal<PayFigures>(last.figures_enc) : null;
    const extra: { label: string; amount: number }[] = [];
    const end = e.end_date?.slice(0, 10) ?? null;
    const leaving = !!end && end >= `${period}-01` && end <= monthEnd;
    const week = e.days_per_week ?? daysInHours(e.working_hours) ?? 6;
    if (leaving) {
      const leave = (await q<LeaveRecord>("select type, start_date, end_date, days, status from leave_records where employee_id = $1", [e.id])).rows;
      const owing = leaveBalances(e.start_date, leave, new Date(`${end}T12:00:00Z`), e.days_per_week)?.annual.balance ?? 0;
      if (owing > 0) extra.push({ label: `Leave pay (${owing} day${owing === 1 ? "" : "s"} owing)`, amount: Math.round(owing * dailyRate(salary, week) * 100) / 100 });
      if (e.end_notice === "paid") {
        const weeks = noticeWeeks(e.start_date, end);
        extra.push({ label: `Notice pay in lieu (${weeks} week${weeks === 1 ? "" : "s"})`, amount: Math.round((salary / WEEKS_PER_MONTH) * weeks * 100) / 100 });
      }
    }
    const f: PayFigures = {
      basic: pro ? pro.amount : salary,
      ...(pro ? { basicLabel: `Salary, pro rata (${pro.workedHours} of ${pro.monthHours} hours)` } : {}),
      allowances: before?.allowances ?? 0,
      extra,
      paye: before?.paye ?? 0,
      uifEmployee: 0,
      other: before?.other ?? [],
      netAccountant: null,
      notes: leaving ? "Last month: leave pay and notice from the file. Check them and PAYE." : pro ? "Pro rata: check PAYE." : "",
    };
    f.uifEmployee = payTotals(f, settings).uifExpected;
    const r = await q("insert into pay_records (employee_id, period, figures_enc, created_by) values ($1,$2,$3,$4) on conflict do nothing", [e.id, period, seal(f), req.user!.id]);
    if (r.rowCount) filled.push(e.id);
  }
  await audit(req, "pay.filled", "pay", period, { count: filled.length, skipped: skipped.length });
  return { filled: filled.length, skipped };
}

teamRouter.post("/pay/:period/fill", requireCap("pay"), async (req, res) => {
  const period = String(req.params.period);
  if (!MONTH.test(period)) throw new HttpError(400, "Bad period");
  res.json(await fillMonth(req, period));
});
// an older screen's "Copy last month": the same as Fill this month now
teamRouter.post("/pay/:period/copy-previous", requireCap("pay"), async (req, res) => {
  const period = String(req.params.period);
  if (!MONTH.test(period)) throw new HttpError(400, "Bad period");
  const r = await fillMonth(req, period);
  res.json({ copied: r.filled, ...r });
});

const payrollSchema = z.object({ uifCeiling: z.number().min(0).max(1_000_000), uifRate: z.number().min(0).max(0.1), sdlEnabled: z.boolean(), sdlRate: z.number().min(0).max(0.1) });

// Settings screens send only what changed (`set`) and what they showed for it (`was`): two people changing different
// settings both keep their change, and the same setting changed meanwhile is refused. Older screens send the whole set.
teamRouter.put("/settings/payroll", requireCap("settings"), async (req, res) => {
  const delta = z.object({ set: payrollSchema.partial(), was: wasField }).safeParse(req.body);
  const b = await tx(async (cl) => {
    const stored = (await cl.query<{ value: Partial<PaySettings> }>("select value from settings where key = 'payroll' for update")).rows[0]?.value;
    const cur = { ...PAY_DEFAULTS, ...(stored ?? {}) };
    if (delta.success) assertUnchanged(cur, delta.data.was, "This pay rule was changed after you opened it.");
    const next = parse(payrollSchema, delta.success ? { ...cur, ...delta.data.set } : req.body);
    await cl.query("insert into settings (key, value) values ('payroll', $1) on conflict (key) do update set value = excluded.value, updated_at = now()", [JSON.stringify(next)]);
    return next;
  });
  await audit(req, "settings.payroll", "settings", "payroll", b);
  res.json({ ok: true, settings: b });
});

teamRouter.get("/settings/company", requireCap("team"), async (_req, res) => {
  res.json({ company: (await one("select value from settings where key = 'company'"))?.value ?? {} });
});
teamRouter.put("/settings/company", requireCap("settings"), async (req, res) => {
  const text = z.record(z.string(), z.string().max(300));
  const delta = z.object({ set: text, was: wasField }).safeParse(req.body);
  const { fields, company } = await tx(async (cl) => {
    const cur = (await cl.query<{ value: Record<string, unknown> }>("select value from settings where key = 'company' for update")).rows[0]?.value ?? {};
    if (delta.success) assertUnchanged(cur, delta.data.was, "This detail was changed after you opened it.");
    const next = delta.success ? { ...cur, ...delta.data.set } : parse(text, req.body);
    await cl.query("insert into settings (key, value) values ('company', $1) on conflict (key) do update set value = excluded.value, updated_at = now()", [JSON.stringify(next)]);
    return { fields: Object.keys(delta.success ? delta.data.set : next), company: next };
  });
  await audit(req, "settings.company", "settings", "company", { fields });
  res.json({ ok: true, company });
});

// ---------------------------------------------------------------- letters from Word templates

const TEMPLATE_INFO: Record<string, { title: string; description: string }> = {
  "contract-of-employment": {
    title: "Contract of Employment",
    description: "Part A particulars and Annexure A job description. The title and clause 1.1 follow the employee's contract type (permanent, probationary, fixed-term…).",
  },
  "permanent-employee-contract": {
    title: "Permanent Employee Contract (existing employee)",
    description: "For staff already employed permanently: the same terms, with continuous service from their original start date. Clauses marked in the review still need the owner's confirmation.",
  },
  "letter-of-appointment": { title: "Letter of Appointment", description: "Offer summary for the new employee to sign and return." },
  "letter-of-employment": { title: "Letter of Employment", description: "Confirms employment terms; acknowledgement of receipt." },
  "employment-verification-letter": { title: "Employment Verification Letter", description: "Confirmation of employment and income for a bank, landlord or institution." },
  // the owner's approved One-Week Probation Agreements (21 Nov 2026), exactly as approved: each with its own position
  // and duties. The Retail one replaces the 16 Nov version (kept in the template's history).
  "probation-week-agreement": {
    title: "One-Week Probation Agreement — Retail Sales Administrator",
    description: "The approved paid probation week for a Retail Sales Administrator.",
  },
  "probation-week-driver-general-worker": {
    title: "One-Week Probation Agreement — Driver & General Worker",
    description: "The approved paid probation week for a Driver & General Worker.",
  },
  // the day-to-day probation (the owner, 23 Nov 2026): one agreement for every position, replacing the one-week ones
  "probation-day-to-day": {
    title: "Day-to-Day Probation Agreement",
    description: "Paid for each day worked, for one or two weeks. The position's duties are filled in.",
  },
};

export async function seedTemplates() {
  const dir = repoPath("content/templates");
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".docx"))) {
    const key = f.replace(/\.docx$/, "");
    const buf = fs.readFileSync(path.join(dir, f));
    const info = TEMPLATE_INFO[key] ?? { title: key.replace(/-/g, " "), description: "" };
    const existing = await one<{ origin: string; data: Buffer }>("select origin, data from doc_templates where key = $1", [key]);
    const same = !!existing && crypto.createHash("sha1").update(existing.data).digest("hex") === crypto.createHash("sha1").update(buf).digest("hex");
    if (existing && existing.origin !== "seed") {
      // the owner's own wording wins; the log says a supplied update (a new clause) wasn't applied to it
      if (!same) console.log(`Template ${key}: edited in HR, so the wording supplied with this release wasn't applied`);
      continue;
    }
    if (same) continue;
    const placeholders = placeholdersOf(buf);
    // the file that comes with the app is the template's next final version (its earlier wording stays in the history)
    await tx(async (c) => {
      await c.query(
        `insert into doc_templates (key, title, description, data, placeholders) values ($1,$2,$3,$4,$5)
         on conflict (key) do update set title = excluded.title, description = excluded.description, data = excluded.data, placeholders = excluded.placeholders, updated_at = now()`,
        [key, info.title, info.description, buf, JSON.stringify(placeholders)],
      );
      await seedTemplate(c, { key, title: info.title, description: info.description, data: buf, placeholders });
    });
    console.log(`Template ${key}: ${existing ? "updated to the wording supplied with this release" : "added"}`);
  }
}

/**
 * Templates drafted for the owner's approval (content/templates/drafts; the owner, 23 Nov 2026: "Draft one for my
 * approval"): added once as a draft version, used only once someone finalises it in Document templates.
 */
export async function seedDraftTemplates() {
  const dir = repoPath("content/templates/drafts");
  if (!fs.existsSync(dir)) return;
  const DRAFTS: Record<string, { title: string; description: string }> = {
    "certificate-of-service": { title: "Certificate of Service", description: "For a leaver (BCEA s42): dates, position, pay on leaving; the reason only if they ask." },
  };
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".docx"))) {
    const key = f.replace(/\.docx$/, "");
    if (await one("select 1 from doc_template_versions where template_key = $1 union all select 1 from doc_templates where key = $1 limit 1", [key])) continue;
    const buf = fs.readFileSync(path.join(dir, f));
    const info = DRAFTS[key] ?? { title: key.replace(/-/g, " "), description: "" };
    await q(
      `insert into doc_template_versions (template_key, version, status, title, description, data, placeholders, note)
       values ($1, 1, 'draft', $2, $3, $4, $5, 'Drafted with Puriflow HR for your approval')`,
      [key, info.title, info.description, buf, JSON.stringify(placeholdersOf(buf))],
    );
    console.log(`Template ${key}: drafted for approval`);
  }
}

teamRouter.get("/templates", requireCap("team"), async (_req, res) => {
  const { rows } = await q("select id, key, title, description, placeholders, origin, updated_at from doc_templates order by id");
  res.json({ templates: rows.map((t) => ({ ...t, kind: templateKind(t.key, t.title) })) });
});

/** A Word file becomes a draft (of a new template, or of the one with this name): it is used once it is finalised. */
teamRouter.post("/templates", requireCap("settings"), upload.single("file"), async (req, res) => {
  const b = parse(z.object({ title: z.string().trim().min(2).max(120), description: z.string().max(300).optional(), key: z.string().max(80).optional() }), req.body);
  if (!req.file || !/\.docx$/i.test(req.file.originalname)) throw new HttpError(400, "Upload a Word (.docx) file with [Placeholders] in square brackets.");
  const r = await uploadDraft(req, { key: b.key || null, title: b.title, description: b.description ?? null, file: req.file.buffer });
  res.json({ key: r.key, version: r.version, placeholders: r.placeholders, draft: true });
});

teamRouter.get("/templates/:key/file", requireCap("team"), async (req, res) => {
  const t = await one<{ data: Buffer; title: string }>("select data, title from doc_templates where key = $1", [req.params.key]);
  if (!t) throw new HttpError(404, "Template not found");
  res.setHeader("Content-Type", DOCX_MIME);
  res.setHeader("Content-Disposition", `attachment; filename="${t.title.replace(/[^\w\- ]/g, "")} TEMPLATE.docx"`);
  res.end(t.data);
});

const restrictedFor = (req: Request) => ({ sensitive: !can(req.user, "sensitive"), pay: !can(req.user, "pay") });

/** Candidate letters need both the letters page (team) and access to candidates (recruit). */
function requireCandidateLetters(req: Request) {
  if (!can(req.user, "recruit")) throw new HttpError(403, "You don't have access to candidates");
}

/**
 * Who signs a letter for Puriflow: the company's authorised signatory (Settings › Letters & contracts, the owner, 21
 * Nov 2026: "from configurable HR/company profiles"), else whoever prepares it (their own signatory record), else
 * their name and role. Editable on the page. A later change to the signatory's profile reaches letters made from then
 * on; letters already made keep what they were made with.
 */
async function withSigner(req: Request, values: Record<string, string>) {
  const company = await loadCompany();
  const chosen = Number(company.signatoryId) || 0;
  const s =
    (chosen
      ? await one<{ first_name: string; last_name: string; designation: string }>("select first_name, last_name, designation from signatories where id = $1 and active", [chosen])
      : undefined) ??
    (await one<{ first_name: string; last_name: string; designation: string }>(
      "select first_name, last_name, designation from signatories where user_id = $1 and active order by id limit 1",
      [req.user!.id],
    ));
  // no signatory record yet: their name and their role, so the letter never prints an empty designation
  const name = s ? `${s.first_name} ${s.last_name}` : req.user!.name;
  const designation = s?.designation || ROLE_LABELS[req.user!.role] || "";
  return { ...values, "Representative name": name, "Representative designation": designation, "Authorised representative": name, Title: designation };
}

/**
 * The day-to-day probation's duties and what it's assessed on, for the position: its own wording, else the duties on
 * the employee's file (content/duties/probation.json, server/src/team/probationroles.ts).
 */
function withProbation(values: Record<string, string>, fileDuties: string[] = []) {
  const own = probationValuesFor(values.Position);
  const duties = own.Duties ?? (fileDuties.length ? dutiesText([{ heading: "", items: fileDuties }]) : "");
  return { ...values, ...own, Duties: duties };
}

/**
 * The contract pack once the probation is confirmed (the owner, 23 Nov 2026: "Details now, contract later": the
 * Contract of Employment, Duties & Responsibilities and Letter of Employment together). Everything it needs is made
 * ready: the contract (the draft from the hire, else a new one), the Letter of Employment from the file, and a Duties &
 * Responsibilities draft from the duties in their probation agreement (else the role's template). A D&R is finalised
 * by its signatory before it can be sent, so its draft is said; Send for signing then ticks the pack.
 */
teamRouter.post("/employees/:id/contract-pack", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const e = await one<EmpRow>("select * from employees where id = $1", [id]);
  if (!e) throw new HttpError(404, "Employee not found");
  if (e.status === "left") throw new HttpError(400, `${e.first_name} has left.`);
  const caps = capsOf(req);
  // the contract: one per employee, the draft from the hire when there is one
  let contractId = (await one<{ id: number }>("select id from employment_contracts where employee_id = $1 and status = any($2) order by version desc, id desc limit 1", [id, [...CURRENT_CONTRACT]]))?.id ?? null;
  if (!contractId)
    contractId = await tx((cl) =>
      createContract(cl, { employeeId: id, templateKey: "contract-of-employment", title: "Contract of Employment", by: req.user!.id, caps, note: "Prepared when the probation was confirmed" }),
    );
  // the Letter of Employment from the file, unless there is one already
  let letterId = (await one<{ id: number }>("select id from generated_letters where owner_type = 'employee' and owner_id = $1 and template_key = 'letter-of-employment' order by id desc limit 1", [id]))?.id ?? null;
  if (!letterId) {
    const t = await loadTemplate("letter-of-employment");
    if (t) {
      const values = await withSigner(req, letterValues(employeeSource(e, caps), await loadCompany()));
      const r = await fileLetter({
        ownerType: "employee",
        ownerId: id,
        templateKey: t.key,
        title: t.title,
        filename: `${t.title} - ${e.first_name} ${e.last_name}.docx`,
        values,
        data: renderTemplate(t.data, values),
        userId: req.user!.id,
      });
      letterId = r.letterId;
      await audit(req, "letter.generated", "employee", id, { template: t.key, saved: true, contractPack: true });
    }
  }
  // Duties & Responsibilities: the final one, else a draft (theirs, else one made from their probation duties)
  const dr = await one<{ id: number; status: string }>(
    "select id, status from hr_documents where employee_id = $1 and kind = 'duties_responsibilities' and status in ('final', 'draft') order by (status = 'final') desc, id desc limit 1",
    [id],
  );
  let dutiesDraftId: number | null = dr?.status === "draft" ? dr.id : null;
  if (!dr) {
    const agreement = await one<{ values_enc: string | null }>(
      "select values_enc from generated_letters where owner_type = 'employee' and owner_id = $1 and template_key = 'probation-day-to-day' order by id desc limit 1",
      [id],
    );
    const fromAgreement = dutyItems(unseal<Record<string, string>>(agreement?.values_enc ?? null)?.Duties);
    const items = fromAgreement.length ? fromAgreement : e.duties?.length ? e.duties : dutyItems(probationValuesFor(e.job_title).Duties);
    const company = await loadCompany();
    dutiesDraftId = await createDraft(req, {
      kind: "duties_responsibilities",
      employeeId: id,
      data: {
        effectiveDate: saToday(),
        position: e.job_title ?? "",
        natureOfEmployment: natureOfEmployment(e),
        reportsTo: e.manager ?? company.reportingManager ?? "",
        ...(Number(company.signatoryId) ? { signatoryId: Number(company.signatoryId) } : {}),
        sections: items.map((x) => ({ title: x.replace(/;$/, ""), items: [] })),
      },
    });
  }
  res.json({ contractId, letterId, dutiesFinal: dr?.status === "final", dutiesDraftId });
});

/** The positions the probation agreement is filled in for, with their duties (the page's position list). */
teamRouter.get("/letters/probation-positions", requireCap("team"), async (_req, res) => {
  res.json({ positions: await positionsWithApprovals() });
});

/** The owner approves a position's draft wording on screen (23 Nov 2026: O9). */
teamRouter.post("/letters/probation-positions/:key/approve", requireCap("settings"), async (req, res) => {
  const p = await approveWording(String(req.params.key), req.user!.name);
  if (!p) throw new HttpError(404, "That position isn't on the list.");
  await audit(req, "letters.probation_wording_approved", "user", req.user!.id, { position: p.position, key: p.key });
  res.json({ ok: true });
});

/**
 * More duties for the position, suggested by AI (the owner, 23 Nov 2026: "I can also have AI suggestions to add and
 * complement"): only ones that aren't on the list yet; HR picks which go in.
 */
teamRouter.post("/letters/duty-suggestions", requireCap("team.edit"), async (req, res) => {
  const b = parse(z.object({ position: z.string().trim().min(2).max(120), duties: z.array(z.string().max(400)).max(40).default([]) }), req.body);
  if (!aiEnabled()) throw new HttpError(503, "AI features are off. Add the duties yourself, or add ANTHROPIC_API_KEY in Render.");
  const duties = await suggestDuties(b.position, b.duties, { userId: req.user!.id });
  await audit(req, "letters.duties_suggested", "user", req.user!.id, { position: b.position, suggested: duties.length });
  res.json({ duties });
});

/** The values an employee's file gives each known placeholder. */
teamRouter.get("/employees/:id/letter-values", requireCap("team"), async (req, res) => {
  const e = await one<EmpRow>("select * from employees where id = $1", [idParam(req)]);
  if (!e) throw new HttpError(404, "Employee not found");
  const caps = capsOf(req);
  const values = await withSigner(req, withProbation(letterValues(employeeSource(e, caps), await loadCompany()), e.duties));
  if (caps.sensitive && hasSensitiveValues(values)) await audit(req, "letter.values_viewed", "employee", e.id, { forLetter: true });
  res.json({ values, restricted: restrictedFor(req), hints: {} });
});

/** Offer-letter values for a candidate: their details plus the vacancy they applied for. */
teamRouter.get("/candidates/:id/letter-values", requireCap("team"), async (req, res) => {
  requireCandidateLetters(req);
  const c = await loadCandidateOffer(idParam(req));
  if (!c) throw new HttpError(404, "Candidate not found");
  const caps = capsOf(req);
  const values = await withSigner(req, withProbation(letterValues(candidateSource(c, caps), await loadCompany())));
  if (caps.sensitive && hasSensitiveValues(values)) await audit(req, "letter.values_viewed", "candidate", c.id, { forLetter: true });
  res.json({
    values,
    restricted: restrictedFor(req),
    hints: offerHints(c, caps),
    candidate: { id: c.id, name: `${c.first_name} ${c.last_name}`, vacancy: c.vacancy_title ?? c.role_title },
  });
});

/** Values for filling in by hand: today's date and the company defaults only. */
teamRouter.get("/letters/blank-values", requireCap("team"), async (req, res) => {
  res.json({ values: await withSigner(req, letterValues(null, await loadCompany())), restricted: restrictedFor(req), hints: {} });
});

/** Letters already filed for a person, newest first. */
teamRouter.get("/letters/recent", requireCap("team"), async (req, res) => {
  const employee = queryId(req, "employee");
  const candidate = queryId(req, "candidate");
  if (candidate) requireCandidateLetters(req);
  if (!employee && !candidate) return void res.json({ letters: [] });
  // the newest version of each letter first; earlier versions come with it ("replaced by v2")
  const { rows } = await q(
    `select g.id, g.family_id, g.version, g.reason, g.template_key, g.title, g.created_at, g.document_id, u.name as created_by,
            count(*) over (partition by g.family_id)::int as versions,
            max(g.version) over (partition by g.family_id) as latest
       from generated_letters g left join users u on u.id = g.created_by
      where g.owner_type = $1 and g.owner_id = $2 order by max(g.created_at) over (partition by g.family_id) desc, g.family_id, g.version desc limit 40`,
    [candidate ? "candidate" : "employee", candidate || employee],
  );
  res.json({ letters: rows });
});

/** The values a filed letter was made from, to make it again (restricted ones left out for people without access). */
teamRouter.get("/letters/:id/values", requireCap("team"), async (req, res) => {
  const g = await one<{ owner_type: string; owner_id: number; template_key: string; values_enc: string | null }>("select owner_type, owner_id, template_key, values_enc from generated_letters where id = $1", [idParam(req)]);
  if (!g) throw new HttpError(404, "Letter not found");
  if (g.owner_type === "candidate") requireCandidateLetters(req);
  const caps = capsOf(req);
  const values = allowedValues(unseal<Record<string, string>>(g.values_enc) ?? {}, caps);
  if (caps.sensitive && hasSensitiveValues(values)) await audit(req, "letter.values_viewed", g.owner_type, g.owner_id, { letterId: idParam(req) });
  res.json({ templateKey: g.template_key, values, restricted: restrictedFor(req) });
});

teamRouter.post("/letters/generate", requireCap("team"), async (req, res) => {
  const b = parse(
    z.object({
      templateKey: z.string().max(80),
      employeeId: z.number().int().positive().optional(),
      candidateId: z.number().int().positive().optional(),
      // the probation's duties are a list, one per line
      values: z.record(z.string(), z.string().max(8000)).refine((v) => Object.entries(v).every(([k, x]) => k === "Duties" || x.length <= 2000), "A detail is too long."),
      saveToFile: z.boolean().optional(),
      /** this letter corrects one already filed: it becomes that letter's next version */
      corrects: z.number().int().positive().optional(),
      reason: z.string().trim().max(300).optional(),
    }),
    req.body,
  );
  if (b.employeeId && b.candidateId) throw new HttpError(400, "Choose an employee or a candidate, not both.");
  if (b.candidateId) requireCandidateLetters(req);
  const t = await loadTemplate(b.templateKey);
  if (!t) throw new HttpError(404, "Template not found");
  // a contract is made from the employee file once they're hired (the owner, 16 Nov 2026: candidates get letters only)
  if (b.candidateId && templateKind(t.key, t.title) === "contract") throw new HttpError(400, "A contract is made from the employee file once they're hired. Choose a letter.");
  // values someone may not see are never put into a document by them
  const values = allowedValues(b.values, capsOf(req));
  const out = renderTemplate(t.data, values);
  let name = t.title;
  let filed: number | null = null;
  let letterId: number | null = null;
  const owner = b.employeeId
    ? { type: "employee" as const, row: await one<{ id: number; first_name: string; last_name: string }>("select id, first_name, last_name from employees where id = $1", [b.employeeId]) }
    : b.candidateId
      ? { type: "candidate" as const, row: await one<{ id: number; first_name: string; last_name: string }>("select id, first_name, last_name from candidates where id = $1", [b.candidateId]) }
      : null;
  if (owner && !owner.row) throw new HttpError(404, owner.type === "employee" ? "Employee not found" : "Candidate not found");
  let corrects: { familyId: number; id: number; reason: string | null } | null = null;
  if (b.corrects) {
    const g = await one<{ id: number; family_id: number; owner_type: string; owner_id: number; template_key: string }>("select id, family_id, owner_type, owner_id, template_key from generated_letters where id = $1", [b.corrects]);
    if (!g || !owner?.row || g.owner_type !== owner.type || g.owner_id !== owner.row.id) throw new HttpError(400, "The letter being corrected isn't on this person's file.");
    if (g.template_key !== t.key) throw new HttpError(400, "A correction uses the same letter. Choose that letter again, or make a new one instead.");
    if (!b.saveToFile || !can(req.user, "team.edit")) throw new HttpError(400, "A correction is saved to the person's documents, next to the letter it corrects.");
    corrects = { familyId: g.family_id, id: g.id, reason: b.reason || null };
  }
  // the same letter made again for the same person while the last one hasn't been sent: that one, updated (never a
  // second copy)
  let again = false;
  if (!corrects && owner?.row && b.saveToFile && can(req.user, "team.edit")) {
    const prev = await one<{ id: number; family_id: number }>(
      `select g.id, g.family_id from generated_letters g
        where g.owner_type = $1 and g.owner_id = $2 and g.template_key = $3
          and not exists (select 1 from signing_items s where s.kind = 'letter' and s.ref_id = g.id)
          and g.version = (select max(version) from generated_letters x where x.family_id = g.family_id)
        order by g.id desc limit 1`,
      [owner.type, owner.row.id, t.key],
    );
    if (prev) {
      corrects = { familyId: prev.family_id, id: prev.id, reason: null };
      again = true;
    } else {
      // sent and not signed yet: the new one is its next version, not a second copy beside it (the owner, 24 Nov 2026:
      // "if I make a new one, the old one must be deleted … to prevent duplications"); sending it replaces the old link
      const out = await one<{ id: number; family_id: number }>(
        `select g.id, g.family_id from generated_letters g
          where g.owner_type = $1 and g.owner_id = $2 and g.template_key = $3
            and g.version = (select max(version) from generated_letters x where x.family_id = g.family_id)
            and exists (select 1 from signing_items s where s.kind = 'letter' and s.ref_id = g.id)
            and not exists (select 1 from signing_items s where s.kind = 'letter' and s.ref_id = g.id and s.filed_at is not null)
          order by g.id desc limit 1`,
        [owner.type, owner.row.id, t.key],
      );
      if (out) {
        corrects = { familyId: out.family_id, id: out.id, reason: "Made again" };
        again = true;
      }
    }
  }
  let version = 1;
  if (owner?.row) {
    name = `${t.title} - ${owner.row.first_name} ${owner.row.last_name}`;
    if (b.saveToFile && can(req.user, "team.edit")) {
      if (corrects && !again) name = `${name} (corrected)`;
      const r = await fileLetter({ ownerType: owner.type, ownerId: owner.row.id, templateKey: t.key, title: t.title, filename: `${name}.docx`, values, data: out, userId: req.user!.id, corrects, replaceUnsent: again });
      filed = r.documentId;
      letterId = r.letterId;
      version = (await one<{ version: number }>("select version from generated_letters where id = $1", [r.letterId]))?.version ?? 1;
    }
  }
  await audit(req, "letter.generated", owner?.type ?? "employee", owner?.row?.id ?? null, { template: b.templateKey, saved: filed !== null, documentId: filed, ...(corrects ? { corrects: corrects.id, version } : {}) });
  res.setHeader("Content-Type", DOCX_MIME);
  res.setHeader("Content-Disposition", `attachment; filename="${name.replace(/[^\w\- ]/g, "")}.docx"`);
  if (filed) res.setHeader("X-Filed-Document", String(filed));
  // the letter saved, to send for signing straight from Letters
  if (letterId) res.setHeader("X-Letter-Id", String(letterId));
  res.end(out);
});

teamRouter.put("/roles/:id/duties", requireCap("team.edit"), async (req, res) => {
  const { duties } = parse(z.object({ duties: z.array(z.string().max(400)).max(10) }), req.body);
  await q("update job_roles set duties = $2 where id = $1", [idParam(req), JSON.stringify(duties)]);
  res.json({ ok: true });
});
