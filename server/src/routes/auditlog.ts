// Settings › Activity log: who did what, with the record's name, filters for person, kind of
// action and dates, and the "opened the Pay page" kind of views left out unless asked for.
import type { Request, Response } from "express";
import { z } from "zod";
import { q } from "../db.js";
import { parse } from "../http.js";

const TZ = "Africa/Johannesburg";

/** Views that are only "someone opened a page". Views of protected details (ID numbers, bank, pay) are their own filter. */
export const SENSITIVE_VIEW = "(a.action like '%viewed_sensitive' or a.action = 'letter.values_viewed')";
export const ANY_VIEW = "(a.action like '%viewed%')";

export type AuditKind = "changes" | "sensitive" | "all";

/** The where-clause for one kind of entry (kept separate so it can be tested without a database). */
export function kindFilter(kind: AuditKind) {
  return kind === "changes" ? `not ${ANY_VIEW}` : kind === "sensitive" ? SENSITIVE_VIEW : "true";
}

// The name of the record each entry is about, so the log reads "Thabo Mokoena", not "candidate #4".
const LABEL = `case a.entity
    when 'candidate' then (select x.first_name || ' ' || x.last_name from candidates x where x.id::text = a.entity_id)
    when 'employee' then (select x.first_name || ' ' || x.last_name from employees x where x.id::text = a.entity_id)
    when 'user' then (select x.name from users x where x.id::text = a.entity_id)
    when 'vacancy' then (select x.title from vacancies x where x.id::text = a.entity_id)
    when 'attempt' then (select c.first_name || ' ' || c.last_name from attempts x join candidates c on c.id = x.candidate_id where x.id::text = a.entity_id)
    when 'interview' then (select c.first_name || ' ' || c.last_name from interviews x join candidates c on c.id = x.candidate_id where x.id::text = a.entity_id)
    when 'contract' then (select x.title || ' · ' || e.first_name || ' ' || e.last_name from employment_contracts x join employees e on e.id = x.employee_id where x.id::text = a.entity_id)
    when 'assessment_template' then (select x.title from assessment_templates x where x.id::text = a.entity_id)
    when 'question' then (select x.key from questions x where x.id::text = a.entity_id)
    when 'job_role' then (select x.title from job_roles x where x.id::text = a.entity_id)
    when 'template' then (select x.title from doc_templates x where x.key = a.entity_id)
  end`;

const query = z.object({
  user: z.string().regex(/^(\d+|system)$/).optional().or(z.literal("")),
  area: z.string().regex(/^[a-z_]{1,40}$/).optional().or(z.literal("")),
  kind: z.enum(["changes", "sensitive", "all"]).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("")),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("")),
  q: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export async function auditList(req: Request, res: Response) {
  const f = parse(query, req.query);
  const kind = f.kind ?? "changes";
  const params: unknown[] = [];
  const where: string[] = [kindFilter(kind)];
  const add = (sql: (n: string) => string, v: unknown) => {
    params.push(v);
    where.push(sql(`$${params.length}`));
  };
  if (f.user === "system") where.push("a.user_id is null");
  else if (f.user) add((n) => `a.user_id = ${n}::int`, Number(f.user));
  if (f.area) add((n) => `split_part(a.action, '.', 1) = ${n}`, f.area);
  if (f.from) add((n) => `a.at >= (${n}::date)::timestamp at time zone '${TZ}'`, f.from);
  if (f.to) add((n) => `a.at < (${n}::date + 1)::timestamp at time zone '${TZ}'`, f.to);
  const search = f.q?.trim();
  params.push(f.limit ?? 300);
  const limit = `$${params.length}`;
  if (search) params.push(`%${search.replace(/[%_\\]/g, (c) => "\\" + c)}%`);
  // cheap filters first (indexed by time), then the names, then the search on the names
  const { rows } = await q(
    `with recent as (
       select a.* from audit_log a where ${where.join(" and ")} order by a.at desc, a.id desc limit 3000
     ), named as (
       select a.id, a.at, a.action, a.entity, a.entity_id, a.actor, a.detail, u.name as user_name, ${LABEL} as label
         from recent a left join users u on u.id = a.user_id
     )
     select * from named ${search ? `where label ilike $${params.length} or action ilike $${params.length} or user_name ilike $${params.length}` : ""}
      order by at desc, id desc limit ${limit}`,
    params,
  );
  const people = (await q("select id, name from users order by active desc, name")).rows;
  const areas = (await q("select distinct split_part(action, '.', 1) as area from audit_log order by 1")).rows.map((r) => r.area as string);
  res.json({ entries: rows, people, areas });
}
