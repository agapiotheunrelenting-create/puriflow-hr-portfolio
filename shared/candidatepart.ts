// The candidate's own questions in the interview's scorecard (the owner, 22 Nov 2026: the AI's questions from the CV
// reading and summary "are quite very strong, good questions and they hit the point. Actually far better than the
// scorecard … I want them to be simultaneously integrated there … in a way that doesn't cause confusion or asking the
// same question twice"). A part "From the CV" opens the interview: up to three of them, starred, scored like every
// other question. A pack question that asks the same thing is taken out (never a knock-out, an always-asked one or a
// calculation); the other parts are scaled so the total stays out of 100 and the decision rules keep their meaning.
// Everything it changes is kept on the part, so rebuilding it (a newer CV reading) puts the pack back exactly first.
import type { CandidatePartMeta, InterviewPart, InterviewQuestion, InterviewTemplate } from "./interview.js";

export type CandidateQuestion = { question: string; why?: string; points?: string[]; source: "summary" | "cv" };

export const CANDIDATE_PART_MAX = 3;
/** points per question in the part, up to its share of the 100 */
const POINTS_EACH = 7;
const PART_TITLE = "From the CV";

const STOP = new Set(
  "the and for you your with that this what when how did does about tell have has had was were are from into they them their there then than which while would could should will can our out who why where give gave make made some any all one two more most just also very been being only other such each like over under after before again".split(" "),
);
// how a question is asked, not what it's about ("Walk me through exactly … step by step", "the last time")
const FILLER = new Set(
  "walk through exactly step steps describe example examples time times last talk explain detail details happened situation think know want say said done doing please much long take took way thing things something really well".split(" "),
);
/** "didn't" and "did not" alike; "cash-up" one word; balance, balanced and balancing alike */
const stem = (w: string) => (w.length > 5 ? w.replace(/(ing|ed|es|e|(?<!s)s)$/, "") : w.length > 4 ? w.replace(/(e|(?<!s)s)$/, "") : w);
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[’']/g, "'")
      .replace(/n't\b/g, " not")
      .replace(/\bcannot\b/g, "can not")
      .replace(/([a-z])-([a-z])/g, "$1$2")
      .replace(/[^a-z0-9 ]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2 && w !== "not" && !STOP.has(w) && !FILLER.has(w))
      .map(stem),
  );

/**
 * Whether two questions ask the same thing, by what they're about: three words in common and most of the shorter one's,
 * or two that are nearly all of it ("a cash-up that didn't balance"). Strict on purpose: a pack question taken out
 * wrongly is lost; one near-repeat costs a minute.
 */
export function sameTopic(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  const shared = [...x].filter((w) => y.has(w)).length;
  const most = shared / Math.max(1, Math.min(x.size, y.size));
  return (shared >= 3 && most >= 0.45) || (shared >= 2 && most >= 0.66);
}

/** A pack question that may give way to the candidate's: not a knock-out, not always asked, not a calculation. */
const mayGiveWay = (q: InterviewQuestion) => !q.knockout && !q.always && !q.answerKey?.rows?.length;

/** "Tell me about a cash-up that…": the question's first words (why it's asked is the note under it). */
function titleOf(c: CandidateQuestion): string {
  const base = c.question.replace(/[.?!].*$/, "");
  const w = base.split(/\s+/).slice(0, 6).join(" ");
  return w.length < base.length ? `${w}…` : w;
}

/** Points that add up to `total` in proportion to `weights` (largest remainder). */
function share(weights: number[], total: number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const exact = weights.map((w) => (w / sum) * total);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i]! += 1;
    left--;
  }
  return out;
}

/** The scorecard as the pack drew it: the candidate's part taken out, with everything it changed put back. */
export function withoutCandidatePart(body: InterviewTemplate): InterviewTemplate {
  const cp = body.parts.find((p) => p.candidate);
  if (!cp) return body;
  const meta = cp.candidate!;
  const parts = body.parts
    .filter((p) => p !== cp)
    .map((p) => {
      const questions = [...p.questions];
      for (const r of meta.replaced.filter((x) => x.part === p.code).sort((a, b) => a.index - b.index)) questions.splice(Math.min(r.index, questions.length), 0, r.question);
      return { ...p, questions, points: meta.basePoints[p.code] ?? p.points };
    });
  return {
    ...body,
    parts,
    consistencyChecks: [...(body.consistencyChecks ?? []), ...meta.checks],
    totalMinutes: parts.reduce((n, p) => n + (p.minutes || 0), 0),
  };
}

