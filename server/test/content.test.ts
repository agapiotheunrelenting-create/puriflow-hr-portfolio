// Guards for the seed question banks in /content/questions. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { STANDARD_BLUEPRINT, type QuestionBody } from "../../shared/assess.js";
import { COMPETENCIES } from "../../shared/stages.js";
import type { InterviewTemplate } from "../../shared/interview.js";
import { validateQuestion } from "../src/content/validate.js";
import { repoPath } from "../src/paths.js";

const dir = repoPath("content/questions");
const all: QuestionBody[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .flatMap((f) => (JSON.parse(fs.readFileSync(`${dir}/${f}`, "utf8")) as { questions: QuestionBody[] }).questions);
const active = all.filter((q) => (q.stage ?? "assessment") === "assessment");
// Roles that have their own bank; each must be able to fill a standard paper twice over.
const BANKED = ["operations-manager", "admin-assistant"];

test("every question is valid and keys are unique across all files", () => {
  const problems = all.flatMap(validateQuestion);
  assert.deepEqual(problems, []);
  const keys = all.map((q) => q.key);
  assert.equal(new Set(keys).size, keys.length, "duplicate keys");
});

test("every question is tagged with competency, scope and stage", () => {
  const untagged = all.filter((q) => !(COMPETENCIES as readonly string[]).includes(q.competency ?? "") || !q.scope || !q.stage).map((q) => q.key);
  assert.deepEqual(untagged, []);
});

test("questions moved to interview say why", () => {
  const silent = all.filter((q) => q.stage === "interview" && !/interview/i.test(q.source ?? "")).map((q) => q.key);
  assert.deepEqual(silent, []);
});

test("ranking items explain their place and never carry answer flags", () => {
  const ranks = all.filter((q) => q.type === "rank");
  assert.ok(ranks.length >= 12, `only ${ranks.length} ranking questions`);
  for (const q of ranks) {
    assert.ok(q.options && q.options.length >= 3 && q.options.length <= 7, q.key);
    assert.ok(q.options.every((o) => o.why?.trim() && !o.correct && !o.knockout), `${q.key}: every item needs a why and no flags`);
  }
});

test("each banked role has at least twice a standard paper per section", () => {
  for (const role of BANKED) {
    const pool = active.filter((q) => q.scope === "general" || q.roles.includes(role));
    for (const s of STANDARD_BLUEPRINT.sections) {
      const n = pool.filter((q) => q.section === s.section).length;
      assert.ok(n >= 2 * s.count, `${role} ${s.section}: ${n} active, need ${2 * s.count}`);
    }
  }
});

test("the general pool is big enough and drawn from both banks", () => {
  const general = active.filter((q) => q.scope === "general");
  assert.ok(general.length >= 25, `general pool has ${general.length}`);
  assert.ok(general.some((q) => q.key.startsWith("ops-")) && general.some((q) => q.key.startsWith("adm-")));
  // General questions are drawn for every position; they either list no roles or both banked roles.
  assert.ok(general.every((q) => !q.roles.length || BANKED.every((r) => q.roles.includes(r))), "general questions list both banked roles or none");
});

test("the right answer is not usually the longest option", () => {
  const mcq = active.filter((q) => q.type === "mcq");
  const longest = mcq.filter((q) => {
    const lens = (q.options ?? []).map((o) => o.text.length);
    const c = (q.options ?? []).findIndex((o) => o.correct);
    return lens[c] === Math.max(...lens);
  });
  assert.ok(longest.length / mcq.length <= 0.25, `${longest.length} of ${mcq.length} multiple-choice answers are the longest option`);
});

test("knock-outs are kept for integrity, safety and honesty, not for interview-only recall", () => {
  // A knock-out option must sit on an active question (interview prompts aren't marked).
  const recall = all.filter((q) => q.stage === "interview" && q.options?.some((o) => o.knockout) && q.competency !== "Integrity & accountability");
  assert.deepEqual(recall.map((q) => q.key), []);
});

test("interview packs: parts add up to 100 points, codes are unique, and every knock-out is named in the rule", () => {
  const idir = repoPath("content/interviews");
  for (const f of fs.readdirSync(idir).filter((x) => x.endsWith(".json"))) {
    const t = JSON.parse(fs.readFileSync(`${idir}/${f}`, "utf8")) as InterviewTemplate & { version?: number };
    assert.equal(`${t.role}${(t as { round?: string }).round === "second" ? "-second" : ""}.json`, f, `${f}: role matches the file name`);
    assert.equal(t.parts.reduce((n, p) => n + p.points, 0), 100, `${f}: points`);
    const codes = t.parts.flatMap((p) => p.questions.map((q) => q.code));
    assert.equal(new Set(codes).size, codes.length, `${f}: duplicate question codes`);
    for (const q of t.parts.flatMap((p) => p.questions)) {
      assert.ok(q.ask?.trim() && (q.lookFors.length > 0 || (q.answerKey?.rows.length ?? 0) > 0), `${f} ${q.code}: needs a question and something to score against`);
      if (q.knockout) assert.ok(t.knockoutRule.includes(q.code), `${f} ${q.code}: knock-out not named in the rule`);
    }
    assert.ok(!("handouts" in t), `${f}: questions are read aloud, not handed out`);
  }
});
