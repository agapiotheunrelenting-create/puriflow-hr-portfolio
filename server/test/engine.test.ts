// Assessment engine: ranking questions, competency scores, recommendation bands, fair paper drawing. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STANDARD_BLUEPRINT, type AutoMark, type Blueprint, type ManualMark, type Paper, type QuestionBody, type Response } from "../../shared/assess.js";
import { makeRng } from "../../shared/rng.js";
import { autoMark, computeResult, rankAgreement, rankMarks } from "../src/assess/marking.js";
import { candidateView, drawFromPool, fromShown, halfLong, instantiate, marksFor, orderSection, spreadPick, toShown, type PoolRow } from "../src/assess/paper.js";
import { reviewItem } from "../src/assess/view.js";
import { validateQuestion } from "../src/content/validate.js";
import { inferCompetency } from "../src/content/seed.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const rankQ = (n = 4, extra: Partial<QuestionBody> = {}): QuestionBody => ({
  key: "t-rank",
  roles: ["ops"],
  section: "quick",
  type: "rank",
  topic: "Priorities",
  difficulty: 2,
  competency: "Prioritisation & time management",
  prompt: "Put these in order",
  options: Array.from({ length: n }, (_, i) => ({ text: `Item ${i + 1}` })),
  ...extra,
});

// ---------------------------------------------------------------- ranking

test("rank: marks default to 2 and scale with pair agreement", () => {
  const item = instantiate(1, rankQ(4), 7);
  assert.equal(item.marks, 2);
  assert.equal(marksFor(rankQ(4, { marks: 4 })), 4);
  const perfect = autoMark(item, { order: [0, 1, 2, 3] })!;
  assert.equal(perfect.marks, 2);
  assert.equal(perfect.correct, true);
  assert.equal(perfect.agreement, 1);
  const reversed = autoMark(item, { order: [3, 2, 1, 0] })!;
  assert.equal(reversed.marks, 0);
  assert.equal(reversed.agreement, 0);
  // one neighbouring swap: 5 of 6 pairs right → 2 × (5/6 − ½) / ½ = 1.33 → 1.5
  const swap = autoMark(item, { order: [0, 2, 1, 3] })!;
  assert.equal(swap.marks, 1.5);
  assert.equal(swap.correct, false);
  assert.equal(swap.parts?.length, 4);
  assert.deepEqual(
    swap.parts?.map((p) => p.ok),
    [true, false, false, true],
  );
  assert.match(swap.note ?? "", /5 of 6 pairs/);
  assert.match(String(swap.parts?.[1].note), /Placed 2nd; belongs 3rd/);
  // partial: top item last, the rest in order → 3 of 6 pairs = coin flip → 0
  assert.equal(autoMark(item, { order: [1, 2, 3, 0] })!.marks, 0);
  // two of three swaps in a 5-item list
  const five = instantiate(2, rankQ(5), 9);
  const partial = autoMark(five, { order: [1, 0, 2, 4, 3] })!; // 8 of 10 pairs → 2 × 0.6 = 1.2 → 1
  assert.equal(partial.marks, 1);
  assert.equal(partial.agreement, 0.8);
});

test("rank: an imperfect order never rounds up to full marks; bad answers score 0", () => {
  assert.equal(rankAgreement([0, 1, 2, 3, 4, 6, 5]).agreement, 20 / 21);
  assert.equal(rankMarks(20 / 21, 2), 1.5);
  assert.equal(rankMarks(1, 2), 2);
  assert.equal(rankMarks(0.5, 2), 0);
  const item = instantiate(1, rankQ(4), 7);
  assert.equal(autoMark(item, { order: [0, 1, 2] })!.marks, 0); // incomplete
  assert.equal(autoMark(item, { order: [0, 0, 1, 2] })!.marks, 0); // duplicates
  assert.equal(autoMark(item, { choice: 0 })!.marks, 0); // wrong shape
  assert.equal(autoMark(item, null)!.marks, 0);
});

