// Puriflow Academy lessons: the file format, its parser and its checks (shared by the Academy server, its tests and
// its web app). A lesson is a Markdown file with a small header; see content/academy/lessons/README.md.
//
// Body syntax (one idea per line, nothing clever):
//   ## Heading / ### Sub-heading      paragraphs, "- " bullets, "1. " numbered steps, "| a | b |" tables
//   > [!rule] Title                   a callout; following "> " lines are its content (kinds: CALLOUT_KINDS)
//   ```check / ```quiz                a practice question / a marked end-of-lesson question
//   ```flow / ```terms / ```email     a process, a set of definitions, an approved email template
//   ```observe                        a Proving Ground task: "- " points a manager must see done (sign-off in HR)
//   ```decide                         "What would you do?": a situation, choices, then the right way through
//   ```order                          a prioritisation: put the tasks in order; any order keeping the rules is fine
//   :::deeper Title … :::             a "Go deeper" panel, closed until opened
//   :::for track-a, track-b … :::     shown only to those tracks ("-track" = everyone else); the others never get it
//   ![What it shows](/lesson-media/x.webp "Caption")   a photo (alt text required; the caption is optional)
// Inline: **bold**, *italic*, `code`, [text](https://… or /lesson/id or #heading).

import { resourceById } from "./academy-resources.js";
export const CALLOUT_KINDS = {
  key: "Key idea",
  rule: "Puriflow rule",
  tip: "Tip",
  warning: "Careful",
  example: "Example",
  scenario: "Scenario",
  say: "What to say",
  dont: "Don't say or do",
  law: "The law",
  note: "Note",
  /** Whose step or decision this is, when it isn't the learner's (spec 17 Oct 2026 §25: "A manager approves this"). */
  who: "Who does this",
} as const;
export type CalloutKind = keyof typeof CALLOUT_KINDS;

export type Option = { text: string; correct: boolean; why: string };

/** A choice in a "What would you do?" scenario: the best response, another defensible one, or one to avoid. */
export type DecideOption = { text: string; grade: "best" | "fair" | "poor"; why: string };
/** The parts of "the right way through" (spec 17 Oct 2026 §5A), each optional. */
export const DEBRIEF_PARTS = {
  check: "Check",
  assume: "Don't assume",
  tell: "Tell",
  say: "Say",
  keep: "Keep as evidence",
  record: "Record",
  escalate: "Escalate",
  why: "Why it matters",
} as const;
export type DebriefPart = keyof typeof DEBRIEF_PARTS;
export type Block =
  | { t: "h"; level: 2 | 3; text: string; id: string }
  | { t: "p"; text: string }
  | { t: "ul" | "ol"; items: string[] }
  | { t: "callout"; kind: CalloutKind; title: string; blocks: Block[] }
  | { t: "table"; head: string[]; rows: string[][] }
  | { t: "check"; q: string; options: Option[]; multi: boolean }
  | { t: "flow"; steps: { title: string; text: string }[] }
  | { t: "terms"; items: { term: string; def: string }[] }
  | { t: "email"; title: string; when: string; subject: string; body: string }
  | { t: "deeper"; title: string; blocks: Block[] }
  | { t: "figure"; src: string; alt: string; caption: string }
  /** What a manager must see the learner do for real, point by point, before signing the task off in HR. */
  | { t: "observe"; items: string[] }
  /** "What would you do?": the learner chooses first, then sees why, and the right way through. */
  | { t: "decide"; title: string; situation: string[]; q: string; options: DecideOption[]; debrief: { part: DebriefPart; text: string }[] }
  /** A prioritisation: the learner orders the tasks; any order that keeps every rule works, and `best` is ours. */
  | { t: "order"; title: string; situation: string[]; q: string; items: { text: string; why: string }[]; rules: { first: number; then: number; why: string }[]; best: number[] }
  /** Shown only to these tracks (or, written "-track", to everyone but them). Learners get it already filtered. */
  | { t: "for"; tracks: string[]; blocks: Block[] };

/** A lesson's photos live in the Academy web app's public folder, under /lesson-media/. */
export const MEDIA_SRC = /^\/lesson-media\/[a-z0-9-]+\.(webp|jpg|png)$/;
export type Media = { src: string; alt: string };

export type QuizItem = { q: string; critical: boolean; ref: string | null; options: Option[]; multi: boolean };

/** OWN = the owner's documents or website; PKG = the owner's Academy package; LIVE = checked in the live apps;
 *  REF = an outside reference (standard, guideline, law). */
export type Source = { kind: "OWN" | "PKG" | "LIVE" | "REF"; text: string; url: string | null };

