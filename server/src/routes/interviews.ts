import crypto from "node:crypto";
import { Router, type Request } from "express";
import { z } from "zod";
import { computeInterview, drawScorecard, knockoutRuleFor, mergeNotes, scorecardProblems, type InterviewPart, type InterviewTemplate, type QuestionScore } from "../../../shared/interview.js";
import { aiEnabled } from "../ai.js";
import { draftScorecardQuestions } from "../ai/scorecard.js";
import { suggestFollowUps } from "../ai/followups.js";
import { one, q, tx } from "../db.js";
import { sameQuestion } from "./questions.js";
import { HttpError, idParam, parse, rateLimiter } from "../http.js";
import { can, requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { seal } from "../crypto.js";
import { moveStage } from "../pipeline.js";
import { saWhen } from "../../../shared/sa-time.js";
import { dateField, type Runner } from "../team/letters.js";
import { revokeInterviewLinks } from "./interviewerlinks.js";
import { withCandidatePart, type CandidateQuestion } from "../../../shared/candidatepart.js";

export const interviewsRouter = Router();
interviewsRouter.use(requireCap("interview"));

interviewsRouter.get("/templates", async (_req, res) => {
  const { rows } = await q(
    `select t.id, t.role_slug, t.title, t.key, r.title as role_title, coalesce(t.body->>'round', 'first') as round, t.origin, t.updated_at,
            jsonb_array_length(t.body->'parts') as parts, coalesce((t.body->>'totalMinutes')::int, 0) as minutes
       from interview_templates t left join job_roles r on r.slug = t.role_slug where t.active and t.origin <> 'generated' order by t.title`,
  );
  res.json({ templates: rows });
});

interviewsRouter.get("/", async (_req, res) => {
  const { rows } = await q(
    `select i.id, i.status, i.interview_date, i.interviewers, i.result->>'decision' as decision, (i.result->>'total')::numeric as total,
            i.updated_at, i.scheduled_at, i.duration_min, i.location, i.mode, i.platform, i.kind, i.cancel_reason, i.cancelled_at, i.completed_at,
            i.template_id, c.id as candidate_id, c.first_name, c.last_name, c.stage, c.is_demo, c.phone, c.email, t.title as template_title,
            coalesce(v.title, r.title) as position, r.slug as role_slug,
            t.body->>'level' as level, t.origin as scorecard_origin, i.scores <> '{}'::jsonb as has_scores
       from interviews i join candidates c on c.id = i.candidate_id join interview_templates t on t.id = i.template_id
       left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
      order by case when i.status = 'scheduled' then 0 else 1 end,
               case when i.status = 'scheduled' then i.scheduled_at end asc nulls last,
               coalesce(i.completed_at, i.cancelled_at, i.updated_at) desc
      limit 400`,
  );
  res.json({ interviews: rows });
});

interviewsRouter.get("/templates/:id", async (req, res) => {
  const t = await one<{ id: number; series: string | null; origin: string; active: boolean }>(
    `select t.id, t.role_slug, t.title, t.body, t.series, t.origin, t.active, t.content_hash, t.updated_at, t.based_on, u.name as edited_by_name,
            r.title as role_title
       from interview_templates t left join users u on u.id = t.edited_by left join job_roles r on r.slug = t.role_slug where t.id = $1`,
    [idParam(req)],
  );
  if (!t) throw new HttpError(404, "Interview pack not found");
  // an edited scorecard can go back to the standard pack (the newest one that shipped with the app)
  const standard = t.origin === "edited" && t.series ? await one<{ id: number }>("select id from interview_templates where series = $1 and origin = 'seed' order by id desc limit 1", [t.series]) : null;
  res.json({ template: t, standardId: standard?.id ?? null, canEdit: can(req.user, "assess.bank"), aiEnabled: aiEnabled() });
});

const scorecardBody = z
  .object({
    title: z.string().trim().min(1).max(300),
    parts: z.array(z.any()).min(1).max(12),
  })
  .passthrough();

/** Make one scorecard the one in use for its series; booked interviews nobody has scored yet move to it. */
async function activate(cl: Runner, series: string, id: number) {
  const others = (await cl.query<{ id: number }>("select id from interview_templates where series = $1 and id <> $2", [series, id])).rows.map((r) => r.id);
  await cl.query("update interview_templates set active = (id = $2), updated_at = case when id = $2 then now() else updated_at end where series = $1", [series, id]);
  if (others.length)
    await cl.query("update interviews set template_id = $1, updated_at = now() where template_id = any($2::int[]) and status = 'scheduled' and scores = '{}'::jsonb", [id, others]);
}

// Save an edited scorecard: a new version, so interviews already scored keep the one they were scored on
interviewsRouter.post("/templates/:id/edit", async (req, res) => {
  if (!can(req.user, "assess.bank")) throw new HttpError(403, "Only HR managers and management can edit scorecards.");
  const id = idParam(req);
  const b = parse(z.object({ body: scorecardBody, was: z.string().nullable().optional() }), req.body);
  const src = await one<{ id: number; role_slug: string; series: string; body: InterviewTemplate; content_hash: string | null; active: boolean; origin: string; based_on: number | null }>(
    "select id, role_slug, series, body, content_hash, active, origin, based_on from interview_templates where id = $1",
    [id],
  );
  if (!src) throw new HttpError(404, "Interview pack not found");
  if (!src.active || (b.was !== undefined && b.was !== src.content_hash)) throw new HttpError(409, "This scorecard was changed after you opened it. Open it again to see the latest version.");
  // packs loaded before series existed: their series follows from the role and the round
  const series = src.series ?? ((src.body as { round?: string }).round === "second" ? `${src.role_slug}-second` : src.role_slug);
  const parts = (b.body.parts as InterviewPart[]).map((p) => ({
    ...p,
    points: Number(p.points) || 0,
    minutes: Number(p.minutes) || 0,
    questions: (p.questions ?? []).map((q) => ({
      ...q,
      lookFors: (q.lookFors ?? []).filter((l) => l.text?.trim()).map((l) => ({ text: l.text.trim(), mode: l.mode ?? "UP" })),
      redFlags: (q.redFlags ?? []).map((x) => x.trim()).filter(Boolean),
      probes: q.probes?.map((x) => x.trim()).filter(Boolean),
      knockout: q.knockout?.trim() || undefined,
    })),
  }));
  const body: InterviewTemplate & { round?: string } = { ...src.body, ...b.body, role: src.role_slug, parts, knockoutRule: knockoutRuleFor(parts) } as InterviewTemplate;
  if (src.body && (src.body as { round?: string }).round) body.round = (src.body as { round?: string }).round;
  const level = (src.body as { level?: string | null }).level;
  if (level !== undefined) (body as { level?: string | null }).level = level;
  delete (body as { version?: number }).version;
  const problems = scorecardProblems(body);
  if (problems.length) throw new HttpError(400, problems.join(" "));
  body.totalMinutes = parts.reduce((n, p) => n + (p.minutes || 0), 0);
  const hash = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 16);
  if (hash === src.content_hash) return void res.json({ id, unchanged: true });
  // a candidate's own scorecard (written for their interview) stays theirs: still out of the role pickers, still
  // pointing at the role's pack it was written from
  const own = src.origin === "generated";
  const newId = await tx(async (cl) => {
    const r = await cl.query<{ id: number }>(
      `insert into interview_templates (role_slug, key, title, body, content_hash, series, origin, edited_by, based_on, active)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, false) returning id`,
      [src.role_slug, `${series}-edit-${Date.now()}`, body.title, JSON.stringify(body), hash, series, own ? "generated" : "edited", req.user!.id, own ? src.based_on : src.id],
    );
    await cl.query("update interview_templates set series = $2 where id = $1 and series is null", [src.id, series]);
    await activate(cl, series, r.rows[0].id);
    // their interview follows the edit as long as nobody has scored it yet, started or not
    if (own)
      await cl.query("update interviews set template_id = $1, updated_at = now() where template_id = $2 and status in ('scheduled', 'in_progress') and scores = '{}'::jsonb", [r.rows[0].id, src.id]);
    return r.rows[0].id;
  });
  await audit(req, "scorecard.edited", "interview_template", newId, { from: src.id, series });
  res.json({ id: newId });
});

