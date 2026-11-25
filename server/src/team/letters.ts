// Shared by the letters page, employment contracts and the hire flow: the employee row,
// filling Word templates, the values a person's file gives each placeholder, and filing
// the generated document (with the values used, encrypted) on the person's record.
import type { Request } from "express";
import type pg from "pg";
import { z } from "zod";
import PizZip from "pizzip";
import Docxtemplater from "docxtemplater";
import {
  allowedFor,
  branchFromLocation,
  dutiesFromText,
  isCalendarDate,
  letterValues,
  natureOfEmployment,
  parseSalary,
  placeholderRestriction,
  templateKind,
  type LetterSource,
  type ViewerCaps,
} from "../../../shared/team.js";
import { dutyGroups, dutyLine } from "../../../shared/probation.js";
import { db, tx } from "../db.js";
import { seal, unseal } from "../crypto.js";
import { can } from "../auth.js";
import { CATEGORIES, saveDocument } from "../documents.js";

export type Runner = Pick<pg.PoolClient, "query">;

export type EmpRow = {
  id: number;
  candidate_id: number | null;
  employee_no: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  date_of_birth: string | null;
  emergency_contact: string | null;
  address_enc: string | null;
  id_number_enc: string | null;
  tax_number_enc: string | null;
  bank_enc: string | null;
  salary_enc: string | null;
  job_title: string | null;
  department: string | null;
  branch: string | null;
  manager: string | null;
  employment_type: string;
  contract_type?: string | null;
  contract_type_other?: string | null;
  start_date: string | null;
  probation_months: number;
  probation_end_date?: string | null;
  contract_end_date?: string | null;
  days_per_week?: number | null;
  working_hours: string | null;
  weekly_hours: string | null;
  pay_day: string;
  commission: string;
  duties: string[];
  status: string;
  end_date: string | null;
  end_reason: string | null;
  notes: string | null;
  updated_at?: Date;
};

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** A calendar date from a date picker (2026-11-02), or blank. */
export const dateField = z
  .string()
  .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Choose a valid date")
  .refine((s) => !s || isCalendarDate(s), "Choose a valid date");

export const capsOf = (req: Request): ViewerCaps => ({ sensitive: can(req.user, "sensitive"), pay: can(req.user, "pay") });

export async function loadCompany(runner: Runner = db()) {
  const r = await runner.query<{ value: Record<string, string> }>("select value from settings where key = 'company'");
  return r.rows[0]?.value ?? {};
}

/** Next free employee number. Call inside a transaction: the lock keeps two new files from getting the same number. */
export async function nextEmployeeNo(runner: Runner) {
  await runner.query("select pg_advisory_xact_lock(727102)");
  const r = await runner.query<{ n: number }>("select coalesce(max(nullif(regexp_replace(employee_no, '\\D', '', 'g'), '')::int), 0) + 1 as n from employees");
  return `PF-${String(r.rows[0]?.n ?? 1).padStart(3, "0")}`;
}

// ---------------------------------------------------------------- Word templates

const OPTS = { delimiters: { start: "[", end: "]" }, paragraphLoop: true, linebreaks: true };

/** The [placeholders] in a Word template, in order of appearance. */
export function placeholdersOf(buf: Buffer): string[] {
  const found: string[] = [];
  new Docxtemplater(new PizZip(buf), {
    ...OPTS,
    parser: (tag: string) => ({
      get: () => {
        if (!found.includes(tag)) found.push(tag);
        return "";
      },
    }),
  }).render({});
  return found;
}

/**
 * The duties' text as the agreement's list (the day-to-day probation, 23 Nov 2026): each group's heading (none: no
 * heading line) and its duties, each ending as a list line does.
 */
const dutyList = (text?: string) =>
  dutyGroups(text).map((g) => ({ "Duty heading": g.heading, "Duty items": g.items.map((x) => ({ Duty: dutyLine(x) })) }));

/**
 * Fill a template. Blank values stay as [placeholders] so a reader sees what's missing; unused duty lines disappear.
 * A [#Duties]…[/Duties] block repeats for each group of duties (under [Duty heading], each [Duty]).
 */
export function renderTemplate(buf: Buffer, values: Record<string, string>): Buffer {
  const lists: Record<string, unknown> = { Duties: dutyList(values.Duties) };
  const doc = new Docxtemplater(new PizZip(buf), {
    ...OPTS,
    parser: (tag: string) => ({
      get: (scope: unknown, context?: { num?: number }) => {
        // inside the list: the group's or the duty's own value (else the enclosing one's)
        if (context?.num) return scope && typeof scope === "object" && tag in scope ? (scope as Record<string, unknown>)[tag] : undefined;
        if (tag in lists) return lists[tag];
        return tag in values && values[tag] !== "" ? values[tag] : tag.startsWith("Duty ") ? "" : `[${tag}]`;
      },
    }),
  });
  doc.render({});
  return doc.getZip().generate({ type: "nodebuffer", compression: "DEFLATE" }) as Buffer;
}

