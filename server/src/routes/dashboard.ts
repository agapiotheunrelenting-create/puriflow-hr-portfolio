// Dashboard figures: recruitment at a glance, what needs doing, live assessments, upcoming interviews,
// and (for interviewers and finance) their own work: scorecards to finish, pay to enter, leave and headcount.
import { Router } from "express";
import { one, q } from "../db.js";
import { can, requireCap } from "../auth.js";
import { candidateRows } from "../pipeline.js";
import { demoCounts } from "../demo.js";
import { bandRecommendation } from "../assess/review.js";
import type { AttemptResult, Blueprint } from "../../../shared/assess.js";
import { probationLastDaySql } from "../../../shared/team.js";

export const dashboardRouter = Router();

// Weeks and months follow South African time, not the server's UTC clock.
const TZ = "Africa/Johannesburg";

// ---------------------------------------------------------------- dashboard

/** The menu badge counts only, for every page (the full dashboard is computed only on the Dashboard). */
dashboardRouter.get("/dashboard/badges", requireCap("assess"), async (_req, res) => {
  const r = await q<{ to_confirm: number; ai_failed: number }>(
    `select count(*) filter (where review_status <> 'confirmed')::int as to_confirm, count(*) filter (where review_status = 'ai_failed')::int as ai_failed
       from attempts where status = 'submitted'`,
  );
  res.setHeader("Cache-Control", "no-store");
  res.json({ counts: r.rows[0] ?? { to_confirm: 0, ai_failed: 0 } });
});

