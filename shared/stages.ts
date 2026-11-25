// Recruitment pipeline. Every candidate has exactly one current stage; every
// change is kept in candidate_stage_history. Stages are grouped into phases so
// the board stays readable (one column per phase, the exact stage on each card).

export type Tone = "good" | "warn" | "bad" | "info" | "dim" | "violet";

export const PHASES = [
  { id: "applied", label: "Applied" },
  { id: "shortlist", label: "Shortlisted" },
  { id: "assessment", label: "Assessment" },
  { id: "interview", label: "Interview" },
  { id: "checks", label: "Checks & decision" },
  { id: "offer", label: "Offer" },
  { id: "hired", label: "Hired" },
  { id: "closed", label: "Closed" },
] as const;
export type PhaseId = (typeof PHASES)[number]["id"];

export const STAGES = [
  { id: "new", label: "New application", phase: "applied", tone: "info", next: "Screen the CV" },
  { id: "screening", label: "CV screening", phase: "applied", tone: "info", next: "Finish screening: shortlist or decline" },
  { id: "review", label: "Under review", phase: "applied", tone: "info", next: "Decide: shortlist or decline" },
  { id: "shortlisted", label: "Shortlisted", phase: "shortlist", tone: "violet", next: "Send the assessment" },
  { id: "assessment_sent", label: "Assessment sent", phase: "assessment", tone: "violet", next: "Waiting for the candidate to start" },
  { id: "assessment_in_progress", label: "Assessment in progress", phase: "assessment", tone: "violet", next: "Candidate is writing now" },
  { id: "assessment_completed", label: "Assessment completed", phase: "assessment", tone: "warn", next: "Review and confirm the results" },
  { id: "assessment_passed", label: "Assessment passed", phase: "assessment", tone: "good", next: "Schedule the interview" },
  { id: "assessment_failed", label: "Assessment unsuccessful", phase: "assessment", tone: "bad", next: "Send the regret message, then close" },
  { id: "interview_scheduled", label: "Interview scheduled", phase: "interview", tone: "violet", next: "Hold the interview" },
  { id: "interview_completed", label: "Interview completed", phase: "interview", tone: "warn", next: "Decide: second interview, references or decline" },
  { id: "second_interview", label: "Second interview", phase: "interview", tone: "violet", next: "Hold the second interview" },
  { id: "reference_check", label: "Reference check", phase: "checks", tone: "violet", next: "Complete the reference checks" },
  { id: "final_review", label: "Final review", phase: "checks", tone: "warn", next: "Make the hiring decision" },
  { id: "selected", label: "Selected", phase: "checks", tone: "good", next: "Prepare the offer" },
  { id: "offer_pending", label: "Offer pending", phase: "offer", tone: "warn", next: "Approve and send the offer" },
  { id: "offer_sent", label: "Offer sent", phase: "offer", tone: "violet", next: "Waiting for the candidate's answer" },
  { id: "offer_accepted", label: "Offer accepted", phase: "offer", tone: "good", next: "Create the employee file and contract" },
  { id: "offer_declined", label: "Offer declined", phase: "offer", tone: "bad", next: "Close, or offer the next candidate" },
  { id: "hired", label: "Hired", phase: "hired", tone: "good", next: "Onboard: contract, documents, first day" },
  { id: "rejected", label: "Rejected", phase: "closed", tone: "dim", next: "Closed" },
  { id: "withdrawn", label: "Withdrawn", phase: "closed", tone: "dim", next: "Closed" },
  { id: "talent_pool", label: "Talent pool", phase: "closed", tone: "info", next: "Keep on file for future vacancies" },
] as const satisfies readonly { id: string; label: string; phase: PhaseId; tone: Tone; next: string }[];

export type StageId = (typeof STAGES)[number]["id"];
export const STAGE_IDS = STAGES.map((s) => s.id) as [StageId, ...StageId[]];
/** The current id for a stage, so an id written by the first version (still running during an update) reads as its new stage. */
// hasOwnProperty, not Object.hasOwn: that one is missing on iPhones before iOS 15.4 and stage names are on every screen
export const canonicalStage = (id: string): string => (Object.prototype.hasOwnProperty.call(LEGACY_STAGE, id) ? LEGACY_STAGE[id] : id);
export const stageInfo = (id: string) => {
  const c = canonicalStage(id);
  return STAGES.find((s) => s.id === c);
};
export const stageLabel = (id: string) => stageInfo(id)?.label ?? id;
export const stageTone = (id: string): Tone => stageInfo(id)?.tone ?? "dim";
export const stageIndex = (id: string) => {
  const c = canonicalStage(id);
  return STAGES.findIndex((s) => s.id === c);
};
export const ACTIVE_STAGES = STAGES.filter((s) => s.phase !== "closed" && s.phase !== "hired").map((s) => s.id);
export const CLOSED_STAGES: StageId[] = ["rejected", "withdrawn", "talent_pool"];

/** Old stage ids from the first version, mapped to the new ones. */
export const LEGACY_STAGE: Record<string, StageId> = {
  applied: "new",
  shortlisted: "shortlisted",
  test_sent: "assessment_sent",
  tested: "assessment_completed",
  interview: "interview_scheduled",
  offer: "offer_pending",
  hired: "hired",
  rejected: "rejected",
  withdrawn: "withdrawn",
};

/**
 * Hiring creates the employee file, so it starts from an accepted offer. A candidate already at Hired can still
 * get their file when they got there through an accepted offer, or were carried over as hired from the first
 * version (those history rows are automatic: nothing in this version moves anyone to Hired automatically).
 */
export function canHire(stage: string, history: { to_stage: string; automatic: boolean }[]) {
  if (stage === "offer_accepted") return true;
  if (stage !== "hired") return false;
  return history.some((h) => h.to_stage === "offer_accepted" || (h.to_stage === "hired" && h.automatic));
}

/** Automatic moves only go forward, and never out of a closed or later stage. */
export function canAutoAdvance(current: string, to: StageId) {
  const ci = stageIndex(current);
  const ti = stageIndex(to);
  if (ci < 0) return true;
  const cur = stageInfo(current)!;
  if (cur.phase === "closed" || cur.phase === "hired") return false;
  return ti > ci;
}

export const RECOMMENDATIONS = [
  { id: "strong", label: "Strong candidate", tone: "good" },
  { id: "recommended", label: "Recommended", tone: "good" },
  { id: "consider", label: "Consider", tone: "info" },
  { id: "review", label: "Needs further review", tone: "warn" },
  { id: "not_recommended", label: "Not recommended", tone: "bad" },
] as const satisfies readonly { id: string; label: string; tone: Tone }[];
export type RecommendationId = (typeof RECOMMENDATIONS)[number]["id"];
export const recommendationLabel = (id?: string | null) => RECOMMENDATIONS.find((r) => r.id === id)?.label ?? "—";
export const recommendationTone = (id?: string | null): Tone => RECOMMENDATIONS.find((r) => r.id === id)?.tone ?? "dim";

export const COMPETENCIES = [
  "Judgement & decision-making",
  "Problem solving",
  "Prioritisation & time management",
  "Leadership & people management",
  "Communication",
  "Customer service",
  "Sales & commercial thinking",
  "Attention to detail & accuracy",
  "Numerical reasoning",
  "Integrity & accountability",
  "Operations & process",
  "Safety & compliance",
  "Conflict resolution",
  "Adaptability & learning",
  "Administration & systems",
] as const;
export type Competency = (typeof COMPETENCIES)[number];
