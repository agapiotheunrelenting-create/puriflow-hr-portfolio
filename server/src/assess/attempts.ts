import type pg from "pg";
import type { AiReport, AutoMark, Blueprint, ManualMark, Paper, Response, ReviewStatus } from "../../../shared/assess.js";
import { stageInfo } from "../../../shared/stages.js";
import { one, q, tx } from "../db.js";
import { HttpError } from "../http.js";
import { accessCode } from "../crypto.js";
import { aiEnabled, aiSettings } from "../ai.js";
import { autoMark, computeResult, type EventSummaryRow } from "./marking.js";
import { paperFromQuestionIds, templateSections } from "./paper.js";
import { moveStage } from "../pipeline.js";

export type AttemptRow = {
  id: number;
  candidate_id: number;
  role_id: number;
  code: string;
  mode: "onsite" | "remote";
  status: "issued" | "in_progress" | "submitted" | "expired" | "cancelled";
  seed: number;
  duration_min: number;
  blueprint: Blueprint;
  paper: Paper | null;
  access_token_hash: string | null;
  expires_at: string | null;
  started_at: string | null;
  deadline_at: string | null;
  submitted_at: string | null;
  submit_reason: string | null;
  violation_count: number;
  marking: Record<string, { auto?: AutoMark | null; manual?: ManualMark }>;
  result: unknown;
  review_status: ReviewStatus;
  /** AiReport once AI-marked; { error, at } when the AI review failed; { skipped, at } when there was nothing to review. */
  ai_report: (AiReport & { previous?: AiReport }) | { error: string; at: string; previous?: AiReport } | { skipped: string; at: string } | null;
  outcome: "passed" | "unsuccessful" | null;
  confirmed_by: number | null;
  confirmed_at: string | null;
  confirm_note: string | null;
  template_id: number | null;
  vacancy_id: number | null;
  retake_of: number | null;
  ai_claimed_at: string | null;
  device_hash?: string | null;
  device_allowed_until?: string | null;
  token_issued_at?: string | null;
  token_seen_at?: string | null;
  last_seen_at?: string | null;
  blocked_count?: number;
  block_pending_at?: string | null;
  last_strike_kind?: string | null;
  live?: { cur?: number; away?: boolean; fs?: boolean; at?: string } | null;
  watched_until?: string | null;
  integrity_check?: IntegrityCheck | null;
  remarked?: { at: string; before: number | null; after: number | null; version: number } | null;
  interview_check?: number[] | null;
};

/** Text that went into an answer without being typed: the test ends there, and HR checks before anyone is disqualified. */
export type IntegrityCheck = {
  kind: "text_injected";
  q: number;
  chars: number;
  how: string;
  at: string;
  decision?: "disqualified" | "cleared";
  by?: number;
  byName?: string;
  decidedAt?: string;
  note?: string | null;
};

export async function loadAnswers(attemptId: number, c?: pg.PoolClient) {
  const runner = c ?? { query: q };
  const { rows } = await (runner as { query: typeof q }).query<{
    qidx: number;
    response: Response | null;
    pasted_chars: number;
    keystrokes: number;
    time_spent_ms: number;
    max_idle_ms: number;
    flagged: boolean;
  }>("select qidx, response, pasted_chars, keystrokes, time_spent_ms, max_idle_ms, flagged from answers where attempt_id = $1", [attemptId]);
  return new Map(rows.map((r) => [r.qidx, r]));
}

async function loadEvents(attemptId: number) {
  const { rows } = await q<EventSummaryRow>("select kind, severity, detail from attempt_events where attempt_id = $1", [attemptId]);
  return rows;
}

/**
 * Give questions on papers drawn before competencies existed the competency their question has now (found by id,
 * else by key), or "Unassigned" when the question is gone or has none. Returns true when anything was filled in.
 */
export function applyCompetencies(paper: Paper, questions: { id: number; key: string; competency: string | null }[]) {
  const missing = paper.items.filter((it) => !it.competency?.trim() && !it.body?.competency?.trim());
  const byId = new Map(questions.map((r) => [r.id, r]));
  const byKey = new Map(questions.map((r) => [r.key, r]));
  for (const it of missing) it.competency = (byId.get(it.qid) ?? byKey.get(it.key))?.competency?.trim() || "Unassigned";
  return missing.length > 0;
}

async function fillCompetencies(paper: Paper) {
  const missing = paper.items.filter((it) => !it.competency?.trim() && !it.body?.competency?.trim());
  if (!missing.length) return false;
  const { rows } = await q<{ id: number; key: string; competency: string | null }>(
    "select id, key, competency from questions where id = any($1::int[]) or key = any($2::text[])",
    [missing.map((it) => it.qid), missing.map((it) => it.key)],
  );
  return applyCompetencies(paper, rows);
}

