// Staff endpoints for test invitations, attempts, marking, AI review, confirmation and retakes.
import { Router } from "express";
import { z } from "zod";
import type { AttemptResult, ManualMark } from "../../../shared/assess.js";
import { one, q, tx } from "../db.js";
import { moveStage } from "../pipeline.js";
import { HttpError, idParam, parse } from "../http.js";
import { requireCap, type SessionUser } from "../auth.js";
import { audit } from "../audit.js";
import { reviewItem } from "../assess/view.js";
import { recompute, loadAnswers, finalize, issueAttempt, markSent, LATE_SAVE_HOURS, type AttemptRow } from "../assess/attempts.js";
import { candidateView, instantiate, toShown } from "../assess/paper.js";
import { expectedNumeric } from "../assess/marking.js";
import { interviewCheck } from "../assess/integrity.js";
import { aiReviewSweep, bandRecommendation, confirmAttempt, queueAiReview, staffMark, suggestedOutcome, undoConfirm, unmarkedWritten } from "../assess/review.js";
import { aiEnabled, aiSettings } from "../ai.js";
import { suggestMark } from "../ai/marking.js";

export const attemptsRouter = Router();

/** Senior Manager and Directors may undo a confirmed result. */
const isSenior = (u?: SessionUser) => u?.role === "senior_manager" || u?.role === "director";

/** Start the AI review now instead of waiting for the next 30-second sweep. */
function kickReview() {
  setImmediate(() => aiReviewSweep().catch((e) => console.error("AI review failed", (e as Error).message)));
}

// ---------------------------------------------------------------- test invitations

const issueSchema = z.object({
  roleId: z.number().int().positive().nullable().optional(),
  mode: z.enum(["onsite", "remote"]),
  expiresHours: z.number().int().min(1).max(720).optional(),
  templateId: z.number().int().positive().nullable().optional(),
  vacancyId: z.number().int().positive().nullable().optional(),
  retakeReason: z.string().trim().max(1000).optional(),
  sendLater: z.boolean().optional(),
});

attemptsRouter.post("/candidates/:id/attempts", requireCap("assess"), async (req, res) => {
  const candidateId = idParam(req);
  const b = parse(issueSchema, req.body);
  const r = await issueAttempt(candidateId, { ...b, userId: req.user!.id });
  await audit(req, "test.issued", "attempt", r.id, {
    candidateId,
    mode: b.mode,
    templateId: b.templateId ?? null,
    vacancyId: b.vacancyId ?? null,
    ...(r.retakeOf || b.retakeReason ? { retakeOf: r.retakeOf, reason: b.retakeReason } : {}),
    ...(r.cancelled.length ? { cancelled: r.cancelled } : {}),
  });
  if (r.retakeOf) await audit(req, "test.retake_authorised", "attempt", r.retakeOf, { newAttempt: r.id, reason: b.retakeReason });
  res.json(r);
});

/**
 * The assessment to every candidate ticked (the owner, 23 Nov 2026: one step instead of one at a time): a code each,
 * from their role, sent from the next screen (each marked sent as it goes). Skipped, with why: a live code already, no
 * role, or anything else that stops it.
 */
attemptsRouter.post("/attempts/bulk", requireCap("assess"), async (req, res) => {
  const b = parse(z.object({ candidateIds: z.array(z.number().int().positive()).min(1).max(100), mode: z.enum(["onsite", "remote"]).default("remote") }), req.body);
  const issued: { candidateId: number; attemptId: number; code: string; firstName: string; lastName: string; phone: string | null; email: string | null; roleTitle: string; durationMin: number; expiresAt: string | null }[] = [];
  const skipped: { candidateId: number; name: string; reason: string }[] = [];
  for (const id of b.candidateIds) {
    const c = await one<{ first_name: string; last_name: string; phone: string | null; email: string | null }>("select first_name, last_name, phone, email from candidates where id = $1", [id]);
    if (!c) continue;
    const name = `${c.first_name} ${c.last_name}`.trim();
    if (await one("select 1 from attempts where candidate_id = $1 and status in ('issued', 'in_progress') and (expires_at is null or expires_at > now())", [id])) {
      skipped.push({ candidateId: id, name, reason: "Has a code already" });
      continue;
    }
    try {
      const r = await issueAttempt(id, { mode: b.mode, userId: req.user!.id, sendLater: true });
      await audit(req, "test.issued", "attempt", r.id, { candidateId: id, mode: b.mode, bulk: true });
      const a = await one<{ expires_at: string | null }>("select expires_at from attempts where id = $1", [r.id]);
      issued.push({ candidateId: id, attemptId: r.id, code: r.code, firstName: c.first_name, lastName: c.last_name, phone: c.phone, email: c.email, roleTitle: r.roleTitle, durationMin: r.durationMin, expiresAt: a?.expires_at ?? null });
    } catch (e) {
      const msg = (e as Error).message;
      skipped.push({ candidateId: id, name, reason: /Choose the position/.test(msg) ? "No position on their file" : msg });
    }
  }
  res.json({ issued, skipped });
});

