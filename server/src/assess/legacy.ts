// Results saved by the first version have no recommendation, only its one-word decision
// ("Not suitable", "Decline — knock-out"), so lists and badges showed old labels next to the
// new ones. Once at startup they get the recommendation from their score bands, exactly as the
// results page works it out (bandRecommendation): scores and marks are not touched, and the old
// word is kept as legacyDecision so screens can say the label was worked out afterwards.
import type { AttemptResult, Blueprint } from "../../../shared/assess.js";
import { q } from "../db.js";
import { DECISION_FOR } from "./marking.js";
import { bandRecommendation } from "./review.js";

export type UpgradedResult = AttemptResult & { legacyDecision?: string };

/** The v2 labels for a first-version result, or null when it already has them (or there is no result). */
export function upgradeLegacyResult(result: AttemptResult | null, blueprint: Pick<Blueprint, "pass"> | null): UpgradedResult | null {
  if (!result || result.recommendation) return null;
  const rec = bandRecommendation(
    { ...result, knockouts: result.knockouts ?? [], sections: result.sections ?? [], pendingManual: Number(result.pendingManual ?? 0) },
    blueprint ?? ({} as Pick<Blueprint, "pass">),
  );
  return { ...result, recommendation: rec, decision: DECISION_FOR[rec], legacyDecision: result.decision };
}

/** Give every first-version result its recommendation. Safe to run on every start: it only touches results without one. */
export async function upgradeLegacyResults() {
  const { rows } = await q<{ id: number; result: AttemptResult; blueprint: Blueprint | null }>(
    "select id, result, blueprint from attempts where result is not null and jsonb_typeof(result) = 'object' and not (result ? 'recommendation')",
  );
  let n = 0;
  for (const r of rows) {
    const next = upgradeLegacyResult(r.result, r.blueprint);
    if (!next) continue;
    const u = await q("update attempts set result = $2 where id = $1 and not (result ? 'recommendation')", [r.id, JSON.stringify(next)]);
    n += u.rowCount ?? 0;
  }
  if (n) console.log(`Gave ${n} assessment result${n === 1 ? "" : "s"} from the first version a recommendation label`);
  return n;
}
