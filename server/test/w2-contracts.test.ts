// Contracts v2 (master spec §2, §5, §6, §7, §9): contract types, the representative's signature in the Word file
// and the PDF made from it, the separate Permanent Employee Contract, and the database guard on sent contracts.
// The database part runs when TEST_DATABASE_URL points at a throwaway database.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import PizZip from "pizzip";
import { commencementClause, contractTitleFor, contractTypeLabel, contractTypeWording, letterValues, monthsInWords, probationEnd } from "../../shared/team.js";
import { SIGNATURE_MARK, docxToBlocks, fillSignature } from "../src/docs/wordtemplates.js";
import { renderTemplate } from "../src/team/letters.js";
import { renderSignaturePng } from "../src/docs/signatures.js";
import { renderPdf } from "../src/docs/pdf.js";
import { letterheadFrom } from "../src/docs/letterhead.js";
import { repoPath } from "../src/paths.js";

const xmlOf = (docx: Buffer, name = "word/document.xml") => new PizZip(docx).file(name)!.asText();
const textOf = (xml: string) => xml.replace(/<[^>]+>/g, "");

test("contract types: labels, probation end and the wording printed in documents", () => {
  assert.equal(probationEnd("2026-03-01", 3), "2026-05-31");
  assert.equal(probationEnd("2026-01-31", 1), "2026-02-28", "no 31 February: the month's last day");
  assert.equal(probationEnd("2026-03-01", 0), null);
  assert.equal(contractTypeLabel("part_time"), "Part-Time");
  assert.equal(contractTypeLabel("other", "Seasonal"), "Seasonal");
  assert.equal(contractTypeWording({ contract_type: "permanent" }), "Permanent — indefinite duration");
  assert.equal(contractTypeWording({ contract_type: "probationary", start_date: "2026-03-01", probation_months: 3 }), "Probationary — 3 months, from 1 March 2026 to 31 May 2026");
  assert.equal(contractTypeWording({ contract_type: "fixed_term", contract_end_date: "2027-02-28" }), "Fixed-term — until 28 February 2027");
  assert.equal(contractTypeWording({ contract_type: null }), "");
});

test("both contract templates carry the representative and initials placeholders; the permanent one keeps every clause", () => {
  const main = fs.readFileSync(repoPath("content/templates/contract-of-employment.docx"));
  const perm = fs.readFileSync(repoPath("content/templates/permanent-employee-contract.docx"));
  for (const t of [main, perm]) {
    const body = textOf(xmlOf(t));
    for (const p of ["[Representative name]", "[Representative designation]", "[Representative signature]"]) assert.ok(body.includes(p), p);
    assert.doesNotMatch(body, /Themba Nxumalo/, "no one's name is built into the template");
    for (const f of ["word/footer1.xml", "word/footer2.xml"]) assert.match(textOf(xmlOf(t, f)), /Initials:\s+\[Employer initials\]\s+\/\s+\[Employee initials\]/);
  }
  const mainText = textOf(xmlOf(main));
  const permText = textOf(xmlOf(perm));
  // the owner's updated contract (Oct 2026): title and clause 1.1 by contract type, probation from the employee's file
  assert.match(mainText, /^\[Contract title\]/);
  assert.match(mainText, /1\.1 {2}\[Commencement and duration\]/);
  assert.equal((mainText.match(/\[Probation months\]/g) ?? []).length, 2, "Part A and clause 2.1");
  assert.match(mainText, /extend probation once or offer a permanent employee contract/);
  for (const t of [mainText, permText]) {
    assert.match(t, /5\.1 {2}Ordinary working days and hours are stated in Part A\.(?! and shall)/);
    assert.match(t, /Salaries are reviewed quarterly\./);
    assert.match(t, /The Company does not offer overtime\..*Overtime worked without the manager’s prior written instruction shall not be paid\./);
    assert.match(t, /8\.5 {2}Before any deduction is made for loss or damage, the Employer shall give the Employee a fair opportunity to explain/);
    assert.match(t, /8\.6 {2}The Employee consents to the reasonable search/);
    assert.match(t, /18 working days for a six-day week/);
    assert.match(t, /recovered by lawful instalments over subsequent pay periods/);
    assert.doesNotMatch(t, /14\.4 |20\.5 |If any provision of this contract is found to be invalid/, "the clauses the owner removed");
    assert.doesNotMatch(t, /ID number: _/, "the employee signs without an ID number line");
  }
  assert.match(permText, /PERMANENT EMPLOYEE CONTRACT \(EXISTING EMPLOYEE\)/);
  assert.match(permText, /continuous service, and every right that depends on it, runs from \[Start date\]/);
  // no clause was removed: every numbered clause heading of the original is still there
  const clauses = (t: string) => [...t.matchAll(/(\d{1,2}\.\d{1,2}) {2}/g)].map((m) => m[1]);
  assert.deepEqual(clauses(permText), clauses(mainText));
});

