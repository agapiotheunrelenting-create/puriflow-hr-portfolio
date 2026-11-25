// Vacancies, adverts (generate → HR edits → approve → post), the public careers page,
// applications, and the AI view of a candidate (CV analysis and summary).
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { one, q, tx } from "../db.js";
import { HttpError, idParam, parse, rateLimiter } from "../http.js";
import { RELOAD, assertUnchanged, wasField } from "../fresh.js";
import { can, requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { config } from "../config.js";
import { publicBase } from "../address.js";
import { aiEnabled } from "../ai.js";
import {
  SENIORITY,
  advertChanged,
  applyAdvertEdit,
  hasAdvert,
  mergeScreening,
  pushHistory,
  templateAdverts,
  writeAdvert,
  type AdvertVersion,
  type StoredAdvert,
} from "../ai/adverts.js";
import type { AiProfile } from "../ai/cv.js";
import { summariseCandidate, type SummaryInput } from "../ai/summary.js";
import { gapQuestions, type GapRow } from "../ai/gapquestions.js";
import { MANUAL_READS_PER_DAY, manualReadsToday, queueOnUpload, readStoredDocument, vacancyContext } from "../ai/cvqueue.js";
import multer from "multer";
import { ALLOWED_MIME, saveDocument, sniffMime } from "../documents.js";
import { moveStage, startHistory } from "../pipeline.js";
import { CLOSED_STAGES, STAGES, stageLabel } from "../../../shared/stages.js";
import { phoneKey } from "../../../shared/next-action.js";
import { parseYears } from "../../../shared/adverts.js";
import { KEEP_ON_FILE_MONTHS } from "../../../shared/popia.js";
import { saToday } from "../../../shared/sa-time.js";
import { dateField } from "../team/letters.js";
import { emailEnabled, sendEmail } from "../email.js";
import { fillMessage } from "../../../shared/messages.js";
import { autoMessages, savedText } from "./messages.js";

export const recruitRouter = Router();
export const careersRouter = Router();

const AI_OFF = "AI features are off. An administrator needs to add ANTHROPIC_API_KEY in Render (see AI Features).";
const SENIORITY_IDS = Object.keys(SENIORITY) as [string, ...string[]];

const vacancySchema = z.object({
  roleId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().min(2).max(140),
  location: z.string().trim().max(140).optional().default(""),
  employmentType: z.string().trim().max(60).optional().default("Permanent, full-time"),
  seniority: z.enum(SENIORITY_IDS).nullable().optional(),
  department: z.string().trim().max(120).optional(),
  salary: z.string().trim().max(120).optional().default(""),
  closingDate: dateField.optional().nullable(),
  summary: z.string().max(4000).optional().default(""),
  duties: z.string().max(6000).optional().default(""),
  requirements: z.string().max(6000).optional().default(""),
  benefits: z.string().max(3000).optional().default(""),
  screening: z.array(z.string().trim().min(3).max(300)).max(8).optional().default([]),
  status: z.enum(["draft", "open", "closed"]).optional(),
  minExperienceYears: z.number().int().min(1).max(40).nullable().optional(),
  applyEmail: z.union([z.literal(""), z.string().trim().email("Enter a valid email address for applications, or leave it empty").max(160)]).optional(),
});

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);

const baseUrl = (req: { protocol: string; get: (h: string) => string | undefined }) => publicBase() || `${req.protocol}://${req.get("host")}`;

const advertState = (v: { adverts: StoredAdvert | null; advert_approved_at: string | null; advert_stale_fields?: string[] | null }) =>
  !hasAdvert(v.adverts) ? "none" : v.advert_stale_fields?.length ? "outdated" : v.advert_approved_at ? "approved" : "draft";

/** The vacancy details an advert is written from, by what people call them. */
const ADVERT_FIELDS: [string, string][] = [
  ["title", "Title"],
  ["role_id", "Role"],
  ["location", "Location"],
  ["employment_type", "Employment type"],
  ["seniority", "Seniority"],
  ["department", "Department"],
  ["salary", "Salary"],
  ["closing_date", "Closing date"],
  ["summary", "Summary"],
  ["duties", "Duties"],
  ["requirements", "Requirements"],
  ["benefits", "Benefits"],
  ["min_experience_years", "Minimum experience"],
  ["apply_email", "Application email"],
  ["screening", "Application questions"],
];

/** Which of those changed between two versions of the vacancy. */
export function advertFieldsChanged(before: Record<string, unknown>, after: Record<string, unknown>) {
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || (!a && !b);
  return ADVERT_FIELDS.filter(([k]) => !same(before[k], after[k])).map(([, label]) => label);
}

recruitRouter.get("/vacancies", requireCap("recruit"), async (_req, res) => {
  const { rows } = await q(
    `select v.*, r.title as role_title,
            (select count(*)::int from candidates c where c.vacancy_id = v.id) as applicants,
            (select count(*)::int from candidates c where c.vacancy_id = v.id and c.stage = 'new') as new_applicants,
            (select json_object_agg(src, n) from (select coalesce(c.source,'Direct') src, count(*)::int n from candidates c where c.vacancy_id = v.id group by 1) s) as by_source
       from vacancies v left join job_roles r on r.id = v.role_id order by (v.status = 'open') desc, v.updated_at desc`,
  );
  res.json({
    vacancies: rows.map(({ advert_history: _h, adverts, ...v }) => ({ ...v, advert_state: advertState({ adverts, advert_approved_at: v.advert_approved_at, advert_stale_fields: v.advert_stale_fields }) })),
  });
});

recruitRouter.get("/vacancies/:id", requireCap("recruit"), async (req, res) => {
  const v = await one(
    `select v.*, r.title as role_title, r.department as role_department, r.duties as role_duties, u.name as advert_approved_by_name,
            (select count(*)::int from candidates c where c.vacancy_id = v.id) as applicants
       from vacancies v left join job_roles r on r.id = v.role_id left join users u on u.id = v.advert_approved_by where v.id = $1`,
    [idParam(req)],
  );
  if (!v) throw new HttpError(404, "Vacancy not found");
  res.json({ vacancy: { ...v, advert_state: advertState(v) }, applyUrl: `${baseUrl(req)}/careers/${v.slug}`, aiEnabled: aiEnabled(), seniorityOptions: SENIORITY });
});

/** Opening a vacancy whose closing date has passed would show it open here and closed on the careers page. */
const PAST_CLOSING = "The closing date has passed: choose a later one, or save it as closed.";

