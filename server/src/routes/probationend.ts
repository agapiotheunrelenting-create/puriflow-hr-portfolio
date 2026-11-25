// End Probation Early (the owner, 22 Nov 2026): management ends someone's probation before its review date. HR picks the
// last working day, corrects the attendance, and sees the pay worked out from the hours actually worked
// (shared/probationpay.ts); confirming files the month's pay and payslip, records that they left, and keeps the
// calculation on their file. The termination form is then opened filled in (the owner: "Mark left + Termination form").
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { one, q, tx } from "../db.js";
import { seal, unseal } from "../crypto.js";
import { can, requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { HttpError, idParam, parse } from "../http.js";
import { RELOAD, assertFresh, sinceField } from "../fresh.js";
import { syncAcademyLearner } from "../academy/routes.js";
import { saToday } from "../../../shared/sa-time.js";
import {
  fmtLongDate,
  isCalendarDate,
  longDateToIso,
  probationLastDaySql,
  probationWeekReview,
  saPublicHolidays,
  type PayFigures,
} from "../../../shared/team.js";
import { TERMINATION_CATEGORIES } from "../../../shared/hrforms.js";
import {
  probationPay,
  weeklyHoursFrom,
  type MinimumWage,
  type ProbationPayInput,
  type ProbationPayResult,
  type TaxThreshold,
} from "../../../shared/probationpay.js";
import { changeEmployment, paySettings } from "./team.js";
import { issuePayslip } from "./people.js";
import { saveDocument } from "../documents.js";
import { renderPdf } from "../docs/pdf.js";
import { loadLetterhead } from "../docs/letterhead.js";
import { finalPayModel } from "../team/finalpay.js";

export const probationEndRouter = Router();

const rand = (n: number) => `R ${n.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Ending a probation changes the file and pays out: it needs both. */
function teamAndPay(req: Request, _res: Response, next: NextFunction) {
  if (!can(req.user, "pay")) return next(new HttpError(403, "Ending a probation early needs access to Pay."));
  next();
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a valid date").refine(isCalendarDate, "Choose a valid date");
const line = z.object({ label: z.string().trim().min(1, "Name each line").max(60), amount: z.number().min(0).max(1_000_000) });
/** What HR enters; everything else comes from the file and Settings. */
const endingSchema = z.object({
  lastDay: isoDate,
  attendance: z
    .array(
      z.object({
        date: isoDate,
        worked: z.boolean(),
        start: z.string().max(5),
        end: z.string().max(5),
        breakTaken: z.boolean(),
        breakMinutes: z.number().int().min(0).max(240),
        note: z.string().max(200).optional(),
      }),
    )
    .max(62),
  notice: z.enum(["paid", "worked", "summary", "dayToDay"]),
  noticeReason: z.string().max(500).optional(),
  leavePay: z.boolean(),
  ordinarilySundays: z.boolean().optional(),
  otherEarnings: z.array(line).max(6),
  otherDeductions: z.array(line).max(10),
  paye: z.number().min(0).max(1_000_000).nullable(),
  category: z.string().trim().min(1).max(120),
  reason: z.string().trim().max(1000),
});
export type EndingValues = z.infer<typeof endingSchema>;

type Facts = {
  name: string;
  firstName: string;
  position: string | null;
  salary: number | null;
  start: string | null;
  weeklyHours: number;
  daysPerWeek: number;
  review: string | null;
  reviewFrom: "agreement" | "file" | "start week" | null;
  age: number | null;
  status: string;
  minimumWages: MinimumWage[];
  taxThresholds: TaxThreshold[];
  uifRate: number;
  uifCeiling: number;
  holidays: Record<string, string>;
  /** on the day-to-day probation agreement: only the days worked are paid by default (the owner, 23 Nov 2026) */
  dayToDay: boolean;
  /** leave already recorded in the probation, by day ("Sick leave") */
  leave: Record<string, string>;
};

const LEAVE_NAMES: Record<string, string> = { annual: "Annual leave", sick: "Sick leave", family: "Family responsibility leave", unpaid: "Unpaid leave", maternity: "Maternity leave", parental: "Parental leave", study: "Study leave", other: "Leave" };

const ageOn = (dob: string | null, day: string) => {
  if (!dob) return null;
  const b = dob.slice(0, 10);
  return +day.slice(0, 4) - +b.slice(0, 4) - (day.slice(5) < b.slice(5) ? 1 : 0);
};

/** Dated rates from Settings; nothing is assumed when they are missing. */
export async function payRates() {
  const r = await q<{ key: string; value: unknown }>("select key, value from settings where key in ('minimum_wages', 'tax_thresholds')");
  const get = <T>(k: string) => (Array.isArray(r.rows.find((x) => x.key === k)?.value) ? (r.rows.find((x) => x.key === k)!.value as T[]) : []);
  return { minimumWages: get<MinimumWage>("minimum_wages"), taxThresholds: get<TaxThreshold>("tax_thresholds") };
}

async function factsFor(id: number): Promise<Facts> {
  const e = await one<{
    first_name: string;
    last_name: string;
    job_title: string | null;
    salary_enc: string | null;
    start_date: string | null;
    weekly_hours: string | null;
    days_per_week: number | null;
    date_of_birth: string | null;
    status: string;
    probation_last_day: string | null;
    probation_end_date: string | null;
  }>(
    `select e.first_name, e.last_name, e.job_title, e.salary_enc, e.start_date::text, e.weekly_hours, e.days_per_week, e.date_of_birth::text, e.status,
            ${probationLastDaySql("e")}::text as probation_last_day, e.probation_end_date::text
       from employees e where e.id = $1`,
    [id],
  );
  if (!e) throw new HttpError(404, "Employee not found");
  // the review date: the probation agreement's own (one week, or day to day for one or two weeks), else the file's probation end, else the end of the start week
  const letter = (
    await q<{ values_enc: string | null; template_key: string }>(
      `select values_enc, template_key from generated_letters where owner_type = 'employee' and owner_id = $1 and (template_key like 'probation-week%' or template_key = 'probation-day-to-day') order by created_at desc limit 1`,
      [id],
    )
  ).rows[0];
  const lv = letter?.values_enc ? unseal<Record<string, string>>(letter.values_enc) : null;
  const fromLetter = lv?.["Review date"] ? longDateToIso(lv["Review date"]) : null;
  const start = e.start_date?.slice(0, 10) ?? null;
  let review: string | null = null;
  let reviewFrom: Facts["reviewFrom"] = null;
  if (fromLetter) [review, reviewFrom] = [fromLetter, "agreement"];
  else if (e.probation_end_date) [review, reviewFrom] = [e.probation_end_date.slice(0, 10), "file"];
  else if (start) [review, reviewFrom] = [probationWeekReview(start), "start week"];
  if (!review && e.probation_last_day) [review, reviewFrom] = [e.probation_last_day.slice(0, 10), "file"];
  const company = (await one<{ value: Record<string, string> }>("select value from settings where key = 'company'"))?.value ?? {};
  const settings = await paySettings();
  const rates = await payRates();
  const year = +(start ?? saToday()).slice(0, 4);
  const holidays = Object.fromEntries([...saPublicHolidays(year), ...saPublicHolidays(year + 1)]);
  // leave recorded from the start: those days aren't worked days (End probation early starts from them)
  const leave: Record<string, string> = {};
  if (start)
    for (const l of (await q<{ type: string; from: string; to: string }>("select type, start_date::text as from, end_date::text as to from leave_records where employee_id = $1 and status = 'approved' and end_date >= $2", [id, start])).rows)
      for (let t = Date.parse(`${l.from}T00:00:00Z`); t <= Date.parse(`${l.to}T00:00:00Z`); t += 86_400_000) leave[new Date(t).toISOString().slice(0, 10)] = LEAVE_NAMES[l.type] ?? "Leave";
  return {
    name: `${e.first_name} ${e.last_name}`.trim(),
    firstName: e.first_name,
    position: e.job_title,
    salary: e.salary_enc ? unseal<number>(e.salary_enc) : null,
    start,
    weeklyHours: weeklyHoursFrom(e.weekly_hours) ?? weeklyHoursFrom(company.defaultWeeklyHours) ?? 45,
    daysPerWeek: e.days_per_week || 6,
    review,
    reviewFrom,
    age: ageOn(e.date_of_birth, saToday()),
    status: e.status,
    ...rates,
    uifRate: settings.uifRate,
    uifCeiling: settings.uifCeiling,
    holidays,
    dayToDay: letter?.template_key === "probation-day-to-day",
    leave,
  };
}

export function calcInput(f: Facts, v: EndingValues): ProbationPayInput {
  return {
    salary: f.salary ?? 0,
    weeklyHours: f.weeklyHours,
    daysPerWeek: f.daysPerWeek,
    ordinarilySundays: v.ordinarilySundays,
    start: f.start ?? v.lastDay,
    lastDay: v.lastDay,
    attendance: v.attendance,
    minimumWages: f.minimumWages,
    taxThresholds: f.taxThresholds,
    age: f.age,
    notice: v.notice,
    noticeReason: v.noticeReason,
    leavePay: v.leavePay,
    otherEarnings: v.otherEarnings,
    otherDeductions: v.otherDeductions,
    paye: v.paye,
    uifRate: f.uifRate,
    uifCeiling: f.uifCeiling,
    holidays: f.holidays,
  };
}

/** What stops this person's probation being ended early now, if anything. */
function refusal(f: Facts, lastDay?: string) {
  if (f.status === "left") return `${f.firstName} has already left.`;
  if (!f.start) return `${f.firstName}'s file has no start date.`;
  if (!f.salary) return `${f.firstName}'s file has no monthly salary.`;
  if (!f.minimumWages.length) return "Add the national minimum wage in Settings › Pay rules first.";
  if (!lastDay) return null;
  if (lastDay < f.start) return `The last working day is before ${f.firstName} started (${fmtLongDate(f.start)}).`;
  if (lastDay > saToday()) return "The last working day can't be after today.";
  if (f.review && lastDay > f.review) return `The last working day is after the review date (${fmtLongDate(f.review)}).`;
  // the attendance is entered day by day: for a few weeks at most (a longer one is paid through Pay)
  if (Date.parse(lastDay) - Date.parse(f.start) > 41 * 86_400_000) return "This is for the first six weeks at most: for a longer stay use Has left, and Pay.";
  return null;
}

