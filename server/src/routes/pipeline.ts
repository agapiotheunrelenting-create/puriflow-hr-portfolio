// Pipeline board, candidate timeline, notes, messages, reference checks, duplicates, demo data.
import { Router } from "express";
import { z } from "zod";
import { saWhen } from "../../../shared/sa-time.js";
import { stageLabel } from "../../../shared/stages.js";
import { phoneKey } from "../../../shared/next-action.js";
import { CHANNEL_LABEL, messageTemplate } from "../../../shared/candidate-messages.js";
import { candidateRows, moveStage } from "../pipeline.js";
import { one, q, tx } from "../db.js";
import { assertUnchanged, wasField } from "../fresh.js";
import { sha256, unseal } from "../crypto.js";
import { HttpError, idParam, parse, queryId } from "../http.js";
import { can, requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { demoCounts, loadDemo, removeDemo } from "../demo.js";

export const pipelineRouter = Router();

async function candidateExists(id: number) {
  const c = await one<{ id: number; stage: string; first_name: string }>("select id, stage, first_name from candidates where id = $1", [id]);
  if (!c) throw new HttpError(404, "Candidate not found");
  return c;
}

// ---------------------------------------------------------------- board

pipelineRouter.get("/pipeline", requireCap("recruit", "assess", "interview"), async (req, res) => {
  const vacancyId = queryId(req, "vacancy") || undefined;
  const candidates = await candidateRows({ vacancyId, search: String(req.query.q ?? "").trim() });
  const vacancies = (
    await q(
      `select v.id, v.title, v.status, v.is_demo, count(c.id)::int as candidates
         from vacancies v left join candidates c on c.vacancy_id = v.id and not c.archived
        group by v.id order by (v.status = 'open') desc, v.updated_at desc`,
    )
  ).rows;
  res.json({ candidates, vacancies });
});

// ---------------------------------------------------------------- timeline

type TimelineItem = {
  at: string;
  kind: "stage" | "note" | "message" | "assessment" | "interview" | "document" | "reference" | "created";
  title: string;
  detail?: string | null;
  by?: string | null;
  automatic?: boolean;
  link?: string | null;
  tone?: string;
};

const fmtWhen = saWhen;

pipelineRouter.get("/candidates/:id/timeline", requireCap("recruit", "assess", "interview"), async (req, res) => {
  const id = idParam(req);
  const c = await one<{ created_at: string; applied_at: string | null; source: string | null }>("select created_at, applied_at, source from candidates where id = $1", [id]);
  if (!c) throw new HttpError(404, "Candidate not found");
  const items: TimelineItem[] = [];

  const history = await q(
    `select h.from_stage, h.to_stage, h.at, h.automatic, h.note, u.name as by_name
       from candidate_stage_history h left join users u on u.id = h.by_user where h.candidate_id = $1`,
    [id],
  );
  for (const h of history.rows)
    items.push({
      at: h.at,
      kind: h.from_stage ? "stage" : "created",
      title: h.from_stage ? `${stageLabel(h.from_stage)} → ${stageLabel(h.to_stage)}` : `Started at ${stageLabel(h.to_stage)}`,
      detail: h.note,
      by: h.automatic ? "Automatic" : h.by_name,
      automatic: h.automatic,
    });

  for (const n of (await q(`select n.body, n.at, u.name as by_name from candidate_notes n left join users u on u.id = n.by_user where n.candidate_id = $1`, [id])).rows)
    items.push({ at: n.at, kind: "note", title: "Note", detail: n.body, by: n.by_name });

  for (const m of (
    await q(`select m.channel, m.template, m.subject, m.body, m.at, u.name as by_name from candidate_messages m left join users u on u.id = m.by_user where m.candidate_id = $1`, [id])
  ).rows) {
    const label = CHANNEL_LABEL[m.channel] ?? m.channel;
    const what = m.template ? messageTemplate(m.template)?.label ?? m.template : m.subject;
    items.push({
      at: m.at,
      kind: "message",
      title: ["phone", "in_person"].includes(m.channel) ? `${label} logged${what ? `: ${what}` : ""}` : `${label}${what ? `: ${what}` : " message"}`,
      detail: m.body,
      by: m.by_name,
    });
  }

  for (const a of (
    await q(
      `select a.id, a.code, a.mode, a.status, a.created_at, a.started_at, a.submitted_at, a.confirmed_at, a.outcome,
              (a.result->>'overall')::numeric as overall, r.title as role_title, u.name as confirmed_by_name
         from attempts a join job_roles r on r.id = a.role_id left join users u on u.id = a.confirmed_by where a.candidate_id = $1`,
      [id],
    )
  ).rows) {
    const link = `/tests/${a.id}`;
    // the access code only for people who send assessments (with it anyone can start the test)
    const detail = can(req.user, "assess") ? `${a.role_title} · code ${a.code}` : a.role_title;
    items.push({ at: a.created_at, kind: "assessment", title: `Assessment sent (${a.mode === "remote" ? "remote" : "at the office"})`, detail, link: can(req.user, "assess") ? link : null });
    if (a.started_at) items.push({ at: a.started_at, kind: "assessment", title: "Assessment started", link: null });
    if (a.submitted_at)
      items.push({ at: a.submitted_at, kind: "assessment", title: "Assessment submitted", detail: a.overall != null ? `Score ${a.overall}%` : null, link: can(req.user, "assess") ? link : null });
    if (a.confirmed_at)
      items.push({
        at: a.confirmed_at,
        kind: "assessment",
        title: `Assessment result confirmed${a.outcome ? `: ${a.outcome === "passed" ? "passed" : "unsuccessful"}` : ""}`,
        by: a.confirmed_by_name,
        tone: a.outcome === "passed" ? "good" : a.outcome === "unsuccessful" ? "bad" : undefined,
      });
  }

  const interviews = (
    await q(
      `select i.id, i.kind, i.status, i.created_at, i.scheduled_at, i.location, i.mode, i.platform, i.completed_at, i.cancelled_at, i.cancel_reason,
              (i.result->>'total')::numeric as total, i.result->>'decision' as decision, u.name as by_name
         from interviews i left join users u on u.id = i.created_by where i.candidate_id = $1`,
      [id],
    )
  ).rows;
  // moves, from the audit log: the booking keeps the time it was first booked for, and each move shows (the owner,
  // 15 Oct 2026: after a move the timeline said it was booked for the new time)
  const moves = (
    await q<{ entity_id: string; at: string; detail: { from?: string | null; to?: string } | null; by_name: string | null }>(
      `select a.entity_id, a.at, a.detail, u.name as by_name from audit_log a left join users u on u.id = a.user_id
        where a.action = 'interview.rescheduled' and a.entity = 'interview' and a.entity_id = any($1::text[]) order by a.at`,
      [interviews.map((i) => String(i.id))],
    )
  ).rows;
  for (const i of interviews) {
    const label = { first: "Interview", second: "Second interview", panel: "Panel interview", other: "Interview" }[i.kind as string] ?? "Interview";
    const link = `/interviews/${i.id}`;
    const mine = moves.filter((m) => m.entity_id === String(i.id));
    const firstTime = mine[0]?.detail?.from ?? i.scheduled_at;
    const online = i.mode === "online" || /^https?:\/\//i.test(i.location ?? "");
    items.push({
      at: i.created_at,
      kind: "interview",
      title: firstTime ? `${label} booked for ${fmtWhen(firstTime)}` : `${label} started`,
      detail: online ? `Online${i.platform ? `, on ${i.platform}` : ""}` : i.location,
      by: i.by_name,
      link,
    });
    for (const m of mine)
      if (m.detail?.to)
        items.push({ at: m.at, kind: "interview", title: `${label} moved to ${fmtWhen(m.detail.to)}`, detail: m.detail.from ? `Was ${fmtWhen(m.detail.from)}` : null, by: m.by_name, link });
    if (i.completed_at)
      items.push({ at: i.completed_at, kind: "interview", title: `${label} completed`, detail: i.total != null ? `Score ${i.total}/100 · ${i.decision}` : i.decision, link });
    if (i.cancelled_at) items.push({ at: i.cancelled_at, kind: "interview", title: `${label} cancelled`, detail: i.cancel_reason, tone: "bad" });
  }

  for (const d of (await q(`select filename, category, sensitive, uploaded_at from documents where (owner_type = 'candidate' and owner_id = $1) or from_candidate = $1`, [id])).rows)
    items.push({
      at: d.uploaded_at,
      kind: "document",
      title: `Document added: ${d.category === "cv" ? "CV" : d.category}`,
      detail: !d.sensitive || can(req.user, "sensitive") ? d.filename : null,
    });

  for (const r of (
    await q(`select x.referee_name, x.referee_company, x.status, x.created_at, x.checked_at, x.recommend, x.rating, u.name as by_name
               from reference_checks x left join users u on u.id = x.checked_by where x.candidate_id = $1`, [id])
  ).rows) {
    items.push({ at: r.created_at, kind: "reference", title: `Referee added: ${r.referee_name}`, detail: r.referee_company });
    if (r.checked_at && r.status !== "pending") {
      const outcome = { completed: "Reference completed", unreachable: "Referee unreachable", declined: "Referee declined to comment" }[r.status as string];
      const rec = r.recommend ? { yes: "would re-employ", reservations: "would re-employ with reservations", no: "would not re-employ" }[r.recommend as string] : null;
      items.push({
        at: r.checked_at,
        kind: "reference",
        title: `${outcome}: ${r.referee_name}`,
        detail: [rec, r.rating ? `rated ${r.rating}/5` : null].filter(Boolean).join(" · ") || null,
        by: r.by_name,
        tone: r.recommend === "no" ? "bad" : r.recommend === "reservations" ? "warn" : undefined,
      });
    }
  }

  if (!history.rows.length) items.push({ at: c.applied_at ?? c.created_at, kind: "created", title: c.applied_at ? `Applied${c.source ? ` via ${c.source}` : ""}` : "Added" });
  items.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  res.json({ items });
});

// ---------------------------------------------------------------- duplicates (warn only, never merge)

pipelineRouter.get("/candidates/:id/duplicates", requireCap("recruit", "assess", "interview"), async (req, res) => {
  const id = idParam(req);
  const me = await one<{ email: string | null; phone: string | null; id_number_enc: string | null }>("select email, phone, id_number_enc from candidates where id = $1", [id]);
  if (!me) throw new HttpError(404, "Candidate not found");
  const phone = phoneKey(me.phone);
  const email = (me.email ?? "").trim().toLowerCase();
  const idDigits = String(unseal<string>(me.id_number_enc) ?? "").replace(/\D/g, "");
  const idHash = idDigits.length >= 6 ? sha256(idDigits) : "";
  if (!phone && !email && !idHash) return void res.json({ duplicates: [] });
  // ID numbers are encrypted with a fresh IV each time, so compare digests in memory (a few hundred rows at most)
  const { rows } = await q(
    `select c.id, c.first_name, c.last_name, c.stage, c.archived, c.created_at, c.phone, c.email, c.id_number_enc,
            coalesce(v.title, r.title) as position
       from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
      where c.id <> $1 and c.anonymised_at is null
        and (($2 <> '' and right(regexp_replace(coalesce(c.phone,''), '\\D', '', 'g'), 9) = $2)
          or ($3 <> '' and lower(trim(c.email)) = $3)
          or ($4 and c.id_number_enc is not null))`,
    [id, phone, email, !!idHash],
  );
  const duplicates = rows
    .map((r) => {
      const on: string[] = [];
      if (phone && phoneKey(r.phone) === phone) on.push("phone");
      if (email && (r.email ?? "").trim().toLowerCase() === email) on.push("email");
      if (idHash && r.id_number_enc) {
        const d = String(unseal<string>(r.id_number_enc) ?? "").replace(/\D/g, "");
        if (d && sha256(d) === idHash) on.push("ID number");
      }
      return { id: r.id, name: `${r.first_name} ${r.last_name}`, stage: r.stage, archived: r.archived, created_at: r.created_at, position: r.position, matchedOn: on };
    })
    .filter((d) => d.matchedOn.length);
  res.json({ duplicates });
});

// ---------------------------------------------------------------- notes (append-only)

pipelineRouter.post("/candidates/:id/notes", requireCap("recruit", "assess", "interview"), async (req, res) => {
  const id = idParam(req);
  await candidateExists(id);
  const { body } = parse(z.object({ body: z.string().trim().min(1, "Write the note first").max(5000) }), req.body);
  const n = await one<{ id: number; at: string }>("insert into candidate_notes (candidate_id, body, by_user) values ($1,$2,$3) returning id, at", [id, body, req.user!.id]);
  await q("update candidates set updated_at = now() where id = $1", [id]);
  await audit(req, "candidate.note_added", "candidate", id, { noteId: n!.id });
  res.json({ id: n!.id, at: n!.at });
});

// ---------------------------------------------------------------- communication log (nothing is sent from here)

pipelineRouter.post("/candidates/:id/messages", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  await candidateExists(id);
  const b = parse(
    z.object({
      channel: z.enum(["whatsapp", "email", "phone", "sms", "in_person", "other"]),
      template: z.string().max(60).nullable().optional(),
      subject: z.string().trim().max(300).optional(),
      body: z.string().trim().max(10000).optional(),
    }),
    req.body,
  );
  if (!b.template && !b.body && !b.subject) throw new HttpError(400, "Say briefly what was discussed");
  const m = await one<{ id: number; at: string }>(
    "insert into candidate_messages (candidate_id, channel, template, subject, body, by_user) values ($1,$2,$3,nullif($4,''),nullif($5,''),$6) returning id, at",
    [id, b.channel, b.template ?? null, b.subject ?? "", b.body ?? "", req.user!.id],
  );
  await q("update candidates set updated_at = now() where id = $1", [id]);
  await audit(req, "candidate.message_logged", "candidate", id, { channel: b.channel, template: b.template ?? null });
  res.json({ id: m!.id, at: m!.at });
});

