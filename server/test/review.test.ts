// AI first-marking, HR confirmation, retakes and template generation. Run: npm test
// The pure rules always run. The end-to-end checks against Postgres run when
// TEST_DATABASE_URL points at a throwaway database (they create their own rows).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { STANDARD_BLUEPRINT, type AiReport, type AttemptResult, type ManualMark, type Paper, type QuestionBody, type Response } from "../../shared/assess.js";
import { instantiate } from "../src/assess/paper.js";
import {
  aiMark,
  answerAsText,
  bandRecommendation,
  confirmMarks,
  confirmMovesFrom,
  provisionalMarks,
  staffMark,
  suggestedOutcome,
  unmarkedWritten,
  withAiMark,
  type Marking,
} from "../src/assess/review.js";
import { planIssue } from "../src/assess/attempts.js";
import { acceptGenerated, evaluateAttempt, evidencePoints, generateQuestions, quoteFound, type EvalItem, type GenerateInput, type StructuredCall } from "../src/ai/assessment.js";
import { tidySuggestion, type MarkSuggestion } from "../src/ai/marking.js";
import { estimateMinutes, inSectionOrder, pickFromBank } from "../src/assess/templates.js";
import { HttpError } from "../src/http.js";

// ---------------------------------------------------------------- fixtures

const mcqBody: QuestionBody = {
  key: "r-mcq",
  roles: ["test-role"],
  section: "quick",
  type: "mcq",
  topic: "Customer",
  difficulty: 1,
  competency: "Customer service",
  prompt: "A customer says the water tastes odd. What do you do first?",
  options: [{ text: "Listen, apologise and test a sample", correct: true }, { text: "Tell them it is fine" }, { text: "Refund without checking" }],
};
const longBody = (key: string): QuestionBody => ({
  key,
  roles: ["test-role"],
  section: "scenario",
  type: "long",
  topic: "Planning",
  difficulty: 2,
  competency: "Prioritisation & time management",
  prompt: "Two delivery vans break down on a Friday morning. Plan the day.",
  modelAnswer: "Triage orders, call customers, hire a bakkie",
  lookFors: ["Prioritises urgent orders", "Tells customers early", "Finds other transport"],
  marks: 5,
});

function paper(): Paper {
  const bodies = [mcqBody, longBody("r-long-1"), { ...longBody("r-short"), type: "short", marks: 3 } as QuestionBody, longBody("r-long-2")];
  return {
    items: bodies.map((b, i) => instantiate(100 + i, b, 1000 + i)),
    sections: STANDARD_BLUEPRINT.sections.filter((s) => s.section !== "calc").map((s) => ({ ...s, count: s.section === "quick" ? 1 : 3 })),
    drawnAt: new Date().toISOString(),
  };
}
const answersOf = (m: Record<number, Response | null>) => new Map(Object.entries(m).map(([k, v]) => [Number(k), { response: v }]));
const suggestion = (marks: number): MarkSuggestion => ({ marks, lookForsFound: [0, 2], knockout: false, reasoning: "Covers the urgent orders and transport.", concerns: [] });
const staff: ManualMark = { marks: 2, by: 7, at: "2026-10-01T10:00:00Z", source: "staff" };

// ---------------------------------------------------------------- first-marking rules