// Back to the standard pack that shipped with the app
interviewsRouter.post("/templates/:id/standard", async (req, res) => {
  if (!can(req.user, "assess.bank")) throw new HttpError(403, "Only HR managers and management can change scorecards.");
  const t = await one<{ series: string }>("select series from interview_templates where id = $1", [idParam(req)]);
  if (!t) throw new HttpError(404, "Interview pack not found");
  const std = await one<{ id: number }>("select id from interview_templates where series = $1 and origin = 'seed' order by id desc limit 1", [t.series]);
  if (!std) throw new HttpError(404, "There's no standard pack for this scorecard.");
  await tx((cl) => activate(cl, t.series, std.id));
  await audit(req, "scorecard.standard_restored", "interview_template", std.id, { series: t.series });
  res.json({ id: std.id });
});

// AI drafts for one part: shown in the editor for HR to change or delete; nothing is saved here
interviewsRouter.post("/templates/:id/draft", async (req, res) => {
  if (!can(req.user, "assess.bank")) throw new HttpError(403, "Only HR managers and management can edit scorecards.");
  if (!aiEnabled()) throw new HttpError(503, "AI is off, so questions can't be drafted. Write them yourself, or ask an administrator to add ANTHROPIC_API_KEY in Render.");
  const b = parse(z.object({ part: z.string().min(1).max(4), count: z.number().int().min(1).max(5), note: z.string().trim().max(500).optional() }), req.body);
  const t = await one<{ body: InterviewTemplate & { round?: string }; role_title: string | null; role_slug: string }>(
    "select t.body, t.role_slug, r.title as role_title from interview_templates t left join job_roles r on r.slug = t.role_slug where t.id = $1",
    [idParam(req)],
  );
  if (!t) throw new HttpError(404, "Interview pack not found");
  const part = t.body.parts.find((p) => p.code === b.part);
  if (!part) throw new HttpError(404, "Part not found");
  const drafts = await draftScorecardQuestions(
    {
      role: t.role_title ?? t.role_slug,
      round: t.body.round === "second" ? "second" : "first",
      part: { code: part.code, title: part.title, tests: part.tests, intro: part.intro },
      existing: part.questions.map((q) => ({ title: q.title, ask: q.ask })),
      count: b.count,
      note: b.note,
    },
    { userId: req.user!.id },
  );
  await audit(req, "scorecard.ai_draft", "interview_template", idParam(req), { part: b.part, count: drafts.length });
  res.json({ questions: drafts });
});

const KINDS = ["first", "second", "panel", "other"] as const;
const KIND_LABEL: Record<string, string> = { first: "First interview", second: "Second interview", panel: "Panel interview", other: "Interview" };

const isScheduler = (req: Request) => can(req.user, "recruit.manage") || can(req.user, "assess");

/** Booking (or opening) an interview moves the candidate on, so only people who manage recruitment can do it. */
function requireScheduler(req: Request, message = "Only HR can schedule, move or cancel interviews.") {
  if (!isScheduler(req)) throw new HttpError(403, message);
}

/** JSON compared by value, whatever order the keys came in (jsonb reorders them). */
export function sameJson(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(norm) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, norm(x)])) : v;
  return JSON.stringify(norm(a ?? null)) === JSON.stringify(norm(b ?? null));
}

