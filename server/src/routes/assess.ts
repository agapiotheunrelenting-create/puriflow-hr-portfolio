// Staff endpoints for roles (test setup) and the question bank.
import { Router } from "express";
import { z } from "zod";
import { DEFAULT_PASS, STANDARD_BLUEPRINT, type Blueprint, type QuestionBody, type Section } from "../../../shared/assess.js";
import { COMPETENCIES } from "../../../shared/stages.js";
import type pg from "pg";
import { one, q, tx } from "../db.js";
import { assertFresh, assertUnchanged, sinceField, wasField } from "../fresh.js";
import { HttpError, idParam, parse } from "../http.js";
import { requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { reviewItem } from "../assess/view.js";
import { instantiate, POOL_WHERE } from "../assess/paper.js";
import { validateQuestion } from "../content/validate.js";

export const assessRouter = Router();

/** Postgres unique violation → a readable 409 instead of a 500. */
async function unique<T>(fn: () => Promise<T>, message: string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new HttpError(409, message);
    throw e;
  }
}

// ---------------------------------------------------------------- roles

type RoleRow = { id: number; slug: string; title: string; blueprint: Blueprint; pool: Record<Section, number> | null };

assessRouter.get("/roles", requireCap("assess", "recruit", "interview", "team"), async (_req, res) => {
  // pool = what a paper for the role is drawn from (its own questions plus general ones); own/general split it
  const { rows } = await q<RoleRow & Record<string, unknown>>(
    `select r.*,
            (select count(*)::int from questions qq where ${POOL_WHERE.replaceAll("$1", "r.slug")}) as question_count,
            (select count(*)::int from questions qq where qq.status = 'active' and qq.stage = 'assessment' and r.slug = any(qq.roles) and qq.scope <> 'general') as own_count,
            (select count(*)::int from questions qq where qq.status = 'active' and qq.stage = 'assessment' and qq.scope = 'general') as general_count,
            (select json_object_agg(section, n) from (select section, count(*)::int n from questions qq where ${POOL_WHERE.replaceAll("$1", "r.slug")} group by section) s) as by_section
       from job_roles r order by r.sort, r.title`,
  );
  const roles = rows.map((r) => {
    const by = (r.by_section ?? {}) as Partial<Record<Section, number>>;
    // sections whose pool can't fill the blueprint: tests would come out short
    const shortfall = (r.blueprint?.sections ?? [])
      .filter((s) => s.count > 0 && (by[s.section] ?? 0) < s.count)
      .map((s) => ({ section: s.section, title: s.title, need: s.count, have: by[s.section] ?? 0 }));
    return { ...r, by_section: by, shortfall };
  });
  res.json({ roles });
});

const band = z.number().min(0).max(100);
const blueprintSchema = z.object({
  durationMin: z.number().int().min(10).max(240),
  sections: z
    .array(
      z.object({
        section: z.enum(["quick", "calc", "scenario"]),
        title: z.string().min(1).max(80),
        count: z.number().int().min(0).max(100),
        weight: z.number().min(0).max(100),
        suggestedMin: z.number().min(0).max(240),
      }),
    )
    .min(1),
  pass: z
    .object({
      // overall: the old single pass mark, kept for tests issued before the recommendation bands
      overall: band.optional(),
      strong: band.default(DEFAULT_PASS.strong),
      recommended: band.default(DEFAULT_PASS.recommended),
      consider: band.default(DEFAULT_PASS.consider),
      review: band.default(DEFAULT_PASS.review),
      scenarioMin: band.default(DEFAULT_PASS.scenarioMin),
    })
    .refine((p) => p.strong >= p.recommended && p.recommended >= p.consider && p.consider >= p.review, {
      message: "Bands must go down in order: Strong ≥ Recommended ≥ Consider ≥ Needs further review",
    })
    .transform((p) => ({ ...p, overall: p.overall ?? p.consider })),
  maxViolations: z.number().int().min(1).max(20),
  remoteExpiryHours: z.number().int().min(1).max(24 * 30),
});