/** Re-run automatic marking for every question and recompute the result. */
export async function recompute(attemptId: number) {
  const a = await one<AttemptRow>("select * from attempts where id = $1", [attemptId]);
  if (!a || !a.paper) return null;
  const filled = await fillCompetencies(a.paper);
  const answers = await loadAnswers(attemptId);
  const marking = { ...(a.marking ?? {}) };
  a.paper.items.forEach((item, idx) => {
    const resp = answers.get(idx)?.response ?? null;
    const am = autoMark(item, resp);
    marking[idx] = { ...(marking[idx] ?? {}), auto: am };
  });
  // a template paper is weighted by its own sections, not by the role's full paper
  const blueprint = a.template_id ? { ...a.blueprint, sections: templateSections(a.paper.items, a.blueprint.sections, a.duration_min) } : a.blueprint;
  const result = computeResult(a.paper, blueprint, answers, marking, await loadEvents(attemptId));
  // Only the automatic part is written back, so a mark saved meanwhile (by staff or the AI) is never lost.
  const autos = Object.fromEntries(Object.entries(marking).map(([k, v]) => [k, v.auto ?? null]));
  await q(
    `update attempts set result = $3,
            marking = (select coalesce(jsonb_object_agg(k, coalesce(attempts.marking->k, '{}'::jsonb) || jsonb_build_object('auto', v)), '{}'::jsonb)
                         from jsonb_each($2::jsonb) as e(k, v))
                      || (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(coalesce(attempts.marking, '{}'::jsonb)) as e(k, v) where not ($2::jsonb ? k)),
            paper = coalesce($4::jsonb, paper)
      where id = $1`,
    [attemptId, JSON.stringify(autos), JSON.stringify(result), filled ? JSON.stringify(a.paper) : null],
  );
  return { marking, result };
}

/** Review state for a test that has just been submitted: queue AI first-marking when AI is on and HR has the switch on. */
export async function initialReviewStatus(): Promise<ReviewStatus> {
  if (!aiEnabled()) return "none";
  try {
    return (await aiSettings()).autoMarkOnSubmit ? "ai_pending" : "none";
  } catch {
    return "none";
  }
}

/** Hand-ins this close to the deadline count as the clock running out (the page submits at 00:00; clocks differ a little). */
const TIME_UP_MS = 5_000;
/** The page says the clock ran out: believed up to this long before the server's deadline (its clock can run slightly ahead). */
const TIME_CLAIM_MS = 30_000;

/** Why a hand-in from the candidate's page happened: "time" when the clock ran out, otherwise the candidate's own choice. */
export function submitReason(now: Date, deadline: string | Date | null, claimed?: "candidate" | "time"): "candidate" | "time" {
  if (!deadline) return "candidate";
  const left = new Date(deadline).getTime() - now.getTime();
  if (left <= TIME_UP_MS) return "time";
  return claimed === "time" && left <= TIME_CLAIM_MS ? "time" : "candidate";
}

export async function finalize(attemptId: number, reason: "candidate" | "time" | "violations" | "admin" | "flagged") {
  const review = await initialReviewStatus();
  const done = await tx(async (c) => {
    const { rows } = await c.query<AttemptRow>("select * from attempts where id = $1 for update", [attemptId]);
    const a = rows[0];
    if (!a || a.status !== "in_progress") return false;
    await c.query(
      // the token is kept, so a window still open on the test is told it was handed in (410), not that it is open elsewhere (401)
      "update attempts set status = 'submitted', submitted_at = now(), submit_reason = $2, review_status = $3 where id = $1",
      [attemptId, reason, review],
    );
    await c.query("insert into attempt_events (attempt_id, kind, severity, detail) values ($1,'submitted','info',$2)", [
      attemptId,
      JSON.stringify({ reason }),
    ]);
    await moveStage(a.candidate_id, "assessment_completed", { automatic: true, client: c, note: `Assessment #${attemptId} submitted (${reason})` });
    return true;
  });
  if (done) await recompute(attemptId);
  return done;
}

/**
 * How long a test whose page went quiet before the end stays open after its time is up. The page keeps answers typed
 * offline (load-shedding takes the router down for two hours or more) and sends them when the connection is back;
 * closing the test at once would lose them.
 */
export const LATE_SAVE_HOURS = 3;

/** Runs every minute: close tests whose time is up and expire unused codes. */
export async function sweep() {
  // A page that was online at the end hands the test in itself: closed 45 seconds after the deadline (or after the
  // page last spoke, if it came back later). A page quiet since before the end may be offline with answers on it.
  const { rows } = await q<{ id: number }>(
    `select id from attempts
      where status = 'in_progress' and deadline_at < now() - interval '45 seconds'
        and (last_seen_at is null
             or (last_seen_at >= deadline_at - interval '25 seconds' and last_seen_at < now() - interval '45 seconds')
             or deadline_at < now() - make_interval(hours => $1))`,
    [LATE_SAVE_HOURS],
  );
  for (const r of rows) await finalize(r.id, "time");
  await q("update attempts set status = 'expired' where status = 'issued' and expires_at is not null and expires_at < now()");
}