// in person, or online with a meeting link (Zoom, Teams, Google Meet…), so the invitation says the right thing
const modeSchema = z.enum(["in_person", "online"]);
const platformSchema = z.string().trim().max(40).optional();
/** An online interview needs its meeting link. */
function checkOnline(mode: string | undefined, location: string | undefined) {
  if (mode === "online" && !/^https?:\/\/\S+$/i.test(location ?? "")) throw new HttpError(400, "Paste the meeting link (it starts with https://).");
}

const whenSchema = z
  .string()
  .max(40)
  .refine((s) => !isNaN(new Date(s).getTime()), "Choose a valid date and time");

/**
 * Give a booked or started interview a different scorecard (another role's questions). The old scorecard goes: its
 * scores are cleared, and a copy is kept in the change history so nothing scored is lost for good. Notes stay.
 * A completed interview keeps its scorecard: it is the record of what was asked.
 */
export async function switchScorecard(cl: Runner, interviewId: number, templateId: number, by: number) {
  const i = (
    await cl.query<{ status: string; template_id: number; scores: Record<string, unknown> | null; notes: string | null; result: unknown; candidate_id: number; title: string }>(
      "select i.status, i.template_id, i.scores, i.notes, i.result, i.candidate_id, t.title from interviews i join interview_templates t on t.id = i.template_id where i.id = $1 for update of i",
      [interviewId],
    )
  ).rows[0];
  if (!i) throw new HttpError(404, "Interview not found");
  if (i.status === "completed") throw new HttpError(409, "This interview is completed, so its scorecard stays as the record. Book another interview to use a different one.");
  if (i.status === "cancelled") throw new HttpError(409, "This interview was cancelled.");
  const t = (await cl.query<{ id: number; title: string }>("select id, title from interview_templates where id = $1 and active", [templateId])).rows[0];
  if (!t) throw new HttpError(400, "That scorecard isn't available.");
  if (i.template_id === t.id) return { changed: false, cleared: 0, candidateId: i.candidate_id, from: i.title, to: t.title };
  const cleared = Object.keys(i.scores ?? {}).length;
  if (cleared)
    await cl.query("insert into record_changes (entity, entity_id, field, old_enc, new_enc, sensitive, by_user) values ('interview',$1,'scorecard',$2,$3,false,$4)", [
      interviewId,
      seal({ scorecard: i.title, scores: i.scores, notes: i.notes, result: i.result }),
      seal({ scorecard: t.title, scores: {} }),
      by,
    ]);
  await cl.query("update interviews set template_id = $2, scores = '{}', result = null, updated_at = now() where id = $1", [interviewId, t.id]);
  return { changed: true, cleared, candidateId: i.candidate_id, from: i.title, to: t.title };
}

/** "Change scorecard" on a booked or started interview. */
interviewsRouter.post("/:id/scorecard", async (req, res) => {
  requireScheduler(req, "Only HR can change an interview's scorecard.");
  const id = idParam(req);
  const { templateId } = parse(z.object({ templateId: z.number().int().positive() }), req.body);
  const out = await tx(async (cl) => {
    const o = await switchScorecard(cl, id, templateId, req.user!.id);
    return { ...o, put: await ensureDrawn(cl, id, req.user!.id) };
  });
  if (out.put) void fillCandidateLookFors(id, req.user!.id);
  if (out.changed) await audit(req, "interview.scorecard_changed", "interview", id, { candidateId: out.candidateId, from: out.from, to: out.to, scoresCleared: out.cleared });
  res.json({ ok: true, changed: out.changed, cleared: out.cleared });
});

// ---------------------------------------------------------------- each candidate's own questions
// The owner, 26 Oct 2026: "I want the interview questions to be different each time for candidates… not to always ask
// AI to regenerate new questions; they should cycle randomly." A role's pack holds more questions than one interview
// asks (content/interviews/pools). Booking draws this candidate's: as many of each kind per part as the pack asks, at
// random from those asked least in the role's recent interviews, knock-outs always. Instant, no AI. Kept as the
// interview's own scorecard (origin 'generated', one series per interview): HR can read and edit it, or draw again.

type Pack = InterviewTemplate & { round?: string; level?: string };
const RECENT = 12;

/** The role's pack in use for a scorecard: itself, or the one this interview's own questions were drawn from. */
async function packFor(cl: Runner, templateId: number): Promise<{ id: number; body: Pack } | null> {
  const t = (await cl.query<{ id: number; origin: string; active: boolean; based_on: number | null; series: string | null; body: Pack }>(
    "select id, origin, active, based_on, series, body from interview_templates where id = $1",
    [templateId],
  )).rows[0];
  if (!t) return null;
  if (t.origin !== "generated") {
    if (t.active || !t.series) return { id: t.id, body: t.body };
    // a version since replaced (a booking left on it, e.g. started before the new one came): the role's pack in use now
    const now = (await cl.query<{ id: number; body: Pack }>(
      "select id, body from interview_templates where series = $1 and active and origin <> 'generated' order by id desc limit 1",
      [t.series],
    )).rows[0];
    return now ?? { id: t.id, body: t.body };
  }
  if (!t.based_on) return null;
  // the series' version in use now, so a pool added since is drawn from
  const now = (await cl.query<{ id: number; body: Pack }>(
    `select id, body from interview_templates where series = (select series from interview_templates where id = $1) and active
      order by id desc limit 1`,
    [t.based_on],
  )).rows[0];
  return now ?? (await cl.query<{ id: number; body: Pack }>("select id, body from interview_templates where id = $1", [t.based_on])).rows[0] ?? null;
}

