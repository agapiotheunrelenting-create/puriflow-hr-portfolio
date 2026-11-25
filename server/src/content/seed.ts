// Loads roles, the question banks and interview packs from /content into the
// database. Safe to run on every start: rows are matched by key, and a question
// that staff have edited in the app is never overwritten by the seed file.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ADMIN_BLUEPRINT, ADMIN_TEST_ROLES, HANDS_ON_BLUEPRINT, STANDARD_BLUEPRINT, type QuestionBody } from "../../../shared/assess.js";
import type { Competency } from "../../../shared/stages.js";
import { q } from "../db.js";
import { repoPath } from "../paths.js";
import { validateQuestion } from "./validate.js";
import { mergePool, type QuestionPool } from "../../../shared/interview.js";

export const ROLES = [
  { slug: "operations-manager", title: "Operations Manager", department: "Operations", handsOn: false },
  { slug: "admin-assistant", title: "Admin Assistant (Retail Administrator)", department: "Administration", handsOn: false },
  // front desk, phones, diary, records and admin support (owner, 15 Oct 2026)
  { slug: "admin-receptionist", title: "Admin Assistant / Receptionist", department: "Administration", handsOn: false },
  { slug: "senior-administrator", title: "Senior Administrator", department: "Administration", handsOn: false },
  { slug: "financial-accountant", title: "Financial Accountant", department: "Finance", handsOn: false },
  { slug: "marketing-manager", title: "Marketing Manager", department: "Sales & Marketing", handsOn: false },
  { slug: "inventory-coordinator", title: "Inventory Coordinator", department: "Warehouse & Stock", handsOn: false },
  { slug: "stock-controller", title: "Stock Controller", department: "Warehouse & Stock", handsOn: false },
  { slug: "stock-taker", title: "Stock Taker (Warehouse)", department: "Warehouse & Stock", handsOn: true },
  { slug: "workshop-coordinator", title: "Workshop Coordinator", department: "Technical", handsOn: false },
  { slug: "technician", title: "Water Treatment Technician", department: "Technical", handsOn: true },
  // roles named in the v2 brief; until they have their own questions their tests are drawn from the general ones
  { slug: "store-manager", title: "Store Manager", department: "Retail", handsOn: false },
  { slug: "retail-sales-administrator", title: "Retail Sales Administrator", department: "Sales & Marketing", handsOn: false },
  { slug: "sales-assistant", title: "Sales Assistant (Retail)", department: "Retail", handsOn: true },
  // added for the Academy (owner, 11 Oct 2026); tests are drawn from the general questions until it has its own
  { slug: "driver", title: "Driver", department: "Logistics", handsOn: true },
];

// Starting competency for seeded questions that don't name one, from the topic (calculations are numerical reasoning).
// Only a starting point so score-by-competency means something; staff can change it in the question bank.
const TOPIC_COMPETENCY: Record<string, Competency> = {
  "accountability": "Integrity & accountability",
  "accuracy": "Attention to detail & accuracy",
  "admin systems": "Administration & systems",
  "brand": "Sales & commercial thinking",
  "cash & payments": "Attention to detail & accuracy",
  "communication": "Communication",
  "compliance": "Safety & compliance",
  "conflict": "Conflict resolution",
  "consumer law": "Safety & compliance",
  "cost control": "Sales & commercial thinking",
  "customer": "Customer service",
  "data protection": "Safety & compliance",
  "debtors": "Administration & systems",
  "decisions under pressure": "Judgement & decision-making",
  "delivery & logistics": "Operations & process",
  "integrity": "Integrity & accountability",
  "invoicing & vat": "Administration & systems",
  "labour law": "Leadership & people management",
  "learning": "Adaptability & learning",
  "people management": "Leadership & people management",
  "planning & priorities": "Prioritisation & time management",
  "prioritisation": "Prioritisation & time management",
  "process improvement": "Problem solving",
  "production": "Operations & process",
  "sales": "Sales & commercial thinking",
  "spreadsheets": "Administration & systems",
  "stock control": "Operations & process",
  "water quality": "Safety & compliance",
  "workplace safety": "Safety & compliance",
};