recruitRouter.post("/vacancies", requireCap("recruit.manage"), async (req, res) => {
  const b = parse(vacancySchema, req.body);
  if (b.status === "open" && b.closingDate && b.closingDate < saToday()) throw new HttpError(400, PAST_CLOSING);
  let slug = slugify(b.title);
  for (let i = 2; await one("select 1 from vacancies where slug = $1", [slug]); i++) slug = `${slugify(b.title)}-${i}`;
  const r = await one<{ id: number }>(
    `insert into vacancies (role_id, title, slug, location, employment_type, salary, closing_date, summary, duties, requirements, benefits, screening, status, created_by, seniority, department, min_experience_years, apply_email)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,coalesce($13,'draft'),$14,$15,nullif($16,''),$17,nullif($18,'')) returning id`,
    [
      b.roleId ?? null,
      b.title,
      slug,
      b.location,
      b.employmentType,
      b.salary,
      b.closingDate || null,
      b.summary,
      b.duties,
      b.requirements,
      b.benefits,
      JSON.stringify(b.screening),
      b.status ?? null,
      req.user!.id,
      b.seniority ?? null,
      b.department ?? "",
      b.minExperienceYears ?? null,
      b.applyEmail ?? "",
    ],
  );
  await audit(req, "vacancy.created", "vacancy", r!.id);
  res.json({ id: r!.id });
});

recruitRouter.put("/vacancies/:id", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const b = parse(vacancySchema, req.body);
  // what the form showed when editing began: a change someone made meanwhile is never overwritten
  const { was } = parse(z.object({ was: wasField }), req.body);
  const r = await tx(async (cl) => {
    const cur = (await cl.query<Record<string, unknown> & { status: string; closing_date: string | null }>("select * from vacancies where id = $1 for update", [id])).rows[0];
    if (was) assertUnchanged(cur, was, "This vacancy was changed after you opened it.");
    // only when someone chooses a past date or reopens with one: an open vacancy that simply reached its date still edits
    const status = b.status ?? cur?.status;
    const closing = b.closingDate || null;
    if (cur && status === "open" && closing && closing < saToday() && (closing !== cur.closing_date || cur.status !== "open")) throw new HttpError(400, PAST_CLOSING);
    const done = await cl.query(
    `update vacancies set role_id = $2, title = $3, location = $4, employment_type = $5, salary = $6, closing_date = $7, summary = $8,
            duties = $9, requirements = $10, benefits = $11, screening = $12, status = coalesce($13, status),
            seniority = case when $14 then $15 else seniority end, department = case when $16 then nullif($17,'') else department end,
            min_experience_years = case when $18 then $19 else min_experience_years end, apply_email = case when $20 then nullif($21,'') else apply_email end,
            updated_at = now() where id = $1 returning *`,
    [
      id,
      b.roleId ?? null,
      b.title,
      b.location,
      b.employmentType,
      b.salary,
      b.closingDate || null,
      b.summary,
      b.duties,
      b.requirements,
      b.benefits,
      JSON.stringify(b.screening),
      b.status ?? null,
      b.seniority !== undefined,
      b.seniority ?? null,
      b.department !== undefined,
      b.department ?? "",
      b.minExperienceYears !== undefined,
      b.minExperienceYears ?? null,
      b.applyEmail !== undefined,
      b.applyEmail ?? "",
    ],
    );
    // an advert written from the details it no longer matches: say what changed, until it's updated or kept
    const after = done.rows[0] as Record<string, unknown> | undefined;
    const changed = cur && after && hasAdvert(cur.adverts as StoredAdvert | null) ? advertFieldsChanged(cur, after) : [];
    if (changed.length)
      await cl.query(
        `update vacancies set advert_stale_fields = (select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from jsonb_array_elements_text(advert_stale_fields || $2::jsonb) x)
          where id = $1`,
        [id, JSON.stringify(changed)],
      );
    return { rowCount: done.rowCount, changed };
  });
  if (!r.rowCount) throw new HttpError(404, "Vacancy not found");
  await audit(req, "vacancy.updated", "vacancy", id, { status: b.status, ...(r.changed.length ? { advertOutdated: r.changed } : {}) });
  res.json({ ok: true, advertOutdated: r.changed });
});

// ---------------------------------------------------------------- adverts: generate → edit → approve

type Vac = {
  id: number;
  title: string;
  slug: string;
  role_id: number | null;
  location: string | null;
  employment_type: string | null;
  salary: string | null;
  closing_date: string | null;
  summary: string | null;
  duties: string | null;
  requirements: string | null;
  benefits: string | null;
  seniority: string | null;
  department: string | null;
  min_experience_years: number | null;
  apply_email: string | null;
  screening: string[];
  adverts: StoredAdvert | null;
  advert_stale_fields: string[] | null;
  advert_history: AdvertVersion[];
  advert_approved_at: string | null;
  role_department: string | null;
  role_duties: string[] | null;
};

async function loadVacancy(id: number) {
  const v = await one<Vac>(
    `select v.*, r.department as role_department, r.duties as role_duties from vacancies v left join job_roles r on r.id = v.role_id where v.id = $1`,
    [id],
  );
  if (!v) throw new HttpError(404, "Vacancy not found");
  return v;
}

recruitRouter.put("/vacancies/:id/adverts", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const texts = z.object({ linkedin: z.string().max(8000), gumtree: z.string().max(8000), whatsapp: z.string().max(2000) });
  // `was`: the three texts as the editor showed them, so an advert rewritten meanwhile isn't overwritten
  const b = parse(texts.extend({ was: texts.partial().optional() }), req.body);
  const r = await tx(async (cl) => {
    const v = (await cl.query<Pick<Vac, "adverts" | "advert_approved_at">>("select adverts, advert_approved_at from vacancies where id = $1 for update", [id])).rows[0];
    if (!v) throw new HttpError(404, "Vacancy not found");
    if (b.was && advertChanged(v.adverts, b.was)) throw new HttpError(409, `The advert was changed after you opened it. ${RELOAD}`);
    const out = applyAdvertEdit(v, b, { name: req.user!.name, at: new Date().toISOString() });
    if (out.changed)
      await cl.query(
        `update vacancies set adverts = $2, updated_at = now(),
                advert_approved_at = case when $3 then null else advert_approved_at end,
                advert_approved_by = case when $3 then null else advert_approved_by end
          where id = $1`,
        [id, JSON.stringify(out.adverts), out.approvalRemoved],
      );
    return out;
  });
  if (r.changed) await audit(req, "vacancy.advert_edited", "vacancy", id, { approvalRemoved: r.approvalRemoved });
  res.json({ ok: true, changed: r.changed, approvalRemoved: r.approvalRemoved });
});

