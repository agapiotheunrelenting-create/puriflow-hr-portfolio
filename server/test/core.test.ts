// Fast checks for the parts that decide marks and money. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSheet, buildCheckSheet, evaluate, evalExpr, parseTypedNumber, sameValue } from "../../shared/sheet.js";
import { payTotals, leaveBalances, workingDays, holidaysBetween } from "../../shared/team.js";
import { computeInterview, type InterviewTemplate } from "../../shared/interview.js";
import { autoMark } from "../src/assess/marking.js";
import { instantiate } from "../src/assess/paper.js";
import type { QuestionBody } from "../../shared/assess.js";

test("spreadsheet functions used in the banks", () => {
  const d = { headers: ["Name", "Dept", "Hrs", "Status"], rows: [["Thabo", "Logistics", 8, "Present"], ["Sipho", "Admin", 0, "Absent"], ["Thabo", "Logistics", 7, "Present"]] };
  const v = (f: string) => {
    const r = evaluate(f, d);
    assert.ok(r.ok, f);
    return r.ok ? r.value : null;
  };
  assert.equal(v('=COUNTIF(D2:D4,"Absent")'), 1);
  assert.equal(v('=SUMIF(A2:A4,"Thabo",C2:C4)'), 15);
  assert.equal(v('=COUNTIFS(A2:A4,"Thabo",D2:D4,"Present")'), 2);
  assert.equal(v('=SUMIFS(C2:C4,B2:B4,"Logistics")'), 15);
  assert.equal(v("=MAX(C2:C4)"), 8);
  assert.equal(v("=COUNTA(A2:A4)"), 3);
  assert.equal(v('=VLOOKUP("Sipho",A2:D4,4,FALSE)'), "Absent");
  assert.equal(v('=COUNTIF(D2:D4,"<>Present")'), 1);
});

test("expressions and typed numbers", () => {
  assert.deepEqual(evalExpr("daily*lead+safety", { daily: 45, lead: 6, safety: 80 }), { ok: true, value: 350 });
  assert.equal(parseTypedNumber("R 1 250,50"), 1250.5);
  assert.equal(parseTypedNumber("25.83%"), 25.83);
  assert.equal(parseTypedNumber("-12"), -12);
  assert.ok(sameValue(0.8, 80, { percent: true }));
});

test("a typed number fails a formula part; a real formula passes", () => {
  const body: QuestionBody = {
    key: "t-formula",
    roles: ["x"],
    section: "calc",
    type: "formula",
    topic: "t",
    difficulty: 2,
    prompt: "Count on time",
    sheet: { columns: [{ header: "No", gen: { seq: 1 } }, { header: "Status", gen: { choices: ["On Time", "Late"], weights: [0.7, 0.3] } }], rowCount: 40 },
    parts: [{ label: "a", reference: '=COUNTIF(B2:B41,"On Time")' }],
  };
  const item = instantiate(1, body, 1234);
  const answer = evaluate('=COUNTIF(B2:B41,"On Time")', item.sheet!);
  assert.ok(answer.ok);
  assert.equal(autoMark(item, { values: ['=COUNTIF(B2:B41,"On Time")'] })!.correct, true);
  assert.equal(autoMark(item, { values: [`=${answer.ok ? answer.value : 0}`] })!.correct, false);
  assert.equal(autoMark(item, { values: [String(answer.ok ? answer.value : 0)] })!.correct, false);
  // the second copy really is different data
  const check = buildCheckSheet(body.sheet!, buildSheet(body.sheet!, 1234), 1235);
  assert.notDeepEqual(check.rows, item.sheet!.rows);
});

test("multiple choice knock-out is flagged", () => {
  const body: QuestionBody = {
    key: "t-mcq",
    roles: ["x"],
    section: "quick",
    type: "mcq",
    topic: "t",
    difficulty: 1,
    prompt: "?",
    options: [{ text: "right", correct: true }, { text: "unsafe", knockout: true }, { text: "meh" }],
  };
  const item = instantiate(2, body, 99);
  assert.deepEqual(autoMark(item, { choice: 1 }), { marks: 0, max: 1, correct: false, knockout: true });
  assert.equal(autoMark(item, { choice: 0 })!.marks, 1);
});