/** The pay record's figures, each earning named on the payslip. */
export function figuresFrom(r: ProbationPayResult, v: EndingValues): PayFigures {
  const extra: { label: string; amount: number }[] = [];
  if (r.specialPay) extra.push({ label: `Sunday and public holiday pay (${r.specialHours} hours)`, amount: r.specialPay });
  if (r.noticePay) extra.push({ label: `Notice pay in lieu (${r.noticeHours} hours)`, amount: r.noticePay });
  if (r.leavePay) extra.push({ label: `Leave pay (${r.leaveHours} hours)`, amount: r.leavePay });
  extra.push(...v.otherEarnings.filter((x) => x.amount));
  const rates = [...new Set(r.days.filter((d) => d.ordinaryHours).map((d) => d.rate.toFixed(2)))];
  return {
    basic: r.ordinaryPay,
    basicLabel: `Ordinary hours (${r.ordinaryHours} hours${rates.length === 1 ? ` at R${rates[0]}` : ""})`,
    overtime: r.overtimePay,
    overtimeHours: r.overtimeHours,
    sundayHours: r.specialHours,
    extra,
    paye: r.paye ?? 0,
    uifEmployee: r.uif,
    uifBase: r.uifBase,
    other: v.otherDeductions.filter((x) => x.amount),
    netAccountant: null,
    notes: `Probation ended early: last working day ${fmtLongDate(v.lastDay)}; ${r.daysWorked} day${r.daysWorked === 1 ? "" : "s"}, ${r.paidHours} paid hours.`,
  };
}

