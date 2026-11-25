// Hiring follow-through (the owner, 5 Nov 2026): the regret messages a vacancy still owes, sent together, and the
// hiring report (how long hiring takes, how quickly applicants hear back, and where the people hired came from).
import { Router } from "express";
import { z } from "zod";
import { q } from "../db.js";
import { HttpError, idParam, parse } from "../http.js";
import { requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { emailEnabled, sendEmail } from "../email.js";
import { fillMessage } from "../../../shared/messages.js";
import { regretTemplate, waPhone } from "../../../shared/next-action.js";
import { LEGACY_STAGE, STAGE_IDS, canonicalStage } from "../../../shared/stages.js";
import { savedText } from "./messages.js";

export const hiringRouter = Router();

// ---------------------------------------------------------------- regrets owed on a vacancy

/** Turned down and not told yet. */
const DECLINED = ["rejected", "assessment_failed"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Owed = {
  id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  stage: string;
  stage_changed_at: string;
  interviewed: boolean;
  tested: boolean;
};

export async function regretsOwed(vacancyId: number) {
  const { rows } = await q<Owed>(
    `select c.id, c.first_name, c.last_name, c.email, c.phone, c.stage, c.stage_changed_at,
            exists (select 1 from interviews i where i.candidate_id = c.id and i.status = 'completed') as interviewed,
            exists (select 1 from attempts a where a.candidate_id = c.id and a.status = 'submitted') as tested
       from candidates c
      where c.vacancy_id = $1 and c.stage = any($2) and c.anonymised_at is null
        and not exists (select 1 from candidate_messages m where m.candidate_id = c.id and m.template like 'regret%')
      order by c.stage_changed_at desc`,
    [vacancyId, DECLINED],
  );
  return rows.map((r) => ({
    id: r.id,
    name: `${r.first_name} ${r.last_name}`.trim(),
    firstName: r.first_name,
    stage: r.stage,
    declinedAt: r.stage_changed_at,
    template: r.stage === "assessment_failed" ? "regret_assessment" : regretTemplate({ interviewed: r.interviewed, tested: r.tested }),
    email: r.email && EMAIL_RE.test(r.email.trim()) ? r.email.trim() : null,
    whatsapp: waPhone(r.phone),
  }));
}

async function vacancyTitle(id: number) {
  const v = (await q<{ title: string }>("select title from vacancies where id = $1", [id])).rows[0];
  if (!v) throw new HttpError(404, "Vacancy not found");
  return v.title;
}

hiringRouter.get("/vacancies/:id/regrets", requireCap("recruit"), async (req, res) => {
  const id = idParam(req);
  const position = await vacancyTitle(id);
  res.json({ position, people: await regretsOwed(id), emailOn: emailEnabled() });
});

const sending = new Set<number>();

/** Email the regret to each person chosen who has an email address (WhatsApp ones are opened one by one on the page). */
hiringRouter.post("/vacancies/:id/regrets", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const b = parse(z.object({ ids: z.array(z.number().int().positive()).min(1, "Choose who to send it to").max(200) }), req.body);
  if (!emailEnabled()) throw new HttpError(503, "Email isn't set up yet (Settings › Email). Send these on WhatsApp instead.");
  if (sending.has(id)) throw new HttpError(409, "These regrets are already being sent. Wait for that to finish.");
  const position = await vacancyTitle(id);
  const owed = new Map((await regretsOwed(id)).map((p) => [p.id, p]));
  const sender = req.user!.name?.split(" ")[0] || undefined;
  sending.add(id);
  const sent: number[] = [];
  const failed: { id: number; name: string; error: string }[] = [];
  const skipped: number[] = [];
  try {
    for (const cid of b.ids) {
      const p = owed.get(cid);
      // told meanwhile, moved on, or not on this vacancy
      if (!p || !p.email) {
        skipped.push(cid);
        continue;
      }
      const msg = fillMessage(p.template, { firstName: p.firstName, position, yourName: sender }, await savedText(p.template));
      try {
        await sendEmail({ to: p.email, subject: msg.subject, text: msg.body });
      } catch (e) {
        failed.push({ id: cid, name: p.name, error: (e as Error).message });
        continue;
      }
      await q("insert into candidate_messages (candidate_id, channel, template, subject, body, by_user) values ($1, 'email', $2, $3, $4, $5)", [
        cid,
        p.template,
        msg.subject,
        msg.body,
        req.user!.id,
      ]);
      await q("update candidates set updated_at = now() where id = $1", [cid]);
      sent.push(cid);
    }
  } finally {
    sending.delete(id);
  }
  await audit(req, "vacancy.regrets_sent", "vacancy", id, { sent: sent.length, failed: failed.length, skipped: skipped.length });
  res.json({ sent, failed, skipped });
});

// ---------------------------------------------------------------- the hiring report

/** Every stage id, old and new, that means they reached at least `from` (closing stages left out). */
function reached(...ids: string[]) {
  const set = new Set(ids);
  return [...STAGE_IDS, ...Object.keys(LEGACY_STAGE)].filter((s) => set.has(canonicalStage(s)));
}
const ON_FROM_SHORTLIST = reached(
  "shortlisted",
  "assessment_sent",
  "assessment_in_progress",
  "assessment_completed",
  "assessment_passed",
  "assessment_failed",
  "interview_scheduled",
  "interview_completed",
  "second_interview",
  "reference_check",
  "final_review",
  "selected",
  "offer_pending",
  "offer_sent",
  "offer_accepted",
  "offer_declined",
  "hired",
);
const ON_FROM_INTERVIEW = reached("interview_completed", "second_interview", "reference_check", "final_review", "selected", "offer_pending", "offer_sent", "offer_accepted", "offer_declined", "hired");
const ON_FROM_OFFER = reached("offer_sent", "offer_accepted", "offer_declined", "hired");

type Row = {
  id: number;
  vacancy_id: number | null;
  vacancy_title: string | null;
  vacancy_status: string | null;
  source: string;
  applied: Date;
  stages: string[] | null;
  stage: string;
  hired_at: Date | null;
  interviewed: boolean;
  first_touch: Date | null;
  via_careers: boolean;
  regret_owed: boolean;
};

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round1 = (n: number | null) => (n == null ? null : Math.round(n * 10) / 10);

type Funnel = { applications: number; shortlisted: number; interviewed: number; offered: number; hired: number };
const emptyFunnel = (): Funnel => ({ applications: 0, shortlisted: 0, interviewed: 0, offered: 0, hired: 0 });

/** The report from one row per candidate (kept apart from the query so it can be checked on its own). */
export function hiringReport(rows: Row[], now = new Date()) {
  const totals = emptyFunnel();
  const sources = new Map<string, Funnel>();
  const vacancies = new Map<number, Funnel & { title: string; status: string | null; daysToHire: number[]; regretsOwed: number }>();
  const daysToHire: number[] = [];
  const hoursToReply: number[] = [];
  let waiting = 0;
  let regretsOwed = 0;
  const day = 86_400_000;
  for (const r of rows) {
    const been = new Set([...(r.stages ?? []), r.stage]);
    const any = (list: string[]) => list.some((s) => been.has(s));
    const f = {
      applications: 1,
      shortlisted: any(ON_FROM_SHORTLIST) ? 1 : 0,
      interviewed: any(ON_FROM_INTERVIEW) || r.interviewed ? 1 : 0,
      offered: any(ON_FROM_OFFER) ? 1 : 0,
      hired: been.has("hired") ? 1 : 0,
    };
    const add = (into: Funnel) => {
      for (const k of Object.keys(f) as (keyof Funnel)[]) into[k] += f[k];
    };
    add(totals);
    if (!sources.has(r.source)) sources.set(r.source, emptyFunnel());
    add(sources.get(r.source)!);
    if (r.vacancy_id) {
      if (!vacancies.has(r.vacancy_id))
        vacancies.set(r.vacancy_id, { ...emptyFunnel(), title: r.vacancy_title ?? "Vacancy", status: r.vacancy_status, daysToHire: [], regretsOwed: 0 });
      const v = vacancies.get(r.vacancy_id)!;
      add(v);
      if (r.regret_owed) v.regretsOwed++;
    }
    if (r.regret_owed) regretsOwed++;
    if (r.hired_at) {
      const d = Math.max(0, (new Date(r.hired_at).getTime() - new Date(r.applied).getTime()) / day);
      daysToHire.push(d);
      if (r.vacancy_id) vacancies.get(r.vacancy_id)!.daysToHire.push(d);
    }
    // how soon someone who applied on the careers page heard from a person (a message, or a decision on their stage)
    if (r.via_careers) {
      if (r.first_touch) hoursToReply.push(Math.max(0, (new Date(r.first_touch).getTime() - new Date(r.applied).getTime()) / 3_600_000));
      else if (r.stage === "new") waiting++;
    }
  }
  const rate = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 10 : null);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  return {
    totals,
    rates: { shortlisted: rate(totals.shortlisted, totals.applications), interviewed: rate(totals.interviewed, totals.applications), hired: rate(totals.hired, totals.applications) },
    timeToHire: { medianDays: round1(median(daysToHire)), averageDays: round1(avg(daysToHire)), hires: daysToHire.length },
    firstReply: { medianHours: round1(median(hoursToReply)), answered: hoursToReply.length, waiting },
    regretsOwed,
    sources: [...sources.entries()]
      .map(([source, s]) => ({ source, ...s, hiredRate: rate(s.hired, s.applications), shortlistRate: rate(s.shortlisted, s.applications) }))
      .sort((a, b) => b.hired - a.hired || b.applications - a.applications),
    vacancies: [...vacancies.entries()]
      .map(([id, v]) => ({ id, title: v.title, status: v.status, applications: v.applications, shortlisted: v.shortlisted, interviewed: v.interviewed, offered: v.offered, hired: v.hired, medianDaysToHire: round1(median(v.daysToHire)), regretsOwed: v.regretsOwed }))
      .sort((a, b) => b.applications - a.applications),
    at: now.toISOString(),
  };
}