/**
 * Draw this interview's questions from its role's pack and put them on it. Nothing happens for a pack without pools
 * (everyone is asked all of it, as before). Scores already given go only when `replace` (kept in the history).
 */
export async function drawQuestions(cl: Runner, interviewId: number, by: number, replace = false): Promise<{ drawn: boolean; reason?: string }> {
  const i = (await cl.query<{ status: string; template_id: number; scores: Record<string, unknown>; candidate_id: number }>(
    "select status, template_id, scores, candidate_id from interviews where id = $1 for update",
    [interviewId],
  )).rows[0];
  if (!i) throw new HttpError(404, "Interview not found");
  if (i.status === "completed") throw new HttpError(409, "This interview is completed, so its questions stay as the record.");
  if (i.status === "cancelled") throw new HttpError(409, "This interview was cancelled.");
  if (Object.keys(i.scores ?? {}).length && !replace) throw new HttpError(409, "Scoring has started. New questions clear the scores given so far.", { scored: true });
  const pack = await packFor(cl, i.template_id);
  if (!pack) throw new HttpError(409, "The role's scorecard these came from has gone. Choose one with Change scorecard.");
  if (!Array.isArray(pack.body?.parts) || !pack.body.parts.some((p) => p.draw)) return { drawn: false, reason: "pack" };
  // how often each question was asked in this role's recent interviews (this one's own draw included, so it moves on)
  const { rows: recent } = await cl.query<{ body: InterviewTemplate }>(
    `select t.body from interview_templates t where t.origin = 'generated'
        and t.based_on in (select id from interview_templates where series = (select series from interview_templates where id = $1))
      order by t.id desc limit ${RECENT}`,
    [pack.id],
  );
  const used = new Map<string, number>();
  for (const r of recent) for (const p of r.body.parts) for (const q of p.questions) used.set(`${p.code}:${q.code}`, (used.get(`${p.code}:${q.code}`) ?? 0) + 1);
  // the candidate's own questions from the AI open it (22 Nov 2026), in place of any drawn that ask the same thing
  const body = withCandidatePart(drawScorecard(pack.body, used), await candidateAiQuestions(cl, i.candidate_id)) as Pack;
  delete (body as { version?: number }).version;
  body.knockoutRule = knockoutRuleFor(body.parts);
  body.totalMinutes = body.parts.reduce((n, p) => n + (p.minutes || 0), 0);
  const hash = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 16);
  const series = `interview-${interviewId}`;
  const t = await cl.query<{ id: number }>(
    `insert into interview_templates (role_slug, key, title, body, content_hash, series, origin, edited_by, based_on, active)
     select role_slug, $2, title, $3, $4, $5, 'generated', $6, id, true from interview_templates where id = $1 returning id`,
    [pack.id, `drawn-${interviewId}-${Date.now()}`, JSON.stringify(body), hash, series, by],
  );
  await cl.query("update interview_templates set active = false where series = $1 and id <> $2", [series, t.rows[0].id]);
  await switchScorecard(cl, interviewId, t.rows[0].id, by);
  return { drawn: true };
}

/**
 * The AI's questions for this candidate, strongest first: the summary's (when there is one), then the CV reading's with
 * its "not on the CV" ones; each with the points to listen for when HR's list has the same question with them.
 */
export async function candidateAiQuestions(cl: Runner, candidateId: number): Promise<CandidateQuestion[]> {
  type Q = { question?: string; why?: string; requirement?: string };
  const p = (await cl.query<{ p: { summary?: unknown; interviewQuestions?: Q[]; cv?: { interviewQuestions?: Q[]; suitability?: { requirements?: { status?: string; question?: string; requirement?: string }[] } } } | null }>(
    "select ai_profile as p from candidates where id = $1 and anonymised_at is null",
    [candidateId],
  )).rows[0]?.p;
  if (!p) return [];
  const points = new Map(
    (await cl.query<{ text: string; expect: string[] | null }>("select text, expect from candidate_questions where candidate_id = $1 and expect is not null", [candidateId])).rows.map(
      (r) => [sameQuestion(r.text), Array.isArray(r.expect) ? r.expect : []],
    ),
  );
  const make = (x: Q, source: CandidateQuestion["source"]): CandidateQuestion | null => {
    const question = typeof x?.question === "string" ? x.question.trim() : "";
    if (!question) return null;
    const why = typeof x.why === "string" && x.why.trim() ? x.why.trim() : typeof x.requirement === "string" && x.requirement.trim() ? `Not shown on the CV: ${x.requirement.trim()}` : undefined;
    return { question, ...(why ? { why } : {}), ...(points.get(sameQuestion(question))?.length ? { points: points.get(sameQuestion(question)) } : {}), source };
  };
  const summary = p.summary ? (p.interviewQuestions ?? []) : [];
  const cv = [
    ...(p.cv?.interviewQuestions ?? []),
    ...(p.cv?.suitability?.requirements ?? []).filter((r) => r?.status === "gap" || r?.status === "not_evidenced").map((r) => ({ question: r.question, requirement: r.requirement })),
  ];
  return [...summary.map((x) => make(x, "summary")), ...cv.map((x) => make(x, "cv"))].filter((x): x is CandidateQuestion => !!x);
}

/**
 * A newer CV reading or AI summary (22 Nov 2026): the candidate's questions put in (or rebuilt) on each booked or started
 * interview nobody has scored yet, as its own scorecard. A pack asked in full gets its own copy for it.
 */