/** What the termination form is opened with. */
export function terminationFields(f: Facts, v: EndingValues, r: ProbationPayResult) {
  const notice =
    v.notice === "paid"
      ? `One week's notice paid in lieu (BCEA s37, s38): ${rand(r.noticePay)}.`
      : v.notice === "dayToDay"
        ? "Day-to-day probation agreement: paid for the days worked, no notice pay."
        : v.notice === "worked"
          ? `Notice given and worked: ${v.noticeReason ?? ""}`.trim()
          : `Summary dismissal, no notice: ${v.noticeReason ?? ""}`.trim();
  return {
    terminationDate: v.lastDay,
    lastWorkingDay: v.lastDay,
    category: v.category,
    reason: v.reason || `Probation ended early, before the review on ${f.review ? fmtLongDate(f.review) : "the agreed date"}.`,
    notice,
  };
}

const view = (f: Facts) => ({
  name: f.name,
  position: f.position,
  salary: f.salary,
  start: f.start,
  review: f.review,
  reviewFrom: f.reviewFrom,
  weeklyHours: f.weeklyHours,
  daysPerWeek: f.daysPerWeek,
  age: f.age,
  status: f.status,
  minimumWages: f.minimumWages,
  taxThresholds: f.taxThresholds,
  uifRate: f.uifRate,
  uifCeiling: f.uifCeiling,
  holidays: f.holidays,
  dayToDay: f.dayToDay,
  leave: f.leave,
});