export async function loadTemplate(key: string, runner: Runner = db()) {
  const r = await runner.query<{ key: string; title: string; data: Buffer; placeholders: string[] }>("select key, title, data, placeholders from doc_templates where key = $1", [key]);
  return r.rows[0];
}

/** Drop values the person may not fill in (ID, bank, pay…), so they stay as placeholders. */
export function allowedValues(values: Record<string, string>, caps: ViewerCaps) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) if (allowedFor(placeholderRestriction(k), caps)) out[k] = v;
  return out;
}

export const hasSensitiveValues = (values: Record<string, string>) => Object.entries(values).some(([k, v]) => placeholderRestriction(k) === "sensitive" && !!v?.trim());

/** Contracts and letters are filed under their own document category ("letter" once the documents module has it). */
export function documentCategory(templateKey: string, title = "") {
  return templateKind(templateKey, title) === "letter" && CATEGORIES.letter ? "letter" : "contract";
}

/**
 * File a generated document on the person's record. A document that contains ID, tax, bank or
 * address details is marked protected, so only people with the `sensitive` capability can open it.
 */
export async function fileDocument(o: {
  ownerType: "employee" | "candidate";
  ownerId: number;
  category: string;
  filename: string;
  data: Buffer;
  mime?: string;
  sensitive: boolean;
  userId: number;
}) {
  const id = await saveDocument({ ownerType: o.ownerType, ownerId: o.ownerId, category: o.category, filename: o.filename, mime: o.mime ?? DOCX_MIME, data: o.data, userId: o.userId });
  if (o.sensitive) await db().query("update documents set sensitive = true where id = $1", [id]);
  return id;
}

/**
 * File a generated letter and keep the values it was made from (encrypted) beside it. A correction (`corrects`) is
 * the next version of that letter: the earlier one stays on file, and the two can be compared.
 */