/** Make sure each platform's text carries its own tracked apply link. */
function tagLinks(text: string, link: string, src: string) {
  const tagged = `${link}?src=${src}`;
  return text.includes(link) ? text.split(link).join(tagged) : `${text.trim()}\n\nApply: ${tagged}`;
}

recruitRouter.post("/vacancies/:id/generate", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const { useAi, replace } = parse(z.object({ useAi: z.boolean().optional(), replace: z.boolean().optional() }), req.body);
  const v = await loadVacancy(id);
  if (hasAdvert(v.adverts) && !replace)
    throw new HttpError(409, "This vacancy already has an advert. Confirm to replace it: the current version is kept in the history.");
  if (useAi && !aiEnabled()) throw new HttpError(503, AI_OFF);
  const link = `${baseUrl(req)}/careers/${v.slug}`;
  const department = v.department || v.role_department || "";
  const now = new Date().toISOString();
  let texts: { title: string; linkedin: string; gumtree: string; whatsapp: string };
  let suggestions: string[] | null = null;
  if (useAi) {
    const ai = await writeAdvert(
      {
        roleTitle: v.title,
        location: v.location || "Fourways, Johannesburg",
        employmentType: v.employment_type || "Permanent, full-time",
        seniority: v.seniority || undefined,
        department: department || undefined,
        salary: v.salary || undefined,
        closingDate: v.closing_date || undefined,
        summary: v.summary || undefined,
        requirements: v.requirements || undefined,
        duties: v.duties || undefined,
        roleDuties: v.role_duties ?? undefined,
        benefits: v.benefits || undefined,
        minExperienceYears: v.min_experience_years,
        applyEmail: v.apply_email || undefined,
        applicationQuestions: (v.screening ?? []).filter((x) => x.trim()),
        applyUrl: link,
      },
      { userId: req.user!.id },
    );
    texts = { title: ai.title, linkedin: tagLinks(ai.linkedin, link, "linkedin"), gumtree: tagLinks(ai.gumtree, link, "gumtree"), whatsapp: tagLinks(ai.whatsapp, link, "whatsapp") };
    // suggestions only: they go on the public form when HR accepts them
    const live = new Set((v.screening ?? []).map((s) => s.trim().toLowerCase()));
    suggestions = (ai.screeningQuestions ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length >= 3 && !live.has(s.toLowerCase()))
      .slice(0, 5);
  } else {
    texts = templateAdverts({ ...v, department }, link);
  }
  const adverts: StoredAdvert = { ...texts, origin: useAi ? "ai" : "template", generatedAt: now, generatedBy: req.user!.name };
  const history = pushHistory(v.advert_history, v.adverts, v.advert_approved_at, now);
  await q(
    `update vacancies set adverts = $2, advert_history = $3, advert_approved_at = null, advert_approved_by = null, advert_stale_fields = '[]',
            screening_suggested = coalesce($4::jsonb, screening_suggested), updated_at = now() where id = $1`,
    [id, JSON.stringify(adverts), JSON.stringify(history), suggestions ? JSON.stringify(suggestions) : null],
  );
  await audit(req, useAi ? "vacancy.ai_advert" : "vacancy.advert", "vacancy", id, { replaced: hasAdvert(v.adverts) });
  res.json({ adverts, screeningSuggested: suggestions ?? [] });
});

/** Close a vacancy in one step (offered after a hire, when the post is filled). */
recruitRouter.post("/vacancies/:id/close", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const r = await one<{ id: number }>("update vacancies set status = 'closed', updated_at = now() where id = $1 and status <> 'closed' returning id", [id]);
  if (r) await audit(req, "vacancy.closed", "vacancy", id);
  res.json({ ok: true });
});

recruitRouter.post("/vacancies/:id/adverts/approve", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const v = await loadVacancy(id);
  if (!hasAdvert(v.adverts)) throw new HttpError(400, "There's no advert to approve yet. Generate or write one first.");
  if (v.advert_stale_fields?.length)
    throw new HttpError(409, `The vacancy changed after this advert was written (${v.advert_stale_fields.join(", ").toLowerCase()}). Update the advert, or keep it as it is, first.`);
  const r = await one<{ advert_approved_at: string }>(
    "update vacancies set advert_approved_at = now(), advert_approved_by = $2 where id = $1 returning advert_approved_at",
    [id, req.user!.id],
  );
  await audit(req, "vacancy.advert_approved", "vacancy", id, { origin: v.adverts?.origin ?? null });
  res.json({ approvedAt: r!.advert_approved_at, approvedBy: req.user!.name });
});

/** The details changed, but the advert stays as it is (the change doesn't show in it, or HR has edited it in). */
recruitRouter.post("/vacancies/:id/adverts/keep", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const r = await one<{ was: string[] }>(
    "update vacancies v set advert_stale_fields = '[]' from (select advert_stale_fields as was from vacancies where id = $1) o where v.id = $1 returning o.was",
    [id],
  );
  if (!r) throw new HttpError(404, "Vacancy not found");
  if (r.was.length) await audit(req, "vacancy.advert_kept", "vacancy", id, { changed: r.was });
  res.json({ ok: true });
});

recruitRouter.post("/vacancies/:id/adverts/restore", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const { index } = parse(z.object({ index: z.number().int().min(0).max(50) }), req.body);
  const v = await loadVacancy(id);
  const history = Array.isArray(v.advert_history) ? v.advert_history : [];
  const chosen = history[index];
  if (!chosen) throw new HttpError(404, "That version is no longer in the history.");
  const now = new Date().toISOString();
  const { approvedAt: _a, replacedAt: _r, ...texts } = chosen;
  const rest = history.filter((_, i) => i !== index);
  const nextHistory = pushHistory(rest, v.adverts, v.advert_approved_at, now);
  await q("update vacancies set adverts = $2, advert_history = $3, advert_approved_at = null, advert_approved_by = null, updated_at = now() where id = $1", [
    id,
    JSON.stringify({ ...texts, editedAt: now, editedBy: req.user!.name }),
    JSON.stringify(nextHistory),
  ]);
  await audit(req, "vacancy.advert_restored", "vacancy", id, { from: chosen.replacedAt });
  res.json({ ok: true });
});

