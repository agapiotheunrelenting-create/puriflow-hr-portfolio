// What the AI reads from an employee's ID, bank letter or tax document, and how it reaches the file (the owner, 10 Nov
// 2026: "most of the info is provided but the details page does not update"; asked, they chose "AI reads it, I
// confirm"). No database or AI needed: the reading's schema and prompt, what is kept from it, how it is sealed and who
// sees it, and the rows HR confirms before anything is added.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rowsFor, bankLine } from "../../shared/onfile.js";
import { BankDocSchema, DocSchema, IdDocSchema, PayrollDocSchema, TaxDocSchema, cleanDocExtract, fromWireDoc, readDocument, type StructuredFn } from "../src/ai/documents.js";
import { sealedReading, visibleExtract } from "../src/documents.js";

const blank = { id_number: null, date_of_birth: null, bank: null, tax_number: null, last_name: "Masilela" };
const wire = (extra: Record<string, unknown>) =>
  ({
    documentType: "other", fullName: "", firstName: "", lastName: "", email: "", phone: "", address: "", currentEmployer: "", currentTitle: "",
    yearsExperience: null, highestQualification: "", qualifications: [], employmentHistory: [], skills: [], driversLicence: "", summary: "A letter.", issues: [], ...extra,
  }) as never;

test("the reading asks for bank details on a bank letter and the tax number on a tax document", async () => {
  const seen: { schema: unknown; system: string }[] = [];
  const call = (async (_f: string, schema: unknown, system: string) => {
    seen.push({ schema, system });
    return wire({ bankName: "FNB", accountHolder: "MC Masilela", accountNumber: "62123456789", accountType: "Cheque", branchCode: "250655", taxNumber: "0123456789" });
  }) as unknown as StructuredFn;
  const text = Buffer.from("Bank confirmation");
  const bank = await readDocument(text, "text/plain", "Bank confirmation", { category: "bank", call });
  const tax = await readDocument(text, "text/plain", "Tax", { category: "tax", call });
  const other = await readDocument(text, "text/plain", "Letter", { category: "letter", call });
  const id = await readDocument(text, "text/plain", "ID", { category: "id", call });
  assert.deepEqual(seen.map((s) => s.schema), [BankDocSchema, TaxDocSchema, DocSchema, IdDocSchema]);
  assert.match(seen[0].system, /bank confirmation letter: read the bank, account holder, account number, account type and branch code/);
  assert.match(seen[1].system, /SARS income tax reference number/);
  // each document keeps only what it is for
  assert.deepEqual(bank.bank, { bankName: "FNB", accountHolder: "MC Masilela", accountNumber: "62123456789", accountType: "Cheque", branchCode: "250655" });
  assert.equal(bank.taxNumber, null);
  assert.equal(tax.taxNumber, "0123456789");
  assert.equal(tax.bank, null);
  assert.equal(other.bank, null);
  assert.equal(other.taxNumber, null);
  assert.equal(id.bank, null);
});

test("nothing found stays null, and the scrubbing doesn't touch the account number", () => {
  assert.equal(fromWireDoc(wire({ bankName: " ", accountNumber: "" })).bank, null);
  const x = cleanDocExtract(fromWireDoc(wire({ bankName: "Capitec", accountNumber: "1234567890123", summary: "ID number 9001015009087 on the letter" })), "bank");
  assert.equal(x.bank?.accountNumber, "1234567890123", "a 13-digit account number isn't mistaken for an ID number");
  assert.doesNotMatch(x.summary, /9001015009087/, "the rest is still scrubbed");
});

test("bank details and a tax number are sealed when stored, and shown only with protected details unlocked", () => {
  const found = { kind: "document", summary: "Letter", bank: { bankName: "FNB", accountHolder: "MC Masilela", accountNumber: "62123456789", accountType: null, branchCode: "250655" }, taxNumber: null };
  const stored = sealedReading(found, "bank");
  assert.equal(stored.bank, null);
  assert.ok(typeof stored.sealedFinance === "string" && !String(stored.sealedFinance).includes("62123456789"), "encrypted at rest");
  assert.deepEqual(visibleExtract(stored, "bank", true)!.bank, found.bank);
  assert.equal(visibleExtract(stored, "bank", false)!.bank, null, "locked: not shown");
  assert.equal(visibleExtract(stored, "letter", true)!.bank, null, "only a bank letter's reading shows bank details");
  const tax = sealedReading({ kind: "document", summary: "IRP5", taxNumber: "0123456789" }, "tax");
  assert.equal(visibleExtract(tax, "tax", true)!.taxNumber, "0123456789");
  assert.equal(visibleExtract(tax, "tax", false)!.taxNumber, null);
});