test("the Letter of Employment: the owner's wording, the signer and probation filled in, nobody's name built in", () => {
  const body = textOf(xmlOf(fs.readFileSync(repoPath("content/templates/letter-of-employment.docx"))));
  for (const p of ["[Representative name]", "[Representative designation]", "[Probation months]"]) assert.ok(body.includes(p), p);
  assert.doesNotMatch(body, /Themba|— clause|010 000 0000 or at/);
  assert.match(body, /appropriate means of dispute resolution/);
  assert.match(body, /careers@puriflow\.co\.za/);
  assert.match(body, /\[Annual leave\] per year, plus BCEA sick and family responsibility leave/, "the days follow the working week");
  assert.equal(monthsInWords(3), "3 (three) months");
  assert.equal(monthsInWords(1), "1 (one) month");
  assert.equal(monthsInWords(0), "");
});

test("the contract's title and clause 1.1 follow the contract type", () => {
  assert.equal(contractTitleFor("permanent"), "Contract of Employment");
  assert.equal(contractTitleFor("probationary"), "Probationary Contract of Employment");
  assert.equal(contractTitleFor(null), "Contract of Employment");
  assert.match(commencementClause({ contractType: "permanent" }), /Employment is permanent and continues indefinitely/);
  const prob = commencementClause({ contractType: "probationary", probationMonths: 3 });
  assert.match(prob, /for a probationary period of 3 \(three\) months\. If the Employee completes probation successfully, the Employer may confirm the appointment or offer a Permanent Employee Contract/);
  assert.doesNotMatch(prob, /permanent and continues indefinitely/);
  assert.match(commencementClause({ contractType: "fixed_term", contractEndDate: "2027-02-28" }), /for a fixed term ending on 28 February 2027, unless terminated earlier/);
  const v = letterValues({ fullName: "A B", firstName: "A", contractType: "probationary", probationMonths: 3 }, {});
  assert.equal(v["Contract title"], "PROBATIONARY CONTRACT OF EMPLOYMENT");
  assert.equal(v["Probation months"], "3 (three) months");
  assert.equal(letterValues(null, {})["Commencement and duration"], "", "nothing carried over when filling in by hand");
});

test("the signature goes into the Word file only as a picture or a line; the PDF matches it", async () => {
  const tpl = fs.readFileSync(repoPath("content/templates/contract-of-employment.docx"));
  const values = {
    "Employee full name": "Thabo Mokoena",
    "Representative name": "Gugulethu Michellin",
    "Representative designation": "Operations Director",
    "Representative signature": SIGNATURE_MARK,
    "Employer initials": "GM",
    "Employee initials": "TM",
  };
  const filled = renderTemplate(tpl, values);
  const png = renderSignaturePng("Gugulethu Michellin", "formal");

  const unsigned = fillSignature(filled, null);
  assert.ok(!xmlOf(unsigned).includes(SIGNATURE_MARK));
  assert.ok(!xmlOf(unsigned).includes("<w:drawing>"), "no picture when the representative didn't sign");
  assert.match(textOf(xmlOf(unsigned, "word/footer1.xml")), /Initials:\s+GM\s+\/\s+TM/);

  const signed = fillSignature(filled, png);
  const xml = xmlOf(signed);
  assert.ok(!xml.includes(SIGNATURE_MARK));
  assert.equal((xml.match(/<w:drawing>/g) ?? []).length, 2, "the signing page and Annexure A");
  const zip = new PizZip(signed);
  assert.ok(zip.file("word/media/puriflow-signature.png"));
  assert.match(zip.file("word/_rels/document.xml.rels")!.asText(), /rIdPuriflowSignature/);
  assert.match(zip.file("[Content_Types].xml")!.asText(), /Extension="png"/i);

  const blocks = docxToBlocks(signed, { signature: png });
  const sig = blocks.filter((b) => b.type === "signatures") as Extract<(typeof blocks)[number], { type: "signatures" }>[];
  assert.equal(sig.length, 2, "the signing page and Annexure A");
  const signers = sig[0]!.signers;
  assert.equal(signers[0]!.name, "Gugulethu Michellin");
  assert.equal(signers[0]!.designation, "Operations Director");
  assert.ok(signers[0]!.image, "employer signed");
  assert.equal(signers[1]!.image, null, "the employee signs by hand");
  assert.deepEqual(signers.slice(2).map((x) => x.role), ["Witness", "Witness"]);
  assert.deepEqual(sig[1]!.signers.map((x) => [x.role, !!x.image]), [["EMPLOYER", true], ["EMPLOYEE", false]]);
  const unsignedBlocks = docxToBlocks(unsigned, { signature: null });
  assert.ok((unsignedBlocks.filter((b) => b.type === "signatures") as typeof sig).every((b) => b.signers.every((x) => !x.image)));
  assert.ok(blocks.filter((b) => b.type === "heading").length > 15);

  const pdf = await renderPdf({
    letterhead: letterheadFrom({}),
    title: "Contract of Employment",
    blocks,
    footer: { label: "Contract of Employment", initials: { employer: "GM", employee: "TM" } },
  });
  assert.ok(pdf.length > 20_000);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
});