export async function integrateCandidateQuestions(cl: Runner, interviewId: number, by: number | null, opts: { onlyIfMissing?: boolean } = {}) {
  const i = (await cl.query<{ status: string; scores: Record<string, unknown> | null; candidate_id: number; template_id: number }>(
    "select status, scores, candidate_id, template_id from interviews where id = $1 for update",
    [interviewId],
  )).rows[0];
  if (!i || !(i.status === "scheduled" || i.status === "in_progress") || Object.keys(i.scores ?? {}).length) return false;
  const t = (await cl.query<{ id: number; origin: string; based_on: number | null; body: Pack }>("select id, origin, based_on, body from interview_templates where id = $1", [i.template_id])).rows[0];
  if (!t || !Array.isArray(t.body?.parts)) return false;
  // decided under the interview's lock, so two people opening it at once put the part in once
  if (opts.onlyIfMissing && t.body.parts.some((p) => p.candidate)) return false;
  const next = withCandidatePart(t.body, await candidateAiQuestions(cl, i.candidate_id)) as Pack;
  if (JSON.stringify(next) === JSON.stringify(t.body)) return false;
  const series = `interview-${interviewId}`;
  const hash = crypto.createHash("sha256").update(JSON.stringify(next)).digest("hex").slice(0, 16);
  const made = await cl.query<{ id: number }>(
    `insert into interview_templates (role_slug, key, title, body, content_hash, series, origin, edited_by, based_on, active)
     select role_slug, $2, title, $3, $4, $5, 'generated', $6, $7, true from interview_templates where id = $1 returning id`,
    [t.id, `cv-${interviewId}-${Date.now()}`, JSON.stringify(next), hash, series, by, t.origin === "generated" ? t.based_on : t.id],
  );
  await cl.query("update interview_templates set active = false where series = $1 and id <> $2", [series, made.rows[0]!.id]);
  await switchScorecard(cl, interviewId, made.rows[0]!.id, by ?? 0);
  return true;
}

/** Every booked or started interview of the candidate nobody has scored: their questions brought up to date. */
export async function refreshCandidateQuestions(candidateId: number, by: number | null) {
  const { rows } = await q<{ id: number }>("select id from interviews where candidate_id = $1 and status in ('scheduled','in_progress') and scores = '{}'::jsonb", [candidateId]);
  for (const r of rows) {
    await tx((cl) => integrateCandidateQuestions(cl, r.id, by)).catch((e) => console.warn("Candidate questions not put in the scorecard", (e as Error).message));
    void fillCandidateLookFors(r.id, by);
  }
}

/**
 * With AI on: what a strong answer covers, as look-fors, for the "From the CV" questions that have none (the owner, 22
 * Nov 2026: "the full scorecard with look-fors"), so they're scored like the pack's: ticked U or P as they're heard.
 * Written into the interview's own scorecard; never changes a score.
 */
export async function fillCandidateLookFors(
  interviewId: number,
  by: number | null,
  opts: { expect?: (role: string, questions: string[]) => Promise<string[][]> } = {},
) {
  if (!opts.expect && !aiEnabled()) return;
  try {
    const t = await one<{ id: number; body: Pack; role: string | null; status: string }>(
      `select t.id, t.body, coalesce(v.title, r.title) as role, i.status from interviews i join interview_templates t on t.id = i.template_id
         join candidates c on c.id = i.candidate_id left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
        where i.id = $1 and t.origin = 'generated'`,
      [interviewId],
    );
    const part = t?.body?.parts?.find((p) => p.candidate);
    if (!t || !part || !(t.status === "scheduled" || t.status === "in_progress")) return;
    const todo = part.questions.filter((x) => !x.lookFors.length);
    if (!todo.length) return;
    const expect = opts.expect ?? (async (role: string, qs: string[]) => (await import("../ai/expect.js")).expectedAnswers(role, qs, { userId: by }));
    const points = await expect(t.role ?? "the role", todo.map((x) => x.ask));
    // read again: only the questions still without look-fors, on the scorecard still in use
    await tx(async (cl) => {
      const now = (await cl.query<{ body: Pack }>("select t.body from interviews i join interview_templates t on t.id = i.template_id where i.id = $1 and t.id = $2 for update of t", [interviewId, t.id])).rows[0];
      const p = now?.body?.parts?.find((x) => x.candidate);
      if (!now || !p) return;
      todo.forEach((x, i) => {
        const q = p.questions.find((y) => y.code === x.code && y.ask === x.ask && !y.lookFors.length);
        if (q && points[i]?.length) q.lookFors = points[i]!.map((text) => ({ text }));
      });
      await cl.query("update interview_templates set body = $2 where id = $1", [t.id, JSON.stringify(now.body)]);
    });
  } catch (e) {
    console.warn("Look-fors for the candidate's questions not written", (e as Error).message);
  }
}

/**
 * An interview still on its role's whole pack (booked before the pack had pools, moved to a new version of it, or given
 * it with Change scorecard) gets its own questions before anyone scores it, rather than the whole pool.
 */
export async function ensureDrawn(cl: Runner, interviewId: number, by: number): Promise<boolean> {
  const r = (await cl.query<{ status: string; fresh: boolean; origin: string; template_id: number }>(
    `select i.status, i.scores = '{}'::jsonb as fresh, t.origin, i.template_id
       from interviews i join interview_templates t on t.id = i.template_id where i.id = $1`,
    [interviewId],
  )).rows[0];
  if (!r || !r.fresh || !(r.status === "scheduled" || r.status === "in_progress")) return false;
  let drawn = false;
  if (r.origin !== "generated") {
    // the role's pack in use now decides, so an interview left on an older version without pools is drawn too
    const pack = await packFor(cl, r.template_id);
    if (Array.isArray(pack?.body?.parts) && pack.body.parts.some((p) => p.draw)) drawn = (await drawQuestions(cl, interviewId, by)).drawn;
  }
  // the AI's questions on a scorecard without them: booked before 22 Nov 2026, or given a pack with Change scorecard
  const put = await integrateCandidateQuestions(cl, interviewId, by, { onlyIfMissing: true });
  return put || drawn;
}