const roleFields = {
  title: z.string().trim().min(2, "Give the position a title").max(120),
  department: z.string().trim().max(120).optional(),
};

assessRouter.put("/roles/:id", requireCap("assess.bank"), async (req, res) => {
  const id = idParam(req);
  // `was`: the setup as the window showed it, so a change someone made meanwhile is never overwritten
  const b = parse(z.object({ ...roleFields, active: z.boolean(), blueprint: blueprintSchema, was: wasField }), req.body);
  const r = await tx(async (cl) => {
    if (b.was) assertUnchanged((await cl.query("select title, department, active, blueprint from job_roles where id = $1 for update", [id])).rows[0], b.was, "This position's setup was changed after you opened it.");
    return cl.query("update job_roles set title = $2, department = $3, active = $4, blueprint = $5 where id = $1", [id, b.title, b.department || null, b.active, JSON.stringify(b.blueprint)]);
  });
  if (!r.rowCount) throw new HttpError(404, "Position not found");
  await audit(req, "role.updated", "job_role", id, { title: b.title, pass: b.blueprint.pass });
  res.json({ ok: true });
});

assessRouter.post("/roles", requireCap("assess.bank"), async (req, res) => {
  const b = parse(z.object({ ...roleFields, blueprint: blueprintSchema.optional() }), req.body);
  const slug = b.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!slug) throw new HttpError(400, "Use letters or numbers in the position title");
  const blueprint = b.blueprint ?? STANDARD_BLUEPRINT;
  const r = await unique(
    () =>
      one<{ id: number }>("insert into job_roles (slug, title, department, blueprint, sort) values ($1,$2,$3,$4,100) returning id", [
        slug,
        b.title,
        b.department || null,
        JSON.stringify(blueprint),
      ]),
    `A position called "${b.title}" already exists. Open it in the list to change it.`,
  );
  await audit(req, "role.created", "job_role", r!.id, { title: b.title });
  res.json({ id: r!.id, slug });
});

// ---------------------------------------------------------------- question bank

const QUESTION_LIST = `
  select id, key, roles, section, type, topic, difficulty, status, origin, updated_at, competency, scope, stage,
         body->>'prompt' as prompt, coalesce((body->>'bluff')::boolean, false) as bluff, (body->>'marks')::numeric as marks,
         (body ? 'knockoutRule') or exists (select 1 from jsonb_array_elements(coalesce(body->'options','[]'::jsonb)) o where (o->>'knockout')::boolean) as has_knockout
    from questions`;

assessRouter.get("/questions", requireCap("assess"), async (req, res) => {
  const f = (k: string) => String(req.query[k] ?? "").trim();
  const status = f("status") || "active";
  const difficulty = Number(f("difficulty")) || 0;
  // role: questions listed for the role plus the general ones every role draws from
  const { rows } = await q(
    `${QUESTION_LIST}
      where ($1 = '' or $1 = any(roles) or scope = 'general')
        and ($2 = '' or section = $2)
        and ($3 = 'all' or status = $3)
        and ($4 = '' or body::text ilike '%' || $4 || '%')
        and ($5 = '' or type = $5)
        and ($6 = '' or ($6 = 'none' and competency is null) or competency = $6)
        and ($7 = 0 or difficulty = $7)
        and ($8 = '' or scope = $8)
        and ($9 = '' or stage = $9)
        and audience = $10
        and ($11 = '' or scope = 'general' or roles && array(select slug from job_roles where department = $11))
      order by section, topic, key limit 1000`,
    // recruitment questions and employee knowledge questions (§18) are separate banks; a department, like a role,
    // lists its roles' questions plus the general ones they all draw from
    [f("role"), f("section"), status, f("q").replace(/[%_\\]/g, (c) => "\\" + c), f("type"), f("competency"), difficulty, f("scope"), f("stage"), f("audience") === "employee" ? "employee" : "candidate", f("department")],
  );
  res.json({ questions: rows, limited: rows.length >= 1000 });
});

