// The interviewer link (the owner, 22 Nov 2026: "not all the candidates may be able to join the interviews … send the
// … profile for someone who's scheduled for an interview … a list of a few questions, especially the ones that I read
// off the CV … another link I can share … ask a few questions, perhaps maybe a scoreboard"). Shared by HR's screen,
// the interviewer's page and the server: the questions, the scale, and what a sent scoreboard must hold. With the full
// scorecard (22 Nov 2026: "let them see the full scorecard with look-fors too") they score it as the panel does.
import { computeInterview, type InterviewTemplate, type QuestionScore } from "./interview.js";
import { sameTopic } from "./candidatepart.js";

export type LinkQuestionSource = "summary" | "cv" | "list" | "scorecard" | "added";
/** inCard: asked in the scorecard already (its "From the CV" part), so not offered again beside it */
export type LinkQuestion = { id: string; text: string; why?: string; source: LinkQuestionSource; inCard?: boolean };

export const SOURCE_LABEL: Record<LinkQuestionSource, string> = { summary: "AI summary", cv: "From the CV", list: "Your list", scorecard: "Scorecard", added: "Added" };

/** One scale for every question (the scorecards' wording, without a pack's own detail). */
export const LINK_SCALE = [
  { score: 5, label: "Excellent", meaning: "Clear and specific, with a real example" },
  { score: 4, label: "Good", meaning: "A solid answer; needed a little prompting" },
  { score: 3, label: "Fair", meaning: "Partly answered, or general rather than specific" },
  { score: 2, label: "Weak", meaning: "Vague, or missed the point" },
  { score: 1, label: "Poor", meaning: "No real answer, or a concern" },
] as const;

export const RECOMMENDATIONS = ["Hire", "Second interview", "Decline"] as const;
export type Recommendation = (typeof RECOMMENDATIONS)[number];

export type LinkAnswer = { score: number | null; notes: string };
/** notAsked: the questions the interviewer didn't get to (no score expected). card: the full scorecard's scores, by code. */
export type LinkSheet = { answers: Record<string, LinkAnswer>; recommendation: Recommendation | ""; comments: string; notAsked?: string[]; card?: Record<string, QuestionScore> };
export const EMPTY_SHEET: LinkSheet = { answers: {}, recommendation: "", comments: "", notAsked: [], card: {} };

const idx = (v: unknown, n: number) => (Array.isArray(v) ? [...new Set(v.filter((x): x is number => Number.isInteger(x) && x >= 0 && x < n))].sort((a, b) => a - b) : []);

/** The scorecard's scores tidied to its own questions: 1–5, ticks and boxes that exist, a knock-out only where there is one. */
export function cleanCard(raw: unknown, card: InterviewTemplate | null | undefined): Record<string, QuestionScore> {
  const out: Record<string, QuestionScore> = {};
  if (!card || !raw || typeof raw !== "object") return out;
  for (const part of card.parts)
    for (const q of part.questions) {
      const s = (raw as Record<string, Partial<QuestionScore>>)[q.code];
      if (!s || typeof s !== "object") continue;
      const v: QuestionScore = {};
      if (typeof s.score === "number" && Number.isInteger(s.score) && s.score >= 1 && s.score <= 5) v.score = s.score;
      const ticks: Record<number, "U" | "P"> = {};
      for (const [k, t] of Object.entries(s.ticks ?? {})) if ((t === "U" || t === "P") && Number(k) >= 0 && Number(k) < q.lookFors.length) ticks[Number(k)] = t;
      if (Object.keys(ticks).length) v.ticks = ticks;
      const keyRows = idx(s.keyRows, q.answerKey?.rows?.length ?? 0);
      if (keyRows.length) v.keyRows = keyRows;
      const redFlags = idx(s.redFlags, q.redFlags.length);
      if (redFlags.length) v.redFlags = redFlags;
      if (s.knockout === true && q.knockout) v.knockout = true;
      if (typeof s.notes === "string" && s.notes.trim()) v.notes = s.notes.replace(/\u0000/g, "").slice(0, 2000);
      if (Object.keys(v).length) out[q.code] = v;
    }
  return out;
}