export function inferCompetency(body: Pick<QuestionBody, "section" | "topic" | "competency">): Competency | undefined {
  if (body.competency) return body.competency as Competency;
  if (body.section === "calc") return "Numerical reasoning";
  return TOPIC_COMPETENCY[String(body.topic ?? "").trim().toLowerCase()];
}

/** The body as stored: the file's body plus a starting competency when it has none. */
const withCompetency = (body: QuestionBody): QuestionBody => {
  const c = inferCompetency(body);
  return c && !body.competency ? { ...body, competency: c } : body;
};

const hash = (v: unknown) => crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);

/** The §16/§17/§18 categories kept in their own columns so the question bank can filter on them. */
function taxonomy(b: QuestionBody) {
  return [b.style ?? null, b.focus ?? null, b.audience ?? "candidate", b.sourceType ?? null, b.sourceRef ?? null];
}

export async function seed() {
  let sort = 0;
  for (const r of ROLES) {
    await q(
      `insert into job_roles (slug, title, department, blueprint, sort) values ($1,$2,$3,$4,$5)
       on conflict (slug) do nothing`,
      [r.slug, r.title, r.department, JSON.stringify(r.handsOn ? HANDS_ON_BLUEPRINT : ADMIN_TEST_ROLES.has(r.slug) ? ADMIN_BLUEPRINT : STANDARD_BLUEPRINT), sort++],
    );
  }

  // Recruitment banks (content/questions) and employee knowledge banks (content/knowledge, audience "employee").
  let added = 0;
  let updated = 0;
  let skipped = 0;
  const files = ["content/questions", "content/knowledge"].flatMap((d) => {
    const dir = repoPath(d);
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => x.endsWith(".json")).map((x) => path.join(dir, x)) : [];
  });
  // one read of what is stored, instead of one query per question on every start (there are over a thousand)
  const stored0 = new Map(
    (await q<{ id: number; key: string; origin: string; content_hash: string }>("select id, key, origin, content_hash from questions where key is not null")).rows.map((r) => [r.key, r]),
  );
  for (const fp of files) {
    const f = path.basename(fp);
    let file: { questions: QuestionBody[] };
    try {
      file = JSON.parse(fs.readFileSync(fp, "utf8"));
    } catch (e) {
      console.error(`Could not read ${f}:`, (e as Error).message);
      continue;
    }
    for (const body of file.questions ?? []) {
      const known = stored0.get(body.key);
      if (known && (known.origin !== "seed" || known.content_hash === hash(body))) continue;
      const problems = validateQuestion(body);
      if (problems.length) {
        skipped++;
        console.warn(`Skipping ${body.key}: ${problems.join("; ")}`);
        continue;
      }
      const h = hash(body);
      const stored = withCompetency(body);
      const existing = stored0.get(body.key);
      if (!existing) {
        await q(
          `insert into questions (key, roles, section, type, topic, difficulty, body, origin, content_hash, competency, scope, stage, style, focus, audience, source_type, source_ref, status)
           values ($1,$2,$3,$4,$5,$6,$7,'seed',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) on conflict (key) do nothing`,
          // employee knowledge questions wait for management's approval in the Question bank (spec §18)
          [body.key, body.roles, body.section, body.type, body.topic, body.difficulty, JSON.stringify(stored), h, stored.competency ?? null, body.scope ?? "role", body.stage ?? "assessment", ...taxonomy(body), body.audience === "employee" ? "draft" : "active"],
        );
        added++;
      } else if (existing.origin === "seed" && existing.content_hash !== h) {
        await q(
          `update questions set roles = $2, section = $3, type = $4, topic = $5, difficulty = $6, body = $7, content_hash = $8,
                  competency = $9, scope = $10, stage = $11, style = $12, focus = $13, audience = $14, source_type = $15, source_ref = $16, updated_at = now() where id = $1`,
          [existing.id, body.roles, body.section, body.type, body.topic, body.difficulty, JSON.stringify(stored), h, stored.competency ?? null, body.scope ?? "role", body.stage ?? "assessment", ...taxonomy(body)],
        );
        updated++;
      }
    }
  }
  // Questions from before competencies existed get their starting competency: seeded ones, and ones staff edited or
  // added in the first version (not touched since the update). Staff who later leave a question without one are left alone.
  const { rows: bare } = await q<{ id: number; body: QuestionBody }>(
    `select id, body from questions
      where competency is null
        and (origin = 'seed' or updated_at < (select applied_at from schema_migrations where name = '004_pipeline_ai_contracts.sql'))`,
  );
  for (const r of bare) {
    const c = inferCompetency(r.body);
    if (c) await q("update questions set competency = $2, body = body || jsonb_build_object('competency', $2::text) where id = $1", [r.id, c]);
  }
  if (added || updated || skipped) console.log(`Question bank: ${added} added, ${updated} updated, ${skipped} skipped`);

  const idir = repoPath("content/interviews");
  for (const f of fs.existsSync(idir) ? fs.readdirSync(idir).filter((x) => x.endsWith(".json")) : []) {
    try {
      const pack = JSON.parse(fs.readFileSync(path.join(idir, f), "utf8"));
      // v2026-10-26: more questions than one interview asks, kept beside the pack, so each candidate's differ
      const poolFile = path.join(idir, "pools", f);
      const body = fs.existsSync(poolFile) ? mergePool(pack, JSON.parse(fs.readFileSync(poolFile, "utf8")) as QuestionPool) : pack;
      // a new version of a pack is a new scorecard: interviews already scored keep the version they were scored on.
      // A second-interview pack (round "second", harder questions) is a scorecard of its own beside the first.
      const series = body.round === "second" ? `${body.role}-second` : body.role;
      const key = `${series}-v${Number(body.version) || 1}`;
      const h = hash(body);
      // a scorecard HR edited in the app stays in use: a new standard pack waits until HR chooses it (Use the standard pack)
      const edited = !!(await q("select 1 from interview_templates where series = $1 and origin = 'edited' and active", [series])).rowCount;
      await q(
        `insert into interview_templates (role_slug, key, title, body, content_hash, series, origin, active) values ($1,$2,$3,$4,$5,$6,'seed',$7)
         on conflict (key) do update set title = excluded.title, body = excluded.body, content_hash = excluded.content_hash, series = excluded.series,
                                         active = excluded.active, updated_at = now()
         where interview_templates.content_hash is distinct from excluded.content_hash or interview_templates.active is distinct from excluded.active
            or interview_templates.series is distinct from excluded.series`,
        [body.role, key, body.title, JSON.stringify(body), h, series, !edited],
      );
      if (edited) continue;
      // earlier versions are no longer offered, and a booked interview nobody has scored yet moves to this one
      const older = (
        await q<{ id: number }>("update interview_templates set active = false where role_slug = $1 and key like $2 and key <> $3 and active returning id", [body.role, `${series}-v%`, key])
      ).rows.map((r) => r.id);
      const all = (await q<{ id: number }>("select id from interview_templates where role_slug = $1 and key like $2 and key <> $3", [body.role, `${series}-v%`, key])).rows.map((r) => r.id);
      if (all.length) {
        const moved = await q(
          `update interviews set template_id = (select id from interview_templates where key = $1), updated_at = now()
            where template_id = any($2::int[]) and status = 'scheduled' and scores = '{}'::jsonb`,
          [key, all],
        );
        if (older.length || moved.rowCount) console.log(`Interview pack ${key}: ${older.length} older version(s) retired, ${moved.rowCount ?? 0} booked interview(s) moved to it`);
      }
    } catch (e) {
      console.error(`Could not load interview pack ${f}:`, (e as Error).message);
    }
  }
}