describe("AI first-marking", () => {
  test("only unmarked, non-blank written answers are sent to the AI", () => {
    const p = paper();
    const answers = answersOf({ 0: { choice: 0 }, 1: { text: "I would phone the customers first and hire a bakkie." }, 2: { text: "Ask the team." }, 3: { text: "   " } });
    // Q3 (idx 2) already has a staff mark; Q4 (idx 3) is blank
    assert.deepEqual(unmarkedWritten(p, answers, { 2: { manual: staff } }), [1]);
    // an AI mark also counts as marked, so a retry doesn't pay twice
    assert.deepEqual(unmarkedWritten(p, answers, { 1: { manual: aiMark(suggestion(3), "t") }, 2: { manual: staff } }), []);
  });

  test("an AI mark never replaces a staff mark", () => {
    const m: Marking = { 2: { auto: null, manual: staff } };
    assert.equal(withAiMark(m, 2, aiMark(suggestion(3), "t")), null);
    const added = withAiMark(m, 1, aiMark(suggestion(3), "t"))!;
    assert.equal(added[1].manual?.source, "ai");
    assert.equal(added[2].manual, staff);
  });

  test("AI marks are provisional and keep the suggestion", () => {
    const mk = aiMark(suggestion(3.5), "2026-10-07T08:00:00Z");
    assert.equal(mk.source, "ai");
    assert.equal(mk.marks, 3.5);
    assert.deepEqual(mk.lookForsHit, [0, 2]);
    assert.equal(mk.ai?.reasoning, "Covers the urgent orders and transport.");
    assert.deepEqual(provisionalMarks({ 1: { manual: mk }, 2: { manual: staff } }), [1]);
  });

  test("suggestions are kept inside the question's limits", () => {
    const item = instantiate(1, longBody("r-tidy"), 5);
    const t = tidySuggestion(item, { marks: 7.3, lookForsFound: [0, 0, 9, -1, 2], knockout: true, reasoning: " ok ", concerns: ["", "vague"] });
    assert.equal(t.marks, 5);
    assert.deepEqual(t.lookForsFound, [0, 2]);
    assert.equal(t.knockout, false, "no knock-out rule on the question, so no knock-out");
    assert.deepEqual(t.concerns, ["vague"]);
    assert.equal(tidySuggestion(item, { ...suggestion(2.3) }).marks, 2.5);
  });

  test("changing a mark makes it a staff mark but keeps the AI's suggestion", () => {
    const prev = aiMark(suggestion(3), "t");
    const m = staffMark(prev, { marks: 4, lookForsHit: [0, 1, 2] }, 9, "t2");
    assert.equal(m.source, "staff");
    assert.equal(m.by, 9);
    assert.equal(m.ai?.marks, 3);
  });
});

// ---------------------------------------------------------------- confirmation rules

describe("HR confirmation", () => {
  test("confirming turns provisional AI marks into confirmed marks by that person", () => {
    const m: Marking = { 0: { auto: { marks: 1, max: 1, correct: true } }, 1: { manual: aiMark(suggestion(3), "t") }, 2: { manual: staff } };
    const { marking, converted } = confirmMarks(m, 42, "2026-10-07T09:00:00Z");
    assert.equal(converted, 1);
    assert.equal(marking[1].manual?.source, "staff");
    assert.equal(marking[1].manual?.by, 42);
    assert.equal(marking[1].manual?.ai?.marks, 3, "the AI's suggestion stays on record");
    assert.equal(marking[2].manual, staff, "existing staff marks are untouched");
  });

  test("confirming only moves candidates still at the assessment step", () => {
    assert.equal(confirmMovesFrom("assessment_completed"), true);
    assert.equal(confirmMovesFrom("assessment_passed"), true);
    assert.equal(confirmMovesFrom("shortlisted"), true);
    assert.equal(confirmMovesFrom("interview_scheduled"), false);
    assert.equal(confirmMovesFrom("rejected"), false);
    assert.equal(confirmMovesFrom("hired"), false);
  });

  test("score bands give the five spec labels; marking still to do means pending", () => {
    const base: Pick<AttemptResult, "recommendation" | "overall" | "pendingManual" | "knockouts" | "sections"> = { overall: 80, pendingManual: 0, knockouts: [], sections: [] };
    const bp = { pass: { overall: 60, strong: 75, scenarioMin: 50, recommended: 65, consider: 55, review: 45 } };
    assert.equal(bandRecommendation({ ...base, overall: 80 }, bp), "strong");
    assert.equal(bandRecommendation({ ...base, overall: 70 }, bp), "recommended");
    assert.equal(bandRecommendation({ ...base, overall: 58 }, bp), "consider");
    assert.equal(bandRecommendation({ ...base, overall: 50 }, bp), "review");
    assert.equal(bandRecommendation({ ...base, overall: 30 }, bp), "not_recommended");
    assert.equal(bandRecommendation({ ...base, pendingManual: 2 }, bp), "pending");
    assert.equal(bandRecommendation({ ...base, knockouts: [{ qidx: 1, key: "k", reason: "unsafe" }] }, bp), "review", "a knock-out is a flag for HR, not a decline");
    assert.equal(bandRecommendation({ ...base, overall: 30, knockouts: [{ qidx: 1, key: "k", reason: "unsafe" }] }, bp), "not_recommended");
    assert.equal(bandRecommendation({ ...base, overall: 80, sections: [{ section: "scenario", title: "S", earned: 2, max: 10, pct: 20, weight: 60, pending: 0 }] }, bp), "recommended", "strong needs the scenarios too");
    assert.equal(bandRecommendation({ ...base, recommendation: "consider" }, bp), "consider", "marking's own recommendation wins");
    assert.equal(bandRecommendation(null, bp), "pending");
  });

  test("the confirm dialog pre-selects from the recommendation, but never for 'needs further review'", () => {
    assert.equal(suggestedOutcome("strong"), "passed");
    assert.equal(suggestedOutcome("consider"), "passed");
    assert.equal(suggestedOutcome("not_recommended"), "unsuccessful");
    assert.equal(suggestedOutcome("review"), null);
    assert.equal(suggestedOutcome(undefined), null);
  });
});

