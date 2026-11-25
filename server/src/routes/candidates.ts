// Staff endpoints for candidates (list, detail, add, edit, stage).
import { Router } from "express";
import { z } from "zod";
import { STAGE_IDS, canonicalStage, stageLabel } from "../../../shared/stages.js";
import { reasonRequired } from "../../../shared/next-action.js";
import { candidateRows, closeOff, isClosedOff, moveStage, startHistory, withNext } from "../pipeline.js";
import { ensureDrawn, fillCandidateLookFors, switchScorecard } from "./interviews.js";
import { one, q, tx } from "../db.js";
import { assertUnchanged, wasField } from "../fresh.js";
import { seal, unseal } from "../crypto.js";
import { HttpError, idParam, parse, queryId } from "../http.js";
import { can, mayUnlock, requireCap, type SessionUser } from "../auth.js";
import { audit } from "../audit.js";
import { deleteCandidate } from "./recruit.js";
import { config } from "../config.js";
import { publicBase } from "../address.js";
import { saIdProblem } from "../../../shared/said.js";

export const candidatesRouter = Router();

/** A stage from the request; a page still open from the first version may send its old ids, which are mapped. */
const stageField = z.preprocess((v) => (typeof v === "string" ? canonicalStage(v) : v), z.enum(STAGE_IDS));

const HIRE_ONLY =
  "Hiring creates the employee file, so it is done with “Hire: create employee file” on the candidate's page once the offer is accepted. That also moves them to Hired.";

// ---------------------------------------------------------------- candidates

const candidateSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().max(160).optional().default(""),
  phone: z.string().trim().max(40).optional().default(""),
  roleId: z.number().int().positive().nullable().optional(),
  vacancyId: z.number().int().positive().nullable().optional(),
  stage: stageField.optional(),
  source: z.string().trim().max(80).optional().default(""),
  notes: z.string().max(5000).optional(),
  details: z.record(z.string(), z.string().max(500)).optional(),
  idNumber: z.string().trim().max(40).optional(),
  address: z.string().trim().max(300).optional(),
});

/**
 * An ID number is a protected detail: added or changed only by a role that may see it. Typing one in shows nothing,
 * so it doesn't need the session unlocked; seeing it does (the owner, 15 Oct 2026).
 */
function idAllowed(user: SessionUser | undefined, idNumber: string | undefined) {
  if (idNumber !== undefined && !mayUnlock(user)) throw new HttpError(403, "Only Directors and HR Managers can add or change ID numbers.");
  // a 13-digit SA ID with a typo in it is caught before it is saved (the owner, 5 Nov 2026)
  const problem = saIdProblem(idNumber);
  if (problem) throw new HttpError(400, `ID number: ${problem}`);
}

/** The vacancy a candidate is being linked to, and the role it is for. */
async function vacancyFor(id: number | null | undefined) {
  if (!id) return null;
  const v = await one<{ id: number; role_id: number | null }>("select id, role_id from vacancies where id = $1", [id]);
  if (!v) throw new HttpError(400, "That vacancy no longer exists.");
  return v;
}

candidatesRouter.get("/candidates", requireCap("recruit", "assess", "interview"), async (req, res) => {
  const rows = await candidateRows({
    search: String(req.query.q ?? "").trim(),
    archived: req.query.archived === "1",
    vacancyId: queryId(req, "vacancy") || undefined,
    open: req.query.open === "1",
  });
  res.json({ candidates: rows });
});

candidatesRouter.post("/candidates", requireCap("recruit.manage", "assess"), async (req, res) => {
  const b = parse(candidateSchema, req.body);
  if (b.stage === "hired") throw new HttpError(409, HIRE_ONLY);
  idAllowed(req.user, b.idNumber);
  const v = await vacancyFor(b.vacancyId);
  const r = await one<{ id: number; stage: string }>(
    `insert into candidates (first_name, last_name, email, phone, role_id, vacancy_id, stage, source, notes, details, created_by, id_number_enc, address_enc)
     values ($1,$2,nullif($3,''),nullif($4,''),$5,$6,coalesce($7,'shortlisted'),nullif($8,''),$9,$10,$11,$12,$13) returning id, stage`,
    [
      b.firstName,
      b.lastName,
      b.email,
      b.phone,
      b.roleId ?? v?.role_id ?? null,
      v?.id ?? null,
      b.stage ?? null,
      b.source,
      b.notes ?? null,
      JSON.stringify(b.details ?? {}),
      req.user!.id,
      b.idNumber ? seal(b.idNumber) : null,
      b.address ? seal(b.address) : null,
    ],
  );
  await startHistory(r!.id, r!.stage, req.user!.id, "Added by staff");
  await audit(req, "candidate.created", "candidate", r!.id, { vacancyId: v?.id ?? null });
  res.json({ id: r!.id });
});

