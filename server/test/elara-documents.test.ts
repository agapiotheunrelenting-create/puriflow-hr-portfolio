// Elara reads the files in an employee's personnel file (the owner, 10 Nov 2026: "Ai does not read info from employees
// contracts and documents please fix now"). With a scratch database: the list, the text of a Word file and a PDF, long
// files in parts, a scan given as pictures, and who may open what (the Documents tab's rules), with ID, tax and bank
// numbers taken out unless asked for and allowed. Needs ELARA_DOCS_TEST_DATABASE_URL: a scratch database ending in _test.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import pg from "pg";
import PDFDocument from "pdfkit";
import PizZip from "pizzip";
import type { Role, SessionUser } from "../src/auth.js";
import { config } from "../src/config.js";
import { fileTextFor, partsOf, PART_CHARS, runTool, type ToolContext } from "../src/elara/tools.js";
import { runTurn, type ElaraModel, type Meter } from "../src/elara/chat.js";

type Msg = Anthropic.Beta.Messages.BetaMessage;

const DB_URL = process.env.ELARA_DOCS_TEST_DATABASE_URL ?? "";
const dbReady = /_test(\?|$)/.test(DB_URL);

/** A Word file with these paragraphs (docxText reads word/document.xml). */
function docx(paragraphs: string[]) {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const zip = new PizZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file(
    "word/document.xml",
    `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs
      .map((p) => `<w:p><w:r><w:t>${esc(p)}</w:t></w:r></w:p>`)
      .join("")}</w:body></w:document>`,
  );
  return zip.generate({ type: "nodebuffer" }) as Buffer;
}

/** A PDF: text pages, or (scan) pages with only a drawing on them, like a picture of a page. */
function pdf(pages: string[], scan = false) {
  return new Promise<Buffer>((resolve) => {
    const d = new PDFDocument();
    const chunks: Buffer[] = [];
    d.on("data", (c: Buffer) => chunks.push(c));
    d.on("end", () => resolve(Buffer.concat(chunks)));
    pages.forEach((p, i) => {
      if (i) d.addPage();
      if (scan) d.rect(50, 50, 400, 600).fill("#dddddd");
      else d.fontSize(11).text(p);
    });
    d.end();
  });
}

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");

