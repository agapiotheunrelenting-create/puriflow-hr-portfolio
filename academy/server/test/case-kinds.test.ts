// The case games' four kinds of decision, without a database: the stage format, the toy fill model, the shuffled
// order lines, and the judge the server uses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { caseForPlayer, caseProblems, judgeCaseStep, orderSeed, orderShown, parseCaseStage, simulateFill, CaseFormatError } from "../../../shared/case-game.js";

const STAGE = `---
game: delivery-dash
stage: 1
title: A test stage
lessons: completing-a-delivery
learnt: One line.
sources:
  - OWN | A source
---

The brief.

\`\`\`quiz
q: Pick the right one
role: Driver
- [x] Right :: Because.
- [ ] Wrong :: Not so.
\`\`\`

\`\`\`number
q: How many bottles in 50 packs of 24?
answer: 1200
unit: bottles
critical: yes
why: 50 × 24 = 1,200.
- 74 :: That's 50 + 24.
\`\`\`

New evidence arrives.

\`\`\`order
q: Put these in order
why: Count first.
1. Count
2. Compare
3. Record
4. Post
\`\`\`

\`\`\`fill
q: Fill the bottle to 20 L, and the bucket to 3 L
vessel: Bottle | 20
vessel: Bucket | 5 | leak 1 | no marks
pours: 5, 2
target: 20, 3
spill: 0
why: Four pours of 5 L; then 2 L twice into the leaking bucket.
\`\`\`
`;

test("Case stages: all four kinds of decision parse, with their roles and evidence", () => {
  const st = parseCaseStage("t.md", STAGE);
  assert.deepEqual(
    st.steps.map((x) => x.kind),
    ["choice", "number", "order", "fill"],
  );
  assert.equal(st.steps[0]!.role, "Driver");
  assert.deepEqual([st.steps[1]!.critical, st.steps[1]!.number!.answer, st.steps[1]!.number!.unit], [true, 1200, "bottles"]);
  assert.equal(st.steps[2]!.before.length, 1, "the text between two decisions comes before the second");
  assert.deepEqual(st.steps[2]!.items, ["Count", "Compare", "Record", "Post"]);
  assert.deepEqual(st.steps[3]!.fill!.vessels[1], { label: "Bucket", capacity: 5, leak: 1, marks: false });
  assert.deepEqual(caseProblems(st), []);
});

test("Case stages: a decision that can't work is refused", () => {
  const bad = (body: string) => () => parseCaseStage("t.md", STAGE.split("The brief.")[0] + "The brief.\n\n" + body);
  assert.throws(bad("```number\nq: x\nwhy: y\n```\n"), CaseFormatError, "no answer");
  assert.throws(bad("```number\nq: x\nanswer: 4\nwhy: y\n- 4 :: same\n```\n"), CaseFormatError, "a wrong figure that is right");
  assert.throws(bad("```order\nq: x\nwhy: y\n1. a\n2. b\n```\n"), CaseFormatError, "too few lines");
  assert.throws(bad("```fill\nq: x\nwhy: y\nvessel: Jug | 10\npours: 4\ntarget: 5\n```\n"), CaseFormatError, "5 L can't be made from 4 L pours");
  assert.throws(bad("```quiz\nq: x\nrole: not a role!\n- [x] a :: b\n- [ ] c :: d\n```\n"), CaseFormatError, "a bad role");
  assert.throws(bad("```number\nq: x\nanswer: 4\n```\n"), CaseFormatError, "no why");
});

test("Fill: spills over the brim, leaks after each pour, empties to waste", () => {
  const f = parseCaseStage("t.md", STAGE).steps[3]!.fill!;
  const st = simulateFill(f, [
    [0, 5], [0, 5], [0, 5], [0, 5], [0, 5], // 25 into 20: 5 spilled
    [1, 2], [1, 2], // 2-1=1, 1+2-1=2
  ])!;
  assert.deepEqual([st.levels, st.spilled, st.leaked, st.poured], [[20, 2], 5, 2, 29]);
  assert.equal(simulateFill(f, [[0, 3]]), null, "only the tap's pour sizes");
  assert.equal(simulateFill(f, [[2, 5]]), null, "only real vessels");
  const emptied = simulateFill(f, [[0, 5], [0, 0]])!;
  assert.deepEqual([emptied.levels[0], emptied.spilled], [0, 5], "emptying is waste");
});

test("Order: the phone's shuffle is fixed for one play, never already right, and different between plays", () => {
  const a = orderShown(5, orderSeed(42, 2));
  assert.deepEqual(a, orderShown(5, orderSeed(42, 2)));
  assert.ok(!a.every((x, i) => x === i));
  assert.deepEqual([...a].sort(), [0, 1, 2, 3, 4]);
  const plays = new Set(Array.from({ length: 20 }, (_, k) => orderShown(5, orderSeed(k + 1, 0)).join("")));
  assert.ok(plays.size > 5);
  // the phone never sees the right order in the stage it's sent, or any answer
  const p = caseForPlayer(parseCaseStage("t.md", STAGE), 42);
  assert.ok(!JSON.stringify(p).includes('"answer"') && !JSON.stringify(p).includes('"why"') && !JSON.stringify(p).includes('"correct"'));
  assert.equal(p.steps[1]!.unit, "bottles");
});

