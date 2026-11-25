// Leave balances (BCEA) and monthly pay figures, shared by server and web.
import { SA_TZ, saParts } from "./sa-time.js";
import { parseAmount } from "./words.js";
import { dailyRate, probationPeriodText, probationWeekReview } from "./probation.js";

export type LeaveType = "annual" | "sick" | "family" | "unpaid" | "maternity" | "parental" | "study" | "other";
export const LEAVE_LABELS: Record<LeaveType, string> = {
  annual: "Annual",
  sick: "Sick",
  family: "Family responsibility",
  unpaid: "Unpaid",
  maternity: "Maternity",
  parental: "Parental",
  study: "Study",
  other: "Other",
};

export type LeaveRecord = { type: LeaveType; start_date: string; end_date: string; days: number; status: string };

const DAY = 864e5;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Start of the current cycle of `months` length, counted from the employment start date. */
function cycle(start: Date, months: number, today: Date) {
  const s = new Date(start);
  let from = new Date(s);
  while (true) {
    const next = new Date(from);
    next.setMonth(next.getMonth() + months);
    if (next > today) return { from, to: new Date(next.getTime() - DAY) };
    from = next;
  }
}

export type Balance = { entitled: number; taken: number; balance: number; from: string; to: string; note?: string };

/**
 * BCEA minimums in working days, for the days someone works a week (empty: five): annual leave is 21 consecutive days,
 * so three weeks of working days (15 for a five-day week, 18 for six, as the Contract of Employment says) per 12-month
 * cycle; sick leave is six weeks of working days per 36-month cycle (only 1 day per 26 worked in the first 6 months);
 * family responsibility 3 days per 12 months, after 4 months' service, for people working 4 or more days a week.
 */
export function leaveBalances(startDate: string | null, records: LeaveRecord[], today = new Date(), daysPerWeek?: number | null) {
  if (!startDate) return null;
  const week = workWeek(daysPerWeek);
  const start = new Date(startDate);
  const taken = (type: LeaveType, from: Date, to: Date) =>
    records
      .filter((r) => r.type === type && r.status === "approved" && new Date(r.start_date) >= from && new Date(r.start_date) <= to)
      .reduce((s, r) => s + Number(r.days), 0);
  // someone who hasn't started yet: their first cycles, as they'll be on day one (it showed "2 Nov – 2 Nov")
  if (today < start) today = start;
  const monthsServed = (today.getTime() - start.getTime()) / (DAY * 30.44);

  const annualDays = 3 * week;
  const a = cycle(start, 12, today);
  const annualTaken = taken("annual", a.from, a.to);
  const s = cycle(start, 36, today);
  let sickEntitled = 6 * week;
  let sickNote: string | undefined;
  if (monthsServed < 6) {
    const workedDays = Math.floor(((today.getTime() - start.getTime()) / DAY) * (week / 7));
    sickEntitled = Math.floor(workedDays / 26);
    sickNote = "First 6 months: 1 day for every 26 days worked";
  }
  const sickTaken = taken("sick", s.from, s.to);
  const f = cycle(start, 12, today);
  const famEntitled = monthsServed >= 4 && week >= 4 ? 3 : 0;
  const famTaken = taken("family", f.from, f.to);
  return {
    annual: { entitled: annualDays, taken: annualTaken, balance: annualDays - annualTaken, from: iso(a.from), to: iso(a.to) } as Balance,
    sick: { entitled: sickEntitled, taken: sickTaken, balance: sickEntitled - sickTaken, from: iso(s.from), to: iso(s.to), note: sickNote } as Balance,
    family: {
      entitled: famEntitled,
      taken: famTaken,
      balance: famEntitled - famTaken,
      from: iso(f.from),
      to: iso(f.to),
      note: famEntitled ? undefined : week < 4 ? "Only for people working 4 or more days a week" : "Applies after 4 months' service",
    } as Balance,
  };
}

