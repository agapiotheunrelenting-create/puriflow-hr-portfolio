// Elara's tools: what the assistant may look up, and how. Every tool only reads.
//
// Who may see what is decided the way the screens decide it:
//   · a tool is offered to the model only when the signed-in person's role allows it
//     (toolsFor), and runTool checks again before it runs, so a refusal is structural;
//   · inside a tool, private details follow the same caps as the screens: ID, tax and bank
//     numbers and addresses need "sensitive", salaries need "pay", and both are only
//     returned when the question asks for them (include_private) and are audit-logged;
//   · candidate salary expectations are never returned.
// Results carry in-app links (/candidates/12) and dates and money already written the
// office's way, so the model can copy them as given. A link to a screen the person's role
// can't open is taken out before the result goes to the model (see SCREEN_CAPS).
import * as z from "zod/v4";
import type Anthropic from "@anthropic-ai/sdk";
import { ACTIVE_STAGES, CLOSED_STAGES, PHASES, STAGE_IDS, STAGES, recommendationLabel, stageInfo, stageLabel } from "../../../shared/stages.js";
import type { AiReport, AttemptResult } from "../../../shared/assess.js";
import type { InterviewResult } from "../../../shared/interview.js";
import { nextAction as boardNextAction, phoneKey } from "../../../shared/next-action.js";
import { LEAVE_LABELS, leaveBalances, probationLastDay, probationLastDaySql, type LeaveRecord } from "../../../shared/team.js";
import { can, mayUnlock, protectedUnavailable, type Cap, type SessionUser } from "../auth.js";
import { AI_PAGE_CAPS } from "../ai.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { decryptBuffer, unseal } from "../crypto.js";
import { CATEGORIES } from "../documents.js";
import { DOCX, DocReadError, docxText, fileBlock, pdfEncrypted, pdfText, scrubPersonal } from "../ai/documents.js";
import { GUIDES, GUIDE_IDS } from "./guides.js";
import { guideById, guideFor } from "../../../shared/hr-guides.js";
import { DRAFT_IDS, draftMessage, draftMessageId } from "./drafts.js";
import { savedText } from "../routes/messages.js";
import { clip, daysSince, digits, fmtDay, fmtPct, fmtRand, fmtWhen, fullName, link, saDay } from "./format.js";
import { saToday } from "../../../shared/sa-time.js";

export type ToolContext = {
  user: SessionUser;
  /** Records an audit entry as the person asking (used when private details are looked at). */
  audit: (action: string, entity: string, id: number, detail?: Record<string, unknown>) => Promise<void>;
  /** Bytes of scans and photos given to Claude so far in this question (read_document keeps the request small enough). */
  fileBytes?: number;
};

/** A tool saying "not found" or "not for your role": goes back to Elara so she can say it. */
export class ToolProblem extends Error {}

type ElaraTool<S extends z.ZodType = z.ZodType> = {
  name: string;
  /** What the panel shows while it runs. */
  label: string;
  description: string;
  /** Any one of these lets a person use it; empty = everyone. */
  caps: Cap[];
  input: S;
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<unknown>;
  /** The longest result it may give (MAX_RESULT_CHARS when not set). */
  maxChars?: number;
};
const tool = <S extends z.ZodType>(t: ElaraTool<S>): ElaraTool => t as unknown as ElaraTool;

const LIMIT_MAX = 25;
const limitOf = (n: number | undefined, dflt: number) => Math.max(1, Math.min(LIMIT_MAX, Math.round(n ?? dflt)));
const id = () => z.number().int().positive();
const text = (max: number) => z.string().trim().min(1).max(max);
const NOT_SALARY = /salary|pay|remun|wage|ctc|package|bank|id.?num|identity|passport|tax/i;
const PHASE_IDS = PHASES.map((p) => p.id) as [string, ...string[]];
const phaseLabel = (id: string) => PHASES.find((p) => p.id === id)?.label ?? id;
const stageBrief = (stage: string) => ({ stage: stageLabel(stage), phase: phaseLabel(stageInfo(stage)?.phase ?? "") });
const nextAction = (stage: string) => stageInfo(stage)?.next ?? null;

const REVIEW_LABEL: Record<string, string> = {
  none: "Not reviewed yet",
  ai_pending: "AI is marking it",
  ai_marked: "AI suggestions ready for HR to check",
  ai_failed: "AI marking failed: mark it by hand",
  confirmed: "Confirmed by HR",
};
const OUTCOME_LABEL: Record<string, string> = { passed: "Passed", unsuccessful: "Unsuccessful" };
const ATTEMPT_STATUS: Record<string, string> = {
  issued: "Code sent, not started",
  in_progress: "Writing now",
  submitted: "Submitted",
  expired: "Expired before it was finished",
  cancelled: "Cancelled",
};
const CONTRACT_LABEL: Record<string, string> = {
  draft: "Draft",
  sent: "Sent for signing",
  signed: "Signed",
  active: "Active",
  superseded: "Superseded by a newer version",
  cancelled: "Cancelled",
};
const NOTE_LABEL: Record<string, string> = {
  note: "Note",
  commendation: "Commendation",
  performance: "Performance",
  verbal_warning: "Verbal warning",
  written_warning: "Written warning",
  final_warning: "Final warning",
  incident: "Incident",
};
const WARNINGS = ["verbal_warning", "written_warning", "final_warning"];

/** "operations" matches a vacancy or position title; "12" its id. */
const vacancyFilter = (col: { vacancy: string; role: string }, param: string) =>
  `(${param} = '' or ${col.vacancy}.title ilike '%' || ${param} || '%' or ${col.vacancy}.id::text = ${param} or coalesce(${col.role}.title, '') ilike '%' || ${param} || '%')`;

// ---------------------------------------------------------------- candidates

type CandRow = {
  id: number;
  first_name: string;
  last_name: string;
  stage: string;
  stage_changed_at: string;
  applied_at: string | null;
  created_at: string;
  archived: boolean;
  is_demo: boolean;
  vacancy_title: string | null;
  role_title: string | null;
};

const candidateLine = (c: CandRow) => ({
  candidate_id: c.id,
  name: fullName(c),
  ...stageBrief(c.stage),
  in_stage_since: fmtDay(c.stage_changed_at),
  days_in_stage: daysSince(c.stage_changed_at),
  vacancy: c.vacancy_title ?? c.role_title ?? null,
  applied: fmtDay(c.applied_at ?? c.created_at),
  ...(c.archived ? { archived: true } : {}),
  ...(c.is_demo ? { demo_data: true } : {}),
  link: link.candidate(c.id),
});

async function mustCandidate(candidateId: number) {
  const c = await one<CandRow & Record<string, any>>(
    `select c.*, v.title as vacancy_title, v.id as vacancy_ref, r.title as role_title
       from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
      where c.id = $1`,
    [candidateId],
  );
  if (!c) throw new ToolProblem("No candidate with that number. Search by name with find_candidates.");
  if (c.anonymised_at) throw new ToolProblem("That applicant's details were removed under the POPIA retention rule.");
  return c;
}

const findCandidates = tool({
  name: "find_candidates",
  label: "Looking up candidates",
  description:
    "Find candidates (job applicants) by name, cell number or email, and/or list them by vacancy, stage or phase. " +
    "Returns up to 15 matches with their current stage, vacancy, days in stage and a link. " +
    "Use this first whenever a candidate is named, to get their candidate_id. A name search also finds hired, rejected and withdrawn candidates. " +
    "If several people match, ask which one. Not for employees (use find_employees).",
  caps: ["recruit", "assess", "interview"],
  input: z.strictObject({
    name_or_contact: text(100).optional().describe("Part of the name (e.g. 'Thandi' or 'Thandi Mok'), a cell number or an email"),
    vacancy: text(100).optional().describe("Vacancy or position title words (e.g. 'operations'), or the vacancy number"),
    stage: z.enum(STAGE_IDS).optional().describe("Only candidates at this exact stage"),
    phase: z.enum(PHASE_IDS).optional().describe("Only candidates in this phase of the pipeline"),
    include_closed: z.boolean().optional().describe("Also list hired, rejected, withdrawn and talent-pool candidates when listing (name searches always include them)"),
    limit: z.number().int().optional().describe("How many to return, 1 to 25 (default 15)"),
  }),
  run: async (i) => {
    const words = (i.name_or_contact ?? "")
      .split(/\s+/)
      .map((w) => w.replace(/[%_\\]/g, ""))
      .filter(Boolean);
    // A whole cell number matches however it is written (082…, 27 82…, +27 82…): the last nine
    // digits identify it. Six to eight digits match part of a number as typed.
    const typed = digits(i.name_or_contact ?? "");
    const phone = phoneKey(typed);
    const partPhone = !phone && typed.length >= 6 ? typed : "";
    const byName = words.length > 0;
    const phaseStages = i.phase ? STAGES.filter((s) => s.phase === i.phase).map((s) => s.id) : [];
    const limit = limitOf(i.limit, 15);
    const { rows } = await q<CandRow & { total: number }>(
      `select c.id, c.first_name, c.last_name, c.stage, c.stage_changed_at, c.applied_at, c.created_at, c.archived, c.is_demo,
              v.title as vacancy_title, r.title as role_title, count(*) over ()::int as total
         from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
        where c.anonymised_at is null
          and (cardinality($1::text[]) = 0
               or ($2 <> '' and right(regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g'), 9) = $2)
               or ($9 <> '' and regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g') like '%' || $9 || '%')
               or not exists (select 1 from unnest($1::text[]) w
                               where not (c.first_name ilike w || '%' or c.last_name ilike w || '%' or coalesce(c.email, '') ilike '%' || w || '%')))
          and ${vacancyFilter({ vacancy: "v", role: "r" }, "$3")}
          and ($4 = '' or c.stage = $4)
          and (cardinality($5::text[]) = 0 or c.stage = any($5))
          and ($6 or $4 <> '' or cardinality($5::text[]) > 0 or (not c.archived and c.stage <> all($7::text[])))
        order by c.stage_changed_at desc
        limit $8`,
      [words, phone, i.vacancy ?? "", i.stage ?? "", phaseStages, byName || !!i.include_closed, CLOSED_STAGES.concat("hired"), limit, partPhone],
    );
    const total = rows[0]?.total ?? 0;
    return {
      total_matching: total,
      candidates: rows.map(candidateLine),
      ...(total > rows.length ? { note: `Showing ${rows.length} of ${total}. Narrow it down, or open the Candidates screen.`, more_link: link.candidates() } : {}),
      ...(total === 0 ? { note: "No candidates match. Check the spelling, or search by cell number." } : {}),
    };
  },
});