test("rank: the candidate never sees the items in the right order", () => {
  for (let seed = 1; seed < 400; seed++) {
    const item = instantiate(1, rankQ(3), seed);
    assert.notDeepEqual(
      item.options!.map((o) => o.i),
      [0, 1, 2],
      `seed ${seed}`,
    );
  }
});

test("candidate payload numbers options by position shown, and answers map back to stored indexes", () => {
  const body: QuestionBody = {
    key: "t-mcq",
    roles: ["ops"],
    section: "quick",
    type: "mcq",
    topic: "t",
    difficulty: 1,
    prompt: "?",
    options: [{ text: "right", correct: true }, { text: "b" }, { text: "c" }, { text: "d" }],
  };
  const items = [instantiate(1, body, 11), instantiate(2, rankQ(4), 12)];
  const paper: Paper = { items, sections: STANDARD_BLUEPRINT.sections, drawnAt: "" };
  const view = candidateView(paper);
  for (const it of view.items) {
    assert.deepEqual(
      it.options!.map((o) => o.id),
      it.options!.map((_, k) => k),
    );
    assert.ok(it.options!.every((o) => !("i" in o)));
  }
  // the candidate picks the option that reads "right"
  const shownRight = view.items[0].options!.find((o) => o.text === "right")!.id;
  const stored = fromShown(items[0], { choice: shownRight })!;
  assert.deepEqual(stored, { choice: 0 });
  assert.equal(autoMark(items[0], stored)!.marks, 1);
  assert.deepEqual(toShown(items[0], stored), { choice: shownRight });
  // ranking: put the shown items into their true order
  const shownOrder = [0, 1, 2, 3].map((orig) => items[1].options!.findIndex((o) => o.i === orig));
  const storedRank = fromShown(items[1], { order: shownOrder })!;
  assert.deepEqual(storedRank, { order: [0, 1, 2, 3] });
  assert.deepEqual(toShown(items[1], storedRank), { order: shownOrder });
  // answers that don't fit are refused
  assert.equal(fromShown(items[0], { choice: 9 }), undefined);
  assert.equal(fromShown(items[1], { order: [0, 1, 2] }), undefined);
  assert.equal(fromShown(items[1], { order: [0, 0, 1, 2] }), undefined);
  assert.equal(fromShown(items[1], { choice: 1 }), undefined);
});

test("staff view of a ranking answer shows the right order next to the candidate's", () => {
  const item = instantiate(1, rankQ(3), 5);
  const v = reviewItem(item, { order: [2, 0, 1] }) as { rank: { correct: { text: string }[]; candidate: { text: string; position: number; correctPosition: number }[] } };
  assert.deepEqual(
    v.rank.correct.map((c) => c.text),
    ["Item 1", "Item 2", "Item 3"],
  );
  assert.deepEqual(v.rank.candidate[0], { i: 2, text: "Item 3", position: 1, correctPosition: 3 });
  assert.equal((reviewItem(item) as { rank: { candidate: unknown } }).rank.candidate, null);
});

// ---------------------------------------------------------------- results

type Marking = Record<string, { auto?: AutoMark | null; manual?: ManualMark }>;

function scenarioPaper() {
  const mcq = (key: string, competency: string): QuestionBody => ({
    key,
    roles: ["ops"],
    section: "quick",
    type: "mcq",
    topic: "t",
    difficulty: 1,
    competency,
    prompt: "?",
    options: [{ text: "right", correct: true }, { text: "unsafe", knockout: true }, { text: "meh" }],
  });
  const long = (key: string, competency?: string): QuestionBody => ({
    key,
    roles: ["ops"],
    section: "scenario",
    type: "long",
    topic: "t",
    difficulty: 2,
    competency,
    prompt: "Explain",
    lookFors: ["a"],
  });
  const items = [mcq("q1", "Communication"), mcq("q2", "Communication"), mcq("q3", "Customer service"), long("w1", "Communication"), long("w2", "Leadership & people management"), long("w3")].map((b, i) =>
    instantiate(i + 1, b, 100 + i),
  );
  const bp: Blueprint = { ...STANDARD_BLUEPRINT, sections: STANDARD_BLUEPRINT.sections.filter((s) => s.section !== "calc").map((s) => ({ ...s, weight: 50 })) };
  return { paper: { items, sections: bp.sections, drawnAt: "" } as Paper, bp };
}