describe("Elara reads personnel files", { skip: dbReady ? false : "set ELARA_DOCS_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let db: typeof import("../src/db.js");
  const ids: Record<string, number> = {};
  const audits: { action: string; entity: string; id: number; detail?: Record<string, unknown> }[] = [];
  const as = (role: Role, unlocked = true): ToolContext => ({
    user: { id: ids[role], email: `${role}@puriflow.test`, name: `Test ${role}`, role, theme: "system", must_change_password: false, sensitive_until: unlocked ? new Date(Date.now() + 3600_000) : null } as SessionUser,
    audit: async (action, entity, id, detail) => void audits.push({ action, entity, id, detail }),
  });
  const run = async (ctx: ToolContext, name: string, input: unknown) => {
    const r = await runTool(ctx, name, input);
    assert.equal(r.isError, false, `${name} failed: ${r.content}`);
    return { ...JSON.parse(r.content), _files: r.files };
  };
  const refused = async (ctx: ToolContext, name: string, input: unknown) => {
    const r = await runTool(ctx, name, input);
    assert.equal(r.isError, true, `${name} should have been refused: ${r.content}`);
    return r.content;
  };

  before(async () => {
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    await db.connect();
    const { one } = db;
    const { saveDocument } = await import("../src/documents.js");
    for (const role of ["senior_manager", "director", "hr_manager", "finance_manager", "interviewer"] as Role[])
      ids[role] = (await one("insert into users (email, name, role, password_hash) values ($1, $2, $3, 'x') returning id", [`${role}@puriflow.test`, `Test ${role}`, role]))!.id;
    ids.nomvula = (await one("insert into employees (first_name, last_name, job_title, department, start_date) values ('Nomvula', 'Masondo', 'Driver', 'Operations', '2025-02-01') returning id"))!.id;
    ids.other = (await one("insert into employees (first_name, last_name, job_title, start_date) values ('Sipho', 'Ndlovu', 'Filler', '2025-05-01') returning id"))!.id;
    const save = (category: string, filename: string, data: Buffer, ownerId = ids.nomvula) =>
      saveDocument({ ownerType: "employee", ownerId, category, filename, mime: "", data, userId: ids.hr_manager });
    ids.contract = await save(
      "contract",
      "Contract of Employment - Nomvula Masondo.docx",
      docx([
        "CONTRACT OF EMPLOYMENT",
        "Employee: Nomvula Masondo, ID number 9001015009087.",
        "Remuneration: R12,500.00 per month, paid into account number 62123456789.",
        "Income tax number: 0123456789.",
        "Working hours: 07:30 to 16:30, Monday to Friday.",
        "Notice period: one calendar month after probation.",
      ]),
    );
    ids.duties = await save("duties", "Duties & Responsibilities - Nomvula Masondo.pdf", await pdf(["DUTIES AND RESPONSIBILITIES\nDeliver 20-litre bottles to customers on the route.\nCheck the vehicle every morning."]));
    ids.warning = await save("warning", "Written warning.docx", docx(["Written warning for late arrival on 3 Oct 2026."]));
    ids.id = await save("id", "ID - Nomvula.pdf", await pdf(["REPUBLIC OF SOUTH AFRICA identity document for Nomvula Masondo, born 1990."]));
    ids.scan = await save("appointment", "Letter of appointment (scan).pdf", await pdf(["", ""], true));
    ids.photo = await save("letter", "Letter (photo).png", PNG);
    ids.long = await save("supporting", "Policy handbook.docx", docx(Array.from({ length: 1800 }, (_, i) => `Clause ${i + 1}: the employee keeps the depot clean and safe at all times.`)));
    ids.candidateCv = (await one("insert into documents (owner_type, owner_id, category, filename, mime, size, sensitive, data) values ('candidate', 1, 'cv', 'cv.pdf', 'application/pdf', 1, false, '\\x00') returning id"))!.id;
    ids.oldDoc = (await one(
      "insert into documents (owner_type, owner_id, category, filename, mime, size, sensitive, data) values ('employee', $1, 'letter', 'old.doc', 'application/msword', 1, false, '\\x00') returning id",
      [ids.nomvula],
    ))!.id;
  });

  after(async () => {
    await db?.db()?.end();
  });

  test("employee_documents lists the personnel file newest first, and only what the role may open", async () => {
    const hr = await run(as("hr_manager"), "employee_documents", { employee_id: ids.nomvula });
    assert.equal(hr.files.length, 8);
    assert.equal(hr.files[0].document_id, ids.oldDoc);
    const contract = hr.files.find((f: { document_id: number }) => f.document_id === ids.contract);
    assert.deepEqual(Object.keys(contract).sort(), ["document_id", "file", "kind", "uploaded"]);
    assert.equal(contract.kind, "Contract");
    assert.equal(hr.files_link, `/team/${ids.nomvula}?tab=documents`);
    assert.equal(hr.restricted, undefined);
    // Finance: no warnings, no protected files; counted, not named
    const fin = await run(as("finance_manager"), "employee_documents", { employee_id: ids.nomvula });
    assert.deepEqual(fin.files.map((f: { document_id: number }) => f.document_id).sort(), [ids.contract, ids.duties, ids.scan, ids.photo, ids.long, ids.oldDoc].sort());
    assert.match(fin.restricted, /^2 more files not shown\. /);
    assert.doesNotMatch(fin.restricted, /Director|HR Manager|Senior Manager/);
    // HR with protected details locked: the ID document waits for the unlock
    const locked = await run(as("hr_manager", false), "employee_documents", { employee_id: ids.nomvula });
    assert.equal(locked.files.length, 7);
    assert.match(locked.restricted, /^1 more file not shown\. Locked right now: unlock/);
    // one kind
    const duties = await run(as("hr_manager"), "employee_documents", { employee_id: ids.nomvula, kind: "duties" });
    assert.deepEqual(duties.files.map((f: { kind: string }) => f.kind), ["Duties & Responsibilities"]);
    const none = await run(as("hr_manager"), "employee_documents", { employee_id: ids.other });
    assert.deepEqual(none.files, []);
    assert.equal(none.note, "No files in this personnel file yet.");
    // not for interviewers at all
    assert.match(await refused(as("interviewer"), "employee_documents", { employee_id: ids.nomvula }), /Not part of this person's access/);
  });

  test("employee_details points at the contract's file and the newest files", async () => {
    await db.q("insert into employment_contracts (employee_id, title, status, version, effective_date, document_id) values ($1, 'Contract of employment', 'active', 1, '2025-02-01', $2)", [ids.nomvula, ids.contract]);
    const e = await run(as("hr_manager"), "employee_details", { employee_id: ids.nomvula });
    assert.equal(e.contract.document_id, ids.contract);
    assert.equal(e.personnel_file.files.length, 8);
    assert.equal(e.personnel_file.files_link, `/team/${ids.nomvula}?tab=documents`);
    const fin = await run(as("finance_manager"), "employee_details", { employee_id: ids.nomvula });
    assert.equal(fin.personnel_file.files.length, 6);
    assert.match(fin.personnel_file.restricted, /^2 more files/);
  });

  test("read_document gives a Word contract's text, without ID, tax and bank numbers unless asked for", async () => {
    audits.length = 0;
    const r = await run(as("hr_manager"), "read_document", { document_id: ids.contract });
    assert.equal(r.employee.name, "Nomvula Masondo");
    assert.equal(r.kind, "Contract");
    assert.match(r.text, /Notice period: one calendar month after probation\./);
    assert.match(r.text, /Working hours: 07:30 to 16:30/);
    assert.match(r.text, /R12,500\.00 per month/, "HR sees pay");
    assert.doesNotMatch(r.text, /9001015009087|62123456789|0123456789/);
    assert.match(r.text, /\[ID number removed\]/);
    assert.match(r.text, /\[bank account removed\]/);
    assert.match(r.text, /\[tax number removed\]/);
    assert.match(r.taken_out, /include_private only if the person asks/);
    assert.equal(r.part, undefined);
    assert.deepEqual(audits.map((a) => a.action), ["elara.document_viewed"]);
    assert.equal(audits[0].detail?.documentId, ids.contract);
    // asked for, and allowed: all of it, logged
    audits.length = 0;
    const all = await run(as("hr_manager"), "read_document", { document_id: ids.contract, include_private: true });
    assert.match(all.text, /ID number 9001015009087/);
    assert.match(all.text, /account number 62123456789/);
    assert.equal(all.taken_out, undefined);
    assert.deepEqual(audits.map((a) => a.action), ["elara.document_viewed", "elara.viewed_sensitive"]);
    // asked for but locked, or not the role's: still taken out, and the reason given
    const locked = await run(as("hr_manager", false), "read_document", { document_id: ids.contract, include_private: true });
    assert.doesNotMatch(locked.text, /9001015009087/);
    assert.match(locked.taken_out, /Locked right now/);
    const fin = await run(as("finance_manager"), "read_document", { document_id: ids.contract, include_private: true });
    assert.doesNotMatch(fin.text, /9001015009087|62123456789/);
    assert.match(fin.text, /R12,500\.00/, "Finance sees pay");
    assert.match(fin.taken_out, /aren't part of this person's access/);
  });

  test("read_document gives a PDF's text", async () => {
    const r = await run(as("finance_manager"), "read_document", { document_id: ids.duties });
    assert.equal(r.kind, "Duties & Responsibilities");
    assert.match(r.text, /Deliver 20-litre bottles to customers on the route\.\nCheck the vehicle every morning\./);
    assert.equal(r._files, undefined);
  });

  test("a long file comes in parts", async () => {
    const one = await run(as("hr_manager"), "read_document", { document_id: ids.long });
    assert.match(one.part, /^1 of \d$/);
    const total = Number(one.part.split(" of ")[1]);
    assert.ok(total >= 3);
    assert.equal(one.next, "Part 2 has the rest.");
    assert.ok(one.text.length <= PART_CHARS);
    assert.match(one.text, /^Clause 1: /);
    // each part ends at a clause, and the next carries on from it
    const last = Number(one.text.trimEnd().split("\n").pop()!.match(/^Clause (\d+):/)![1]);
    const two = await run(as("hr_manager"), "read_document", { document_id: ids.long, part: 2 });
    assert.match(two.text, new RegExp(`^Clause ${last + 1}: `));
    const end = await run(as("hr_manager"), "read_document", { document_id: ids.long, part: total });
    assert.equal(end.next, undefined);
    assert.match(end.text, /Clause 1800: the employee keeps the depot clean and safe at all times\.$/);
    assert.match(await refused(as("hr_manager"), "read_document", { document_id: ids.long, part: total + 1 }), new RegExp(`only ${total} parts`));
    // and the result is never cut short on the way to Claude
    const raw = await runTool(as("hr_manager"), "read_document", { document_id: ids.long });
    assert.doesNotMatch(raw.content, /cut short/);
  });

  test("the Documents tab's rules: warnings for HR only, protected files once unlocked", async () => {
    assert.equal((await run(as("hr_manager"), "read_document", { document_id: ids.warning })).kind, "Written warning");
    const warn = await refused(as("finance_manager"), "read_document", { document_id: ids.warning });
    assert.equal(warn, "Warnings and disciplinary records aren't part of this person's access.");
    audits.length = 0;
    const id = await run(as("hr_manager"), "read_document", { document_id: ids.id });
    assert.match(id.text, /identity document for Nomvula Masondo/);
    assert.deepEqual(audits.map((a) => a.action), ["elara.document_viewed_sensitive"]);
    assert.match(await refused(as("hr_manager", false), "read_document", { document_id: ids.id }), /^Locked right now: unlock protected details/);
    assert.match(await refused(as("finance_manager"), "read_document", { document_id: ids.id }), /^Protected files .* aren't part of this person's access\.$/);
    // only employees' files, and never a candidate's through this door
    assert.match(await refused(as("hr_manager"), "read_document", { document_id: ids.candidateCv }), /No file with that number in a personnel file/);
    assert.match(await refused(as("hr_manager"), "read_document", { document_id: 999999 }), /No file with that number/);
    assert.match(await refused(as("hr_manager"), "read_document", { document_id: ids.oldDoc }), /old Word file \(\.doc\)/);
    assert.match(await refused(as("interviewer"), "read_document", { document_id: ids.contract }), /Not part of this person's access/);
  });

  test("a scan or a photo goes to Claude as the picture it is, only for a role that may see all of it", async () => {
    audits.length = 0;
    const scan = await run(as("hr_manager"), "read_document", { document_id: ids.scan });
    assert.equal(scan.kind, "Letter of appointment / employment");
    assert.match(scan.scan, /^A scan of 2 pages: read it from the picture\./);
    assert.equal(scan.text, undefined);
    assert.equal(scan._files.length, 1);
    assert.equal(scan._files[0].type, "document");
    assert.equal(scan._files[0].source.media_type, "application/pdf");
    assert.deepEqual(audits.map((a) => [a.action, a.detail?.scan]), [["elara.document_viewed", true]]);
    const photo = await run(as("senior_manager"), "read_document", { document_id: ids.photo });
    assert.equal(photo._files[0].type, "image");
    assert.equal(photo._files[0].source.media_type, "image/png");
    // nothing can be taken out of a picture: not while locked, not for Finance
    assert.match(await refused(as("hr_manager", false), "read_document", { document_id: ids.scan }), /scan .* Protected details are locked right now/);
    assert.match(await refused(as("finance_manager"), "read_document", { document_id: ids.scan }), /^This file is a scan .* It opens from the personnel file\.$/);
    // one question can't send more than about 20 MB of pictures
    const ctx = as("hr_manager");
    ctx.fileBytes = 20 * 1024 * 1024;
    assert.match(await refused(ctx, "read_document", { document_id: ids.scan }), /too many scans for one question/);
  });

  test("the answer loop sends a scan's pages with the look-up's result", async () => {
    const seen: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming[] = [];
    const replies: Msg[] = [
      { id: "m1", type: "message", role: "assistant", model: "x", stop_reason: "tool_use", stop_sequence: null, content: [{ type: "tool_use", id: "t1", name: "read_document", input: { document_id: ids.scan } }], usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Msg,
      { id: "m2", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", stop_sequence: null, content: [{ type: "text", text: "It starts on 1 Feb 2025.", citations: null }], usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Msg,
    ];
    const model: ElaraModel = async (params) => {
      seen.push(structuredClone(params));
      return replies.shift()!;
    };
    const ctx = as("hr_manager");
    const meter: Meter = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, model: null };
    const out = await runTurn({
      model,
      request: { model: "x", max_tokens: 100 } as never,
      messages: [{ role: "user", content: "When does Nomvula's appointment start?" }],
      runTool: (name, input) => runTool(ctx, name, input),
      signal: new AbortController().signal,
      meter,
    });
    assert.equal(out.text, "It starts on 1 Feb 2025.");
    const result = (seen[1].messages[2].content as Anthropic.Beta.Messages.BetaToolResultBlockParam[])[0];
    assert.equal(result.type, "tool_result");
    const content = result.content as { type: string }[];
    assert.deepEqual(content.map((b) => b.type), ["text", "document"]);
    assert.match((content[0] as { text: string }).text, /"scan":"A scan of 2 pages/);
  });
});

test("private numbers and amounts are taken out of a file's text", () => {
  const t = "ID number: 9001015009087. Account no: 1234 5678 90. Tax reference number 0123456789. Passport No A1234567. Pay R12 500,00 a month, or 3,000.00 rand.";
  const none = fileTextFor(t, { keepPrivate: false, keepAmounts: false });
  assert.equal(
    none.text,
    "ID number: [ID number removed]. [bank account removed]. [tax number removed]. [passport number removed]. Pay [amount removed] a month, or [amount removed].",
  );
  assert.deepEqual([...none.removed].sort(), ["amounts", "private"]);
  const all = fileTextFor(t, { keepPrivate: true, keepAmounts: true });
  assert.equal(all.text, t);
  assert.equal(all.removed.size, 0);
  // an ordinary contract line keeps its numbers
  const plain = "Clause 4.2: 15 working days' leave a year; notice of 4 weeks; hours 07:30 to 16:30.";
  assert.equal(fileTextFor(plain, { keepPrivate: false, keepAmounts: false }).text, plain);
});

test("long text is cut between paragraphs", () => {
  const text = ["a".repeat(30), "b".repeat(30), "c".repeat(30)].join("\n\n");
  assert.deepEqual(partsOf(text, 70), ["a".repeat(30) + "\n\n" + "b".repeat(30), "c".repeat(30)]);
  assert.deepEqual(partsOf("short", 70), ["short"]);
  // no break anywhere: a hard cut
  assert.deepEqual(partsOf("x".repeat(25), 10), ["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
});
