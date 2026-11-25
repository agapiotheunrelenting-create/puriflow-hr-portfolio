// Interview scorecards: template shape (see content/SCHEMA.md) and scoring.

export type LookFor = { text: string; mode?: "U" | "P" | "UP" };
export type InterviewQuestion = {
  code: string;
  title: string;
  star?: boolean;
  interviewerNote?: string;
  readAloud?: string;
  ask: string;
  probes?: string[];
  followUps?: string[];
  lookFors: LookFor[];
  redFlags: string[];
  knockout?: string;
  /** Asked in every interview from a pool, like a knock-out, but scored as normal (the false-detail store question). */
  always?: boolean;
  /** A pool knock-out that tests the same thing as this one of the pack's (5 Nov 2026): each candidate is asked one of the group. */
  variantOf?: string;
  answerKey?: { points?: number; rows: { problem: string; strongAnswer: string }[]; working?: string; scoring?: string };
  scoringNote?: string;
};
export type InterviewPart = {
  code: string;
  title: string;
  tests: string;
  minutes: number;
  points: number;
  intro?: string;
  questions: InterviewQuestion[];
  /** A pool bigger than one interview (26 Oct 2026): how many of each kind each candidate is asked. Every knock-out is asked, or one of its variants. */
  draw?: PartDraw;
  /** The candidate's own questions from the AI's CV reading and summary (22 Nov 2026): shared/candidatepart.ts */
  candidate?: CandidatePartMeta;
};
/** What putting the candidate's questions in changed, so it can be undone exactly. */
export type CandidatePartMeta = {
  /** each other part's points before they were scaled to make room */
  basePoints: Record<string, number>;
  /** the pack's questions taken out because one of the candidate's asks the same thing */
  replaced: { part: string; index: number; question: InterviewQuestion }[];
  /** consistency checks dropped because a question they name was taken out */
  checks: { claim: string; checkIn: string }[];
};
export type PartDraw = { star: number; other: number; calc: number };
export type InterviewTemplate = {
  role: string;
  title: string;
  totalMinutes?: number;
  howToRun: string[];
  scoringScale: { score: number; meaning: string }[];
  probingGuide: string[];
  consistencyChecks: { claim: string; checkIn: string }[];
  parts: InterviewPart[];
  shortOnTime?: string;
  knockoutRule: string;
  decisionRules: { min: number; decision: "Hire" | "Second interview" | "Decline"; note?: string }[];
  handouts?: { title: string; body: string }[];
  questionBank?: { category: string; questions: (string | { q: string; followUps?: string[]; note?: string })[] }[];
};

/** What an interviewer records for one question. */
export type QuestionScore = {
  score?: number; // 1–5
  ticks?: Record<number, "U" | "P">; // look-for index → raised unprompted / after probe
  keyRows?: number[]; // answer-key rows the candidate found
  redFlags?: number[];
  knockout?: boolean;
  notes?: string;
};

export type InterviewResult = {
  parts: { code: string; title: string; raw: number; max: number; answered: number; total: number; points: number | null; weight: number }[];
  total: number | null;
  complete: boolean;
  knockouts: { code: string; title: string; rule: string }[];
  decision: "Hire" | "Second interview" | "Decline" | "Incomplete";
  decisionNote?: string;
  consistency: { claim: string; checkIn: string; flag: boolean; detail: string }[];
};

/** Suggested 1–5 from ticks: U counts in full, P counts half (as the packs say). */
export function suggestScore(q: InterviewQuestion, s: QuestionScore | undefined): number | null {
  if (!s) return null;
  if (q.answerKey?.rows?.length) {
    const found = s.keyRows?.length ?? 0;
    if (!found) return null;
    const frac = found / q.answerKey.rows.length;
    return frac >= 0.85 ? 5 : frac >= 0.7 ? 4 : frac >= 0.55 ? 3 : frac >= 0.3 ? 2 : 1;
  }
  const n = q.lookFors.length;
  if (!n) return null;
  const ticks = Object.values(s.ticks ?? {});
  if (!ticks.length) return null;
  const pts = ticks.reduce((sum, t) => sum + (t === "U" ? 1 : 0.5), 0);
  const frac = pts / n;
  let score = frac >= 0.85 ? 5 : frac >= 0.65 ? 4 : frac >= 0.45 ? 3 : frac >= 0.25 ? 2 : 1;
  if ((s.redFlags?.length ?? 0) > 0) score = Math.min(score, 2);
  return score;
}