// ---------------------------------------------------------------- retakes

describe("retakes", () => {
  test("a first test needs no reason", () => {
    const p = planIssue([], {});
    assert.equal(p.needReason, false);
    assert.equal(p.needReason === false && p.retakeOf, null);
  });

  test("a submitted, live or unused test needs a reason", () => {
    for (const status of ["submitted", "in_progress", "issued"]) assert.equal(planIssue([{ id: 3, status }], {}).needReason, true, status);
    assert.equal(planIssue([{ id: 3, status: "expired" }, { id: 2, status: "cancelled" }], {}).needReason, false);
  });

  test("with a reason, the retake links to the last test sat and cancels unused codes", () => {
    const p = planIssue(
      [
        { id: 9, status: "issued" },
        { id: 8, status: "submitted" },
        { id: 5, status: "submitted" },
        { id: 4, status: "expired" },
      ],
      { retakeReason: "Load-shedding cut the test short" },
    );
    assert.equal(p.needReason, false);
    if (p.needReason) return;
    assert.equal(p.retakeOf, 8);
    assert.deepEqual(p.cancel, [9]);
    assert.equal(planIssue([{ id: 8, status: "submitted" }], { retakeReason: "x", retakeOf: 5 }).needReason === false, true);
  });
});

// ---------------------------------------------------------------- evaluation report

