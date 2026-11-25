// Every stage change goes through here so the history, dates and "next action" stay correct.
import type pg from "pg";
import { canAutoAdvance, stageInfo, type StageId } from "../../shared/stages.js";
import { daysSince, isOverdue, nextAction, type NextAction } from "../../shared/next-action.js";
import { cvCheck, type CvCheck } from "../../shared/cvcheck.js";
import { db, q, tx } from "./db.js";

type Runner = Pick<pg.PoolClient, "query">;

/**
 * Move a candidate to a stage and record it.
 * - automatic moves (system events such as "test submitted") only go forward and never
 *   out of hired/closed, so they can't undo a decision someone already made;
 * - manual moves can go anywhere, including backwards, and are always recorded.
 * Returns the stage the candidate ended up in.
 */
export async function moveStage(
  candidateId: number,
  to: StageId,
  opts: { by?: number | null; automatic?: boolean; note?: string | null; client?: Runner } = {},
): Promise<string | null> {
  if (!stageInfo(to)) throw new Error(`Unknown stage ${to}`);
  // the stage and its history row are written together, or not at all
  if (!opts.client) return tx((client) => moveStage(candidateId, to, { ...opts, client }));
  const c = opts.client;
  const { rows } = await c.query<{ stage: string }>("select stage from candidates where id = $1 for update", [candidateId]);
  const from = rows[0]?.stage;
  if (from === undefined) return null;
  if (from === to) return from;
  if (opts.automatic && !canAutoAdvance(from, to)) return from;
  // the talent pool means "keep on file", so the POPIA clean-up leaves them alone
  await c.query(
    "update candidates set stage = $2, stage_changed_at = now(), updated_at = now(), keep_on_file = keep_on_file or $3 where id = $1",
    [candidateId, to, to === "talent_pool"],
  );
  await c.query(
    "insert into candidate_stage_history (candidate_id, from_stage, to_stage, by_user, automatic, note) values ($1,$2,$3,$4,$5,$6)",
    [candidateId, from, to, opts.by ?? null, !!opts.automatic, opts.note ?? null],
  );
  return to;
}

/** Out of the running: closed off with a reason, or put in the talent pool for later vacancies. */
export const isClosedOff = (stage: string) => ["rejected", "withdrawn", "offer_declined", "assessment_failed", "talent_pool"].includes(stage);

/**
 * A candidate closed off: their unused test codes stop working and interviews still booked are cancelled, so nobody
 * sits a test or turns up for an interview that no longer leads anywhere (audit, 15 Oct 2026). A test already started
 * is left to finish. Returns what was cancelled, for the screen to say.
 */
export async function closeOff(candidateId: number, why: string) {
  return tx(async (c) => {
    const i = await c.query(
      "update interviews set status = 'cancelled', cancelled_at = now(), cancel_reason = $2, updated_at = now() where candidate_id = $1 and status = 'scheduled' returning id",
      [candidateId, why],
    );
    const t = await c.query("update attempts set status = 'cancelled', access_token_hash = null where candidate_id = $1 and status = 'issued' returning id", [candidateId]);
    return { interviews: i.rowCount ?? 0, tests: t.rowCount ?? 0 };
  });
}

/** Record the first stage of a new candidate. */
export async function startHistory(candidateId: number, stage: string, by: number | null, note: string, client?: Runner) {
  await (client ?? db()).query(
    "insert into candidate_stage_history (candidate_id, from_stage, to_stage, by_user, automatic, note) values ($1,null,$2,$3,$4,$5)",
    [candidateId, stage, by, by == null, note],
  );
}

// ---------------------------------------------------------------- candidate rows for lists, the board and the dashboard

export type CandidateRow = {
  id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  stage: string;
  stage_changed_at: string;
  source: string | null;
  created_at: string;
  updated_at: string;
  role_id: number | null;
  vacancy_id: number | null;
  applied_at: string | null;
  is_demo: boolean;
  keep_on_file: boolean;
  archived: boolean;
  cv_summary: string | null;
  role_title: string | null;
  vacancy_title: string | null;
  /** Latest assessment of any status. */
  last_test: {
    id: number;
    status: string;
    decision: string | null;
    overall: number | null;
    recommendation: string | null;
    mode: string;
    reviewStatus: string;
    outcome: string | null;
    expiresAt: string | null;
    pendingManual: number;
  } | null;
  /** Latest submitted assessment: the score shown on cards. */
  last_result: { id: number; overall: number | null; decision: string | null; recommendation: string | null; outcome: string | null; submittedAt: string } | null;
  /** The interview that matters now: one in progress, else the next scheduled, else the latest. */
  last_interview: { id: number; status: string; scheduledAt: string | null; kind: string; location: string | null; total: number | null; decision: string | null } | null;
  refs_total: number;
  refs_pending: number;
  /** A regret message has been sent (WhatsApp, email or copied). */
  regret_sent: boolean;
  /** The CV check (verdict, strong in, lacks, ask about); lists only. */
  cv?: CvCheck | null;
  days_in_stage: number;
  overdue: boolean;
  next: NextAction;
};

