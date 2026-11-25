import { DEFAULT_MARKS, type Blueprint, type BlueprintSection, type CandidateItem, type Paper, type PaperItem, type QuestionBody, type Response, type Section } from "../../../shared/assess.js";
import { buildSheet, formatParam } from "../../../shared/sheet.js";
import { makeRng, type Rng } from "../../../shared/rng.js";
import { q } from "../db.js";
import { shareOut } from "./marking.js";
import { MINUTES_PER } from "./templates.js";
import { countOf } from "../../../shared/words.js";

export { DEFAULT_MARKS };

export function marksFor(body: QuestionBody): number {
  if (typeof body.marks === "number" && body.marks > 0) return body.marks;
  if (body.type === "numeric" || body.type === "formula") return Math.max(1, body.parts?.length ?? 1);
  return DEFAULT_MARKS[body.type] ?? 1;
}

function drawParams(body: QuestionBody, rng: Rng) {
  const out: Record<string, number | string> = {};
  for (const [name, spec] of Object.entries(body.params ?? {})) {
    if ("choices" in spec) out[name] = rng.pick(spec.choices);
    else {
      const step = spec.step ?? 1;
      const n = Math.floor((spec.max - spec.min) / step);
      const v = spec.min + rng.int(0, Math.max(0, n)) * step;
      out[name] = Math.round(v * 1e6) / 1e6;
    }
  }
  return out;
}

export function fillPrompt(body: QuestionBody, params: Record<string, number | string>) {
  return body.prompt.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (m, name) => {
    if (!(name in params)) return m;
    const spec = body.params?.[name];
    return formatParam(params[name], spec?.format);
  });
}

/** Turn a stored question into the version one candidate sees. */
export function instantiate(qid: number, body: QuestionBody, seed: number): PaperItem {
  const rng = makeRng(seed);
  const item: PaperItem = {
    qid,
    key: body.key,
    section: body.section,
    type: body.type,
    topic: body.topic,
    difficulty: body.difficulty,
    competency: body.competency?.trim() || "Unassigned",
    scope: body.scope ?? "role",
    prompt: body.prompt,
    marks: marksFor(body),
    seed,
    body,
  };
  if (body.type === "mcq" || body.type === "multi") {
    item.options = rng.shuffle((body.options ?? []).map((o, i) => ({ text: o.text, i })));
  }
  if (body.type === "rank") {
    // stored in the right order, so never show it that way
    const base = (body.options ?? []).map((o, i) => ({ text: o.text, i }));
    const inOrder = (arr: { i: number }[]) => arr.length > 1 && arr.every((o, k) => o.i === k);
    let shown = rng.shuffle(base);
    for (let t = 0; t < 6 && inOrder(shown); t++) shown = rng.shuffle(base);
    item.options = inOrder(shown) ? shown.reverse() : shown;
  }
  if (body.type === "numeric") {
    item.params = drawParams(body, rng);
    item.prompt = fillPrompt(body, item.params);
    item.parts = (body.parts ?? []).map((p) => {
      const np = p as { label: string; unit?: string; kind?: "number" | "choice"; choices?: string[] };
      return { label: np.label, unit: np.unit, kind: np.kind, choices: np.choices };
    });
  }
  if (body.type === "formula" && body.sheet) {
    item.sheet = buildSheet(body.sheet, seed);
    item.parts = (body.parts ?? []).map((p) => ({ label: p.label, percent: (p as { percent?: boolean }).percent }));
  }
  return item;
}

/**
 * Pick `count` questions so topics are spread and no single question turns up on nearly every paper.
 * 1. A topic's expected number of questions grows with the square root of its size: big topics still give more
 *    questions, but a topic with one question is not handed a place on every paper.
 * 2. No question's chance of being drawn goes above the higher of the plain chance (count ÷ pool size) and
 *    min(1.5 × plain chance, 50%); anything above that is shared among the others.
 * 3. Systematic sampling over the pool laid out topic by topic (topics and questions shuffled) then draws exactly
 *    `count` questions with those chances, and never takes two from a topic whose share is below one.
 */
export function spreadPick<T extends { topic: string }>(pool: T[], count: number, rng: Rng): T[] {
  if (count <= 0 || !pool.length) return [];
  if (count >= pool.length) return rng.shuffle(pool);
  const byTopic = new Map<string, T[]>();
  for (const it of pool) {
    const arr = byTopic.get(it.topic) ?? [];
    arr.push(it);
    byTopic.set(it.topic, arr);
  }
  const topics = rng.shuffle(Array.from(byTopic.keys()));
  const rootSum = topics.reduce((n, t) => n + Math.sqrt(byTopic.get(t)!.length), 0);
  const layout: { it: T; p: number }[] = [];
  for (const t of topics) {
    const items = byTopic.get(t)!;
    const each = (count * Math.sqrt(items.length)) / rootSum / items.length;
    for (const it of rng.shuffle(items)) layout.push({ it, p: each });
  }
  const plain = count / pool.length;
  capChances(layout, Math.max(plain, Math.min(1.5 * plain, 0.5)));

  const out: T[] = [];
  const taken = new Set<number>();
  let point = rng.next();
  let cum = 0;
  layout.forEach((x, k) => {
    cum += x.p;
    if (out.length < count && point < cum - 1e-9) {
      out.push(x.it);
      taken.add(k);
      point += 1;
    }
  });
  // rounding can leave the last point just past the end: top up from what is left
  for (let k = 0; out.length < count && k < layout.length; k++) if (!taken.has(k)) out.push(layout[k].it);
  return out;
}