describe("evaluation report", () => {
  const items: EvalItem[] = [
    { n: 1, section: "Quick checks", type: "mcq", competency: "Customer service", topic: "Customer", prompt: "?", max: 1, earned: 1, markedBy: "auto", answer: "Listen, apologise and test a sample", correct: true },
    { n: 2, section: "Written", type: "long", competency: "Prioritisation & time management", topic: "Planning", prompt: "?", max: 5, earned: 3, markedBy: "ai", answer: "First I would phone the customers with urgent orders, then hire a bakkie for the day." },
    { n: 3, section: "Written", type: "short", competency: null, topic: "Team", prompt: "?", max: 3, earned: 0, markedBy: null, answer: "" },
  ];

  test("quotes must really be in the answer", () => {
    assert.ok(quoteFound("phone the customers with urgent orders", items[1].answer));
    assert.ok(quoteFound("First I would phone … hire a bakkie", items[1].answer));
    assert.ok(quoteFound("“Phone the customers with URGENT orders.”", items[1].answer));
    assert.equal(quoteFound("cancel all deliveries", items[1].answer), false);
    assert.equal(quoteFound("..", items[1].answer), false);
  });

  test("points without real evidence are dropped", () => {
    const { kept, dropped } = evidencePoints(
      [
        { point: "Puts urgent customers first", question: 2, quote: "phone the customers with urgent orders" },
        { point: "Has managed a fleet of 20 vans", question: 2, quote: "I managed 20 vans" },
        { point: "Skipped the team question", question: 3, quote: "" },
        { point: "Unknown question", question: 9, quote: "anything" },
      ],
      items,
      5,
    );
    assert.equal(dropped, 2);
    assert.deepEqual(
      kept.map((k) => k.evidence),
      ["Q2: “phone the customers with urgent orders”", "Q3: left blank"],
    );
  });

  test("evaluateAttempt with a fake AI returns a checked report", async () => {
    const fake = (async () => ({
      recommendation: "consider",
      summary: "Sensible priorities, thin on detail.",
      strengths: [{ point: "Prioritises urgent orders", question: 2, quote: "phone the customers with urgent orders" }],
      weaknesses: [{ point: "No plan for the team", question: 3, quote: "" }],
      concerns: [{ point: "Claims fleet experience", question: 2, quote: "ten years running a fleet" }],
      interviewAreas: ["Planning under pressure"],
      followUpQuestions: ["Walk me through the first hour."],
      competencyNotes: [
        { competency: "Prioritisation & time management", note: "Good first step." },
        { competency: "Telepathy", note: "made up" },
      ],
    })) as unknown as StructuredCall;
    const r = await evaluateAttempt(
      { role: "Ops", mode: "remote", overall: 60, sections: [], competencies: [], knockouts: [], scoreRecommendation: "Consider", integrity: { major: 0, minor: 0, pastedChars: 0, offlineSeconds: 0 }, items },
      {},
      fake,
    );
    assert.equal(r.recommendation, "consider");
    assert.equal(r.strengths.length, 1);
    assert.equal(r.concerns.length, 0, "the made-up concern is dropped");
    assert.equal(r.unverifiedPoints, 1);
    assert.deepEqual(r.competencyNotes.map((c) => c.competency), ["Prioritisation & time management"]);
  });

  test("answers are turned into text the AI (and the quote check) can read", () => {
    const p = paper();
    assert.equal(answerAsText(p.items[0], { choice: 0 }), "Listen, apologise and test a sample");
    assert.equal(answerAsText(p.items[1], { text: "hello" }), "hello");
    assert.equal(answerAsText(p.items[0], null), "");
  });
});

// ---------------------------------------------------------------- generation