/** A candidate's tests, so the send dialog can warn before issuing another code. */
attemptsRouter.get("/candidates/:id/attempts", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const { rows } = await q(
    `select a.id, a.code, a.mode, a.status, a.created_at, a.expires_at, a.started_at, a.submitted_at, a.duration_min,
            a.review_status, a.outcome, a.retake_of, a.template_id, r.title as role_title, t.title as template_title
       from attempts a join job_roles r on r.id = a.role_id left join assessment_templates t on t.id = a.template_id
      where a.candidate_id = $1 order by a.created_at desc, a.id desc`,
    [id],
  );
  res.json({ attempts: rows });
});

attemptsRouter.post("/attempts/:id/retake", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const b = parse(
    z.object({
      reason: z.string().trim().min(3, "Give a reason for the retake").max(1000),
      mode: z.enum(["onsite", "remote"]).optional(),
      expiresHours: z.number().int().min(1).max(720).optional(),
    }),
    req.body,
  );
  const a = await one<AttemptRow>("select * from attempts where id = $1", [id]);
  if (!a) throw new HttpError(404, "Test not found");
  if (a.status !== "submitted") throw new HttpError(409, "A retake can only be authorised for a submitted test. For an unused or expired code, extend it or send a new one.");
  const r = await issueAttempt(a.candidate_id, {
    roleId: a.role_id,
    mode: b.mode ?? a.mode,
    expiresHours: b.expiresHours,
    templateId: a.template_id,
    vacancyId: a.vacancy_id,
    retakeReason: b.reason,
    retakeOf: id,
    userId: req.user!.id,
  });
  await audit(req, "test.retake_authorised", "attempt", id, { newAttempt: r.id, reason: b.reason });
  await audit(req, "test.issued", "attempt", r.id, { candidateId: a.candidate_id, mode: b.mode ?? a.mode, retakeOf: id, reason: b.reason });
  res.json(r);
});

attemptsRouter.post("/attempts/:id/cancel", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const back = await tx(async (c) => {
    const a = (
      await c.query<{ candidate_id: number }>(
        "update attempts set status = 'cancelled', access_token_hash = null where id = $1 and status in ('issued','expired') returning candidate_id",
        [id],
      )
    ).rows[0];
    if (!a) throw new HttpError(409, "Only an unused or expired code can be cancelled.");
    // nothing else on the go: "Assessment sent" no longer holds, so they are back to shortlisted (HR's decision)
    const cand = (await c.query<{ stage: string }>("select stage from candidates where id = $1", [a.candidate_id])).rows[0];
    const other = (await c.query("select 1 from attempts where candidate_id = $1 and id <> $2 and status in ('issued','in_progress','submitted')", [a.candidate_id, id])).rowCount;
    if (cand?.stage === "assessment_sent" && !other) {
      await moveStage(a.candidate_id, "shortlisted", { by: req.user!.id, client: c, note: `Assessment #${id} cancelled` });
      return true;
    }
    return false;
  });
  await audit(req, "test.cancelled", "attempt", id);
  res.json({ ok: true, backToShortlisted: back });
});

// HR sent the code: WhatsApp, email, a copied message or link, or by hand (the candidate only shows as sent then)
attemptsRouter.post("/attempts/:id/sent", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const { via } = parse(z.object({ via: z.enum(["whatsapp", "email", "copy_message", "copy_link", "by_hand"]) }), req.body);
  const a = await one<{ status: string }>("select status from attempts where id = $1", [id]);
  if (!a) throw new HttpError(404, "Assessment not found");
  const first = await markSent(id, req.user!.id, via);
  if (first) await audit(req, "test.sent", "attempt", id, { via });
  res.json({ ok: true, first });
});

