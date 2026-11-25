// Two people saving the same record: a save made from a screen opened before someone else's save is refused instead of
// silently overwriting it, and a person's own saves one after another never trip over each other (audit §15). Run:
// npm test. The database part runs only when STALE_TEST_DATABASE_URL points at a scratch database whose name ends in
// _test (it is wiped); otherwise it is skipped.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";
import { sessionMiddleware, type Role } from "../src/auth.js";
import { config } from "../src/config.js";
import { errorHandler, HttpError } from "../src/http.js";
import { assertFresh, assertUnchanged } from "../src/fresh.js";
import { mergeNotes } from "../../shared/interview.js";
import { STANDARD_BLUEPRINT } from "../../shared/assess.js";
import { jarOf } from "./cookies.js";

test("field by field: blank and null match, text ignores outer spaces, objects compare in any key order", () => {
  const row = { a: null, b: " x ", c: { y: 1, x: [2, 3] }, d: "2026-10-15", e: 3, f: {}, g: [] };
  assert.doesNotThrow(() => assertUnchanged(row, { a: "", b: "x", c: { x: [2, 3], y: 1 }, d: "2026-10-15", e: 3, f: null, g: null }, "m"));
  assert.throws(
    () => assertUnchanged(row, { b: "y" }, "Changed."),
    (e: HttpError) => e.status === 409 && e.message === "Changed. Reload to see the change, then make yours again.",
  );
  // the order of a list is part of it
  assert.throws(() => assertUnchanged(row, { c: { x: [3, 2], y: 1 } }, "m"));
  // one level into a JSON column; a column the record doesn't have is left alone
  assert.doesNotThrow(() => assertUnchanged({ details: { q: "BCom" } }, { "details.q": "BCom", nope: "z" }, "m"));
  assert.throws(() => assertUnchanged({ details: { q: "BSc" } }, { "details.q": "BCom" }, "m"));
  // a screen that doesn't say what it started from is let through, as before
  assert.doesNotThrow(() => assertUnchanged(row, undefined, "m"));
});

test("whole record: the time the screen had must still be the latest", () => {
  const t = new Date("2026-10-15T08:00:00.123Z");
  assert.doesNotThrow(() => assertFresh(t, t.toISOString(), "m"));
  assert.doesNotThrow(() => assertFresh(t, undefined, "m"));
  // nothing there yet, as the screen saw
  assert.doesNotThrow(() => assertFresh(null, null, "m"));
  // created or saved again meanwhile
  assert.throws(() => assertFresh(t, null, "m"), (e: HttpError) => e.status === 409);
  assert.throws(() => assertFresh(t, "2026-10-15T07:59:00.000Z", "m"), (e: HttpError) => e.status === 409);
});

test("interview notes written at the same time: both are kept", () => {
  assert.deepEqual(mergeNotes("Good start", "Good start\nKnows RO", "Good start"), { notes: "Good start\nKnows RO", merged: false });
  assert.deepEqual(mergeNotes("Good start\nLate", "Good start\nKnows RO", "Good start"), { notes: "Good start\nLate\n\nKnows RO", merged: true });
  assert.deepEqual(mergeNotes("Theirs", "Mine", null), { notes: "Theirs\n\nMine", merged: true });
  assert.deepEqual(mergeNotes("Same", "Same", "Old"), { notes: "Same", merged: false });
});

// ---------------------------------------------------------------- with a database

const DB_URL = process.env.STALE_TEST_DATABASE_URL ?? "";
const dbReady = /_test(\?|$)/.test(DB_URL);

