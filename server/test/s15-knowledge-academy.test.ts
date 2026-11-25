// Employee knowledge checks from Puriflow Academy (spec 17 Oct 2026 §27–28): published lesson questions reach HR's
// bank read-only, a reworded question replaces the old one, and a paper draws first on what the employee completed,
// then HR's own questions, then the rest of their track. The end-to-end part runs both apps in-process and needs
// TEST_DATABASE_URL (HR) and ACADEMY_TEST_DATABASE_URL (the Academy), both throwaway databases.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { pickTiered, type AcademyKnowledge } from "../../shared/knowledge.js";
import { academyBankRows, tiers } from "../src/knowledge/academy.js";

const HR_DB = process.env.TEST_DATABASE_URL;
const AC_DB = process.env.ACADEMY_TEST_DATABASE_URL;
const SECRET = "hr-academy-test-secret-0123456789abcdef0123";

const lesson = (over: Partial<AcademyKnowledge["lessons"][number]> = {}): AcademyKnowledge["lessons"][number] => ({
  lessonId: "completing-a-delivery",
  version: 1,
  title: "Completing a delivery properly",
  label: "LOG 102·2",
  moduleCode: "LOG 102",
  moduleTitle: "The Driver App",
  milestone: 1,
  tracks: ["logistics"],
  questions: [
    { prompt: "What do you record on the Fulfil order screen?", critical: true, ref: "step-4", options: [{ text: "The physical count", correct: true, why: "Right." }, { text: "The order's quantities", correct: false, why: "The order is the plan." }] },
    { prompt: "Which two prove a delivery?", critical: false, ref: null, options: [{ text: "Customer signature", correct: true, why: "Yes." }, { text: "Driver signature", correct: true, why: "Yes." }, { text: "A photo", correct: false, why: "Optional." }] },
  ],
  ...over,
});

test("Academy questions become read-only employee questions, keyed by lesson and wording", () => {
  const [a, b] = academyBankRows({ lessons: [lesson()], completed: [] });
  assert.ok(a!.key.startsWith("academy:completing-a-delivery:"));
  assert.equal(a!.type, "mcq");
  assert.equal(b!.type, "multi", "two correct answers make a tick-all question");
  assert.equal(a!.competency, "LOG 102 The Driver App");
  assert.equal(a!.body.sourceRef, "Academy · LOG 102·2");
  assert.equal(a!.body.audience, "employee");
  assert.equal(a!.body.critical, true);
  assert.equal(a!.scope, "role");
  assert.equal(academyBankRows({ lessons: [lesson({ tracks: ["all"] })], completed: [] })[0]!.scope, "general", "Foundations are for everyone");
  const v2 = academyBankRows({ lessons: [lesson({ version: 2 })], completed: [] });
  assert.equal(v2[0]!.key, a!.key, "the same question in a new version keeps its key");
  const reworded = lesson();
  reworded.questions[0] = { ...reworded.questions[0]!, prompt: "What do you record when you fulfil an order?" };
  assert.notEqual(academyBankRows({ lessons: [reworded], completed: [] })[0]!.key, a!.key, "a reworded question is a new one");
});

test("a paper draws on what was taught, then HR's questions, then the rest of the track; fresh before recent", () => {
  type P = { id: number; competency: string | null; body: { critical?: boolean; lessonId?: string } } & Record<string, unknown>;
  const ac = (id: number, lessonId: string, critical = false): P => ({ id, competency: lessonId, body: { lessonId, critical } as never });
  const academy = [ac(1, "done-a"), ac(2, "done-a", true), ac(3, "not-yet"), ac(4, "not-yet", true)];
  const bank: P[] = [{ id: 10, competency: "Admin", body: {} as never }, { id: 11, competency: "Admin", body: {} as never }];
  const [taught, hr, rest] = tiers(academy as never[], bank as never[], new Set(["done-a"])) as unknown as P[][];
  assert.deepEqual(taught!.map((x) => x.id), [2, 1], "critical first among what was taught");
  assert.deepEqual(hr!.map((x) => x.id), [10, 11]);
  assert.deepEqual(rest!.map((x) => x.id), [4, 3]);
  assert.deepEqual(pickTiered([taught!, hr!, rest!], 3, new Set()).map((x) => x.id), [2, 1, 10]);
  assert.deepEqual(pickTiered([taught!, hr!, rest!], 3, new Set([2])).map((x) => x.id), [1, 10, 11], "a question from the last checks waits until every fresh one is used");
  assert.equal(new Set(pickTiered([taught!, hr!, rest!], 20, new Set([2, 10])).map((x) => x.id)).size, 6, "never the same question twice");
});