test("UIF is 1% capped at the ceiling and mismatches are flagged", () => {
  const s = { uifCeiling: 17712, uifRate: 0.01, sdlEnabled: false, sdlRate: 0.01 };
  const t = payTotals({ basic: 28500, paye: 4321.5, uifEmployee: 177.12 }, s);
  assert.equal(t.uifExpected, 177.12);
  assert.equal(t.net, 24001.38);
  assert.equal(t.ctc, 28677.12);
  assert.equal(t.warnings.length, 0);
  assert.equal(payTotals({ basic: 10000, paye: 0, uifEmployee: 50 }, s).warnings.length, 1);
  // commission isn't remuneration for UIF: R8,000 basic + R4,000 commission is R80 UIF, not R120
  const sales = payTotals({ basic: 8000, commission: 4000, paye: 0, uifEmployee: 80 }, s);
  assert.equal(sales.uifExpected, 80);
  assert.equal(sales.warnings.length, 0);
  assert.match(payTotals({ basic: 8000, commission: 4000, paye: 0, uifEmployee: 120 }, s).warnings[0]!, /R80\.00 \(1% of R8,000, commission left out\)/);
  // SDL is on everything, commission included
  assert.equal(payTotals({ basic: 8000, commission: 4000, paye: 0, uifEmployee: 80 }, { ...s, sdlEnabled: true }).sdl, 120);
});

test("leave balances and working days", () => {
  // Christmas (a Friday) isn't a leave day
  assert.equal(workingDays("2026-12-21", "2026-12-25"), 4);
  assert.equal(workingDays("2026-11-02", "2026-11-06"), 5);
  // Easter 2026: Good Friday 3 April, Family Day 6 April
  assert.equal(workingDays("2026-03-30", "2026-04-10"), 8);
  // Women's Day 2026 is a Sunday: Monday 10 August is the holiday
  assert.equal(workingDays("2026-08-10", "2026-08-14"), 4);
  // Christmas 2022 on a Sunday: Monday the 26th (Day of Goodwill) and Tuesday the 27th
  assert.deepEqual(holidaysBetween("2022-12-26", "2022-12-30").map((h) => h.date), ["2022-12-26", "2022-12-27"]);
  assert.equal(workingDays("2026-11-06", "2026-11-02"), 0);
  const b = leaveBalances("2024-03-01", [{ type: "annual", start_date: "2026-04-10", end_date: "2026-04-14", days: 3, status: "approved" }], new Date("2026-10-07"));
  assert.equal(b!.annual.balance, 12);
  assert.equal(b!.annual.from, "2026-03-01");
  assert.equal(b!.sick.entitled, 30);
  assert.equal(leaveBalances("2026-11-01", [], new Date("2026-10-07"))!.sick.balance, 0);
  // not started yet: the first cycles from the start date, not a cycle that starts and ends on the same day
  const early = leaveBalances("2026-11-02", [], new Date("2026-10-15"))!;
  assert.deepEqual([early.annual.from, early.annual.to, early.annual.balance], ["2026-11-02", "2027-11-01", 15]);
  assert.deepEqual([early.sick.from, early.sick.to, early.sick.entitled], ["2026-11-02", "2029-11-01", 0]);
  assert.match(early.sick.note!, /First 6 months/);
  assert.match(early.family.note!, /after 4 months/);
});

test("interview scoring scales by questions answered and knock-outs decline", () => {
  const t = {
    role: "x",
    title: "x",
    howToRun: [],
    scoringScale: [],
    probingGuide: [],
    consistencyChecks: [{ claim: "A1 — claim", checkIn: "B1 — check" }],
    parts: [
      { code: "A", title: "A", tests: "", minutes: 1, points: 50, questions: [{ code: "A1", title: "", ask: "", lookFors: [], redFlags: [] }, { code: "A2", title: "", ask: "", lookFors: [], redFlags: [], knockout: "x" }] },
      { code: "B", title: "B", tests: "", minutes: 1, points: 50, questions: [{ code: "B1", title: "", ask: "", lookFors: [], redFlags: [] }] },
    ],
    knockoutRule: "KO",
    decisionRules: [
      { min: 80, decision: "Hire" },
      { min: 65, decision: "Second interview" },
      { min: 0, decision: "Decline" },
    ],
  } as InterviewTemplate;
  const r = computeInterview(t, { A1: { score: 5 }, B1: { score: 2 } });
  assert.equal(r.total, 70);
  assert.equal(r.decision, "Second interview");
  assert.equal(r.consistency[0].flag, true);
  assert.equal(computeInterview(t, { A1: { score: 5 }, A2: { knockout: true }, B1: { score: 5 } }).decision, "Decline");
});

