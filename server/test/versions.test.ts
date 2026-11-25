// Before & after, and templates in versions (owner, 19 Oct 2026): word-level comparison, editing a Word template's
// wording without losing its formatting, the letters' annual leave from the working week, corrected letters as new
// versions, the HR forms' wording in versions, and comparing every kind of document. Run: npm test. The database part
// runs only when VERSIONS_TEST_DATABASE_URL points at a scratch database whose name ends in _test (it is wiped).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";
import PizZip from "pizzip";
import { diffLines, diffWords, linesOfBlocks, similarity } from "../../shared/redline.js";
import { annualLeaveText, daysInHours, letterValues } from "../../shared/team.js";
import { HR_FORMS } from "../../shared/hrforms.js";
import { insertParagraphAfter, removeParagraph, setParagraphText, templateParagraphs } from "../src/docs/templateedit.js";
import { placeholdersOf, renderTemplate } from "../src/team/letters.js";
import { docxToBlocks } from "../src/docs/wordtemplates.js";
import { rewind } from "../src/docs/compare.js";
import { defaultWording, wordingItems } from "../src/docs/wording.js";
import { repoPath } from "../src/paths.js";
import { config } from "../src/config.js";
import { errorHandler } from "../src/http.js";
import { sessionMiddleware, requireUser, type Role } from "../src/auth.js";
import { jarOf } from "./cookies.js";

const template = (key: string) => fs.readFileSync(repoPath(`content/templates/${key}.docx`));
const bodyXml = (docx: Buffer) => new PizZip(docx).file("word/document.xml")!.asText();

test("word by word: what went, what came, and what stayed", () => {
  assert.deepEqual(diffWords("15 working days per year", "18 working days (six-day week) per year"), [
    { op: "del", text: "15" },
    { op: "add", text: "18" },
    { op: "same", text: " working days" },
    { op: "add", text: " (six-day week)" },
    { op: "same", text: " per year" },
  ]);
  // two neighbouring words replaced read as one edit
  assert.deepEqual(diffWords("the old words here", "the new terms here"), [
    { op: "same", text: "the " },
    { op: "del", text: "old words" },
    { op: "add", text: "new terms" },
    { op: "same", text: " here" },
  ]);
  assert.deepEqual(diffWords("same", "same"), [{ op: "same", text: "same" }]);
  assert.ok(similarity("He was late three times.", "He was late four times.") > 0.6);
  assert.equal(similarity("", "Something"), 0);
});

test("line by line: edited lines carry their words, replaced ones are removed and added", () => {
  const d = diffLines(
    [
      { kind: "title", text: "Written Warning" },
      { kind: "field", text: "Date: 1 October 2026" },
      { kind: "text", text: "He was late three times." },
      { kind: "text", text: "A paragraph that went." },
    ],
    [
      { kind: "title", text: "Written Warning" },
      { kind: "field", text: "Date: 2 October 2026" },
      { kind: "text", text: "A brand new opening about something else entirely." },
      { kind: "text", text: "He was late four times." },
    ],
  );
  assert.deepEqual(
    d.map((l) => l.op),
    ["same", "change", "add", "change", "del"],
  );
  const late = d.find((l) => l.op === "change" && l.kind === "text");
  assert.ok(late && late.op === "change" && late.parts.some((p) => p.op === "del" && p.text === "three") && late.parts.some((p) => p.op === "add" && p.text === "four"));
  // the reference line names the version: it is never part of the comparison
  const lines = linesOfBlocks([{ type: "fields", rows: [{ label: "Employee", value: "Thabo" }] }, { type: "list", ordered: true, items: ["Serve", "Sell"] }, { type: "spacer" }], { title: "T", date: "1 October 2026" });
  assert.deepEqual(
    lines.map((l) => l.text),
    ["T", "Date: 1 October 2026", "Employee: Thabo", "1. Serve", "2. Sell"],
  );
});

