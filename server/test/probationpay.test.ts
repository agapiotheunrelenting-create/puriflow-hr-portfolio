// The probation pay calculator (the owner, 22 Nov 2026: "End Probation Early"): every case the owner listed, checked
// against the owner's own worked example and the BCEA's hours rules. No database needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaultAttendance,
  hourlyRate,
  minimumWageOn,
  probationPay,
  taxThresholdOn,
  weeklyHoursFrom,
  type AttendanceDay,
  type ProbationPayInput,
} from "../../shared/probationpay.js";
import { saPublicHolidays } from "../../shared/team.js";

const WAGES = [
  { from: "2024-03-01", hourly: 27.58 },
  { from: "2025-03-01", hourly: 28.79 },
  { from: "2026-03-01", hourly: 30.23 },
];
const TAX = [
  { from: "2025-03-01", under65: 95750, from65: 148217, from75: 165689 },
  { from: "2026-03-01", under65: 99000, from65: 153250, from75: 171300 },
];
const holidays = (y: number) => Object.fromEntries(saPublicHolidays(y));
const input = (o: Partial<ProbationPayInput> & { start: string; lastDay: string }): ProbationPayInput => ({
  salary: 5500,
  weeklyHours: 45,
  daysPerWeek: 6,
  attendance: defaultAttendance(o.start, o.lastDay, { daysPerWeek: 6, holidays: holidays(+o.start.slice(0, 4)) }),
  minimumWages: WAGES,
  taxThresholds: TAX,
  notice: "paid",
  leavePay: false,
  otherEarnings: [],
  otherDeductions: [],
  paye: null,
  uifRate: 0.01,
  uifCeiling: 17712,
  holidays: holidays(+o.start.slice(0, 4)),
  ...o,
});
const day = (r: ReturnType<typeof probationPay>, date: string) => r.days.find((d) => d.date === date)!;

test("the owner's example: R5,500 over 45 hours is R28.21 an hour; the minimum wage (R30.23 from 1 March 2026) is used", () => {
  assert.equal(Math.round(hourlyRate(5500, 45) * 100) / 100, 28.21);
  assert.equal(minimumWageOn("2026-11-24", WAGES), 30.23);
  assert.equal(minimumWageOn("2026-02-28", WAGES), 28.79, "the rate in force on the day worked");
  assert.equal(minimumWageOn("2023-12-01", WAGES), 0, "none known");
  // Tuesday 24 November 2026 (a weekday) and Saturday 28 November
  const r = probationPay(input({ start: "2026-11-24", lastDay: "2026-11-28", notice: "summary", noticeReason: "test" }));
  assert.equal(day(r, "2026-11-24").pay, 241.84, "weekday: 8 paid hours × R30.23");
  assert.equal(day(r, "2026-11-28").pay, 211.61, "Saturday: 7 paid hours × R30.23");
  assert.equal(r.minimumApplied, true);
});

test("one day: worked the day they started; no UIF under 24 hours; PAYE nil below the threshold; a week's notice in lieu", () => {
  const r = probationPay(input({ start: "2026-11-24", lastDay: "2026-11-24" }));
  assert.deepEqual([r.daysWorked, r.paidHours, r.ordinaryHours, r.overtimeHours, r.ordinaryPay], [1, 8, 8, 0, 241.84]);
  assert.deepEqual([r.noticeHours, r.noticePay], [45, 1360.35], "one week's ordinary hours at R30.23");
  assert.equal(r.gross, 1602.19);
  assert.deepEqual([r.uif, r.uifExemptMonths], [0, ["2026-11"]]);
  assert.equal(r.paye, 0);
  assert.match(r.payeNote, /below the tax threshold \(R99[\s,]000\)/);
  assert.equal(r.net, 1602.19);
  assert.deepEqual(r.problems, []);
});

