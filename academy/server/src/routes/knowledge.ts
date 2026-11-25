// Employee knowledge checks, HR's side of the signed link (spec 17 Oct 2026 §27–28): the marked questions of every
// published lesson, with the tracks that take it, and which lessons one learner has completed. HR draws its two-monthly
// papers from these; only versions the owner approved and published ever leave the Academy.
import { Router } from "express";
import { moduleById } from "../../../../shared/academy-curriculum.js";
import { normaliseAcademyNumber } from "../../../../shared/academy.js";
import type { AcademyKnowledge, AcademyKnowledgeLesson } from "../../../../shared/knowledge.js";
import type { QuizItem } from "../../../../shared/lesson-format.js";
import { HttpError } from "../../../../server/src/http.js";
import { q } from "../db.js";

export const knowledgeLink = Router();

type Row = { lesson_id: string; version: number; title: string; module: string | null; milestone: number; sort: number; tracks: string[]; quiz: QuizItem[] | null };

knowledgeLink.get("/knowledge", async (req, res) => {
  const raw = typeof req.query.number === "string" ? req.query.number : "";
  const number = raw ? normaliseAcademyNumber(raw) : null;
  if (raw && !number) throw new HttpError(400, "Bad Academy number");
  const { rows } = await q<Row>(
    `select lesson_id, version, title, module, milestone, sort, tracks, body->'quiz' as quiz
       from lesson_versions where state = 'published' order by milestone, sort, lesson_id`,
  );
  const lessons: AcademyKnowledgeLesson[] = rows
    .filter((r) => Array.isArray(r.quiz) && r.quiz.length)
    .map((r) => {
      const mod = r.module ? moduleById(r.module) : null;
      return {
        lessonId: r.lesson_id,
        version: r.version,
        title: r.title,
        // sort is the module's place times 100 plus the lesson's order in it
        label: mod ? `${mod.code}·${r.sort % 100}` : r.lesson_id,
        moduleCode: mod?.code ?? null,
        moduleTitle: mod?.title ?? null,
        milestone: r.milestone,
        tracks: r.tracks,
        questions: r.quiz!.map((x) => ({ prompt: x.q, critical: !!x.critical, ref: x.ref ?? null, options: x.options.map((o) => ({ text: o.text, correct: o.correct, why: o.why })) })),
      };
    });
  const completed = number
    ? (
        await q<{ lesson_id: string }>(
          "select p.lesson_id from lesson_progress p join learners l on l.id = p.learner_id where l.academy_number = $1 and p.state = 'completed'",
          [number],
        )
      ).rows.map((r) => r.lesson_id)
    : [];
  const body: AcademyKnowledge = { lessons, completed };
  res.json(body);
});
