// Review of submitted assessments: AI first-marking, the evaluation report and HR confirmation.
//
// submit → review_status 'ai_pending' (AI on and "mark with AI when submitted" switched on)
//        → aiReviewSweep() gives every unmarked written answer a PROVISIONAL AI mark (never
//          replacing a staff mark), recomputes the score and writes the evidence-based report
//        → 'ai_marked' (or 'ai_failed' with the reason, which HR can retry)
//        → HR checks and confirms passed / unsuccessful → 'confirmed'.
// Only HR's confirmation moves the candidate out of "Assessment completed". The AI never
// decides: its marks are provisional and its recommendation is labelled a suggestion.
import type { AiReport, AttemptResult, AutoMark, Blueprint, ManualMark, Paper, PaperItem, Response } from "../../../shared/assess.js";
import { recommendationLabel, stageInfo, type RecommendationId, type StageId } from "../../../shared/stages.js";
import { one, q, tx } from "../db.js";
import { HttpError } from "../http.js";
import { audit } from "../audit.js";
import { aiEnabled, aiError } from "../ai.js";
import { suggestMark, type MarkSuggestion } from "../ai/marking.js";
import { evaluateAttempt, type EvalInput, type EvalItem } from "../ai/assessment.js";
import { expectedNumeric } from "./marking.js";
import { loadAnswers, recompute, type AttemptRow } from "./attempts.js";
import { moveStage } from "../pipeline.js";

type Entry = { auto?: AutoMark | null; manual?: ManualMark };
export type Marking = Record<string, Entry>;
type Answers = Map<number, { response: Response | null }>;

// ---------------------------------------------------------------- pure rules (unit-tested)

export const isWritten = (item: { type: string }) => item.type === "short" || item.type === "long";
export const writtenText = (r: Response | null | undefined) => (r && "text" in r ? r.text : "");
/** A mark a person gave (or confirmed). Marks from before v2 have no source and count as staff marks. */
export const isStaffMark = (m?: ManualMark | null) => !!m && m.source !== "ai";
export const isAiMark = (m?: ManualMark | null) => !!m && m.source === "ai";

/** Written answers with text that nobody (staff or AI) has marked yet. */
export function unmarkedWritten(paper: Paper, answers: Answers, marking: Marking): number[] {
  return paper.items.flatMap((it, idx) => (isWritten(it) && writtenText(answers.get(idx)?.response).trim() && !marking[idx]?.manual ? [idx] : []));
}

/** Answers carrying a provisional AI mark that no person has accepted or changed. */
export const provisionalMarks = (marking: Marking) =>
  Object.entries(marking)
    .filter(([, e]) => isAiMark(e.manual))
    .map(([k]) => Number(k));

/** The stored form of an AI first mark: counted in the score, flagged as provisional, with the suggestion kept. */
export function aiMark(s: MarkSuggestion, at: string): ManualMark {
  return {
    marks: s.marks,
    lookForsHit: s.lookForsFound,
    knockout: s.knockout,
    source: "ai",
    at,
    ai: { marks: s.marks, reasoning: s.reasoning, concerns: s.concerns, lookForsFound: s.lookForsFound, knockout: s.knockout, at },
  };
}

/** Put an AI mark in place, unless the answer already has a mark (staff or AI). Returns null when nothing changes. */
export function withAiMark(marking: Marking, idx: number, mark: ManualMark): Marking | null {
  if (marking[idx]?.manual) return null;
  return { ...marking, [idx]: { ...(marking[idx] ?? {}), manual: mark } };
}

/** A staff mark from the marking form, keeping the AI's earlier suggestion for the record. */
export function staffMark(previous: ManualMark | undefined, m: { marks: number; lookForsHit?: number[]; knockout?: boolean; note?: string }, userId: number, at: string): ManualMark {
  return { ...m, by: userId, at, source: "staff", ...(previous?.ai ? { ai: previous.ai } : {}) };
}

/** HR confirmation: every provisional AI mark becomes a confirmed mark by that person (the AI's suggestion is kept). */
export function confirmMarks(marking: Marking, userId: number, at: string) {
  let converted = 0;
  const out: Marking = {};
  for (const [k, e] of Object.entries(marking)) {
    if (isAiMark(e.manual)) {
      out[k] = { ...e, manual: { ...e.manual!, source: "staff", by: userId, at } };
      converted++;
    } else out[k] = e;
  }
  return { marking: out, converted };
}

