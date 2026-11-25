// Employment contracts, change history and letters: the rules that decide what is recorded,
// what someone may see, and which contract is in force. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MASK,
  branchFromLocation,
  canMoveContract,
  contractFileDifferences,
  contractEditableInPlace,
  contractFamily,
  diffValues,
  dutiesFromText,
  isCalendarDate,
  employeeFieldRestriction,
  latestVersion,
  letterValues,
  maskChanges,
  parseSalary,
  placeholderRestriction,
  planNewVersion,
  supersedeOnActivate,
  templateKind,
  type ContractLite,
} from "../../shared/team.js";
import { compareContracts, maskValues, presentChanges } from "../src/team/contracts.js";
import { allowedValues } from "../src/team/letters.js";
import { seal } from "../src/crypto.js";
import fs from "node:fs";

test("diff: only changed fields, blank and missing are the same", () => {
  const before = { first_name: "Thabo", email: null, phone: "082", duties: ["Drive"], probation_months: 2, salary: 9500 };
  const after = { first_name: "Thabo", email: "", phone: "083", duties: ["Drive", "Load"], probation_months: 2, salary: 9800 };
  assert.deepEqual(diffValues(before, after), [
    { field: "phone", old: "082", new: "083" },
    { field: "duties", old: '["Drive"]', new: '["Drive","Load"]' },
    { field: "salary", old: "9500", new: "9800" },
  ]);
  // only the fields given are compared
  assert.deepEqual(diffValues(before, after, ["first_name", "email"]), []);
  assert.deepEqual(diffValues({ notes: "a" }, { notes: null }), [{ field: "notes", old: "a", new: null }]);
});

test("masking: ID and bank need `sensitive`, salary needs `pay`, blanks stay blank", () => {
  const changes = [
    { field: "id_number", old: null, new: "9001015800087" },
    { field: "bank", old: "FNB 123", new: "FNB 456" },
    { field: "salary", old: "9500", new: "9800" },
    { field: "job_title", old: "Driver", new: "Senior driver" },
  ];
  const finance = maskChanges(changes, (c) => employeeFieldRestriction(c.field), { sensitive: false, pay: true });
  assert.deepEqual(
    finance.map((c) => [c.field, c.old, c.new, c.hidden]),
    [
      ["id_number", null, MASK, true],
      ["bank", MASK, MASK, true],
      ["salary", "9500", "9800", false],
      ["job_title", "Driver", "Senior driver", false],
    ],
  );
  const noPay = maskChanges(changes, (c) => employeeFieldRestriction(c.field), { sensitive: true, pay: false });
  assert.equal(noPay[0].new, "9001015800087");
  assert.equal(noPay[2].new, MASK);
  assert.equal(placeholderRestriction("ID number"), "sensitive");
  assert.equal(placeholderRestriction("Amount"), "pay");
  assert.equal(placeholderRestriction("Job title"), null);
});

test("contract changes are stored sealed and shown masked", () => {
  const stored = [
    { field: "Amount", old: seal("9,500.00"), new: seal("9,800.00") },
    { field: "ID number", old: null, new: seal("9001015800087") },
    { field: "title", meta: true, old: seal("Contract"), new: seal("Contract of Employment") },
  ];
  const hr = presentChanges(stored, { sensitive: true, pay: true });
  assert.deepEqual(hr.map((c) => [c.label, c.old, c.new]), [
    ["Gross monthly salary (R)", "9,500.00", "9,800.00"],
    ["ID number", null, "9001015800087"],
    ["Title", "Contract", "Contract of Employment"],
  ]);
  const fin = presentChanges(stored, { sensitive: false, pay: true });
  assert.equal(fin[1].new, MASK);
  assert.equal(fin[0].new, "9,800.00");
  const none = presentChanges(stored, { sensitive: false, pay: false });
  assert.equal(none[0].old, MASK);
  assert.equal(none[2].new, "Contract of Employment");
});