// Hide a code from the Results lists (it stays on the candidate), or show it again
attemptsRouter.post("/attempts/:id/hide", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const { hidden } = parse(z.object({ hidden: z.boolean() }), req.body);
  const r = await q("update attempts set hidden_at = case when $2 then coalesce(hidden_at, now()) else null end where id = $1", [id, hidden]);
  if (!r.rowCount) throw new HttpError(404, "Assessment not found");
  await audit(req, hidden ? "test.hidden" : "test.unhidden", "attempt", id);
  res.json({ ok: true });
});

attemptsRouter.post("/attempts/:id/extend", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const { hours } = parse(z.object({ hours: z.number().int().min(1).max(720) }), req.body);
  const r = await q("update attempts set status = 'issued', expires_at = now() + make_interval(hours => $2) where id = $1 and status in ('issued','expired')", [id, hours]);
  if (!r.rowCount) throw new HttpError(409, "Only an unused or expired code can be extended.");
  await audit(req, "test.extended", "attempt", id, { hours });
  res.json({ ok: true });
});

attemptsRouter.post("/attempts/:id/force-submit", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const done = await finalize(id, "admin");
  await audit(req, "test.force_submitted", "attempt", id);
  if (done) kickReview();
  res.json({ ok: true });
});

// ---------------------------------------------------------------- lists

const REVIEW_FILTERS: Record<string, string> = {
  awaiting: "a.status = 'submitted' and a.review_status in ('none','ai_pending','ai_marked')",
  ai_failed: "a.status = 'submitted' and a.review_status = 'ai_failed'",
  confirmed: "a.status = 'submitted' and a.review_status = 'confirmed'",
};
const STATUS_FILTERS: Record<string, string> = {
  in_progress: "a.status = 'in_progress'",
  issued: "a.status = 'issued'",
  submitted: "a.status = 'submitted'",
  expired: "a.status in ('expired','cancelled')",
};
const VISIBLE = "a.hidden_at is null";

attemptsRouter.get("/attempts", requireCap("assess"), async (req, res) => {
  const status = String(req.query.status ?? "");
  const review = String(req.query.review ?? "");
  const where =
    status === "hidden" ? "a.hidden_at is not null" : `${REVIEW_FILTERS[review] ?? STATUS_FILTERS[status] ?? "true"} and ${VISIBLE}`;
  const { rows } = await q(
    `select a.id, a.code, a.mode, a.status, a.expires_at, a.started_at, a.deadline_at, a.submitted_at, a.result->>'decision' as decision,
            a.sent_at, a.hidden_at, a.duration_min, c.phone, c.email,
            a.result->>'recommendation' as recommendation, (a.result->>'overall')::numeric as overall, (a.result->>'pendingManual')::int as pending,
            a.violation_count, a.last_seen_at, a.review_status, a.outcome, a.confirmed_at, a.retake_of, a.blueprint->'pass' as pass,
            a.ai_report->>'recommendation' as ai_recommendation, a.ai_report->>'error' as ai_error, a.result->'knockouts' as knockouts,
            a.result->'sections' as sections, c.id as candidate_id, c.first_name, c.last_name, r.title as role_title, t.title as template_title
       from attempts a join candidates c on c.id = a.candidate_id join job_roles r on r.id = a.role_id
       left join assessment_templates t on t.id = a.template_id
      where ${where}
      order by coalesce(a.submitted_at, a.started_at, a.created_at) desc limit 300`,
  );
  const attempts = rows.map(({ pass, knockouts, sections, ...r }) => ({
    ...r,
    recommendation:
      r.status === "submitted"
        ? bandRecommendation({ recommendation: r.recommendation ?? undefined, overall: r.overall, pendingManual: r.pending ?? 0, knockouts: knockouts ?? [], sections: sections ?? [] }, { pass })
        : null,
  }));
  const counts = await one(
    `select count(*) filter (where hidden_at is null and status = 'submitted' and review_status in ('none','ai_pending','ai_marked'))::int as awaiting,
            count(*) filter (where hidden_at is null and status = 'submitted' and review_status = 'ai_failed')::int as ai_failed,
            count(*) filter (where hidden_at is null and status = 'submitted' and review_status = 'confirmed')::int as confirmed,
            count(*) filter (where hidden_at is null and status = 'in_progress')::int as in_progress,
            count(*) filter (where hidden_at is null and status = 'issued')::int as issued,
            count(*) filter (where hidden_at is not null)::int as hidden
       from attempts`,
  );
  // the average score of the last 30 days (moved here from the dashboard, 14 Oct 2026)
  const avg = await one<{ avg: number | null; n: number }>(
    `select round(avg((result->>'overall')::numeric), 1)::float as avg, count(*)::int as n from attempts
      where status = 'submitted' and submitted_at >= now() - interval '30 days' and result->>'overall' is not null`,
  );
  res.json({ attempts, counts, aiEnabled: aiEnabled(), average30: avg?.n ? { score: avg.avg, n: avg.n } : null });
});

