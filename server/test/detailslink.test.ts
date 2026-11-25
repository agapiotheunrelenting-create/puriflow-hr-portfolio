// The employee details link (the owner, 22 Nov 2026): their details (the accountants' Employee Particulars
// questions), their documents and their signature, sent at once; the accountants' form filled in from the answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { DETAIL_QUESTIONS, cleanAnswers, detailsProblems, EFORM, emergencyContactOf, fromSaId, type DetailAnswers } from "../../shared/employeedetails.js";
import { fillEmployeeParticulars } from "../src/team/payrollform.js";
import { pdfText } from "../src/ai/documents.js";

const ANSWERS: DetailAnswers = {
  surname: "Mokoena",
  fullNames: "Thabo James",
  dateOfBirth: "1980-01-01",
  country: "South Africa",
  idNumber: "8001015009087",
  taxNumber: "0123456789",
  marital: "Married",
  gender: "Male",
  race: "African",
  disability: "None",
  cell: "072 555 0101",
  email: "thabo@example.com",
  physical: "12 Main Road, Fourways, 2191",
  kin1Name: "Lerato Mokoena",
  kin1Relation: "Spouse or partner",
  kin1Cell: "082 111 2222",
  bankName: "Capitec",
  accountType: "Savings",
  branchCode: "470010",
  accountNumber: "1234567890",
};