assessRouter.get("/questions/:id", requireCap("assess"), async (req, res) => {
  const id = idParam(req);
  const row = await one<{ id: number; body: QuestionBody; status: string; competency: string | null; scope: string; stage: string }>(
    "select id, body, status, origin, updated_at, competency, scope, stage from questions where id = $1",
    [id],
  );
  if (!row) throw new HttpError(404, "Question not found");
  // the columns are the source of truth for filtering; keep the body in step for the editor
  row.body = { ...row.body, scope: (row.scope as QuestionBody["scope"]) ?? "role", stage: (row.stage as QuestionBody["stage"]) ?? "assessment" };
  if (row.competency) row.body.competency = row.competency;
  // a sample of how it looks to a candidate, with answers
  const sample = instantiate(row.id, row.body, Math.floor(Math.random() * 1e9));
  res.json({ question: row, sample: reviewItem(sample) });
});

/** Tidy what the editor sends: trimmed text, defaults for scope and stage, no empty optional fields. */
function normalise(raw: Record<string, unknown>): QuestionBody {
  const b = { ...raw } as QuestionBody & Record<string, unknown>;
  for (const k of ["key", "topic", "prompt", "modelAnswer", "knockoutRule", "source", "competency"] as const)
    if (typeof b[k] === "string") (b as Record<string, unknown>)[k] = (b[k] as string).trim();
  if (!b.competency) delete b.competency;
  if (!b.modelAnswer) delete b.modelAnswer;
  if (!b.knockoutRule) delete b.knockoutRule;
  if (typeof b.marks === "string") b.marks = Number(b.marks);
  if (b.marks == null || b.marks === 0 || Number.isNaN(b.marks)) delete b.marks;
  if (!b.bluff) delete b.bluff;
  b.scope = b.scope === "general" ? "general" : "role";
  b.stage = b.stage || "assessment";
  b.difficulty = Number(b.difficulty);
  if (Array.isArray(b.roles)) b.roles = Array.from(new Set(b.roles.filter((r) => typeof r === "string" && r)));
  if (Array.isArray(b.options))
    b.options = b.options.map((o) => {
      const x: Record<string, unknown> = { text: typeof o?.text === "string" ? o.text.trim() : o?.text };
      if (b.type !== "rank" && o?.correct) x.correct = true;
      if (b.type !== "rank" && o?.knockout) x.knockout = true;
      if (typeof o?.why === "string" && o.why.trim()) x.why = o.why.trim();
      return x as NonNullable<QuestionBody["options"]>[number];
    });
  for (const k of ["lookFors", "redFlags"] as const) if (Array.isArray(b[k])) b[k] = b[k]!.map((x) => String(x).trim()).filter(Boolean);
  return b;
}

async function saveQuestion(id: number | null, body: QuestionBody, status: string, userId: number, cl?: Pick<pg.PoolClient, "query">) {
  const run = (text: string, params: unknown[]) => (cl ? cl.query(text, params) : q(text, params));
  const problems = validateQuestion(body);
  if (problems.length) throw new HttpError(400, problems.map((p) => p.replace(/^[^:]+: /, "")).join("; "));
  const cols = [
    body.key, body.roles, body.section, body.type, body.topic, body.difficulty, JSON.stringify(body), status, userId, body.competency ?? null, body.scope ?? "role", body.stage ?? "assessment",
    body.style ?? null, body.focus ?? null, body.audience === "employee" ? "employee" : "candidate", body.sourceType ?? null, body.sourceRef ?? null,
  ];
  const taken = `A question with the key "${body.key}" already exists. Choose another key.`;
  if (id) {
    const r = await unique(
      () =>
        run(
          `update questions set key = $2, roles = $3, section = $4, type = $5, topic = $6, difficulty = $7, body = $8, status = $9,
                  origin = case when origin = 'seed' then 'edited' else origin end, updated_at = now(), updated_by = $10,
                  competency = $11, scope = $12, stage = $13, style = $14, focus = $15, audience = $16, source_type = $17, source_ref = $18
            where id = $1`,
          [id, ...cols],
        ),
      taken,
    );
    if (!r.rowCount) throw new HttpError(404, "Question not found");
    return id;
  }
  const r = await unique(
    () =>
      one<{ id: number }>(
        `insert into questions (key, roles, section, type, topic, difficulty, body, status, origin, updated_by, competency, scope, stage, style, focus, audience, source_type, source_ref)
         values ($1,$2,$3,$4,$5,$6,$7,$8,'manual',$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id`,
        cols,
      ),
    taken,
  );
  return r!.id;
}