const CODE_RE = /\b([A-Z])(\d{1,2})\b|\bD\b/g;

export function computeInterview(t: InterviewTemplate, scores: Record<string, QuestionScore>): InterviewResult {
  const knockouts: InterviewResult["knockouts"] = [];
  const parts = t.parts.map((p) => {
    let raw = 0;
    let answered = 0;
    for (const qq of p.questions) {
      const s = scores[qq.code];
      if (s?.knockout) knockouts.push({ code: qq.code, title: qq.title, rule: qq.knockout ?? "Marked as knock-out" });
      if (s?.score && s.score >= 1 && s.score <= 5) {
        raw += s.score;
        answered++;
      }
    }
    const max = answered * 5;
    const points = answered ? Math.round((raw / max) * p.points * 10) / 10 : null;
    return { code: p.code, title: p.title, raw, max, answered, total: p.questions.length, points, weight: p.points };
  });
  const complete = parts.every((p) => p.answered > 0);
  const total = parts.some((p) => p.points !== null) ? Math.round(parts.reduce((s, p) => s + (p.points ?? 0), 0) * 10) / 10 : null;

  let decision: InterviewResult["decision"] = "Incomplete";
  let decisionNote: string | undefined;
  if (knockouts.length) {
    decision = "Decline";
    decisionNote = t.knockoutRule;
  } else if (complete && total !== null) {
    const rules = [...t.decisionRules].sort((a, b) => b.min - a.min);
    const rule = rules.find((r) => total >= r.min) ?? rules[rules.length - 1];
    decision = rule?.decision ?? "Incomplete";
    decisionNote = rule?.note;
  }

  // Consistency checks: a strong score on the claim but a weak one where it is tested again.
  const scoreOf = (code: string) => scores[code]?.score;
  const consistency = (t.consistencyChecks ?? []).map((c) => {
    const claimCodes = Array.from(c.claim.matchAll(CODE_RE)).map((m) => m[0]);
    const checkCodes = Array.from(c.checkIn.matchAll(CODE_RE)).map((m) => m[0]);
    const claimScores = claimCodes.map(scoreOf).filter((v): v is number => !!v);
    const checkScores = checkCodes.map(scoreOf).filter((v): v is number => !!v);
    const claimHigh = claimScores.length > 0 && Math.max(...claimScores) >= 4;
    const checkLow = checkScores.length > 0 && Math.min(...checkScores) <= 2;
    const flag = claimHigh && checkLow;
    const detail =
      claimScores.length && checkScores.length
        ? `${claimCodes.join(", ")}: ${claimScores.join("/")} → ${checkCodes.join(", ")}: ${checkScores.join("/")}`
        : "Not scored yet";
    return { claim: c.claim, checkIn: c.checkIn, flag, detail };
  });

  return { parts, total, complete, knockouts, decision, decisionNote, consistency };
}

/**
 * Two people wrote the interview notes at the same time: both are kept. `was` is the notes as this screen last had
 * them; what it added after them is appended to the notes as they are now.
 */
export function mergeNotes(current: string | null, mine: string, was: string | null): { notes: string; merged: boolean } {
  const now = current ?? "";
  const base = was ?? "";
  if (now === base || now === mine) return { notes: mine, merged: false };
  const added = (mine.startsWith(base) ? mine.slice(base.length) : mine).trim();
  return { notes: added ? `${now.trimEnd()}\n\n${added}` : now, merged: true };
}

