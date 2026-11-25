// Search (owner, 18 Oct 2026): the published lessons this learner may read, searched by what they teach. The index is
// built per track from the published versions and rebuilt whenever the owner publishes or retires a lesson.
import { Router } from "express";
import { moduleById } from "../../../../shared/academy-curriculum.js";
import { lessonSections, searchDocs, type SearchDoc } from "../../../../shared/academy-search.js";
import { blocksForTrack, type Block } from "../../../../shared/lesson-format.js";
import { requireLearner } from "../auth.js";
import { one, q } from "../db.js";
import { requireUndertaking } from "./confidentiality.js";

export const searchRouter = Router();

const cache = new Map<string, { key: string; docs: SearchDoc[] }>();

async function docsFor(track: string): Promise<SearchDoc[]> {
  const v = await one<{ key: string }>("select count(*) || ':' || coalesce(max(published_at)::text, '') || ':' || coalesce(max(retired_at)::text, '') as key from lesson_versions");
  const hit = cache.get(track);
  if (hit && hit.key === v!.key) return hit.docs;
  const { rows } = await q<{ lesson_id: string; title: string; module: string | null; summary: string; blocks: Block[] }>(
    `select lesson_id, title, module, summary, body->'blocks' as blocks from lesson_versions
      where state = 'published' and (tracks @> array['all'] or tracks @> array[$1::text])`,
    [track],
  );
  const docs = rows.map((r) => {
    const mod = r.module ? moduleById(r.module) : null;
    return { lessonId: r.lesson_id, title: r.title, course: mod ? `${mod.code} ${mod.title}` : "", sections: lessonSections(r.summary ?? "", blocksForTrack(r.blocks ?? [], track)) };
  });
  cache.set(track, { key: v!.key, docs });
  return docs;
}

searchRouter.get("/search", requireLearner, requireUndertaking, async (req, res) => {
  const text = typeof req.query.q === "string" ? req.query.q.slice(0, 100) : "";
  res.json({ hits: text.trim() ? searchDocs(await docsFor(req.learner!.track), text) : [] });
});
