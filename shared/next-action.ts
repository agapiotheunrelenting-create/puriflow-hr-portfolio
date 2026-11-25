// "What happens next?" for one candidate, worked out from their stage and the state of
// their latest assessment, interview and reference checks. Used by the pipeline board,
// the candidate list, the candidate page and the dashboard, so they always agree.
import { stageIndex, stageInfo, type StageId, type Tone } from "./stages.js";

export type NextActionInput = {
  stage: string;
  /** When the candidate entered the current stage (ISO). */
  stageChangedAt?: string | null;
  lastAttempt?: {
    status: string; // issued | in_progress | submitted | expired | cancelled
    reviewStatus?: string | null; // none | ai_pending | ai_marked | ai_failed | confirmed
    outcome?: string | null; // passed | unsuccessful
    expiresAt?: string | null;
    pendingManual?: number | null;
  } | null;
  /** The interview that matters most: the next scheduled one, else the latest. */
  interview?: { status: string; scheduledAt?: string | null; kind?: string | null } | null;
  references?: { total: number; pending: number } | null;
  /** A regret message has already gone to them. */
  regretSent?: boolean;
  now?: Date;
};

export type NextAction = {
  text: string;
  tone: Tone;
  /** The ball is in someone else's court (usually the candidate's): nothing for HR to do yet. */
  waiting: boolean;
  /** Needs attention now: something has run late or failed. */
  urgent: boolean;
  /** A date that belongs with the text, e.g. when the interview is booked (ISO). */
  at?: string | null;
  /** Where the action happens on the candidate page. */
  target?: "assessment" | "interview" | "references" | "offer" | "stage" | "hire" | "message";
  /** For target "message": the ready-made message that fits (see shared/candidate-messages.ts). */
  template?: string;
  /** For target "stage": the stage that is the obvious next step, when there is one. */
  moveTo?: StageId;
};

/** How many days a candidate can reasonably sit in a stage before it counts as held up. */
export const STAGE_SLA_DAYS: Record<string, number> = {
  new: 3,
  screening: 3,
  review: 3,
  shortlisted: 2,
  assessment_completed: 2,
  assessment_passed: 3,
  assessment_failed: 5,
  interview_completed: 2,
  reference_check: 5,
  final_review: 3,
  selected: 2,
  offer_pending: 2,
  offer_sent: 5,
  offer_accepted: 5,
  offer_declined: 3,
};

/** Calendar days since a timestamp in South African time (0 today, 1 for anything yesterday). */
export function daysSince(iso: string | null | undefined, now = new Date()) {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  if (isNaN(t)) return 0;
  // SAST is UTC+2 all year (no daylight saving), so a fixed offset gives the local date
  const day = (ms: number) => Math.floor((ms + 2 * 3_600_000) / 86_400_000);
  return Math.max(0, day(now.getTime()) - day(t));
}

/** True when the candidate has been in this stage longer than it should take. */
export function isOverdue(stage: string, stageChangedAt: string | null | undefined, now = new Date()) {
  const sla = STAGE_SLA_DAYS[stage];
  return sla != null && daysSince(stageChangedAt, now) > sla;
}

const CLOSED = new Set(["rejected", "withdrawn", "talent_pool"]);

/** The regret that fits how far they got (the owner, 5 Nov 2026): after an interview, after the assessment, or after screening. */
export const regretTemplate = (o: { interviewed?: boolean; tested?: boolean }) =>
  o.interviewed ? "regret_interview" : o.tested ? "regret_assessment" : "regret_screening";