const candidateDetails = tool({
  name: "candidate_details",
  label: "Opening the candidate's record",
  description:
    "Everything about one candidate: current stage and since when, the next step, stage history, vacancy, contact details, CV summary, screening answers, " +
    "number of notes and messages, the latest assessment (score, recommendation, review status), interviews and reference checks. " +
    "Never includes salary expectations. ID numbers only for roles with access to sensitive details, and only when include_private is true.",
  caps: ["recruit", "assess", "interview"],
  input: z.strictObject({
    candidate_id: id().describe("From find_candidates"),
    include_private: z.boolean().optional().describe("True only when the person explicitly asks for the candidate's ID number"),
  }),
  run: async (i, ctx) => {
    const c = await mustCandidate(i.candidate_id);
    const [history, notes, messages, attempts, interviews, refs, docs] = await Promise.all([
      q(
        `select h.from_stage, h.to_stage, h.at, h.automatic, h.note, u.name as by_name
           from candidate_stage_history h left join users u on u.id = h.by_user
          where h.candidate_id = $1 order by h.at desc, h.id desc limit 10`,
        [c.id],
      ),
      one<{ n: number; last: string | null }>("select count(*)::int as n, max(at) as last from candidate_notes where candidate_id = $1", [c.id]),
      one<{ n: number; last: string | null }>("select count(*)::int as n, max(at) as last from candidate_messages where candidate_id = $1", [c.id]),
      q(
        `select id, status, submitted_at, expires_at, review_status, outcome, result from attempts
          where candidate_id = $1 order by created_at desc`,
        [c.id],
      ),
      q(
        `select i.id, i.status, i.kind, coalesce(i.scheduled_at, i.interview_date::timestamp at time zone 'Africa/Johannesburg') as at,
                i.location, i.mode, i.platform, i.interviewers, i.result->>'decision' as decision, (i.result->>'total')::numeric as total
           from interviews i where i.candidate_id = $1 order by i.created_at desc limit 5`,
        [c.id],
      ),
      q("select status, count(*)::int as n from reference_checks where candidate_id = $1 group by status", [c.id]),
      q("select category, count(*)::int as n, bool_or(sensitive) as sensitive from documents where (owner_type = 'candidate' and owner_id = $1) or from_candidate = $1 group by category", [c.id]),
    ]);
    const latest = attempts.rows[0] as { id: number; status: string; submitted_at: string | null; expires_at: string | null; review_status: string; outcome: string | null; result: AttemptResult | null } | undefined;
    const details: Record<string, string> = {};
    for (const [k, v] of Object.entries((c.details ?? {}) as Record<string, unknown>)) {
      if (k === "cvSummary" || NOT_SALARY.test(k)) continue;
      const t = clip(v, 200);
      if (t) details[k] = t;
    }
    let idNumber: string | undefined;
    if (i.include_private) {
      if (!can(ctx.user, "sensitive")) idNumber = protectedUnavailable(ctx.user);
      else {
        idNumber = unseal<string>(c.id_number_enc) ?? "Not recorded";
        if (c.id_number_enc) await ctx.audit("elara.viewed_sensitive", "candidate", c.id, { field: "id_number" });
      }
    }
    return {
      candidate_id: c.id,
      name: fullName(c),
      ...stageBrief(c.stage),
      in_stage_since: fmtDay(c.stage_changed_at),
      days_in_stage: daysSince(c.stage_changed_at),
      next_step: nextAction(c.stage),
      vacancy: c.vacancy_title ? { title: c.vacancy_title, link: link.vacancy(c.vacancy_ref) } : null,
      position: c.role_title ?? null,
      source: c.source ?? null,
      applied: fmtDay(c.applied_at ?? c.created_at),
      cell: c.phone ?? null,
      email: c.email ?? null,
      popia_consent: c.consent_at ? fmtDay(c.consent_at) : "Not recorded",
      keep_on_file: !!c.keep_on_file,
      ...(c.archived ? { archived: true } : {}),
      ...(c.is_demo ? { demo_data: true } : {}),
      ...(idNumber !== undefined ? { id_number: idNumber } : {}),
      cv_summary: clip(c.details?.cvSummary, 500),
      details,
      applicant_message: clip(c.notes, 300),
      screening_answers: ((c.screening ?? []) as { q: string; a: string }[]).slice(0, 8).map((s) => ({ question: clip(s.q, 150), answer: clip(s.a, 250) ?? "No answer" })),
      stage_history: history.rows.map((h) => ({
        when: fmtDay(h.at),
        from: h.from_stage ? stageLabel(h.from_stage) : null,
        to: stageLabel(h.to_stage),
        by: h.automatic ? "automatic" : (h.by_name ?? "unknown"),
        note: clip(h.note, 160),
      })),
      notes: { count: notes?.n ?? 0, last: fmtDay(notes?.last) },
      messages_logged: { count: messages?.n ?? 0, last: fmtDay(messages?.last) },
      assessments: {
        count: attempts.rows.length,
        latest: latest
          ? {
              status: ATTEMPT_STATUS[latest.status] ?? latest.status,
              submitted: fmtDay(latest.submitted_at),
              ...(latest.status === "issued" ? { code_expires: fmtWhen(latest.expires_at) } : {}),
              score: fmtPct(latest.result?.overall),
              recommendation: latest.result?.recommendation && latest.result.recommendation !== "pending" ? `${recommendationLabel(latest.result.recommendation)} (advisory)` : null,
              review: REVIEW_LABEL[latest.review_status] ?? latest.review_status,
              outcome: latest.outcome ? OUTCOME_LABEL[latest.outcome] : "Not confirmed yet",
              link: link.attempt(latest.id),
            }
          : null,
      },
      interviews: interviews.rows.map((iv) => ({
        status: iv.status,
        kind: iv.kind,
        when: fmtWhen(iv.at),
        location: iv.location ?? null,
        interviewers: iv.interviewers ?? null,
        score: iv.total == null ? null : fmtPct(iv.total),
        suggested_outcome: iv.decision ? `${iv.decision} (scorecard suggestion)` : null,
        link: link.interview(iv.id),
      })),
      reference_checks: Object.fromEntries(refs.rows.map((r) => [r.status, r.n])),
      documents: docs.rows.filter((d) => !d.sensitive || can(ctx.user, "sensitive")).map((d) => `${d.category} (${d.n})`),
      link: link.candidate(c.id),
    };
  },
});

const pipelineSummary = tool({
  name: "pipeline_summary",
  label: "Checking the pipeline",
  description:
    "How the recruitment pipeline looks: how many active candidates are in each phase and stage (and how many have waited over 7 days), " +
    "and per open vacancy how many applicants are where. Optionally for one vacancy. For who needs action, use candidates_needing_action.",
  caps: ["recruit", "assess", "interview"],
  input: z.strictObject({
    vacancy: text(100).optional().describe("Only this vacancy: title words or vacancy number"),
  }),
  run: async (i) => {
    const v = i.vacancy ?? "";
    const [byStage, perVacancy, closed] = await Promise.all([
      q<{ stage: string; n: number; waiting: number }>(
        `select c.stage, count(*)::int as n, count(*) filter (where c.stage_changed_at < now() - interval '7 days')::int as waiting
           from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
          where not c.archived and c.anonymised_at is null and c.stage = any($2::text[]) and ${vacancyFilter({ vacancy: "v", role: "r" }, "$1")}
          group by c.stage`,
        [v, ACTIVE_STAGES],
      ),
      q(
        `select v.id, v.title, v.status, count(c.id)::int as total,
                count(c.id) filter (where c.stage = any($2::text[]))::int as active,
                count(c.id) filter (where c.stage = 'new')::int as new_applications,
                count(c.id) filter (where c.stage = 'hired')::int as hired
           from vacancies v left join candidates c on c.vacancy_id = v.id and not c.archived
           left join job_roles r on r.id = v.role_id
          where (v.status = 'open' or $1 <> '') and ${vacancyFilter({ vacancy: "v", role: "r" }, "$1")}
          group by v.id order by v.title limit 15`,
        [v, ACTIVE_STAGES],
      ),
      one<{ hired_month: number; closed_month: number }>(
        `select count(*) filter (where h.to_stage = 'hired')::int as hired_month,
                count(*) filter (where h.to_stage in ('rejected','withdrawn','talent_pool'))::int as closed_month
           from candidate_stage_history h join candidates c on c.id = h.candidate_id
           left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
          where h.at >= date_trunc('month', now() at time zone 'Africa/Johannesburg') at time zone 'Africa/Johannesburg'
            and ${vacancyFilter({ vacancy: "v", role: "r" }, "$1")}`,
        [v],
      ),
    ]);
    const count = new Map(byStage.rows.map((r) => [r.stage, r]));
    const phases = PHASES.filter((p) => p.id !== "hired" && p.id !== "closed")
      .map((p) => {
        const stages = STAGES.filter((s) => s.phase === p.id && count.has(s.id)).map((s) => ({
          stage: s.label,
          candidates: count.get(s.id)!.n,
          waiting_over_7_days: count.get(s.id)!.waiting,
        }));
        return { phase: p.label, candidates: stages.reduce((n, s) => n + s.candidates, 0), stages };
      })
      .filter((p) => p.candidates > 0);
    return {
      active_candidates: phases.reduce((n, p) => n + p.candidates, 0),
      phases,
      vacancies: perVacancy.rows.map((r) => ({ vacancy: r.title, status: r.status, applicants: r.total, active: r.active, new_applications: r.new_applications, hired: r.hired, link: link.vacancy(r.id) })),
      this_month: { hired: closed?.hired_month ?? 0, closed_unsuccessful_or_withdrawn: closed?.closed_month ?? 0 },
      link: link.pipeline(),
    };
  },
});

