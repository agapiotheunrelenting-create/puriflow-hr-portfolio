// Reading lessons and taking their questions. A learner sees only published lessons for their own track (drivers
// never receive administration lessons), and only once that part of their path is open. Questions are marked here,
// never on the phone, and the right answers are revealed only after a pass.
import crypto from "node:crypto";
import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { MILESTONE_THEMES } from "../../../../shared/academy.js";
import { moduleById } from "../../../../shared/academy-curriculum.js";
import { saToday } from "../../../../shared/sa-time.js";
import { blocksForTrack, markQuiz, quizForLearner, type Block, type Media, type QuizItem, type Source } from "../../../../shared/lesson-format.js";
import { HttpError, parse } from "../../../../server/src/http.js";
import { requireLearner } from "../auth.js";
import { audit } from "../audit.js";
import { one, q, tx } from "../db.js";
import { trackMap, type SectionView } from "../progress.js";
import { requireUndertaking } from "./confidentiality.js";
import { award, lessonXpKey, XP } from "../xp.js";
import { pointsOf, provingView } from "../proving.js";

export const learnRouter = Router();

type Version = {
  id: number;
  lesson_id: string;
  version: number;
  module: string | null;
  title: string;
  summary: string;
  minutes: number;
  milestone: number;
  section: string;
  objectives: string[];
  sources: Source[];
  body: { blocks: Block[]; quiz: QuizItem[]; cover?: Media; read?: string[] };
};

/** The published version this learner may read, or a 404 (another track's lesson looks the same as a missing one). */
async function published(lessonId: string, track: string) {
  const v = await one<Version>(
    `select id, lesson_id, version, module, title, summary, minutes, milestone, section, objectives, sources, body
       from lesson_versions
      where lesson_id = $1 and state = 'published' and (tracks @> array['all'] or tracks @> array[$2::text])`,
    [lessonId, track],
  );
  if (!v) throw new HttpError(404, "This lesson isn't available.");
  return v;
}

export const sectionKey = (milestone: number, section: string) => (milestone === 0 ? "foundations" : `m${milestone}-${section}`);

/** Where the lesson sits on the learner's path, refusing a part that isn't open yet. */
async function place(learnerId: number, track: string, v: Version) {
  const map = await trackMap(learnerId, track);
  const sec: SectionView | undefined = v.milestone === 0 ? map.foundations : map.milestones[v.milestone - 1]?.sections.find((s) => s.key === v.section);
  if (!sec) throw new HttpError(404, "This lesson isn't available.");
  if (sec.state === "locked") throw new HttpError(403, v.milestone > 1 ? `This opens once milestone ${v.milestone - 1} is done.` : "This opens once the earlier parts are done.");
  const flat = sec.lessons;
  const i = flat.findIndex((l) => l.id === v.lesson_id);
  const mod = sec.modules.find((m) => m.id === v.module);
  return {
    section: sec,
    where: v.milestone === 0 ? "Foundations" : `Milestone ${v.milestone} · ${sec.label}`,
    milestoneTheme: v.milestone ? MILESTONE_THEMES[v.milestone - 1] : null,
    n: mod ? mod.lessons.findIndex((l) => l.id === v.lesson_id) + 1 : i + 1,
    of: mod ? mod.lessons.length : flat.length,
    prev: i > 0 ? { id: flat[i - 1]!.id, title: flat[i - 1]!.title } : null,
    next: i >= 0 && i < flat.length - 1 ? { id: flat[i + 1]!.id, title: flat[i + 1]!.title } : null,
  };
}

