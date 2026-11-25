// Puriflow HR's written guides (the owner's spec of 17 Oct 2026, §9–10): one for each tutorial, about real screens and
// real buttons only. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { boldNames, GUIDES, guideById } from "../../shared/hr-guides.js";
import { TUTORIALS } from "../../shared/elara-tutorials.js";
import { GUIDES as HOW_TO } from "../src/elara/guides.js";

const WEB = new URL("../../web/src/", import.meta.url).pathname;
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : /\.(tsx?|css)$/.test(f) ? [readFileSync(p, "utf8")] : [];
  });
}
// the app's own words: its source, plus the shared lists it shows (stages, document kinds)
const SHOWN = ["../../shared/stages.ts", "../../shared/team.ts", "../../shared/hrforms.ts", "../src/documents.ts"];
const APP_TEXT = [...sources(WEB), ...SHOWN.map((f) => readFileSync(new URL(f, import.meta.url), "utf8"))].join("\n");
const ROUTES = [...readFileSync(new URL("../../web/src/App.tsx", import.meta.url), "utf8").matchAll(/path="([^"]+)"/g)].map((m) => m[1]!);

test("every tutorial has a written guide with the same id, and every guide belongs to a tutorial", () => {
  for (const t of TUTORIALS) assert.ok(guideById(t.id), `no guide for the tutorial "${t.id}"`);
  for (const g of GUIDES) assert.ok(TUTORIALS.some((t) => t.id === g.id), `the guide "${g.id}" has no tutorial`);
  assert.equal(new Set(GUIDES.map((g) => g.id)).size, GUIDES.length);
});

test("each guide opens a real screen, and says more than the spoken tutorial", () => {
  for (const g of GUIDES) {
    assert.ok(ROUTES.includes(g.route), `${g.id}: ${g.route} isn't a screen`);
    assert.ok(g.sections.length && g.sections.every((s) => s.blocks.length), `${g.id}: an empty section`);
    const t = TUTORIALS.find((x) => x.id === g.id)!;
    const spoken = t.steps.map((s) => s.say).join(" ").split(/\s+/).length;
    const written = JSON.stringify(g.sections).split(/\s+/).length;
    assert.ok(written > spoken, `${g.id}: the written guide (${written} words) should say more than the tutorial (${spoken})`);
  }
});

test("every button, tab or field named in bold is a real label in the app", () => {
  const missing: string[] = [];
  for (const g of GUIDES) for (const name of boldNames(g)) if (!APP_TEXT.includes(name)) missing.push(`${g.id}: ${name}`);
  assert.deepEqual(missing, []);
});

test("Elara's how-to steps name real buttons, and each points to a written guide that exists", () => {
  const missing: string[] = [];
  for (const h of HOW_TO) {
    for (const t of [...h.steps, ...(h.tips ?? [])]) for (const m of t.matchAll(/\*\*([^*]+)\*\*/g)) if (!APP_TEXT.includes(m[1]!)) missing.push(`${h.id}: ${m[1]}`);
    if (h.guide) assert.ok(guideById(h.guide), `${h.id}: no written guide "${h.guide}"`);
  }
  assert.deepEqual(missing, []);
});