/** What stops a scorecard from being saved: points that don't add up, missing questions or look-fors, repeated codes. */
export function scorecardProblems(t: Pick<InterviewTemplate, "title" | "parts">): string[] {
  const p: string[] = [];
  if (!t.title?.trim()) p.push("Give the scorecard a title.");
  if (!Array.isArray(t.parts) || !t.parts.length) return [...p, "Add at least one part."];
  const total = t.parts.reduce((n, x) => n + (Number(x.points) || 0), 0);
  if (total !== 100) p.push(`The parts' points add up to ${total}; they must add up to 100.`);
  const codes = new Set<string>();
  for (const part of t.parts) {
    const name = `Part ${part.code || "?"}`;
    if (!part.title?.trim()) p.push(`${name} needs a title.`);
    if (!(Number(part.points) >= 0)) p.push(`${name}: points must be a number.`);
    if (!part.questions?.length) p.push(`${name} has no questions.`);
    for (const q of part.questions ?? []) {
      const c = (q.code ?? "").trim();
      if (!c) p.push(`${name}: every question needs a code (e.g. ${part.code}1).`);
      else if (codes.has(c)) p.push(`Question code ${c} is used twice.`);
      codes.add(c);
      if (!q.ask?.trim()) p.push(`${c || name}: the question to ask is empty.`);
      if (!(q.lookFors?.some((l) => l.text?.trim()) || q.answerKey?.rows?.length)) p.push(`${c || name}: add at least one look-for.`);
    }
  }
  return p;
}

/** The knock-out rule, written from the questions marked as knock-outs. */
export function knockoutRuleFor(parts: InterviewPart[]): string {
  const codes = parts.flatMap((x) => x.questions.filter((q) => q.knockout?.trim()).map((q) => q.code));
  if (!codes.length) return "No knock-out questions on this scorecard.";
  const list = codes.length === 1 ? codes[0] : `${codes.slice(0, -1).join(", ")} and ${codes[codes.length - 1]}`;
  return `Knock-outs override the total. A clear fail on ${list} means Decline, whatever the total score.`;
}


// ---------------------------------------------------------------- question pools (the owner, 26 Oct 2026)
// "I want the interview questions to be different each time for candidates… not to always ask AI to regenerate new
// questions; they should cycle randomly." A role's pack holds more questions than one interview asks; each candidate
// is asked the same number of each kind per part as the original pack (so interviews keep their length and their
// scoring), drawn at random from those asked least lately. Every knock-out is asked, or one of its variants (5 Nov 2026); calculations rotate only
// with other calculations, each with its own worked answer.

/** More questions for a pack's parts, kept beside the pack (content/interviews/pools). */
export type QuestionPool = {
  version: number;
  /** The level the role is interviewed at, shown on the scorecard (e.g. "experienced"). */
  level?: string;
  /** Codes of the pack's own questions no longer asked (too basic for the role's level). */
  retire?: string[];
  parts: Record<string, InterviewQuestion[]>;
  /** A part asking more or fewer than the pack did (the owner, 26 Oct 2026: water knowledge down to 7, thinking it
   *  through up to 5), with its time and how it's run said again to match. */
  change?: Record<string, { draw?: Partial<PartDraw>; minutes?: number; intro?: string; title?: string; tests?: string }>;
  /** The pack's consistency checks, said again for the questions in the pool (a retired claim's check goes). */
  consistencyChecks?: InterviewTemplate["consistencyChecks"];
  /** Codes of the pack's own questions asked in every interview (they come out of the part's star or other count). */
  always?: string[];
  /** The pack's "short on time" note, said again when the pool changes how many ★ questions a part asks. */
  shortOnTime?: string;
};

export const isKnockout = (q: InterviewQuestion) => !!q.knockout?.trim();
export const isCalculation = (q: InterviewQuestion) => !isKnockout(q) && !!q.answerKey?.rows?.length;
type Kind = "knockout" | "always" | "calc" | "star" | "other";
const kindOf = (q: InterviewQuestion): Kind => (isKnockout(q) ? "knockout" : q.always ? "always" : isCalculation(q) ? "calc" : q.star ? "star" : "other");

