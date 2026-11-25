// Pipe Master: the port rules, the water, and all twelve stages. Each stage must start broken, clear with a known
// solution, and fail the common mistakes with the right reason (Pipe Master spec §9). No database needed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMove, judge, ports, replay, runFlow, startBoard, type Board, type FailCode, type Kind, type Move, type Piece } from "../../../shared/pipe-master.js";
import { PIPE_STAGES, pipeStage } from "../../../shared/pipe-master-stages.js";
import { cell, lift, place, SOLUTIONS, swap, toggle, turn } from "./pipe-solutions.js";
import { loadLessons } from "../src/content.js";

const s = (n: number) => pipeStage(n)!;

function play(n: number, moves: Move[]) {
  const p = replay(s(n), moves);
  assert.ok(p, `stage ${n}: a move was refused`);
  return judge(s(n), p);
}
const codes = (n: number, moves: Move[]) => new Set(play(n, moves).fails.map((f) => f.code));
function failsWith(n: number, moves: Move[], code: FailCode) {
  const got = codes(n, moves);
  assert.ok(got.has(code), `stage ${n}: expected ${code}, got ${[...got].join(", ") || "a clear"}`);
}

test("ports turn with the piece", () => {
  assert.deepEqual(ports({ kind: "elbow", rot: 0 }), [0, 1]);
  assert.deepEqual(ports({ kind: "elbow", rot: 1 }), [1, 2]);
  assert.deepEqual(ports({ kind: "tee", rot: 2 }), [3, 0, 1]);
  assert.deepEqual(ports({ kind: "membrane", rot: 1 }), [0, 2, 3]); // feed N, product S, reject W
  assert.deepEqual(ports({ kind: "rock", rot: 1 }), []);
});

test("water: leaks, valves, branches and loops", () => {
  const b = (row: (Piece | null)[], cols = row.length, rows = 1): Board => ({ cols, rows, cells: row });
  const src: Piece = { kind: "source", rot: 0 };
  const pipe: Piece = { kind: "straight", rot: 1 };
  // straight through to a bucket
  assert.equal(runFlow(b([src, pipe, { kind: "bucket", rot: 0, id: "b" }]), { b: { any: true } }).ok, true);
  // an open end leaks
  assert.ok(runFlow(b([src, pipe, null]), {}).fails.some((f) => f.code === "OPEN_END_LEAK"));
  // a closed valve stops the water and says so
  const shut = runFlow(b([src, { kind: "valve", rot: 1, open: false }, { kind: "bucket", rot: 0, id: "b" }]), { b: { any: true } });
  assert.deepEqual(shut.fails.map((f) => f.code).sort(), ["NOT_REACHED", "VALVE_CLOSED"]);
  // a loop of pipes ends (no endless water)
  const loop: Board = {
    cols: 3,
    rows: 2,
    cells: [src, { kind: "tee", rot: 0 }, { kind: "elbow", rot: 2 }, null, { kind: "elbow", rot: 0 }, { kind: "elbow", rot: 3 }],
  };
  const r = runFlow(loop, {});
  assert.ok(r.fails.every((f) => f.code === "OPEN_END_LEAK" || f.code === "BACKWARDS"));
  // a filter fitted backwards
  assert.ok(runFlow(b([src, { kind: "sediment", rot: 2 }, { kind: "bucket", rot: 0 }]), {}).fails.some((f) => f.code === "BACKWARDS"));
});

