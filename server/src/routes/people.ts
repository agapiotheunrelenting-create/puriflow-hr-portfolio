// Looking after people once they're hired (the owner, 5 Nov 2026): each new employee's onboarding checklist, where
// their probation stands, the reminders that keep the business compliant, and payslips. The rules are in
// shared/people.ts and server/src/team/payslips.ts; this file gathers the facts and keeps the records.
import { Router, type Request } from "express";
import { z } from "zod";
import { one, q } from "../db.js";
import { unseal } from "../crypto.js";
import { HttpError, idParam, parse, MONTH } from "../http.js";
import { can, requireCap, type SessionUser } from "../auth.js";
import { audit } from "../audit.js";
import { emailEnabled, sendEmail } from "../email.js";
import { probationPayDay } from "../../../shared/probation.js";
import { longDate } from "../../../shared/docmodel.js";
import { saveDocument } from "../documents.js";
import { renderPdf } from "../docs/pdf.js";
import { loadLetterhead } from "../docs/letterhead.js";
import { sendPdf } from "../docs/versionroutes.js";
import { saToday } from "../../../shared/sa-time.js";
import { fillMessage } from "../../../shared/messages.js";
import { leaveBalances, probationLastDay, proRataPay, weekSchedule, type LeaveRecord, type PayFigures, type ProRata } from "../../../shared/team.js";
import {
  EXPIRING,
  MANUAL_OFFBOARDING,
  MANUAL_ONBOARDING,
  OFFBOARDING_KEYS,
  ONBOARDING_KEYS,
  daysBetween,
  inOffboarding,
  inOnboarding,
  offboardingReminders,
  offboardingStatus,
  onboardingStatus,
  payrollReminders,
  peopleReminders,
  documentsInReminders,
  previousMonth,
  probationStatus,
  sortReminders,
  type ExpiringDoc,
  type OffboardingFacts,
  type OnboardingFacts,
  type PersonFacts,
  type ProbationReview,
  type Reminder,
  type Tick,
} from "../../../shared/people.js";
import { monthScheduledHours, payslipFilename, payslipModel, payslipProblem, type PayslipEmployee } from "../team/payslips.js";
import { paySettings } from "./team.js";
import { findDuplicates, removeDuplicates } from "../team/duplicates.js";
import { savedText } from "./messages.js";

export const peopleRouter = Router();

// ---------------------------------------------------------------- the facts

type FactRow = {
  id: number;
  first_name: string;
  last_name: string;
  job_title: string | null;
  status: string;
  contractToSend: boolean;
  start_date: string | null;
  contract_type: string | null;
  contract_end_date: string | null;
  probation_months: number | null;
  probation_end_date: string | null;
} & { [K in keyof OnboardingFacts]: boolean } & { licence: boolean };

const docOf = (cat: string) => `exists (select 1 from documents d where d.owner_type = 'employee' and d.owner_id = e.id and d.category = '${cat}')`;
/**
 * A contract file that shows a signed contract: one uploaded by hand (a signed scan), or the signed copy of a contract,
 * never the generated file of a contract still in draft, waiting for signature, cancelled or replaced (the owner, 10 Nov 2026: the
 * checklist showed "Signed contract" for a contract that was only drafted).
 */
const signedContractFile = `exists (select 1 from documents d where d.owner_type = 'employee' and d.owner_id = e.id and d.category = 'contract'
  and not exists (select 1 from employment_contracts c where c.document_id = d.id and c.status in ('draft', 'sent', 'cancelled', 'superseded'))
  -- never a document made from a template (filled in, not signed), nor a file sent out to be signed: its signed copy
  -- counts when it comes back (the owner's review, 16 Nov 2026)
  and not exists (select 1 from generated_letters g where g.document_id = d.id)
  and not exists (select 1 from signing_items s where s.kind = 'file' and s.ref_id = d.id))`;
/** A details or payroll form with an ID number in it, ticked verified by HR against the attached copy (shared/onfile.ts countsAs). */
const idInForm = `exists (select 1 from documents d where d.owner_type = 'employee' and d.owner_id = e.id and d.category in ('payroll', 'particulars')
  and d.extracted->>'sealedIdentity' is not null and d.verified_at is not null)`;
