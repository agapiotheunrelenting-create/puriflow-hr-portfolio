// Employee knowledge checks (master spec §18). Generate a paper for an employee from the approved employee questions
// for their role (plus the general ones), let management edit it, print the paper and the marking memo, record the
// marks per question, and file the result on the personnel file. Nothing here invents content: the questions come
// from the Question bank (audience "employee", approved by management) and from Puriflow Academy's published lessons,
// first those the employee has completed (knowledge/academy.ts; spec 17 Oct 2026 §27–28).
import crypto from "node:crypto";
import { Router, type Request } from "express";
import { z } from "zod";
import {
  GAP_BELOW,
  KNOWLEDGE_CYCLE_MONTHS,
  KNOWLEDGE_DEFAULT_COUNT,
  STRONG_FROM,
  breakdown,
  memoAnswer,
  pickTiered,
  type KnowledgeItem,
  type KnowledgeResult,
} from "../../../shared/knowledge.js";
import { addMonths } from "../../../shared/hrforms.js";
import { DEFAULT_MARKS, type QuestionBody } from "../../../shared/assess.js";
import { initialsOf, longDate, type DocBlock, type DocModel } from "../../../shared/docmodel.js";
import { one, q, tx } from "../db.js";
import { HttpError, idParam, parse, queryId } from "../http.js";
import { assertFresh, sinceField } from "../fresh.js";
import { can, requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { saveDocument } from "../documents.js";
import { loadLetterhead } from "../docs/letterhead.js";
import { renderPdf } from "../docs/pdf.js";
import { mayVoidFinal, todayIso } from "../docs/hrdocs.js";
import { saToday } from "../../../shared/sa-time.js";
import { dateField } from "../team/letters.js";
import { academyPool, academySource, sendCompetence, tiers, trackOf } from "./academy.js";

export const knowledgeRouter = Router();

/** Question types that work on paper (calculations with generated numbers and spreadsheets don't). */
const PAPER_TYPES = ["mcq", "multi", "rank", "short", "long"];

type Emp = { id: number; first_name: string; last_name: string; job_title: string | null; employee_no: string | null; start_date: string | null; status: string; role_slug: string | null };

async function loadEmployee(id: number) {
  const e = await one<Emp>(
    `select e.id, e.first_name, e.last_name, e.job_title, e.employee_no, to_char(e.start_date, 'YYYY-MM-DD') as start_date, e.status, r.slug as role_slug
       from employees e left join candidates c on c.id = e.candidate_id left join job_roles r on r.id = c.role_id
      where e.id = $1`,
    [id],
  );
  if (!e) throw new HttpError(404, "Employee not found");
  return e;
}

/** The employee's role in the bank: the role they were hired for, else the job title matched to a role. */
async function roleOf(e: Emp) {
  if (e.role_slug) return e.role_slug;
  const title = (e.job_title ?? "").toLowerCase().trim();
  if (!title) return null;
  const roles = (await q<{ slug: string; title: string }>("select slug, title from job_roles where active")).rows;
  return roles.find((r) => title.includes(r.title.toLowerCase()) || r.title.toLowerCase().includes(title))?.slug ?? null;
}

type PoolRow = { id: number; key: string; type: string; topic: string; competency: string | null; body: QuestionBody & { critical?: boolean; lessonId?: string } };
const POOL_COLUMNS = "id, key, type, topic, competency, body";
/** HR's own approved employee questions for a role (the Academy's come from academyPool). */
async function poolFor(role: string | null) {
  return (
    await q<PoolRow>(
      `select ${POOL_COLUMNS} from questions
        where audience = 'employee' and status = 'active' and type = any($2) and source_type is distinct from 'academy'
          and (scope = 'general' or ($1::text is not null and $1 = any(roles)))
        order by key`,
      [role, PAPER_TYPES],
    )
  ).rows;
}

/** The question as it goes on this paper: multiple-choice options in an order of their own (the memo uses the same). */
function toItem(r: PoolRow, seed: string): KnowledgeItem {
  const b = r.body;
  const options = (b.options ?? []).map((o) => ({ text: o.text, correct: !!o.correct }));
  return {
    questionId: r.id,
    key: r.key,
    type: r.type as KnowledgeItem["type"],
    topic: r.topic,
    competency: r.competency,
    prompt: b.prompt,
    // a ranking keeps the correct order (the paper prints it shuffled); choices are shuffled here
    options: r.type === "rank" ? options : shuffled(options, `${seed}:${r.id}`),
    modelAnswer: b.modelAnswer ?? null,
    lookFors: b.lookFors ?? [],
    marks: b.marks ?? DEFAULT_MARKS[r.type as keyof typeof DEFAULT_MARKS] ?? 1,
    sourceType: b.sourceType ?? null,
    sourceRef: b.sourceRef ?? null,
  };
}

/** A shuffle that is the same every time for the same check (so the paper prints the same way twice). */
const shuffled = <T>(xs: T[], seed: string) =>
  xs
    .map((x, i) => ({ x, k: crypto.createHash("sha1").update(`${seed}:${i}`).digest("hex") }))
    .sort((a, b) => a.k.localeCompare(b.k))
    .map((v) => v.x);

/** Questions the employee answered in their last two checks (so the next paper doesn't repeat them first). */
async function recentlyUsed(employeeId: number) {
  const { rows } = await q<{ items: KnowledgeItem[] }>("select items from knowledge_checks where employee_id = $1 and status <> 'void' order by created_at desc limit 2", [employeeId]);
  return new Set(rows.flatMap((r) => r.items.map((i) => i.questionId)));
}

type Row = {
  id: number;
  employee_id: number;
  role_slug: string | null;
  title: string;
  status: string;
  items: KnowledgeItem[];
  results: KnowledgeResult[] | null;
  score: string | null;
  max_score: string | null;
  next_due: string | null;
  document_id: number | null;
  void_reason: string | null;
  created_at: Date;
  updated_at: Date;
  issued_at: Date | null;
  marked_at: Date | null;
  voided_at: Date | null;
  created_by_name: string | null;
  marked_by_name: string | null;
};
async function loadCheck(id: number) {
  const r = await one<Row>(
    `select k.*, to_char(k.next_due, 'YYYY-MM-DD') as next_due, cu.name as created_by_name, mu.name as marked_by_name
       from knowledge_checks k left join users cu on cu.id = k.created_by left join users mu on mu.id = k.marked_by
      where k.id = $1`,
    [id],
  );
  if (!r) throw new HttpError(404, "Knowledge check not found");
  return r;
}

async function detail(id: number) {
  const k = await loadCheck(id);
  const e = await loadEmployee(k.employee_id);
  const results = k.results ?? [];
  const role = k.role_slug ? await one<{ title: string }>("select title from job_roles where slug = $1", [k.role_slug]) : null;
  return {
    check: { ...k, score: k.score == null ? null : Number(k.score), max_score: k.max_score == null ? null : Number(k.max_score), role_title: role?.title ?? null },
    employee: { id: e.id, name: `${e.first_name} ${e.last_name}`, job_title: e.job_title, employee_no: e.employee_no },
    breakdown: k.status === "marked" ? { competency: breakdown(k.items, results, "competency"), topic: breakdown(k.items, results, "topic") } : null,
    thresholds: { gapBelow: GAP_BELOW, strongFrom: STRONG_FROM },
  };
}

// ---------------------------------------------------------------- lists

knowledgeRouter.get("/knowledge", requireCap("team"), async (req, res) => {
  const employee = queryId(req, "employee");
  const { rows } = await q(
    `select k.id, k.employee_id, e.first_name, e.last_name, e.job_title, k.title, k.status, k.score::float as score, k.max_score::float as max_score,
            k.created_at, k.issued_at, k.marked_at, to_char(k.next_due, 'YYYY-MM-DD') as next_due, jsonb_array_length(k.items) as questions
       from knowledge_checks k join employees e on e.id = k.employee_id
      where ($1 = 0 or k.employee_id = $1)
      order by k.created_at desc limit 300`,
    [employee],
  );
  res.json({ checks: rows });
});

/** Who is due a knowledge check (about every two months from the last marked one, or from their start date). */
knowledgeRouter.get("/knowledge/due", requireCap("team"), async (_req, res) => {
  const { rows } = await q<{ id: number; first_name: string; last_name: string; job_title: string | null; start_date: string | null; last_marked: Date | null; next_due: string | null; open_id: number | null; open_status: string | null }>(
    `select e.id, e.first_name, e.last_name, e.job_title, to_char(e.start_date, 'YYYY-MM-DD') as start_date, m.marked_at as last_marked, to_char(m.next_due, 'YYYY-MM-DD') as next_due, o.id as open_id, o.status as open_status
       from employees e
       left join lateral (select marked_at, next_due from knowledge_checks k where k.employee_id = e.id and k.status = 'marked' order by marked_at desc limit 1) m on true
       left join lateral (select id, status from knowledge_checks k where k.employee_id = e.id and k.status in ('draft', 'issued') order by created_at desc limit 1) o on true
      where e.status <> 'left' and not e.is_demo
      order by e.last_name, e.first_name`,
  );
  const today = todayIso();
  const people = rows.map((r) => {
    const due = r.next_due ?? (r.last_marked ? addMonths(saToday(r.last_marked), KNOWLEDGE_CYCLE_MONTHS) : r.start_date ? addMonths(r.start_date, KNOWLEDGE_CYCLE_MONTHS) : null);
    return { id: r.id, name: `${r.first_name} ${r.last_name}`, job_title: r.job_title, lastMarked: r.last_marked, due, overdue: !!due && due < today, open: r.open_id ? { id: r.open_id, status: r.open_status } : null };
  });
  res.json({ people: people.sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999")) });
});

/** What a new check for this employee would draw from: their role and how many approved questions there are. */
knowledgeRouter.get("/knowledge/pool/:employeeId", requireCap("team"), async (req, res) => {
  const e = await loadEmployee(idParam(req, "employeeId"));
  // ?role= (empty) means general questions only; no role at all means the employee's own
  const role = typeof req.query.role === "string" ? req.query.role || null : await roleOf(e);
  const src = await academySource(e.id, role, e.job_title);
  const pool = await poolFor(role);
  const academy = await academyPool<PoolRow>(src.track, POOL_COLUMNS);
  const drafts = (await one<{ n: number }>("select count(*)::int as n from questions where audience = 'employee' and status = 'draft'"))!.n;
  const roles = (await q<{ slug: string; title: string }>("select slug, title from job_roles where active order by title")).rows;
  res.json({
    role,
    roles,
    approved: pool.length + academy.length,
    roleSpecific: pool.filter((p) => p.body.scope !== "general").length,
    awaitingApproval: drafts,
    defaultCount: KNOWLEDGE_DEFAULT_COUNT,
    academy: {
      track: src.track,
      trackTitle: src.trackTitle,
      questions: academy.length,
      taught: academy.filter((x) => x.body.lessonId && src.completed.has(x.body.lessonId)).length,
      problem: src.problem,
    },
  });
});

// ---------------------------------------------------------------- create and edit

knowledgeRouter.post("/knowledge", requireCap("team.edit"), async (req, res) => {
  const b = parse(z.object({ employeeId: z.number().int().positive(), role: z.string().max(80).nullable().optional(), count: z.number().int().min(3).max(40).optional() }), req.body);
  const e = await loadEmployee(b.employeeId);
  if (e.status === "left") throw new HttpError(400, `${e.first_name} ${e.last_name} has left; knowledge checks are for current employees.`);
  const role = b.role === undefined ? await roleOf(e) : b.role;
  const src = await academySource(e.id, role, e.job_title);
  const pool = await poolFor(role);
  const academy = await academyPool<PoolRow>(src.track, POOL_COLUMNS);
  if (!pool.length && !academy.length)
    throw new HttpError(
      400,
      "There are no questions for this employee yet. Approve employee questions in Question bank › Employee knowledge (they start as drafts until management approves them), or publish Academy lessons for their track.",
    );
  const seed = `${e.id}:${Date.now()}`;
  const picked = pickTiered(tiers(shuffled(academy, `${seed}:academy`), shuffled(pool, seed), src.completed), b.count ?? KNOWLEDGE_DEFAULT_COUNT, await recentlyUsed(e.id));
  const items = picked.map((p) => toItem(p, seed));
  const month = new Date().toLocaleDateString("en-ZA", { month: "long", year: "numeric", timeZone: "Africa/Johannesburg" });
  const r = await one<{ id: number }>(
    "insert into knowledge_checks (employee_id, role_slug, title, items, created_by) values ($1, $2, $3, $4, $5) returning id",
    [e.id, role, `Knowledge check — ${month}`, JSON.stringify(items), req.user!.id],
  );
  await audit(req, "knowledge.created", "employee", e.id, { check: r!.id, questions: items.length, fromAcademy: items.filter((i) => i.sourceType === "academy").length });
  res.json(await detail(r!.id));
});

knowledgeRouter.get("/knowledge/:id", requireCap("team"), async (req, res) => {
  res.json(await detail(idParam(req)));
});

const itemSchema = z.object({
  questionId: z.number().int().positive(),
  key: z.string().max(120),
  type: z.enum(["mcq", "multi", "rank", "numeric", "formula", "short", "long"]),
  topic: z.string().max(200),
  competency: z.string().max(120).nullable(),
  prompt: z.string().trim().min(3, "Every question needs its text").max(4000),
  options: z.array(z.object({ text: z.string().trim().min(1, "Every option needs text").max(1000), correct: z.boolean() })).max(8),
  modelAnswer: z.string().max(4000).nullable(),
  lookFors: z.array(z.string().max(500)).max(20),
  marks: z.number().min(0.5).max(50),
  sourceType: z.enum(["manual", "hr_content", "academy"]).nullable(),
  sourceRef: z.string().max(300).nullable(),
});

async function draftOf(req: Request) {
  const k = await loadCheck(idParam(req));
  if (k.status !== "draft") throw new HttpError(409, "This knowledge check has been issued: its questions can't change. Void it and start a new one if it is wrong.");
  return k;
}

/** Edit the draft paper: its title and its questions (reordered, removed, reworded for this paper only). */
knowledgeRouter.patch("/knowledge/:id", requireCap("team.edit"), async (req, res) => {
  const k = await draftOf(req);
  const b = parse(
    z.object({ title: z.string().trim().min(3).max(160).optional(), items: z.array(itemSchema).min(1, "Keep at least one question").max(40).optional(), expectedUpdatedAt: sinceField }),
    req.body,
  );
  if (b.items) {
    // only questions from the employee bank (the wording may be adjusted for this paper)
    const ids = [...new Set(b.items.map((i) => i.questionId))];
    const known = (await q<{ id: number }>("select id from questions where audience = 'employee' and id = any($1)", [ids])).rows.length;
    if (known !== ids.length) throw new HttpError(400, "Only questions from the employee knowledge bank can be used.");
    if (ids.length !== b.items.length) throw new HttpError(400, "A question is on the paper twice.");
    for (const it of b.items)
      if ((it.type === "mcq" && it.options.filter((o) => o.correct).length !== 1) || (it.type === "multi" && !it.options.some((o) => o.correct)))
        throw new HttpError(400, `"${it.prompt.slice(0, 60)}": mark the correct answer.`);
  }
  await tx(async (cl) => {
    const cur = (await cl.query<{ updated_at: Date }>("select updated_at from knowledge_checks where id = $1 for update", [k.id])).rows[0];
    assertFresh(cur?.updated_at ?? null, b.expectedUpdatedAt, "This knowledge check was changed after you opened it.");
    await cl.query("update knowledge_checks set title = coalesce($2, title), items = coalesce($3, items), updated_at = now() where id = $1", [k.id, b.title ?? null, b.items ? JSON.stringify(b.items) : null]);
  });
  res.json(await detail(k.id));
});

/** Replace one question (by position), or add one, with an approved question not yet on the paper. */
knowledgeRouter.post("/knowledge/:id/draw", requireCap("team.edit"), async (req, res) => {
  const k = await draftOf(req);
  const b = parse(z.object({ replace: z.number().int().min(0).nullable().optional() }), req.body);
  const onPaper = new Set(k.items.map((i) => i.questionId));
  const used = await recentlyUsed(k.employee_id);
  const e = await loadEmployee(k.employee_id);
  const { track } = await trackOf(e.id, k.role_slug, e.job_title);
  const both = [...(await academyPool<PoolRow>(track, POOL_COLUMNS)), ...(await poolFor(k.role_slug))];
  const pool = shuffled(both.filter((p) => !onPaper.has(p.id)), `${k.id}:${Date.now()}`);
  const target = b.replace != null ? k.items[b.replace] : null;
  if (b.replace != null && !target) throw new HttpError(400, "That question isn't on the paper.");
  // prefer the same competency when replacing, and questions the employee hasn't seen recently
  const ranked = [...pool].sort((x, y) => Number(used.has(x.id)) - Number(used.has(y.id)) || Number(target ? x.competency !== target.competency : 0) - Number(target ? y.competency !== target.competency : 0));
  const next = ranked[0];
  if (!next) throw new HttpError(400, "Every approved question for this role is already on the paper.");
  const items = [...k.items];
  const seed = `${k.id}:${Date.now()}`;
  if (b.replace != null) items[b.replace] = toItem(next, seed);
  else items.push(toItem(next, seed));
  await q("update knowledge_checks set items = $2, updated_at = now() where id = $1", [k.id, JSON.stringify(items)]);
  res.json(await detail(k.id));
});

knowledgeRouter.delete("/knowledge/:id", requireCap("team.edit"), async (req, res) => {
  const k = await draftOf(req);
  await q("delete from knowledge_checks where id = $1", [k.id]);
  await audit(req, "knowledge.deleted", "employee", k.employee_id, { check: k.id });
  res.json({ ok: true });
});

knowledgeRouter.post("/knowledge/:id/issue", requireCap("team.edit"), async (req, res) => {
  const k = await draftOf(req);
  if (!k.items.length) throw new HttpError(400, "Add at least one question first.");
  const e = await loadEmployee(k.employee_id);
  if (e.status === "left") throw new HttpError(400, `${e.first_name} ${e.last_name} has left: delete this draft instead.`);
  await q("update knowledge_checks set status = 'issued', issued_at = now(), issued_by = $2, updated_at = now() where id = $1", [k.id, req.user!.id]);
  await audit(req, "knowledge.issued", "employee", k.employee_id, { check: k.id });
  res.json(await detail(k.id));
});

// ---------------------------------------------------------------- paper, memo, result

const LETTERS = "ABCDEFGH";
function paperBlocks(k: Row, e: Emp, memo: boolean): DocBlock[] {
  const blocks: DocBlock[] = [
    {
      type: "fields",
      title: memo ? "Marking memo — keep away from the employee" : "Employee",
      rows: [
        { label: "Employee", value: `${e.first_name} ${e.last_name}` },
        { label: "Employee number", value: e.employee_no ?? "" },
        { label: "Position", value: e.job_title ?? "" },
        { label: "Date", value: memo ? "" : "______________________" },
        { label: "Total marks", value: String(k.items.reduce((s, i) => s + i.marks, 0)) },
      ],
    },
  ];
  if (!memo)
    blocks.push({
      type: "note",
      text: "Answer every question on this paper. For multiple choice, circle the letter of the one correct answer; for \"circle all that apply\", circle every correct letter; to put items in order, write 1, 2, 3… next to the letters. Write written answers in the space given. You may not use your phone or notes.",
    });
  k.items.forEach((it, n) => {
    const head = `${n + 1}. ${it.prompt}`;
    blocks.push({ type: "paragraph", text: head, bold: true });
    blocks.push({ type: "paragraph", text: `${it.topic} · ${it.marks} mark${it.marks === 1 ? "" : "s"}${it.type === "multi" ? " · circle all that apply" : it.type === "rank" ? " · number in order" : ""}`, small: true, italic: true });
    if (memo) {
      // a ranking is printed shuffled: the memo gives the order in the paper's letters
      const paperOrder = it.type === "rank" ? shuffled(it.options, `${k.id}:${it.questionId}`) : null;
      const answer = paperOrder ? it.options.map((o, i) => `${i + 1}. ${LETTERS[paperOrder.indexOf(o)]} (${o.text})`).join("  ") : memoAnswer(it);
      blocks.push({ type: "paragraph", text: `Answer: ${answer}` });
      if (it.lookFors.length) blocks.push({ type: "list", items: it.lookFors });
      if (it.sourceRef) blocks.push({ type: "paragraph", text: `Source: ${it.sourceRef}`, small: true });
    } else if (it.options.length) {
      const opts = it.type === "rank" ? shuffled(it.options, `${k.id}:${it.questionId}`) : it.options;
      blocks.push({ type: "list", items: opts.map((o, i) => `${LETTERS[i]}.   ${it.type === "rank" ? "____   " : ""}${o.text}`) });
    } else {
      const lines = it.type === "long" ? 8 : 4;
      for (let i = 0; i < lines; i++) blocks.push({ type: "paragraph", text: "_".repeat(92), small: true });
    }
  });
  if (!memo) blocks.push({ type: "spacer" }, { type: "signatureLine", label: "Employee signature" });
  return blocks;
}

async function model(k: Row, e: Emp, what: "paper" | "memo" | "result", results?: KnowledgeResult[]): Promise<DocModel> {
  const letterhead = await loadLetterhead();
  const ref = `Ref ${e.employee_no ?? `E${e.id}`}/KC-${k.id}`;
  const base = {
    letterhead,
    reference: ref,
    date: longDate(saToday(k.marked_at ?? k.issued_at ?? k.created_at)),
    footer: { label: what === "memo" ? "Knowledge check — marking memo" : "Knowledge check", initials: { employee: initialsOf(e.first_name, e.last_name) } },
    watermark: k.status === "draft" ? "Draft" : k.status === "void" ? "Void" : null,
  };
  if (what !== "result") return { ...base, title: k.title, subtitle: what === "memo" ? "Marking memo" : undefined, blocks: paperBlocks(k, e, what === "memo") };
  const r = results ?? k.results ?? [];
  const score = r.reduce((s, x, i) => s + Math.min(k.items[i]!.marks, x.awarded ?? 0), 0);
  const max = k.items.reduce((s, i) => s + i.marks, 0);
  const comp = breakdown(k.items, r, "competency");
  return {
    ...base,
    title: `${k.title} — result`,
    blocks: [
      {
        type: "fields",
        title: "Result",
        rows: [
          { label: "Employee", value: `${e.first_name} ${e.last_name}` },
          { label: "Position", value: e.job_title ?? "" },
          { label: "Score", value: `${score} of ${max} (${max ? Math.round((score / max) * 100) : 0}%)` },
          ...(k.next_due ? [{ label: "Next knowledge check", value: longDate(k.next_due) }] : []),
        ],
      },
      { type: "heading", text: "By competency", level: 2 },
      { type: "table", columns: ["Competency", "Marks", "%"], widths: [4, 1.2, 1], rows: comp.map((c) => [c.group, `${c.awarded} / ${c.max}`, `${c.pct}%`]) },
      ...(comp.some((c) => c.pct < GAP_BELOW)
        ? ([{ type: "note", text: `Refresher training suggested: ${comp.filter((c) => c.pct < GAP_BELOW).map((c) => c.group).join(", ")}.` }] as DocBlock[])
        : []),
      { type: "heading", text: "Per question", level: 2 },
      {
        type: "table",
        columns: ["#", "Question", "Marks", "Note"],
        widths: [0.4, 4.5, 1, 2.2],
        rows: k.items.map((it, i) => [String(i + 1), it.prompt, `${r[i]?.awarded ?? 0} / ${it.marks}`, r[i]?.note ?? ""]),
      },
    ],
  };
}

knowledgeRouter.get("/knowledge/:id/:what.pdf", requireCap("team"), async (req, res) => {
  const what = String(req.params.what);
  if (what !== "paper" && what !== "memo" && what !== "result") throw new HttpError(404, "Not found");
  // the answers are for whoever marks
  if (what === "memo" && !can(req.user, "team.edit")) throw new HttpError(403, "Only HR can open the marking memo.");
  const k = await loadCheck(idParam(req));
  if (what === "result" && k.status !== "marked") throw new HttpError(400, "The result is ready once the check is marked.");
  const e = await loadEmployee(k.employee_id);
  const pdf = await renderPdf(await model(k, e, what));
  const name = `${what === "memo" ? "Marking memo" : what === "result" ? "Knowledge check result" : "Knowledge check"} - ${e.first_name} ${e.last_name} - KC-${k.id}.pdf`;
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `${req.query.download ? "attachment" : "inline"}; filename="${name.replace(/[^\w .-]/g, "")}"`);
  res.setHeader("Cache-Control", "no-store");
  res.end(pdf);
});

/** Record the marks per question: the check is then final, the result is filed on the personnel file. */
knowledgeRouter.post("/knowledge/:id/results", requireCap("team.edit"), async (req, res) => {
  const b = parse(
    z.object({
      results: z.array(z.object({ awarded: z.number().min(0).max(50), note: z.string().trim().max(1000).optional().default("") })),
      nextDue: dateField.nullable().optional(),
    }),
    req.body,
  );
  const k = await loadCheck(idParam(req));
  if (k.status !== "issued") throw new HttpError(409, k.status === "draft" ? "Issue the paper before recording the marks." : "This knowledge check has already been marked.");
  if (b.results.length !== k.items.length) throw new HttpError(400, "Give marks for every question.");
  b.results.forEach((r, i) => {
    if (r.awarded > k.items[i]!.marks) throw new HttpError(400, `Question ${i + 1} is out of ${k.items[i]!.marks}.`);
  });
  const e = await loadEmployee(k.employee_id);
  const score = b.results.reduce((s, r) => s + r.awarded, 0);
  const max = k.items.reduce((s, i) => s + i.marks, 0);
  const asked = b.nextDue === "" ? null : b.nextDue;
  if (asked && asked <= saToday()) throw new HttpError(400, "Choose a date after today for the next knowledge check.");
  const nextDue = asked === undefined ? addMonths(todayIso(), KNOWLEDGE_CYCLE_MONTHS) : asked;
  const marked = { ...k, status: "marked", marked_at: new Date(), next_due: nextDue, results: b.results };
  const pdf = await renderPdf(await model(marked, e, "result", b.results));
  const docId = await saveDocument({ ownerType: "employee", ownerId: e.id, category: "knowledge", filename: `Knowledge check result - ${e.first_name} ${e.last_name} - KC-${k.id}.pdf`, mime: "application/pdf", data: pdf, userId: req.user!.id });
  const done = await q(
    `update knowledge_checks set status = 'marked', results = $2, score = $3, max_score = $4, next_due = $5, document_id = $6, marked_at = now(), marked_by = $7, updated_at = now()
      where id = $1 and status = 'issued'`,
    [k.id, JSON.stringify(b.results), score, max, nextDue, docId, req.user!.id],
  );
  if (!done.rowCount) {
    await q("delete from documents where id = $1", [docId]);
    throw new HttpError(409, "Someone else marked or voided this check a moment ago. Reload the page.");
  }
  await audit(req, "knowledge.marked", "employee", e.id, { check: k.id, score, max });
  void sendCompetence(e.id);
  res.json(await detail(k.id));
});

knowledgeRouter.post("/knowledge/:id/void", requireCap("team.edit"), async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(5, "Say why it is void").max(500) }), req.body);
  const k = await loadCheck(idParam(req));
  if (k.status === "void") throw new HttpError(409, "Already void.");
  if (k.status === "marked" && !mayVoidFinal(req)) throw new HttpError(403, "Only a Director or the Senior Manager can void a marked knowledge check.");
  await tx(async (cl) => {
    await cl.query("update knowledge_checks set status = 'void', void_reason = $2, voided_at = now(), voided_by = $3, updated_at = now() where id = $1", [k.id, reason, req.user!.id]);
    // the result filed on the personnel file stays (it is the record) but no longer reads as a valid result
    if (k.document_id) await cl.query("update documents set filename = regexp_replace(filename, '(\\.pdf)?$', ' (VOID).pdf') where id = $1 and filename not like '%(VOID).pdf'", [k.document_id]);
  });
  await audit(req, "knowledge.voided", "employee", k.employee_id, { check: k.id, reason });
  if (k.status === "marked") void sendCompetence(k.employee_id);
  res.json(await detail(k.id));
});