/** Easter Sunday of a year (Gregorian calendar), as a UTC time. */
function easterSunday(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return Date.UTC(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
}

const holidayYears = new Map<number, Map<string, string>>();
/**
 * South Africa's public holidays in a year (Public Holidays Act 36 of 1994), by date: one on a Sunday makes the next
 * free day a holiday (Christmas on a Sunday: Tuesday 27th). Days declared once-off (e.g. election days) aren't known.
 */
export function saPublicHolidays(y: number): Map<string, string> {
  const known = holidayYears.get(y);
  if (known) return known;
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  const out = new Map<string, string>();
  const fixed: [number, number, string][] = [
    [1, 1, "New Year's Day"],
    [3, 21, "Human Rights Day"],
    [4, 27, "Freedom Day"],
    [5, 1, "Workers' Day"],
    [6, 16, "Youth Day"],
    [8, 9, "National Women's Day"],
    [9, 24, "Heritage Day"],
    [12, 16, "Day of Reconciliation"],
    [12, 25, "Christmas Day"],
    [12, 26, "Day of Goodwill"],
  ];
  for (const [m, d, name] of fixed) out.set(iso(Date.UTC(y, m - 1, d)), name);
  const easter = easterSunday(y);
  out.set(iso(easter - 2 * DAY), "Good Friday");
  out.set(iso(easter + DAY), "Family Day");
  for (const [m, d, name] of fixed) {
    let t = Date.UTC(y, m - 1, d);
    if (new Date(t).getUTCDay() !== 0) continue;
    do t += DAY;
    while (out.has(iso(t)));
    out.set(iso(t), `${name} (observed)`);
  }
  holidayYears.set(y, out);
  return out;
}

/** Days worked a week, 1 to 7; empty is a five-day week. */
export const workWeek = (daysPerWeek?: number | null) => Math.min(7, Math.max(1, Math.round(Number(daysPerWeek) || 5)));

/** Whether a weekday (0 Sunday … 6 Saturday) is a working day: Mon–Fri, Saturday too for a six-day week, every day for seven. */
const worksOn = (w: number, week: number) => (w >= 1 && w <= 5) || (w === 6 && week >= 6) || (w === 0 && week >= 7);

/** The public holidays that fall on working days between two dates inclusive. */
export function holidaysBetween(from: string, to: string, daysPerWeek?: number | null): { date: string; name: string }[] {
  const a = new Date(from);
  const b = new Date(to);
  const week = workWeek(daysPerWeek);
  const out: { date: string; name: string }[] = [];
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return out;
  for (let d = new Date(a); d <= b; d = new Date(d.getTime() + DAY)) {
    const iso = d.toISOString().slice(0, 10);
    const name = saPublicHolidays(d.getUTCFullYear()).get(iso);
    if (name && worksOn(d.getUTCDay(), week)) out.push({ date: iso, name });
  }
  return out;
}

/**
 * Working days between two dates inclusive, without South African public holidays: BCEA leave days. Mon–Fri for a
 * five-day week (or fewer days, which days aren't known: HR adjusts), Mon–Sat for six, every day for seven.
 */
export function workingDays(from: string, to: string, daysPerWeek?: number | null) {
  const a = new Date(from);
  const b = new Date(to);
  const week = workWeek(daysPerWeek);
  if (isNaN(a.getTime()) || isNaN(b.getTime()) || b < a) return 0;
  let n = 0;
  for (let d = new Date(a); d <= b; d = new Date(d.getTime() + DAY)) {
    if (worksOn(d.getUTCDay(), week) && !saPublicHolidays(d.getUTCFullYear()).has(d.toISOString().slice(0, 10))) n++;
  }
  return n;
}

// ---------------------------------------------------------------- pay

export type PayFigures = {
  basic: number;
  /** what the basic is, when it isn't the month's salary (End Probation Early: "Ordinary hours (45 hours at R30.23)") */
  basicLabel?: string;
  overtime?: number;
  /** overtime and Sunday or public holiday hours, for the payslip (BCEA s33(1)(g)) */
  overtimeHours?: number;
  sundayHours?: number;
  commission?: number;
  allowances?: number;
  /** other earnings, each named on the payslip: notice pay in lieu, leave pay, Sunday and public holiday pay */
  extra?: { label: string; amount: number }[];
  paye: number;
  uifEmployee: number;
  /**
   * the pay UIF is worked out on, when it isn't all of it (End Probation Early: only the months with 24 hours or more,
   * UIF Act s3; 0 when no month reached 24): the employer's share follows it too
   */
  uifBase?: number | null;
  other?: { label: string; amount: number }[];
  netAccountant?: number | null;
  notes?: string;
};

export type PaySettings = { uifCeiling: number; uifRate: number; sdlEnabled: boolean; sdlRate: number };

/**
 * The notice a party gives (BCEA s37(1)): one week in the first six months, two weeks up to a year, four weeks after
 * a year. From the start date to the last day.
 */
export function noticeWeeks(start: string | null | undefined, lastDay: string): 1 | 2 | 4 {
  if (!start) return 1;
  const s = start.slice(0, 10);
  const months = (+lastDay.slice(0, 4) - +s.slice(0, 4)) * 12 + (+lastDay.slice(5, 7) - +s.slice(5, 7)) - (lastDay.slice(8, 10) < s.slice(8, 10) ? 1 : 0);
  return months < 6 ? 1 : months < 12 ? 2 : 4;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function payTotals(f: PayFigures, s: PaySettings) {
  const extra = r2((f.extra ?? []).reduce((sum, o) => sum + (Number(o.amount) || 0), 0));
  const gross = r2((f.basic || 0) + (f.overtime || 0) + (f.commission || 0) + (f.allowances || 0) + extra);
  const otherDed = r2((f.other ?? []).reduce((sum, o) => sum + (Number(o.amount) || 0), 0));
  const deductions = r2((f.paye || 0) + (f.uifEmployee || 0) + otherDed);
  const net = r2(gross - deductions);
  // commission isn't remuneration for UIF (it is for SDL), so UIF is worked out on the rest, up to the ceiling
  const uifBase = f.uifBase != null ? r2(Math.max(0, f.uifBase)) : r2(gross - (f.commission || 0));
  const uifExpected = r2(Math.min(uifBase, s.uifCeiling) * s.uifRate);
  const uifEmployer = uifExpected;
  const sdl = s.sdlEnabled ? r2(gross * s.sdlRate) : 0;
  const ctc = r2(gross + uifEmployer + sdl);
  const warnings: string[] = [];
  if (Math.abs((f.uifEmployee || 0) - uifExpected) > 1) {
    const pct = `${Number((s.uifRate * 100).toFixed(2))}%`;
    const of = `R${Math.min(uifBase, s.uifCeiling).toLocaleString("en-US")}${uifBase > s.uifCeiling ? ", capped" : ""}${f.commission ? ", commission left out" : ""}`;
    warnings.push(`UIF should be about R${uifExpected.toFixed(2)} (${pct} of ${of}). Entered R${(f.uifEmployee || 0).toFixed(2)}.`);
  }
  if (f.netAccountant != null && Math.abs(f.netAccountant - net) > 1) {
    warnings.push(`The accountant's net pay (R${f.netAccountant.toFixed(2)}) differs from the figures by R${Math.abs(f.netAccountant - net).toFixed(2)}.`);
  }
  if ((f.paye || 0) > gross * 0.45) warnings.push("PAYE is more than 45% of gross pay — check the figure.");
  if (gross <= 0) warnings.push("No earnings entered.");
  else if (net < 0) warnings.push("Deductions are more than the gross pay.");
  return { gross, otherDed, deductions, net, uifExpected, uifEmployer, sdl, ctc, warnings };
}

// ---------------------------------------------------------------- letters & contracts: placeholders

/** What a restricted value looks like to someone without the capability. */
/**
 * Job titles offered besides the job roles and the titles already in use. The owner's own name for the role in their
 * Duties & Responsibilities and in the Academy (10 Nov 2026: "i want to change title to retail admin").
 */
export const STANDARD_TITLES = ["Retail Administrator"];

export const MASK = "•••••••";

export type Restriction = "sensitive" | "pay" | null;
export type ViewerCaps = { sensitive: boolean; pay: boolean };

/** Placeholders holding ID, tax, bank or address details: only for people with the `sensitive` capability. */
export const SENSITIVE_PLACEHOLDERS = ["ID number", "SARS tax number", "Residential address", "Bank, account number, branch code"];
/** Placeholders holding pay: only for people with the `pay` capability. */
export const PAY_PLACEHOLDERS = ["Amount", "Monthly salary", "Daily rate"];

/** Friendlier labels for the bracketed placeholders in Puriflow's templates. */
export const PLACEHOLDER_LABELS: Record<string, string> = {
  "Permanent — indefinite duration": "Nature of employment",
  "e.g. Mon–Fri 08:00–17:00, Sat 08:00–13:00": "Working days and hours",
  "e.g. 40 hours, excluding meal intervals": "Ordinary hours per week",
  "e.g. 40 hours per week, excluding meal intervals": "Ordinary hours per week (contract)",
  "Not applicable / details": "Commission / incentives",
  "last working day": "Pay day (… of each month)",
  Amount: "Gross monthly salary (R)",
  "Fourways / Ferndale-Bryanston": "Branch (job description)",
  "Probation months": "Probation period (e.g. 3 (three) months)",
  "Annual leave": "Annual leave (e.g. 15 working days)",
  "Contract title": "Contract title",
  "Commencement and duration": "Clause 1.1 (commencement and duration)",
  "Representative name": "Signed by (name)",
  "Representative designation": "Signed by (designation)",
  " number ": "Number of months of payslips enclosed",
  "Bank / landlord / institution": "Letter addressed to",
  YY: "Year (2 digits)",
  Place: "Signed at (place)",
  // the owner's approved One-Week Probation Agreements (21 Nov 2026)
  "Supervisor / Manager": "Reporting to",
  "Branch / Work location": "Work location",
  "Monthly salary": "Gross monthly salary (R)",
  "Authorised representative": "Signed by (name)",
  Title: "Signed by (designation)",
  Day: "Signing day",
  Month: "Signing month",
  // the day-to-day probation (23 Nov 2026)
  "Probation period": "Probation",
  "Daily rate": "Daily rate (R per day worked)",
  "Assessment criteria": "Assessed on",
  // the Certificate of Service (23 Nov 2026)
  "End date": "Last day of employment",
  "Reason for leaving": "Reason for leaving (only if they ask)",
  "Sectoral determination": "Council or sectoral determination",
};
export const placeholderLabel = (p: string) => PLACEHOLDER_LABELS[p] ?? (/^Duty (\d+)$/.test(p) ? `Key duty ${p.slice(5)}` : p.trim());
export const placeholderRestriction = (p: string): Restriction =>
  SENSITIVE_PLACEHOLDERS.includes(p) ? "sensitive" : PAY_PLACEHOLDERS.includes(p) ? "pay" : null;
export const allowedFor = (r: Restriction, caps: ViewerCaps) => r === null || caps[r];

/** Word templates are either contracts or letters; the filed document's category follows. */
export const templateKind = (key: string, title = ""): "contract" | "letter" => (/contract/i.test(`${key} ${title}`) ? "contract" : "letter");

/** Plain, already-decrypted details a letter or contract is filled from. Restricted values are null. */
export type LetterSource = {
  fullName: string;
  firstName: string;
  lastName?: string | null;
  employeeNo?: string | null;
  department?: string | null;
  phone?: string | null;
  email?: string | null;
  jobTitle?: string | null;
  manager?: string | null;
  branch?: string | null;
  startDate?: string | null;
  /** the last day of employment, and why (a leaver: the Certificate of Service) */
  endDate?: string | null;
  endReason?: string | null;
  employmentType?: string | null;
  salary?: number | null;
  payDay?: string | null;
  commission?: string | null;
  workingHours?: string | null;
  weeklyHours?: string | null;
  /** days worked a week (an employee's file); without it, the days in the working hours */
  daysPerWeek?: number | null;
  probationMonths?: number | null;
  /** one of CONTRACT_TYPES (permanent, probationary, fixed_term…): sets the contract's title and clause 1.1 */
  contractType?: string | null;
  contractTypeOther?: string | null;
  contractEndDate?: string | null;
  duties?: string[];
  address?: string | null;
  idNumber?: string | null;
  taxNumber?: string | null;
  bank?: string | null;
};

/** A real calendar date in the form 2026-11-02 (not 2026-02-30). */
export function isCalendarDate(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

const LONG: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" };
/** "1 November 2026" from a date or an ISO date string (date-only strings are read as calendar dates). */
/** What a probation is assessed on when the position has no wording of its own (content/duties/probation.json). */
export const DEFAULT_ASSESSMENT =
  "the quality and accuracy of the work in the duties above, punctuality, reliability, teamwork, customer service and professional conduct";

/** The usual working days and hours (the owner, 21 Nov 2026): a default, editable per role and per person. */
export const DEFAULT_WORKING_HOURS = "Monday to Friday: 09:00–18:00; Saturday: 09:00–17:00";

// the review at the end of the probation week (shared/probation.ts, with the day-to-day probation)
export { probationWeekReview } from "./probation.js";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/** "17 November 2026" (as letters show dates) or "2026-11-17" → "2026-11-17"; anything else → null. */
export function longDateToIso(text: string): string | null {
  const t = text.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = /^(?:[a-z]+,?\s+)?(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i.exec(t);
  if (!m) return null;
  const mon = MONTHS.indexOf(m[2]!.toLowerCase());
  if (mon < 0) return null;
  const d = new Date(Date.UTC(+m[3]!, mon, +m[1]!));
  return d.getUTCMonth() === mon ? d.toISOString().slice(0, 10) : null;
}

/** A fill-in that holds a date (shown with a calendar). */
export const isDatePlaceholder = (p: string) => p === "Date" || /\bdate\b/i.test(p);

export function fmtLongDate(d: Date | string) {
  if (typeof d === "string") {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
    if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-ZA", { ...LONG, timeZone: "UTC" });
    d = new Date(d);
  }
  // a moment is dated in South Africa (the server's own clock is UTC: just after midnight it would be yesterday)
  return isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-ZA", { ...LONG, timeZone: SA_TZ });
}

export const fmtAmount = (n: number | null | undefined) =>
  n == null || isNaN(n) ? "" : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** "3 (three) months", as contracts write a period. */
export function monthsInWords(n: number | null | undefined) {
  if (!n || n < 1) return "";
  return `${n}${NUMBER_WORDS[n] ? ` (${NUMBER_WORDS[n]})` : ""} month${n === 1 ? "" : "s"}`;
}

/** The contract's title by contract type (owner, 11 Oct 2026): a probationary contract says so; a permanent one doesn't. */
export function contractTitleFor(type: string | null | undefined) {
  switch (type) {
    case "probationary":
      return "Probationary Contract of Employment";
    case "fixed_term":
      return "Fixed-Term Contract of Employment";
    case "temporary":
      return "Temporary Contract of Employment";
    case "part_time":
      return "Part-Time Contract of Employment";
    default:
      return "Contract of Employment";
  }
}

const APPOINTED =
  "The Employer appoints the Employee in the position set out in Part A, and the Employee accepts the appointment, with effect from the commencement date";
/** Clause 1.1 of the Contract of Employment, worded for the contract type (wording approved by the owner, 11 Oct 2026). */
export function commencementClause(s: Pick<LetterSource, "contractType" | "contractEndDate" | "probationMonths">) {
  switch (s.contractType) {
    case "probationary": {
      const period = monthsInWords(s.probationMonths);
      return `${APPOINTED}, for a probationary period of ${period || "the period stated in Part A"}. If the Employee completes probation successfully, the Employer may confirm the appointment or offer a Permanent Employee Contract; otherwise employment ends in accordance with this contract and South African labour law.`;
    }
    case "fixed_term":
    case "temporary":
      return `${APPOINTED}, for a fixed term ending on ${s.contractEndDate ? fmtLongDate(s.contractEndDate) : "the date stated in Part A"}, unless terminated earlier in accordance with this contract.`;
    default:
      return `${APPOINTED}. Employment is permanent and continues indefinitely until terminated in accordance with this contract or South African labour law.`;
  }
}

const DAY_RE = /\b(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b\.?(?:\s*(?:[-–—]|to|until|through)\s*(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b)?/gi;
const DAY_ORDER = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** The days a week in working hours written like "Mon–Fri 08:00–17:00, Sat 08:00–13:00" (6), or null when they don't say. */
export function daysInHours(text?: string | null): number | null {
  const days = new Set<number>();
  for (const m of (text ?? "").matchAll(DAY_RE)) {
    const a = DAY_ORDER.indexOf(m[1]!.slice(0, 3).toLowerCase());
    const b = m[2] ? DAY_ORDER.indexOf(m[2].slice(0, 3).toLowerCase()) : a;
    for (let d = a, n = 0; n < 7; d = (d + 1) % 7, n++) {
      days.add(d);
      if (d === b) break;
    }
  }
  return days.size || null;
}

const TIME_RE = /(\d{1,2})(?:[:h.](\d{2}))?\s*(am|pm)?\s*(?:[-–—]|to|until)\s*(\d{1,2})(?:[:h.](\d{2}))?\s*(am|pm)?/i;
const clock = (h: string, mm: string | undefined, ap: string | undefined) => {
  let n = Number(h) % 24;
  if (ap?.toLowerCase() === "pm" && n < 12) n += 12;
  if (ap?.toLowerCase() === "am" && n === 12) n = 0;
  return n + (Number(mm) || 0) / 60;
};

/**
 * Ordinary hours on each weekday (0 = Sunday), from working hours like "Mon–Fri 08:00–17:00, Sat 08:00–13:00". The meal
 * interval comes off each day longer than five hours: as much as the ordinary weekly hours say (45 hours a week there means
 * an hour a day), otherwise the contract's 30 minutes. Days without times share the weekly hours equally. Null when the
 * working days aren't known.
 */
export function weekSchedule(workingHours?: string | null, weeklyHours?: string | null, daysPerWeek?: number | null): number[] | null {
  const spans: (number | null)[] = Array(7).fill(null);
  for (const seg of (workingHours ?? "").split(/[,;\n]+/)) {
    const t = TIME_RE.exec(seg);
    const hours = t ? clock(t[4]!, t[5], t[6] ?? t[3]) - clock(t[1]!, t[2], t[3]) : NaN;
    for (const m of seg.matchAll(DAY_RE)) {
      const a = DAY_ORDER.indexOf(m[1]!.slice(0, 3).toLowerCase());
      const b = m[2] ? DAY_ORDER.indexOf(m[2].slice(0, 3).toLowerCase()) : a;
      for (let d = a, n = 0; n < 7; d = (d + 1) % 7, n++) {
        spans[d] = hours > 0 ? hours : -1;
        if (d === b) break;
      }
    }
  }
  const weekly = Number(/(\d+(?:[.,]\d+)?)\s*h/i.exec(weeklyHours ?? "")?.[1]?.replace(",", ".")) || null;
  let days = spans.map((h, d) => (h === null ? 0 : h));
  if (!days.some((h) => h !== 0)) {
    // only how many days a week: Monday onwards
    const n = daysPerWeek ? workWeek(daysPerWeek) : 0;
    if (!n) return null;
    days = [0, 1, 2, 3, 4, 5, 6].map((d) => (d >= 1 && d <= n ? -1 : d === 0 && n === 7 ? -1 : 0));
  }
  const timed = days.filter((h) => h > 0);
  const untimed = days.filter((h) => h < 0).length;
  if (untimed) {
    const each = weekly ? Math.max(0, weekly - timed.reduce((a, b) => a + b, 0)) / untimed : 8;
    days = days.map((h) => (h < 0 ? each : h));
  }
  const long = days.filter((h) => h > 5).length;
  const total = days.reduce((a, b) => a + b, 0);
  const meal = long ? (weekly && !untimed ? Math.min(2, Math.max(0, (total - weekly) / long)) : untimed ? 0 : 0.5) : 0;
  return days.map((h) => Math.round((h > 5 ? h - meal : h) * 100) / 100);
}

export type ProRata = { from: string; to: string; monthHours: number; workedHours: number; amount: number; started: boolean; left: boolean };

/**
 * Pay for a month not worked in full (the owner, 3 Nov 2026; contract clause 6.5): the gross monthly salary divided by the
 * ordinary hours scheduled in the whole month, times those scheduled from the first working day (the start date, not the day
 * the contract was signed) or up to the last. Public holidays on a working day are paid, so they count on both sides.
 * Null for a month worked in full, or when the working days aren't known.
 */
export function proRataPay(o: { salary: number; period: string; start?: string | null; end?: string | null; schedule: number[] | null }): ProRata | null {
  if (!o.schedule || !(o.salary > 0) || !/^\d{4}-\d{2}$/.test(o.period)) return null;
  const [y, m] = o.period.split("-").map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const first = `${o.period}-01`;
  const last = `${o.period}-${String(days).padStart(2, "0")}`;
  const start = o.start?.slice(0, 10) ?? "";
  const end = o.end?.slice(0, 10) ?? "";
  const from = start > first ? start : first;
  const to = end && end < last ? end : last;
  if (from === first && to === last) return null;
  let monthHours = 0;
  let workedHours = 0;
  for (let d = 1; d <= days; d++) {
    const iso = `${o.period}-${String(d).padStart(2, "0")}`;
    const h = o.schedule[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? 0;
    monthHours += h;
    if (iso >= from && iso <= to) workedHours += h;
  }
  if (!monthHours) return null;
  return {
    from,
    to,
    monthHours: Math.round(monthHours * 100) / 100,
    workedHours: Math.round(workedHours * 100) / 100,
    amount: to < from ? 0 : Math.round(((o.salary * workedHours) / monthHours) * 100) / 100,
    started: from > first,
    left: to < last,
  };
}

/** BCEA annual leave as a letter states it: three weeks of the days someone works ("15 working days", "18 working days (six-day week)"). */
export function annualLeaveText(daysPerWeek: number) {
  const week = workWeek(daysPerWeek);
  return week === 5 ? "15 working days" : `${3 * week} working days (${NUMBER_WORDS[week]}-day week)`;
}

/**
 * The value each known placeholder gets. With no source (filling in by hand) only the date,
 * place and company defaults are given, so nothing from a previous person is carried over.
 */
export function letterValues(src: LetterSource | null, company: Record<string, string>, now = new Date()): Record<string, string> {
  const s: Partial<LetterSource> = src ?? {};
  // an empty value on the file falls back to the default too
  const weekly = s.weeklyHours || company.defaultWeeklyHours || "";
  const hours = s.workingHours || company.defaultHours || DEFAULT_WORKING_HOURS;
  // reporting to and where they work: the file, else the company's defaults (Settings › Letters & contracts)
  const manager = s.manager || company.reportingManager || "";
  const branch = s.branch || company.defaultBranch || "";
  const startIso = s.startDate ? String(s.startDate).slice(0, 10) : "";
  const review = startIso ? probationWeekReview(startIso) : null;
  const week = s.daysPerWeek ?? daysInHours(hours);
  const v: Record<string, string> = {
    Date: fmtLongDate(now),
    "Employee full name": s.fullName ?? "",
    "First name": s.firstName ?? "",
    // spec §6: filled when a template has these fields (the owner's current templates don't)
    Surname: s.lastName ?? "",
    "Employee number": s.employeeNo ?? "",
    Department: s.department ?? "",
    "Contract type": src ? contractTypeLabel(s.contractType, s.contractTypeOther) : "",
    "Residential address": s.address ?? "",
    "Cell number": s.phone ?? "",
    "Email address": s.email ?? "",
    "ID number": s.idNumber ?? "",
    "SARS tax number": s.taxNumber ?? "",
    "Bank, account number, branch code": s.bank ?? "",
    "Job title": s.jobTitle ?? "",
    "Manager name and title": manager,
    "Supervisor / Manager": manager,
    "Branch / place of work": branch,
    "Branch / Work location": branch,
    "Fourways / Ferndale-Bryanston": branch,
    "Start date": s.startDate ? fmtLongDate(s.startDate) : "",
    // the one-week probation's review (editable on the page)
    "Review date": review ? fmtLongDate(review) : "",
    // the approved agreements: "Payment for the probation week will be made at the end of that week ([Payment date])"
    "Payment date": review ? fmtLongDate(review) : "",
    // the day-to-day probation: one week unless HR chooses two; a day's pay from the salary (shared/probation.ts)
    Position: s.jobTitle ?? "",
    "Probation period": probationPeriodText(1),
    "Daily rate": dailyRate(s.salary, week) ? fmtAmount(dailyRate(s.salary, week)) : "",
    "Assessment criteria": DEFAULT_ASSESSMENT,
    // the Certificate of Service (BCEA s42): the reason only when the employee asks for it
    "End date": s.endDate ? fmtLongDate(s.endDate) : "",
    "Reason for leaving": "Not stated (given only at the employee's request)",
    "Sectoral determination": "None",
    "Probation months": monthsInWords(s.probationMonths),
    "Contract title": src ? contractTitleFor(s.contractType).toUpperCase() : "",
    "Commencement and duration": src ? commencementClause(s) : "",
    "Permanent — indefinite duration": s.employmentType ?? (src ? "Permanent — indefinite duration" : ""),
    Amount: fmtAmount(s.salary),
    "Monthly salary": fmtAmount(s.salary),
    "last working day": s.payDay ?? "last working day",
    "Not applicable / details": s.commission ?? "Not applicable",
    "e.g. Mon–Fri 08:00–17:00, Sat 08:00–13:00": hours,
    "Working days and hours": hours,
    "Annual leave": src && week ? annualLeaveText(week) : "",
    "e.g. 40 hours, excluding meal intervals": weekly,
    "e.g. 40 hours per week, excluding meal intervals": weekly.replace(/hours(?! per week)/, "hours per week"),
    "Acceptance date": fmtLongDate(new Date(now.getTime() + 7 * 864e5)),
    Place: company.place ?? "Fourways",
    Day: String(Number(saParts(now).date.slice(8, 10))),
    Month: now.toLocaleDateString("en-ZA", { month: "long", timeZone: SA_TZ }),
    YY: saParts(now).date.slice(2, 4),
    " number ": "3",
    "Bank / landlord / institution": "",
  };
  const duties = s.duties ?? [];
  for (let i = 0; i < 10; i++) v[`Duty ${i + 1}`] = duties[i] ?? "";
  return v;
}

/** A single monthly amount from advert text ("R12 500 per month"). Ranges ("R18,000 – R22,000") give null: the agreed figure must be confirmed. */
export function parseSalary(text?: string | null): { amount: number | null; range: [number, number] | null } {
  if (!text) return { amount: null, range: null };
  const nums = [...text.replace(/(\d)[\s,](?=\d{3}\b)/g, "$1").matchAll(/(\d+(?:\.\d+)?)\s*(k\b)?/gi)]
    .map((m) => Number(m[1]) * (m[2] ? 1000 : 1))
    .filter((n) => n >= 500);
  if (nums.length === 1) return { amount: nums[0], range: null };
  if (nums.length >= 2) return { amount: null, range: [Math.min(nums[0], nums[1]), Math.max(nums[0], nums[1])] };
  return { amount: null, range: null };
}

/** The employee file's branch from a vacancy location ("Fourways, Johannesburg" → "Fourways"). */
export function branchFromLocation(location?: string | null): string | null {
  if (!location?.trim()) return null;
  const fw = /fourways/i.test(location);
  const fb = /ferndale|bryanston/i.test(location);
  if (fw && fb) return "Both stores";
  if (fw) return "Fourways";
  if (fb) return "Ferndale/Bryanston";
  return location.trim().slice(0, 120);
}

/** Up to 10 duties from free text: one per line, without bullets or numbering. */
export function dutiesFromText(text?: string | null): string[] {
  return (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 10);
}

// ---------------------------------------------------------------- change tracking

export type FieldChange = { field: string; old: string | null; new: string | null };

/** Comparable text for a stored value: blank and missing are the same; lists and numbers compare by content. */
export function normValue(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (Array.isArray(v)) return v.length ? JSON.stringify(v) : null;
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Field-by-field differences between two versions of a record (only the fields given, or all of them). */
export function diffValues(before: Record<string, unknown>, after: Record<string, unknown>, fields?: string[]): FieldChange[] {
  const keys = fields ?? [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const out: FieldChange[] = [];
  for (const k of keys) {
    const a = normValue(before[k]);
    const b = normValue(after[k]);
    if (a !== b) out.push({ field: k, old: a, new: b });
  }
  return out;
}

/** Hide old and new values the viewer may not see. A blank stays blank so "added" and "removed" still read correctly. */
export function maskChanges<T extends FieldChange>(changes: T[], restrictionOf: (c: T) => Restriction, caps: ViewerCaps): (T & { restricted: Restriction; hidden: boolean })[] {
  return changes.map((c) => {
    const r = restrictionOf(c);
    const hidden = !allowedFor(r, caps);
    return { ...c, old: hidden && c.old !== null ? MASK : c.old, new: hidden && c.new !== null ? MASK : c.new, restricted: r, hidden };
  });
}

/** Employee file fields as they appear in the change history. */
export const EMPLOYEE_FIELDS: Record<string, { label: string; restricted?: "sensitive" | "pay" }> = {
  first_name: { label: "First name" },
  last_name: { label: "Surname" },
  email: { label: "Email" },
  phone: { label: "Cell number" },
  // the first six digits of an SA ID number are the date of birth; the contact is someone else's number
  date_of_birth: { label: "Date of birth", restricted: "sensitive" },
  emergency_contact: { label: "Emergency contact", restricted: "sensitive" },
  address: { label: "Residential address", restricted: "sensitive" },
  id_number: { label: "ID / passport number", restricted: "sensitive" },
  tax_number: { label: "SARS tax number", restricted: "sensitive" },
  bank: { label: "Bank details", restricted: "sensitive" },
  salary: { label: "Gross monthly salary", restricted: "pay" },
  job_title: { label: "Job title" },
  department: { label: "Department" },
  branch: { label: "Branch" },
  manager: { label: "Reports to" },
  contract_type: { label: "Contract type" },
  contract_type_other: { label: "Contract type (other)" },
  employment_type: { label: "Nature of employment (wording in documents)" },
  start_date: { label: "Start date" },
  probation_months: { label: "Probation (months)" },
  probation_end_date: { label: "Probation ends" },
  contract_end_date: { label: "Contract ends" },
  working_hours: { label: "Working days and hours" },
  days_per_week: { label: "Days worked a week" },
  weekly_hours: { label: "Ordinary hours per week" },
  pay_day: { label: "Pay day" },
  commission: { label: "Commission / incentives" },
  duties: { label: "Key duties" },
  notes: { label: "Notes" },
  status: { label: "Employment status" },
  end_date: { label: "End date" },
  end_reason: { label: "Exit reason" },
};
export const employeeFieldRestriction = (field: string): Restriction => EMPLOYEE_FIELDS[field]?.restricted ?? null;

/**
 * A contract's details that are the employee file's own (the owner, 10 Nov 2026: "when you create a file and fill in
 * most of these details the app does not fill them here when editing their profile"): the placeholder, the field on
 * the file, and how the contract's text becomes the file's value (null: it can't be read, so it is left out).
 */
export const CONTRACT_FILE_FIELDS: { placeholder: string; field: string; read?: (v: string) => unknown }[] = [
  { placeholder: "ID number", field: "id_number" },
  { placeholder: "Residential address", field: "address" },
  { placeholder: "SARS tax number", field: "tax_number" },
  { placeholder: "Bank, account number, branch code", field: "bank" },
  { placeholder: "Cell number", field: "phone" },
  { placeholder: "Email address", field: "email" },
  { placeholder: "Job title", field: "job_title" },
  { placeholder: "Manager name and title", field: "manager" },
  { placeholder: "Branch / place of work", field: "branch" },
  { placeholder: "Fourways / Ferndale-Bryanston", field: "branch" },
  { placeholder: "Department", field: "department" },
  { placeholder: "e.g. Mon–Fri 08:00–17:00, Sat 08:00–13:00", field: "working_hours" },
  { placeholder: "e.g. 40 hours, excluding meal intervals", field: "weekly_hours" },
  { placeholder: "e.g. 40 hours per week, excluding meal intervals", field: "weekly_hours", read: (v) => v.replace(/hours per week/i, "hours") },
  { placeholder: "last working day", field: "pay_day" },
  { placeholder: "Not applicable / details", field: "commission" },
  { placeholder: "Amount", field: "salary", read: (v) => parseAmount(v) },
];

/** Never copied onto the file by saving a contract, only by "Update the file from the contract". */
const ASKED_ONLY = ["salary"];
const isEmptyValue = (v: unknown) => v == null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);
const sameValue = (a: unknown, b: unknown) =>
  typeof a === "number" || typeof b === "number"
    ? Number(a) === Number(b)
    : JSON.stringify(a).replace(/\s+/g, " ").trim().toLowerCase() === JSON.stringify(b).replace(/\s+/g, " ").trim().toLowerCase();

/**
 * What a contract can give the employee file: `fill`, the file's empty fields the contract has (added when the
 * contract is saved), and `differ`, fields where the two disagree (only changed when HR chooses). Only fields the viewer
 * may see and change; a masked value (•••) is never taken. Keys are the file's fields (id_number, working_hours…).
 */
export function contractToFile(values: Record<string, string>, file: Record<string, unknown>, caps: ViewerCaps) {
  const fill: Record<string, unknown> = {};
  const differ: Record<string, unknown> = {};
  const take = (field: string, v: unknown) => {
    if (isEmptyValue(v) || !allowedFor(employeeFieldRestriction(field), caps)) return;
    if (field in fill || field in differ) return;
    // pay is only ever put on the file when HR chooses to: a contract's amount can be an advert's figure
    if (isEmptyValue(file[field]) && !ASKED_ONLY.includes(field)) fill[field] = v;
    else if (!sameValue(file[field], v)) differ[field] = v;
  };
  for (const m of CONTRACT_FILE_FIELDS) {
    const raw = values[m.placeholder];
    if (!raw || !raw.trim() || raw === MASK) continue;
    const v = m.read ? m.read(raw.trim()) : raw.trim();
    if (v != null) take(m.field, v);
  }
  const duties = Array.from({ length: 10 }, (_, i) => (values[`Duty ${i + 1}`] ?? "").trim()).filter((d) => d && d !== MASK);
  if (duties.length) take("duties", duties);
  return { fill, differ };
}

/** "ID number, Residential address" for the fields of contractToFile. */
export const fileFieldLabels = (o: Record<string, unknown>) => Object.keys(o).map((k) => EMPLOYEE_FIELDS[k]?.label ?? k);

// ---------------------------------------------------------------- employment contracts

export const CONTRACT_STATUSES = [
  { id: "draft", label: "Draft", tone: "dim", hint: "Being prepared. It can still be changed." },
  { id: "sent", label: "Sent", tone: "info", hint: "Given to the employee to read and sign." },
  { id: "signed", label: "Signed", tone: "violet", hint: "Signed, waiting to come into force." },
  { id: "active", label: "Active", tone: "good", hint: "The contract in force now." },
  { id: "superseded", label: "Superseded", tone: "dim", hint: "Replaced by a newer version." },
  { id: "cancelled", label: "Cancelled", tone: "bad", hint: "Withdrawn. It never came into force." },
  { id: "ended", label: "Ended", tone: "dim", hint: "The employee has left. Kept on file." },
] as const satisfies readonly { id: string; label: string; tone: "good" | "warn" | "bad" | "info" | "dim" | "violet"; hint: string }[];
export type ContractStatus = (typeof CONTRACT_STATUSES)[number]["id"];
export const CONTRACT_STATUS_IDS = CONTRACT_STATUSES.map((s) => s.id) as [ContractStatus, ...ContractStatus[]];
export const contractStatusInfo = (s: string) => CONTRACT_STATUSES.find((x) => x.id === s) ?? CONTRACT_STATUSES[0];

/**
 * Status changes people can make. Draft → Sent → Signed → Active; a draft can be signed on the
 * spot; anything not yet in force can be cancelled. "Superseded" is never chosen by hand: it
 * happens when a newer version becomes active.
 */
export const CONTRACT_FLOW: Record<ContractStatus, ContractStatus[]> = {
  draft: ["sent", "signed", "cancelled"],
  sent: ["signed", "cancelled"],
  signed: ["active", "cancelled"],
  active: [],
  superseded: [],
  cancelled: [],
  // never chosen by hand either: it happens when the employee leaves
  ended: [],
};
export const canMoveContract = (from: string, to: string) => (CONTRACT_FLOW[from as ContractStatus] ?? []).includes(to as ContractStatus);
/** Only a draft is changed in place; a sent, signed or active contract is changed by starting a new version. */
export const contractEditableInPlace = (s: string) => s === "draft";
export const contractNeedsNewVersion = (s: string) => s === "sent" || s === "signed" || s === "active";

export const CONTRACT_ACTIONS: Partial<Record<ContractStatus, string>> = {
  sent: "Mark as sent",
  signed: "Mark as signed",
  active: "Make active",
  cancelled: "Cancel contract",
};

/** Contract-level fields tracked alongside the template values. */
export const CONTRACT_FIELDS: Record<string, string> = { title: "Title", effective_date: "Effective date", notes: "Notes" };

export type ContractLite = { id: number; employee_id: number; status: string; version: number; supersedes: number | null };

/** Every version in the same chain as `id` (earlier versions it replaced and later versions made from it), oldest first. */
export function contractFamily<T extends ContractLite>(all: T[], id: number): T[] {
  const byId = new Map(all.map((c) => [c.id, c]));
  let root = byId.get(id);
  const seen = new Set<number>();
  while (root?.supersedes != null && byId.has(root.supersedes) && !seen.has(root.id)) {
    seen.add(root.id);
    root = byId.get(root.supersedes);
  }
  if (!root) return [];
  const fam = new Set<number>([root.id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of all) if (c.supersedes != null && fam.has(c.supersedes) && !fam.has(c.id)) (fam.add(c.id), (grew = true));
  }
  return all.filter((c) => fam.has(c.id)).sort((a, b) => a.version - b.version || a.id - b.id);
}

/** Contract details that should agree with the employee file (pay, job, hours, start). */
export const FILE_CHECK_PLACEHOLDERS = [
  "Job title",
  "Amount",
  "Branch / place of work",
  "Permanent — indefinite duration",
  "Start date",
  "e.g. Mon–Fri 08:00–17:00, Sat 08:00–13:00",
  "Manager name and title",
  "last working day",
];

/**
 * Where a contract and the employee file disagree. Neither is changed automatically, so HR
 * is told and decides. Values the viewer may not see are left out; amounts compare by value.
 */
export function contractFileDifferences(contract: Record<string, string>, file: Record<string, string>, caps: ViewerCaps): string[] {
  const norm = (k: string, s?: string) => {
    const t = (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
    if (k !== "Amount" || !t) return t;
    const n = Number(t.replace(/[^\d.]/g, ""));
    return isNaN(n) ? t : n.toFixed(2);
  };
  return FILE_CHECK_PLACEHOLDERS.filter((k) => k in contract && allowedFor(placeholderRestriction(k), caps) && norm(k, contract[k]) !== norm(k, file[k]));
}

/**
 * What Send for signing checks a letter or contract against before it goes out (the owner, 11 Nov 2026: a Letter of
 * Employment still showed details the file had since corrected): the person, the job and its terms.
 */
export const SIGNING_FILE_CHECK = [
  "Employee full name",
  "ID number",
  "Job title",
  "Department",
  "Branch / place of work",
  "Fourways / Ferndale-Bryanston",
  "Start date",
  "Amount",
  "Permanent — indefinite duration",
  "Probation months",
  "e.g. Mon–Fri 08:00–17:00, Sat 08:00–13:00",
  "e.g. 40 hours, excluding meal intervals",
  "e.g. 40 hours per week, excluding meal intervals",
  "Manager name and title",
  "last working day",
];

/**
 * Everything a contract or letter takes from the employee file (the owner, 12 Nov 2026: "the system should identify her
 * details were updated … update all the existing details so I don't have to constantly look back and forth"): a draft
 * contract follows the file on every save, and a letter not yet sent gets a corrected version. The date a document was
 * made, the place and HR's own wording are never touched.
 */
export const FILE_SYNC_PLACEHOLDERS = [
  ...SIGNING_FILE_CHECK,
  "First name",
  "Surname",
  "Employee number",
  "Contract type",
  "Contract title",
  "Commencement and duration",
  "Residential address",
  "Cell number",
  "Email address",
  "SARS tax number",
  "Bank, account number, branch code",
  "Annual leave",
  "Not applicable / details",
];

/**
 * Where a document made earlier and the employee file now disagree, among the details the document prints (`shown`, its
 * template's placeholders) and the file has. Values the viewer may not see are left out; amounts compare by value.
 */
export function documentFileDifferences(doc: Record<string, string>, file: Record<string, string>, caps: ViewerCaps, shown?: string[] | null): string[] {
  const norm = (k: string, s?: string) => {
    const t = (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
    if (k !== "Amount" || !t) return t;
    const n = Number(t.replace(/[^\d.]/g, ""));
    return isNaN(n) ? t : n.toFixed(2);
  };
  return SIGNING_FILE_CHECK.filter(
    (k) => (!shown || shown.includes(k)) && !!doc[k]?.trim() && !!file[k]?.trim() && allowedFor(placeholderRestriction(k), caps) && norm(k, doc[k]) !== norm(k, file[k]),
  );
}

/** The newest version in a chain that is not cancelled (the one to work on). */
export function latestVersion<T extends ContractLite>(all: T[], id: number): T | undefined {
  const fam = contractFamily(all, id).filter((c) => c.status !== "cancelled");
  return fam[fam.length - 1];
}

/** Later in the chain than `me`: a higher version, or a correction of the same version made after it. */
const after = (c: ContractLite, me: ContractLite) => c.version > me.version || (c.version === me.version && c.id > me.id);

/** What "Edit" on a sent, signed or active contract does: open the existing newer draft, refuse when a newer version is already out, or start a new version. */
export function planNewVersion<T extends ContractLite>(all: T[], id: number): { kind: "create"; version: number } | { kind: "open"; id: number } | { kind: "refuse"; reason: string } {
  const me = all.find((c) => c.id === id);
  if (!me) return { kind: "refuse", reason: "Contract not found" };
  if (me.status === "draft") return { kind: "refuse", reason: "This is a draft: change it directly." };
  if (!contractNeedsNewVersion(me.status)) return { kind: "refuse", reason: me.status === "superseded" ? "This version has been replaced. Open the latest version instead." : "A cancelled contract can't be changed." };
  const fam = contractFamily(all, id);
  const newer = fam.filter((c) => after(c, me) && c.status !== "cancelled");
  const draft = newer.find((c) => c.status === "draft");
  if (draft) return { kind: "open", id: draft.id };
  if (newer.length) return { kind: "refuse", reason: `A newer version (v${newer[newer.length - 1].version}) already exists. Change that one instead.` };
  return { kind: "create", version: Math.max(...fam.map((c) => c.version)) + 1 };
}

/**
 * "Update vN" (the owner, 22 Nov 2026: "if I create version 1 then there should be an option to update version 1 or
 * create a new version"): the same version corrected, not a new number. A draft is opened as it is; one sent and not
 * signed is withdrawn (its link stops) and its correction goes out in its place; one signed or in force stays in force
 * until the corrected copy is signed and made active.
 */
export function planUpdate<T extends ContractLite>(all: T[], id: number): { kind: "update"; version: number; withdraw: boolean } | { kind: "open"; id: number } | { kind: "refuse"; reason: string } {
  const me = all.find((c) => c.id === id);
  if (!me) return { kind: "refuse", reason: "Contract not found" };
  if (me.status === "draft") return { kind: "open", id };
  if (!contractNeedsNewVersion(me.status)) return { kind: "refuse", reason: me.status === "superseded" ? "This version has been replaced. Open the latest version instead." : me.status === "ended" ? "This contract ended when they left." : "A cancelled contract can't be changed." };
  const newer = contractFamily(all, id).filter((c) => after(c, me) && c.status !== "cancelled");
  const draft = newer.find((c) => c.status === "draft");
  if (draft) return { kind: "open", id: draft.id };
  if (newer.length) return { kind: "refuse", reason: `A newer version (v${newer[newer.length - 1].version}) already exists. Change that one instead.` };
  return { kind: "update", version: me.version, withdraw: me.status === "sent" };
}

/** Still the employee's contract (not replaced, cancelled or ended): an employee has one (the owner, 22 Nov 2026). */
export const CURRENT_CONTRACT = ["draft", "sent", "signed", "active"] as const;
export const isCurrentContract = (s: string) => (CURRENT_CONTRACT as readonly string[]).includes(s);

/**
 * The employee's one contract to work on: the newest version still current in the chain of the contract in force (or,
 * with none in force, of the newest one). Earlier versions are its history.
 */
export function currentContract<T extends ContractLite>(all: T[], employeeId: number): T | null {
  const mine = all.filter((c) => c.employee_id === employeeId && isCurrentContract(c.status));
  if (!mine.length) return null;
  const anchor = mine.find((c) => c.status === "active") ?? [...mine].sort((a, b) => b.id - a.id)[0]!;
  const fam = contractFamily(all, anchor.id).filter((c) => isCurrentContract(c.status));
  return fam[fam.length - 1] ?? anchor;
}

/** When `id` becomes active: the employee's other active contract, and earlier versions of this one still waiting (sent or signed), become Superseded. */
export function supersedeOnActivate<T extends ContractLite>(all: T[], id: number): number[] {
  const me = all.find((c) => c.id === id);
  if (!me) return [];
  const out = new Set<number>();
  for (const c of all) if (c.id !== id && c.employee_id === me.employee_id && c.status === "active") out.add(c.id);
  // earlier: a lower version, or the same version this one corrects
  for (const c of contractFamily(all, id)) if (c.id !== id && !after(c, me) && (c.status === "sent" || c.status === "signed")) out.add(c.id);
  return [...out].sort((a, b) => a - b);
}

export type ContractFileRow = ContractLite & { document_id: number | null; signed_document_id: number | null };
export type HrDocFileRow = { status: string; docx_document_id: number | null; pdf_document_id: number | null };

/**
 * The files of a personnel file that belong to an earlier version, or are a second copy of the same one (the owner,
 * 22 Nov 2026: "An employee can't have more than one contract, there are too many versions here"). Out of the file's
 * list, kept in the contract's or document's history. Per contract: the signed copy of the one on record, and the
 * working copy of a newer version being prepared; per HR document: the current version, as PDF when there is one.
 */
export function filesOutOfView(contracts: ContractFileRow[], hrDocs: HrDocFileRow[]): Set<number> {
  const out = new Set<number>();
  const shown = new Set<number>();
  const done = new Set<number>();
  for (const c of contracts) {
    if (done.has(c.id)) continue;
    const fam = contractFamily(contracts, c.id);
    fam.forEach((x) => done.add(x.id));
    const onRecord = [...fam].reverse().find((x) => x.status === "active" || x.status === "signed" || x.status === "ended");
    const last = [...fam].reverse().find((x) => x.status !== "cancelled");
    const preparing = last && (last.status === "draft" || last.status === "sent") && (!onRecord || after(last, onRecord)) ? last : null;
    if (onRecord) {
      const f = onRecord.signed_document_id ?? onRecord.document_id;
      if (f) shown.add(f);
    }
    if (preparing?.document_id) shown.add(preparing.document_id);
    // nothing on record or being prepared (all cancelled): a signed copy still shows; working copies don't
    if (!onRecord && !preparing) for (const x of fam) if (x.status === "cancelled" && x.signed_document_id) shown.add(x.signed_document_id);
    for (const x of fam) for (const f of [x.document_id, x.signed_document_id]) if (f) out.add(f);
  }
  for (const h of hrDocs) {
    const files = [h.pdf_document_id, h.docx_document_id].filter((f): f is number => !!f);
    files.forEach((f) => out.add(f));
    if (h.status === "superseded" || h.status === "void") continue;
    // the PDF is the document; its Word copy opens from the document itself
    if (h.status === "final" && h.pdf_document_id) shown.add(h.pdf_document_id);
    else files.forEach((f) => shown.add(f));
  }
  for (const f of shown) out.delete(f);
  return out;
}

// ---------------------------------------------------------------- contract types (master spec §2)

export const CONTRACT_TYPES = [
  { id: "permanent", label: "Permanent" },
  { id: "temporary", label: "Temporary" },
  { id: "probationary", label: "Probationary" },
  { id: "part_time", label: "Part-Time" },
  { id: "fixed_term", label: "Fixed-Term" },
  { id: "other", label: "Other" },
] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number]["id"];
export const CONTRACT_TYPE_IDS = CONTRACT_TYPES.map((t) => t.id) as [ContractType, ...ContractType[]];

export const contractTypeLabel = (type: string | null | undefined, other?: string | null) =>
  type === "other" ? other?.trim() || "Other" : (CONTRACT_TYPES.find((t) => t.id === type)?.label ?? "");

/** The last day of probation: the day before the same date `months` later (a start on 1 March with 3 months ends on 31 May). */
export function probationEnd(start: string | null | undefined, months: number | null | undefined): string | null {
  if (!start || !months || months < 1) return null;
  const [y, m, d] = start.slice(0, 10).split("-").map(Number);
  const end = new Date(Date.UTC(y, m - 1 + months, d));
  // a start on the 31st has no "same date" in a shorter month: probation then runs to that month's last day
  if (end.getUTCDate() !== d) end.setUTCDate(0);
  else end.setUTCDate(end.getUTCDate() - 1);
  return end.toISOString().slice(0, 10);
}

/** The last day of probation: the date HR set, else worked out from the start date and the months. */
export const probationLastDay = (e: { start_date?: string | null; probation_months?: number | null; probation_end_date?: string | null }) =>
  e.probation_end_date?.slice(0, 10) || probationEnd(e.start_date, e.probation_months);

/** On probation today: has started, hasn't left, and today is on or before the last day of probation. */
export function onProbation(e: { start_date?: string | null; probation_months?: number | null; probation_end_date?: string | null; status?: string | null }, today: string) {
  const last = probationLastDay(e);
  return !!last && !!e.start_date && e.status !== "left" && e.start_date.slice(0, 10) <= today && today <= last;
}

/** probationLastDay() in SQL, for counts (`e` is the employees table's alias). */
export function probationLastDaySql(e = "e") {
  const later = `(${e}.start_date + make_interval(months => ${e}.probation_months))::date`;
  return `coalesce(${e}.probation_end_date, case when ${e}.start_date is null or coalesce(${e}.probation_months, 0) < 1 then null when extract(day from ${later}) <> extract(day from ${e}.start_date) then ${later} else ${later} - 1 end)`;
}

export const PERMANENT_WORDING = "Permanent — indefinite duration";

/**
 * "Nature of employment" as documents print it: HR's own wording, else the wording for the contract type. Until
 * 15 Oct 2026 every new file was given the permanent wording whatever its contract type; that doesn't count for a
 * contract that isn't permanent, so a fixed-term contract never says "indefinite duration" in Part A.
 */
export function natureOfEmployment(e: Parameters<typeof contractTypeWording>[0] & { employment_type?: string | null }) {
  const own = e.employment_type?.trim() ?? "";
  const stale = own === PERMANENT_WORDING && !!e.contract_type && e.contract_type !== "permanent";
  return (!stale && own) || contractTypeWording(e) || own || PERMANENT_WORDING;
}

/**
 * The wording printed in documents for a contract type ("nature of employment"), e.g.
 * "Probationary — 3 months, from 1 March 2026 to 31 May 2026". HR can still edit the wording.
 */
export function contractTypeWording(e: {
  contract_type?: string | null;
  contract_type_other?: string | null;
  start_date?: string | null;
  probation_months?: number | null;
  probation_end_date?: string | null;
  contract_end_date?: string | null;
}): string {
  const until = e.contract_end_date ? ` until ${fmtLongDate(e.contract_end_date)}` : "";
  switch (e.contract_type) {
    case "permanent":
      return PERMANENT_WORDING;
    case "probationary": {
      const end = e.probation_end_date || probationEnd(e.start_date, e.probation_months);
      const months = e.probation_months ? `${e.probation_months} month${e.probation_months === 1 ? "" : "s"}` : "";
      const span = e.start_date && end ? `from ${fmtLongDate(e.start_date)} to ${fmtLongDate(end)}` : "";
      return ["Probationary", [months, span].filter(Boolean).join(", ")].filter(Boolean).join(" — ");
    }
    case "fixed_term":
      return `Fixed-term${until ? ` —${until}` : ""}`;
    case "temporary":
      return `Temporary${until ? ` —${until}` : ""}`;
    case "part_time":
      return "Part-time";
    case "other":
      return e.contract_type_other?.trim() || "";
    default:
      return "";
  }
}