candidatesRouter.get("/candidates/:id", requireCap("recruit", "assess", "interview"), async (req, res) => {
  const id = idParam(req);
  const c = await one(
    `select c.*, r.title as role_title, r.slug as role_slug, v.title as vacancy_title, v.status as vacancy_status
       from candidates c left join job_roles r on r.id = c.role_id left join vacancies v on v.id = c.vacancy_id where c.id = $1`,
    [id],
  );
  if (!c) throw new HttpError(404, "Candidate not found");
  // the ID number needs the role and an unlocked session; everyone else sees that one exists
  const seesId = can(req.user, "sensitive");
  const idNumber = seesId ? unseal<string>(c.id_number_enc) : c.id_number_enc ? "•••••••••••••" : null;
  const idViewed = seesId && !!c.id_number_enc;
  delete c.id_number_enc;
  // their address is contact information like the cell number: shown to whoever sees the candidate, sealed at rest
  c.address = unseal<string>(c.address_enc);
  delete c.address_enc;
  // an access code lets anyone start (or use up) the assessment, so only people who send assessments see it
  const seesCodes = can(req.user, "assess");
  const attempts = (
    await q(
      `select a.id, a.code, a.mode, a.status, a.expires_at, a.started_at, a.submitted_at, a.submit_reason, a.result, a.created_at, a.sent_at,
              a.violation_count, a.duration_min, a.review_status, a.outcome, a.confirmed_at, a.vacancy_id,
              a.ai_report->>'recommendation' as ai_recommendation, r.title as role_title
         from attempts a join job_roles r on r.id = a.role_id where a.candidate_id = $1 order by a.created_at desc`,
      [id],
    )
  ).rows.map((a) => (seesCodes ? a : { ...a, code: null }));
  const interviews = (
    await q(
      `select i.id, i.status, i.interview_date, i.interviewers, i.result, i.scheduled_at, i.location, i.mode, i.platform, i.duration_min, i.kind,
              i.cancel_reason, i.cancelled_at, i.completed_at, i.template_id, i.created_at, t.title as template_title, t.role_slug as template_role,
              (select count(*)::int from jsonb_object_keys(i.scores)) as scored
         from interviews i join interview_templates t on t.id = i.template_id where i.candidate_id = $1
        order by coalesce(i.scheduled_at, i.created_at) desc`,
      [id],
    )
  ).rows;
  const documents = (
    await q(
      // theirs, and once hired the ones that moved with them to the employee file (one copy: the owner, 16 Nov 2026)
      `select id, category, filename, mime, size, sensitive, uploaded_at, owner_type from documents
        where (owner_type = 'candidate' and owner_id = $1) or from_candidate = $1 order by uploaded_at desc`,
      [id],
    )
  ).rows.filter((d) => (!d.sensitive || can(req.user, "sensitive")) && (d.owner_type === "candidate" || can(req.user, "team")));
  // referees' phone numbers and emails are for the people who call them (as in Elara)
  const seesRefereeContact = can(req.user, "recruit.manage") || can(req.user, "assess");
  const references = (
    await q(
      `select x.id, x.referee_name, x.referee_company, x.relationship, x.phone, x.email, x.status, x.answers, x.rating, x.recommend, x.notes,
              x.checked_at, x.created_at, u.name as checked_by_name
         from reference_checks x left join users u on u.id = x.checked_by where x.candidate_id = $1 order by x.created_at`,
      [id],
    )
  ).rows.map((x) => (seesRefereeContact ? x : { ...x, phone: null, email: null }));
  const notes = (
    await q(
      `select n.id, n.body, n.at, u.name as by_name from candidate_notes n left join users u on u.id = n.by_user
        where n.candidate_id = $1 order by n.at desc limit 300`,
      [id],
    )
  ).rows;
  const messages = (
    await q(
      `select m.id, m.channel, m.template, m.subject, m.body, m.at, u.name as by_name from candidate_messages m left join users u on u.id = m.by_user
        where m.candidate_id = $1 order by m.at desc limit 100`,
      [id],
    )
  ).rows;
  const history = (
    await q(
      `select h.id, h.from_stage, h.to_stage, h.at, h.automatic, h.note, u.name as by_name
         from candidate_stage_history h left join users u on u.id = h.by_user where h.candidate_id = $1 order by h.at desc, h.id desc`,
      [id],
    )
  ).rows;
  const employee = await one<{ id: number }>("select id from employees where candidate_id = $1", [id]);
  // the same "next action" the board and lists show
  const lastAttempt = attempts[0];
  const live = interviews.find((i) => i.status === "in_progress") ??
    [...interviews].filter((i) => i.status === "scheduled").sort((a, b) => +new Date(a.scheduled_at) - +new Date(b.scheduled_at))[0] ??
    interviews[0];
  const [row] = withNext([
    {
      ...c,
      cv_summary: null,
      last_test: lastAttempt
        ? {
            id: lastAttempt.id,
            status: lastAttempt.status,
            decision: lastAttempt.result?.decision ?? null,
            overall: lastAttempt.result?.overall ?? null,
            recommendation: null,
            mode: lastAttempt.mode,
            reviewStatus: lastAttempt.review_status,
            outcome: lastAttempt.outcome,
            expiresAt: lastAttempt.expires_at,
            pendingManual: Number(lastAttempt.result?.pendingManual ?? 0),
          }
        : null,
      last_result: null,
      last_interview: live ? { id: live.id, status: live.status, scheduledAt: live.scheduled_at, kind: live.kind, location: live.location, total: null, decision: null } : null,
      refs_total: references.length,
      refs_pending: references.filter((r) => r.status === "pending").length,
    },
  ]);
  if (idViewed) await audit(req, "candidate.viewed_sensitive", "candidate", id);
  res.json({
    candidate: { ...c, id_number: idNumber },
    next: row.next,
    daysInStage: row.days_in_stage,
    overdue: row.overdue,
    attempts,
    interviews,
    documents,
    references,
    notes,
    messages,
    history,
    employeeId: employee?.id ?? null,
    publicUrl: publicBase(),
  });
});

