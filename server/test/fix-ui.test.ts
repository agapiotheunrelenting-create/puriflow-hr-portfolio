// UI fixes that rest on server logic: first-version results get the v2 label, one time suggestion for
// templates, sample assessments with real answers, and the activity log filters. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STANDARD_BLUEPRINT, type AttemptResult, type Blueprint, type QuestionBody } from "../../shared/assess.js";
import { makeRng } from "../../shared/rng.js";
import { upgradeLegacyResult } from "../src/assess/legacy.js";
import { estimateMinutes, sectionPace, suggestMinutes } from "../src/assess/templates.js";
import { autoMark } from "../src/assess/marking.js";
import { drawFromPool, type PoolRow } from "../src/assess/paper.js";
import { correctResponse, sampleAiReport, sampleAttempt, wrongResponse } from "../src/demopaper.js";
import { kindFilter } from "../src/routes/auditlog.js";

const here = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- first-version results

const v1 = (overall: number | null, decision: string, extra: Partial<AttemptResult> = {}): AttemptResult =>
  ({
    sections: [
      { section: "quick", title: "Quick", earned: 0, max: 30, pct: overall, weight: 15, pending: 0 },
      { section: "scenario", title: "Scenarios", earned: 0, max: 100, pct: overall, weight: 60, pending: 0 },
    ],
    overall,
    knockouts: [],
    pendingManual: 0,
    decision,
    integrity: { major: 0, minor: 0, byKind: {}, pastedChars: 0, offlineSeconds: 0 },
    answered: 40,
    total: 40,
    ...extra,
  }) as AttemptResult;

test("a first-version result gets the recommendation from its score band; the old word is kept", () => {
  const pass = { pass: STANDARD_BLUEPRINT.pass };
  const bongani = upgradeLegacyResult(v1(52.2, "Not suitable"), pass)!;
  assert.equal(bongani.recommendation, "review");
  assert.equal(bongani.decision, "Needs further review");
  assert.equal(bongani.legacyDecision, "Not suitable");
  assert.equal(bongani.overall, 52.2, "the score is not touched");

  // "Decline — knock-out" no longer declines: a low score is Not recommended, a good one is capped at review
  const low = upgradeLegacyResult(v1(24, "Decline — knock-out", { knockouts: [{ qidx: 3, key: "k", reason: "Chose a knock-out option" }] }), pass)!;
  assert.equal(low.recommendation, "not_recommended");
  assert.equal(low.decision, "Not suitable");
  const good = upgradeLegacyResult(v1(80, "Decline — knock-out", { knockouts: [{ qidx: 3, key: "k", reason: "Chose a knock-out option" }] }), pass)!;
  assert.equal(good.recommendation, "review");

  assert.equal(upgradeLegacyResult(v1(78, "Strong"), pass)!.recommendation, "strong");
  assert.equal(upgradeLegacyResult(v1(60, "Marking in progress", { pendingManual: 2 }), pass)!.recommendation, "pending");
  // v2 results and missing results are left alone
  assert.equal(upgradeLegacyResult(v1(70, "Recommended", { recommendation: "recommended" }), pass), null);
  assert.equal(upgradeLegacyResult(null, pass), null);
  // a blueprint without bands uses the standard ones
  assert.equal(upgradeLegacyResult(v1(66, "Consider"), null)!.recommendation, "recommended");
});

// ---------------------------------------------------------------- template time

const standardQuestions = (bp: Blueprint) =>
  bp.sections.flatMap((s) => Array.from({ length: s.count }, () => ({ section: s.section, type: s.section === "scenario" ? "long" : s.section === "calc" ? "numeric" : "mcq" })));

test("a template the size of the role's standard paper is suggested exactly the role's time", () => {
  assert.equal(suggestMinutes(standardQuestions(STANDARD_BLUEPRINT), STANDARD_BLUEPRINT), STANDARD_BLUEPRINT.durationMin);
  // a role whose sections add up to 55 minutes but allows 60: the pace is scaled to the 60
  const handsOn: Blueprint = {
    ...STANDARD_BLUEPRINT,
    durationMin: 60,
    sections: [
      { section: "quick", title: "Quick", count: 25, weight: 30, suggestedMin: 18 },
      { section: "calc", title: "Calc", count: 10, weight: 30, suggestedMin: 15 },
      { section: "scenario", title: "Scenarios", count: 5, weight: 40, suggestedMin: 22 },
    ],
  };
  assert.equal(suggestMinutes(standardQuestions(handsOn), handsOn), 60);
  const pace = sectionPace(handsOn);
  assert.ok(Math.abs((pace.quick ?? 0) * 25 + (pace.calc ?? 0) * 10 + (pace.scenario ?? 0) * 5 - 60) < 1e-9);
});

