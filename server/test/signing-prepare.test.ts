// Preparing documents for signing (the owner, 10 Nov 2026: "some section i want candidates to choose and sign … as well
// as for me to select what i want to fill in e.g. date, witness … before i send final contract either single or in
// bulk"). The boxes as Puriflow Forms receives them, what is remembered for the next document of the kind, and HR's
// answers drawn into the PDF so they can't be changed. No database needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import PDFDocument from "pdfkit";
import { PDFDocument as LibDoc } from "pdf-lib";
import { answers, autoValue, defaultLabel, formsCustomDefs, mustFill, withMyDetails, rememberedAnswer, sameAnswerBoxes, signAllBoxes, signAllCount, slotOf, layoutKey, longDate, rememberable, restoreLayout, stampText, unfilled, type Box } from "../../shared/signing.js";
import { stampPdf } from "../../web/src/signing/stamp.js";
import { pdfText } from "../src/ai/documents.js";

const box = (o: Partial<Box>): Box => ({ id: "b1", kind: "text", who: "her", label: "Your answer", page: 0, x: 50, y: 60, w: 170, h: 20, ...o });

test("the employee's and the witness's boxes go to Forms as its own added boxes; HR's stay out of the link", () => {
  const defs = formsCustomDefs([
    box({ id: "s", kind: "signature", label: "Your signature", h: 42 }),
    box({ id: "i", kind: "initials", label: "Initials", w: 60, h: 24, page: 2 }),
    box({ id: "c", kind: "choice", label: "Do you accept the terms?", options: [" I accept ", "I don't accept", ""] }),
    box({ id: "w", kind: "signature", who: "witness", label: "Witness signature" }),
    box({ id: "m", kind: "date", who: "me", label: "Date", value: "2026-11-10" }),
  ]);
  assert.deepEqual(defs.map((d) => [d.key, d.kind, d.label]), [
    ["hr-s", "signature", "Your signature"],
    ["hr-i", "text", "Initials"],
    ["hr-c", "choice", "Do you accept the terms?"],
    ["hr-w", "signature", "Witness signature"],
  ]);
  assert.deepEqual(defs[1].rects, [{ page: 2, x: 50, y: 60, w: 60, h: 24 }], "where it was placed, in Forms' page points");
  assert.deepEqual(defs[2].options, ["I accept", "I don't accept"]);
  assert.equal(defs[2].multi, false);
});

// the owner, 16 Nov 2026: "They need to put a signing date" (Joy's contract came back signed, the date empty)
test("their signature, initials and date can't be left empty in Forms, and a date fills itself with the day they sign", () => {
  const defs = formsCustomDefs([
    box({ id: "s", kind: "signature", label: "Your signature" }),
    box({ id: "i", kind: "initials", label: "Initials" }),
    box({ id: "d", kind: "date", label: "Date signed" }),
    box({ id: "t", kind: "text", label: "Place" }),
    box({ id: "c", kind: "checkbox", label: "I have read it" }),
    box({ id: "w", kind: "date", who: "witness", label: "Witness date" }),
  ]);
  assert.deepEqual(
    defs.map((d) => [d.key, !!d.required, !!d.today]),
    [
      ["hr-s", true, false],
      ["hr-i", true, false],
      ["hr-d", true, true],
      ["hr-t", true, false],
      ["hr-c", false, false],
      ["hr-w", true, true],
    ],
    "every box of theirs is required (22 Nov 2026), a tick box only when HR says so",
  );
});

// the owner, 22 Nov 2026: "They're not allowed to … send the form … unless they fill in all the required areas"
test("HR decides per box: a tick box can be made required, any other box optional; the choice is remembered", () => {
  const defs = formsCustomDefs([
    box({ id: "c", kind: "checkbox", label: "I have read the policy", required: true }),
    box({ id: "t", kind: "text", label: "Alternative number", required: false }),
    box({ id: "ch", kind: "choice", label: "Your choice", options: ["Yes", "No"] }),
  ]);
  assert.deepEqual(defs.map((d) => [d.key, !!d.required]), [["hr-c", true], ["hr-t", false], ["hr-ch", true]]);
  assert.equal(mustFill({ kind: "checkbox" }), false);
  assert.equal(mustFill({ kind: "text" }), true);
  const back = restoreLayout(rememberable([box({ id: "t", kind: "text", required: false }), box({ id: "m", kind: "text", who: "me", label: "Name", required: false })]), 1, "2026-11-22");
  assert.deepEqual(back.map((b) => [b.id, b.required]), [["t", false], ["m", undefined]], "HR's own boxes have no such setting");
});

