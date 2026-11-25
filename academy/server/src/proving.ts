// Proving Ground: the learner asks for sign-off on a real task; a manager watches it done at work and signs it off in
// HR, point by point (routes/proving.ts). A sign-off completes the task like a passed lesson and earns its Water XP;
// "not yet" keeps the points that weren't seen and the manager's note, and the learner can ask again.
import { observePoints, type Block } from "../../../shared/lesson-format.js";
import { one } from "./db.js";

export type ProvingRow = {
  id: string;
  learner_id: number;
  lesson_id: string;
  version: number;
  state: "requested" | "signed_off" | "not_yet" | "withdrawn";
  requested_at: string;
  checked: { point: string; seen: boolean }[] | null;
  decided_by: string | null;
  decided_at: string | null;
  note: string | null;
};

/** What the learner sees on the task: nothing asked yet, waiting, not yet (and what to work on), or signed off. */
export type ProvingView =
  | { state: "none" }
  | { state: "requested"; at: string }
  | { state: "not_yet"; at: string; by: string; note: string; missed: string[] }
  | { state: "signed_off"; at: string; by: string };

export const pointsOf = (body: { blocks: Block[] }) => observePoints(body.blocks);

export async function provingView(learnerId: number, lessonId: string): Promise<ProvingView> {
  const r = await one<ProvingRow>(
    "select * from proving_signoffs where learner_id = $1 and lesson_id = $2 and state <> 'withdrawn' order by id desc limit 1",
    [learnerId, lessonId],
  );
  if (!r) return { state: "none" };
  if (r.state === "requested") return { state: "requested", at: r.requested_at };
  if (r.state === "signed_off") return { state: "signed_off", at: r.decided_at!, by: r.decided_by ?? "" };
  return { state: "not_yet", at: r.decided_at!, by: r.decided_by ?? "", note: r.note ?? "", missed: (r.checked ?? []).filter((c) => !c.seen).map((c) => c.point) };
}