export async function fileLetter(o: {
  ownerType: "employee" | "candidate";
  ownerId: number;
  templateKey: string;
  title: string;
  filename: string;
  values: Record<string, string>;
  data: Buffer;
  userId: number;
  corrects?: { familyId: number; id: number; reason: string | null } | null;
  /** an automatic update (from the file, or the same letter made again): it replaces the unsent copy, never beside it */
  replaceUnsent?: boolean;
}) {
  const documentId = await fileDocument({
    ownerType: o.ownerType,
    ownerId: o.ownerId,
    category: documentCategory(o.templateKey, o.title),
    filename: o.filename,
    data: o.data,
    sensitive: hasSensitiveValues(o.values),
    userId: o.userId,
  });
  const id = await tx(async (c) => {
    const nid = (await c.query<{ id: number }>("select nextval(pg_get_serial_sequence('generated_letters', 'id'))::int as id")).rows[0]!.id;
    let family = nid;
    let version = 1;
    if (o.corrects) {
      await c.query("select pg_advisory_xact_lock(727103, $1)", [o.corrects.familyId]);
      family = o.corrects.familyId;
      version = (await c.query<{ v: number }>("select coalesce(max(version), 0)::int + 1 as v from generated_letters where family_id = $1", [family])).rows[0]!.v;
    }
    await c.query(
      `insert into generated_letters (id, family_id, version, corrects_id, reason, owner_type, owner_id, template_key, title, values_enc, document_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [nid, family, version, o.corrects?.id ?? null, o.corrects?.reason ?? null, o.ownerType, o.ownerId, o.templateKey, o.title, seal(o.values), documentId, o.userId],
    );
    return nid;
  });
  // one copy of a letter until it's sent (the owner, 22 Nov 2026: "when I create a draft and save it creates more drafts.
  // It must not create more drafts, just save and use it"): an automatic update replaces the earlier versions never
  // sent for signing; one that was sent stays, as what the person received. A correction HR makes with a reason keeps
  // the earlier version, to compare (the personnel file lists only the latest).
  if (o.replaceUnsent) await dropUnsentEarlier(id);
  return { documentId, letterId: id };
}

/** The earlier versions of a letter that were never sent for signing, gone (their filed copy with them). */
export async function dropUnsentEarlier(letterId: number) {
  await db().query(
    `delete from documents where id in (
       select g.document_id from generated_letters g, generated_letters me
        where me.id = $1 and g.family_id = me.family_id and g.id <> me.id
          and not exists (select 1 from signing_items s where s.kind = 'letter' and s.ref_id = g.id))`,
    [letterId],
  );
}

// ---------------------------------------------------------------- values from a person's file

export function employeeSource(e: EmpRow, caps: ViewerCaps): LetterSource {
  return {
    fullName: `${e.first_name} ${e.last_name}`,
    firstName: e.first_name,
    lastName: e.last_name,
    employeeNo: e.employee_no,
    department: e.department,
    phone: e.phone,
    email: e.email,
    jobTitle: e.job_title,
    manager: e.manager,
    branch: e.branch,
    startDate: e.start_date,
    endDate: e.end_date,
    endReason: e.end_reason,
    employmentType: natureOfEmployment(e),
    salary: caps.pay ? unseal<number>(e.salary_enc) : null,
    payDay: e.pay_day,
    commission: e.commission,
    workingHours: e.working_hours,
    weeklyHours: e.weekly_hours,
    // the employee file shows 5 until someone sets it (as the leave balances count it)
    daysPerWeek: e.days_per_week ?? 5,
    probationMonths: e.probation_months,
    contractType: e.contract_type,
    contractTypeOther: e.contract_type_other,
    contractEndDate: e.contract_end_date,
    duties: e.duties ?? [],
    address: caps.sensitive ? unseal<string>(e.address_enc) : null,
    idNumber: caps.sensitive ? unseal<string>(e.id_number_enc) : null,
    taxNumber: caps.sensitive ? unseal<string>(e.tax_number_enc) : null,
    bank: caps.sensitive ? unseal<string>(e.bank_enc) : null,
  };
}

type CandidateOffer = {
  id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  id_number_enc: string | null;
  address_enc: string | null;
  role_title: string | null;
  role_duties: string[] | null;
  vacancy_title: string | null;
  location: string | null;
  employment_type: string | null;
  salary: string | null;
  vacancy_duties: string | null;
};

export async function loadCandidateOffer(candidateId: number, runner: Runner = db()) {
  const r = await runner.query<CandidateOffer>(
    `select c.id, c.first_name, c.last_name, c.email, c.phone, c.id_number_enc, c.address_enc, r.title as role_title, r.duties as role_duties,
            v.title as vacancy_title, v.location, v.employment_type, v.salary, v.duties as vacancy_duties
       from candidates c left join job_roles r on r.id = c.role_id left join vacancies v on v.id = c.vacancy_id where c.id = $1`,
    [candidateId],
  );
  return r.rows[0];
}

/** Hints shown beside a field when the advert gives a range rather than one figure. */
export function offerHints(c: Pick<CandidateOffer, "salary">, caps: ViewerCaps): Record<string, string> {
  const s = parseSalary(c.salary);
  return caps.pay && c.salary && s.amount == null ? { Amount: `Advertised: ${c.salary}. Enter the agreed figure.` } : {};
}

/** Offer-letter values for a candidate: their details plus the vacancy (title, branch, type, salary, duties). */
export function candidateSource(c: CandidateOffer, caps: ViewerCaps): LetterSource {
  const duties = c.role_duties?.length ? c.role_duties : dutiesFromText(c.vacancy_duties);
  return {
    fullName: `${c.first_name} ${c.last_name}`,
    firstName: c.first_name,
    lastName: c.last_name,
    phone: c.phone,
    email: c.email,
    // the role they are being hired into (the vacancy is the advert, e.g. "Admin" for a Retail Sales Administrator)
    jobTitle: c.role_title ?? c.vacancy_title,
    branch: branchFromLocation(c.location),
    employmentType: c.employment_type,
    salary: caps.pay ? parseSalary(c.salary).amount : null,
    duties,
    address: caps.sensitive ? unseal<string>(c.address_enc) : null,
    idNumber: caps.sensitive ? unseal<string>(c.id_number_enc) : null,
  };
}

/**
 * Contract values for an employee: their file first; anything still blank is taken from the
 * vacancy they were hired from (salary, nature of employment, title, branch, duties).
 */
export async function employeeContractValues(employeeId: number, caps: ViewerCaps, runner: Runner = db()) {
  const e = (await runner.query<EmpRow>("select * from employees where id = $1", [employeeId])).rows[0];
  if (!e) return null;
  const company = await loadCompany(runner);
  const values = letterValues(employeeSource(e, caps), company);
  if (e.candidate_id) {
    const c = await loadCandidateOffer(e.candidate_id, runner);
    if (c) {
      const offer = letterValues(candidateSource(c, caps), company);
      for (const k of ["Amount", "Job title", "Branch / place of work", "Fourways / Ferndale-Bryanston", "ID number"]) if (!values[k] && offer[k]) values[k] = offer[k];
      const duty = (i: number) => `Duty ${i + 1}`;
      if (!values[duty(0)]) for (let i = 0; i < 10; i++) values[duty(i)] = offer[duty(i)] ?? "";
    }
  }
  return { employee: e, values };
}