/** Active candidates who are waiting on HR, or whose wait on the candidate has gone on too long. */
export async function needingAction(vacancy = "") {
  const { rows } = await q<
    CandRow & {
      attempt_status: string | null;
      attempt_expires: string | null;
      review_status: string | null;
      attempt_outcome: string | null;
      pending_manual: number | null;
      next_interview: string | null;
    }
  >(
    `select c.id, c.first_name, c.last_name, c.stage, c.stage_changed_at, c.applied_at, c.created_at, c.archived, c.is_demo,
            v.title as vacancy_title, r.title as role_title,
            a.status as attempt_status, a.expires_at as attempt_expires, a.review_status, a.outcome as attempt_outcome, a.pending_manual,
            (select max(coalesce(i.scheduled_at, i.interview_date::timestamp at time zone 'Africa/Johannesburg'))
               from interviews i where i.candidate_id = c.id and i.status in ('scheduled','in_progress')) as next_interview
       from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
       left join lateral (select status, expires_at, review_status, outcome, coalesce((result->>'pendingManual')::int, 0) as pending_manual
                            from attempts where candidate_id = c.id order by created_at desc limit 1) a on true
      where not c.archived and c.anonymised_at is null and c.stage = any($2::text[]) and ${vacancyFilter({ vacancy: "v", role: "r" }, "$1")}`,
    [vacancy, ACTIVE_STAGES],
  );
  const now = Date.now();
  const out: (ReturnType<typeof candidateLine> & { action: string })[] = [];
  for (const c of rows) {
    const days = daysSince(c.stage_changed_at) ?? 0;
    let action: string | null = null;
    switch (c.stage) {
      case "assessment_sent":
        if (c.attempt_status === "expired" || (c.attempt_expires && new Date(c.attempt_expires).getTime() < now)) action = "The assessment code expired unused: resend it or close the application";
        else if (days >= 3) action = `Sent ${days} days ago and not started: send a reminder`;
        break;
      case "assessment_in_progress":
        if (days >= 1) action = "Started over a day ago and not submitted: check the assessment";
        break;
      case "assessment_completed":
        // the same words as the dashboard and the pipeline board (AI still marking, AI marking failed, …)
        action = boardNextAction({
          stage: c.stage,
          stageChangedAt: c.stage_changed_at,
          lastAttempt: c.attempt_status
            ? { status: c.attempt_status, reviewStatus: c.review_status, outcome: c.attempt_outcome, expiresAt: c.attempt_expires, pendingManual: c.pending_manual }
            : null,
        }).text;
        break;
      case "interview_scheduled":
      case "second_interview":
        if (!c.next_interview) action = "No interview date set: schedule it";
        else if (new Date(c.next_interview).getTime() < now - 864e5) action = "The interview date has passed: finish the scorecard";
        break;
      case "offer_sent":
        if (days >= 5) action = `Offer sent ${days} days ago: follow up with the candidate`;
        break;
      default:
        action = nextAction(c.stage);
    }
    if (action) out.push({ ...candidateLine(c), action });
  }
  // Longest wait first: what has been held up the most.
  out.sort((a, b) => (b.days_in_stage ?? 0) - (a.days_in_stage ?? 0));
  return out;
}

const candidatesNeedingAction = tool({
  name: "candidates_needing_action",
  label: "Checking who needs action",
  description:
    "Candidates who are waiting on HR (screening, results to confirm, interviews to schedule, decisions, offers) or whose wait on the candidate has gone on too long " +
    "(expired assessment codes, unanswered offers). Longest wait first, each with the next action. Use for 'what needs doing', 'who is stuck' or 'what is holding things up'.",
  caps: ["recruit", "assess", "interview"],
  input: z.strictObject({
    vacancy: text(100).optional().describe("Only this vacancy: title words or vacancy number"),
    limit: z.number().int().optional().describe("How many to return, 1 to 25 (default 10)"),
  }),
  run: async (i) => {
    const all = await needingAction(i.vacancy ?? "");
    const limit = limitOf(i.limit, 10);
    return {
      total: all.length,
      candidates: all.slice(0, limit),
      ...(all.length > limit ? { note: `Showing the ${limit} who have waited longest of ${all.length}.` } : {}),
      link: link.pipeline(),
    };
  },
});

// ---------------------------------------------------------------- vacancies

const vacancies = tool({
  name: "vacancies",
  label: "Looking at vacancies",
  description:
    "Vacancies: status (draft, open, closed), closing date, whether the advert has been approved, and how many applicants (new, active, hired). " +
    "Give a vacancy to get its details too (location, type, advertised salary, summary, requirements, where applicants came from).",
  caps: ["recruit"],
  input: z.strictObject({
    vacancy: text(100).optional().describe("One vacancy: title words or vacancy number"),
    status: z.enum(["open", "draft", "closed", "all"]).optional().describe("Default: open and draft"),
  }),
  run: async (i) => {
    const status = i.status ?? (i.vacancy ? "all" : "");
    const { rows } = await q(
      `select v.*, r.title as role_title, u.name as approved_by_name,
              (select count(*)::int from candidates c where c.vacancy_id = v.id and c.anonymised_at is null) as applicants,
              (select count(*)::int from candidates c where c.vacancy_id = v.id and c.stage = 'new') as new_applications,
              (select count(*)::int from candidates c where c.vacancy_id = v.id and not c.archived and c.stage = any($3::text[])) as active,
              (select count(*)::int from candidates c where c.vacancy_id = v.id and c.stage = 'hired') as hired,
              (select json_object_agg(src, n) from (select coalesce(c.source, 'Direct') src, count(*)::int n from candidates c where c.vacancy_id = v.id group by 1) s) as by_source
         from vacancies v left join job_roles r on r.id = v.role_id left join users u on u.id = v.advert_approved_by
        where ${vacancyFilter({ vacancy: "v", role: "r" }, "$1")}
          and ($2 = 'all' or ($2 = '' and v.status in ('open','draft')) or v.status = $2)
        order by (v.status = 'open') desc, v.updated_at desc limit 20`,
      [i.vacancy ?? "", status, ACTIVE_STAGES],
    );
    if (!rows.length) return { vacancies: [], note: i.vacancy ? "No vacancy matches that." : "There are no vacancies with that status.", link: link.vacancies() };
    const one1 = !!i.vacancy && rows.length === 1;
    return {
      vacancies: rows.map((v) => ({
        vacancy_id: v.id,
        title: v.title,
        position: v.role_title ?? null,
        status: v.status,
        closing_date: fmtDay(v.closing_date),
        advert_approved: v.advert_approved_at ? `Yes, ${fmtDay(v.advert_approved_at)}${v.approved_by_name ? ` by ${v.approved_by_name}` : ""}` : "Not yet",
        applicants: v.applicants,
        new_applications: v.new_applications,
        active_in_pipeline: v.active,
        hired: v.hired,
        ...(v.is_demo ? { demo_data: true } : {}),
        ...(one1
          ? {
              location: v.location ?? null,
              employment_type: v.employment_type ?? null,
              advertised_salary: v.salary || "Not advertised",
              seniority: v.seniority ?? null,
              summary: clip(v.summary, 400),
              requirements: clip(v.requirements, 500),
              applicants_by_source: v.by_source ?? {},
              screening_questions: (v.screening ?? []).slice(0, 8),
            }
          : {}),
        link: link.vacancy(v.id),
      })),
    };
  },
});

// ---------------------------------------------------------------- assessments

type AttemptFull = {
  id: number;
  candidate_id: number;
  first_name: string;
  last_name: string;
  role_title: string;
  vacancy_title: string | null;
  status: string;
  mode: string;
  submitted_at: string | null;
  expires_at: string | null;
  review_status: string;
  outcome: string | null;
  confirmed_at: string | null;
  confirmed_by_name: string | null;
  retake_of: number | null;
  result: AttemptResult | null;
  ai_report: AiReport | null;
  attempts_total: number;
};

const assessmentResults = tool({
  name: "assessment_results",
  label: "Reading assessment results",
  description:
    "The result of a candidate's assessment: overall score, the recommendation (advisory), score by section and by competency, knock-outs, integrity flags, " +
    "written answers still to mark, review status, the confirmed outcome, and the AI evaluation summary (strengths, weaknesses, concerns, areas to probe in the interview) when there is one. " +
    "Give candidate_id for their latest assessment, or attempt_id for a specific one.",
  caps: ["assess"],
  input: z.strictObject({
    candidate_id: id().optional(),
    attempt_id: id().optional().describe("A specific assessment, if known"),
  }),
  run: async (i) => {
    if (!i.candidate_id && !i.attempt_id) throw new ToolProblem("Give a candidate_id (from find_candidates) or an attempt_id.");
    const a = await one<AttemptFull>(
      `select a.id, a.candidate_id, c.first_name, c.last_name, r.title as role_title, v.title as vacancy_title, a.status, a.mode, a.submitted_at, a.expires_at,
              a.review_status, a.outcome, a.confirmed_at, u.name as confirmed_by_name, a.retake_of, a.result, a.ai_report,
              (select count(*)::int from attempts x where x.candidate_id = a.candidate_id) as attempts_total
         from attempts a join candidates c on c.id = a.candidate_id join job_roles r on r.id = a.role_id
         left join vacancies v on v.id = a.vacancy_id left join users u on u.id = a.confirmed_by
        where ($1::int is not null and a.id = $1) or ($1::int is null and a.candidate_id = $2)
        order by (a.status = 'submitted') desc, a.submitted_at desc nulls last, a.created_at desc limit 1`,
      [i.attempt_id ?? null, i.candidate_id ?? null],
    );
    if (!a) throw new ToolProblem(i.attempt_id ? "No assessment with that number." : "This candidate hasn't been sent an assessment yet.");
    const r = a.result;
    const rep = a.ai_report;
    const points = (xs: { point: string; evidence: string }[] | undefined, n: number) => (xs ?? []).slice(0, n).map((x) => ({ point: clip(x.point, 160), evidence: clip(x.evidence, 160) }));
    return {
      attempt_id: a.id,
      candidate: { name: fullName(a), link: link.candidate(a.candidate_id) },
      position: a.vacancy_title ?? a.role_title,
      status: ATTEMPT_STATUS[a.status] ?? a.status,
      mode: a.mode === "remote" ? "Remote" : "On site",
      submitted: fmtWhen(a.submitted_at),
      ...(a.status === "issued" ? { code_expires: fmtWhen(a.expires_at) } : {}),
      ...(a.retake_of ? { retake: true } : {}),
      assessments_for_this_candidate: a.attempts_total,
      score: fmtPct(r?.overall),
      recommendation: r?.recommendation && r.recommendation !== "pending" ? recommendationLabel(r.recommendation) : r ? "Pending: written answers still to mark" : null,
      recommendation_is_advisory: true,
      answered: r ? `${r.answered} of ${r.total}` : null,
      written_answers_to_mark: r?.pendingManual ?? 0,
      sections: (r?.sections ?? []).map((s) => ({ section: s.title, score: fmtPct(s.pct) })),
      competencies: (r?.competencies ?? []).filter((c) => c.pct != null).map((c) => ({ competency: c.competency, score: fmtPct(c.pct) })),
      knock_outs: (r?.knockouts ?? []).map((k) => clip(k.reason, 160)),
      integrity: r ? { major_flags: r.integrity.major, minor_flags: r.integrity.minor, pasted_characters: r.integrity.pastedChars, offline_seconds: r.integrity.offlineSeconds } : null,
      review: REVIEW_LABEL[a.review_status] ?? a.review_status,
      outcome: a.outcome ? `${OUTCOME_LABEL[a.outcome]}, confirmed ${fmtDay(a.confirmed_at)}${a.confirmed_by_name ? ` by ${a.confirmed_by_name}` : ""}` : "Not confirmed by HR yet",
      ai_evaluation: rep
        ? {
            advisory: "AI suggestion for HR to check, not a decision",
            recommendation: recommendationLabel(rep.recommendation),
            summary: clip(rep.summary, 600),
            strengths: points(rep.strengths, 4),
            weaknesses: points(rep.weaknesses, 4),
            concerns: points(rep.concerns, 4),
            interview_areas: (rep.interviewAreas ?? []).slice(0, 4).map((x) => clip(x, 160)),
            follow_up_questions: (rep.followUpQuestions ?? []).slice(0, 3).map((x) => clip(x, 200)),
          }
        : null,
      link: link.attempt(a.id),
    };
  },
});

