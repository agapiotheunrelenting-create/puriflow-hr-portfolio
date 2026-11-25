// Sample data so the dashboard, board and reports can be tried out before real candidates
// arrive. Every row is marked is_demo (vacancies, candidates, employees) and removing it
// deletes only those rows and what hangs off them. Names, numbers and scores are made up.
import type pg from "pg";
import type { AttemptResult, Blueprint } from "../../shared/assess.js";
import { SECTION_TITLES } from "../../shared/assess.js";
import { computeInterview, type InterviewTemplate, type QuestionScore } from "../../shared/interview.js";
import { makeRng, type Rng } from "../../shared/rng.js";
import { canAutoAdvance, COMPETENCIES, type StageId } from "../../shared/stages.js";
import { one, q, tx } from "./db.js";
import { accessCode } from "./crypto.js";
import { HttpError } from "./http.js";
import { loadPool, type PoolRow } from "./assess/paper.js";
import { sampleAiReport, sampleAttempt } from "./demopaper.js";

const DAY = 86_400_000;

/** A time n days ago at a working hour (SAST = UTC+2). */
function ago(days: number, hour = 9) {
  const d = new Date(Date.now() - days * DAY);
  if (days >= 1) d.setUTCHours(hour - 2, (days * 37) % 60, 0, 0);
  return d;
}
/** A weekday n days from now at hour:00 SAST. */
function ahead(days: number, hour: number) {
  const d = new Date(Date.now() + days * DAY);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setTime(d.getTime() + DAY);
  d.setUTCHours(hour - 2, 0, 0, 0);
  return d;
}

/** A weekday during office hours (SAST) on or before the given time's date. */
function officeHours(d: Date, i: number) {
  const t = new Date(d);
  while (t.getUTCDay() === 0 || t.getUTCDay() === 6) t.setTime(t.getTime() - DAY);
  t.setUTCHours(7 + ((i * 3) % 8), (i * 17) % 60, 0, 0); // 09:00 to 16:59 SAST, so an interview an hour earlier is still in office hours
  return t;
}

/** When each stage was reached: spread from the application to the current stage, on working days. */
function stageTimes(start: Date, end: Date, n: number, seed = 0) {
  if (n === 1) return [start];
  const out = [start];
  for (let i = 1; i < n - 1; i++) {
    let t = officeHours(new Date(start.getTime() + ((end.getTime() - start.getTime()) * i) / (n - 1)), i + seed);
    // keep the order: never before the previous stage, never after the current one
    if (t <= out[i - 1]) t = new Date(out[i - 1].getTime() + 40 * 60_000);
    if (t >= end) t = new Date(end.getTime() - (n - i) * 20 * 60_000);
    out.push(t);
  }
  out.push(end);
  return out;
}

const MAIN: StageId[] = [
  "new",
  "screening",
  "review",
  "shortlisted",
  "assessment_sent",
  "assessment_in_progress",
  "assessment_completed",
  "assessment_passed",
  "interview_scheduled",
  "interview_completed",
  "reference_check",
  "final_review",
  "selected",
  "offer_pending",
  "offer_sent",
  "offer_accepted",
  "hired",
];
const AUTOMATIC = new Set<StageId>(["assessment_sent", "assessment_in_progress", "assessment_completed", "interview_scheduled", "interview_completed", "reference_check"]);

function pathTo(stage: StageId): StageId[] {
  const upTo = (s: StageId) => MAIN.slice(0, MAIN.indexOf(s) + 1);
  switch (stage) {
    case "second_interview":
      return [...upTo("interview_completed"), "second_interview"];
    case "assessment_failed":
      return [...upTo("assessment_completed"), "assessment_failed"];
    case "rejected":
      return [...upTo("review"), "rejected"];
    case "withdrawn":
      return [...upTo("interview_scheduled"), "withdrawn"];
    case "talent_pool":
      return [...upTo("interview_completed"), "talent_pool"];
    default:
      return upTo(stage);
  }
}

