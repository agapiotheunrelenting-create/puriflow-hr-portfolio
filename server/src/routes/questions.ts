// Questions to ask a candidate (the owner, 25 Oct 2026): one list per candidate, shown on their page and beside every
// interview scorecard. Filled from the test review's and the CV check's suggested questions, the AI's follow-ups while
// scoring, and the interviewer's own (pasted or typed). Ticked as asked in an interview, with a note of the answer.
// Notes only: nothing here changes an interview's score.
import { Router } from "express";
import { z } from "zod";
import { one, q, tx } from "../db.js";
import { HttpError, idParam, parse, rateLimiter } from "../http.js";
import { requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { aiEnabled } from "../ai.js";
import { expectedAnswers } from "../ai/expect.js";
import { inScorecard, sameTopic } from "../../../shared/candidatepart.js";
import type { InterviewTemplate } from "../../../shared/interview.js";

export const questionsRouter = Router();

const SOURCES = ["mine", "test", "cv", "ai"] as const;
const MAX_QUESTIONS = 60;

export type QuestionRow = {
  id: number;
  text: string;
  source: (typeof SOURCES)[number];
  position: number;
  asked_at: string | null;
  asked_in: number | null;
  answer: string | null;
  created_at: string;
  by_name: string | null;
  /** What a strong answer covers (26 Oct 2026); null until written. */
  expect: string[] | null;
  /** Which of those points the interviewer heard. */
  heard: number[];
};

/** The same question, whatever its capitals, spaces, numbering or closing mark. */
export const sameQuestion = (s: string) =>
  s
    .toLowerCase()
    .replace(/^\s*(\d+[.)]|[-*•])\s*/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** One question per line of what was pasted, without list numbers or bullets. */
export const splitQuestions = (texts: string[]) =>
  texts
    .flatMap((t) => t.split(/\r?\n/))
    .map((t) => t.replace(/^\s*(\d+[.)]|[-*•])\s*/, "").replace(/\s+/g, " ").trim())
    .filter((t) => t.length > 1);

async function listFor(candidateId: number) {
  const { rows } = await q<QuestionRow>(
    `select k.id, k.text, k.source, k.position, k.asked_at, k.asked_in, k.answer, k.created_at, u.name as by_name, k.expect, k.heard
       from candidate_questions k left join users u on u.id = k.created_by where k.candidate_id = $1 order by k.position, k.id`,
    [candidateId],
  );
  return rows;
}

/** What the test review and the CV check suggest asking, less what's on the list already. */
async function suggestionsFor(candidateId: number, have: QuestionRow[]) {
  const seen = new Set(have.map((x) => sameQuestion(x.text)));
  const fresh = (xs: unknown) =>
    (Array.isArray(xs) ? xs : [])
      .map((x) => (typeof x === "string" ? x : typeof x === "object" && x && "question" in x ? String((x as { question: unknown }).question) : ""))
      .map((x) => x.trim())
      .filter((x) => x && !seen.has(sameQuestion(x)));
  const test = await one<{ qs: unknown }>(
    `select ai_report->'followUpQuestions' as qs from attempts
      where candidate_id = $1 and ai_report ? 'followUpQuestions' order by coalesce(submitted_at, created_at) desc limit 1`,
    [candidateId],
  );
  const cv = await one<{ qs: unknown; rows: unknown }>(
    "select ai_profile->'cv'->'interviewQuestions' as qs, ai_profile->'cv'->'suitability'->'requirements' as rows from candidates where id = $1",
    [candidateId],
  );
  // the "Not on the CV" and gap rows' questions (25 Oct 2026) after the CV check's own, once each
  const rowQs = (Array.isArray(cv?.rows) ? cv.rows : []).flatMap((r: { status?: string; question?: unknown }) =>
    (r?.status === "gap" || r?.status === "not_evidenced") && typeof r.question === "string" ? [r.question] : [],
  );
  const cvQs = [...new Map([...fresh(cv?.qs), ...fresh(rowQs)].map((x) => [sameQuestion(x), x])).values()];
  return { test: fresh(test?.qs), cv: cvQs };
}

