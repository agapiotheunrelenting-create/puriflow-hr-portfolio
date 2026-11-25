// What someone is paid when management ends their probation early (the owner, 22 Nov 2026: "automatically calculate
// probationary remuneration using actual paid hours worked"). Pure, so the screen shows the same figures the server
// saves, and the tests can try every case.
//
// The rules, from the law and the owner's approved agreements (clause 3: "Pay for … any partial period is calculated
// pro rata … actual work performed … Statutory overtime premiums apply"; clause 6: "Pay for work performed will be paid";
// clause 10: statutory rights stay in force):
// - Hourly rate = monthly salary ÷ (52/12 × agreed ordinary weekly hours), raised to the national minimum wage in force
//   on each day worked (National Minimum Wage Act; dated rates, from Settings).
// - Paid time = the hours between start and finish, less the meal break only when it was actually taken (BCEA s14).
// - Ordinary hours: at most 9 a day for a five-day week or less, 8 for a longer week, and the agreed weekly hours, never
//   more than 45 a week (BCEA s9). Time beyond them is overtime at 1.5 times (s10).
// - Sunday work: double, or 1.5 times for someone who ordinarily works Sundays (s16); a public holiday worked: double
//   (s18). Neither counts towards the week's ordinary hours.
// - Notice: one week for six months' service or less (s37), paid in lieu unless it was worked, or the dismissal was
//   summary (serious misconduct, after a fair procedure); HR says which, with the reason. Under the day-to-day probation
//   agreement the owner decided (23 Nov 2026) that only the days worked are paid: no notice pay, by default.
// - Leave: by law, leave pay on termination for an incomplete leave cycle is due after four months' service (s40); it can
//   be added (1 hour for every 17 hours worked, s20).
// - UIF: the employee's share, up to the ceiling, on the pay for the months they worked 24 hours or more (UIF Act s3); the
//   notice, leave and other earnings go with the last month. It is paid at once, so one month's ceiling applies.
// - PAYE: nil when the salary's annual equivalent is below the year's tax threshold; otherwise the accountant's figure.
// It is a gross-to-net calculation for HR to check, not tax advice: anything the law leaves to a decision is HR's, and
// is recorded with the reason.

export type MinimumWage = { from: string; hourly: number };
export type TaxThreshold = { from: string; under65: number; from65: number; from75: number };

/** One calendar day of the probation: what was worked (times "HH:MM"). */
export type AttendanceDay = {
  date: string;
  worked: boolean;
  start: string;
  end: string;
  /** the meal break was actually given and taken (not worked through) */
  breakTaken: boolean;
  breakMinutes: number;
  note?: string;
};

export type NoticeChoice = "paid" | "worked" | "summary" | "dayToDay";

export type ProbationPayInput = {
  salary: number;
  /** the agreed ordinary weekly hours (the file's, else the company's) */
  weeklyHours: number;
  /** days a week they normally work (6 for Puriflow's Monday to Saturday) */
  daysPerWeek: number;
  /** they ordinarily work on Sundays (s16(1)(b)) */
  ordinarilySundays?: boolean;
  start: string;
  lastDay: string;
  attendance: AttendanceDay[];
  minimumWages: MinimumWage[];
  taxThresholds: TaxThreshold[];
  /** age on the last day, for the tax threshold; null: under 65 */
  age?: number | null;
  notice: NoticeChoice;
  noticeReason?: string;
  leavePay: boolean;
  otherEarnings: { label: string; amount: number }[];
  otherDeductions: { label: string; amount: number }[];
  /** the accountant's PAYE, needed only above the tax threshold */
  paye: number | null;
  uifRate: number;
  uifCeiling: number;
  /** public holidays by date (the day's name) */
  holidays: Record<string, string>;
};

export type DayResult = {
  date: string;
  weekday: string;
  worked: boolean;
  paidHours: number;
  ordinaryHours: number;
  overtimeHours: number;
  /** Sunday or public holiday hours, and their multiple */
  specialHours: number;
  specialRate: number;
  specialName?: string;
  rate: number;
  minimumWage: number;
  pay: number;
  breakTaken: boolean;
  problem?: string;
};