test("amounts typed the South African way are read right", async () => {
  const { parseAmount } = await import("../../shared/words.js");
  const cases: [string, number | null][] = [
    ["9500", 9500],
    ["9 500", 9500],
    ["R9,500", 9500],
    ["9500,00", 9500],
    ["9 500,50", 9500.5],
    ["1 234,56", 1234.56],
    ["1,234.56", 1234.56],
    ["1234.", 1234],
    ["0,5", 0.5],
    ["1,5", 1.5],
    ["", null],
    ["abc", null],
    ["-", null],
  ];
  for (const [text, want] of cases) assert.equal(parseAmount(text), want, text);
});

// ---------------------------------------------------------------- odd input never reaches the database (audit, 15 Oct 2026)

test("ids: whole numbers within Postgres' integer range only", async () => {
  const { isId } = await import("../src/http.js");
  for (const ok of [1, 42, 2147483647]) assert.equal(isId(ok), true, String(ok));
  for (const bad of [0, -1, 1.5, NaN, Infinity, 2147483648, 99999999999]) assert.equal(isId(bad), false, String(bad));
});

test("months: YYYY-MM with a real month", async () => {
  const { MONTH } = await import("../src/http.js");
  for (const ok of ["2026-01", "2026-10", "2026-12"]) assert.ok(MONTH.test(ok), ok);
  for (const bad of ["2026-00", "2026-13", "2026-1", "26-10", "2026-10-01"]) assert.ok(!MONTH.test(bad), bad);
});

test("NUL characters are dropped from bodies and query strings; no query string is fine", async () => {
  const { parseQueryString, withoutNul } = await import("../src/http.js");
  assert.deepEqual(JSON.parse('{"a":"x\\u0000y","b":["\\u0000"],"c":{"d":"ok"}}', withoutNul), { a: "xy", b: [""], c: { d: "ok" } });
  assert.deepEqual({ ...parseQueryString(null) }, {});
  assert.deepEqual({ ...parseQueryString("q=a%00b&role=%00") }, { q: "ab", role: "" });
  assert.deepEqual({ ...parseQueryString("q=%25_%5C") }, { q: "%_\\" });
});

test("sign-in limits count failed tries only: a try that worked gives its place back", async () => {
  const { rateLimiter } = await import("../src/http.js");
  const take = rateLimiter(3, 60_000);
  // twelve good sign-ins in a row (every refresh signs in again) never hit the limit
  for (let i = 0; i < 12; i++) {
    assert.equal(take("ip|a@b"), true, `good sign-in ${i + 1}`);
    take.undo("ip|a@b");
  }
  // three failures are allowed, the fourth is refused
  for (let i = 0; i < 3; i++) assert.equal(take("ip|a@b"), true);
  assert.equal(take("ip|a@b"), false);
  // undoing an unknown key is harmless
  take.undo("nobody");
});