test("every stage is numbered, tiered and solvable, and starts broken", () => {
  assert.deepEqual(
    PIPE_STAGES.map((x) => x.n),
    Array.from({ length: 12 }, (_, i) => i + 1),
  );
  assert.deepEqual(
    PIPE_STAGES.map((x) => x.tier),
    ["easy", "easy", "easy", "medium", "medium", "medium", "hard", "hard", "hard", "expert", "expert", "themba"],
  );
  for (const st of PIPE_STAGES) {
    assert.equal(judge(st, startBoard(st)).ok, false, `stage ${st.n} is already solved at the start`);
    const r = play(st.n, SOLUTIONS[st.n]!);
    assert.equal(r.ok, true, `stage ${st.n}: ${r.fails.map((f) => `${f.code} @${f.cell}`).join(", ")}`);
    // every placed piece sits on the board, nothing overlaps
    const seen = new Set<number>();
    for (const p of st.pieces) {
      assert.ok(p.x >= 0 && p.y >= 0 && p.x < st.cols && p.y < st.rows, `stage ${st.n}: piece off the board`);
      const c = p.y * st.cols + p.x;
      assert.ok(!seen.has(c), `stage ${st.n}: two pieces on one square`);
      seen.add(c);
    }
    assert.equal(st.hints.length, 3);
  }
});

test("the rules a move must follow", () => {
  const st = s(1);
  const start = startBoard(st);
  // fixed pieces can't be turned; sinks and sources can't be placed; an empty tray places nothing
  assert.equal(applyMove(st, start, { t: "turn", cell: cell(1, 0, 1) }), null);
  assert.equal(applyMove(st, start, { t: "place", cell: cell(1, 0, 0), kind: "elbow" }), null);
  assert.equal(applyMove(s(2), startBoard(s(2)), { t: "place", cell: cell(2, 0, 0), kind: "tap" }), null);
  // nothing goes on a wall
  assert.equal(applyMove(s(2), startBoard(s(2)), { t: "place", cell: cell(2, 3, 1), kind: "elbow" }), null);
  // a tray runs out
  const two = replay(s(2), [...place(2, "straight", 0, 0)]);
  assert.ok(two);
  assert.equal(applyMove(s(2), two!, { t: "place", cell: cell(2, 1, 0), kind: "straight" }), null);
  // a fixed valve without toggle can't be toggled; one with it can
  assert.ok(applyMove(s(3), startBoard(s(3)), toggle(3, 2, 1)));
  // swapping needs a spare of the same kind
  assert.equal(applyMove(s(7), startBoard(s(7)), { t: "swap", cell: cell(7, 3, 1) }), null);
  // lifting a placed piece gives it back
  const lifted = replay(s(2), [...place(2, "elbow", 0, 0), lift(2, 0, 0)]);
  assert.equal(lifted!.tray.elbow, 2);
});

test("stage 1: untreated water at the tap fails", () => {
  failsWith(1, [...turn(1, 1, 1), ...turn(1, 2, 1, 3), ...turn(1, 2, 2, 3)], "MUST_STAY_DRY");
});

test("stage 3: the tap's valve left open fails; the bucket's left shut fails", () => {
  failsWith(3, [...turn(3, 1, 2), ...turn(3, 2, 2, 2), toggle(3, 3, 2)], "MUST_STAY_DRY");
  failsWith(3, [...turn(3, 1, 2), ...turn(3, 2, 2, 2), toggle(3, 2, 1)], "VALVE_CLOSED");
});

test("stage 4: the short way skips the sediment filter; a backwards filter is caught", () => {
  failsWith(4, [...place(4, "straight", 1, 2, 1), ...place(4, "straight", 2, 2, 1), ...place(4, "straight", 3, 2, 1)], "MISSING_STAGE");
  const noTurn = SOLUTIONS[4]!.filter((m) => !(m.t === "turn" && m.cell === cell(4, 2, 0)));
  failsWith(4, noTurn, "BACKWARDS");
});

test("stage 5: wrong order, and post-carbon used as a prefilter", () => {
  failsWith(5, [...place(5, "gac", 1, 0), ...place(5, "sediment", 2, 0), ...place(5, "carbon", 3, 1, 1), ...place(5, "straight", 2, 2, 1), ...place(5, "straight", 1, 2, 1)], "WRONG_ORDER");
  failsWith(5, [...place(5, "sediment", 1, 0), ...place(5, "gac", 2, 0), ...place(5, "post", 3, 1, 1), ...place(5, "straight", 2, 2, 1), ...place(5, "straight", 1, 2, 1)], "MISSING_STAGE");
  failsWith(5, [...place(5, "sediment", 1, 0), ...place(5, "gac", 2, 0), ...place(5, "carbon", 3, 1, 1), ...place(5, "post", 2, 2, 2), ...place(5, "straight", 1, 2, 1)], "EXTRA_STAGE");
});