test("compare versions: old → new per field, in template order, masked", () => {
  const a = { title: "Contract of Employment", effective_date: "2026-11-02", notes: null, values: { "Job title": "Driver", Amount: "9,500.00", "ID number": "1" } };
  const b = { title: "Contract of Employment", effective_date: "2026-12-01", notes: null, values: { "Job title": "Driver", Amount: "10,000.00", "ID number": "2" } };
  const out = compareContracts(a, b, { sensitive: false, pay: true }, ["ID number", "Amount", "Job title"]);
  assert.deepEqual(out.map((c) => [c.field, c.old, c.new]), [
    ["effective_date", "2026-11-02", "2026-12-01"],
    ["ID number", MASK, MASK],
    ["Amount", "9,500.00", "10,000.00"],
  ]);
});

test("status flow: Draft → Sent → Signed → Active; superseded only by a newer version", () => {
  assert.ok(canMoveContract("draft", "sent"));
  assert.ok(canMoveContract("draft", "signed"));
  assert.ok(canMoveContract("sent", "signed"));
  assert.ok(canMoveContract("signed", "active"));
  assert.ok(canMoveContract("sent", "cancelled"));
  assert.ok(!canMoveContract("draft", "active"), "must be signed first");
  assert.ok(!canMoveContract("active", "draft"));
  assert.ok(!canMoveContract("active", "superseded"), "not by hand");
  assert.ok(!canMoveContract("active", "cancelled"));
  assert.ok(!canMoveContract("cancelled", "sent"));
  assert.ok(!canMoveContract("superseded", "active"));
  assert.ok(!canMoveContract("draft", "nonsense"));
  assert.ok(contractEditableInPlace("draft"));
  for (const s of ["sent", "signed", "active", "superseded", "cancelled"]) assert.ok(!contractEditableInPlace(s), s);
});

const C = (id: number, status: string, version: number, supersedes: number | null, employee_id = 1): ContractLite => ({ id, employee_id, status, version, supersedes });

test("versions: family, latest, and what Edit does", () => {
  const all = [C(1, "superseded", 1, null), C(2, "active", 2, 1), C(3, "draft", 3, 2), C(4, "active", 1, null, 2), C(5, "cancelled", 1, null)];
  assert.deepEqual(contractFamily(all, 1).map((c) => c.id), [1, 2, 3]);
  assert.deepEqual(contractFamily(all, 3).map((c) => c.id), [1, 2, 3]);
  assert.equal(latestVersion(all, 1)?.id, 3);
  // Edit on the active v2 opens the draft v3 that already exists
  assert.deepEqual(planNewVersion(all, 2), { kind: "open", id: 3 });
  // Edit on another employee's active contract starts v2
  assert.deepEqual(planNewVersion(all, 4), { kind: "create", version: 2 });
  assert.equal(planNewVersion(all, 1).kind, "refuse");
  assert.equal(planNewVersion(all, 3).kind, "refuse", "a draft is edited in place");
  assert.equal(planNewVersion(all, 5).kind, "refuse");
  // a newer version already sent: refuse rather than fork
  const sent = [C(1, "active", 1, null), C(2, "sent", 2, 1)];
  const p = planNewVersion(sent, 1);
  assert.equal(p.kind, "refuse");
  assert.match((p as { reason: string }).reason, /v2/);
  // a cancelled newer draft doesn't block: the next number is still above it
  const cancelled = [C(1, "active", 1, null), C(2, "cancelled", 2, 1)];
  assert.deepEqual(planNewVersion(cancelled, 1), { kind: "create", version: 3 });
});

test("supersede: activating a version replaces the employee's active contract and older waiting versions", () => {
  const all = [C(1, "active", 1, null), C(2, "sent", 2, 1), C(3, "signed", 3, 2), C(9, "active", 1, null, 2), C(7, "draft", 1, null)];
  assert.deepEqual(supersedeOnActivate(all, 3), [1, 2]);
  // a separate new contract for the same employee still replaces the one in force
  assert.deepEqual(supersedeOnActivate(all, 7), [1]);
  // never touches another employee
  assert.ok(!supersedeOnActivate(all, 3).includes(9));
  assert.deepEqual(supersedeOnActivate(all, 99), []);
});