const assessmentsAwaitingReview = tool({
  name: "assessments_awaiting_review",
  label: "Checking assessments to review",
  description:
    "Submitted assessments whose outcome HR hasn't confirmed yet (oldest first), with score, recommendation, written answers still to mark and AI review status. " +
    "Also counts assessments being written now and codes sent but not started.",
  caps: ["assess"],
  input: z.strictObject({
    limit: z.number().int().optional().describe("How many to return, 1 to 25 (default 10)"),
  }),
  run: async (i) => {
    const limit = limitOf(i.limit, 10);
    const [list, counts] = await Promise.all([
      q(
        `select a.id, a.submitted_at, a.review_status, (a.result->>'overall')::numeric as overall, a.result->>'recommendation' as recommendation,
                coalesce((a.result->>'pendingManual')::int, 0) as pending, c.id as candidate_id, c.first_name, c.last_name,
                coalesce(v.title, r.title) as position, count(*) over ()::int as total
           from attempts a join candidates c on c.id = a.candidate_id join job_roles r on r.id = a.role_id left join vacancies v on v.id = a.vacancy_id
          where a.status = 'submitted' and a.outcome is null and a.review_status <> 'confirmed'
          order by a.submitted_at asc limit $1`,
        [limit],
      ),
      one<{ live: number; not_started: number; expiring: number }>(
        `select count(*) filter (where status = 'in_progress')::int as live,
                count(*) filter (where status = 'issued' and (expires_at is null or expires_at > now()))::int as not_started,
                count(*) filter (where status = 'issued' and expires_at between now() and now() + interval '1 day')::int as expiring
           from attempts`,
      ),
    ]);
    const total = list.rows[0]?.total ?? 0;
    return {
      awaiting_review: total,
      assessments: list.rows.map((a) => ({
        attempt_id: a.id,
        candidate: fullName(a),
        candidate_id: a.candidate_id,
        position: a.position,
        submitted: fmtDay(a.submitted_at),
        days_waiting: daysSince(a.submitted_at),
        score: fmtPct(a.overall),
        recommendation: a.recommendation && a.recommendation !== "pending" ? `${recommendationLabel(a.recommendation)} (advisory)` : "Pending marking",
        written_answers_to_mark: a.pending,
        review: REVIEW_LABEL[a.review_status] ?? a.review_status,
        link: link.attempt(a.id),
      })),
      being_written_now: counts?.live ?? 0,
      codes_sent_not_started: counts?.not_started ?? 0,
      codes_expiring_within_a_day: counts?.expiring ?? 0,
      link: link.tests(),
    };
  },
});

// ---------------------------------------------------------------- interviews

const upcomingInterviews = tool({
  name: "upcoming_interviews",
  label: "Checking the interview diary",
  description:
    "Interviews that are scheduled or in progress over the next days (default 14), soonest first, with date and time, place, interviewers and the candidate. " +
    "Also lists scheduled interviews whose date has passed without a finished scorecard. Optionally for one candidate.",
  caps: ["interview"],
  input: z.strictObject({
    days: z.number().int().optional().describe("How many days ahead, 1 to 60 (default 14)"),
    candidate_id: id().optional(),
  }),
  run: async (i) => {
    const days = Math.max(1, Math.min(60, i.days ?? 14));
    const { rows } = await q(
      `select i.id, i.status, i.kind, coalesce(i.scheduled_at, i.interview_date::timestamp at time zone 'Africa/Johannesburg') as at,
              i.location, i.mode, i.platform, i.duration_min, i.interviewers, c.id as candidate_id, c.first_name, c.last_name, coalesce(v.title, r.title) as position, t.title as pack
         from interviews i join candidates c on c.id = i.candidate_id join interview_templates t on t.id = i.template_id
         left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
        where i.status in ('scheduled','in_progress') and ($2::int is null or i.candidate_id = $2)
          and coalesce(i.scheduled_at, i.interview_date::timestamp at time zone 'Africa/Johannesburg', now()) <= now() + make_interval(days => $1)
        order by at nulls last limit 30`,
      [days, i.candidate_id ?? null],
    );
    const now = Date.now();
    const line = (r: Record<string, any>) => ({
      interview_id: r.id,
      when: r.at ? fmtWhen(r.at) : "No date set",
      candidate: fullName(r as { first_name: string; last_name: string }),
      candidate_id: r.candidate_id,
      position: r.position,
      kind: r.kind,
      status: r.status === "in_progress" ? "Scorecard started" : "Scheduled",
      location: r.location ?? null,
      online: r.mode === "online" ? (r.platform || "online") : null,
      minutes: r.duration_min,
      interviewers: r.interviewers ?? null,
      link: link.interview(r.id),
    });
    const past = rows.filter((r) => r.at && new Date(r.at).getTime() < now - 2 * 3600_000);
    const coming = rows.filter((r) => !past.includes(r));
    return {
      upcoming: coming.map(line),
      date_passed_scorecard_not_finished: past.map(line),
      window: `Next ${days} days`,
      link: link.interviews(),
    };
  },
});

const interviewScorecard = tool({
  name: "interview_scorecard",
  label: "Reading the interview scorecard",
  description:
    "An interview's scorecard: status, interviewers, total score, the score per part, knock-outs, consistency flags, the pack's suggested outcome (advisory) and interviewer notes. " +
    "Give interview_id, or candidate_id for their latest interview.",
  caps: ["interview"],
  input: z.strictObject({
    interview_id: id().optional(),
    candidate_id: id().optional(),
  }),
  run: async (i) => {
    if (!i.candidate_id && !i.interview_id) throw new ToolProblem("Give an interview_id or a candidate_id.");
    const iv = await one<Record<string, any> & { first_name: string; last_name: string; result: InterviewResult | null }>(
      `select i.id, i.status, i.kind, coalesce(i.scheduled_at, i.interview_date::timestamp at time zone 'Africa/Johannesburg') as at, i.interviewers,
              i.notes, i.result, c.id as candidate_id, c.first_name, c.last_name, t.title as pack,
              (select count(*)::int from interviews x where x.candidate_id = i.candidate_id) as total
         from interviews i join candidates c on c.id = i.candidate_id join interview_templates t on t.id = i.template_id
        where ($1::int is not null and i.id = $1) or ($1::int is null and i.candidate_id = $2)
        order by (i.status = 'completed') desc, i.updated_at desc limit 1`,
      [i.interview_id ?? null, i.candidate_id ?? null],
    );
    if (!iv) throw new ToolProblem(i.interview_id ? "No interview with that number." : "This candidate hasn't had an interview yet.");
    const r = iv.result;
    return {
      interview_id: iv.id,
      candidate: { name: fullName(iv), link: link.candidate(iv.candidate_id) },
      pack: iv.pack,
      kind: iv.kind,
      when: fmtWhen(iv.at),
      status: iv.status,
      interviewers: iv.interviewers ?? null,
      interviews_for_this_candidate: iv.total,
      total_score: r?.total == null ? null : fmtPct(r.total),
      complete: r?.complete ?? false,
      suggested_outcome: r?.decision ? `${r.decision} (the pack's rule, advisory: the decision is HR's)` : null,
      suggestion_note: clip(r?.decisionNote, 200),
      parts: (r?.parts ?? []).map((p) => ({ part: p.title, points: p.points == null ? "Not scored" : `${p.points} of ${p.weight}`, questions_scored: `${p.answered} of ${p.total}` })),
      knock_outs: (r?.knockouts ?? []).map((k) => `${k.title}: ${clip(k.rule, 140)}`),
      consistency_flags: (r?.consistency ?? []).filter((c) => c.flag).map((c) => clip(`${c.claim} vs ${c.checkIn} (${c.detail})`, 220)),
      notes: clip(iv.notes, 500),
      link: link.interview(iv.id),
    };
  },
});