type InterviewSpec = { kind: "first" | "second"; status: "scheduled" | "completed"; inDays?: number; hour?: number; level?: number };
type RefSpec = { name: string; company: string; relationship: string; status: "pending" | "completed"; recommend?: "yes" | "reservations" | "no"; rating?: number };
type Spec = {
  first: string;
  last: string;
  vac: 0 | 1 | 2;
  source: string;
  stage: StageId;
  appliedDaysAgo: number;
  inStage: number;
  years: string;
  employer: string;
  summary: string;
  score?: number;
  review?: "ai_marked" | "confirmed";
  outcome?: "passed" | "unsuccessful";
  issuedOnly?: boolean;
  interviews?: InterviewSpec[];
  refs?: RefSpec[];
  notes?: string[];
  messages?: { channel: "whatsapp" | "email" | "phone"; template?: string; body?: string }[];
  reason?: string;
};

const VACANCIES = [
  {
    slug: "operations-manager",
    title: "Operations Manager",
    location: "Fourways, Johannesburg",
    salary: "R28 000 – R35 000 per month",
    summary: "Run day-to-day operations across the refill shop, deliveries and the workshop.",
    duties: "Plan delivery routes and driver schedules\nManage stock levels and suppliers\nLead a team of 6\nReport weekly to the directors",
    requirements: "3+ years managing operations in retail, logistics or manufacturing\nStrong with spreadsheets\nCode B driver's licence",
  },
  {
    slug: "admin-assistant",
    title: "Admin Assistant (Retail Administrator)",
    location: "Fourways, Johannesburg",
    salary: "R12 000 – R15 000 per month",
    summary: "Keep the shop's admin, invoicing and customer records accurate and up to date.",
    duties: "Capture invoices and payments\nAnswer customer calls and WhatsApps\nKeep delivery records and stock sheets",
    requirements: "Matric\n1+ year in an admin role\nGood with Excel and email",
  },
  {
    slug: "technician",
    title: "Water Treatment Technician",
    location: "Ferndale, Randburg",
    salary: "R14 000 – R18 000 per month",
    summary: "Install, service and repair purification systems and dispensers at the shop and at customers.",
    duties: "Service reverse-osmosis plants and filters\nInstall and repair dispensers\nKeep service records",
    requirements: "Trade or N-certificate in a technical field\n2+ years hands-on maintenance\nCode B driver's licence",
  },
];

