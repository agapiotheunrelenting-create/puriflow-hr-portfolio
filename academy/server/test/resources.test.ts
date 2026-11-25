import assert from "node:assert/strict";
import { test } from "node:test";
import { KIND_LABELS, RESOURCE_CATEGORIES, RESOURCES } from "../../../shared/academy-resources.js";
import { claimProblems, priceProblems, type LessonDoc } from "../../../shared/lesson-format.js";

test("Resources: secure links, each once, in known topics, every topic used; nothing we write claims health or quotes a price", () => {
  const topics = new Set(RESOURCE_CATEGORIES.map((c) => c.id));
  const seen = new Set<string>();
  for (const r of RESOURCES) {
    const u = new URL(r.url);
    assert.equal(u.protocol, "https:", r.url);
    assert.ok(!seen.has(r.url), `listed twice: ${r.url}`);
    seen.add(r.url);
    assert.ok(r.title.trim() && r.source.trim(), r.url);
    assert.ok(r.categories.length && r.categories.every((c) => topics.has(c)), r.url);
    assert.ok(r.kind in KIND_LABELS, r.url);
  }
  for (const c of topics) assert.ok(RESOURCES.some((r) => r.categories.includes(c)), `no links in ${c}`);
  const doc = {
    title: "Resources",
    summary: "",
    objectives: [],
    blocks: RESOURCES.flatMap((r) => [{ t: "p", text: r.title }, ...(r.note ? [{ t: "p", text: r.note }] : [])]),
    quiz: [],
  } as unknown as LessonDoc;
  assert.deepEqual([...claimProblems(doc), ...priceProblems(doc)], []);
});