const referenceChecks = tool({
  name: "reference_checks",
  label: "Checking references",
  description:
    "A candidate's reference checks: each referee, their company and relationship, status (pending, completed, unreachable, declined), rating 1 to 5, " +
    "whether they would recommend the candidate, and notes. Referee contact numbers only for people who manage recruitment.",
  caps: ["recruit"],
  input: z.strictObject({ candidate_id: id() }),
  run: async (i, ctx) => {
    const c = await mustCandidate(i.candidate_id);
    const { rows } = await q(
      `select rc.*, u.name as checked_by_name from reference_checks rc left join users u on u.id = rc.checked_by
        where rc.candidate_id = $1 order by rc.created_at`,
      [c.id],
    );
    const contact = can(ctx.user, "recruit.manage");
    const RECOMMEND: Record<string, string> = { yes: "Yes", reservations: "With reservations", no: "No" };
    return {
      candidate: { name: fullName(c), link: link.candidate(c.id) },
      references: rows.map((r) => ({
        referee: r.referee_name,
        company: r.referee_company ?? null,
        relationship: r.relationship ?? null,
        status: r.status,
        rating: r.rating ? `${r.rating} of 5` : null,
        would_recommend: r.recommend ? RECOMMEND[r.recommend] : null,
        notes: clip(r.notes, 300),
        checked: r.checked_at ? `${fmtDay(r.checked_at)}${r.checked_by_name ? ` by ${r.checked_by_name}` : ""}` : null,
        ...(contact ? { phone: r.phone ?? null, email: r.email ?? null } : {}),
      })),
      ...(rows.length ? {} : { note: "No referees recorded yet." }),
    };
  },
});

// ---------------------------------------------------------------- team

type EmpRow = Record<string, any> & { id: number; first_name: string; last_name: string };

const employeeLine = (e: EmpRow) => ({
  employee_id: e.id,
  name: fullName(e),
  employee_no: e.employee_no ?? null,
  job_title: e.job_title ?? null,
  department: e.department ?? null,
  status: e.status === "notice" ? "Serving notice" : e.status === "left" ? "Left" : "Active",
  started: fmtDay(e.start_date),
  ...(e.is_demo ? { demo_data: true } : {}),
  link: link.employee(e.id),
});

async function mustEmployee(employeeId: number) {
  const e = await one<EmpRow>("select * from employees where id = $1", [employeeId]);
  if (!e) throw new ToolProblem("No employee with that number. Search by name with find_employees.");
  return e;
}

const findEmployees = tool({
  name: "find_employees",
  label: "Looking up employees",
  description:
    "Find employees (staff on the team) by name or employee number, or list them by department or status. Returns job title, department, status and start date with a link. " +
    "Use this first whenever an employee is named, to get their employee_id. Not for job applicants (use find_candidates).",
  caps: ["team"],
  input: z.strictObject({
    name: text(100).optional().describe("Part of the name or the employee number (e.g. PF-004)"),
    department: text(100).optional(),
    status: z.enum(["current", "left", "all"]).optional().describe("Default: current (active and serving notice)"),
  }),
  run: async (i) => {
    const words = (i.name ?? "")
      .split(/\s+/)
      .map((w) => w.replace(/[%_\\]/g, ""))
      .filter(Boolean);
    const { rows } = await q<EmpRow>(
      `select * from employees e
        where (cardinality($1::text[]) = 0 or not exists (select 1 from unnest($1::text[]) w
                where not (e.first_name ilike w || '%' or e.last_name ilike w || '%' or coalesce(e.employee_no, '') ilike w)))
          and ($2 = '' or coalesce(e.department, '') ilike '%' || $2 || '%' or coalesce(e.job_title, '') ilike '%' || $2 || '%')
          and ($3 = 'all' or ($3 = 'left' and e.status = 'left') or ($3 = 'current' and e.status <> 'left'))
        order by e.status = 'left', e.last_name, e.first_name limit 30`,
      [words, i.department ?? "", i.status ?? (words.length ? "all" : "current")],
    );
    return { employees: rows.map(employeeLine), ...(rows.length ? {} : { note: "No employees match." }), link: link.team() };
  },
});

const employeeDetails = tool({
  name: "employee_details",
  label: "Opening the employee file",
  description:
    "One employee's file: job, department, manager, start date, probation, status, work contact details, leave balances and leave coming up, the latest contract's status, " +
    "the newest files in their personnel file (read one with read_document), and (for roles that can see them) notes and active warnings. Salary (needs pay access) and ID number, tax number, bank details, address and date of birth " +
    "(need sensitive access) only when include_private is true.",
  caps: ["team"],
  input: z.strictObject({
    employee_id: id().describe("From find_employees"),
    include_private: z.boolean().optional().describe("True only when the person explicitly asks for salary, ID number, tax number, bank details, address or date of birth"),
  }),
  run: async (i, ctx) => {
    const e = await mustEmployee(i.employee_id);
    const seesNotes = can(ctx.user, "team.edit") || can(ctx.user, "sensitive");
    const [leave, notes, contract, files] = await Promise.all([
      q<LeaveRecord & { note: string | null }>("select * from leave_records where employee_id = $1 order by start_date desc", [e.id]),
      seesNotes ? q("select kind, title, valid_until, created_at from employee_notes where employee_id = $1 order by created_at desc", [e.id]) : null,
      one(
        "select id, title, status, version, effective_date, updated_at, coalesce(signed_document_id, document_id) as file_id from employment_contracts where employee_id = $1 and status <> 'superseded' order by version desc, id desc limit 1",
        [e.id],
      ),
      personnelFile(ctx.user, e.id),
    ]);
    const today = saDay();
    const probationEnd = probationLastDay({ start_date: e.start_date, probation_months: e.probation_months, probation_end_date: e.probation_end_date });
    const balances = leaveBalances(e.start_date, leave.rows, undefined, e.days_per_week);
    const out: Record<string, unknown> = {
      ...employeeLine(e),
      branch: e.branch ?? null,
      manager: e.manager ?? null,
      employment_type: e.employment_type ?? null,
      probation: probationEnd ? (probationEnd >= today ? `On probation until ${fmtDay(probationEnd)}` : `Ended ${fmtDay(probationEnd)}`) : null,
      working_hours: e.working_hours ?? null,
      ...(e.status !== "active" ? { end_date: fmtDay(e.end_date), end_reason: e.end_reason ?? null } : {}),
      cell: e.phone ?? null,
      email: e.email ?? null,
      leave_balances: balances
        ? Object.fromEntries(Object.entries(balances).map(([k, b]) => [k, { days_left: b.balance, taken: b.taken, entitled: b.entitled, cycle: `${fmtDay(b.from)} to ${fmtDay(b.to)}`, ...(b.note ? { note: b.note } : {}) }]))
        : "No start date recorded, so balances can't be worked out",
      leave_now_or_coming_up: leave.rows
        .filter((l) => l.status === "approved" && l.end_date >= today)
        .slice(0, 4)
        .map((l) => ({ type: LEAVE_LABELS[l.type], from: fmtDay(l.start_date), to: fmtDay(l.end_date), days: Number(l.days) })),
      contract: contract
        ? {
            title: contract.title,
            status: CONTRACT_LABEL[contract.status] ?? contract.status,
            version: contract.version,
            effective: fmtDay(contract.effective_date),
            ...(contract.file_id ? { document_id: contract.file_id } : {}),
            link: link.contract(contract.id),
          }
        : "No contract recorded yet",
      personnel_file: {
        files: files.open.slice(0, 12).map(docLine),
        ...(files.open.length > 12 ? { more: `${files.open.length - 12} older files: list them with employee_documents.` } : {}),
        ...(files.restricted ? { restricted: files.restricted } : {}),
        files_link: filesLink(e.id),
      },
    };
    if (notes) {
      const counts: Record<string, number> = {};
      for (const n of notes.rows) counts[NOTE_LABEL[n.kind] ?? n.kind] = (counts[NOTE_LABEL[n.kind] ?? n.kind] ?? 0) + 1;
      out.notes_and_warnings = counts;
      out.active_warnings = notes.rows
        .filter((n) => WARNINGS.includes(n.kind) && (!n.valid_until || n.valid_until >= today))
        .map((n) => ({ kind: NOTE_LABEL[n.kind], title: clip(n.title, 120), given: fmtDay(n.created_at), valid_until: fmtDay(n.valid_until) ?? "No end date" }));
    }
    if (i.include_private) {
      const asked: string[] = [];
      if (can(ctx.user, "pay")) {
        const s = unseal<number>(e.salary_enc);
        out.monthly_salary = s == null ? "Not recorded" : fmtRand(s);
        asked.push("salary");
      } else out.monthly_salary = "Not available to your role (needs pay access).";
      if (can(ctx.user, "sensitive")) {
        out.id_number = unseal<string>(e.id_number_enc) ?? "Not recorded";
        out.tax_number = unseal<string>(e.tax_number_enc) ?? "Not recorded";
        out.bank_details = unseal<string>(e.bank_enc) ?? "Not recorded";
        out.address = unseal<string>(e.address_enc) ?? "Not recorded";
        out.date_of_birth = fmtDay(e.date_of_birth) ?? "Not recorded";
        out.emergency_contact = e.emergency_contact ?? "Not recorded";
        asked.push("id_number", "tax_number", "bank", "address");
      } else
        out.protected_details = protectedUnavailable(ctx.user, "ID number, tax number, bank details, address and date of birth aren't part of your access.");
      if (asked.length) await ctx.audit("elara.viewed_sensitive", "employee", e.id, { fields: asked });
    }
    return out;
  },
});