const SPECS: Spec[] = [
  { first: "Thabo", last: "Mokoena", vac: 0, source: "LinkedIn", stage: "new", appliedDaysAgo: 1, inStage: 1, years: "6", employer: "Clover SA", summary: "Six years as a dispatch supervisor at a dairy distributor; runs a team of 12 drivers." },
  { first: "Lerato", last: "Dlamini", vac: 1, source: "Gumtree", stage: "new", appliedDaysAgo: 5, inStage: 5, years: "2", employer: "Pick n Pay", summary: "Two years as a store administrator; capturing invoices and cash-ups." },
  { first: "Sipho", last: "Ndlovu", vac: 2, source: "Careers page", stage: "review", appliedDaysAgo: 4, inStage: 2, years: "3", employer: "AquaTech Services", summary: "Three years servicing borehole pumps and filtration systems; N3 Electrical." },
  { first: "Ayesha", last: "Patel", vac: 1, source: "Referral", stage: "shortlisted", appliedDaysAgo: 7, inStage: 3, years: "4", employer: "Takealot", summary: "Four years in customer admin; strong Excel (pivot tables, VLOOKUP).", notes: ["Referred by a supplier. Phone screen went well: clear and organised."] },
  { first: "Johan", last: "van der Merwe", vac: 0, source: "LinkedIn", stage: "assessment_sent", appliedDaysAgo: 9, inStage: 1, years: "8", employer: "Bidvest Logistics", summary: "Eight years in warehouse and fleet operations; currently operations supervisor.", issuedOnly: true },
  {
    first: "Nomvula", last: "Khumalo", vac: 1, source: "Careers page", stage: "assessment_completed", appliedDaysAgo: 10, inStage: 1, years: "3", employer: "Spar", summary: "Three years as a retail administrator; debtors and stock sheets.",
    score: 68, review: "ai_marked",
  },
  {
    first: "Pieter", last: "Botha", vac: 2, source: "Gumtree", stage: "assessment_passed", appliedDaysAgo: 12, inStage: 2, years: "5", employer: "Culligan", summary: "Five years installing and servicing water treatment plants.",
    score: 74, review: "confirmed", outcome: "passed",
  },
  {
    first: "Zanele", last: "Mthembu", vac: 0, source: "Careers page", stage: "assessment_failed", appliedDaysAgo: 14, inStage: 3, years: "2", employer: "Mr Price", summary: "Two years as a store supervisor.",
    score: 41, review: "confirmed", outcome: "unsuccessful", reason: "Assessment below the pass mark; weak on scheduling and stock calculations",
  },
  {
    first: "Kagiso", last: "Molefe", vac: 0, source: "LinkedIn", stage: "interview_scheduled", appliedDaysAgo: 16, inStage: 2, years: "7", employer: "Imperial Logistics", summary: "Seven years in route planning and fleet management.",
    score: 79, review: "confirmed", outcome: "passed", interviews: [{ kind: "first", status: "scheduled", inDays: 1, hour: 10 }],
    messages: [{ channel: "whatsapp", template: "interview_invite" }],
  },
  {
    first: "Fatima", last: "Ismail", vac: 1, source: "Referral", stage: "interview_completed", appliedDaysAgo: 18, inStage: 1, years: "5", employer: "Clicks", summary: "Five years in retail admin and HR support.",
    score: 72, review: "confirmed", outcome: "passed", interviews: [{ kind: "first", status: "completed", level: 3.6 }],
    notes: ["Good on systems, a little hesitant on the customer complaint scenario. Consider a short second interview."],
  },
  {
    first: "Bongani", last: "Zulu", vac: 0, source: "LinkedIn", stage: "second_interview", appliedDaysAgo: 21, inStage: 2, years: "9", employer: "Coca-Cola Beverages SA", summary: "Nine years in distribution; last three as a depot operations manager.",
    score: 81, review: "confirmed", outcome: "passed",
    interviews: [{ kind: "first", status: "completed", level: 4.1 }, { kind: "second", status: "scheduled", inDays: 4, hour: 14 }],
  },
  {
    first: "Chantelle", last: "Adams", vac: 1, source: "Careers page", stage: "reference_check", appliedDaysAgo: 24, inStage: 2, years: "6", employer: "Woolworths", summary: "Six years as an office administrator; payroll inputs and supplier invoices.",
    score: 77, review: "confirmed", outcome: "passed", interviews: [{ kind: "first", status: "completed", level: 4.2 }],
    refs: [
      { name: "Marlene Jacobs", company: "Woolworths Fourways", relationship: "Store manager (direct manager)", status: "completed", recommend: "yes", rating: 4 },
      { name: "Kevin Naidoo", company: "Edgars", relationship: "Previous supervisor", status: "pending" },
    ],
  },
  {
    first: "Mpho", last: "Sithole", vac: 2, source: "Gumtree", stage: "final_review", appliedDaysAgo: 26, inStage: 1, years: "4", employer: "Rand Water contractor", summary: "Four years maintaining treatment plants for a municipal contractor.",
    score: 70, review: "confirmed", outcome: "passed", interviews: [{ kind: "first", status: "completed", level: 3.9 }],
    refs: [
      { name: "Samuel Mokoena", company: "Hydro Maintenance (Pty) Ltd", relationship: "Site foreman", status: "completed", recommend: "yes", rating: 4 },
      { name: "Elsa Pretorius", company: "Hydro Maintenance (Pty) Ltd", relationship: "Operations manager", status: "completed", recommend: "reservations", rating: 3 },
    ],
  },
  {
    first: "Riaan", last: "Pretorius", vac: 0, source: "Referral", stage: "offer_sent", appliedDaysAgo: 30, inStage: 6, years: "10", employer: "Unitrans", summary: "Ten years in transport operations; strong on cost control.",
    score: 83, review: "confirmed", outcome: "passed", interviews: [{ kind: "first", status: "completed", level: 4.4 }],
    refs: [{ name: "Hennie Swart", company: "Unitrans", relationship: "Regional manager", status: "completed", recommend: "yes", rating: 5 }],
    messages: [{ channel: "phone", body: "Called to discuss the offer. Asked for a day to think about the start date." }],
  },
  {
    first: "Naledi", last: "Mahlangu", vac: 1, source: "Careers page", stage: "offer_accepted", appliedDaysAgo: 28, inStage: 1, years: "3", employer: "Dis-Chem", summary: "Three years as a front-office administrator.",
    score: 75, review: "confirmed", outcome: "passed", interviews: [{ kind: "first", status: "completed", level: 4.0 }],
    refs: [{ name: "Priya Govender", company: "Dis-Chem", relationship: "Branch manager", status: "completed", recommend: "yes", rating: 4 }],
    messages: [{ channel: "whatsapp", template: "offer_followup" }],
  },
  {
    first: "Tshepo", last: "Nkosi", vac: 2, source: "Walk-in", stage: "hired", appliedDaysAgo: 34, inStage: 3, years: "6", employer: "Ecowater", summary: "Six years servicing domestic and commercial RO systems.",
    score: 78, review: "confirmed", outcome: "passed", interviews: [{ kind: "first", status: "completed", level: 4.2 }],
    refs: [{ name: "Wayne Fourie", company: "Ecowater", relationship: "Service manager", status: "completed", recommend: "yes", rating: 4 }],
  },
  { first: "Grace", last: "Mabena", vac: 1, source: "Gumtree", stage: "rejected", appliedDaysAgo: 11, inStage: 8, years: "0", employer: "—", summary: "School leaver; no admin experience yet.", reason: "Does not meet the minimum experience", messages: [{ channel: "whatsapp", template: "regret_screening" }] },
  { first: "Andile", last: "Cele", vac: 0, source: "LinkedIn", stage: "withdrawn", appliedDaysAgo: 20, inStage: 5, years: "5", employer: "Massmart", summary: "Five years as a warehouse manager.", score: 66, review: "confirmed", outcome: "passed", reason: "Accepted another offer" },
  {
    first: "Busisiwe", last: "Ngcobo", vac: 2, source: "Careers page", stage: "talent_pool", appliedDaysAgo: 25, inStage: 4, years: "2", employer: "Plumblink", summary: "Two years as an assistant technician; keen and practical.",
    score: 63, review: "confirmed", outcome: "passed", interviews: [{ kind: "first", status: "completed", level: 3.3 }], reason: "Good attitude but not enough experience yet; keep for a junior role",
  },
];