// the owner, 22 Nov 2026: "When I'm signing … as me, it would automatically put my name, date"
test("HR's boxes fill themselves with the signatory's signature, initials, name, designation and today", () => {
  const me = { name: "Themba Nxumalo", designation: "HR Manager", initials: "JN", signature: "data:image/png;base64,AA", today: "2026-11-22" };
  const filled = withMyDetails(
    [
      box({ id: "s", kind: "signature", who: "me", label: "Signature for Puriflow" }),
      box({ id: "i", kind: "initials", who: "me", label: "Initials" }),
      box({ id: "n", kind: "text", who: "me", label: "Name" }),
      box({ id: "r", kind: "text", who: "me", label: "Authorised representative" }),
      box({ id: "o", kind: "text", who: "me", label: "Name of signatory" }),
      box({ id: "g", kind: "text", who: "me", label: "Designation" }),
      box({ id: "d", kind: "date", who: "me", label: "Date" }),
      box({ id: "x", kind: "text", who: "me", label: "Start date", source: "Start date", value: "" }),
      box({ id: "q", kind: "text", who: "me", label: "Remuneration" }),
      box({ id: "wn", kind: "text", who: "me", label: "Witness name" }),
      box({ id: "k", kind: "text", who: "me", label: "Name", value: "Someone else" }),
      box({ id: "e", kind: "text", who: "her", label: "Name" }),
    ],
    me,
  );
  assert.deepEqual(
    filled.map((b) => [b.id, b.value ?? null]),
    [
      ["s", me.signature],
      ["i", "JN"],
      ["n", "Themba Nxumalo"],
      ["r", "Themba Nxumalo"],
      ["o", "Themba Nxumalo"],
      ["g", "HR Manager"],
      ["d", "2026-11-22"],
      ["x", ""],
      ["q", null],
      ["wn", null],
      ["k", "Someone else"],
      ["e", null],
    ],
    "a box from the file, a question only HR answers, a witness's, one already filled and the employee's are left",
  );
  assert.equal(autoValue(box({ kind: "signature", who: "me" }), { ...me, signature: null }), undefined, "no saved signature: HR signs it");
  assert.deepEqual(withMyDetails([box({ id: "a", who: "me", label: "Name" })], null).map((b) => b.value), [undefined]);
});

test("labels say who fills a box (Forms' Sign all fills the employee's, never a witness's)", () => {
  assert.equal(defaultLabel("signature", "her"), "Your signature");
  assert.equal(defaultLabel("signature", "witness"), "Witness signature");
  assert.equal(defaultLabel("text", "witness"), "Witness name");
  assert.equal(defaultLabel("date", "her"), "Date signed");
  assert.equal(defaultLabel("date", "me"), "Date");
  assert.equal(defaultLabel("initials", "her"), "Initials");
});

test("remembered for the next document of the kind: the boxes and HR's plain text, never a signature", () => {
  const kept = rememberable([
    box({ id: "n", who: "me", label: "Witness name", value: "Themba Nxumalo" }),
    box({ id: "s", kind: "signature", who: "me", label: "Signature for Puriflow", value: "data:image/png;base64,AAAA" }),
    box({ id: "d", kind: "date", who: "me", label: "Date", value: "2026-11-10" }),
  ]);
  assert.equal(kept[0].value, "Themba Nxumalo");
  assert.equal(kept[1].value, undefined, "a signature is never kept");
  assert.equal(kept[2].value, undefined, "a date is today's again next time");
  // brought back on a document: pages it doesn't have are left out, HR's date is today, anything odd is dropped
  const back = restoreLayout(
    [...kept, box({ id: "far", page: 9 }), { kind: "rocket", who: "her" }, box({ id: "neg", x: -5 })],
    3,
    "2026-11-11",
  );
  assert.deepEqual(back.map((b) => b.id), ["n", "s", "d"]);
  assert.equal(back[2].value, "2026-11-11");
  assert.equal(back[1].value, undefined);
  assert.deepEqual(restoreLayout("nonsense", 3, "2026-11-11"), []);
});

