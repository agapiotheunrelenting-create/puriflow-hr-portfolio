// HR forms (master spec §10–12, §20–24): every form is a document kind whose final version needs what the form
// requires, prints the employee's details once, files under a personnel-file category, and comes out as Word and PDF
// with both sets of initials on every page. The role templates for Duties & Responsibilities are checked too.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import PizZip from "pizzip";
import { HR_FORMS, dutyAreas, formTitle, selectValue, type FormDef } from "../../shared/hrforms.js";
import { registerHrForms } from "../src/hrforms/kinds.js";
import { docKind, type ResolvedSigner } from "../src/docs/kinds.js";
import { CATEGORIES } from "../src/documents.js";
import { DEFAULT_LETTERHEAD } from "../src/docs/letterhead.js";
import { renderDocx } from "../src/docs/docx.js";
import { renderPdf } from "../src/docs/pdf.js";
import { renderSignaturePng } from "../src/docs/signatures.js";
import { repoPath } from "../src/paths.js";
import type { EmpRow } from "../src/team/letters.js";

registerHrForms();

const employee = { id: 7, employee_no: "PF-007", first_name: "Thabo", last_name: "Mokoena", job_title: "Sales Assistant", department: "Retail", branch: "Fourways" } as unknown as EmpRow;

/** A fully filled form: every field gets a plausible value. */
function filled(def: FormDef): Record<string, unknown> {
  const d: Record<string, unknown> = {};
  for (const f of def.fields) {
    if (f.type === "text") d[f.key] = `${f.label} value`;
    if (f.type === "date") d[f.key] = "2026-10-01";
    if (f.type === "long") d[f.key] = `What was written for ${f.label}.`;
    if (f.type === "select") d[f.key] = f.options[0];
    if (f.type === "people") d[f.key] = [{ employeeId: 3, name: "Musa Khoza" }, { name: "A customer" }];
    if (f.type === "duties") d[f.key] = [{ title: "Key responsibilities", items: ["Serve customers at the counter.", "Refill and sell water."] }];
    if (f.type === "ratings") d[f.key] = [{ area: "Serve customers at the counter.", rating: 4, comment: "Friendly and quick." }];
    if (f.type === "signatory") d[f.key] = 1;
  }
  if (def.witness) d.witnessName = "Lindiwe Shabalala";
  // the first outcome isn't a dismissal, so there's no date of dismissal
  if (def.kind === "disciplinary_outcome") d.dismissalDate = "";
  // the first outcome confirms the appointment, so probation isn't extended to a date
  if (def.kind === "probation_review") d.extendedTo = "";
  return d;
}

const signers = (def: FormDef): ResolvedSigner[] => [
  { party: "employer", role: def.employerRole, name: "Gugulethu Michellin", designation: "Operations Director", initials: "GM", signatoryId: 1, style: "formal", mode: "style", date: "11 October 2026", image: renderSignaturePng("Gugulethu Michellin", "formal") },
  ...(def.employeeRole ? [{ party: "employee" as const, role: def.employeeRole, name: "Thabo Mokoena", designation: "Sales Assistant", initials: "TM", signatoryId: null, style: null, mode: null, date: null, image: null }] : []),
];