const NOTES = [
  "CV checked against the requirements: meets the minimum.",
  "Spoke briefly by phone; available at one month's notice.",
  "Salary expectation is within the advertised range.",
];

function band(overall: number) {
  return overall >= 75 ? "strong" : overall >= 65 ? "recommended" : overall >= 55 ? "consider" : overall >= 45 ? "review" : "not_recommended";
}

function demoResult(overall: number, blueprint: Blueprint | null, rng: Rng): AttemptResult {
  const sections = (blueprint?.sections ?? [
    { section: "quick", title: SECTION_TITLES.quick, count: 15, weight: 15, suggestedMin: 10 },
    { section: "calc", title: SECTION_TITLES.calc, count: 15, weight: 25, suggestedMin: 15 },
    { section: "scenario", title: SECTION_TITLES.scenario, count: 10, weight: 60, suggestedMin: 35 },
  ]).map((s) => {
    const pct = Math.max(5, Math.min(100, Math.round(overall + rng.int(-9, 9))));
    const max = s.count * (s.section === "scenario" ? 10 : 2);
    return { section: s.section, title: s.title, earned: Math.round((pct / 100) * max), max, pct, weight: s.weight, pending: 0 };
  });
  const comps = rng.shuffle([...COMPETENCIES]).slice(0, 5);
  return {
    sections,
    overall,
    knockouts: [],
    pendingManual: 0,
    decision: overall >= 75 ? "Strong" : overall >= 60 ? "Consider" : "Not suitable",
    recommendation: band(overall),
    competencies: comps.map((competency) => {
      const pct = Math.max(10, Math.min(100, Math.round(overall + rng.int(-14, 12))));
      return { competency, earned: Math.round(pct / 10), max: 10, pct, questions: rng.int(2, 6) };
    }),
    integrity: { major: 0, minor: rng.int(0, 2), byKind: {}, pastedChars: 0, offlineSeconds: 0 },
    answered: sections.reduce((n, s) => n + Math.round(s.max / (s.section === "scenario" ? 10 : 2)), 0),
    total: sections.reduce((n, s) => n + Math.round(s.max / (s.section === "scenario" ? 10 : 2)), 0),
  };
}

