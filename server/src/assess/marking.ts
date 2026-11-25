import {
  bandFor,
  passBands,
  type AttemptResult,
  type AutoMark,
  type Blueprint,
  type CompetencyResult,
  type Decision,
  type FormulaPart,
  type ManualMark,
  type NumericPart,
  type Paper,
  type PaperItem,
  type Response,
  type SectionResult,
} from "../../../shared/assess.js";
import { buildCheckSheet, evalExpr, evaluate, readAnswer, sameValue } from "../../../shared/sheet.js";
import type { RecommendationId } from "../../../shared/stages.js";

const hasCellRef = (f: string) => /\$?[A-Z]{1,2}\$?\d+/.test(f.toUpperCase());

export function expectedNumeric(item: PaperItem) {
  const parts = (item.body?.parts ?? []) as NumericPart[];
  return parts.map((p) => {
    const r = evalExpr(p.expr, item.params ?? {});
    return r.ok ? r.value : null;
  });
}

/** True when `order` holds each of 0..n-1 exactly once. */
export function isFullOrder(order: unknown, n: number): order is number[] {
  if (!Array.isArray(order) || order.length !== n) return false;
  const seen = new Set<number>();
  for (const v of order) {
    if (!Number.isInteger(v) || v < 0 || v >= n || seen.has(v)) return false;
    seen.add(v);
  }
  return true;
}

/** Share of item pairs the candidate put in the right relative order (1 = perfect, 0 = fully reversed).
 *  order[k] = the original index (= correct position) of the item placed k-th. */
export function rankAgreement(order: number[]) {
  const pairs = (order.length * (order.length - 1)) / 2;
  if (!pairs) return { agreement: 1, pairs: 0, right: 0 };
  let right = 0;
  for (let a = 0; a < order.length; a++) for (let b = a + 1; b < order.length; b++) if (order[a] < order[b]) right++;
  return { agreement: right / pairs, pairs, right };
}

/** Full marks only for the exact order; nothing at or below a coin-flip (half the pairs); straight line in between,
 *  rounded to half marks. Rounding never turns an imperfect order into full marks. */