// ---------------------------------------------------------------- reference checks

const refereeSchema = z.object({
  refereeName: z.string().trim().min(2, "Enter the referee's name").max(120),
  refereeCompany: z.string().trim().max(160).optional().default(""),
  relationship: z.string().trim().max(120).optional().default(""),
  phone: z.string().trim().max(40).optional().default(""),
  email: z.string().trim().max(160).optional().default(""),
});

pipelineRouter.post("/candidates/:id/references", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  await candidateExists(id);
  const b = parse(refereeSchema, req.body);
  if (!b.phone && !b.email) throw new HttpError(400, "Add a phone number or email for the referee");
  const r = await one<{ id: number }>(
    `insert into reference_checks (candidate_id, referee_name, referee_company, relationship, phone, email)
     values ($1,$2,nullif($3,''),nullif($4,''),nullif($5,''),nullif($6,'')) returning id`,
    [id, b.refereeName, b.refereeCompany, b.relationship, b.phone, b.email],
  );
  // the first referee means reference checks have started (forward only, never undoes a decision)
  const stage = await moveStage(id, "reference_check", { automatic: true, by: req.user!.id, note: `Referee added: ${b.refereeName}` });
  await audit(req, "reference.added", "candidate", id, { referenceId: r!.id });
  res.json({ id: r!.id, stage });
});

