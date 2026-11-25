// Loads the lesson files into lesson_versions as drafts. A draft that changes is updated in place; a lesson whose
// approved or published version changes gets a new draft version (the published one stays live until the owner
// approves the new one). Nothing is ever published from here: only the owner's approval publishes.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { claimProblems, mediaOf, observePoints, parseLesson, priceProblems, type Block, type LessonDoc } from "../../../shared/lesson-format.js";
import { lessonTracks, moduleById, unknownTracks } from "../../../shared/academy-curriculum.js";
import { repoPath } from "../../../server/src/paths.js";
import { one, q } from "./db.js";

export const LESSONS_DIR = repoPath("content/academy/lessons");

export type LoadedLesson = { file: string; doc: LessonDoc };

/** Read and check every lesson file. Problems are returned, not thrown, so one bad file can't take the Academy down. */
export function loadLessons(dir = LESSONS_DIR): { lessons: LoadedLesson[]; problems: string[] } {
  const lessons: LoadedLesson[] = [];
  const problems: string[] = [];
  if (!fs.existsSync(dir)) return { lessons, problems };
  const files: string[] = [];
  for (const sub of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!sub.isDirectory()) continue;
    for (const f of fs.readdirSync(path.join(dir, sub.name))) if (f.endsWith(".md")) files.push(path.join(sub.name, f));
  }
  const seen = new Map<string, string>();
  for (const rel of files.sort()) {
    try {
      const doc = parseLesson(rel, fs.readFileSync(path.join(dir, rel), "utf8"));
      const mod = moduleById(doc.module);
      if (!mod) throw new Error(`${rel}: unknown module "${doc.module}"`);
      if (path.dirname(rel) !== doc.module) throw new Error(`${rel}: belongs in the folder ${doc.module}/`);
      if (seen.has(doc.id)) throw new Error(`${rel}: id "${doc.id}" is already used by ${seen.get(doc.id)}`);
      const unknown = unknownTracks(doc.tracks);
      if (unknown.length) throw new Error(`${rel}: unknown track(s) ${unknown.join(", ")}`);
      if (doc.tracks && !lessonTracks(mod, doc.tracks).length) throw new Error(`${rel}: tracks are outside the module's audience`);
      // a Proving Ground task is signed off by a manager in HR: one ```observe block, no questions; nothing else has one
      const count = (bs: Block[]): number => bs.reduce((n, b) => n + (b.t === "observe" ? 1 : b.t === "callout" || b.t === "deeper" ? count(b.blocks) : 0), 0);
      const observes = count(doc.blocks);
      if (mod.section === "proving-ground" && (observes !== 1 || doc.quiz.length))
        throw new Error(`${rel}: a Proving Ground task has one \`\`\`observe block and no questions`);
      if (observes && (mod.section !== "proving-ground" || !observePoints(doc.blocks)))
        throw new Error(`${rel}: \`\`\`observe belongs only in a Proving Ground task, outside any panel`);
      // a part for some tracks names real tracks that take this lesson
      const parts = (bs: Block[]): string[][] => bs.flatMap((b) => (b.t === "for" ? [b.tracks] : b.t === "callout" || b.t === "deeper" ? parts(b.blocks) : []));
      const audience = lessonTracks(mod, doc.tracks);
      for (const p of parts(doc.blocks)) {
        const bad = unknownTracks(p);
        if (bad.length) throw new Error(`${rel}: :::for names unknown track(s) ${bad.join(", ")}`);
        if (!audience.includes("all") && !p.map((t) => t.replace(/^-/, "")).some((t) => audience.includes(t))) throw new Error(`${rel}: :::for ${p.join(", ")} is outside the lesson's audience`);
      }
      const claims = claimProblems(doc);
      if (claims.length) throw new Error(`${rel}: health claims are not allowed (N-14): ${claims.join("; ")}`);
      const missing = mediaOf(doc).filter((src) => !fs.existsSync(repoPath("academy/web/public" + src)));
      if (missing.length) throw new Error(`${rel}: photo(s) not found in academy/web/public: ${missing.join(", ")}`);
      const prices = priceProblems(doc);
      if (prices.length) throw new Error(`${rel}: prices are not allowed in lessons (they're set per branch): ${prices.join("; ")}`);
      seen.set(doc.id, rel);
      lessons.push({ file: rel, doc });
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  return { lessons, problems };
}

/** The stored shape of a lesson, and the hash that tells whether it changed. */
export function lessonRow(doc: LessonDoc) {
  const mod = moduleById(doc.module)!;
  const row = {
    lesson_id: doc.id,
    module: doc.module,
    tracks: lessonTracks(mod, doc.tracks),
    milestone: mod.milestone,
    section: mod.section,
    sort: mod.sort * 100 + doc.order,
    title: doc.title,
    summary: doc.summary,
    minutes: doc.minutes,
    objectives: doc.objectives,
    sources: doc.sources,
    // a cover and read-more links are stored only when there are some, so other lessons keep the same hash
    body: { blocks: doc.blocks, quiz: doc.quiz, ...(doc.cover ? { cover: doc.cover } : {}), ...(doc.read.length ? { read: doc.read } : {}) },
  };
  const hash = crypto.createHash("sha256").update(JSON.stringify(row)).digest("hex");
  return { ...row, content_hash: hash };
}

type Latest = { id: number; version: number; state: string; content_hash: string };

export async function importLessons(dir = LESSONS_DIR) {
  const { lessons, problems } = loadLessons(dir);
  for (const p of problems) console.error(`Lesson skipped: ${p}`);
  let added = 0;
  let updated = 0;
  for (const { doc } of lessons) {
    const r = lessonRow(doc);
    const latest = await one<Latest>("select id, version, state, content_hash from lesson_versions where lesson_id = $1 order by version desc limit 1", [r.lesson_id]);
    if (latest?.content_hash === r.content_hash) continue;
    const fields = [r.content_hash, r.tracks, r.milestone, r.section, r.sort, r.title, r.minutes, JSON.stringify(r.objectives), JSON.stringify(r.sources), JSON.stringify(r.body), r.module, r.summary];
    if (latest && (latest.state === "draft" || latest.state === "in_review")) {
      await q(
        `update lesson_versions set content_hash = $2, tracks = $3, milestone = $4, section = $5, sort = $6, title = $7, minutes = $8,
                objectives = $9, sources = $10, body = $11, module = $12, summary = $13, state = 'draft', created_at = now()
          where id = $1`,
        [latest.id, ...fields],
      );
      updated++;
    } else {
      await q(
        `insert into lesson_versions (lesson_id, version, content_hash, tracks, milestone, section, sort, title, minutes, objectives, sources, body, module, summary, state)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'draft')`,
        [r.lesson_id, (latest?.version ?? 0) + 1, ...fields],
      );
      added++;
    }
  }
  if (added || updated) console.log(`Lessons: ${added} new draft version(s), ${updated} draft(s) updated, ${lessons.length} lesson file(s) in all`);
  return { added, updated, problems, total: lessons.length };
}
