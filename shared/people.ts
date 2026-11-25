// Looking after people once they're hired (the owner, 5 Nov 2026): the onboarding checklist, the probation tracker,
// and the reminders that keep the business compliant (documents that expire, fixed-term contracts that end, SARS and
// Compensation Fund dates). The rules live here so the server, the screens and the tests agree on them.
import { saPublicHolidays } from "./team.js";

// ---------------------------------------------------------------- onboarding

/** What the employee file can show by itself; the rest is ticked by HR. */
export type OnboardingFacts = {
  contractSigned: boolean;
  dutiesFinal: boolean;
  idCopy: boolean;
  taxNumber: boolean;
  bankDetails: boolean;
  emergencyContact: boolean;
  onPayroll: boolean;
  /** pay entered for them for a month (Pay) */
  onPayRun?: boolean;
  academy: boolean;
  undertaking: boolean;
};

export type OnboardingItem = {
  key: string;
  label: string;
  /** done when the file shows it; such items can't be ticked by hand */
  auto?: keyof OnboardingFacts;
  /** ticked by HR, and by itself once the file shows it */
  alsoDoneBy?: keyof OnboardingFacts;
  /** where the employee page goes to do it */
  goTo?: "contracts" | "documents" | "details" | "academy" | "duties" | "pay";
  /** where Open lands (the owner, 12 Nov 2026: "some of those tabs are not responsive"): the field to fill in, or the kind of document */
  field?: string;
  category?: string;
};

export const ONBOARDING: OnboardingItem[] = [
  { key: "contract", label: "Signed contract", auto: "contractSigned", goTo: "contracts" },
  { key: "duties", label: "Duties & Responsibilities", auto: "dutiesFinal", goTo: "duties" },
  { key: "id", label: "Copy of ID", auto: "idCopy", goTo: "documents", category: "id" },
  { key: "tax", label: "SARS tax number", auto: "taxNumber", goTo: "details", field: "taxNumber" },
  { key: "bank", label: "Bank details", auto: "bankDetails", goTo: "details", field: "bank" },
  { key: "emergency", label: "Emergency contact", auto: "emergencyContact", goTo: "details", field: "emergencyContact" },
  // ticked by HR once they're on the payroll: a salary on the file doesn't mean that (the owner, 10 Nov 2026); and by
  // itself once they're on a pay run (the owner, 23 Nov 2026: "Payroll tick from Pay")
  { key: "payroll", label: "Salary on the payroll", goTo: "pay", alsoDoneBy: "onPayRun" },
  { key: "uif", label: "Declared to UIF (uFiling)" },
  { key: "academy", label: "Puriflow Academy access", auto: "academy", goTo: "academy" },
  { key: "undertaking", label: "Confidentiality undertaking", auto: "undertaking", goTo: "documents", category: "undertaking" },
  { key: "induction", label: "Induction: safety, hygiene and how we work" },
  { key: "equipment", label: "Uniform, keys and equipment issued" },
];
export const ONBOARDING_KEYS = ONBOARDING.map((i) => i.key);
export const MANUAL_ONBOARDING = ONBOARDING.filter((i) => !i.auto).map((i) => i.key);

export type Tick = { item: string; done_at: string; by_name: string | null };

export function onboardingStatus(facts: OnboardingFacts, ticks: Tick[]) {
  const items = ONBOARDING.map((i) => {
    const tick = i.auto ? undefined : ticks.find((t) => t.item === i.key);
    return { ...i, done: i.auto ? !!facts[i.auto] : !!tick || (i.alsoDoneBy ? !!facts[i.alsoDoneBy] : false), at: tick?.done_at ?? null, by: tick?.by_name ?? null };
  });
  return { items, done: items.filter((i) => i.done).length, total: items.length };
}

/** Onboarding is shown for the first 90 days (and before the first day). */
export const ONBOARDING_DAYS = 90;
export const inOnboarding = (start: string | null | undefined, today: string) => !!start && daysBetween(start.slice(0, 10), today) <= ONBOARDING_DAYS;

// ---------------------------------------------------------------- leaving (offboarding)