/** A Duties & Responsibilities file, unless it is the record of a voided one. */
const dutiesFile = `exists (select 1 from documents d where d.owner_type = 'employee' and d.owner_id = e.id and d.category = 'duties'
  and not exists (select 1 from hr_documents h where (h.docx_document_id = d.id or h.pdf_document_id = d.id) and h.status = 'void'))`;

/** Everyone still employed (sample files left out), with what their file shows for onboarding. */
async function facts(employeeId?: number) {
  const { rows } = await q<FactRow>(
    `select e.id, e.first_name, e.last_name, e.job_title, e.status, e.start_date, e.contract_type, e.contract_end_date, e.probation_months, e.probation_end_date,
            (exists (select 1 from employment_contracts c where c.employee_id = e.id and c.status in ('signed', 'active')) or ${signedContractFile}) as "contractSigned",
            (exists (select 1 from hr_documents h where h.employee_id = e.id and h.kind = 'duties_responsibilities' and h.status = 'final') or ${dutiesFile}) as "dutiesFinal",
            (${docOf("id")} or ${idInForm}) as "idCopy",
            e.tax_number_enc is not null as "taxNumber",
            e.bank_enc is not null as "bankDetails",
            coalesce(trim(e.emergency_contact), '') <> '' as "emergencyContact",
            e.salary_enc is not null as "onPayroll",
            exists (select 1 from pay_records p where p.employee_id = e.id) as "onPayRun",
            exists (select 1 from academy_learners a where a.employee_id = e.id) as academy,
            (exists (select 1 from academy_learners a where a.employee_id = e.id and a.undertaking_filed_at is not null) or ${docOf("undertaking")}) as undertaking,
            ${docOf("licence")} as licence,
            -- the contract still to send: a draft, none out or signed yet
            (exists (select 1 from employment_contracts k where k.employee_id = e.id and k.status = 'draft')
              and not exists (select 1 from employment_contracts k where k.employee_id = e.id and k.status in ('sent', 'signed', 'active'))) as "contractToSend"
       from employees e
      where e.status <> 'left' and not e.is_demo ${employeeId ? "and e.id = $1" : ""}
      order by e.last_name, e.first_name`,
    employeeId ? [employeeId] : [],
  );
  const ids = rows.map((r) => r.id);
  const ticks = (
    await q<Tick & { employee_id: number }>(
      `select o.employee_id, o.item, o.done_at, u.name as by_name from employee_onboarding o left join users u on u.id = o.done_by where o.employee_id = any($1)`,
      [ids],
    )
  ).rows;
  const reviews = (
    await q<{ employee_id: number; data_enc: string; finalised_at: Date }>(
      "select employee_id, data_enc, finalised_at from hr_documents where kind = 'probation_review' and status = 'final' and employee_id = any($1)",
      [ids],
    )
  ).rows.map((r) => {
    const d = unseal<{ outcome?: string; extendedTo?: string | null }>(r.data_enc) ?? {};
    return { employee_id: r.employee_id, review: { outcome: d.outcome ?? "", extendedTo: d.extendedTo ?? null, finalisedAt: new Date(r.finalised_at).toISOString() } as ProbationReview };
  });
  // a final disciplinary outcome of dismissal: the file should show they've left (or are on notice)
  const dismissals = (
    await q<{ employee_id: number; data_enc: string; finalised_at: Date }>(
      "select employee_id, data_enc, finalised_at from hr_documents where kind = 'disciplinary_outcome' and status = 'final' and employee_id = any($1)",
      [ids],
    )
  ).rows
    .map((r) => ({ employee_id: r.employee_id, d: unseal<{ outcome?: string; dismissalDate?: string }>(r.data_enc) ?? {} }))
    .filter((x) => x.d.outcome === "Dismissal");
  return rows.map((r) => ({
    row: r,
    onboarding: onboardingStatus(r, ticks.filter((t) => t.employee_id === r.id)),
    reviews: reviews.filter((x) => x.employee_id === r.id).map((x) => x.review),
    lastDay: probationLastDay(r),
    dismissal: dismissals.find((x) => x.employee_id === r.id) ? { date: dismissals.find((x) => x.employee_id === r.id)!.d.dismissalDate ?? null } : null,
  }));
}