const docxText = (buf: Buffer, re: RegExp) =>
  Object.keys(new PizZip(buf).files)
    .filter((n) => re.test(n))
    .map((n) =>
      new PizZip(buf)
        .file(n)!
        .asText()
        .replace(/<[^>]+>/g, "")
        .replace(/&apos;|&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&"),
    )
    .join("\n");

test("every HR form is registered, filed under a personnel-file category, and HR-only where the spec says", () => {
  // nine with the Probation Review (the owner, 5 Nov 2026)
  assert.equal(HR_FORMS.length, 9);
  assert.equal(new Set(HR_FORMS.map((f) => f.code)).size, HR_FORMS.length, "codes are unique (they go in the reference)");
  for (const def of HR_FORMS) {
    const k = docKind(def.kind);
    assert.ok(k, def.kind);
    assert.ok(CATEGORIES[def.category], `${def.kind} files under a known category`);
    const hrOnly = def.group !== "Duties & performance";
    assert.equal(k!.caps?.view, hrOnly ? "team.edit" : "team", `${def.kind} view rights`);
    assert.equal(!!CATEGORIES[def.category]!.hrOnly, hrOnly, `${def.category} is hidden from non-HR exactly when the form is`);
  }
});

test("a draft takes anything half-filled; finalising names what the form still needs", () => {
  for (const def of HR_FORMS) {
    const k = docKind(def.kind)!;
    assert.doesNotThrow(() => k.draftSchema.parse({}), `${def.kind}: an empty draft saves`);
    const r = k.finalSchema.safeParse(k.draftSchema.parse({}));
    const required = def.fields.filter((f) => f.required).map((f) => f.key);
    assert.ok(!r.success, `${def.kind}: an empty form can't be finalised`);
    const flagged = new Set(r.error!.issues.map((i) => String(i.path[0])));
    for (const key of required) assert.ok(flagged.has(key), `${def.kind}: ${key} is required`);
    assert.ok(k.finalSchema.safeParse(k.draftSchema.parse(filled(def))).success, `${def.kind}: a filled form finalises`);
  }
});

test("a duty can be a long pasted paragraph, and a review rates it as written (one 2,000-character duty used to be refused)", () => {
  const long = "Keep the counter, fridges and dispensers clean, and check the stock against the morning count. ".repeat(80).trim();
  assert.ok(long.length > 7000 && long.length < 10000);
  const dr = docKind("duties_responsibilities")!;
  const drDef = HR_FORMS.find((f) => f.kind === "duties_responsibilities")!;
  const key = drDef.fields.find((f) => f.type === "duties")!.key;
  const d = { ...filled(drDef), [key]: [{ title: "", items: [long] }] };
  assert.ok(dr.draftSchema.safeParse(d).success, "the draft saves");
  assert.ok(dr.finalSchema.safeParse(dr.draftSchema.parse(d)).success, "and finalises");
  const tooLong = dr.draftSchema.safeParse({ ...d, [key]: [{ title: "", items: ["x".repeat(10001)] }] });
  assert.ok(!tooLong.success && /Split a longer one into two duties/.test(tooLong.error.issues[0]!.message), "past 10,000 characters it says what to do");
  // an untitled section rates each duty on its own, so the review takes the same length
  const pr = docKind("performance_review")!;
  const reviewDef = HR_FORMS.find((f) => f.kind === "performance_review")!;
  const areas = dutyAreas([{ title: "", items: [long] }]);
  const ratingsKey = reviewDef.fields.find((f) => f.type === "ratings")!.key;
  assert.ok(pr.draftSchema.safeParse({ ...filled(reviewDef), [ratingsKey]: areas.map((area) => ({ area, rating: 4, comment: "" })) }).success);
});

test("dates can't come the wrong way round, and a dismissal needs its date", () => {
  const fails = (kind: string, change: Record<string, unknown>) => {
    const def = HR_FORMS.find((f) => f.kind === kind)!;
    const k = docKind(kind)!;
    const r = k.finalSchema.safeParse(k.draftSchema.parse({ ...filled(def), ...change }));
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };
  assert.deepEqual(fails("performance_review", { periodFrom: "2026-11-02", periodTo: "2026-10-15", nextReview: "2026-12-15" }), ["Review period: the end date is before the start date"]);
  assert.deepEqual(fails("performance_review", { periodFrom: "2026-08-01", periodTo: "2026-10-01", nextReview: "2026-09-01" }), ["Next review: before the end of this review period"]);
  assert.deepEqual(fails("performance_review", { periodFrom: "2026-10-01", periodTo: "2026-10-01" }), [], "the same day is fine");
  assert.deepEqual(fails("written_warning", { occurrenceDate: "2026-10-20", date: "2026-10-15" }), ["Date of occurrence: after the date of the warning"]);
  assert.deepEqual(fails("final_written_warning", { occurrenceDate: "", date: "2026-10-15" }), [], "an empty date isn't compared");
  assert.deepEqual(fails("disciplinary_hearing_notice", { date: "2026-10-15", hearingDate: "2026-10-14" }), ["Hearing date: before the date of this notice"]);
  assert.deepEqual(fails("disciplinary_outcome", { hearingDate: "2026-10-15", date: "2026-10-14", outcome: "Written warning", dismissalDate: "" }), ["Date: before the hearing"]);
  assert.deepEqual(fails("disciplinary_outcome", { outcome: "Dismissal", dismissalDate: "" }).length, 1);
  assert.match(fails("disciplinary_outcome", { outcome: "Dismissal", dismissalDate: "" })[0]!, /CCMA/);
  assert.deepEqual(fails("disciplinary_outcome", { outcome: "Final written warning", dismissalDate: "2026-10-01" }), ["Clear the date of dismissal, or choose Dismissal as the outcome"]);
  assert.deepEqual(fails("disciplinary_outcome", { outcome: "Dismissal", hearingDate: "2026-10-01", dismissalDate: "2026-10-01", date: "2026-10-01" }), []);
  assert.deepEqual(fails("termination", { startDate: "2026-11-02", terminationDate: "2026-10-31", lastWorkingDay: "" }), ["Termination date: before the employment start date"]);
  // probation: an extension needs its date, after the original last day; a confirmation has none
  assert.deepEqual(fails("probation_review", { outcome: "Probation extended", extendedTo: "" }), ["Probation extended to: needed when probation is extended"]);
  assert.deepEqual(fails("probation_review", { outcome: "Probation extended", periodTo: "2026-11-30", extendedTo: "2026-11-15" }), ["Probation extended to: before the date it was to end"]);
  assert.deepEqual(fails("probation_review", { outcome: "Probation extended", periodTo: "2026-11-30", extendedTo: "2027-01-31" }), []);
  assert.deepEqual(fails("probation_review", { outcome: "Confirmed in the position", extendedTo: "2027-01-31" }), ['Clear "Probation extended to", or choose Probation extended as the outcome']);
  assert.deepEqual(fails("termination", { startDate: "2025-01-01", terminationDate: "2026-10-31", lastWorkingDay: "2026-11-15" }), ["Last working day: after the termination date"]);
});

test('"Other" in a dropdown must say what it is, and prints as typed', () => {
  const def = HR_FORMS.find((f) => f.kind === "grievance")!;
  const k = docKind(def.kind)!;
  const d = { ...filled(def), nature: "Other" };
  const r = k.finalSchema.safeParse(k.draftSchema.parse(d));
  assert.ok(!r.success && r.error.issues.some((i) => i.path[0] === "natureOther"));
  assert.ok(k.finalSchema.safeParse(k.draftSchema.parse({ ...d, natureOther: "Parking at the branch" })).success);
  assert.equal(selectValue({ nature: "Other", natureOther: "Parking at the branch" }, "nature"), "Parking at the branch");
  const bad = k.finalSchema.safeParse(k.draftSchema.parse({ ...filled(def), nature: "Made up" }));
  assert.ok(!bad.success, "only the listed options (or Other)");
});

test("the written warning is titled by its level; other forms by their name", () => {
  const ww = HR_FORMS.find((f) => f.kind === "written_warning")!;
  assert.equal(formTitle(ww, { level: "Level 2 Written Warning" }), "Level 2 Written Warning");
  assert.equal(formTitle(ww, {}), ww.label.replace(/ \(.*\)$/, ""));
  const dr = HR_FORMS.find((f) => f.kind === "duties_responsibilities")!;
  assert.equal(formTitle(dr, {}), "Duties & Responsibilities");
});

test("each form comes out as Word and PDF: employee details once, the answers, signatures, initials on every page", async () => {
  for (const def of HR_FORMS) {
    const k = docKind(def.kind)!;
    const data = k.finalSchema.parse(k.draftSchema.parse(filled(def)));
    const model = k.build({
      data,
      employee,
      letterhead: DEFAULT_LETTERHEAD,
      signers: signers(def),
      status: "final",
      version: 1,
      title: formTitle(def, data),
      reference: `Ref PF-007/${def.code}-1  ·  Version 1`,
      date: "11 October 2026",
      initials: { employer: "GM", employee: "TM" },
    });
    const fields = model.blocks.find((b) => b.type === "fields") as Extract<(typeof model.blocks)[number], { type: "fields" }>;
    const labels = fields.rows.map((r) => r.label);
    assert.equal(labels.length, new Set(labels).size, `${def.kind}: no detail printed twice`);
    assert.equal(fields.rows.find((r) => r.label === "Employee" || r.label === "Name and surname")!.value, "Thabo Mokoena");
    assert.ok(model.blocks.some((b) => b.type === "signatures"), `${def.kind}: signatures`);

    const docx = await renderDocx(model);
    const body = docxText(docx, /^word\/document\.xml$/);
    for (const f of def.fields.filter((f) => f.type === "long")) assert.ok(body.includes(`What was written for ${f.label}.`), `${def.kind}: ${f.key} printed`);
    for (const f of def.fields.filter((f) => f.type === "notice")) assert.ok(body.includes(f.type === "notice" ? f.text.slice(0, 40) : ""), `${def.kind}: ${f.key} notice printed`);
    if (def.witness) {
      const slot = k.signers(data).find((x) => x.party === "witness");
      assert.equal(slot && "name" in slot ? slot.name : null, "Lindiwe Shabalala", `${def.kind}: the witness gets a signature line`);
    }
    assert.match(docxText(docx, /^word\/footer\d*\.xml$/), /GM[\s\S]*TM/, `${def.kind}: initials in the footer`);

    const pdf = await renderPdf(model);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  }
});

test("Duties & Responsibilities templates: numbered duties per role; the Retail Administrator is the owner's own", () => {
  const t = JSON.parse(fs.readFileSync(repoPath("content/duties/templates.json"), "utf8")) as {
    everyone: { title: string; items: string[] };
    roles: Record<string, { status: string; source: string; sections: { title: string; items: string[] }[] }>;
  };
  assert.ok(t.everyone.items.length >= 5, "Annexure A's list stays on record");
  const roles = Object.entries(t.roles);
  assert.equal(roles.length, 15); // 13 recruitment roles + Driver (added for the Academy) + Admin Assistant / Receptionist
  for (const [slug, r] of roles) {
    assert.ok(["draft", "approved"].includes(r.status), slug);
    assert.ok(r.source, `${slug}: says where the duties came from`);
    assert.ok(r.sections.length >= 5, `${slug}: has duties`);
    for (const s of r.sections) assert.ok(s.title.trim().length > 5 && s.title.length < 400, `${slug}: "${s.title}"`);
  }
  const admin = t.roles["admin-assistant"]!;
  assert.equal(admin.status, "approved");
  assert.equal(admin.sections.length, 10);
  assert.equal(admin.sections[4]!.title, "Cash Management and Deposit Control");
  assert.match(admin.sections[7]!.items[0]!, /before the 30th of each month and before the 28th in February/);
  assert.deepEqual(dutyAreas(admin.sections).slice(0, 2), ["Administrative Coordination and Business Support", "Financial Reconciliation and Payment Verification"], "a review rates each duty");
});

test("the D&R prints in the owner's layout: details (no ID number or address), numbered duties with their titles, acknowledgement", async () => {
  const def = HR_FORMS.find((f) => f.kind === "duties_responsibilities")!;
  const k = docKind(def.kind)!;
  const data = k.finalSchema.parse(
    k.draftSchema.parse({
      position: "Retail Administrator",
      natureOfEmployment: "Probationary",
      reportsTo: "Operations Manager",
      effectiveDate: "2026-10-10",
      signatoryId: 1,
      sections: [
        { title: "Cash Management and Deposit Control", items: ["Assume responsibility for monthly cash deposits."] },
        { title: "Customer Service and Query Resolution", items: [] },
      ],
    }),
  );
  const model = k.build({ data, employee, letterhead: DEFAULT_LETTERHEAD, signers: signers(def), status: "final", version: 1, title: "Duties & Responsibilities", reference: "Ref PF-007/DR-1", date: "10 October 2026", initials: { employer: "GM", employee: "TM" } });
  const fields = model.blocks.find((b) => b.type === "fields") as Extract<(typeof model.blocks)[number], { type: "fields" }>;
  assert.deepEqual(fields.rows.map((r) => r.label), ["Name and surname", "Position", "Nature of employment", "Reports to"]);
  const table = model.blocks.find((b) => b.type === "table") as Extract<(typeof model.blocks)[number], { type: "table" }>;
  assert.deepEqual(table.columns, ["No.", "Duty / Responsibility"]);
  assert.ok(table.titled);
  assert.deepEqual(table.rows, [["1", "Cash Management and Deposit Control\nAssume responsibility for monthly cash deposits."], ["2", "Customer Service and Query Resolution"]]);
  const docx = await renderDocx(model);
  const body = docxText(docx, /^word\/document\.xml$/);
  assert.match(body, /principal functions, responsibilities and performance obligations/);
  assert.match(body, /By signing below, the employee acknowledges/);
  assert.match(new PizZip(docx).file("word/document.xml")!.asText(), /<w:b\/>[\s\S]{0,200}Cash Management and Deposit Control/, "the duty title is bold");
  const pdf = await renderPdf(model);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
});

test("the web knows a label for every document category", () => {
  const web = fs.readFileSync(repoPath("web/src/components/Documents.tsx"), "utf8");
  const block = /CATEGORY_LABELS: Record<string, string> = \{([\s\S]*?)\};/.exec(web)![1]!;
  const keys = new Set([...block.matchAll(/^\s*(\w+):/gm)].map((m) => m[1]));
  for (const c of Object.keys(CATEGORIES)) assert.ok(keys.has(c), c);
});