test("HR's boxes still to fill in; dates and the layout keys", () => {
  assert.deepEqual(unfilled([box({ who: "me", label: "Name", value: " " }), box({ id: "t", kind: "checkbox", who: "me" }), box({ id: "h" })]).map((b) => b.label), ["Name"]);
  assert.equal(longDate("2026-11-10"), "10 November 2026");
  assert.equal(stampText(box({ kind: "date", who: "me", value: "2026-01-04" })), "4 January 2026");
  assert.equal(layoutKey("contract", "contract-of-employment"), "contract:contract-of-employment");
  assert.equal(layoutKey("file", 42), "file:42");
});

test("HR's answers are drawn into the PDF: text, a date, a tick and a signature, where they were placed", async () => {
  const pdf = await new Promise<Buffer>((res) => {
    const d = new PDFDocument({ size: "A4" });
    const c: Buffer[] = [];
    d.on("data", (x: Buffer) => c.push(x));
    d.on("end", () => res(Buffer.concat(c)));
    d.text("CONTRACT OF EMPLOYMENT");
    d.addPage().text("Signatures");
    d.end();
  });
  // a 1x1 PNG
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const out = await stampPdf(new Uint8Array(pdf), [
    { page: 1, rect: { x: 72, y: 600, w: 200, h: 20 }, text: "Themba Nxumalo — HR Manager" },
    { page: 1, rect: { x: 72, y: 560, w: 120, h: 20 }, text: longDate("2026-11-10") },
    { page: 1, rect: { x: 72, y: 520, w: 14, h: 14 }, tick: true },
    { page: 1, rect: { x: 72, y: 460, w: 170, h: 42 }, image: png },
    { page: 7, rect: { x: 1, y: 1, w: 10, h: 10 }, text: "no such page" },
  ]);
  const read = await pdfText(Buffer.from(out));
  assert.equal(read.pages, 2);
  assert.match(read.text, /Themba Nxumalo - HR Manager/, "the dash the standard font can't draw is a plain one");
  assert.match(read.text, /10 November 2026/);
  assert.doesNotMatch(read.text, /no such page/);
  const doc = await LibDoc.load(out);
  assert.equal(doc.getPageCount(), 2);
  // nothing to draw: the same bytes
  const same = await stampPdf(new Uint8Array(pdf), []);
  assert.equal(same.length, pdf.length);
});

test("A fillable form's own box that HR answered over goes, so the employee isn't asked it again; the rest stay", async () => {
  // a form like the accountants' payroll form: the employee's boxes and an office-use box for the employer
  const lib = await LibDoc.create();
  const page = lib.addPage([595, 842]);
  const form = lib.getForm();
  const name = form.createTextField("surname");
  name.addToPage(page, { x: 100, y: 700, width: 200, height: 18 });
  const employer = form.createTextField("employer");
  employer.setText("Name of employer");
  employer.addToPage(page, { x: 100, y: 120, width: 200, height: 18 });
  const married = form.createCheckBox("married");
  married.addToPage(page, { x: 100, y: 650, width: 12, height: 12 });
  const pdf = await lib.save();
  const out = await stampPdf(pdf, [{ page: 0, rect: { x: 96, y: 116, w: 210, h: 26 }, text: "Demo Water Company t/a Puriflow" }]);
  const back = await LibDoc.load(out);
  assert.deepEqual(
    back
      .getForm()
      .getFields()
      .map((f) => f.getName())
      .sort(),
    ["married", "surname"],
  );
  assert.equal(back.getPage(0).node.Annots()?.size(), 2, "its box on the page goes with it");
  const printed = (await pdfText(Buffer.from(out))).text;
  assert.match(printed, /Demo Water Company t\/a Puriflow/);
  assert.doesNotMatch(printed, /Name of employer/, "covered whole: what it showed goes, so nothing prints under HR's answer");
  // a box elsewhere leaves every one of the form's boxes
  const other = await LibDoc.load(await stampPdf(pdf, [{ page: 0, rect: { x: 400, y: 400, w: 100, h: 20 }, text: "x" }]));
  assert.equal(other.getForm().getFields().length, 3);
});