export const OUTCOME_STAGE = { passed: "assessment_passed", unsuccessful: "assessment_failed" } as const satisfies Record<string, StageId>;

/** Confirming moves the candidate only while they are at or before the assessment step; a later or closed stage is left alone. */
export function confirmMovesFrom(stage: string) {
  const s = stageInfo(stage);
  return !s || s.phase === "applied" || s.phase === "shortlist" || s.phase === "assessment";
}

/**
 * The score-band recommendation. Uses result.recommendation when marking provides it;
 * otherwise (results saved before v2) works it out from the role's bands the same way:
 * "Strong" also needs the written scenarios at the minimum, and a knock-out is a flag for
 * HR that caps the label at "Needs further review" (it never declines anyone by itself).
 */
export function bandRecommendation(
  result: Pick<AttemptResult, "recommendation" | "overall" | "pendingManual" | "knockouts" | "sections"> | null,
  blueprint: Pick<Blueprint, "pass">,
): RecommendationId | "pending" {
  if (!result) return "pending";
  if (result.recommendation) return result.recommendation;
  if (result.pendingManual > 0 || result.overall == null) return "pending";
  const p = blueprint.pass ?? ({} as Partial<Blueprint["pass"]>);
  const o = result.overall;
  const scen = result.sections.find((s) => s.section === "scenario");
  const scenOk = scen?.pct == null || scen.pct >= (p.scenarioMin ?? 50);
  const band: RecommendationId =
    o >= (p.strong ?? 75) && scenOk
      ? "strong"
      : o >= (p.recommended ?? 65)
        ? "recommended"
        : o >= (p.consider ?? 55)
          ? "consider"
          : o >= (p.review ?? 45)
            ? "review"
            : "not_recommended";
  if (result.knockouts.length && band !== "not_recommended") return "review";
  return band;
}

/** What the confirm dialog pre-selects. "Needs further review" pre-selects nothing: HR has to choose. */
export function suggestedOutcome(rec: string | null | undefined): "passed" | "unsuccessful" | null {
  if (rec === "strong" || rec === "recommended" || rec === "consider") return "passed";
  if (rec === "not_recommended") return "unsuccessful";
  return null;
}

/** What the candidate wrote, chose or typed, as plain text for the AI (and for checking its quotes). */
export function answerAsText(item: PaperItem, resp: Response | null | undefined): string {
  if (!resp) return "";
  const opts = item.body?.options ?? [];
  if ("text" in resp) return resp.text;
  if ("choice" in resp) return opts[resp.choice]?.text ?? "";
  if ("choices" in resp) return resp.choices.map((i) => opts[i]?.text ?? "").filter(Boolean).join("; ");
  if ("order" in resp) return resp.order.map((i, n) => `${n + 1}. ${opts[i]?.text ?? "?"}`).join("\n");
  if ("values" in resp) return resp.values.map((v, i) => (v.trim() ? `${item.parts?.[i]?.label ?? `Part ${i + 1}`}: ${v}` : "")).filter(Boolean).join("\n");
  return "";
}

function correctAnswer(item: PaperItem): string | undefined {
  const b = item.body;
  if (!b) return undefined;
  if (item.type === "mcq" || item.type === "multi") return (b.options ?? []).filter((o) => o.correct).map((o) => o.text).join("; ") || undefined;
  if (item.type === "rank") return (b.options ?? []).map((o, n) => `${n + 1}. ${o.text}`).join("\n") || undefined;
  if (item.type === "numeric") return expectedNumeric(item).map((v, i) => `${item.parts?.[i]?.label ?? `Part ${i + 1}`}: ${v ?? "?"}`).join("\n");
  if (item.type === "formula") return (b.parts ?? []).map((p) => (p as { reference?: string }).reference ?? "").filter(Boolean).join("; ") || undefined;
  return undefined;
}

/** The answers, marks and keys the evaluation needs, in question order. */
export function evaluationItems(paper: Paper, answers: Answers, marking: Marking): EvalItem[] {
  return paper.items.map((it, idx) => {
    const resp = answers.get(idx)?.response ?? null;
    const m = marking[idx] ?? {};
    const written = isWritten(it);
    const text = answerAsText(it, resp);
    const earned = written ? (m.manual ? m.manual.marks : text.trim() ? null : 0) : (m.auto?.marks ?? (resp ? null : 0));
    return {
      n: idx + 1,
      section: paper.sections.find((s) => s.section === it.section)?.title ?? it.section,
      type: it.type,
      competency: it.competency ?? it.body?.competency ?? null,
      topic: it.topic,
      prompt: it.prompt,
      max: it.marks,
      earned,
      markedBy: written ? (m.manual ? (isAiMark(m.manual) ? "ai" : "staff") : null) : m.auto ? "auto" : null,
      answer: text,
      correct: written ? undefined : (m.auto?.correct ?? null),
      knockout: !!(m.auto?.knockout || m.manual?.knockout),
      correctAnswer: written ? undefined : correctAnswer(it),
    };
  });
}