probationEndRouter.get("/employees/:id/probation-ending", requireCap("team.edit"), teamAndPay, async (req, res) => {
  const id = idParam(req);
  const f = await factsFor(id);
  const rows = (
    await q<{ id: number; status: string; values_enc: string; updated_at: Date; confirmed_at: Date | null; period: string | null; payslip_document_id: number | null; last_day: string | null }>(
      `select id, status, values_enc, updated_at, confirmed_at, period, payslip_document_id, last_day::text from probation_endings where employee_id = $1 order by id desc`,
      [id],
    )
  ).rows;
  const draft = rows.find((r) => r.status === "draft");
  // months before the last one with pay already entered: the same days mustn't be paid twice
  const earlierPay = f.start
    ? (await q<{ period: string }>("select period from pay_records where employee_id = $1 and period >= $2 order by period", [id, f.start.slice(0, 7)])).rows.map((r) => r.period)
    : [];
  res.json({
    facts: view(f),
    refusal: refusal(f),
    categories: TERMINATION_CATEGORIES,
    payPeriods: earlierPay,
    draft: draft ? { values: unseal<{ values: EndingValues }>(draft.values_enc)?.values ?? null, updatedAt: draft.updated_at } : null,
    confirmed: rows
      .filter((r) => r.status === "confirmed")
      .map((r) => ({ id: r.id, lastDay: r.last_day, confirmedAt: r.confirmed_at, period: r.period, payslipDocumentId: r.payslip_document_id, ...(unseal<{ result: ProbationPayResult }>(r.values_enc)?.result ? { gross: unseal<{ result: ProbationPayResult }>(r.values_enc)!.result.gross } : {}) })),
  });
});