learnRouter.get("/learn/lesson/:id", requireLearner, requireUndertaking, async (req, res) => {
  const l = req.learner!;
  const v = await published(String(req.params.id), l.track);
  const p = await place(l.id, l.track, v);
  const mod = v.module ? moduleById(v.module) : null;
  const progress = await one<{ state: string; score: number | null; attempts: number; completed_at: string | null }>(
    "select state, score, attempts, completed_at from lesson_progress where learner_id = $1 and lesson_id = $2",
    [l.id, v.lesson_id],
  );
  const proving = pointsOf(v.body) ? await provingView(l.id, v.lesson_id) : null;
  res.json({
    lesson: {
      id: v.lesson_id,
      version: v.version,
      title: v.title,
      summary: v.summary,
      minutes: v.minutes,
      objectives: v.objectives,
      sources: v.sources,
      cover: v.body.cover ?? null,
      read: v.body.read ?? [],
      // a part written for other tracks never reaches this learner
      blocks: blocksForTrack(v.body.blocks, l.track),
      quiz: quizForLearner(v.body.quiz),
      module: mod ? { id: mod.id, code: mod.code, title: mod.title } : null,
      sectionKey: sectionKey(v.milestone, v.section),
      where: p.where,
      milestoneTheme: p.milestoneTheme,
      n: p.n,
      of: p.of,
      prev: p.prev,
      next: p.next,
      proving,
    },
    progress: progress ?? null,
  });
});

const idem = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

learnRouter.post("/learn/lesson/:id/open", requireLearner, requireUndertaking, async (req, res) => {
  const l = req.learner!;
  const v = await published(String(req.params.id), l.track);
  await place(l.id, l.track, v);
  await q(
    `insert into lesson_progress (learner_id, lesson_id, version, state) values ($1, $2, $3, 'started')
     on conflict (learner_id, lesson_id) do nothing`,
    [l.id, v.lesson_id, v.version],
  );
  // one "opened" event per lesson version per day is plenty for the manager's view
  const day = saToday();
  await q("insert into progress_events (learner_id, lesson_version_id, kind, idem_key) values ($1, $2, 'opened', $3) on conflict (idem_key) do nothing", [
    l.id,
    v.id,
    `opened:${l.id}:${v.id}:${day}`,
  ]);
  res.json({ ok: true });
});

/** Mark the lesson passed; returns the Water XP newly earned (only the first pass earns it). */
const complete = (learnerId: number, v: Version, score: number | null) => tx((c) => completeIn(c, learnerId, v, score, XP.lesson));

/** The same, inside a transaction: also used when a manager signs off a Proving Ground task. */
export async function completeIn(c: PoolClient, learnerId: number, v: Pick<Version, "id" | "lesson_id" | "version">, score: number | null, xp: number) {
  const before = (await c.query("select state from lesson_progress where learner_id = $1 and lesson_id = $2 for update", [learnerId, v.lesson_id])).rows[0];
  await c.query(
    `insert into lesson_progress (learner_id, lesson_id, version, state, score, completed_at, attempts) values ($1, $2, $3, 'completed', $4, now(), 1)
     on conflict (learner_id, lesson_id) do update
       set state = 'completed', version = excluded.version,
           score = greatest(lesson_progress.score, excluded.score),
           completed_at = coalesce(lesson_progress.completed_at, now())`,
    [learnerId, v.lesson_id, v.version, score],
  );
  if (before?.state !== "completed")
    await c.query("insert into progress_events (learner_id, lesson_version_id, kind, payload, idem_key) values ($1, $2, 'completed', $3, $4) on conflict (idem_key) do nothing", [
      learnerId,
      v.id,
      JSON.stringify({ score }),
      `completed:${learnerId}:${v.lesson_id}`,
    ]);
  return award(c, learnerId, "lesson", v.lesson_id, xp, lessonXpKey(learnerId, v.lesson_id));
}