test("HR draws a knowledge check from the Academy's published lessons", { skip: (!HR_DB || !AC_DB) && "set TEST_DATABASE_URL and ACADEMY_TEST_DATABASE_URL to throwaway databases" }, async (t) => {
  // ---- the Academy: one published lesson the driver completed, one published lesson they haven't started, a draft ----
  process.env.ACADEMY_LINK_SECRET = SECRET;
  const pg = (await import("pg")).default;
  // a database of its own beside ACADEMY_TEST_DATABASE_URL: test files run side by side, and academy-link resets that one
  const own = new URL(AC_DB!);
  const name = `${own.pathname.slice(1)}_s15`;
  const admin = new pg.Client({ connectionString: Object.assign(new URL(AC_DB!), { pathname: "/postgres" }).toString() });
  await admin.connect();
  if (!(await admin.query("select 1 from pg_database where datname = $1", [name])).rowCount) await admin.query(`create database "${name.replace(/"/g, "")}"`);
  await admin.end();
  own.pathname = `/${name}`;
  const AC = own.toString();
  const reset = new pg.Client({ connectionString: AC });
  await reset.connect();
  await reset.query("drop schema public cascade; create schema public;");
  await reset.end();
  const acDb = await import("../../academy/server/src/db.js");
  await acDb.connect(AC, "");
  const academy = (await import("../../academy/server/src/app.js")).createApp().listen(0);
  const acBase = `http://127.0.0.1:${(academy.address() as AddressInfo).port}`;
  const publish = async (lessonId: string, module: string, quiz: unknown[], state = "published") => {
    const v = await acDb.one<{ id: number }>(
      `insert into lesson_versions (lesson_id, version, content_hash, tracks, milestone, section, sort, title, minutes, body, module, summary)
       values ($1, 1, $2, '{logistics}', 1, 'admin-log', 1102, $3, 5, $4, $5, '') returning id`,
      [lessonId, `h-${lessonId}`, `Lesson ${lessonId}`, JSON.stringify({ blocks: [], quiz }), module],
    );
    if (state === "draft") return;
    await acDb.q("update lesson_versions set state = 'in_review' where id = $1", [v!.id]);
    await acDb.q("update lesson_versions set state = 'approved', approved_by = 'Owner', approved_at = now() where id = $1", [v!.id]);
    await acDb.q("update lesson_versions set state = 'published', published_at = now() where id = $1", [v!.id]);
  };
  const quiz = (n: number, tag: string) =>
    Array.from({ length: n }, (_, i) => ({ q: `${tag} question ${i + 1}?`, critical: i === 0, ref: null, multi: false, options: [{ text: "Right", correct: true, why: "Yes." }, { text: "Wrong", correct: false, why: "No." }] }));
  await publish("done-lesson", "log-102", quiz(3, "Taught"));
  await publish("other-lesson", "log-201", quiz(3, "Untaught"));
  await publish("draft-lesson", "log-202", quiz(3, "Draft"), "draft");
  const number = "PA-TEST2345";
  const learner = await acDb.one<{ id: number }>("insert into learners (academy_number, display_name, track, status) values ($1, 'Thabo', 'logistics', 'active') returning id", [number]);
  await acDb.q("insert into lesson_progress (learner_id, lesson_id, version, state, completed_at) values ($1, 'done-lesson', 1, 'completed', now())", [learner!.id]);

  // ---- HR, with a driver who is that learner ----
  const { config } = await import("../src/config.js");
  config.databaseUrl = HR_DB!;
  config.academyUrl = acBase;
  config.academyLinkSecret = SECRET;
  const { connect, db, one, q } = await import("../src/db.js");
  await connect();
  const tag = Date.now().toString(36);
  const owner = (await one<{ id: number; name: string }>("insert into users (email, name, role, password_hash) values ($1, 'Owner', 'senior_manager', 'x') returning id, name", [`owner-${tag}@puriflow.test`]))!;
  const driver = (await one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title) values ($1, 'Thabo', 'Nkosi', 'Driver') returning id", [`D-${tag}`]))!.id;
  await q("delete from academy_learners where academy_number = $1", [number]);
  await q("insert into academy_learners (employee_id, academy_number, track) values ($1, $2, 'logistics')", [driver, number]);

  const express = (await import("express")).default;
  const { knowledgeRouter } = await import("../src/knowledge/routes.js");
  const { assessRouter } = await import("../src/routes/assess.js");
  const { errorHandler } = await import("../src/http.js");
  const hrApp = express();
  hrApp.use(express.json());
  hrApp.use((req, _res, next) => {
    req.user = { id: owner.id, email: "o@p.test", name: owner.name, role: "senior_manager", theme: "system", must_change_password: false };
    next();
  });
  hrApp.use("/api", knowledgeRouter);
  hrApp.use("/api", assessRouter);
  hrApp.use(errorHandler);
  const hr = hrApp.listen(0);
  const hrBase = `http://127.0.0.1:${(hr.address() as AddressInfo).port}`;
  t.after(async () => {
    hr.close();
    academy.close();
    await db().end();
    await acDb.db().end();
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(hrBase + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, data: (await r.json()) as any };
  };

  const pool = await call("GET", `/api/knowledge/pool/${driver}`);
  assert.equal(pool.status, 200, JSON.stringify(pool.data));
  assert.equal(pool.data.academy.track, "logistics");
  assert.equal(pool.data.academy.questions, 6, "the two published lessons, not the draft");
  assert.equal(pool.data.academy.taught, 3, "the lesson they completed");
  assert.equal(pool.data.academy.problem, null);

  const paper = await call("POST", "/api/knowledge", { employeeId: driver, count: 4 });
  assert.equal(paper.status, 200, JSON.stringify(paper.data));
  const items = paper.data.check.items as { prompt: string; sourceType: string; sourceRef: string }[];
  assert.equal(items.length, 4);
  assert.ok(items.slice(0, 3).every((i) => i.prompt.startsWith("Taught") && i.sourceType === "academy" && i.sourceRef.startsWith("Academy · ")), "what they were taught comes first");
  assert.ok(!items.some((i) => i.prompt.startsWith("Draft")), "never a lesson the owner hasn't published");

  // marked in HR, the result is the Competence on their Academy Home (owner, 18 Oct 2026)
  const checkId = paper.data.check.id as number;
  assert.equal((await call("POST", `/api/knowledge/${checkId}/issue`)).status, 200);
  const marks = items.map((_, i) => ({ awarded: i < 3 ? 1 : 0 }));
  const marked = await call("POST", `/api/knowledge/${checkId}/results`, { results: marks });
  assert.equal(marked.status, 200, JSON.stringify(marked.data));
  const competence = async () => {
    for (let i = 0; i < 40; i++) {
      const r = await acDb.one<{ pct: number | null }>("select competence_pct as pct from learners where academy_number = $1", [number]);
      if (r?.pct !== null && r?.pct !== undefined) return r.pct;
      await new Promise((ok) => setTimeout(ok, 50));
    }
    return null;
  };
  assert.equal(await competence(), 75, "3 of 4 reaches the Academy as 75%");
  assert.equal((await call("POST", `/api/knowledge/${checkId}/void`, { reason: "Marked against the wrong memo" })).status, 200);
  let after: number | null | undefined = 75;
  for (let i = 0; i < 40 && after !== null; i++) {
    after = (await acDb.one<{ pct: number | null }>("select competence_pct as pct from learners where academy_number = $1", [number]))?.pct;
    if (after !== null) await new Promise((ok) => setTimeout(ok, 50));
  }
  assert.equal(after, null, "a voided check no longer counts (none before it)");

  const academyQ = (await one<{ id: number }>("select id from questions where key like 'academy:done-lesson:%' limit 1"))!.id;
  const edit = await call("PATCH", `/api/questions/${academyQ}`, { status: "retired" });
  assert.equal(edit.status, 409, "an Academy question changes only in its lesson");

  // the owner retires a lesson: its questions leave the bank
  await acDb.q("update lesson_versions set state = 'retired', retired_at = now() where lesson_id = 'other-lesson'");
  const again = await call("GET", `/api/knowledge/pool/${driver}`);
  assert.equal(again.data.academy.questions, 3, "a retired lesson's questions leave the pool");
  assert.equal((await one<{ n: number }>("select count(*)::int as n from questions where key like 'academy:other-lesson:%' and status = 'retired'"))!.n, 3);
});