function demoScores(t: InterviewTemplate, level: number, rng: Rng) {
  const scores: Record<string, QuestionScore> = {};
  for (const p of t.parts)
    for (const qq of p.questions) {
      const s = Math.round(level + (rng.next() - 0.5) * 1.6);
      scores[qq.code] = { score: Math.max(1, Math.min(5, s)) };
    }
  return scores;
}

async function uniqueCode(c: pg.PoolClient) {
  let code = accessCode();
  for (let i = 0; i < 5 && (await c.query("select 1 from attempts where code = $1", [code])).rowCount; i++) code = accessCode();
  return code;
}

/** Real candidates whose vacancy is a sample one: removing the sample data would quietly take their vacancy away. */
export async function realCandidatesOnSampleVacancies(c?: pg.PoolClient) {
  const sql = `select c.id, c.first_name || ' ' || c.last_name as name, v.title as vacancy
                 from candidates c join vacancies v on v.id = c.vacancy_id
                where v.is_demo and not c.is_demo order by c.last_name, c.first_name`;
  return (c ? await c.query<{ id: number; name: string; vacancy: string }>(sql) : await q<{ id: number; name: string; vacancy: string }>(sql)).rows;
}

export async function demoCounts() {
  const r = await one<{ vacancies: number; candidates: number; employees: number }>(
    `select (select count(*)::int from vacancies where is_demo) as vacancies,
            (select count(*)::int from candidates where is_demo) as candidates,
            (select count(*)::int from employees where is_demo) as employees`,
  );
  const counts = r ?? { vacancies: 0, candidates: 0, employees: 0 };
  return { ...counts, realOnSample: counts.vacancies ? await realCandidatesOnSampleVacancies() : [] };
}