test("the full week: 47 paid hours are 45 ordinary and 2 overtime at 1.5 times (BCEA s9, s10)", () => {
  // Monday 23 to Saturday 28 November 2026
  const r = probationPay(input({ start: "2026-11-23", lastDay: "2026-11-28", notice: "worked", noticeReason: "Given on 23 November, worked" }));
  assert.deepEqual([r.daysWorked, r.paidHours, r.ordinaryHours, r.overtimeHours], [6, 47, 45, 2]);
  assert.deepEqual([day(r, "2026-11-28").ordinaryHours, day(r, "2026-11-28").overtimeHours], [5, 2], "the week's last hours are the overtime");
  assert.equal(r.ordinaryPay, 1360.35);
  assert.equal(r.overtimePay, 90.69);
  assert.equal(r.noticePay, 0, "notice worked");
  assert.equal(r.gross, 1451.04);
  assert.equal(r.uif, 14.51, "1% once 24 hours are worked in the month");
  assert.equal(r.net, 1436.53);
});

test("breaks, partial shifts and overtime: only a meal break actually taken is unpaid; a day over 8 hours (six-day week) is overtime", () => {
  const att: AttendanceDay[] = [
    { date: "2026-11-24", worked: true, start: "09:00", end: "18:00", breakTaken: false, breakMinutes: 60 },
    { date: "2026-11-25", worked: true, start: "09:00", end: "13:00", breakTaken: false, breakMinutes: 0 },
    { date: "2026-11-26", worked: true, start: "08:00", end: "19:30", breakTaken: true, breakMinutes: 60 },
    { date: "2026-11-27", worked: false, start: "09:00", end: "18:00", breakTaken: true, breakMinutes: 60 },
  ];
  const r = probationPay(input({ start: "2026-11-24", lastDay: "2026-11-27", attendance: att, notice: "summary", noticeReason: "Serious misconduct after a hearing" }));
  assert.deepEqual([day(r, "2026-11-24").paidHours, day(r, "2026-11-24").ordinaryHours, day(r, "2026-11-24").overtimeHours], [9, 8, 1], "a missed break is paid time");
  assert.deepEqual([day(r, "2026-11-25").paidHours, day(r, "2026-11-25").pay], [4, 120.92], "a half day");
  assert.deepEqual([day(r, "2026-11-26").paidHours, day(r, "2026-11-26").overtimeHours], [10.5, 2.5]);
  assert.deepEqual([day(r, "2026-11-27").worked, day(r, "2026-11-27").pay], [false, 0], "absent: nothing for that day");
  assert.equal(r.daysWorked, 3);
  assert.equal(r.overtimeHours, 3.5);
  assert.equal(r.overtimePay, 158.71, "3.5 hours × R30.23 × 1.5");
});

test("a five-day week has 9 ordinary hours a day; agreed weekly hours under 45 make the rest overtime", () => {
  const att = ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"].map((date) => ({ date, worked: true, start: "08:00", end: "18:00", breakTaken: true, breakMinutes: 60 }));
  const five = probationPay(input({ start: "2026-11-23", lastDay: "2026-11-27", attendance: att, daysPerWeek: 5 }));
  assert.deepEqual([five.paidHours, five.ordinaryHours, five.overtimeHours], [45, 45, 0]);
  const forty = probationPay(input({ start: "2026-11-23", lastDay: "2026-11-27", attendance: att, daysPerWeek: 5, weeklyHours: 40 }));
  assert.deepEqual([forty.ordinaryHours, forty.overtimeHours], [40, 5]);
  assert.equal(Math.round(hourlyRate(5500, 40) * 100) / 100, 31.73, "fewer agreed hours: a higher hourly rate");
});