export type LessonDoc = {
  id: string;
  title: string;
  module: string;
  order: number;
  minutes: number;
  summary: string;
  objectives: string[];
  sources: Source[];
  /** Narrows the module's audience (track ids); null = the module's audience. */
  tracks: string[] | null;
  /** A photo at the top of the lesson ("cover: /lesson-media/x.webp | what it shows"). */
  cover: Media | null;
  /** Resources to read more ("read: who-gdwq, nsf-listings": ids from shared/academy-resources.ts). */
  read: string[];
  /** Rand amounts the owner has approved for this lesson by name, such as an approval limit ("amounts: R15 000");
   *  never a price. Its source line says who approved it and when. Any other amount still fails the price check. */
  amounts: string[];
  blocks: Block[];
  quiz: QuizItem[];
};

export class LessonFormatError extends Error {}

const fail = (file: string, line: number, msg: string): never => {
  throw new LessonFormatError(`${file}:${line}: ${msg}`);
};

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[*_`[\]()]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "section";

// ---- Header -----------------------------------------------------------------------------------------------------

export function parseHeader(file: string, lines: string[]) {
  if (lines[0]?.trim() !== "---") fail(file, 1, "A lesson starts with a --- header");
  const end = lines.indexOf("---", 1);
  if (end < 0) fail(file, 1, "The header has no closing ---");
  const h: Record<string, string | string[]> = {};
  let listKey = "";
  for (let i = 1; i < end; i++) {
    const raw = lines[i]!;
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const item = /^\s+-\s+(.*)$/.exec(raw);
    if (item) {
      if (!listKey) fail(file, i + 1, "A list item needs a key above it");
      (h[listKey] as string[]).push(item[1]!.trim());
      continue;
    }
    const kv = /^([a-z]+):\s*(.*)$/.exec(raw);
    if (!kv) fail(file, i + 1, `Can't read header line "${raw}"`);
    const [, k, v] = kv!;
    if (v!.trim()) {
      // a value may be quoted ("Title: with a colon"); the quotes aren't part of it
      h[k!] = v!.trim().replace(/^"(.*)"$/, "$1");
      listKey = "";
    } else {
      h[k!] = [];
      listKey = k!;
    }
  }
  return { h, bodyStart: end + 1 };
}

const str = (file: string, h: Record<string, string | string[]>, k: string) => {
  const v = h[k];
  if (typeof v !== "string" || !v) fail(file, 1, `The header needs "${k}"`);
  return v as string;
};
const list = (h: Record<string, string | string[]>, k: string) => (Array.isArray(h[k]) ? (h[k] as string[]) : []);

export function parseSource(file: string, s: string): Source {
  const [kind, text, url] = s.split("|").map((x) => x.trim());
  if (kind !== "OWN" && kind !== "PKG" && kind !== "LIVE" && kind !== "REF") fail(file, 1, `A source starts with OWN, PKG, LIVE or REF: "${s}"`);
  if (!text) fail(file, 1, `A source needs a description: "${s}"`);
  if (url && !/^https:\/\/\S+$/.test(url)) fail(file, 1, `A source link must be https: "${s}"`);
  return { kind: kind as Source["kind"], text: text!, url: url || null };
}

// ---- Body -------------------------------------------------------------------------------------------------------

function parseOptions(file: string, at: number, body: string[]): { q: string; options: Option[]; critical: boolean; ref: string | null } {
  let q = "";
  let critical = false;
  let ref: string | null = null;
  const options: Option[] = [];
  body.forEach((l, i) => {
    const t = l.trim();
    if (!t) return;
    let m: RegExpExecArray | null;
    if ((m = /^q:\s*(.+)$/.exec(t))) q = m[1]!;
    else if ((m = /^critical:\s*(yes|no)$/.exec(t))) critical = m[1] === "yes";
    else if ((m = /^ref:\s*([a-z0-9-]+)$/.exec(t))) ref = m[1]!;
    else if ((m = /^- \[( |x)\]\s*(.+?)\s*(?:::\s*(.+))?$/.exec(t))) options.push({ correct: m[1] === "x", text: m[2]!, why: m[3]?.trim() ?? "" });
    else if (options.length && /^\s{2,}\S/.test(l)) options[options.length - 1]!.why += " " + t;
    else fail(file, at + i + 1, `Can't read question line "${t}"`);
  });
  if (!q) fail(file, at, "A question needs a q: line");
  if (options.length < 2) fail(file, at, `"${q}" needs at least two options`);
  if (!options.some((o) => o.correct)) fail(file, at, `"${q}" has no correct option ([x])`);
  if (options.some((o) => !o.why)) fail(file, at, `Every option of "${q}" needs a reason after ::`);
  return { q, options, critical, ref };
}

