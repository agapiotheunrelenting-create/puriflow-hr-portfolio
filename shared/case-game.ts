// The case games' stages (RO Matchmaker, Brand It Right, Customer Challenge, Delivery Dash…): one Markdown file per
// stage, in the lesson format. The header names the game, the stage and the lessons it comes from; the body is the brief
// (a customer's message, the evidence) and then the decisions. Text between two decisions is shown before the second
// one (new evidence arriving). Same checks as lessons: no claims, no prices.
//
// A decision is one fenced block:
//   ```quiz     choose: "- [x] option :: why" lines, as in lessons
//   ```number   a figure to work out: "answer: 1200", "unit: bottles", "why: …", optional "within: 0.5" and
//               "- 74 :: why" lines for the wrong figures people often give
//   ```order    put in order: "1. step" lines in the right order (shown shuffled), and "why: …"
//   ```fill     fill tanks from a tap: "vessel: label | capacity | leak 1 | no marks", "pours: 5, 1",
//               "target: 20, -" (litres per vessel; - = any), "spill: 0" (litres allowed to spill), "why: …"
// Every kind takes "q:", and optionally "critical: yes" and "role: Admin" (whose decision it is, in Mission Control).
// A ```quiz can also show a 3D system to inspect: "model: under-sink-ro-5", optionally "leak: cto" or "dirty: pp", with
// each option naming its part ("- [x] {feed-valve} Feed water shut-off valve :: why"); tapping the part picks it.
import { inspectModel, partOption, type InspectScene } from "./ro-models.js";
import { claimProblems, parseBlocks, parseHeader, parseSource, priceProblems, type Block, type LessonDoc, type Option, type QuizItem, type Source } from "./lesson-format.js";

export type StepKind = "choice" | "number" | "order" | "fill";
export type Vessel = { label: string; capacity: number; leak: number; marks: boolean };
export type FillSpec = { vessels: Vessel[]; pours: number[]; target: (number | null)[]; spill: number };
export type CaseStep = {
  kind: StepKind;
  before: Block[];
  q: string;
  critical: boolean;
  role: string | null;
  /** choice */
  multi: boolean;
  options: Option[];
  /** number */
  number: { answer: number; within: number; unit: string; wrong: { value: number; why: string }[] } | null;
  /** order: the items in the right order */
  items: string[];
  /** fill */
  fill: FillSpec | null;
  /** number, order, fill: the explanation, shown once it's right or after a second miss */
  why: string;
  /** choice: a 3D system to inspect, and what it shows */
  model: string | null;
  scene: InspectScene | null;
};
export type CaseStage = {
  game: string;
  n: number;
  title: string;
  /** passed before the stage opens */
  lessons: string[];
  sources: Source[];
  /** one line shown when the stage is cleared */
  learnt: string;
  brief: Block[];
  steps: CaseStep[];
};

export class CaseFormatError extends Error {}