// ---------------------------------------------------------------- issuing codes and retakes

export const LIVE_STATUSES = ["issued", "in_progress", "submitted"] as const;

/**
 * Decide what issuing a new code means for a candidate's existing tests (newest first).
 * Any existing live, unused or submitted test needs a reason (a submitted test is locked
 * unless HR authorises another attempt); unused codes are cancelled; the new test is
 * linked to the latest test the candidate actually sat.
 */
export function planIssue(existing: { id: number; status: string }[], o: { retakeReason?: string | null; retakeOf?: number | null }) {
  const live = existing.filter((a) => (LIVE_STATUSES as readonly string[]).includes(a.status));
  const reason = (o.retakeReason ?? "").trim();
  if (live.length && !reason) return { needReason: true as const, live };
  const sat = live.find((a) => a.status === "submitted" || a.status === "in_progress");
  return {
    needReason: false as const,
    live,
    retakeOf: o.retakeOf ?? sat?.id ?? null,
    cancel: live.filter((a) => a.status === "issued").map((a) => a.id),
  };
}

export type IssueOpts = {
  roleId?: number | null;
  mode: "onsite" | "remote";
  expiresHours?: number;
  templateId?: number | null;
  vacancyId?: number | null;
  retakeReason?: string | null;
  retakeOf?: number | null;
  userId: number;
  /** HR sends it from the next screen: the candidate only shows as "Assessment sent" once it has gone (markSent). */
  sendLater?: boolean;
};

export type Issued = {
  id: number;
  code: string;
  expiresHours: number;
  durationMin: number;
  roleTitle: string;
  retakeOf: number | null;
  cancelled: number[];
  questionCount: number | null;
};

type RoleRow = { id: number; blueprint: Blueprint; title: string; slug: string };
type TemplateRow = { id: number; title: string; role_id: number | null; vacancy_id: number | null; question_ids: number[]; duration_min: number; status: string };

/** The candidate shows as "Assessment sent" once a code has gone out. */
async function sentStage(c: pg.PoolClient, candidateId: number, by: number | null, note: string, retake: boolean) {
  const cur = (await c.query<{ stage: string }>("select stage from candidates where id = $1", [candidateId])).rows[0]?.stage ?? "";
  if (retake && stageInfo(cur)?.phase === "assessment") {
    // A retake HR authorised: put the candidate back to "Assessment sent" (a person's decision, so recorded as theirs).
    await moveStage(candidateId, "assessment_sent", { by, client: c, note });
  } else {
    await moveStage(candidateId, "assessment_sent", { automatic: true, by, client: c, note });
  }
}

/** HR sent the code (WhatsApp, email, a copied message or link, or by hand). The first time only; false if it was already. */
export async function markSent(attemptId: number, by: number, via: string) {
  return tx(async (c) => {
    const a = (
      await c.query<{ candidate_id: number; retake_of: number | null }>(
        "update attempts set sent_at = now(), sent_via = $2 where id = $1 and sent_at is null and status = 'issued' returning candidate_id, retake_of",
        [attemptId, via],
      )
    ).rows[0];
    if (!a) return false;
    await sentStage(c, a.candidate_id, by, `Assessment #${attemptId} sent (${via.replace(/_/g, " ")})`, !!a.retake_of);
    return true;
  });
}