export type ProbationPayResult = {
  contractRate: number;
  days: DayResult[];
  daysWorked: number;
  paidHours: number;
  ordinaryHours: number;
  overtimeHours: number;
  specialHours: number;
  ordinaryPay: number;
  overtimePay: number;
  specialPay: number;
  /** the rate used for notice and leave: the higher of the contract rate and the minimum wage on the last day */
  lastRate: number;
  noticePay: number;
  noticeHours: number;
  leaveHours: number;
  leavePay: number;
  otherEarnings: number;
  gross: number;
  uif: number;
  /** the pay UIF is worked out on (the months with 24 hours or more) */
  uifBase: number;
  /** months (YYYY-MM) in which they worked under 24 hours: no UIF for those */
  uifExemptMonths: string[];
  paye: number | null;
  payeNote: string;
  otherDeductions: number;
  deductions: number;
  net: number | null;
  /** the minimum wage raised the rate on these days */
  minimumApplied: boolean;
  problems: string[];
  notes: string[];
};

/** 52 weeks ÷ 12 months, as the owner asked (4.333333). */
export const WEEKS_PER_MONTH = 52 / 12;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const r4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;
const DAY = 86_400_000;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (m: string) => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const isoDay = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const minutes = (t: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  return m && +m[1]! < 24 && +m[2]! < 60 ? +m[1]! * 60 + +m[2]! : null;
};

/** The monthly salary as an hourly rate: monthly ÷ (52/12 × ordinary weekly hours). */
export const hourlyRate = (salary: number, weeklyHours: number) => (salary > 0 && weeklyHours > 0 ? salary / (WEEKS_PER_MONTH * weeklyHours) : 0);

/** The national minimum wage in force on a day (the latest rate from on or before it); 0 when none is known. */
export function minimumWageOn(date: string, rates: MinimumWage[]) {
  const r = [...rates].filter((x) => x.from <= date).sort((a, b) => b.from.localeCompare(a.from))[0];
  return r?.hourly ?? 0;
}

/** The tax threshold for the tax year a day falls in (it runs from 1 March), by age. */
export function taxThresholdOn(date: string, rows: TaxThreshold[], age?: number | null) {
  const t = [...rows].filter((x) => x.from <= date).sort((a, b) => b.from.localeCompare(a.from))[0];
  if (!t) return null;
  return (age ?? 0) >= 75 ? t.from75 : (age ?? 0) >= 65 ? t.from65 : t.under65;
}

/** The ordinary hours a day may have: 9 for a five-day week or less, 8 for a longer one (BCEA s9(1)). */
export const dailyOrdinaryCap = (daysPerWeek: number) => (daysPerWeek > 5 ? 8 : 9);

/** The agreed ordinary weekly hours in "45 hours, excluding meal intervals"; null when there is no number. */
export function weeklyHoursFrom(text?: string | null): number | null {
  const m = /(\d+(?:[.,]\d+)?)\s*(?:hours|hrs|h)\b/i.exec(text ?? "") ?? /^(\d+(?:[.,]\d+)?)$/.exec((text ?? "").trim());
  const n = m ? Number(m[1]!.replace(",", ".")) : NaN;
  return n > 0 && n <= 80 ? n : null;
}

/**
 * The working days between the start and the last day as the schedule has them, ready to be corrected: Monday to Friday
 * 09:00–18:00 and Saturday 09:00–17:00 with a one-hour meal break (the owner's schedule), a public holiday or a day not
 * in their week as not worked.
 */