learnRouter.post("/learn/lesson/:id/quiz", requireLearner, requireUndertaking, async (req, res) => {
  const b = parse(z.object({ version: z.number().int(), answers: z.array(z.array(z.number().int().min(0).max(20)).max(20)).max(50), idem }), req.body);
  const l = req.learner!;
  const v = await published(String(req.params.id), l.track);
  await place(l.id, l.track, v);
  if (b.version !== v.version) throw new HttpError(409, "This lesson has just been updated. Please reload it.");
  if (!v.body.quiz.length) throw new HttpError(400, "This lesson has no questions.");
  if (b.answers.length !== v.body.quiz.length) throw new HttpError(400, "Please answer every question.");
  const result = markQuiz(v.body.quiz, b.answers);
  const fresh = await q(
    "insert into progress_events (learner_id, lesson_version_id, kind, payload, idem_key) values ($1, $2, 'answered', $3, $4) on conflict (idem_key) do nothing",
    [l.id, v.id, JSON.stringify({ score: result.score, passed: result.passed, answers: b.answers }), `quiz:${l.id}:${b.idem}`],
  );
  let xp = 0;
  if (fresh.rowCount) {
    await q(
      `insert into lesson_progress (learner_id, lesson_id, version, state, attempts) values ($1, $2, $3, 'started', 1)
       on conflict (learner_id, lesson_id) do update set attempts = lesson_progress.attempts + 1`,
      [l.id, v.lesson_id, v.version],
    );
    if (result.passed) {
      xp = await complete(l.id, v, result.score);
      await audit(req, "learner", l.username, "lesson_passed", l.academy_number, { lesson: v.lesson_id, version: v.version, score: result.score });
    }
  }
  res.json({ ...result, xp });
});

learnRouter.post("/learn/lesson/:id/complete", requireLearner, requireUndertaking, async (req, res) => {
  const b = parse(z.object({ version: z.number().int() }), req.body);
  const l = req.learner!;
  const v = await published(String(req.params.id), l.track);
  await place(l.id, l.track, v);
  if (b.version !== v.version) throw new HttpError(409, "This lesson has just been updated. Please reload it.");
  if (v.body.quiz.length) throw new HttpError(400, "Answer the questions at the end to complete this lesson.");
  if (pointsOf(v.body)) throw new HttpError(400, "A manager signs this task off in HR.");
  res.json({ ok: true, xp: await complete(l.id, v, null) });
});

// ---- Proving Ground: ask a manager to sign the task off (or take the request back) ----------------------------------

learnRouter.post("/learn/lesson/:id/proving", requireLearner, requireUndertaking, async (req, res) => {
  const b = parse(z.object({ version: z.number().int(), action: z.enum(["request", "withdraw"]) }), req.body);
  const l = req.learner!;
  const v = await published(String(req.params.id), l.track);
  if (!pointsOf(v.body)) throw new HttpError(400, "This lesson isn't a Proving Ground task.");
  await place(l.id, l.track, v);
  if (b.action === "withdraw") {
    const r = await q("update proving_signoffs set state = 'withdrawn', decided_at = now() where learner_id = $1 and lesson_id = $2 and state = 'requested'", [l.id, v.lesson_id]);
    if (r.rowCount) await audit(req, "learner", l.username, "proving_withdrawn", l.academy_number, { lesson: v.lesson_id });
    return res.json({ proving: await provingView(l.id, v.lesson_id) });
  }
  if (b.version !== v.version) throw new HttpError(409, "This task has just been updated. Please reload it.");
  if ((await provingView(l.id, v.lesson_id)).state === "signed_off") throw new HttpError(409, "This task is already signed off.");
  const r = await q("insert into proving_signoffs (learner_id, lesson_id, version) values ($1, $2, $3) on conflict do nothing", [l.id, v.lesson_id, v.version]);
  if (r.rowCount) await audit(req, "learner", l.username, "proving_requested", l.academy_number, { lesson: v.lesson_id, version: v.version });
  res.json({ proving: await provingView(l.id, v.lesson_id) });
});

/** A short random id for a quiz attempt (the phone sends its own; this is for tests and tools). */
export const newIdem = () => crypto.randomBytes(12).toString("hex");
