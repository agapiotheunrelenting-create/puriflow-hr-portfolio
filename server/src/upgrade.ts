// Start-up work done while holding the migration lock, so two instances starting together take turns
// instead of inserting the same rows, and clean-ups for data written by the first version (including
// writes it made while it was still running during an update, when both versions share the database).
import { db, q } from "./db.js";
import { LEGACY_STAGE } from "../../shared/stages.js";
import { recompute } from "./assess/attempts.js";
import { MARKING_VERSION } from "./assess/marking.js";

/** The same advisory lock key as migrate() in db.ts. */
const STARTUP_LOCK = 727001;

/** Run `fn` while holding the migration lock: another instance starting at the same moment waits its turn. */
export async function withStartupLock<T>(fn: () => Promise<T>): Promise<T> {
  const c = await db().connect();
  try {
    await c.query("select pg_advisory_lock($1)", [STARTUP_LOCK]);
    return await fn();
  } finally {
    await c.query("select pg_advisory_unlock($1)", [STARTUP_LOCK]).catch(() => {});
    c.release();
  }
}

const LEGACY_IDS = Object.keys(LEGACY_STAGE).filter((k) => LEGACY_STAGE[k] !== k);
const FROM_OLD_VERSION = "Changed by the previous version while the update was going on";
const ADDED_BY_OLD_VERSION = "Added by the previous version while the update was going on";

/**
 * Stages the first version wrote while it was still running: its old stage ids become the new ones, and stage
 * changes or new candidates it made without a history row get one, so the board, counts and timeline stay right.
 * Every stage change in this version writes its history row in the same transaction, so a candidate whose
 * latest history row doesn't match their stage was changed by the old version.
 */
export async function reconcileStages() {
  const mapped = await q(
    `with m(old_id, new_id) as (select * from unnest($1::text[], $2::text[])),
     moved as (
       update candidates c set stage = m.new_id, stage_changed_at = greatest(c.stage_changed_at, c.updated_at)
         from m where c.stage = m.old_id
       returning c.id, c.stage, c.stage_changed_at)
     insert into candidate_stage_history (candidate_id, from_stage, to_stage, at, automatic, note)
     select moved.id, last.to_stage, moved.stage, greatest(moved.stage_changed_at, last.at), true, case when last.to_stage is null then $4 else $3 end
       from moved left join lateral (
         select h.to_stage, h.at from candidate_stage_history h where h.candidate_id = moved.id order by h.at desc, h.id desc limit 1) last on true
      where last.to_stage is distinct from moved.stage`,
    [LEGACY_IDS, LEGACY_IDS.map((k) => LEGACY_STAGE[k]), FROM_OLD_VERSION, ADDED_BY_OLD_VERSION],
  );
  const drifted = await q(
    `with drift as (
       select c.id, c.stage, greatest(c.updated_at, last.at) as at, last.to_stage as last_stage
         from candidates c
         join lateral (select h.to_stage, h.at from candidate_stage_history h where h.candidate_id = c.id order by h.at desc, h.id desc limit 1) last on true
        where last.to_stage is distinct from c.stage),
     dated as (update candidates c set stage_changed_at = greatest(c.stage_changed_at, d.at) from drift d where c.id = d.id returning c.id)
     insert into candidate_stage_history (candidate_id, from_stage, to_stage, at, automatic, note)
     select d.id, d.last_stage, d.stage, d.at, true, $1 from drift d`,
    [FROM_OLD_VERSION],
  );
  // added by the old version (careers page or staff) without a history row; a new candidate in this version
  // gets theirs a moment after the insert, so only rows older than a couple of minutes are looked at
  const added = await q(
    `insert into candidate_stage_history (candidate_id, from_stage, to_stage, at, automatic, note)
     select c.id, null, c.stage, c.created_at, true, $1
       from candidates c
      where c.created_at < now() - interval '2 minutes'
        and not exists (select 1 from candidate_stage_history h where h.candidate_id = c.id)`,
    [ADDED_BY_OLD_VERSION],
  );
  const n = (mapped.rowCount ?? 0) + (drifted.rowCount ?? 0) + (added.rowCount ?? 0);
  if (n) console.log(`Stage history: ${n} change(s) made by the previous version recorded`);
  return n;
}

/**
 * Results of tests marked in the first version are worked out once more, so they get a recommendation and a
 * score by competency (from the questions' competencies now). Once done they have "competencies" and are skipped.
 */
/**
 * Results marked under older automatic-marking rules are marked again once with the current ones (the owner,
 * 21 Oct 2026: correct calculations typed with their working had been marked wrong). A score that changes is noted
 * on the result ("Re-marked: was 34%"); HR's confirmed outcome stays as decided.
 */
export async function remarkOldResults() {
  const { rows } = await q<{ id: number; before: number | null }>(
    `select id, (result->>'overall')::numeric::float as before from attempts
      where status = 'submitted' and paper is not null and result is not null
        and coalesce((result->>'markingVersion')::int, 1) < $1 order by id`,
    [MARKING_VERSION],
  );
  let changed = 0;
  for (const r of rows) {
    const out = await recompute(r.id);
    const after = out?.result.overall ?? null;
    if (after === r.before) continue;
    changed++;
    await q("update attempts set remarked = $2 where id = $1", [r.id, JSON.stringify({ at: new Date().toISOString(), before: r.before, after, version: MARKING_VERSION })]);
  }
  if (rows.length) console.log(`Re-marked ${rows.length} test result(s) with marking version ${MARKING_VERSION}; ${changed} score(s) changed`);
  return { remarked: rows.length, changed };
}

export async function recomputeOldResults() {
  const { rows } = await q<{ id: number }>(
    "select id from attempts where status = 'submitted' and paper is not null and result is not null and not (result ? 'competencies') order by id",
  );
  for (const r of rows) await recompute(r.id);
  if (rows.length) console.log(`Recomputed ${rows.length} test result(s) from the previous version`);
  return rows.length;
}
