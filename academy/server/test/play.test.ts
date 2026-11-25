// Water XP, Daily 3 and the Arcade against a real database: XP once per thing, the five-box schedule, the streak,
// stages that open in order and only after their lesson, and clears the server checks itself. Needs
// ACADEMY_TEST_DATABASE_URL; uses its own database (academy_play_test).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { signLink } from "../../../shared/server/academy-link.js";
import { CONFIDENTIALITY } from "../../../shared/confidentiality.js";
import { AVATAR_SETS, AVATARS } from "../../../shared/academy-avatars.js";
import { pipeStage } from "../../../shared/pipe-master-stages.js";
import type { QuizItem } from "../../../shared/lesson-format.js";
import { SOLUTIONS, turn } from "./pipe-solutions.js";

const url = process.env.ACADEMY_TEST_DATABASE_URL;
const SECRET = "test-link-secret-0123456789abcdef0123456789";
process.env.ACADEMY_LINK_SECRET = SECRET;
process.env.ACADEMY_ANSWERS_PER_MINUTE = "100000"; // these tests answer faster than any person (pace.test.ts checks the limit)
const skip = !url && "ACADEMY_TEST_DATABASE_URL not set";

let base = "";
let server: Server | undefined;
let q: (typeof import("../src/db.js"))["q"];
let quizOf: Map<string, QuizItem[]>;

before(async () => {
  if (!url) return;
  const pg = (await import("pg")).default;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  if (!(await admin.query("select 1 from pg_database where datname = 'academy_play_test'")).rowCount) await admin.query("create database academy_play_test");
  await admin.end();
  const u = new URL(url);
  u.pathname = "/academy_play_test";
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  await c.query("drop schema public cascade; create schema public;");
  await c.end();
  const db = await import("../src/db.js");
  await db.connect(u.toString(), "");
  q = db.q;
  // the real lessons, published as if the owner had approved them
  const { importLessons, loadLessons } = await import("../src/content.js");
  await importLessons();
  await q("update lesson_versions set state = 'in_review' where state = 'draft'");
  await q("update lesson_versions set state = 'approved', approved_by = 'test', approved_at = now() where state = 'in_review'");
  await q("update lesson_versions set state = 'published', published_at = now() where state = 'approved'");
  quizOf = new Map(loadLessons().lessons.map((l) => [l.doc.id, l.doc.quiz]));
  const { createApp } = await import("../src/app.js");
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.close();
  if (url) await (await import("../src/db.js")).db().end();
});

async function link(method: string, p: string, payload?: unknown) {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const res = await fetch(base + p, { method, headers: { ...signLink(SECRET, method, p, body), ...(body ? { "content-type": "application/json" } : {}) }, body: body || undefined });
  return { status: res.status, data: (await res.json().catch(() => null)) as any };
}