const candidateOf = async (id: number) => {
  const c = await one<{ id: number; anonymised_at: string | null }>("select id, anonymised_at from candidates where id = $1", [id]);
  if (!c) throw new HttpError(404, "Candidate not found");
  return c;
};

/** The candidate's questions already in their booked or running interview's scorecard (its "From the CV" part). */
async function inTheScorecard(candidateId: number): Promise<string[]> {
  const t = await one<{ body: InterviewTemplate }>(
    `select t.body from interviews i join interview_templates t on t.id = i.template_id
      where i.candidate_id = $1 and i.status in ('scheduled','in_progress') order by i.created_at desc limit 1`,
    [candidateId],
  );
  return inScorecard(t?.body);
}

questionsRouter.get("/candidates/:id/questions", requireCap("recruit", "interview"), async (req, res) => {
  const c = await candidateOf(idParam(req));
  const questions = await listFor(c.id);
  // not offered again what the scorecard already asks (22 Nov 2026: never "asking the same question twice")
  const card = c.anonymised_at ? [] : await inTheScorecard(c.id);
  const inCard = (t: string) => card.some((x) => sameTopic(x, t));
  const s = c.anonymised_at ? { test: [], cv: [] } : await suggestionsFor(c.id, questions);
  res.json({
    questions: questions.map((x) => ({ ...x, in_scorecard: inCard(x.text) })),
    suggestions: { test: s.test.filter((t) => !inCard(t)), cv: s.cv.filter((t) => !inCard(t)) },
  });
});