// ---------------------------------------------------------------- one attempt

type FullRow = AttemptRow & {
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  role_title: string;
  client_info: unknown;
  confirmed_by_name: string | null;
  template_title: string | null;
  vacancy_title: string | null;
};

attemptsRouter.get("/attempts/:id", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const a = await one<FullRow>(
    `select a.*, c.first_name, c.last_name, c.phone, c.email, r.title as role_title, u.name as confirmed_by_name, t.title as template_title, v.title as vacancy_title
       from attempts a join candidates c on c.id = a.candidate_id join job_roles r on r.id = a.role_id
       left join users u on u.id = a.confirmed_by left join assessment_templates t on t.id = a.template_id left join vacancies v on v.id = a.vacancy_id
      where a.id = $1`,
    [id],
  );
  if (!a) throw new HttpError(404, "Test not found");
  if (a.status === "submitted" && !a.result) await recompute(id);
  const fresh = (await one<AttemptRow>("select * from attempts where id = $1", [id]))!;
  const answers = await loadAnswers(id);
  const events = (await q("select at, kind, severity, detail from attempt_events where attempt_id = $1 order by at", [id])).rows;
  const retakes = (await q("select id, code, status, created_at, submitted_at from attempts where retake_of = $1 order by created_at", [id])).rows;
  const history = (
    await q(
      `select l.at, l.action, l.detail, coalesce(u.name, l.actor) as who
         from audit_log l left join users u on u.id = l.user_id
        where l.entity = 'attempt' and l.entity_id = $1
          and l.action in ('test.issued','test.confirmed','test.unconfirmed','test.retake_authorised','test.ai_review_queued','test.ai_marked','test.force_submitted',
                           'test.integrity_cleared','test.disqualified','test.device_allowed','test.time_added')
        order by l.at`,
      [String(id)],
    )
  ).rows;
  const result = fresh.result as AttemptResult | null;
  const recommendation = a.status === "submitted" ? bandRecommendation(result, a.blueprint) : null;
  const report = fresh.ai_report;
  const pending = a.paper && a.status === "submitted" ? unmarkedWritten(a.paper, answers, fresh.marking ?? {}).length : 0;
  let autoMarkOnSubmit = true;
  try {
    autoMarkOnSubmit = (await aiSettings()).autoMarkOnSubmit;
  } catch {
    /* settings unreadable: assume the default */
  }
  res.json({
    attempt: {
      id: a.id,
      code: a.code,
      mode: a.mode,
      status: a.status,
      candidateId: a.candidate_id,
      candidate: `${a.first_name} ${a.last_name}`,
      firstName: a.first_name,
      phone: a.phone,
      email: a.email,
      role: a.role_title,
      startedAt: a.started_at,
      deadlineAt: a.deadline_at,
      submittedAt: a.submitted_at,
      submitReason: a.submit_reason,
      expiresAt: a.expires_at,
      durationMin: a.duration_min,
      blueprint: a.blueprint,
      clientInfo: a.client_info,
      shortfall: a.paper?.shortfall,
      template: a.template_id ? { id: a.template_id, title: a.template_title } : null,
      vacancy: a.vacancy_id ? { id: a.vacancy_id, title: a.vacancy_title } : null,
      retakeOf: a.retake_of,
      retakes,
      integrityCheck: fresh.integrity_check ?? null,
      deviceAllowedUntil: fresh.device_allowed_until ?? null,
      // time is up but the page went quiet before the end: it may be offline with answers on it
      waiting: a.status === "in_progress" && !!a.deadline_at && new Date(a.deadline_at).getTime() < Date.now(),
      waitHours: LATE_SAVE_HOURS,
    },
    review: {
      status: fresh.review_status,
      report,
      outcome: fresh.outcome,
      confirmedBy: a.confirmed_by_name,
      confirmedAt: fresh.confirmed_at,
      note: fresh.confirm_note,
      recommendation,
      suggestedOutcome: suggestedOutcome(recommendation && recommendation !== "pending" ? recommendation : report && "recommendation" in report ? report.recommendation : null),
      pendingWritten: pending,
      canUndo: isSenior(req.user),
      autoMarkOnSubmit,
      history,
      interviewCheck: a.paper && a.status === "submitted" ? (fresh.interview_check ?? interviewCheck(a.paper, fresh.marking ?? {}, a.seed)) : [],
      remarked: fresh.remarked ?? null,
    },
    items: (a.paper?.items ?? []).map((it, idx) => ({
      idx,
      ...reviewItem(it, answers.get(idx)?.response ?? null),
      competency: it.competency ?? it.body?.competency ?? null,
      answer: answers.get(idx) ?? null,
      marking: fresh.marking?.[idx] ?? null,
    })),
    result,
    events,
    aiEnabled: aiEnabled(),
  });
});

