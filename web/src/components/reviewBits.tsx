// Small shared pieces for assessment review screens: review-status and recommendation badges.
import { recommendationLabel, recommendationTone } from "@shared/stages";
import { Badge, type Tone } from "../ui";

export type ReviewStatus = "none" | "ai_pending" | "ai_marked" | "ai_failed" | "confirmed";

export const REVIEW_LABEL: Record<ReviewStatus, string> = {
  none: "Awaiting review",
  ai_pending: "AI marking queued",
  ai_marked: "AI-marked: to confirm",
  ai_failed: "AI review failed",
  confirmed: "Confirmed",
};
export const REVIEW_TONE: Record<ReviewStatus, Tone> = { none: "warn", ai_pending: "violet", ai_marked: "warn", ai_failed: "bad", confirmed: "good" };

export function ReviewBadge({ status, outcome }: { status?: string | null; outcome?: string | null }) {
  const s = (status ?? "none") as ReviewStatus;
  if (s === "confirmed" && outcome) return <Badge tone={outcome === "passed" ? "good" : "bad"}>{outcome === "passed" ? "Passed" : "Unsuccessful"}</Badge>;
  return <Badge tone={REVIEW_TONE[s] ?? "dim"}>{REVIEW_LABEL[s] ?? s}</Badge>;
}

/** Recommendation badge. `ai` marks it as the AI's suggestion so nobody mistakes it for a decision. */
export function RecBadge({ id, ai }: { id?: string | null; ai?: boolean }) {
  if (!id) return null;
  if (id === "pending") return <Badge tone="dim">{ai ? "AI suggestion pending" : "Marking in progress"}</Badge>;
  return (
    <Badge tone={recommendationTone(id)}>
      {ai ? "AI suggestion: " : ""}
      {recommendationLabel(id)}
    </Badge>
  );
}