/** HR accepts AI-suggested screening questions; only then do they appear on the public apply form. */
recruitRouter.post("/vacancies/:id/screening/suggestions", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const { accept } = parse(z.object({ accept: z.array(z.string().trim().max(300)).max(8) }), req.body);
  const v = await loadVacancy(id);
  const screening = mergeScreening(v.screening, accept, 5); // the form shows at most 5
  await q("update vacancies set screening = $2, screening_suggested = '[]'::jsonb, updated_at = now() where id = $1", [id, JSON.stringify(screening)]);
  await audit(req, accept.length ? "vacancy.screening_accepted" : "vacancy.screening_dismissed", "vacancy", id, { accepted: accept.length });
  res.json({ screening });
});

// ---------------------------------------------------------------- candidate AI (CV analysis, summary)

const canRunAi = (req: Request) => can(req.user, "recruit.manage") || can(req.user, "assess");

/** Fields the AI filled from the CV that still hold the AI's value (nobody has changed them since). */
function stillAiFilled(c: { email: string | null; details: Record<string, string> | null }, profile: AiProfile | null) {
  const out: string[] = [];
  for (const [key, f] of Object.entries(profile?.filled ?? {})) {
    const current = key === "email" ? c.email : key.startsWith("details.") ? c.details?.[key.slice(8)] : undefined;
    if (current != null && String(current) === f.value) out.push(key);
  }
  return out;
}

recruitRouter.get("/candidates/:id/ai", requireCap("recruit", "assess", "interview"), async (req, res) => {
  const id = idParam(req);
  const c = await one<{ id: number; email: string | null; details: Record<string, string> | null; ai_profile: AiProfile | null; vacancy_id: number | null; vacancy_title: string | null }>(
    `select c.id, c.email, c.details, c.ai_profile, c.vacancy_id, v.title as vacancy_title from candidates c left join vacancies v on v.id = c.vacancy_id where c.id = $1`,
    [id],
  );
  if (!c) throw new HttpError(404, "Candidate not found");
  const { rows: cvDocuments } = await q(
    `select id, filename, extract_status, extract_error, extracted_at, uploaded_at from documents
      where ((owner_type = 'candidate' and owner_id = $1) or from_candidate = $1) and category = 'cv' order by uploaded_at desc`,
    [id],
  );
  res.json({
    aiEnabled: aiEnabled(),
    canRun: canRunAi(req),
    profile: c.ai_profile,
    aiFilled: stillAiFilled(c, c.ai_profile),
    cvDocuments,
    vacancy: c.vacancy_id ? { id: c.vacancy_id, title: c.vacancy_title } : null,
    readsPerDay: MANUAL_READS_PER_DAY,
  });
});

recruitRouter.post("/candidates/:id/ai/cv", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  if (!aiEnabled()) throw new HttpError(503, AI_OFF);
  const doc = await one<{ id: number }>(
    "select id from documents where ((owner_type = 'candidate' and owner_id = $1) or from_candidate = $1) and category = 'cv' order by uploaded_at desc limit 1",
    [id],
  );
  if (!doc) throw new HttpError(400, "There's no CV on file. Upload one under Documents first.");
  if ((await manualReadsToday(doc.id)) >= MANUAL_READS_PER_DAY)
    throw new HttpError(429, `This CV has been read ${MANUAL_READS_PER_DAY} times today. Please try again tomorrow.`);
  await audit(req, "document.ai_read", "candidate", id, { documentId: doc.id });
  await readStoredDocument(doc.id, { userId: req.user!.id, label: "CV" });
  const c = await one<{ ai_profile: AiProfile | null }>("select ai_profile from candidates where id = $1", [id]);
  res.json({ profile: c?.ai_profile ?? null });
});

// "Not on the CV" and gaps as interview questions, for a CV read before they were written with it (the owner,
// 25 Oct 2026). The findings stay as they are; each row gets its question beside it, kept with the CV check.
const gapQuestionLimiter = rateLimiter(10, 10 * 60_000);
recruitRouter.post("/candidates/:id/ai/cv-questions", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  if (!aiEnabled()) throw new HttpError(503, AI_OFF);
  if (!gapQuestionLimiter(`u${req.user!.id}`)) throw new HttpError(429, "That's a lot at once. Try again in a few minutes.");
  const c = await one<{ ai_profile: AiProfile | null; anonymised_at: string | null; role: string | null }>(
    `select c.ai_profile, c.anonymised_at, coalesce(v.title, r.title) as role from candidates c
       left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id where c.id = $1`,
    [id],
  );
  if (!c) throw new HttpError(404, "Candidate not found");
  if (c.anonymised_at) throw new HttpError(410, "This applicant's information was removed under POPIA.");
  const cv = c.ai_profile?.cv;
  if (!cv) throw new HttpError(400, "The CV hasn't been read yet.");
  const at = c.ai_profile?.generatedAt ?? null;
  const todo = cv.suitability.requirements
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => (r.status === "gap" || r.status === "not_evidenced") && r.finding?.trim() && !r.question?.trim());
  if (todo.length) {
    const asked = await gapQuestions(
      cv.vacancyTitle ?? c.role ?? "the role",
      todo.map(({ r }) => ({ requirement: r.requirement, finding: r.finding!, essential: r.essential, status: r.status as GapRow["status"] })),
      { userId: req.user!.id },
    );
    await tx(async (cl) => {
      // the CV as it is now: read again while this was being written, it keeps the new reading
      const now = (await cl.query<{ ai_profile: AiProfile | null }>("select ai_profile from candidates where id = $1 for update", [id])).rows[0]?.ai_profile;
      if (!now?.cv || (now.generatedAt ?? null) !== at) return;
      const rows = now.cv.suitability.requirements.map((r, i) => {
        const k = todo.findIndex((t) => t.i === i);
        return k >= 0 && asked[k] && !r.question ? { ...r, question: asked[k] } : r;
      });
      await cl.query("update candidates set ai_profile = jsonb_set(ai_profile, '{cv,suitability,requirements}', $2::jsonb) where id = $1", [id, JSON.stringify(rows)]);
    });
    await audit(req, "candidate.ai_cv_questions", "candidate", id, { count: asked.filter(Boolean).length });
  }
  const out = await one<{ ai_profile: AiProfile | null }>("select ai_profile from candidates where id = $1", [id]);
  res.json({ profile: out?.ai_profile ?? null });
});

const SUMMARIES_PER_DAY = 10;