/** Compact card for the candidate page. */
attemptsRouter.get("/attempts/:id/summary", requireCap("assess", "recruit", "interview"), async (req, res) => {
  const id = idParam(req);
  const a = await one<AttemptRow & { role_title: string; confirmed_by_name: string | null }>(
    `select a.*, r.title as role_title, u.name as confirmed_by_name
       from attempts a join job_roles r on r.id = a.role_id left join users u on u.id = a.confirmed_by where a.id = $1`,
    [id],
  );
  if (!a) throw new HttpError(404, "Test not found");
  const result = a.result as AttemptResult | null;
  const report = a.ai_report;
  const full = report && "summary" in report ? report : null;
  res.json({
    id: a.id,
    status: a.status,
    mode: a.mode,
    role: a.role_title,
    submittedAt: a.submitted_at,
    overall: result?.overall ?? null,
    pendingManual: result?.pendingManual ?? 0,
    recommendation: a.status === "submitted" ? bandRecommendation(result, a.blueprint) : null,
    reviewStatus: a.review_status,
    outcome: a.outcome,
    confirmedAt: a.confirmed_at,
    confirmedBy: a.confirmed_by_name,
    violations: a.violation_count,
    ai: full
      ? {
          recommendation: full.recommendation,
          summary: full.summary,
          strengths: full.strengths.slice(0, 2),
          concerns: (full.concerns.length ? full.concerns : full.weaknesses).slice(0, 2),
          concernsAreWeaknesses: !full.concerns.length,
        }
      : null,
    aiError: report && "error" in report ? report.error : null,
    aiEnabled: aiEnabled(),
  });
});

// ---------------------------------------------------------------- a test while it runs (the owner, 19 Oct 2026)

type LiveRow = AttemptRow & { first_name: string; last_name: string; role_title: string };

/** What the candidate has on screen, where they are, their answers as saved, and what has happened. Polled every few seconds. */
attemptsRouter.get("/attempts/:id/live", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const a = await one<LiveRow>(
    `select a.*, c.first_name, c.last_name, r.title as role_title
       from attempts a join candidates c on c.id = a.candidate_id join job_roles r on r.id = a.role_id where a.id = $1`,
    [id],
  );
  if (!a) throw new HttpError(404, "Test not found");
  // someone is watching: the candidate's page reports every few seconds instead of every twenty
  if (a.status === "in_progress") await q("update attempts set watched_until = now() + interval '15 seconds' where id = $1", [id]);
  const answers = await loadAnswers(id);
  const paper = a.paper;
  const events = (await q("select at, kind, severity, detail from attempt_events where attempt_id = $1 order by at desc, id desc limit 80", [id])).rows.reverse();
  const messages = (
    await q(
      `select m.id, m.text, m.created_at, m.delivered_at, u.name as by_name
         from attempt_messages m left join users u on u.id = m.created_by where m.attempt_id = $1 order by m.id desc limit 20`,
      [id],
    )
  ).rows.reverse();
  const seen = a.last_seen_at ? Date.now() - new Date(a.last_seen_at).getTime() : null;
  res.json({
    id: a.id,
    code: a.code,
    status: a.status,
    candidate: `${a.first_name} ${a.last_name}`.trim(),
    candidateId: a.candidate_id,
    role: a.role_title,
    startedAt: a.started_at,
    deadline: a.deadline_at,
    submittedAt: a.submitted_at,
    submitReason: a.submit_reason,
    now: new Date().toISOString(),
    violations: a.violation_count,
    maxViolations: a.blueprint.maxViolations,
    live: a.live ?? null,
    online: seen !== null && seen < 30_000,
    lastSeen: a.last_seen_at ?? null,
    deviceAllowedUntil: a.device_allowed_until ?? null,
    paper: req.query.full && paper ? candidateView(paper) : undefined,
    answers: paper
      ? Object.fromEntries(
          Array.from(answers.entries())
            .filter(([k]) => paper.items[k])
            .map(([k, v]) => [k, { response: toShown(paper.items[k]!, v.response), flagged: v.flagged }]),
        )
      : {},
    events,
    messages,
  });
});

