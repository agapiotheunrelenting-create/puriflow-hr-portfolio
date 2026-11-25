// Sample assessments with real questions and answers, so the results screen can be tried out
// properly with sample data: a paper drawn from the role's bank, an answer for every question
// that fits the sample score, marks from the real marking code, and (for an AI-marked result)
// a sample AI report that quotes those answers with their Q numbers. Pure, so it can be tested.
import type { AiReport, AttemptResult, Blueprint, FormulaPart, ManualMark, NumericPart, Paper, PaperItem, Response } from "../../shared/assess.js";
import { evaluate } from "../../shared/sheet.js";
import { makeRng, type Rng } from "../../shared/rng.js";
import { autoMark, computeResult, expectedNumeric } from "./assess/marking.js";
import { drawFromPool, type PoolRow } from "./assess/paper.js";

export type SampleAnswer = { response: Response | null; pasted_chars: number; keystrokes: number; time_spent_ms: number };
export type SampleAttempt = {
  paper: Paper;
  answers: Map<number, SampleAnswer>;
  marking: Record<string, { auto?: ReturnType<typeof autoMark>; manual?: ManualMark }>;
  result: AttemptResult;
};

const STRONG = [
  "In my last job a delivery went to the wrong address and the customer was waiting. I phoned the customer straight away, told them honestly what had happened and gave a new time, then arranged the redelivery with the driver. I logged it and checked the next morning that it had arrived. Afterwards we added a check of the address before loading.",
  "First I would check the facts and the figures so I know exactly what went wrong and who is affected. I would deal with the urgent part first, tell my manager and the customer what we are doing and by when, and write it down. When it is fixed I would find out why it happened so it doesn't happen again.",
  "I would stop and make it safe before anything else. Then I would follow the written procedure, ask the supervisor where something is unclear rather than guess, and record what I did. If the problem could come back I would suggest a simple check to prevent it.",
  "I keep a list of what is due each day and work through the urgent items first. When two people need something at the same time I ask which one affects customers or money more and agree the order with my manager, and I tell the other person when they can expect it.",
];
const WEAK = [
  "I would sort it out as soon as possible and tell my manager.",
  "I would speak to the people involved and try to fix the problem.",
  "I would apologise to the customer and make sure it does not happen again.",
  "I would follow the company rules.",
];

const isWritten = (it: PaperItem) => it.type === "short" || it.type === "long";
const round2 = (n: number) => Math.round(n * 100) / 100;

/** The answer that earns full marks. */
export function correctResponse(item: PaperItem): Response | null {
  const body = item.body;
  if (!body) return null;
  const opts = body.options ?? [];
  switch (item.type) {
    case "mcq": {
      const i = opts.findIndex((o) => o.correct && !o.knockout);
      return i >= 0 ? { choice: i } : null;
    }
    case "multi":
      return { choices: opts.flatMap((o, i) => (o.correct ? [i] : [])) };
    case "rank":
      return { order: opts.map((_, i) => i) };
    case "numeric":
      return { values: expectedNumeric(item).map((v) => (v == null ? "" : typeof v === "number" ? String(round2(v)) : String(v))) };
    case "formula":
      return { values: ((body.parts ?? []) as FormulaPart[]).map((p) => p.reference) };
    default:
      return null;
  }
}

/** A believable mistake: never a knock-out option (sample candidates shouldn't trip the knock-out flag). */
export function wrongResponse(item: PaperItem, rng: Rng): Response | null {
  const body = item.body;
  if (!body) return null;
  const opts = body.options ?? [];
  switch (item.type) {
    case "mcq": {
      const wrong = opts.flatMap((o, i) => (!o.correct && !o.knockout ? [i] : []));
      return wrong.length ? { choice: rng.pick(wrong) } : null;
    }
    case "multi": {
      const right = opts.flatMap((o, i) => (o.correct ? [i] : []));
      const wrong = opts.flatMap((o, i) => (!o.correct && !o.knockout ? [i] : []));
      return { choices: [...right.slice(0, Math.max(1, right.length - 1)), ...(wrong.length ? [rng.pick(wrong)] : [])] };
    }
    case "rank": {
      const order = opts.map((_, i) => i);
      if (order.length > 1) {
        const k = rng.int(0, order.length - 2);
        [order[k], order[k + 1]] = [order[k + 1], order[k]];
      }
      return { order };
    }
    case "numeric": {
      const parts = (body.parts ?? []) as NumericPart[];
      return {
        values: expectedNumeric(item).map((v, i) => {
          const p = parts[i];
          if (p?.kind === "choice") return String(rng.pick((p.choices ?? []).filter((c) => String(c) !== String(v))) ?? "");
          return typeof v === "number" ? String(round2(v * (rng.next() < 0.5 ? 1.1 : 0.9) + 1)) : "";
        }),
      };
    }
    case "formula": {
      // a common slip: typing the answer instead of a formula
      const parts = (body.parts ?? []) as FormulaPart[];
      return {
        values: parts.map((p) => {
          const r = item.sheet ? evaluate(p.reference, item.sheet) : null;
          return r?.ok ? String(r.value) : "";
        }),
      };
    }
    default:
      return null;
  }
}

