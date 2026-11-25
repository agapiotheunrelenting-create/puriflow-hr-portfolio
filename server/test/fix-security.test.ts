// Security fixes: protected details need the role AND a password unlock, access codes and
// referee contacts stay with HR, uploads are what they claim to be, failed sign-ins, cross-site
// requests, the careers form and the POPIA clean-up. Run: npm test. The database part runs only
// when SECURITY_TEST_DATABASE_URL points at a scratch database whose name ends in _test (it is
// wiped); otherwise it is skipped.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";
import { can, capsFor, effectiveCaps, isUnlocked, mayUnlock, protectedRefusal, protectedUnavailable, sessionMiddleware, requireUser, type Role, type SessionUser } from "../src/auth.js";
import { config } from "../src/config.js";
import { seal } from "../src/crypto.js";
import { crossSiteProblem } from "../src/csrf.js";
import { CATEGORIES, sealedReading, sniffMime, storedFilename, visibleExtract } from "../src/documents.js";
import { errorHandler, HttpError } from "../src/http.js";
import { ACCOUNT_LOCK_AT, FAIL_WINDOW_MS, nextFailure } from "../src/routes/auth.js";
import { sameJson } from "../src/routes/interviews.js";
import { nameKey, reapplyNote, scrubMarking, scrubScores } from "../src/routes/recruit.js";
import { lookupDetails } from "../src/routes/test.js";
import { EMPLOYEE_FIELDS, MASK, employeeFieldRestriction, maskChanges } from "../../shared/team.js";
import { jarOf } from "./cookies.js";

const NOW = Date.now();
const user = (role: Role, unlockedFor: number | null = null): SessionUser => ({
  id: 1,
  email: `${role}@puriflow.test`,
  name: "Test",
  role,
  theme: "system",
  must_change_password: false,
  sensitive_until: unlockedFor === null ? null : new Date(NOW + unlockedFor),
});

// ---------------------------------------------------------------- who sees protected details

test("protected details need the role and an unlocked session", () => {
  for (const role of ["senior_manager", "director", "hr_manager"] as Role[]) {
    assert.equal(mayUnlock(user(role)), true, role);
    assert.equal(can(user(role), "sensitive"), false, `${role} locked`);
    assert.equal(can(user(role, 10 * 60_000), "sensitive"), true, `${role} unlocked`);
    assert.equal(can(user(role, -1000), "sensitive"), false, `${role} unlock ran out`);
    // every other capability comes with the role, unlocked or not
    assert.equal(can(user(role), "team"), true);
  }
  for (const role of ["finance_manager", "interviewer"] as Role[]) {
    assert.equal(mayUnlock(user(role)), false, role);
    // even a session row that says "unlocked" gives nothing to these roles
    assert.equal(can(user(role, 10 * 60_000), "sensitive"), false, role);
  }
  assert.equal(can(undefined, "sensitive"), false);
  assert.equal(isUnlocked({ ...user("hr_manager"), sensitive_until: new Date(NOW + 60_000).toISOString() }), true);
});

test("the caps the web app sees leave out 'sensitive' while locked", () => {
  assert.ok(capsFor("hr_manager").includes("sensitive"));
  assert.ok(!effectiveCaps(user("hr_manager")).includes("sensitive"));
  assert.ok(effectiveCaps(user("hr_manager", 60_000)).includes("sensitive"));
  assert.deepEqual(effectiveCaps(user("hr_manager")), capsFor("hr_manager").filter((c) => c !== "sensitive"));
});

test("a refusal says 'unlock' only to roles that can unlock", () => {
  const locked = protectedRefusal(user("director"), "Only HR");
  assert.equal(locked.status, 403);
  assert.deepEqual(locked.extra, { locked: true });
  const role = protectedRefusal(user("finance_manager"), "Only HR");
  assert.equal(role.message, "Only HR");
  assert.equal(role.extra, undefined);
  assert.match(protectedUnavailable(user("hr_manager")), /unlock/i);
  assert.match(protectedUnavailable(user("interviewer")), /Not available to your role/);
});

test("the error handler passes the locked flag through", () => {
  let status = 0;
  let body: unknown;
  const res = { status: (s: number) => ((status = s), res), json: (b: unknown) => ((body = b), res) } as unknown as express.Response;
  errorHandler(new HttpError(403, "Locked", { locked: true }), {} as express.Request, res, () => {});
  assert.equal(status, 403);
  assert.deepEqual(body, { locked: true, error: "Locked" });
  // an extra upload field is the sender's mistake, not a server error
  errorHandler(Object.assign(new Error("Unexpected field"), { name: "MulterError", code: "LIMIT_UNEXPECTED_FILE" }), {} as express.Request, res, () => {});
  assert.equal(status, 400);
});

test("an AI set-up problem gives the fix to the Senior Manager and Directors, and tells others whom to ask", async () => {
  const { aiFailure } = await import("../src/ai.js");
  let body: { error?: string } = {};
  const res = { status: () => res, json: (b: { error?: string }) => ((body = b), res) } as unknown as express.Response;
  const as = (role: string) => ({ user: { role } }) as unknown as express.Request;
  const err = aiFailure(502, "auth", "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in Render (no spaces, the whole key).");
  errorHandler(err, as("senior_manager"), res, () => {});
  assert.match(body.error!, /ANTHROPIC_API_KEY/);
  errorHandler(err, as("hr_manager"), res, () => {});
  assert.equal(body.error, "The AI isn't available right now. Ask the Senior Manager or a Director to check AI features.");
  // a passing problem (busy, timed out) reads the same for everyone
  errorHandler(aiFailure(504, "timeout", "The AI took too long to answer. Please try again."), as("interviewer"), res, () => {});
  assert.equal(body.error, "The AI took too long to answer. Please try again.");
});

// ---------------------------------------------------------------- employee fields

test("date of birth and emergency contact are protected like the ID number", () => {
  assert.equal(employeeFieldRestriction("date_of_birth"), "sensitive");
  assert.equal(employeeFieldRestriction("emergency_contact"), "sensitive");
  assert.equal(employeeFieldRestriction("phone"), null);
  const masked = maskChanges([{ field: "date_of_birth", old: null, new: "1980-01-01" }], (c) => employeeFieldRestriction(c.field), { sensitive: false, pay: true });
  assert.equal(masked[0].new, MASK);
  assert.ok(Object.values(EMPLOYEE_FIELDS).filter((f) => f.restricted === "sensitive").length >= 6);
});

test("documents: CVs are open, ID and pay documents are protected, warnings are for HR only", () => {
  assert.equal(CATEGORIES.cv.sensitive, false);
  assert.equal(CATEGORIES.cv.hrOnly, undefined);
  for (const c of ["id", "certificate", "licence", "bank", "tax", "address", "payslip", "medical"]) assert.equal(CATEGORIES[c].sensitive, true, c);
  assert.equal(CATEGORIES.warning.sensitive, false);
  assert.equal(CATEGORIES.warning.hrOnly, true);
});

// ---------------------------------------------------------------- what the AI read

test("AI readings: address and identity only to an unlocked session", () => {
  const letter = { kind: "document", fullName: "A B", address: "12 Main Rd", phone: "082", idNumber: null, dateOfBirth: null };
  assert.equal(visibleExtract(letter, "letter", false)!.address, null);
  assert.equal(visibleExtract(letter, "letter", true)!.address, "12 Main Rd");
  assert.equal(visibleExtract(letter, "letter", false)!.phone, "082");
  // a plain-JSON ID number (from version 1) is never shown any more: it gets sealed at start-up
  const legacy = { kind: "document", fullName: "A B", idNumber: "8001015009087", dateOfBirth: "1980-01-01" };
  assert.equal(visibleExtract(legacy, "id", true)!.idNumber, null);
  const sealed = sealedReading(legacy, "id");
  assert.equal(sealed.idNumber, null);
  assert.equal(sealed.dateOfBirth, null);
  assert.ok(typeof sealed.sealedIdentity === "string");
  assert.doesNotMatch(JSON.stringify(sealed), /8001015009087/);
  assert.equal(visibleExtract(sealed, "id", true)!.idNumber, "8001015009087");
  assert.equal(visibleExtract(sealed, "id", false)!.idNumber, null);
  // anything but an ID document just loses them; a CV reading keeps its own shape
  assert.doesNotMatch(JSON.stringify(sealedReading({ kind: "document", idNumber: "8001015009087" }, "letter")), /8001|sealedIdentity":"/);
  assert.deepEqual(sealedReading({ kind: "cv", summary: "x", idNumber: "8001015009087" }, "cv"), { kind: "cv", summary: "x" });
});

// ---------------------------------------------------------------- uploads

test("uploads are recognised by their content, and the stored name matches it", () => {
  assert.equal(sniffMime(Buffer.from("%PDF-1.4\n...")), "application/pdf");
  assert.equal(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), "image/jpeg");
  assert.equal(sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
  assert.equal(sniffMime(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")])), "image/webp");
  assert.equal(sniffMime(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14])), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(sniffMime(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])), "application/msword");
  assert.equal(sniffMime(Buffer.from("<html><script>alert(1)</script></html>")), null);
  assert.equal(sniffMime(Buffer.alloc(0)), null);
  assert.equal(storedFilename("evil.html", "image/png"), "evil.png");
  assert.equal(storedFilename("C:\\Users\\me\\My CV.PDF", "application/pdf"), "My CV.pdf");
  assert.equal(storedFilename("photo.jpeg", "image/jpeg"), "photo.jpeg");
  assert.equal(storedFilename("scan", "application/pdf"), "scan.pdf");
  assert.equal(storedFilename("../../etc/passwd", "application/pdf"), "passwd.pdf");
  assert.ok(storedFilename(`${"x".repeat(400)}.pdf`, "application/pdf").endsWith(".pdf"));
});

// ---------------------------------------------------------------- signing in

test("failed sign-ins count in a rolling window and start again after a lock runs out", () => {
  const now = new Date(NOW);
  assert.deepEqual(nextFailure({ failed_logins: 0, last_failed_login_at: null, locked_until: null }, now), { fails: 1, lockedUntil: null });
  assert.equal(nextFailure({ failed_logins: 3, last_failed_login_at: new Date(NOW - 60_000), locked_until: null }, now).fails, 4);
  // failures older than the window no longer count
  assert.equal(nextFailure({ failed_logins: ACCOUNT_LOCK_AT - 1, last_failed_login_at: new Date(NOW - FAIL_WINDOW_MS - 1), locked_until: null }, now).fails, 1);
  // a lock that ran out: one typo doesn't lock again
  const after = nextFailure({ failed_logins: ACCOUNT_LOCK_AT, last_failed_login_at: new Date(NOW - 60_000), locked_until: new Date(NOW - 1000) }, now);
  assert.deepEqual(after, { fails: 1, lockedUntil: null });
  const locks = nextFailure({ failed_logins: ACCOUNT_LOCK_AT - 1, last_failed_login_at: new Date(NOW - 60_000), locked_until: null }, now);
  assert.equal(locks.fails, ACCOUNT_LOCK_AT);
  assert.ok(locks.lockedUntil && locks.lockedUntil.getTime() > NOW);
});

// ---------------------------------------------------------------- cross-site requests

test("changes are only accepted from the app's own pages", () => {
  const hosts = ["hr.puriflow.co.za"];
  const json = { "content-type": "application/json", "content-length": "2" };
  assert.equal(crossSiteProblem("GET", { "sec-fetch-site": "cross-site" }, hosts), null);
  assert.equal(crossSiteProblem("POST", { ...json, "sec-fetch-site": "same-origin" }, hosts), null);
  assert.match(crossSiteProblem("POST", { ...json, "sec-fetch-site": "cross-site" }, hosts)!, /another site/);
  assert.match(crossSiteProblem("POST", { ...json, "sec-fetch-site": "same-site" }, hosts)!, /another site/);
  assert.match(crossSiteProblem("DELETE", { origin: "https://evil.example" }, hosts)!, /another site/);
  assert.match(crossSiteProblem("POST", { origin: "null", ...json }, hosts)!, /another site/);
  assert.equal(crossSiteProblem("POST", { ...json, origin: "https://hr.puriflow.co.za" }, hosts), null);
  // a body the app never sends (a plain form or text) is refused even without Origin
  assert.match(crossSiteProblem("POST", { "content-type": "text/plain", "content-length": "3" }, hosts)!, /JSON/);
  assert.match(crossSiteProblem("POST", { "content-type": "application/x-www-form-urlencoded", "content-length": "3" }, hosts)!, /JSON/);
  assert.equal(crossSiteProblem("POST", { "content-type": "multipart/form-data; boundary=x", "content-length": "300" }, hosts), null);
  // Ask Elara's microphone posts the recording itself (Chrome and Android record webm, iPhones mp4)
  for (const t of ["audio/webm", "audio/webm;codecs=opus", "audio/mp4", "audio/ogg; codecs=opus"])
    assert.equal(crossSiteProblem("POST", { "sec-fetch-site": "same-origin", "content-type": t, "content-length": "5000" }, hosts), null, t);
  assert.match(crossSiteProblem("POST", { "sec-fetch-site": "cross-site", "content-type": "audio/webm", "content-length": "5000" }, hosts)!, /another site/);
  assert.match(crossSiteProblem("POST", { "content-type": "audio", "content-length": "3" }, hosts)!, /JSON/);
  assert.match(crossSiteProblem("POST", { "content-type": "application/jsonp", "content-length": "3" }, hosts)!, /JSON/);
  // a body-less DELETE from the app (or a script on the server) is fine
  assert.equal(crossSiteProblem("DELETE", {}, hosts), null);
});

// ---------------------------------------------------------------- careers and the test page

test("the test page gets only the fields it fills in", () => {
  assert.deepEqual(lookupDetails({ cvSummary: "AI says strong", yearsExperience: "8", currentEmployer: "AquaPure", secret: "x", qualification: 3 }), {
    yearsExperience: "8",
    currentEmployer: "AquaPure",
    qualification: "3",
  });
  assert.deepEqual(lookupDetails(null), { yearsExperience: "", currentEmployer: "", qualification: "" });
});

test("applying again: names compared loosely, earlier answers kept", () => {
  assert.equal(nameKey("Lerato", "Dube"), nameKey(" lerato ", "DUBE"));
  assert.equal(nameKey("Zoë", "van der Merwe"), nameKey("Zoe", "Van-der-Merwe"));
  assert.notEqual(nameKey("Mallory", "Attacker"), nameKey("Lerato", "Dube"));
  const note = reapplyNote("WhatsApp", [{ q: "Licence?", a: "Code 10" }, { q: "Notice?", a: "" }], "Still keen");
  assert.match(note, /^Applied again via WhatsApp/);
  assert.match(note, /Licence\?\nCode 10/);
  assert.doesNotMatch(note, /Notice\?/);
  assert.match(note, /Message: Still keen/);
});

// ---------------------------------------------------------------- interviews and POPIA

test("a completed scorecard is compared by value", () => {
  assert.equal(sameJson({ a: { score: 3, notes: "x" }, b: { score: 4 } }, { b: { score: 4 }, a: { notes: "x", score: 3 } }), true);
  assert.equal(sameJson({ a: { score: 3 } }, { a: { score: 4 } }), false);
  assert.equal(sameJson(null, {}), false);
});

test("the POPIA clean-up removes interview notes and markers' comments but keeps the marks", () => {
  assert.deepEqual(scrubScores({ A1: { score: 3, notes: "talked about her kids" }, A2: { score: 4 } }), { A1: { score: 3 }, A2: { score: 4 } });
  const marking = scrubMarking({
    "3": {
      auto: { marks: 1, max: 2 },
      manual: { marks: 2, note: "mentions her ID", ai: { marks: 2, reasoning: "Grace says", concerns: ["x"], lookForsFound: [1], knockout: false, at: "t" } },
    },
    "4": { auto: { marks: 1 } },
  });
  assert.doesNotMatch(JSON.stringify(marking), /mentions|Grace|concerns/);
  assert.equal((marking["3"] as { manual: { marks: number } }).manual.marks, 2);
  assert.deepEqual(marking["4"], { auto: { marks: 1 } });
});

// ---------------------------------------------------------------- with a database

const DB_URL = process.env.SECURITY_TEST_DATABASE_URL ?? "";
const dbReady = /_test(\?|$)/.test(DB_URL);

