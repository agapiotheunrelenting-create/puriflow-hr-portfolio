// The search at the top of every screen (the owner, 14 Oct 2026, as Puriflow Ops' "Find a customer"): candidates and
// employees by name, cell, email or employee number, each only for those who may open them.
import { Router } from "express";
import { can, requireUser } from "../auth.js";
import { q } from "../db.js";

export const searchRouter = Router();

const LIMIT = 6;

searchRouter.get("/search", requireUser, async (req, res) => {
  const term = String(req.query.q ?? "").trim().slice(0, 80);
  if (term.length < 2) return void res.json({ candidates: [], employees: [] });
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const digits = term.replace(/\D/g, "");
  // the last nine digits, so "+27 82…" finds "082…" (and the other way round)
  const phone = digits.length >= 4 ? `%${digits.length >= 9 ? digits.slice(-9) : digits}%` : null;

  const seesCandidates = can(req.user, "recruit") || can(req.user, "assess") || can(req.user, "interview");
  const candidates = seesCandidates
    ? (
        await q(
          `select c.id, c.first_name, c.last_name, c.stage, c.archived, c.is_demo, coalesce(v.title, r.title) as position
             from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
            where ((c.first_name || ' ' || c.last_name) ilike $1 or c.email ilike $1
               or ($2::text is not null and regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g') like $2))
              -- rejected candidates stay out of search until their stage changes (the owner, 15 Oct 2026); Candidates → Rejected still lists them
              and c.stage <> 'rejected'
            order by c.archived, c.updated_at desc limit ${LIMIT}`,
          [like, phone],
        )
      ).rows
    : [];

  const employees = can(req.user, "team")
    ? (
        await q(
          `select e.id, e.first_name, e.last_name, e.employee_no, e.job_title, e.status, e.is_demo
             from employees e
            where (e.first_name || ' ' || e.last_name) ilike $1 or e.email ilike $1 or e.employee_no ilike $1
               or ($2::text is not null and regexp_replace(coalesce(e.phone, ''), '\\D', '', 'g') like $2)
            order by (e.status = 'left'), e.last_name, e.first_name limit ${LIMIT}`,
          [like, phone],
        )
      ).rows
    : [];

  res.json({ candidates, employees });
});