test("what can be added: empty fields ticked, differences shown, doubtful readings flagged", () => {
  // an ID document: a valid number and its date of birth
  const id = rowsFor("id", { idNumber: "8001015009087", dateOfBirth: "1980-01-01" }, blank);
  assert.deepEqual(id.map((r) => [r.key, r.found, r.onFile, r.warn]), [
    ["idNumber", "8001015009087", "", undefined],
    ["dateOfBirth", "1980-01-01", "", undefined],
  ]);
  // a misread digit, and a date of birth that doesn't match the number
  const bad = rowsFor("id", { idNumber: "8001015009088", dateOfBirth: "1980-01-01" }, blank);
  assert.match(bad[0].warn!, /last digit/);
  const off = rowsFor("id", { idNumber: "8001015009087", dateOfBirth: "1981-01-01" }, blank);
  assert.equal(off[1].warn, "The ID number gives 1980-01-01.");
  // a bank letter: one line as the Details page asks for it; an account in another name is flagged
  const b = { bankName: "FNB", accountHolder: "MC Masilela", accountNumber: "62123456789", accountType: "Cheque", branchCode: "250655" };
  assert.equal(bankLine(b), "FNB, 62123456789, 250655");
  assert.deepEqual(rowsFor("bank", { bank: b }, { ...blank, bank: "Capitec, 111, 470010" }).map((r) => [r.found, r.onFile, r.warn]), [["FNB, 62123456789, 250655", "Capitec, 111, 470010", undefined]]);
  assert.equal(rowsFor("bank", { bank: { ...b, accountHolder: "T Mokoena" } }, blank)[0].warn, "The account is in the name of T Mokoena.");
  assert.deepEqual(rowsFor("bank", { bank: { ...b, accountNumber: null } }, blank), [], "no account number: nothing to add");
  // a tax document
  assert.equal(rowsFor("tax", { taxNumber: "0123456789" }, blank)[0].warn, undefined);
  assert.equal(rowsFor("tax", { taxNumber: "01234" }, blank)[0].warn, "A SARS tax number has 10 digits.");
  // the wrong kind of document adds nothing
  assert.deepEqual(rowsFor("letter", { idNumber: "8001015009087", taxNumber: "0123456789" }, blank), []);
});