export function defaultAttendance(
  start: string,
  lastDay: string,
  opts: { daysPerWeek?: number; holidays?: Record<string, string>; leave?: Record<string, string>; paidMonths?: string[] } = {},
): AttendanceDay[] {
  const out: AttendanceDay[] = [];
  const week = opts.daysPerWeek ?? 6;
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${lastDay}T00:00:00Z`) && out.length < 62; t += DAY) {
    const date = new Date(t).toISOString().slice(0, 10);
    const w = isoDay(date);
    const inWeek = (w >= 1 && w <= 5) || (w === 6 && week >= 6) || (w === 0 && week >= 7);
    const holiday = !!opts.holidays?.[date];
    // leave already recorded, or a month already paid through Pay (the same day mustn't be paid twice)
    const leave = inWeek && !holiday ? opts.leave?.[date] : undefined;
    const paid = inWeek && !holiday && !leave && opts.paidMonths?.includes(date.slice(0, 7));
    out.push({
      date,
      worked: inWeek && !holiday && !leave && !paid,
      start: "09:00",
      end: w === 6 ? "17:00" : "18:00",
      breakTaken: true,
      breakMinutes: 60,
      ...(leave ? { note: leave } : paid ? { note: "Already paid" } : {}),
    });
  }
  return out;
}

/** Monday of the week a day is in (the BCEA week for the 45-hour limit). */
const weekOf = (iso: string) => {
  const w = isoDay(iso);
  return new Date(Date.parse(`${iso}T00:00:00Z`) - ((w + 6) % 7) * DAY).toISOString().slice(0, 10);
};

export function probationPay(i: ProbationPayInput): ProbationPayResult {
  const problems: string[] = [];
  const notes: string[] = [];
  if (!(i.salary > 0)) problems.push("No monthly salary on the file.");
  if (!(i.weeklyHours > 0)) problems.push("No ordinary weekly hours.");
  if (i.lastDay < i.start) problems.push("The last working day is before the start date.");
  const weeklyCap = Math.min(i.weeklyHours || 45, 45);
  const dayCap = dailyOrdinaryCap(i.daysPerWeek);
  const contractRate = hourlyRate(i.salary, i.weeklyHours);
  const ordinaryInWeek = new Map<string, number>();
  const days: DayResult[] = [];
  let minimumApplied = false;
  for (const a of [...i.attendance].sort((x, y) => x.date.localeCompare(y.date))) {
    if (a.date < i.start || a.date > i.lastDay) continue;
    const w = isoDay(a.date);
    const nmw = minimumWageOn(a.date, i.minimumWages);
    const rate = Math.max(contractRate, nmw);
    if (a.worked && nmw > contractRate) minimumApplied = true;
    const d: DayResult = { date: a.date, weekday: WEEKDAYS[w]!, worked: a.worked, paidHours: 0, ordinaryHours: 0, overtimeHours: 0, specialHours: 0, specialRate: 0, rate: r4(rate), minimumWage: nmw, pay: 0, breakTaken: a.breakTaken };
    if (a.worked) {
      const s = minutes(a.start);
      const e = minutes(a.end);
      const brk = a.breakTaken ? Math.max(0, a.breakMinutes || 0) : 0;
      if (s === null || e === null || e <= s) d.problem = "Give a start and a finish time, finishing after it starts.";
      else if (brk >= e - s) d.problem = "The meal break is as long as the day.";
      else {
        d.paidHours = r2((e - s - brk) / 60);
        const holiday = i.holidays[a.date];
        if (holiday || w === 0) {
          // Sunday (s16) or a public holiday (s18): its own rate, outside the week's ordinary hours
          d.specialHours = d.paidHours;
          d.specialRate = holiday ? 2 : i.ordinarilySundays ? 1.5 : 2;
          d.specialName = holiday ?? "Sunday";
        } else {
          const wk = weekOf(a.date);
          const usedThisWeek = ordinaryInWeek.get(wk) ?? 0;
          d.ordinaryHours = r2(Math.max(0, Math.min(d.paidHours, dayCap, weeklyCap - usedThisWeek)));
          d.overtimeHours = r2(d.paidHours - d.ordinaryHours);
          ordinaryInWeek.set(wk, usedThisWeek + d.ordinaryHours);
        }
        d.pay = r2(d.ordinaryHours * rate + d.overtimeHours * rate * 1.5 + d.specialHours * rate * d.specialRate);
      }
      if (d.problem) problems.push(`${d.weekday} ${a.date}: ${d.problem}`);
    }
    days.push(d);
  }
  const sum = (f: (d: DayResult) => number) => r2(days.reduce((t, d) => t + f(d), 0));
  const paidHours = sum((d) => d.paidHours);
  const ordinaryHours = sum((d) => d.ordinaryHours);
  const overtimeHours = sum((d) => d.overtimeHours);
  const specialHours = sum((d) => d.specialHours);
  const ordinaryPay = sum((d) => r2(d.ordinaryHours * d.rate));
  const overtimePay = sum((d) => r2(d.overtimeHours * d.rate * 1.5));
  const specialPay = sum((d) => r2(d.specialHours * d.rate * d.specialRate));
  const lastRate = r4(Math.max(contractRate, minimumWageOn(i.lastDay, i.minimumWages)));
  // notice: a week's ordinary pay in lieu, unless it was worked or the dismissal was summary
  const noticeHours = i.notice === "paid" ? weeklyCap : 0;
  const noticePay = r2(noticeHours * lastRate);
  if ((i.notice === "worked" || i.notice === "summary") && !(i.noticeReason ?? "").trim()) problems.push(i.notice === "worked" ? "Say when the notice was given and worked." : "Give the reason for a summary dismissal (serious misconduct, after a fair procedure).");
  const leaveHours = i.leavePay ? r2(paidHours / 17) : 0;
  const leavePay = r2(leaveHours * lastRate);
  const otherEarnings = r2(i.otherEarnings.reduce((t, x) => t + (Number(x.amount) || 0), 0));
  const gross = r2(ordinaryPay + overtimePay + specialPay + noticePay + leavePay + otherEarnings);
  // UIF: only on the pay for months they worked 24 hours or more (UIF Act s3); notice, leave and other earnings go with
  // the last month
  const hoursByMonth = new Map<string, number>();
  for (const d of days) hoursByMonth.set(d.date.slice(0, 7), (hoursByMonth.get(d.date.slice(0, 7)) ?? 0) + d.paidHours);
  const uifExemptMonths = [...hoursByMonth].filter(([, h]) => h < 24).map(([m]) => m);
  const coveredMonth = (m: string) => (hoursByMonth.get(m) ?? 0) >= 24;
  const lastMonth = i.lastDay.slice(0, 7);
  const uifBase = r2(
    days.filter((d) => coveredMonth(d.date.slice(0, 7))).reduce((t, d) => t + d.pay, 0) + (coveredMonth(lastMonth) ? noticePay + leavePay + otherEarnings : 0),
  );
  const uif = r2(Math.min(uifBase, i.uifCeiling) * i.uifRate);
  if (!uifBase && days.some((d) => d.worked)) notes.push("No UIF: under 24 hours worked in the month (UIF Act).");
  else if (uifExemptMonths.length && days.some((d) => d.worked && uifExemptMonths.includes(d.date.slice(0, 7))))
    notes.push(`No UIF on the days in ${uifExemptMonths.map((m) => monthName(m)).join(" and ")}: under 24 hours worked that month (UIF Act).`);
  // PAYE: nil below the tax threshold; otherwise the accountant's figure
  const threshold = taxThresholdOn(i.lastDay, i.taxThresholds, i.age);
  let paye: number | null;
  let payeNote: string;
  if (threshold !== null && i.salary * 12 <= threshold) {
    paye = 0;
    payeNote = `Nil: the salary's annual equivalent (R${(i.salary * 12).toLocaleString("en-ZA")}) is below the tax threshold (R${threshold.toLocaleString("en-ZA")}).`;
  } else if (i.paye !== null && i.paye >= 0) {
    paye = r2(i.paye);
    payeNote = "From the accountant.";
  } else {
    paye = null;
    payeNote = "Above the tax threshold: enter the accountant's PAYE.";
    problems.push(payeNote);
  }
  const otherDeductions = r2(i.otherDeductions.reduce((t, x) => t + (Number(x.amount) || 0), 0));
  const deductions = r2(uif + (paye ?? 0) + otherDeductions);
  const net = paye === null ? null : r2(gross - deductions);
  if (net !== null && net < 0) problems.push("The deductions are more than the gross pay.");
  if (minimumApplied) notes.push("The minimum wage is higher than the salary's hourly rate on some days: it is used for them.");
  return {
    contractRate: r4(contractRate),
    days,
    daysWorked: days.filter((d) => d.worked && d.paidHours > 0).length,
    paidHours,
    ordinaryHours,
    overtimeHours,
    specialHours,
    ordinaryPay,
    overtimePay,
    specialPay,
    lastRate,
    noticePay,
    noticeHours,
    leaveHours,
    leavePay,
    otherEarnings,
    gross,
    uif,
    uifBase,
    uifExemptMonths,
    paye,
    payeNote,
    otherDeductions,
    deductions,
    net,
    minimumApplied,
    problems,
    notes,
  };
}