function run(paper: Paper, bp: Blueprint, responses: (Response | null)[], manual: Record<number, ManualMark>) {
  const answers = new Map(responses.map((r, i) => [i, { response: r, pasted_chars: 0 }]));
  const marking: Marking = {};
  paper.items.forEach((it, i) => (marking[i] = { auto: autoMark(it, responses[i]), manual: manual[i] }));
  return computeResult(paper, bp, answers, marking, []);
}

const text = (t: string): Response => ({ text: t });

test("score by competency includes written marks; AI first marks are provisional, unmarked ones pending", () => {
  const { paper, bp } = scenarioPaper();
  const responses: Response[] = [{ choice: 0 }, { choice: 2 }, { choice: 0 }, text("my answer"), text("my answer"), text("my answer")];
  const r = run(paper, bp, responses, { 3: { marks: 4, source: "staff" }, 4: { marks: 3, source: "ai" } });
  const comm = r.competencies!.find((c) => c.competency === "Communication")!;
  assert.deepEqual({ earned: comm.earned, max: comm.max, questions: comm.questions, pct: comm.pct, pending: comm.pending }, { earned: 5, max: 7, questions: 3, pct: 71.4, pending: 0 });
  const lead = r.competencies!.find((c) => c.competency === "Leadership & people management")!;
  assert.equal(lead.earned, 3);
  assert.equal(lead.provisional, 1);
  const un = r.competencies!.find((c) => c.competency === "Unassigned")!;
  assert.equal(un.pending, 1);
  assert.equal(un.max, 0);
  assert.equal(un.pct, null);
  assert.equal(r.competencies!.at(-1)!.competency, "Unassigned");
  assert.equal(r.provisional, 1);
  assert.equal(r.recommendation, "pending");
  assert.equal(r.decision, "Marking in progress");
});

test("recommendation bands, the scenario minimum for Strong, and knock-outs capping at Needs further review", () => {
  const { paper, bp } = scenarioPaper();
  const all = (choice: number, marks: [number, number, number], extra: Record<number, Partial<ManualMark>> = {}) =>
    run(
      paper,
      bp,
      [{ choice }, { choice }, { choice }, text("a"), text("a"), text("a")],
      Object.fromEntries(marks.map((m, i) => [i + 3, { marks: m, source: "staff", ...extra[i + 3] } as ManualMark])),
    );
  // quick 100%, scenario 15/15 → 100
  const top = all(0, [5, 5, 5]);
  assert.equal(top.overall, 100);
  assert.equal(top.recommendation, "strong");
  assert.equal(top.decision, "Strong");
  // quick 100%, scenario 8/15 = 53.3% → 76.7 overall, scenario ≥ 50 → strong
  assert.equal(all(0, [3, 3, 2]).recommendation, "strong");
  // quick 100%, scenario 7/15 = 46.7% → 73.4 overall (from the rounded section scores) but scenario below 50 → recommended, not strong
  const lowScen = all(0, [3, 2, 2]);
  assert.equal(lowScen.overall, 73.4);
  assert.equal(lowScen.recommendation, "recommended");
  assert.equal(lowScen.decision, "Recommended");
  // quick 100%, scenario 4/15 = 26.7% → 63.3 → consider
  assert.equal(all(0, [2, 1, 1]).recommendation, "consider");
  // quick 100%, scenario 1/15 → 53.3 → review
  assert.equal(all(0, [1, 0, 0]).recommendation, "review");
  // nothing right → not recommended
  const none = all(2, [0, 0, 0]);
  assert.equal(none.recommendation, "not_recommended");
  assert.equal(none.decision, "Not suitable");
  // a knock-out option caps a strong score at "Needs further review" and is listed for HR — never a decline
  const ko = run(paper, bp, [{ choice: 1 }, { choice: 0 }, { choice: 0 }, text("a"), text("a"), text("a")], { 3: { marks: 5 }, 4: { marks: 5 }, 5: { marks: 5 } });
  assert.equal(ko.recommendation, "review");
  assert.equal(ko.decision, "Needs further review");
  assert.equal(ko.knockouts.length, 1);
  assert.equal(ko.knockouts[0].source, "answer");
  // a knock-out does not lift a low score
  assert.equal(all(1, [0, 0, 0]).recommendation, "not_recommended");
  // a marker's knock-out, and the AI's, are flags too
  const staffKo = all(0, [5, 5, 5], { 3: { knockout: true } });
  assert.equal(staffKo.recommendation, "review");
  assert.equal(staffKo.knockouts[0].source, "staff");
  const aiKo = all(0, [5, 5, 5], { 4: { knockout: true, source: "ai" } });
  assert.equal(aiKo.knockouts[0].source, "ai");
  assert.match(aiKo.knockouts[0].reason, /^AI first mark/);
  // pending wins over everything
  assert.equal(run(paper, bp, [{ choice: 1 }, { choice: 0 }, { choice: 0 }, text("a"), text("a"), text("a")], {}).recommendation, "pending");
});