test("editing a template paragraph keeps its layout and the formatting of every word that stays", () => {
  const tpl = template("contract-of-employment");
  const paras = templateParagraphs(tpl);
  assert.ok(paras.length > 100 && paras.every((p) => !p.locked), "every paragraph of the supplied contract can be edited");
  // nothing changes when nothing is changed
  let same = tpl;
  for (const p of paras) same = setParagraphText(same, p.i, p.text);
  assert.equal(same, tpl);

  const p = paras.find((x) => x.text.startsWith("7.1  Annual leave."))!;
  const edited = setParagraphText(tpl, p.i, p.text.replace("applied for in advance", "applied for at least 7 days in advance"));
  const xml = bodyXml(edited);
  const at = xml.indexOf("at least 7 days");
  const para = xml.slice(xml.lastIndexOf("<w:p>", at), xml.indexOf("</w:p>", at));
  // the bold "7.1" and "Annual leave." runs are untouched; the new words sit in the plain run with the rest
  assert.match(para, /<w:b\/><w:bCs\/><w:color w:val="0C4165"\/>.*?<w:t xml:space="preserve">7\.1 {2}<\/w:t>/s);
  assert.match(para, /<w:t xml:space="preserve">Annual leave\. {2}<\/w:t>/);
  assert.doesNotMatch(para.slice(para.indexOf("21 (twenty-one)") - 200, para.indexOf("21 (twenty-one)")), /<w:b\/>/);
  assert.equal(templateParagraphs(edited)[p.i]!.text, p.text.replace("applied for in advance", "applied for at least 7 days in advance"));
  assert.deepEqual(placeholdersOf(edited), placeholdersOf(tpl));

  const added = insertParagraphAfter(edited, p.i, "7.1A  The Employer may grant extra leave.");
  assert.equal(templateParagraphs(added).length, paras.length + 1);
  assert.equal(templateParagraphs(added)[p.i + 1]!.text, "7.1A  The Employer may grant extra leave.");
  assert.equal(templateParagraphs(removeParagraph(added, p.i + 1)).length, paras.length);

  // a table cell keeps its one paragraph; the paragraph with the page layout stays too
  const cell = paras.find((x) => x.cell && x.keep)!;
  assert.throws(() => removeParagraph(tpl, cell.i), /table cell keeps one paragraph/);
  assert.throws(() => insertParagraphAfter(tpl, p.i, "   "), /Type the new paragraph first/);
  assert.throws(() => setParagraphText(tpl, 99999, "x"), /isn't in the template any more/);
  // typing into an empty paragraph gives it a run
  const empty = paras.find((x) => !x.text && !x.locked)!;
  assert.equal(templateParagraphs(setParagraphText(tpl, empty.i, "New words"))[empty.i]!.text, "New words");
});

test("the letters' annual leave follows the working week (BCEA: three weeks of the days worked)", () => {
  for (const key of ["letter-of-appointment", "letter-of-employment"]) {
    const t = template(key);
    assert.ok(placeholdersOf(t).includes("Annual leave"), key);
    assert.doesNotMatch(bodyXml(t), /15 working days per year|18 working days per year/, `${key}: no fixed number of days`);
  }
  assert.equal(daysInHours("Mon–Fri 08:00–17:00, Sat 08:00–13:00"), 6);
  assert.equal(daysInHours("Monday to Friday"), 5);
  assert.equal(daysInHours("monthly rotating shifts"), null, "a word that starts like a day isn't one");
  assert.equal(daysInHours(""), null);
  assert.equal(annualLeaveText(5), "15 working days");
  assert.equal(annualLeaveText(6), "18 working days (six-day week)");
  assert.equal(letterValues({ fullName: "A B", firstName: "A", daysPerWeek: 5 }, { defaultHours: "Mon–Sat" })["Annual leave"], "15 working days", "the employee file wins");
  assert.equal(letterValues({ fullName: "A B", firstName: "A" }, { defaultHours: "Mon–Fri 08:00–17:00, Sat 08:00–13:00" })["Annual leave"], "18 working days (six-day week)", "a candidate: the hours in the letter");
  assert.equal(letterValues(null, { defaultHours: "Mon–Fri" })["Annual leave"], "", "filled in by hand");
  const filled = renderTemplate(template("letter-of-appointment"), { "Annual leave": "18 working days (six-day week)" });
  assert.match(bodyXml(filled), /18 working days \(six-day week\) per year, plus sick and family responsibility leave in terms of the BCEA/);
});

test("rewinding saved corrections gives the form back as it was, lists and numbers included", () => {
  const now = { level: "Level 2 Written Warning", description: "Late four times", signatoryId: 3, people: [{ employeeId: 4, name: "Musa" }], ratings: [{ area: "Till", rating: 4, comment: "" }] };
  const was = rewind(now, [
    [
      { field: "description", old: "Late three times", new: "Late four times" },
      { field: "people[0].employeeId", old: null, new: "4" },
      { field: "people[0].name", old: null, new: "Musa" },
      { field: "ratings[0].rating", old: "3", new: "4" },
      { field: "signatoryId", old: "2", new: "3" },
    ],
  ]);
  assert.deepEqual(was, { level: "Level 2 Written Warning", description: "Late three times", signatoryId: 2, people: [], ratings: [{ area: "Till", rating: 3, comment: "" }] });
  // an item that was taken out comes back
  assert.deepEqual(rewind({ items: ["a"] }, [[{ field: "items[1]", old: "b", new: null }]]), { items: ["a", "b"] });
});

test("every form's wording can be reworded, and the built-in wording is what it prints today", () => {
  for (const def of HR_FORMS) {
    const items = wordingItems(def);
    assert.ok(items.some((i) => i.key === "role.employer"), def.kind);
    assert.equal(new Set(items.map((i) => i.key)).size, items.length, `${def.kind}: no key twice`);
  }
  const outcome = defaultWording(HR_FORMS.find((f) => f.kind === "disciplinary_outcome")!);
  assert.match(outcome["notice.referral"]!, /CCMA within 30 days of the date of dismissal/);
});

const DB_URL = process.env.VERSIONS_TEST_DATABASE_URL ?? "";
const dbReady = /_test(\?|$)/.test(DB_URL);

describe("with a database", { skip: dbReady ? false : "set VERSIONS_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let base = "";
  let server: import("node:http").Server;
  let db: typeof import("../src/db.js");
  const ids: Record<string, number> = {};
  const jars: Record<string, string> = {};
  const PASSWORD = "Pass12345word";

  const call = async (who: string | null, method: string, path: string, body?: unknown) => {
    const isForm = body instanceof FormData;
    const r = await fetch(base + path, {
      method,
      headers: { ...(who ? { cookie: jars[who] } : {}), ...(body !== undefined && !isForm ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
    const buf = Buffer.from(await r.arrayBuffer());
    let json: Record<string, any> | null = null;
    try {
      json = JSON.parse(buf.toString("utf8"));
    } catch {
      json = null;
    }
    return { status: r.status, json, buf, type: r.headers.get("content-type") ?? "", cookie: r.headers.get("set-cookie"), jar: jarOf(r) };
  };
  const ok = (r: { status: number; json: Record<string, any> | null }) => assert.equal(r.status, 200, JSON.stringify(r.json));

  before(async () => {
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    await db.connect();
    const { hashPassword } = await import("../src/auth.js");
    const { authRouter } = await import("../src/routes/auth.js");
    const { documentsRouter } = await import("../src/documents.js");
    const { teamRouter, seedTemplates } = await import("../src/routes/team.js");
    const { contractsRouter } = await import("../src/routes/contracts.js");
    const { docsRouter } = await import("../src/docs/routes.js");
    const { versionsRouter } = await import("../src/docs/versionroutes.js");
    const { signingRouter } = await import("../src/routes/signing.js");
    const { registerHrForms } = await import("../src/hrforms/kinds.js");
    registerHrForms();
    await seedTemplates();

    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    app.use(sessionMiddleware);
    app.use("/api/auth", authRouter);
    app.use("/api/documents", requireUser, documentsRouter);
    app.use("/api/docs", docsRouter);
    app.use("/api", teamRouter);
    app.use("/api", contractsRouter);
    app.use("/api", versionsRouter);
    app.use("/api", signingRouter);
    app.use(errorHandler);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const hash = await hashPassword(PASSWORD);
    for (const role of ["senior_manager", "director", "hr_manager", "interviewer"] as Role[]) {
      ids[role] = (await db.one("insert into users (email, name, role, password_hash) values ($1, $2, $3, $4) returning id", [`${role}@puriflow.test`, `Test ${role}`, role, hash]))!.id;
      const r = await call(null, "POST", "/api/auth/login", { email: `${role}@puriflow.test`, password: PASSWORD });
      assert.equal(r.status, 200, `login ${role}`);
      jars[role] = r.jar;
    }
    ids.signatory = (await db.one(
      "insert into signatories (user_id, first_name, last_name, designation, initials) values ($1, 'Gugu', 'Michellin', 'Director', 'GM') returning id",
      [ids.director],
    ))!.id;
    ids.five = (await db.one("insert into employees (employee_no, first_name, last_name, job_title, days_per_week, start_date) values ('PF-001', 'Thabo', 'Mokoena', 'Sales Assistant', 5, '2026-01-05') returning id"))!.id;
    ids.six = (await db.one("insert into employees (employee_no, first_name, last_name, job_title, days_per_week, start_date) values ('PF-002', 'Lerato', 'Dube', 'Driver', 6, '2026-02-02') returning id"))!.id;
  });

  after(async () => {
    server?.close();
    await db?.close?.();
  });

  test("the supplied templates are version 1, and the letters fill in each person's annual leave", async () => {
    const list = await call("director", "GET", "/api/doc-templates");
    ok(list);
    const appt = list.json!.templates.find((t: any) => t.key === "letter-of-appointment");
    assert.equal(appt.final.version, 1);
    assert.equal(appt.draft, null);
    assert.equal(list.json!.forms.length, HR_FORMS.length);
    for (const [emp, days] of [
      [ids.five, "15 working days per year"],
      [ids.six, "18 working days (six-day week) per year"],
    ] as const) {
      const v = await call("director", "GET", `/api/employees/${emp}/letter-values`);
      ok(v);
      const doc = await call("director", "POST", "/api/letters/generate", { templateKey: "letter-of-appointment", employeeId: emp, values: v.json!.values });
      assert.equal(doc.status, 200);
      assert.ok(JSON.stringify(docxToBlocks(doc.buf)).includes(days), String(days));
    }
  });

  test("a template is changed in a draft, compared, previewed and finalised; letters use only the final version", async () => {
    // only someone with Settings changes templates
    assert.equal((await call("hr_manager", "POST", "/api/doc-templates/letter-of-employment/draft")).status, 403);
    const start = await call("director", "POST", "/api/doc-templates/letter-of-employment/draft");
    ok(start);
    assert.equal(start.json!.version, 2);
    assert.equal((await call("director", "POST", "/api/doc-templates/letter-of-employment/draft")).json!.existed, true, "one draft at a time");
    const d = await call("director", "GET", "/api/doc-templates/letter-of-employment");
    ok(d);
    assert.equal(d.json!.shown.status, "draft");
    const para = d.json!.shown.paragraphs.find((p: any) => /appropriate means of dispute resolution/.test(p.text));
    assert.ok(para);
    const edit = await call("director", "PATCH", "/api/doc-templates/letter-of-employment/draft", {
      base: d.json!.shown.updatedAt,
      edit: { op: "set", index: para.i, text: para.text.replace("appropriate means of dispute resolution", "fair and appropriate means of dispute resolution") },
    });
    ok(edit);
    // a stale editor doesn't overwrite it
    const stale = await call("director", "PATCH", "/api/doc-templates/letter-of-employment/draft", { base: d.json!.shown.updatedAt, edit: { op: "set", index: para.i, text: "x" } });
    assert.equal(stale.status, 409);
    const broken = await call("director", "PATCH", "/api/doc-templates/letter-of-employment/draft", { base: edit.json!.updatedAt, edit: { op: "set", index: para.i, text: "Signed by [Representative name" } });
    assert.equal(broken.status, 400);
    assert.match(broken.json!.error, /square bracket isn't closed/);

    // still the old wording for letters until it's finalised
    const vals = (await call("director", "GET", `/api/employees/${ids.five}/letter-values`)).json!.values;
    const before = await call("director", "POST", "/api/letters/generate", { templateKey: "letter-of-employment", employeeId: ids.five, values: vals });
    assert.doesNotMatch(bodyXml(before.buf), /fair and appropriate/);

    const cmp = await call("hr_manager", "GET", "/api/compare/template/letter-of-employment");
    ok(cmp);
    assert.deepEqual(cmp.json!.tabs, ["document"]);
    assert.equal(cmp.json!.before, "1");
    assert.equal(cmp.json!.after, "2");
    const changed = cmp.json!.lines.filter((l: any) => l.op !== "same");
    assert.equal(changed.length, 1);
    assert.ok(changed[0].parts.some((p: any) => p.op === "add" && /fair and/.test(p.text)));

    const pdf = await call("hr_manager", "GET", `/api/doc-templates/letter-of-employment/versions/draft/pdf?employee=${ids.six}`);
    assert.equal(pdf.status, 200);
    assert.match(pdf.type, /application\/pdf/);
    assert.equal(pdf.buf.subarray(0, 4).toString(), "%PDF");

    ok(await call("director", "POST", "/api/doc-templates/letter-of-employment/draft/finalise", { note: "Dispute wording" }));
    const after2 = await call("director", "POST", "/api/letters/generate", { templateKey: "letter-of-employment", employeeId: ids.five, values: vals });
    assert.match(bodyXml(after2.buf), /fair and appropriate means of dispute resolution/);
    const row = await db.one<{ origin: string }>("select origin from doc_templates where key = 'letter-of-employment'");
    assert.equal(row!.origin, "edited", "the supplied file no longer replaces it");
    const versions = (await db.q<{ version: number; status: string }>("select version, status from doc_template_versions where template_key = 'letter-of-employment' order by version")).rows;
    assert.deepEqual(versions, [
      { version: 1, status: "superseded" },
      { version: 2, status: "final" },
    ]);
  });

  test("an uploaded Word file is a draft: a new template can't be used until it's finalised", async () => {
    const fd = new FormData();
    fd.append("title", "Promotion Letter");
    fd.append("file", new Blob([template("employment-verification-letter")]), "promotion.docx");
    const up = await call("director", "POST", "/api/templates", fd);
    ok(up);
    assert.equal(up.json!.draft, true);
    const live = await call("director", "GET", "/api/templates");
    assert.ok(!live.json!.templates.some((t: any) => t.key === "promotion-letter"), "not on the letters page yet");
    assert.equal((await call("director", "POST", "/api/letters/generate", { templateKey: "promotion-letter", values: {} })).status, 404);
    ok(await call("director", "POST", "/api/doc-templates/promotion-letter/draft/finalise", {}));
    assert.ok((await call("director", "GET", "/api/templates")).json!.templates.some((t: any) => t.key === "promotion-letter"));
    // discarding a draft leaves the final as it was
    ok(await call("director", "POST", "/api/doc-templates/promotion-letter/draft"));
    ok(await call("director", "DELETE", "/api/doc-templates/promotion-letter/draft"));
    assert.equal((await call("director", "GET", "/api/doc-templates/promotion-letter")).json!.shown.status, "final");
  });

  test("a corrected letter is the next version of the one it corrects, and the two can be compared", async () => {
    const vals = (await call("director", "GET", `/api/employees/${ids.five}/letter-values`)).json!.values;
    const first = await call("director", "POST", "/api/letters/generate", { templateKey: "letter-of-appointment", employeeId: ids.five, values: { ...vals, "Job title": "Sales Asistant" }, saveToFile: true });
    assert.equal(first.status, 200);
    const recent = (await call("director", "GET", `/api/letters/recent?employee=${ids.five}`)).json!.letters;
    const original = recent.find((l: any) => l.template_key === "letter-of-appointment");
    // a correction must be the same letter, for the same person, and saved
    assert.equal((await call("director", "POST", "/api/letters/generate", { templateKey: "letter-of-employment", employeeId: ids.five, values: vals, saveToFile: true, corrects: original.id })).status, 400);
    assert.equal((await call("director", "POST", "/api/letters/generate", { templateKey: "letter-of-appointment", employeeId: ids.six, values: vals, saveToFile: true, corrects: original.id })).status, 400);
    const fix = await call("director", "POST", "/api/letters/generate", { templateKey: "letter-of-appointment", employeeId: ids.five, values: { ...vals, "Job title": "Sales Assistant" }, saveToFile: true, corrects: original.id, reason: "Spelling of the job title" });
    assert.equal(fix.status, 200);
    const now = (await call("director", "GET", `/api/letters/recent?employee=${ids.five}`)).json!.letters.filter((l: any) => l.family_id === original.family_id);
    assert.deepEqual(
      now.map((l: any) => [l.version, l.versions]),
      [
        [2, 2],
        [1, 2],
      ],
    );
    const cmp = await call("hr_manager", "GET", `/api/compare/letter/${now[0].id}`);
    ok(cmp);
    assert.deepEqual(
      cmp.json!.changes.map((c: any) => [c.label, c.old, c.new]),
      [["Job title", "Sales Asistant", "Sales Assistant"]],
    );
    assert.ok(cmp.json!.lines.some((l: any) => l.op === "change" && l.parts.some((p: any) => p.op === "add" && p.text === "Assistant")));
    assert.match(cmp.json!.points[1].label, /correction: Spelling of the job title/);
    // the letter as a PDF, to look at before opening the Word file
    const pdf = await call("hr_manager", "GET", `/api/letters/${now[0].id}/pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.buf.subarray(0, 4).toString(), "%PDF");
    // and the filed Word document too
    const docPdf = await call("hr_manager", "GET", `/api/documents/${now[0].document_id}/pdf`);
    assert.equal(docPdf.status, 200);
    assert.equal(docPdf.buf.subarray(0, 4).toString(), "%PDF");
  });

  test("a warning's corrections, before and after finalising, are all there to compare", async () => {
    const data = { level: "Level 1 Written Warning", date: "2026-10-10", location: "Fourways", signatoryId: ids.signatory, offenceCategory: "Absenteeism or late coming", description: "Late three times.", action: "Written warning" };
    const made = await call("director", "POST", "/api/docs/hr-documents", { kind: "written_warning", employeeId: ids.five, data });
    ok(made);
    const id = made.json!.document.id as number;
    const d1 = (await call("director", "GET", `/api/docs/hr-documents/${id}`)).json!;
    ok(await call("director", "PATCH", `/api/docs/hr-documents/${id}`, { data: { ...data, description: "Late four times in October." }, baseUpdatedAt: d1.document.updatedAt }));
    // before finalising: as first saved → now
    let cmp = await call("hr_manager", "GET", `/api/compare/form/${id}`);
    ok(cmp);
    assert.deepEqual(
      cmp.json!.points.map((p: any) => p.label),
      ["v1 · first saved", "v1 · correction 1 · now"],
    );
    assert.deepEqual(
      cmp.json!.changes.map((c: any) => [c.label, c.old, c.new]),
      [["Description / reason", "Late three times.", "Late four times in October."]],
    );
    ok(await call("director", "POST", `/api/docs/hr-documents/${id}/finalise`, {}));
    // after finalising: revise, correct, compare with the final
    const rev = await call("director", "POST", `/api/docs/hr-documents/${id}/revise`, { reason: "Wrong level" });
    ok(rev);
    const v2 = rev.json!.document.id as number;
    const d2 = (await call("director", "GET", `/api/docs/hr-documents/${v2}`)).json!;
    ok(await call("director", "PATCH", `/api/docs/hr-documents/${v2}`, { data: { ...d2.document.data, level: "Level 2 Written Warning" }, baseUpdatedAt: d2.document.updatedAt }));
    cmp = await call("hr_manager", "GET", `/api/compare/form/${v2}`);
    ok(cmp);
    assert.equal(cmp.json!.before, `${id}.1`, "the final version is what it's compared with");
    assert.deepEqual(
      cmp.json!.changes.map((c: any) => [c.label, c.old, c.new]),
      [["Warning", "Level 1 Written Warning", "Level 2 Written Warning"]],
    );
    assert.ok(cmp.json!.lines.some((l: any) => l.op === "change" && l.kind === "title"));
    // any two points: first saved against the corrected v2
    const any = await call("hr_manager", "GET", `/api/compare/form/${v2}?before=${id}.0&after=${v2}.1`);
    assert.equal(any.json!.changes.length, 2);
    // nobody outside HR sees warnings
    assert.equal((await call("interviewer", "GET", `/api/compare/form/${v2}`)).status, 403);
  });

  test("a form's wording is changed in a draft and used from when it's finalised; earlier documents keep theirs", async () => {
    const before = await call("director", "GET", "/api/form-wording/written_warning");
    ok(before);
    assert.equal(before.json!.shown, null);
    ok(await call("director", "POST", "/api/form-wording/written_warning/draft"));
    const d = await call("director", "GET", "/api/form-wording/written_warning");
    assert.equal((await call("director", "PUT", "/api/form-wording/written_warning/draft", { items: { "label.description": "  " } })).status, 400, "nothing is left blank");
    ok(await call("director", "PUT", "/api/form-wording/written_warning/draft", { items: { "label.description": "What happened", "role.employer": "For Puriflow" } }));
    const preview = await call("director", "GET", `/api/form-wording/written_warning/draft/pdf?employee=${ids.five}`);
    assert.equal(preview.status, 200);
    assert.equal(preview.buf.subarray(0, 4).toString(), "%PDF");
    assert.deepEqual((await call("hr_manager", "GET", "/api/form-wording/written_warning/labels")).json!.labels, {}, "not in use until finalised");
    ok(await call("director", "POST", "/api/form-wording/written_warning/draft/finalise", { note: "Plainer label" }));
    assert.deepEqual((await call("hr_manager", "GET", "/api/form-wording/written_warning/labels")).json!.labels, { "label.description": "What happened", "role.employer": "For Puriflow" });
    void d;

    const data = { level: "Level 1 Written Warning", date: "2026-10-12", location: "Fourways", signatoryId: ids.signatory, offenceCategory: "Absenteeism or late coming", description: "Late again.", action: "Written warning" };
    const made = await call("director", "POST", "/api/docs/hr-documents", { kind: "written_warning", employeeId: ids.six, data });
    const wid = made.json!.document.id as number;
    ok(await call("director", "POST", `/api/docs/hr-documents/${wid}/finalise`, {}));
    const row = await db.one<{ wording_version: number | null }>("select wording_version from hr_documents where id = $1", [wid]);
    assert.equal(row!.wording_version, 1);
    const cmp = await call("hr_manager", "GET", `/api/compare/form/${wid}`);
    assert.ok(cmp.json!.lines.some((l: any) => l.text === "What happened"), "the new label is printed");
    assert.ok(cmp.json!.lines.some((l: any) => l.kind === "sign" && l.text.startsWith("For Puriflow")));
    // the first warning was finalised with the built-in wording and still reads that way
    const old = (await db.one<{ id: number }>("select id from hr_documents where employee_id = $1 and version = 1 order by id limit 1", [ids.five]))!.id;
    const oldCmp = await call("hr_manager", "GET", `/api/compare/form/${old}?before=`);
    assert.ok(oldCmp.json!.lines.some((l: any) => l.text === "Description / reason"));
    const wcmp = await call("hr_manager", "GET", "/api/compare/wording/written_warning");
    assert.deepEqual(
      wcmp.json!.changes.map((c: any) => c.new),
      ["What happened", "For Puriflow"],
    );
  });

  test("protected details typed after the unlock ran out ask for it again; nothing is dropped quietly (the owner, 1 Nov 2026)", async () => {
    const made = await call("director", "POST", "/api/contracts", { employeeId: ids.six, templateKey: "contract-of-employment" });
    ok(made);
    const id = made.json!.id as number;
    await db.q("update sessions set sensitive_until = now() - interval '1 minute' where user_id = $1", [ids.director]);
    const locked = await call("director", "PUT", `/api/contracts/${id}`, { values: { "ID number": "9001015800087", "Cell number": "082 555 0103" } });
    assert.equal(locked.status, 403);
    assert.equal(locked.json!.locked, true, "the web app opens the unlock box");
    assert.notEqual((await call("director", "GET", `/api/contracts/${id}`)).json!.values["Cell number"], "082 555 0103", "nothing saved by halves");
    // without protected details it saves as before
    ok(await call("director", "PUT", `/api/contracts/${id}`, { values: { "Cell number": "082 555 0103" } }));
    ok(await call("director", "POST", "/api/auth/unlock", { password: PASSWORD }));
    ok(await call("director", "PUT", `/api/contracts/${id}`, { values: { "ID number": "9001015800087" } }));
    assert.equal((await call("director", "GET", `/api/contracts/${id}`)).json!.values["ID number"], "9001015800087");
  });

  // the owner, 10 Nov 2026: "when you create a file and fill in most of these details the app does not fill them here
  // when editing their profile"
  test("a contract's details go on the employee file: empty fields when it's saved, differences when HR chooses", async () => {
    const emp = (await db.one<{ id: number }>("insert into employees (employee_no, first_name, last_name, phone, job_title) values ('PF-T701', 'Lindiwe', 'Khoza', '082 111 0000', 'Driver') returning id"))!.id;
    ok(await call("director", "POST", "/api/auth/unlock", { password: PASSWORD }));
    const made = await call("director", "POST", "/api/contracts", { employeeId: emp, templateKey: "contract-of-employment" });
    ok(made);
    const id = made.json!.id as number;
    const has = new Set<string>((await call("director", "GET", `/api/contracts/${id}`)).json!.placeholders);
    assert.ok(has.has("ID number") && has.has("Cell number"), "the template asks for both");
    const values: Record<string, string> = { "ID number": "8001015009087", "Cell number": "082 999 0000" };
    if (has.has("Residential address")) values["Residential address"] = "12 Main Road, Fourways";
    if (has.has("Bank, account number, branch code")) values["Bank, account number, branch code"] = "FNB, 62123456789, 250655";
    const saved = await call("director", "PUT", `/api/contracts/${id}`, { values });
    ok(saved);
    assert.ok(saved.json!.addedToFile.includes("ID / passport number"), "an empty field is filled at once");
    if (has.has("Residential address")) assert.ok(saved.json!.addedToFile.includes("Residential address"));
    assert.ok(!saved.json!.addedToFile.includes("Cell number"), "a value already on the file isn't overwritten");
    let file = (await call("director", "GET", `/api/employees/${emp}`)).json!.employee;
    assert.equal(file.id_number, "8001015009087");
    assert.equal(file.date_of_birth?.slice(0, 10), "1980-01-01", "and the date of birth from it");
    assert.equal(file.phone, "082 111 0000");
    // the contract page offers the difference, and HR's choice copies it
    const shown = (await call("director", "GET", `/api/contracts/${id}`)).json!;
    assert.ok(shown.fileCanTake.includes("Cell number"));
    const copied = await call("director", "POST", `/api/contracts/${id}/to-file`, {});
    ok(copied);
    assert.deepEqual(copied.json!.addedToFile, ["Cell number"]);
    file = (await call("director", "GET", `/api/employees/${emp}`)).json!.employee;
    assert.equal(file.phone, "082 999 0000");
    assert.deepEqual(
      ((await call("director", "GET", `/api/contracts/${id}`)).json!.fileCanTake as string[]).filter((l) => l !== "Gross monthly salary"),
      [],
      "nothing left to copy",
    );
    // the file's history has each change, and says it came from the contract
    const hist = (await call("director", "GET", `/api/employees/${emp}/history`)).json!.changes as { field: string; from: string | null }[];
    assert.ok(["id_number", "phone"].every((f) => hist.some((r) => r.field === f && r.from === "from the contract")), JSON.stringify(hist));
    // an amount in the contract is never put on the file by saving it (the owner, 10 Nov 2026), only when HR chooses
    if (has.has("Amount")) {
      const paid = await call("director", "PUT", `/api/contracts/${id}`, { values: { Amount: "R5,000.00" } });
      ok(paid);
      assert.ok(!paid.json!.addedToFile.includes("Gross monthly salary"));
      assert.equal((await call("director", "GET", `/api/employees/${emp}`)).json!.employee.salary, null);
      assert.ok((await call("director", "GET", `/api/contracts/${id}`)).json!.fileCanTake.includes("Gross monthly salary"), "offered to copy");
    }
    // an ID number the file can't take stays on the contract, and says why; the contract is still saved
    const emp2 = (await db.one<{ id: number }>("insert into employees (employee_no, first_name, last_name) values ('PF-T702', 'Sizwe', 'Mahlangu') returning id"))!.id;
    const c2 = (await call("director", "POST", "/api/contracts", { employeeId: emp2, templateKey: "contract-of-employment" })).json!.id as number;
    const bad = await call("director", "PUT", `/api/contracts/${c2}`, { values: { "ID number": "8001015009088" } });
    ok(bad);
    assert.equal(bad.json!.changed > 0, true);
    assert.ok(bad.json!.refusedByFile.some((r: string) => /^ID \/ passport number: .*last digit/.test(r)), JSON.stringify(bad.json));
    assert.equal((await call("director", "GET", `/api/employees/${emp2}`)).json!.employee.id_number, null);
    // only HR can copy onto the file
    assert.equal((await call("interviewer", "POST", `/api/contracts/${c2}/to-file`, {})).status, 403);
  });

  test("send for signing: the employee's boxes in each copy, a record of each link, the signed copies filed (1 Nov 2026)", async () => {
    // the new-employee pack: a contract, the Duties & Responsibilities and the Letter of Employment
    const contract = await call("director", "POST", "/api/contracts", { employeeId: ids.six, templateKey: "contract-of-employment" });
    ok(contract);
    // prepared for signing before it's sent: the pages as they will go out, without the DRAFT mark (10 Nov 2026)
    {
      const { pdfText } = await import("../src/ai/documents.js");
      const asDraft = await call("director", "GET", `/api/contracts/${contract.json!.id}/pdf?sign=1`);
      const asSent = await call("director", "GET", `/api/contracts/${contract.json!.id}/pdf?sign=1&preview=sent`);
      assert.equal(asDraft.status, 200);
      assert.equal(asSent.status, 200);
      const draftText = (await pdfText(asDraft.buf)).text;
      const sentText = (await pdfText(asSent.buf)).text;
      assert.match(draftText, /DRAFT/);
      assert.doesNotMatch(sentText, /DRAFT/);
      assert.equal(sentText.replace(/\s+/g, " ").length > 200, true, "the whole contract");
    }
    const dr = await call("director", "POST", "/api/docs/hr-documents", {
      kind: "duties_responsibilities",
      employeeId: ids.six,
      data: { effectiveDate: "2026-11-01", position: "Driver", signatoryId: ids.signatory, sections: [{ title: "Deliveries", items: ["Deliver the day's orders on time"] }] },
    });
    ok(dr);
    ok(await call("director", "POST", `/api/docs/hr-documents/${dr.json!.document.id}/finalise`, {}));
    const vals = (await call("director", "GET", `/api/employees/${ids.six}/letter-values`)).json!.values;
    ok(await call("director", "POST", "/api/letters/generate", { templateKey: "letter-of-employment", employeeId: ids.six, values: vals, saveToFile: true }));

    // a contract with the employer's details still blank can't go out: the list says what to fill in first
    const before = await call("hr_manager", "GET", `/api/employees/${ids.six}/to-sign`);
    ok(before);
    const blank = before.json!.options.find((o: any) => o.kind === "contract");
    assert.ok(blank.missing.length > 0 && !blank.ticked);
    assert.ok(!blank.missing.some((m: string) => /ID number|address|tax|bank/i.test(m)), "the employee's own details aren't asked of HR");
    const placeholders: string[] = (await db.q("select placeholders from doc_templates where key = 'contract-of-employment'")).rows[0].placeholders;
    const employeeGives = /^(ID number|Residential address|Cell number|Email address|SARS tax number|Bank, account number, branch code|Place|Day|Month|YY|Employee initials|Representative signature)$|^Duty \d+$/;
    await db.q("update sessions set sensitive_until = now() + interval '10 minutes' where user_id = $1", [ids.director]);
    const repFields = /^(Representative name|Representative designation|Employer initials)$/;
    ok(
      await call("director", "PUT", `/api/contracts/${contract.json!.id}`, {
        representativeId: ids.signatory,
        values: Object.fromEntries(placeholders.filter((k) => !employeeGives.test(k) && !repFields.test(k)).map((k) => [k, `Test ${k}`])),
      }),
    );

    const opts = await call("hr_manager", "GET", `/api/employees/${ids.six}/to-sign`);
    ok(opts);
    assert.deepEqual(opts.json!.options.find((o: any) => o.kind === "contract").missing, [], "nothing left to fill in");
    const ticked = opts.json!.options.filter((o: any) => o.ticked).map((o: any) => o.kind).sort();
    assert.deepEqual(ticked, ["contract", "hrdoc", "letter"], "the contract, the D&R and the Letter of Employment are ticked");
    const pick = (kind: string) => opts.json!.options.find((o: any) => o.ticked && o.kind === kind);

    // each signing copy has the employee's signature and date boxes, with the labels Forms shows
    const urls = { contract: `/api/contracts/${pick("contract").refId}/pdf?sign=1`, hrdoc: `/api/docs/hr-documents/${pick("hrdoc").refId}/file/pdf?sign=1`, letter: `/api/letters/${pick("letter").refId}/pdf?sign=1` };
    const copies: Record<string, Buffer> = {};
    for (const [kind, url] of Object.entries(urls)) {
      await db.q("update sessions set sensitive_until = now() + interval '10 minutes' where user_id = $1", [ids.director]);
      const r = await call("director", "GET", url);
      assert.equal(r.status, 200, `${kind}: ${r.json?.error ?? ""}`);
      const pdf = r.buf.toString("latin1");
      assert.ok(pdf.includes("(Employee signature)") && pdf.includes("(Your signature)"), `${kind}: a signature box`);
      assert.ok(pdf.includes("(Date signed)"), `${kind}: a date box`);
      // their signature, its date and initials can't be left empty (the owner, 16 Nov 2026: "They need to put a
      // signing date"); details such as an ID number can be on file already
      const { PDFDocument } = await import("pdf-lib");
      const fields = (await PDFDocument.load(r.buf)).getForm().getFields();
      const must = fields.filter((f) => /signature|^Date|Initials/i.test(f.getName()));
      assert.ok(must.length >= 2 && must.every((f) => f.isRequired()), `${kind}: ${fields.map((f) => `${f.getName()}${f.isRequired() ? "*" : ""}`).join(", ")}`);
      copies[kind] = r.buf;
      // the ordinary PDF has no boxes
      const plain = await call("director", "GET", url.replace(/[?&]sign=1/, ""));
      assert.ok(!plain.buf.toString("latin1").includes("(Employee signature)"), `${kind}: only the signing copy has boxes`);
    }

    // the links made in the browser are recorded (sealed), then matched when the signed copies come back
    const items = (["contract", "hrdoc", "letter"] as const).map((kind, i) => ({
      kind,
      refId: pick(kind).refId,
      title: pick(kind).title,
      rid: `hr-test${i}abc`,
      linkId: `link${i}abcdef`,
      link: `https://puriflow-forms.onrender.com/?r=link${i}abcdef#k=${"k".repeat(43)}`,
    }));
    assert.equal((await call("interviewer", "POST", "/api/signing", { employeeId: ids.six, items })).status, 403, "only HR sends");
    assert.equal((await call("director", "POST", "/api/signing", { employeeId: ids.six, items: [{ ...items[0], link: "https://evil.example/x" }] })).status, 400);
    const sent = await call("director", "POST", "/api/signing", { employeeId: ids.six, items });
    ok(sent);
    assert.equal(sent.json!.sent.length, 3);
    assert.equal(sent.json!.sent[0].link.startsWith("https://puriflow-forms.onrender.com/?r="), true);
    assert.ok(!(await db.one<{ l: string }>("select link_enc as l from signing_items where rid = 'hr-test0abc'"))!.l.includes("puriflow-forms"), "the link is sealed at rest");
    const match = await call("hr_manager", "POST", "/api/signing/match", { rids: items.map((i) => i.rid) });
    ok(match);
    const m = Object.fromEntries(match.json!.items.map((x: any) => [x.kind, x]));
    assert.equal(m.contract.employee_id, ids.six);

    // the D&R's signed copy goes on the file; the letter's keeps the protection of the letter it came from
    const file = (kind: string, buf: Buffer) => {
      const fd = new FormData();
      fd.append("file", new Blob([new Uint8Array(buf)], { type: "application/pdf" }), "signed.pdf");
      return call("director", "POST", `/api/signing/${m[kind].id}/file`, fd);
    };
    const filed = await file("hrdoc", copies.hrdoc!);
    ok(filed);
    assert.equal((await db.one<{ category: string }>("select category from documents where id = $1", [filed.json!.documentId]))!.category, "duties");
    assert.equal((await file("hrdoc", copies.hrdoc!)).status, 409, "once");
    ok(await file("letter", copies.letter!));
    const letterSource = await db.one<{ s: boolean }>("select d.sensitive as s from generated_letters g join documents d on d.id = g.document_id where g.id = $1", [pick("letter").refId]);
    const letterSigned = await db.one<{ s: boolean }>("select d.sensitive as s from signing_items i join documents d on d.id = i.signed_document_id where i.id = $1", [m.letter.id]);
    assert.equal(letterSigned!.s, letterSource!.s);
    // a contract's signed copy marks it signed, with the copy, in the same step (the owner's review, 16 Nov 2026: the
    // two-step "Mark signed" dead-ended when its second step failed)
    const contractFiled = await file("contract", copies.contract!);
    ok(contractFiled);
    const signedNow = (await db.one<{ status: string; signed_document_id: number }>("select status, signed_document_id from employment_contracts where id = $1", [pick("contract").refId]))!;
    assert.deepEqual(signedNow, { status: "signed", signed_document_id: contractFiled.json!.documentId });
    assert.equal((await file("contract", copies.contract!)).status, 409, "once");
    const after = (await call("hr_manager", "GET", `/api/employees/${ids.six}/to-sign`)).json!;
    assert.ok(after.sent.every((s: any) => s.filed_at), "all three filed");
    assert.ok(!after.options.some((o: any) => o.kind === "contract" && o.refId === pick("contract").refId), "a signed contract isn't offered again");
  });

  test("a contract's corrections and versions compare detail by detail", async () => {
    const made = await call("director", "POST", "/api/contracts", { employeeId: ids.five, templateKey: "contract-of-employment" });
    ok(made);
    const id = made.json!.id as number;
    const c = (await call("director", "GET", `/api/contracts/${id}`)).json!;
    ok(await call("director", "PUT", `/api/contracts/${id}`, { values: { "Job title": "Senior Sales Assistant" }, expectedUpdatedAt: c.contract.updated_at }));
    const cmp = await call("hr_manager", "GET", `/api/compare/contract/${id}`);
    ok(cmp);
    assert.equal(cmp.json!.before, `${id}.0`);
    assert.ok(cmp.json!.changes.some((x: any) => x.label === "Job title" && x.new === "Senior Sales Assistant"));
    assert.ok(cmp.json!.lines.some((l: any) => l.op === "change"));

    // sent, then corrected as version 2: compared with v1 as sent, and v1 gains no extra point for it
    ok(await call("director", "POST", `/api/contracts/${id}/status`, { status: "sent" }));
    const v2 = await call("director", "POST", `/api/contracts/${id}/new-version`);
    ok(v2);
    const c2 = (await call("director", "GET", `/api/contracts/${v2.json!.id}`)).json!;
    ok(await call("director", "PUT", `/api/contracts/${v2.json!.id}`, { values: { "Job title": "Store Supervisor" }, expectedUpdatedAt: c2.contract.updated_at }));
    const cmp2 = await call("hr_manager", "GET", `/api/compare/contract/${v2.json!.id}`);
    ok(cmp2);
    assert.deepEqual(
      cmp2.json!.points.map((p: any) => p.label),
      ["v1 · first saved", "v1 · correction 1 · sent", "v2 · started", "v2 · correction 1 · draft"],
    );
    assert.equal(cmp2.json!.before, `${id}.1`);
    assert.deepEqual(
      cmp2.json!.changes.filter((x: any) => x.key === "Job title").map((x: any) => [x.old, x.new]),
      [["Senior Sales Assistant", "Store Supervisor"]],
    );
  });
});

test("the personnel file shows one copy per record: the contract on record and an update being prepared; an HR document's PDF", async () => {
  const { filesOutOfView, planUpdate, supersedeOnActivate } = await import("../../shared/team.js");
  const c = (id: number, status: string, version: number, supersedes: number | null, document_id: number | null, signed_document_id: number | null = null) => ({ id, employee_id: 1, status, version, supersedes, document_id, signed_document_id });
  // v1 sent and withdrawn, its update signed and in force, v2 being prepared
  const all = [c(1, "cancelled", 1, null, 11), c(2, "active", 1, 1, 21, 22), c(3, "draft", 2, 2, 31)];
  const hidden = filesOutOfView(all, [
    { status: "final", docx_document_id: 41, pdf_document_id: 42 },
    { status: "superseded", docx_document_id: 51, pdf_document_id: 52 },
    { status: "draft", docx_document_id: 61, pdf_document_id: null },
  ]);
  assert.deepEqual([...hidden].sort((a, b) => a - b), [11, 21, 41, 51, 52]);
  // Update: same number; a sent one is withdrawn; a newer draft opens instead
  assert.deepEqual(planUpdate([c(5, "sent", 3, null, null)], 5), { kind: "update", version: 3, withdraw: true });
  assert.deepEqual(planUpdate(all, 2), { kind: "open", id: 3 });
  // the corrected copy of v1 made active replaces the v1 signed before it (same number, earlier)
  assert.deepEqual(supersedeOnActivate([c(7, "signed", 1, null, null), c(8, "signed", 1, 7, null)], 8), [7]);
  assert.deepEqual(supersedeOnActivate([c(7, "signed", 1, null, null), c(8, "signed", 1, 7, null)], 7), [], "never the correction made after it");
});

// the owner, 22 Nov 2026: the AI's questions "far better than the scorecard … simultaneously integrated there … in a
// way that doesn't cause confusion or asking the same question twice"
test("the candidate's questions open the scorecard: same-topic pack questions give way, knock-outs stay, out of 100, undone exactly", async () => {
  const { withCandidatePart, withoutCandidatePart, sameTopic, inScorecard } = await import("../../shared/candidatepart.js");
  const { computeInterview } = await import("../../shared/interview.js");
  const q = (code: string, title: string, ask: string, extra: Record<string, unknown> = {}) => ({ code, title, ask, lookFors: [{ text: "x" }], redFlags: [], ...extra });
  const pack = {
    role: "retail-admin",
    title: "Retail Administrator",
    howToRun: [],
    scoringScale: [],
    probingGuide: [],
    consistencyChecks: [{ claim: "A2 says they balance the till daily", checkIn: "B1" }, { claim: "A1", checkIn: "B2" }],
    parts: [
      { code: "A", title: "Experience", tests: "x", minutes: 10, points: 40, questions: [q("A1", "Your last job", "Tell me about your last job."), q("A2", "Cash-up", "Walk me through your daily cash-up and what you do when the cash doesn't balance.")] },
      { code: "B", title: "Integrity", tests: "x", minutes: 10, points: 60, questions: [q("B1", "Honesty", "A colleague takes cash from the till.", { knockout: "Covers for theft" }), q("B2", "Stock", "How do you count stock?")] },
    ],
    knockoutRule: "x",
    decisionRules: [{ min: 70, decision: "Hire" as const }, { min: 0, decision: "Decline" as const }],
  };
  const asks = [
    { question: "Walk me through a cash-up that didn't balance: what did you do, step by step?", why: "Cash handling is the job", source: "summary" as const, points: ["Recounts", "Tells the supervisor"] },
    { question: "Walk me through a cash-up that did not balance and what you did.", why: "Same again from the CV", source: "cv" as const },
    { question: "What did you do during the six months in 2023 not on your CV?", why: "Gap on the CV", source: "cv" as const },
    { question: "Tell me about a colleague who takes cash from the till.", source: "cv" as const },
  ];
  assert.ok(sameTopic(asks[0]!.question, asks[1]!.question));
  const out = withCandidatePart(pack, asks);
  // first, starred, the summary's first, each once; none on a knock-out's topic
  assert.equal(out.parts[0]!.title, "From the CV");
  assert.deepEqual(out.parts[0]!.questions.map((x) => [x.code, x.star, x.ask.slice(0, 20)]), [["C1", true, "Walk me through a ca"], ["C2", true, "What did you do duri"]]);
  assert.deepEqual(out.parts[0]!.questions[0]!.lookFors.map((l) => l.text), ["Recounts", "Tells the supervisor"]);
  assert.equal(out.parts[0]!.questions[0]!.interviewerNote, "Why ask: Cash handling is the job");
  // the pack's cash-up question gives way (not asked twice); the knock-out stays; the check naming A2 goes
  assert.deepEqual(out.parts.find((p) => p.code === "A")!.questions.map((x) => x.code), ["A1"]);
  assert.deepEqual(out.parts.find((p) => p.code === "B")!.questions.map((x) => x.code), ["B1", "B2"]);
  assert.deepEqual(out.consistencyChecks.map((c) => c.checkIn), ["B2"]);
  // still out of 100: the part 14, the others scaled (40:60 of 86)
  assert.deepEqual(out.parts.map((p) => p.points), [14, 34, 52]);
  const all5 = Object.fromEntries(out.parts.flatMap((p) => p.questions.map((x) => [x.code, { score: 5 }])));
  assert.equal(computeInterview(out, all5).total, 100);
  // rebuilt from a newer reading: the pack comes back exactly first; and back again
  assert.deepEqual(withoutCandidatePart(out), { ...pack, consistencyChecks: [pack.consistencyChecks[1], pack.consistencyChecks[0]], totalMinutes: 20 });
  assert.deepEqual(withCandidatePart(out, asks), out);
  assert.deepEqual(withCandidatePart(out, []).parts.map((p) => p.code), ["A", "B"]);
  assert.deepEqual(inScorecard(out).length, 2);
  // saved somewhere without what it changed: rebuilt as one part, never two
  const stripped = { ...out, parts: out.parts.map(({ candidate: _c, ...p }) => p) };
  assert.equal(withCandidatePart(stripped, asks).parts.filter((p) => p.title === "From the CV").length, 1);
  assert.equal(withCandidatePart(stripped, asks).parts.reduce((n, p) => n + p.points, 0), 100);
  // the same thing asked in other words (the Retail Administrator pack, 22 Nov 2026): "did not" and "didn't", "cash-up"
  // and the way it's asked ("walk me through exactly … step by step") don't hide it; a question that only shares a word
  // or two with it isn't taken for it
  const ai = "Tell me about a cash-up that did not balance. Walk me through exactly what you did, step by step.";
  assert.ok(sameTopic(ai, "The cash-up that didn't balance Tell us about the last time a cash-up, bank reconciliation or payment check you were responsible for didn't balance. By how much, how did you find the cause, how long did it take, and what did you change?"));
  assert.ok(!sameTopic(ai, "Float How do you set up a till float?"));
  assert.ok(!sameTopic("You list stock counts as a skill but no role shows it. Where did you do stock counts, and how did you handle a variance?", "Variance What do you do when the count doesn't match the system?"));
  assert.ok(!sameTopic("What did you do during the six months in 2023?", "Why did you leave your last job?"));
});