describe("two people, one record", { skip: dbReady ? false : "set STALE_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let base = "";
  let server: import("node:http").Server;
  let db: typeof import("../src/db.js");
  const ids: Record<string, number> = {};
  const jars: Record<string, string> = {};
  const PASSWORD = "Pass12345word";
  // A and B: two managers with the same rights, on two devices
  const [A, B] = ["senior_manager", "director"] as const;

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, {
      method,
      headers: { cookie: jars[who], ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: Record<string, any> | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: r.status, json, text, cookie: r.headers.get("set-cookie") };
  };
  const stale = (r: { status: number; json: Record<string, any> | null }) => {
    assert.equal(r.status, 409, JSON.stringify(r.json));
    assert.match(String(r.json?.error), /changed after you opened (it|them)\. Reload to see the change, then make yours again\.$/);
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
    const { teamRouter } = await import("../src/routes/team.js");
    const { candidatesRouter } = await import("../src/routes/candidates.js");
    const { pipelineRouter } = await import("../src/routes/pipeline.js");
    const { interviewsRouter } = await import("../src/routes/interviews.js");
    const { recruitRouter } = await import("../src/routes/recruit.js");
    const { assessRouter } = await import("../src/routes/assess.js");
    const { templatesRouter } = await import("../src/routes/templates.js");
    const { knowledgeRouter } = await import("../src/knowledge/routes.js");

    const app = express();
    app.use(express.json());
    app.use(sessionMiddleware);
    app.use("/api/auth", authRouter);
    app.use("/api/interviews", interviewsRouter);
    app.use("/api", knowledgeRouter);
    app.use("/api", recruitRouter);
    app.use("/api", teamRouter);
    app.use("/api", assessRouter);
    app.use("/api", candidatesRouter);
    app.use("/api", pipelineRouter);
    app.use("/api", templatesRouter);
    app.use(errorHandler);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const hash = await hashPassword(PASSWORD);
    for (const role of [A, B] as Role[]) {
      await db.q("insert into users (email, name, role, password_hash) values ($1, $2, $3, $4)", [`${role}@puriflow.test`, `Test ${role}`, role, hash]);
      const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${role}@puriflow.test`, password: PASSWORD }) });
      assert.equal(r.status, 200, `login ${role}`);
      jars[role] = jarOf(r);
    }
    ids.role = (await db.one("insert into job_roles (slug, title, department, blueprint) values ('ops', 'Operations Manager', 'Operations', $1) returning id", [JSON.stringify(STANDARD_BLUEPRINT)]))!.id;
    ids.cand = (await db.one("insert into candidates (first_name, last_name, phone, email, role_id, details) values ('Johan', 'Botha', '082 000 0104', 'johan@example.com', $1, '{\"qualification\":\"Matric\"}') returning id", [ids.role]))!.id;
    ids.vac = (await db.one("insert into vacancies (title, slug, role_id, location, status, adverts) values ('Operations Manager', 'ops-manager', $1, 'Pretoria', 'open', $2) returning id", [ids.role, JSON.stringify({ linkedin: "Join us", gumtree: "Hiring", whatsapp: "Apply" })]))!.id;
    ids.emp = (await db.one("insert into employees (first_name, last_name, start_date) values ('Nomsa', 'Khumalo', '2024-01-08') returning id"))!.id;
    ids.leave = (await db.one("insert into leave_records (employee_id, type, start_date, end_date, days, note) values ($1, 'annual', '2026-11-02', '2026-11-03', 2, 'Wedding') returning id", [ids.emp]))!.id;
    ids.ref = (await db.one("insert into reference_checks (candidate_id, referee_name, phone) values ($1, 'Marlene Jacobs', '011 000 0211') returning id", [ids.cand]))!.id;
    const body = { key: "stale-q", roles: ["ops"], section: "quick", type: "mcq", topic: "Customer", difficulty: 1, competency: "Customer service", prompt: "Pick one", options: [{ text: "Right", correct: true }, { text: "Wrong" }] };
    ids.q = (await db.one("insert into questions (key, roles, section, type, topic, body, competency) values ('stale-q', '{ops}', 'quick', 'mcq', 'Customer', $1, 'Customer service') returning id", [JSON.stringify(body)]))!.id;
    ids.tpl = (await db.one("insert into assessment_templates (title, role_id, question_ids, duration_min) values ('Ops paper', $1, $2, 60) returning id", [ids.role, [ids.q]]))!.id;
    ids.kc = (await db.one("insert into knowledge_checks (employee_id, title, status, items) values ($1, 'October check', 'draft', '[]') returning id", [ids.emp]))!.id;
    const ivTemplate = {
      role: "ops",
      title: "Ops interview",
      howToRun: [],
      scoringScale: [],
      probingGuide: [],
      consistencyChecks: [],
      parts: [
        {
          code: "A",
          title: "Part A",
          tests: "",
          minutes: 10,
          points: 100,
          questions: [
            { code: "A1", title: "First", ask: "?", lookFors: [], redFlags: [] },
            { code: "A2", title: "Second", ask: "?", lookFors: [], redFlags: [] },
          ],
        },
      ],
      knockoutRule: "",
      decisionRules: [
        { min: 70, decision: "Hire" },
        { min: 0, decision: "Decline" },
      ],
    };
    const ivt = (await db.one("insert into interview_templates (role_slug, key, title, body) values ('ops', 'ops-stale', 'Ops', $1) returning id", [JSON.stringify(ivTemplate)]))!.id;
    ids.iv = (await db.one("insert into interviews (candidate_id, template_id, status, scores, notes) values ($1, $2, 'in_progress', '{}', 'Good start') returning id", [ids.cand, ivt]))!.id;
  });

  after(() => {
    server?.close();
  });

  test("candidate details: a field someone changed meanwhile isn't overwritten; other fields still save", async () => {
    // A opened the form when the email was johan@example.com; B changes it first
    ok(await call(B, "PATCH", `/api/candidates/${ids.cand}`, { email: "j.botha@example.com", was: { email: "johan@example.com" } }));
    stale(await call(A, "PATCH", `/api/candidates/${ids.cand}`, { email: "johan.b@example.com", was: { email: "johan@example.com" } }));
    // A's change to another field (what A saw is still there) goes through, and a nested detail is checked too
    ok(await call(A, "PATCH", `/api/candidates/${ids.cand}`, { phone: "082 000 0999", was: { phone: "082 000 0104" } }));
    stale(await call(A, "PATCH", `/api/candidates/${ids.cand}`, { details: { qualification: "BCom" }, was: { "details.qualification": "Grade 11" } }));
    ok(await call(A, "PATCH", `/api/candidates/${ids.cand}`, { details: { qualification: "BCom" }, was: { "details.qualification": "Matric" } }));
    const c = await db.one("select email, phone, details from candidates where id = $1", [ids.cand]);
    assert.equal(c.email, "j.botha@example.com");
    assert.equal(c.phone, "082 000 0999");
    assert.equal(c.details.qualification, "BCom");
    // a stage move from the board (no `was`) is never blocked
    ok(await call(A, "PATCH", `/api/candidates/${ids.cand}`, { archived: false }));
  });

  test("vacancy and advert: a stale form is refused, a fresh one saves", async () => {
    const v = (await call(A, "GET", `/api/vacancies/${ids.vac}`)).json!.vacancy;
    const was = Object.fromEntries(["role_id", "title", "location", "employment_type", "seniority", "department", "salary", "closing_date", "summary", "duties", "requirements", "benefits", "screening", "min_experience_years", "apply_email", "status"].map((k) => [k, v[k] ?? null]));
    const form = { title: "Operations Manager", location: "Pretoria", status: "open" };
    // B closes it while A is still editing
    ok(await call(B, "PUT", `/api/vacancies/${ids.vac}`, { ...form, status: "closed", was }));
    stale(await call(A, "PUT", `/api/vacancies/${ids.vac}`, { ...form, location: "Centurion", was }));
    assert.equal((await db.one("select status, location from vacancies where id = $1", [ids.vac])).status, "closed");

    const texts = { linkedin: "Join us", gumtree: "Hiring", whatsapp: "Apply" };
    ok(await call(B, "PUT", `/api/vacancies/${ids.vac}/adverts`, { ...texts, gumtree: "Hiring now", was: texts }));
    stale(await call(A, "PUT", `/api/vacancies/${ids.vac}/adverts`, { ...texts, linkedin: "Come work with us", was: texts }));
    assert.equal((await db.one("select adverts from vacancies where id = $1", [ids.vac])).adverts.gumtree, "Hiring now");
  });

  test("pay figures: an empty month can't be filled twice, and saving again from the same screen works", async () => {
    const figures = { basic: 18000, paye: 1200, uifEmployee: 180, other: [] };
    const first = await call(A, "PUT", `/api/pay/2026-10/${ids.emp}`, { ...figures, expectedUpdatedAt: null });
    ok(first);
    // B's screen also showed "Not entered"
    stale(await call(B, "PUT", `/api/pay/2026-10/${ids.emp}`, { ...figures, basic: 19000, expectedUpdatedAt: null }));
    // A saves again with the time the first save answered with
    ok(await call(A, "PUT", `/api/pay/2026-10/${ids.emp}`, { ...figures, paye: 1300, expectedUpdatedAt: first.json!.updatedAt }));
    stale(await call(B, "PUT", `/api/pay/2026-10/${ids.emp}`, { ...figures, expectedUpdatedAt: first.json!.updatedAt }));
  });

  test("company details and pay rules: different settings both keep their change; the same one is refused", async () => {
    // both screens loaded the details as first set up (place Fourways)
    const loaded = (await call(A, "GET", "/api/settings/company")).json!.company;
    ok(await call(A, "PUT", "/api/settings/company", { set: { place: "Pretoria" }, was: { place: loaded.place } }));
    // B changes a different detail from a screen loaded before A's save
    ok(await call(B, "PUT", "/api/settings/company", { set: { signatory: "T. Khumalo" }, was: { signatory: loaded.signatory } }));
    stale(await call(B, "PUT", "/api/settings/company", { set: { place: "Centurion" }, was: { place: loaded.place } }));
    const now = (await call(A, "GET", "/api/settings/company")).json!.company;
    assert.deepEqual([now.place, now.signatory, now.defaultHours], ["Pretoria", "T. Khumalo", loaded.defaultHours]);
    // the whole set, as older screens send it, still works
    ok(await call(A, "PUT", "/api/settings/company", { ...now, defaultHours: "Mon–Fri 08:00–17:00" }));

    ok(await call(A, "PUT", "/api/settings/payroll", { set: { sdlEnabled: true }, was: { sdlEnabled: false } }));
    ok(await call(B, "PUT", "/api/settings/payroll", { set: { uifCeiling: 17712.5 }, was: { uifCeiling: 17712 } }));
    stale(await call(B, "PUT", "/api/settings/payroll", { set: { sdlEnabled: false }, was: { sdlEnabled: false } }));
    const r = await call(A, "PUT", "/api/settings/payroll", { set: {}, was: {} });
    assert.equal(r.json!.settings.sdlEnabled, true);
    assert.equal(r.json!.settings.uifCeiling, 17712.5);
  });

  test("leave, a reference and a position's setup: changed meanwhile, the older window is refused", async () => {
    const leaveWas = { type: "annual", start_date: "2026-11-02", end_date: "2026-11-03", days: 2, note: "Wedding" };
    ok(await call(B, "PUT", `/api/leave/${ids.leave}`, { type: "annual", startDate: "2026-11-02", endDate: "2026-11-04", days: 3, note: "Wedding", was: leaveWas }));
    stale(await call(A, "PUT", `/api/leave/${ids.leave}`, { type: "family", startDate: "2026-11-02", endDate: "2026-11-03", days: 2, note: "Wedding", was: leaveWas }));
    assert.equal(Number((await db.one("select days from leave_records where id = $1", [ids.leave])).days), 3);

    const refWas = { status: "pending", answers: {}, notes: null, recommend: null, rating: null };
    ok(await call(B, "PUT", `/api/references/${ids.ref}`, { status: "completed", answers: { q1: "Reliable" }, notes: "", recommend: "yes", rating: 4, was: refWas }));
    stale(await call(A, "PUT", `/api/references/${ids.ref}`, { status: "unreachable", answers: {}, notes: "No answer", recommend: null, rating: null, was: refWas }));
    assert.equal((await db.one("select status from reference_checks where id = $1", [ids.ref])).status, "completed");

    const role = (await call(A, "GET", "/api/roles")).json!.roles.find((r: { id: number }) => r.id === ids.role);
    const roleWas = { title: role.title, department: role.department, active: role.active, blueprint: role.blueprint };
    ok(await call(B, "PUT", `/api/roles/${ids.role}`, { title: "Operations Manager", department: "Ops", active: true, blueprint: STANDARD_BLUEPRINT, was: roleWas }));
    stale(await call(A, "PUT", `/api/roles/${ids.role}`, { title: "Ops Manager", department: "Operations", active: true, blueprint: STANDARD_BLUEPRINT, was: roleWas }));
  });

  test("question, template and knowledge check: a save from before someone else's is refused; one after another works", async () => {
    const q0 = (await call(A, "GET", `/api/questions/${ids.q}`)).json!.question;
    const body = { ...q0.body, prompt: "Pick the right one" };
    ok(await call(B, "PUT", `/api/questions/${ids.q}`, { body, status: "active", expectedUpdatedAt: q0.updated_at }));
    stale(await call(A, "PUT", `/api/questions/${ids.q}`, { body: { ...q0.body, prompt: "Choose one" }, status: "active", expectedUpdatedAt: q0.updated_at }));

    const t0 = (await call(A, "GET", `/api/assessment-templates/${ids.tpl}`)).json!.template;
    const first = await call(A, "PUT", `/api/assessment-templates/${ids.tpl}`, { title: "Ops paper (2026)", expectedUpdatedAt: t0.updated_at });
    ok(first);
    // A again, straight after, with the time its own save answered with
    ok(await call(A, "PUT", `/api/assessment-templates/${ids.tpl}`, { durationMin: 50, expectedUpdatedAt: first.json!.updatedAt }));
    stale(await call(B, "PUT", `/api/assessment-templates/${ids.tpl}`, { title: "Ops paper B", expectedUpdatedAt: t0.updated_at }));

    const k0 = (await call(A, "GET", `/api/knowledge/${ids.kc}`)).json!.check;
    const k1 = await call(B, "PATCH", `/api/knowledge/${ids.kc}`, { title: "October knowledge check", expectedUpdatedAt: k0.updated_at });
    ok(k1);
    stale(await call(A, "PATCH", `/api/knowledge/${ids.kc}`, { title: "Oct check", expectedUpdatedAt: k0.updated_at }));
    ok(await call(B, "PATCH", `/api/knowledge/${ids.kc}`, { title: "October knowledge check (v2)", expectedUpdatedAt: k1.json!.check.updated_at }));
  });

  test("interview scorecard: two interviewers scoring at once both keep their scores and notes", async () => {
    const a = await call(A, "PUT", `/api/interviews/${ids.iv}`, { scores: { A1: { score: 4 } }, merge: true, notes: "Good start\nKnows RO", notesWas: "Good start" });
    ok(a);
    const b = await call(B, "PUT", `/api/interviews/${ids.iv}`, { scores: { A2: { score: 2 } }, merge: true, notes: "Good start\nLate by 10 min", notesWas: "Good start" });
    ok(b);
    // B's answer carries A's score too, so B's screen catches up
    assert.deepEqual(b.json!.scores, { A1: { score: 4 }, A2: { score: 2 } });
    assert.equal(b.json!.notesMerged, true);
    const row = await db.one("select scores, notes, result from interviews where id = $1", [ids.iv]);
    assert.deepEqual(row.scores, { A1: { score: 4 }, A2: { score: 2 } });
    assert.equal(row.notes, "Good start\nKnows RO\n\nLate by 10 min");
    // the result counts both
    assert.equal(row.result.total, 60);
    // A rescoring A1 leaves B's A2 alone
    ok(await call(A, "PUT", `/api/interviews/${ids.iv}`, { scores: { A1: { score: 5 } }, merge: true }));
    assert.deepEqual((await db.one("select scores from interviews where id = $1", [ids.iv])).scores, { A1: { score: 5 }, A2: { score: 2 } });
  });
});