test("bands come from the role, with defaults for tests issued before v2", () => {
  const { paper, bp } = scenarioPaper();
  const responses: Response[] = [{ choice: 0 }, { choice: 0 }, { choice: 0 }, text("a"), text("a"), text("a")];
  const manual = { 3: { marks: 2 }, 4: { marks: 1 }, 5: { marks: 1 } } as Record<number, ManualMark>; // 63.3
  assert.equal(run(paper, { ...bp, pass: { overall: 60, strong: 75, scenarioMin: 50 } }, responses, manual).recommendation, "consider");
  assert.equal(run(paper, { ...bp, pass: { overall: 60, strong: 90, scenarioMin: 50, recommended: 60, consider: 50, review: 40 } }, responses, manual).recommendation, "recommended");
  // blank written answers need no marker and score 0
  const blank = run(paper, bp, [{ choice: 0 }, { choice: 0 }, { choice: 0 }, text(" "), null, text("")], {});
  assert.equal(blank.pendingManual, 0);
  assert.equal(blank.overall, 50);
  assert.equal(blank.recommendation, "review");
});

// ---------------------------------------------------------------- drawing

const row = (id: number, b: Partial<QuestionBody>, extra: Partial<PoolRow> = {}): PoolRow => {
  const body = { key: `k${id}`, roles: ["ops"], section: "quick", type: "mcq", topic: "T", difficulty: 1, prompt: "?", options: [{ text: "a", correct: true }, { text: "b" }], ...b } as QuestionBody;
  return { id, body, topic: body.topic, section: body.section, type: body.type, roles: body.roles, scope: body.scope ?? "role", stage: body.stage ?? "assessment", status: "active", ...extra };
};

test("papers include general questions for every role and leave out interview-stage, retired and other roles' questions", () => {
  const rows = [
    row(1, { roles: ["ops"] }),
    row(2, { roles: ["admin"], scope: "general" }),
    row(3, { roles: [], scope: "general" }),
    row(4, { roles: ["ops"], stage: "interview" }),
    row(5, { roles: ["ops"] }, { status: "retired" }),
    row(6, { roles: ["ops"] }, { status: "draft" }),
    row(7, { roles: ["admin"] }),
    row(8, { roles: ["ops"], scope: "general", stage: "screening" }),
  ];
  const bp: Blueprint = { ...STANDARD_BLUEPRINT, sections: [{ section: "quick", title: "Quick", count: 10, weight: 100, suggestedMin: 10 }] };
  const ids = drawFromPool(rows, "ops", bp, 42).items.map((i) => i.qid).sort();
  assert.deepEqual(ids, [1, 2, 3]);
  const adminIds = drawFromPool(rows, "admin", bp, 42).items.map((i) => i.qid).sort();
  assert.deepEqual(adminIds, [2, 3, 7]);
  const p = drawFromPool(rows, "ops", bp, 42);
  assert.deepEqual(p.shortfall, ["Quick: only 3 of 10 available"]);
  assert.equal(p.items.find((i) => i.qid === 3)!.scope, "general");
});