/**
 * Who is leaving or has left in the last 60 days, with the leaving checklist (the owner, 23 Nov 2026: A6). Final pay,
 * the final payslip and the Certificate of Service tick themselves from the file; the rest HR ticks.
 */
async function leavers(employeeId?: number) {
  const { rows } = await q<{ id: number; first_name: string; last_name: string; status: string; end_date: string | null } & OffboardingFacts>(
    `select e.id, e.first_name, e.last_name, e.status, e.end_date::text,
            exists (select 1 from pay_records p where p.employee_id = e.id and p.period = to_char(e.end_date, 'YYYY-MM')) as "finalPay",
            exists (select 1 from payslips s where s.employee_id = e.id and s.period = to_char(e.end_date, 'YYYY-MM')) as "finalPayslip",
            exists (select 1 from generated_letters g where g.owner_type = 'employee' and g.owner_id = e.id and g.template_key = 'certificate-of-service') as certificate
       from employees e
      where e.status in ('notice', 'left') and not e.is_demo ${employeeId ? "and e.id = $1" : "and (e.status = 'notice' or e.end_date >= current_date - 60)"}`,
    employeeId ? [employeeId] : [],
  );
  const ticks = (
    await q<Tick & { employee_id: number }>(
      `select o.employee_id, o.item, o.done_at, u.name as by_name from employee_onboarding o left join users u on u.id = o.done_by where o.employee_id = any($1) and o.item like 'off\\_%'`,
      [rows.map((r) => r.id)],
    )
  ).rows;
  return rows.map((r) => ({ row: r, offboarding: offboardingStatus(r, ticks.filter((t) => t.employee_id === r.id)) }));
}

// ---------------------------------------------------------------- one employee: onboarding and probation

/**
 * What they're paid for the month, on the employee's page (the owner, 11 Nov 2026: "on their file how much they need
 * to get paid for the month"; 22 Nov 2026: "her salary this month is 7000, why is it not updating as per month"):
 * always this month (the full salary, or pro rata when not worked in full), and last month too while it was pro rata
 * (they started or left in it) and its payslip isn't issued yet. The same sum as Pay and the payslip (contract clause
 * 6.5). Only for people who see pay.
 */
