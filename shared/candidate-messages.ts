// Ready-made messages to candidates. Staff open them in WhatsApp or email (or copy them),
// can edit them first, and every use is logged on the candidate. Only "Application received" is sent by itself.
// The wording lives in shared/messages.ts, where HR can change it (Settings › Messages); the
// assessment invitation lives with "Send a test" because it carries the access code.
import { MESSAGES, fillMessage as fillById, messageDef, type MessageDef, type SavedText } from "./messages.js";

export const COMPANY_NAME = "Puriflow";

export type MessageTemplateId =
  | "interview_invite"
  | "interview_invite_online"
  | "interview_moved"
  | "interview_moved_online"
  | "assessment_reminder"
  | "regret_screening"
  | "regret_assessment"
  | "regret_interview"
  | "talent_pool"
  | "request_documents"
  | "reference_request"
  | "offer_call"
  | "offer_followup"
  | "documents_first_day"
  | "application_received"
  | "missing_documents";

export type MessageContext = {
  firstName: string;
  position: string;
  /** Who is sending it (first name is enough). */
  sender?: string;
  /** For the interview invitation: when and where, already formatted for people. */
  interviewWhen?: string | null;
  interviewWhere?: string | null;
  /** An online interview: where it's held (Zoom, Microsoft Teams…) and its meeting link. */
  interviewPlatform?: string | null;
  interviewLink?: string | null;
  /** Their unused assessment: the direct link, the code and when it runs out (written out). */
  testLink?: string | null;
  accessCode?: string | null;
  completeBy?: string | null;
  /** The documents checklist's link: what is missing (one "- …" line each), the link and when it stops working. */
  missingDocuments?: string | null;
  uploadLink?: string | null;
  linkExpires?: string | null;
};

type Template = MessageDef & { id: MessageTemplateId; stages: string[] };

/** The messages for candidates, in the order Settings › Messages shows them. */
export const MESSAGE_TEMPLATES = MESSAGES.filter((m) => m.group === "Candidates").map((m) => ({ ...m, stages: m.stages ?? [] })) as Template[];

/** Any message HR sends, by id (its label for the message log). */
export const messageTemplate = (id: string) => messageDef(id);

/** Subject and body for a template, filled in for one candidate, in the saved wording when there is one. */
export function fillMessage(id: MessageTemplateId, c: MessageContext, saved?: SavedText | null) {
  // a move of an online interview says where to join it
  if (id === "interview_moved" && c.interviewLink) id = "interview_moved_online";
  return fillById(
    id,
    {
      firstName: c.firstName,
      position: c.position,
      yourName: c.sender,
      when: c.interviewWhen,
      place: c.interviewWhere,
      platform: c.interviewPlatform,
      meetingLink: c.interviewLink,
      testLink: c.testLink,
      accessCode: c.accessCode,
      completeBy: c.completeBy,
      missingDocuments: c.missingDocuments,
      uploadLink: c.uploadLink,
      linkExpires: c.linkExpires,
    },
    saved,
  );
}

/** Templates in a sensible order for a stage: the ones that fit first, and the invitation that fits a booked interview first of all. */
export function templatesFor(stage: string, interviewOnline?: boolean) {
  const rank = (t: Template) =>
    (t.stages.includes(stage) ? 2 : 0) + (interviewOnline === undefined ? 0 : (t.id === "interview_invite_online") === interviewOnline && t.id.startsWith("interview_invite") ? 1 : 0);
  // the automatic one, and the ones opened from their own button with the details they need, aren't offered here
  return MESSAGE_TEMPLATES.filter((t) => !t.auto && !t.ownButton).sort((a, b) => rank(b) - rank(a));
}

export const CHANNEL_LABEL: Record<string, string> = {
  whatsapp: "WhatsApp",
  email: "Email",
  phone: "Phone call",
  sms: "SMS",
  in_person: "Meeting",
  other: "Copied message",
};

// ---------------------------------------------------------------- reference checks

/** The standard questions asked of every referee (answers are stored by key). */
export const REFERENCE_QUESTIONS = [
  { key: "confirmed", label: "Dates and role confirmed?" },
  { key: "duties", label: "Main duties" },
  { key: "strengths", label: "Strengths" },
  { key: "develop", label: "Areas to develop" },
  { key: "reliability", label: "Reliability and attendance" },
  { key: "integrity", label: "Any honesty or integrity concerns?" },
  { key: "leaving", label: "Reason for leaving" },
] as const;

export const RECOMMEND_LABEL: Record<string, string> = {
  yes: "Would re-employ",
  reservations: "Would re-employ, with reservations",
  no: "Would not re-employ",
};

export const REFERENCE_STATUS_LABEL: Record<string, string> = {
  pending: "Not called yet",
  completed: "Completed",
  unreachable: "Couldn't reach them",
  declined: "Declined to comment",
};