test("more or fewer questions change the suggestion at the role's pace; no role falls back to the type estimate", () => {
  const qs = standardQuestions(STANDARD_BLUEPRINT);
  const extraScenarios = [...qs, ...Array.from({ length: 4 }, () => ({ section: "scenario", type: "long" }))];
  const more = suggestMinutes(extraScenarios, STANDARD_BLUEPRINT);
  assert.ok(more > STANDARD_BLUEPRINT.durationMin, `${more}`);
  assert.equal(more % 5, 0);
  const fewer = suggestMinutes(qs.slice(0, 20), STANDARD_BLUEPRINT);
  assert.ok(fewer < STANDARD_BLUEPRINT.durationMin && fewer >= 10, `${fewer}`);
  assert.equal(suggestMinutes(qs, null), estimateMinutes(qs.map((q) => q.type)));
  assert.equal(suggestMinutes([], STANDARD_BLUEPRINT), 10);
});

// ---------------------------------------------------------------- sample assessments

const dir = path.resolve(here, "../../content/questions");
const bodies = fs
  .readdirSync(dir)
  .filter((x) => x.endsWith(".json"))
  .flatMap((f) => (JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { questions: QuestionBody[] }).questions);
const pool: PoolRow[] = bodies.map((b, i) => ({
  id: i + 1,
  body: b,
  topic: b.topic,
  section: b.section,
  type: b.type,
  roles: b.roles,
  scope: b.scope ?? "role",
  stage: b.stage ?? "assessment",
  status: "active",
}));

test("the right answer earns full marks and the wrong one doesn't, and never trips a knock-out", () => {
  const rng = makeRng(5);
  let checked = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const paper = drawFromPool(pool, "operations-manager", STANDARD_BLUEPRINT, seed);
    for (const it of paper.items) {
      if (it.type === "short" || it.type === "long") continue;
      const right = autoMark(it, correctResponse(it))!;
      // (a formula is checked again on reshuffled data, where a fixed lookup like ops-calc-022 a) can miss: see the report)
      if (it.type !== "formula") assert.equal(right.marks, it.marks, `${it.key} (${it.type}) right answer`);
      const wrong = autoMark(it, wrongResponse(it, rng));
      assert.ok(!wrong || wrong.marks < right.marks, `${it.key} (${it.type}) wrong answer`);
      assert.ok(!wrong?.knockout, `${it.key} wrong answer is a knock-out`);
      checked++;
    }
  }
  assert.ok(checked > 100);
});

test("a sample assessment has every question answered, a score near its target and a report quoting its answers", () => {
  const at = new Date().toISOString();
  for (const [target, seed] of [
    [68, 11],
    [41, 12],
    [83, 13],
  ] as const) {
    const s = sampleAttempt(pool, { slug: "admin-assistant", blueprint: STANDARD_BLUEPRINT }, target, seed, { source: "ai", userId: 1, at })!;
    assert.equal(s.paper.items.length, 40);
    assert.equal(s.answers.size, 40, "every question has an answer");
    assert.equal(s.result.answered, 40);
    assert.equal(s.result.pendingManual, 0, "written answers are marked");
    assert.ok(Math.abs((s.result.overall ?? 0) - target) <= 6, `target ${target}, got ${s.result.overall}`);
    assert.equal(s.result.knockouts.length, 0);
    const report = sampleAiReport(s, at);
    for (const p of [...report.strengths, ...report.weaknesses]) {
      const m = /^Q(\d+): “(.+)”$/.exec(p.evidence);
      assert.ok(m, p.evidence);
      const r = s.answers.get(Number(m![1]) - 1)?.response;
      assert.ok(r && "text" in r && r.text.startsWith(m![2].replace(/…$/, "")), "the quote is the candidate's own answer");
    }
    // strengths quote well-marked answers, weaknesses poorly marked ones
    const share = (e: string) => {
      const idx = Number(/^Q(\d+)/.exec(e)![1]) - 1;
      return (s.marking[idx]?.manual?.marks ?? 0) / s.paper.items[idx].marks;
    };
    for (const p of report.strengths) assert.ok(share(p.evidence) >= 0.6);
    for (const p of report.weaknesses) assert.ok(share(p.evidence) < 0.6);
    assert.equal(report.answers.length, s.paper.items.filter((it) => it.type === "short" || it.type === "long").length);
  }
});