const FENCE = /^```(quiz|number|order|fill)\s*$/;
const KIND: Record<string, StepKind> = { quiz: "choice", number: "number", order: "order", fill: "fill" };

export function parseCaseStage(file: string, text: string): CaseStage {
  const fail = (line: number, msg: string): never => {
    throw new CaseFormatError(`${file}:${line}: ${msg}`);
  };
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const { h, bodyStart } = parseHeader(file, lines);
  const s = (k: string) => (typeof h[k] === "string" ? (h[k] as string) : "");
  const game = s("game");
  const n = Number(s("stage"));
  const title = s("title");
  if (!/^[a-z0-9-]+$/.test(game)) fail(1, "game: the game's id");
  if (!Number.isInteger(n) || n < 1 || n > 12) fail(1, "stage: 1 to 12");
  if (!title) fail(1, "title: the stage's name");
  const lessons = s("lessons").split(",").map((x) => x.trim()).filter(Boolean);
  if (!lessons.length) fail(1, "lessons: the lesson ids this stage comes from");
  const sources = (Array.isArray(h.sources) ? (h.sources as string[]) : []).map((x) => parseSource(file, x));
  if (!sources.length) fail(1, "A stage needs at least one source");

  // split the body at each decision block: what comes before a decision is shown before it
  const ids = new Set<string>();
  const brief: Block[] = [];
  const steps: CaseStep[] = [];
  let seg: string[] = [];
  let segStart = bodyStart;
  for (let i = bodyStart; i < lines.length; i++) {
    const fm = FENCE.exec(lines[i]!.trim());
    if (!fm) {
      seg.push(lines[i]!);
      continue;
    }
    const end = lines.findIndex((l, j) => j > i && l.trim() === "```");
    if (end < 0) fail(i + 1, `This \`\`\`${fm[1]} block is never closed`);
    const before = parseBlocks(file, seg, segStart, [], ids);
    const step = parseStep(file, i + 1, KIND[fm[1]!]!, lines.slice(i + 1, end), ids);
    if (!steps.length) brief.push(...before);
    steps.push({ ...step, before: steps.length ? before : [] });
    seg = [];
    segStart = end + 1;
    i = end;
  }
  if (seg.some((l) => l.trim())) fail(segStart + 1, "Nothing may follow the last decision");
  if (!steps.length) fail(1, "A stage needs at least one decision (a ```quiz, ```number, ```order or ```fill block)");
  if (!brief.length) fail(1, "A stage starts with its brief");
  return { game, n, title, lessons, sources, learnt: s("learnt"), brief, steps };
}