test("letters: filling in by hand carries nothing from a previous person", () => {
  const company = { place: "Fourways", defaultHours: "Mon–Fri 08:00–17:00", defaultWeeklyHours: "45 hours, excluding meal intervals" };
  const now = new Date(2026, 9, 7);
  const blank = letterValues(null, company, now);
  for (const k of ["Employee full name", "ID number", "Residential address", "Bank, account number, branch code", "Amount", "Job title", "Duty 1"]) assert.equal(blank[k], "", k);
  assert.equal(blank.Date, "7 October 2026");
  assert.equal(blank.Place, "Fourways");
  const full = letterValues({ fullName: "Thabo Mokoena", firstName: "Thabo", salary: 9500, startDate: "2026-11-02", duties: ["Deliver water"], idNumber: "9001015800087" }, company, now);
  assert.equal(full.Amount, "9,500.00");
  assert.equal(full["Start date"], "2 November 2026");
  assert.equal(full["Duty 1"], "Deliver water");
  assert.equal(full["Duty 2"], "");
  assert.equal(full["e.g. 40 hours per week, excluding meal intervals"], "45 hours per week, excluding meal intervals");
});

test("offer details from a vacancy: salary, branch, duties, template kind", () => {
  assert.deepEqual(parseSalary("R9 500 per month"), { amount: 9500, range: null });
  assert.deepEqual(parseSalary("R18,000 – R22,000 per month"), { amount: null, range: [18000, 22000] });
  assert.deepEqual(parseSalary("R15k pm, 45 hours"), { amount: 15000, range: null });
  assert.deepEqual(parseSalary("Market related"), { amount: null, range: null });
  assert.deepEqual(parseSalary(null), { amount: null, range: null });
  assert.equal(branchFromLocation("Fourways, Johannesburg"), "Fourways");
  assert.equal(branchFromLocation("Ferndale, Randburg"), "Ferndale/Bryanston");
  assert.equal(branchFromLocation("Fourways and Bryanston"), "Both stores");
  assert.equal(branchFromLocation("Midrand"), "Midrand");
  assert.equal(branchFromLocation(""), null);
  assert.deepEqual(dutiesFromText("- Deliver water\n• Collect empties\n\n3) Keep the log"), ["Deliver water", "Collect empties", "Keep the log"]);
  assert.equal(templateKind("contract-of-employment"), "contract");
  assert.equal(templateKind("letter-of-appointment", "Letter of Appointment"), "letter");
  assert.equal(templateKind("fixed-term", "Fixed-term Contract"), "contract");
  assert.ok(isCalendarDate("2026-11-02"));
  assert.ok(isCalendarDate("2028-02-29"));
  for (const bad of ["2026-02-30", "2026-13-01", "2-11-2026", "", "2026-11-02T00:00"]) assert.ok(!isCalendarDate(bad), bad);
});

test("contract values: masked for viewers, and values someone can't see never reach a document", () => {
  const values = { "Job title": "Driver", Amount: "9,500.00", "ID number": "9001015800087", "Residential address": "" };
  assert.deepEqual(maskValues(values, { sensitive: false, pay: true }), { "Job title": "Driver", Amount: "9,500.00", "ID number": MASK, "Residential address": "" });
  assert.deepEqual(maskValues(values, { sensitive: true, pay: false }).Amount, MASK);
  // a finance manager filling a letter: the ID number they typed (or forged) is dropped
  assert.deepEqual(allowedValues({ "ID number": "forged", Amount: "1", "Job title": "x" }, { sensitive: false, pay: true }), { Amount: "1", "Job title": "x" });
  assert.deepEqual(allowedValues({ Amount: "1", "Job title": "x" }, { sensitive: true, pay: false }), { "Job title": "x" });
});

test("a signed or active contract that disagrees with the employee file is pointed out", () => {
  const file = { "Job title": "Driver", Amount: "9,500.00", "Start date": "2 November 2026", "Branch / place of work": "Fourways" };
  const contract = { "Job title": "Senior Driver", Amount: "9500", "Start date": "2 november 2026", "Branch / place of work": "Fourways ", "ID number": "1" };
  // amounts compare by value, text ignores case and spacing; only the job title differs
  assert.deepEqual(contractFileDifferences(contract, file, { sensitive: true, pay: true }), ["Job title"]);
  assert.deepEqual(contractFileDifferences({ ...contract, Amount: "10,000.00" }, file, { sensitive: true, pay: true }), ["Job title", "Amount"]);
  // without pay access the salary is never compared (and so never hinted at)
  assert.deepEqual(contractFileDifferences({ ...contract, Amount: "10,000.00" }, file, { sensitive: true, pay: false }), ["Job title"]);
  // details not in the template are not checked
  assert.deepEqual(contractFileDifferences({ "Job title": "Driver" }, file, { sensitive: true, pay: true }), []);
});