recruitRouter.post("/candidates/:id/ai/summary", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  if (!aiEnabled()) throw new HttpError(503, AI_OFF);
  const c = await one<{ id: number; screening: { q: string; a: string }[] | null; ai_profile: AiProfile | null; anonymised_at: string | null }>(
    "select id, screening, ai_profile, anonymised_at from candidates where id = $1",
    [id],
  );
  if (!c) throw new HttpError(404, "Candidate not found");
  if (c.anonymised_at) throw new HttpError(410, "This applicant's information was removed under POPIA.");
  const today = await one<{ n: number }>(
    "select count(*)::int as n from audit_log where action = 'candidate.ai_summary' and entity_id = $1 and at > now() - interval '1 day'",
    [String(id)],
  );
  if ((today?.n ?? 0) >= SUMMARIES_PER_DAY) throw new HttpError(429, `A summary has been written ${SUMMARIES_PER_DAY} times today for this candidate. Please try again tomorrow.`);

  const ctx = await vacancyContext(id);
  const attempt = await one<{ result: Record<string, unknown> | null; ai_report: unknown; outcome: string | null }>(
    "select result, ai_report, outcome from attempts where candidate_id = $1 and status = 'submitted' order by submitted_at desc nulls last limit 1",
    [id],
  );
  const { rows: interviews } = await q<{
    result: { total: number | null; decision: string | null; complete?: boolean; parts?: { title: string; points: number | null; weight: number }[] } | null;
  }>(
    "select result from interviews where candidate_id = $1 and status = 'completed' and result is not null order by updated_at desc limit 3",
    [id],
  );
  const { rows: references } = await q<{ rating: number | null; recommend: string | null; notes: string | null }>(
    "select rating, recommend, notes from reference_checks where candidate_id = $1 and status = 'completed' order by checked_at desc nulls last limit 5",
    [id],
  ).catch(() => ({ rows: [] as { rating: number | null; recommend: string | null; notes: string | null }[] }));

  const r = attempt?.result as {
    overall?: number | null;
    decision?: string;
    recommendation?: string;
    sections?: { title: string; pct: number | null }[];
    competencies?: { competency: string; pct: number | null }[];
    knockouts?: unknown[];
  } | null;
  const report = attempt?.ai_report ? JSON.stringify(attempt.ai_report) : null;
  const input: SummaryInput = {
    vacancy: ctx.vacancy,
    cv: c.ai_profile?.cv ?? null,
    screening: (c.screening ?? []).filter((s) => s?.q).map((s) => ({ q: String(s.q), a: String(s.a ?? "").slice(0, 1500) })),
    assessment: r
      ? {
          overall: r.overall ?? null,
          decision: r.decision ?? null,
          recommendation: r.recommendation ?? null,
          outcome: attempt?.outcome ?? null,
          sections: (r.sections ?? []).map((s) => ({ title: s.title, pct: s.pct })),
          competencies: (r.competencies ?? []).map((c) => ({ competency: c.competency, pct: c.pct })),
          knockouts: r.knockouts?.length ?? 0,
          aiReport: report ? (report.length > 6000 ? report.slice(0, 6000) : attempt!.ai_report) : null,
        }
      : null,
    interviews: interviews
      .filter((i) => i.result)
      .map((i) => ({
        total: i.result!.total ?? null,
        decision: i.result!.decision ?? null,
        complete: i.result!.complete,
        parts: (i.result!.parts ?? []).map((p) => ({ title: p.title, points: p.points, outOf: p.weight })),
      })),
    references: references.map((x) => ({ rating: x.rating, recommend: x.recommend, notes: x.notes?.slice(0, 500) ?? null })),
  };
  const hasAnything = input.cv || input.screening.some((s) => s.a.trim()) || input.assessment || input.interviews.length || input.references.length;
  if (!hasAnything) throw new HttpError(400, "There's nothing to summarise yet. Upload a CV (and let the AI read it), or wait for the assessment or interview.");

  await audit(req, "candidate.ai_summary", "candidate", id);
  const summary = await summariseCandidate(input, { userId: req.user!.id });
  const at = new Date().toISOString();
  const patch = { summary, summaryAt: at, summaryCvAt: c.ai_profile?.generatedAt ?? null, interviewQuestions: summary.interviewQuestions };
  const out = await one<{ ai_profile: AiProfile }>(
    "update candidates set ai_profile = coalesce(ai_profile, '{}'::jsonb) || $2::jsonb where id = $1 returning ai_profile",
    [id, JSON.stringify(patch)],
  );
  // its questions open the scorecard of an interview booked and not scored yet (22 Nov 2026)
  const { refreshCandidateQuestions } = await import("./interviews.js");
  await refreshCandidateQuestions(id, req.user!.id);
  res.json({ profile: out!.ai_profile });
});

// ---------------------------------------------------------------- public careers
// Sample vacancies are never public, and a vacancy stops taking applications after its
// closing date (a South African calendar day), whatever its status says.

const SA_TODAY = "(now() at time zone 'Africa/Johannesburg')::date";

careersRouter.get("/", async (_req, res) => {
  const { rows } = await q(
    `select title, slug, location, employment_type, salary, closing_date, summary, seniority, department from vacancies
      where status = 'open' and not is_demo and (closing_date is null or closing_date >= ${SA_TODAY}) order by created_at desc`,
  );
  res.json({ vacancies: rows.map((v) => ({ ...v, seniority: v.seniority ? (SENIORITY[v.seniority] ?? null) : null })) });
});

careersRouter.get("/:slug", async (req, res) => {
  const v = await one(
    `select title, slug, location, employment_type, salary, closing_date, summary, duties, requirements, benefits, screening, status, seniority, department,
            min_experience_years, is_demo, (closing_date is not null and closing_date < ${SA_TODAY}) as past_closing
       from vacancies where slug = $1`,
    [req.params.slug],
  );
  if (!v || v.status === "draft" || v.is_demo) throw new HttpError(404, "This vacancy is not available.");
  const { is_demo: _demo, past_closing, ...shown } = v;
  const closed = v.status === "closed" || !!past_closing;
  res.json({ vacancy: { ...shown, seniority: v.seniority ? (SENIORITY[v.seniority] ?? null) : null, closed } });
});

const applyLimiter = rateLimiter(5, 60 * 60 * 1000);

/** Checked before the upload is read, so a flood of applications can't fill the memory first. */
function applyLimit(req: Request, _res: Response, next: NextFunction) {
  if (!applyLimiter(req.ip ?? "?")) return next(new HttpError(429, "Too many applications from this connection. Please try again later."));
  next();
}

/** Names compared loosely: case, spaces, hyphens and accents don't matter. */
export const nameKey = (first: string, last: string) =>
  `${first} ${last}`
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