/** Run fn over items with at most `limit` running at once. */
export async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}

// ---------------------------------------------------------------- background AI review

export type ReviewDeps = {
  enabled: () => boolean;
  suggest: (item: PaperItem, answer: string, opts: { ref?: string }) => Promise<MarkSuggestion>;
  evaluate: (input: EvalInput, opts: { ref?: string }) => Promise<Omit<AiReport, "answers">>;
  /** AI calls in flight at once for one test. */
  concurrency: number;
  /** Tests claimed per sweep. */
  batch: number;
};
const DEFAULT_DEPS: ReviewDeps = {
  enabled: aiEnabled,
  suggest: (item, answer, opts) => suggestMark(item, answer, opts),
  evaluate: (input, opts) => evaluateAttempt(input, opts),
  concurrency: 3,
  batch: 3,
};

/** Claim queued tests atomically, so two sweeps never review the same one. A claim older than 15 minutes is stale. */
export async function claimPending(limit = 3): Promise<number[]> {
  const { rows } = await q<{ id: number }>(
    `update attempts set ai_claimed_at = now()
      where id in (select id from attempts
                    where status = 'submitted' and review_status = 'ai_pending'
                      and (ai_claimed_at is null or ai_claimed_at < now() - interval '15 minutes')
                    order by submitted_at nulls last, id limit $1 for update skip locked)
      returning id`,
    [limit],
  );
  return rows.map((r) => r.id);
}

/** Save one AI mark unless the answer has been marked meanwhile (a staff mark always wins). */
async function saveAiMark(attemptId: number, idx: number, mark: ManualMark) {
  const r = await q(
    `update attempts
        set marking = jsonb_set(coalesce(marking, '{}'::jsonb), array[$2::text], coalesce(marking->($2::text), '{}'::jsonb) || jsonb_build_object('manual', $3::jsonb))
      where id = $1 and (marking->($2::text)->'manual') is null`,
    [attemptId, String(idx), JSON.stringify(mark)],
  );
  return (r.rowCount ?? 0) > 0;
}

type ReviewRow = AttemptRow & { role_title: string; vacancy_title: string | null; summary: string | null; duties: string | null; requirements: string | null };