export function rankMarks(agreement: number, max: number) {
  if (agreement >= 1) return max;
  if (agreement <= 0.5) return 0;
  const raw = (max * (agreement - 0.5)) / 0.5;
  return Math.max(0, Math.min(max - 0.5, Math.round(raw * 2) / 2));
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

function markRank(item: PaperItem, response: Response, max: number): AutoMark {
  const opts = item.body?.options ?? [];
  const order = "order" in response ? response.order : null;
  if (!isFullOrder(order, opts.length)) return { marks: 0, max, correct: false, agreement: 0, note: "No complete order given" };
  const { agreement, pairs, right } = rankAgreement(order);
  const marks = rankMarks(agreement, max);
  return {
    marks,
    max,
    correct: agreement === 1,
    agreement: Math.round(agreement * 1000) / 1000,
    note: `${right} of ${pairs} pairs in the right order (${Math.round(agreement * 100)}%)`,
    parts: order.map((orig, pos) => ({
      ok: orig === pos,
      expected: opts[pos]?.text,
      got: opts[orig]?.text,
      note: orig === pos ? undefined : `Placed ${ordinal(pos + 1)}; belongs ${ordinal(orig + 1)}`,
    })),
  };
}

export function autoMark(item: PaperItem, response: Response | null | undefined): AutoMark | null {
  const body = item.body!;
  const max = item.marks;
  if (body.type === "short" || body.type === "long") return null;
  if (!response) return { marks: 0, max, correct: false, parts: undefined };

  if (body.type === "rank") return markRank(item, response, max);

  if (body.type === "mcq") {
    const choice = "choice" in response ? response.choice : -1;
    const opt = body.options?.[choice];
    return { marks: opt?.correct ? max : 0, max, correct: !!opt?.correct, knockout: !!opt?.knockout };
  }

  if (body.type === "multi") {
    const chosen = new Set("choices" in response ? response.choices : []);
    const opts = body.options ?? [];
    const totalCorrect = opts.filter((o) => o.correct).length || 1;
    let good = 0;
    let bad = 0;
    opts.forEach((o, i) => {
      if (!chosen.has(i)) return;
      if (o.correct) good++;
      else bad++;
    });
    const frac = Math.max(0, (good - bad) / totalCorrect);
    const knockout = opts.some((o, i) => o.knockout && chosen.has(i));
    return { marks: Math.round(frac * max * 100) / 100, max, correct: frac === 1, knockout };
  }

  const values = "values" in response ? response.values : [];

  if (body.type === "numeric") {
    const parts = (body.parts ?? []) as NumericPart[];
    const expected = expectedNumeric(item);
    const results = parts.map((p, i) => {
      const exp = expected[i];
      const raw = (values[i] ?? "").trim();
      if (!raw) return { ok: false, expected: exp };
      if (p.kind === "choice") return { ok: sameValue(raw, exp), expected: exp, got: raw };
      // a number, or the working with or without its result ("219*24=5256" counts as 5256, "219*24" is worked out)
      const { value: got, working } = readAnswer(raw);
      if (got === null) return { ok: false, expected: exp, got: raw, note: working ? "The sum can't be worked out" : "Not a number" };
      const tol = p.tolerance ?? 0.01;
      const pctUnit = p.unit === "%";
      // allow a little rounding slack: 0.5% of the expected value, at least the tolerance
      const slack = Math.max(tol, typeof exp === "number" ? Math.abs(exp) * 0.005 : 0);
      return { ok: sameValue(got, exp, { tolerance: slack, percent: pctUnit }), expected: exp, got };
    });
    const per = max / Math.max(1, parts.length);
    const earned = results.filter((r) => r.ok).length * per;
    return { marks: Math.round(earned * 100) / 100, max, correct: results.every((r) => r.ok), parts: results };
  }

  if (body.type === "formula") {
    const parts = (body.parts ?? []) as FormulaPart[];
    const main = item.sheet!;
    const checks = [buildCheckSheet(body.sheet!, main, item.seed + 1), buildCheckSheet(body.sheet!, main, item.seed + 2)];
    const results = parts.map((p, i) => {
      const f = (values[i] ?? "").trim();
      const exp = evaluate(p.reference, main);
      if (!f) return { ok: false, expected: exp.ok ? exp.value : null };
      if (!hasCellRef(f)) return { ok: false, expected: exp.ok ? exp.value : null, got: f, note: "Typed a value, not a formula" };
      const got = evaluate(f, main);
      if (!got.ok) return { ok: false, expected: exp.ok ? exp.value : null, got: f, note: got.error };
      const opts = { tolerance: 0.01, percent: !!p.percent };
      let ok = exp.ok && sameValue(got.value, exp.value, opts);
      if (ok) {
        for (const c of checks) {
          const e2 = evaluate(p.reference, c);
          const g2 = evaluate(f, c);
          if (!(e2.ok && g2.ok && sameValue(g2.value, e2.value, opts))) {
            ok = false;
            break;
          }
        }
        if (!ok) return { ok, expected: exp.ok ? exp.value : null, got: f, note: "Right number on this data, but the formula doesn't work in general" };
      }
      return { ok, expected: exp.ok ? exp.value : null, got: f };
    });
    const per = max / Math.max(1, parts.length);
    const earned = results.filter((r) => r.ok).length * per;
    return { marks: Math.round(earned * 100) / 100, max, correct: results.every((r) => r.ok), parts: results };
  }
  return null;
}

export type EventSummaryRow = { kind: string; severity: string; detail: Record<string, unknown> | null };

const RANK: Record<RecommendationId, number> = { strong: 0, recommended: 1, consider: 2, review: 3, not_recommended: 4 };

/** The legacy single-word outcome, kept in step with the recommendation for screens that still read it. */
export const DECISION_FOR: Record<RecommendationId | "pending", Decision> = {
  pending: "Marking in progress",
  strong: "Strong",
  recommended: "Recommended",
  consider: "Consider",
  review: "Needs further review",
  not_recommended: "Not suitable",
};

/**
 * The suggested label for HR. "pending" while any written answer still needs a mark. A knock-out never declines anyone:
 * it caps the label at "Needs further review" so a person looks at it. Never moves a candidate by itself.
 */
export function recommend(overall: number | null, scenarioPct: number | null, pass: Blueprint["pass"] | undefined, pending: number, knockouts: number): RecommendationId | "pending" {
  if (pending > 0) return "pending";
  if (overall === null) return "review";
  let r = bandFor(overall, scenarioPct, passBands(pass));
  if (knockouts > 0 && RANK[r] < RANK.review) r = "review";
  return r;
}

/** Share `total` out in whole numbers in proportion to `parts` (largest remainder), each at least `min`; the shares add up to `total`. */
export function shareOut(parts: number[], total: number, min = 0): number[] {
  const sum = parts.reduce((n, p) => n + Math.max(0, p), 0);
  if (!parts.length || sum <= 0) return parts.map(() => 0);
  const floor = Math.max(0, Math.min(min, Math.floor(total / parts.length)));
  const exact = parts.map((p) => (Math.max(0, p) / sum) * (total - floor * parts.length));
  const out = exact.map((x) => floor + Math.floor(x));
  const order = exact.map((x, i) => ({ i, r: x - Math.floor(x) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (let left = total - out.reduce((n, x) => n + x, 0), k = 0; left > 0 && k < order.length; left--, k++) out[order[k].i]++;
  return out;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const pctOf = (earned: number, max: number) => (max > 0 ? Math.round((earned / max) * 1000) / 10 : null);

export function computeResult(
  paper: Paper,
  blueprint: Blueprint,
  answers: Map<number, { response: Response | null; pasted_chars: number }>,
  marking: Record<string, { auto?: AutoMark | null; manual?: ManualMark }>,
  events: EventSummaryRow[],
): AttemptResult {
  const sections: SectionResult[] = blueprint.sections.map((s) => ({
    section: s.section,
    title: s.title,
    earned: 0,
    max: 0,
    pct: null,
    weight: s.weight,
    pending: 0,
  }));
  const knockouts: AttemptResult["knockouts"] = [];
  const comps = new Map<string, CompetencyResult & { pending: number; provisional: number }>();
  let pendingManual = 0;
  let provisional = 0;
  let answered = 0;
  let pastedChars = 0;

  paper.items.forEach((item, idx) => {
    const sec = sections.find((s) => s.section === item.section);
    const a = answers.get(idx);
    if (a?.response) answered++;
    pastedChars += a?.pasted_chars ?? 0;
    const m = marking[idx] ?? {};
    if (!sec) return;
    const name = item.competency?.trim() || item.body?.competency?.trim() || "Unassigned";
    let comp = comps.get(name);
    if (!comp) comps.set(name, (comp = { competency: name, earned: 0, max: 0, pct: null, questions: 0, pending: 0, provisional: 0 }));
    comp.questions++;
    sec.max += item.marks;

    // null = waiting for a person (or the AI's first mark)
    let earned: number | null = 0;
    if (item.type === "short" || item.type === "long") {
      const blank = !a?.response || !("text" in a.response) || !a.response.text.trim();
      const manual = m.manual;
      if (!manual) {
        // blank written answers score 0 without needing a marker
        if (!blank) earned = null;
      } else {
        earned = Math.min(item.marks, Math.max(0, Number(manual.marks) || 0));
        if (manual.source === "ai" && !blank) {
          provisional++;
          comp.provisional++;
        }
        if (manual.knockout)
          knockouts.push({
            qidx: idx,
            key: item.key,
            reason: (manual.source === "ai" ? "AI first mark flags a knock-out: " : "") + (item.body?.knockoutRule ?? "Marked as knock-out"),
            source: manual.source === "ai" ? "ai" : "staff",
          });
      }
    } else {
      const am = m.auto;
      earned = am ? am.marks : 0;
      if (am?.knockout) knockouts.push({ qidx: idx, key: item.key, reason: "Chose a knock-out option", source: "answer" });
    }

    if (earned === null) {
      sec.pending++;
      pendingManual++;
      comp.pending++;
    } else {
      sec.earned += earned;
      comp.earned += earned;
      comp.max += item.marks;
    }
  });

  let weighted = 0;
  let weightSum = 0;
  for (const s of sections) {
    s.earned = round2(s.earned);
    if (s.max > 0) {
      s.pct = pctOf(s.earned, s.max);
      weighted += s.pct! * s.weight;
      weightSum += s.weight;
    }
  }
  const overall = weightSum ? Math.round((weighted / weightSum) * 10) / 10 : null;
  // the share of the score each section really carries on this paper (a section with no questions carries none)
  const effective = shareOut(sections.map((s) => (s.max > 0 ? s.weight : 0)), 100);
  sections.forEach((s, i) => (s.weight = effective[i]));
  const scen = sections.find((s) => s.section === "scenario" && s.max > 0);
  let recommendation = recommend(overall, scen ? scen.pct : null, blueprint.pass, pendingManual, knockouts.length);
  // most questions left unanswered: a person looks at it, however well the few answers scored
  if (recommendation !== "pending" && answered * 2 < paper.items.length && RANK[recommendation] < RANK.review) recommendation = "review";
  const decision = DECISION_FOR[recommendation];

  const competencies = Array.from(comps.values())
    .map((c) => ({ ...c, earned: round2(c.earned), max: round2(c.max), pct: pctOf(c.earned, c.max) }))
    .sort((x, y) => (x.competency === "Unassigned" ? 1 : y.competency === "Unassigned" ? -1 : x.competency.localeCompare(y.competency)));

  const byKind: Record<string, number> = {};
  let major = 0;
  let minor = 0;
  let offlineSeconds = 0;
  for (const e of events) {
    if (e.severity === "info") {
      if (e.kind === "online" && typeof e.detail?.offlineSeconds === "number") offlineSeconds += e.detail.offlineSeconds as number;
      continue;
    }
    byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
    if (e.severity === "major") major++;
    else minor++;
  }

  return {
    sections,
    overall,
    knockouts,
    pendingManual,
    provisional,
    decision,
    recommendation,
    competencies,
    integrity: { major, minor, byKind, pastedChars, offlineSeconds },
    answered,
    total: paper.items.length,
    markingVersion: MARKING_VERSION,
  };
}

/**
 * Raised when automatic marking changes in a way that alters scores, so results marked before are marked again
 * once (upgrade.ts). 2 (21 Oct 2026): working typed in a calculation box counts ("219*24=5256"), and spreadsheet
 * answers ignore capitals, as Excel does.
 */
export const MARKING_VERSION = 2;