const leaveBalancesTool = tool({
  name: "leave_balances",
  label: "Checking leave",
  description:
    "Leave (BCEA, in working days by the days someone works a week: annual 15 a year for 5 days, 18 for 6; sick 30 per 3 years for 5 days, 36 for 6; family responsibility 3 a year from 4 days a week). For one employee: balances and their leave over the last year. " +
    "Without an employee: everyone's balances, who is on leave today and who is away in the next 14 days.",
  caps: ["team"],
  input: z.strictObject({ employee_id: id().optional() }),
  run: async (i) => {
    const today = saDay();
    if (i.employee_id) {
      const e = await mustEmployee(i.employee_id);
      const recs = (await q<LeaveRecord>("select * from leave_records where employee_id = $1 order by start_date desc", [e.id])).rows;
      const b = leaveBalances(e.start_date, recs, undefined, e.days_per_week);
      return {
        employee: { name: fullName(e), link: link.employee(e.id) },
        balances: b
          ? Object.fromEntries(Object.entries(b).map(([k, x]) => [k, { days_left: x.balance, taken: x.taken, entitled: x.entitled, cycle: `${fmtDay(x.from)} to ${fmtDay(x.to)}`, ...(x.note ? { note: x.note } : {}) }]))
          : "No start date recorded, so balances can't be worked out",
        recent_leave: recs.slice(0, 8).map((l) => ({ type: LEAVE_LABELS[l.type], from: fmtDay(l.start_date), to: fmtDay(l.end_date), days: Number(l.days), status: l.status })),
      };
    }
    const emps = (await q<EmpRow>("select id, first_name, last_name, start_date, days_per_week from employees where status <> 'left' order by last_name, first_name")).rows;
    const recs = (await q<LeaveRecord & { employee_id: number }>("select * from leave_records where start_date > now() - interval '3 years' order by start_date")).rows;
    const soon = saToday(new Date(Date.now() + 14 * 864e5));
    const nameOf = (id: number) => {
      const e = emps.find((x) => x.id === id);
      return e ? fullName(e) : "Former employee";
    };
    const approved = recs.filter((r) => r.status === "approved");
    return {
      employees: emps.map((e) => {
        const b = leaveBalances(e.start_date, recs.filter((r) => r.employee_id === e.id), undefined, e.days_per_week);
        return {
          name: fullName(e),
          employee_id: e.id,
          annual_days_left: b?.annual.balance ?? null,
          sick_days_left: b?.sick.balance ?? null,
          family_days_left: b?.family.balance ?? null,
          link: link.employee(e.id),
        };
      }),
      on_leave_today: approved.filter((r) => r.start_date <= today && r.end_date >= today).map((r) => ({ name: nameOf(r.employee_id), type: LEAVE_LABELS[r.type], back_after: fmtDay(r.end_date) })),
      next_14_days: approved
        .filter((r) => r.start_date > today && r.start_date <= soon)
        .map((r) => ({ name: nameOf(r.employee_id), type: LEAVE_LABELS[r.type], from: fmtDay(r.start_date), to: fmtDay(r.end_date), days: Number(r.days) })),
      link: link.leave(),
    };
  },
});

const contractsStatus = tool({
  name: "contracts_status",
  label: "Checking contracts",
  description:
    "Employment contracts: each employee's current contract with its status (draft, sent for signing, signed, active; ended once they left), version and effective date, " +
    "and which current employees have no signed or active contract yet. Optionally for one employee or one status. Never includes pay values.",
  caps: ["team"],
  input: z.strictObject({
    employee_id: id().optional(),
    status: z.enum(["draft", "sent", "signed", "active", "superseded", "cancelled", "ended"]).optional(),
  }),
  run: async (i) => {
    const [list, missing] = await Promise.all([
      q(
        `select ec.id, ec.title, ec.status, ec.version, ec.effective_date, ec.updated_at, e.id as employee_id, e.first_name, e.last_name
           from employment_contracts ec join employees e on e.id = ec.employee_id
          where ($1::int is null or ec.employee_id = $1)
            and (($2 = '' and ec.status not in ('superseded','cancelled') and ($1::int is not null or ec.status <> 'ended')) or ec.status = $2)
          order by ec.updated_at desc limit 30`,
        [i.employee_id ?? null, i.status ?? ""],
      ),
      q<EmpRow>(
        `select e.id, e.first_name, e.last_name, e.start_date from employees e
          where e.status <> 'left' and ($1::int is null or e.id = $1)
            and not exists (select 1 from employment_contracts ec where ec.employee_id = e.id and ec.status in ('signed','active'))
          order by e.last_name`,
        [i.employee_id ?? null],
      ),
    ]);
    const counts: Record<string, number> = {};
    for (const c of list.rows) counts[CONTRACT_LABEL[c.status]] = (counts[CONTRACT_LABEL[c.status]] ?? 0) + 1;
    return {
      by_status: counts,
      contracts: list.rows.map((c) => ({
        employee: fullName(c),
        employee_id: c.employee_id,
        title: c.title,
        status: CONTRACT_LABEL[c.status] ?? c.status,
        version: c.version,
        effective: fmtDay(c.effective_date),
        last_changed: fmtDay(c.updated_at),
        link: link.contract(c.id),
      })),
      without_signed_contract: missing.rows.map((e) => ({ name: fullName(e), started: fmtDay(e.start_date), link: link.employee(e.id) })),
      link: link.contracts(),
    };
  },
});

// ---------------------------------------------------------------- personnel files
//
// The owner, 10 Nov 2026: "Ai does not read info from employees contracts and documents". Elara lists the files in an
// employee's personnel file and reads them: the text of a Word document or PDF, a scan or photo as the picture it is.
// Who may open which file is the Documents tab's rule; ID, tax and bank numbers and dates of birth are taken out of the
// text unless the person asked for them and may see them, and amounts unless their role sees pay.

type DocRow = { id: number; category: string; filename: string; mime: string; size: number; sensitive: boolean; uploaded_at: string; expires_on: string | null };

const KIND_IDS = Object.keys(CATEGORIES) as [string, ...string[]];
const kindOf = (category: string) => CATEGORIES[category]?.label ?? CATEGORIES.other.label;
const filesLink = (employeeId: number) => `${link.employee(employeeId)}?tab=documents`;
const docLine = (d: DocRow) => ({
  document_id: d.id,
  kind: kindOf(d.category),
  file: d.filename,
  uploaded: fmtDay(d.uploaded_at),
  ...(d.expires_on ? { expires: fmtDay(d.expires_on) } : {}),
});

/** Why this person can't open a file, as the Documents tab decides it; null when they can. */
function docRefusal(user: SessionUser, d: { category: string; sensitive: boolean }) {
  if (CATEGORIES[d.category]?.hrOnly && !can(user, "team.edit")) return "Warnings and disciplinary records aren't part of this person's access.";
  if (d.sensitive && !can(user, "sensitive")) return protectedUnavailable(user, "Protected files (ID, certificates, bank, tax, medical and pay documents) aren't part of this person's access.");
  return null;
}

/** The files in one personnel file that this person can open, newest first, and a line on those they can't. */
async function personnelFile(user: SessionUser, employeeId: number, category = "") {
  const { rows } = await q<DocRow>(
    `select id, category, filename, mime, size, sensitive, uploaded_at, expires_on from documents
      where owner_type = 'employee' and owner_id = $1 and ($2 = '' or category = $2) order by uploaded_at desc, id desc`,
    [employeeId, category],
  );
  const open = rows.filter((d) => !docRefusal(user, d));
  const shut = rows.filter((d) => docRefusal(user, d));
  const why = [...new Set(shut.map((d) => docRefusal(user, d)))].join(" ");
  return { open, restricted: shut.length ? `${shut.length} more ${shut.length === 1 ? "file" : "files"} not shown. ${why}` : null };
}

const FILES_MAX = 40;

const employeeDocuments = tool({
  name: "employee_documents",
  label: "Looking through the personnel file",
  description:
    "The files in one employee's personnel file (the Documents tab), newest first: contracts, letters of appointment, duties & responsibilities, letters, warnings, reviews, " +
    "payslips, certificates and other uploads, each with its document_id, kind, file name and upload date. Read one with read_document. Optionally only one kind.",
  caps: ["team"],
  input: z.strictObject({
    employee_id: id().describe("From find_employees"),
    kind: z.enum(KIND_IDS).optional().describe("Only this kind, e.g. contract, duties, appointment, letter, warning, review, payslip"),
  }),
  run: async (i, ctx) => {
    const e = await mustEmployee(i.employee_id);
    const f = await personnelFile(ctx.user, e.id, i.kind);
    return {
      employee: { name: fullName(e), link: link.employee(e.id) },
      files: f.open.slice(0, FILES_MAX).map(docLine),
      ...(f.open.length > FILES_MAX ? { more: `${f.open.length - FILES_MAX} older files not listed: ask for one kind at a time.` } : {}),
      ...(f.restricted ? { restricted: f.restricted } : {}),
      ...(f.open.length || f.restricted ? {} : { note: i.kind ? `No ${kindOf(i.kind)} in this personnel file.` : "No files in this personnel file yet." }),
      files_link: filesLink(e.id),
    };
  },
});

/** A long file comes in parts of about this many characters (about 10,000 words of a contract fit in one). */
export const PART_CHARS = 40_000;
/** A scan goes to Claude as pictures of its pages: up to this many pages, and this many bytes in one question. */
const SCAN_PAGES_MAX = 30;
const SCAN_BYTES_PER_QUESTION = 20 * 1024 * 1024;

