// Payslips (the owner, 5 Nov 2026: "use the payroll deductions"): the figures HR enters from payroll (Pay), set out as
// the Basic Conditions of Employment Act section 33 requires: the employer's name and address, the employee's name and
// occupation, the period, the pay, each deduction and what it is for, the amount actually paid, and (where they make up
// the pay) the rates and the ordinary, overtime and Sunday or public holiday hours. In the house style, private to the
// employee (s33(2)).
import { longDate, type DocModel, type Letterhead } from "../../../shared/docmodel.js";
import { payTotals, proRataPay, weekSchedule, type PayFigures, type PaySettings } from "../../../shared/team.js";
import { isBusinessDay, addDays } from "../../../shared/people.js";

export type PayslipEmployee = {
  first_name: string;
  last_name: string;
  employee_no: string | null;
  job_title: string | null;
  department: string | null;
  branch: string | null;
  start_date: string | null;
  end_date: string | null;
  salary: number | null;
  working_hours: string | null;
  weekly_hours: string | null;
  days_per_week: number | null;
  pay_day: string | null;
};

const rand = (n: number) => `R ${n.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const monthLabel = (p: string) => new Date(Date.UTC(+p.slice(0, 4), +p.slice(5, 7) - 1, 1)).toLocaleDateString("en-ZA", { month: "long", year: "numeric", timeZone: "UTC" });
const monthEnd = (p: string) => new Date(Date.UTC(+p.slice(0, 4), +p.slice(5, 7), 0)).toISOString().slice(0, 10);

/** The day the month's pay is made, from the file's pay day ("last working day", "25th"); null when it can't be told. */
export function payDate(period: string, payDay: string | null | undefined) {
  const p = (payDay ?? "last working day").trim().toLowerCase();
  const end = monthEnd(period);
  if (/last working day/.test(p)) {
    let d = end;
    while (!isBusinessDay(d)) d = addDays(d, -1);
    return d;
  }
  const n = /^(\d{1,2})/.exec(p);
  if (n && +n[1] >= 1 && +n[1] <= 31) return `${period}-${String(Math.min(+n[1], +end.slice(8, 10))).padStart(2, "0")}`;
  if (/last day/.test(p)) return end;
  return null;
}

/** The ordinary hours a weekly schedule (Sunday first) gives in a month, public holidays included (they are paid). */
export function monthScheduledHours(period: string, schedule: number[]) {
  const [y, m] = period.split("-").map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let h = 0;
  for (let d = 1; d <= days; d++) h += schedule[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? 0;
  return Math.round(h * 100) / 100 || null;
}

/** Why a payslip can't be made from these figures yet (the figures must add up first), or null. */
export function payslipProblem(f: PayFigures | null, s: PaySettings) {
  if (!f) return "No pay entered for this month.";
  const t = payTotals(f, s);
  if (t.gross <= 0) return "No earnings entered.";
  if (t.net < 0) return "The deductions are more than the gross pay.";
  if (f.netAccountant != null && Math.abs(f.netAccountant - t.net) > 1) return `The accountant's net pay (${rand(f.netAccountant)}) differs from these figures (${rand(t.net)}). Correct the figures first.`;
  return null;
}