// the owner, 21 Nov 2026: the approved One-Week Probation Agreements, defaults and dates
test("one-week probation: the review at the end of the start week, the payment with it, defaults from Settings, dates read back", async () => {
  const { letterValues, probationWeekReview, longDateToIso, isDatePlaceholder, DEFAULT_WORKING_HOURS, placeholderRestriction, daysInHours } = await import("../../shared/team.js");
  // the owner's own agreement: Tuesday 17 November → Saturday 21 November; a Saturday start → the next Saturday
  assert.equal(probationWeekReview("2026-11-17"), "2026-11-21");
  assert.equal(probationWeekReview("2026-11-16"), "2026-11-21");
  assert.equal(probationWeekReview("2026-11-21"), "2026-11-28");
  assert.equal(probationWeekReview("2026-11-22"), "2026-11-28");
  assert.equal(probationWeekReview("2026-12-28"), "2027-01-02", "across the year");
  assert.equal(probationWeekReview("17 November"), null);
  assert.equal(longDateToIso("17 November 2026"), "2026-11-17");
  assert.equal(longDateToIso("Tuesday, 17 November 2026"), "2026-11-17");
  assert.equal(longDateToIso("31 February 2026"), null, "an impossible date");
  assert.ok(isDatePlaceholder("Start date") && isDatePlaceholder("Review date") && isDatePlaceholder("Payment date") && isDatePlaceholder("Date"));
  assert.ok(!isDatePlaceholder("Updated by") && !isDatePlaceholder("Candidate"));
  // the usual hours: six days (annual leave follows them)
  assert.equal(DEFAULT_WORKING_HOURS, "Monday to Friday: 09:00–18:00; Saturday: 09:00–17:00");
  assert.equal(daysInHours(DEFAULT_WORKING_HOURS), 6);
  const company = { reportingManager: "Themba Nxumalo, HR Manager", defaultBranch: "Fourways", defaultHours: DEFAULT_WORKING_HOURS };
  const v = letterValues({ fullName: "Refilwe Sibiya", firstName: "Refilwe", startDate: "2026-11-17", salary: 6500, workingHours: "" } as never, company);
  assert.deepEqual(
    [v["Supervisor / Manager"], v["Manager name and title"], v["Branch / Work location"], v["Working days and hours"], v["Monthly salary"], v["Start date"], v["Review date"], v["Payment date"]],
    ["Themba Nxumalo, HR Manager", "Themba Nxumalo, HR Manager", "Fourways", DEFAULT_WORKING_HOURS, "6,500.00", "17 November 2026", "21 November 2026", "21 November 2026"],
  );
  // what the file says wins over the defaults
  const own = letterValues({ fullName: "A B", firstName: "A", manager: "Store Manager", branch: "Ferndale", workingHours: "Mon–Fri 08:00–17:00" } as never, company);
  assert.deepEqual([own["Supervisor / Manager"], own["Branch / Work location"], own["Working days and hours"], own["Review date"]], ["Store Manager", "Ferndale", "Mon–Fri 08:00–17:00", ""]);
  assert.equal(placeholderRestriction("Monthly salary"), "pay");
  assert.equal(placeholderRestriction("ID number"), "sensitive");
});

