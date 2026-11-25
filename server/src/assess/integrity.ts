// Checks after a test (the owner, 19 Oct 2026): three questions to ask again at the interview, and HR's decision on
// text that went into an answer without being typed.
import type { AutoMark, ManualMark, Paper } from "../../../shared/assess.js";
import { makeRng } from "../../../shared/rng.js";

/** Questions where an explanation shows who really answered: written answers and calculations first. */
const EXPLAIN = new Set(["long", "short", "numeric", "formula"]);

/**
 * Three questions the candidate got right, to ask about at the interview: someone who had help can't explain how they
 * got there. A written answer counts once it has three quarters of its marks. The same three every time (from the
 * test's own seed), so everyone who opens the result sees the same.
 */
export function interviewCheck(paper: Paper, marking: Record<string, { auto?: AutoMark | null; manual?: ManualMark }>, seed: number, n = 3): number[] {
  const right = paper.items
    .map((it, idx) => ({ it, idx }))
    .filter(({ it, idx }) => {
      const m = marking[idx];
      if (m?.manual) return it.marks > 0 && m.manual.marks >= 0.75 * it.marks;
      return !!m?.auto?.correct;
    });
  const rng = makeRng((Number(seed) ^ 0x5eed) >>> 0);
  const first = rng.shuffle(right.filter((r) => EXPLAIN.has(r.it.type)));
  const rest = rng.shuffle(right.filter((r) => !EXPLAIN.has(r.it.type)));
  return [...first, ...rest]
    .slice(0, n)
    .map((r) => r.idx)
    .sort((a, b) => a - b);
}
