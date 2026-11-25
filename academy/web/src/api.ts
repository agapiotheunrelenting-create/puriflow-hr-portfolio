import type { Block, Media, Option, QuizQuestion, QuizResult, Source } from "@shared/lesson-format";
import type { ThemeChoice } from "./session";
import type { CaseForPlayer } from "@shared/case-game";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "You're offline or the Academy can't be reached. Check your connection and try again.");
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error ?? (res.status >= 502 ? "The Academy is starting up. Try again in a moment." : `Something went wrong (${res.status})`);
    if (res.status === 401 && !url.startsWith("/api/auth")) window.dispatchEvent(new Event("pa:signed-out"));
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>("GET", url),
  post: <T>(url: string, body?: unknown) => request<T>("POST", url, body ?? {}),
  put: <T>(url: string, body?: unknown) => request<T>("PUT", url, body ?? {}),
};

export type Me = {
  academyNumber: string;
  displayName: string;
  firstName: string;
  username: string;
  branch: string | null;
  avatar: string;
  /** false until the learner picks one */
  avatarChosen: boolean;
  /** null: never chosen (this device's choice is kept and saved) */
  theme: ThemeChoice | null;
  onboarding: "done" | "skipped" | null;
  track: { id: string; title: string; short: string };
  confidentiality: { version: string; signedAt: string | null };
  /** their latest knowledge check, as HR marked it; null until the first */
  competence: { pct: number; at: string | null } | null;
};

/** "waiting": a Proving Ground task waiting for a manager's sign-off. */
export type LessonCard = { id: string; title: string; minutes: number; state: "new" | "started" | "waiting" | "completed"; score: number | null; module: string; n: number };
export type ModuleView = { id: string; code: string; title: string; blurb: string; lessons: LessonCard[] };
export type SectionView = { key: string; label: string; blurb: string; state: "coming" | "locked" | "open" | "done"; lessons: LessonCard[]; modules: ModuleView[] };
export type MilestoneView = { n: number; theme: string; focus: string; sections: SectionView[] };
export type TrackMap = { track: { id: string; title: string; short: string }; foundations: SectionView; milestones: MilestoneView[]; done: number; total: number };

export const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

// ---- Lessons ------------------------------------------------------------------------------------------------------

export type { Block, Option, QuizQuestion, QuizResult, Source };

export type Lesson = {
  id: string;
  version: number;
  title: string;
  summary: string;
  minutes: number;
  objectives: string[];
  sources: Source[];
  cover: Media | null;
  /** resource ids to read more (shared/academy-resources.ts) */
  read: string[];
  blocks: Block[];
  quiz: QuizQuestion[];
  module: { id: string; code: string; title: string } | null;
  sectionKey: string;
  where: string;
  milestoneTheme: string | null;
  n: number;
  of: number;
  prev: { id: string; title: string } | null;
  next: { id: string; title: string } | null;
  /** a Proving Ground task: where its sign-off stands (null for an ordinary lesson) */
  proving: ProvingView | null;
};
export type ProvingView =
  | { state: "none" }
  | { state: "requested"; at: string }
  | { state: "not_yet"; at: string; by: string; note: string; missed: string[] }
  | { state: "signed_off"; at: string; by: string };
export type LessonProgress = { state: "started" | "completed"; score: number | null; attempts: number; completed_at: string | null } | null;

/** "m2-compass" ↔ the place on the path. */
export function sectionFromKey(map: TrackMap, key: string): { section: SectionView; where: string; theme: string | null; focus: string | null } | null {
  if (key === "foundations") return { section: map.foundations, where: "Foundations", theme: null, focus: null };
  const m = /^m([1-4])-(.+)$/.exec(key);
  if (!m) return null;
  const ms = map.milestones[Number(m[1]) - 1];
  const section = ms?.sections.find((s) => s.key === m[2]);
  return ms && section ? { section, where: `Milestone ${ms.n} · ${section.label}`, theme: ms.theme, focus: ms.focus } : null;
}
export const keyOf = (milestone: number, sectionKey: string) => (milestone === 0 ? "foundations" : `m${milestone}-${sectionKey}`);


// ---- Water XP, Daily 3, the Arcade ------------------------------------------------------------------------------------

export type XpView = { total: number; recent: { amount: number; at: string; label: string }[] };
export type RewardsView = {
  total: number;
  level: string;
  next: { at: number; remaining: number; progress: number; titles: string[] };
  rewards: { id: string; title: string; every: number; capMonths: number }[];
  claims: { id: number; reward: string; title: string; n: number; earnedAt: string; state: "earned" | "approved" | "declined" | "given"; readyFrom: string | null; queued: boolean; givenAt: string | null }[];
};

export type DailyResult = { correct: boolean; chosen: { text: string; why: string }[]; answer: number[] };
export type DailyView = {
  state: "locked" | "ready" | "done";
  streak: number;
  items: { n: number; lesson: { id: string; title: string }; q: string; multi: boolean; options: string[]; result: DailyResult | null }[];
};
export type DailyAnswer = DailyResult & { done: boolean; xp: number; streak: number | null };

export type ArcadeStage = {
  n: number;
  title: string;
  tier: string;
  state: "open" | "cleared" | "locked";
  stars: number;
  xp: number;
  need: { stage: number } | { lesson: { id: string; title: string } | null; soon?: boolean } | null;
};
export type ArcadeGame = { id: string; no: number; title: string; line: string; engine: "pipe" | "case" | "ninja" | "quiz" | "soon"; stages: ArcadeStage[] };
export type ArcadeView = { games: ArcadeGame[] };

// the case games (RO Matchmaker and the others on the same engine)
export type CaseLoaded = {
  /** a play left part-way: the decision to carry on from, and which earlier first answers missed (null: not answered) */
  resume: { step: number; missed: (boolean | null)[] } | null;
  game: { id: string; title: string };
  stage: CaseForPlayer;
  tier: string;
  version: number;
  attempt: number;
  state: "open" | "cleared";
  stars: number;
  xp: number;
  of: number;
};
export type CaseAnswer = { correct: boolean; chosen: { text: string; why: string; right: boolean }[]; placed?: boolean[] | null; levels?: number[] | null; answer: number[] | null; why: string[] | null };
export type CaseFinish =
  | { ok: true; stars: number; best: number; xp: number; firstClear: boolean; learnt: string; next: number | null; nextLesson: { id: string; title: string } | null }
  | { ok: false; critical: string[]; learnt: string };

// Aqua Quiz Arena: a round of the lessons' own questions, drawn on the server
export type QuizLoaded = {
  round: number;
  stage: { n: number; title: string; tier: string };
  state: "open" | "cleared";
  stars: number;
  xp: number;
  questions: { lesson: string; q: string; multi: boolean; options: string[] }[];
};
export type QuizAnswer = { correct: boolean; chosen: { text: string; why: string; right: boolean }[]; answer: number[]; why: string[] };
export type QuizFinish =
  | { ok: true; right: number; of: number; stars: number; best: number; xp: number; firstClear: boolean; revise: { id: string; title: string }[]; next: number | null }
  | { ok: false; right: number; of: number; revise: { id: string; title: string }[] };
