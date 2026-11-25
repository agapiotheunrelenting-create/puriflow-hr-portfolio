// Water XP rewards: claims are created when a learner's XP crosses a reward's threshold (shared/rewards.ts), at the
// moment of the XP event that crossed it. They're synced whenever the learner or HR looks, so every way of earning XP
// is covered without touching it. A claim is approved, declined or marked given only through HR's signed link.
import { REWARDS, readyFrom, rewardById } from "../../../shared/rewards.js";
import { q } from "./db.js";

/** Create the claims this learner's XP has earned and doesn't have yet. */
export async function syncRewards(learnerId: number) {
  const ev = (await q<{ at: string; run: string }>("select at, sum(amount) over (order by at, id) as run from xp_events where learner_id = $1 order by at, id", [learnerId])).rows;
  if (!ev.length) return;
  const total = Number(ev[ev.length - 1]!.run);
  for (const r of REWARDS) {
    const count = Math.floor(total / r.every);
    for (let n = 1; n <= count; n++) {
      const at = ev.find((e) => Number(e.run) >= n * r.every)!.at;
      await q("insert into reward_claims (learner_id, reward, n, xp_at, earned_at) values ($1, $2, $3, $4, $5) on conflict do nothing", [learnerId, r.id, n, n * r.every, at]);
    }
  }
}

export type ClaimRow = { id: string; learner_id: number; reward: string; n: number; xp_at: number; earned_at: string; state: string; decided_by: string | null; decided_at: string | null; note: string | null; given_at: string | null };

/**
 * Each claim with whether it can be approved now. Only the earliest open claim of a reward can be: and only once the
 * reward's limit has passed since the last one approved. Later claims of the same reward queue behind it.
 */
export async function claimsWithReadiness<T extends ClaimRow>(rows: T[]) {
  const ids = [...new Set(rows.map((r) => r.learner_id))];
  const last = new Map<string, Date>();
  const approved = (
    await q<{ learner_id: number; reward: string; at: string }>(
      "select learner_id, reward, max(decided_at) as at from reward_claims where state in ('approved', 'given') and learner_id = any($1) group by learner_id, reward",
      [ids],
    )
  ).rows;
  for (const a of approved) last.set(`${a.learner_id}:${a.reward}`, new Date(a.at));
  const firstOpen = new Map<string, number>(); // learner:reward -> the smallest open n
  for (const r of rows) {
    if (r.state !== "earned") continue;
    const key = `${r.learner_id}:${r.reward}`;
    firstOpen.set(key, Math.min(firstOpen.get(key) ?? Infinity, r.n));
  }
  const now = new Date();
  return rows.map((r) => {
    const def = rewardById(r.reward)!;
    const key = `${r.learner_id}:${r.reward}`;
    const from = readyFrom(def.capMonths, last.get(key) ?? null);
    const open = r.state === "earned";
    const queued = open && firstOpen.get(key) !== r.n;
    const waitUntil = open && !queued && from && from > now ? from.toISOString() : null;
    return { ...r, title: def.title, queued, readyFrom: waitUntil, ready: open && !queued && !waitUntil };
  });
}
