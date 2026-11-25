// The interviewer link (the owner, 22 Nov 2026: "not all the candidates may be able to join the interviews … send the
// … profile for someone who's scheduled for an interview … a few questions, especially the ones that I read off the CV
// … another link I can share to someone … ask a few questions, perhaps maybe a scoreboard"). HR makes a link for an
// interviewer who isn't in the app; it opens the candidate's profile (from the CV, never their contact or ID details),
// the interview's time and place, the questions chosen, and a scoreboard sent back to HR beside the interview.
import crypto from "node:crypto";
import { Router, type Request } from "express";
import { z } from "zod";
import { one, q, tx } from "../db.js";
import { HttpError, idParam, parse, rateLimiter } from "../http.js";
import { can, requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { publicBase } from "../address.js";
import { decryptBuffer, seal, unseal } from "../crypto.js";
import type { InterviewTemplate } from "../../../shared/interview.js";
import { inScorecard } from "../../../shared/candidatepart.js";
import { EMPTY_SHEET, briefFromCv, cardResult, cleanSheet, offeredQuestions, sheetProblems, sheetTotal, type Brief, type LinkQuestion, type LinkSheet } from "../../../shared/interviewerlink.js";
import { aiEnabled } from "../ai.js";

const hash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
/** The link works until two days after the interview (or from when it's made, for one not booked for a time). */
const LINK_DAYS_AFTER = 2;

type Profile = {
  summary?: unknown;
  interviewQuestions?: { question?: string; why?: string }[];
  cv?: {
    summary?: string;
    relevantExperience?: string;
    totalYears?: number | string | null;
    employment?: { title?: string; employer?: string; from?: string; to?: string; duties?: string[] }[];
    qualifications?: (string | { name?: string; institution?: string; year?: string })[];
    skills?: string[];
    strengths?: string[];
    concerns?: { point?: string; evidence?: string }[];
    interviewQuestions?: { question?: string; why?: string; requirement?: string }[];
    suitability?: { requirements?: { status?: string; question?: string; requirement?: string }[] };
  };
};

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * What can be asked: the AI summary's questions, the CV reading's (with why), HR's list for this candidate, the
 * scorecard's starred ones (the "From the CV" part's are in the scorecard already, so marked).
 */
async function questionChoices(interviewId: number) {
  const iv = await one<{ candidate_id: number; body: InterviewTemplate | null; ai_profile: Profile | null }>(
    `select i.candidate_id, t.body, c.ai_profile from interviews i join candidates c on c.id = i.candidate_id
       left join interview_templates t on t.id = i.template_id where i.id = $1`,
    [interviewId],
  );
  if (!iv) throw new HttpError(404, "Interview not found");
  const cv = iv.ai_profile?.cv ?? {};
  const cvQs = [
    ...(cv.interviewQuestions ?? []).map((x) => ({ text: str(x?.question), why: str(x?.why) || str(x?.requirement) })),
    ...(cv.suitability?.requirements ?? [])
      .filter((r) => (r?.status === "gap" || r?.status === "not_evidenced") && str(r?.question))
      .map((r) => ({ text: str(r.question), why: str(r.requirement) ? `Not shown on the CV: ${str(r.requirement)}` : "" })),
  ];
  const summary = iv.ai_profile?.summary ? (iv.ai_profile.interviewQuestions ?? []).map((x) => ({ text: str(x?.question), why: str(x?.why) })) : [];
  const list = (await q<{ text: string }>("select text from candidate_questions where candidate_id = $1 order by position, id", [iv.candidate_id])).rows;
  const card = (iv.body?.parts ?? []).filter((p) => !p.candidate).flatMap((p) => p.questions.filter((x) => x.star).map((x) => ({ text: str(x.ask) || str(x.title), why: `${p.title}: ${x.title}` })));
  return { candidateId: iv.candidate_id, body: iv.body, questions: offeredQuestions({ summary, cv: cvQs, list, scorecard: card }, inScorecard(iv.body)) };
}

// ---------------------------------------------------------------- HR

export const interviewerLinksRouter = Router();