const running = async (id: number) => {
  const a = await one<{ status: string }>("select status from attempts where id = $1", [id]);
  if (!a) throw new HttpError(404, "Test not found");
  if (a.status !== "in_progress") throw new HttpError(409, "This test isn't running any more.");
};

/** A short notice on the candidate's screen. */
attemptsRouter.post("/attempts/:id/message", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const { text } = parse(z.object({ text: z.string().trim().min(1, "Type the notice").max(200) }), req.body);
  await running(id);
  const m = (await one<{ id: number }>("insert into attempt_messages (attempt_id, text, created_by) values ($1,$2,$3) returning id", [id, text, req.user!.id]))!;
  await q("insert into attempt_events (attempt_id, kind, severity, detail) values ($1,'notice','info',$2)", [id, JSON.stringify({ text, by: req.user!.name })]);
  await audit(req, "test.notice", "attempt", id, { text });
  res.json({ ok: true, id: m.id });
});

/** The device it was started on stopped working: the test may open on another device (once, within 30 minutes). */
attemptsRouter.post("/attempts/:id/allow-device", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  await running(id);
  const r = await one<{ until: string }>(
    "update attempts set device_allowed_until = now() + interval '30 minutes' where id = $1 and status = 'in_progress' returning device_allowed_until as until",
    [id],
  );
  await q("insert into attempt_events (attempt_id, kind, severity, detail) values ($1,'device_allowed','info',$2)", [id, JSON.stringify({ by: req.user!.name })]);
  await audit(req, "test.device_allowed", "attempt", id);
  res.json({ ok: true, until: r?.until ?? null });
});

/** Give back minutes lost (a device that stopped working, a power cut). */
attemptsRouter.post("/attempts/:id/add-time", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const { minutes } = parse(z.object({ minutes: z.number().int().min(1, "At least 1 minute").max(60, "At most 60 minutes at a time") }), req.body);
  await running(id);
  const r = await one<{ deadline_at: string }>(
    "update attempts set deadline_at = deadline_at + make_interval(mins => $2) where id = $1 and status = 'in_progress' returning deadline_at",
    [id, minutes],
  );
  await q("insert into attempt_events (attempt_id, kind, severity, detail) values ($1,'time_added','info',$2)", [id, JSON.stringify({ minutes, by: req.user!.name })]);
  await audit(req, "test.time_added", "attempt", id, { minutes });
  res.json({ ok: true, deadline: r?.deadline_at ?? null });
});

/** HR's decision on text that went into an answer without being typed: disqualify, or not cheating. */
attemptsRouter.post("/attempts/:id/integrity", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const b = parse(z.object({ decision: z.enum(["disqualify", "clear"]), note: z.string().trim().max(1000).optional() }), req.body);
  const a = await one<AttemptRow>("select * from attempts where id = $1", [id]);
  if (!a) throw new HttpError(404, "Test not found");
  if (!a.integrity_check) throw new HttpError(409, "Nothing on this test needs checking.");
  if (a.integrity_check.decision) throw new HttpError(409, "This has already been decided.");
  const note = b.note?.trim() || null;
  if (b.decision === "clear") {
    await q("update attempts set integrity_check = integrity_check || $2::jsonb where id = $1", [
      id,
      JSON.stringify({ decision: "cleared", by: req.user!.id, byName: req.user!.name, decidedAt: new Date().toISOString(), note }),
    ]);
    await audit(req, "test.integrity_cleared", "attempt", id, note ? { note } : undefined);
    return res.json({ ok: true });
  }
  const r = await confirmAttempt(id, {
    userId: req.user!.id,
    outcome: "unsuccessful",
    note: `Disqualified: text appeared in an answer without being typed.${note ? ` ${note}` : ""}`,
    disqualify: { byName: req.user!.name, note },
  });
  await audit(req, "test.disqualified", "attempt", id, note ? { note } : undefined);
  res.json({ ok: true, stage: r.stage, moved: r.moved });
});