/** The scorecard with the candidate's questions as its first part (the earlier one rebuilt). Unchanged when there are none. */
export function withCandidatePart(body: InterviewTemplate, given: CandidateQuestion[], max = CANDIDATE_PART_MAX): InterviewTemplate {
  let base = withoutCandidatePart(body);
  // one that lost what it changed (saved without it): replaced, never a second
  const stray = base.parts.find((p) => p.title === PART_TITLE && !p.candidate);
  if (stray) base = { ...base, parts: base.parts.filter((p) => p !== stray) };
  // each once: the summary's first, then the CV reading's; none that ask what a knock-out or always-asked question does
  const fixed = base.parts.flatMap((p) => p.questions.filter((q) => !mayGiveWay(q)).map((q) => `${q.title} ${q.ask}`));
  const chosen: CandidateQuestion[] = [];
  for (const c of [...given.filter((x) => x.source === "summary"), ...given.filter((x) => x.source !== "summary")]) {
    const text = c.question.replace(/\s+/g, " ").trim();
    if (text.length < 8 || chosen.length >= max) continue;
    if (chosen.some((x) => sameTopic(x.question, text)) || fixed.some((f) => sameTopic(f, text))) continue;
    chosen.push({ ...c, question: text });
  }
  if (!chosen.length) return base;

  // the pack's questions that ask the same thing give way (a part always keeps one)
  const replaced: CandidatePartMeta["replaced"] = [];
  const parts = base.parts.map((p) => {
    const keep: InterviewQuestion[] = [];
    p.questions.forEach((q, index) => {
      const same = mayGiveWay(q) && chosen.some((c) => sameTopic(`${q.title} ${q.ask}`, c.question));
      if (same && p.questions.length - replaced.filter((r) => r.part === p.code).length > 1) replaced.push({ part: p.code, index, question: q });
      else keep.push(q);
    });
    return { ...p, questions: keep };
  });
  const gone = new Set(replaced.map((r) => r.question.code));
  const names = (s: string) => Array.from(s.matchAll(/\b[A-Z]\d{1,2}\b/g)).map((m) => m[0]);
  const checks = (base.consistencyChecks ?? []).filter((c) => [...names(c.claim), ...names(c.checkIn)].some((n) => gone.has(n)));
  const consistencyChecks = (base.consistencyChecks ?? []).filter((c) => !checks.includes(c));

  // room for the part: the others scaled so the whole stays out of 100
  const weight = Math.min(20, POINTS_EACH * chosen.length);
  // the whole as it was (a part replaced as a stray counted back in)
  const total = parts.reduce((n, p) => n + (p.points || 0), 0) + (stray?.points || 0);
  const scaled = share(
    parts.map((p) => p.points || 0),
    Math.max(0, Math.round(total) - weight),
  );
  const basePoints = Object.fromEntries(parts.map((p) => [p.code, p.points]));
  const used = new Set(parts.map((p) => p.code));
  const code = ["C", "Q", "X", "Y", "Z", "W", "V"].find((c) => !used.has(c)) ?? "CV";
  const part: InterviewPart = {
    code,
    title: PART_TITLE,
    tests: "What this candidate's CV and the AI summary raise: their own experience, gaps and claims",
    minutes: 3 * chosen.length,
    points: weight,
    intro: "Ask these first: they come from this candidate's own CV.",
    questions: chosen.map((c, i) => ({
      code: `${code}${i + 1}`,
      title: titleOf(c),
      star: true,
      ...(c.why?.trim() ? { interviewerNote: `Why ask: ${c.why.trim()}` } : {}),
      ask: c.question,
      probes: ["Give me a specific example.", "What did you do yourself?", "What happened in the end?"],
      lookFors: (c.points ?? []).filter(Boolean).slice(0, 5).map((text) => ({ text })),
      redFlags: [],
    })),
    candidate: { basePoints, replaced, checks },
  };
  const out = [part, ...parts.map((p, i) => ({ ...p, points: scaled[i]! }))];
  return { ...base, parts: out, consistencyChecks, totalMinutes: out.reduce((n, p) => n + (p.minutes || 0), 0) };
}

/** The candidate's questions already in the scorecard (so they're not offered to ask again). */
export const inScorecard = (body: InterviewTemplate | null | undefined) => (body?.parts ?? []).filter((p) => p.candidate).flatMap((p) => p.questions.map((q) => q.ask));