dashboardRouter.get("/dashboard", requireCap("assess", "recruit", "interview", "team", "pay"), async (req, res) => {
  const recruit = can(req.user, "recruit") || can(req.user, "assess");
  const assess = can(req.user, "assess");
  const interview = can(req.user, "interview");
  const manage = can(req.user, "recruit.manage") || assess;

  // counts.to_confirm (and ai_failed) feed the Assessments menu badge: every submitted result HR hasn't confirmed,
  // the same as the "Awaiting confirmation" and "AI failed" tabs on the Assessments page
  // recruitment totals only for people who work in recruitment (finance sees none)
  const counts = !(recruit || assess || interview)
    ? { live: 0, issued: 0, to_mark: 0, to_confirm: 0, ai_failed: 0, active_candidates: 0, open_interviews: 0 }
    : await one(
    `select
       (select count(*)::int from attempts where status = 'in_progress') as live,
       (select count(*)::int from attempts where status = 'issued') as issued,
       (select count(*)::int from attempts where status = 'submitted' and coalesce((result->>'pendingManual')::int,0) > 0) as to_mark,
       (select count(*)::int from attempts where status = 'submitted' and review_status <> 'confirmed') as to_confirm,
       (select count(*)::int from attempts where status = 'submitted' and review_status = 'ai_failed') as ai_failed,
       (select count(*)::int from candidates where not archived and stage not in ('hired','rejected','withdrawn','talent_pool')) as active_candidates,
       (select count(*)::int from interviews where status = 'in_progress') as open_interviews`,
  );

  const recruitment = recruit
    ? await one(
        `select
           (select count(*)::int from vacancies where status = 'open') as open_vacancies,
           (select count(*)::int from candidates where not archived and coalesce(applied_at, created_at) >= now() - interval '7 days') as new_applicants,
           (select count(*)::int from candidates where not archived and stage in ('new','screening','review')) as under_review,
           (select count(*)::int from candidates where not archived and stage = 'shortlisted') as shortlisted,
           (select count(*)::int from candidates where not archived and stage in ('assessment_sent','assessment_in_progress')) as assessments_outstanding,
           (select count(*)::int from candidates where not archived and stage = 'assessment_completed') as awaiting_review,
           (select count(*)::int from interviews where status <> 'cancelled' and scheduled_at is not null
               and (scheduled_at at time zone $1) >= date_trunc('week', now() at time zone $1)
               and (scheduled_at at time zone $1) < date_trunc('week', now() at time zone $1) + interval '7 days') as interviews_this_week,
           (select count(*)::int from candidates where not archived and stage in ('offer_pending','offer_sent')) as offers_pending,
           (select count(distinct h.candidate_id)::int from candidate_stage_history h
             where h.to_stage = 'hired' and (h.at at time zone $1) >= date_trunc('month', now() at time zone $1)) as hired_this_month,
           (select round(avg((result->>'overall')::numeric), 1) from attempts
             where status = 'submitted' and submitted_at >= now() - interval '30 days' and result->>'overall' is not null) as avg_score,
           (select count(*)::int from attempts where status = 'submitted' and submitted_at >= now() - interval '30 days' and result->>'overall' is not null) as scored_30d`,
        [TZ],
      )
    : null;

  // who needs something from us, oldest in their stage first
  let action: unknown[] = [];
  if (recruit && manage) {
    const rows = await candidateRows({ limit: 2000 });
    action = rows
      .filter((r) => !["hired", "rejected", "withdrawn", "talent_pool"].includes(r.stage) && !r.next.waiting)
      .sort((a, b) => Number(b.next.urgent) - Number(a.next.urgent) || new Date(a.stage_changed_at).getTime() - new Date(b.stage_changed_at).getTime())
      .slice(0, 12)
      .map((r) => ({
        id: r.id,
        first_name: r.first_name,
        last_name: r.last_name,
        stage: r.stage,
        position: r.vacancy_title ?? r.role_title,
        days_in_stage: r.days_in_stage,
        overdue: r.overdue,
        is_demo: r.is_demo,
        next: r.next,
      }));
  }

  const upcoming = interview
    ? (
        await q(
          `select i.id, i.scheduled_at, i.duration_min, i.location, i.mode, i.platform, i.kind, i.interviewers, c.id as candidate_id, c.first_name, c.last_name, c.is_demo,
                  coalesce(v.title, r.title) as position
             from interviews i join candidates c on c.id = i.candidate_id
             left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
            where i.status = 'scheduled' and i.scheduled_at >= now() - interval '12 hours'
            order by i.scheduled_at limit 8`,
        )
      ).rows
    : [];

  const live = assess
    ? (
        await q(
          `select a.id, a.deadline_at, a.violation_count, a.last_seen_at, c.first_name, c.last_name, r.title as role_title,
                  (select count(*)::int from answers x where x.attempt_id = a.id and x.response is not null) as answered,
                  jsonb_array_length(a.paper->'items') as total
             from attempts a join candidates c on c.id = a.candidate_id join job_roles r on r.id = a.role_id
            where a.status = 'in_progress' order by a.deadline_at`,
        )
      ).rows
    : [];
  const recent = assess
    ? (
        await q<{ recommendation: AttemptResult["recommendation"] | null; overall: string | null; pending: number | null; pass: Blueprint["pass"]; knockouts: AttemptResult["knockouts"] | null; sections: AttemptResult["sections"] | null }>(
          `select a.id, a.submitted_at, (a.result->>'overall')::numeric as overall, a.result->>'recommendation' as recommendation,
                  (a.result->>'pendingManual')::int as pending, a.blueprint->'pass' as pass, a.result->'knockouts' as knockouts, a.result->'sections' as sections,
                  a.review_status, a.outcome, c.id as candidate_id, c.first_name, c.last_name, c.is_demo, r.title as role_title
             from attempts a join candidates c on c.id = a.candidate_id join job_roles r on r.id = a.role_id
            where a.status = 'submitted' order by a.submitted_at desc limit 8`,
        )
      ).rows.map(({ pass, knockouts, sections, pending, ...r }) => {
        // results from before v2 have no recommendation: work it out from the score bands, like the Assessments page
        const rec = bandRecommendation(
          { recommendation: r.recommendation ?? undefined, overall: r.overall == null ? null : Number(r.overall), pendingManual: pending ?? 0, knockouts: knockouts ?? [], sections: sections ?? [] },
          { pass },
        );
        return { ...r, recommendation: rec === "pending" ? null : rec };
      })
    : [];

  // interviewers: scorecards still open, and candidates waiting for an interview
  const interviewing = interview
    ? {
        open: (
          await q(
            `select i.id, i.kind, i.scheduled_at, i.updated_at, c.id as candidate_id, c.first_name, c.last_name, c.is_demo, coalesce(v.title, r.title) as position
               from interviews i join candidates c on c.id = i.candidate_id
               left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
              where i.status = 'in_progress' order by i.updated_at desc limit 8`,
          )
        ).rows,
        toInterview: (await candidateRows({ limit: 2000 }))
          .filter((r) => r.next.target === "interview" && !r.next.waiting)
          .slice(0, 8)
          .map((r) => ({ id: r.id, first_name: r.first_name, last_name: r.last_name, stage: r.stage, position: r.vacancy_title ?? r.role_title, is_demo: r.is_demo, next: r.next })),
      }
    : null;

  // finance and the team view: this month's pay, who is on leave, headcount and probation
  const team =
    can(req.user, "team") || can(req.user, "pay")
      ? await one(
          `with m as (select to_char(now() at time zone $1, 'YYYY-MM') as period, (date_trunc('month', now() at time zone $1))::date as first,
                             (now() at time zone $1)::date as today)
           select m.period,
             (select count(*)::int from employees where status <> 'left') as headcount,
             (select count(*)::int from employees where status = 'notice') as on_notice,
             (select count(*)::int from employees where start_date >= m.first and start_date <= m.today) as started_this_month,
             (select count(*)::int from employees e where e.status <> 'left' and e.start_date <= m.today
                 and ${probationLastDaySql("e")} between m.today and m.today + 30) as probation_ending,
             (select count(*)::int from employees e where (e.status <> 'left' or e.end_date >= m.first)
                 and (e.start_date is null or e.start_date < m.first + interval '1 month')) as pay_expected,
             (select count(*)::int from pay_records p join employees e on e.id = p.employee_id
                 where p.period = m.period and (e.status <> 'left' or e.end_date >= m.first)
                   and (e.start_date is null or e.start_date < m.first + interval '1 month')) as pay_entered,
             (select count(distinct employee_id)::int from leave_records where status = 'approved' and m.today between start_date and end_date) as on_leave_today,
             (select count(*)::int from leave_records where status = 'approved' and start_date > m.today and start_date <= m.today + 14) as leave_next_14,
             (select count(*)::int from leave_records where status = 'requested') as leave_requested,
             (select count(*)::int from employment_contracts where status = 'sent') as contracts_to_sign,
             (select count(*)::int from employees e where e.status <> 'left' and e.start_date > m.today and e.start_date <= m.today + 30) as starting_soon,
             (select count(*)::int from employees e
                left join lateral (select marked_at, next_due from knowledge_checks k where k.employee_id = e.id and k.status = 'marked' order by marked_at desc limit 1) k on true
               where e.status <> 'left' and not e.is_demo
                 and coalesce(k.next_due, (k.marked_at + interval '2 months')::date, (e.start_date + interval '2 months')::date) <= m.today + 14
                 and not exists (select 1 from knowledge_checks o where o.employee_id = e.id and o.status in ('draft', 'issued'))) as knowledge_due
           from m`,
          [TZ],
        )
      : null;

  const demo = can(req.user, "settings") ? await demoCounts() : null;
  res.json({ counts, recruitment, action, upcoming, live, recent, interviewing, team, demo });
});