function parseFence(file: string, at: number, kind: string, attrs: string, body: string[], quiz: QuizItem[]): Block | null {
  if (kind === "check") {
    const o = parseOptions(file, at, body);
    return { t: "check", q: o.q, options: o.options, multi: o.options.filter((x) => x.correct).length > 1 };
  }
  if (kind === "quiz") {
    const o = parseOptions(file, at, body);
    quiz.push({ q: o.q, critical: o.critical, ref: o.ref, options: o.options, multi: o.options.filter((x) => x.correct).length > 1 });
    return null;
  }
  if (kind === "flow" || kind === "terms") {
    const rows = body
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l, i) => {
        const m = /^(.+?)\s*::\s*(.+)$/.exec(l);
        if (!m) fail(file, at + i + 1, `Write "${kind === "flow" ? "Step" : "Term"} :: explanation"`);
        return [m![1]!, m![2]!] as const;
      });
    if (!rows.length) fail(file, at, `An empty ${kind}`);
    return kind === "flow" ? { t: "flow", steps: rows.map(([title, text]) => ({ title, text })) } : { t: "terms", items: rows.map(([term, def]) => ({ term, def })) };
  }
  if (kind === "observe") {
    const items = body.map((l) => l.trim()).filter(Boolean);
    items.forEach((l, i) => /^-\s+\S/.test(l) || fail(file, at + i + 1, 'Write each point as "- what the manager sees"'));
    if (items.length < 2 || items.length > 10) fail(file, at, "A Proving Ground task needs 2 to 10 points");
    return { t: "observe", items: items.map((l) => l.replace(/^-\s+/, "")) };
  }
  if (kind === "decide") return parseDecide(file, at, body);
  if (kind === "order") return parseOrder(file, at, body);
  if (kind === "email") {
    const sep = body.findIndex((l) => l.trim() === "---");
    if (sep < 0) fail(file, at, "An email needs its header, a --- line, then the body");
    const head: Record<string, string> = {};
    for (const l of body.slice(0, sep)) {
      const m = /^(title|when|subject):\s*(.+)$/.exec(l.trim());
      if (m) head[m[1]!] = m[2]!;
      else if (l.trim()) fail(file, at, `Can't read email header line "${l.trim()}"`);
    }
    if (!head.title || !head.subject) fail(file, at, "An email needs title: and subject:");
    const text = body
      .slice(sep + 1)
      .join("\n")
      .replace(/^\n+|\s+$/g, "");
    return { t: "email", title: head.title!, when: head.when ?? "", subject: head.subject!, body: text };
  }
  return fail(file, at, `Unknown block \`\`\`${kind}${attrs ? " " + attrs : ""}`);
}

/** The situation lines shared by ```decide and ```order: "title:", then one or more "situation:", then "q:". */
function scenarioHead(file: string, at: number, kind: string, lines: string[]) {
  let title = "";
  let q = "";
  const situation: string[] = [];
  const rest: { line: string; n: number }[] = [];
  lines.forEach((l, i) => {
    const t = l.trim();
    if (!t) return;
    let m: RegExpExecArray | null;
    if ((m = /^title:\s*(.+)$/.exec(t))) title = m[1]!;
    else if ((m = /^situation:\s*(.+)$/.exec(t))) situation.push(m[1]!);
    else if ((m = /^q:\s*(.+)$/.exec(t))) q = m[1]!;
    else rest.push({ line: t, n: at + i + 1 });
  });
  if (!title) fail(file, at, `A \`\`\`${kind} needs a title: line`);
  if (!situation.length) fail(file, at, `A \`\`\`${kind} needs at least one situation: line`);
  if (!q) fail(file, at, `A \`\`\`${kind} needs a q: line (the question the learner answers)`);
  return { title, situation, q, rest };
}

function parseDecide(file: string, at: number, body: string[]): Block {
  const { title, situation, q, rest } = scenarioHead(file, at, "decide", body);
  const options: DecideOption[] = [];
  const debrief: { part: DebriefPart; text: string }[] = [];
  for (const { line, n } of rest) {
    let m: RegExpExecArray | null;
    if ((m = /^- \[( |x|~)\]\s*(.+?)\s*::\s*(.+)$/.exec(line))) options.push({ grade: m[1] === "x" ? "best" : m[1] === "~" ? "fair" : "poor", text: m[2]!, why: m[3]! });
    else if (/^- \[( |x|~)\]/.test(line)) fail(file, n, "Every choice needs a reason after ::");
    else if ((m = /^([a-z]+):\s*(.+)$/.exec(line)) && m[1]! in DEBRIEF_PARTS) debrief.push({ part: m[1] as DebriefPart, text: m[2]! });
    else fail(file, n, `Can't read "${line}" (choices are "- [x]", "- [~]" or "- [ ]"; the right way through uses ${Object.keys(DEBRIEF_PARTS).join(", ")})`);
  }
  if (options.length < 2 || options.length > 6) fail(file, at, `"${title}" needs 2 to 6 choices`);
  if (!options.some((o) => o.grade === "best")) fail(file, at, `"${title}" has no best choice ([x])`);
  if (!debrief.some((d) => d.part === "why")) fail(file, at, `"${title}" needs a why: line (why the right way matters)`);
  if (debrief.length < 2) fail(file, at, `"${title}" needs the right way through: at least one of check, assume, tell, say, keep, record or escalate, and why`);
  return { t: "decide", title, situation, q, options, debrief };
}