/** Create an access code for a candidate: from the role's bank (drawn when they start) or from an approved template (drawn now). */
export async function issueAttempt(candidateId: number, o: IssueOpts): Promise<Issued> {
  const cand = await one<{ id: number; first_name: string; archived: boolean; role_id: number | null; vacancy_id: number | null; stage: string }>(
    "select id, first_name, archived, role_id, vacancy_id, stage from candidates where id = $1",
    [candidateId],
  );
  if (!cand || cand.archived) throw new HttpError(404, cand ? "This candidate is archived. Restore them before sending a test." : "Candidate not found");
  // a rejected candidate stays out of the way until someone moves them back to an open stage (the owner, 15 Oct 2026)
  if (cand.stage === "rejected" || cand.stage === "withdrawn")
    throw new HttpError(409, `${cand.first_name} is ${cand.stage === "rejected" ? "rejected" : "withdrawn"}. Move them back to an open stage first.`);

  let tpl: TemplateRow | undefined;
  if (o.templateId) {
    tpl = await one<TemplateRow>("select id, title, role_id, vacancy_id, question_ids, duration_min, status from assessment_templates where id = $1", [o.templateId]);
    if (!tpl) throw new HttpError(404, "Assessment template not found");
    if (tpl.status === "archived") throw new HttpError(409, `“${tpl.title}” is archived. Restore and approve it before sending it.`);
    if (tpl.status !== "approved")
      throw new HttpError(
        409,
        o.retakeOf
          ? `“${tpl.title}” was changed after this test was sent and isn't approved any more. Approve it again, then authorise the retake.`
          : `“${tpl.title}” isn't approved yet. Only approved templates can be sent.`,
      );
  }
  const vacancyId = o.vacancyId ?? tpl?.vacancy_id ?? cand.vacancy_id ?? null;
  let vacancyRole: number | null = null;
  if (o.vacancyId) {
    const v = await one<{ role_id: number | null }>("select role_id from vacancies where id = $1", [o.vacancyId]);
    if (!v) throw new HttpError(404, "Vacancy not found");
    vacancyRole = v.role_id;
  }
  const roleId = o.roleId ?? tpl?.role_id ?? vacancyRole ?? cand.role_id;
  if (!roleId) throw new HttpError(400, "Choose the position the test is for.");
  const role = await one<RoleRow>("select id, blueprint, title, slug from job_roles where id = $1", [roleId]);
  if (!role) throw new HttpError(404, "Role not found");

  const seed = Math.floor(Math.random() * 2 ** 31);
  let paper: Paper | null = null;
  let blueprint: Blueprint = role.blueprint;
  if (tpl) {
    // Drawn now, so HR knows exactly which questions this candidate gets.
    paper = await paperFromQuestionIds(tpl.question_ids, role.blueprint, seed, tpl.duration_min);
    if (!paper.items.length) throw new HttpError(400, "This template has no questions that can be used. Open it and add questions first.");
    blueprint = { ...role.blueprint, durationMin: tpl.duration_min, sections: paper.sections };
  } else {
    // the same pool a paper is drawn from: active assessment questions for the role, plus the general ones
    const qc = await one<{ n: number }>(
      "select count(*)::int as n from questions where status = 'active' and stage = 'assessment' and (scope = 'general' or $1 = any(roles))",
      [role.slug],
    );
    if (!qc?.n) throw new HttpError(400, `There are no questions for ${role.title} yet. Add questions in the Question bank first.`);
  }

  const existing = (
    await q<{ id: number; status: string }>("select id, status from attempts where candidate_id = $1 order by created_at desc, id desc", [candidateId])
  ).rows;
  const plan = planIssue(existing, o);
  if (plan.needReason) {
    const what = plan.live.some((a) => a.status === "in_progress") ? "is writing a test right now" : plan.live.some((a) => a.status === "submitted") ? "has already submitted a test" : "already has an unused access code";
    throw new HttpError(409, `${cand.first_name} ${what}. Give a reason for another attempt; it is kept in the audit log.`);
  }

  const hours = o.expiresHours ?? (o.mode === "remote" ? role.blueprint.remoteExpiryHours : 12);
  let code = accessCode();
  for (let i = 0; i < 5 && (await one("select 1 from attempts where code = $1", [code])); i++) code = accessCode();

  const id = await tx(async (c) => {
    if (plan.cancel.length)
      await c.query("update attempts set status = 'cancelled', access_token_hash = null where id = any($1::int[]) and status = 'issued'", [plan.cancel]);
    const r = await c.query<{ id: number }>(
      `insert into attempts (candidate_id, role_id, code, mode, seed, duration_min, blueprint, paper, expires_at, created_by, template_id, vacancy_id, retake_of, sent_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(hours => $9), $10, $11, $12, $13, case when $14 then null else now() end) returning id`,
      [
        candidateId,
        role.id,
        code,
        o.mode,
        seed,
        blueprint.durationMin,
        JSON.stringify(blueprint),
        paper ? JSON.stringify(paper) : null,
        hours,
        o.userId,
        tpl?.id ?? null,
        vacancyId,
        plan.retakeOf,
        !!o.sendLater,
      ],
    );
    const newId = r.rows[0].id;
    await c.query("update candidates set role_id = coalesce(role_id, $2), updated_at = now() where id = $1", [candidateId, role.id]);
    const note = `Assessment #${newId} issued (${o.mode})${tpl ? ` from “${tpl.title}”` : ""}`;
    if (!o.sendLater) await sentStage(c, candidateId, o.userId, plan.retakeOf ? `${note} — retake: ${(o.retakeReason ?? "").trim()}` : note, !!plan.retakeOf);
    return newId;
  });
  return {
    id,
    code,
    expiresHours: hours,
    durationMin: blueprint.durationMin,
    roleTitle: role.title,
    retakeOf: plan.retakeOf,
    cancelled: plan.cancel,
    questionCount: paper?.items.length ?? null,
  };
}