// ---------------------------------------------------------------- questions to ask at the interview (the owner, 21 Oct 2026)

const askList = (a: AttemptRow) => (a.paper ? (a.interview_check ?? interviewCheck(a.paper, a.marking ?? {}, a.seed)) : []);

/** Add a question to the list to ask at the interview, or take it off (the three picked start the list). */
attemptsRouter.put("/attempts/:id/interview-check", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const b = parse(z.object({ idx: z.number().int().min(0).max(500), on: z.boolean() }), req.body);
  const a = await one<AttemptRow>("select * from attempts where id = $1", [id]);
  if (!a?.paper) throw new HttpError(404, "Test not found");
  if (a.status !== "submitted") throw new HttpError(409, "Only a finished test has questions to ask about.");
  if (!a.paper.items[b.idx]) throw new HttpError(400, "Unknown question");
  const cur = askList(a);
  const next = b.on ? Array.from(new Set([...cur, b.idx])).sort((x, y) => x - y) : cur.filter((i) => i !== b.idx);
  if (next.length > 12) throw new HttpError(400, "Twelve questions at most.");
  await q("update attempts set interview_check = $2 where id = $1", [id, next]);
  res.json({ interviewCheck: next });
});

/**
 * The questions to ask at the interview, to print: as the candidate had them (to work out on paper), the calculations
 * once more with new numbers, and the interviewer's copy with the candidate's test answer and the right answer.
 */
attemptsRouter.get("/attempts/:id/interview-sheet", requireCap("assess", "interview"), async (req, res) => {
  const id = idParam(req);
  const a = await one<AttemptRow & { first_name: string; last_name: string; role_title: string }>(
    `select a.*, c.first_name, c.last_name, r.title as role_title
       from attempts a join candidates c on c.id = a.candidate_id join job_roles r on r.id = a.role_id where a.id = $1`,
    [id],
  );
  if (!a?.paper) throw new HttpError(404, "Test not found");
  const answers = await loadAnswers(id);
  const items = askList(a)
    .filter((idx) => a.paper!.items[idx])
    .map((idx) => {
      const it = a.paper!.items[idx]!;
      const view = reviewItem(it, answers.get(idx)?.response ?? null);
      // the same kind of calculation with new numbers: shows whether they can do it, not just remember it
      let fresh: { prompt: string; parts: unknown; expected: unknown[] } | null = null;
      if (it.type === "numeric" && it.body && it.params && Object.keys(it.params).length) {
        const f = instantiate(it.qid, it.body, (Number(it.seed) + 7919) >>> 0);
        if (f.prompt !== it.prompt) fresh = { prompt: f.prompt, parts: f.parts, expected: expectedNumeric(f) };
      }
      return {
        idx,
        type: it.type,
        prompt: it.prompt,
        marks: it.marks,
        parts: it.parts ?? null,
        options: (view.options as unknown[] | undefined) ?? null,
        sheet: it.sheet ? { headers: it.sheet.headers, rows: it.sheet.rows.slice(0, 6), total: it.sheet.rows.length } : null,
        expected: view.expected ?? null,
        references: view.references ?? null,
        rank: view.rank ?? null,
        modelAnswer: view.modelAnswer ?? null,
        lookFors: view.lookFors ?? null,
        answer: answers.get(idx)?.response ?? null,
        fresh,
      };
    });
  res.json({
    id: a.id,
    candidate: `${a.first_name} ${a.last_name}`.trim(),
    role: a.role_title,
    code: a.code,
    submittedAt: a.submitted_at,
    items,
  });
});

// ---------------------------------------------------------------- marking