test("the questions: every required one, an SA ID number or a passport number, and the ID matching the date of birth", () => {
  assert.deepEqual(detailsProblems(ANSWERS), []);
  const empty = detailsProblems({});
  for (const k of ["surname", "fullNames", "dateOfBirth", "country", "marital", "gender", "race", "disability", "cell", "physical", "kin1Name", "kin1Relation", "kin1Cell", "bankName", "accountType", "branchCode", "accountNumber"])
    assert.ok(empty.some((p) => p.key === k), k);
  assert.ok(empty.some((p) => /ID number or passport/.test(p.problem)));
  // a passport number instead of an ID number, with the work permit it needs
  const foreign = { ...ANSWERS, idNumber: "", passport: "A1234567", workPermit: "WP 1234567" };
  assert.deepEqual(detailsProblems(cleanAnswers(foreign)), []);
  assert.match(detailsProblems(cleanAnswers({ ...foreign, workPermit: "" }))[0]!.problem, /Work permit number: required with a passport/);
  assert.match(detailsProblems({ ...ANSWERS, idNumber: "8001015009088" })[0]!.problem, /last digit/);
  assert.match(detailsProblems({ ...ANSWERS, dateOfBirth: "1981-01-01" })[0]!.problem, /doesn't match the ID/);
  assert.match(detailsProblems({ ...ANSWERS, accountType: "Gold" })[0]!.problem, /choose one/);
  assert.match(detailsProblems({ ...ANSWERS, accountNumber: "12AB" })[0]!.problem, /numbers only/);
  assert.equal(cleanAnswers({ branchCode: "470 010", nope: "x", surname: "  Mokoena " }).branchCode, "470010");
  assert.deepEqual(Object.keys(cleanAnswers({ nope: "x" })), [], "nothing outside the questions");
});

test("the accountants' form: every answer in its box, one character per box, the ticks, the office part, and the signed declaration", async () => {
  const sig = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const pdf = await fillEmployeeParticulars(ANSWERS, { employer: "Demo Water Company (Pty) Ltd t/a Puriflow", startDate: "2026-11-17", occupation: "Driver", jobDescription: "Deliveries" }, { signature: sig, signedAt: new Date("2026-11-22T10:00:00Z"), consent: true });
  const doc = await PDFDocument.load(pdf);
  assert.equal(doc.getPageCount(), 2, "the form and the declaration");
  assert.equal(doc.getForm().getFields().length, 0, "printed flat");
  const text = (await pdfText(pdf)).text.replace(/\s+/g, " ");
  for (const v of ["Mokoena", "Thabo James", "South Africa", "072 555 0101", "12 Main Road, Fourways, 2191", "Lerato Mokoena", "082 111 2222", "Capitec", "Demo Water Company", "17/11/2026", "Driver", "8001015009087"]) assert.ok(text.includes(v), v);
  assert.match(text, /EMPLOYEE PARTICULARS: DECLARATION/);
  assert.match(text, /Consent given: yes/);
  assert.match(text, /22 November 2026/);
  // box by box, before it's printed flat
  const form = (await PDFDocument.load(await fillEmployeeParticulars(ANSWERS, { employer: "Puriflow", startDate: null, occupation: null, jobDescription: null }, { signature: null, signedAt: new Date(), consent: true }, { flatten: false }))).getForm();
  const row = (names: readonly string[]) => names.map((n) => form.getTextField(n).getText() ?? "").join("");
  assert.equal(row(EFORM.boxes.idNumber), "8001015009087");
  assert.equal(row(EFORM.boxes.branchCode), "470010", "left to right");
  assert.equal(row(EFORM.boxes.accountNumber), "1234567890");
  assert.equal(row(EFORM.boxes.taxNumber), "0123456789");
  assert.equal(row([...EFORM.dateOfBirth.day, ...EFORM.dateOfBirth.month, ...EFORM.dateOfBirth.year]), "01011980");
  assert.equal(form.getTextField(EFORM.text.surname).getText(), "Mokoena");
  for (const name of [EFORM.ticks.marital.Married, EFORM.ticks.gender.Male, EFORM.ticks.race.African, EFORM.ticks.disability.None, EFORM.ticks.accountType.Savings]) assert.ok(form.getCheckBox(name).isChecked(), name);
  for (const name of [EFORM.ticks.marital.Single, EFORM.ticks.gender.Female, EFORM.ticks.accountType.Cheque]) assert.ok(!form.getCheckBox(name).isChecked(), name);
});

// the owner, 22 Nov 2026: "Where is the data verification? Someone can literally say they're 1 year old … Why aren't the
// dates reading properly, producing error messages, full names on ID, surname, passport?"
test("verification: the owner's example refused field by field; a real person's details pass", () => {
  const today = new Date("2026-11-22T15:00:00Z");
  const said = (a: Record<string, string>) => Object.fromEntries(detailsProblems(cleanAnswers(a), today).map((p) => [p.key, p.problem]));
  const bad = said({ ...ANSWERS, surname: "Te", fullNames: "Sj", dateOfBirth: "2026-11-22", country: "Jdkd", idNumber: "5659", workPermit: "Dmdk" });
  assert.match(bad.dateOfBirth!, /15 or older/);
  assert.match(bad.fullNames!, /check the spelling/);
  assert.match(bad.country!, /choose it from the list/);
  assert.match(bad.idNumber!, /13 digits/);
  assert.match(bad.workPermit!, /as on your permit/);
  // ages: 15 is the youngest (BCEA s43), and a year of birth that's a slip is caught
  assert.equal(said({ ...ANSWERS, idNumber: "", passport: "A1234567", workPermit: "WP1234567", dateOfBirth: "2011-11-22" }).dateOfBirth, undefined);
  assert.match(said({ ...ANSWERS, idNumber: "", passport: "A1234567", workPermit: "WP1234567", dateOfBirth: "2011-11-23" }).dateOfBirth!, /15 or older/);
  assert.match(said({ ...ANSWERS, idNumber: "", passport: "A1234567", workPermit: "WP1234567", dateOfBirth: "1926-01-01" }).dateOfBirth!, /check the year/);
  assert.match(said({ ...ANSWERS, dateOfBirth: "2027-01-01" }).dateOfBirth!, /future/);
  assert.match(said({ ...ANSWERS, dateOfBirth: "1980-02-30" }).dateOfBirth!, /choose the day, month and year/);
  // names: letters only; next of kin with a surname
  assert.match(said({ ...ANSWERS, surname: "M0koena" }).surname!, /letters only/);
  assert.equal(said({ ...ANSWERS, surname: "Ng" }).surname, undefined, "a real surname without a vowel");
  assert.equal(said({ ...ANSWERS, fullNames: "Zoë-Marié O'Neil" }).fullNames, undefined);
  assert.match(said({ ...ANSWERS, kin1Name: "Lerato" }).kin1Name!, /name and surname/);
  assert.match(said({ ...ANSWERS, fullNames: "Mokoena" }).fullNames!, /first names/);
  // numbers in their real formats
  assert.match(said({ ...ANSWERS, cell: "011 555 0101" }).cell!, /a cell number/);
  assert.equal(said({ ...ANSWERS, cell: "+263 77 123 4567" }).cell, undefined, "another country's cell");
  assert.match(said({ ...ANSWERS, kin1Cell: "0725550101" }).kin1Cell!, /their number, not yours/);
  assert.match(said({ ...ANSWERS, taxNumber: "5123456789" }).taxNumber!, /10 digits/);
  assert.match(said({ ...ANSWERS, branchCode: "47001" }).branchCode!, /6 digits/);
  assert.match(said({ ...ANSWERS, accountNumber: "12345" }).accountNumber!, /7 to 13/);
  assert.match(said({ ...ANSWERS, physical: "Joburg" }).physical!, /street or stand number/);
  assert.match(said({ ...ANSWERS, email: "thabo@example" }).email!, /check the address/);
  // the ID: one from someone under 15 is refused; a valid one says the date of birth, gender and country
  assert.match(said({ ...ANSWERS, idNumber: "1201015009080", dateOfBirth: "2012-01-01" }).idNumber!, /isn.t possible here/, "a real ID of a 14-year-old");
  assert.deepEqual(fromSaId("8001015009087"), { dateOfBirth: "1980-01-01", gender: "Male", country: "South Africa" });
  // tidied the same way every time
  const clean = cleanAnswers({ ...ANSWERS, country: "rsa", cell: "0725550101", passport: "a 123 4567" });
  assert.deepEqual([clean.country, clean.cell, clean.passport], ["South Africa", "072 555 0101", "A1234567"]);
  assert.deepEqual(said({ ...ANSWERS, country: "rsa" }), {});
});

// the owner, 24 Nov 2026: the emergency contact on the link, kept on the file with who they are
test("the next of kin is the emergency contact: their relationship asked, and kept on the file with their name and cell", () => {
  const Q = DETAIL_QUESTIONS;
  const kin = Q.filter((q) => q.section === "Emergency contact (next of kin)").map((q) => q.key);
  assert.deepEqual(kin.slice(0, 3), ["kin1Name", "kin1Relation", "kin1Cell"]);
  assert.match(detailsProblems({ ...ANSWERS, kin1Relation: "" }).map((p) => p.problem).join(" "), /relationship to you: required/);
  assert.match(detailsProblems({ ...ANSWERS, kin1Relation: "Neighbour" }).map((p) => p.problem).join(" "), /relationship to you: choose one/);
  assert.equal(emergencyContactOf(ANSWERS), "Lerato Mokoena (Spouse or partner) 082 111 2222");
});