test("A big box of the form's (the job description) answered inside: what it printed stays, HR's answers on it", async () => {
  const lib = await LibDoc.create();
  const page = lib.addPage([595, 842]);
  const job = lib.getForm().createTextField("untitled103");
  job.enableMultiline();
  job.setText("Job Specification:   Gross Salary:");
  job.addToPage(page, { x: 200, y: 100, width: 300, height: 120 });
  const pdf = await lib.save();
  // two small boxes of HR's inside it, neither over its middle
  const out = await stampPdf(pdf, [
    { page: 0, rect: { x: 300, y: 195, w: 150, h: 16 }, text: "Retail Administrator" },
    { page: 0, rect: { x: 300, y: 110, w: 150, h: 16 }, text: "R9,000.00" },
  ]);
  const back = await LibDoc.load(out);
  assert.equal(back.getForm().getFields().length, 0, "not asked of the employee");
  const text = (await pdfText(Buffer.from(out))).text;
  assert.match(text, /Job Specification:/, "what it printed is kept");
  assert.match(text, /Retail Administrator/);
  assert.match(text, /R9,000\.00/);
  // the rule both ways up
  assert.ok(answers({ x: 200, y: 100, w: 300, h: 120 }, { x: 300, y: 195, w: 150, h: 16 }), "HR's box inside the form's");
  assert.ok(answers({ x: 100, y: 120, w: 200, h: 18 }, { x: 96, y: 116, w: 210, h: 26 }), "the form's box inside HR's");
  assert.ok(!answers({ x: 100, y: 120, w: 200, h: 18 }, { x: 400, y: 400, w: 100, h: 20 }));
});

// the owner, 11 Nov 2026: "I want to save it and go and get the correct one and come back" and "Add these features"
// (Puriflow Forms' Sign all, initials everywhere, "Use these … in N more places?", remembered answers)
test("A send saved part-way comes back with every answer, HR's signature and date as they were", () => {
  const sig = "data:image/png;base64,iVBORw0KGgo=";
  const saved = [
    box({ id: "s", kind: "signature", who: "me", label: "Signature for Puriflow", value: sig }),
    box({ id: "d", kind: "date", who: "me", label: "Date", value: "2026-11-03" }),
    box({ id: "n", kind: "text", who: "me", label: "Witness name", value: "Themba Nxumalo" }),
    box({ id: "x", kind: "signature", who: "me", label: "Odd", value: "javascript:alert(1)" }),
    box({ id: "h", kind: "initials", who: "her", label: "Initials", page: 3 }),
  ];
  const kept = restoreLayout(saved, 2, "2026-11-11", { keep: true });
  assert.deepEqual(kept.map((b) => [b.id, b.value]), [["s", sig], ["d", "2026-11-03"], ["n", "Themba Nxumalo"], ["x", undefined]], "a page that's gone drops its box; only a PNG is a signature");
  // a layout remembered for the next document: never a signature, HR's date today
  const next = restoreLayout(saved, 2, "2026-11-11");
  assert.deepEqual(next.map((b) => [b.id, b.value]), [["s", undefined], ["d", "2026-11-11"], ["n", "Themba Nxumalo"], ["x", undefined]]);
});

