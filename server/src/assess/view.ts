// Staff-facing view of one drawn question: the candidate's version plus the marking key.
import type { PaperItem, Response } from "../../../shared/assess.js";
import { expectedNumeric, isFullOrder } from "./marking.js";
import { evaluate } from "../../../shared/sheet.js";

/** What staff see for an ordering question: the right order, the order it was shown in, and the candidate's order. */
export type RankReview = {
  correct: { i: number; text: string; why?: string }[];
  shown: number[];
  candidate: { i: number; text: string; position: number; correctPosition: number }[] | null;
};

/** `response` (optional) is the candidate's saved answer; for ordering questions it fills in rank.candidate. */
export function reviewItem(item: PaperItem, response?: Response | null) {
  const body = item.body!;
  const out: Record<string, unknown> = {
    key: item.key,
    section: item.section,
    type: item.type,
    topic: item.topic,
    difficulty: item.difficulty,
    competency: item.competency ?? (body.competency?.trim() || "Unassigned"),
    scope: item.scope ?? body.scope ?? "role",
    prompt: item.prompt,
    marks: item.marks,
    options: item.options?.map((o) => ({ ...body.options?.[o.i], i: o.i })),
    parts: item.parts,
    sheet: item.sheet,
    modelAnswer: body.modelAnswer,
    lookFors: body.lookFors,
    redFlags: body.redFlags,
    knockoutRule: body.knockoutRule,
    bluff: body.bluff,
    source: body.source,
  };
  if (item.type === "numeric") out.expected = expectedNumeric(item);
  if (item.type === "formula") {
    out.references = (body.parts ?? []).map((p) => {
      const ref = (p as { reference: string }).reference;
      const r = evaluate(ref, item.sheet!);
      return { reference: ref, value: r.ok ? r.value : null };
    });
  }
  if (item.type === "rank") {
    const opts = body.options ?? [];
    const order = response && "order" in response ? response.order : null;
    const rank: RankReview = {
      correct: opts.map((o, i) => ({ i, text: o.text, why: o.why })),
      shown: (item.options ?? []).map((o) => o.i),
      candidate: isFullOrder(order, opts.length) ? order.map((i, k) => ({ i, text: opts[i].text, position: k + 1, correctPosition: i + 1 })) : null,
    };
    out.rank = rank;
  }
  return out;
}