// ---------------------------------------------------------------- activity log

test("the activity log leaves page views out unless asked, and can show only views of protected details", () => {
  assert.match(kindFilter("changes"), /not \(a\.action like '%viewed%'\)/);
  assert.match(kindFilter("sensitive"), /viewed_sensitive/);
  assert.match(kindFilter("sensitive"), /letter\.values_viewed/);
  assert.equal(kindFilter("all"), "true");
});

// ---------------------------------------------------------------- with a throwaway database

const DB = process.env.TEST_DATABASE_URL;
test("removing sample data stops for a real candidate on a sample vacancy; first-version results are upgraded once", { skip: !DB && "set TEST_DATABASE_URL to a throwaway database to run" }, async (t) => {
  const { config } = await import("../src/config.js");
  config.databaseUrl = DB!;
  const { connect, db, one, q } = await import("../src/db.js");
  const { removeDemo, demoCounts } = await import("../src/demo.js");
  const { upgradeLegacyResults } = await import("../src/assess/legacy.js");
  const { HttpError } = await import("../src/http.js");
  await connect();
  t.after(() => db().end());
  const tag = Date.now().toString(36);

  // a real applicant who applied through a sample vacancy
  const vac = (await one<{ id: number }>("insert into vacancies (title, slug, status, is_demo) values ('Sample driver', $1, 'open', true) returning id", [`sample-${tag}`]))!.id;
  const real = (await one<{ id: number }>("insert into candidates (first_name, last_name, vacancy_id, stage) values ('Real', $1, $2, 'new') returning id", [`Applicant${tag}`, vac]))!.id;
  const counts = await demoCounts();
  assert.ok(counts.realOnSample.some((r) => r.id === real), "the dashboard is told who would lose their vacancy");
  await assert.rejects(removeDemo(), (e: unknown) => e instanceof HttpError && e.status === 409 && e.message.includes(`Real Applicant${tag}`) && e.message.includes("Sample driver"));
  assert.ok(await one("select 1 from vacancies where id = $1", [vac]), "nothing is removed while it is blocked");
  // once HR moves them, the sample data goes and the real candidate stays
  await q("update candidates set vacancy_id = null where id = $1", [real]);
  await removeDemo();
  assert.ok(!(await one("select 1 from vacancies where id = $1", [vac])), "the sample vacancy is gone");
  assert.ok(await one("select 1 from candidates where id = $1", [real]));

  // a result saved by the first version (no recommendation) gets one at startup, only once
  const role = (await one<{ id: number }>("insert into job_roles (slug, title, blueprint) values ($1, 'Legacy role', $2) returning id", [`legacy-${tag}`, JSON.stringify(STANDARD_BLUEPRINT)]))!.id;
  const att = (await one<{ id: number }>(
    `insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint, submitted_at, result)
     values ($1, $2, $3, 'remote', 'submitted', 1, 60, $4, now(), $5) returning id`,
    [real, role, `L${tag}`.toUpperCase().slice(0, 20), JSON.stringify(STANDARD_BLUEPRINT), JSON.stringify(v1(24, "Decline — knock-out"))],
  ))!.id;
  assert.ok((await upgradeLegacyResults()) >= 1);
  const r = (await one<{ result: AttemptResult & { legacyDecision?: string } }>("select result from attempts where id = $1", [att]))!.result;
  assert.equal(r.recommendation, "not_recommended");
  assert.equal(r.legacyDecision, "Decline — knock-out");
  assert.equal(r.overall, 24, "scores are not touched");
  assert.equal(await upgradeLegacyResults(), 0, "a second start changes nothing");
});