test("stage 6: post-carbon before the membrane fails", () => {
  failsWith(6, [...place(6, "elbow", 4, 1, 2), ...place(6, "post", 4, 2, 1), ...place(6, "membrane", 4, 3, 1)], "WRONG_ORDER");
});

test("stage 7: a good pipe replaced, or a crack left, fails", () => {
  failsWith(7, [toggle(7, 1, 0), swap(7, 2, 0)], "CRACKED");
  failsWith(7, [toggle(7, 1, 0), swap(7, 3, 0), swap(7, 2, 0)], "GOOD_PART_REPLACED");
});

test("stage 8: a T-piece that mixes reject into the tap's line fails", () => {
  // the reject line joins the tap's line through a T-piece instead of reaching the drain
  failsWith(
    8,
    [...place(8, "elbow", 3, 1, 1), ...place(8, "straight", 3, 2), ...place(8, "elbow", 3, 3), ...place(8, "post", 4, 2, 1), ...place(8, "tee", 4, 3, 2)],
    "REJECT_TO_PRODUCT",
  );
});

test("stage 9: the gauges show the drop, and the wrong part replaced fails", () => {
  const start = judge(s(9), startBoard(s(9)));
  assert.equal(start.gauges.get(cell(9, 1, 0)), "Normal");
  assert.equal(start.gauges.get(cell(9, 3, 0)), "Low");
  assert.ok(start.fails.some((f) => f.code === "BLOCKED_FILTER"));
  failsWith(9, [swap(9, 6, 1)], "BLOCKED_FILTER");
  failsWith(9, [swap(9, 2, 0), swap(9, 6, 1)], "GOOD_PART_REPLACED");
  const fixed = judge(s(9), replay(s(9), SOLUTIONS[9]!)!);
  assert.equal(fixed.gauges.get(cell(9, 3, 0)), "Normal");
});

test("stage 10: without the tank, the line is wrong", () => {
  const noTank = [...SOLUTIONS[10]!.slice(0, 1), ...place(10, "straight", 5, 2), ...SOLUTIONS[10]!.slice(1).filter((m) => m.cell !== cell(10, 5, 2))];
  failsWith(10, noTank, "MISSING_STAGE");
});

test("stage 11: tap 3 left open fails", () => {
  failsWith(11, SOLUTIONS[11]!.filter((m) => !(m.t === "toggle" && m.cell === cell(11, 5, 5))), "MUST_STAY_DRY");
});

test("stage 12: the prefilters left swapped fail", () => {
  const swapped = SOLUTIONS[12]!.filter((m) => !(m.t === "lift" && (m.cell === cell(12, 2, 0) || m.cell === cell(12, 3, 0))) && !(m.t === "place" && (m.cell === cell(12, 2, 0) || m.cell === cell(12, 3, 0))));
  failsWith(12, swapped, "WRONG_ORDER");
});

test("every stage's lessons exist, and each knowledge check is one of its lesson's marked questions", () => {
  const { lessons } = loadLessons();
  const byId = new Map(lessons.map((l) => [l.doc.id, l.doc]));
  for (const st of PIPE_STAGES) {
    for (const id of st.lessons) assert.ok(byId.has(id), `stage ${st.n}: no lesson ${id}`);
    if (st.check) {
      assert.ok(st.lessons.includes(st.check.lesson), `stage ${st.n}: the check's lesson must also open the stage`);
      assert.ok(byId.get(st.check.lesson)!.quiz.some((q) => q.q === st.check!.q), `stage ${st.n}: "${st.check.q}" isn't in ${st.check.lesson}`);
    }
  }
  // stages 4 onwards teach from the RO lesson; 1–3 are only the controls
  for (const st of PIPE_STAGES) assert.equal(st.lessons.length > 0, st.n >= 4);
});