export async function loadDemo(userId: number) {
  return tx(async (c) => {
    const rng = makeRng(20261007);
    const roles = (await c.query<{ id: number; slug: string; title: string; blueprint: Blueprint }>("select id, slug, title, blueprint from job_roles")).rows;
    const templates = (await c.query<{ id: number; role_slug: string; body: InterviewTemplate }>("select id, role_slug, body from interview_templates where active order by id")).rows;
    const roleBySlug = (s: string) => roles.find((r) => r.slug === s) ?? null;
    // sample assessments are drawn from the real bank, so their results have questions and answers to review
    const pools = new Map<string, PoolRow[]>();
    const poolFor = async (slug: string) => {
      if (!pools.has(slug)) pools.set(slug, await loadPool(slug));
      return pools.get(slug)!;
    };
    const templateFor = (slug: string) => templates.find((t) => t.role_slug === slug) ?? templates[0] ?? null;

    // vacancies
    const vacancies: { id: number; roleId: number | null; slug: string; title: string; blueprint: Blueprint | null }[] = [];
    for (const v of VACANCIES) {
      const role = roleBySlug(v.slug);
      let slug = `sample-${v.slug}`;
      for (let i = 2; (await c.query("select 1 from vacancies where slug = $1", [slug])).rowCount; i++) slug = `sample-${v.slug}-${i}`;
      const r = await c.query<{ id: number }>(
        `insert into vacancies (role_id, title, slug, location, employment_type, salary, closing_date, summary, duties, requirements, benefits, status, is_demo, created_by, created_at)
         values ($1,$2,$3,$4,'Permanent, full-time',$5,(now() + interval '21 days')::date,$6,$7,$8,'Medical aid contribution after probation\nPaid overtime',
                 'open', true, $9, now() - interval '40 days') returning id`,
        [role?.id ?? null, v.title, slug, v.location, v.salary, v.summary, v.duties, v.requirements, userId],
      );
      vacancies.push({ id: r.rows[0].id, roleId: role?.id ?? null, slug: v.slug, title: v.title, blueprint: role?.blueprint ?? null });
    }

    let candidates = 0;
    const hiredCandidates: { id: number; first: string; last: string; vac: number; at: Date }[] = [];
    for (const [n, s] of SPECS.entries()) {
      const vac = vacancies[s.vac];
      const path = pathTo(s.stage);
      const start = ago(s.appliedDaysAgo, 8 + (n % 3));
      const end = path.length === 1 ? start : ago(s.inStage, 10 + (n % 4));
      const times = stageTimes(start, end, path.length, n);
      const at = (st: StageId) => times[path.indexOf(st)] ?? null;
      const email = `${s.first}.${s.last}`.toLowerCase().replace(/[^a-z.]/g, "") + "@example.com";
      const phone = `082 000 ${String(100 + n).padStart(4, "0")}`;
      const r = await c.query<{ id: number }>(
        `insert into candidates (first_name, last_name, email, phone, role_id, vacancy_id, stage, stage_changed_at, source, details, applied_at, consent_at,
                                 keep_on_file, is_demo, created_by, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,true,$13,$11,$8) returning id`,
        [
          s.first,
          s.last,
          email,
          phone,
          vac.roleId,
          vac.id,
          s.stage,
          end,
          s.source,
          JSON.stringify({ yearsExperience: s.years, currentEmployer: s.employer, cvSummary: s.summary }),
          start,
          s.stage === "talent_pool",
          userId,
        ],
      );
      const cid = r.rows[0].id;
      candidates++;

      // stage history, oldest first; system moves are marked automatic
      for (const [i, st] of path.entries()) {
        const auto = i === 0 || (AUTOMATIC.has(st) && canAutoAdvance(path[i - 1], st));
        const note = i === 0 ? `Applied via ${s.source}` : i === path.length - 1 && s.reason ? s.reason : null;
        await c.query(
          "insert into candidate_stage_history (candidate_id, from_stage, to_stage, at, by_user, automatic, note) values ($1,$2,$3,$4,$5,$6,$7)",
          [cid, i === 0 ? null : path[i - 1], st, times[i], auto ? null : userId, auto, note],
        );
      }

      // assessment
      const sentAt = at("assessment_sent");
      if (sentAt) {
        const role = vac.roleId ? roles.find((x) => x.id === vac.roleId) : null;
        if (role) {
          const code = await uniqueCode(c);
          const submittedAt = at("assessment_completed");
          const confirmedAt = at("assessment_passed") ?? at("assessment_failed");
          const startedAt = at("assessment_in_progress");
          const seed = rng.int(1, 2 ** 30);
          const markedAt = (submittedAt ?? sentAt).toISOString();
          const sample =
            s.score != null && submittedAt && role.blueprint?.sections?.length
              ? sampleAttempt(await poolFor(role.slug), role, s.score, seed, { source: s.review === "ai_marked" ? "ai" : "staff", userId, at: markedAt })
              : null;
          const result = s.score != null && submittedAt ? (sample?.result ?? demoResult(s.score, role.blueprint, rng)) : null;
          const aiReport =
            s.review === "ai_marked" && result
              ? sample
                ? sampleAiReport(sample, markedAt)
                : {
                    generatedAt: markedAt,
                    model: "sample data",
                    recommendation: result.recommendation,
                    summary: "Sample report for trying out the review screen.",
                    strengths: [],
                    weaknesses: [],
                    concerns: [],
                    interviewAreas: ["How they handle a customer complaint end to end"],
                    followUpQuestions: ["Walk me through how you would chase an unpaid invoice."],
                    competencyNotes: [],
                    answers: [],
                  }
              : null;
          const att = await c.query<{ id: number }>(
            `insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint, expires_at, started_at, deadline_at, submitted_at,
                                   submit_reason, result, review_status, outcome, confirmed_by, confirmed_at, vacancy_id, ai_report, created_by, created_at, marked_at,
                                   paper, marking)
             values ($1,$2,$3,'remote',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$11,$22,$23) returning id`,
            [
              cid,
              role.id,
              code,
              s.issuedOnly ? "issued" : "submitted",
              seed,
              role.blueprint?.durationMin ?? 60,
              JSON.stringify(role.blueprint ?? {}),
              s.issuedOnly ? new Date(Date.now() + 30 * 3600_000) : new Date(sentAt.getTime() + 48 * 3600_000),
              s.issuedOnly ? null : startedAt,
              s.issuedOnly || !startedAt ? null : new Date(startedAt.getTime() + (role.blueprint?.durationMin ?? 60) * 60_000),
              s.issuedOnly ? null : submittedAt,
              s.issuedOnly ? null : "candidate",
              result ? JSON.stringify(result) : null,
              s.issuedOnly ? "none" : s.review ?? "confirmed",
              s.outcome ?? null,
              s.review === "confirmed" ? userId : null,
              s.review === "confirmed" ? confirmedAt ?? submittedAt : null,
              vac.id,
              aiReport ? JSON.stringify(aiReport) : null,
              userId,
              sentAt,
              sample ? JSON.stringify(sample.paper) : null,
              sample ? JSON.stringify(sample.marking) : "{}",
            ],
          );
          for (const [qidx, a] of sample?.answers ?? [])
            await c.query(
              "insert into answers (attempt_id, qidx, response, keystrokes, pasted_chars, time_spent_ms, updated_at) values ($1,$2,$3,$4,$5,$6,$7)",
              [att.rows[0].id, qidx, a.response ? JSON.stringify(a.response) : null, a.keystrokes, a.pasted_chars, a.time_spent_ms, submittedAt],
            );
        }
      }

      // interviews
      const tpl = templateFor(vac.slug);
      for (const iv of tpl ? s.interviews ?? [] : []) {
        const createdAt = iv.kind === "second" ? at("second_interview") ?? end : at("interview_scheduled") ?? end;
        if (iv.status === "scheduled") {
          const when = ahead(iv.inDays ?? 2, iv.hour ?? 10);
          await c.query(
            `insert into interviews (candidate_id, template_id, interview_date, interviewers, status, scheduled_at, duration_min, location, kind, created_by, created_at, updated_at)
             values ($1,$2,($3::timestamptz at time zone 'Africa/Johannesburg')::date,$4,'scheduled',$3,$5,$6,$7,$8,$9,$9)`,
            [cid, tpl!.id, when, "Senior Manager, HR Manager", iv.kind === "second" ? 45 : 60, "Puriflow office, Fourways", iv.kind, userId, createdAt],
          );
        } else {
          const done = at("interview_completed") ?? end;
          const scores = demoScores(tpl!.body, iv.level ?? 3.8, rng);
          const result = computeInterview(tpl!.body, scores);
          await c.query(
            `insert into interviews (candidate_id, template_id, interview_date, interviewers, status, scheduled_at, duration_min, location, kind, scores, result,
                                     notes, created_by, created_at, updated_at, completed_at)
             values ($1,$2,($3::timestamptz at time zone 'Africa/Johannesburg')::date,$4,'completed',$3,60,$5,$6,$7,$8,$9,$10,$11,$12,$12)`,
            [cid, tpl!.id, new Date(done.getTime() - 3600_000), "Senior Manager, HR Manager", "Puriflow office, Fourways", iv.kind, JSON.stringify(scores), JSON.stringify(result), "Sample interview.", userId, createdAt, done],
          );
        }
      }

      // references
      for (const ref of s.refs ?? []) {
        const added = at("reference_check") ?? end;
        await c.query(
          `insert into reference_checks (candidate_id, referee_name, referee_company, relationship, phone, status, answers, rating, recommend, notes, checked_by, checked_at, created_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            cid,
            ref.name,
            ref.company,
            ref.relationship,
            `011 000 ${String(200 + n).padStart(4, "0")}`,
            ref.status,
            JSON.stringify(
              ref.status === "completed"
                ? {
                    confirmed: "Yes, dates and job title match the CV.",
                    duties: "Day-to-day duties as described on the CV.",
                    strengths: "Reliable and organised.",
                    develop: ref.recommend === "reservations" ? "Needs reminding about paperwork deadlines." : "Could delegate more.",
                    reliability: "Good attendance.",
                    integrity: "No concerns.",
                    leaving: "Looking for growth.",
                  }
                : {},
            ),
            ref.rating ?? null,
            ref.recommend ?? null,
            ref.status === "completed" ? "Sample reference." : null,
            ref.status === "completed" ? userId : null,
            ref.status === "completed" ? new Date(added.getTime() + 20 * 3600_000) : null,
            added,
          ],
        );
      }

      // notes and messages
      const noteTexts = [...(s.notes ?? []), ...(path.length > 3 ? [NOTES[n % NOTES.length]] : [])];
      for (const [i, body] of noteTexts.entries())
        await c.query("insert into candidate_notes (candidate_id, body, by_user, at) values ($1,$2,$3,$4)", [cid, body, userId, times[Math.min(times.length - 1, 2 + i)]]);
      for (const m of s.messages ?? [])
        await c.query("insert into candidate_messages (candidate_id, channel, template, body, by_user, at) values ($1,$2,$3,$4,$5,$6)", [
          cid,
          m.channel,
          m.template ?? null,
          m.body ?? null,
          userId,
          new Date(end.getTime() + 30 * 60_000),
        ]);

      if (s.stage === "hired") hiredCandidates.push({ id: cid, first: s.first, last: s.last, vac: s.vac, at: end });
    }

    // employees: the hired candidate plus two existing staff
    let employees = 0;
    const emp = async (o: { candidateId?: number; no: string; first: string; last: string; title: string; dept: string; branch: string; start: Date }) => {
      await c.query(
        `insert into employees (candidate_id, employee_no, first_name, last_name, email, phone, job_title, department, branch, start_date, status, is_demo, created_by, notes)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',true,$11,'Sample employee.')`,
        [
          o.candidateId ?? null,
          o.no,
          o.first,
          o.last,
          `${o.first}.${o.last}`.toLowerCase().replace(/[^a-z.]/g, "") + "@example.com",
          `082 000 ${String(900 + employees).padStart(4, "0")}`,
          o.title,
          o.dept,
          o.branch,
          o.start.toISOString().slice(0, 10),
          userId,
        ],
      );
      employees++;
    };
    for (const h of hiredCandidates)
      await emp({ candidateId: h.id, no: "SAMPLE-A", first: h.first, last: h.last, title: vacancies[h.vac].title, dept: "Technical", branch: "Ferndale", start: new Date(h.at.getTime() + 2 * DAY) });
    await emp({ no: "SAMPLE-B", first: "Lindiwe", last: "Shabalala", title: "Delivery Driver", dept: "Operations", branch: "Fourways", start: ago(400) });
    await emp({ no: "SAMPLE-C", first: "Musa", last: "Khoza", title: "Refill Shop Assistant", dept: "Sales", branch: "Fourways", start: ago(220) });

    return { vacancies: vacancies.length, candidates, employees };
  });
}

/** Remove every sample row and what belongs to it. Real records are never touched. */
export async function removeDemo() {
  return tx(async (c) => {
    // deleting a sample vacancy would quietly take it off a real candidate: stop and say who, so HR can move them first
    // locking the sample vacancies stops anyone linking a candidate to one while this runs
    await c.query("select id from vacancies where is_demo for update");
    const real = await realCandidatesOnSampleVacancies(c);
    if (real.length)
      throw new HttpError(
        409,
        `${real.length === 1 ? "A real candidate is" : `${real.length} real candidates are`} linked to a sample vacancy: ${real
          .map((r) => `${r.name} (${r.vacancy})`)
          .join(", ")}. Move ${real.length === 1 ? "them" : "each of them"} to a real vacancy on their candidate page (Position › Change), then remove the sample data.`,
      );
    const cand = (await c.query<{ id: number }>("select id from candidates where is_demo")).rows.map((r) => r.id);
    // an employee file made by hiring a sample candidate is sample data too
    const emp = (await c.query<{ id: number }>("select id from employees where is_demo or candidate_id = any($1::int[])", [cand])).rows.map((r) => r.id);
    await c.query("delete from documents where owner_type = 'employee' and owner_id = any($1::int[])", [emp]);
    const e = await c.query("delete from employees where id = any($1::int[])", [emp]);
    await c.query("delete from documents where owner_type = 'candidate' and owner_id = any($1::int[])", [cand]);
    const k = await c.query("delete from candidates where id = any($1::int[])", [cand]);
    const v = await c.query("delete from vacancies where is_demo");
    return { vacancies: v.rowCount ?? 0, candidates: k.rowCount ?? 0, employees: e.rowCount ?? 0 };
  });
}