/** The answers someone gave when they applied again, as a note (their earlier answers stay on the record). */
export function reapplyNote(source: string, screening: { q: string; a: string }[], message: string) {
  const answers = screening.filter((s) => s.a.trim()).map((s) => `${s.q}\n${s.a.trim()}`);
  return [`Applied again via ${source}. Their first answers are kept on the record; this time they said:`, ...answers, message.trim() ? `Message: ${message.trim()}` : ""]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 5000);
}

/** What an applicant sends (the owner, 5 Nov 2026): the CV and the ID are required, degrees and certificates optional. */
export const APPLY_FILES = { cv: 1, id: 1, qualifications: 5 } as const;
const applyUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 7 } }).fields(
  Object.entries(APPLY_FILES).map(([name, maxCount]) => ({ name, maxCount })),
);
/** Too many files, or one too large: said plainly, not as a server error. */
function applyFiles(req: Request, res: Response, next: NextFunction) {
  applyUpload(req, res, (err: unknown) => {
    if (!err) return next();
    const code = (err as { code?: string }).code;
    if (code === "LIMIT_FILE_SIZE") return next(new HttpError(400, "Each file must be 10 MB or smaller. Please choose a smaller file."));
    if (code === "LIMIT_FILE_COUNT" || code === "LIMIT_UNEXPECTED_FILE") return next(new HttpError(400, "Please attach one CV, one ID and up to 5 degrees or certificates."));
    next(err);
  });
}