test("form errors are in plain words with the field and its place in a list", async () => {
  const { z } = await import("zod");
  const { parse } = await import("../src/http.js");
  const msg = (schema: import("zod").ZodType, data: unknown) => {
    try {
      parse(schema, data);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  };
  assert.equal(msg(z.object({ notes: z.string().max(5) }), { notes: "too long" }), "Notes: keep it under 5 characters");
  assert.equal(msg(z.object({ items: z.array(z.string().max(3)) }), { items: ["ok", "fine", "long"] }), "Items 2: keep it under 3 characters");
  assert.equal(msg(z.object({ jobTitle: z.string() }), {}), "Job title: fill this in");
  assert.equal(msg(z.object({ amount: z.number() }), { amount: "ten" }), "Amount: check this value");
  assert.equal(msg(z.object({ notes: z.string().max(5, "Keep the note short") }), { notes: "too long" }), "Keep the note short", "a message the form gives is kept as is");
  assert.doesNotMatch(msg(z.object({ notes: z.string().max(2000) }), { notes: "x".repeat(2001) }), /Too big|expected|<=/);
});

test("employee dates can't come the wrong way round; a mistyped birth year is caught", async () => {
  const { checkEmployeeDates } = await import("../src/routes/team.js");
  const msg = (e: Record<string, unknown>, touched: string[]) => {
    try {
      checkEmployeeDates(e, touched, "2026-10-15");
      return "";
    } catch (err) {
      return (err as Error).message;
    }
  };
  assert.equal(msg({ start_date: "2026-11-02", probation_end_date: "2026-10-01" }, ["probation_end_date"]), "Probation end date: before the start date");
  assert.equal(msg({ start_date: "2026-11-02", contract_end_date: "2026-11-01" }, ["contract_end_date"]), "Contract end date: before the start date");
  assert.equal(msg({ start_date: "2026-11-02", end_date: "2026-10-31" }, ["end_date"]), "Last day: before the start date");
  assert.equal(msg({ start_date: "2027-01-10", contract_end_date: "2026-12-31" }, ["start_date"]), "Contract end date: before the start date", "moving the start past an end is caught too");
  assert.equal(msg({ start_date: "2026-11-02", contract_end_date: "2026-11-02" }, ["contract_end_date"]), "", "the same day is fine");
  assert.equal(msg({ start_date: "2026-11-02", contract_end_date: "2020-01-01" }, ["first_name"]), "", "an old file with odd dates still edits");
  assert.equal(msg({ date_of_birth: "2027-01-01" }, ["date_of_birth"]), "Date of birth: in the future");
  assert.equal(msg({ date_of_birth: "2016-04-03", start_date: "2026-11-02" }, ["date_of_birth"]), "Date of birth: check the year (that makes them under 15)");
  assert.equal(msg({ date_of_birth: "1996-04-03", start_date: "2026-11-02" }, ["date_of_birth"]), "");
  // a slip the other way (1926 for 1996), as the details link refuses it (the owner, 22 Nov 2026)
  assert.equal(msg({ date_of_birth: "1926-04-03" }, ["date_of_birth"]), "Date of birth: check the year (that makes them over 80)");
  assert.equal(msg({ date_of_birth: "1946-10-16" }, ["date_of_birth"]), "", "79 on 15 Oct 2026: fine");
  assert.equal(msg({ start_date: null, probation_end_date: "2026-10-01" }, ["probation_end_date"]), "", "no start date, nothing to compare");
});

test("on probation: the end date HR set wins; not before the first day; same last day on screens and in counts", async () => {
  const { onProbation, probationLastDay, probationLastDaySql } = await import("../../shared/team.js");
  const e = { start_date: "2026-03-01", probation_months: 3, probation_end_date: null, status: "active" };
  assert.equal(probationLastDay(e), "2026-05-31");
  assert.equal(onProbation(e, "2026-05-31"), true, "the last day is still probation");
  assert.equal(onProbation(e, "2026-06-01"), false);
  assert.equal(onProbation({ ...e, probation_end_date: "2026-04-15" }, "2026-05-01"), false, "HR ended it early");
  assert.equal(onProbation({ ...e, probation_end_date: "2026-07-31" }, "2026-07-01"), true, "HR extended it");
  assert.equal(onProbation({ ...e, start_date: "2026-11-02" }, "2026-10-15"), false, "hasn't started yet");
  assert.equal(onProbation({ ...e, probation_months: 0 }, "2026-03-02"), false, "no probation");
  assert.equal(onProbation({ ...e, status: "left" }, "2026-04-01"), false);
  assert.equal(probationLastDay({ start_date: "2026-01-31", probation_months: 1 }), "2026-02-28");
  // the SQL gives the same last day (checked against Postgres when a test database is set)
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return;
  const pg = (await import("pg")).default;
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    for (const [start, months, set] of [["2026-03-01", 3, null], ["2026-01-31", 1, null], ["2026-01-30", 1, null], ["2028-01-31", 1, null], ["2026-08-31", 6, null], ["2026-03-01", 3, "2026-04-15"], ["2026-03-01", 0, null]] as const) {
      const r = await c.query(`select (${probationLastDaySql("e")})::text as last from (select $1::date as start_date, $2::int as probation_months, $3::date as probation_end_date) e`, [start, months, set]);
      assert.equal(r.rows[0].last, probationLastDay({ start_date: start, probation_months: months, probation_end_date: set }), `${start} + ${months} months${set ? `, set ${set}` : ""}`);
    }
  } finally {
    await c.end();
  }
});

