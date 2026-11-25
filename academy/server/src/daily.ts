// Daily 3 (learning design §3): three questions a day from lessons the learner has passed, chosen by a five-box
// schedule. A right answer moves the question up a box and further away (2, 4, 8, 16 days); a wrong one puts it back
// in box 1 for tomorrow. The questions are the lessons' own marked questions, so nothing here is new content.
import crypto from "node:crypto";
import type pg from "pg";
import { markQuiz, type QuizItem } from "../../../shared/lesson-format.js";
import { one, q, tx } from "./db.js";
import { award, TODAY, XP } from "./xp.js";

export const DAYS_IN_BOX = [0, 1, 2, 4, 8, 16] as const;
export const qkey = (lessonId: string, question: string) => crypto.createHash("sha256").update(`${lessonId}\n${question}`).digest("hex").slice(0, 16);

type PoolLesson = { lesson_id: string; title: string; quiz: QuizItem[]; completed_at: string };
type Item = { lesson: string; qkey: string };
type Answer = { n: number; correct: boolean; chosen: number[] };

/** The marked questions of every published lesson this learner has passed, oldest pass first. */
async function poolFor(learnerId: number, track: string) {
  return (
    await q<PoolLesson>(
      `select v.lesson_id, v.title, v.body->'quiz' as quiz, p.completed_at
         from lesson_progress p
         join lesson_versions v on v.lesson_id = p.lesson_id and v.state = 'published'
        where p.learner_id = $1 and p.state = 'completed' and (v.tracks @> array['all'] or v.tracks @> array[$2::text])
        order by p.completed_at, v.lesson_id`,
      [learnerId, track],
    )
  ).rows.filter((l) => Array.isArray(l.quiz) && l.quiz.length);
}

/** Pick today's three: questions that are due first (lowest box first), then ones never seen (spread across lessons,
 *  oldest lesson first), then the soonest due. */
export function pickThree(pool: PoolLesson[], cards: { lesson_id: string; qkey: string; box: number; due: string }[], today: string): Item[] {
  const exists = new Set(pool.flatMap((l) => l.quiz.map((x) => `${l.lesson_id}:${qkey(l.lesson_id, x.q)}`)));
  const live = cards.filter((c) => exists.has(`${c.lesson_id}:${c.qkey}`));
  const known = new Set(live.map((c) => `${c.lesson_id}:${c.qkey}`));
  const due = live.filter((c) => c.due <= today).sort((a, b) => a.box - b.box || a.due.localeCompare(b.due));
  const fresh: Item[] = [];
  const queues = pool.map((l) => l.quiz.map((x) => ({ lesson: l.lesson_id, qkey: qkey(l.lesson_id, x.q) })).filter((i) => !known.has(`${i.lesson}:${i.qkey}`)));
  for (let round = 0; queues.some((qq) => qq.length > round); round++) for (const qq of queues) if (qq[round]) fresh.push(qq[round]!);
  const later = live.filter((c) => c.due > today).sort((a, b) => a.due.localeCompare(b.due));
  const out: Item[] = [];
  for (const i of [...due.map((c) => ({ lesson: c.lesson_id, qkey: c.qkey })), ...fresh, ...later.map((c) => ({ lesson: c.lesson_id, qkey: c.qkey }))]) {
    if (out.length === 3) break;
    if (!out.some((o) => o.lesson === i.lesson && o.qkey === i.qkey)) out.push(i);
  }
  return out;
}

async function today() {
  return (await one<{ d: string }>(`select ${TODAY}::text as d`))!.d;
}

/** Days in a row with a finished Daily 3, counting today if it's done, else up to yesterday. */
export async function streak(learnerId: number, c: Pick<pg.PoolClient, "query"> = { query: q } as never) {
  const days = (await c.query<{ d: string; t: boolean }>(
    `select day::text as d, day = ${TODAY} as t from daily_sets where learner_id = $1 and completed_at is not null order by day desc limit 400`,
    [learnerId],
  )).rows;
  if (!days.length) return 0;
  const step = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const t = await today();
  let expect = days[0]!.d === t ? t : step(t, -1);
  let n = 0;
  for (const r of days) {
    if (r.d !== expect) break;
    n++;
    expect = step(expect, -1);
  }
  return n;
}

export type DailyView = {
  state: "locked" | "ready" | "done";
  streak: number;
  items: {
    n: number;
    lesson: { id: string; title: string };
    q: string;
    multi: boolean;
    options: string[];
    result: { correct: boolean; chosen: { text: string; why: string }[]; answer: number[] } | null;
  }[];
};

