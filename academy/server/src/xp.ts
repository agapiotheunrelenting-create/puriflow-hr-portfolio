// Water XP (package 03 §5, learning design §4): for fun and engagement only. It never counts toward competence or a
// formal result, and no reward is given from it automatically (rewards need management approval, D-008).
// The arcade stages' amounts are the owner's (18 Oct 2026); the rest are the package's example values.
import type pg from "pg";
import type { Tier } from "../../../shared/pipe-master.js";
import { q } from "./db.js";

export const XP = {
  lesson: 20,
  /** a Proving Ground task signed off by a manager: real work, so worth more than reading */
  proving: 100,
  daily: 10,
  /** every 7th Daily 3 day in a row */
  streak7: 30,
  arcade: { easy: 25, medium: 50, hard: 75, expert: 100, themba: 200 } satisfies Record<Tier, number>,
} as const;

/** South Africa's date, so a day's Daily 3 doesn't roll over at 02:00. */
export const TODAY = "(now() at time zone 'Africa/Johannesburg')::date";

type Db = Pick<pg.PoolClient, "query">;

/** Award XP once for this key; returns the amount newly awarded (0 if it was awarded before). */
export async function award(c: Db, learnerId: number, kind: "lesson" | "daily" | "streak" | "arcade", ref: string, amount: number, idemKey: string) {
  const r = await c.query("insert into xp_events (learner_id, kind, ref, amount, idem_key) values ($1, $2, $3, $4, $5) on conflict (idem_key) do nothing", [
    learnerId,
    kind,
    ref,
    amount,
    idemKey,
  ]);
  return r.rowCount ? amount : 0;
}

export const lessonXpKey = (learnerId: number, lessonId: string) => `lesson:${learnerId}:${lessonId}`;

export async function xpTotal(learnerId: number) {
  return Number((await q<{ t: number }>("select coalesce(sum(amount), 0) as t from xp_events where learner_id = $1", [learnerId])).rows[0]!.t);
}

/** Lessons passed before XP existed earn theirs too (once; safe to run on every start). */
export async function backfillLessonXp() {
  await q(
    `insert into xp_events (learner_id, kind, ref, amount, idem_key, at)
     select learner_id, 'lesson', lesson_id, $1, 'lesson:' || learner_id || ':' || lesson_id, coalesce(completed_at, now())
       from lesson_progress where state = 'completed'
     on conflict (idem_key) do nothing`,
    [XP.lesson],
  );
}