/** Lower any chance above `cap` to the cap and share the excess among the rest in proportion (the total stays the same). */
function capChances(xs: { p: number }[], cap: number) {
  for (let round = 0; round < 60; round++) {
    let excess = 0;
    for (const x of xs)
      if (x.p > cap) {
        excess += x.p - cap;
        x.p = cap;
      }
    if (excess < 1e-12) return;
    const room = xs.reduce((n, x) => n + (x.p < cap ? x.p : 0), 0);
    if (room <= 0) return;
    for (const x of xs) if (x.p < cap) x.p += (excess * x.p) / room;
  }
}

/** Within a section: multiple choice first (quick to answer), then everything else, and the long written scenarios
 *  at the end (the owner, 21 Oct 2026); each group in random order. */
export function orderSection<T extends { type: string }>(picked: T[], rng: Rng): T[] {
  const first = picked.filter((r) => r.type === "mcq" || r.type === "multi");
  const last = picked.filter((r) => r.type === "long");
  const rest = picked.filter((r) => !first.includes(r) && !last.includes(r));
  return [...rng.shuffle(first), ...rng.shuffle(rest), ...rng.shuffle(last)];
}

/** Written scenarios: half long answers and half short where the bank allows, so no candidate gets far more writing
 *  than another in the same time. */
export function halfLong<T extends { topic: string; type: string }>(pool: T[], count: number, rng: Rng): T[] {
  const long = pool.filter((r) => r.type === "long");
  const rest = pool.filter((r) => r.type !== "long");
  const nLong = Math.min(long.length, Math.max(Math.ceil(count / 2), count - rest.length));
  return [...spreadPick(long, nLong, rng), ...spreadPick(rest, count - nLong, rng)];
}

/** A question in the bank as drawing needs it. */
export type PoolRow = { id: number; body: QuestionBody; topic: string; section: Section; type: string; scope?: string; stage?: string; status?: string; roles?: string[] };

/** Which questions a role's papers come from: active, meant for assessments, and either general (any role) or the role's own. */
export const POOL_WHERE = "status = 'active' and stage = 'assessment' and audience = 'candidate' and (scope = 'general' or $1 = any(roles))";

/** The same rule as POOL_WHERE, for rows already in memory. */
export function inPool(r: PoolRow, roleSlug: string) {
  return (
    (r.status ?? "active") === "active" &&
    (r.stage ?? "assessment") === "assessment" &&
    (r.body?.audience ?? "candidate") === "candidate" &&
    (r.scope === "general" || (r.roles ?? r.body.roles ?? []).includes(roleSlug))
  );
}

export async function loadPool(roleSlug: string) {
  const { rows } = await q<PoolRow>(`select id, body, topic, section, type, scope, stage, status, roles from questions where ${POOL_WHERE} order by id`, [roleSlug]);
  return rows;
}

/** How many questions a role can draw from, per section (for setup warnings and before issuing a test). */
export async function poolCounts(roleSlug: string) {
  const { rows } = await q<{ section: Section; n: number }>(`select section, count(*)::int as n from questions where ${POOL_WHERE} group by section`, [roleSlug]);
  const by: Record<Section, number> = { quick: 0, calc: 0, scenario: 0 };
  for (const r of rows) by[r.section] = r.n;
  return { ...by, total: by.quick + by.calc + by.scenario };
}

/** Draw a paper from questions already loaded (pure, so it can be tested without a database). */
export function drawFromPool(rows: PoolRow[], roleSlug: string, blueprint: Blueprint, seed: number): Paper {
  const pool = rows.filter((r) => inPool(r, roleSlug)).sort((a, b) => a.id - b.id);
  const rng = makeRng(seed);
  const items: PaperItem[] = [];
  const shortfall: string[] = [];
  for (const s of blueprint.sections) {
    if (s.count <= 0) continue;
    const inSection = pool.filter((r) => r.section === s.section);
    const picked = s.section === "scenario" ? halfLong(inSection, s.count, rng) : spreadPick(inSection, s.count, rng);
    if (picked.length < s.count) shortfall.push(`${s.title}: only ${picked.length} of ${s.count} available`);
    for (const r of orderSection(picked, rng)) items.push(instantiate(r.id, r.body, rng.int(1, 2 ** 31 - 1)));
  }
  return { items, sections: blueprint.sections, drawnAt: new Date().toISOString(), shortfall: shortfall.length ? shortfall : undefined };
}

