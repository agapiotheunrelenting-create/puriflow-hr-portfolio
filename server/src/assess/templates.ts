// Assessment templates: a fixed, approved list of questions for a role or vacancy.
// The candidate's paper is drawn from the list when the code is issued (paperFromQuestionIds),
// grouped by section in the same order HR sees in the editor.
import type { Blueprint, Section } from "../../../shared/assess.js";
import { makeRng } from "../../../shared/rng.js";

export const SECTION_ORDER: Section[] = ["quick", "calc", "scenario"];

/** Rough minutes a candidate needs per question type (matches the time hints in the test). */
export const MINUTES_PER: Record<string, number> = { mcq: 0.75, multi: 1, rank: 1.5, numeric: 1.5, formula: 2, short: 3, long: 5 };

/** Suggested test length for a set of questions by type alone, rounded up to 5 minutes (at least 10). */
export function estimateMinutes(types: string[]) {
  const m = types.reduce((s, t) => s + (MINUTES_PER[t] ?? 1.5), 0);
  return Math.max(10, Math.ceil(m / 5) * 5);
}

/** Minutes per question in each section at the role's own pace, scaled so the role's standard paper takes its time allowed. */
export function sectionPace(blueprint?: Pick<Blueprint, "sections" | "durationMin"> | null): Partial<Record<string, number>> {
  const secs = (blueprint?.sections ?? []).filter((s) => s.count > 0 && s.suggestedMin > 0);
  const total = secs.reduce((n, s) => n + s.suggestedMin, 0);
  if (!total) return {};
  const scale = (blueprint?.durationMin || total) / total;
  return Object.fromEntries(secs.map((s) => [s.section, (s.suggestedMin / s.count) * scale]));
}

/**
 * The one time suggestion for a template, used when it is built and on its page. Questions take the
 * role's own pace for their section, so a template the size of the role's standard paper gets exactly
 * the role's time (what the candidate rules and Settings › Roles say); sections the role's paper
 * doesn't have fall back to the per-type estimate. Rounded up to 5 minutes, at least 10.
 */
export function suggestMinutes(questions: { type: string; section: string }[], blueprint?: Pick<Blueprint, "sections" | "durationMin"> | null) {
  const pace = sectionPace(blueprint);
  const m = questions.reduce((s, x) => s + (pace[x.section] ?? MINUTES_PER[x.type] ?? 1.5), 0);
  return Math.max(10, Math.ceil(m / 5 - 1e-9) * 5);
}

/** Keep HR's order inside each section, with sections in paper order (quick → calc → scenario). Unknown ids are dropped. */
export function inSectionOrder(ids: number[], rows: { id: number; section: string }[]): number[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const seen = new Set<number>();
  const known = ids.filter((id) => byId.has(id) && !seen.has(id) && seen.add(id));
  return SECTION_ORDER.flatMap((s) => known.filter((id) => byId.get(id)!.section === s));
}

export type BankRow = { id: number; section: string; type: string; topic: string; competency: string | null; scope: string | null };

/**
 * "Build from the bank" (no AI): a fair spread for each section. Questions are grouped by
 * competency (or topic when a question has none) and taken in turn from each group, so one
 * competency can't crowd out the others. Focus competencies get two turns per round.
 */
export function pickFromBank(pool: BankRow[], targets: Partial<Record<Section, number>>, seed: number, focus: string[] = []) {
  const rng = makeRng(seed);
  const ids: number[] = [];
  const shortfall: string[] = [];
  const focusSet = new Set(focus);
  for (const section of SECTION_ORDER) {
    const want = Math.max(0, Math.floor(targets[section] ?? 0));
    if (!want) continue;
    const groups = new Map<string, BankRow[]>();
    for (const r of rng.shuffle(pool.filter((p) => p.section === section))) {
      const k = r.competency || `topic:${r.topic}`;
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    // focus groups first, the rest in random order
    const keys = rng.shuffle(Array.from(groups.keys())).sort((a, b) => Number(focusSet.has(b)) - Number(focusSet.has(a)));
    const picked: number[] = [];
    while (picked.length < want && keys.some((k) => groups.get(k)!.length)) {
      for (const k of keys) {
        const turns = focusSet.has(k) ? 2 : 1;
        for (let t = 0; t < turns && picked.length < want; t++) {
          const next = groups.get(k)!.shift();
          if (next) picked.push(next.id);
        }
      }
    }
    if (picked.length < want) shortfall.push(`${SECTION_LABEL[section]}: only ${picked.length} of ${want} available`);
    ids.push(...picked);
  }
  return { ids, shortfall };
}

export const SECTION_LABEL: Record<Section, string> = { quick: "Quick checks", calc: "Calculations", scenario: "Written scenarios" };