/**
 * Several candidates moved at once (the owner, 17 Nov 2026: "bulk select and bulk reject … if the AI has already read
 * them and the reading is poor matches"): each as a move on its own page would be (history, interviews and tests
 * closed off, audit). Anyone hired, already there, or needing a reason that wasn't given is skipped and said.
 */
candidatesRouter.post("/candidates/bulk-stage", requireCap("recruit.manage"), async (req, res) => {
  const b = parse(
    z.object({
      ids: z.array(z.number().int().positive()).min(1, "Choose the candidates.").max(200),
      stage: stageField,
      note: z.string().trim().max(500).optional(),
    }),
    req.body,
  );
  if (b.stage === "hired") throw new HttpError(400, HIRE_ONLY);
  if (reasonRequired(b.stage) && (b.note ?? "").length < 3) throw new HttpError(400, `Give a short reason for moving them to ${stageLabel(b.stage)}. It is kept in each candidate's history.`);
  const rows = (
    await q<{ id: number; first_name: string; last_name: string; stage: string; hired: boolean; anonymised_at: string | null }>(
      `select c.id, c.first_name, c.last_name, c.stage, c.anonymised_at,
              exists (select 1 from employees e where e.candidate_id = c.id) as hired
         from candidates c where c.id = any($1)`,
      [[...new Set(b.ids)]],
    )
  ).rows;
  const moved: { id: number; name: string; stage: string }[] = [];
  const skipped: { id: number; name: string; why: string }[] = [];
  for (const id of new Set(b.ids)) {
    const c = rows.find((r) => r.id === id);
    const name = c ? `${c.first_name} ${c.last_name}`.trim() : `#${id}`;
    if (!c || c.anonymised_at) skipped.push({ id, name, why: "not found" });
    else if (c.hired || c.stage === "hired") skipped.push({ id, name, why: "hired" });
    else if (canonicalStage(c.stage) === b.stage) skipped.push({ id, name, why: `already ${stageLabel(b.stage).toLowerCase()}` });
    else {
      const stage = await moveStage(id, b.stage, { by: req.user!.id, note: b.note || null });
      if (stage && isClosedOff(stage)) await closeOff(id, `Candidate moved to ${stageLabel(stage)}`).catch((e) => console.error("closing off failed", id, (e as Error).message));
      await audit(req, "candidate.updated", "candidate", id, { fields: ["stage"], stage: b.stage, bulk: true });
      moved.push({ id, name, stage: stage ?? b.stage });
    }
  }
  res.json({ moved, skipped });
});