const DB = process.env.TEST_DATABASE_URL;
test("a sent contract can't be changed or removed in the database; a signed copy is replaced only deliberately", { skip: !DB && "set TEST_DATABASE_URL to a throwaway database to run" }, async (t) => {
  const { config } = await import("../src/config.js");
  config.databaseUrl = DB!;
  const { connect, db, one, q } = await import("../src/db.js");
  await connect();
  t.after(() => db().end());
  const tag = Date.now().toString(36);
  const emp = (await one<{ id: number }>("insert into employees (employee_no, first_name, last_name, employment_type) values ($1, 'Guard', 'Test', 'Fixed-term until 2027') returning id", [`G-${tag}`]))!.id;
  const doc = async (name: string) => (await one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee', $1, 'contract', $2, 'application/pdf', 1, $3) returning id", [emp, name, Buffer.from("x")]))!.id;
  const c = (await one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version, values_enc) values ($1, 'Contract', 'draft', 1, 'v1') returning id", [emp]))!.id;

  // a draft changes freely and can be deleted
  await q("update employment_contracts set values_enc = 'v2' where id = $1", [c]);
  const d1 = await doc("sent.docx");
  await q("update employment_contracts set status = 'sent', document_id = $2, document_frozen = true where id = $1", [c, d1]);

  await assert.rejects(q("update employment_contracts set values_enc = 'changed' where id = $1", [c]), /can't be changed/);
  await assert.rejects(q("update employment_contracts set status = 'draft' where id = $1", [c]), /can't go back to draft/);
  await assert.rejects(q("update employment_contracts set document_id = null where id = $1", [c]), /document that was sent/);
  await assert.rejects(q("delete from documents where id = $1", [d1]), /document that was sent/, "the filed document can't be deleted either");
  await assert.rejects(q("delete from employment_contracts where id = $1", [c]), /never deleted/);

  const s1 = await doc("signed-1.pdf");
  await q("update employment_contracts set status = 'signed', signed_document_id = $2 where id = $1", [c, s1]);
  const s2 = await doc("signed-2.pdf");
  await assert.rejects(q("update employment_contracts set signed_document_id = $2 where id = $1", [c, s2]), /signed copy can't be changed/);
  await assert.rejects(q("delete from documents where id = $1", [s1]), /signed copy can't be changed/);
  // the app's deliberate replacement (Director or Senior Manager, with a reason) sets the flag for its transaction
  const { tx } = await import("../src/db.js");
  await tx(async (cl) => {
    await cl.query("select set_config('puriflow.replace_signed_copy', 'on', true)");
    await cl.query("update employment_contracts set signed_document_id = $2 where id = $1", [c, s2]);
  });
  assert.equal((await one<{ s: number }>("select signed_document_id as s from employment_contracts where id = $1", [c]))!.s, s2);
  // the flag doesn't outlive that transaction
  await assert.rejects(q("update employment_contracts set signed_document_id = $2 where id = $1", [c, s1]), /signed copy can't be changed/);
  // status still moves on as the flow allows
  await q("update employment_contracts set status = 'active', effective_date = '2026-11-01' where id = $1", [c]);

  // once replaced, the older version's files may be deleted from the personnel file, only by the app's delete
  // (the owner, 10 Nov 2026: "Allow deleting any old version"); the version's record stays
  await q("update employment_contracts set status = 'superseded' where id = $1", [c]);
  await assert.rejects(q("delete from documents where id = $1", [d1]), /document that was sent/, "not without the app's delete");
  const { deleteDocument } = await import("../src/documents.js");
  await assert.rejects(
    tx(async (cl) => {
      await cl.query("select set_config('puriflow.delete_old_file', 'on', true)");
      await cl.query("update employment_contracts set title = 'Changed', document_id = null where id = $1", [c]);
    }),
    /can't be changed/,
    "the flag lets only the file link go",
  );
  await deleteDocument(d1);
  await deleteDocument(s2);
  const left = (await one<{ status: string; document_id: number | null; signed_document_id: number | null; values_enc: string }>("select status, document_id, signed_document_id, values_enc from employment_contracts where id = $1", [c]))!;
  assert.deepEqual(left, { status: "superseded", document_id: null, signed_document_id: null, values_enc: "v2" });
  // a current contract's file still can't go, even with the flag
  const c2 = (await one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version, values_enc) values ($1, 'Contract', 'draft', 2, 'v3') returning id", [emp]))!.id;
  const d2 = await doc("v2.docx");
  await q("update employment_contracts set status = 'sent', document_id = $2, document_frozen = true where id = $1", [c2, d2]);
  await assert.rejects(deleteDocument(d2), /document that was sent/);
});