test("nature of employment: a fixed-term or probationary file never prints the permanent wording by default", async () => {
  const { natureOfEmployment, letterValues } = await import("../../shared/team.js");
  const old = "Permanent — indefinite duration";
  assert.equal(natureOfEmployment({ employment_type: old, contract_type: "fixed_term", contract_end_date: "2027-03-31" }), "Fixed-term — until 31 March 2027");
  assert.equal(natureOfEmployment({ employment_type: old, contract_type: "probationary", start_date: "2026-11-02", probation_months: 2 }), "Probationary — 2 months, from 2 November 2026 to 1 January 2027");
  assert.equal(natureOfEmployment({ employment_type: old, contract_type: "permanent" }), old);
  assert.equal(natureOfEmployment({ employment_type: old, contract_type: null }), old, "no contract type: permanent, as the contract's clause 1.1 says");
  assert.equal(natureOfEmployment({ employment_type: "Seasonal, Dec–Jan", contract_type: "temporary" }), "Seasonal, Dec–Jan", "HR's own wording is kept");
  assert.equal(natureOfEmployment({ employment_type: null, contract_type: "part_time" }), "Part-time");
  assert.equal(natureOfEmployment({}), old);
  // Part A of the contract agrees with its title and clause 1.1
  const v = letterValues({ firstName: "Sipho", lastName: "Dube", contractType: "fixed_term", contractEndDate: "2027-03-31", employmentType: natureOfEmployment({ employment_type: old, contract_type: "fixed_term", contract_end_date: "2027-03-31" }) } as never, {});
  assert.equal(v["Permanent — indefinite duration"], "Fixed-term — until 31 March 2027");
  assert.match(v["Commencement and duration"]!, /fixed term ending on 31 March 2027/);
});

test("contract templates can print surname, employee number, department and contract type (spec §6)", async () => {
  const { letterValues } = await import("../../shared/team.js");
  const v = letterValues({ fullName: "Sipho Dube", firstName: "Sipho", lastName: "Dube", employeeNo: "PF-007", department: "Logistics", contractType: "other", contractTypeOther: "Seasonal" } as never, {});
  assert.deepEqual([v.Surname, v["Employee number"], v.Department, v["Contract type"]], ["Dube", "PF-007", "Logistics", "Seasonal"]);
  assert.equal(letterValues(null, {})["Contract type"], "", "filling in by hand starts blank");
});

test("leave follows the days someone works a week: 18 days for six, Saturdays counted, family leave from 4 days", async () => {
  const { leaveBalances, workingDays, holidaysBetween } = await import("../../shared/team.js");
  const at = new Date("2026-10-07");
  const five = leaveBalances("2024-03-01", [], at)!;
  const six = leaveBalances("2024-03-01", [], at, 6)!;
  assert.deepEqual([five.annual.entitled, five.sick.entitled, five.family.entitled], [15, 30, 3], "a five-day week, as before");
  assert.deepEqual([six.annual.entitled, six.sick.entitled, six.family.entitled], [18, 36, 3], "the contract's 18 working days for a six-day week");
  const three = leaveBalances("2024-03-01", [], at, 3)!;
  assert.deepEqual([three.annual.entitled, three.sick.entitled, three.family.entitled], [9, 18, 0]);
  assert.match(three.family.note!, /4 or more days a week/);
  // Mon 2 to Sat 7 November 2026
  assert.equal(workingDays("2026-11-02", "2026-11-07"), 5);
  assert.equal(workingDays("2026-11-02", "2026-11-07", 6), 6);
  // Christmas 2027 is a Saturday: not a leave day for someone who works Saturdays; the Day of Goodwill (Sunday) moves to Monday
  assert.equal(workingDays("2027-12-20", "2027-12-25", 6), 5);
  assert.deepEqual(holidaysBetween("2027-12-20", "2027-12-27", 6).map((h) => h.date), ["2027-12-25", "2027-12-27"]);
  assert.deepEqual(holidaysBetween("2027-12-20", "2027-12-27").map((h) => h.date), ["2027-12-27"]);
  // the first six months: 1 sick day per 26 days worked, counting six days a week
  assert.ok(leaveBalances("2026-07-01", [], at, 6)!.sick.entitled > leaveBalances("2026-07-01", [], at)!.sick.entitled);
});