function parseStep(file: string, at: number, kind: StepKind, body: string[], ids: Set<string>): Omit<CaseStep, "before"> {
  const fail = (i: number, msg: string): never => {
    throw new CaseFormatError(`${file}:${at + i + 1}: ${msg}`);
  };
  // "role:", "model:", "leak:" and "dirty:" belong to the case engine, not the lesson format: take them out before the
  // quiz lines are read
  let role: string | null = null;
  let model: string | null = null;
  const scene: InspectScene = { leak: null, dirty: null };
  const rest: string[] = [];
  body.forEach((l, i) => {
    const m = /^(role|model|leak|dirty):\s*(.+)$/.exec(l.trim());
    if (!m) return void rest.push(l);
    const v = m[2]!.trim();
    if (m[1] === "role") {
      role = v;
      if (!/^[A-Z][A-Za-z &/-]{1,30}$/.test(v)) fail(i, "role: a short role name, like Admin or Technician");
    } else if (m[1] === "model") {
      if (kind !== "choice" || !inspectModel(v)) fail(i, "model: a 3D system's id (shared/ro-models.ts), on a ```quiz");
      model = v;
    } else scene[m[1] as "leak" | "dirty"] = v;
  });
  const base = { kind, role, multi: false, options: [] as Option[], number: null, items: [] as string[], fill: null, why: "", critical: false, q: "", model: null, scene: null };

  if (kind === "choice") {
    const quiz: QuizItem[] = [];
    parseBlocks(file, ["```quiz", ...rest, "```"], at - 1, quiz, ids);
    const qi = quiz[0]!;
    const m = inspectModel(model);
    if (!m && (scene.leak || scene.dirty)) fail(0, "leak: and dirty: need a model:");
    if (m) {
      const known = new Set(m.parts.map((p) => p.id));
      for (const o of qi.options) {
        const { part } = partOption(o.text);
        if (!part || !known.has(part)) fail(0, `Each option names a part of ${m.id}: "{part} name" (${[...known].join(", ")})`);
      }
      for (const k of ["leak", "dirty"] as const) if (scene[k] && !known.has(scene[k]!)) fail(0, `${k}: a part of ${m.id}`);
    }
    return { ...base, q: qi.q, critical: qi.critical, multi: qi.multi, options: qi.options, model, scene: m ? scene : null };
  }

  let answer: number | null = null;
  let within = 0;
  let unit = "";
  const wrong: { value: number; why: string }[] = [];
  const vessels: Vessel[] = [];
  let pours: number[] = [];
  let target: (number | null)[] = [];
  let spill = 0;
  rest.forEach((l, i) => {
    const t = l.trim();
    if (!t) return;
    let m: RegExpExecArray | null;
    if ((m = /^q:\s*(.+)$/.exec(t))) base.q = m[1]!;
    else if ((m = /^critical:\s*(yes|no)$/.exec(t))) base.critical = m[1] === "yes";
    else if ((m = /^why:\s*(.+)$/.exec(t))) base.why = m[1]!;
    else if (kind === "number" && (m = /^answer:\s*(-?[\d.]+)$/.exec(t))) answer = Number(m[1]);
    else if (kind === "number" && (m = /^within:\s*([\d.]+)$/.exec(t))) within = Number(m[1]);
    else if (kind === "number" && (m = /^unit:\s*(.+)$/.exec(t))) unit = m[1]!;
    else if (kind === "number" && (m = /^- (-?[\d.]+)\s*::\s*(.+)$/.exec(t))) wrong.push({ value: Number(m[1]), why: m[2]! });
    else if (kind === "order" && (m = /^\d+\.\s+(.+)$/.exec(t))) base.items.push(m[1]!);
    else if (kind === "fill" && (m = /^vessel:\s*(.+)$/.exec(t))) {
      const [label, cap, ...flags] = m[1]!.split("|").map((x) => x.trim());
      const capacity = Number(cap);
      if (!label || !Number.isInteger(capacity) || capacity < 1 || capacity > 1000) fail(i, 'Write "vessel: label | capacity in litres"');
      const leak = Number(/^leak\s+(\d+)$/.exec(flags.find((f) => f.startsWith("leak")) ?? "")?.[1] ?? 0);
      vessels.push({ label: label!, capacity, leak, marks: !flags.includes("no marks") });
    } else if (kind === "fill" && (m = /^pours:\s*(.+)$/.exec(t))) pours = m[1]!.split(",").map((x) => Number(x.trim()));
    else if (kind === "fill" && (m = /^target:\s*(.+)$/.exec(t))) target = m[1]!.split(",").map((x) => (x.trim() === "-" ? null : Number(x.trim())));
    else if (kind === "fill" && (m = /^spill:\s*(\d+)$/.exec(t))) spill = Number(m[1]);
    else fail(i, `Can't read "${t}" in a ${kind} decision`);
  });
  if (!base.q) fail(0, "A decision needs a q: line");
  if (!base.why) fail(0, "A decision needs a why: line, shown once it's right");
  if (kind === "number") {
    if (answer === null || !Number.isFinite(answer)) fail(0, "A number decision needs answer: with the figure");
    if (wrong.some((w) => Math.abs(w.value - answer!) <= within)) fail(0, "A wrong figure can't also be right");
    return { ...base, number: { answer: answer!, within, unit, wrong } };
  }
  if (kind === "order") {
    if (base.items.length < 3 || base.items.length > 8) fail(0, "An order decision needs 3 to 8 numbered lines");
    if (new Set(base.items).size !== base.items.length) fail(0, "Each line to put in order must be different");
    return base;
  }
  if (!vessels.length || vessels.length > 4) fail(0, "A fill decision needs 1 to 4 vessel: lines");
  if (!pours.length || pours.some((p) => !Number.isInteger(p) || p < 1 || p > 100)) fail(0, 'Write "pours: 5, 1" (the litres each tap gives)');
  if (target.length !== vessels.length || !target.some((x) => x !== null)) fail(0, "target: one level per vessel (- for any), at least one set");
  target.forEach((x, i) => (x !== null && (!Number.isInteger(x) || x < 0 || x > vessels[i]!.capacity) ? fail(0, `target ${i + 1} must fit its vessel`) : null));
  const fill = { vessels, pours, target, spill };
  if (!fillReachable(fill)) fail(0, "These targets can't be reached with these pours");
  return { ...base, fill };
}

// ---- Filling: the toy model, shared by the phone (to show it) and the server (to judge it) ---------------------------
// A move is [vessel, litres]: litres from the tap into that vessel (one of the pour sizes), or 0 to empty it to waste.
// What goes over the brim is spilled; a leaking vessel loses its leak after each pour into it.

