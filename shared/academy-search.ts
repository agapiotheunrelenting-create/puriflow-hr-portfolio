// Searching the Academy (owner, 18 Oct 2026): a learner finds a lesson by what it teaches, not only by its name. The
// lesson text is searched section by section (a hit opens the lesson at that heading); quiz questions, the choices in
// "What would you do?" and their reasons are never searched, so a search can't hand out an answer.
import type { Block } from "./lesson-format.js";

/** A lesson as search sees it: its name, its course, and its text cut at each heading. */
export type SearchDoc = { lessonId: string; title: string; course: string; sections: { anchor: string | null; heading: string; text: string }[] };
export type SearchHit = { lessonId: string; anchor: string | null; heading: string | null; snippet: string; score: number };

const STOP = new Set("a an and are at be by can do does for from how i if in into is it its me my of on or our so the their them then there they this to was we what when where which who why will with you your".split(" "));

/** Short forms and the words people use for the same thing, both ways round. */
const SAME: string[][] = [
  ["ro", "reverse osmosis"],
  ["pop", "proof of payment"],
  ["eft", "bank transfer"],
  ["uv", "ultraviolet"],
  ["pos", "till"],
  ["po", "purchase order"],
  ["tds", "total dissolved solids"],
];

const plain = (s: string) =>
  s
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
const norm = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
const stem = (w: string) => (w.length > 4 ? w.replace(/(ings?|ed|es|s)$/, "") : w);

function close(a: string, b: string) {
  // one letter wrong, missing or extra (words of five letters or more)
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 5) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** One thing the learner typed, with what else counts as it. */
type Term = { word: string; alts: string[] };

export function queryTerms(q: string): Term[] {
  const words = norm(q).trim().split(" ").filter((w) => w && !STOP.has(w));
  const terms: Term[] = [];
  const text = ` ${words.join(" ")} `;
  const used = new Set<number>();
  // a phrase someone typed in full ("proof of payment") is one term with its short form
  for (const group of SAME)
    for (const form of group)
      if (form.includes(" ")) {
        const at = text.indexOf(` ${form.split(" ").filter((w) => !STOP.has(w)).join(" ")} `);
        if (at >= 0) {
          const n = text.slice(0, at).trim().split(" ").filter(Boolean).length;
          const len = form.split(" ").filter((w) => !STOP.has(w)).length;
          for (let k = n; k < n + len; k++) used.add(k);
          terms.push({ word: form, alts: group });
        }
      }
  words.forEach((w, i) => {
    if (used.has(i)) return;
    const group = SAME.find((g) => g.includes(w));
    terms.push({ word: w, alts: group ?? [w] });
  });
  return terms;
}

/** How well a piece of text has a term: 1 the word itself (or its plural), 0.8 a longer word starting with it (four
 *  letters or more, so "pos" isn't "possible"), 0.5 a near spelling. */
function has(textNorm: string, words: string[], t: Term): number {
  let best = 0;
  for (const alt of t.alts) {
    if (alt.includes(" ")) {
      if (textNorm.includes(` ${alt} `)) return 1;
      continue;
    }
    if (textNorm.includes(` ${alt} `)) return 1;
    const s = stem(alt);
    for (const w of words) {
      if (w === alt || stem(w) === s) return 1;
      if (alt.length >= 4 && w.startsWith(alt)) best = Math.max(best, 0.8);
      else if (best < 0.5 && close(w, alt)) best = 0.5;
    }
  }
  return best;
}