probationEndRouter.put("/employees/:id/probation-ending", requireCap("team.edit"), teamAndPay, async (req, res) => {
  const id = idParam(req);
  const { values, expectedUpdatedAt } = parse(z.object({ values: endingSchema, expectedUpdatedAt: sinceField }), req.body);
  const f = await factsFor(id);
  const stop = refusal(f);
  if (stop) throw new HttpError(400, stop);
  const result = probationPay(calcInput(f, values));
  const saved = await tx(async (cl) => {
    const cur = (await cl.query<{ updated_at: Date }>("select updated_at from probation_endings where employee_id = $1 and status = 'draft' for update", [id])).rows[0];
    assertFresh(cur?.updated_at ?? null, expectedUpdatedAt, "This calculation was changed after you opened it.");
    const r = await cl.query<{ updated_at: Date }>(
      `insert into probation_endings (employee_id, status, last_day, values_enc, created_by) values ($1, 'draft', $2, $3, $4)
       on conflict (employee_id) where status = 'draft'
       do update set last_day = excluded.last_day, values_enc = excluded.values_enc, created_by = excluded.created_by, updated_at = now()
         where $5::boolean
       returning updated_at`,
      [id, values.lastDay, seal({ values, result }), req.user!.id, expectedUpdatedAt !== null],
    );
    if (!r.rowCount) throw new HttpError(409, `This calculation was saved by someone else meanwhile. ${RELOAD}`);
    return r.rows[0]!;
  });
  await audit(req, "probation_ending.draft", "employee", id, { lastDay: values.lastDay });
  res.json({ updatedAt: saved.updated_at, result });
});

probationEndRouter.delete("/employees/:id/probation-ending", requireCap("team.edit"), teamAndPay, async (req, res) => {
  const id = idParam(req);
  await q("delete from probation_endings where employee_id = $1 and status = 'draft'", [id]);
  await audit(req, "probation_ending.discarded", "employee", id);
  res.json({ ok: true });
});

probationEndRouter.post("/employees/:id/probation-ending/confirm", requireCap("team.edit"), teamAndPay, async (req, res) => {
  const id = idParam(req);
  const { values, replacePay } = parse(z.object({ values: endingSchema, replacePay: z.boolean().optional() }), req.body);
  const f = await factsFor(id);
  const stop = refusal(f, values.lastDay);
  if (stop) throw new HttpError(400, stop);
  if (!values.reason.trim()) throw new HttpError(400, "Give the reason the probation is ending.");
  // the figures are worked out again here: what is paid is never only what the browser sent
  const result = probationPay(calcInput(f, values));
  if (result.problems.length) throw new HttpError(400, result.problems[0]!, { problems: result.problems });
  if (result.net === null) throw new HttpError(400, "Enter the PAYE.");
  const period = values.lastDay.slice(0, 7);
  const figures = figuresFrom(result, values);
  const endingId = await tx(async (cl) => {
    const st = (await cl.query<{ status: string }>("select status from employees where id = $1 for update", [id])).rows[0]?.status;
    if (st === "left") throw new HttpError(409, `${f.firstName} has already left.`);
    const had = (await cl.query("select 1 from pay_records where employee_id = $1 and period = $2 for update", [id, period])).rowCount;
    if (had && !replacePay)
      throw new HttpError(409, `${f.firstName}'s pay for ${fmtLongDate(`${period}-01`).replace(/^1 /, "")} is already entered. Replace it with these figures?`, { payExists: true });
    await cl.query(
      `insert into pay_records (employee_id, period, figures_enc, created_by) values ($1, $2, $3, $4)
       on conflict (employee_id, period) do update set figures_enc = excluded.figures_enc, created_by = excluded.created_by, updated_at = now()`,
      [id, period, seal(figures), req.user!.id],
    );
    await changeEmployment(cl, req, id, { status: "left", endDate: values.lastDay, reason: `Probation ended early: ${values.reason.trim()}`.slice(0, 500) });
    const sealed = seal({ values, result, facts: view(f), figures });
    const upd = await cl.query<{ id: number }>(
      `update probation_endings set status = 'confirmed', last_day = $2, values_enc = $3, confirmed_by = $4, confirmed_at = now(), period = $5, updated_at = now()
        where employee_id = $1 and status = 'draft' returning id`,
      [id, values.lastDay, sealed, req.user!.id, period],
    );
    if (upd.rows[0]) return upd.rows[0].id;
    const ins = await cl.query<{ id: number }>(
      `insert into probation_endings (employee_id, status, last_day, values_enc, created_by, confirmed_by, confirmed_at, period)
       values ($1, 'confirmed', $2, $3, $4, $4, now(), $5) returning id`,
      [id, values.lastDay, sealed, req.user!.id, period],
    );
    return ins.rows[0]!.id;
  });
  await audit(req, "probation_ending.confirmed", "employee", id, { lastDay: values.lastDay, period, gross: result.gross, net: result.net, notice: values.notice });
  await audit(req, "employee.left", "employee", id, { endDate: values.lastDay, reason: "Probation ended early" });
  void syncAcademyLearner(id, req);
  // the payslip, filed on the personnel file; if it can't be made, Pay shows why and issues it later
  // dated the Saturday of the week the last day was worked (the owner, 23 Nov 2026; server/src/routes/people.ts)
  const slip = await issuePayslip(period, id, req.user!.id);
  if ("documentId" in slip) await q("update probation_endings set payslip_document_id = $2 where id = $1", [endingId, slip.documentId]);
  // the day-by-day calculation, filed under Termination (protected: it holds pay)
  const no = await one<{ employee_no: string | null }>("select employee_no from employees where id = $1", [id]);
  const pdf = await renderPdf(
    finalPayModel({
      letterhead: await loadLetterhead(),
      name: f.name,
      employeeNo: no?.employee_no ?? null,
      position: f.position,
      salary: f.salary!,
      weeklyHours: f.weeklyHours,
      start: f.start!,
      review: f.review,
      lastDay: values.lastDay,
      notice: values.notice,
      noticeReason: values.noticeReason,
      reason: values.reason.trim(),
      otherEarnings: values.otherEarnings,
      otherDeductions: values.otherDeductions,
      attendanceNotes: Object.fromEntries(values.attendance.filter((a) => a.note?.trim()).map((a) => [a.date, a.note!])),
      r: result,
      preparedBy: req.user!.name ?? req.user!.email,
    }),
  );
  const calcDoc = await saveDocument({ ownerType: "employee", ownerId: id, category: "final_pay", filename: `Final pay calculation ${f.name}.pdf`, mime: "application/pdf", data: pdf, userId: req.user!.id });
  res.json({
    id: endingId,
    period,
    result,
    payslipDocumentId: "documentId" in slip ? slip.documentId : null,
    payslipProblem: "problem" in slip ? slip.problem : null,
    calculationDocumentId: calcDoc,
    termination: terminationFields(f, values, result),
  });
});