test("Judge: choice, number (with the known wrong figure's reason), order (positions), fill (levels and spills)", () => {
  const st = parseCaseStage("t.md", STAGE);
  const [choice, num, ord, fill] = st.steps;
  assert.equal(judgeCaseStep(choice!, [0], 1, 0)!.correct, true);
  assert.equal(judgeCaseStep(choice!, [1], 1, 0)!.correct, false);
  assert.equal(judgeCaseStep(choice!, [7], 1, 0), null);

  assert.equal(judgeCaseStep(num!, [1200], 1, 1)!.correct, true);
  const w = judgeCaseStep(num!, [74], 1, 1)!;
  assert.deepEqual([w.correct, w.chosen[0]!.why], [false, "That's 50 + 24."]);
  assert.equal(judgeCaseStep(num!, [1199], 1, 1)!.correct, false);

  const shown = orderShown(4, orderSeed(9, 2));
  const right = [0, 1, 2, 3].map((pos) => shown.indexOf(pos));
  const o = judgeCaseStep(ord!, right, 9, 2)!;
  assert.deepEqual([o.correct, o.placed], [true, [true, true, true, true]]);
  assert.deepEqual(o.answer, right, "the revealed order is in the phone's indexes");
  const swapped = [right[1]!, right[0]!, right[2]!, right[3]!];
  assert.deepEqual(judgeCaseStep(ord!, swapped, 9, 2)!.placed, [false, false, true, true]);
  assert.equal(judgeCaseStep(ord!, [0, 0, 1, 2], 9, 2), null, "each line once");

  const good = [0, 5, 0, 5, 0, 5, 0, 5, 1, 2, 1, 2, 1, 2];
  const g = judgeCaseStep(fill!, good, 1, 3)!;
  assert.deepEqual([g.correct, g.levels], [true, [20, 3]]);
  const spilt = judgeCaseStep(fill!, [0, 5, 0, 5, 0, 5, 0, 5, 0, 5, 1, 2, 1, 2, 1, 2], 1, 3)!;
  assert.deepEqual([spilt.correct, spilt.chosen[0]!.why], [false, "Water went over the top."]);
  assert.equal(judgeCaseStep(fill!, [0, 5, 1], 1, 3), null, "moves come in pairs");
});

test("Inspect: a quiz can show a 3D system; options name its parts; the phone gets the model and scene, never the answer", () => {
  const head = STAGE.split("The brief.")[0] + "The brief.\n\n";
  const st = parseCaseStage(
    "t.md",
    head +
      "```quiz\nq: Tap the part that's leaking\nmodel: under-sink-ro-5\nleak: cto\n- [x] {cto} CTO carbon block :: Right.\n- [ ] {pp} PP sediment filter :: Dry.\n```\n",
  );
  const step = st.steps[0]!;
  assert.equal(step.kind, "choice");
  assert.equal(step.model, "under-sink-ro-5");
  assert.deepEqual(step.scene, { leak: "cto", dirty: null });
  const p = caseForPlayer(st, 1).steps[0]!;
  assert.equal(p.model, "under-sink-ro-5");
  assert.deepEqual(p.scene, { leak: "cto", dirty: null });
  assert.ok(!JSON.stringify(p).includes("Right."), "no reasons reach the phone");
  assert.equal(judgeCaseStep(step, [0], 1, 0)!.correct, true, "a tapped part is judged as the option it stands for");
  assert.equal(judgeCaseStep(step, [1], 1, 0)!.correct, false);

  const bad = (body: string) => () => parseCaseStage("t.md", head + body);
  assert.throws(bad("```quiz\nq: x\nmodel: a-boat\n- [x] {cto} A :: a\n- [ ] {pp} B :: b\n```\n"), CaseFormatError, "an unknown model");
  assert.throws(bad("```quiz\nq: x\nmodel: under-sink-ro-5\n- [x] {kettle} A :: a\n- [ ] {pp} B :: b\n```\n"), CaseFormatError, "a part the model doesn't have");
  assert.throws(bad("```quiz\nq: x\nmodel: under-sink-ro-5\n- [x] CTO :: a\n- [ ] {pp} B :: b\n```\n"), CaseFormatError, "an option that names no part");
  assert.throws(bad("```quiz\nq: x\nmodel: under-sink-ro-5\nleak: kettle\n- [x] {cto} A :: a\n- [ ] {pp} B :: b\n```\n"), CaseFormatError, "a leak at no part");
  assert.throws(bad("```quiz\nq: x\nleak: cto\n- [x] A :: a\n- [ ] B :: b\n```\n"), CaseFormatError, "a scene without a model");
  assert.throws(bad("```number\nq: x\nmodel: under-sink-ro-5\nanswer: 1\nwhy: w\n```\n"), CaseFormatError, "a model on a figure");
});