function parseOrder(file: string, at: number, body: string[]): Block {
  const { title, situation, q, rest } = scenarioHead(file, at, "order", body);
  const items: { text: string; why: string }[] = [];
  const rules: { first: number; then: number; why: string }[] = [];
  let best: number[] = [];
  for (const { line, n } of rest) {
    let m: RegExpExecArray | null;
    if ((m = /^- (.+?)\s*::\s*(.+)$/.exec(line))) items.push({ text: m[1]!, why: m[2]! });
    else if ((m = /^before:\s*(\d+)\s+(\d+)\s*::\s*(.+)$/.exec(line))) rules.push({ first: Number(m[1]) - 1, then: Number(m[2]) - 1, why: m[3]! });
    else if ((m = /^best:\s*([\d\s,]+)$/.exec(line))) best = m[1]!.split(/[\s,]+/).filter(Boolean).map((x) => Number(x) - 1);
    else fail(file, n, `Can't read "${line}" (write "- task :: why", "before: 1 3 :: why", "best: 1 3 2 4")`);
  }
  if (items.length < 3 || items.length > 7) fail(file, at, `"${title}" needs 3 to 7 tasks`);
  const n = items.length;
  if (best.length !== n || new Set(best).size !== n || best.some((x) => !Number.isInteger(x) || x < 0 || x >= n)) fail(file, at, `"${title}": best: names every task once, by its number 1 to ${n}`);
  if (!rules.length) fail(file, at, `"${title}" needs at least one before: rule (what must come first, and why)`);
  for (const r of rules) {
    if (r.first < 0 || r.first >= n || r.then < 0 || r.then >= n || r.first === r.then) fail(file, at, `"${title}": a before: rule names two different tasks, 1 to ${n}`);
    if (best.indexOf(r.first) > best.indexOf(r.then)) fail(file, at, `"${title}": the best: order breaks the rule "before: ${r.first + 1} ${r.then + 1}"`);
  }
  return { t: "order", title, situation, q, items, rules, best };
}

/** The rules an order breaks (indexes of `rules`), for marking a learner's prioritisation. */
export const brokenRules = (b: Extract<Block, { t: "order" }>, order: number[]) =>
  b.rules.flatMap((r, i) => (order.indexOf(r.first) > order.indexOf(r.then) ? [i] : []));

/** Whether a "for" list includes a track: "a, b" = only those; "-a" = everyone but a (same rule as a lesson's tracks). */
export function forIncludes(tracks: string[], track: string) {
  const only = tracks.filter((t) => !t.startsWith("-"));
  const not = tracks.filter((t) => t.startsWith("-")).map((t) => t.slice(1));
  return (only.length ? only.includes(track) : true) && !not.includes(track);
}

/** A lesson's blocks as one learner sees them: their track's ":::for" parts unwrapped, the other tracks' parts gone. */
export function blocksForTrack(blocks: Block[], track: string): Block[] {
  return blocks.flatMap((b): Block[] => {
    if (b.t === "for") return forIncludes(b.tracks, track) ? blocksForTrack(b.blocks, track) : [];
    if (b.t === "callout" || b.t === "deeper") return [{ ...b, blocks: blocksForTrack(b.blocks, track) }];
    return [b];
  });
}

