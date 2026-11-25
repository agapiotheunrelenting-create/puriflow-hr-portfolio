// Employee knowledge checks (master spec §18): what a paper holds, how it is marked, and what the result says.

export type KnowledgeItem = {
  questionId: number;
  key: string;
  type: "mcq" | "multi" | "rank" | "numeric" | "formula" | "short" | "long";
  topic: string;
  competency: string | null;
  prompt: string;
  options: { text: string; correct: boolean }[];
  modelAnswer: string | null;
  lookFors: string[];
  marks: number;
  /** where the question comes from (approved HR material now; a Puriflow Academy module later) */
  sourceType: "manual" | "hr_content" | "academy" | null;
  sourceRef: string | null;
};

export type KnowledgeResult = { awarded: number | null; note: string };

/** What the Academy sends HR for knowledge checks (spec 17 Oct 2026 §28): each published lesson's marked questions,
 *  the tracks that take the lesson, and the lessons one learner has completed. */
export type AcademyKnowledgeLesson = {
  lessonId: string;
  version: number;
  title: string;
  /** how lessons cite it, e.g. "LOG 102·2" */
  label: string;
  moduleCode: string | null;
  moduleTitle: string | null;
  milestone: number;
  /** track ids, or ["all"] */
  tracks: string[];
  questions: { prompt: string; critical: boolean; ref: string | null; options: { text: string; correct: boolean; why: string }[] }[];
};
export type AcademyKnowledge = { lessons: AcademyKnowledgeLesson[]; completed: string[] };

export const KNOWLEDGE_STATUS: Record<string, { label: string; tone: "warn" | "info" | "good" | "bad" }> = {
  draft: { label: "Draft", tone: "warn" },
  issued: { label: "Issued", tone: "info" },
  marked: { label: "Marked", tone: "good" },
  void: { label: "Void", tone: "bad" },
};

/** Default size of a paper, and the cycle (about every two months). */
export const KNOWLEDGE_DEFAULT_COUNT = 15;
export const KNOWLEDGE_CYCLE_MONTHS = 2;

export type Breakdown = { group: string; awarded: number; max: number; pct: number }[];

/** Marks per group (competency or topic), weakest first: the gaps to train, then the strengths. */
export function breakdown(items: KnowledgeItem[], results: KnowledgeResult[], by: "competency" | "topic"): Breakdown {
  const m = new Map<string, { awarded: number; max: number }>();
  items.forEach((it, i) => {
    const g = (by === "competency" ? it.competency : it.topic) || "Other";
    const cur = m.get(g) ?? { awarded: 0, max: 0 };
    cur.max += it.marks;
    cur.awarded += Math.min(it.marks, Math.max(0, results[i]?.awarded ?? 0));
    m.set(g, cur);
  });
  return [...m.entries()]
    .map(([group, v]) => ({ group, ...v, pct: v.max ? Math.round((v.awarded / v.max) * 100) : 0 }))
    .sort((a, b) => a.pct - b.pct || a.group.localeCompare(b.group));
}

/** Below this a group is a knowledge gap (refresher training); at or above STRONG it is a strength. */
export const GAP_BELOW = 60;
export const STRONG_FROM = 80;

/**
 * Choose the questions for a paper: spread across competencies (round robin), questions the employee answered in
 * their recent checks last, at most `count`. `order` is any stable shuffle of the pool (the caller supplies it).
 */
export function pickQuestions<T extends { id: number; competency: string | null }>(pool: T[], count: number, recentlyUsed: Set<number>): T[] {
  const fresh = pool.filter((q) => !recentlyUsed.has(q.id));
  const stale = pool.filter((q) => recentlyUsed.has(q.id));
  const out: T[] = [];
  for (const group of [fresh, stale]) {
    const byComp = new Map<string, T[]>();
    for (const q of group) {
      const k = q.competency ?? "";
      byComp.set(k, [...(byComp.get(k) ?? []), q]);
    }
    const queues = [...byComp.values()];
    while (out.length < count && queues.some((x) => x.length)) for (const qq of queues) if (qq.length && out.length < count) out.push(qq.shift()!);
  }
  return out;
}

/**
 * Choose from pools in order of preference (spec 17 Oct 2026 §28: what the employee was taught in the Academy, then
 * HR's own questions, then the rest of their track). Questions they answered in their recent checks come only after
 * every fresh one, from any pool; within a pool the spread across competencies is kept.
 */
export function pickTiered<T extends { id: number; competency: string | null }>(pools: T[][], count: number, recentlyUsed: Set<number>): T[] {
  const out: T[] = [];
  const taken = new Set<number>();
  for (const stale of [false, true])
    for (const pool of pools) {
      if (out.length >= count) return out;
      const part = pool.filter((x) => recentlyUsed.has(x.id) === stale && !taken.has(x.id));
      for (const x of pickQuestions(part, count - out.length, new Set())) {
        taken.add(x.id);
        out.push(x);
      }
    }
  return out;
}

/** The answer line printed in the marking memo for a question. */
export function memoAnswer(it: KnowledgeItem): string {
  if (it.type === "mcq" || it.type === "multi")
    return (
      it.options
        .map((o, i) => (o.correct ? `${"ABCDEFGH"[i]}. ${o.text}` : null))
        .filter(Boolean)
        .join("; ") || "—"
    );
  if (it.type === "rank") return it.options.map((o, i) => `${i + 1}. ${o.text}`).join("  ");
  return it.modelAnswer || "Mark against the points below.";
}