/**
 * The referees the CV gives that aren't on the list yet (the owner, 23 Nov 2026: "Add N referees from the CV"). They're
 * other people's details (POPIA): HR looks at them and adds them; nothing is added by itself.
 */
pipelineRouter.get("/candidates/:id/cv-referees", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  const c = await one<{ p: { cv?: { referees?: { name: string | null; company: string | null; relationship: string | null; phone: string | null; email: string | null }[] } } | null }>(
    "select ai_profile as p from candidates where id = $1 and anonymised_at is null",
    [id],
  );
  const have = (await q<{ referee_name: string }>("select referee_name from reference_checks where candidate_id = $1", [id])).rows.map((r) => r.referee_name.trim().toLowerCase());
  const referees = (c?.p?.cv?.referees ?? []).filter((r) => r.name && (r.phone || r.email) && !have.includes(r.name.trim().toLowerCase()));
  res.json({ referees });
});

pipelineRouter.put("/references/:id", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  // no defaults here (zod applies them even to optional fields): a detail that isn't sent stays as it is
  const b = parse(
    z.object({
      refereeName: z.string().trim().min(2, "Enter the referee's name").max(120).optional(),
      refereeCompany: z.string().trim().max(160).optional(),
      relationship: z.string().trim().max(120).optional(),
      phone: z.string().trim().max(40).optional(),
      email: z.string().trim().max(160).optional(),
      status: z.enum(["pending", "completed", "unreachable", "declined"]).optional(),
      answers: z.record(z.string(), z.string().max(3000)).optional(),
      rating: z.number().int().min(1).max(5).nullable().optional(),
      recommend: z.enum(["yes", "reservations", "no"]).nullable().optional(),
      notes: z.string().max(5000).optional(),
      // what the window showed for each field it saves: a reference recorded meanwhile is never overwritten
      was: wasField,
    }),
    req.body,
  );
  const r = await one<{ candidate_id: number; status: string }>("select candidate_id, status from reference_checks where id = $1", [id]);
  if (!r) throw new HttpError(404, "Reference not found");
  if (b.status === "completed" && !b.recommend) throw new HttpError(400, "Record whether they would re-employ the candidate");
  const outcome = b.status && b.status !== "pending";
  await tx(async (cl) => {
    if (b.was)
      assertUnchanged(
        (await cl.query("select referee_name, referee_company, relationship, phone, email, status, answers, rating, recommend, notes from reference_checks where id = $1 for update", [id])).rows[0],
        b.was,
        "This reference was changed after you opened it.",
      );
    await cl.query(
      `update reference_checks set referee_name = coalesce($2, referee_name),
              referee_company = case when $3::text is null then referee_company else nullif($3, '') end,
              relationship = case when $4::text is null then relationship else nullif($4, '') end,
              phone = case when $5::text is null then phone else nullif($5, '') end,
              email = case when $6::text is null then email else nullif($6, '') end,
              status = coalesce($7, status), answers = coalesce($8::jsonb, answers),
              rating = case when $12 then $9 else rating end, recommend = case when $12 then $10 else recommend end, notes = coalesce($11, notes),
              checked_by = case when $13 then $14 else checked_by end, checked_at = case when $13 then now() else checked_at end
        where id = $1`,
      [
        id,
        b.refereeName ?? null,
        b.refereeCompany ?? null,
        b.relationship ?? null,
        b.phone ?? null,
        b.email ?? null,
        b.status ?? null,
        b.answers ? JSON.stringify(b.answers) : null,
        b.rating ?? null,
        b.recommend ?? null,
        b.notes ?? null,
        b.rating !== undefined || b.recommend !== undefined,
        !!outcome,
        req.user!.id,
      ],
    );
  });
  await q("update candidates set updated_at = now() where id = $1", [r.candidate_id]);
  await audit(req, outcome ? "reference.recorded" : "reference.updated", "candidate", r.candidate_id, { referenceId: id, status: b.status, recommend: b.recommend });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- sample data

pipelineRouter.get("/demo", requireCap("settings"), async (_req, res) => {
  res.json(await demoCounts());
});

pipelineRouter.post("/demo/load", requireCap("settings"), async (req, res) => {
  const existing = await demoCounts();
  if (existing.candidates > 0) throw new HttpError(409, "Sample data is already loaded. Remove it first if you want a fresh set.");
  const counts = await loadDemo(req.user!.id);
  await audit(req, "demo.loaded", "demo", null, counts);
  res.json(counts);
});

pipelineRouter.delete("/demo", requireCap("settings"), async (req, res) => {
  const counts = await removeDemo();
  await audit(req, "demo.removed", "demo", null, counts);
  res.json(counts);
});