const saveSchema = z.object({ body: z.record(z.string(), z.unknown()), status: z.enum(["active", "draft", "retired"]) });

/** Questions copied from Puriflow Academy lessons change only when the owner approves a new version of the lesson. */
async function assertNotFromAcademy(id: number, cl?: { query: typeof q }) {
  const r = (await (cl ?? { query: q }).query<{ source_type: string | null }>("select source_type from questions where id = $1", [id])).rows[0];
  if (r?.source_type === "academy") throw new HttpError(409, "This question comes from an Academy lesson. Change it in the lesson: HR updates it from there.");
}

assessRouter.put("/questions/:id", requireCap("assess.bank"), async (req, res) => {
  const id = idParam(req);
  // expectedUpdatedAt: when the editor opened the question, so a newer save by someone else is never overwritten
  const { body, status, expectedUpdatedAt } = parse(saveSchema.extend({ expectedUpdatedAt: sinceField }), req.body);
  await tx(async (cl) => {
    const cur = (await cl.query<{ updated_at: Date }>("select updated_at from questions where id = $1 for update", [id])).rows[0];
    if (!cur) throw new HttpError(404, "Question not found");
    await assertNotFromAcademy(id, cl);
    assertFresh(cur.updated_at, expectedUpdatedAt, "This question was changed after you opened it.");
    await saveQuestion(id, normalise(body), status, req.user!.id, cl);
  });
  await audit(req, "question.updated", "question", id, { status });
  res.json({ ok: true });
});

// Retire / re-activate / draft without re-saving the whole question.
assessRouter.patch("/questions/:id", requireCap("assess.bank"), async (req, res) => {
  const id = idParam(req);
  const { status } = parse(z.object({ status: z.enum(["active", "draft", "retired"]) }), req.body);
  await assertNotFromAcademy(id);
  if (status === "active") {
    const row = await one<{ body: QuestionBody }>("select body from questions where id = $1", [id]);
    const problems = row ? validateQuestion(row.body) : [];
    if (problems.length) throw new HttpError(400, `Fix this question before using it: ${problems.map((p) => p.replace(/^[^:]+: /, "")).join("; ")}`);
  }
  const r = await q("update questions set status = $2, updated_at = now(), updated_by = $3 where id = $1", [id, status, req.user!.id]);
  if (!r.rowCount) throw new HttpError(404, "Question not found");
  await audit(req, `question.${status === "retired" ? "retired" : status === "active" ? "activated" : "drafted"}`, "question", id);
  res.json({ ok: true });
});

assessRouter.post("/questions", requireCap("assess.bank"), async (req, res) => {
  const { body, status } = parse(saveSchema, req.body);
  const b = normalise(body);
  if (!b.key) b.key = `custom-${Date.now().toString(36)}`;
  const id = await saveQuestion(null, b, status, req.user!.id);
  await audit(req, "question.created", "question", id, { status });
  res.json({ id, key: b.key });
});

/** Lists for the bank's filters and editor. */
assessRouter.get("/questions-meta", requireCap("assess"), async (_req, res) => {
  const { rows } = await q<{ topic: string; n: number }>("select topic, count(*)::int n from questions group by topic order by topic");
  res.json({ competencies: COMPETENCIES, topics: rows.map((r) => r.topic) });
});