/** The links made for an interview, with what came back. */
interviewerLinksRouter.get("/interviews/:id/interviewer-links", requireCap("interview", "recruit"), async (req, res) => {
  const id = idParam(req);
  const { rows } = await q<{
    id: number;
    name: string;
    questions: LinkQuestion[];
    made_at: string;
    expires_at: string;
    revoked_at: string | null;
    opened_at: string | null;
    submitted_at: string | null;
    result: LinkSheet | null;
    link_enc: string | null;
    by_name: string | null;
    scorecard: InterviewTemplate | null;
  }>(
    `select l.id, l.name, l.questions, l.made_at, l.expires_at, l.revoked_at, l.opened_at, l.submitted_at, l.result, l.link_enc, u.name as by_name, l.scorecard
       from interviewer_links l left join users u on u.id = l.made_by where l.interview_id = $1 order by l.made_at desc`,
    [id],
  );
  const mayShare = can(req.user, "recruit.manage") || can(req.user, "assess");
  res.json({
    links: rows.map(({ link_enc, result, scorecard, ...r }) => ({
      ...r,
      result,
      total: result ? sheetTotal(result, r.questions) : null,
      // the full scorecard as they scored it: its parts and questions, the points and the decision its rules give
      card: scorecard
        ? { parts: scorecard.parts.map((p) => ({ code: p.code, title: p.title, questions: p.questions.map((x) => ({ code: x.code, title: x.title })) })), result: result ? cardResult(result, scorecard) : null }
        : null,
      live: !r.revoked_at && !r.submitted_at && new Date(r.expires_at).getTime() > Date.now(),
      // the link itself, to share again, only for those who share links
      ...(mayShare && !r.revoked_at && !r.submitted_at ? { link: unseal<string>(link_enc) } : {}),
    })),
  });
});

/** The questions HR can choose from for a new link (the AI's first, ticked), and whether there's a scorecard to send. */
interviewerLinksRouter.get("/interviews/:id/interviewer-link/questions", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  // the scorecard brought up to date first (the AI's questions in it), so the link carries them and doesn't offer them again
  const { ensureDrawn, fillCandidateLookFors } = await import("./interviews.js");
  if (await tx((cl) => ensureDrawn(cl, id, req.user!.id))) void fillCandidateLookFors(id, req.user!.id);
  const { questions, body } = await questionChoices(id);
  res.json({ questions, scorecard: body?.parts?.length ? { title: body.title, questions: body.parts.reduce((n, p) => n + p.questions.length, 0) } : null });
});

const makeSchema = z.object({
  name: z.string().trim().min(2, "Type the interviewer's name").max(80),
  questions: z
    .array(z.object({ text: z.string().trim().min(3).max(600), why: z.string().trim().max(400).optional(), source: z.enum(["summary", "cv", "list", "scorecard", "added"]) }))
    .max(30, "At most 30 questions"),
  includeCv: z.boolean().default(true),
  // the full scorecard with its look-fors, scored the way the panel scores it (22 Nov 2026)
  includeScorecard: z.boolean().default(true),
});