/** Mark and evaluate one claimed test. Never throws: a failure is stored on the test for HR to see and retry. */
export async function reviewAttempt(attemptId: number, deps: Partial<ReviewDeps> = {}): Promise<"marked" | "failed" | "skipped"> {
  const d = { ...DEFAULT_DEPS, ...deps };
  const release = () => q("update attempts set ai_claimed_at = null where id = $1", [attemptId]);
  try {
    const a = await one<ReviewRow>(
      `select a.*, r.title as role_title, v.title as vacancy_title, v.summary, v.duties, v.requirements
         from attempts a join job_roles r on r.id = a.role_id join candidates c on c.id = a.candidate_id
         left join vacancies v on v.id = coalesce(a.vacancy_id, c.vacancy_id)
        where a.id = $1`,
      [attemptId],
    );
    if (!a?.paper || a.status !== "submitted" || a.review_status !== "ai_pending") {
      await release();
      return "skipped";
    }
    const answers = await loadAnswers(attemptId);
    const anyAnswer = a.paper.items.some((it, idx) => answerAsText(it, answers.get(idx)?.response).trim() !== "");
    if (!anyAnswer) {
      await q("update attempts set review_status = 'none', ai_claimed_at = null, ai_report = $2 where id = $1 and review_status = 'ai_pending'", [
        attemptId,
        JSON.stringify({ skipped: "No answers were given, so there was nothing for the AI to review.", at: new Date().toISOString() }),
      ]);
      return "skipped";
    }

    // 1. provisional marks for written answers nobody has marked yet
    const todo = unmarkedWritten(a.paper, answers, a.marking ?? {});
    let firstError: unknown = null;
    let saved = 0;
    await mapLimit(todo, d.concurrency, async (idx) => {
      if (firstError) return;
      try {
        const s = await d.suggest(a.paper!.items[idx], writtenText(answers.get(idx)?.response), { ref: `attempt:${attemptId}:${idx}` });
        if (await saveAiMark(attemptId, idx, aiMark(s, new Date().toISOString()))) saved++;
      } catch (e) {
        firstError ??= e;
      }
    });
    if (firstError) throw firstError;

    // 2. fresh score, then the whole-test evaluation
    const fresh = await recompute(attemptId);
    if (!fresh) throw new Error("The test has no paper");
    const result = fresh.result;
    const band = bandRecommendation(result, a.blueprint);
    const input: EvalInput = {
      role: a.role_title,
      vacancy: a.vacancy_title ? { title: a.vacancy_title, summary: a.summary, duties: a.duties, requirements: a.requirements } : null,
      mode: a.mode,
      overall: result.overall,
      sections: result.sections.map((s) => ({ title: s.title, pct: s.pct, weight: s.weight })),
      competencies: (result.competencies ?? []).map((c) => ({ competency: c.competency, pct: c.pct })),
      knockouts: result.knockouts.map((k) => `Q${k.qidx + 1}: ${k.reason}`),
      scoreRecommendation: band === "pending" ? "not final" : recommendationLabel(band),
      integrity: { major: result.integrity.major, minor: result.integrity.minor, pastedChars: result.integrity.pastedChars, offlineSeconds: result.integrity.offlineSeconds },
      items: evaluationItems(a.paper, answers, fresh.marking),
    };
    const report = await d.evaluate(input, { ref: `attempt:${attemptId}` });
    const perAnswer = a.paper.items.flatMap((it, idx) => {
      const ai = fresh.marking[idx]?.manual?.ai;
      return ai ? [{ idx, suggestedMarks: ai.marks, max: it.marks, reasoning: ai.reasoning, concerns: ai.concerns }] : [];
    });
    const full: AiReport = { ...report, answers: perAnswer };
    await q(
      `update attempts set ai_report = $2, ai_claimed_at = null,
              review_status = case when review_status = 'ai_pending' then 'ai_marked' else review_status end
        where id = $1`,
      [attemptId, JSON.stringify(full)],
    );
    await audit(null, "test.ai_marked", "attempt", attemptId, { marked: saved, recommendation: full.recommendation });
    return "marked";
  } catch (e) {
    const message = e instanceof HttpError ? e.message : aiError(e).message;
    console.warn(`AI review of test #${attemptId} failed: ${message}`);
    await q(
      `update attempts set ai_claimed_at = null,
              ai_report = case when review_status = 'ai_pending'
                then jsonb_build_object('error', $2::text, 'at', now())
                     || case when ai_report ? 'summary' then jsonb_build_object('previous', ai_report)
                             when ai_report ? 'previous' then jsonb_build_object('previous', ai_report->'previous')
                             else '{}'::jsonb end
                else ai_report end,
              review_status = case when review_status = 'ai_pending' then 'ai_failed' else review_status end
        where id = $1`,
      [attemptId, message],
    ).catch((err) => console.error("Could not record the AI review failure", (err as Error).message));
    return "failed";
  }
}

/** Runs every 30 seconds (server/src/index.ts). Does nothing when AI is off. */
export async function aiReviewSweep(deps: Partial<ReviewDeps> = {}) {
  const d = { ...DEFAULT_DEPS, ...deps };
  if (!d.enabled()) return 0;
  const ids = await claimPending(d.batch);
  for (const id of ids) await reviewAttempt(id, d);
  return ids.length;
}

/** Queue (or re-queue) the AI review of a submitted test. */
export async function queueAiReview(attemptId: number) {
  const a = await one<{ status: string; review_status: string }>("select status, review_status from attempts where id = $1", [attemptId]);
  if (!a) throw new HttpError(404, "Test not found");
  if (a.status !== "submitted") throw new HttpError(409, "The AI can only review a submitted test.");
  if (a.review_status === "confirmed") throw new HttpError(409, "This result has been confirmed. Undo the confirmation first if it needs another review.");
  if (a.review_status === "ai_pending") return false;
  await q("update attempts set review_status = 'ai_pending', ai_claimed_at = null where id = $1 and review_status <> 'confirmed'", [attemptId]);
  return true;
}

// ---------------------------------------------------------------- HR confirmation

export type ConfirmResult = { stage: string | null; moved: boolean; converted: number };