// the owner, 11 Nov 2026: the accountants' payroll form, filled in by the employee, read back for HR to add to the file
test("the payroll form: its ID, tax, bank, contact and next of kin are read and offered for the file; race and the like are not", async () => {
  const seen: { schema: unknown; system: string }[] = [];
  const call = (async (_f: string, schema: unknown, system: string) => {
    seen.push({ schema, system });
    return wire({
      fullName: "Mamokgethi Joy Masilela",
      phone: "072 123 4567",
      email: "joy@example.com",
      address: "12 Main Road, Ferndale, 2194",
      idNumber: "9202204720083",
      dateOfBirth: "1992-02-20",
      taxNumber: "0123456789",
      bankName: "Capitec",
      accountHolder: "MC Masilela",
      accountNumber: "1234567890",
      accountType: "Savings",
      branchCode: "470010",
      nextOfKinName: "Thabo Masilela",
      nextOfKinCell: "082 555 0101",
      summary: "Employee particulars for payroll.",
    });
  }) as unknown as StructuredFn;
  const x = await readDocument(Buffer.from("Employee particulars"), "text/plain", "Payroll form", { category: "payroll", call });
  assert.equal(seen[0]!.schema, PayrollDocSchema);
  assert.match(seen[0]!.system, /employee particulars form for payroll/);
  assert.match(seen[0]!.system, /do not describe race, gender, religion, marital status, health/, "the employment-equity answers stay in the document");
  assert.ok(!("race" in PayrollDocSchema.shape) && !("gender" in PayrollDocSchema.shape) && !("maritalStatus" in PayrollDocSchema.shape));
  assert.deepEqual([x.idNumber, x.dateOfBirth, x.taxNumber, x.bank?.accountNumber, x.nextOfKin], ["9202204720083", "1992-02-20", "0123456789", "1234567890", { name: "Thabo Masilela", cell: "082 555 0101" }]);
  // the same reading from any other kind of document keeps none of the protected details
  const other = cleanDocExtract(x, "letter");
  assert.deepEqual([other.idNumber, other.taxNumber, other.bank, other.nextOfKin], [null, null, null, null]);
  // stored sealed; shown only unlocked
  const stored = sealedReading({ kind: "document", ...x }, "payroll");
  assert.equal(stored.idNumber, null);
  assert.equal(stored.nextOfKin, null);
  assert.ok(!JSON.stringify(stored).includes("9202204720083") && !JSON.stringify(stored).includes("1234567890") && !JSON.stringify(stored).includes("Thabo"), "encrypted at rest");
  const shown = visibleExtract(stored, "payroll", true)!;
  assert.deepEqual([shown.idNumber, shown.taxNumber, (shown.bank as { accountNumber: string }).accountNumber, shown.nextOfKin], ["9202204720083", "0123456789", "1234567890", { name: "Thabo Masilela", cell: "082 555 0101" }]);
  const locked = visibleExtract(stored, "payroll", false)!;
  assert.deepEqual([locked.idNumber, locked.taxNumber, locked.bank, locked.nextOfKin, locked.address], [null, null, null, null, null]);
  // the rows HR confirms: everything the file keeps, the email checked
  const rows = rowsFor("payroll", { ...x, address: x.address, phone: x.phone, email: x.email }, { ...blank, phone: "0721234567" });
  assert.deepEqual(
    rows.map((r) => [r.key, r.found, r.onFile]),
    [
      ["idNumber", "9202204720083", ""],
      ["dateOfBirth", "1992-02-20", ""],
      ["bank", "Capitec, 1234567890, 470010", ""],
      ["taxNumber", "0123456789", ""],
      ["address", "12 Main Road, Ferndale, 2194", ""],
      ["phone", "072 123 4567", "0721234567"],
      ["email", "joy@example.com", ""],
      ["emergencyContact", "Thabo Masilela 082 555 0101", ""],
    ],
  );
  assert.equal(rowsFor("payroll", { email: "joy at example" }, blank)[0]!.warn, "That doesn't look like an email address.");
  // contact details are only offered from the payroll form
  assert.deepEqual(rowsFor("bank", { phone: "0721234567", address: "12 Main Road" }, blank), []);
});

test("a contract's details for the file: only empty fields filled, differences kept apart, access respected", async () => {
  const { contractToFile, fileFieldLabels, MASK } = await import("../../shared/team.js");
  const values = {
    "ID number": "8001015009087",
    "Residential address": MASK,
    "Cell number": "082 999 0000",
    "Job title": "Water Treatment Technician",
    Amount: "R5,000.00",
    "e.g. 40 hours per week, excluding meal intervals": "50 hours per week, excluding meals",
    "e.g. Mon–Fri 08:00–17:00, Sat 08:00–13:00": "  ",
    "Duty 1": "Service the filters",
    "Duty 2": "Log every service",
  };
  const file = { id_number: null, address: null, phone: "082 111 0000", job_title: "water treatment technician", salary: null, weekly_hours: "", working_hours: null, duties: [] };
  const all = contractToFile(values, file, { sensitive: true, pay: true });
  assert.deepEqual(all.fill, { id_number: "8001015009087", weekly_hours: "50 hours, excluding meals", duties: ["Service the filters", "Log every service"] });
  // pay is never put on the file by saving a contract (it can be an advert's figure): only when HR chooses
  assert.deepEqual(all.differ, { phone: "082 999 0000", salary: 5000 }, "the same job title in other letters is no difference; a masked address is never taken");
  assert.deepEqual(fileFieldLabels(all.fill), ["ID / passport number", "Ordinary hours per week", "Key duties"]);
  const noAccess = contractToFile(values, file, { sensitive: false, pay: false });
  assert.ok(!("id_number" in noAccess.fill) && !("salary" in noAccess.fill), "protected details and pay need access");
});