test("Sunday double (1.5 for someone who ordinarily works Sundays) and a public holiday double; neither uses the week's ordinary hours", () => {
  const att: AttendanceDay[] = [
    { date: "2026-12-13", worked: true, start: "09:00", end: "13:00", breakTaken: false, breakMinutes: 0 }, // Sunday
    { date: "2026-12-16", worked: true, start: "09:00", end: "18:00", breakTaken: true, breakMinutes: 60 }, // Day of Reconciliation
  ];
  const r = probationPay(input({ start: "2026-12-13", lastDay: "2026-12-16", attendance: att, holidays: holidays(2026), notice: "summary", noticeReason: "x" }));
  assert.deepEqual([day(r, "2026-12-13").specialRate, day(r, "2026-12-13").pay], [2, 241.84]);
  assert.deepEqual([day(r, "2026-12-16").specialName, day(r, "2026-12-16").specialRate, day(r, "2026-12-16").pay], ["Day of Reconciliation", 2, 483.68]);
  assert.equal(r.ordinaryHours, 0);
  const usual = probationPay(input({ start: "2026-12-13", lastDay: "2026-12-13", attendance: [att[0]!], ordinarilySundays: true, notice: "summary", noticeReason: "x" }));
  assert.equal(day(usual, "2026-12-13").pay, 181.38, "4 hours × R30.23 × 1.5");
});

test("different salaries: the salary's own rate when it is above the minimum wage; the minimum wage in force on each day", () => {
  const r = probationPay(input({ salary: 12000, start: "2026-11-24", lastDay: "2026-11-24", notice: "summary", noticeReason: "x", paye: 0 }));
  assert.equal(r.contractRate, 61.5385);
  assert.equal(day(r, "2026-11-24").pay, 492.31);
  assert.equal(r.minimumApplied, false);
  // across the change of minimum wage (28 February → 2 March 2026)
  const across = probationPay(input({ start: "2026-02-27", lastDay: "2026-03-02", notice: "summary", noticeReason: "x", holidays: holidays(2026) }));
  assert.equal(day(across, "2026-02-27").rate, 28.79);
  assert.equal(day(across, "2026-03-02").rate, 30.23);
});