export type FillState = { levels: number[]; spilled: number; leaked: number; poured: number };
export function simulateFill(f: FillSpec, moves: [number, number][]): FillState | null {
  const levels = f.vessels.map(() => 0);
  let spilled = 0;
  let leaked = 0;
  let poured = 0;
  for (const [v, l] of moves) {
    const vs = f.vessels[v];
    if (!vs) return null;
    if (l === 0) {
      spilled += levels[v]!;
      levels[v] = 0;
      continue;
    }
    if (!f.pours.includes(l)) return null;
    poured += l;
    levels[v]! += l;
    if (levels[v]! > vs.capacity) {
      spilled += levels[v]! - vs.capacity;
      levels[v] = vs.capacity;
    }
    const lost = Math.min(vs.leak, levels[v]!);
    levels[v]! -= lost;
    leaked += lost;
  }
  return { levels, spilled, leaked, poured };
}
export const fillMet = (f: FillSpec, st: FillState) => st.spilled <= f.spill && f.target.every((t, i) => t === null || st.levels[i] === t);

/** The fewest moves that meet a fill's targets (a breadth-first search over the levels), or null. Used by the tests and
 *  the content checker to prove every fill can be done. */
export function solveFill(f: FillSpec, limit = 40000): [number, number][] | null {
  const key = (l: number[]) => l.join(",");
  const start = { levels: f.vessels.map(() => 0), spilled: 0, leaked: 0, poured: 0 };
  const seen = new Map<string, [number, number][]>([[key(start.levels) + "|0", []]]);
  let frontier: { st: FillState; moves: [number, number][] }[] = [{ st: start, moves: [] }];
  while (frontier.length && seen.size < limit) {
    const next: typeof frontier = [];
    for (const { moves } of frontier)
      for (let v = 0; v < f.vessels.length; v++)
        for (const l of [...f.pours, 0]) {
          const m: [number, number][] = [...moves, [v, l]];
          const st = simulateFill(f, m)!;
          if (st.spilled > f.spill) continue;
          if (fillMet(f, st)) return m;
          const k = key(st.levels) + "|" + st.spilled;
          if (seen.has(k)) continue;
          seen.set(k, m);
          next.push({ st, moves: m });
        }
    frontier = next;
  }
  return null;
}

/** Can each target be reached exactly, pouring into an empty vessel without spilling? (A small search.) */
function fillReachable(f: FillSpec) {
  return f.vessels.every((vs, i) => {
    const t = f.target[i];
    if (t === null || t === 0) return true;
    const seen = new Set<number>([0]);
    let frontier = [0];
    for (let k = 0; k < 60 && frontier.length; k++) {
      const next: number[] = [];
      for (const lvl of frontier)
        for (const p of f.pours) {
          const after = Math.max(0, Math.min(vs.capacity, lvl + p) - vs.leak);
          if (lvl + p > vs.capacity && f.spill === 0) continue;
          if (after === t) return true;
          if (!seen.has(after)) {
            seen.add(after);
            next.push(after);
          }
        }
      frontier = next;
    }
    return false;
  });
}

// ---- Order: the phone sees the lines shuffled, the same way every time for one play -----------------------------------