/** New questions for one interview (before it's completed): drawn again from the role's pool. */
interviewsRouter.post("/:id/new-questions", async (req, res) => {
  requireScheduler(req, "Only HR can give an interview new questions.");
  const id = idParam(req);
  const b = parse(z.object({ replaceScores: z.boolean().optional() }), req.body ?? {});
  const c = await one<{ anonymised_at: string | null }>("select c.anonymised_at from interviews i join candidates c on c.id = i.candidate_id where i.id = $1", [id]);
  if (!c) throw new HttpError(404, "Interview not found");
  if (c.anonymised_at) throw new HttpError(410, "This applicant's information was removed under POPIA.");
  const out = await tx((cl) => drawQuestions(cl, id, req.user!.id, !!b.replaceScores));
  if (!out.drawn) throw new HttpError(409, "This role's scorecard has one set of questions for now, so there's nothing to draw from yet.");
  void fillCandidateLookFors(id, req.user!.id);
  await audit(req, "interview.new_questions", "interview", id, { replaceScores: !!b.replaceScores });
  res.json({ ok: true });
});

/** New questions for every booked interview nobody has scored yet. */
interviewsRouter.post("/new-questions", async (req, res) => {
  requireScheduler(req, "Only HR can give interviews new questions.");
  const { rows } = await q<{ id: number }>(
    `select i.id from interviews i join candidates c on c.id = i.candidate_id
      where i.status = 'scheduled' and i.scores = '{}'::jsonb and c.anonymised_at is null order by i.scheduled_at nulls last, i.id`,
  );
  let count = 0;
  for (const r of rows) if ((await tx((cl) => drawQuestions(cl, r.id, req.user!.id))).drawn) count += 1;
  await audit(req, "interview.new_questions_all", "interview", null, { count });
  res.json({ count });
});