test("PAYE: the accountant's figure above the tax threshold; checks that stop a wrong calculation", () => {
  const above = probationPay(input({ salary: 10000, start: "2026-11-24", lastDay: "2026-11-24", notice: "summary", noticeReason: "x" }));
  assert.equal(above.paye, null);
  assert.equal(above.net, null);
  assert.ok(above.problems.some((p) => /accountant's PAYE/.test(p)));
  const given = probationPay(input({ salary: 10000, start: "2026-11-24", lastDay: "2026-11-24", notice: "summary", noticeReason: "x", paye: 12.5 }));
  assert.equal(given.paye, 12.5);
  assert.equal(taxThresholdOn("2026-11-24", TAX, 66), 153250, "65 and older");
  assert.equal(taxThresholdOn("2026-02-01", TAX), 95750, "the year before");
  // a reason is needed when no notice pay is paid
  assert.ok(probationPay(input({ start: "2026-11-24", lastDay: "2026-11-24", notice: "worked" })).problems.some((p) => /notice was given/.test(p)));
  assert.ok(probationPay(input({ start: "2026-11-24", lastDay: "2026-11-23" })).problems.some((p) => /before the start date/.test(p)));
  const bad = probationPay(input({ start: "2026-11-24", lastDay: "2026-11-24", attendance: [{ date: "2026-11-24", worked: true, start: "18:00", end: "09:00", breakTaken: true, breakMinutes: 60 }] }));
  assert.ok(bad.problems.some((p) => /finishing after it starts/.test(p)));
  // leave pay can be added: 1 hour per 17 worked
  const leave = probationPay(input({ start: "2026-11-23", lastDay: "2026-11-28", leavePay: true, notice: "summary", noticeReason: "x" }));
  assert.deepEqual([leave.leaveHours, leave.leavePay], [2.76, 83.43]);
});

test("the schedule's days, and the agreed weekly hours read from the file", () => {
  const a = defaultAttendance("2026-11-21", "2026-11-24", { daysPerWeek: 6 });
  assert.deepEqual(
    a.map((d) => [d.date, d.worked, d.start, d.end, d.breakTaken]),
    [
      ["2026-11-21", true, "09:00", "17:00", true],
      ["2026-11-22", false, "09:00", "18:00", true],
      ["2026-11-23", true, "09:00", "18:00", true],
      ["2026-11-24", true, "09:00", "18:00", true],
    ],
  );
  assert.equal(defaultAttendance("2026-12-16", "2026-12-16", { holidays: holidays(2026) })[0]!.worked, false, "a public holiday isn't a working day by default");
  assert.equal(weeklyHoursFrom("45 hours, excluding meal intervals"), 45);
  assert.equal(weeklyHoursFrom("40"), 40);
  assert.equal(weeklyHoursFrom("full time"), null);
});

// D26 (found in the 23 Nov 2026 audit): UIF only on the pay for months they worked 24 hours or more, one ceiling for
// the one payment, and Pay's employer UIF follows it (a nil-UIF leaver showed employer UIF owed and a warning)
test("UIF: only the months with 24 hours or more count; none at all under 24 hours, for the employer either", async () => {
  // 28–30 Nov: Saturday 7h + Monday 8h = 15h in November (under 24); 1–5 Dec: 4 × 8h + 7h = 39h in December
  const across = probationPay(input({ start: "2026-11-28", lastDay: "2026-12-05", notice: "dayToDay" }));
  const dec = across.days.filter((d) => d.date.startsWith("2026-12")).reduce((t, d) => t + d.pay, 0);
  assert.equal(across.uifBase, Math.round(dec * 100) / 100, "December's pay only");
  assert.equal(across.uif, Math.round(across.uifBase * 0.01 * 100) / 100);
  assert.ok(across.notes.some((n) => /No UIF on the days in November 2026/.test(n)));
  // two days, 15 hours: no UIF, and Pay owes none either
  const short = probationPay(input({ start: "2026-11-24", lastDay: "2026-11-25", notice: "dayToDay" }));
  assert.deepEqual([short.uifBase, short.uif], [0, 0]);
  const { payTotals } = await import("../../shared/team.js");
  const t = payTotals({ basic: short.ordinaryPay, paye: 0, uifEmployee: 0, uifBase: short.uifBase }, { uifCeiling: 17712, uifRate: 0.01, sdlEnabled: false, sdlRate: 0.01 });
  assert.deepEqual([t.uifEmployer, t.uifExpected, t.warnings], [0, 0, []]);
  // an ordinary month is unchanged: UIF on everything
  assert.equal(payTotals({ basic: 6000, paye: 0, uifEmployee: 60 }, { uifCeiling: 17712, uifRate: 0.01, sdlEnabled: false, sdlRate: 0.01 }).uifEmployer, 60);
});

// the owner, 23 Nov 2026 (O8): on the day-to-day agreement only the days worked are paid; no reason needed for it
test("days worked only: no notice pay and nothing more to say; a week's notice stays the default otherwise", () => {
  const d2d = probationPay(input({ start: "2026-11-24", lastDay: "2026-11-25", notice: "dayToDay" }));
  assert.deepEqual([d2d.noticePay, d2d.noticeHours], [0, 0]);
  assert.ok(!d2d.problems.some((p) => /notice|reason/i.test(p)));
  const paid = probationPay(input({ start: "2026-11-24", lastDay: "2026-11-25", notice: "paid" }));
  assert.ok(paid.noticePay > 0);
  assert.equal(paid.gross - d2d.gross, paid.noticePay);
});

// A10: End probation early starts from leave already recorded and months already paid (the same day never twice)
test("attendance starts from recorded leave and months already paid", () => {
  const a = defaultAttendance("2026-11-27", "2026-12-03", { daysPerWeek: 6, holidays: {}, leave: { "2026-12-01": "Sick leave" }, paidMonths: ["2026-11"] });
  const by = Object.fromEntries(a.map((x) => [x.date, x]));
  assert.deepEqual([by["2026-11-27"]!.worked, by["2026-11-27"]!.note], [false, "Already paid"]);
  assert.deepEqual([by["2026-12-01"]!.worked, by["2026-12-01"]!.note], [false, "Sick leave"]);
  assert.deepEqual([by["2026-12-02"]!.worked, by["2026-12-02"]!.note], [true, undefined]);
  assert.equal(by["2026-11-29"]!.worked, false, "a Sunday stays off, with no note");
});