/** The lesson's text, by heading, as this learner reads it (their track's parts already chosen). */
export function lessonSections(summary: string, blocks: Block[]): SearchDoc["sections"] {
  const out: SearchDoc["sections"] = [{ anchor: null, heading: "", text: plain(summary) }];
  const add = (s: string | undefined) => {
    if (s && s.trim()) out[out.length - 1]!.text += ` ${plain(s)}`;
  };
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      switch (b.t) {
        case "h":
          out.push({ anchor: b.id, heading: plain(b.text), text: "" });
          break;
        case "p":
          add(b.text);
          break;
        case "ul":
        case "ol":
          b.items.forEach(add);
          break;
        case "callout":
        case "deeper":
          add(b.title);
          walk(b.blocks);
          break;
        case "for":
          walk(b.blocks);
          break;
        case "table":
          add(b.head.join(" "));
          b.rows.forEach((r) => add(r.join(" ")));
          break;
        case "flow":
          b.steps.forEach((s) => add(`${s.title}: ${s.text}`));
          break;
        case "terms":
          b.items.forEach((x) => add(`${x.term}: ${x.def}`));
          break;
        case "email":
          [b.title, b.when, b.subject, b.body].forEach(add);
          break;
        case "figure":
          add(b.caption);
          break;
        case "observe":
          b.items.forEach(add);
          break;
        // the situation and the question, never the choices or why
        case "decide":
        case "order":
          add(b.title);
          b.situation.forEach(add);
          add(b.q);
          break;
        case "check":
          add(b.q);
          break;
      }
    }
  };
  walk(blocks);
  return out.filter((s) => s.text.trim() || s.heading);
}

/** A short piece of the section around the first word that matched, cut at whole words. */
function snippetOf(text: string, terms: Term[]): string {
  const low = text.toLowerCase();
  let at = -1;
  for (const t of terms)
    for (const alt of t.alts) {
      const re = new RegExp(`\\b${alt.slice(0, Math.max(3, alt.length - 1)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i");
      const m = re.exec(low);
      if (m && (at < 0 || m.index < at)) at = m.index;
    }
  if (at < 0) return text.length > 170 ? `${text.slice(0, 170).replace(/\s+\S*$/, "")}…` : text;
  let from = Math.max(0, at - 40);
  let to = Math.min(text.length, at + 110);
  if (from > 0) from = text.indexOf(" ", from) + 1;
  if (to < text.length) to = text.lastIndexOf(" ", to);
  return `${from > 0 ? "…" : ""}${text.slice(from, to).trim()}${to < text.length ? "…" : ""}`;
}

/** Lessons that have every term somewhere (name, course or text), best first, each at its best section. */
export function searchDocs(docs: SearchDoc[], q: string, limit = 20): SearchHit[] {
  const terms = queryTerms(q);
  if (!terms.length) return [];
  const hits: SearchHit[] = [];
  for (const d of docs) {
    const title = norm(d.title);
    const course = norm(d.course);
    const titleW = title.trim().split(" ");
    const courseW = course.trim().split(" ");
    const secs = d.sections.map((s) => {
      const h = norm(s.heading);
      const t = norm(s.text);
      return { s, h, hw: h.trim().split(" "), t, tw: t.trim().split(" ") };
    });
    let score = 0;
    let all = true;
    for (const term of terms) {
      const inTitle = has(title, titleW, term) * 6;
      const inCourse = has(course, courseW, term) * 4;
      let inText = 0;
      for (const x of secs) inText = Math.max(inText, has(x.h, x.hw, term) * 3, has(x.t, x.tw, term));
      const best = Math.max(inTitle, inCourse, inText);
      if (!best) {
        all = false;
        break;
      }
      score += best;
    }
    if (!all) continue;
    // the section that has most of what they typed, its heading counting most
    let pick = secs[0]!;
    let pickScore = -1;
    for (const x of secs) {
      let sc = 0;
      for (const term of terms) sc += Math.max(has(x.h, x.hw, term) * 3, has(x.t, x.tw, term));
      if (sc > pickScore) {
        pick = x;
        pickScore = sc;
      }
    }
    hits.push({ lessonId: d.lessonId, anchor: pickScore > 0 ? pick.s.anchor : null, heading: pickScore > 0 && pick.s.heading ? pick.s.heading : null, snippet: snippetOf(pick.s.text, terms), score: score + pickScore * 0.1 });
  }
  return hits.sort((a, b) => b.score - a.score || a.lessonId.localeCompare(b.lessonId)).slice(0, limit);
}

/** Whether a short text (a course or a reading link) has every term: for the groups the web app searches itself. */
export function textMatches(text: string, q: string): boolean {
  const terms = queryTerms(q);
  if (!terms.length) return false;
  const t = norm(text);
  const w = t.trim().split(" ");
  return terms.every((term) => has(t, w, term) > 0);
}

/** The words to mark in a result: what was typed and its other forms. */
export function markWords(q: string): string[] {
  return [...new Set(queryTerms(q).flatMap((t) => t.alts))].filter((w) => w.length >= 2);
}