export function parseBlocks(file: string, lines: string[], offset: number, quiz: QuizItem[], ids: Set<string>): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ t: "p", text: para.join(" ") });
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const t = line.trim();
    const at = offset + i + 1;
    if (!t) {
      flush();
      i++;
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = /^(#{2,3})\s+(.+)$/.exec(t))) {
      flush();
      let id = slug(m[2]!);
      for (let n = 2; ids.has(id); n++) id = `${slug(m[2]!)}-${n}`;
      ids.add(id);
      out.push({ t: "h", level: m[1]!.length as 2 | 3, text: m[2]!, id });
      i++;
      continue;
    }
    if (/^#\s/.test(t)) fail(file, at, "Use ## for headings: the title comes from the header");
    if ((m = /^```([a-z]+)\s*(.*)$/.exec(t))) {
      flush();
      const end = lines.findIndex((l, j) => j > i && l.trim() === "```");
      if (end < 0) fail(file, at, "This ``` block is never closed");
      const b = parseFence(file, at, m[1]!, m[2]!, lines.slice(i + 1, end), quiz);
      if (b) out.push(b);
      i = end + 1;
      continue;
    }
    if ((m = /^:::for\s+(.+)$/.exec(t))) {
      flush();
      const end = lines.findIndex((l, j) => j > i && l.trim() === ":::");
      if (end < 0) fail(file, at, "This :::for part is never closed");
      const tracks = m[1]!.split(",").map((x) => x.trim()).filter(Boolean);
      if (!tracks.length || tracks.some((x) => !/^-?[a-z][a-z-]*$/.test(x))) fail(file, at, "Write :::for track-id, track-id (or -track-id for everyone but)");
      const inner = lines.slice(i + 1, end);
      // the same contents, questions and sign-off for everyone: only the words in a part change
      inner.forEach((l, k) => {
        if (/^#{2,3}\s/.test(l.trim())) fail(file, offset + i + k + 2, "A :::for part can't hold a heading: every learner sees the same sections");
        if (/^```(quiz|observe)\b/.test(l.trim())) fail(file, offset + i + k + 2, "A :::for part can't hold marked questions or a Proving Ground task");
        if (/^:::(for|deeper)\b/.test(l.trim())) fail(file, offset + i + k + 2, "A :::for part can't hold another panel or part");
      });
      out.push({ t: "for", tracks, blocks: parseBlocks(file, inner, offset + i + 1, quiz, ids) });
      i = end + 1;
      continue;
    }
    if ((m = /^:::deeper\s+(.+)$/.exec(t))) {
      flush();
      const end = lines.findIndex((l, j) => j > i && l.trim() === ":::");
      if (end < 0) fail(file, at, "This :::deeper panel is never closed");
      out.push({ t: "deeper", title: m[1]!, blocks: parseBlocks(file, lines.slice(i + 1, end), offset + i + 1, quiz, ids) });
      i = end + 1;
      continue;
    }
    if ((m = /^>\s*\[!([a-z]+)\]\s*(.*)$/.exec(t))) {
      flush();
      const kind = m[1]!;
      if (!(kind in CALLOUT_KINDS)) fail(file, at, `Unknown callout [!${kind}]`);
      const inner: string[] = [];
      let j = i + 1;
      while (j < lines.length && /^\s*>/.test(lines[j]!)) inner.push(lines[j]!.replace(/^\s*>\s?/, "")), j++;
      out.push({ t: "callout", kind: kind as CalloutKind, title: m[2]!.trim() || CALLOUT_KINDS[kind as CalloutKind], blocks: parseBlocks(file, inner, offset + i + 1, quiz, ids) });
      i = j;
      continue;
    }
    if (t.startsWith(">")) fail(file, at, "A quote must be a callout: > [!kind] Title");
    if (t.startsWith("![")) {
      flush();
      const f = /^!\[([^\]]+)\]\((\S+?)(?:\s+"([^"]+)")?\)$/.exec(t);
      if (!f) fail(file, at, 'Write a photo as ![What it shows](/lesson-media/name.webp "Caption")');
      if (!MEDIA_SRC.test(f![2]!)) fail(file, at, "A photo's file is /lesson-media/ then lower-case-name.webp, .jpg or .png");
      out.push({ t: "figure", alt: f![1]!.trim(), src: f![2]!, caption: (f![3] ?? "").trim() });
      i++;
      continue;
    }
    if (t.startsWith("|")) {
      flush();
      const rows: string[][] = [];
      let j = i;
      while (j < lines.length && lines[j]!.trim().startsWith("|")) {
        const cells = lines[j]!.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{3,}:?$/.test(c))) rows.push(cells);
        else if (j !== i + 1) fail(file, offset + j + 1, "The --- row belongs under the first row");
        j++;
      }
      const [head, ...body] = rows;
      if (!head || !body.length) fail(file, at, "A table needs a heading row and at least one row");
      if (body.some((r) => r.length !== head!.length)) fail(file, at, "Every table row needs the same number of cells");
      out.push({ t: "table", head: head!, rows: body });
      i = j;
      continue;
    }
    const bullet = /^[-*]\s+(.+)$/.exec(t);
    const num = /^\d+[.)]\s+(.+)$/.exec(t);
    if (bullet || num) {
      flush();
      const kind = bullet ? "ul" : "ol";
      const items: string[] = [];
      let j = i;
      while (j < lines.length) {
        const l = lines[j]!;
        const b = kind === "ul" ? /^\s*[-*]\s+(.+)$/.exec(l) : /^\s*\d+[.)]\s+(.+)$/.exec(l);
        if (b && !/^\s{2,}/.test(l)) items.push(b[1]!.trim());
        else if (items.length && /^\s{2,}\S/.test(l)) items[items.length - 1] += " " + l.trim();
        else break;
        j++;
      }
      out.push({ t: kind, items });
      i = j;
      continue;
    }
    para.push(t);
    i++;
  }
  flush();
  return out;
}

/** Parse a lesson file. Throws LessonFormatError naming the file and line. */
export function parseLesson(file: string, text: string): LessonDoc {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const { h, bodyStart } = parseHeader(file, lines);
  const id = str(file, h, "id");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) fail(file, 1, "id: lower-case letters, digits and dashes");
  const order = Number(str(file, h, "order"));
  const minutes = Number(str(file, h, "minutes"));
  if (!Number.isInteger(order) || order < 1) fail(file, 1, "order: a whole number from 1");
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) fail(file, 1, "minutes: 1 to 60");
  const objectives = list(h, "objectives");
  if (!objectives.length) fail(file, 1, "A lesson needs at least one objective");
  const sources = list(h, "sources").map((s) => parseSource(file, s));
  if (!sources.length) fail(file, 1, "A lesson needs at least one source");
  const tracks = typeof h.tracks === "string" ? h.tracks.split(",").map((s) => s.trim()).filter(Boolean) : null;
  let cover: Media | null = null;
  if (typeof h.cover === "string") {
    const [src, alt] = h.cover.split("|").map((x) => x.trim());
    if (!src || !MEDIA_SRC.test(src) || !alt) fail(file, 1, "cover: /lesson-media/name.webp | what the photo shows");
    cover = { src: src!, alt: alt! };
  }
  const read = typeof h.read === "string" ? h.read.split(",").map((x) => x.trim()).filter(Boolean) : [];
  for (const r of read) if (!resourceById(r)) fail(file, 1, `read: "${r}" isn't a resource id (shared/academy-resources.ts)`);
  if (new Set(read).size !== read.length) fail(file, 1, "read: a resource is named twice");
  const amounts = typeof h.amounts === "string" ? h.amounts.split(",").map((x) => x.trim()).filter(Boolean) : [];
  for (const a of amounts) if (!/^R\s?\d[\d ]*$/.test(a)) fail(file, 1, `amounts: "${a}" isn't written like R15 000`);
  const quiz: QuizItem[] = [];
  const blocks = parseBlocks(file, lines.slice(bodyStart), bodyStart, quiz, new Set());
  const headingIds = new Set(blocks.flatMap(function ids(b: Block): string[] {
    return b.t === "h" ? [b.id] : b.t === "callout" || b.t === "deeper" || b.t === "for" ? b.blocks.flatMap(ids) : [];
  }));
  for (const qi of quiz) if (qi.ref && !headingIds.has(qi.ref)) fail(file, 1, `Question "${qi.q}" refers to #${qi.ref}, which isn't a heading here`);
  return {
    id,
    title: str(file, h, "title"),
    module: str(file, h, "module"),
    order,
    minutes,
    summary: str(file, h, "summary"),
    objectives,
    sources,
    tracks,
    cover,
    read,
    amounts,
    blocks,
    quiz,
  };
}

// ---- Claims check (N-14: no health or medical claims about water) ------------------------------------------------

const CLAIMS: [RegExp, string][] = [
  [/\bcur(e|es|ed|ing)\b/i, "cure"],
  [/\bheal(s|ing|ed)?\b/i, "heal"],
  [/\bprevents?\s+(disease|illness|cancer|infection)/i, "prevents disease"],
  [/\bdetox/i, "detox"],
  [/\bboost(s|ing)?\s+(your\s+)?immun/i, "boosts immunity"],
  [/\breduc(e|es|ing)\s+inflammation/i, "reduces inflammation"],
  [/\bblood\s+(pressure|sugar)/i, "blood pressure / blood sugar"],
  [/\bweight\s+(loss|management)/i, "weight loss"],
  [/\banti-?(ageing|aging|oxidant)/i, "anti-ageing / antioxidant"],
  [/\bhealth\s+benefits?\b/i, "health benefits"],
  [/\bhealthier\b/i, "healthier"],
  [/\bimprov(e|es|ed|ing)\s+(your\s+)?health\b/i, "improves health"],
];

/** Quoted words ("…", “…”) are someone else's words being discussed, not our claim. */
const unquoted = (s: string) => s.replace(/"[^"]*"|“[^”]*”|‘[^’]*’/g, " ");

/** Every place a lesson makes a health claim in its own voice. Text under a [!dont] callout and wrong answers
 *  (with their reasons) are examples of what not to say, so they're allowed. */
export function claimProblems(doc: LessonDoc): string[] {
  const found: string[] = [];
  const test = (where: string, s: string) => {
    for (const [re, label] of CLAIMS) if (re.test(unquoted(s))) found.push(`${where}: "${label}" (${s.slice(0, 80)})`);
  };
  const walk = (blocks: Block[]) => {
    for (const b of blocks) {
      switch (b.t) {
        case "h":
        case "p":
          test(b.t === "h" ? "heading" : "paragraph", b.text);
          break;
        case "ul":
        case "ol":
          b.items.forEach((x) => test("list", x));
          break;
        case "table":
          [b.head, ...b.rows].flat().forEach((x) => test("table", x));
          break;
        case "callout":
          if (b.kind !== "dont") walk(b.blocks);
          break;
        case "deeper":
          walk(b.blocks);
          break;
        case "check":
          test("question", b.q);
          b.options.filter((o) => o.correct).forEach((o) => test("answer", o.text));
          break;
        case "flow":
          b.steps.forEach((s) => test("flow", `${s.title} ${s.text}`));
          break;
        case "terms":
          b.items.forEach((s) => test("terms", `${s.term} ${s.def}`));
          break;
        case "email":
          test("email", `${b.subject}\n${b.body}`);
          break;
        case "figure":
          test("photo", `${b.alt}. ${b.caption}`);
          break;
        case "observe":
          b.items.forEach((x) => test("task", x));
          break;
        case "decide":
          [b.title, ...b.situation, b.q].forEach((x) => test("scenario", x));
          b.options.filter((o) => o.grade !== "poor").forEach((o) => test("answer", o.text));
          b.debrief.forEach((d) => test("scenario", d.text));
          break;
        case "order":
          [b.title, ...b.situation, b.q, ...b.items.flatMap((x) => [x.text, x.why]), ...b.rules.map((r) => r.why)].forEach((x) => test("prioritisation", x));
          break;
        case "for":
          walk(b.blocks);
          break;
      }
    }
  };
  test("title", doc.title);
  test("summary", doc.summary);
  doc.objectives.forEach((o) => test("objective", o));
  walk(doc.blocks);
  doc.quiz.forEach((qi) => {
    test("question", qi.q);
    qi.options.filter((o) => o.correct).forEach((o) => test("answer", o.text));
  });
  return found;
}

// ---- No prices (owner, 12 Oct 2026: the Academy serves every branch and franchise; prices are local) ------------

const PRICE = /(?<![A-Za-z0-9])R\s?\d[\d\s,.]*|\b\d[\d\s,.]*\s?(rand|ZAR)\b/i;

/** Every rand amount anywhere in a lesson (answers and reasons included): lessons teach the rule, never the price. */
export function priceProblems(doc: LessonDoc): string[] {
  const found: string[] = [];
  const bare = (s: string) => s.replace(/[\s,.]/g, "").toUpperCase();
  const approved = new Set((doc.amounts ?? []).map(bare));
  const test = (where: string, s: string) => {
    for (const m of s.matchAll(new RegExp(PRICE.source, "gi")))
      if (!approved.has(bare(m[0]))) return void found.push(`${where}: "${m[0].trim()}"`);
  };
  const walk = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.t === "h" || b.t === "p") test(b.t, b.text);
      else if (b.t === "ul" || b.t === "ol") b.items.forEach((x) => test("list", x));
      else if (b.t === "table") [b.head, ...b.rows].flat().forEach((x) => test("table", x));
      else if (b.t === "callout" || b.t === "deeper") walk(b.blocks);
      else if (b.t === "check") [b.q, ...b.options.flatMap((o) => [o.text, o.why])].forEach((x) => test("question", x));
      else if (b.t === "flow") b.steps.forEach((x) => test("flow", `${x.title} ${x.text}`));
      else if (b.t === "terms") b.items.forEach((x) => test("terms", `${x.term} ${x.def}`));
      else if (b.t === "email") test("email", `${b.subject}\n${b.body}`);
      else if (b.t === "figure") test("photo", `${b.alt}. ${b.caption}`);
      else if (b.t === "observe") b.items.forEach((x) => test("task", x));
      else if (b.t === "decide") [b.title, ...b.situation, b.q, ...b.options.flatMap((o) => [o.text, o.why]), ...b.debrief.map((d) => d.text)].forEach((x) => test("scenario", x));
      else if (b.t === "order") [b.title, ...b.situation, b.q, ...b.items.flatMap((x) => [x.text, x.why]), ...b.rules.map((r) => r.why)].forEach((x) => test("prioritisation", x));
      else if (b.t === "for") walk(b.blocks);
    }
  };
  [doc.title, doc.summary, ...doc.objectives].forEach((x) => test("header", x));
  walk(doc.blocks);
  doc.quiz.forEach((q) => [q.q, ...q.options.flatMap((o) => [o.text, o.why])].forEach((x) => test("question", x)));
  return found;
}

// ---- Inline text --------------------------------------------------------------------------------------------------

export type Span = { k: "t" | "b" | "i" | "c"; text: string } | { k: "a"; text: string; href: string };

const SAFE_HREF = /^(https:\/\/[^\s]+|\/lesson\/[a-z0-9-]+(#[a-z0-9-]+)?|#[a-z0-9-]+)$/;

/** **bold**, *italic* / _italic_, `code` and [text](href) into spans; anything else stays plain text. */
export function inline(s: string): Span[] {
  const out: Span[] = [];
  const re = /\*\*(.+?)\*\*|\*(.+?)\*|(?<![A-Za-z0-9])_(.+?)_(?![A-Za-z0-9])|`(.+?)`|\[(.+?)\]\((\S+?)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ k: "t", text: s.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ k: "b", text: m[1] });
    else if (m[2] !== undefined) out.push({ k: "i", text: m[2] });
    else if (m[3] !== undefined) out.push({ k: "i", text: m[3] });
    else if (m[4] !== undefined) out.push({ k: "c", text: m[4] });
    else if (SAFE_HREF.test(m[6]!)) out.push({ k: "a", text: m[5]!, href: m[6]! });
    else out.push({ k: "t", text: m[5]! });
    last = re.lastIndex;
  }
  if (last < s.length) out.push({ k: "t", text: s.slice(last) });
  return out;
}

/** Plain text of an inline string (for search and screen readers). */
export const plain = (s: string) =>
  inline(s)
    .map((x) => x.text)
    .join("");

/** The headings a reader can jump to (level 2, and level 3 under them). */
/** Every photo a lesson uses (its cover and the photos in its body). */
export function mediaOf(doc: LessonDoc): string[] {
  const walk = (bs: Block[]): string[] => bs.flatMap((b) => (b.t === "figure" ? [b.src] : b.t === "callout" || b.t === "deeper" || b.t === "for" ? walk(b.blocks) : []));
  return [...(doc.cover ? [doc.cover.src] : []), ...walk(doc.blocks)];
}

export function outline(blocks: Block[]) {
  return blocks.filter((b): b is Extract<Block, { t: "h" }> => b.t === "h").map((b) => ({ id: b.id, text: plain(b.text), level: b.level }));
}

/** What a learner's phone receives for the marked questions: no answers, no reasons. */
export type QuizQuestion = { q: string; critical: boolean; multi: boolean; options: string[] };
export const quizForLearner = (quiz: QuizItem[]): QuizQuestion[] => quiz.map((x) => ({ q: x.q, critical: x.critical, multi: x.multi, options: x.options.map((o) => o.text) }));

export const PASS_MARK = 80;

export type QuizResult = {
  passed: boolean;
  score: number;
  results: { correct: boolean; critical: boolean; ref: string | null; chosen: { text: string; why: string }[]; answer: number[] | null }[];
};

/** Mark a set of answers (option indexes per question). The right answers are revealed only when the learner passes. */
export function markQuiz(quiz: QuizItem[], answers: number[][]): QuizResult {
  const rows = quiz.map((qi, i) => {
    const chosen = [...new Set((answers[i] ?? []).filter((n) => Number.isInteger(n) && n >= 0 && n < qi.options.length))].sort();
    const want = qi.options.map((o, n) => (o.correct ? n : -1)).filter((n) => n >= 0);
    const correct = chosen.length === want.length && chosen.every((n, k) => n === want[k]);
    return { correct, critical: qi.critical, ref: qi.ref, chosen: chosen.map((n) => ({ text: qi.options[n]!.text, why: qi.options[n]!.why })), want };
  });
  const score = quiz.length ? Math.round((100 * rows.filter((r) => r.correct).length) / quiz.length) : 100;
  const passed = score >= PASS_MARK && rows.every((r) => r.correct || !r.critical);
  return { passed, score, results: rows.map(({ want, ...r }) => ({ ...r, answer: passed ? want : null })) };
}

/** A Proving Ground task's points (its ```observe block), or null for an ordinary lesson. */
export const observePoints = (blocks: Block[]): string[] | null => {
  const b = blocks.find((x): x is Extract<Block, { t: "observe" }> => x.t === "observe");
  return b ? b.items : null;
};