function rng(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** shown[k] = the right position of the line shown k-th. Never the right order already. */
export function orderShown(n: number, seed: number): number[] {
  const r = rng(seed);
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  if (a.every((x, i) => x === i)) a.push(a.shift()!);
  return a;
}
export const orderSeed = (attempt: number, step: number) => attempt * 97 + step * 13 + 7;

export type Verdict = { correct: boolean; chosen: { text: string; why: string; right: boolean }[]; placed: boolean[] | null; levels: number[] | null; answer: number[]; why: string[] };
/** One decision's answer, judged: a choice (option indexes), a figure, an order (the shown lines' indexes, in the order
 *  given) or a fill (moves as [vessel, litres] pairs, flattened). */
export function judgeCaseStep(step: CaseStep, ans: number[], attempt: number, i: number): Verdict | null {
  const none = { placed: null, levels: null };
  if (step.kind === "choice") {
    if (ans.some((x) => !Number.isInteger(x) || x < 0 || x >= step.options.length)) return null;
    const right = step.options.flatMap((o, k) => (o.correct ? [k] : []));
    const chosen = [...new Set(ans)].sort((x, y) => x - y);
    const correct = chosen.length === right.length && chosen.every((x, k) => x === right[k]);
    return {
      ...none,
      correct,
      chosen: chosen.map((k) => ({ text: step.options[k]!.text, why: step.options[k]!.why, right: step.options[k]!.correct })),
      answer: right,
      why: right.map((k) => step.options[k]!.why),
    };
  }
  if (step.kind === "number") {
    const nb = step.number!;
    const v = ans[0]!;
    const correct = Math.abs(v - nb.answer) <= nb.within + 1e-9;
    const known = nb.wrong.find((w) => Math.abs(w.value - v) < 1e-9);
    return { ...none, correct, chosen: [{ text: `${v}${nb.unit ? ` ${nb.unit}` : ""}`, why: correct ? step.why : (known?.why ?? ""), right: correct }], answer: [nb.answer], why: [step.why] };
  }
  if (step.kind === "order") {
    const shown = orderShown(step.items.length, orderSeed(attempt, i));
    if (ans.length !== shown.length || new Set(ans).size !== ans.length || ans.some((x) => !Number.isInteger(x) || x < 0 || x >= shown.length)) return null;
    const placed = ans.map((k, pos) => shown[k] === pos);
    // the right order, as the indexes of the lines the phone shows
    const answer = shown.map((_, pos) => shown.indexOf(pos));
    return { placed, levels: null, correct: placed.every(Boolean), chosen: [], answer, why: [step.why] };
  }
  const f = step.fill!;
  if (ans.length % 2) return null;
  const moves: [number, number][] = [];
  for (let k = 0; k < ans.length; k += 2) moves.push([ans[k]!, ans[k + 1]!]);
  const st = simulateFill(f, moves);
  if (!st) return null;
  const correct = fillMet(f, st);
  const text = f.vessels.map((v, k) => `${v.label}: ${st.levels[k]} L of ${v.capacity}`).join(", ") + (st.spilled ? `; ${st.spilled} L spilled` : "");
  return { placed: null, levels: st.levels, correct, chosen: [{ text, why: correct ? step.why : st.spilled > f.spill ? "Water went over the top." : "Not the levels asked for.", right: correct }], answer: [], why: [step.why] };
}

/** The lesson checks, on a stage: no health claims in our voice, no prices. */
export function caseProblems(st: CaseStage): string[] {
  const extra = st.steps.flatMap((x) => [x.why, ...x.items, ...(x.number?.wrong.map((w) => w.why) ?? []), ...(x.fill?.vessels.map((v) => v.label) ?? [])]).filter(Boolean);
  const doc = {
    title: st.title,
    summary: st.learnt,
    objectives: [],
    blocks: [...st.brief, ...st.steps.flatMap((x) => x.before), ...extra.map((text) => ({ t: "p", text }))],
    quiz: st.steps.map((x) => ({ q: x.q, critical: x.critical, ref: null, options: x.options, multi: x.multi })),
  } as unknown as LessonDoc;
  return [...claimProblems(doc), ...priceProblems(doc)];
}

/** What the phone receives: no answers, no reasons. The order lines come shuffled for this play. */
export function caseForPlayer(st: CaseStage, attempt = 0) {
  return {
    n: st.n,
    title: st.title,
    learnt: "",
    brief: st.brief,
    steps: st.steps.map((x, i) => ({
      kind: x.kind,
      before: x.before,
      q: x.q,
      role: x.role,
      multi: x.multi,
      critical: x.critical,
      pick: x.options.filter((o) => o.correct).length,
      options: x.options.map((o) => o.text),
      unit: x.number?.unit ?? "",
      items: x.kind === "order" ? orderShown(x.items.length, orderSeed(attempt, i)).map((k) => x.items[k]!) : [],
      fill: x.fill,
      model: x.model,
      scene: x.scene,
    })),
  };
}
export type CaseForPlayer = ReturnType<typeof caseForPlayer>;