export function nextAction(input: NextActionInput): NextAction {
  const now = input.now ?? new Date();
  const info = stageInfo(input.stage);
  const a = input.lastAttempt ?? null;
  const iv = input.interview ?? null;
  const overdue = isOverdue(input.stage, input.stageChangedAt, now);
  const act = (text: string, o: Partial<NextAction> = {}): NextAction => ({
    text,
    tone: o.urgent || overdue ? "warn" : "info",
    waiting: false,
    urgent: overdue,
    ...o,
  });
  const wait = (text: string, o: Partial<NextAction> = {}): NextAction => ({ text, tone: "dim", waiting: true, urgent: false, ...o });

  if (!info) return act("Choose the right stage", { target: "stage" });
  // turned down: tell them, once (the owner, 15 Oct 2026: after Decline nothing prompted the regret message); only for
  // recent decisions, so people turned down long ago (often told by phone) don't all ask for one now
  if (input.stage === "rejected" && !input.regretSent && daysSince(input.stageChangedAt, now) <= 14)
    return act("Send the regret message", { target: "message", template: regretTemplate({ interviewed: iv?.status === "completed", tested: a?.status === "submitted" }) });
  if (CLOSED.has(input.stage)) return { text: info.next, tone: "dim", waiting: true, urgent: false };

  // the interview state matters in every interview stage
  const interviewNext = (bookText: string): NextAction => {
    if (iv?.status === "scheduled") {
      const late = iv.scheduledAt ? new Date(iv.scheduledAt).getTime() < now.getTime() - 2 * 3600_000 : false;
      return late
        ? act("Interview time has passed: open the scorecard or reschedule", { urgent: true, tone: "warn", at: iv.scheduledAt, target: "interview" })
        : wait("Hold the interview", { at: iv.scheduledAt, target: "interview", tone: "violet" });
    }
    if (iv?.status === "in_progress") return act("Finish the interview scorecard", { target: "interview" });
    if (iv?.status === "cancelled") return act("Interview cancelled: reschedule it or close", { urgent: true, tone: "warn", target: "interview" });
    return act(bookText, { target: "interview" });
  };

  switch (input.stage) {
    case "shortlisted":
      return act(info.next, { target: "assessment" });
    case "assessment_sent": {
      if (a?.status === "expired") return act("Assessment code expired: extend it or send a new one", { urgent: true, tone: "warn", target: "assessment" });
      if (a?.status === "cancelled") return act("Send a new assessment", { target: "assessment" });
      if (a?.status === "in_progress") return wait("Candidate is writing now", { tone: "violet" });
      if (a?.status === "submitted") return act("Review and confirm the results", { target: "assessment" });
      return wait(info.next, { at: a?.status === "issued" ? a.expiresAt ?? null : null });
    }
    case "assessment_in_progress":
      if (a?.status === "submitted") return act("Review and confirm the results", { target: "assessment" });
      return wait(info.next, { tone: "violet" });
    case "assessment_completed": {
      if (!a || a.status !== "submitted") return act(info.next, { target: "assessment" });
      if (a.reviewStatus === "confirmed") {
        if (a.outcome === "passed") return act("Result confirmed as passed: schedule the interview", { target: "interview" });
        if (a.outcome === "unsuccessful")
          return act("Result confirmed as unsuccessful: send the regret message and close", { target: "stage", moveTo: "assessment_failed" });
        return act("Result confirmed: move the candidate on", { target: "stage" });
      }
      if (a.reviewStatus === "ai_pending") return wait("AI first marking is running; review once it is done");
      if (a.reviewStatus === "ai_failed") return act("AI marking failed: mark the written answers yourself", { urgent: true, tone: "warn", target: "assessment" });
      if (a.reviewStatus === "ai_marked") return act("Check the AI's marks and confirm the result", { target: "assessment" });
      if (a.pendingManual && a.pendingManual > 0)
        return act(`Mark ${a.pendingManual} written answer${a.pendingManual === 1 ? "" : "s"}, then confirm the result`, { target: "assessment" });
      return act(info.next, { target: "assessment" });
    }
    case "assessment_passed":
      return interviewNext(info.next);
    case "assessment_failed":
      if (input.regretSent) return wait("Regret message sent");
      return act(info.next, { target: "message", template: "regret_assessment" });
    case "interview_scheduled":
      return interviewNext("Schedule the interview");
    case "second_interview":
      // there is no later "completed" stage for a second interview, so the interview itself says what's next
      if (iv?.kind === "second" && iv.status === "completed")
        return act("Second interview done: decide on references or decline", { target: "stage", moveTo: "reference_check" });
      if (iv && iv.kind !== "second" && iv.status === "completed") return act("Schedule the second interview", { target: "interview" });
      return interviewNext("Schedule the second interview");
    case "interview_completed":
      if (iv?.status === "scheduled") return interviewNext(info.next);
      return act(info.next, { target: "stage" });
    case "reference_check": {
      const r = input.references;
      if (!r || r.total === 0) return act("Add the referees and call them", { target: "references" });
      if (r.pending > 0) return act(`Complete ${r.pending} reference check${r.pending === 1 ? "" : "s"}`, { target: "references" });
      return act("References done: move to final review", { target: "stage", moveTo: "final_review" });
    }
    case "new":
      return act(info.next, { target: "stage", moveTo: "screening" });
    case "screening":
    case "review":
      return act(info.next, { target: "stage", moveTo: "shortlisted" });
    case "final_review":
      return act(info.next, { target: "stage", moveTo: "selected" });
    case "selected":
    case "offer_pending":
    case "offer_declined":
      return act(info.next, { target: "offer" });
    case "offer_sent":
      return overdue ? act("No answer yet: follow up on the offer", { urgent: true, tone: "warn", target: "offer" }) : wait(info.next, { target: "offer" });
    case "offer_accepted":
      return act(info.next, { target: "hire" });
    case "hired":
      return { text: info.next, tone: "good", waiting: false, urgent: false, target: "hire" };
    default:
      return act(info.next, { target: "stage" });
  }
}

export type MoveKind = "same" | "forward" | "backward" | "reopen" | "close";

/** What kind of move this is, so the screen can ask for a reason or a confirmation. */
export function moveKind(from: string, to: string): MoveKind {
  if (from === to) return "same";
  if (CLOSED.has(to)) return "close";
  if (CLOSED.has(from)) return "reopen";
  return stageIndex(to) < stageIndex(from) ? "backward" : "forward";
}

/** Stages that need a short reason when someone moves a candidate into them. */
export const REASON_STAGES = ["rejected", "withdrawn", "offer_declined", "assessment_failed"] as const;
export const needsReason = (stage: string) => (REASON_STAGES as readonly string[]).includes(stage);
/** A reason is asked for but may be left out (the owner, 17 Nov 2026: rejecting "requires a reason. I think that should be optional"). */
const REASON_OPTIONAL = new Set(["rejected"]);
/** The move can't be made without a reason. */
export const reasonRequired = (stage: string) => needsReason(stage) && !REASON_OPTIONAL.has(stage);

/** South African numbers for wa.me: 082 123 4567 becomes 27821234567. Empty when it doesn't look like a cell number. */
export function waPhone(phone?: string | null) {
  if (!phone) return "";
  let d = phone.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0")) d = "27" + d.slice(1);
  else if (d.length === 9) d = "27" + d;
  return d.length >= 11 && d.length <= 15 ? d : "";
}

/** The last nine digits identify a South African number whether it is written 082… or +27 82…. */
export function phoneKey(phone?: string | null) {
  const d = (phone ?? "").replace(/\D/g, "");
  return d.length >= 9 ? d.slice(-9) : "";
}
