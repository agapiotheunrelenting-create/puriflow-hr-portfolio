// Assessment templates: generate (AI or from the bank), review, edit, approve, send.
// Generate → Review → Edit → Remove → Add → Approve → Send (spec 11). AI questions are saved as
// drafts and only become active bank questions when HR approves the template.
import { Router } from "express";
import { z } from "zod";
import { STANDARD_BLUEPRINT, type Blueprint, type QuestionBody, type Section } from "../../../shared/assess.js";
import { COMPETENCIES } from "../../../shared/stages.js";
import { one, q, tx } from "../db.js";
import { HttpError, idParam, parse, queryId } from "../http.js";
import { assertFresh, sinceField } from "../fresh.js";
import { can, requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { aiEnabled } from "../ai.js";
import { generateQuestions, GEN_TYPES } from "../ai/assessment.js";
import { candidateView, marksFor, paperFromQuestionIds } from "../assess/paper.js";
import { validateQuestion } from "../content/validate.js";
import { inSectionOrder, pickFromBank, suggestMinutes, type BankRow } from "../assess/templates.js";
import { countOf } from "../../../shared/words.js";

export const templatesRouter = Router();

type Tpl = {
  id: number;
  title: string;
  role_id: number | null;
  vacancy_id: number | null;
  description: string | null;
  question_ids: number[];
  duration_min: number;
  status: "draft" | "approved" | "archived";
  origin: "manual" | "ai";
  ai_notes: string | null;
  generation: Record<string, unknown> | null;
};
type RoleRow = { id: number; slug: string; title: string; department: string | null; blueprint: Blueprint };
type VacRow = { id: number; title: string; role_id: number | null; summary: string | null; duties: string | null; requirements: string | null; seniority: string | null };

const LIST_SQL = `
  select t.id, t.title, t.role_id, t.vacancy_id, t.description, t.duration_min, t.status, t.origin, t.created_at, t.updated_at, t.approved_at,
         r.title as role_title, v.title as vacancy_title, cu.name as created_by_name, au.name as approved_by_name,
         cardinality(t.question_ids) as question_count,
         (select count(*)::int from questions qq where qq.id = any(t.question_ids) and qq.status = 'draft') as draft_questions,
         (select count(*)::int from attempts a where a.template_id = t.id) as sent_count
    from assessment_templates t
    left join job_roles r on r.id = t.role_id left join vacancies v on v.id = t.vacancy_id
    left join users cu on cu.id = t.created_by left join users au on au.id = t.approved_by`;

async function loadTpl(id: number) {
  const t = await one<Tpl>("select * from assessment_templates where id = $1", [id]);
  if (!t) throw new HttpError(404, "Assessment template not found");
  return t;
}

/** Role and vacancy from the request; the vacancy's role is used when no role is given. */
async function resolveRole(roleId?: number | null, vacancyId?: number | null) {
  let vacancy: VacRow | undefined;
  if (vacancyId) {
    vacancy = await one<VacRow>("select id, title, role_id, summary, duties, requirements, seniority from vacancies where id = $1", [vacancyId]);
    if (!vacancy) throw new HttpError(404, "Vacancy not found");
  }
  const rid = roleId ?? vacancy?.role_id ?? null;
  const role = rid ? await one<RoleRow>("select id, slug, title, department, blueprint from job_roles where id = $1", [rid]) : undefined;
  if (rid && !role) throw new HttpError(404, "Role not found");
  return { role, vacancy };
}

async function sectionsOf(ids: number[]) {
  if (!ids.length) return [];
  return (await q<{ id: number; section: string }>("select id, section from questions where id = any($1::int[])", [ids])).rows;
}

async function insertDrafts(bodies: QuestionBody[], userId: number) {
  const ids: number[] = [];
  await tx(async (c) => {
    for (const b of bodies) {
      const r = await c.query<{ id: number }>(
        `insert into questions (key, roles, section, type, topic, difficulty, body, status, origin, competency, scope, stage, updated_by)
         values ($1,$2,$3,$4,$5,$6,$7,'draft','ai',$8,$9,'assessment',$10) on conflict (key) do nothing returning id`,
        [b.key, b.roles, b.section, b.type, b.topic, b.difficulty, JSON.stringify(b), b.competency ?? null, b.scope ?? "role", userId],
      );
      if (r.rows[0]) ids.push(r.rows[0].id);
    }
  });
  return ids;
}

// ---------------------------------------------------------------- list and bank search

templatesRouter.get("/assessment-templates", requireCap("assess"), async (req, res) => {
  const status = String(req.query.status ?? "");
  const role = queryId(req, "role");
  const vacancy = queryId(req, "vacancy");
  const { rows } = await q(
    `${LIST_SQL}
      where (case when $1 = '' then t.status <> 'archived' when $1 = 'all' then true else t.status = $1 end)
        and ($2 = 0 or t.role_id = $2) and ($3 = 0 or t.vacancy_id = $3)
      order by (t.status = 'draft') desc, t.updated_at desc limit 500`,
    [["", "all", "draft", "approved", "archived"].includes(status) ? status : "", role, vacancy],
  );
  const counts = await one(
    `select count(*) filter (where status = 'draft')::int as draft, count(*) filter (where status = 'approved')::int as approved,
            count(*) filter (where status = 'archived')::int as archived from assessment_templates`,
  );
  const roles = (await q("select id, slug, title, active from job_roles order by sort, title")).rows;
  const vacancies = (await q("select id, title, role_id, status, seniority from vacancies order by (status = 'open') desc, updated_at desc limit 200")).rows;
  res.json({ templates: rows, counts, roles, vacancies, aiEnabled: aiEnabled() });
});

/** Questions that can be added to a template: active, for this role or general. */
templatesRouter.get("/assessment-templates/bank", requireCap("assess"), async (req, res) => {
  const roleId = queryId(req, "role");
  const role = roleId ? await one<{ slug: string }>("select slug from job_roles where id = $1", [roleId]) : undefined;
  const section = String(req.query.section ?? "");
  const type = String(req.query.type ?? "");
  const competency = String(req.query.competency ?? "");
  const scope = String(req.query.scope ?? "");
  const search = String(req.query.q ?? "").trim().slice(0, 100);
  const { rows } = await q(
    `select id, key, roles, section, type, topic, difficulty, origin, status, left(body->>'prompt', 400) as prompt,
            coalesce(body->>'competency', competency) as competency, coalesce(body->>'scope', scope) as scope
       from questions
      where status = 'active' and coalesce(body->>'stage', stage) = 'assessment'
        and ($1 = '' or $1 = any(roles) or coalesce(body->>'scope', scope) = 'general')
        and ($2 = '' or section = $2) and ($3 = '' or type = $3)
        and ($4 = '' or coalesce(body->>'competency', competency) = $4)
        and ($5 = '' or coalesce(body->>'scope', scope) = $5)
        and ($6 = '' or body->>'prompt' ilike '%' || $6 || '%' or topic ilike '%' || $6 || '%')
      order by section, topic, key limit 300`,
    [role?.slug ?? "", section, type, competency, scope, search],
  );
  res.json({ questions: rows });
});

// ---------------------------------------------------------------- create

const roleVac = { roleId: z.number().int().positive().nullable().optional(), vacancyId: z.number().int().positive().nullable().optional() };

templatesRouter.post("/assessment-templates", requireCap("assess.bank"), async (req, res) => {
  const b = parse(
    z.object({
      title: z.string().trim().min(2, "Give the template a title").max(160),
      description: z.string().trim().max(2000).optional(),
      durationMin: z.number().int().min(5).max(240).optional(),
      ...roleVac,
    }),
    req.body,
  );
  const { role, vacancy } = await resolveRole(b.roleId, b.vacancyId);
  const r = await one<{ id: number }>(
    `insert into assessment_templates (title, role_id, vacancy_id, description, duration_min, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
    [b.title, role?.id ?? null, vacancy?.id ?? null, b.description || null, b.durationMin ?? role?.blueprint.durationMin ?? 60, req.user!.id],
  );
  await audit(req, "template.created", "assessment_template", r!.id);
  res.json({ id: r!.id });
});

templatesRouter.post("/assessment-templates/from-bank", requireCap("assess.bank"), async (req, res) => {
  const n = z.number().int().min(0).max(40);
  const b = parse(
    z.object({
      title: z.string().trim().max(160).optional(),
      counts: z.object({ quick: n, calc: n, scenario: n }).partial().optional(),
      competencies: z.array(z.enum(COMPETENCIES)).max(8).optional(),
      ...roleVac,
    }),
    req.body,
  );
  const { role, vacancy } = await resolveRole(b.roleId, b.vacancyId);
  if (!role) throw new HttpError(400, "Choose the role (or a vacancy linked to a role) to build from its questions.");
  const fromBlueprint = Object.fromEntries(role.blueprint.sections.map((s) => [s.section, s.count])) as Record<Section, number>;
  const targets = { ...fromBlueprint, ...(b.counts ?? {}) };
  if (!Object.values(targets).some((v) => v > 0)) throw new HttpError(400, "Ask for at least one question.");
  const pool = (
    await q<BankRow>(
      `select id, section, type, topic, coalesce(body->>'competency', competency) as competency, coalesce(body->>'scope', scope) as scope
         from questions where status = 'active' and coalesce(body->>'stage', stage) = 'assessment'
          and ($1 = any(roles) or coalesce(body->>'scope', scope) = 'general')`,
      [role.slug],
    )
  ).rows;
  const picked = pickFromBank(pool, targets, Math.floor(Math.random() * 2 ** 31), b.competencies ?? []);
  if (!picked.ids.length) throw new HttpError(400, `There are no active questions for ${role.title} yet. Add questions in the Question bank, or generate them with AI.`);
  const kinds = (await q<{ type: string; section: string }>("select type, section from questions where id = any($1::int[])", [picked.ids])).rows;
  const r = await one<{ id: number }>(
    `insert into assessment_templates (title, role_id, vacancy_id, question_ids, duration_min, origin, created_by, generation)
     values ($1,$2,$3,$4,$5,'manual',$6,$7) returning id`,
    [
      b.title || `${vacancy?.title ?? role.title} assessment`,
      role.id,
      vacancy?.id ?? null,
      picked.ids,
      suggestMinutes(kinds, role.blueprint),
      req.user!.id,
      JSON.stringify({ source: "bank", counts: targets, competencies: b.competencies ?? [], shortfall: picked.shortfall }),
    ],
  );
  await audit(req, "template.built_from_bank", "assessment_template", r!.id, { questions: picked.ids.length });
  res.json({ id: r!.id, questions: picked.ids.length, shortfall: picked.shortfall });
});

const countN = z.number().int().min(0).max(12);
const generateSchema = z.object({
  ...roleVac,
  templateId: z.number().int().positive().optional(),
  title: z.string().trim().max(160).optional(),
  seniority: z.string().trim().max(60).optional(),
  competencies: z.array(z.enum(COMPETENCIES)).max(8).optional(),
  counts: z.object({ mcq: countN, multi: countN, rank: countN, short: countN, long: countN }).partial(),
  difficulty: z.number().int().min(1).max(3).optional(),
  notes: z.string().trim().max(1500).optional(),
});

templatesRouter.post("/assessment-templates/generate", requireCap("assess.bank"), async (req, res) => {
  const b = parse(generateSchema, req.body);
  if (!aiEnabled()) throw new HttpError(503, "AI features are off, so questions can't be generated. Use “Build from the bank” instead, or ask an administrator to add ANTHROPIC_API_KEY in Render.");
  const total = GEN_TYPES.reduce((s, t) => s + (b.counts[t] ?? 0), 0);
  if (total < 1) throw new HttpError(400, "Ask for at least one question.");
  if (total > 25) throw new HttpError(400, "Ask for 25 questions or fewer at a time.");
  let existing: Tpl | undefined;
  if (b.templateId) {
    existing = await loadTpl(b.templateId);
    if (existing.status !== "draft") throw new HttpError(409, "Questions can only be added to a draft template.");
  }
  const { role, vacancy } = await resolveRole(b.roleId ?? existing?.role_id, b.vacancyId ?? existing?.vacancy_id);
  if (!role) throw new HttpError(400, "Choose the role (or a vacancy linked to a role) the questions are for.");
  const avoid = (
    await q<{ prompt: string }>(
      `select body->>'prompt' as prompt from questions where status <> 'retired' and ($1 = any(roles) or coalesce(body->>'scope', scope) = 'general')
        order by updated_at desc limit 80`,
      [role.slug],
    )
  ).rows.map((r) => r.prompt);
  const input = {
    role: { slug: role.slug, title: role.title, department: role.department },
    vacancy: vacancy ? { title: vacancy.title, summary: vacancy.summary, duties: vacancy.duties, requirements: vacancy.requirements } : null,
    seniority: b.seniority || vacancy?.seniority || "",
    competencies: b.competencies ?? [],
    counts: b.counts,
    difficulty: (b.difficulty ?? 2) as 1 | 2 | 3,
    notes: b.notes,
    avoid,
  };
  const out = await generateQuestions(input, { userId: req.user!.id });
  if (!out.questions.length)
    throw new HttpError(502, `None of the AI's questions passed the checks, so nothing was saved. ${out.dropped.slice(0, 3).join(". ")}. Please try again.`);
  const ids = await insertDrafts(out.questions, req.user!.id);
  const notes = [out.notes, ...out.dropped.map((d) => `Dropped: ${d}`)].filter(Boolean).join("\n");
  const generation = {
    source: "ai",
    roleId: role.id,
    vacancyId: vacancy?.id ?? null,
    seniority: input.seniority,
    competencies: input.competencies,
    counts: input.counts,
    difficulty: input.difficulty,
    notes: input.notes ?? "",
    at: new Date().toISOString(),
    created: ids.length,
    dropped: out.dropped,
  };
  let id: number;
  if (existing) {
    const all = [...existing.question_ids, ...ids];
    await q(
      `update assessment_templates set question_ids = $2, ai_notes = trim(both E'\n' from coalesce(ai_notes, '') || E'\n' || $3), updated_at = now() where id = $1`,
      [existing.id, inSectionOrder(all, await sectionsOf(all)), notes],
    );
    id = existing.id;
  } else {
    const r = await one<{ id: number }>(
      `insert into assessment_templates (title, role_id, vacancy_id, question_ids, duration_min, origin, ai_notes, created_by, generation)
       values ($1,$2,$3,$4,$5,'ai',$6,$7,$8) returning id`,
      [
        b.title || `${vacancy?.title ?? role.title} assessment (AI draft)`,
        role.id,
        vacancy?.id ?? null,
        inSectionOrder(ids, await sectionsOf(ids)),
        suggestMinutes(out.questions, role.blueprint),
        notes || null,
        req.user!.id,
        JSON.stringify(generation),
      ],
    );
    id = r!.id;
  }
  await audit(req, "template.generated", "assessment_template", id, { created: ids.length, dropped: out.dropped.length, added: !!existing });
  res.json({ id, created: ids.length, dropped: out.dropped, notes: out.notes });
});

// ---------------------------------------------------------------- one template

templatesRouter.get("/assessment-templates/:id", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const t = await one(`${LIST_SQL} where t.id = $1`, [id]);
  if (!t) throw new HttpError(404, "Assessment template not found");
  const raw = await loadTpl(id);
  const { rows } = await q<{ id: number; key: string; section: string; type: string; topic: string; difficulty: number; status: string; origin: string; body: QuestionBody; roles: string[] }>(
    `select id, key, section, type, topic, difficulty, status, origin, body, roles, updated_at from questions where id = any($1::int[])`,
    [raw.question_ids],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const questions = raw.question_ids
    .map((qid) => byId.get(qid))
    .filter((r): r is NonNullable<typeof r> => !!r)
    .map((r) => ({ ...r, competency: r.body.competency ?? null, scope: r.body.scope ?? null, marks: marksFor(r.body), problems: r.status === "draft" ? validateQuestion(r.body) : [] }));
  const missing = raw.question_ids.length - questions.length;
  const sends = (
    await q(
      `select a.id, a.status, a.created_at, a.submitted_at, a.review_status, a.outcome, c.id as candidate_id, c.first_name, c.last_name
         from attempts a join candidates c on c.id = a.candidate_id where a.template_id = $1 order by a.created_at desc limit 20`,
      [id],
    )
  ).rows;
  const roles = (await q("select id, slug, title, active, blueprint->'durationMin' as duration_min from job_roles order by sort, title")).rows;
  const roleBlueprint = raw.role_id ? ((await one<{ blueprint: Blueprint }>("select blueprint from job_roles where id = $1", [raw.role_id]))?.blueprint ?? null) : null;
  const vacancies = (await q("select id, title, role_id, status, seniority from vacancies order by (status = 'open') desc, updated_at desc limit 200")).rows;
  res.json({
    template: { ...t, ai_notes: raw.ai_notes, generation: raw.generation },
    questions,
    missing,
    roles,
    vacancies,
    estimateMin: suggestMinutes(questions, roleBlueprint),
    // what the suggestion is based on, so the page can explain a difference from the time allowed
    roleStandard: roleBlueprint ? { questions: roleBlueprint.sections.reduce((n, s) => n + s.count, 0), minutes: roleBlueprint.durationMin } : null,
    sends,
    canEdit: can(req.user, "assess.bank"),
    aiEnabled: aiEnabled(),
  });
});

/** What the candidate will see: one sample draw (numbers and option order change per candidate). */
templatesRouter.get("/assessment-templates/:id/preview", requireCap("assess"), async (req, res) => {
  const t = await loadTpl(idParam(req));
  const role = t.role_id ? await one<RoleRow>("select id, slug, title, department, blueprint from job_roles where id = $1", [t.role_id]) : undefined;
  const paper = await paperFromQuestionIds(t.question_ids, role?.blueprint ?? STANDARD_BLUEPRINT, Math.floor(Math.random() * 2 ** 31), t.duration_min);
  res.json({ title: t.title, role: role?.title ?? null, durationMin: t.duration_min, ...candidateView(paper), shortfall: paper.shortfall ?? null });
});

templatesRouter.put("/assessment-templates/:id", requireCap("assess.bank"), async (req, res) => {
  const id = idParam(req);
  const b = parse(
    z.object({
      title: z.string().trim().min(2, "Give the template a title").max(160).optional(),
      description: z.string().trim().max(2000).nullable().optional(),
      durationMin: z.number().int().min(5).max(240).optional(),
      questionIds: z.array(z.number().int().positive()).max(120).optional(),
      ...roleVac,
      // when the screen last had the template, so a newer save by someone else is never overwritten
      expectedUpdatedAt: sinceField,
    }),
    req.body,
  );
  const t = await loadTpl(id);
  if (t.status === "archived") throw new HttpError(409, "This template is archived. Restore it first.");
  if (b.vacancyId) await resolveRole(null, b.vacancyId);
  if (b.roleId && !(await one("select 1 from job_roles where id = $1", [b.roleId]))) throw new HttpError(404, "Role not found");
  const ids = b.questionIds ? inSectionOrder(b.questionIds, await sectionsOf(b.questionIds)) : t.question_ids;
  if (b.questionIds && ids.length < new Set(b.questionIds).size) throw new HttpError(400, "Some of those questions no longer exist. Reload the page and try again.");
  const roleId = b.roleId === undefined ? t.role_id : b.roleId;
  const changed =
    JSON.stringify(ids) !== JSON.stringify(t.question_ids) || (b.durationMin ?? t.duration_min) !== t.duration_min || roleId !== t.role_id;
  const reopen = t.status === "approved" && changed;
  const removed = t.question_ids.filter((qid) => !ids.includes(qid));
  const { discarded, updatedAt } = await tx(async (c) => {
    const cur = (await c.query<{ updated_at: Date }>("select updated_at from assessment_templates where id = $1 for update", [id])).rows[0];
    assertFresh(cur?.updated_at ?? null, b.expectedUpdatedAt, "This template was changed after you opened it.");
    const saved = await c.query<{ updated_at: Date }>(
      `update assessment_templates set title = $2, description = $3, duration_min = $4, question_ids = $5, role_id = $6, vacancy_id = $7,
              status = $8, approved_by = case when $8 = 'draft' then null else approved_by end, approved_at = case when $8 = 'draft' then null else approved_at end,
              updated_at = now()
        where id = $1 returning updated_at`,
      [
        id,
        b.title ?? t.title,
        b.description === undefined ? t.description : b.description || null,
        b.durationMin ?? t.duration_min,
        ids,
        roleId,
        b.vacancyId === undefined ? t.vacancy_id : b.vacancyId,
        reopen ? "draft" : t.status,
      ],
    );
    const updatedAt = saved.rows[0]?.updated_at ?? null;
    if (!removed.length) return { discarded: 0, updatedAt };
    // An AI draft removed from its only template was never approved into the bank: discard it rather than leave it orphaned.
    const r = await c.query(
      `delete from questions where id = any($1::int[]) and status = 'draft' and origin = 'ai'
          and not exists (select 1 from assessment_templates o where questions.id = any(o.question_ids))`,
      [removed],
    );
    return { discarded: r.rowCount ?? 0, updatedAt };
  });
  await audit(req, "template.updated", "assessment_template", id, {
    questions: ids.length,
    ...(removed.length ? { removed: removed.length } : {}),
    ...(discarded ? { aiDraftsDiscarded: discarded } : {}),
    ...(reopen ? { backToDraft: true } : {}),
  });
  res.json({ ok: true, status: reopen ? "draft" : t.status, reopened: reopen, questionIds: ids, discarded, updatedAt });
});

templatesRouter.post("/assessment-templates/:id/approve", requireCap("assess.bank"), async (req, res) => {
  const id = idParam(req);
  const t = await loadTpl(id);
  if (t.status === "approved") throw new HttpError(409, "This template is already approved.");
  if (t.status === "archived") throw new HttpError(409, "This template is archived. Restore it first.");
  if (!t.role_id) throw new HttpError(400, "Choose the role first: it sets the scoring bands and the position named on the test.");
  if (!t.question_ids.length) throw new HttpError(400, "Add at least one question before approving.");
  const { rows } = await q<{ id: number; status: string; body: QuestionBody }>("select id, status, body from questions where id = any($1::int[])", [t.question_ids]);
  const missing = t.question_ids.length - rows.length;
  if (missing) throw new HttpError(400, `${countOf(missing, "question")} no longer ${missing === 1 ? "exists" : "exist"} in the bank. Remove ${missing === 1 ? "it" : "them"} first.`);
  const pos = (qid: number) => t.question_ids.indexOf(qid) + 1;
  const retired = rows.filter((r) => r.status === "retired");
  if (retired.length) throw new HttpError(400, `Question ${retired.map((r) => pos(r.id)).join(", ")} ${retired.length === 1 ? "has" : "have"} been retired from the bank. Remove or replace ${retired.length === 1 ? "it" : "them"} first.`);
  const broken = rows.filter((r) => r.status === "draft").map((r) => ({ n: pos(r.id), problems: validateQuestion(r.body) })).filter((x) => x.problems.length);
  if (broken.length) throw new HttpError(400, `Question ${broken[0].n} needs fixing first: ${broken[0].problems[0].replace(/^[^:]+:\s*/, "")}`);
  const activated = await tx(async (c) => {
    const r = await c.query(
      `update questions set status = 'active', competency = coalesce(body->>'competency', competency), scope = coalesce(body->>'scope', scope),
              updated_at = now(), updated_by = $2
        where id = any($1::int[]) and status = 'draft'`,
      [t.question_ids, req.user!.id],
    );
    await c.query("update assessment_templates set status = 'approved', approved_by = $2, approved_at = now(), updated_at = now() where id = $1", [id, req.user!.id]);
    return r.rowCount ?? 0;
  });
  await audit(req, "template.approved", "assessment_template", id, { questions: t.question_ids.length, activated });
  res.json({ ok: true, activated });
});

templatesRouter.post("/assessment-templates/:id/archive", requireCap("assess.bank"), async (req, res) => {
  const id = idParam(req);
  await loadTpl(id);
  await q("update assessment_templates set status = 'archived', updated_at = now() where id = $1", [id]);
  await audit(req, "template.archived", "assessment_template", id);
  res.json({ ok: true });
});

templatesRouter.post("/assessment-templates/:id/restore", requireCap("assess.bank"), async (req, res) => {
  const id = idParam(req);
  const t = await loadTpl(id);
  if (t.status !== "archived") throw new HttpError(409, "This template isn't archived.");
  await q("update assessment_templates set status = 'draft', approved_by = null, approved_at = null, updated_at = now() where id = $1", [id]);
  await audit(req, "template.restored", "assessment_template", id);
  res.json({ ok: true, status: "draft" });
});

templatesRouter.post("/assessment-templates/:id/duplicate", requireCap("assess.bank"), async (req, res) => {
  const t = await loadTpl(idParam(req));
  const r = await one<{ id: number }>(
    `insert into assessment_templates (title, role_id, vacancy_id, description, question_ids, duration_min, origin, ai_notes, created_by, generation)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
    [`Copy of ${t.title}`.slice(0, 160), t.role_id, t.vacancy_id, t.description, t.question_ids, t.duration_min, t.origin, t.ai_notes, req.user!.id, t.generation ? JSON.stringify(t.generation) : null],
  );
  await audit(req, "template.duplicated", "assessment_template", r!.id, { from: t.id });
  res.json({ id: r!.id });
});

templatesRouter.delete("/assessment-templates/:id", requireCap("assess.bank"), async (req, res) => {
  const id = idParam(req);
  const t = await loadTpl(id);
  if (t.status !== "draft") throw new HttpError(409, "Only a draft can be deleted. Archive an approved template instead.");
  if (await one("select 1 from attempts where template_id = $1 limit 1", [id])) throw new HttpError(409, "This template has been sent to candidates. Archive it instead.");
  const removed = await tx(async (c) => {
    await c.query("delete from assessment_templates where id = $1", [id]);
    // AI drafts that only this template used would otherwise clutter the bank
    const r = await c.query(
      `delete from questions where id = any($1::int[]) and status = 'draft' and origin = 'ai'
          and not exists (select 1 from assessment_templates o where questions.id = any(o.question_ids))`,
      [t.question_ids],
    );
    return r.rowCount ?? 0;
  });
  await audit(req, "template.deleted", "assessment_template", id, { title: t.title, draftQuestionsRemoved: removed });
  res.json({ ok: true });
});