/** Today's set for this learner, made the first time it's asked for. */
export async function dailyView(learnerId: number, track: string): Promise<DailyView> {
  const pool = await poolFor(learnerId, track);
  const s = await streak(learnerId);
  if (!pool.length) return { state: "locked", streak: s, items: [] };
  const t = await today();
  let set = await one<{ items: Item[]; answers: Answer[]; completed_at: string | null }>("select items, answers, completed_at from daily_sets where learner_id = $1 and day = $2", [learnerId, t]);
  if (!set) {
    const cards = (await q<{ lesson_id: string; qkey: string; box: number; due: string }>("select lesson_id, qkey, box, due::text as due from review_cards where learner_id = $1", [learnerId])).rows;
    const items = pickThree(pool, cards, t);
    await q("insert into daily_sets (learner_id, day, items) values ($1, $2, $3) on conflict do nothing", [learnerId, t, JSON.stringify(items)]);
    set = (await one("select items, answers, completed_at from daily_sets where learner_id = $1 and day = $2", [learnerId, t]))!;
  }
  const items = set.items.flatMap((it, n) => {
    const l = pool.find((x) => x.lesson_id === it.lesson);
    const qi = l?.quiz.find((x) => qkey(it.lesson, x.q) === it.qkey);
    if (!l || !qi) return []; // the lesson changed since this morning: the question is left out
    const a = set!.answers.find((x) => x.n === n);
    const want = qi.options.map((o, k) => (o.correct ? k : -1)).filter((k) => k >= 0);
    return [
      {
        n,
        lesson: { id: l.lesson_id, title: l.title },
        q: qi.q,
        multi: qi.multi,
        options: qi.options.map((o) => o.text),
        result: a ? { correct: a.correct, chosen: a.chosen.map((k) => ({ text: qi.options[k]!.text, why: qi.options[k]!.why })), answer: want } : null,
      },
    ];
  });
  return { state: set.completed_at || items.every((i) => i.result) ? "done" : "ready", streak: s, items };
}

/** Mark one of today's questions (once), move its card, and finish the day when all are answered. */
export async function answerDaily(learnerId: number, track: string, n: number, chosen: number[]) {
  const pool = await poolFor(learnerId, track);
  return tx(async (c) => {
    const t = (await c.query<{ d: string }>(`select ${TODAY}::text as d`)).rows[0]!.d;
    const set = (await c.query<{ items: Item[]; answers: Answer[]; completed_at: string | null }>("select items, answers, completed_at from daily_sets where learner_id = $1 and day = $2 for update", [learnerId, t])).rows[0];
    const it = set?.items[n];
    if (!set || !it) return null;
    const l = pool.find((x) => x.lesson_id === it.lesson);
    const qi = l?.quiz.find((x) => qkey(it.lesson, x.q) === it.qkey);
    if (!qi) return null;
    const marked = markQuiz([qi], [chosen]).results[0]!;
    const want = qi.options.map((o, k) => (o.correct ? k : -1)).filter((k) => k >= 0);
    const before = set.answers.find((x) => x.n === n);
    let answers = set.answers;
    if (!before) {
      const picked = [...new Set(chosen.filter((k) => Number.isInteger(k) && k >= 0 && k < qi.options.length))].sort();
      answers = [...set.answers, { n, correct: marked.correct, chosen: picked }];
      await c.query("update daily_sets set answers = $3 where learner_id = $1 and day = $2", [learnerId, t, JSON.stringify(answers)]);
      const card = (await c.query<{ box: number }>("select box from review_cards where learner_id = $1 and lesson_id = $2 and qkey = $3", [learnerId, it.lesson, it.qkey])).rows[0];
      const box = marked.correct ? Math.min((card?.box ?? 1) + 1, 5) : 1;
      await c.query(
        `insert into review_cards (learner_id, lesson_id, qkey, box, due, seen, right_count, last_at)
         values ($1, $2, $3, $4, $5::date + $6::int, 1, $7, now())
         on conflict (learner_id, lesson_id, qkey) do update
           set box = excluded.box, due = excluded.due, seen = review_cards.seen + 1,
               right_count = review_cards.right_count + excluded.right_count, last_at = now()`,
        [learnerId, it.lesson, it.qkey, box, t, DAYS_IN_BOX[box], marked.correct ? 1 : 0],
      );
    }
    // the day is done once every question still in its lesson is answered
    const open = set.items.filter((x, k) => !answers.some((a) => a.n === k) && pool.some((p) => p.lesson_id === x.lesson && p.quiz.some((qq) => qkey(x.lesson, qq.q) === x.qkey)));
    let xp = 0;
    let finished = !!set.completed_at;
    if (!open.length && !set.completed_at) {
      await c.query("update daily_sets set completed_at = now() where learner_id = $1 and day = $2", [learnerId, t]);
      finished = true;
      xp += await award(c, learnerId, "daily", t, XP.daily, `daily:${learnerId}:${t}`);
      const s = await streak(learnerId, c);
      if (s > 0 && s % 7 === 0) xp += await award(c, learnerId, "streak", t, XP.streak7, `streak:${learnerId}:${t}`);
    }
    const mine = before ?? answers.find((a) => a.n === n)!;
    return {
      correct: mine.correct,
      chosen: mine.chosen.map((k) => ({ text: qi.options[k]!.text, why: qi.options[k]!.why })),
      answer: want,
      done: finished,
      xp,
      streak: finished ? await streak(learnerId, c) : null,
    };
  });
}