/** What the file shows by itself when someone leaves (the owner, 23 Nov 2026: A6, a checklist for leavers). */
export type OffboardingFacts = {
  /** pay entered for the month of their last day */
  finalPay: boolean;
  /** the payslip for that month issued */
  finalPayslip: boolean;
  /** a Certificate of Service generated for them (BCEA s42) */
  certificate: boolean;
};
export type OffboardingItem = { key: string; label: string; auto?: keyof OffboardingFacts; goTo?: "pay" | "letters" };
// The ticks share the onboarding table; the "off_" keys keep them apart.
export const OFFBOARDING: OffboardingItem[] = [
  { key: "off_final_pay", label: "Final pay entered", auto: "finalPay", goTo: "pay" },
  { key: "off_payslip", label: "Final payslip issued", auto: "finalPayslip", goTo: "pay" },
  { key: "off_certificate", label: "Certificate of Service", auto: "certificate", goTo: "letters" },
  { key: "off_ui19", label: "UI-19 given to them and declared (uFiling)" },
  { key: "off_property", label: "Uniform, keys and equipment returned" },
  { key: "off_access", label: "Access to Ops and the Driver App removed" },
];
export const OFFBOARDING_KEYS = OFFBOARDING.map((i) => i.key);
export const MANUAL_OFFBOARDING = OFFBOARDING.filter((i) => !i.auto).map((i) => i.key);

export function offboardingStatus(facts: OffboardingFacts, ticks: Tick[]) {
  const items = OFFBOARDING.map((i) => {
    const tick = i.auto ? undefined : ticks.find((t) => t.item === i.key);
    return { ...i, done: i.auto ? !!facts[i.auto] : !!tick, at: tick?.done_at ?? null, by: tick?.by_name ?? null };
  });
  return { items, done: items.filter((i) => i.done).length, total: items.length };
}

/** Shown while on notice and for 60 days after the last day. */
export const OFFBOARDING_DAYS = 60;
export const inOffboarding = (status: string | null | undefined, endDate: string | null | undefined, today: string) =>
  status === "notice" || (status === "left" && !!endDate && daysBetween(endDate.slice(0, 10), today) <= OFFBOARDING_DAYS);

// ---------------------------------------------------------------- dates

const DAY = 86_400_000;
const ms = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
/** Calendar days from a to b (negative when b is before a). */
export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / DAY);
export const addDays = (d: string, n: number) => iso(ms(d) + n * DAY);

/** A working day for SARS: Monday to Friday and not a public holiday. */
export const isBusinessDay = (d: string) => {
  const w = new Date(ms(d)).getUTCDay();
  return w !== 0 && w !== 6 && !saPublicHolidays(+d.slice(0, 4)).has(d);
};
/** The day itself, or the working day before it (SARS: a due date on a weekend or public holiday moves earlier). */
export function businessDayOnOrBefore(d: string) {
  let t = d;
  while (!isBusinessDay(t)) t = addDays(t, -1);
  return t;
}

/** EMP201 (PAYE, UIF and SDL) for a month's pay is due on the 7th of the next month, or the working day before. */
export function emp201Due(period: string) {
  const y = +period.slice(0, 4);
  const m = +period.slice(5, 7);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  return businessDayOnOrBefore(`${next}-07`);
}