test("Sign all fills HR's signature, initials, name, designation and date; never a witness's or the employee's", () => {
  const all = [
    box({ id: "s1", kind: "signature", who: "me", label: "Signature for Puriflow" }),
    box({ id: "s2", kind: "signature", who: "me", label: "Signature for Puriflow", page: 1 }),
    box({ id: "i", kind: "initials", who: "me", label: "Initials", group: "g" }),
    box({ id: "n", kind: "text", who: "me", label: "Name" }),
    box({ id: "g", kind: "text", who: "me", label: "Designation" }),
    box({ id: "d", kind: "date", who: "me", label: "Date", value: "" }),
    box({ id: "w", kind: "signature", who: "me", label: "Witness signature" }),
    box({ id: "wn", kind: "text", who: "me", label: "Witness name" }),
    box({ id: "e", kind: "signature", who: "her", label: "Your signature" }),
    box({ id: "f", kind: "text", who: "me", label: "Start date", source: "Start date", value: "" }),
    box({ id: "done", kind: "signature", who: "me", label: "Signature for Puriflow", value: "data:image/png;base64,AA" }),
  ];
  assert.deepEqual(signAllBoxes(all).map((b) => [b.id, slotOf(b)]), [["s1", "signature"], ["s2", "signature"], ["i", "initials"], ["n", "name"], ["g", "designation"], ["d", "date"]]);
  assert.equal(signAllCount(all), 3, "two signatures and the initials: the card shows");
  assert.equal(signAllCount([all[0]!]), 1);
  // one answer offered for the other places it belongs
  const signed = { ...all[0]!, value: "data:image/png;base64,AA" };
  assert.deepEqual(sameAnswerBoxes(all, signed).map((b) => b.id), ["s2"], "the witness's signature and the one already signed are left");
  assert.deepEqual(sameAnswerBoxes(all, { ...all[3]!, value: "Themba" }).map((b) => b.id), []);
  assert.deepEqual(sameAnswerBoxes([...all, box({ id: "n2", kind: "text", who: "me", label: "name ", page: 2 })], { ...all[3]!, value: "Themba" }).map((b) => b.id), ["n2"]);
  assert.deepEqual(sameAnswerBoxes(all, { ...all[5]!, value: "2026-11-11" }), [], "a date is today already");
});

test("Remembered answers: plain ones only, never identity, tax, bank or pay details", () => {
  assert.deepEqual(rememberedAnswer(box({ who: "me", label: "Branch manager on duty", value: "Gifty" })), null, "'branch' is never kept");
  assert.deepEqual(rememberedAnswer(box({ who: "me", label: "Place of signing", value: " Ferndale " })), { label: "place of signing", value: "Ferndale" });
  for (const label of ["ID number", "Income tax number", "Bank account", "Salary", "Passport", "Work permit"]) assert.equal(rememberedAnswer(box({ who: "me", label, value: "x" })), null, label);
  assert.equal(rememberedAnswer(box({ who: "her", label: "Place of signing", value: "Ferndale" })), null, "the employee's answers aren't HR's");
  assert.equal(rememberedAnswer(box({ who: "me", label: "Start date", source: "Start date", value: "2 November 2026" })), null, "from the file: filled again each time");
  assert.equal(rememberedAnswer(box({ who: "me", label: "Name", value: "Themba" })), null, "a name is Sign all's, from the signatory");
});

test("What differs from the file: only details the document shows and the file has, and that this person may see", async () => {
  const { documentFileDifferences } = await import("../../shared/team.js");
  const doc = { "Employee full name": "Dineo Joy Masilela", "Job title": "Admin Assistant (Retail Administrator)", Amount: "5,800.00", "Start date": "2 November 2026", Department: "Admin" };
  const file = { "Employee full name": "Mamokgethi Joy Masilela", "Job title": "Retail Administrator", Amount: "5800", "Start date": "2 November 2026", Department: "" };
  const all = { sensitive: true, pay: true };
  assert.deepEqual(documentFileDifferences(doc, file, all), ["Employee full name", "Job title"], "R5 800 is R5,800.00; an empty Department on file isn't a difference");
  assert.deepEqual(documentFileDifferences(doc, { ...file, Amount: "6 200" }, all), ["Employee full name", "Job title", "Amount"]);
  assert.deepEqual(documentFileDifferences(doc, { ...file, Amount: "6 200" }, { sensitive: true, pay: false }), ["Employee full name", "Job title"], "pay only for people who see pay");
  assert.deepEqual(documentFileDifferences(doc, file, all, ["Job title", "Start date"]), ["Job title"], "only what the document prints");
});