describe("AI question generation", () => {
  const input: GenerateInput = {
    role: { slug: "test-role", title: "Store Manager" },
    seniority: "senior",
    competencies: ["Customer service"],
    counts: { mcq: 1, long: 1, rank: 1 },
    difficulty: 2,
    avoid: ["What is the capital of France? (already in the bank, repeated)"],
  };
  const mcq = (prompt: string, opts: { text: string; correct: boolean }[]) => ({
    type: "mcq" as const,
    competency: "Customer service" as const,
    scope: "general" as const,
    topic: "Complaints",
    difficulty: 2,
    prompt,
    options: opts.map((o) => ({ ...o, knockout: false, why: "" })),
    modelAnswer: "",
    lookFors: [],
    redFlags: [],
    knockoutRule: null,
  });
  const good = mcq("A regular customer complains loudly that her 20-litre refill was short. What should you do first?", [
    { text: "Apologise, check the fill on the scale with her", correct: true },
    { text: "Tell her the machine is never wrong", correct: false },
    { text: "Give her a free refill without checking", correct: false },
    { text: "Ask her to come back when the manager is in", correct: false },
  ]);

  test("invalid or unfair questions are dropped with a reason; valid ones become drafts", () => {
    const raw = [
      good,
      mcq("Which of these are acceptable ways to respond to an angry customer in the shop?", [
        { text: "Listen", correct: true },
        { text: "Shout back", correct: true },
        { text: "All of the above", correct: false },
      ]),
      mcq("What is the capital of France? (already in the bank, repeated)", [
        { text: "Paris", correct: true },
        { text: "Rome", correct: false },
        { text: "Lisbon", correct: false },
      ]),
      mcq("Two correct answers to a single-choice question about refunds at the till?", [
        { text: "A", correct: true },
        { text: "B", correct: true },
        { text: "C", correct: false },
      ]),
      { ...good, prompt: good.prompt + " (a third one)" },
      {
        ...good,
        type: "long" as const,
        prompt: "A driver reports that a customer's dispenser is leaking and the customer is upset. What do you do over the next day?",
        options: [],
        modelAnswer: "",
        lookFors: ["Calls the customer"],
      },
      {
        ...good,
        type: "rank" as const,
        prompt: "Put these Monday-morning tasks in the order you would do them, most urgent first.",
        options: ["Reply to a burst-pipe call", "Check the cash-up", "Plan the week's deliveries", "Update the notice board"].map((text) => ({ text, correct: true, knockout: false, why: "" })),
      },
    ];
    const r = acceptGenerated(raw, input, "abc");
    assert.equal(r.questions.length, 2, r.dropped.join(" | "));
    assert.deepEqual(r.questions.map((q) => q.type), ["mcq", "rank"]);
    assert.equal(r.questions[0].key, "ai-test-role-abc-1");
    assert.equal(r.questions[0].section, "quick");
    assert.equal(r.questions[0].scope, "general");
    assert.ok(r.questions[1].options!.every((o) => !o.correct && !o.knockout), "rank items carry no correct/knock-out flags");
    assert.equal(r.dropped.length, 5);
    assert.ok(r.dropped.some((d) => /all\/none of the above/.test(d)));
    assert.ok(r.dropped.some((d) => /repeats a question/.test(d)));
    assert.ok(r.dropped.some((d) => /exactly one correct/.test(d)));
    assert.ok(r.dropped.some((d) => /more multiple choice questions than asked/.test(d)));
    assert.ok(r.dropped.some((d) => /model answer/.test(d)));
  });

  test("one failed AI call keeps the other half; both failing reports the error", async () => {
    let calls = 0;
    const half = (async (_f: string, _s: unknown, _sys: string, content: { text: string }[]) => {
      calls++;
      if (/written scenario/.test(content[0].text)) throw new HttpError(502, "The AI took too long to answer. Please try again.");
      return { questions: [good], notes: "Fair mix." };
    }) as unknown as StructuredCall;
    const r = await generateQuestions(input, {}, half);
    assert.equal(calls, 2);
    assert.equal(r.questions.length, 1);
    assert.ok(r.dropped.some((d) => /took too long/.test(d)));
    const fail = (async () => {
      throw new HttpError(502, "The Anthropic API key was rejected.");
    }) as unknown as StructuredCall;
    await assert.rejects(generateQuestions(input, {}, fail), /key was rejected/);
  });
});

// ---------------------------------------------------------------- templates from the bank

describe("templates", () => {
  test("build from the bank spreads across competencies and reports a shortfall", () => {
    const pool = [
      ...Array.from({ length: 6 }, (_, i) => ({ id: i + 1, section: "quick", type: "mcq", topic: "t", competency: "Customer service", scope: "role" })),
      ...Array.from({ length: 2 }, (_, i) => ({ id: i + 11, section: "quick", type: "mcq", topic: "t", competency: "Problem solving", scope: "general" })),
      { id: 21, section: "scenario", type: "long", topic: "Planning", competency: null, scope: "role" },
    ];
    const r = pickFromBank(pool, { quick: 4, scenario: 2 }, 7);
    assert.equal(r.ids.length, 5);
    assert.equal(r.ids.filter((id) => id > 10 && id < 20).length, 2, "both Problem solving questions get a turn");
    assert.deepEqual(r.shortfall, ["Written scenarios: only 1 of 2 available"]);
    assert.equal(new Set(r.ids).size, r.ids.length);
  });

  test("questions keep HR's order within each section", () => {
    const rows = [
      { id: 1, section: "scenario" },
      { id: 2, section: "quick" },
      { id: 3, section: "quick" },
      { id: 4, section: "calc" },
    ];
    assert.deepEqual(inSectionOrder([1, 3, 99, 2, 4, 3], rows), [3, 2, 4, 1]);
    assert.equal(estimateMinutes(["mcq", "mcq", "long", "long", "short"]), 15);
  });
});

// ---------------------------------------------------------------- end to end against Postgres