attemptsRouter.put("/attempts/:id/marks/:qidx", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const qidx = Number(req.params.qidx);
  const b = parse(
    z.object({
      marks: z.number().min(0).max(100),
      lookForsHit: z.array(z.number().int().min(0)).optional(),
      knockout: z.boolean().optional(),
      note: z.string().max(4000).optional(),
    }),
    req.body,
  );
  const a = await one<AttemptRow>("select * from attempts where id = $1", [id]);
  if (!Number.isInteger(qidx) || !a?.paper?.items[qidx]) throw new HttpError(404, "Question not found");
  if (a.status !== "submitted" && a.status !== "in_progress") throw new HttpError(409, "This test has no answers to mark.");
  const item = a.paper.items[qidx];
  if (item.type !== "short" && item.type !== "long") throw new HttpError(400, "This question is marked automatically.");
  if (b.marks > item.marks) throw new HttpError(400, `This question is out of ${item.marks}`);
  const previous = a.marking?.[qidx]?.manual;
  const manual: ManualMark = staffMark(previous, b, req.user!.id, new Date().toISOString());
  await q(
    `update attempts set marking = jsonb_set(coalesce(marking,'{}'::jsonb), $2::text[], coalesce(marking->$3, '{}'::jsonb) || jsonb_build_object('manual',
              $4::jsonb || case when marking->$3->'manual'->'ai' is not null then jsonb_build_object('ai', marking->$3->'manual'->'ai') else '{}'::jsonb end)),
            marked_by = $5, marked_at = now() where id = $1`,
    [id, [String(qidx)], String(qidx), JSON.stringify(manual), req.user!.id],
  );
  const r = await recompute(id);
  const fromAi = previous?.source === "ai";
  await audit(req, fromAi && previous.marks === b.marks ? "test.ai_mark_accepted" : "test.marked", "attempt", id, {
    qidx,
    marks: b.marks,
    knockout: b.knockout,
    ...(fromAi ? { aiMarks: previous.marks } : {}),
    ...(a.review_status === "confirmed" ? { afterConfirmation: true } : {}),
  });
  res.json({ result: r?.result, marking: r?.marking[qidx] ?? null });
});

/** One-off AI suggestion for a single written answer (not saved). */
attemptsRouter.post("/attempts/:id/ai-mark/:qidx", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const qidx = Number(req.params.qidx);
  const a = await one<AttemptRow>("select * from attempts where id = $1", [id]);
  const item = Number.isInteger(qidx) ? a?.paper?.items[qidx] : undefined;
  if (!item) throw new HttpError(404, "Question not found");
  if (item.type !== "short" && item.type !== "long") throw new HttpError(400, "Only written answers get AI marking suggestions.");
  const ans = (await loadAnswers(id)).get(qidx);
  const text = ans?.response && "text" in ans.response ? ans.response.text : "";
  if (!text.trim()) throw new HttpError(400, "There is no written answer to assess.");
  const suggestion = await suggestMark(item, text, { userId: req.user!.id, ref: `attempt:${id}:${qidx}` });
  await audit(req, "test.ai_suggested", "attempt", id, { qidx });
  res.json({ suggestion });
});

// ---------------------------------------------------------------- AI review, confirmation

/** Queue the AI review (first time when the switch was off, or again after a failure). */
attemptsRouter.post("/attempts/:id/ai-review", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  if (!aiEnabled()) throw new HttpError(503, "AI features are off. An administrator needs to add ANTHROPIC_API_KEY in Render (see AI Features). You can mark and confirm this test yourself.");
  const queued = await queueAiReview(id);
  if (queued) await audit(req, "test.ai_review_queued", "attempt", id);
  kickReview();
  res.json({ ok: true, reviewStatus: "ai_pending" });
});

attemptsRouter.post("/attempts/:id/confirm", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const b = parse(z.object({ outcome: z.enum(["passed", "unsuccessful"]), note: z.string().trim().max(2000).optional() }), req.body);
  const r = await confirmAttempt(id, { userId: req.user!.id, outcome: b.outcome, note: b.note });
  await audit(req, "test.confirmed", "attempt", id, { outcome: b.outcome, note: b.note || undefined, aiMarksConfirmed: r.converted, stage: r.stage });
  res.json(r);
});

attemptsRouter.post("/attempts/:id/unconfirm", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  if (!isSenior(req.user)) throw new HttpError(403, "Only the Senior Manager or a Director can undo a confirmed result.");
  const { reason } = parse(z.object({ reason: z.string().trim().min(3, "Give a reason").max(1000) }), req.body);
  const r = await undoConfirm(id, { userId: req.user!.id, reason });
  await audit(req, "test.unconfirmed", "attempt", id, { reason, previousOutcome: r.previousOutcome });
  res.json(r);
});