// the owner, 16 Nov 2026: a candidate's details through one Puriflow Forms link
test("A candidate's details form asks only what was ticked, each box named as Forms shows it", async () => {
  const { detailsFormPdf } = await import("../../web/src/forms/detailsForm.js");
  const { docsLine } = await import("../../shared/candidate-ask.js");
  const r = await detailsFormPdf({ person: "Refilwe Sibiya", details: ["emergency"], documents: ["id", "bank"] });
  const doc = await LibDoc.load(r.pdf);
  const names = doc.getForm().getFields().map((f) => f.getName());
  assert.deepEqual(names, ["Full names and surname", "Next of kin full name", "Relationship", "Next of kin cell number"]);
  assert.equal(doc.getForm().getTextField("Full names and surname").getText(), "Refilwe Sibiya");
  // every question must be answered before Forms sends it back (the owner, 22 Nov 2026)
  assert.ok(doc.getForm().getFields().every((f) => f.isRequired()), "every question is required");
  assert.match((await pdfText(Buffer.from(r.pdf))).text, /PLEASE ATTACH[\s\S]*ID or passport[\s\S]*Bank confirmation letter/);
  assert.equal(docsLine(["bank", "id"]), "A copy of your ID or passport; a bank confirmation letter");
});

// the owner, 22 Nov 2026: "I also can't remove or edit" the document's own boxes
test("the document's own box: filled in now as the employee's (never HR's signature or name), or left out", () => {
  const employees = box({ id: "e", kind: "signature", who: "me", label: "Employee · Your signature" });
  assert.equal(slotOf(employees), null, "Sign all and the automatic name leave it alone");
  const me = { name: "Themba Nxumalo", designation: "HR Manager", initials: "JN", signature: "data:image/png;base64,AA", today: "2026-11-22" };
  assert.deepEqual(withMyDetails([employees, box({ id: "d", kind: "date", who: "me", label: "Employee · Date signed" })], me).map((b) => b.value ?? null), [null, null]);
  const out = box({ id: "o", kind: "text", who: "me", label: "Left out", omit: true });
  assert.equal(slotOf(out), null);
  assert.deepEqual(unfilled([out]), [], "nothing for HR to fill in it");
  assert.deepEqual(withMyDetails([out], me)[0]!.value, undefined);
  assert.deepEqual(restoreLayout([out], 1, "2026-11-22").map((b) => b.omit), [true], "remembered for the next document of the kind");
});

test("a box of the document's left out: gone from what's sent, nothing written in its place", async () => {
  const lib = await LibDoc.create();
  const page = lib.addPage([595, 842]);
  const form = lib.getForm();
  form.createTextField("Employee signature").addToPage(page, { x: 100, y: 200, width: 190, height: 30 });
  form.createTextField("Date signed").addToPage(page, { x: 100, y: 150, width: 110, height: 16 });
  const out = await stampPdf(await lib.save(), [{ page: 0, rect: { x: 100, y: 200, w: 190, h: 30 }, omit: true }]);
  const back = await LibDoc.load(out);
  assert.deepEqual(back.getForm().getFields().map((f) => f.getName()), ["Date signed"], "only the box left out is gone");
  assert.equal(back.getPage(0).node.Annots()?.size(), 1);
});