test("written scenarios are half long and half short, so every candidate has about the same writing", () => {
  const pool = [
    ...Array.from({ length: 30 }, (_, i) => ({ id: i, topic: `t${i % 6}`, type: "long" })),
    ...Array.from({ length: 22 }, (_, i) => ({ id: 100 + i, topic: `t${i % 5}`, type: i < 2 ? "rank" : "short" })),
  ];
  for (let s = 1; s < 40; s++) {
    const out = halfLong(pool, 12, makeRng(s));
    assert.equal(out.length, 12);
    assert.equal(new Set(out.map((x) => x.id)).size, 12);
    assert.equal(out.filter((x) => x.type === "long").length, 6);
  }
  // a bank short of one kind fills up from the other
  assert.equal(halfLong(pool.slice(0, 3).concat(pool.slice(30)), 12, makeRng(1)).filter((x) => x.type === "long").length, 3);
  assert.equal(halfLong(pool.slice(0, 30).concat(pool.slice(30, 33)), 12, makeRng(1)).filter((x) => x.type === "long").length, 9);
  assert.equal(halfLong(pool.slice(0, 2).concat(pool.slice(30, 33)), 12, makeRng(1)).length, 5, "fewer than asked: the shortfall shows");
});

test("multiple choice comes first within a section, long written scenarios last", () => {
  const picked = [{ type: "long" }, { type: "rank" }, { type: "mcq" }, { type: "short" }, { type: "long" }, { type: "multi" }, { type: "mcq" }];
  for (let s = 1; s < 30; s++) {
    const out = orderSection(picked, makeRng(s)).map((x) => x.type);
    assert.ok(out.slice(0, 3).every((t) => t === "mcq" || t === "multi"), out.join());
    assert.ok(out.slice(3, 5).every((t) => t === "rank" || t === "short"), out.join());
    assert.deepEqual(out.slice(5), ["long", "long"]);
  }
});

function frequencies(pool: { id: number; topic: string }[], count: number, papers = 200) {
  const seen = new Map<number, number>();
  for (let s = 1; s <= papers; s++) {
    const picked = spreadPick(pool, count, makeRng(s * 7919));
    assert.equal(picked.length, count);
    assert.equal(new Set(picked.map((p) => p.id)).size, count, "no repeats in a paper");
    for (const p of picked) seen.set(p.id, (seen.get(p.id) ?? 0) + 1);
  }
  return seen;
}

test("spreadPick: single-question topics are not forced into nearly every paper", () => {
  // 40 questions: 4 big topics, 10 topics with one question each; 15 per paper
  const pool: { id: number; topic: string }[] = [];
  let id = 0;
  for (const [t, n] of [["A", 12], ["B", 10], ["C", 5], ["D", 3]] as const) for (let i = 0; i < n; i++) pool.push({ id: ++id, topic: t });
  for (let i = 0; i < 10; i++) pool.push({ id: ++id, topic: `solo-${i}` });
  const seen = frequencies(pool, 15);
  const max = Math.max(...seen.values()) / 200;
  assert.ok(max <= 0.6, `a question was drawn in ${Math.round(max * 100)}% of papers`);
  // and topics are still spread: the big topic does not take over a paper
  for (let s = 1; s <= 50; s++) {
    const picked = spreadPick(pool, 15, makeRng(s));
    const fromA = picked.filter((p) => p.topic === "A").length;
    assert.ok(fromA <= 5, `paper ${s} has ${fromA} from one topic`);
    assert.ok(new Set(picked.map((p) => p.topic)).size >= 8);
  }
  // every question gets a fair chance to appear
  assert.equal(seen.size, pool.length);
});