// the owner, 23 Nov 2026: "a day-to-day probation … they get paid for those days … the duration can be either 1 week or
// 2 weeks … when I'm selecting … a driver, a financial coordinator, a workshop, or inventory, the roles are already filled in"
test("day-to-day probation: one or two weeks, paid per day, each position's duties filled in, the owner's approved wording kept", async () => {
  const P = await import("../../shared/probation.js");
  const { letterValues, placeholderRestriction, DEFAULT_ASSESSMENT } = await import("../../shared/team.js");
  // one week ends the Saturday of the start week (the owner's own agreement); two weeks a week later
  assert.equal(P.probationReview("2026-11-17", 1), "2026-11-21");
  assert.equal(P.probationReview("2026-11-17", 2), "2026-11-28");
  assert.equal(P.probationReview("2026-12-28", 2), "2027-01-09", "across the year");
  assert.deepEqual([P.probationWeeksOf("two (2) weeks"), P.probationWeeksOf("one (1) week"), P.probationWeeksOf(""), P.probationWeeksOf("2 weeks")], [2, 1, 1, 2]);
  assert.deepEqual([P.probationPeriodText(1), P.probationPeriodText(2)], ["one (1) week", "two (2) weeks"]);
  // an unsuccessful probation is paid on the Saturday of the week the last day is worked (the owner, 23 Nov 2026)
  assert.deepEqual(
    ["2026-11-24", "2026-11-28", "2026-11-29", "2026-12-31", "24 Nov"].map(P.probationPayDay),
    ["2026-11-28", "2026-11-28", "2026-12-05", "2027-01-02", null],
  );
  // a day's pay as End probation early works it out: the month is 52/12 weeks, a week shared over the days worked
  assert.equal(P.dailyRate(6500, 6), 250);
  assert.equal(P.dailyRate(6500, 5), 300);
  assert.equal(P.dailyRate(null, 6), 0);
  // the duties as text and back: headings kept, empty lines and an empty heading dropped
  const groups = [{ heading: "Driving", items: ["delivering on schedule", " "] }, { heading: "Empty", items: [] }, { heading: "", items: ["counting stock"] }];
  assert.equal(P.dutiesText(groups), "## Driving\ndelivering on schedule\ncounting stock");
  assert.deepEqual(P.dutyGroups("one\n## Stock\n▪  counting\n## Nothing"), [{ heading: "", items: ["one"] }, { heading: "Stock", items: ["counting"] }]);
  assert.deepEqual([P.dutyLine("counting stock"), P.dutyLine("counting stock;"), P.dutyLine("Drive safely.")], ["counting stock;", "counting stock;", "Drive safely."]);
  // the defaults: one week, the daily rate from the salary, the position from the job title; the rate is pay
  const v = letterValues({ fullName: "Sello M", firstName: "Sello", jobTitle: "Driver", startDate: "2026-11-24", salary: 6500, workingHours: "" } as never, {});
  assert.deepEqual([v.Position, v["Probation period"], v["Review date"], v["Daily rate"], v["Assessment criteria"]], ["Driver", "one (1) week", "28 November 2026", "250.00", DEFAULT_ASSESSMENT]);
  assert.equal(letterValues({ fullName: "A", firstName: "A" } as never, {})["Daily rate"], "", "no salary, no rate");
  assert.equal(placeholderRestriction("Daily rate"), "pay");

  // the positions: the ones the owner named, each filled in; the approved wording exactly as in the approved agreements
  const { probationPositions, positionFor } = await import("../src/team/probationroles.js");
  const all = probationPositions();
  assert.deepEqual(all.slice(0, 5).map((p) => p.position), ["Driver & General Worker", "Driver", "Financial Coordinator", "Workshop Coordinator", "Water Treatment Technician"]);
  for (const p of all) assert.ok(p.duties.flatMap((g) => g.items).length >= 3, `${p.position} has its duties`);
  assert.deepEqual(
    ["Driver", "driver", "Driver and general worker", "Financial Coordinator", "Workshop", "Inventory", "Stock Controller", "Retail Sales Administrator", "Gardener", ""].map((t) => positionFor(t)?.key ?? null),
    ["driver", "driver", "driver-general-worker", "financial-coordinator", "workshop-coordinator", "inventory-coordinator", "stock-controller", "retail-sales-administrator", null, null],
  );
  assert.ok(!all.some((p) => p.duties.some((g) => g.items.some((x) => /^report to\b/i.test(x)))), "who they report to is its own detail, not a duty");
  const PizZip = (await import("pizzip")).default;
  const bullets = (file: string) =>
    [...new PizZip(fs.readFileSync(new URL(`../../content/templates/${file}`, import.meta.url))).file("word/document.xml")!.asText().matchAll(/<w:p[ >].*?<\/w:p>/gs)]
      .map((p) => [...p[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("").replace(/&amp;/g, "&"))
      .filter((t) => t.startsWith("▪  "))
      .map((t) => t.slice(3).toLowerCase());
  for (const [key, file] of [["retail-sales-administrator", "probation-week-agreement.docx"], ["driver-general-worker", "probation-week-driver-general-worker.docx"]] as const) {
    const own = all.find((p) => p.key === key)!;
    assert.equal(own.status, "approved");
    assert.deepEqual(own.duties.flatMap((g) => g.items).map((x) => x.toLowerCase()), bullets(file).filter((b) => b !== "store, bottle refilling and general assistance"), `${key}: the approved duties word for word`);
  }

  // the agreement: the position, the two weeks, the daily rate and every duty under its heading; no tag left behind
  const { renderTemplate, placeholdersOf } = await import("../src/team/letters.js");
  const tpl = fs.readFileSync(new URL("../../content/templates/probation-day-to-day.docx", import.meta.url));
  const ph = placeholdersOf(tpl);
  for (const k of ["Position", "Probation period", "Review date", "Daily rate", "Monthly salary", "Duties", "Assessment criteria", "Start date"]) assert.ok(ph.includes(k), k);
  assert.ok(!ph.includes("Payment date"), "paid by the rule (the Saturday of that week), not a date typed in");
  const fc = all.find((p) => p.key === "financial-coordinator")!;
  const out = renderTemplate(tpl, { ...v, Position: fc.position, "Probation period": "two (2) weeks", "Review date": "5 December 2026", Duties: P.dutiesText(fc.duties), "Assessment criteria": fc.assessment });
  const xml = new PizZip(out).file("word/document.xml")!.asText();
  const paras = [...xml.matchAll(/<w:p[ >].*?<\/w:p>/gs)].map((m) => [...m[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((r) => r[1]).join("")).filter((t) => t.trim());
  const plain = paras.join("\n");
  assert.ok(plain.includes("DAY-TO-DAY PAID PROBATIONARY EMPLOYMENT AGREEMENT"));
  assert.ok(plain.includes("Up to two (2) weeks, day to day") && plain.includes("for up to two (2) weeks, ending on 5 December 2026"));
  assert.ok(plain.includes("R 250.00 per day worked") && plain.includes("paid R 250.00 for each day worked during the probation"));
  // the pay block: the gross monthly salary row (as approved) and the day's pay under it
  const pay = paras.indexOf("HOURS AND PAY");
  assert.deepEqual(paras.slice(pay + 3, pay + 7), ["Gross monthly salary", "R 6,500.00 per month, before statutory deductions", "Daily rate", "R 250.00 per day worked, before statutory deductions"]);
  assert.ok(plain.includes("If the probation is not successful, the days worked are paid on the Saturday of the week in which the last day is worked"));
  assert.ok(plain.includes("If the appointment is confirmed, the days worked are paid at the end of the month with the gross monthly salary of R 6,500.00"));
  assert.ok(plain.includes("Assessment will consider the accuracy of records and reconciliations"));
  const at = paras.findIndex((t) => t.startsWith("4.  Duties"));
  assert.deepEqual(paras.slice(at + 1, at + 5), ["Bookkeeping and daily controls", `▪  ${fc.duties[0]!.items[0]}`, `▪  ${fc.duties[0]!.items[1]}`, `▪  ${fc.duties[0]!.items[2]}`]);
  assert.equal(paras.filter((t) => t.startsWith("▪  ")).length, fc.duties.flatMap((g) => g.items).length);
  assert.ok(!/\[[#/]|\[Duty/.test(plain), "no list tag left behind");
  // the clauses that keep it lawful stay: a fair hearing before it ends early, statutory rights not waived
  assert.ok(plain.includes("Puriflow will first explain its concerns and allow the employee to respond"));
  assert.ok(plain.includes("This agreement does not waive statutory rights"));
});