export function payslipModel(o: { letterhead: Letterhead; period: string; e: PayslipEmployee; f: PayFigures; settings: PaySettings; annualLeave?: number | null; paidOn?: string | null }): DocModel {
  const { e, f, period } = o;
  const t = payTotals(f, o.settings);
  const name = `${e.first_name} ${e.last_name}`.trim();
  const from = e.start_date && e.start_date.slice(0, 10) > `${period}-01` ? e.start_date.slice(0, 10) : `${period}-01`;
  const end = e.end_date && e.end_date.slice(0, 10) < monthEnd(period) ? e.end_date.slice(0, 10) : monthEnd(period);
  const schedule = weekSchedule(e.working_hours, e.weekly_hours, e.days_per_week);
  const pro = e.salary ? proRataPay({ salary: e.salary, period, start: e.start_date, end: e.end_date, schedule }) : null;
  // the basic is the pro rata amount for a month not worked in full (contract clause 6.5)
  const basicLabel = pro && Math.abs(pro.amount - f.basic) < 1 ? `Basic salary (pro rata: ${pro.workedHours} of ${pro.monthHours} hours)` : "Basic salary";
  // one table: what was earned, what was deducted and why, and the totals (s33(1)(d), (e))
  const pay: string[][] = [[f.basicLabel || basicLabel, rand(f.basic || 0), ""]];
  if (f.overtime) pay.push([f.overtimeHours ? `Overtime (${f.overtimeHours} hours)` : "Overtime", rand(f.overtime), ""]);
  if (f.commission) pay.push(["Commission", rand(f.commission), ""]);
  if (f.allowances) pay.push(["Allowances", rand(f.allowances), ""]);
  for (const x of (f.extra ?? []).filter((x) => x.amount)) pay.push([x.label || "Other earnings", rand(x.amount), ""]);
  pay.push(["Income tax (PAYE)", "", rand(f.paye || 0)]);
  pay.push([`Unemployment Insurance Fund (UIF, ${Number((o.settings.uifRate * 100).toFixed(2))}%)`, "", rand(f.uifEmployee || 0)]);
  for (const x of (f.other ?? []).filter((x) => x.amount)) pay.push([x.label || "Other deduction", "", rand(x.amount)]);
  pay.push(["Totals", rand(t.gross), rand(t.deductions)]);
  const pct = (r: number) => `${Number((r * 100).toFixed(2))}%`;
  const employer: string[][] = [[`UIF paid by Puriflow (${pct(o.settings.uifRate)})`, rand(t.uifEmployer)]];
  if (o.settings.sdlEnabled) employer.push([`SDL paid by Puriflow (${pct(o.settings.sdlRate)})`, rand(t.sdl)]);
  // rates and hours: what the pay is made of
  const hours: { label: string; value: string }[] = [];
  if (e.salary) hours.push({ label: "Monthly salary", value: rand(e.salary) });
  const monthHours = schedule ? monthScheduledHours(period, schedule) : null;
  if (pro) hours.push({ label: "Ordinary hours this month", value: `${pro.workedHours} of ${pro.monthHours} scheduled` });
  else if (monthHours) hours.push({ label: "Ordinary hours this month", value: `${monthHours} scheduled` });
  // the hourly rate matters when hours beyond the ordinary ones are paid
  if (e.salary && monthHours && (f.overtimeHours || f.sundayHours)) hours.push({ label: "Ordinary hourly rate", value: rand(Math.round((e.salary / monthHours) * 100) / 100) });
  if (f.overtimeHours) hours.push({ label: "Overtime hours", value: String(f.overtimeHours) });
  if (f.sundayHours) hours.push({ label: "Sunday and public holiday hours", value: String(f.sundayHours) });
  // the usual pay day; a probation that ended unsuccessfully is paid on its own day (the Saturday of that week)
  const paid = o.paidOn ?? payDate(period, e.pay_day);
  return {
    letterhead: o.letterhead,
    title: "Payslip",
    subtitle: monthLabel(period),
    reference: e.employee_no ?? undefined,
    date: paid ? `Paid ${longDate(paid)}` : undefined,
    blocks: [
      {
        type: "fields",
        rows: [
          { label: "Employee", value: name },
          ...(e.employee_no ? [{ label: "Employee number", value: e.employee_no }] : []),
          { label: "Occupation", value: e.job_title || "—" },
          { label: "Pay period", value: `${longDate(from)} to ${longDate(end)}` },
          // the employer's address is in the letterhead at the top
          { label: "Employer", value: `${o.letterhead.legalName}${o.letterhead.tradingName ? ` t/a ${o.letterhead.tradingName}` : ""}` },
        ],
      },
      { type: "table", columns: ["", "Earnings", "Deductions"], rows: pay, widths: [3.2, 1.2, 1.2], align: ["left", "right", "right"], boldLast: true },
      { type: "table", columns: ["Net pay", "Amount"], rows: [["Amount paid to you", rand(t.net)]], widths: [4.4, 1.2], align: ["left", "right"], boldLast: true },
      {
        type: "fields",
        title: "Rates, hours and leave",
        rows: [
          ...hours,
          // what Puriflow pays on top, for information (not deducted)
          ...employer.map(([label, value]) => ({ label: label!, value: value! })),
          ...(o.annualLeave != null ? [{ label: "Annual leave available", value: `${o.annualLeave} ${o.annualLeave === 1 ? "day" : "days"}` }] : []),
        ],
      },
    ],
    // private to the employee (s33(2)): said on every page
    footer: { label: `Confidential payslip · ${monthLabel(period)}`, initials: null },
    meta: { author: o.letterhead.tradingName ?? o.letterhead.legalName, subject: `Payslip for ${name}, ${monthLabel(period)}`, keywords: ["payslip"] },
  };
}

export const payslipFilename = (period: string, e: { first_name: string; last_name: string }) =>
  `Payslip ${monthLabel(period)} ${e.first_name} ${e.last_name}.pdf`.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ");