/** HR confirms the result. Needs every written answer marked; turns provisional AI marks into confirmed ones; moves the stage. */
export async function confirmAttempt(
  attemptId: number,
  o: { userId: number; outcome: "passed" | "unsuccessful"; note?: string | null; disqualify?: { byName: string; note: string | null } },
): Promise<ConfirmResult> {
  await recompute(attemptId);
  const out = await tx(async (c) => {
    const a = (await c.query<AttemptRow>("select * from attempts where id = $1 for update", [attemptId])).rows[0];
    if (!a) throw new HttpError(404, "Test not found");
    if (a.status !== "submitted" || !a.paper) throw new HttpError(409, "Only a submitted test can be confirmed.");
    if (a.review_status === "confirmed") throw new HttpError(409, "This result has already been confirmed.");
    // text went into an answer without being typed: HR looks at it (and decides) before any result stands
    if (a.integrity_check && !a.integrity_check.decision && !o.disqualify) throw new HttpError(409, "Check the flagged answer first.");
    const answers = await loadAnswers(attemptId, c);
    const left = o.disqualify ? [] : unmarkedWritten(a.paper, answers, a.marking ?? {});
    if (left.length) throw new HttpError(400, `${left.length} written answer${left.length === 1 ? "" : "s"} still need${left.length === 1 ? "s" : ""} a mark (Q${left.map((i) => i + 1).join(", Q")}).`);
    if (o.disqualify) {
      if (!a.integrity_check) throw new HttpError(409, "Nothing on this test needs checking.");
      await c.query("update attempts set integrity_check = integrity_check || $2::jsonb where id = $1", [
        attemptId,
        JSON.stringify({ decision: "disqualified", by: o.userId, byName: o.disqualify.byName, decidedAt: new Date().toISOString(), note: o.disqualify.note }),
      ]);
    }
    const at = new Date().toISOString();
    const { marking, converted } = confirmMarks(a.marking ?? {}, o.userId, at);
    const note = (o.note ?? "").trim() || null;
    await c.query(
      `update attempts set marking = $2, review_status = 'confirmed', outcome = $3, confirmed_by = $4, confirmed_at = now(), confirm_note = $5,
              marked_by = $4, marked_at = now(), ai_claimed_at = null
        where id = $1`,
      [attemptId, JSON.stringify(marking), o.outcome, o.userId, note],
    );
    const cur = (await c.query<{ stage: string }>("select stage from candidates where id = $1", [a.candidate_id])).rows[0]?.stage ?? null;
    let stage: string | null = cur;
    if (cur !== null && confirmMovesFrom(cur)) {
      const label = o.outcome === "passed" ? "passed" : "unsuccessful";
      stage = await moveStage(a.candidate_id, OUTCOME_STAGE[o.outcome], {
        by: o.userId,
        client: c,
        note: `Assessment #${attemptId} confirmed as ${label}${note ? `: ${note}` : ""}`,
      });
    }
    return { stage, moved: stage !== cur, converted };
  });
  await recompute(attemptId);
  return out;
}

/** Undo a confirmation (senior roles; the reason goes to the audit log and stage history). */
export async function undoConfirm(attemptId: number, o: { userId: number; reason: string }) {
  return tx(async (c) => {
    const a = (await c.query<AttemptRow>("select * from attempts where id = $1 for update", [attemptId])).rows[0];
    if (!a) throw new HttpError(404, "Test not found");
    if (a.review_status !== "confirmed") throw new HttpError(409, "This result isn't confirmed.");
    const back = a.ai_report && "summary" in a.ai_report ? "ai_marked" : "none";
    // undoing a disqualification puts the flagged answer back to be checked
    await c.query(
      `update attempts set review_status = $2, outcome = null, confirmed_by = null, confirmed_at = null, confirm_note = null,
              integrity_check = case when integrity_check->>'decision' = 'disqualified'
                                     then integrity_check - 'decision' - 'by' - 'byName' - 'decidedAt' - 'note' else integrity_check end
        where id = $1`,
      [attemptId, back],
    );
    const cur = (await c.query<{ stage: string }>("select stage from candidates where id = $1", [a.candidate_id])).rows[0]?.stage ?? null;
    let stage: string | null = cur;
    if (cur === "assessment_passed" || cur === "assessment_failed")
      stage = await moveStage(a.candidate_id, "assessment_completed", { by: o.userId, client: c, note: `Assessment #${attemptId} confirmation undone: ${o.reason}` });
    return { previousOutcome: a.outcome, reviewStatus: back, stage };
  });
}