candidatesRouter.patch("/candidates/:id", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  // No defaults here: a field that isn't sent must stay as it is.
  const b = parse(
    z.object({
      firstName: z.string().trim().min(1).max(80).optional(),
      lastName: z.string().trim().min(1).max(80).optional(),
      email: z.string().trim().max(160).optional(),
      phone: z.string().trim().max(40).optional(),
      roleId: z.number().int().positive().nullable().optional(),
      vacancyId: z.number().int().positive().nullable().optional(),
      stage: stageField.optional(),
      stageNote: z.string().trim().max(500).optional(),
      source: z.string().trim().max(80).optional(),
      notes: z.string().max(5000).optional(),
      details: z.record(z.string(), z.string().max(2000)).optional(),
      // "" clears it
      idNumber: z.string().trim().max(40).optional(),
      address: z.string().trim().max(300).optional(),
      archived: z.boolean().optional(),
      keepOnFile: z.boolean().optional(),
      // a new role: their booked or started interview takes the new role's scorecard (the old one is cleared)
      switchScorecard: z.boolean().optional(),
      // what the details form showed for each field it changes (first_name, details.qualification…)
      was: wasField,
    }),
    req.body,
  );
  const before = await one<{ id: number; role_id: number | null; vacancy_id: number | null; stage: string }>(
    "select id, role_id, vacancy_id, stage from candidates where id = $1",
    [id],
  );
  if (!before) throw new HttpError(404, "Candidate not found");
  idAllowed(req.user, b.idNumber);
  // only someone with an employee file already (moved back by mistake) can be put back at Hired by hand
  if (b.stage === "hired" && before.stage !== "hired" && !(await one("select 1 from employees where candidate_id = $1", [id])))
    throw new HttpError(409, HIRE_ONLY);
  // closing someone off keeps the reason (withdrawn, offer declined, assessment unsuccessful); for a rejection it's
  // optional (the owner, 17 Nov 2026)
  if (b.stage && b.stage !== before.stage && reasonRequired(b.stage) && (b.stageNote ?? "").length < 3)
    throw new HttpError(400, `Give a short reason for moving them to ${stageLabel(b.stage)}. It is kept in the candidate's history.`);

  const sets: string[] = [];
  const params: unknown[] = [id];
  const set = (col: string, value: unknown, expr = "$?") => {
    params.push(value);
    sets.push(`${col} = ${expr.replace("$?", `$${params.length}`)}`);
  };
  if (b.firstName !== undefined) set("first_name", b.firstName);
  if (b.lastName !== undefined) set("last_name", b.lastName);
  if (b.email !== undefined) set("email", b.email, "nullif($?, '')");
  if (b.phone !== undefined) set("phone", b.phone, "nullif($?, '')");
  if (b.source !== undefined) set("source", b.source, "nullif($?, '')");
  if (b.notes !== undefined) set("notes", b.notes);
  if (b.details !== undefined) set("details", JSON.stringify(b.details), "details || $?::jsonb");
  if (b.idNumber !== undefined) set("id_number_enc", b.idNumber ? seal(b.idNumber) : null);
  if (b.address !== undefined) set("address_enc", b.address ? seal(b.address) : null);
  if (b.archived !== undefined) set("archived", b.archived);
  if (b.keepOnFile !== undefined) set("keep_on_file", b.keepOnFile);
  if (b.vacancyId !== undefined) {
    const v = await vacancyFor(b.vacancyId);
    set("vacancy_id", v?.id ?? null);
    // a new vacancy brings its role along, unless a role was chosen at the same time
    if (b.roleId === undefined && v?.role_id) set("role_id", v.role_id);
  }
  if (b.roleId !== undefined) set("role_id", b.roleId);
  const scorecards = { switched: 0, cleared: 0, missing: false };
  const putIn: number[] = [];
  if (sets.length)
    await tx(async (cl) => {
      if (b.was) {
        const row = (await cl.query("select first_name, last_name, email, phone, source, details, address_enc from candidates where id = $1 for update", [id])).rows[0];
        if (row) row.address = unseal<string>(row.address_enc) ?? "";
        assertUnchanged(row, b.was, "These details were changed after you opened them.");
      }
      await cl.query(`update candidates set ${sets.join(", ")}, updated_at = now() where id = $1`, params);
      if (!b.switchScorecard) return;
      const now = (await cl.query<{ role_id: number | null; slug: string | null }>("select c.role_id, r.slug from candidates c left join job_roles r on r.id = c.role_id where c.id = $1", [id])).rows[0];
      if (!now?.slug || now.role_id === before.role_id) return;
      const open = (
        await cl.query<{ id: number; role_slug: string | null }>(
          "select i.id, t.role_slug from interviews i join interview_templates t on t.id = i.template_id where i.candidate_id = $1 and i.status in ('scheduled', 'in_progress')",
          [id],
        )
      ).rows.filter((r) => r.role_slug !== now.slug);
      if (!open.length) return;
      const tpl = (await cl.query<{ id: number }>("select id from interview_templates where role_slug = $1 and active and origin <> 'generated' order by id limit 1", [now.slug])).rows[0];
      if (!tpl) return void (scorecards.missing = true);
      for (const r of open) {
        const o = await switchScorecard(cl, r.id, tpl.id, req.user!.id);
        if (await ensureDrawn(cl, r.id, req.user!.id)) putIn.push(r.id);
        if (o.changed) (scorecards.switched++, (scorecards.cleared += o.cleared));
      }
    });

  for (const i of putIn) void fillCandidateLookFors(i, req.user!.id);
  let stage: string | null = null;
  let cancelled = { interviews: 0, tests: 0 };
  if (b.stage) {
    stage = await moveStage(id, b.stage, { by: req.user!.id, note: b.stageNote || null });
    // the move itself is done: a failure here is logged rather than reported as a failed move
    if (stage && stage !== before.stage && isClosedOff(stage))
      cancelled = await closeOff(id, `Candidate moved to ${stageLabel(stage)}`).catch((e) => (console.error("closing off failed", id, (e as Error).message), cancelled));
  }
  await audit(req, "candidate.updated", "candidate", id, {
    // which fields changed, never their values (the ID number is protected)
    fields: Object.keys(b).filter((k) => k !== "stageNote" && k !== "was"),
    stage: b.stage,
    ...(b.stageNote ? { reason: b.stageNote } : {}),
    ...(b.vacancyId !== undefined ? { vacancyFrom: before.vacancy_id, vacancyTo: b.vacancyId } : {}),
    ...(cancelled.interviews || cancelled.tests ? { cancelled } : {}),
    ...(scorecards.switched ? { scorecardsSwitched: scorecards.switched, scoresCleared: scorecards.cleared } : {}),
  });
  res.json({ ok: true, stage, cancelled, scorecards });
});

/** Delete a candidate for good (a test entry, or a POPIA request to erase them). Not once they have an employee file. */
candidatesRouter.delete("/candidates/:id", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const c = await one<{ stage: string; is_demo: boolean }>("select stage, is_demo from candidates where id = $1", [id]);
  if (!c) throw new HttpError(404, "Candidate not found");
  if (await one("select 1 from employees where candidate_id = $1", [id]))
    throw new HttpError(409, "They have an employee file, so their hiring record is kept with it.");
  await deleteCandidate(id);
  await audit(req, "candidate.deleted", "candidate", id, { stage: c.stage, demo: c.is_demo });
  res.json({ ok: true });
});