export const REPORT_PERIODS = [30, 90, 365, 0] as const;

hiringRouter.get("/reports/hiring", requireCap("recruit"), async (req, res) => {
  const days = Number(req.query.days ?? 90);
  if (!(REPORT_PERIODS as readonly number[]).includes(days)) throw new HttpError(400, "Choose 30, 90 or 365 days, or all time.");
  const { rows } = await q<Row>(
    `select c.id, c.vacancy_id, v.title as vacancy_title, v.status as vacancy_status, coalesce(nullif(trim(c.source), ''), 'Not recorded') as source,
            coalesce(c.applied_at, c.created_at) as applied, c.stage,
            (select array_agg(distinct h.to_stage) from candidate_stage_history h where h.candidate_id = c.id) as stages,
            (select min(h.at) from candidate_stage_history h where h.candidate_id = c.id and h.to_stage = 'hired') as hired_at,
            exists (select 1 from interviews i where i.candidate_id = c.id and i.status = 'completed') as interviewed,
            least(
              (select min(m.at) from candidate_messages m where m.candidate_id = c.id and m.by_user is not null),
              (select min(h.at) from candidate_stage_history h where h.candidate_id = c.id and h.by_user is not null and not h.automatic)
            ) as first_touch,
            c.applied_at is not null as via_careers,
            (c.stage = any($2) and c.anonymised_at is null
              and not exists (select 1 from candidate_messages m where m.candidate_id = c.id and m.template like 'regret%')) as regret_owed
       from candidates c left join vacancies v on v.id = c.vacancy_id
      where not c.is_demo and ($1 = 0 or coalesce(c.applied_at, c.created_at) >= now() - make_interval(days => $1))`,
    [days, DECLINED],
  );
  res.json({ days, ...hiringReport(rows) });
});