// ---------------------------------------------------------------- Settings › Pay rules: dated rates

const ratesSchema = z.object({
  minimumWages: z.array(z.object({ from: isoDate, hourly: z.number().min(1).max(1000) })).min(1).max(40),
  taxThresholds: z
    .array(z.object({ from: isoDate, under65: z.number().min(1).max(10_000_000), from65: z.number().min(1).max(10_000_000), from75: z.number().min(1).max(10_000_000) }))
    .max(40),
});

probationEndRouter.get("/settings/pay-rates", requireCap("pay", "settings"), async (_req, res) => {
  res.json(await payRates());
});

probationEndRouter.put("/settings/pay-rates", requireCap("settings"), async (req, res) => {
  const b = parse(ratesSchema, req.body);
  const dup = (xs: { from: string }[]) => xs.find((x, i) => xs.findIndex((y) => y.from === x.from) !== i);
  if (dup(b.minimumWages)) throw new HttpError(400, `Two minimum wages from ${fmtLongDate(dup(b.minimumWages)!.from)}.`);
  if (dup(b.taxThresholds)) throw new HttpError(400, `Two tax thresholds from ${fmtLongDate(dup(b.taxThresholds)!.from)}.`);
  const sorted = { minimumWages: [...b.minimumWages].sort((x, y) => x.from.localeCompare(y.from)), taxThresholds: [...b.taxThresholds].sort((x, y) => x.from.localeCompare(y.from)) };
  await tx(async (cl) => {
    for (const [key, value] of [["minimum_wages", sorted.minimumWages], ["tax_thresholds", sorted.taxThresholds]] as const)
      await cl.query("insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, updated_at = now()", [key, JSON.stringify(value)]);
  });
  await audit(req, "settings.pay_rates", "settings", "pay_rates", sorted);
  res.json(sorted);
});