export async function drawPaper(roleSlug: string, blueprint: Blueprint, seed: number): Promise<Paper> {
  return drawFromPool(await loadPool(roleSlug), roleSlug, blueprint, seed);
}

/**
 * The sections of a template paper, from its own questions rather than the role's full paper: how many questions,
 * a weight that is the section's share of the paper's marks (every mark counts the same, so a few answers can't
 * outweigh the rest), and suggested minutes that share out the template's own length by how long its questions take.
 */
export function templateSections(items: Pick<PaperItem, "section" | "type" | "marks">[], base: BlueprintSection[], durationMin: number): BlueprintSection[] {
  const present = base
    .map((s) => ({ s, items: items.filter((it) => it.section === s.section) }))
    .filter((x) => x.items.length > 0);
  const weights = shareOut(present.map((x) => x.items.reduce((n, it) => n + it.marks, 0)), 100);
  const minutes = shareOut(present.map((x) => x.items.reduce((n, it) => n + (MINUTES_PER[it.type] ?? 1.5), 0)), Math.max(durationMin, present.length), 1);
  return present.map((x, i) => ({ ...x.s, count: x.items.length, weight: weights[i], suggestedMin: minutes[i] }));
}

/** A paper made from a fixed list of questions (an approved assessment template), grouped in blueprint section order. */
export async function paperFromQuestionIds(ids: number[], blueprint: Blueprint, seed: number, durationMin = blueprint.durationMin): Promise<Paper> {
  const { rows } = await q<{ id: number; body: QuestionBody; section: Section }>(
    "select id, body, section from questions where id = any($1::int[]) and status <> 'retired'",
    [ids],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
  const rng = makeRng(seed);
  const items: PaperItem[] = [];
  // HR chose the order, so keep it; instantiate() sets competency, marks and the shuffled options
  for (const s of blueprint.sections) for (const r of ordered.filter((x) => x.section === s.section)) items.push(instantiate(r.id, r.body, rng.int(1, 2 ** 31 - 1)));
  const sections = templateSections(items, blueprint.sections, durationMin);
  const missing = ids.length - ordered.length;
  return { items, sections, drawnAt: new Date().toISOString(), shortfall: missing ? [`${countOf(missing, "question")} in the template ${missing === 1 ? "is" : "are"} no longer available`] : undefined };
}

/** Strip everything a candidate must not see. Options are numbered in the order shown, so the payload gives nothing
 *  away (in the seeded banks the correct option is always stored first, and ranking items are stored in the right order). */
export function candidateView(paper: Paper): { sections: { section: Section; title: string; count: number; suggestedMin: number }[]; items: CandidateItem[] } {
  return {
    sections: paper.sections.map((s) => ({ section: s.section, title: s.title, count: s.count, suggestedMin: s.suggestedMin })),
    items: paper.items.map((it, idx) => ({
      idx,
      section: it.section,
      type: it.type,
      prompt: it.prompt,
      marks: it.marks,
      options: it.options?.map((o, k) => ({ text: o.text, id: k })),
      parts: it.parts?.map((p) => ({ label: p.label, unit: p.unit, kind: p.kind, choices: p.choices })),
      sheet: it.sheet,
    })),
  };
}

/** A stored answer (original option indexes) as the candidate's page knows it (positions in the shown order). */
export function toShown(item: PaperItem, r: Response | null): Response | null {
  if (!r || !item.options) return r;
  const pos = (i: number) => item.options!.findIndex((o) => o.i === i);
  if ("choice" in r) return { choice: pos(r.choice) };
  if ("choices" in r) return { choices: r.choices.map(pos).filter((k) => k >= 0) };
  if ("order" in r) return { order: r.order.map(pos).filter((k) => k >= 0) };
  return r;
}

/** The candidate's answer (positions in the shown order) as stored for marking (original option indexes).
 *  Returns undefined when the answer does not fit the question. */
export function fromShown(item: PaperItem, r: Response | null): Response | null | undefined {
  if (!r) return r;
  const n = item.options?.length ?? 0;
  const orig = (k: number) => (Number.isInteger(k) && k >= 0 && k < n ? item.options![k].i : undefined);
  switch (item.type) {
    case "mcq": {
      if (!("choice" in r)) return undefined;
      const i = orig(r.choice);
      return i === undefined ? undefined : { choice: i };
    }
    case "multi": {
      if (!("choices" in r)) return undefined;
      const out = Array.from(new Set(r.choices)).map(orig);
      return out.some((i) => i === undefined) ? undefined : { choices: out as number[] };
    }
    case "rank": {
      if (!("order" in r) || r.order.length !== n || new Set(r.order).size !== n) return undefined;
      const out = r.order.map(orig);
      return out.some((i) => i === undefined) ? undefined : { order: out as number[] };
    }
    case "numeric":
    case "formula":
      return "values" in r ? r : undefined;
    default:
      return "text" in r ? r : undefined;
  }
}