/** The full scorecard's result as the panel's would be: points out of 100 and the decision its rules give. */
export const cardResult = (sheet: LinkSheet, card: InterviewTemplate | null | undefined) => (card ? computeInterview(card, sheet.card ?? {}) : null);

/** The sheet tidied to the link's questions: scores 1–5 or none, notes and comments trimmed and capped. */
export function cleanSheet(raw: unknown, questions: LinkQuestion[], card?: InterviewTemplate | null): LinkSheet {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<LinkSheet>;
  const answers: Record<string, LinkAnswer> = {};
  for (const q of questions) {
    const a = (r.answers && typeof r.answers === "object" ? (r.answers as Record<string, Partial<LinkAnswer>>)[q.id] : undefined) ?? {};
    const score = typeof a.score === "number" && Number.isInteger(a.score) && a.score >= 1 && a.score <= 5 ? a.score : null;
    const notes = typeof a.notes === "string" ? a.notes.replace(/\u0000/g, "").slice(0, 2000) : "";
    if (score != null || notes.trim()) answers[q.id] = { score, notes };
  }
  const recommendation = (RECOMMENDATIONS as readonly string[]).includes(String(r.recommendation)) ? (r.recommendation as Recommendation) : "";
  const comments = typeof r.comments === "string" ? r.comments.replace(/\u0000/g, "").slice(0, 4000) : "";
  const ids = new Set(questions.map((q) => q.id));
  // a question not asked has no score
  const notAsked = Array.isArray(r.notAsked) ? [...new Set(r.notAsked.filter((x): x is string => typeof x === "string" && ids.has(x)))] : [];
  for (const id of notAsked) if (answers[id]) answers[id] = { ...answers[id]!, score: null };
  return { answers, recommendation, comments, notAsked, card: cleanCard(r.card, card) };
}

/** The score out of 100 (the scored questions only), how many were scored, and of how many. */
export function sheetTotal(sheet: LinkSheet, questions: LinkQuestion[]): { total: number | null; scored: number; of: number } {
  const scores = questions.map((q) => sheet.answers[q.id]?.score).filter((s): s is number => s != null);
  return { total: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / (scores.length * 5)) * 100) : null, scored: scores.length, of: questions.length };
}

/** What's still needed before it can be sent: a score for each question (or marked not asked) and a recommendation. */
export function sheetProblems(sheet: LinkSheet, questions: LinkQuestion[]): string[] {
  const out: string[] = [];
  const notAsked = new Set(sheet.notAsked ?? []);
  const unscored = questions.filter((q) => sheet.answers[q.id]?.score == null && !notAsked.has(q.id));
  const scoredCard = Object.values(sheet.card ?? {}).some((s) => s.score != null);
  if (unscored.length) out.push(`Score ${unscored.length === 1 ? "1 question" : `${unscored.length} questions`} (or mark ${unscored.length === 1 ? "it" : "them"} not asked)`);
  else if (!questions.some((q) => sheet.answers[q.id]?.score != null) && !scoredCard) out.push("Score at least one answer");
  if (!sheet.recommendation) out.push("Choose your recommendation");
  return out;
}

const same = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The questions offered for a link, each once: the AI summary's first, then the CV reading's, HR's list, the scorecard's
 * starred ones. One the scorecard already asks (its "From the CV" part) is marked, not offered again beside it.
 */
export function offeredQuestions(
  groups: { summary?: { text: string; why?: string }[]; cv: { text: string; why?: string }[]; list: { text: string }[]; scorecard: { text: string; why?: string }[] },
  inCard: string[] = [],
): LinkQuestion[] {
  const seen = new Set<string>();
  const out: LinkQuestion[] = [];
  const add = (source: LinkQuestionSource, xs: { text: string; why?: string }[]) => {
    for (const x of xs) {
      const text = x.text.replace(/\s+/g, " ").trim().slice(0, 600);
      if (!text || seen.has(same(text))) continue;
      seen.add(same(text));
      const card = source !== "scorecard" && inCard.some((c) => sameTopic(c, text));
      out.push({ id: `${source[0]}${out.length + 1}`, text, ...(x.why?.trim() ? { why: x.why.trim().slice(0, 400) } : {}), source, ...(card ? { inCard: true } : {}) });
    }
  };
  add("summary", groups.summary ?? []);
  add("cv", groups.cv);
  add("list", groups.list);
  add("scorecard", groups.scorecard);
  return out;
}