test("spreadPick on the real question banks stays under 60% per question", () => {
  const dir = path.resolve(here, "../../content/questions");
  const read = (f: string) => (JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { questions: QuestionBody[] }).questions;
  const files = fs.readdirSync(dir).filter((x) => x.endsWith(".json"));
  // a role's papers come from its own questions plus the general ones
  const general = files.flatMap(read).filter((q) => q.scope === "general");
  assert.ok(general.length > 0, "the seed has general questions");
  for (const f of files.filter((x) => x !== "general.json")) {
    const questions = [...read(f).filter((q) => q.scope !== "general"), ...general];
    for (const [section, count] of [["quick", 15], ["scenario", 10]] as const) {
      const pool = questions.filter((q) => q.section === section).map((q, i) => ({ id: i, topic: q.topic }));
      if (count / pool.length > 0.4) continue; // the pool is too small for any spread to stay under 60%
      const seen = frequencies(pool, count);
      const max = Math.max(...seen.values()) / 200;
      assert.ok(max <= 0.6, `${f} ${section}: a question was drawn in ${Math.round(max * 100)}% of papers`);
    }
  }
});

test("the seeded general questions give a role with none of its own a paper, ordering questions included", () => {
  const dir = path.resolve(here, "../../content/questions");
  const bodies = fs
    .readdirSync(dir)
    .filter((x) => x.endsWith(".json"))
    .flatMap((f) => (JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { questions: QuestionBody[] }).questions);
  for (const b of bodies) assert.deepEqual(validateQuestion(b), [], b.key);
  const rows = bodies.map((b, i) => row(i + 1, b));
  let ranks = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const p = drawFromPool(rows, "role-without-a-bank", STANDARD_BLUEPRINT, seed);
    assert.ok(p.items.length > 0);
    assert.ok(p.items.every((it) => it.scope === "general"));
    assert.ok(p.items.every((it) => it.competency && it.competency !== "Unassigned"), "general questions name their competency");
    ranks += p.items.filter((it) => it.type === "rank").length;
    // an ordering question answered in the right order scores full marks
    for (const it of p.items.filter((x) => x.type === "rank")) assert.equal(autoMark(it, { order: it.body!.options!.map((_, i) => i) })!.marks, it.marks);
  }
  assert.ok(ranks > 0, "ordering questions are drawn");
  // an established role still gets mostly its own questions
  const ops = drawFromPool(rows, "operations-manager", STANDARD_BLUEPRINT, 3);
  assert.ok(ops.items.filter((it) => it.scope !== "general").length > ops.items.length / 2);
});

// ---------------------------------------------------------------- bank rules

test("question rules: ranking, general questions, written answers and marks", () => {
  assert.deepEqual(validateQuestion(rankQ(4)), []);
  assert.ok(validateQuestion(rankQ(2)).some((p) => /3 to 7/.test(p)));
  assert.ok(validateQuestion(rankQ(4, { options: [{ text: "a", correct: true }, { text: "b" }, { text: "c" }] })).some((p) => /correct order/.test(p)));
  assert.deepEqual(validateQuestion(rankQ(3, { roles: [], scope: "general" })), []);
  assert.ok(validateQuestion(rankQ(3, { roles: [] })).some((p) => /at least one role/.test(p)));
  assert.ok(validateQuestion({ ...rankQ(3), type: "long", lookFors: ["x"], options: undefined }).some((p) => /scenario section/.test(p)));
  assert.ok(validateQuestion(rankQ(3, { marks: 0.1 })).some((p) => /marks/.test(p)));
  assert.ok(validateQuestion(rankQ(3, { competency: "Juggling" })).some((p) => /unknown competency/.test(p)));
  assert.deepEqual(validateQuestion({ ...rankQ(3), prompt: 42 as unknown as string }), ["t-rank: question text is required"]);
});

test("seeded questions get a starting competency from their topic", () => {
  assert.equal(inferCompetency({ section: "quick", topic: "Water quality" }), "Safety & compliance");
  assert.equal(inferCompetency({ section: "calc", topic: "Cash & payments" }), "Numerical reasoning");
  assert.equal(inferCompetency({ section: "scenario", topic: "People management" }), "Leadership & people management");
  assert.equal(inferCompetency({ section: "scenario", topic: "Something new" }), undefined);
  assert.equal(inferCompetency({ section: "quick", topic: "Water quality", competency: "Communication" }), "Communication");
});