/** A pack with its pool: each part asks as many of each kind as the pack did, from the bigger pool. */
export function mergePool<T extends InterviewTemplate & { version?: number; level?: string }>(pack: T, pool: QuestionPool): T {
  const retire = new Set(pool.retire ?? []);
  const known = new Set(pack.parts.map((p) => p.code));
  for (const code of [...Object.keys(pool.parts), ...Object.keys(pool.change ?? {})])
    if (!known.has(code)) throw new Error(`The pool changes part ${code}, which the pack doesn't have.`);
  const always = new Set(pool.always ?? []);
  const ownCodes = new Set(pack.parts.flatMap((p) => p.questions.map((q) => q.code)));
  for (const code of always)
    if (!ownCodes.has(code) || retire.has(code)) throw new Error(`The pool asks ${code} in every interview, but the pack doesn't have it.`);
  const parts = pack.parts.map((p) => {
    const own = p.questions.map((q) => (always.has(q.code) ? { ...q, always: true } : q));
    const count = (k: Kind) => own.filter((q) => kindOf(q) === k).length;
    const change = pool.change?.[p.code];
    const draw: PartDraw = { star: count("star"), other: count("other"), calc: count("calc"), ...change?.draw };
    const kept = own.filter((q) => !retire.has(q.code) || isKnockout(q));
    return {
      ...p,
      ...(change?.minutes ? { minutes: change.minutes } : {}),
      ...(change?.intro ? { intro: change.intro } : {}),
      ...(change?.title ? { title: change.title } : {}),
      ...(change?.tests ? { tests: change.tests } : {}),
      questions: [...kept, ...(pool.parts[p.code] ?? [])],
      draw,
    };
  });
  const codes = parts.flatMap((p) => p.questions.map((q) => q.code));
  const twice = codes.find((c, i) => codes.indexOf(c) !== i);
  if (twice) throw new Error(`Question code ${twice} is used twice in the pack and its pool.`);
  // a variant stands in for a knock-out of its own part: it must be a knock-out too, of a question that is no variant itself
  for (const p of parts)
    for (const v of p.questions.filter((q) => q.variantOf)) {
      const of = p.questions.find((q) => q.code === v.variantOf);
      if (!of || of.variantOf || !isKnockout(of) || !isKnockout(v))
        throw new Error(`${v.code} is a variant of ${v.variantOf}, which must be a knock-out in part ${p.code}, and ${v.code} a knock-out too.`);
    }
  const variants = parts.some((p) => p.questions.some((q) => q.variantOf));
  // a new version of the pack: interviews already scored keep the one they were scored on
  return {
    ...pack,
    parts,
    totalMinutes: parts.reduce((n, p) => n + (Number(p.minutes) || 0), 0),
    ...(pool.consistencyChecks ? { consistencyChecks: pool.consistencyChecks } : {}),
    ...(variants ? { knockoutRule: knockoutRuleFor(parts) } : {}),
    ...(pool.shortOnTime ? { shortOnTime: pool.shortOnTime } : {}),
    version: (Number(pack.version) || 1) * 100 + (Number(pool.version) || 1),
    ...(pool.level ? { level: pool.level } : {}),
  };
}

/**
 * One candidate's questions from a pack with pools: each knock-out (or one of its variants) and the questions marked always; for each other kind, the part's count drawn at
 * random from the questions asked least in recent interviews (`used`: "partCode:questionCode" → times asked lately).
 * A part without a draw is asked in full, as before.
 */
export function drawScorecard<T extends InterviewTemplate>(pack: T, used: Map<string, number> = new Map(), rnd: () => number = Math.random): T {
  const parts = pack.parts.map((p) => {
    if (!p.draw) return p;
    const pick = (pool: InterviewQuestion[], n: number) =>
      pool
        .map((q) => ({ q, used: used.get(`${p.code}:${q.code}`) ?? 0, r: rnd() }))
        .sort((a, b) => a.used - b.used || a.r - b.r)
        .slice(0, Math.max(0, n))
        .map((x) => x.q);
    const of = (k: Kind) => p.questions.filter((q) => kindOf(q) === k);
    // one of each knock-out's group (itself and its variants), the one asked least lately
    const groups = new Map<string, InterviewQuestion[]>();
    for (const q of of("knockout")) groups.set(q.variantOf ?? q.code, [...(groups.get(q.variantOf ?? q.code) ?? []), q]);
    const knockouts = [...groups.values()].flatMap((g) => pick(g, 1));
    const stars = pick(of("star"), p.draw.star);
    const others = pick(of("other"), p.draw.other);
    // too few of one kind: the other makes up the number, so the part keeps its length
    const short = p.draw.star - stars.length + (p.draw.other - others.length);
    const extra = short > 0 ? pick([...of("star"), ...of("other")].filter((q) => !stars.includes(q) && !others.includes(q)), short) : [];
    const chosen = new Set([...knockouts, ...of("always"), ...pick(of("calc"), p.draw.calc), ...stars, ...others, ...extra]);
    const { draw: _draw, ...rest } = p;
    return { ...rest, questions: p.questions.filter((q) => chosen.has(q)) };
  });
  return { ...pack, parts };
}