careersRouter.post("/:slug/apply", applyLimit, applyFiles, async (req, res) => {
  const v = await one<{ id: number; title: string; role_id: number | null; status: string; screening: string[]; is_demo: boolean; past_closing: boolean; min_experience_years: number | null }>(
    `select id, title, role_id, status, screening, is_demo, min_experience_years, (closing_date is not null and closing_date < ${SA_TODAY}) as past_closing from vacancies where slug = $1`,
    [req.params.slug],
  );
  if (!v || v.status === "draft" || v.is_demo) throw new HttpError(404, "This vacancy is not available.");
  if (v.status !== "open" || v.past_closing) throw new HttpError(410, "This vacancy is closed.");
  // the hidden field only a bot fills in: thank it and keep nothing (an error would teach it which field to skip)
  if (String((req.body as { website?: unknown } | undefined)?.website ?? "").trim()) return void res.json({ ok: true });
  const b = parse(
    z.object({
      firstName: z.string().trim().min(1).max(80),
      lastName: z.string().trim().min(1).max(80),
      phone: z.string().trim().min(9).max(40),
      email: z.string().trim().max(160).optional().default(""),
      yearsExperience: z.string().trim().max(10).optional().default(""),
      currentEmployer: z.string().trim().max(160).optional().default(""),
      message: z.string().max(3000).optional().default(""),
      answers: z.string().max(10000).optional().default("[]"),
      src: z.string().max(40).optional().default(""),
      consent: z.literal("true"),
      keepOnFile: z.string().optional(),
    }),
    req.body,
  );
  const files = (req.files ?? {}) as Record<string, Express.Multer.File[] | undefined>;
  const cvFile = files.cv?.[0];
  const idFile = files.id?.[0];
  const qualifications = files.qualifications ?? [];
  if (!cvFile) throw new HttpError(400, "Please attach your CV.");
  if (!idFile) throw new HttpError(400, "Please attach a copy of your ID or passport.");
  // by what each file is, not what it says it is, and before anything is saved: a refused file left an applicant without the rest
  const fileOk = (f: Express.Multer.File) => {
    const sniffed = sniffMime(f.buffer);
    return ALLOWED_MIME.has(f.mimetype) && !!sniffed && ALLOWED_MIME.has(sniffed);
  };
  if (!fileOk(cvFile)) throw new HttpError(400, "Your CV must be a PDF, Word document or photo.");
  if (!fileOk(idFile)) throw new HttpError(400, "Your ID must be a PDF or a photo.");
  const badQual = qualifications.find((f) => !fileOk(f));
  if (badQual) throw new HttpError(400, `"${badQual.originalname.slice(0, 80)}" isn't a PDF, Word document or photo. Please choose another file.`);
  let answers: string[] = [];
  try {
    answers = (JSON.parse(b.answers) as unknown[]).map((x) => String(x).slice(0, 1500)).slice(0, 8);
  } catch {
    answers = [];
  }
  const screening = (v.screening ?? []).map((q2, i) => ({ q: q2, a: answers[i] ?? "" }));
  // the qualifying questions are part of the application (the adverts say so): refuse it until each one is answered
  const unanswered = screening.findIndex((s) => s.a.trim().length < 2);
  if (unanswered >= 0) throw new HttpError(400, `Please answer question ${unanswered + 1}: ${screening[unanswered].q}`);
  const years = parseYears(b.yearsExperience);
  if (v.min_experience_years && years == null) throw new HttpError(400, "Please enter your years of relevant experience (a number).");
  // below the advertised minimum: flagged for HR, never rejected by the system (people decide)
  const belowMinimum = !!v.min_experience_years && years != null && years < v.min_experience_years;
  const minNote = belowMinimum ? ` Below the advertised minimum experience: said ${b.yearsExperience.trim()}, minimum ${v.min_experience_years} years.` : "";
  const srcMap: Record<string, string> = { linkedin: "LinkedIn", gumtree: "Gumtree", whatsapp: "WhatsApp", facebook: "Facebook", website: "Website" };
  const source = srcMap[b.src.toLowerCase()] ?? (b.src ? b.src.slice(0, 40) : "Careers page");

  // The same cell number (082… or +27 82…) or email for this vacancy. Only the same person (same
  // name) is treated as applying again; nobody else can add to or change their record.
  const key = phoneKey(b.phone);
  const email = b.email.trim().toLowerCase();
  const matches = (
    await q<{ id: number; first_name: string; last_name: string; stage: string }>(
      `select id, first_name, last_name, stage from candidates
        where vacancy_id = $1 and anonymised_at is null
          and (($2 <> '' and right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9) = $2) or ($3 <> '' and lower(trim(email)) = $3))
        order by created_at desc`,
      [v.id, key, email],
    )
  ).rows;
  const me = nameKey(b.firstName, b.lastName);
  const same = matches.find((m) => nameKey(m.first_name, m.last_name) === me);
  const other = same ? undefined : matches[0];

  let candidateId: number;
  // a new application, or a closed one opened again: they hear that it arrived
  let fresh = !same;
  if (same) {
    candidateId = same.id;
    await q("update candidates set updated_at = now(), consent_at = coalesce(consent_at, now()), keep_on_file = keep_on_file or $2 where id = $1", [
      candidateId,
      b.keepOnFile === "true",
    ]);
    await q("insert into candidate_notes (candidate_id, body, by_user) values ($1, $2, null)", [candidateId, reapplyNote(source, screening, b.message) + minNote]);
    // a closed application comes back to "New application", so HR sees it and decides again
    if ((CLOSED_STAGES as string[]).includes(same.stage)) {
      fresh = true;
      await moveStage(candidateId, "new", { note: `Applied again via ${source} (was ${stageLabel(same.stage)})` });
      await q("update candidates set applied_at = now(), archived = false where id = $1", [candidateId]);
    }
  } else {
    const c = await one<{ id: number }>(
      `insert into candidates (first_name, last_name, email, phone, role_id, stage, source, notes, details, vacancy_id, applied_at, screening, consent_at, keep_on_file)
       values ($1,$2,nullif($3,''),$4,$5,'new',$6,nullif($7,''),$8,$9,now(),$10,now(),$11) returning id`,
      [
        b.firstName,
        b.lastName,
        b.email,
        b.phone,
        v.role_id,
        source,
        b.message,
        JSON.stringify({
          yearsExperience: b.yearsExperience,
          currentEmployer: b.currentEmployer,
          ...(belowMinimum ? { belowMinimum: { said: b.yearsExperience.trim(), minimum: v.min_experience_years } } : {}),
        }),
        v.id,
        JSON.stringify(screening),
        b.keepOnFile === "true",
      ],
    );
    candidateId = c!.id;
    const flag = other ? ` Same cell number or email as #${other.id} ${other.first_name} ${other.last_name}, under a different name: check before going further.` : "";
    await startHistory(candidateId, "new", null, `Applied via ${source}.${minNote}${flag}`);
    if (other)
      await q("insert into candidate_notes (candidate_id, body, by_user) values ($1, $2, null)", [
        other.id,
        `Another application for this vacancy used this cell number or email under a different name: #${candidateId} ${b.firstName} ${b.lastName}. Nothing on this record was changed.`,
      ]);
  }
  const docId = await saveDocument({ ownerType: "candidate", ownerId: candidateId, category: "cv", filename: cvFile.originalname, mime: cvFile.mimetype, data: cvFile.buffer });
  // the ID and qualifications are protected documents: only people allowed to see ID and bank details open them
  await saveDocument({ ownerType: "candidate", ownerId: candidateId, category: "id", filename: idFile.originalname, mime: idFile.mimetype, data: idFile.buffer });
  for (const f of qualifications) await saveDocument({ ownerType: "candidate", ownerId: candidateId, category: "qualification", filename: f.originalname, mime: f.mimetype, data: f.buffer });
  await audit(
    req,
    same ? "candidate.applied_again" : "candidate.applied",
    "candidate",
    candidateId,
    { vacancyId: v.id, source, documents: { cv: 1, id: 1, qualifications: qualifications.length }, ...(other ? { sameContactAs: other.id } : {}) },
    `applicant:${candidateId}`,
  );
  // the CV is queued for reading (when AI is on); the queue survives restarts and shows its status
  await queueOnUpload(docId, { ownerType: "candidate", category: "cv" }).catch((e) => console.warn("CV queue failed", (e as Error).message));
  res.json({ ok: true });
  // after the answer: a slow mail server never holds up the applicant
  if (fresh) void applicationReceived(candidateId, email, b.firstName, v.title);
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "Application received" by email (the owner, 5 Nov 2026), logged on the candidate like any message HR sends. */
export async function applicationReceived(candidateId: number, to: string, firstName: string, position: string) {
  try {
    if (!EMAIL_RE.test(to) || !emailEnabled()) return false;
    if (!(await autoMessages()).application_received) return false;
    const msg = fillMessage("application_received", { firstName, position }, await savedText("application_received"));
    await sendEmail({ to, subject: msg.subject, text: msg.body });
    await q("insert into candidate_messages (candidate_id, channel, template, subject, body, by_user) values ($1, 'email', 'application_received', $2, $3, null)", [
      candidateId,
      msg.subject,
      msg.body,
    ]);
    return true;
  } catch (e) {
    console.warn(`[careers] application received email to candidate ${candidateId} failed: ${(e as Error).message}`);
    await audit(null, "candidate.auto_reply_failed", "candidate", candidateId, { template: "application_received" }).catch(() => {});
    return false;
  }
}

// ---------------------------------------------------------------- POPIA retention

type ScoreEntry = Record<string, unknown> & { notes?: unknown };
type MarkEntry = { auto?: unknown; manual?: Record<string, unknown> & { note?: unknown; ai?: Record<string, unknown> } };

/** Interview scores without the interviewer's written notes. */
export function scrubScores(scores: Record<string, ScoreEntry> | null) {
  return Object.fromEntries(Object.entries(scores ?? {}).map(([k, v]) => [k, Object.fromEntries(Object.entries(v ?? {}).filter(([f]) => f !== "notes"))]));
}

/** Marks without the markers' and the AI's comments on the candidate's answers. */
export function scrubMarking(marking: Record<string, MarkEntry> | null) {
  return Object.fromEntries(
    Object.entries(marking ?? {}).map(([k, v]) => {
      if (!v?.manual) return [k, v];
      const { note: _n, ai, ...manual } = v.manual;
      const keptAi = ai ? Object.fromEntries(Object.entries(ai).filter(([f]) => f !== "reasoning" && f !== "concerns")) : undefined;
      return [k, { ...v, manual: keptAi ? { ...manual, ai: keptAi } : manual }];
    }),
  );
}

/**
 * Remove an unsuccessful applicant's personal information: documents and letters, notes,
 * messages, referees (third parties), written answers, interview notes, history notes, IP
 * addresses and the AI's comments. The anonymous row stays so counts and reports still add up.
 */
export async function anonymiseCandidate(id: number) {
  await tx(async (c) => {
    const interviews = (await c.query<{ id: number; scores: Record<string, ScoreEntry> | null }>("select id, scores from interviews where candidate_id = $1", [id])).rows;
    const attempts = (await c.query<{ id: number; marking: Record<string, MarkEntry> | null }>("select id, marking from attempts where candidate_id = $1", [id])).rows;
    const attemptIds = attempts.map((a) => a.id);
    await c.query("delete from generated_letters where owner_type = 'candidate' and owner_id = $1", [id]);
    await c.query("delete from documents where owner_type = 'candidate' and owner_id = $1", [id]);
    await c.query("delete from candidate_notes where candidate_id = $1", [id]);
    await c.query("delete from candidate_messages where candidate_id = $1", [id]);
    // a link asking them for documents stops working
    await c.query("delete from document_requests where candidate_id = $1", [id]);
    // the Forms links sent to them (their details, letters to sign): the sealed links go
    await c.query("delete from candidate_requests where candidate_id = $1", [id]);
    await c.query("delete from signing_items where candidate_id = $1 and employee_id is null", [id]);
    await c.query("delete from reference_checks where candidate_id = $1", [id]);
    // the questions prepared for their interviews, and what they answered
    await c.query("delete from candidate_questions where candidate_id = $1", [id]);
    // what the team wrote about them in team chat ("Ask the team"): the words go, the message shows as removed
    await c.query("update chat_messages set body = '', removed_at = coalesce(removed_at, now()) where candidate_id = $1", [id]);
    await c.query("update candidate_stage_history set note = null where candidate_id = $1", [id]);
    await c.query("delete from record_changes where entity = 'interview' and entity_id = any($1::int[])", [interviews.map((i) => i.id)]);
    for (const i of interviews)
      await c.query("update interviews set notes = null, cancel_reason = null, scores = $2 where id = $1", [i.id, JSON.stringify(scrubScores(i.scores))]);
    await c.query("update answers set response = jsonb_build_object('text', '') where attempt_id = any($1::int[]) and response ? 'text'", [attemptIds]);
    await c.query("update attempt_events set detail = detail - 'ip' - 'ua' where attempt_id = any($1::int[]) and detail is not null", [attemptIds]);
    // the applicant's own actions (applying, starting the test) were logged with their IP address
    await c.query(
      `update audit_log set ip = null where user_id is null and ip is not null
          and ((entity = 'candidate' and entity_id = $1::text) or (entity = 'attempt' and entity_id = any($2::text[])))`,
      [id, attemptIds.map(String)],
    );
    for (const a of attempts)
      await c.query("update attempts set client_info = null, ai_report = null, confirm_note = null, marking = $2 where id = $1", [a.id, JSON.stringify(scrubMarking(a.marking))]);
    await c.query(
      `update candidates set first_name = 'Removed', last_name = 'applicant #' || id, email = null, phone = null, id_number_enc = null, address_enc = null,
              details = '{}'::jsonb, notes = null, screening = '[]'::jsonb, ai_profile = null, anonymised_at = now(), archived = true where id = $1`,
      [id],
    );
  });
}

/**
 * Delete a candidate for good: a test entry, or someone asking for their information to be erased (POPIA s24).
 * Their documents, letters, notes, messages, referees, interviews, tests and history all go; team chat about them
 * shows as removed; the audit log keeps only that candidate #id was deleted, and by whom.
 */
export async function deleteCandidate(id: number) {
  await tx(async (c) => {
    const interviews = (await c.query<{ id: number }>("select id from interviews where candidate_id = $1", [id])).rows.map((i) => i.id);
    const attempts = (await c.query<{ id: number }>("select id from attempts where candidate_id = $1", [id])).rows.map((a) => String(a.id));
    await c.query("delete from generated_letters where owner_type = 'candidate' and owner_id = $1", [id]);
    await c.query("delete from documents where owner_type = 'candidate' and owner_id = $1", [id]);
    await c.query("update chat_messages set body = '', removed_at = coalesce(removed_at, now()), candidate_id = null where candidate_id = $1", [id]);
    await c.query("delete from record_changes where entity = 'interview' and entity_id = any($1::int[])", [interviews]);
    await c.query(
      `update audit_log set ip = null where user_id is null and ip is not null
          and ((entity = 'candidate' and entity_id = $1::text) or (entity = 'attempt' and entity_id = any($2::text[])))`,
      [id, attempts],
    );
    // interviews, tests (with their answers and events), stage history, notes, messages and referees go with the row
    await c.query("delete from candidates where id = $1", [id]);
  });
}


/** Steps before an offer: an applicant left at one of these on a closed vacancy was never taken further. */
const WAITING_STAGES = STAGES.filter((st) => ["applied", "shortlist", "assessment", "interview", "checks"].includes(st.phase)).map((st) => st.id as string);

/**
 * Unsuccessful applicants (closed, or left at "assessment unsuccessful" or "offer declined", which HR may never move
 * on to Rejected) are anonymised once untouched for the retention period. So are applicants never taken further on a
 * vacancy that has closed (or with no vacancy): left at "New application" or any step before an offer and untouched
 * for the same period, they were unsuccessful too, and nothing else would ever remove them. Those who agreed to be
 * kept on file (and the talent pool) are kept for the 12 months the form promises them, from their consent or the
 * last time HR was in touch, then anonymised too: kept on file never meant kept for ever (POPIA s14).
 */
export async function retentionSweep() {
  const s = await one<{ value: { unsuccessfulMonths: number } }>("select value from settings where key = 'retention'");
  const months = Math.max(1, Number(s?.value?.unsuccessfulMonths ?? 12));
  const { rows } = await q<{ id: number; kept: boolean }>(
    `select id, keep_on_file as kept from candidates c
      where anonymised_at is null
        and ((stage in ('rejected','withdrawn','assessment_failed','offer_declined') and not keep_on_file
              and updated_at < now() - make_interval(months => $1))
          or (stage = any($3::text[]) and not keep_on_file and updated_at < now() - make_interval(months => $1)
              and (vacancy_id is null or exists (select 1 from vacancies v where v.id = c.vacancy_id
                     and (v.status = 'closed' or (v.closing_date is not null and v.closing_date < (now() at time zone 'Africa/Johannesburg')::date)))))
          or (stage in ('rejected','withdrawn','assessment_failed','offer_declined','talent_pool') and keep_on_file
              and greatest(coalesce(consent_at, created_at), updated_at) < now() - make_interval(months => $2)))`,
    [months, KEEP_ON_FILE_MONTHS, WAITING_STAGES],
  );
  for (const r of rows) await anonymiseCandidate(r.id);
  const kept = rows.filter((r) => r.kept).length;
  if (rows.length)
    console.log(`POPIA retention: anonymised ${rows.length - kept} unsuccessful applicant(s) older than ${months} months and ${kept} kept on file for over ${KEEP_ON_FILE_MONTHS} months`);
}