function attemptFrom(paper: Paper, blueprint: Blueprint, aim: number, rng: Rng, mark: { source: "ai" | "staff"; userId: number; at: string }): SampleAttempt {
  const p = Math.max(0.05, Math.min(0.98, aim / 100));
  const answers = new Map<number, SampleAnswer>();
  const marking: SampleAttempt["marking"] = {};
  paper.items.forEach((item, idx) => {
    const spent = rng.int(30, isWritten(item) ? 420 : 120) * 1000;
    if (isWritten(item)) {
      const good = rng.next() < p;
      const text = good ? rng.pick(STRONG) : rng.pick(WEAK);
      // the mark fits the answer: a specific answer earns most of the marks, a vague one few
      const frac = good ? 0.65 + rng.next() * 0.35 : 0.1 + rng.next() * 0.4;
      const marks = Math.round(item.marks * frac);
      answers.set(idx, { response: { text }, pasted_chars: 0, keystrokes: text.length + rng.int(5, 60), time_spent_ms: spent });
      const reasoning = good ? "Specific and practical, with a clear order of steps." : "Too general: no example or concrete steps.";
      marking[idx] = {
        manual: {
          marks,
          source: mark.source,
          by: mark.source === "staff" ? mark.userId : undefined,
          at: mark.at,
          ai: { marks, reasoning, concerns: good ? [] : ["No concrete example"], lookForsFound: [], knockout: false, at: mark.at },
        },
      };
      return;
    }
    const response = rng.next() < p ? correctResponse(item) : wrongResponse(item, rng);
    answers.set(idx, { response, pasted_chars: 0, keystrokes: 0, time_spent_ms: spent });
    marking[idx] = { auto: autoMark(item, response) };
  });
  const result = computeResult(paper, blueprint, answers, marking, []);
  return { paper, answers, marking, result };
}

/**
 * A complete sample attempt whose real score lands as close as possible to `target`
 * (a few seeds are tried, so the band and the sample's story match).
 */
export function sampleAttempt(
  pool: PoolRow[],
  role: { slug: string; blueprint: Blueprint },
  target: number,
  seed: number,
  mark: { source: "ai" | "staff"; userId: number; at: string },
): SampleAttempt | null {
  let best: SampleAttempt | null = null;
  let aim = target;
  for (let k = 0; k < 16; k++) {
    const paper = drawFromPool(pool, role.slug, role.blueprint, seed + k);
    if (!paper.items.length) return null;
    const a = attemptFrom(paper, role.blueprint, aim, makeRng(seed * 31 + k), mark);
    const got = a.result.overall ?? 0;
    if (!best || Math.abs(got - target) < Math.abs((best.result.overall ?? 0) - target)) best = a;
    if (Math.abs(got - target) <= 2) break;
    // weighting by section means the right-answer rate isn't the score: nudge it towards the target and try again
    aim = Math.max(5, Math.min(98, aim + (target - got) * 0.7));
  }
  return best;
}

/** A sample AI report that quotes the sample's own written answers (Q numbers as the real report shows them). */
export function sampleAiReport(s: SampleAttempt, at: string): AiReport {
  const written = s.paper.items.flatMap((it, idx) => (isWritten(it) ? [{ idx, n: idx + 1, it }] : []));
  const text = (idx: number) => {
    const r = s.answers.get(idx)?.response;
    return r && "text" in r ? r.text : "";
  };
  const quote = (idx: number) => {
    const t = text(idx);
    return `Q${idx + 1}: “${t.length > 140 ? t.slice(0, 137).trimEnd() + "…" : t}”`;
  };
  const share = (w: (typeof written)[number]) => (s.marking[w.idx]?.manual?.marks ?? 0) / Math.max(1, w.it.marks);
  const byMark = [...written].sort((a, b) => share(b) - share(a));
  // strengths quote the well-marked answers and weaknesses the poorly marked ones, never the other way round
  const best = byMark.filter((w) => share(w) >= 0.6).slice(0, 2);
  const worst = byMark.filter((w) => share(w) < 0.6).reverse().slice(0, 2);
  const rec = s.result.recommendation && s.result.recommendation !== "pending" ? s.result.recommendation : "review";
  return {
    generatedAt: at,
    model: "sample data",
    recommendation: rec,
    summary: "Sample report for trying out the review screen. Calculations were mostly right; the written answers were sensible, but some stayed general.",
    strengths: best.map((w) => ({ point: "Gives a practical, step-by-step answer", evidence: quote(w.idx) })),
    weaknesses: worst.map((w) => ({ point: "Stays general where an example was needed", evidence: quote(w.idx) })),
    concerns: [],
    interviewAreas: ["How they handle a customer complaint end to end"],
    followUpQuestions: ["Walk me through how you would chase an unpaid invoice."],
    competencyNotes: [],
    answers: written.map((w) => ({
      idx: w.idx,
      suggestedMarks: s.marking[w.idx]?.manual?.marks ?? 0,
      max: w.it.marks,
      reasoning: s.marking[w.idx]?.manual?.ai?.reasoning ?? "",
      concerns: s.marking[w.idx]?.manual?.ai?.concerns ?? [],
    })),
  };
}