describe("with a database", { skip: dbReady ? false : "set SECURITY_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let base = "";
  let server: import("node:http").Server;
  let db: typeof import("../src/db.js");
  const ids: Record<string, number> = {};
  const jars: Record<string, string> = {};
  const PASSWORD = "Pass12345word";
  const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

  const call = async (who: string | null, method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, {
      method,
      headers: { ...(who ? { cookie: jars[who] } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: r.status, json: json as Record<string, any> | null, text, cookie: r.headers.get("set-cookie"), jar: jarOf(r), cookies: r.headers.getSetCookie() };
  };
  const unlock = (who: string) => call(who, "POST", "/api/auth/unlock", { password: PASSWORD });
  const lock = (who: string) => call(who, "POST", "/api/auth/lock", {});
  const audits = async (action: string) => Number((await db.one<{ n: number }>("select count(*)::int as n from audit_log where action = $1", [action]))!.n);

  before(async () => {
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    await db.connect();
    const { hashPassword } = await import("../src/auth.js");
    const { authRouter, usersRouter } = await import("../src/routes/auth.js");
    const { documentsRouter, saveDocument } = await import("../src/documents.js");
    const { teamRouter } = await import("../src/routes/team.js");
    const { candidatesRouter } = await import("../src/routes/candidates.js");
    const { pipelineRouter } = await import("../src/routes/pipeline.js");
    const { chatRouter } = await import("../src/routes/chat.js");
    const { interviewsRouter } = await import("../src/routes/interviews.js");
    const { searchRouter } = await import("../src/routes/search.js");
    const { knowledgeRouter } = await import("../src/knowledge/routes.js");
    const { recruitRouter } = await import("../src/routes/recruit.js");
    const { attemptsRouter } = await import("../src/routes/attempts.js");
    const { emailRouter } = await import("../src/routes/email.js");
    const { messagesRouter } = await import("../src/routes/messages.js");
    const { questionsRouter } = await import("../src/routes/questions.js");

    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    app.use(sessionMiddleware);
    app.use("/api/auth", authRouter);
    app.use("/api/users", usersRouter);
    app.use("/api/documents", requireUser, documentsRouter);
    app.use("/api", teamRouter);
    app.use("/api", candidatesRouter);
    app.use("/api", pipelineRouter);
    app.use("/api", chatRouter);
    app.use("/api/interviews", interviewsRouter);
    app.use("/api", searchRouter);
    app.use("/api", knowledgeRouter);
    app.use("/api", recruitRouter);
    app.use("/api", attemptsRouter);
    app.use("/api", emailRouter);
    app.use("/api", messagesRouter);
    app.use("/api", questionsRouter);
    app.use(errorHandler);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const hash = await hashPassword(PASSWORD);
    for (const role of ["senior_manager", "director", "hr_manager", "finance_manager", "interviewer"] as Role[]) {
      ids[role] = (await db.one("insert into users (email, name, role, password_hash) values ($1, $2, $3, $4) returning id", [`${role}@puriflow.test`, `Test ${role}`, role, hash]))!.id;
      const r = await call(null, "POST", "/api/auth/login", { email: `${role}@puriflow.test`, password: PASSWORD });
      assert.equal(r.status, 200, `login ${role}`);
      jars[role] = r.jar;
    }
    const roleId = (await db.one("insert into job_roles (slug, title, blueprint) values ('ops', 'Operations Manager', '{}') returning id"))!.id;
    ids.cand = (await db.one(
      "insert into candidates (first_name, last_name, phone, role_id, stage, id_number_enc) values ('Johan', 'Botha', '082 000 0104', $1, 'assessment_sent', $2) returning id",
      [roleId, seal("8505055800086")],
    ))!.id;
    await db.q(
      "insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint) values ($1, $2, 'ABCD-EFGH', 'remote', 'issued', 1, 60, '{}')",
      [ids.cand, roleId],
    );
    await db.q("insert into reference_checks (candidate_id, referee_name, phone, email) values ($1, 'Marlene Jacobs', '011 000 0211', 'm@example.com')", [ids.cand]);
    ids.emp = (await db.one(
      "insert into employees (first_name, last_name, bank_enc, id_number_enc, date_of_birth, emergency_contact) values ('Nomsa', 'Khumalo', $1, $2, '1988-05-05', 'Mother 082') returning id",
      [seal("FNB 6200 1234 567"), seal("8805055009081")],
    ))!.id;
    ids.idDoc = await saveDocument({ ownerType: "candidate", ownerId: ids.cand, category: "id", filename: "id.pdf", mime: "application/pdf", data: PDF });
    ids.cvDoc = await saveDocument({ ownerType: "candidate", ownerId: ids.cand, category: "cv", filename: "cv.pdf", mime: "application/pdf", data: PDF });
    ids.warning = await saveDocument({ ownerType: "employee", ownerId: ids.emp, category: "warning", filename: "warning.pdf", mime: "application/pdf", data: PDF });
  });

  after(() => {
    server?.close();
  });

  test("candidate ID number: masked while locked, shown (and recorded) once unlocked", async () => {
    const locked = await call("hr_manager", "GET", `/api/candidates/${ids.cand}`);
    assert.equal(locked.json!.candidate.id_number, "•••••••••••••");
    assert.equal(await audits("candidate.viewed_sensitive"), 0, "a masked view is not a protected view");
    assert.equal((await unlock("hr_manager")).status, 200);
    const open = await call("hr_manager", "GET", `/api/candidates/${ids.cand}`);
    assert.equal(open.json!.candidate.id_number, "8505055800086");
    assert.equal(await audits("candidate.viewed_sensitive"), 1);
    await lock("hr_manager");
    assert.equal((await call("hr_manager", "GET", `/api/candidates/${ids.cand}`)).json!.candidate.id_number, "•••••••••••••");
    const interviewer = await call("interviewer", "GET", `/api/candidates/${ids.cand}`);
    assert.equal(interviewer.json!.candidate.id_number, "•••••••••••••");
  });

  test("a candidate added in steps, and edited later: the ID number is typed in while locked, and only seeing it needs the unlock", async () => {
    // step 1 only ("Add later")
    const made = await call("hr_manager", "POST", "/api/candidates", { firstName: "Lerato", lastName: "Dlamini", phone: "082 000 0301" });
    assert.equal(made.status, 200);
    const cid = made.json!.id as number;
    // with an ID number while locked: added (typing it in shows nothing), stored sealed, shown masked
    const lockedAdd = await call("hr_manager", "POST", "/api/candidates", { firstName: "Sipho", lastName: "Ndlovu", phone: "082 000 0302", idNumber: "9001015800088" });
    assert.equal(lockedAdd.status, 200);
    const sipho = lockedAdd.json!.id as number;
    const sealedAdd = (await db.one<{ id_number_enc: string }>("select id_number_enc from candidates where id = $1", [sipho]))!.id_number_enc;
    assert.ok(sealedAdd && !sealedAdd.includes("9001015800088"), "stored sealed");
    assert.equal((await call("hr_manager", "GET", `/api/candidates/${sipho}`)).json!.candidate.id_number, "•••••••••••••", "still hidden while locked");
    // edited later: background details and contact
    const edit = await call("hr_manager", "PATCH", `/api/candidates/${cid}`, {
      email: "lerato@example.com",
      details: { yearsExperience: "4", currentEmployer: "Clicks", qualification: "Matric" },
    });
    assert.equal(edit.status, 200);
    const row = await db.one<{ email: string; details: Record<string, string>; id_number_enc: string | null }>("select email, details, id_number_enc from candidates where id = $1", [cid]);
    assert.equal(row!.email, "lerato@example.com");
    assert.deepEqual(row!.details, { yearsExperience: "4", currentEmployer: "Clicks", qualification: "Matric" });
    // the ID number: typed in while locked, refused by role for an interviewer, seen only once unlocked
    assert.equal((await call("hr_manager", "PATCH", `/api/candidates/${cid}`, { idNumber: "9203045800084" })).status, 200);
    assert.equal((await call("interviewer", "PATCH", `/api/candidates/${cid}`, { idNumber: "9203045800089" })).status, 403);
    const sealed = (await db.one<{ id_number_enc: string }>("select id_number_enc from candidates where id = $1", [cid]))!.id_number_enc;
    assert.ok(sealed && !sealed.includes("9203045800084"), "stored sealed");
    assert.equal((await call("hr_manager", "GET", `/api/candidates/${cid}`)).json!.candidate.id_number, "•••••••••••••");
    await unlock("hr_manager");
    assert.equal((await call("hr_manager", "GET", `/api/candidates/${cid}`)).json!.candidate.id_number, "9203045800084");
    // the audit names the fields changed, never the number
    const log = await db.one<{ detail: unknown }>("select detail from audit_log where action = 'candidate.updated' and entity_id = $1 order by id desc limit 1", [String(cid)]);
    assert.doesNotMatch(JSON.stringify(log!.detail), /9203045800084/);
    await lock("hr_manager");
    // a new employee's ID and personal details are typed in while locked too; finance can't add them at all
    const emp = await call("hr_manager", "POST", "/api/employees", { firstName: "Zanele", lastName: "Mthembu", idNumber: "9506065800085", address: "4 Oak St" });
    assert.equal(emp.status, 200);
    const e = await db.one<{ id_number_enc: string; address_enc: string }>("select id_number_enc, address_enc from employees where id = $1", [emp.json!.id]);
    assert.ok(e!.id_number_enc && !e!.id_number_enc.includes("9506065800085"));
    assert.equal((await call("hr_manager", "GET", `/api/employees/${emp.json!.id}`)).json!.employee.id_number, MASK);
    assert.equal((await call("finance_manager", "POST", "/api/employees", { firstName: "X", lastName: "Y", idNumber: "1" })).status, 403);
  });

  test("a candidate's address: added with them, stored sealed, shown on their page, edited safely, cleared when anonymised", async () => {
    const made = await call("hr_manager", "POST", "/api/candidates", { firstName: "Thandi", lastName: "Mokoena", phone: "082 000 0310", address: "12 Main Rd, Fourways, 2191" });
    assert.equal(made.status, 200);
    const cid = made.json!.id as number;
    const stored = (await db.one<{ address_enc: string }>("select address_enc from candidates where id = $1", [cid]))!.address_enc;
    assert.ok(stored && !stored.includes("Main Rd"), "stored sealed");
    // contact information like the cell number: no unlock needed, and interviewers see it too
    assert.equal((await call("hr_manager", "GET", `/api/candidates/${cid}`)).json!.candidate.address, "12 Main Rd, Fourways, 2191");
    assert.equal((await call("interviewer", "GET", `/api/candidates/${cid}`)).json!.candidate.address, "12 Main Rd, Fourways, 2191");
    assert.equal((await call("hr_manager", "GET", `/api/candidates/${cid}`)).json!.candidate.address_enc, undefined, "the sealed value never leaves the server");
    // edited from a window that showed the old address; a window that showed something else is refused
    assert.equal((await call("hr_manager", "PATCH", `/api/candidates/${cid}`, { address: "4 Oak St, Bryanston", was: { address: "12 Main Rd, Fourways, 2191" } })).status, 200);
    assert.equal((await call("hr_manager", "PATCH", `/api/candidates/${cid}`, { address: "9 Elm Ave", was: { address: "12 Main Rd, Fourways, 2191" } })).status, 409);
    assert.equal((await call("hr_manager", "GET", `/api/candidates/${cid}`)).json!.candidate.address, "4 Oak St, Bryanston");
    // too long is refused rather than cut short
    assert.equal((await call("hr_manager", "PATCH", `/api/candidates/${cid}`, { address: "x".repeat(301) })).status, 400);
    // "" clears it; a candidate added without one has none
    assert.equal((await call("hr_manager", "PATCH", `/api/candidates/${cid}`, { address: "" })).status, 200);
    assert.equal((await call("hr_manager", "GET", `/api/candidates/${cid}`)).json!.candidate.address, null);
    // anonymising an unsuccessful applicant takes it away
    await call("hr_manager", "PATCH", `/api/candidates/${cid}`, { address: "4 Oak St, Bryanston" });
    const { anonymiseCandidate } = await import("../src/routes/recruit.js");
    await anonymiseCandidate(cid);
    assert.equal((await db.one<{ address_enc: string | null }>("select address_enc from candidates where id = $1", [cid]))!.address_enc, null);
  });

  test("Delete candidate: everything about them goes, never once they have an employee file", async () => {
    const made = await call("hr_manager", "POST", "/api/candidates", { firstName: "Test", lastName: "Applicant", phone: "082 000 0399", idNumber: "9909095800085" });
    const cid = made.json!.id as number;
    await db.q("insert into candidate_notes (candidate_id, body) values ($1, 'Test note')", [cid]);
    await db.q("insert into reference_checks (candidate_id, referee_name, phone) values ($1, 'Ref Person', '011 000 0000')", [cid]);
    const { saveDocument } = await import("../src/documents.js");
    await saveDocument({ ownerType: "candidate", ownerId: cid, category: "cv", filename: "cv.pdf", mime: "application/pdf", data: PDF });
    await db.q("insert into chat_messages (channel, user_id, body, candidate_id) values ('hiring', $1, 'Is this one real?', $2)", [ids.hr_manager, cid]);
    // not for interviewers or finance
    assert.equal((await call("interviewer", "DELETE", `/api/candidates/${cid}`)).status, 403);
    assert.equal((await call("finance_manager", "DELETE", `/api/candidates/${cid}`)).status, 403);
    const del = await call("hr_manager", "DELETE", `/api/candidates/${cid}`);
    assert.equal(del.status, 200);
    assert.ok(!(await db.one("select 1 from candidates where id = $1", [cid])));
    for (const t of ["candidate_notes", "reference_checks", "candidate_stage_history"])
      assert.equal(Number((await db.one(`select count(*)::int as n from ${t} where candidate_id = $1`, [cid]))!.n), 0, t);
    assert.equal(Number((await db.one("select count(*)::int as n from documents where owner_type = 'candidate' and owner_id = $1", [cid]))!.n), 0);
    const chat = await db.one<{ body: string; candidate_id: number | null; removed_at: string | null }>(
      "select body, candidate_id, removed_at from chat_messages where body = '' and removed_at is not null order by id desc limit 1",
    );
    assert.equal(chat!.candidate_id, null);
    const log = await db.one<{ detail: unknown; user_id: number }>("select detail, user_id from audit_log where action = 'candidate.deleted' and entity_id = $1", [String(cid)]);
    assert.equal(log!.user_id, ids.hr_manager, "who deleted them is kept");
    assert.doesNotMatch(JSON.stringify(log!.detail), /Test|Applicant|9909/);
    assert.equal((await call("hr_manager", "DELETE", `/api/candidates/${cid}`)).status, 404);
    // someone with an employee file keeps their hiring record
    const hired = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, stage) values ('Hired', 'Person', 'hired') returning id"))!.id;
    await db.q("insert into employees (first_name, last_name, candidate_id) values ('Hired', 'Person', $1)", [hired]);
    assert.equal((await call("hr_manager", "DELETE", `/api/candidates/${hired}`)).status, 409);
  });

  test("an online interview needs its meeting link, and keeps where it's held", async () => {
    const tpl = (await db.one<{ id: number }>("insert into interview_templates (role_slug, key, title, body) values ('ops', 'ops-online', 'Ops', '{}') returning id"))!.id;
    const at = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const cand = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, stage) values ('Lindiwe', 'Mabaso', '082 000 0401', 'shortlisted') returning id"))!.id;
    const book = (body: Record<string, unknown>) => call("hr_manager", "POST", "/api/interviews", { candidateId: cand, templateId: tpl, scheduledAt: at, ...body });
    const noLink = await book({ mode: "online", platform: "Zoom", location: "Fourways" });
    assert.equal(noLink.status, 400);
    assert.match(noLink.json!.error, /meeting link/);
    const ok = await book({ mode: "online", platform: "Microsoft Teams", location: "https://teams.microsoft.com/l/meetup-join/abc" });
    assert.equal(ok.status, 200);
    const row = await db.one<{ mode: string; platform: string; location: string }>("select mode, platform, location from interviews where id = $1", [ok.json!.id]);
    assert.deepEqual([row!.mode, row!.platform, row!.location], ["online", "Microsoft Teams", "https://teams.microsoft.com/l/meetup-join/abc"]);
    // moved to the office: in person, and the platform goes
    const moved = await call("hr_manager", "POST", `/api/interviews/${ok.json!.id}/reschedule`, { scheduledAt: at, mode: "in_person", location: "Puriflow office, Fourways" });
    assert.equal(moved.status, 200);
    const after = await db.one<{ mode: string; platform: string | null; location: string }>("select mode, platform, location from interviews where id = $1", [ok.json!.id]);
    assert.deepEqual([after!.mode, after!.platform, after!.location], ["in_person", null, "Puriflow office, Fourways"]);
    // the candidate's page has what the invitation needs
    const page = await call("hr_manager", "GET", `/api/candidates/${cand}`);
    assert.ok(page.json!.interviews.some((i: { mode: string }) => i.mode === "in_person"));
  });

  test("one booking at a time: booking again is refused (move it instead), and the timeline keeps the first time and each move", async () => {
    const tpl = (await db.one<{ id: number }>("insert into interview_templates (role_slug, key, title, body) values ('ops', 'ops-once', 'Ops', '{}') returning id"))!.id;
    const cand = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, stage) values ('Sizwe', 'Khoza', '082 000 0402', 'shortlisted') returning id"))!.id;
    const first = await call("hr_manager", "POST", "/api/interviews", { candidateId: cand, templateId: tpl, scheduledAt: "2026-11-02T08:00:00.000Z" });
    assert.equal(first.status, 200);
    // two quick taps, or "Schedule interview" again to change the day: only ever one booking
    const [a, b] = await Promise.all([
      call("hr_manager", "POST", "/api/interviews", { candidateId: cand, templateId: tpl, scheduledAt: "2026-11-01T08:00:00.000Z" }),
      call("hr_manager", "POST", "/api/interviews", { candidateId: cand, templateId: tpl }),
    ]);
    assert.deepEqual([a.status, b.status], [409, 409]);
    assert.match(a.json!.error, /booked for Mon, 02 Nov, 10:00\. To change the day or time, use Reschedule/);
    assert.match(b.json!.error, /Start scorecard/);
    assert.equal(Number((await db.one<{ n: number }>("select count(*)::int as n from interviews where candidate_id = $1", [cand]))!.n), 1);
    // moved: the same booking, at the new time
    assert.equal((await call("hr_manager", "POST", `/api/interviews/${first.json!.id}/reschedule`, { scheduledAt: "2026-11-03T12:30:00.000Z" })).status, 200);
    const rows = await db.one<{ n: number; at: Date }>("select count(*)::int as n, max(scheduled_at) as at from interviews where candidate_id = $1", [cand]);
    assert.equal(rows!.n, 1);
    assert.equal(new Date(rows!.at).toISOString(), "2026-11-03T12:30:00.000Z");
    const tl = (await call("hr_manager", "GET", `/api/candidates/${cand}/timeline`)).json!.items.filter((i: { kind: string }) => i.kind === "interview");
    const titles = tl.map((i: { title: string }) => i.title);
    assert.ok(titles.includes("Interview booked for Mon, 02 Nov, 10:00"), titles.join(" | "));
    assert.ok(titles.includes("Interview moved to Tue, 03 Nov, 14:30"), titles.join(" | "));
    assert.equal(tl.find((i: { title: string }) => i.title.startsWith("Interview moved"))!.detail, "Was Mon, 02 Nov, 10:00");
    // once it's cancelled, a new one can be booked
    assert.equal((await call("hr_manager", "POST", `/api/interviews/${first.json!.id}/cancel`, { reason: "Candidate asked" })).status, 200);
    assert.equal((await call("hr_manager", "POST", "/api/interviews", { candidateId: cand, templateId: tpl, scheduledAt: "2026-11-05T08:00:00.000Z" })).status, 200);
  });

  test("a cell number finds the candidate however it's typed, in the list and the search at the top", async () => {
    const cid = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone) values ('Nandi', 'Digits', '082 000 7788') returning id"))!.id;
    for (const typed of ["0820007788", "082 000 7788", "+27 82 000 7788", "27820007788", "0007788"]) {
      const list = await call("hr_manager", "GET", `/api/candidates?q=${encodeURIComponent(typed)}`);
      assert.ok(list.json!.candidates.some((c: { id: number }) => c.id === cid), `list: ${typed}`);
      const top = await call("hr_manager", "GET", `/api/search?q=${encodeURIComponent(typed)}`);
      assert.ok(top.json!.candidates.some((c: { id: number }) => c.id === cid), `search: ${typed}`);
    }
    assert.ok(!(await call("hr_manager", "GET", "/api/candidates?q=0839999999")).json!.candidates.some((c: { id: number }) => c.id === cid));
  });

  test("someone leaves: every open contract ends with its history; undoing it brings them back", async () => {
    const emp = (await db.one<{ id: number }>("insert into employees (first_name, last_name) values ('Leaving', 'Person') returning id"))!.id;
    const add = async (status: string, version: number) =>
      (await db.one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version) values ($1, 'Contract of Employment', $2, $3) returning id", [emp, status, version]))!.id;
    const inForce = await add("active", 1);
    const offered = await add("sent", 2);
    const old = await add("superseded", 0);
    const r = await call("hr_manager", "POST", `/api/employees/${emp}/end`, { status: "left", endDate: "2026-09-30", reason: "Resigned" });
    assert.equal(r.status, 200);
    const st = async (id: number) => (await db.one<{ status: string }>("select status from employment_contracts where id = $1", [id]))!.status;
    assert.deepEqual([await st(inForce), await st(offered), await st(old)], ["ended", "ended", "superseded"]);
    const last = async (id: number) =>
      (await db.one<{ from_status: string; to_status: string; note: string }>(
        "select from_status, to_status, note from contract_events where contract_id = $1 order by id desc limit 1",
        [id],
      ))!;
    const ev = await last(inForce);
    assert.deepEqual([ev.from_status, ev.to_status], ["active", "ended"]);
    assert.equal(ev.note, "Left on 30 September 2026: Resigned");
    // saving "Has left" again (a changed date) doesn't add a second ending
    assert.equal((await call("hr_manager", "POST", `/api/employees/${emp}/end`, { status: "left", endDate: "2026-09-28", reason: "Resigned" })).status, 200);
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from contract_events where contract_id = $1 and to_status = 'ended'", [inForce]))!.n, 1);
    // a mistake, undone: each returns to what it was
    assert.equal((await call("hr_manager", "POST", `/api/employees/${emp}/end`, { status: "active" })).status, 200);
    assert.deepEqual([await st(inForce), await st(offered), await st(old)], ["active", "sent", "superseded"]);
    assert.deepEqual([(await last(inForce)).from_status, (await last(inForce)).to_status], ["ended", "active"]);
    // on notice: nothing ends yet
    const stay = (await db.one<{ id: number }>("insert into employees (first_name, last_name) values ('Notice', 'Person') returning id"))!.id;
    const k = (await db.one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version) values ($1, 'Contract', 'active', 1) returning id", [stay]))!.id;
    assert.equal((await call("hr_manager", "POST", `/api/employees/${stay}/end`, { status: "notice", endDate: "2026-12-31", reason: "Resigned" })).status, 200);
    assert.equal(await st(k), "active");
    // "has left" with a last day still to come is refused: that is notice, and nothing ends
    const early = await call("hr_manager", "POST", `/api/employees/${stay}/end`, { status: "left", endDate: "2099-01-31", reason: "Resigned" });
    assert.equal(early.status, 400);
    assert.match(early.json!.error, /still to come: choose Serving notice/);
    assert.equal(await st(k), "active");
  });

  test("a leave record can be changed, and the change is recorded", async () => {
    const add = await call("hr_manager", "POST", `/api/employees/${ids.emp}/leave`, { type: "annual", startDate: "2026-10-05", endDate: "2026-10-06", days: 2 });
    assert.equal(add.status, 200);
    const leaveId = (await db.one<{ id: number }>("select id from leave_records where employee_id = $1 order by id desc limit 1", [ids.emp]))!.id;
    const bad = await call("hr_manager", "PUT", `/api/leave/${leaveId}`, { type: "annual", startDate: "2026-10-09", endDate: "2026-10-05", days: 1 });
    assert.equal(bad.status, 400);
    assert.equal((await call("interviewer", "PUT", `/api/leave/${leaveId}`, { type: "sick", startDate: "2026-10-05", endDate: "2026-10-05", days: 1 })).status, 403);
    const ok = await call("hr_manager", "PUT", `/api/leave/${leaveId}`, { type: "sick", startDate: "2026-10-05", endDate: "2026-10-05", days: 1, note: "Doctor's note" });
    assert.equal(ok.status, 200);
    const row = await db.one<{ type: string; days: string; note: string }>("select type, days, note from leave_records where id = $1", [leaveId]);
    assert.deepEqual([row!.type, Number(row!.days), row!.note], ["sick", 1, "Doctor's note"]);
    assert.equal(await audits("leave.changed"), 1);
    assert.equal((await call("hr_manager", "PUT", "/api/leave/999999", { type: "sick", startDate: "2026-10-05", endDate: "2026-10-05", days: 1 })).status, 404);
  });

  test("leave: the same days can't be recorded twice, and the days must fit the dates", async () => {
    const emp = (await db.one<{ id: number }>("insert into employees (first_name, last_name, start_date) values ('Leave', 'Twice', '2025-01-06') returning id"))!.id;
    const first = await call("hr_manager", "POST", `/api/employees/${emp}/leave`, { type: "annual", startDate: "2026-12-14", endDate: "2026-12-18", days: 5 });
    assert.equal(first.status, 200);
    // overlapping days (another type too): refused, with the record it clashes with
    const again = await call("hr_manager", "POST", `/api/employees/${emp}/leave`, { type: "sick", startDate: "2026-12-17", endDate: "2026-12-17", days: 1 });
    assert.equal(again.status, 409);
    assert.match(again.json!.error, /Annual is already recorded for 14 December 2026 to 18 December 2026/);
    // more days than the dates hold
    const many = await call("hr_manager", "POST", `/api/employees/${emp}/leave`, { type: "annual", startDate: "2027-01-04", endDate: "2027-01-05", days: 4 });
    assert.equal(many.status, 400);
    assert.match(many.json!.error, /more days than the dates cover \(2\)/);
    // the next week is fine, and a record changed in place doesn't clash with itself
    assert.equal((await call("hr_manager", "POST", `/api/employees/${emp}/leave`, { type: "annual", startDate: "2026-12-21", endDate: "2026-12-23", days: 3 })).status, 200);
    const id = (await db.one<{ id: number }>("select id from leave_records where employee_id = $1 order by start_date limit 1", [emp]))!.id;
    assert.equal((await call("hr_manager", "PUT", `/api/leave/${id}`, { type: "annual", startDate: "2026-12-14", endDate: "2026-12-17", days: 4 })).status, 200);
    // moved onto the other record: refused
    assert.equal((await call("hr_manager", "PUT", `/api/leave/${id}`, { type: "annual", startDate: "2026-12-21", endDate: "2026-12-21", days: 1 })).status, 409);
    assert.equal((await call("hr_manager", "POST", "/api/employees/999999/leave", { type: "annual", startDate: "2026-12-14", endDate: "2026-12-14", days: 1 })).status, 404);
    // leave outside their employment: before the first day, or past the last day of someone who has left
    const starter = (await db.one<{ id: number }>("insert into employees (first_name, last_name, start_date) values ('Not', 'Started', '2026-11-02') returning id"))!.id;
    const early = await call("hr_manager", "POST", `/api/employees/${starter}/leave`, { type: "annual", startDate: "2026-10-30", endDate: "2026-11-03", days: 2 });
    assert.equal(early.status, 400);
    assert.match(String(early.json?.error), /before their first day \(2 November 2026\)/);
    const gone = (await db.one<{ id: number }>("insert into employees (first_name, last_name, start_date, status, end_date) values ('Has', 'Left', '2024-01-08', 'left', '2026-09-30') returning id"))!.id;
    const late = await call("hr_manager", "POST", `/api/employees/${gone}/leave`, { type: "annual", startDate: "2026-09-29", endDate: "2026-10-02", days: 4 });
    assert.equal(late.status, 400);
    assert.match(String(late.json?.error), /past their last day \(30 September 2026\)/);
    assert.equal((await call("hr_manager", "POST", `/api/employees/${gone}/leave`, { type: "annual", startDate: "2026-09-28", endDate: "2026-09-30", days: 3 })).status, 200);
    // two people saving the same days at the same moment: one is recorded, the other is told
    const both = await Promise.all([
      call("hr_manager", "POST", `/api/employees/${emp}/leave`, { type: "annual", startDate: "2027-02-01", endDate: "2027-02-03", days: 3 }),
      call("hr_manager", "POST", `/api/employees/${emp}/leave`, { type: "annual", startDate: "2027-02-02", endDate: "2027-02-02", days: 1 }),
    ]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  });

  test("access codes and referee contacts are only for HR", async () => {
    const hr = await call("hr_manager", "GET", `/api/candidates/${ids.cand}`);
    assert.equal(hr.json!.attempts[0].code, "ABCD-EFGH");
    assert.equal(hr.json!.references[0].phone, "011 000 0211");
    const iv = await call("interviewer", "GET", `/api/candidates/${ids.cand}`);
    assert.equal(iv.json!.attempts[0].code, null);
    assert.equal(iv.json!.references[0].phone, null);
    assert.equal(iv.json!.references[0].email, null);
    const timeline = await call("interviewer", "GET", `/api/candidates/${ids.cand}/timeline`);
    assert.doesNotMatch(JSON.stringify(timeline.json), /ABCD-EFGH/);
  });

  test("employee bank details: locked for HR until unlocked, never for finance", async () => {
    const locked = await call("director", "GET", `/api/employees/${ids.emp}`);
    assert.equal(locked.json!.employee.bank, MASK);
    assert.equal(locked.json!.employee.date_of_birth, MASK);
    assert.equal(locked.json!.employee.can.sensitive, false);
    // changing a protected detail while locked asks for the password
    const write = await call("director", "PUT", `/api/employees/${ids.emp}`, { bank: "Capitec 1" });
    assert.equal(write.status, 403);
    assert.equal(write.json!.locked, true);
    // the form sends the masks back unchanged: that is not a change
    const form = await call("director", "PUT", `/api/employees/${ids.emp}`, { jobTitle: "Driver", dateOfBirth: MASK, emergencyContact: MASK, bank: MASK });
    assert.equal(form.status, 200);
    assert.deepEqual(form.json!.changed, ["job_title"]);
    await unlock("director");
    const open = await call("director", "GET", `/api/employees/${ids.emp}`);
    assert.equal(open.json!.employee.bank, "FNB 6200 1234 567");
    assert.equal(open.json!.employee.date_of_birth, "1988-05-05");
    await lock("director");
    const fin = await call("finance_manager", "GET", `/api/employees/${ids.emp}`);
    assert.equal(fin.json!.employee.bank, MASK);
    assert.equal(fin.json!.employee.emergency_contact, MASK);
    const finWrite = await call("finance_manager", "PUT", `/api/employees/${ids.emp}`, { bank: "x" });
    assert.equal(finWrite.status, 403);
    assert.notEqual(finWrite.json!.locked, true);
  });

  test("protected document download needs the unlock; a CV never does", async () => {
    const locked = await call("hr_manager", "GET", `/api/documents/${ids.idDoc}/download`);
    assert.equal(locked.status, 403);
    assert.equal(locked.json!.locked, true);
    await unlock("hr_manager");
    assert.equal((await call("hr_manager", "GET", `/api/documents/${ids.idDoc}/download`)).status, 200);
    await lock("hr_manager");
    const iv = await call("interviewer", "GET", `/api/documents/${ids.idDoc}/download`);
    assert.equal(iv.status, 403);
    assert.notEqual(iv.json!.locked, true);
    for (const who of ["interviewer", "hr_manager", "director"]) assert.equal((await call(who, "GET", `/api/documents/${ids.cvDoc}/download`)).status, 200, `CV for ${who}`);
  });

  test("warnings are for HR; interviewers can't upload", async () => {
    assert.equal((await call("finance_manager", "GET", `/api/documents/${ids.warning}/download`)).status, 403);
    assert.equal((await call("hr_manager", "GET", `/api/documents/${ids.warning}/download`)).status, 200);
    const list = await call("finance_manager", "GET", `/api/documents?ownerType=employee&ownerId=${ids.emp}`);
    assert.equal(list.json!.documents[0].filename, "Restricted document");
    const fd = new FormData();
    fd.append("ownerType", "candidate");
    fd.append("ownerId", String(ids.cand));
    fd.append("category", "cv");
    fd.append("file", new Blob([PDF], { type: "application/pdf" }), "cv.pdf");
    const up = await fetch(`${base}/api/documents`, { method: "POST", headers: { cookie: jars.interviewer }, body: fd });
    assert.equal(up.status, 403);
  });

  test("interviewers and finance can never unlock; a wrong password is recorded", async () => {
    for (const who of ["interviewer", "finance_manager"]) {
      const r = await unlock(who);
      assert.equal(r.status, 403, who);
      const me = await call(who, "GET", "/api/auth/me");
      assert.equal(me.json!.user.protected.mayUnlock, false);
      assert.ok(!me.json!.user.caps.includes("sensitive"));
    }
    const wrong = await call("senior_manager", "POST", "/api/auth/unlock", { password: "nope" });
    assert.equal(wrong.status, 400);
    assert.equal(await audits("protected.unlock_failed"), 1);
  });

  test("unlocking often with the right password is fine; wrong passwords are capped", async () => {
    // short unlocks and "Lock now" mean the right password may be entered many times
    for (let i = 0; i < 8; i++) {
      assert.equal((await unlock("director")).status, 200, `unlock ${i + 1}`);
      await lock("director");
    }
    const tries: number[] = [];
    for (let i = 0; i < 6; i++) tries.push((await call("director", "POST", "/api/auth/unlock", { password: `wrong-${i}` })).status);
    assert.deepEqual(tries, [400, 400, 400, 400, 400, 429]);
    // once capped, even the right password waits (it could be the 6th guess)
    assert.equal((await unlock("director")).status, 429);
  });

  test("/me shows the unlock, and logout or a password change ends it", async () => {
    await unlock("senior_manager");
    const me = await call("senior_manager", "GET", "/api/auth/me");
    assert.ok(me.json!.user.caps.includes("sensitive"));
    assert.ok(me.json!.user.protected.unlockedUntil);
    assert.equal(me.json!.user.protected.minutes, 15);
    const changed = await call("senior_manager", "POST", "/api/auth/password", { current: PASSWORD, next: "Another12345pw" });
    assert.equal(changed.status, 200);
    const after = await call("senior_manager", "GET", "/api/auth/me");
    assert.equal(after.json!.user.protected.unlockedUntil, null);
    assert.ok(!after.json!.user.caps.includes("sensitive"));
  });

  test("Elara: include_private follows the unlock", async () => {
    const { runTool } = await import("../src/elara/tools.js");
    const as = (role: Role, unlocked: boolean) => ({
      user: { ...user(role, unlocked ? 60_000 : null), id: ids[role] },
      audit: async () => {},
    });
    const run = async (role: Role, unlocked: boolean, name: string, input: unknown) => JSON.parse((await runTool(as(role, unlocked), name, input)).content);
    assert.match((await run("hr_manager", false, "candidate_details", { candidate_id: ids.cand, include_private: true })).id_number, /unlock/i);
    assert.equal((await run("hr_manager", true, "candidate_details", { candidate_id: ids.cand, include_private: true })).id_number, "8505055800086");
    assert.match((await run("interviewer", true, "candidate_details", { candidate_id: ids.cand, include_private: true })).id_number, /Not available to your role/);
    const locked = await run("director", false, "employee_details", { employee_id: ids.emp, include_private: true });
    assert.ok(!("bank_details" in locked));
    assert.match(locked.protected_details, /unlock/i);
    assert.equal((await run("director", true, "employee_details", { employee_id: ids.emp, include_private: true })).bank_details, "FNB 6200 1234 567");
  });

  test("closing someone off cancels their unused test code and booked interviews, and says so", async () => {
    const cand = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, stage) values ('Closed', 'Off', '082 000 0601', 'interview_scheduled') returning id"))!.id;
    const role = (await db.one<{ id: number }>("select id from job_roles order by id limit 1"))!.id;
    const tpl = (await db.one<{ id: number }>("insert into interview_templates (role_slug, key, title, body) values ('ops', 'ops-close', 'Ops', '{}') returning id"))!.id;
    const code = `CLSD-${String(cand).padStart(4, "0")}`;
    await db.q("insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint) values ($1, $2, $3, 'remote', 'issued', 1, 60, '{}')", [cand, role, code]);
    await db.q("insert into interviews (candidate_id, template_id, status, scheduled_at) values ($1, $2, 'scheduled', now() + interval '2 days')", [cand, tpl]);
    await db.q("insert into interviews (candidate_id, template_id, status, scheduled_at) values ($1, $2, 'completed', now() - interval '2 days')", [cand, tpl]);
    const r = await call("hr_manager", "PATCH", `/api/candidates/${cand}`, { stage: "withdrawn", stageNote: "Took another job" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json?.cancelled, { interviews: 1, tests: 1 });
    assert.equal((await db.one<{ status: string }>("select status from attempts where candidate_id = $1", [cand]))!.status, "cancelled");
    const ints = (await db.q<{ status: string; cancel_reason: string | null }>("select status, cancel_reason from interviews where candidate_id = $1 order by id", [cand])).rows;
    assert.deepEqual(ints.map((i) => i.status), ["cancelled", "completed"], "only the booked one; the one held stays");
    assert.match(ints[0]!.cancel_reason ?? "", /Withdrawn/);
    // an ordinary move cancels nothing
    const fwd = await call("hr_manager", "PATCH", `/api/candidates/${cand}`, { stage: "new" });
    assert.deepEqual(fwd.json?.cancelled, { interviews: 0, tests: 0 });
  });

  test("hiring ends the rest of the recruitment: booked interviews and unused codes go, and the open vacancy is pointed out", async () => {
    const role = (await db.one<{ id: number }>("select id from job_roles order by id limit 1"))!.id;
    const vac = (await db.one<{ id: number }>("insert into vacancies (role_id, title, slug, status) values ($1, 'Driver', 'driver-hire-test', 'open') returning id", [role]))!.id;
    const add = async (first: string, stage: string) =>
      (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, role_id, vacancy_id, stage) values ($1, 'Hiretest', '082 000 0701', $2, $3, $4) returning id", [first, role, vac, stage]))!.id;
    const hired = await add("Thabo", "offer_accepted");
    await add("Rival", "interview_scheduled");
    await add("Declined", "offer_declined");
    const tpl = (await db.one<{ id: number }>("insert into interview_templates (role_slug, key, title, body) values ('ops', 'ops-hire', 'Ops', '{}') returning id"))!.id;
    await db.q("insert into interviews (candidate_id, template_id, status, scheduled_at) values ($1, $2, 'scheduled', now() + interval '3 days')", [hired, tpl]);
    await db.q("insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint) values ($1, $2, 'HIRE-0001', 'remote', 'issued', 1, 60, '{}')", [hired, role]);
    await db.q("update vacancies set salary = 'R9 500 per month' where id = $1", [vac]);
    const r = await call("hr_manager", "POST", `/api/candidates/${hired}/hire`, {});
    assert.equal(r.status, 200);
    // no salary given: none on the file, whatever the advert said (the owner, 10 Nov 2026)
    assert.equal((await db.one<{ salary_enc: string | null }>("select salary_enc from employees where candidate_id = $1", [hired]))!.salary_enc, null);
    // the one who declined the offer is not "still in the running"
    assert.deepEqual(r.json!.vacancy, { id: vac, title: "Driver", open: true, others: 1 });
    assert.equal((await db.one<{ status: string }>("select status from interviews where candidate_id = $1", [hired]))!.status, "cancelled");
    assert.equal((await db.one<{ status: string }>("select status from attempts where candidate_id = $1", [hired]))!.status, "cancelled");
    assert.equal((await call("interviewer", "POST", `/api/vacancies/${vac}/close`)).status, 403);
    assert.equal((await call("hr_manager", "POST", `/api/vacancies/${vac}/close`)).status, 200);
    assert.equal((await db.one<{ status: string }>("select status from vacancies where id = $1", [vac]))!.status, "closed");
  });

  test("a scorecard edited in the app is a new version; booked interviews move to it; scored ones keep theirs; the standard pack can come back", async () => {
    const body = {
      role: "edit-role",
      title: "Edit Role — Pack",
      howToRun: [],
      scoringScale: [],
      probingGuide: [],
      consistencyChecks: [],
      knockoutRule: "",
      decisionRules: [{ min: 0, decision: "Decline" }],
      parts: [{ code: "A", title: "Part A", tests: "x", minutes: 10, points: 100, questions: [{ code: "A1", title: "One", ask: "Why?", lookFors: [{ text: "A reason", mode: "UP" }], redFlags: [] }] }],
    };
    const std = (await db.one<{ id: number }>("insert into interview_templates (role_slug, key, title, body, series, origin, content_hash) values ('edit-role', 'edit-role-v1', 'Edit Role — Pack', $1, 'edit-role', 'seed', 'h1') returning id", [JSON.stringify(body)]))!.id;
    const cand = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, stage) values ('Ed', 'Itor', '082 000 0921', 'interview_scheduled') returning id"))!.id;
    const booked = (await db.one<{ id: number }>("insert into interviews (candidate_id, template_id, status, scheduled_at) values ($1, $2, 'scheduled', now() + interval '1 day') returning id", [cand, std]))!.id;
    const scored = (await db.one<{ id: number }>("insert into interviews (candidate_id, template_id, status, scores) values ($1, $2, 'completed', '{\"A1\": {\"score\": 4}}') returning id", [cand, std]))!.id;

    // an interviewer can read it but not change it
    assert.equal((await call("interviewer", "GET", `/api/interviews/templates/${std}`)).json!.canEdit, false);
    const edited = { ...body, parts: [{ ...body.parts[0], questions: [...body.parts[0]!.questions, { code: "A2", title: "Two", ask: "And then?", lookFors: [{ text: "Specifics", mode: "UP" }], redFlags: [], knockout: "Lying is a fail." }] }] };
    assert.equal((await call("interviewer", "POST", `/api/interviews/templates/${std}/edit`, { body: edited, was: "h1" })).status, 403);
    // points that don't add up are refused
    const bad = await call("hr_manager", "POST", `/api/interviews/templates/${std}/edit`, { body: { ...edited, parts: [{ ...edited.parts[0], points: 90 }] }, was: "h1" });
    assert.equal(bad.status, 400);
    assert.match(bad.json!.error, /add up to 90/);
    const saved = await call("hr_manager", "POST", `/api/interviews/templates/${std}/edit`, { body: edited, was: "h1" });
    assert.equal(saved.status, 200);
    const v2 = saved.json!.id;
    const rows = (await db.q<{ id: number; active: boolean; origin: string }>("select id, active, origin from interview_templates where series = 'edit-role' order by id")).rows;
    assert.deepEqual(rows.map((r) => [r.id === v2, r.active, r.origin]), [[false, false, "seed"], [true, true, "edited"]]);
    assert.equal((await db.one<{ t: number }>("select template_id as t from interviews where id = $1", [booked]))!.t, v2, "the booked interview moves");
    assert.equal((await db.one<{ t: number }>("select template_id as t from interviews where id = $1", [scored]))!.t, std, "the scored one keeps its version");
    const v2body = (await db.one<{ body: { knockoutRule: string } }>("select body from interview_templates where id = $1", [v2]))!.body;
    assert.match(v2body.knockoutRule, /A2/, "the knock-out rule follows the questions");
    // saving from the old version again is refused (it isn't the one in use any more)
    assert.equal((await call("hr_manager", "POST", `/api/interviews/templates/${std}/edit`, { body: edited, was: "h1" })).status, 409);
    // AI drafts: off without a key
    assert.equal((await call("hr_manager", "POST", `/api/interviews/templates/${v2}/draft`, { part: "A", count: 1 })).status, 503);
    // back to the standard pack
    const back = await call("hr_manager", "POST", `/api/interviews/templates/${v2}/standard`, {});
    assert.equal(back.json!.id, std);
    assert.equal((await db.one<{ a: boolean }>("select active as a from interview_templates where id = $1", [std]))!.a, true);
    assert.equal((await db.one<{ a: boolean }>("select active as a from interview_templates where id = $1", [v2]))!.a, false);
  });

  test("a code counts as sent only when it is sent; cancelling one sends the candidate back; codes can be hidden", async () => {
    const { STANDARD_BLUEPRINT } = await import("../../shared/assess.js");
    const role = (await db.one<{ id: number }>("insert into job_roles (slug, title, blueprint) values ('send-role', 'Send Role', $1) returning id", [JSON.stringify(STANDARD_BLUEPRINT)]))!.id;
    await db.q(
      `insert into questions (key, roles, section, type, topic, difficulty, body, origin, content_hash, scope, stage, status)
       values ('send-q1', '{}', 'quick', 'mcq', 'Customer', 1, '{"prompt":"x","options":[{"text":"a","correct":true},{"text":"b"}]}', 'seed', 'x', 'general', 'assessment', 'active')`,
    );
    const cand = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, role_id, stage) values ('Sindi', 'Later', '082 000 0911', $1, 'shortlisted') returning id", [role]))!.id;
    const stage = async () => (await db.one<{ stage: string }>("select stage from candidates where id = $1", [cand]))!.stage;

    // the assessment to several candidates at once (the owner, 23 Nov 2026): a code each; one with a code already skipped
    const twoA = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, role_id, stage) values ('Bulk', 'One', '082 000 0912', $1, 'shortlisted') returning id", [role]))!.id;
    const twoB = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, role_id, stage) values ('Bulk', 'Two', $1, 'shortlisted') returning id", [role]))!.id;
    const bulk = await call("hr_manager", "POST", "/api/attempts/bulk", { candidateIds: [twoA, twoB] });
    assert.equal(bulk.status, 200);
    assert.deepEqual(bulk.json!.issued.map((x: { candidateId: number }) => x.candidateId).sort(), [twoA, twoB].sort());
    assert.ok(bulk.json!.issued.every((x: { code: string; roleTitle: string }) => x.code && x.roleTitle === "Send Role"));
    // not "sent" until each invite goes; asked again: both have codes
    assert.equal((await db.one<{ stage: string }>("select stage from candidates where id = $1", [twoA]))!.stage, "shortlisted");
    const twice = await call("hr_manager", "POST", "/api/attempts/bulk", { candidateIds: [twoA] });
    assert.deepEqual(twice.json!.skipped.map((x: { reason: string }) => x.reason), ["Has a code already"]);

    // created, then the window closed: still shortlisted
    const made = await call("hr_manager", "POST", `/api/candidates/${cand}/attempts`, { mode: "remote", roleId: role, sendLater: true });
    assert.equal(made.status, 200);
    assert.equal(await stage(), "shortlisted");
    // sent (here: the link copied): now "Assessment sent", once
    const sent = await call("hr_manager", "POST", `/api/attempts/${made.json!.id}/sent`, { via: "copy_link" });
    assert.equal(sent.json!.first, true);
    assert.equal(await stage(), "assessment_sent");
    assert.equal((await call("hr_manager", "POST", `/api/attempts/${made.json!.id}/sent`, { via: "whatsapp" })).json!.first, false);
    assert.equal((await db.one<{ via: string }>("select sent_via as via from attempts where id = $1", [made.json!.id]))!.via, "copy_link");
    // cancelled with nothing else on the go: back to shortlisted
    const cancelled = await call("hr_manager", "POST", `/api/attempts/${made.json!.id}/cancel`, {});
    assert.equal(cancelled.json!.backToShortlisted, true);
    assert.equal(await stage(), "shortlisted");

    // hidden: off the Results lists, on the Hidden one
    const listed = async (q: string) => (await call("hr_manager", "GET", `/api/attempts?${q}`)).json!.attempts.some((a: { id: number }) => a.id === made.json!.id);
    assert.equal(await listed("status=expired"), true);
    assert.equal((await call("hr_manager", "POST", `/api/attempts/${made.json!.id}/hide`, { hidden: true })).status, 200);
    assert.equal(await listed("status=expired"), false);
    assert.equal(await listed(""), false);
    assert.equal(await listed("status=hidden"), true);
    assert.equal((await call("hr_manager", "GET", "/api/attempts")).json!.counts.hidden, 1);
    await call("hr_manager", "POST", `/api/attempts/${made.json!.id}/hide`, { hidden: false });
    assert.equal(await listed("status=expired"), true);

    // without sendLater (the API's default): sent straight away, as before
    const direct = await call("hr_manager", "POST", `/api/candidates/${cand}/attempts`, { mode: "remote", roleId: role });
    assert.equal(direct.status, 200);
    assert.equal(await stage(), "assessment_sent");
  });

  test("a rejected candidate is left out of search and the test picker, and can't be sent a test, until the stage changes", async () => {
    const cand = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, stage) values ('Rejecta', 'Nomvula', '082 000 0901', 'rejected') returning id"))!.id;
    const found = async () => (await call("hr_manager", "GET", "/api/search?q=Rejecta")).json!.candidates.length;
    const picked = async () => (await call("hr_manager", "GET", "/api/candidates?open=1&q=Rejecta")).json!.candidates.length;
    assert.equal(await found(), 0);
    assert.equal(await picked(), 0);
    assert.equal((await call("hr_manager", "GET", "/api/candidates?q=Rejecta")).json!.candidates.length, 1, "the Candidates list still has them (under Rejected)");
    const sent = await call("hr_manager", "POST", `/api/candidates/${cand}/attempts`, { mode: "remote" });
    assert.equal(sent.status, 409);
    assert.match(sent.json!.error, /rejected\. Move them back to an open stage first/);
    await db.q("update candidates set stage = 'shortlisted' where id = $1", [cand]);
    assert.equal(await found(), 1);
    assert.equal(await picked(), 1);
  });

  test("a booked or started interview can take another role's scorecard; a new role brings its scorecard along", async () => {
    const roleA = (await db.one<{ id: number }>("insert into job_roles (slug, title, blueprint) values ('role-a', 'Role A', '{}') returning id"))!.id;
    const roleB = (await db.one<{ id: number }>("insert into job_roles (slug, title, blueprint) values ('role-b', 'Role B', '{}') returning id"))!.id;
    const roleC = (await db.one<{ id: number }>("insert into job_roles (slug, title, blueprint) values ('role-c', 'Role C', '{}') returning id"))!.id;
    const tplA = (await db.one<{ id: number }>("insert into interview_templates (role_slug, key, title, body) values ('role-a', 'tpl-a', 'Role A — Pack', '{\"parts\":[]}') returning id"))!.id;
    const tplB = (await db.one<{ id: number }>("insert into interview_templates (role_slug, key, title, body) values ('role-b', 'tpl-b', 'Role B — Pack', '{\"parts\":[]}') returning id"))!.id;
    const cand = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, role_id, stage) values ('Card', 'Switch', '082 000 0801', $1, 'interview_scheduled') returning id", [roleA]))!.id;
    const booked = (await db.one<{ id: number }>("insert into interviews (candidate_id, template_id, status, scheduled_at) values ($1, $2, 'scheduled', now() + interval '1 day') returning id", [cand, tplA]))!.id;
    // by hand: the scores started on the old scorecard go, and a copy is kept
    await db.q("update interviews set status = 'in_progress', scores = '{\"q1\": {\"score\": 4}, \"q2\": {\"score\": 3}}' where id = $1", [booked]);
    assert.equal((await call("interviewer", "POST", `/api/interviews/${booked}/scorecard`, { templateId: tplB })).status, 403);
    const sw = await call("hr_manager", "POST", `/api/interviews/${booked}/scorecard`, { templateId: tplB });
    assert.equal(sw.status, 200);
    assert.deepEqual([sw.json!.changed, sw.json!.cleared], [true, 2]);
    const after = (await db.one<{ template_id: number; scores: object }>("select template_id, scores from interviews where id = $1", [booked]))!;
    assert.deepEqual([after.template_id, after.scores], [tplB, {}]);
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from record_changes where entity = 'interview' and entity_id = $1 and field = 'scorecard'", [booked]))!.n, 1);
    // a completed interview keeps its scorecard
    const done = (await db.one<{ id: number }>("insert into interviews (candidate_id, template_id, status) values ($1, $2, 'completed') returning id", [cand, tplA]))!.id;
    assert.equal((await call("hr_manager", "POST", `/api/interviews/${done}/scorecard`, { templateId: tplB })).status, 409);
    // a new role: the booked interview takes that role's scorecard when asked; the completed one is untouched
    const cand2 = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, role_id, stage) values ('Role', 'Change', '082 000 0802', $1, 'interview_scheduled') returning id", [roleA]))!.id;
    const next = (await db.one<{ id: number }>("insert into interviews (candidate_id, template_id, status, scheduled_at) values ($1, $2, 'scheduled', now() + interval '2 days') returning id", [cand2, tplA]))!.id;
    const held = (await db.one<{ id: number }>("insert into interviews (candidate_id, template_id, status) values ($1, $2, 'completed') returning id", [cand2, tplA]))!.id;
    const tplOf = async (id: number) => (await db.one<{ template_id: number }>("select template_id from interviews where id = $1", [id]))!.template_id;
    const r = await call("hr_manager", "PATCH", `/api/candidates/${cand2}`, { roleId: roleB, switchScorecard: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json!.scorecards, { switched: 1, cleared: 0, missing: false });
    assert.deepEqual([await tplOf(next), await tplOf(held)], [tplB, tplA]);
    // a role with no scorecard yet: the interview keeps its own, and the answer says why
    const none = await call("hr_manager", "PATCH", `/api/candidates/${cand2}`, { roleId: roleC, switchScorecard: true });
    assert.deepEqual(none.json!.scorecards, { switched: 0, cleared: 0, missing: true });
    assert.equal(await tplOf(next), tplB);
    // without being asked, a role change leaves the scorecard alone
    await call("hr_manager", "PATCH", `/api/candidates/${cand2}`, { roleId: roleA });
    assert.equal(await tplOf(next), tplB);
  });

  test("pay is for the months someone is employed; empty or overspent figures are flagged", async () => {
    const later = (await db.one<{ id: number }>("insert into employees (first_name, last_name, start_date) values ('Starts', 'Later', '2099-03-02') returning id"))!.id;
    const gone = (await db.one<{ id: number }>("insert into employees (first_name, last_name, start_date, status, end_date) values ('Left', 'Before', '2020-01-01', 'left', '2099-01-15') returning id"))!.id;
    const fig = { basic: 9000, paye: 0, uifEmployee: 90, expectedUpdatedAt: null };
    const early = await call("finance_manager", "PUT", `/api/pay/2099-02/${later}`, fig);
    assert.equal(early.status, 400);
    assert.match(early.json!.error, /starts on 2 March 2099, after this month/);
    assert.equal((await call("finance_manager", "PUT", `/api/pay/2099-03/${later}`, fig)).status, 200);
    const late = await call("finance_manager", "PUT", `/api/pay/2099-03/${gone}`, fig);
    assert.equal(late.status, 400);
    assert.match(late.json!.error, /had left before this month/);
    const feb = (await call("finance_manager", "GET", "/api/pay?period=2099-02")).json!.rows.map((r: { employee: { id: number } }) => r.employee.id);
    assert.ok(!feb.includes(later), "not listed before they start");
    assert.ok(!(await call("finance_manager", "GET", "/api/pay?period=2099-03")).json!.rows.some((r: { employee: { id: number } }) => r.employee.id === gone), "not listed after they left");
    const zero = await call("finance_manager", "PUT", `/api/pay/2099-04/${later}`, { basic: 0, paye: 0, uifEmployee: 0, expectedUpdatedAt: null });
    assert.deepEqual(zero.json!.totals.warnings, ["No earnings entered."]);
    const over = await call("finance_manager", "PUT", `/api/pay/2099-05/${later}`, { basic: 1000, paye: 0, uifEmployee: 10, other: [{ label: "Loan", amount: 1200 }], expectedUpdatedAt: null });
    assert.deepEqual(over.json!.totals.warnings, ["Deductions are more than the gross pay."]);
  });

  test("knowledge checks: the next date is a real later date, a leaver's paper isn't issued, a void result says so on the file", async () => {
    for (let i = 1; i <= 3; i++)
      await db.q(
        `insert into questions (key, roles, section, type, topic, body, status, audience, scope, competency)
         values ($1, '{}', 'quick', 'mcq', 'Safety', $2, 'active', 'employee', 'general', 'Safety')`,
        [`kc-test-${i}`, JSON.stringify({ prompt: `Question ${i}?`, options: [{ text: "Right", correct: true }, { text: "Wrong", correct: false }], marks: 1 })],
      );
    const emp = (await db.one<{ id: number }>("insert into employees (first_name, last_name, start_date) values ('Kay', 'Check', '2026-01-05') returning id"))!.id;
    const made = await call("hr_manager", "POST", "/api/knowledge", { employeeId: emp, count: 3 });
    assert.equal(made.status, 200);
    const id = made.json!.check.id;
    assert.equal((await call("hr_manager", "POST", `/api/knowledge/${id}/issue`)).status, 200);
    const results = made.json!.check.items.map(() => ({ awarded: 1 }));
    for (const nextDue of ["2026-02-30", "2020-01-01"]) assert.equal((await call("hr_manager", "POST", `/api/knowledge/${id}/results`, { results, nextDue })).status, 400, nextDue);
    const ok = await call("hr_manager", "POST", `/api/knowledge/${id}/results`, { results, nextDue: "2099-01-04" });
    assert.equal(ok.status, 200);
    const doc = ok.json!.check.document_id;
    assert.equal((await call("senior_manager", "POST", `/api/knowledge/${id}/void`, { reason: "Wrong paper printed" })).status, 200);
    assert.match((await db.one<{ filename: string }>("select filename from documents where id = $1", [doc]))!.filename, /\(VOID\)\.pdf$/);
    // a draft for someone who has since left can't be issued
    const draft = await call("hr_manager", "POST", "/api/knowledge", { employeeId: emp, count: 3 });
    await db.q("update employees set status = 'left', end_date = '2026-09-30' where id = $1", [emp]);
    const issue = await call("hr_manager", "POST", `/api/knowledge/${draft.json!.check.id}/issue`);
    assert.equal(issue.status, 400);
    assert.match(issue.json!.error, /has left/);
  });

  test("POPIA retention: an applicant left at 'assessment unsuccessful' is cleaned up too, unless kept on file", async () => {
    const { retentionSweep } = await import("../src/routes/recruit.js");
    const old = async (stage: string, keep: boolean) =>
      (await db.one<{ id: number }>(
        `insert into candidates (first_name, last_name, phone, stage, keep_on_file, updated_at) values ('Old', 'Applicant', '082 000 0501', $1, $2, now() - interval '13 months') returning id`,
        [stage, keep],
      ))!.id;
    const failed = await old("assessment_failed", false);
    const declined = await old("offer_declined", false);
    const kept = await old("assessment_failed", true);
    const recent = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, stage) values ('New', 'Applicant', '082 000 0502', 'assessment_failed') returning id"))!.id;
    await retentionSweep();
    const gone = async (id: number) => !!(await db.one<{ anonymised_at: string | null }>("select anonymised_at from candidates where id = $1", [id]))!.anonymised_at;
    assert.deepEqual([await gone(failed), await gone(declined), await gone(kept), await gone(recent)], [true, true, false, false]);
    // kept on file means the 12 months the careers form promises, not for ever: counted from the consent, or from
    // the last time HR was in touch; someone hired is never touched
    const onFile = async (stage: string, consented: string, touched: string) =>
      (await db.one<{ id: number }>(
        `insert into candidates (first_name, last_name, phone, stage, keep_on_file, consent_at, created_at, updated_at)
         values ('Kept', 'Applicant', '082 000 0503', $1, true, now() - $2::interval, now() - $2::interval, now() - $3::interval) returning id`,
        [stage, consented, touched],
      ))!.id;
    const keptLong = await onFile("rejected", "13 months", "13 months");
    const poolLong = await onFile("talent_pool", "14 months", "13 months");
    const keptInTouch = await onFile("talent_pool", "13 months", "2 months");
    const keptRecent = await onFile("rejected", "3 months", "3 months");
    const hired = await onFile("hired", "20 months", "20 months");
    await retentionSweep();
    assert.deepEqual(
      [await gone(keptLong), await gone(poolLong), await gone(keptInTouch), await gone(keptRecent), await gone(hired)],
      [true, true, false, false, false],
    );
    // never taken further on a vacancy that has closed: unsuccessful too once untouched for the period; still open,
    // at the offer step, or touched recently: left alone
    const vac = async (status: string, closing: string | null) =>
      (await db.one<{ id: number }>("insert into vacancies (title, slug, status, closing_date) values ('Driver', 'driver-' || md5(random()::text), $1, $2::date) returning id", [status, closing]))!.id;
    const closedV = await vac("closed", null);
    const pastV = await vac("open", "2025-06-30");
    const openV = await vac("open", null);
    const waiting = async (stage: string, vacancy: number | null, touched: string) =>
      (await db.one<{ id: number }>(
        `insert into candidates (first_name, last_name, phone, stage, vacancy_id, updated_at) values ('Waiting', 'Applicant', '082 000 0504', $1, $2, now() - $3::interval) returning id`,
        [stage, vacancy, touched],
      ))!.id;
    const neverScreened = await waiting("new", closedV, "13 months");
    const neverInterviewed = await waiting("interview_scheduled", pastV, "13 months");
    const noVacancy = await waiting("review", null, "13 months");
    const stillOpen = await waiting("new", openV, "13 months");
    const atOffer = await waiting("offer_sent", closedV, "13 months");
    const lately = await waiting("shortlisted", closedV, "2 months");
    await retentionSweep();
    assert.deepEqual(
      [await gone(neverScreened), await gone(neverInterviewed), await gone(noVacancy), await gone(stillOpen), await gone(atOffer), await gone(lately)],
      [true, true, true, false, false, false],
    );
  });

  test("the POPIA clean-up leaves no notes, messages or referees behind", async () => {
    const { anonymiseCandidate } = await import("../src/routes/recruit.js");
    await db.q("insert into candidate_notes (candidate_id, body) values ($1, 'Her husband Thabo (082 555 1234) is ill')", [ids.cand]);
    await db.q("insert into candidate_messages (candidate_id, channel, body) values ($1, 'whatsapp', 'Hi Johan Botha')", [ids.cand]);
    await db.q("insert into candidate_stage_history (candidate_id, to_stage, note) values ($1, 'rejected', 'Johan Botha said no')", [ids.cand]);
    const tpl = (await db.one("insert into interview_templates (role_slug, key, title, body) values ('ops', 'ops-ret', 'Ops', '{}') returning id"))!.id;
    await db.q(
      `insert into interviews (candidate_id, template_id, notes, status, scores) values ($1, $2, 'Johan mentioned his divorce', 'completed', '{"q1":{"score":4,"notes":"talked about his health"}}')`,
      [ids.cand, tpl],
    );
    const att = (await db.one<{ id: number }>("select id from attempts where candidate_id = $1", [ids.cand]))!.id;
    await db.q("update attempts set client_info = '{\"ip\":\"196.1.2.3\"}' where id = $1", [att]);
    await db.q(`insert into answers (attempt_id, qidx, response) values ($1, 0, '{"text":"I live at 12 Main Road"}')`, [att]);
    await db.q("insert into audit_log (actor, action, entity, entity_id, ip) values ($1, 'candidate.applied', 'candidate', $2, '196.1.2.3')", [`applicant:${ids.cand}`, String(ids.cand)]);
    const author = ids.hr_manager;
    await db.q("insert into chat_messages (channel, user_id, body, candidate_id) values ('hiring', $1, 'Johan said his wife is pregnant', $2)", [author, ids.cand]);
    await anonymiseCandidate(ids.cand);
    const chat = await db.one<{ body: string; removed_at: string | null }>("select body, removed_at from chat_messages where candidate_id = $1", [ids.cand]);
    assert.equal(chat!.body, "", "what the team wrote about them goes");
    assert.ok(chat!.removed_at);
    for (const t of ["candidate_notes", "candidate_messages", "reference_checks"])
      assert.equal(Number((await db.one(`select count(*)::int as n from ${t} where candidate_id = $1`, [ids.cand]))!.n), 0, t);
    const iv = await db.one<{ notes: string | null; scores: Record<string, Record<string, unknown>> }>("select notes, scores from interviews where candidate_id = $1", [ids.cand]);
    assert.equal(iv!.notes, null);
    assert.deepEqual(iv!.scores, { q1: { score: 4 } }, "the score stays, the note goes");
    assert.equal((await db.one("select client_info from attempts where id = $1", [att]))!.client_info, null);
    assert.deepEqual((await db.one("select response from answers where attempt_id = $1", [att]))!.response, { text: "" });
    assert.equal(Number((await db.one("select count(*)::int as n from candidate_stage_history where candidate_id = $1 and note is not null", [ids.cand]))!.n), 0);
    assert.equal(Number((await db.one("select count(*)::int as n from audit_log where entity = 'candidate' and entity_id = $1 and ip is not null and user_id is null", [String(ids.cand)]))!.n), 0);
    assert.equal(Number((await db.one("select count(*)::int as n from documents where owner_type = 'candidate' and owner_id = $1", [ids.cand]))!.n), 0);
    const c = await db.one("select first_name, phone, id_number_enc, anonymised_at from candidates where id = $1", [ids.cand]);
    assert.equal(c!.first_name, "Removed");
    assert.equal(c!.phone, null);
    assert.equal(c!.id_number_enc, null);
  });

  test("older plain-JSON ID readings are sealed at start-up", async () => {
    const { sealLegacyReadings } = await import("../src/documents.js");
    const doc = (await db.one(
      `insert into documents (owner_type, owner_id, category, filename, mime, size, sensitive, data, extracted)
       values ('employee', $1, 'id', 'id.pdf', 'application/pdf', 1, true, '\\x00', '{"kind":"document","idNumber":"8805055009081","dateOfBirth":"1988-05-05"}') returning id`,
      [ids.emp],
    ))!.id;
    await sealLegacyReadings();
    const x = (await db.one<{ extracted: Record<string, unknown> }>("select extracted from documents where id = $1", [doc]))!.extracted;
    assert.doesNotMatch(JSON.stringify(x), /8805055009081/);
    assert.equal(visibleExtract(x, "id", true)!.idNumber, "8805055009081");
  });

  test("data protection is the owner's alone: others see how it's kept, never change it or see who looked", async () => {
    await db.q("update users set is_owner = (id = $1)", [ids.senior_manager]);
    for (const who of ["director", "hr_manager", "finance_manager"]) {
      const r = await call(who, "GET", "/api/auth/protected");
      assert.equal(r.status, 200, who);
      assert.equal(r.json!.isOwner, false);
      assert.equal(r.json!.owner, null, `${who} sees no controls, warnings or unlock log`);
      assert.ok(r.json!.unlockMinutes > 0);
      assert.doesNotMatch(r.text, /AES|DATA_KEY|ADMIN_PASSWORD/, "nothing about how the server keeps it");
      assert.equal((await call(who, "PUT", "/api/auth/protected/settings", { unlockMinutes: 30 })).status, 403);
      assert.equal((await call(who, "POST", "/api/auth/protected/lock-all", {})).status, 403);
    }
    const owner = await call("senior_manager", "GET", "/api/auth/protected");
    assert.equal(owner.json!.isOwner, true);
    assert.ok(Array.isArray(owner.json!.owner.recent));
    assert.equal((await call("senior_manager", "PUT", "/api/auth/protected/settings", { unlockMinutes: 20 })).status, 200);
    assert.equal((await call("senior_manager", "GET", "/api/auth/me")).json!.user.owner, true);
    assert.equal((await call("director", "GET", "/api/auth/me")).json!.user.owner, false);
    await call("senior_manager", "PUT", "/api/auth/protected/settings", { unlockMinutes: 15 });
  });

  test("logins as in Puriflow Ops: resets need the authorisation code, and Senior Manager and Director logins are the owner's", async () => {
    const { _resetWrongCodes } = await import("../src/resetCode.js");
    _resetWrongCodes();
    await db.q("update users set is_owner = (id = $1)", [ids.senior_manager]);
    // a second Senior Manager, not the owner
    const { hashPassword } = await import("../src/auth.js");
    ids.sm2 = (await db.one("insert into users (email, name, role, password_hash) values ('sm2@puriflow.test', 'Second Manager', 'senior_manager', $1) returning id", [await hashPassword(PASSWORD)]))!.id;
    jars.sm2 = (await call(null, "POST", "/api/auth/login", { email: "sm2@puriflow.test", password: PASSWORD })).jar;

    // a reset needs the code; the wrong one is refused
    const none = await call("sm2", "POST", `/api/users/${ids.interviewer}/reset-password`, {});
    assert.equal(none.status, 400);
    assert.match(none.json!.error, /authorisation code/);
    assert.equal((await call("sm2", "POST", `/api/users/${ids.interviewer}/reset-password`, { code: "99999" })).status, 403);
    const ok = await call("sm2", "POST", `/api/users/${ids.interviewer}/reset-password`, { code: "131-00" });
    assert.equal(ok.status, 200, "spaces and dashes don't matter");
    assert.match(ok.json!.tempPassword, /^\S{10,}$/);
    assert.equal((await call("interviewer", "GET", "/api/auth/me")).json!.user, null, "signed out everywhere");
    jars.interviewer = (await call(null, "POST", "/api/auth/login", { email: "interviewer@puriflow.test", password: ok.json!.tempPassword })).jar;
    const me = await call("interviewer", "GET", "/api/auth/me");
    assert.equal(me.json!.user.mustChangePassword ?? me.json!.user.must_change_password, true, "they choose their own at sign-in");
    assert.equal((await call("interviewer", "POST", "/api/auth/password", { current: ok.json!.tempPassword, next: PASSWORD })).status, 200);

    // never one's own, and a Director's or the owner's only by the owner
    assert.equal((await call("sm2", "POST", `/api/users/${ids.sm2}/reset-password`, { code: "13100" })).status, 400);
    assert.match((await call("sm2", "POST", `/api/users/${ids.director}/reset-password`, { code: "13100" })).json!.error, /Only the owner/);
    assert.equal((await call("sm2", "POST", `/api/users/${ids.senior_manager}/reset-password`, { code: "13100" })).status, 403);

    // adding, promoting and switching off management logins: the owner, with the code
    const newDirector = { firstName: "Nandi", surname: "Zulu", email: "nandi@puriflow.test", role: "director" };
    assert.match((await call("sm2", "POST", "/api/users", { ...newDirector, code: "13100" })).json!.error, /Only the owner/);
    assert.equal((await call("senior_manager", "POST", "/api/users", newDirector)).status, 400, "the owner still needs the code");
    const made = await call("senior_manager", "POST", "/api/users", { ...newDirector, code: "13100" });
    assert.equal(made.status, 200);
    assert.equal((await call("sm2", "PATCH", `/api/users/${ids.finance_manager}`, { role: "director", code: "13100" })).status, 403);
    assert.equal((await call("sm2", "PATCH", `/api/users/${made.json!.id}`, { active: false, code: "13100" })).status, 403);
    assert.equal((await call("senior_manager", "PATCH", `/api/users/${made.json!.id}`, { active: false })).status, 400);
    assert.equal((await call("senior_manager", "PATCH", `/api/users/${made.json!.id}`, { active: false, code: "13100" })).status, 200);
    // other logins as before, no code
    assert.equal((await call("sm2", "PATCH", `/api/users/${ids.finance_manager}`, { phone: "082 000 0000" })).status, 200);

    // five wrong codes lock it for 15 minutes, recorded
    for (let i = 0; i < 4; i++) assert.equal((await call("sm2", "POST", `/api/users/${ids.interviewer}/reset-password`, { code: "00000" })).status, 403);
    const fifth = await call("sm2", "POST", `/api/users/${ids.interviewer}/reset-password`, { code: "00000" });
    assert.match(fifth.json!.error, /fifth wrong one/);
    assert.equal((await call("sm2", "POST", `/api/users/${ids.interviewer}/reset-password`, { code: "13100" })).status, 429, "even the right code waits");
    assert.equal(await audits("user.reset_code_locked"), 1);
    _resetWrongCodes();
  });

  test("team chat: each login reads only its conversations; Hiring and Management carry candidates", async () => {
    const chans = async (who: string) => ((await call(who, "GET", "/api/chat/channels")).json!.channels as { id: string }[]).map((c) => c.id);
    assert.deepEqual(await chans("senior_manager"), ["everyone", "hiring", "management"]);
    assert.deepEqual(await chans("director"), ["everyone", "hiring", "management"]);
    assert.deepEqual(await chans("hr_manager"), ["everyone", "hiring"]);
    assert.deepEqual(await chans("interviewer"), ["everyone", "hiring"]);
    assert.deepEqual(await chans("finance_manager"), ["everyone"]);
    assert.equal((await call(null, "GET", "/api/chat/channels")).status, 401);

    // Finance can't read or write Hiring; HR can't read Management
    assert.equal((await call("finance_manager", "GET", "/api/chat/messages?channel=hiring")).status, 403);
    assert.equal((await call("finance_manager", "POST", "/api/chat/messages", { channel: "hiring", body: "hi" })).status, 403);
    assert.equal((await call("hr_manager", "GET", "/api/chat/messages?channel=management")).status, 403);

    // a message about a candidate: in Hiring, with their name read from the candidate
    const cid = (await db.one("insert into candidates (first_name, last_name, stage) values ('Lerato', 'Dlamini', 'applied') returning id"))!.id;
    const sent = await call("hr_manager", "POST", "/api/chat/messages", { channel: "hiring", body: "Strong on Excel. Thoughts?", candidateId: cid });
    assert.equal(sent.status, 201);
    assert.deepEqual(sent.json!.message.candidate, { id: cid, name: "Lerato Dlamini", gone: false });
    assert.equal(sent.json!.message.mine, true);
    // an anonymised candidate (POPIA clean-up, above) shows as such: the chat never kept the name
    const old = await call("hr_manager", "POST", "/api/chat/messages", { channel: "hiring", body: "Archive?", candidateId: ids.cand });
    assert.match(old.json!.message.candidate.name, /^Removed applicant/);
    await call("hr_manager", "DELETE", `/api/chat/messages/${old.json!.message.id}`);
    // never in Everyone, where Finance reads
    const wrong = await call("hr_manager", "POST", "/api/chat/messages", { channel: "everyone", body: "About this one", candidateId: cid });
    assert.equal(wrong.status, 400);
    // ID numbers stay out
    const id = await call("hr_manager", "POST", "/api/chat/messages", { channel: "hiring", body: "His ID is 850505 5800 086" });
    assert.equal(id.status, 400);
    assert.match(id.json!.error, /ID numbers/);

    // the interviewer sees it as new; reading it clears it
    const before = await call("interviewer", "GET", "/api/chat/channels");
    assert.equal(before.json!.channels.find((c: { id: string }) => c.id === "hiring").unread, 1);
    const since = await call("interviewer", "GET", `/api/chat/since?after=${sent.json!.message.id - 1}`);
    assert.equal(since.json!.messages.filter((m: { removed: boolean }) => !m.removed).length, 1);
    assert.equal(since.json!.messages[0].mine, false);
    await call("interviewer", "POST", "/api/chat/read", { channel: "hiring", upTo: sent.json!.message.id });
    assert.equal((await call("interviewer", "GET", "/api/chat/channels")).json!.channels.find((c: { id: string }) => c.id === "hiring").unread, 0);
    // and Finance never hears of it
    assert.equal((await call("finance_manager", "GET", "/api/chat/since?after=0")).json!.messages.length, 0);

    // only the writer or the owner takes a message back; it reads "removed"
    await db.q("update users set is_owner = (id = $1)", [ids.senior_manager]);
    const mid = sent.json!.message.id;
    assert.equal((await call("interviewer", "DELETE", `/api/chat/messages/${mid}`)).status, 403);
    assert.equal((await call("hr_manager", "DELETE", `/api/chat/messages/${mid}`)).status, 200);
    const gone = (await call("interviewer", "GET", "/api/chat/messages?channel=hiring")).json!.messages.find((m: { id: number }) => m.id === mid);
    assert.equal(gone.removed, true);
    assert.equal(gone.body, "");
    assert.equal(gone.candidate, null);
    const other = await call("interviewer", "POST", "/api/chat/messages", { channel: "everyone", body: "Lunch at 1?" });
    assert.equal((await call("director", "DELETE", `/api/chat/messages/${other.json!.message.id}`)).status, 403, "a Director isn't the owner");
    assert.equal((await call("senior_manager", "DELETE", `/api/chat/messages/${other.json!.message.id}`)).status, 200);
    assert.equal(await audits("chat.remove"), 1, "the owner removing someone else's message is recorded");
  });

  test("my notes: each login sees, edits and deletes only its own", async () => {
    const made = await call("finance_manager", "POST", "/api/chat/notes", { body: "Check overtime for week 41" });
    assert.equal(made.status, 201);
    const nid = made.json!.note.id;
    assert.equal((await call("finance_manager", "GET", "/api/chat/notes")).json!.notes.length, 1);
    assert.equal((await call("senior_manager", "GET", "/api/chat/notes")).json!.notes.length, 0, "not even the owner reads them");
    assert.equal((await call("senior_manager", "PATCH", `/api/chat/notes/${nid}`, { body: "x" })).status, 404);
    assert.equal((await call("senior_manager", "DELETE", `/api/chat/notes/${nid}`)).status, 404);
    assert.equal((await call("finance_manager", "POST", "/api/chat/notes", { body: "ID 8505055800086" })).status, 400);
    assert.equal((await call("finance_manager", "POST", "/api/chat/notes", { body: "   " })).status, 400);
    const edited = await call("finance_manager", "PATCH", `/api/chat/notes/${nid}`, { body: "Check overtime for weeks 41 and 42" });
    assert.equal(edited.json!.note.body, "Check overtime for weeks 41 and 42");
    assert.equal((await call("finance_manager", "DELETE", `/api/chat/notes/${nid}`)).status, 200);
    assert.equal((await call("finance_manager", "GET", "/api/chat/notes")).json!.notes.length, 0);
  });

  test("the test email: Settings logins only, one at a time (a double click sends one), never the password", async () => {
    const { fakeSmtp, testCertificate } = await import("./fake-smtp.js");
    const { trustTestCertificate } = await import("../src/email.js");
    const cert = testCertificate();
    if (!cert) return;
    // a slow mail server, so the second click lands while the first test is still talking to it
    const slow = await fakeSmtp({ tlsFromStart: true, key: cert.key, cert: cert.cert, delayMs: 400 });
    const saved = { ...process.env };
    try {
      trustTestCertificate(cert.cert);
      Object.assign(process.env, { SMTP_HOST: "127.0.0.1", SMTP_PORT: String(slow.port), SMTP_SECURE: "true", SMTP_USER: "careers@puriflow.test", SMTP_PASSWORD: "Mailbox-Pw-123", SMTP_FROM: "careers@puriflow.test" });
      assert.equal((await call("interviewer", "POST", "/api/email/test", { to: "x@puriflow.test" })).status, 403, "only logins with Settings");
      const status = await call("senior_manager", "GET", "/api/email/status");
      assert.deepEqual(status.json!.server, { host: "127.0.0.1", port: slow.port, security: "SSL/TLS" });
      assert.doesNotMatch(status.text, /Mailbox-Pw/);
      const [a, b] = await Promise.all([
        call("senior_manager", "POST", "/api/email/test", { to: "owner@puriflow.test" }),
        call("senior_manager", "POST", "/api/email/test", { to: "owner@puriflow.test" }),
      ]);
      const codes = [a.status, b.status].sort();
      assert.deepEqual(codes, [200, 409], "one is sent, the other is told to wait");
      const sent = a.status === 200 ? a : b;
      assert.equal(sent.json!.ok, true, JSON.stringify(sent.json));
      assert.match((a.status === 409 ? a : b).json!.error, /already on its way/);
      assert.equal(slow.messages.length, 1, "one email, not two");
      assert.doesNotMatch(sent.text, /Mailbox-Pw/);
      // no address typed: the test goes to the login's own address
      const own = await call("senior_manager", "POST", "/api/email/test", {});
      assert.equal(own.json!.to, "senior_manager@puriflow.test");
      assert.equal(await audits("email.test"), 2);
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
      trustTestCertificate(null);
      await slow.close();
    }
  });

  test("sign-out time: each person picks 15, 30, 60 or 120 minutes, within the longest a Director allows", async () => {
    const { sha256 } = await import("../src/crypto.js");
    const login = async (who: string, email: string) => {
      const r = await call(null, "POST", "/api/auth/login", { email, password: PASSWORD });
      assert.equal(r.status, 200);
      jars[who] = r.jar;
      return sha256(decodeURIComponent(/phr_sid=([^;]+)/.exec(jars[who])![1]!));
    };
    const unused = (hash: string, minutes: number) => db.q("update sessions set last_seen_at = now() - make_interval(mins => $2) where token_hash = $1", [hash, minutes]);
    const meOf = async (who: string) => (await call(who, "GET", "/api/auth/me")).json!.user;
    let hash = await login("idle", "finance_manager@puriflow.test");
    // nothing chosen: the company's default, every choice open
    let me = await meOf("idle");
    assert.equal(me.idleMinutes, config.idleMinutes);
    assert.deepEqual(me.signOut, { minutes: config.idleMinutes, mine: null, choices: [15, 30, 60, 120], max: 120 });
    // an hour: the page is told, and the server keeps the session for the hour (and its margin), not the default
    assert.equal((await call("idle", "PUT", "/api/auth/idle", { minutes: 60 })).status, 200);
    me = await meOf("idle");
    assert.equal(me.idleMinutes, 60);
    assert.equal(me.signOut.mine, 60);
    await unused(hash, 50);
    assert.equal((await meOf("idle"))?.email, "finance_manager@puriflow.test", "still in after 50 minutes");
    await unused(hash, 66);
    assert.equal(await meOf("idle"), null, "out after the hour and the margin");
    // only the four choices
    hash = await login("idle", "finance_manager@puriflow.test");
    assert.equal((await call("idle", "PUT", "/api/auth/idle", { minutes: 45 })).status, 400);
    assert.equal((await call("idle", "PUT", "/api/auth/idle", { minutes: 600 })).status, 400);
    // the longest for everyone: Directors and the Senior Manager only
    assert.equal((await call("hr_manager", "PUT", "/api/auth/signout-limit", { maxMinutes: 30 })).status, 403);
    assert.equal((await call("interviewer", "PUT", "/api/auth/signout-limit", { maxMinutes: 30 })).status, 403);
    assert.equal((await call("director", "PUT", "/api/auth/signout-limit", { maxMinutes: 30 })).status, 200);
    // a choice above it counts as the limit, on the page and on the server
    me = await meOf("idle");
    assert.equal(me.idleMinutes, 30);
    assert.equal(me.signOut.max, 30);
    assert.equal(me.signOut.mine, 60, "their choice is kept for when the limit is raised");
    await unused(hash, 36);
    assert.equal(await meOf("idle"), null, "out after the limit and the margin");
    hash = await login("idle", "finance_manager@puriflow.test");
    const refused = await call("idle", "PUT", "/api/auth/idle", { minutes: 60 });
    assert.equal(refused.status, 400);
    assert.match(String(refused.json!.error ?? refused.text), /longest allowed is 30 minutes/);
    assert.equal((await call("idle", "PUT", "/api/auth/idle", { minutes: 15 })).status, 200);
    assert.equal((await meOf("idle")).idleMinutes, 15);
    await unused(hash, 21);
    assert.equal(await meOf("idle"), null, "out after their own 15 minutes");
    // raised again: back to two hours for anyone who wants it
    assert.equal((await call("senior_manager", "PUT", "/api/auth/signout-limit", { maxMinutes: 120 })).status, 200);
    assert.equal(await audits("settings.signout_limit"), 2);
  });

  test("Settings › Messages: HR changes a message's wording, everyone reads it, checks and stale saves refused, the original put back", async () => {
    // nothing changed yet
    assert.deepEqual((await call("interviewer", "GET", "/api/messages")).json!.messages, []);
    const body = "Hi {First name}, we'd love to see you on {Date and time} at {Place}.\n\n{Your name}, Puriflow";
    // only HR (Directors, HR Managers and the Senior Manager) change it
    assert.equal((await call("interviewer", "PUT", "/api/messages/interview_invite", { subject: "Interview", body })).status, 403);
    assert.equal((await call("finance_manager", "PUT", "/api/messages/interview_invite", { subject: "Interview", body })).status, 403);
    assert.equal((await call("hr_manager", "PUT", "/api/messages/no_such_message", { subject: "x", body })).status, 404);
    // a detail the message can't fill, or the access code taken out of the test invitation, is refused with the reason
    const unknown = await call("hr_manager", "PUT", "/api/messages/interview_invite", { subject: "Interview", body: "Hi {First name}, your salary is {Salary}." });
    assert.equal(unknown.status, 400);
    assert.match(unknown.text, /\{Salary\} isn't a detail this message can fill in/);
    const noCode = await call("hr_manager", "PUT", "/api/messages/test_invite", { subject: "Test", body: "Hi {First name}, open {Test link}." });
    assert.equal(noCode.status, 400);
    assert.match(noCode.text, /Keep \{Access code\}/);
    assert.equal((await call("hr_manager", "PUT", "/api/messages/interview_invite", { subject: "", body })).status, 400, "an email subject is needed");
    // saved, and read by everyone signed in (every screen that prepares a message uses it)
    const ok = await call("hr_manager", "PUT", "/api/messages/interview_invite", { subject: "  Interview at Puriflow ", body: `${body}\r\n`, since: null });
    assert.equal(ok.status, 200);
    const list = (await call("interviewer", "GET", "/api/messages")).json!.messages;
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "interview_invite");
    assert.equal(list[0].subject, "Interview at Puriflow");
    assert.equal(list[0].body, body);
    assert.equal(list[0].by_name, "Test hr_manager");
    // a second window that loaded it before that save is refused rather than overwriting it
    assert.equal((await call("director", "PUT", "/api/messages/interview_invite", { subject: "Old", body, since: null })).status, 409);
    assert.equal((await call("director", "PUT", "/api/messages/interview_invite", { subject: "Newer", body, since: list[0].updated_at })).status, 200);
    // Elara's drafts use it too
    const { savedText } = await import("../src/routes/messages.js");
    assert.equal((await savedText("interview_invite"))!.subject, "Newer");
    // the Academy messages have no subject
    assert.equal((await call("hr_manager", "PUT", "/api/messages/academy_reset", { body: "Code: {Reset code}" })).status, 200);
    assert.equal((await savedText("academy_reset"))!.subject, null);
    // put back: the default is used again
    assert.equal((await call("interviewer", "DELETE", "/api/messages/interview_invite")).status, 403);
    assert.equal((await call("hr_manager", "DELETE", "/api/messages/interview_invite")).status, 200);
    assert.equal(await savedText("interview_invite"), null);
    assert.equal(await audits("message.edited"), 3);
    assert.equal(await audits("message.reset"), 1);
    await call("hr_manager", "DELETE", "/api/messages/academy_reset");
  });

  test("a vacancy updated after its advert was written: the advert says it has the old details, and Update writes it from the new ones", async () => {
    const body = (o: Record<string, unknown> = {}) => ({
      title: "Retail Administrator", location: "Fourways", employmentType: "Permanent", salary: "R9 000 per month", closingDate: null,
      summary: "Run the front counter.", duties: "Invoices\nStock counts", requirements: "Matric", benefits: "", screening: [], status: "draft", ...o,
    });
    const made = await call("hr_manager", "POST", "/api/vacancies", body());
    assert.equal(made.status, 200);
    const vid = made.json!.id as number;
    // no advert yet: changes are just saved
    assert.deepEqual((await call("hr_manager", "PUT", `/api/vacancies/${vid}`, body({ salary: "R9 500 per month" }))).json!.advertOutdated, []);
    assert.equal((await call("hr_manager", "POST", `/api/vacancies/${vid}/generate`, { useAi: false })).status, 200);
    assert.equal((await call("hr_manager", "POST", `/api/vacancies/${vid}/adverts/approve`)).status, 200);
    let v = (await call("hr_manager", "GET", `/api/vacancies/${vid}`)).json!.vacancy;
    assert.equal(v.advert_state, "approved");
    assert.match(v.adverts.gumtree, /R9 500/);
    // the owner's case: the salary and the closing date change after the advert was approved
    const saved = await call("hr_manager", "PUT", `/api/vacancies/${vid}`, body({ salary: "R11 000 per month", closingDate: "2099-12-31" }));
    assert.deepEqual(saved.json!.advertOutdated.sort(), ["Closing date", "Salary"]);
    v = (await call("hr_manager", "GET", `/api/vacancies/${vid}`)).json!.vacancy;
    assert.equal(v.advert_state, "outdated", "not shown as approved any more");
    assert.deepEqual([...v.advert_stale_fields].sort(), ["Closing date", "Salary"]);
    assert.match(v.adverts.gumtree, /R9 500/, "the advert itself isn't rewritten behind HR's back");
    // saving again with nothing that shows in the advert changed adds nothing; another change is added to the list
    assert.deepEqual((await call("hr_manager", "PUT", `/api/vacancies/${vid}`, body({ salary: "R11 000 per month", closingDate: "2099-12-31" }))).json!.advertOutdated, []);
    await call("hr_manager", "PUT", `/api/vacancies/${vid}`, body({ salary: "R11 000 per month", closingDate: "2099-12-31", requirements: "Matric and 2 years in retail" }));
    v = (await call("hr_manager", "GET", `/api/vacancies/${vid}`)).json!.vacancy;
    assert.deepEqual([...v.advert_stale_fields].sort(), ["Closing date", "Requirements", "Salary"]);
    // it can't be approved for posting with the old details
    const refused = await call("hr_manager", "POST", `/api/vacancies/${vid}/adverts/approve`);
    assert.equal(refused.status, 409);
    assert.match(refused.text, /changed after this advert was written/);
    // the list shows it needs updating
    const listed = (await call("hr_manager", "GET", "/api/vacancies")).json!.vacancies.find((x: { id: number }) => x.id === vid);
    assert.equal(listed.advert_state, "outdated");
    // Update: written from the new details, the old version kept, the list cleared, approval needed again
    assert.equal((await call("hr_manager", "POST", `/api/vacancies/${vid}/generate`, { useAi: false, replace: true })).status, 200);
    v = (await call("hr_manager", "GET", `/api/vacancies/${vid}`)).json!.vacancy;
    assert.match(v.adverts.gumtree, /R11 000/);
    assert.match(v.adverts.linkedin, /R11 000/);
    assert.doesNotMatch(v.adverts.gumtree, /R9 500/);
    assert.deepEqual(v.advert_stale_fields, []);
    assert.equal(v.advert_state, "draft");
    assert.equal(v.advert_history.length, 1);
    // or kept as it is, when the change doesn't show in it
    await call("hr_manager", "PUT", `/api/vacancies/${vid}`, body({ salary: "R11 000 per month", closingDate: "2099-12-31", requirements: "Matric and 2 years in retail", benefits: "Staff discount" }));
    assert.equal((await call("interviewer", "POST", `/api/vacancies/${vid}/adverts/keep`)).status, 403);
    assert.equal((await call("hr_manager", "POST", `/api/vacancies/${vid}/adverts/keep`)).status, 200);
    v = (await call("hr_manager", "GET", `/api/vacancies/${vid}`)).json!.vacancy;
    assert.deepEqual(v.advert_stale_fields, []);
    assert.equal((await call("hr_manager", "POST", `/api/vacancies/${vid}/adverts/approve`)).status, 200);
    assert.equal(await audits("vacancy.advert_kept"), 1);
  });

  test("questions to ask: one list per candidate, from the test review, the CV check, the AI while scoring and their own; never scored", async () => {
    const made = await call("hr_manager", "POST", "/api/candidates", { firstName: "Bongani", lastName: "Zwane", phone: "082 000 0320", stage: "shortlisted" });
    const cid = made.json!.id as number;
    // what the test review and the CV check suggested
    const roleId = (await db.one<{ id: number }>("select id from job_roles limit 1"))!.id;
    await db.q(
      `insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint, submitted_at, ai_report)
       values ($1, $2, 'QQQQ-1111', 'remote', 'submitted', 1, 60, '{}', now(), $3)`,
      [cid, roleId, JSON.stringify({ followUpQuestions: ["Walk me through how you would chase an unpaid invoice.", "How do you check a delivery before it leaves?"] })],
    );
    await db.q("update candidates set ai_profile = $2 where id = $1", [cid, JSON.stringify({ cv: { interviewQuestions: [{ question: "Tell me about the stock counts at Clicks.", why: "x" }] } })]);
    let got = await call("interviewer", "GET", `/api/candidates/${cid}/questions`);
    assert.equal(got.status, 200);
    assert.deepEqual(got.json!.questions, []);
    assert.equal(got.json!.suggestions.test.length, 2);
    assert.deepEqual(got.json!.suggestions.cv, ["Tell me about the stock counts at Clicks."]);
    // finance can't see or change them
    assert.equal((await call("finance_manager", "GET", `/api/candidates/${cid}/questions`)).status, 403);
    assert.equal((await call("finance_manager", "POST", `/api/candidates/${cid}/questions`, { texts: ["x?"] })).status, 403);
    // added from the test review; pasted as a numbered list: one each, numbers taken off, the same question not twice
    assert.equal((await call("hr_manager", "POST", `/api/candidates/${cid}/questions`, { texts: got.json!.suggestions.test, source: "test" })).json!.added, 2);
    const pasted = await call("interviewer", "POST", `/api/candidates/${cid}/questions`, {
      texts: ["1. Why are you leaving your current job?\n2) What would your last manager say about your timekeeping?\n- how do you check a delivery before it leaves"],
    });
    assert.equal(pasted.status, 200);
    assert.equal(pasted.json!.added, 2);
    assert.equal(pasted.json!.skipped, 1, "already on the list, whatever its capitals and closing mark");
    const qs = pasted.json!.questions as { id: number; text: string; source: string; asked_at: string | null; asked_in: number | null; answer: string | null }[];
    assert.deepEqual(qs.map((x) => x.source), ["test", "test", "mine", "mine"]);
    assert.equal(qs[2].text, "Why are you leaving your current job?");
    // the suggestions left are the ones not added yet
    got = await call("interviewer", "GET", `/api/candidates/${cid}/questions`);
    assert.deepEqual(got.json!.suggestions.test, []);
    assert.equal(got.json!.suggestions.cv.length, 1);
    // asked in an interview, with what they said; an interview of another candidate is refused
    const tpl = (await db.one<{ id: number }>(
      "insert into interview_templates (role_slug, key, title, body) values ('ops', 'ops-q-test', 'Operations interview', $1) returning id",
      [JSON.stringify({ role: "ops", title: "Ops", howToRun: [], scoringScale: [], probingGuide: [], consistencyChecks: [], knockoutRule: "", decisionRules: [],
        parts: [{ code: "A", title: "Part A", tests: "Judgement", minutes: 10, points: 100, questions: [{ code: "A1", title: "Late delivery", ask: "A customer's water is late. What do you do?", probes: ["What else?"], lookFors: [{ text: "Calls the customer first" }, { text: "Checks the route sheet" }], redFlags: ["Blames the driver"] }] }] })],
    ))!.id;
    const iv = (await db.one<{ id: number }>("insert into interviews (candidate_id, template_id) values ($1, $2) returning id", [cid, tpl]))!.id;
    const other = (await db.one<{ id: number }>("insert into interviews (candidate_id, template_id) values ($1, $2) returning id", [ids.cand, tpl]))!.id;
    assert.equal((await call("interviewer", "PATCH", `/api/candidate-questions/${qs[0].id}`, { asked: true, interviewId: other })).status, 400);
    let after = (await call("interviewer", "PATCH", `/api/candidate-questions/${qs[0].id}`, { asked: true, interviewId: iv })).json!.questions;
    assert.ok(after[0].asked_at);
    assert.equal(after[0].asked_in, iv);
    after = (await call("interviewer", "PATCH", `/api/candidate-questions/${qs[0].id}`, { answer: "  Would call the customer and the bank.  ", interviewId: iv })).json!.questions;
    assert.equal(after[0].answer, "Would call the customer and the bank.");
    // writing down an answer marks it asked
    after = (await call("interviewer", "PATCH", `/api/candidate-questions/${qs[2].id}`, { answer: "Wants to grow", interviewId: iv })).json!.questions;
    assert.ok(after[2].asked_at);
    assert.equal(after[2].asked_in, iv);
    // edited, unticked, removed
    after = (await call("interviewer", "PATCH", `/api/candidate-questions/${qs[3].id}`, { text: "What would your last manager say about your reliability?" })).json!.questions;
    assert.equal(after[3].text, "What would your last manager say about your reliability?");
    after = (await call("interviewer", "PATCH", `/api/candidate-questions/${qs[2].id}`, { asked: false })).json!.questions;
    assert.equal(after[2].asked_at, null);
    assert.equal(after[2].asked_in, null);
    assert.equal((await call("interviewer", "DELETE", `/api/candidate-questions/${qs[3].id}`)).json!.questions.length, 3);
    assert.equal((await call("interviewer", "DELETE", `/api/candidate-questions/${qs[3].id}`)).status, 404);
    // never part of the interview's score
    assert.deepEqual((await db.one<{ scores: unknown }>("select scores from interviews where id = $1", [iv]))!.scores, {});

    // AI follow-ups while scoring: what wasn't heard yet and what they said go to the AI; nothing is saved until added
    const { _useAiForTests } = await import("../src/ai.js");
    const sent: string[] = [];
    const answer = { followUps: [{ question: "What would you tell the customer about when it will arrive?", checks: "Keeps the customer informed" }, { question: "Where would you look first?", checks: "Checks the route sheet" }] };
    _useAiForTests({
      beta: {
        messages: {
          stream: (p: { messages: { content: { text: string }[] }[] }) => {
            sent.push(p.messages[0].content.map((c) => c.text).join(""));
            const res = { model: "test", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }], usage: { input_tokens: 10, output_tokens: 5 }, parsed_output: answer };
            return { on: () => undefined, finalMessage: async () => res };
          },
        },
      },
    } as never);
    const savedKey = config.anthropicKey;
    try {
      config.anthropicKey = "";
      assert.equal((await call("interviewer", "POST", `/api/interviews/${iv}/followups`, { code: "A1" })).status, 503, "AI off: said so");
      config.anthropicKey = "sk-ant-test-key-for-follow-ups-000000";
      assert.equal((await call("finance_manager", "POST", `/api/interviews/${iv}/followups`, { code: "A1" })).status, 403);
      assert.equal((await call("interviewer", "POST", `/api/interviews/${iv}/followups`, { code: "Z9" })).status, 404);
      const r = await call("interviewer", "POST", `/api/interviews/${iv}/followups`, {
        code: "A1",
        current: { ticks: { "0": "U" }, notes: "Said they would phone the customer straight away." },
      });
      assert.equal(r.status, 200);
      assert.deepEqual(r.json!.followUps, answer.followUps);
      assert.match(sent[0], /Calls the customer first \(heard: unprompted\)/);
      assert.match(sent[0], /Checks the route sheet \(heard: not yet\)/);
      assert.match(sent[0], /phone the customer straight away/);
      assert.match(sent[0], /don't repeat\): What else\?/);
      assert.equal((await call("interviewer", "GET", `/api/candidates/${cid}/questions`)).json!.questions.length, 3, "suggestions aren't saved by themselves");
      assert.equal((await call("interviewer", "POST", `/api/candidates/${cid}/questions`, { texts: [answer.followUps[0].question], source: "ai" })).json!.added, 1);
    } finally {
      config.anthropicKey = savedKey;
      _useAiForTests(null);
    }
    // removed with the rest of an unsuccessful applicant's information
    const { anonymiseCandidate } = await import("../src/routes/recruit.js");
    await anonymiseCandidate(cid);
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from candidate_questions where candidate_id = $1", [cid]))!.n, 0);
    assert.equal((await call("interviewer", "POST", `/api/candidates/${cid}/questions`, { texts: ["x?"] })).status, 410);
  });

  test("each interview draws its own questions from the role's pool: no AI, knock-outs always, the least-asked next; scores never lost quietly", async () => {
    const lf = [{ text: "Checks the records" }, { text: "Tells the manager" }, { text: "Writes it down" }];
    const qq = (code: string, extra: Record<string, unknown> = {}) => ({ code, title: `Question ${code}`, ask: `What about ${code}?`, lookFors: lf, redFlags: ["Ignores it"], ...extra });
    // the pack with its pool merged in, as the loader keeps it: part A asks 1 star + 2 others of 2 + 5, plus its knock-out
    const pack = {
      role: "admin-assistant", title: "Admin Pool Test — Structured Interview & Assessment Pack", howToRun: [], scoringScale: [], probingGuide: [], consistencyChecks: [], knockoutRule: "", decisionRules: [], level: "experienced",
      parts: [
        { code: "A", title: "Track record", tests: "x", minutes: 20, points: 60, draw: { star: 1, other: 2, calc: 0 },
          questions: [qq("A1", { star: true }), qq("A2", { star: true }), qq("A3"), qq("A4"), qq("A5"), qq("A6"), qq("A7"), qq("A8", { knockout: "Keeps the money" })] },
        { code: "B", title: "Numbers", tests: "x", minutes: 10, points: 40, draw: { star: 0, other: 0, calc: 1 },
          questions: [qq("B1", { lookFors: [], answerKey: { rows: [{ problem: "VAT", strongAnswer: "R150" }] } }), qq("B2", { lookFors: [], answerKey: { rows: [{ problem: "Total", strongAnswer: "R90" }] } })] },
      ],
    };
    await db.q("delete from interview_templates where key like 'pool-test%'");
    const base = (await db.one<{ id: number }>(
      "insert into interview_templates (role_slug, key, title, body, series, active) values ('admin-assistant', 'pool-test-v1', $1, $2, 'pool-test', true) returning id",
      [pack.title, JSON.stringify(pack)],
    ))!.id;
    const person = async (n: string, k: number) => (await call("hr_manager", "POST", "/api/candidates", { firstName: n, lastName: "Pool", phone: `082 000 05${String(k).padStart(2, "0")}`, stage: "shortlisted" })).json!.id as number;
    const book = async (cid: number, day: number) =>
      (await call("hr_manager", "POST", "/api/interviews", { candidateId: cid, templateId: base, scheduledAt: new Date(Date.now() + day * 86_400_000).toISOString(), durationMin: 60 })).json!.id as number;
    const asked = async (iv: number) => {
      const t = (await call("interviewer", "GET", `/api/interviews/${iv}`)).json!.interview;
      return { t, codes: t.template.parts.flatMap((p: { questions: { code: string }[] }) => p.questions.map((x) => x.code)) as string[] };
    };
    const savedKey = config.anthropicKey;
    config.anthropicKey = ""; // no AI at all: drawing never needs it
    try {
      const c1 = await person("Lindiwe", 1), c2 = await person("Sipho", 2), c3 = await person("Naledi", 3);
      const iv1 = await book(c1, 3);
      const one1 = await asked(iv1);
      assert.equal(one1.t.scorecard_origin, "generated");
      assert.equal(one1.t.level, "experienced");
      assert.equal(one1.codes.length, 5, "1 star + 2 others + the knock-out + 1 calculation");
      assert.ok(one1.codes.includes("A8"), "the knock-out is asked of everyone");
      assert.equal(one1.codes.filter((c) => c === "A1" || c === "A2").length, 1);
      assert.equal(one1.codes.filter((c) => c === "B1" || c === "B2").length, 1, "one calculation, with its own worked answer");
      assert.ok(!one1.t.template.parts.some((p: { draw?: unknown }) => p.draw), "the candidate's scorecard is just their questions");
      // the role pickers still offer the pack, never a candidate's own
      const list = (await call("interviewer", "GET", "/api/interviews/templates")).json!.templates as { id: number }[];
      assert.ok(list.some((t) => t.id === base) && !list.some((t) => t.id === one1.t.template_id));
      // the next candidate gets the questions asked least: none of the first one's others, the other star, the other calculation
      const iv2 = await book(c2, 4);
      const two = await asked(iv2);
      const others = (x: string[]) => x.filter((c) => ["A3", "A4", "A5", "A6", "A7"].includes(c));
      assert.equal(others(two.codes).filter((c) => others(one1.codes).includes(c)).length, 0, `${others(one1.codes)} then ${others(two.codes)}`);
      assert.notDeepEqual(two.codes.filter((c) => c.startsWith("B")), one1.codes.filter((c) => c.startsWith("B")));

      // New questions draws again: before scoring at once; after scoring only when asked, the scores kept in the history
      assert.equal((await call("hr_manager", "POST", `/api/interviews/${iv1}/new-questions`, {})).status, 200);
      const again = await asked(iv1);
      assert.notEqual(again.t.template_id, one1.t.template_id);
      assert.equal((await db.one<{ n: number }>("select count(*)::int as n from interview_templates where series = $1 and active", [`interview-${iv1}`]))!.n, 1, "one in use per interview");
      await call("interviewer", "POST", `/api/interviews/${iv1}/start`);
      await call("interviewer", "PUT", `/api/interviews/${iv1}`, { scores: { A8: { score: 4 } } });
      const refused = await call("hr_manager", "POST", `/api/interviews/${iv1}/new-questions`, {});
      assert.equal(refused.status, 409);
      assert.equal(refused.json!.scored, true);
      assert.equal((await call("interviewer", "POST", `/api/interviews/${iv1}/new-questions`, { replaceScores: true })).status, 403, "only HR");
      assert.equal((await call("hr_manager", "POST", `/api/interviews/${iv1}/new-questions`, { replaceScores: true })).status, 200);
      assert.deepEqual((await asked(iv1)).t.scores, {});
      assert.ok((await db.one<{ n: number }>("select count(*)::int as n from record_changes where entity = 'interview' and entity_id = $1 and field = 'scorecard'", [iv1]))!.n >= 1, "the replaced scores are kept in the history");

      // HR edits a candidate's questions: still theirs, still out of the pickers, and their interview follows
      const mine = (await asked(iv1)).t;
      const tpl = (await call("hr_manager", "GET", `/api/interviews/templates/${mine.template_id}`)).json!.template;
      const edited = { ...tpl.body, parts: tpl.body.parts.map((p: { questions: { code: string }[] }) => ({ ...p, questions: p.questions.map((x) => (x.code === "A8" ? { ...x, ask: "Edited by HR?" } : x)) })) };
      const ed = await call("hr_manager", "POST", `/api/interviews/templates/${mine.template_id}/edit`, { body: edited, was: tpl.content_hash });
      assert.equal(ed.status, 200, JSON.stringify(ed.json));
      const after = (await asked(iv1)).t;
      assert.equal(after.template_id, ed.json!.id);
      assert.equal(after.scorecard_origin, "generated");
      assert.ok(!((await call("interviewer", "GET", "/api/interviews/templates")).json!.templates as { id: number }[]).some((t) => t.id === ed.json!.id));
      // drawing again later comes from the role's pack, not from the edited copy
      assert.equal((await call("hr_manager", "POST", `/api/interviews/${iv1}/new-questions`, {})).status, 200);
      assert.ok((await asked(iv1)).codes.length === 5);

      // an interview left on the whole pack (booked before it had a pool) gets its own questions when it's opened
      const iv3 = await book(c3, 5);
      await db.q("update interviews set template_id = $2 where id = $1", [iv3, base]);
      assert.equal((await asked(iv3)).codes.length, 5, "not the whole pool");
      // every booked interview nobody has scored: one press
      const all = await call("hr_manager", "POST", "/api/interviews/new-questions", {});
      assert.equal(all.status, 200);
      assert.ok(all.json!.count >= 2, `count ${all.json!.count}`);
      // completed: the record stays
      await call("interviewer", "PUT", `/api/interviews/${iv2}`, { scores: { A8: { score: 3 } }, status: "completed" });
      assert.equal((await call("hr_manager", "POST", `/api/interviews/${iv2}/new-questions`, { replaceScores: true })).status, 409);

      // one left on an older version without a pool, started but not scored yet: drawn from the pack in use now
      const whole = { ...pack, parts: pack.parts.map(({ draw: _d, ...p }) => p) };
      const older = (await db.one<{ id: number }>(
        "insert into interview_templates (role_slug, key, title, body, series, active) values ('admin-assistant', 'pool-test-v0', $1, $2, 'pool-test', false) returning id",
        [pack.title, JSON.stringify(whole)],
      ))!.id;
      const iv4 = await book(await person("Thabo", 4), 6);
      await db.q("update interviews set template_id = $2, status = 'in_progress' where id = $1", [iv4, older]);
      const four = await asked(iv4);
      assert.equal(four.t.scorecard_origin, "generated");
      assert.equal(four.codes.length, 5, "its own questions, not the whole pack");
    } finally {
      config.anthropicKey = savedKey;
    }
  });

  test("Not on the CV and gaps as questions: the findings kept word for word, each row's question beside it, offered with the CV check's", async () => {
    const made = await call("hr_manager", "POST", "/api/candidates", { firstName: "Ayanda", lastName: "Mthembu", phone: "082 000 0321", stage: "shortlisted" });
    const cid = made.json!.id as number;
    const QUOTES = "No job lists quotations or invoices. This is not shown as a gap, but test whether she has prepared or sent either, and in which system.";
    const RECON = "No reconciliation of POS takings, invoices or proof of payment is listed. Test whether she has matched payments to sales or invoices.";
    const rows = [
      { requirement: "Customer service", status: "proven", met: "yes", essential: true, finding: "Five years at a till.", evidence: "Cashier" },
      { requirement: "Quotations and invoicing", status: "not_evidenced", met: "unclear", essential: true, basis: "role", finding: QUOTES, evidence: null },
      { requirement: "Reconciling payments (POS, invoices, proof of payment)", status: "not_evidenced", met: "unclear", essential: true, finding: RECON, evidence: null },
      { requirement: "Rentals", status: "gap", met: "no", basis: "stated", finding: "No rental work appears in any job.", evidence: null, question: "Have you handled bookings, rental agreements or returns of any kind?" },
    ];
    const profile = { generatedAt: "2026-10-25T08:00:00Z", cv: { vacancyTitle: "Retail Administrator", interviewQuestions: [{ question: "Tell me about the stock counts.", why: "x" }], suitability: { rating: "possible", rationale: "x", requirements: rows } } };
    await db.q("update candidates set ai_profile = $2 where id = $1", [cid, JSON.stringify(profile)]);

    const { _useAiForTests } = await import("../src/ai.js");
    const sent: string[] = [];
    const answer = {
      questions: [
        { row: 1, question: "Have you prepared or sent quotations or invoices? Which system or source documents did you use for billing, or was a supervisor or admin responsible for that?" },
        { row: 2, question: "Talk me through how you reconciled payments at the end of the day: the POS takings, the cash against the system, the card machine against the system. How did you sort out a difference?" },
      ],
    };
    _useAiForTests({
      beta: {
        messages: {
          stream: (p: { system: string; messages: { content: { text: string }[] }[] }) => {
            sent.push(`${p.system}\n${p.messages[0].content.map((c) => c.text).join("")}`);
            const res = { model: "test", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }], usage: { input_tokens: 10, output_tokens: 5 }, parsed_output: answer };
            return { on: () => undefined, finalMessage: async () => res };
          },
        },
      },
    } as never);
    const savedKey = config.anthropicKey;
    try {
      config.anthropicKey = "";
      assert.equal((await call("hr_manager", "POST", `/api/candidates/${cid}/ai/cv-questions`)).status, 503, "AI off: said so");
      config.anthropicKey = "sk-ant-test-key-for-gap-questions-0000";
      assert.equal((await call("finance_manager", "POST", `/api/candidates/${cid}/ai/cv-questions`)).status, 403);
      const r = await call("hr_manager", "POST", `/api/candidates/${cid}/ai/cv-questions`);
      assert.equal(r.status, 200);
      // only the rows without a question go, with their findings word for word
      assert.equal(sent.length, 1);
      assert.ok(sent[0].includes(QUOTES) && sent[0].includes(RECON), "the findings as written");
      assert.ok(!sent[0].includes("Five years at a till") && !sent[0].includes("No rental work"), "proven rows, and rows already asked, are not sent");
      assert.match(sent[0], /Keep its meaning exactly/);
      const after = r.json!.profile.cv.suitability.requirements as { finding: string; question?: string }[];
      assert.equal(after[1].finding, QUOTES, "the finding is unchanged");
      assert.equal(after[1].question, answer.questions[0].question);
      assert.equal(after[2].finding, RECON);
      assert.equal(after[2].question, answer.questions[1].question);
      assert.equal(after[3].question, rows[3].question, "a row's own question is kept");
      assert.equal(after[0].question, undefined, "a proven row has none");
      // asked again: nothing left to write, no AI call
      assert.equal((await call("hr_manager", "POST", `/api/candidates/${cid}/ai/cv-questions`)).status, 200);
      assert.equal(sent.length, 1);
      // offered under "From the CV check", after its own questions, once each
      const got = (await call("interviewer", "GET", `/api/candidates/${cid}/questions`)).json!;
      assert.deepEqual(got.suggestions.cv, ["Tell me about the stock counts.", answer.questions[0].question, answer.questions[1].question, rows[3].question]);
      // the CV read again while the questions were written: the new reading is kept as it is
      await db.q("update candidates set ai_profile = jsonb_set(ai_profile, '{cv,suitability,requirements,1}', $2::jsonb) where id = $1", [cid, JSON.stringify({ ...rows[1], question: undefined })]);
      const { _useAiForTests: use } = await import("../src/ai.js");
      use({
        beta: {
          messages: {
            stream: () => {
              const later = { questions: [{ row: 1, question: "Late question?" }] };
              // a new reading lands while the AI writes
              void db.q("update candidates set ai_profile = jsonb_set(ai_profile, '{generatedAt}', '\"2026-10-25T09:00:00Z\"') where id = $1", [cid]);
              const res = { model: "test", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(later) }], usage: { input_tokens: 1, output_tokens: 1 }, parsed_output: later };
              return { on: () => undefined, finalMessage: async () => (await new Promise((x) => setTimeout(x, 50)), res) };
            },
          },
        },
      } as never);
      const raced = (await call("hr_manager", "POST", `/api/candidates/${cid}/ai/cv-questions`)).json!.profile.cv.suitability.requirements;
      assert.equal(raced[1].question, undefined, "not written into a newer reading");
    } finally {
      config.anthropicKey = savedKey;
      _useAiForTests(null);
    }
  });

  test("questions to ask come with what a strong answer covers: written once, ticked as heard, written again for new words", async () => {
    const made = await call("hr_manager", "POST", "/api/candidates", { firstName: "Palesa", lastName: "Listen", phone: "082 000 0622", stage: "shortlisted" });
    const cid = made.json!.id as number;
    await call("interviewer", "POST", `/api/candidates/${cid}/questions`, { texts: ["How do you reconcile the till at the end of the day?\nWhat's the last mistake you made with an invoice?"], source: "mine" });
    const { _useAiForTests } = await import("../src/ai.js");
    const sent: string[] = [];
    _useAiForTests({
      beta: {
        messages: {
          stream: (p: { messages: { content: { text: string }[] }[] }) => {
            const text = p.messages[0].content.map((c) => c.text).join("");
            sent.push(text);
            const n = (text.match(/^\d+\. /gm) ?? []).length;
            const answer = { answers: Array.from({ length: n }, (_, i) => ({ n: i + 1, points: [`Point one for ${i + 1}`, `Point two for ${i + 1}`, `Point three for ${i + 1}`] })) };
            const res = { model: "test", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }], usage: { input_tokens: 10, output_tokens: 5 }, parsed_output: answer };
            return { on: () => undefined, finalMessage: async () => res };
          },
        },
      },
    } as never);
    const savedKey = config.anthropicKey;
    try {
      config.anthropicKey = "";
      const off = await call("interviewer", "POST", `/api/candidates/${cid}/questions/expect`);
      assert.equal(off.status, 200);
      assert.equal(off.json!.ai, false, "AI off: the list still opens, without points");
      config.anthropicKey = "sk-ant-test-key-for-expected-answers-0";
      let qs = (await call("interviewer", "POST", `/api/candidates/${cid}/questions/expect`)).json!.questions;
      assert.deepEqual(qs.map((x: { expect: string[] }) => x.expect.length), [3, 3]);
      assert.match(sent[0]!, /1\. How do you reconcile the till/);
      // asked again: nothing left to write, no AI call
      await call("interviewer", "POST", `/api/candidates/${cid}/questions/expect`);
      assert.equal(sent.length, 1);
      // ticking what was heard marks the question asked
      qs = (await call("interviewer", "PATCH", `/api/candidate-questions/${qs[0].id}`, { heard: [2, 0, 2] })).json!.questions;
      assert.deepEqual(qs[0].heard, [0, 2]);
      assert.ok(qs[0].asked_at, "hearing a point means it was asked");
      assert.equal((await call("interviewer", "PATCH", `/api/candidate-questions/${qs[0].id}`, { heard: [12] })).status, 400);
      // new words: the points go, and are written again for them
      qs = (await call("interviewer", "PATCH", `/api/candidate-questions/${qs[1].id}`, { text: "Tell me about an invoice you got wrong and what you changed." })).json!.questions;
      assert.equal(qs[1].expect, null);
      assert.deepEqual(qs[1].heard, []);
      assert.deepEqual(qs[0].heard, [0, 2], "the other question keeps its ticks");
      qs = (await call("interviewer", "POST", `/api/candidates/${cid}/questions/expect`)).json!.questions;
      assert.equal(qs[1].expect.length, 3);
      assert.equal(sent.length, 2);
      assert.ok(!sent[1]!.includes("reconcile the till"), "only the question without points is sent");
      // the same words saved again keep their points
      qs = (await call("interviewer", "PATCH", `/api/candidate-questions/${qs[1].id}`, { text: "Tell me about an invoice you got wrong and what you changed." })).json!.questions;
      assert.equal(qs[1].expect.length, 3);
      assert.equal((await call("finance_manager", "POST", `/api/candidates/${cid}/questions/expect`)).status, 403);
    } finally {
      config.anthropicKey = savedKey;
      _useAiForTests(null);
    }
  });

  test("admin tests take 90 minutes: the roles, their saved templates and codes not yet started (the owner, 26 Oct 2026)", async () => {
    const { ADMIN_BLUEPRINT, STANDARD_BLUEPRINT } = await import("../../shared/assess.js");
    const fsm = await import("node:fs");
    const role = async (slug: string) => (await db.one<{ id: number; blueprint: { durationMin: number; sections: { section: string; suggestedMin: number }[] } }>("select id, blueprint from job_roles where slug = $1", [slug]))!;
    assert.equal(ADMIN_BLUEPRINT.durationMin, 90);
    assert.equal(ADMIN_BLUEPRINT.sections.reduce((n, x) => n + x.suggestedMin, 0), 90, "the sections add up to the time allowed");
    // as a live database has them: on the 65-minute standard, with a saved template and codes out
    for (const [slug, title] of [["admin-receptionist", "Admin Receptionist"], ["operations-manager", "Operations Manager"]])
      await db.q(
        `insert into job_roles (slug, title, department, blueprint) values ($1, $2, 'Admin', $3)
         on conflict (slug) do update set blueprint = excluded.blueprint`,
        [slug, title, JSON.stringify(STANDARD_BLUEPRINT)],
      );
    const rec = await role("admin-receptionist");
    const tpl = (await db.one<{ id: number }>("insert into assessment_templates (title, role_id, duration_min, status) values ('Admin 40', $1, 65, 'approved') returning id", [rec.id]))!.id;
    const shortTpl = (await db.one<{ id: number }>("insert into assessment_templates (title, role_id, duration_min, status) values ('Admin 20', $1, 35, 'approved') returning id", [rec.id]))!.id;
    const cand = (await call("hr_manager", "POST", "/api/candidates", { firstName: "Time", lastName: "Check", phone: "082 000 0644" })).json!.id as number;
    // numbered: "issued" and "in_progress" made in the same millisecond had the same code
    let made = 0;
    const attempt = async (status: string, started: boolean) =>
      (await db.one<{ id: number }>(
        `insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint, started_at)
         values ($1, $2, $3, 'remote', $4, 1, 65, $5, $6) returning id`,
        [cand, rec.id, `T${Date.now().toString(36).slice(-6).toUpperCase()}${++made}`, status, JSON.stringify(STANDARD_BLUEPRINT), started ? new Date() : null],
      ))!.id;
    const waiting = await attempt("issued", false);
    const going = await attempt("in_progress", true);
    await db.q(fsm.readFileSync(new URL("../migrations/045_admin_test_time.sql", import.meta.url), "utf8"));
    const after = await role("admin-receptionist");
    assert.equal(after.blueprint.durationMin, 90);
    assert.deepEqual(after.blueprint.sections.map((x) => [x.section, x.suggestedMin]), [["quick", 18], ["calc", 14], ["scenario", 58]]);
    assert.equal((await role("operations-manager")).blueprint.durationMin, 65, "other roles keep their time");
    const minutes = async (sql: string, id: number) => (await db.one<{ m: number }>(sql, [id]))!.m;
    assert.equal(await minutes("select duration_min as m from assessment_templates where id = $1", tpl), 90);
    assert.equal(await minutes("select duration_min as m from assessment_templates where id = $1", shortTpl), 50, "a shorter template grows in proportion");
    assert.equal(await minutes("select duration_min as m from attempts where id = $1", waiting), 90, "a code not yet started gets the longer time");
    assert.equal(await minutes("select (blueprint->>'durationMin')::int as m from attempts where id = $1", waiting), 90);
    assert.equal(await minutes("select duration_min as m from attempts where id = $1", going), 65, "a test already under way keeps its time");
    // run again: nothing grows twice
    await db.q(fsm.readFileSync(new URL("../migrations/045_admin_test_time.sql", import.meta.url), "utf8"));
    assert.equal(await minutes("select duration_min as m from assessment_templates where id = $1", tpl), 90);
    assert.equal(await minutes("select duration_min as m from assessment_templates where id = $1", shortTpl), 50);
    assert.equal(await minutes("select duration_min as m from attempts where id = $1", waiting), 90);
    assert.equal((await role("admin-receptionist")).blueprint.durationMin, 90);
  });

  test("the Puriflow Ops sign-in rule: the cookie ends with the browser, an unused session is refused, 12 hours at most", async () => {
    const { sha256 } = await import("../src/crypto.js");
    const r = await call(null, "POST", "/api/auth/login", { email: "interviewer@puriflow.test", password: PASSWORD });
    assert.equal(r.status, 200);
    const sid = r.cookies.find((c) => c.startsWith("phr_sid=")) ?? "";
    assert.match(sid, /^phr_sid=/);
    assert.doesNotMatch(sid, /expires=|max-age=/i, "a browser-session cookie");
    const jar = r.jar;
    const hash = sha256(decodeURIComponent(/phr_sid=([^;]+)/.exec(jar)![1]!));
    jars.rule = jar;
    const me = await call("rule", "GET", "/api/auth/me");
    assert.equal(me.json!.user.email, "interviewer@puriflow.test");
    assert.equal(me.json!.user.idleMinutes, config.idleMinutes, "the page is told when to sign out");
    const life = (await db.one<{ hours: number }>("select extract(epoch from expires_at - created_at)::float / 3600 as hours from sessions where token_hash = $1", [hash]))!;
    assert.ok(Math.abs(life.hours - 12) < 0.01, "12 hours at most");

    // used within the time: still in, and the use is noted
    await db.q("update sessions set last_seen_at = now() - interval '20 minutes' where token_hash = $1", [hash]);
    assert.equal((await call("rule", "GET", "/api/auth/me")).json!.user.email, "interviewer@puriflow.test");
    let age = 1e9;
    for (let i = 0; i < 20 && age >= 60; i++) {
      age = (await db.one<{ age: number }>("select extract(epoch from now() - last_seen_at)::float as age from sessions where token_hash = $1", [hash]))!.age;
      if (age >= 60) await new Promise((ok) => setTimeout(ok, 50));
    }
    assert.ok(age < 60, "a request counts as use");
    // unused beyond the idle time and its margin: refused, whatever the cookie says
    await db.q("update sessions set last_seen_at = now() - make_interval(mins => $2) where token_hash = $1", [hash, config.idleMinutes + 6]);
    assert.equal((await call("rule", "GET", "/api/auth/me")).json!.user, null);
    assert.equal((await call("rule", "GET", `/api/candidates/${ids.cand}`)).status, 401);
    // and past the 12 hours, even in use
    const again = await call(null, "POST", "/api/auth/login", { email: "interviewer@puriflow.test", password: PASSWORD });
    jars.rule = again.jar;
    await db.q("update sessions set expires_at = now() - interval '1 second' where token_hash = $1", [sha256(decodeURIComponent(/phr_sid=([^;]+)/.exec(jars.rule)![1]!))]);
    assert.equal((await call("rule", "GET", "/api/auth/me")).json!.user, null);
  });
});