export const CANDIDATE_ROWS_SQL = `
  select c.id, c.first_name, c.last_name, c.email, c.phone, c.stage, c.stage_changed_at, c.source, c.created_at, c.updated_at,
         c.role_id, c.vacancy_id, c.applied_at, c.is_demo, c.keep_on_file, c.archived, c.details->>'cvSummary' as cv_summary,
         r.title as role_title, v.title as vacancy_title, la.j as last_test, lr.j as last_result, li.j as last_interview,
         rf.total as refs_total, rf.pending as refs_pending,
         exists (select 1 from candidate_messages m where m.candidate_id = c.id and m.template like 'regret%') as regret_sent,
         case when jsonb_typeof(c.ai_profile->'cv') = 'object' then jsonb_build_object(
           'flags', c.ai_profile->'cv'->'flags', 'gaps', c.ai_profile->'cv'->'gaps',
           'suitability', jsonb_build_object('rating', c.ai_profile->'cv'->'suitability'->'rating',
                                             'requirements', c.ai_profile->'cv'->'suitability'->'requirements')) end as cv_raw,
         (c.ai_profile->>'vacancyId')::int as cv_for
    from candidates c
    left join job_roles r on r.id = c.role_id
    left join vacancies v on v.id = c.vacancy_id
    left join lateral (
      select json_build_object('id', a.id, 'status', a.status, 'decision', a.result->>'decision', 'overall', (a.result->>'overall')::numeric,
               'recommendation', nullif(a.result->>'recommendation', 'pending'), 'mode', a.mode, 'reviewStatus', a.review_status,
               'outcome', a.outcome, 'expiresAt', a.expires_at, 'pendingManual', coalesce((a.result->>'pendingManual')::int, 0)) j
        from attempts a where a.candidate_id = c.id order by a.created_at desc limit 1) la on true
    left join lateral (
      select json_build_object('id', a.id, 'overall', (a.result->>'overall')::numeric, 'decision', a.result->>'decision',
               'recommendation', nullif(a.result->>'recommendation', 'pending'), 'outcome', a.outcome, 'submittedAt', a.submitted_at) j
        from attempts a where a.candidate_id = c.id and a.status = 'submitted' order by a.submitted_at desc nulls last limit 1) lr on true
    left join lateral (
      select json_build_object('id', i.id, 'status', i.status, 'scheduledAt', i.scheduled_at, 'kind', i.kind, 'location', i.location,
               'total', (i.result->>'total')::numeric, 'decision', i.result->>'decision') j
        from interviews i where i.candidate_id = c.id
       order by case i.status when 'in_progress' then 0 when 'scheduled' then 1 else 2 end,
                case when i.status = 'scheduled' then i.scheduled_at end asc nulls last, i.created_at desc
       limit 1) li on true
    left join lateral (
      select count(*)::int as total, (count(*) filter (where x.status = 'pending'))::int as pending
        from reference_checks x where x.candidate_id = c.id) rf on true`;

/** Add the computed fields (days in stage, held up, next action) to raw rows. */
export function withNext<T extends Omit<CandidateRow, "days_in_stage" | "overdue" | "next">>(rows: T[], now = new Date()) {
  return rows.map((r) => ({
    ...r,
    days_in_stage: daysSince(r.stage_changed_at, now),
    overdue: isOverdue(r.stage, r.stage_changed_at, now),
    next: nextAction({
      stage: r.stage,
      stageChangedAt: r.stage_changed_at,
      lastAttempt: r.last_test,
      interview: r.last_interview,
      references: { total: r.refs_total ?? 0, pending: r.refs_pending ?? 0 },
      regretSent: !!r.regret_sent,
      now,
    }),
  }));
}

/** Candidates with everything a list, card or "next action" needs. */
export async function candidateRows(f: { search?: string; archived?: boolean; vacancyId?: number; ids?: number[]; limit?: number; open?: boolean } = {}) {
  const where: string[] = ["c.archived = $1"];
  const params: unknown[] = [!!f.archived];
  // pickers (e.g. who to send a test to) leave out rejected and withdrawn candidates until their stage changes
  if (f.open) where.push("c.stage not in ('rejected', 'withdrawn')");
  if (f.search) {
    params.push(f.search);
    const text = `(c.first_name || ' ' || c.last_name || ' ' || coalesce(c.email,'') || ' ' || coalesce(c.phone,'')) ilike '%' || $${params.length} || '%'`;
    // a cell number however it's typed: "0820006666", "082 000 6666" and "+27 82 000 6666" all find it
    const digits = f.search.replace(/\D/g, "");
    if (digits.length >= 4) {
      params.push(`%${digits.length >= 9 ? digits.slice(-9) : digits}%`);
      where.push(`(${text} or regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g') like $${params.length})`);
    } else where.push(text);
  }
  if (f.vacancyId) {
    params.push(f.vacancyId);
    where.push(`c.vacancy_id = $${params.length}`);
  }
  if (f.ids) {
    params.push(f.ids);
    where.push(`c.id = any($${params.length}::int[])`);
  }
  params.push(Math.min(2000, f.limit ?? 1000));
  const { rows } = await q<Omit<CandidateRow, "days_in_stage" | "overdue" | "next"> & { cv_raw: Parameters<typeof cvCheck>[0]; cv_for: number | null }>(
    `${CANDIDATE_ROWS_SQL} where ${where.join(" and ")} order by c.updated_at desc limit $${params.length}`,
    params,
  );
  return withNext(rows).map(({ cv_raw, cv_for, ...r }) => ({ ...r, cv: cvCheck(cv_raw, cv_for, r.vacancy_id) }));
}