interviewerLinksRouter.post("/interviews/:id/interviewer-links", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  const b = parse(makeSchema, req.body);
  const iv = await one<{ candidate_id: number; status: string; scheduled_at: Date | null; first_name: string; last_name: string; position: string | null; anonymised_at: string | null }>(
    `select i.candidate_id, i.status, i.scheduled_at, c.first_name, c.last_name, coalesce(v.title, r.title) as position, c.anonymised_at
       from interviews i join candidates c on c.id = i.candidate_id left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
      where i.id = $1`,
    [id],
  );
  if (!iv || iv.anonymised_at) throw new HttpError(404, "Interview not found");
  if (iv.status !== "scheduled" && iv.status !== "in_progress") throw new HttpError(409, "Only a booked interview, or one under way, can be shared with an interviewer.");
  // the scorecard as it is now goes with the link (a later change to the interview's scorecard doesn't move their scores)
  const card = b.includeScorecard
    ? (await one<{ body: InterviewTemplate }>("select t.body from interviews i join interview_templates t on t.id = i.template_id where i.id = $1", [id]))?.body ?? null
    : null;
  if (!b.questions.length && !card?.parts?.length) throw new HttpError(400, "Choose at least one question, or include the scorecard.");
  const questions: LinkQuestion[] = b.questions.map((x, i) => ({ id: `q${i + 1}`, text: x.text, ...(x.why ? { why: x.why } : {}), source: x.source }));
  const token = crypto.randomBytes(24).toString("base64url");
  const link = `${publicBase() || `${req.protocol}://${req.get("host")}`}/careers/interview/${token}`;
  const from = iv.scheduled_at && iv.scheduled_at.getTime() > Date.now() ? iv.scheduled_at : new Date();
  const expires = new Date(from.getTime() + LINK_DAYS_AFTER * 86_400_000);
  const r = await one<{ id: number }>(
    `insert into interviewer_links (interview_id, candidate_id, name, token_hash, link_enc, questions, include_cv, made_by, expires_at, scorecard, brief_state)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [id, iv.candidate_id, b.name, hash(token), seal(link), JSON.stringify(questions), b.includeCv, req.user!.id, expires, card ? JSON.stringify(card) : null, aiEnabled() ? "writing" : null],
  );
  await audit(req, "interview.link_made", "interview", id, { linkId: r!.id, interviewer: b.name, questions: questions.length, cv: b.includeCv, scorecard: !!card });
  // the AI's brief of the candidate, written meanwhile (the CV reading's points show until it's there)
  if (aiEnabled()) void writeBrief(r!.id, iv.candidate_id, req.user!.id);
  const when = iv.scheduled_at
    ? ` on ${iv.scheduled_at.toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}`
    : "";
  const message = [
    `Hi ${b.name.split(/\s+/)[0]},`,
    "",
    `Please help interview ${iv.first_name} ${iv.last_name}${iv.position ? ` for the ${iv.position} position` : ""}${when}. Their profile, the questions to ask and the scoreboard are here:`,
    link,
    "",
    "Score each answer and press Send when you're done.",
    "",
    "Puriflow HR",
  ].join("\n");
  res.json({ id: r!.id, link, message, expiresAt: expires.toISOString() });
});

interviewerLinksRouter.post("/interviewer-links/:id/revoke", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  const r = await one<{ interview_id: number }>("update interviewer_links set revoked_at = now() where id = $1 and revoked_at is null and submitted_at is null returning interview_id", [id]);
  if (!r) throw new HttpError(409, "This link has already stopped, or its scores came back.");
  await audit(req, "interview.link_revoked", "interview", r.interview_id, { linkId: id });
  res.json({ ok: true });
});

/** The AI's brief of the candidate for a link: kept on it; a failure leaves the CV reading's points. */
export async function writeBrief(linkId: number, candidateId: number, userId: number | null) {
  try {
    const c = await one<{ ai_profile: Profile | null; position: string | null }>(
      "select c.ai_profile, coalesce(v.title, r.title) as position from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id where c.id = $1",
      [candidateId],
    );
    const { briefCandidate } = await import("../ai/brief.js");
    const brief = await briefCandidate({ vacancy: c?.position ?? null, cv: c?.ai_profile?.cv ?? null, summary: c?.ai_profile?.summary ?? null }, { userId });
    await q("update interviewer_links set brief = $2, brief_state = null where id = $1", [linkId, JSON.stringify(brief)]);
  } catch (e) {
    console.warn("Interviewer brief not written", (e as Error).message);
    await q("update interviewer_links set brief_state = 'failed' where id = $1", [linkId]).catch(() => {});
  }
}

/** A cancelled interview: its links stop too (called by the cancel route). */
export async function revokeInterviewLinks(interviewId: number) {
  await q("update interviewer_links set revoked_at = now() where interview_id = $1 and revoked_at is null and submitted_at is null", [interviewId]);
}

// ---------------------------------------------------------------- the interviewer (public, under /api/careers/interview)

export const interviewerPublicRouter = Router();
const publicLimit = rateLimiter(240, 60 * 60_000);
const limited = (req: Request) => {
  if (!publicLimit(req.ip ?? "?")) throw new HttpError(429, "Too many requests. Wait a few minutes and try again.");
};

type Live = {
  scorecard: InterviewTemplate | null;
  brief: Brief | null;
  brief_state: string | null;
  id: number;
  interview_id: number;
  candidate_id: number;
  name: string;
  questions: LinkQuestion[];
  include_cv: boolean;
  expires_at: string;
  opened_at: string | null;
  submitted_at: string | null;
  draft: LinkSheet | null;
  result: LinkSheet | null;
};

const NOT_WORKING = "This link doesn't work. Please ask Puriflow HR for a new one.";

async function liveLink(token: string): Promise<Live> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new HttpError(404, NOT_WORKING);
  const r = await one<Live & { revoked_at: string | null; expired: boolean; gone: boolean; status: string }>(
    `select l.id, l.interview_id, l.candidate_id, l.name, l.questions, l.include_cv, l.expires_at, l.opened_at, l.submitted_at, l.draft, l.result, l.scorecard, l.brief, l.brief_state,
            l.revoked_at, l.expires_at <= now() as expired, c.anonymised_at is not null as gone, i.status
       from interviewer_links l join candidates c on c.id = l.candidate_id join interviews i on i.id = l.interview_id
      where l.token_hash = $1`,
    [hash(token)],
  );
  if (!r || r.gone) throw new HttpError(404, NOT_WORKING);
  // what they sent stays readable to them until it runs out
  if (r.revoked_at || r.status === "cancelled") throw new HttpError(410, "This interview link has been stopped by Puriflow HR.");
  if (r.expired) throw new HttpError(410, "This link has expired. Please ask Puriflow HR for a new one.");
  return r;
}

interviewerPublicRouter.get("/:token", async (req, res) => {
  limited(req);
  const l = await liveLink(String(req.params.token));
  const c = await one<{ first_name: string; last_name: string; position: string | null; details: { cvSummary?: string; yearsExperience?: string | number; qualification?: string; currentEmployer?: string } | null; ai_profile: Profile | null }>(
    `select c.first_name, c.last_name, coalesce(v.title, r.title) as position, c.details, c.ai_profile
       from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id where c.id = $1`,
    [l.candidate_id],
  );
  const iv = await one<{ scheduled_at: string | null; duration_min: number; mode: string | null; platform: string | null; location: string | null; kind: string }>(
    "select scheduled_at, duration_min, mode, platform, location, kind from interviews where id = $1",
    [l.interview_id],
  );
  const cvDoc = l.include_cv
    ? await one<{ id: number }>("select id from documents where ((owner_type = 'candidate' and owner_id = $1) or from_candidate = $1) and category = 'cv' order by uploaded_at desc limit 1", [l.candidate_id])
    : null;
  if (!l.opened_at) {
    await q("update interviewer_links set opened_at = now() where id = $1 and opened_at is null", [l.id]);
    await audit(req, "interview.link_opened", "interview", l.interview_id, { linkId: l.id }, `interviewer:${l.id}`);
  }
  const cv = c?.ai_profile?.cv ?? {};
  const list = <T,>(v: T[] | undefined, n: number) => (Array.isArray(v) ? v.slice(0, n) : []);
  res.json({
    interviewer: l.name,
    // the candidate as the CV shows them: never their phone, email, address or ID
    candidate: {
      name: `${c?.first_name ?? ""} ${c?.last_name ?? ""}`.trim(),
      position: c?.position ?? null,
      summary: str(c?.details?.cvSummary) || str(cv.summary) || null,
      relevantExperience: str(cv.relevantExperience) || null,
      years: cv.totalYears ?? c?.details?.yearsExperience ?? null,
      currentEmployer: str(c?.details?.currentEmployer) || null,
      employment: list(cv.employment, 8).map((e) => ({ title: str(e?.title), employer: str(e?.employer), from: str(e?.from), to: str(e?.to), duties: list(e?.duties, 4).map(str).filter(Boolean) })),
      qualifications: list(cv.qualifications, 8)
        .map((x) => (typeof x === "string" ? x : [str(x?.name), str(x?.institution), str(x?.year)].filter(Boolean).join(", ")))
        .filter(Boolean),
      skills: list(cv.skills, 15).map(str).filter(Boolean),
      strengths: list(cv.strengths, 6).map(str).filter(Boolean),
      toCheck: list(cv.concerns, 6).map((x) => str(x?.point)).filter(Boolean),
      hasCv: !!cvDoc,
    },
    interview: iv
      ? { at: iv.scheduled_at, minutes: iv.duration_min, online: iv.mode === "online" || (!iv.mode && /^https?:\/\//i.test(iv.location ?? "")), platform: iv.platform, place: iv.location, kind: iv.kind }
      : null,
    // the candidate in quick points: the AI's, else (AI off, or still writing) the CV reading's
    brief: l.brief ?? briefFromCv(cv as Parameters<typeof briefFromCv>[0], { currentEmployer: c?.details?.currentEmployer, yearsExperience: c?.details?.yearsExperience }),
    briefWriting: !l.brief && l.brief_state === "writing",
    scorecard: l.scorecard
      ? {
          title: l.scorecard.title,
          howToRun: l.scorecard.howToRun ?? [],
          scoringScale: l.scorecard.scoringScale ?? [],
          probingGuide: l.scorecard.probingGuide ?? [],
          knockoutRule: l.scorecard.knockoutRule,
          decisionRules: l.scorecard.decisionRules,
          parts: l.scorecard.parts.map(({ candidate: _c, draw: _d, ...p }) => p),
        }
      : null,
    questions: l.questions,
    expiresAt: l.expires_at,
    sheet: l.result ?? l.draft ?? EMPTY_SHEET,
    sent: !!l.submitted_at,
    sentAt: l.submitted_at,
  });
});

/** The CV itself, when HR chose to include it (a Word CV is shown as a PDF). */
interviewerPublicRouter.get("/:token/cv", async (req, res) => {
  limited(req);
  const l = await liveLink(String(req.params.token));
  if (!l.include_cv) throw new HttpError(404, "The CV isn't shared on this link.");
  const d = await one<{ data: Buffer; mime: string; filename: string }>(
    "select data, mime, filename from documents where ((owner_type = 'candidate' and owner_id = $1) or from_candidate = $1) and category = 'cv' order by uploaded_at desc limit 1",
    [l.candidate_id],
  );
  if (!d) throw new HttpError(404, "There's no CV on file.");
  let buf = decryptBuffer(d.data);
  let mime = d.mime;
  if (/wordprocessingml/.test(d.mime) || /\.docx$/i.test(d.filename)) {
    const { wordToPdf } = await import("../docs/wordpdf.js");
    buf = await wordToPdf(buf, { title: "CV", subject: "CV" }).catch(() => {
      throw new HttpError(415, "This CV can't be shown here. Ask Puriflow HR for a copy.");
    });
    mime = "application/pdf";
  }
  if (!/^(application\/pdf|image\/(png|jpeg|webp))$/.test(mime)) throw new HttpError(415, "This CV can't be shown here. Ask Puriflow HR for a copy.");
  await audit(req, "interview.link_cv_viewed", "interview", l.interview_id, { linkId: l.id }, `interviewer:${l.id}`);
  res.setHeader("Content-Type", mime);
  res.setHeader("Content-Disposition", `inline; filename="CV.${mime === "application/pdf" ? "pdf" : mime.split("/")[1]}"`);
  res.setHeader("Cache-Control", "no-store");
  res.end(buf);
});

/** Their scores as they go (nothing is lost on a refresh or another device). */
interviewerPublicRouter.put("/:token", async (req, res) => {
  limited(req);
  const l = await liveLink(String(req.params.token));
  if (l.submitted_at) throw new HttpError(409, "Your scores have been sent already.");
  const sheet = cleanSheet(parse(z.object({ sheet: z.unknown() }), req.body).sheet, l.questions, l.scorecard);
  await q("update interviewer_links set draft = $2 where id = $1 and submitted_at is null", [l.id, JSON.stringify(sheet)]);
  res.json({ ok: true, total: sheetTotal(sheet, l.questions), card: cardResult(sheet, l.scorecard) });
});

/** Sent once: what's still needed is said first. */
interviewerPublicRouter.post("/:token", async (req, res) => {
  limited(req);
  const l = await liveLink(String(req.params.token));
  if (l.submitted_at) throw new HttpError(409, "Your scores have been sent already.");
  const b = parse(z.object({ sheet: z.unknown() }), req.body);
  const sheet = cleanSheet(b.sheet, l.questions, l.scorecard);
  const problems = sheetProblems(sheet, l.questions);
  if (problems.length) throw new HttpError(400, problems.join(". "), { problems });
  const done = await one<{ id: number }>("update interviewer_links set result = $2, draft = null, submitted_at = now() where id = $1 and submitted_at is null returning id", [
    l.id,
    JSON.stringify(sheet),
  ]);
  if (!done) throw new HttpError(409, "Your scores have been sent already.");
  const total = sheetTotal(sheet, l.questions);
  const card = cardResult(sheet, l.scorecard);
  await audit(req, "interview.link_scored", "interview", l.interview_id, { linkId: l.id, total: total.total, card: card?.total ?? null, recommendation: sheet.recommendation }, `interviewer:${l.id}`);
  res.json({ ok: true, total, card: card ? { total: card.total, decision: card.decision } : null });
});
