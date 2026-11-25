// The final pay calculation for a probation ended early (22 Nov 2026), filed on the personnel file next to the
// termination form: what was worked each day, the rates and the totals, so the payslip's figures can be checked later.
import { longDate, type DocModel, type Letterhead } from "../../../shared/docmodel.js";
import type { ProbationPayResult } from "../../../shared/probationpay.js";

const rand = (n: number) => `R ${n.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const hrs = (n: number) => (n ? String(n) : "");
const NOTICE = {
  paid: "One week paid in lieu (BCEA s37, s38)",
  worked: "Given and worked",
  summary: "Summary dismissal: no notice",
  dayToDay: "Day-to-day probation agreement: the days worked only",
} as const;

export function finalPayModel(o: {
  letterhead: Letterhead;
  name: string;
  employeeNo: string | null;
  position: string | null;
  salary: number;
  weeklyHours: number;
  start: string;
  review: string | null;
  lastDay: string;
  notice: keyof typeof NOTICE;
  noticeReason?: string;
  reason: string;
  otherEarnings: { label: string; amount: number }[];
  otherDeductions: { label: string; amount: number }[];
  attendanceNotes: Record<string, string>;
  r: ProbationPayResult;
  preparedBy: string;
}): DocModel {
  const { r } = o;
  const days = r.days.map((d) => [
    `${d.weekday.slice(0, 3)} ${longDate(d.date)}`,
    d.worked ? (d.problem ? "—" : `${d.paidHours}${d.worked && !d.breakTaken ? " (no break)" : ""}`) : "Not worked",
    hrs(d.ordinaryHours),
    hrs(d.overtimeHours),
    d.specialHours ? `${d.specialHours} × ${d.specialRate}` : "",
    d.worked ? `R ${d.rate.toFixed(2)}` : "",
    d.pay ? rand(d.pay) : "",
  ]);
  days.push(["Total", String(r.paidHours), hrs(r.ordinaryHours), hrs(r.overtimeHours), hrs(r.specialHours), "", rand(r.ordinaryPay + r.overtimePay + r.specialPay)]);
  const lines: string[][] = [[`Ordinary hours (${r.ordinaryHours})`, rand(r.ordinaryPay), ""]];
  if (r.overtimePay) lines.push([`Overtime at 1.5 times (${r.overtimeHours} hours)`, rand(r.overtimePay), ""]);
  if (r.specialPay) lines.push([`Sunday and public holiday work (${r.specialHours} hours)`, rand(r.specialPay), ""]);
  if (r.noticePay) lines.push([`Notice pay in lieu (${r.noticeHours} hours)`, rand(r.noticePay), ""]);
  if (r.leavePay) lines.push([`Leave pay (${r.leaveHours} hours)`, rand(r.leavePay), ""]);
  for (const x of o.otherEarnings.filter((x) => x.amount)) lines.push([x.label, rand(x.amount), ""]);
  lines.push(["Income tax (PAYE)", "", rand(r.paye ?? 0)]);
  lines.push(["Unemployment Insurance Fund (UIF)", "", rand(r.uif)]);
  for (const x of o.otherDeductions.filter((x) => x.amount)) lines.push([x.label, "", rand(x.amount)]);
  lines.push(["Totals", rand(r.gross), rand(r.deductions)]);
  const notes = Object.entries(o.attendanceNotes).filter(([, n]) => n.trim());
  return {
    letterhead: o.letterhead,
    title: "Final pay calculation",
    subtitle: `Probation ended early · ${o.name}`,
    reference: o.employeeNo ?? undefined,
    date: longDate(o.lastDay),
    blocks: [
      {
        type: "fields",
        rows: [
          { label: "Employee", value: o.name },
          { label: "Position", value: o.position || "—" },
          { label: "Monthly salary", value: rand(o.salary) },
          { label: "Start date", value: longDate(o.start) },
          { label: "Review date agreed", value: o.review ? longDate(o.review) : "—" },
          { label: "Last working day", value: longDate(o.lastDay) },
          { label: "Reason", value: o.reason },
          { label: "Notice", value: `${NOTICE[o.notice]}${o.noticeReason ? `: ${o.noticeReason}` : ""}` },
        ],
      },
      {
        type: "fields",
        title: "Rates",
        rows: [
          { label: "Salary's hourly rate", value: `R ${r.contractRate.toFixed(2)} (${rand(o.salary)} ÷ (52/12 × ${o.weeklyHours} hours))` },
          { label: "Rate used", value: r.minimumApplied ? "The national minimum wage, where higher than the salary's rate" : "The salary's hourly rate" },
        ],
      },
      { type: "table", columns: ["Day", "Paid hours", "Ordinary", "Overtime", "Sun / holiday", "Rate", "Pay"], rows: days, widths: [2.2, 1.1, 0.9, 0.9, 1, 0.9, 1.1], align: ["left", "right", "right", "right", "right", "right", "right"], boldLast: true },
      ...(notes.length ? [{ type: "list" as const, items: notes.map(([d, n]) => `${longDate(d)}: ${n}`) }] : []),
      { type: "table", columns: ["", "Earnings", "Deductions"], rows: lines, widths: [3.2, 1.2, 1.2], align: ["left", "right", "right"], boldLast: true },
      { type: "table", columns: ["Net pay", "Amount"], rows: [["Amount payable", rand(r.net ?? 0)]], widths: [4.4, 1.2], align: ["left", "right"], boldLast: true },
      ...[r.payeNote, ...r.notes].filter(Boolean).map((text) => ({ type: "note" as const, text })),
      { type: "paragraph", text: `Prepared by ${o.preparedBy}.`, small: true },
    ],
    footer: { label: `Confidential · Final pay calculation · ${o.name}`, initials: null },
    meta: { author: o.letterhead.tradingName ?? o.letterhead.legalName, subject: `Final pay calculation for ${o.name}`, keywords: ["final pay", "probation"] },
  };
}