const DB = process.env.TEST_DATABASE_URL;
test("review flow in the database", { skip: !DB && "set TEST_DATABASE_URL to a throwaway database to run" }, async (t) => {
  const { config } = await import("../src/config.js");
  config.databaseUrl = DB!;
  const { connect, db, one, q } = await import("../src/db.js");
  const { aiReviewSweep, confirmAttempt, undoConfirm } = await import("../src/assess/review.js");
  const { issueAttempt } = await import("../src/assess/attempts.js");
  await connect();
  t.after(() => db().end());

  const tag = Date.now().toString(36);
  const user = (await one<{ id: number }>(
    "insert into users (email, name, role, password_hash) values ($1,'Test HR','hr_manager','x') returning id",
    [`hr-${tag}@test.local`],
  ))!.id;
  const role = (await one<{ id: number }>("insert into job_roles (slug, title, blueprint) values ($1,'Test role',$2) returning id", [`test-role-${tag}`, JSON.stringify(STANDARD_BLUEPRINT)]))!.id;
  await q("insert into questions (key, roles, section, type, topic, body) values ($1,$2,'quick','mcq','t',$3)", [`q-${tag}`, [`test-role-${tag}`], JSON.stringify(mcqBody)]);

  async function submittedAttempt(staffMarked: boolean) {
    const cand = (await one<{ id: number }>("insert into candidates (first_name, last_name, role_id, stage) values ('Thandi','Mokoena',$1,'assessment_completed') returning id", [role]))!.id;
    const p = paper();
    const marking = staffMarked ? { 2: { manual: staff } } : {};
    const a = (await one<{ id: number }>(
      `insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint, paper, submitted_at, review_status, marking)
       values ($1,$2,$3,'remote','submitted',1,60,$4,$5,now(),'ai_pending',$6) returning id`,
      [cand, role, `T${tag}${Math.floor(Math.random() * 1e6)}`.toUpperCase().slice(0, 20), JSON.stringify(STANDARD_BLUEPRINT), JSON.stringify(p), JSON.stringify(marking)],
    ))!.id;
    const answers: [number, Response][] = [
      [0, { choice: 0 }],
      [1, { text: "First I would phone the customers with urgent orders, then hire a bakkie." }],
      [2, { text: "Ask the team who can help." }],
    ];
    for (const [qidx, r] of answers) await q("insert into answers (attempt_id, qidx, response) values ($1,$2,$3)", [a, qidx, JSON.stringify(r)]);
    return { cand, a };
  }

  const report: Omit<AiReport, "answers"> = {
    generatedAt: "t",
    model: "fake",
    recommendation: "recommended",
    summary: "Solid.",
    strengths: [],
    weaknesses: [],
    concerns: [],
    interviewAreas: [],
    followUpQuestions: [],
    competencyNotes: [],
  };

  await t.test("the sweep marks only unmarked written answers and never touches staff marks or the stage", async () => {
    const { cand, a } = await submittedAttempt(true);
    const asked: number[] = [];
    const n = await aiReviewSweep({
      enabled: () => true,
      batch: 50,
      suggest: async (item) => {
        asked.push(item.qid);
        return suggestion(3);
      },
      evaluate: async () => report,
    });
    assert.ok(n >= 1);
    const row = (await one("select review_status, marking, ai_report from attempts where id = $1", [a]))!;
    assert.equal(row.review_status, "ai_marked");
    assert.deepEqual(asked, [101], "only Q2: Q3 has a staff mark and Q4 is blank");
    assert.equal(row.marking["1"].manual.source, "ai");
    assert.equal(row.marking["2"].manual.marks, 2);
    assert.equal(row.marking["2"].manual.source, "staff");
    assert.equal(row.ai_report.recommendation, "recommended");
    assert.equal(row.ai_report.answers[0].idx, 1);
    assert.equal((await one("select stage from candidates where id = $1", [cand]))!.stage, "assessment_completed", "the AI never moves the candidate");
  });

  await t.test("an AI failure is recorded as ai_failed with the reason", async () => {
    const { a } = await submittedAttempt(false);
    await aiReviewSweep({
      enabled: () => true,
      batch: 50,
      suggest: async () => {
        throw new HttpError(502, "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in Render.");
      },
      evaluate: async () => report,
    });
    const row = (await one("select review_status, ai_report, ai_claimed_at from attempts where id = $1", [a]))!;
    assert.equal(row.review_status, "ai_failed");
    assert.match(row.ai_report.error, /key was rejected/);
    assert.equal(row.ai_claimed_at, null);
  });

  await t.test("with AI off the sweep does nothing", async () => {
    const { a } = await submittedAttempt(false);
    assert.equal(await aiReviewSweep({ enabled: () => false }), 0);
    assert.equal((await one("select review_status from attempts where id = $1", [a]))!.review_status, "ai_pending");
    await q("update attempts set review_status = 'none' where id = $1", [a]);
  });

  await t.test("only HR's confirmation moves the stage, and it needs every written answer marked", async () => {
    const { cand, a } = await submittedAttempt(false);
    await q("update attempts set review_status = 'none' where id = $1", [a]);
    await assert.rejects(confirmAttempt(a, { userId: user, outcome: "passed" }), /still need/);
    await q("update attempts set review_status = 'ai_pending' where id = $1", [a]);
    await aiReviewSweep({ enabled: () => true, batch: 50, suggest: async () => suggestion(2), evaluate: async () => ({ ...report, recommendation: "not_recommended" }) });
    assert.equal((await one("select stage from candidates where id = $1", [cand]))!.stage, "assessment_completed", "a 'not recommended' AI suggestion rejects no one");
    const r = await confirmAttempt(a, { userId: user, outcome: "passed", note: "Good practical sense" });
    assert.equal(r.stage, "assessment_passed");
    assert.equal(r.converted, 2);
    const row = (await one("select review_status, outcome, confirmed_by, marking from attempts where id = $1", [a]))!;
    assert.equal(row.review_status, "confirmed");
    assert.equal(row.outcome, "passed");
    assert.equal(row.confirmed_by, user);
    assert.equal(row.marking["1"].manual.source, "staff");
    assert.equal(row.marking["1"].manual.ai.marks, 2);
    const h = (await one("select by_user, automatic from candidate_stage_history where candidate_id = $1 order by id desc limit 1", [cand]))!;
    assert.equal(h.by_user, user);
    assert.equal(h.automatic, false);
    await assert.rejects(confirmAttempt(a, { userId: user, outcome: "unsuccessful" }), /already been confirmed/);
    const u = await undoConfirm(a, { userId: user, reason: "Marked the wrong candidate" });
    assert.equal(u.reviewStatus, "ai_marked");
    assert.equal(u.stage, "assessment_completed");
  });

  await t.test("retakes need a reason, link to the last test and cancel unused codes", async () => {
    const { cand, a } = await submittedAttempt(true);
    await q("update attempts set review_status = 'confirmed', outcome = 'unsuccessful' where id = $1", [a]);
    await q("update candidates set stage = 'assessment_failed' where id = $1", [cand]);
    await assert.rejects(issueAttempt(cand, { roleId: role, mode: "remote", userId: user }), /Give a reason/);
    const first = await issueAttempt(cand, { roleId: role, mode: "remote", userId: user, retakeReason: "Power failure during the test" });
    assert.equal(first.retakeOf, a);
    const second = await issueAttempt(cand, { roleId: role, mode: "onsite", userId: user, retakeReason: "Coming in to the office instead" });
    assert.deepEqual(second.cancelled, [first.id]);
    assert.equal((await one("select status from attempts where id = $1", [first.id]))!.status, "cancelled");
    assert.equal((await one("select stage from candidates where id = $1", [cand]))!.stage, "assessment_sent");
    await q("update candidates set archived = true where id = $1", [cand]);
    await assert.rejects(issueAttempt(cand, { roleId: role, mode: "remote", userId: user, retakeReason: "x" }), (e: HttpError) => e.status === 404);
    await assert.rejects(issueAttempt(99999999, { roleId: role, mode: "remote", userId: user }), (e: HttpError) => e.status === 404);
  });
});