test("HR's box over the document's own box with no look of its own (a Word contract's empty Date signed): stamped, no error", async () => {
  // the owner, 22 Nov 2026: "Make 3 links" failed with "Unexpected N type: undefined" (pdf-lib's removeField reads a
  // box's look first, and an empty box from the Word conversion has none)
  const { PDFName } = await import("pdf-lib");
  const lib = await LibDoc.create();
  const page = lib.addPage([595, 842]);
  const form = lib.getForm();
  const date = form.createTextField("Employee date signed");
  date.addToPage(page, { x: 100, y: 150, width: 110, height: 16 });
  form.createTextField("Employee signature").addToPage(page, { x: 100, y: 200, width: 190, height: 30 });
  for (const f of form.getFields()) for (const w of f.acroField.getWidgets()) w.dict.delete(PDFName.of("AP"));
  const pdf = await lib.save({ updateFieldAppearances: false });
  const out = await stampPdf(pdf, [{ page: 0, rect: { x: 100, y: 150, w: 110, h: 16 }, text: "22 November 2026" }]);
  const back = await LibDoc.load(out);
  assert.deepEqual(back.getForm().getFields().map((f) => f.getName()), ["Employee signature"], "the box HR filled goes; the employee's stays");
  assert.equal(back.getPage(0).node.Annots()?.size(), 1);
  assert.match((await pdfText(Buffer.from(out))).text, /22 November 2026/);
  // left out instead: gone the same way
  const omitted = await LibDoc.load(await stampPdf(pdf, [{ page: 0, rect: { x: 100, y: 200, w: 190, h: 30 }, omit: true }]));
  assert.deepEqual(omitted.getForm().getFields().map((f) => f.getName()), ["Employee date signed"]);
});

// the owner, 21 Nov 2026 (§2) and 22 Nov: "a place where their signatures can be signed on every single page"
test("the employee's signature at the bottom right of every page: in clear space, never over text, the footer or a box", async () => {
  const { pageSignSpot, pageSignBoxes, pageSignFor, PAGE_SIGN, formsCustomDefs } = await import("../../shared/signing.js");
  const page = { w: 595, h: 842 };
  const cell = 4;
  const cols = Math.ceil(page.w / cell);
  const rows = Math.ceil(page.h / cell);
  const inked = (...rs: { x: number; y: number; w: number; h: number }[]) => {
    const ink = new Uint8Array(cols * rows);
    for (const r of rs) for (let y = Math.floor(r.y / cell); y < Math.ceil((r.y + r.h) / cell); y++) for (let x = Math.floor(r.x / cell); x < Math.ceil((r.x + r.w) / cell); x++) ink[y * cols + x] = 1;
    return ink;
  };
  const hit = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  // a blank page: the bottom right corner, inside the margin
  const blank = pageSignSpot(inked(), cols, rows, cell, page)!;
  assert.deepEqual([blank.x + blank.w, blank.y + blank.h], [page.w - PAGE_SIGN.margin, page.h - PAGE_SIGN.margin]);
  // a footer across the bottom and a page number: above them
  const footer = { x: 40, y: 790, w: 515, h: 30 };
  const number = { x: 520, y: 770, w: 30, h: 12 };
  const above = pageSignSpot(inked(footer, number), cols, rows, cell, page)!;
  assert.ok(!hit(above, footer) && !hit(above, number), JSON.stringify(above));
  assert.ok(above.x + above.w > page.w * 0.7, "still at the right");
  // text down to the bottom on the left half: beside it, on the right
  const text = { x: 60, y: 100, w: 250, h: 690 };
  const beside = pageSignSpot(inked(text, footer), cols, rows, cell, page)!;
  assert.ok(!hit(beside, text) && !hit(beside, footer));
  // the document's own empty box (not drawn) is avoided too
  const own = { x: 400, y: 740, w: 175, h: 40 };
  assert.ok(!hit(pageSignSpot(inked(footer), cols, rows, cell, page, [own])!, own));
  // a page full to its edges: no spot (HR places it)
  assert.equal(pageSignSpot(inked({ x: 0, y: 0, w: 595, h: 842 }), cols, rows, cell, page), null);
  // one box per page, one group, the employee's, required; Forms gets one signature box per page
  const boxes = pageSignBoxes([blank, null, above]);
  assert.deepEqual(boxes.map((b) => [b.page, b.who, b.kind, b.group, b.required]), [[0, "her", "signature", PAGE_SIGN.group, true], [2, "her", "signature", PAGE_SIGN.group, true]]);
  assert.deepEqual(formsCustomDefs(boxes).map((d) => [d.kind, d.label, d.rects[0]!.page, d.required]), [["signature", "Your signature", 0, true], ["signature", "Your signature", 2, true]]);
  // contracts, letters, HR documents and uploaded files; never a company form
  assert.deepEqual(["contract:1", "letter:2", "hrdoc:3", "file:4", "form:5"].map(pageSignFor), [true, true, true, true, false]);
});
