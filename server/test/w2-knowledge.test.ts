// Employee knowledge checks (master spec §18): how a paper is drawn, how the result is broken down, the marking memo,
// the starter questions (approved HR material only, loaded as drafts), and the database guard that keeps an issued
// paper and a marked result unchanged. The database part runs when TEST_DATABASE_URL points at a throwaway database.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { GAP_BELOW, breakdown, memoAnswer, pickQuestions, type KnowledgeItem } from "../../shared/knowledge.js";
import type { QuestionBody } from "../../shared/assess.js";
import { validateQuestion } from "../src/content/validate.js";
import { repoPath } from "../src/paths.js";

const item = (over: Partial<KnowledgeItem>): KnowledgeItem => ({
  questionId: 1,
  key: "k",
  type: "mcq",
  topic: "Leave",
  competency: "Administration & systems",
  prompt: "Q",
  options: [],
  modelAnswer: null,
  lookFors: [],
  marks: 1,
  sourceType: "hr_content",
  sourceRef: null,
  ...over,
});

test("a paper spreads across competencies and puts recently answered questions last", () => {
  const pool = [
    { id: 1, competency: "A" },
    { id: 2, competency: "A" },
    { id: 3, competency: "A" },
    { id: 4, competency: "B" },
    { id: 5, competency: "C" },
    { id: 6, competency: "C" },
  ];
  const three = pickQuestions(pool, 3, new Set());
  assert.deepEqual(new Set(three.map((q) => q.competency)), new Set(["A", "B", "C"]), "one from each competency first");
  const fresh = pickQuestions(pool, 4, new Set([1, 4]));
  assert.ok(!fresh.some((q) => q.id === 1 || q.id === 4), "questions from the last checks only when nothing else is left");
  assert.equal(pickQuestions(pool, 10, new Set([1])).length, 6, "never more than the pool");
  assert.equal(pickQuestions(pool, 6, new Set([1])).at(-1)!.id, 1, "the recently answered one comes last");
});

test("the result breaks down by competency, weakest first, and caps marks at what a question is worth", () => {
  const items = [item({ competency: "Safety & compliance", marks: 2 }), item({ competency: "Safety & compliance", marks: 1 }), item({ competency: "Customer service", marks: 2 })];
  const b = breakdown(items, [{ awarded: 2, note: "" }, { awarded: 5, note: "" }, { awarded: 0, note: "" }], "competency");
  assert.deepEqual(b, [
    { group: "Customer service", awarded: 0, max: 2, pct: 0 },
    { group: "Safety & compliance", awarded: 3, max: 3, pct: 100 },
  ]);
  assert.ok(b[0]!.pct < GAP_BELOW, "a gap for refresher training");
});

test("the memo gives the letters printed on the paper", () => {
  const mcq = item({ options: [{ text: "One week", correct: false }, { text: "Two weeks", correct: true }, { text: "A month", correct: false }] });
  assert.equal(memoAnswer(mcq), "B. Two weeks");
  const multi = item({ type: "multi", options: [{ text: "x", correct: true }, { text: "y", correct: false }, { text: "z", correct: true }] });
  assert.equal(memoAnswer(multi), "A. x; C. z");
  assert.equal(memoAnswer(item({ type: "short", modelAnswer: "2 weeks' notice" })), "2 weeks' notice");
});

test("starter employee questions: approved HR material only, each citing its source, valid, never for candidates", () => {
  const dir = repoPath("content/knowledge");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.ok(files.length >= 1);
  const qs = files.flatMap((f) => (JSON.parse(fs.readFileSync(`${dir}/${f}`, "utf8")) as { questions: QuestionBody[] }).questions);
  assert.ok(qs.length >= 15);
  assert.equal(new Set(qs.map((q) => q.key)).size, qs.length);
  for (const q of qs) {
    assert.equal(q.audience, "employee", q.key);
    assert.equal(q.sourceType, "hr_content", `${q.key}: from approved HR material, not invented Academy content`);
    assert.match(q.sourceRef ?? "", /Contract of Employment, clause/, `${q.key}: cites the clause`);
    assert.deepEqual(validateQuestion(q), [], q.key);
    assert.ok(["mcq", "multi", "rank", "short", "long"].includes(q.type), `${q.key}: works on paper`);
  }
  // the seed loads them as drafts: management approves each before it is drawn
  const seed = fs.readFileSync(repoPath("server/src/content/seed.ts"), "utf8");
  assert.match(seed, /body\.audience === "employee" \? "draft" : "active"/);
});

const DB = process.env.TEST_DATABASE_URL;
test("an issued paper and a marked result can't be changed or deleted; voiding needs a reason", { skip: !DB && "set TEST_DATABASE_URL to a throwaway database to run" }, async (t) => {
  const { config } = await import("../src/config.js");
  config.databaseUrl = DB!;
  const { connect, db, one, q } = await import("../src/db.js");
  await connect();
  t.after(() => db().end());
  const tag = Date.now().toString(36);
  const emp = (await one<{ id: number }>("insert into employees (employee_no, first_name, last_name) values ($1, 'Know', 'Ledge') returning id", [`K-${tag}`]))!.id;
  const items = JSON.stringify([item({ prompt: "First" })]);
  const k = (await one<{ id: number }>("insert into knowledge_checks (employee_id, title, items) values ($1, 'Check', $2) returning id", [emp, items]))!.id;

  // a draft changes freely
  await q("update knowledge_checks set items = $2 where id = $1", [k, JSON.stringify([item({ prompt: "Reworded" })])]);
  await q("update knowledge_checks set status = 'issued' where id = $1", [k]);
  await assert.rejects(q("update knowledge_checks set items = $2 where id = $1", [k, items]), /issued knowledge check can't be changed/);
  await assert.rejects(q("update knowledge_checks set status = 'draft' where id = $1", [k]), /can't go back to draft/);
  await assert.rejects(q("delete from knowledge_checks where id = $1", [k]), /never deleted/);

  await q("update knowledge_checks set status = 'marked', results = '[{\"awarded\":1,\"note\":\"\"}]', score = 1, max_score = 1 where id = $1", [k]);
  await assert.rejects(q("update knowledge_checks set score = 0 where id = $1", [k]), /marked knowledge check can't be changed/);
  await assert.rejects(q("update knowledge_checks set status = 'void' where id = $1", [k]), /reason/);
  await q("update knowledge_checks set status = 'void', void_reason = 'Marked against the wrong memo' where id = $1", [k]);
  await assert.rejects(q("update knowledge_checks set void_reason = 'x' where id = $1", [k]), /void knowledge check/);

  // a draft can be deleted
  const d = (await one<{ id: number }>("insert into knowledge_checks (employee_id, title, items) values ($1, 'Draft', $2) returning id", [emp, items]))!.id;
  await q("delete from knowledge_checks where id = $1", [d]);
});