// Start an interview now (scorecard opens straight away), or book one for later with scheduledAt.
interviewsRouter.post("/", async (req, res) => {
  const b = parse(
    z.object({
      candidateId: z.number().int().positive(),
      templateId: z.number().int().positive(),
      interviewDate: dateField.optional(),
      interviewers: z.string().trim().max(300).optional(),
      scheduledAt: whenSchema.optional(),
      durationMin: z.number().int().min(10).max(480).optional(),
      location: z.string().trim().max(300).optional(),
      mode: modeSchema.optional(),
      platform: platformSchema,
      kind: z.enum(KINDS).optional(),
    }),
    req.body,
  );
  // a walk-in interview moves the candidate on just like a booked one: HR's call either way
  requireScheduler(req, "Only HR can book or open a new interview. Ask HR to book it; you can then start it from Interviews.");
  const cand = await one<{ id: number }>("select id from candidates where id = $1", [b.candidateId]);
  if (!cand) throw new HttpError(404, "Candidate not found");
  const tpl = await one<{ id: number }>("select id from interview_templates where id = $1", [b.templateId]);
  if (!tpl) throw new HttpError(400, "Choose an interview scorecard.");
  // after a completed interview, the next one is the second interview (harder questions) unless HR says otherwise
  const kind =
    b.kind ?? ((await one("select 1 from interviews where candidate_id = $1 and status = 'completed' limit 1", [b.candidateId])) ? "second" : "first");
  const scheduled = !!b.scheduledAt;
  checkOnline(b.mode, b.location);
  const mode = b.mode ?? (/^https?:\/\//i.test(b.location ?? "") ? "online" : "in_person");
  const r = await tx(async (c) => {
    // One booking at a time (the owner, 15 Oct 2026: booking again to change the day left the old one in Upcoming
    // too). Locked per candidate, so two quick taps can't both get through.
    await c.query("select pg_advisory_xact_lock(hashtext('interview-booking'), $1)", [b.candidateId]);
    const booked = (await c.query<{ id: number; scheduled_at: Date }>(
      "select id, scheduled_at from interviews where candidate_id = $1 and status = 'scheduled' order by scheduled_at nulls last limit 1",
      [b.candidateId],
    )).rows[0];
    if (booked) {
      const when = booked.scheduled_at ? `for ${saWhen(booked.scheduled_at)}` : "already";
      throw new HttpError(
        409,
        scheduled
          ? `They have an interview booked ${when}. To change the day or time, use Reschedule on that interview.`
          : `They have an interview booked ${when}. Use Start scorecard on that one.`,
        { interviewId: booked.id },
      );
    }
    const made = (await c.query<{ id: number }>(
      `insert into interviews (candidate_id, template_id, interview_date, interviewers, created_by, status, scheduled_at, duration_min, location, kind, mode, platform)
       values ($1,$2,coalesce($3::date, ($6::timestamptz at time zone 'Africa/Johannesburg')::date, (now() at time zone 'Africa/Johannesburg')::date),$4,$5,$7,$6,coalesce($8,60),nullif($9,''),$10,$11,nullif($12,'')) returning id`,
      [
        b.candidateId,
        b.templateId,
        b.interviewDate || null,
        b.interviewers ?? null,
        req.user!.id,
        b.scheduledAt ?? null,
        scheduled ? "scheduled" : "in_progress",
        b.durationMin ?? null,
        b.location ?? "",
        kind,
        mode,
        mode === "online" ? (b.platform ?? "") : "",
      ],
    )).rows[0];
    // this candidate's own questions, drawn from the role's pool (instant; a pack without pools is asked in full), and
    // the AI's questions from their CV and summary opening it
    const drawn = await drawQuestions(c, made.id, req.user!.id);
    if (!drawn.drawn) await integrateCandidateQuestions(c, made.id, req.user!.id);
    return made;
  });
  const stage = kind === "second" ? "second_interview" : "interview_scheduled";
  await moveStage(b.candidateId, stage, {
    automatic: true,
    by: req.user!.id,
    note: scheduled ? `${KIND_LABEL[kind]} booked (#${r!.id})` : `Interview #${r!.id} opened`,
  });
  await audit(req, scheduled ? "interview.scheduled" : "interview.started", "interview", r!.id, { candidateId: b.candidateId, scheduledAt: b.scheduledAt, kind });
  // the AI's look-fors for the candidate's own questions, written meanwhile
  void fillCandidateLookFors(r!.id, req.user!.id);
  res.json({ id: r!.id });
});

// A booked interview is starting: the scorecard opens for scoring.
interviewsRouter.post("/:id/start", async (req, res) => {
  const id = idParam(req);
  const i = await one<{ status: string }>("select status from interviews where id = $1", [id]);
  if (!i) throw new HttpError(404, "Interview not found");
  if (i.status === "cancelled") throw new HttpError(409, "This interview was cancelled. Schedule a new one instead.");
  if (i.status === "scheduled") {
    // the day in South Africa, not the server's (UTC): an interview started at 01:00 is today's
    await q("update interviews set status = 'in_progress', interview_date = (now() at time zone 'Africa/Johannesburg')::date, updated_at = now() where id = $1", [id]);
    await audit(req, "interview.started", "interview", id);
  }
  res.json({ ok: true });
});

interviewsRouter.post("/:id/reschedule", async (req, res) => {
  requireScheduler(req);
  const id = idParam(req);
  const b = parse(
    z.object({
      scheduledAt: whenSchema,
      durationMin: z.number().int().min(10).max(480).optional(),
      location: z.string().trim().max(300).optional(),
      mode: modeSchema.optional(),
      platform: platformSchema,
      interviewers: z.string().trim().max(300).optional(),
    }),
    req.body,
  );
  const i = await one<{ status: string; scheduled_at: string | null }>("select status, scheduled_at from interviews where id = $1", [id]);
  if (!i) throw new HttpError(404, "Interview not found");
  if (i.status !== "scheduled") throw new HttpError(409, "Only an interview that hasn't started can be moved.");
  checkOnline(b.mode, b.location);
  await q(
    `update interviews set scheduled_at = $2, interview_date = ($2::timestamptz at time zone 'Africa/Johannesburg')::date,
            duration_min = coalesce($3, duration_min), location = coalesce(nullif($4, ''), location), interviewers = coalesce($5, interviewers),
            mode = coalesce($6, mode), platform = case when coalesce($6, mode) = 'online' then coalesce($7, platform) else null end, updated_at = now()
      where id = $1`,
    [id, b.scheduledAt, b.durationMin ?? null, b.location ?? null, b.interviewers ?? null, b.mode ?? null, b.platform ?? null],
  );
  await audit(req, "interview.rescheduled", "interview", id, { from: i.scheduled_at, to: b.scheduledAt });
  res.json({ ok: true });
});

interviewsRouter.post("/:id/cancel", async (req, res) => {
  requireScheduler(req);
  const id = idParam(req);
  const b = parse(z.object({ reason: z.string().trim().min(2, "Say briefly why it was cancelled").max(500) }), req.body);
  const i = await one<{ status: string }>("select status from interviews where id = $1", [id]);
  if (!i) throw new HttpError(404, "Interview not found");
  if (i.status === "completed") throw new HttpError(409, "This interview is already completed.");
  if (i.status !== "cancelled") {
    await q("update interviews set status = 'cancelled', cancelled_at = now(), cancel_reason = $2, updated_at = now() where id = $1", [id, b.reason]);
    // links shared with interviewers stop with it
    await revokeInterviewLinks(id);
    await audit(req, "interview.cancelled", "interview", id, { reason: b.reason });
  }
  res.json({ ok: true });
});

// AI follow-ups for one scorecard question while it's being scored (the owner, 25 Oct 2026). Suggestions only: the
// interviewer adds the ones they want to the candidate's questions; nothing here touches the score.
const followUpLimiter = rateLimiter(20, 10 * 60_000);
interviewsRouter.post("/:id/followups", async (req, res) => {
  const id = idParam(req);
  // the question's scoring as the screen has it now (notes typed a moment ago may not be saved yet)
  const b = parse(z.object({ code: z.string().max(40), current: scoreSchema.optional() }), req.body);
  if (!aiEnabled()) throw new HttpError(503, "AI features are off. An administrator needs to add ANTHROPIC_API_KEY in Render (see AI Features).");
  if (!followUpLimiter(`u${req.user!.id}`)) throw new HttpError(429, "That's a lot of suggestions at once. Try again in a few minutes.");
  const i = await one<{ template: InterviewTemplate; scores: Record<string, QuestionScore> | null; role_title: string | null; status: string; anonymised_at: string | null }>(
    `select t.body as template, i.scores, i.status, coalesce(v.title, r.title, t.title) as role_title, c.anonymised_at
       from interviews i join interview_templates t on t.id = i.template_id join candidates c on c.id = i.candidate_id
       left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id where i.id = $1`,
    [id],
  );
  if (!i) throw new HttpError(404, "Interview not found");
  if (i.anonymised_at) throw new HttpError(410, "This applicant's information was removed under POPIA.");
  const question = i.template.parts.flatMap((p) => p.questions).find((x) => x.code === b.code);
  if (!question) throw new HttpError(404, "That question isn't on this scorecard.");
  const s = b.current ?? i.scores?.[b.code];
  const heard = (n: number) => (s?.ticks?.[n] === "U" ? "unprompted" : s?.ticks?.[n] === "P" ? "after a probe" : "not yet");
  const followUps = await suggestFollowUps(
    {
      role: i.role_title ?? "the role",
      question: { title: question.title, ask: question.ask, readAloud: question.readAloud, probes: [...(question.probes ?? []), ...(question.followUps ?? [])] },
      lookFors: question.lookFors.map((l, n) => ({ text: l.text, heard: heard(n) })),
      redFlags: question.redFlags,
      notes: s?.notes,
      score: s?.score,
    },
    { userId: req.user!.id },
  );
  await audit(req, "interview.ai_followups", "interview", id, { code: b.code, count: followUps.length });
  res.json({ followUps });
});

interviewsRouter.get("/:id", async (req, res) => {
  const id = idParam(req);
  if (await tx((cl) => ensureDrawn(cl, id, req.user!.id))) void fillCandidateLookFors(id, req.user!.id);
  const i = await one(
    `select i.*, c.first_name, c.last_name, c.stage as candidate_stage, t.body as template, t.title as template_title,
            t.body->>'level' as level, t.origin as scorecard_origin
       from interviews i join candidates c on c.id = i.candidate_id join interview_templates t on t.id = i.template_id where i.id = $1`,
    [id],
  );
  if (!i) throw new HttpError(404, "Interview not found");
  res.json({ interview: i });
});

const scoreSchema = z.object({
  score: z.number().int().min(1).max(5).optional(),
  ticks: z.record(z.string(), z.enum(["U", "P"])).optional(),
  keyRows: z.array(z.number().int().min(0)).optional(),
  redFlags: z.array(z.number().int().min(0)).optional(),
  knockout: z.boolean().optional(),
  notes: z.string().max(5000).optional(),
});

interviewsRouter.put("/:id", async (req, res) => {
  const id = idParam(req);
  const b = parse(
    z.object({
      scores: z.record(z.string(), scoreSchema),
      notes: z.string().max(20000).optional(),
      interviewers: z.string().max(300).optional(),
      interviewDate: dateField.optional(),
      status: z.enum(["in_progress", "completed"]).optional(),
      // only the questions scored since the screen's last save: two interviewers scoring at once both keep theirs
      merge: z.boolean().optional(),
      // the notes as the screen last had them: notes someone wrote meanwhile are kept as well
      notesWas: z.string().max(20000).nullable().optional(),
    }),
    req.body,
  );
  const out = await tx(async (cl) => {
    const i = (
      await cl.query<{ template: InterviewTemplate; status: string; candidate_id: number; scores: unknown; notes: string | null; result: { total?: number | null; decision?: string | null } | null }>(
        "select t.body as template, i.status, i.candidate_id, i.scores, i.notes, i.result from interviews i join interview_templates t on t.id = i.template_id where i.id = $1 for update of i",
        [id],
      )
    ).rows[0];
    if (!i) throw new HttpError(404, "Interview not found");
    if (i.status === "cancelled") throw new HttpError(409, "This interview was cancelled, so it can't be scored.");
    // a finished scorecard is a record: only HR can correct or reopen it, and every change is kept
    if (i.status === "completed" && !isScheduler(req))
      throw new HttpError(409, "This interview is completed, so its scores are locked. Ask HR to correct them if something needs changing.");
    const scores = (b.merge ? { ...((i.scores ?? {}) as Record<string, QuestionScore>), ...b.scores } : b.scores) as Record<string, QuestionScore>;
    const notes = b.notes !== undefined && b.notesWas !== undefined ? mergeNotes(i.notes, b.notes, b.notesWas) : { notes: b.notes, merged: false };
    const result = computeInterview(i.template, scores);
    // scoring a booked interview means it has started
    const status = b.status ?? (i.status === "scheduled" ? "in_progress" : null);
    await cl.query(
      `update interviews set scores = $2, notes = coalesce($3, notes), interviewers = coalesce($4, interviewers),
              interview_date = coalesce($5::date, interview_date), status = coalesce($6, status), result = $7, updated_at = now(),
              completed_at = case when $6 = 'completed' then coalesce(completed_at, now()) when $6 = 'in_progress' then null else completed_at end
        where id = $1`,
      [id, JSON.stringify(scores), notes.notes ?? null, b.interviewers ?? null, b.interviewDate || null, status, JSON.stringify(result)],
    );
    return { i, scores, notes: notes.notes ?? i.notes, notesMerged: notes.merged, result };
  });
  const { i, result } = out;
  if (b.status === "completed" && i.status !== "completed") {
    await moveStage(i.candidate_id, "interview_completed", { automatic: true, by: req.user!.id, note: `Interview #${id} completed: ${result.total ?? "—"}% (${result.decision ?? "no decision"})` });
    await audit(req, "interview.completed", "interview", id, { total: result.total, decision: result.decision });
  }
  if (i.status === "completed") {
    const before = { scores: i.scores ?? {}, notes: i.notes ?? null, total: i.result?.total ?? null, decision: i.result?.decision ?? null };
    const after = { scores: out.scores, notes: out.notes ?? null, total: result.total ?? null, decision: result.decision ?? null };
    const reopened = b.status === "in_progress";
    if (reopened || !sameJson(before.scores, after.scores) || before.notes !== after.notes) {
      // the earlier scorecard is kept (sealed, like other change history) so a correction never loses it
      await q("insert into record_changes (entity, entity_id, field, old_enc, new_enc, sensitive, by_user) values ('interview',$1,'scorecard',$2,$3,false,$4)", [
        id,
        seal(before),
        seal(after),
        req.user!.id,
      ]);
      await audit(req, reopened ? "interview.reopened" : "interview.rescored", "interview", id, {
        candidateId: i.candidate_id,
        fromTotal: before.total,
        toTotal: after.total,
        fromDecision: before.decision,
        toDecision: after.decision,
      });
    }
  }
  res.json({ result, ...(b.merge ? { scores: out.scores, notes: out.notes, notesMerged: out.notesMerged } : {}) });
});