/**
 * Ticked to start with: the AI's and HR's own questions (the owner: "especially the ones that I read off the CV"),
 * except those the full scorecard asks when it goes with the link.
 */
export const tickedAtFirst = (q: LinkQuestion, withCard = false) => (q.source === "summary" || q.source === "cv" || q.source === "list") && !(withCard && q.inCard);

// ---------------------------------------------------------------- the brief

/** The candidate in quick points (22 Nov 2026: "not in paragraph but quick scannable points, perhaps summarized by AI"). */
export type BriefKind = "now" | "before" | "strength" | "check" | "fact";
export type Brief = { headline: string; points: { text: string; kind: BriefKind }[]; ai: boolean };

type CvLite = {
  totalYears?: number | string | null;
  employment?: { title?: string; employer?: string; from?: string; to?: string; current?: boolean }[];
  qualifications?: (string | { name?: string; institution?: string; year?: string })[];
  skills?: string[];
  strengths?: (string | { point?: string })[];
  concerns?: ({ point?: string } | string)[];
  gaps?: { from?: string; to?: string; months?: number }[];
};
const t = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const words = (s: string, n: number) => {
  const w = s.split(" ");
  return w.length > n ? `${w.slice(0, n).join(" ")}…` : s;
};

/** The brief from the CV reading alone (AI off, or while the AI's is being written): the same points, shorter. */
export function briefFromCv(cv: CvLite | null | undefined, details: { currentEmployer?: string | null; yearsExperience?: string | number | null } = {}): Brief {
  const jobs = (cv?.employment ?? []).filter((e) => t(e?.title) || t(e?.employer));
  const now = jobs[0];
  const years = cv?.totalYears ?? details.yearsExperience ?? null;
  const headline = [now ? [t(now.title), t(now.employer) || t(details.currentEmployer)].filter(Boolean).join(", ") : t(details.currentEmployer), years != null && years !== "" ? `${years} years' experience` : ""]
    .filter(Boolean)
    .join(" · ");
  const points: Brief["points"] = [];
  const span = (e: { from?: string; to?: string }) => [t(e.from), t(e.to)].filter(Boolean).join("–");
  if (now) points.push({ kind: "now", text: words(`${t(now.title) || "Working"}${t(now.employer) ? ` at ${t(now.employer)}` : ""}${span(now) ? ` (${span(now)})` : ""}`, 14) });
  for (const e of jobs.slice(1, 3)) points.push({ kind: "before", text: words(`${t(e.title) || "Role"}${t(e.employer) ? ` at ${t(e.employer)}` : ""}${span(e) ? ` (${span(e)})` : ""}`, 14) });
  const quals = (cv?.qualifications ?? []).map((q) => (typeof q === "string" ? t(q) : [t(q?.name), t(q?.institution)].filter(Boolean).join(", "))).filter(Boolean);
  if (quals.length) points.push({ kind: "fact", text: words(quals.slice(0, 2).join("; "), 14) });
  const skills = (cv?.skills ?? []).map(t).filter(Boolean);
  if (skills.length) points.push({ kind: "fact", text: words(`Skills: ${skills.slice(0, 5).join(", ")}`, 14) });
  for (const s of (cv?.strengths ?? []).slice(0, 2)) {
    const x = typeof s === "string" ? t(s) : t(s?.point);
    if (x) points.push({ kind: "strength", text: words(x, 14) });
  }
  for (const c of (cv?.concerns ?? []).slice(0, 2)) {
    const x = typeof c === "string" ? t(c) : t(c?.point);
    if (x) points.push({ kind: "check", text: words(x, 14) });
  }
  for (const g of (cv?.gaps ?? []).slice(0, 1)) if (t(g?.from)) points.push({ kind: "check", text: words(`Gap ${[t(g.from), t(g.to)].filter(Boolean).join("–")}${g.months ? ` (${g.months} months)` : ""}`, 14) });
  return { headline: headline || "From the CV", points: points.slice(0, 9), ai: false };
}