questionsRouter.post("/candidates/:id/questions", requireCap("interview"), async (req, res) => {
  const c = await candidateOf(idParam(req));
  if (c.anonymised_at) throw new HttpError(410, "This applicant's information was removed under POPIA.");
  const b = parse(
    z.object({
      texts: z.array(z.string().max(4000)).min(1).max(30),
      source: z.enum(SOURCES).default("mine"),
    }),
    req.body,
  );
  const wanted = splitQuestions(b.texts);
  if (wanted.some((t) => t.length > 600)) throw new HttpError(400, "Keep each question under 600 characters.");
  if (!wanted.length) throw new HttpError(400, "Type a question first.");
  const added = await tx(async (cl) => {
    // one at a time per candidate, so two people adding at once can't number them the same or add the same twice
    await cl.query("select id from candidates where id = $1 for update", [c.id]);
    const have = (await cl.query<{ text: string; position: number }>("select text, position from candidate_questions where candidate_id = $1", [c.id])).rows;
    const seen = new Set(have.map((x) => sameQuestion(x.text)));
    let pos = have.reduce((m, x) => Math.max(m, x.position), 0);
    const fresh = wanted.filter((t) => {
      const k = sameQuestion(t);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (have.length + fresh.length > MAX_QUESTIONS) throw new HttpError(400, `A candidate's list holds up to ${MAX_QUESTIONS} questions. Remove some first.`);
    for (const t of fresh)
      await cl.query("insert into candidate_questions (candidate_id, text, source, position, created_by) values ($1,$2,$3,$4,$5)", [c.id, t, b.source, ++pos, req.user!.id]);
    return fresh.length;
  });
  if (added) await audit(req, "candidate.questions_added", "candidate", c.id, { count: added, source: b.source });
  res.json({ added, skipped: wanted.length - added, questions: await listFor(c.id) });
});

// What a strong answer covers, for the questions on the list without it yet (the owner, 26 Oct 2026: "I may not have
// time to always type it in… the system should automatically say: this is the answer you should expect"). Asked for
// by the list when it opens or a question is added; the interviewer ticks what they hear.
const expectLimiter = rateLimiter(30, 10 * 60_000);
const writing = new Set<number>();
questionsRouter.post("/candidates/:id/questions/expect", requireCap("interview"), async (req, res) => {
  const c = await candidateOf(idParam(req));
  if (!aiEnabled() || c.anonymised_at) return void res.json({ questions: await listFor(c.id), ai: false });
  if (writing.has(c.id)) return void res.json({ questions: await listFor(c.id), busy: true });
  if (!expectLimiter(`u${req.user!.id}`)) throw new HttpError(429, "That's a lot at once. Try again in a few minutes.");
  writing.add(c.id);
  try {
    const { rows: todo } = await q<{ id: number; text: string }>(
      "select id, text from candidate_questions where candidate_id = $1 and expect is null order by position, id limit 30",
      [c.id],
    );
    if (todo.length) {
      const role = await one<{ role: string | null }>(
        "select coalesce(v.title, r.title) as role from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id where c.id = $1",
        [c.id],
      );
      const points = await expectedAnswers(role?.role ?? "the role", todo.map((t) => t.text), { userId: req.user!.id });
      // only where the words are still the ones the points were written for
      for (let i = 0; i < todo.length; i++)
        if (points[i]?.length)
          await q("update candidate_questions set expect = $2::jsonb where id = $1 and text = $3 and expect is null", [todo[i]!.id, JSON.stringify(points[i]), todo[i]!.text]);
    }
  } finally {
    writing.delete(c.id);
  }
  res.json({ questions: await listFor(c.id) });
});

const questionOf = async (id: number) => {
  const k = await one<{ id: number; candidate_id: number }>("select id, candidate_id from candidate_questions where id = $1", [id]);
  if (!k) throw new HttpError(404, "That question was removed.");
  return k;
};

questionsRouter.patch("/candidate-questions/:id", requireCap("interview"), async (req, res) => {
  const k = await questionOf(idParam(req));
  const b = parse(
    z.object({
      text: z.string().trim().min(2, "Type the question.").max(600, "Keep the question under 600 characters.").optional(),
      // asked (in this interview) or not yet
      asked: z.boolean().optional(),
      interviewId: z.number().int().positive().nullable().optional(),
      answer: z.string().max(4000, "Keep the note under 4000 characters.").optional(),
      // the points to listen for that were heard
      heard: z.array(z.number().int().min(0).max(9)).max(10).optional(),
    }),
    req.body,
  );
  if (b.interviewId) {
    const iv = await one<{ candidate_id: number }>("select candidate_id from interviews where id = $1", [b.interviewId]);
    if (!iv || iv.candidate_id !== k.candidate_id) throw new HttpError(400, "That interview isn't this candidate's.");
  }
  const sets: string[] = [];
  const params: unknown[] = [k.id];
  const set = (sql: string, v: unknown) => {
    params.push(v);
    sets.push(sql.replace("?", `$${params.length}`));
  };
  // new words: what to listen for is written again for them
  if (b.text !== undefined) {
    set("text = ?", b.text);
    sets.push("expect = case when text is distinct from $2 then null else expect end, heard = case when text is distinct from $2 then '{}' else heard end");
  }
  if (b.asked === true) {
    sets.push("asked_at = coalesce(asked_at, now())");
    if (b.interviewId !== undefined) set("asked_in = coalesce(asked_in, ?)", b.interviewId);
  }
  if (b.asked === false) sets.push("asked_at = null, asked_in = null");
  if (b.answer !== undefined) {
    set("answer = nullif(?, '')", b.answer.trim());
    // writing down the answer means it was asked
    if (b.answer.trim() && b.asked === undefined) {
      sets.push("asked_at = coalesce(asked_at, now())");
      if (b.interviewId) set("asked_in = coalesce(asked_in, ?)", b.interviewId);
    }
  }
  if (b.heard !== undefined) {
    set("heard = ?::int[]", [...new Set(b.heard)].sort((x, y) => x - y));
    // hearing a point means it was asked
    if (b.heard.length && b.asked === undefined) {
      sets.push("asked_at = coalesce(asked_at, now())");
      if (b.interviewId) set("asked_in = coalesce(asked_in, ?)", b.interviewId);
    }
  }
  if (sets.length) await q(`update candidate_questions set ${sets.join(", ")}, updated_at = now() where id = $1`, params);
  res.json({ questions: await listFor(k.candidate_id) });
});

questionsRouter.delete("/candidate-questions/:id", requireCap("interview"), async (req, res) => {
  const k = await questionOf(idParam(req));
  await q("delete from candidate_questions where id = $1", [k.id]);
  res.json({ questions: await listFor(k.candidate_id) });
});