function client() {
  const call = async (method: string, p: string, payload?: unknown) => {
    const res = await fetch(base + p, {
      method,
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...(call.cookie ? { cookie: call.cookie } : {}) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const set = res.headers.get("set-cookie");
    if (set) call.cookie = set.split(";")[0]!;
    return { status: res.status, data: (await res.json().catch(() => null)) as any };
  };
  call.cookie = "";
  return call;
}

async function signaturePng() {
  const { Resvg } = await import("@resvg/resvg-js");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><path d="M10 80 C 60 10, 90 110, 140 50 S 220 30, 290 70" stroke="#0d2137" stroke-width="3" fill="none"/></svg>';
  return "data:image/png;base64," + Buffer.from(new Resvg(svg).render().asPng()).toString("base64");
}

let n = 0;
async function learner(track = "retail-administrator") {
  n++;
  const number = `PA-PXAYTTT${"ABCDEFGHJKMNPQRSTUVWXYZ"[n]}`;
  assert.equal((await link("PUT", `/link/learners/${number}`, { displayName: "Test Person", track, branch: null, startDate: null, status: "active", claimExpiresAt: new Date(Date.now() + 864e5).toISOString() })).status, 200);
  const p = client();
  assert.equal((await p("POST", "/api/auth/signup", { academyNumber: number, username: `play.${n}`, pin: "Water2026x" })).status, 200);
  assert.equal((await p("POST", "/api/confidentiality", { version: CONFIDENTIALITY.version, fullName: "Test Person", signature: await signaturePng(), agreed: true })).status, 200);
  const id = (await q<{ id: number }>("select id from learners where academy_number = $1", [number])).rows[0]!.id;
  return Object.assign(p, { id });
}

const rightAnswers = (lesson: string) => quizOf.get(lesson)!.map((x) => x.options.flatMap((o, i) => (o.correct ? [i] : [])));
const idem = () => Math.random().toString(36).slice(2, 14).padEnd(12, "x");
async function pass(p: ReturnType<typeof client>, lesson: string) {
  const v = (await p("GET", `/api/learn/lesson/${lesson}`)).data.lesson.version;
  const r = await p("POST", `/api/learn/lesson/${lesson}/quiz`, { version: v, answers: rightAnswers(lesson), idem: idem() });
  assert.equal(r.data.passed, true, `${lesson} should pass`);
  return r.data;
}

/** A Proving Ground task: the learner asks, and a manager signs every point off through HR's link. */
async function signOff(p: ReturnType<typeof client> & { id: number }, lesson: string) {
  const l = (await p("GET", `/api/learn/lesson/${lesson}`)).data.lesson;
  assert.equal((await p("POST", `/api/learn/lesson/${lesson}/proving`, { version: l.version, action: "request" })).status, 200);
  const id = (await q<{ id: string }>("select id from proving_signoffs where learner_id = $1 and lesson_id = $2 and state = 'requested'", [p.id, lesson])).rows[0]!.id;
  const seen = l.blocks.find((b: any) => b.t === "observe").items.map(() => true);
  assert.equal((await link("POST", `/link/proving/${id}`, { action: "sign_off", seen, actor: "Test Manager" })).status, 200, `${lesson} should be signed off`);
}

test("Water XP: a lesson's first pass earns it once; lessons passed before XP existed get theirs", { skip }, async () => {
  const p = await learner();
  assert.equal((await p("GET", "/api/xp")).data.total, 0);
  assert.equal((await pass(p, "who-we-are")).xp, 20);
  assert.equal((await pass(p, "who-we-are")).xp, 0, "passing again earns nothing");
  const xp = (await p("GET", "/api/xp")).data;
  assert.equal(xp.total, 20);
  assert.equal(xp.recent[0].label, "Who Puriflow is and what we do");
  // a pass from before XP: the backfill awards it once
  await q("insert into lesson_progress (learner_id, lesson_id, version, state, completed_at) values ($1, 'our-water', 1, 'completed', now())", [p.id]);
  const { backfillLessonXp } = await import("../src/xp.js");
  await backfillLessonXp();
  await backfillLessonXp();
  assert.equal((await p("GET", "/api/xp")).data.total, 40);
  // the ledger can't be edited
  await assert.rejects(q("update xp_events set amount = 999 where learner_id = $1", [p.id]));
});

test("Daily 3: locked until a lesson is passed; three questions; the boxes; once a day; XP once", { skip }, async () => {
  const p = await learner();
  assert.equal((await p("GET", "/api/daily")).data.state, "locked");
  await pass(p, "who-we-are");
  const d = (await p("GET", "/api/daily")).data;
  assert.equal(d.state, "ready");
  assert.equal(d.items.length, 3);
  assert.ok(d.items.every((i: any) => i.lesson.id === "who-we-are" && i.result === null));
  assert.ok(!JSON.stringify(d).includes('"correct"'), "no answers before they're given");
  // the same three all day
  assert.deepEqual((await p("GET", "/api/daily")).data.items.map((i: any) => i.q), d.items.map((i: any) => i.q));

  const quiz = quizOf.get("who-we-are")!;
  const right = (qText: string) => quiz.find((x) => x.q === qText)!.options.flatMap((o, i) => (o.correct ? [i] : []));
  const wrong = (qText: string) => [quiz.find((x) => x.q === qText)!.options.findIndex((o) => !o.correct)];

  const a0 = (await p("POST", "/api/daily/answer", { n: 0, answer: wrong(d.items[0].q) })).data;
  assert.equal(a0.correct, false);
  assert.ok(a0.answer.length && a0.chosen[0].why, "the right answer and the reason are shown");
  assert.equal(a0.done, false);
  // answering again changes nothing
  assert.equal((await p("POST", "/api/daily/answer", { n: 0, answer: right(d.items[0].q) })).data.correct, false);
  assert.equal((await p("POST", "/api/daily/answer", { n: 1, answer: right(d.items[1].q) })).data.correct, true);
  const last = (await p("POST", "/api/daily/answer", { n: 2, answer: right(d.items[2].q) })).data;
  assert.equal(last.done, true);
  assert.equal(last.xp, 10);
  assert.equal(last.streak, 1);
  assert.equal((await p("GET", "/api/daily")).data.state, "done");
  assert.equal((await p("GET", "/api/xp")).data.total, 30);

  // the boxes: wrong → box 1 tomorrow, right → box 2 in two days
  const cards = (await q<{ box: number; gap: number; right_count: number }>(
    "select box, due - (now() at time zone 'Africa/Johannesburg')::date as gap, right_count from review_cards where learner_id = $1 order by box",
    [p.id],
  )).rows;
  assert.deepEqual(cards.map((c) => [c.box, c.gap]), [[1, 1], [2, 2], [2, 2]]);

  // tomorrow (pretend): nothing is due yet except the wrong one, so it comes first, then new questions
  await q("delete from daily_sets where learner_id = $1", [p.id]);
  await q("update review_cards set due = due - 1 where learner_id = $1", [p.id]);
  const next = (await p("GET", "/api/daily")).data;
  assert.equal(next.items[0].q, d.items[0].q, "the missed question comes back first");
  assert.ok(!next.items.slice(1).some((i: any) => i.q === d.items[1].q || i.q === d.items[2].q), "right answers wait longer");
});

test("Daily 3: the seventh day in a row earns the streak bonus", { skip }, async () => {
  const p = await learner();
  await pass(p, "who-we-are");
  for (let k = 1; k <= 6; k++)
    await q("insert into daily_sets (learner_id, day, items, completed_at) values ($1, (now() at time zone 'Africa/Johannesburg')::date - $2::int, '[]', now())", [p.id, k]);
  const d = (await p("GET", "/api/daily")).data;
  assert.equal(d.streak, 6);
  let r: any;
  for (const it of d.items) r = (await p("POST", "/api/daily/answer", { n: it.n, answer: [0] })).data;
  assert.equal(r.done, true);
  assert.equal(r.streak, 7);
  assert.equal(r.xp, 10 + 30);
});

test("Arcade: stages open in order and after their lesson; the server checks every clear; XP once", { skip }, async () => {
  const p = await learner();
  const stages = async () => (await p("GET", "/api/arcade")).data.games[0].stages;
  let st = await stages();
  assert.equal(st.length, 12);
  assert.equal(st[0].state, "open");
  assert.deepEqual(st[1].need, { stage: 1 });
  assert.equal((await p("GET", "/api/arcade/pipe-master/2")).status, 403);

  const clear = (k: number, moves = SOLUTIONS[k]!, extra: Record<string, unknown> = {}) =>
    p("POST", `/api/arcade/pipe-master/${k}/clear`, { version: pipeStage(k)!.version, moves, tests: 0, hints: 0, ...extra });

  // a board that doesn't run, or a move the stage doesn't allow, is refused
  assert.equal((await clear(1, SOLUTIONS[1]!.slice(1))).status, 400);
  assert.equal((await clear(1, [{ t: "turn", cell: 4 }, ...SOLUTIONS[1]!])).status, 400, "turning the fixed water inlet");
  const first = (await clear(1)).data;
  assert.deepEqual([first.ok, first.xp, first.firstClear, first.stars, first.next], [true, 25, true, 3, 2]);
  const again = (await clear(1, SOLUTIONS[1]!, { tests: 2, hints: 1 })).data;
  assert.deepEqual([again.xp, again.firstClear, again.stars, again.best], [0, false, 1, 3], "replays earn no XP and keep the best stars");

  assert.equal((await clear(3)).status, 403, "stage 3 waits for stage 2");
  await clear(2);
  await clear(3);
  st = await stages();
  assert.deepEqual(st[3].need, { lesson: { id: "reverse-osmosis", title: "Reverse osmosis, stage by stage" } }, "stage 4 waits for its lesson");
  // drivers' programme has no RO lesson: stage 4 says so instead of pointing at a lesson they can't open
  const d = await learner("logistics");
  for (const k of [1, 2, 3]) await d("POST", `/api/arcade/pipe-master/${k}/clear`, { version: 1, moves: SOLUTIONS[k], tests: 0, hints: 0 });
  assert.deepEqual((await d("GET", "/api/arcade")).data.games[0].stages[3].need, { lesson: null, soon: false });

  // stages 4–5 after the lesson; stage 6 asks the lesson's question
  for (const id of ["who-we-are", "our-water", "how-we-work", "who-does-what"]) if (quizOf.has(id)) await pass(p, id).catch(() => {});
  await q("insert into lesson_progress (learner_id, lesson_id, version, state, completed_at) values ($1, 'reverse-osmosis', 1, 'completed', now()) on conflict (learner_id, lesson_id) do update set state = 'completed'", [p.id]);
  assert.equal((await clear(4)).data.ok, true);
  assert.equal((await clear(5)).data.ok, true);
  const six = (await p("GET", "/api/arcade/pipe-master/6")).data;
  assert.equal(six.check.q, "What is the correct order of a standard 5-stage system?");
  assert.ok(!JSON.stringify(six.check).includes("why"), "the question comes without its answers");
  const quiz = quizOf.get("reverse-osmosis")!.find((x) => x.q === six.check.q)!;
  const rightK = quiz.options.findIndex((o) => o.correct);
  assert.equal((await clear(6)).status, 400, "the question must be answered");
  const miss = (await clear(6, SOLUTIONS[6]!, { check: [rightK === 0 ? 1 : 0] })).data;
  assert.equal(miss.ok, false);
  assert.ok(miss.check.chosen[0].why);
  assert.equal((await clear(6, SOLUTIONS[6]!, { check: [rightK] })).data.ok, true);
  // XP: 25 × 3 (Easy) + 50 × 3 (Medium), plus the lessons' XP
  const arcadeXp = (await q<{ s: number }>("select sum(amount) as s from xp_events where learner_id = $1 and kind = 'arcade'", [p.id])).rows[0]!.s;
  assert.equal(arcadeXp, 25 * 3 + 50 * 3);
  // a stage that changed since the phone loaded it
  assert.equal((await p("POST", "/api/arcade/pipe-master/6/clear", { version: 99, moves: SOLUTIONS[6], tests: 0, hints: 0, check: [rightK] })).status, 409);
  void turn;
});

test("Themes: a learner's look is kept with them; only the six looks or 'auto'; the droplet still saves on its own", { skip }, async () => {
  const p = await learner();
  assert.equal((await p("GET", "/api/me")).data.learner.theme, null);
  assert.equal((await p("PUT", "/api/me/profile", { theme: "nature" })).status, 200);
  assert.equal((await p("GET", "/api/me")).data.learner.theme, "nature");
  assert.equal((await p("PUT", "/api/me/profile", { theme: "auto" })).status, 200);
  assert.equal((await p("GET", "/api/me")).data.learner.theme, "auto");
  assert.equal((await p("PUT", "/api/me/profile", { theme: "deep" })).status, 400);
  assert.equal((await p("PUT", "/api/me/profile", {})).status, 400);
  assert.equal((await p("PUT", "/api/me/profile", { avatar: "drop-coral" })).status, 200);
  const me = (await p("GET", "/api/me")).data.learner;
  assert.deepEqual([me.avatar, me.theme], ["drop-coral", "auto"]);
});

test("Avatars: every one in the sets has its picture, ids are unique, and only those ids save", { skip }, async () => {
  const ids = AVATARS.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(AVATARS.map((a) => a.name)).size, ids.length, "names are unique too");
  for (const a of AVATARS) if (a.picture) assert.ok(existsSync(new URL(`../../web/public/avatars/${a.id}.webp`, import.meta.url)), a.id);
  for (const s of AVATAR_SETS) assert.ok(s.avatars.length >= 5 && s.avatars.length <= 10, s.id);
  const p = await learner();
  const first = (await p("GET", "/api/me")).data.learner;
  assert.deepEqual([first.avatar, first.avatarChosen], ["drop-blue", false]);
  assert.equal((await p("PUT", "/api/me/profile", { avatar: "crew-driver" })).status, 200);
  const me = (await p("GET", "/api/me")).data.learner;
  assert.deepEqual([me.avatar, me.avatarChosen], ["crew-driver", true]);
  assert.equal((await p("PUT", "/api/me/profile", { avatar: "crew-nobody" })).status, 400);
  assert.equal((await p("PUT", "/api/me/profile", { avatar: "../avatars/x" })).status, 400);
});

test("Case games (RO Matchmaker): opens after its lesson; answers stay on the server; a critical miss means play again; XP once", { skip }, async () => {
  const p = await learner();
  const before = (await p("GET", "/api/arcade")).data.games.find((g: any) => g.id === "ro-matchmaker");
  assert.equal(before.engine, "case");
  assert.equal(before.stages[0].state, "locked", "stage 1 waits for its lesson");
  assert.equal((await p("GET", "/api/arcade/case/ro-matchmaker/1")).status, 403);
  await pass(p, "home-systems");
  const games = (await p("GET", "/api/arcade")).data.games;
  assert.equal(games.find((g: any) => g.id === "ro-matchmaker").stages[0].state, "open");
  for (const g of games.filter((x: any) => x.engine === "soon")) assert.equal(g.stages.length, 0, "a game without stages is still coming");

  // the phone gets the brief and the options, never the answers or the reasons
  let s = (await p("GET", "/api/arcade/case/ro-matchmaker/1")).data;
  assert.ok(s.stage.steps.length >= 2 && s.stage.steps.every((x: any) => x.options.every((o: any) => typeof o === "string")));
  assert.ok(!JSON.stringify(s).includes('"correct"') && !JSON.stringify(s).includes('"why"'));
  const ans = (step: number, answer: number[], attempt = s.attempt) => p("POST", "/api/arcade/case/ro-matchmaker/1/answer", { attempt, version: s.version, step, answer });
  const finish = (attempt = s.attempt) => p("POST", "/api/arcade/case/ro-matchmaker/1/finish", { attempt, version: s.version });

  // stage 1: the critical first decision answered wrong, then right; the second right
  assert.equal((await ans(1, [0])).status, 400, "decisions are answered in order");
  let r = (await ans(0, [0])).data;
  assert.equal(r.correct, false);
  assert.equal(r.answer, null, "the right answer isn't shown after one miss");
  assert.ok(r.chosen[0].why.length > 5, "the reason for the choice is");
  r = (await ans(0, [1])).data;
  assert.deepEqual(r.answer, [2], "after a second miss it is");
  assert.equal((await finish()).status, 400, "every decision needs its right answer first");
  assert.equal((await ans(0, [2])).data.correct, true);
  assert.equal((await ans(1, [0])).data.correct, true);
  r = (await finish()).data;
  assert.equal(r.ok, false, "a critical decision missed first time: not cleared");
  assert.equal(r.critical.length, 1);
  assert.equal((await finish()).status, 409, "a finished play can't be finished again");

  // played again, all right first time: 3 stars and the stage's XP, once
  s = (await p("GET", "/api/arcade/case/ro-matchmaker/1")).data;
  await ans(0, [2]);
  await ans(1, [0]);
  r = (await finish()).data;
  assert.deepEqual([r.ok, r.stars, r.xp, r.firstClear], [true, 3, 25, true]);
  s = (await p("GET", "/api/arcade/case/ro-matchmaker/1")).data;
  await ans(0, [2]);
  await ans(1, [1]);
  await ans(1, [0]);
  r = (await finish()).data;
  assert.deepEqual([r.ok, r.stars, r.best, r.xp], [true, 2, 3, 0], "replays never pay twice, and keep the best stars");
  assert.equal((await p("GET", "/api/xp")).data.recent[0].label, "RO Matchmaker · The shower or the kitchen tap?");
  // stage 2 waits for its own lessons
  const st2 = (await p("GET", "/api/arcade")).data.games.find((g: any) => g.id === "ro-matchmaker").stages[1];
  assert.equal(st2.state, "locked");
  assert.ok(st2.need.lesson, "it names the lesson to pass");
});

test("Case games: a play left part-way picks up where it stopped, its misses kept", { skip }, async () => {
  const p = await learner();
  await pass(p, "home-systems");
  const s = (await p("GET", "/api/arcade/case/ro-matchmaker/1")).data;
  assert.equal(s.resume, null, "a first play starts at the beginning");
  const ans = (attempt: number, step: number, answer: number[]) => p("POST", "/api/arcade/case/ro-matchmaker/1/answer", { attempt, version: s.version, step, answer });
  assert.equal((await ans(s.attempt, 0, [0])).data.correct, false);
  assert.equal((await ans(s.attempt, 0, [2])).data.correct, true);

  // the phone reloads: the same play, at the next decision, with the first miss remembered
  const again = (await p("GET", "/api/arcade/case/ro-matchmaker/1")).data;
  assert.equal(again.attempt, s.attempt);
  assert.deepEqual(again.resume, { step: 1, missed: [true, null] });
  assert.equal((await ans(s.attempt, 1, [0])).data.correct, true);
  const r = (await p("POST", "/api/arcade/case/ro-matchmaker/1/finish", { attempt: s.attempt, version: s.version })).data;
  assert.equal(r.ok, false, "reloading didn't wipe the critical miss");
  const next = (await p("GET", "/api/arcade/case/ro-matchmaker/1")).data;
  assert.notEqual(next.attempt, s.attempt, "a finished play isn't reopened");
  assert.equal(next.resume, null);
});

test("Aqua Quiz Arena: opens after its lessons; questions drawn on the server, answered once; stars from the share right; XP once", { skip }, async () => {
  const p = await learner();
  const arena = async () => (await p("GET", "/api/arcade")).data.games.find((g: any) => g.id === "quiz-arena");
  let g = await arena();
  assert.equal(g.engine, "quiz");
  assert.equal(g.stages[0].state, "locked");
  assert.ok(g.stages[0].need.lesson, "it names the lesson to pass");
  assert.equal((await p("GET", "/api/arcade/quiz-arena/1")).status, 403);
  const LESSONS = ["where-tap-water-comes-from", "whats-in-water", "our-water"];
  for (const l of LESSONS) await pass(p, l);
  g = await arena();
  assert.equal(g.stages[0].state, "open");
  assert.equal(g.stages[1].state, "locked");

  // the right options of a question as the phone sees it, found from the lesson files
  const rightOf = (x: { q: string; options: string[] }) => {
    const item = LESSONS.flatMap((l) => quizOf.get(l)!).find((it) => it.q === x.q)!;
    return x.options.flatMap((t, i) => (item.options.find((o) => o.text === t)!.correct ? [i] : []));
  };
  const wrongOf = (x: { q: string; options: string[] }) => [x.options.findIndex((_, i) => !rightOf(x).includes(i))];
  const play = async (miss: number) => {
    const s = (await p("GET", "/api/arcade/quiz-arena/1")).data;
    for (let i = 0; i < s.questions.length; i++) {
      const r = (await p("POST", "/api/arcade/quiz-arena/1/answer", { round: s.round, i, answer: i < miss ? wrongOf(s.questions[i]) : rightOf(s.questions[i]) })).data;
      assert.equal(r.correct, i >= miss);
    }
    return (await p("POST", "/api/arcade/quiz-arena/1/finish", { round: s.round })).data;
  };

  // the phone gets the questions and the options, never the answers or the reasons
  const s = (await p("GET", "/api/arcade/quiz-arena/1")).data;
  assert.equal(s.questions.length, 8);
  assert.ok(!JSON.stringify(s).includes('"correct"') && !JSON.stringify(s).includes('"why"'));
  const ans = (i: number, answer: number[]) => p("POST", "/api/arcade/quiz-arena/1/answer", { round: s.round, i, answer });
  let r = (await ans(0, wrongOf(s.questions[0]))).data;
  assert.equal(r.correct, false);
  assert.deepEqual(r.answer, rightOf(s.questions[0]), "a miss shows the right answer");
  assert.ok(r.why[0].length > 2 && r.chosen[0].why.length > 2);
  assert.equal((await ans(0, rightOf(s.questions[0]))).status, 409, "each question is answered once");
  assert.equal((await ans(8, [0])).status, 400);
  assert.equal((await p("POST", "/api/arcade/quiz-arena/1/finish", { round: s.round })).status, 400, "every question first");
  for (let i = 1; i < 8; i++) assert.equal((await ans(i, rightOf(s.questions[i]))).data.correct, true);
  r = (await p("POST", "/api/arcade/quiz-arena/1/finish", { round: s.round })).data;
  assert.deepEqual([r.ok, r.right, r.of, r.stars, r.xp, r.firstClear], [true, 7, 8, 2, 25, true], "7 of 8: two stars");
  assert.equal(r.revise.length, 1, "the lesson behind the miss");
  assert.equal((await p("POST", "/api/arcade/quiz-arena/1/finish", { round: s.round })).status, 409);
  assert.equal((await ans(1, [0])).status, 409, "a finished round takes no more answers");

  r = await play(0);
  assert.deepEqual([r.ok, r.stars, r.best, r.xp, r.revise.length], [true, 3, 3, 0, 0], "replays never pay twice");
  r = await play(3);
  assert.deepEqual([r.ok, r.right], [false, 5], "5 of 8 doesn't clear it");
  assert.ok(r.revise.length >= 1);
  g = await arena();
  assert.deepEqual([g.stages[0].state, g.stages[0].stars], ["cleared", 3], "a later miss never takes stars away");
  assert.equal((await p("GET", "/api/xp")).data.recent[0].label, "Aqua Quiz Arena · Where water comes from");
  // another learner can't answer this learner's round
  const other = await learner();
  for (const l of LESSONS) await pass(other, l);
  const mine = (await p("GET", "/api/arcade/quiz-arena/1")).data;
  assert.equal((await other("POST", "/api/arcade/quiz-arena/1/answer", { round: mine.round, i: 0, answer: [0] })).status, 409);
});

test("Water Ninja: each tap judged once on the server; a wrong slice costs its wave; stages outside the programme are skipped", { skip }, async () => {
  const { caseGames } = await import("../src/games.js");
  const stages = caseGames().get("water-ninja")!;
  const rightOf = (n: number, w: number) => stages[n - 1]!.steps[w]!.options.flatMap((o, i) => (o.correct ? [i] : []));
  const wrongOf = (n: number, w: number) => stages[n - 1]!.steps[w]!.options.findIndex((o) => !o.correct);
  const p = await learner();
  const ninja = async () => (await p("GET", "/api/arcade")).data.games.find((g: any) => g.id === "water-ninja");
  assert.equal((await ninja()).engine, "ninja");
  await pass(p, "dispensers-and-bottles");
  assert.equal((await ninja()).stages[0].state, "open");

  const s = (await p("GET", "/api/arcade/case/water-ninja/1")).data;
  assert.ok(!JSON.stringify(s).includes('"correct"') && !JSON.stringify(s).includes('"why"'), "the phone never gets the answers");
  assert.equal(s.stage.steps[0].pick, rightOf(1, 0).length, "it knows how many to find");
  const tap = (step: number, option: number) => p("POST", "/api/arcade/case/water-ninja/1/tap", { attempt: s.attempt, version: s.version, step, option });
  assert.equal((await p("POST", "/api/arcade/case/water-ninja/1/answer", { attempt: s.attempt, version: s.version, step: 0, answer: rightOf(1, 0) })).status, 400, "tapped, not answered");
  assert.equal((await tap(1, rightOf(1, 1)[0]!)).status, 400, "waves go in order");

  // wave 1: a wrong slice (twice: it counts once), then the right ones
  let r = (await tap(0, wrongOf(1, 0))).data;
  assert.deepEqual([r.right, r.done], [false, false]);
  assert.ok(r.why.length > 5);
  r = (await tap(0, wrongOf(1, 0))).data;
  assert.equal(r.right, false);
  for (const [k, i] of rightOf(1, 0).entries()) {
    r = (await tap(0, i)).data;
    assert.deepEqual([r.right, r.left, r.done], [true, rightOf(1, 0).length - k - 1, k === rightOf(1, 0).length - 1]);
  }
  assert.equal((await p("POST", "/api/arcade/case/water-ninja/1/finish", { attempt: s.attempt, version: s.version })).status, 400, "every wave first");
  for (let w = 1; w < stages[0]!.steps.length; w++) for (const i of rightOf(1, w)) await tap(w, i);
  r = (await p("POST", "/api/arcade/case/water-ninja/1/finish", { attempt: s.attempt, version: s.version })).data;
  assert.deepEqual([r.ok, r.stars, r.xp], [true, 2, 25], "one wave missed: two stars");
  assert.equal((await tap(0, 0)).status, 409, "a finished play takes no more taps");

  // a driver: stages from lessons outside their programme (RO) stay shut, and don't hold up the ones after them
  const d = await learner("logistics");
  await pass(d, "dispensers-and-bottles");
  await pass(d, "what-we-sell");
  const play = async (n: number) => {
    const x = (await d("GET", `/api/arcade/case/water-ninja/${n}`)).data;
    for (let w = 0; w < stages[n - 1]!.steps.length; w++) for (const i of rightOf(n, w)) await d("POST", `/api/arcade/case/water-ninja/${n}/tap`, { attempt: x.attempt, version: x.version, step: w, option: i });
    return (await d("POST", `/api/arcade/case/water-ninja/${n}/finish`, { attempt: x.attempt, version: x.version })).data;
  };
  assert.deepEqual([(await play(1)).stars, (await play(2)).next], [3, null]);
  const st = (await d("GET", "/api/arcade")).data.games.find((g: any) => g.id === "water-ninja").stages;
  assert.deepEqual(st[2].need, { lesson: null, soon: false }, "stage 3 is an RO stage: not in a driver's programme");
  assert.equal(st[8].state, "open", "stage 9 (bottles) opens after stage 2");
  assert.equal((await d("GET", "/api/arcade/case/water-ninja/3")).status, 403);
});

test("Every stage of every case game and Water Ninja clears with the right answers, in order, for the programmes it's in", { skip }, async () => {
  const { caseGames } = await import("../src/games.js");
  const { orderShown, orderSeed, solveFill } = await import("../../../shared/case-game.js");
  const { loadLessons } = await import("../src/content.js");
  const { lessonTracks, moduleById } = await import("../../../shared/academy-curriculum.js");
  const lessons = loadLessons().lessons;
  const proving = new Set(lessons.filter((l) => l.doc.blocks.some((b) => b.t === "observe")).map((l) => l.doc.id));
  const clearedBy = new Map<string, Set<number>>();
  for (const track of ["retail-administrator", "logistics", "technician", "workshop-stock-coordinator", "operations-manager"]) {
    const p = await learner(track);
    // lessons open in order: pass whichever are open until none are left
    const forTrack = (t: string[]) => t.includes("all") || t.includes(track);
    let todo = lessons.filter((l) => forTrack(lessonTracks(moduleById(l.doc.module)!, l.doc.tracks))).map((l) => l.doc.id);
    while (todo.length) {
      const next: string[] = [];
      for (const id of todo) ((await p("GET", `/api/learn/lesson/${id}`)).status === 200 ? await (proving.has(id) ? signOff(p, id) : pass(p, id)) : next.push(id));
      assert.ok(next.length < todo.length, `${track}: these lessons never open: ${next.join(", ")}`);
      todo = next;
    }
    for (const [game, stages] of caseGames()) {
      const ninja = (await p("GET", "/api/arcade")).data.games.find((g: any) => g.id === game).engine === "ninja";
      for (let guard = 0; guard < 13; guard++) {
        const open = (await p("GET", "/api/arcade")).data.games.find((g: any) => g.id === game).stages.find((s: any) => s.state === "open");
        if (!open) break;
        const def = stages[open.n - 1]!;
        const s = (await p("GET", `/api/arcade/case/${game}/${open.n}`)).data;
        const at = { attempt: s.attempt, version: s.version };
        for (const [i, x] of def.steps.entries()) {
          if (ninja) {
            for (const [k, o] of x.options.entries()) if (o.correct) await p("POST", `/api/arcade/case/${game}/${open.n}/tap`, { ...at, step: i, option: k });
            continue;
          }
          const shown = x.kind === "order" ? orderShown(x.items.length, orderSeed(s.attempt, i)) : [];
          const answer =
            x.kind === "choice"
              ? x.options.flatMap((o, k) => (o.correct ? [k] : []))
              : x.kind === "number"
                ? [x.number!.answer]
                : x.kind === "order"
                  ? shown.map((_, pos) => shown.indexOf(pos))
                  : solveFill(x.fill!)!.flat();
          const r = (await p("POST", `/api/arcade/case/${game}/${open.n}/answer`, { ...at, step: i, answer })).data;
          assert.equal(r.correct, true, `${game} stage ${open.n} decision ${i + 1} (${x.kind}) should take its right answer`);
        }
        const f = (await p("POST", `/api/arcade/case/${game}/${open.n}/finish`, at)).data;
        assert.deepEqual([f.ok, f.stars], [true, 3], `${game} stage ${open.n} should clear with 3 stars`);
        if (!clearedBy.has(game)) clearedBy.set(game, new Set());
        clearedBy.get(game)!.add(open.n);
      }
      const left = (await p("GET", "/api/arcade")).data.games.find((g: any) => g.id === game).stages.filter((s: any) => s.state !== "cleared");
      for (const s of left) assert.deepEqual(s.need, { lesson: null, soon: false }, `${game} stage ${s.n} for ${track}: only stages outside the programme stay shut`);
    }
  }
  for (const [game, stages] of caseGames()) assert.equal(clearedBy.get(game)?.size, stages.length, `every stage of ${game} is played by some programme`);
});

test("Rewards: claims from XP thresholds; only the earliest open claim is approvable, after its limit; HR decides; never automatic", { skip }, async () => {
  const { nextReward, levelOf, REWARDS } = await import("../../../shared/rewards.js");
  assert.deepEqual([nextReward(0).at, nextReward(0).rewards], [750, ["coffee"]]);
  assert.deepEqual([nextReward(2999).at, nextReward(2999).rewards], [3000, ["coffee", "mystery"]]);
  assert.deepEqual(nextReward(10499).rewards, ["coffee", "bonus"]);
  assert.equal(levelOf(6000).name, "Lake");
  assert.ok(REWARDS.every((r) => r.every % 750 === 0), "every reward lands on a coffee");

  const p = await learner();
  // 3,100 XP in three events (as if earned over time)
  for (const [i, amt] of [1000, 1000, 1000, 100].entries())
    await q("insert into xp_events (learner_id, kind, ref, amount, idem_key) values ($1, 'arcade', $2, $3, $4)", [p.id, `test:${i}`, amt, `test-reward:${p.id}:${i}`]);
  let r = (await p("GET", "/api/rewards")).data;
  assert.deepEqual([r.total, r.level, r.next.at, r.next.remaining], [3100, "River", 3750, 650]);
  const kinds = r.claims.map((c: any) => c.reward).sort();
  assert.deepEqual(kinds, ["coffee", "coffee", "coffee", "coffee", "mystery"]);
  assert.ok(r.claims.every((c: any) => c.state === "earned"), "nothing is given automatically");

  // HR: the list, then approve the first coffee; the second waits for the monthly limit
  const list = (await link("GET", "/link/rewards")).data.claims.filter((c: any) => c.learner.academyNumber && c.learner.xp === 3100);
  const coffees = list.filter((c: any) => c.reward === "coffee").sort((a: any, b: any) => a.n - b.n);
  assert.deepEqual([coffees[0].ready, coffees[1].queued], [true, true]);
  assert.equal((await link("POST", `/link/rewards/${coffees[1].id}`, { action: "approve", actor: "Test Manager" })).status, 409, "not the earliest");
  assert.equal((await link("POST", `/link/rewards/${coffees[0].id}`, { action: "given", actor: "Test Manager" })).status, 409, "approve before given");
  assert.equal((await link("POST", `/link/rewards/${coffees[0].id}`, { action: "approve", actor: "Test Manager" })).status, 200);
  assert.equal((await link("POST", `/link/rewards/${coffees[0].id}`, { action: "approve", actor: "Test Manager" })).status, 409, "decided once");
  const after = (await link("GET", "/link/rewards")).data.claims.filter((c: any) => c.reward === "coffee" && c.learner.xp === 3100).sort((a: any, b: any) => a.n - b.n);
  assert.ok(after[1].readyFrom && !after[1].ready, "the next coffee waits a month");
  assert.equal((await link("POST", `/link/rewards/${after[1].id}`, { action: "approve", actor: "Test Manager" })).status, 409);
  assert.equal((await link("POST", `/link/rewards/${after[1].id}`, { action: "decline", actor: "Test Manager" })).status, 400, "a decline needs a reason");
  assert.equal((await link("POST", `/link/rewards/${coffees[0].id}`, { action: "given", actor: "Test Manager" })).status, 200);
  r = (await p("GET", "/api/rewards")).data;
  assert.equal(r.claims.filter((c: any) => c.state === "given").length, 1);
  // the mystery prize is its own reward, ready on its own
  const mystery = list.find((c: any) => c.reward === "mystery");
  assert.equal(mystery.ready, true);
  const audits = (await q<{ action: string }>("select action from audit_log where action like 'reward_%' and actor = 'Test Manager'")).rows.map((x) => x.action);
  assert.deepEqual(audits.sort(), ["reward_approved", "reward_given"]);
});

test("Proving Ground: ask once the part is open; a manager signs off every point in HR, or says not yet with what to work on", { skip }, async () => {
  const p = await learner("logistics");
  const task = "prove-a-delivery";
  assert.equal((await p("GET", `/api/learn/lesson/${task}`)).status, 403, "locked until the earlier parts are done");
  assert.equal((await p("POST", `/api/learn/lesson/${task}/proving`, { version: 1, action: "request" })).status, 403);
  // the learner has passed everything before it (Foundations and milestone 1's other parts)
  await q(
    `insert into lesson_progress (learner_id, lesson_id, version, state, completed_at)
     select $1, lesson_id, version, 'completed', now() from lesson_versions
      where state = 'published' and (tracks @> array['all'] or tracks @> array['logistics']) and (milestone = 0 or (milestone = 1 and section <> 'proving-ground'))`,
    [p.id],
  );
  let l = (await p("GET", `/api/learn/lesson/${task}`)).data.lesson;
  assert.deepEqual(l.proving, { state: "none" });
  const points = l.blocks.find((b: any) => b.t === "observe").items as string[];
  assert.ok(points.length >= 2);
  assert.equal((await p("POST", `/api/learn/lesson/${task}/complete`, { version: l.version })).status, 400, "only a manager completes it");
  const ask = () => p("POST", `/api/learn/lesson/${task}/proving`, { version: l.version, action: "request" });
  assert.equal((await ask()).data.proving.state, "requested");
  assert.equal((await ask()).data.proving.state, "requested");
  assert.equal(Number((await q<{ n: string }>("select count(*) as n from proving_signoffs where learner_id = $1", [p.id])).rows[0]!.n), 1, "asking twice is one request");
  const card = async () => (await p("GET", "/api/learn/track")).data.milestones[0].sections.find((s: any) => s.key === "proving-ground");
  assert.equal((await card()).lessons[0].state, "waiting");
  assert.equal((await p("POST", `/api/learn/lesson/${task}/proving`, { version: l.version, action: "withdraw" })).data.proving.state, "none");
  await ask();

  const mine = async () => ((await link("GET", "/link/proving")).data.requests as any[]).find((r) => r.learner.academyNumber && r.task.lessonId === task && r.state === "requested");
  let req = await mine();
  assert.deepEqual(req.task.points, points);
  const all = points.map(() => true);
  const someMissed = points.map((_, i) => i !== 1);
  const decide = (body: object) => link("POST", `/link/proving/${req.id}`, { actor: "Test Manager", ...body });
  assert.equal((await decide({ action: "not_yet", seen: someMissed })).status, 400, "not yet needs a note");
  assert.equal((await decide({ action: "sign_off", seen: someMissed })).status, 400, "every point must be seen");
  assert.equal((await decide({ action: "sign_off", seen: [true] })).status, 400, "one tick per point");
  assert.equal((await decide({ action: "not_yet", seen: someMissed, note: "Count the empties before the signature." })).status, 200);
  assert.equal((await decide({ action: "sign_off", seen: all })).status, 409, "decided once");
  l = (await p("GET", `/api/learn/lesson/${task}`)).data.lesson;
  assert.equal(l.proving.state, "not_yet");
  assert.deepEqual(l.proving.missed, [points[1]]);
  assert.equal(l.proving.note, "Count the empties before the signature.");
  assert.equal(l.proving.by, "Test Manager");

  await ask();
  req = await mine();
  const signed = await decide({ action: "sign_off", seen: all });
  assert.equal(signed.status, 200);
  assert.equal(signed.data.xp, 100);
  const after = (await p("GET", `/api/learn/lesson/${task}`)).data;
  assert.equal(after.lesson.proving.state, "signed_off");
  assert.equal(after.progress.state, "completed");
  assert.equal((await card()).state, "done");
  assert.equal((await ask()).status, 409, "signed off once");
  const xp = await q<{ amount: number }>("select amount from xp_events where learner_id = $1 and ref = $2", [p.id, task]);
  assert.deepEqual(xp.rows.map((r) => r.amount), [100]);
  const audits = (await q<{ action: string }>("select action from audit_log where action like 'proving_%' and (actor = 'Test Manager' or target = (select academy_number from learners where id = $1))", [p.id])).rows.map((x) => x.action);
  assert.deepEqual([...new Set(audits)].sort(), ["proving_not_yet", "proving_requested", "proving_signed_off", "proving_withdrawn"]);
});