async function proRataFor(id: number, today: string): Promise<(ProRata & { period: string; full?: boolean })[]> {
  const e = await one<{ salary_enc: string | null; start_date: string | null; end_date: string | null; working_hours: string | null; weekly_hours: string | null; days_per_week: number | null }>(
    "select salary_enc, start_date::text, end_date::text, working_hours, weekly_hours, days_per_week from employees where id = $1",
    [id],
  );
  const salary = e ? unseal<number>(e.salary_enc) : null;
  if (!e || !salary) return [];
  const schedule = weekSchedule(e.working_hours, e.weekly_hours, e.days_per_week);
  const month = today.slice(0, 7);
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, "0")}`;
  const lastPaid = !!(await one("select 1 from payslips where employee_id = $1 and period = $2", [id, last]));
  const out: (ProRata & { period: string; full?: boolean })[] = [];
  for (const period of [last, month]) {
    // not yet started, or gone before the month
    if (e.start_date && e.start_date.slice(0, 7) > period) continue;
    if (e.end_date && e.end_date.slice(0, 7) < period) continue;
    const p = proRataPay({ salary, period, start: e.start_date, end: e.end_date, schedule });
    if (period === last) {
      // last month: only a pro rata one still to be paid
      if (p && (p.started || p.left) && !lastPaid) out.push({ ...p, period });
      continue;
    }
    if (p) out.push({ ...p, period });
    else {
      // worked in full: the month's salary
      const hours = (schedule ? monthScheduledHours(period, schedule) : null) ?? 0;
      const [yy, mm] = period.split("-").map(Number) as [number, number];
      const end = new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10);
      out.push({ period, from: `${period}-01`, to: end, monthHours: hours, workedHours: hours, amount: salary, started: false, left: false, full: true });
    }
  }
  // this month first
  return out.reverse();
}

peopleRouter.get("/employees/:id/people", requireCap("team"), async (req, res) => {
  const id = idParam(req);
  const today = saToday();
  const l = (await leavers(id))[0];
  const offboarding = l && inOffboarding(l.row.status, l.row.end_date, today) ? { ...l.offboarding, endDate: l.row.end_date } : null;
  const f = (await facts(id))[0];
  if (!f) return res.json({ onboarding: null, probation: null, proRata: [], offboarding });
  res.json({
    offboarding,
    onboarding: { ...f.onboarding, show: inOnboarding(f.row.start_date, today) },
    probation: probationStatus(f.lastDay, f.reviews, today),
    proRata: can(req.user, "pay") ? await proRataFor(id, today) : [],
  });
});

peopleRouter.put("/employees/:id/onboarding/:item", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const item = String(req.params.item);
  if (!ONBOARDING_KEYS.includes(item) && !OFFBOARDING_KEYS.includes(item)) throw new HttpError(404, "That step isn't on the checklist.");
  if (!MANUAL_ONBOARDING.includes(item) && !MANUAL_OFFBOARDING.includes(item)) throw new HttpError(400, "This step is ticked by itself once the file shows it.");
  const b = parse(z.object({ done: z.boolean() }), req.body);
  if (!(await one("select 1 from employees where id = $1", [id]))) throw new HttpError(404, "Employee not found");
  if (b.done)
    await q("insert into employee_onboarding (employee_id, item, done_by) values ($1, $2, $3) on conflict (employee_id, item) do nothing", [id, item, req.user!.id]);
  else await q("delete from employee_onboarding where employee_id = $1 and item = $2", [id, item]);
  await audit(req, b.done ? "employee.onboarding_done" : "employee.onboarding_undone", "employee", id, { item });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- reminders

/**
 * Documents out for signing that haven't come back (the owner, 23 Nov 2026: "Not signed yet" reminders with Send
 * again): three days after sending, the day before the link runs out, and once it has (for two weeks). One reminder a
 * person, the newest link of each document only; it clears when the copy is filed, the link stopped or sent back.
 */
export async function unsignedReminders(candidates: boolean): Promise<Reminder[]> {
  const rows = (
    await q<{ employee_id: number | null; candidate_id: number | null; first_name: string; last_name: string; n: number; first_sent: string; next_expiry: string | null; expired: number }>(
      `select s.employee_id, case when s.employee_id is null then s.candidate_id end as candidate_id,
              coalesce(e.first_name, c.first_name) as first_name, coalesce(e.last_name, c.last_name) as last_name,
              count(*)::int as n, min(s.sent_at)::text as first_sent, min(s.expires_at) filter (where s.expires_at > now())::text as next_expiry,
              count(*) filter (where s.expires_at <= now())::int as expired
         from signing_items s
         left join employees e on e.id = s.employee_id
         left join candidates c on c.id = s.candidate_id
        where s.filed_at is null and s.cancelled_at is null and s.returned_at is null
          and (s.sent_at <= now() - interval '3 days' or s.expires_at <= now() + interval '1 day')
          and s.expires_at > now() - interval '14 days'
          and (e.id is null or (e.status <> 'left' and not e.is_demo))
          and (s.employee_id is not null or (c.anonymised_at is null and not c.is_demo))
          -- the newest link for the document only: an older one sent again isn't still owed
          and not exists (select 1 from signing_items n where n.kind = s.kind and n.ref_id = s.ref_id and n.id > s.id
                            and coalesce(n.employee_id, -n.candidate_id) = coalesce(s.employee_id, -s.candidate_id))
        group by 1, 2, 3, 4`,
    )
  ).rows.filter((r) => r.employee_id || candidates);
  return rows.map((r): Reminder => {
    const who = `${r.first_name} ${r.last_name}`.trim();
    const page = r.employee_id ? `/team/${r.employee_id}` : `/candidates/${r.candidate_id}`;
    const docs = r.n === 1 ? "a document" : `${r.n} documents`;
    return {
      key: `unsigned:${r.employee_id ? `e${r.employee_id}` : `c${r.candidate_id}`}:${r.first_sent.slice(0, 10)}:${r.n}:${r.expired}`,
      kind: "unsigned",
      tone: r.expired ? "bad" : "warn",
      title: r.expired ? `${who}: ${docs} not signed, the link ran out` : `${who}: ${docs} not signed yet`,
      detail: r.expired ? undefined : r.next_expiry ? `The link works until ${longDate(r.next_expiry.slice(0, 10))}.` : undefined,
      due: r.next_expiry?.slice(0, 10) ?? null,
      ...(r.employee_id ? { employeeId: r.employee_id } : {}),
      link: `${page}?sign=1&again=1`,
      action: "Send again",
    };
  });
}

/**
 * Performance reviews and knowledge checks that are due (the owner, 23 Nov 2026: they were only on the Dashboard, or
 * nowhere): from a week before, and up to two months late; each with the button that starts it.
 */
async function reviewAndCheckReminders(today: string): Promise<Reminder[]> {
  const out: Reminder[] = [];
  const { reviewsDue } = await import("../hrforms/routes.js");
  for (const p of await reviewsDue()) {
    if (!p.due) continue;
    const left = daysBetween(today, p.due);
    if (left > 7 || left < -60) continue;
    out.push({
      key: `review:${p.id}:${p.due}`,
      kind: "performance_review",
      tone: left < 0 ? "warn" : "info",
      title: `${p.name}: performance review ${left < 0 ? `due since ${longDate(p.due)}` : left === 0 ? "due today" : `due ${longDate(p.due)}`}`,
      due: p.due,
      employeeId: p.id,
      link: `/hr-documents/new?kind=performance_review&employee=${p.id}`,
      action: "Performance review",
    });
  }
  const checks = (
    await q<{ id: number; first_name: string; last_name: string; due: string }>(
      `select e.id, e.first_name, e.last_name, coalesce(k.next_due, (k.marked_at + interval '2 months')::date, (e.start_date + interval '2 months')::date)::text as due
         from employees e
         left join lateral (select marked_at, next_due from knowledge_checks k where k.employee_id = e.id and k.status = 'marked' order by marked_at desc limit 1) k on true
        where e.status <> 'left' and not e.is_demo
          and coalesce(k.next_due, (k.marked_at + interval '2 months')::date, (e.start_date + interval '2 months')::date) between $1::date - 60 and $1::date + 7
          and not exists (select 1 from knowledge_checks o where o.employee_id = e.id and o.status in ('draft', 'issued'))`,
      [today],
    )
  ).rows;
  for (const c of checks) {
    const left = daysBetween(today, c.due);
    out.push({
      key: `knowledge:${c.id}:${c.due}`,
      kind: "knowledge_check",
      tone: left < 0 ? "warn" : "info",
      title: `${c.first_name} ${c.last_name}: knowledge check ${left < 0 ? `due since ${longDate(c.due)}` : left === 0 ? "due today" : `due ${longDate(c.due)}`}`,
      due: c.due,
      employeeId: c.id,
      link: `/knowledge?employee=${c.id}`,
      action: "Knowledge check",
    });
  }
  return out;
}

/** Everything due for this person's role, most urgent first (the Reminders page, its badge, and Elara). */
export async function remindersFor(user: SessionUser): Promise<Reminder[]> {
  const req = { user };
  const today = saToday();
  const out: Reminder[] = [];
  if (can(req.user, "team")) {
    const all = await facts();
    const people: PersonFacts[] = all.map((f) => ({
      id: f.row.id,
      name: `${f.row.first_name} ${f.row.last_name}`.trim(),
      jobTitle: f.row.job_title,
      startDate: f.row.start_date,
      contractType: f.row.contract_type,
      contractEndDate: f.row.contract_end_date,
      probationLastDay: f.lastDay,
      probationReviews: f.reviews,
      onboarding: { done: f.onboarding.done, total: f.onboarding.total },
      hasLicence: f.row.licence,
      status: f.row.status,
      dismissal: f.dismissal,
      contractToSend: f.row.contractToSend,
    }));
    const docs = (
      await q<{ employee_id: number; first_name: string; last_name: string; id: number; category: string; expires_on: string }>(
        `select e.id as employee_id, e.first_name, e.last_name, d.id, d.category, d.expires_on
           from documents d join employees e on e.id = d.owner_id
          where d.owner_type = 'employee' and d.expires_on is not null and e.status <> 'left' and not e.is_demo
            and d.category = any($1)
            -- only the latest of each kind counts: a renewed licence replaces the old one
            and not exists (select 1 from documents n where n.owner_type = 'employee' and n.owner_id = d.owner_id and n.category = d.category and n.expires_on > d.expires_on)`,
        [Object.keys(EXPIRING)],
      )
    ).rows.map(
      (r): ExpiringDoc => ({
        employeeId: r.employee_id,
        name: `${r.first_name} ${r.last_name}`.trim(),
        documentId: r.id,
        category: r.category,
        label: EXPIRING[r.category as keyof typeof EXPIRING],
        expiresOn: String(r.expires_on).slice(0, 10),
      }),
    );
    out.push(...peopleReminders(people, docs, today));
    out.push(...(await unsignedReminders(can(req.user, "recruit"))));
    out.push(...(await reviewAndCheckReminders(today)));
    out.push(
      ...offboardingReminders(
        (await leavers()).map((l) => ({
          employeeId: l.row.id,
          name: `${l.row.first_name} ${l.row.last_name}`.trim(),
          status: l.row.status,
          endDate: l.row.end_date,
          done: l.offboarding.done,
          total: l.offboarding.total,
        })),
        today,
      ),
    );
    // what employees sent through HR's upload link in the last 30 days, since HR last marked it done
    const ins = (
      await q<{ employee_id: number; first_name: string; last_name: string; files: number; batch: string }>(
        `select e.id as employee_id, e.first_name, e.last_name, sum((a.detail->>'files')::int)::int as files, max(a.id)::text as batch
           from audit_log a join employees e on e.id::text = a.entity_id
          where a.action = 'employee.documents_uploaded' and a.entity = 'employee' and a.at > now() - interval '30 days'
            and e.status <> 'left' and not e.is_demo
            -- only the uploads after the last batch HR marked done
            -- (the batch number is read only from docs-in keys: other keys, emp201:2026-10 for one, have none, and SQL
            -- doesn't promise to test the "like" first)
            and not exists (select 1 from reminders_done r where r.key like 'docs-in:' || e.id || ':%'
                              and case when r.key ~ '^docs-in:[0-9]+:[0-9]+$' then split_part(r.key, ':', 3)::bigint end >= a.id)
          group by e.id, e.first_name, e.last_name`,
      )
    ).rows;
    out.push(...documentsInReminders(ins.map((r) => ({ employeeId: r.employee_id, name: `${r.first_name} ${r.last_name}`.trim(), files: r.files, batch: Number(r.batch) }))));
  }
  if (can(req.user, "pay")) {
    const last = previousMonth(today);
    const paid = (await one<{ n: number; issued: number }>(
      `select count(*)::int as n, count(s.employee_id)::int as issued
         from pay_records p join employees e on e.id = p.employee_id left join payslips s on s.employee_id = p.employee_id and s.period = p.period
        where p.period = $1 and not e.is_demo`,
      [last],
    ))!;
    const settings = await paySettings();
    out.push(...payrollReminders({ today, payrollLastMonth: paid.n > 0, sdl: settings.sdlEnabled, issuedLastMonth: paid.n ? { issued: paid.issued, of: paid.n } : null }));
  }
  const done = new Set((await q<{ key: string }>("select key from reminders_done where key = any($1)", [out.map((r) => r.key)])).rows.map((r) => r.key));
  return sortReminders(out.filter((r) => !done.has(r.key)));
}

peopleRouter.get("/reminders", requireCap("team", "pay"), async (req, res) => {
  res.json({ reminders: await remindersFor(req.user!), today: saToday() });
});

/** For the menu badge: how many, and whether any is overdue. */
peopleRouter.get("/reminders/count", requireCap("team", "pay"), async (req, res) => {
  const rs = await remindersFor(req.user!);
  res.setHeader("Cache-Control", "no-store");
  res.json({ count: rs.filter((r) => r.tone !== "info").length, urgent: rs.some((r) => r.tone === "bad") });
});

peopleRouter.post("/reminders/done", requireCap("pay", "team.edit"), async (req, res) => {
  const b = parse(z.object({ key: z.string().regex(/^(emp201:\d{4}-\d{2}|emp501:\d{4}-(interim|annual)|coida:\d{4}|docs-in:\d{1,10}:\d{1,18})$/, "That reminder can't be marked done.") }), req.body);
  // the payroll duties are payroll's; documents an employee sent are for whoever keeps the files
  if (!can(req.user, b.key.startsWith("docs-in:") ? "team.edit" : "pay")) throw new HttpError(403, "You can't mark this reminder done.");
  await q("insert into reminders_done (key, done_by) values ($1, $2) on conflict (key) do nothing", [b.key, req.user!.id]);
  await audit(req, "reminder.done", "reminder", b.key);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- payslips

type SlipRow = PayslipEmployee & { id: number; email: string | null; salary_enc: string | null; status: string; is_demo: boolean };

/** A month's payslip filed in the personnel file, replacing one issued before for that month. */
async function filePayslip(period: string, id: number, r: { pdf: Buffer; filename: string }, userId: number) {
  const docId = await saveDocument({ ownerType: "employee", ownerId: id, category: "payslip", filename: r.filename, mime: "application/pdf", data: r.pdf, userId });
  const prev = await one<{ document_id: number | null }>("select document_id from payslips where employee_id = $1 and period = $2", [id, period]);
  await q(
    `insert into payslips (employee_id, period, document_id, issued_by) values ($1, $2, $3, $4)
     on conflict (employee_id, period) do update set document_id = excluded.document_id, issued_at = now(), issued_by = excluded.issued_by, emailed_at = null, emailed_to = null`,
    [id, period, docId, userId],
  );
  // the payslip issued before for the month is replaced by this one
  if (prev?.document_id) await q("delete from documents where id = $1 and category = 'payslip'", [prev.document_id]);
  return docId;
}

/** Make and file one person's payslip for a month (End Probation Early); a problem with the figures is said instead. */
export async function issuePayslip(period: string, employeeId: number, userId: number): Promise<{ documentId: number } | { problem: string }> {
  const r = await payslipFor(period, employeeId);
  if ("problem" in r) return { problem: r.problem! };
  return { documentId: await filePayslip(period, employeeId, r, userId) };
}

async function payslipFor(period: string, employeeId: number) {
  const e = await one<SlipRow & { figures_enc: string | null }>(
    `select e.id, e.first_name, e.last_name, e.employee_no, e.job_title, e.department, e.branch, e.start_date, e.end_date, e.salary_enc, e.working_hours,
            e.weekly_hours, e.days_per_week, e.pay_day, e.email, e.status, e.is_demo, p.figures_enc
       from employees e left join pay_records p on p.employee_id = e.id and p.period = $2 where e.id = $1`,
    [employeeId, period],
  );
  if (!e) throw new HttpError(404, "Employee not found");
  const f = e.figures_enc ? unseal<PayFigures>(e.figures_enc) : null;
  const settings = await paySettings();
  const problem = payslipProblem(f, settings);
  if (problem) return { e, problem } as const;
  const leave = (await q<LeaveRecord>("select type, start_date, end_date, days, status from leave_records where employee_id = $1", [employeeId])).rows;
  // leave as it stood at the end of the month (or today, for the current month)
  const monthEnd = new Date(Date.UTC(+period.slice(0, 4), +period.slice(5, 7), 0, 12));
  const asAt = monthEnd < new Date() ? monthEnd : new Date();
  const annual = leaveBalances(e.start_date, leave, asAt, e.days_per_week)?.annual.balance ?? null;
  // a probation that ended in the month is paid on the Saturday of the week its last day was worked (the owner, 23 Nov
  // 2026), however often the payslip is made
  const ended = await one<{ last_day: string }>("select last_day::text from probation_endings where employee_id = $1 and period = $2 and status = 'confirmed' order by id desc limit 1", [employeeId, period]);
  const paidOn = ended?.last_day ? probationPayDay(ended.last_day.slice(0, 10)) : null;
  const model = payslipModel({ letterhead: await loadLetterhead(), period, e: { ...e, salary: unseal<number>(e.salary_enc) }, f: f!, settings, annualLeave: annual, paidOn });
  return { e, pdf: await renderPdf(model), filename: payslipFilename(period, e) } as const;
}

const periodParam = (req: Request) => {
  const p = String(req.params.period);
  if (!MONTH.test(p)) throw new HttpError(400, "Bad period");
  return p;
};

peopleRouter.get("/pay/:period/:employeeId/payslip", requireCap("pay"), async (req, res) => {
  const period = periodParam(req);
  const r = await payslipFor(period, idParam(req, "employeeId"));
  if ("problem" in r) throw new HttpError(409, r.problem!);
  await audit(req, "payslip.viewed", "employee", r.e.id, { period });
  sendPdf(res, r.pdf, r.filename, req.query.download === "1");
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const monthLabel = (p: string) => new Date(Date.UTC(+p.slice(0, 4), +p.slice(5, 7) - 1, 1)).toLocaleDateString("en-ZA", { month: "long", year: "numeric", timeZone: "UTC" });

/** Issue the month's payslips: each one filed in the personnel file (a payslip issued again replaces the earlier
 *  one) and, when asked and email is set up, emailed to the employee with the PDF. */
peopleRouter.post("/pay/:period/payslips", requireCap("pay"), async (req, res) => {
  const period = periodParam(req);
  const b = parse(z.object({ employeeIds: z.array(z.number().int().positive()).max(500).optional(), email: z.boolean().optional().default(false) }), req.body);
  if (b.email && !emailEnabled()) throw new HttpError(503, "Email isn't set up yet (Settings › Email). Issue the payslips without emailing, then download them.");
  const ids = b.employeeIds ?? (await q<{ employee_id: number }>("select employee_id from pay_records where period = $1", [period])).rows.map((r) => r.employee_id);
  const issued: number[] = [];
  const emailed: number[] = [];
  const skipped: { id: number; name: string; reason: string }[] = [];
  const saved = await savedText("payslip_email");
  for (const id of ids) {
    const r = await payslipFor(period, id);
    const name = `${r.e.first_name} ${r.e.last_name}`.trim();
    if ("problem" in r) {
      skipped.push({ id, name, reason: r.problem! });
      continue;
    }
    await filePayslip(period, id, r, req.user!.id);
    issued.push(id);
    if (b.email) {
      const to = (r.e.email ?? "").trim();
      if (!EMAIL_RE.test(to)) {
        skipped.push({ id, name, reason: "Issued, but there's no email address on file to send it to." });
        continue;
      }
      const msg = fillMessage("payslip_email", { firstName: r.e.first_name, payMonth: monthLabel(period) }, saved);
      try {
        await sendEmail({ to, subject: msg.subject, text: msg.body, attachments: [{ filename: r.filename, content: r.pdf, contentType: "application/pdf" }] });
        await q("update payslips set emailed_at = now(), emailed_to = $3 where employee_id = $1 and period = $2", [id, period, to]);
        emailed.push(id);
      } catch (e) {
        skipped.push({ id, name, reason: `Issued, but the email didn't go: ${(e as Error).message}` });
      }
    }
  }
  await audit(req, "payslips.issued", "pay", period, { issued: issued.length, emailed: emailed.length, skipped: skipped.length });
  res.json({ issued, emailed, skipped });
});

// ---------------------------------------------------------------- duplicates in the personnel file (22 Nov 2026)

peopleRouter.get("/employees/:id/duplicates", requireCap("team.edit"), async (req, res) => {
  res.json({ duplicates: await findDuplicates(idParam(req)) });
});

peopleRouter.post("/employees/:id/duplicates/remove", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const { ids } = parse(z.object({ ids: z.array(z.number().int().refine((n) => n !== 0)).min(1).max(200) }), req.body);
  const removed = await removeDuplicates(id, ids, req.user!.id);
  await audit(req, "employee.duplicates_removed", "employee", id, { removed, asked: ids.length });
  res.json({ removed });
});