/** The month before a YYYY-MM-DD date, as YYYY-MM. */
export function previousMonth(today: string) {
  const y = +today.slice(0, 4);
  const m = +today.slice(5, 7);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- probation

export const PROBATION_OUTCOMES = ["Confirmed in the position", "Probation extended", "Not confirmed: employment ends"] as const;
export type ProbationReview = { outcome: string; extendedTo?: string | null; finalisedAt: string };

/**
 * Where someone's probation stands. A final Probation Review decides it; an extension moves the last day and needs
 * another review before then. A review is due from 14 days before the last day; after it, the review is overdue.
 */
export function probationStatus(lastDay: string | null, reviews: ProbationReview[], today: string) {
  const decided = [...reviews].sort((a, b) => b.finalisedAt.localeCompare(a.finalisedAt));
  const latest = decided[0];
  if (latest?.outcome === PROBATION_OUTCOMES[0]) return { state: "confirmed" as const, lastDay, at: latest.finalisedAt.slice(0, 10) };
  if (latest?.outcome === PROBATION_OUTCOMES[2]) return { state: "not_confirmed" as const, lastDay, at: latest.finalisedAt.slice(0, 10) };
  const end = latest?.outcome === PROBATION_OUTCOMES[1] && latest.extendedTo ? latest.extendedTo : lastDay;
  if (!end) return null;
  const left = daysBetween(today, end);
  const extended = end !== lastDay;
  if (left < 0) return { state: "overdue" as const, lastDay: end, daysLeft: left, extended };
  if (left <= 14) return { state: "due" as const, lastDay: end, daysLeft: left, extended };
  return { state: "on" as const, lastDay: end, daysLeft: left, extended };
}
export type ProbationStatus = NonNullable<ReturnType<typeof probationStatus>>;

// ---------------------------------------------------------------- reminders

export type ReminderTone = "bad" | "warn" | "info";
export type Reminder = {
  /** stable: the same reminder keeps its key, so "Done" sticks */
  key: string;
  kind: "probation" | "fixed_term" | "expiry" | "missing_licence" | "onboarding" | "documents_in" | "emp201" | "emp501" | "coida" | "payslips" | "ending" | "contract_pack" | "unsigned" | "performance_review" | "knowledge_check" | "offboarding";
  tone: ReminderTone;
  title: string;
  detail?: string;
  due?: string | null;
  employeeId?: number;
  /** where the button goes */
  link: string;
  action: string;
  /** a dated duty with nothing in the app to show it was done: HR marks it done */
  canMarkDone?: boolean;
  /** who may mark it done (the payroll duties: pay) */
  doneCap?: "pay" | "team.edit";
};

const fmt = (d: string) => new Date(ms(d)).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const monthName = (p: string) => new Date(Date.UTC(+p.slice(0, 4), +p.slice(5, 7) - 1, 1)).toLocaleDateString("en-ZA", { month: "long", year: "numeric", timeZone: "UTC" });
const inDays = (n: number) => (n === 0 ? "today" : n === 1 ? "tomorrow" : n === -1 ? "yesterday" : n > 0 ? `in ${n} days` : `${-n} days ago`);

export type PersonFacts = {
  id: number;
  name: string;
  jobTitle: string | null;
  startDate: string | null;
  contractType: string | null;
  contractEndDate: string | null;
  probationLastDay: string | null;
  probationReviews: ProbationReview[];
  onboarding: { done: number; total: number } | null;
  hasLicence: boolean;
  /** active, or on notice */
  status?: string | null;
  /** a final disciplinary outcome of dismissal (its date, when given) */
  dismissal?: { date: string | null } | null;
  /** their contract is a draft, none sent or signed: the contract pack is still to go */
  contractToSend?: boolean;
};
export type ExpiringDoc = { employeeId: number; name: string; documentId: number; category: string; label: string; expiresOn: string };

/** Documents that run out, and how far ahead to warn. */
export const EXPIRING = { licence: "Driver's licence", prdp: "Professional driving permit (PrDP)", work_permit: "Work permit" } as const;
export const EXPIRY_WARN_DAYS = 60;

export function peopleReminders(people: PersonFacts[], docs: ExpiringDoc[], today: string): Reminder[] {
  const out: Reminder[] = [];
  for (const p of people) {
    const page = `/team/${p.id}`;
    const pr = probationStatus(p.probationLastDay, p.probationReviews, today);
    // decided, but the file still says they work here (the owner, 23 Nov 2026: one button to end employment)
    if ((pr?.state === "not_confirmed" || p.dismissal) && (p.status ?? "active") === "active")
      out.push({
        key: `ending:${p.id}:${p.dismissal ? `dismissal:${p.dismissal.date ?? ""}` : `probation:${pr!.state === "not_confirmed" ? pr!.at : ""}`}`,
        kind: "ending",
        tone: "bad",
        title: `${p.name}: ${p.dismissal ? "dismissed" : "probation not confirmed"}, still on file as working`,
        detail: "Record the last day and the final pay.",
        due: p.dismissal?.date ?? null,
        employeeId: p.id,
        link: `/team/${p.id}?end=1&why=${p.dismissal ? "dismissal" : "probation"}${p.dismissal?.date ? `&date=${p.dismissal.date}` : ""}`,
        action: "End employment",
      });
    // confirmed, the contract not sent yet (the owner, 23 Nov 2026: "Details now, contract later")
    if (pr?.state === "confirmed" && p.contractToSend && daysBetween(pr.at, today) <= 90)
      out.push({
        key: `contract_pack:${p.id}:${pr.at}`,
        kind: "contract_pack",
        tone: "warn",
        title: `${p.name}: probation confirmed, contract not sent`,
        employeeId: p.id,
        link: `/team/${p.id}?pack=1`,
        action: "Send the contract pack",
      });
    if (pr && (pr.state === "due" || pr.state === "overdue")) {
      // more than 90 days late: an old file, not today's work
      if (pr.state === "due" || pr.daysLeft >= -90)
        out.push({
          key: `probation:${p.id}:${pr.lastDay}`,
          kind: "probation",
          tone: pr.state === "overdue" ? "bad" : "warn",
          title: `${p.name}: probation ${pr.state === "overdue" ? "ended" : "ends"} ${inDays(pr.daysLeft)}${pr.extended ? " (extended)" : ""}`,
          detail: pr.state === "overdue" ? "No probation review yet: confirm, extend or end it in writing." : `Last day ${fmt(pr.lastDay!)}. Hold the probation review before then.`,
          due: pr.lastDay,
          employeeId: p.id,
          link: `/hr-documents/new?kind=probation_review&employee=${p.id}`,
          action: "Probation review",
        });
    }
    if (p.contractType === "fixed_term" && p.contractEndDate) {
      const left = daysBetween(today, p.contractEndDate);
      if (left <= 30)
        out.push({
          key: `fixed:${p.id}:${p.contractEndDate}`,
          kind: "fixed_term",
          tone: left < 0 ? "bad" : "warn",
          title: `${p.name}: fixed-term contract ${left < 0 ? "ended" : "ends"} ${inDays(left)}`,
          detail:
            left < 0
              ? "They are still on file as working: renew the contract in writing, make it permanent, or record their last day."
              : "Decide in good time: renew in writing, offer a permanent contract, or let it end with notice.",
          due: p.contractEndDate,
          employeeId: p.id,
          link: page,
          action: "Open file",
        });
    }
    // a driver needs a licence on file, with its expiry date
    if (/driver/i.test(p.jobTitle ?? "") && !p.hasLicence)
      out.push({ key: `licence:${p.id}`, kind: "missing_licence", tone: "warn", title: `${p.name}: no driver's licence on file`, employeeId: p.id, link: `${page}?tab=documents`, action: "Upload it" });
    if (p.onboarding && p.onboarding.done < p.onboarding.total && inOnboarding(p.startDate, today))
      out.push({
        key: `onboarding:${p.id}`,
        kind: "onboarding",
        tone: p.startDate && daysBetween(p.startDate, today) > 30 ? "warn" : "info",
        title: `${p.name}: onboarding ${p.onboarding.done} of ${p.onboarding.total}`,
        employeeId: p.id,
        link: page,
        action: "Open checklist",
      });
  }
  for (const d of docs) {
    const left = daysBetween(today, d.expiresOn);
    if (left > EXPIRY_WARN_DAYS) continue;
    out.push({
      key: `expiry:${d.documentId}:${d.expiresOn}`,
      kind: "expiry",
      tone: left < 0 ? "bad" : left <= 14 ? "warn" : "info",
      title: `${d.name}: ${d.label.toLowerCase()} ${left < 0 ? "expired" : "expires"} ${inDays(left)}`,
      detail: left < 0 ? (d.category === "work_permit" ? "They may not work without a valid permit." : "They may not drive for work until it is renewed.") : `Expires ${fmt(d.expiresOn)}.`,
      due: d.expiresOn,
      employeeId: d.employeeId,
      link: `/team/${d.employeeId}?tab=documents`,
      action: "Open file",
    });
  }
  return out;
}

/**
 * SARS and Compensation Fund dates. EMP201 is shown from the 1st until its due date (and a week after, until marked
 * done) when there was pay for the month. The reconciliation and Return of Earnings windows are the usual ones; the
 * exact dates are announced each year.
 */
export function payrollReminders(o: { today: string; payrollLastMonth: boolean; sdl: boolean; issuedLastMonth: { issued: number; of: number } | null }): Reminder[] {
  const { today } = o;
  const out: Reminder[] = [];
  const y = +today.slice(0, 4);
  const last = previousMonth(today);
  if (o.payrollLastMonth) {
    const due = emp201Due(last);
    const left = daysBetween(today, due);
    if (left >= -7 && +today.slice(8, 10) <= 14)
      out.push({
        key: `emp201:${last}`,
        kind: "emp201",
        tone: left < 0 ? "bad" : left <= 2 ? "warn" : "info",
        title: `EMP201 for ${monthName(last)} ${left < 0 ? "was due" : "due"} ${inDays(left)}`,
        detail: `${o.sdl ? "PAYE, UIF and SDL" : "PAYE and UIF"} to SARS on eFiling by ${fmt(due)}.`,
        due,
        link: `/pay?period=${last}`,
        action: "Open pay",
        canMarkDone: true,
      });
    if (o.issuedLastMonth && o.issuedLastMonth.issued < o.issuedLastMonth.of && +today.slice(8, 10) <= 10)
      out.push({
        key: `payslips:${last}`,
        kind: "payslips",
        tone: "warn",
        title: `Payslips for ${monthName(last)}: ${o.issuedLastMonth.of - o.issuedLastMonth.issued} not issued`,
        detail: "Every employee must get a payslip when they are paid (BCEA section 33).",
        link: `/pay?period=${last}`,
        action: "Issue payslips",
      });
  }
  // EMP501: the interim one (March to August) usually from 1 September to 31 October, the annual one (the tax year
  // to February) usually from 1 April to 31 May, with each employee's IRP5
  const window = (from: string, to: string) => today >= from && today <= to;
  if (window(`${y}-09-01`, `${y}-10-31`))
    out.push({
      key: `emp501:${y}-interim`,
      kind: "emp501",
      tone: daysBetween(today, `${y}-10-31`) <= 14 ? "warn" : "info",
      title: `EMP501 interim reconciliation (March to August ${y})`,
      detail: `Usually due by ${fmt(`${y}-10-31`)}; check the date SARS announces.`,
      due: `${y}-10-31`,
      link: "/pay",
      action: "Open pay",
      canMarkDone: true,
    });
  if (window(`${y}-04-01`, `${y}-05-31`)) {
    out.push({
      key: `emp501:${y}-annual`,
      kind: "emp501",
      tone: daysBetween(today, `${y}-05-31`) <= 14 ? "warn" : "info",
      title: `EMP501 annual reconciliation and IRP5s (March ${y - 1} to February ${y})`,
      detail: `Usually due by ${fmt(`${y}-05-31`)}; give each employee their IRP5.`,
      due: `${y}-05-31`,
      link: "/pay",
      action: "Open pay",
      canMarkDone: true,
    });
    out.push({
      key: `coida:${y}`,
      kind: "coida",
      tone: daysBetween(today, `${y}-05-31`) <= 14 ? "warn" : "info",
      title: `COIDA Return of Earnings for ${y - 1}`,
      detail: `Usually due by ${fmt(`${y}-05-31`)} on the Compensation Fund's online system; check the date it announces.`,
      due: `${y}-05-31`,
      link: "/pay",
      action: "Open pay",
      canMarkDone: true,
    });
  }
  return out;
}

const TONE_ORDER: Record<ReminderTone, number> = { bad: 0, warn: 1, info: 2 };
/** Most urgent first, then soonest. */
/** Documents an employee sent through HR's upload link (the owner, 11 Nov 2026): the latest batch, until HR has looked. */
export type DocumentsIn = { employeeId: number; name: string; files: number; batch: number };

/** One per employee: "Sipho Dlamini sent 2 documents", until HR marks it done (a later upload brings it back). */
export const documentsInReminders = (ins: DocumentsIn[]): Reminder[] =>
  ins.map((d) => ({
    key: `docs-in:${d.employeeId}:${d.batch}`,
    kind: "documents_in",
    tone: "warn",
    title: `${d.name} sent ${d.files} document${d.files === 1 ? "" : "s"}`,
    employeeId: d.employeeId,
    link: `/team/${d.employeeId}?tab=documents`,
    action: "Open file",
    canMarkDone: true,
    doneCap: "team.edit",
  }));

/** Someone leaving or who has left (the owner, 23 Nov 2026: A6): one reminder until the leaving checklist is done. */
export type Leaver = { employeeId: number; name: string; status: string; endDate: string | null; done: number; total: number };
export const offboardingReminders = (leavers: Leaver[], today: string): Reminder[] =>
  leavers
    .filter((l) => l.done < l.total && inOffboarding(l.status, l.endDate, today))
    .map((l) => {
      const gone = l.status === "left" || (!!l.endDate && l.endDate < today);
      return {
        key: `offboarding:${l.employeeId}:${l.endDate ?? ""}`,
        kind: "offboarding",
        tone: gone ? "warn" : "info",
        title: `${l.name}: leaving checklist ${l.done} of ${l.total}`,
        due: l.endDate,
        employeeId: l.employeeId,
        link: `/team/${l.employeeId}`,
        action: "Open checklist",
      };
    });

export const sortReminders = (rs: Reminder[]) =>
  [...rs].sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone] || (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.title.localeCompare(b.title));