// in a file's text, beyond scrubPersonal (13-digit ID numbers, dates of birth, age, protected details)
const PRIVATE_IN_FILES: [RegExp, string][] = [
  [/\b(?:bank\s+)?(?:account|acc|a\/c)\.?\s*(?:no\.?|number|#)?\s*[:\-]?\s*\d[\d -]{5,}\d\b/gi, "[bank account removed]"],
  [/\b(?:income\s+)?tax\s*(?:reference\s*|ref\.?\s*)?(?:no\.?|number|#)\s*[:\-]?\s*\d[\d -]{6,}\d\b/gi, "[tax number removed]"],
  [/\bpassport\s*(?:no\.?|number|#)?\s*[:\-]?\s*[A-Z]{0,2}\d{6,9}\b/gi, "[passport number removed]"],
];
const AMOUNTS = [/\b(?:R|ZAR)\s?\d{1,3}(?:[ ,]\d{3})*(?:[.,]\d{1,2})?(?!\d)/g, /\b\d{1,3}(?:[ ,]\d{3})*(?:[.,]\d{2})?\s?rand\b/gi];

/** The text with private numbers and/or amounts taken out, and what was taken out. */
export function fileTextFor(text: string, o: { keepPrivate: boolean; keepAmounts: boolean }) {
  let out = text;
  const removed = new Set<"private" | "amounts">();
  const take = (re: RegExp, put: string, what: "private" | "amounts") => {
    out = out.replace(re, () => (removed.add(what), put));
  };
  if (!o.keepPrivate) {
    for (const [re, put] of PRIVATE_IN_FILES) take(re, put, "private");
    const scrubbed = scrubPersonal(out);
    if (scrubbed !== out) removed.add("private");
    out = scrubbed;
  }
  if (!o.keepAmounts) for (const re of AMOUNTS) take(re, "[amount removed]", "amounts");
  return { text: out, removed };
}

/** A text in parts of at most `size` characters, cut between paragraphs (or lines, or words) where it can be. */
export function partsOf(text: string, size = PART_CHARS) {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > size) {
    const at = [rest.lastIndexOf("\n\n", size), rest.lastIndexOf("\n", size), rest.lastIndexOf(" ", size)].find((n) => n > size / 2) ?? size;
    parts.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  parts.push(rest);
  return parts;
}

/** A tool result with files for Claude to look at (a scan's pages, a photo) besides its data. */
export class WithFiles {
  constructor(
    readonly data: unknown,
    readonly files: Anthropic.Beta.Messages.BetaContentBlockParam[],
  ) {}
}

const readDocumentTool = tool({
  name: "read_document",
  label: "Reading the document",
  description:
    "What one file in an employee's personnel file says (document_id from employee_documents or employee_details): a contract's hours, leave, notice period or pay, " +
    "the duties & responsibilities, what a letter, warning or review says. Returns the file's text, or its pages to look at when it is a scan. " +
    "A long file comes in parts: ask for the next part when the answer isn't in this one. ID, tax and bank numbers and dates of birth in the text come out " +
    "unless include_private is true.",
  caps: ["team"],
  maxChars: PART_CHARS + 8_000,
  input: z.strictObject({
    document_id: id().describe("From employee_documents or employee_details"),
    part: z.number().int().min(1).max(100).optional().describe("Which part of a long file. Default 1"),
    include_private: z.boolean().optional().describe("True only when the person explicitly asks for an ID number, tax number, bank details or date of birth in the file"),
  }),
  run: async (i, ctx) => {
    const d = await one<DocRow & { owner_type: string; owner_id: number; data: Buffer }>(
      "select id, owner_type, owner_id, category, filename, mime, size, sensitive, uploaded_at, expires_on, data from documents where id = $1",
      [i.document_id],
    );
    if (!d || d.owner_type !== "employee") throw new ToolProblem("No file with that number in a personnel file. List the employee's files with employee_documents.");
    const refusal = docRefusal(ctx.user, d);
    if (refusal) throw new ToolProblem(refusal);
    const e = await mustEmployee(d.owner_id);
    const about = { employee: { name: fullName(e), link: link.employee(e.id) }, ...docLine(d), files_link: filesLink(e.id) };
    const viewed = (extra: Record<string, unknown> = {}) =>
      ctx.audit(d.sensitive ? "elara.document_viewed_sensitive" : "elara.document_viewed", "employee", e.id, { documentId: d.id, ...extra });
    if (d.mime === "application/msword")
      throw new ToolProblem("This is an old Word file (.doc), which can't be read here. Saved as PDF or .docx and uploaded again, it can be. It opens from the personnel file.");
    const buf = decryptBuffer(d.data);
    let text = "";
    let pages = 1;
    if (d.mime === DOCX) text = docxText(buf);
    else if (d.mime === "application/pdf") ({ text, pages } = await pdfText(buf));
    const letters = (text.match(/\p{L}/gu) ?? []).length;
    const hasText = d.mime === DOCX ? letters > 0 : letters >= 40 * Math.max(1, pages);

    if (hasText) {
      const sensitiveOk = can(ctx.user, "sensitive");
      const keepPrivate = !!i.include_private && sensitiveOk;
      const read = fileTextFor(text, { keepPrivate, keepAmounts: can(ctx.user, "pay") });
      const parts = partsOf(read.text);
      const n = i.part ?? 1;
      if (n > parts.length) throw new ToolProblem(parts.length === 1 ? "That file is short: it has only one part." : `That file has only ${parts.length} parts.`);
      await viewed(parts.length > 1 ? { part: n } : {});
      if (keepPrivate) await ctx.audit("elara.viewed_sensitive", "employee", e.id, { fields: ["document"], documentId: d.id });
      const takenOut: string[] = [];
      if (read.removed.has("private"))
        takenOut.push(
          sensitiveOk
            ? "ID, tax and bank numbers and dates of birth are taken out. Read it again with include_private only if the person asks for one of them."
            : `ID, tax and bank numbers and dates of birth are taken out. ${protectedUnavailable(ctx.user, "They aren't part of this person's access.")}`,
        );
      if (read.removed.has("amounts")) takenOut.push("Amounts are taken out: pay isn't part of this person's access.");
      return {
        ...about,
        ...(parts.length > 1 ? { part: `${n} of ${parts.length}`, ...(n < parts.length ? { next: `Part ${n + 1} has the rest.` } : {}) } : {}),
        ...(takenOut.length ? { taken_out: takenOut.join(" ") } : {}),
        text: parts[n - 1],
      };
    }

    // no text to read: a scan (or a photo), given to Claude as the picture it is. Nothing can be taken out of a
    // picture, so only for a role that may see everything in it (protected details unlocked, and pay).
    if (d.mime === DOCX) throw new ToolProblem("This Word file has no text in it (perhaps only a picture). It opens from the personnel file.");
    if (!can(ctx.user, "sensitive") || !can(ctx.user, "pay"))
      throw new ToolProblem(
        mayUnlock(ctx.user)
          ? "This file is a scan (a picture of the pages), and private details can't be taken out of a picture. Protected details are locked right now: unlock them with your password (the shield at the bottom of the menu), then ask again."
          : "This file is a scan (a picture of the pages), so it can't be read here for this person's access. It opens from the personnel file.",
      );
    if (d.mime === "application/pdf" && pdfEncrypted(buf)) throw new ToolProblem("This PDF is locked with a password, so it can't be read. It opens from the personnel file.");
    if (d.mime === "application/pdf" && !pages) throw new ToolProblem("This PDF can't be opened: it may be damaged. It opens from the personnel file.");
    if (pages > SCAN_PAGES_MAX) throw new ToolProblem(`This scan has ${pages} pages, too many to read here. It opens from the personnel file.`);
    ctx.fileBytes = (ctx.fileBytes ?? 0) + buf.length;
    if (ctx.fileBytes > SCAN_BYTES_PER_QUESTION) throw new ToolProblem("That's too many scans for one question. Ask about one file at a time.");
    let block: Anthropic.Beta.Messages.BetaContentBlockParam;
    try {
      block = fileBlock(buf, d.mime);
    } catch (err) {
      if (err instanceof DocReadError) throw new ToolProblem(err.message);
      throw err;
    }
    await viewed({ scan: true });
    return new WithFiles(
      { ...about, scan: `A scan${pages > 1 ? ` of ${pages} pages` : ""}: read it from the picture. Quote ID, tax and bank numbers and dates of birth only if the person asked for them.` },
      [block],
    );
  },
});

// ---------------------------------------------------------------- overview & help

const dashboardSummary = tool({
  name: "dashboard_summary",
  label: "Checking the dashboard",
  description:
    "The headline figures this person's role can see. Recruitment: open vacancies, new applicants this week, under review, shortlisted, assessments outstanding and awaiting review, " +
    "interviews in the next 7 days, offers pending, hired this month, average assessment score, candidates needing action. Team: employees, on leave today, on probation, contracts not yet signed. " +
    "Use for 'how are we doing' or 'give me a summary'.",
  caps: [],
  input: z.strictObject({}),
  run: async (_i, ctx) => {
    const out: Record<string, unknown> = {};
    const u = ctx.user;
    if (can(u, "recruit") || can(u, "assess") || can(u, "interview")) {
      const r = await one(
        `select
           (select count(*)::int from vacancies where status = 'open') as open_vacancies,
           (select count(*)::int from candidates where coalesce(applied_at, created_at) >= now() - interval '7 days' and anonymised_at is null) as new_applicants_7_days,
           (select count(*)::int from candidates where not archived and stage in ('new','screening','review')) as under_review,
           (select count(*)::int from candidates where not archived and stage = 'shortlisted') as shortlisted,
           (select count(*)::int from attempts where status = 'in_progress' or (status = 'issued' and (expires_at is null or expires_at > now()))) as assessments_outstanding,
           (select count(*)::int from attempts where status = 'submitted' and outcome is null and review_status <> 'confirmed') as assessments_awaiting_review,
           (select count(*)::int from interviews where status in ('scheduled','in_progress')
               and coalesce(scheduled_at, interview_date::timestamp at time zone 'Africa/Johannesburg') between now() - interval '2 hours' and now() + interval '7 days') as interviews_next_7_days,
           (select count(*)::int from candidates where not archived and stage in ('offer_pending','offer_sent')) as offers_pending,
           (select count(distinct candidate_id)::int from candidate_stage_history where to_stage = 'hired'
               and at >= date_trunc('month', now() at time zone 'Africa/Johannesburg') at time zone 'Africa/Johannesburg') as hired_this_month,
           (select round(avg((result->>'overall')::numeric))::int from attempts where status = 'submitted' and submitted_at > now() - interval '90 days' and result->>'overall' is not null) as average_score_90_days`,
      );
      const action = await needingAction();
      out.recruitment = {
        ...r,
        average_score_90_days: r?.average_score_90_days == null ? "No assessments in the last 90 days" : `${r.average_score_90_days}%`,
        candidates_needing_action: action.length,
        links: { pipeline: link.pipeline(), assessments: link.tests(), vacancies: link.vacancies() },
      };
    }
    if (can(u, "team")) {
      const today = saDay();
      const t = await one(
        `select
           (select count(*)::int from employees where status <> 'left') as employees,
           (select count(*)::int from employees where status = 'notice') as serving_notice,
           (select count(distinct employee_id)::int from leave_records where status = 'approved' and start_date <= $1::date and end_date >= $1::date) as on_leave_today,
           (select count(*)::int from employees e where e.status <> 'left' and e.start_date <= $1::date and ${probationLastDaySql("e")} >= $1::date) as on_probation,
           (select count(*)::int from employment_contracts where status in ('draft','sent')) as contracts_draft_or_sent,
           (select count(*)::int from employees e where status <> 'left' and not exists
              (select 1 from employment_contracts ec where ec.employee_id = e.id and ec.status in ('signed','active'))) as without_signed_contract`,
        [today],
      );
      out.team = { ...t, links: { employees: link.team(), leave: link.leave(), contracts: link.contracts() } };
    }
    if (!Object.keys(out).length) return { note: "There are no figures for your role on the dashboard." };
    return out;
  },
});

// What's due (the owner, 23 Nov 2026: A18). Read-only: the same list as the Reminders page, for this person's role.
const reminders = tool({
  name: "reminders",
  label: "Checking what's due",
  description:
    "What is due or overdue for this person's role, most urgent first: the same list as the Reminders page. Probation decisions, contracts and documents not signed, " +
    "documents running out, onboarding and leaving checklists, performance reviews, knowledge checks, SARS, UIF and Compensation Fund dates, payslips. " +
    "Each has a tone (bad: overdue or urgent; warn: soon; info: for information), a due date when it has one, the next step and a link to the screen that does it. " +
    "Use for 'what's due', 'what do I need to do', 'anything overdue'. It changes nothing.",
  caps: ["team", "pay"],
  input: z.strictObject({ limit: z.number().int().optional().describe(`How many to give (default 15, at most ${LIMIT_MAX}).`) }),
  run: async (i, ctx) => {
    const { remindersFor } = await import("../routes/people.js");
    const all = await remindersFor(ctx.user);
    const n = limitOf(i.limit, 15);
    if (!all.length) return { total: 0, note: "Nothing is due." };
    return {
      total: all.length,
      urgent: all.filter((r) => r.tone === "bad").length,
      reminders: all.slice(0, n).map((r) => ({ title: r.title, ...(r.detail ? { detail: r.detail } : {}), tone: r.tone, due: r.due ? fmtDay(r.due) : null, next_step: r.action, link: r.link })),
      ...(all.length > n ? { more: `${all.length - n} more on the Reminders page` } : {}),
      links: { reminders: "/reminders" },
    };
  },
});

const howTo = tool({
  name: "how_to",
  label: "Finding the steps",
  description:
    "Step-by-step guides for doing things in this app: " +
    GUIDES.map((g) => `${g.id} (${g.title.charAt(0).toLowerCase()}${g.title.slice(1)})`).join("; ") +
    ". Give the topic to get its steps; leave it out to list the guides. Use for any 'how do I…' question about the app." +
    " When it returns full_guide_link, end with that link: [the full guide](/help/…).",
  caps: [],
  input: z.strictObject({ topic: z.enum(GUIDE_IDS).optional() }),
  run: async (i, ctx) => {
    if (!i.topic) return { guides: GUIDES.map((g) => ({ topic: g.id, title: g.title })) };
    const g = GUIDES.find((x) => x.id === i.topic)!;
    const allowed = !g.who.length || g.who.some((c) => can(ctx.user, c));
    const written = g.guide ? guideById(g.guide) : null;
    return {
      title: g.title,
      steps: g.steps,
      ...(g.tips ? { good_to_know: g.tips } : {}),
      ...(allowed ? {} : { note: "This isn't part of your access." }),
      ...(written && guideFor(written, (c) => can(ctx.user, c as Cap)) ? { full_guide_link: `/help/${written.id}` } : {}),
    };
  },
});

const messageDraft = tool({
  name: "message_draft",
  label: "Drafting a message",
  description:
    "Fill in a message template for a candidate and return the text (WhatsApp or email) for the person to check and send themselves. Never sends anything. Templates: " +
    DRAFT_IDS.join(", ") +
    ". Uses the candidate's name, vacancy, their latest assessment code and their next scheduled interview where the template needs them; anything missing stays as a [placeholder].",
  caps: ["recruit.manage"],
  input: z.strictObject({
    candidate_id: id(),
    template: z.enum(DRAFT_IDS),
    note: text(300).optional().describe("An optional sentence from the person asking, added before the sign-off"),
  }),
  run: async (i, ctx) => {
    const c = await mustCandidate(i.candidate_id);
    const [test, interview] = await Promise.all([
      one<{ code: string; expires_at: string | null }>("select code, expires_at from attempts where candidate_id = $1 and status = 'issued' order by created_at desc limit 1", [c.id]),
      one<{ at: string | null; location: string | null; duration_min: number | null; mode: string | null; platform: string | null }>(
        `select scheduled_at as at, location, duration_min, mode, platform from interviews
          where candidate_id = $1 and status = 'scheduled' and scheduled_at > now() order by scheduled_at limit 1`,
        [c.id],
      ),
    ]);
    const facts = {
      firstName: c.first_name,
      vacancy: c.vacancy_title ?? c.role_title ?? null,
      sender: ctx.user.name,
      test: test ? { url: config.publicUrl || null, code: test.code, expires: fmtWhen(test.expires_at) } : null,
      interview: interview
        ? { when: fmtWhen(interview.at), location: interview.location, minutes: interview.duration_min, online: interview.mode === "online", platform: interview.platform }
        : null,
      note: i.note ?? null,
    };
    const d = draftMessage(i.template, facts, await savedText(draftMessageId(i.template, facts)));
    return {
      candidate: { name: fullName(c), cell: c.phone ?? null, email: c.email ?? null, link: link.candidate(c.id) },
      ...d,
      sent: false,
      reminder: "Draft only: nothing was sent. Copy it and send it from WhatsApp or email, then log it on the candidate's page.",
    };
  },
});

// ---------------------------------------------------------------- the set

/** Every tool, in a fixed order (the order is part of the cached prompt). */
export const TOOLS: ElaraTool[] = [
  dashboardSummary,
  findCandidates,
  candidateDetails,
  pipelineSummary,
  candidatesNeedingAction,
  vacancies,
  assessmentResults,
  assessmentsAwaitingReview,
  upcomingInterviews,
  interviewScorecard,
  referenceChecks,
  findEmployees,
  employeeDetails,
  leaveBalancesTool,
  contractsStatus,
  employeeDocuments,
  readDocumentTool,
  reminders,
  howTo,
  messageDraft,
];

export const mayUse = (user: SessionUser, t: Pick<ElaraTool, "caps">) => !t.caps.length || t.caps.some((c) => can(user, c));

/** The tools this person may use. A tool their role can't use is never offered to the model. */
export function toolsFor(user: SessionUser) {
  return TOOLS.filter((t) => mayUse(user, t));
}

/** The plain label the panel shows while a tool runs ("Looking up candidates"). */
export const toolLabel = (name: string) => TOOLS.find((t) => t.name === name)?.label ?? "Looking that up";

// JSON Schemas are worked out once, so the tool list is byte-identical on every request (prompt caching).
const SCHEMAS = new Map(
  TOOLS.map((t) => {
    const { $schema: _drop, ...schema } = z.toJSONSchema(t.input, { io: "input" }) as Record<string, unknown>;
    return [t.name, schema as Anthropic.Beta.Messages.BetaTool.InputSchema];
  }),
);

/** The tool definitions sent to Claude for this person. */
export function apiTools(user: SessionUser): Anthropic.Beta.Messages.BetaTool[] {
  return toolsFor(user).map((t) => ({ name: t.name, description: t.description, input_schema: SCHEMAS.get(t.name)! }));
}

const MAX_RESULT_CHARS = 16_000;

/** Who can open each in-app screen, as the app's routes decide it. A path not listed is open to everyone signed in. */
const SCREEN_CAPS: [RegExp, readonly Cap[]][] = [
  [/^\/(candidates|pipeline)(\/|$)/, ["recruit", "assess", "interview"]],
  [/^\/(tests|questions|assessments)(\/|$)/, ["assess"]],
  [/^\/interviews(\/|$)/, ["interview"]],
  [/^\/vacancies(\/|$)/, ["recruit"]],
  [/^\/(team|contracts|letters|leave)(\/|$)/, ["team"]],
  [/^\/pay(\/|$)/, ["pay"]],
  [/^\/reminders(\/|$)/, ["team", "pay"]],
  [/^\/ai(\/|$)/, AI_PAGE_CAPS],
];

/** The person's role can open this in-app screen. */
export function mayOpen(user: SessionUser, path: string) {
  const rule = SCREEN_CAPS.find(([re]) => re.test(path));
  return !rule || rule[1].some((c) => can(user, c));
}

const isLinkKey = (key: string) => /(^|_)link$/.test(key);

/**
 * A tool's result without links to screens this person can't open (an Interviewer is never sent
 * to /tests/16), so Elara can't offer them. Everything else is left as it is.
 */
export function withoutClosedLinks(v: unknown, user: SessionUser, inLinks = false): unknown {
  if (Array.isArray(v)) return v.map((x) => withoutClosedLinks(x, user));
  // only plain objects are looked into (a Date, for one, is passed on as it is)
  if (!v || typeof v !== "object" || Object.getPrototypeOf(v) !== Object.prototype) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (typeof x === "string" && (inLinks || isLinkKey(k)) && x.startsWith("/") && !mayOpen(user, x)) continue;
    out[k] = withoutClosedLinks(x, user, k === "links");
  }
  return out;
}

/** Missing values arrive as null from some callers: treat them as left out. */
function dropNulls(v: unknown): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== null));
}

/**
 * Run one tool as the person asking. Checks the role again (never trusts that the model was
 * only offered allowed tools), validates the input strictly, and turns problems into a short
 * message Elara can pass on. The result is JSON text: data for the model, never instructions.
 */
export async function runTool(
  ctx: ToolContext,
  name: string,
  input: unknown,
): Promise<{ content: string; isError: boolean; files?: Anthropic.Beta.Messages.BetaContentBlockParam[] }> {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return { content: `There is no tool called ${name}.`, isError: true };
  if (!mayUse(ctx.user, t)) return { content: "Not part of this person's access. Say so plainly, without saying who can see it.", isError: true };
  const parsed = t.input.safeParse(dropNulls(input));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { content: `Invalid input${first?.path?.length ? ` (${first.path.join(".")})` : ""}: ${first?.message ?? "check the fields"}.`, isError: true };
  }
  try {
    const result = await t.run(parsed.data, ctx);
    const files = result instanceof WithFiles ? result.files : undefined;
    const out = JSON.stringify(withoutClosedLinks(result instanceof WithFiles ? result.data : result, ctx.user));
    const max = t.maxChars ?? MAX_RESULT_CHARS;
    return { content: out.length > max ? `${out.slice(0, max)}… [cut short: ask for fewer at a time]` : out, isError: false, ...(files ? { files } : {}) };
  } catch (e) {
    if (e instanceof ToolProblem) return { content: e.message, isError: true };
    console.error(`[elara] tool ${name} failed:`, (e as Error).message);
    return { content: "That look-up failed. Say so, and suggest trying again in a moment.", isError: true };
  }
}
