// Message drafts for candidates, filled in by Elara's message_draft tool, in the same wording as the candidate's
// Send a message (shared/messages.ts, changed in Settings › Messages). A draft is only text for a person to check
// and send themselves: nothing here sends anything. Anything the record doesn't have stays as a [placeholder] and is
// listed in `missing`.
import { fillMessage, messageDef, type SavedText } from "../../../shared/messages.js";
import { testLink } from "../../../shared/links.js";

export const DRAFT_TEMPLATES = {
  assessment_reminder: "Reminder to finish the assessment",
  interview_invite: "Interview invitation",
  reference_request: "Ask for references",
  offer_call: "Ask for a call about an offer",
  documents_request: "Ask for documents before the first day",
  regret_screening: "Regret after screening",
  regret_assessment: "Regret after the assessment",
  regret_interview: "Regret after the interview",
  talent_pool: "Keep on file for future vacancies",
} as const;
export type DraftTemplate = keyof typeof DRAFT_TEMPLATES;
export const DRAFT_IDS = Object.keys(DRAFT_TEMPLATES) as [DraftTemplate, ...DraftTemplate[]];

export type DraftFacts = {
  firstName: string;
  vacancy: string | null;
  sender: string;
  /** Latest unused assessment code and when it expires (written out). */
  test?: { url: string | null; code: string; expires: string | null } | null;
  /** Next scheduled interview, written out ("Thu 8 Oct 2026, 10:00"). */
  interview?: { when: string | null; location: string | null; minutes: number | null; online?: boolean; platform?: string | null } | null;
  /** An optional line from the person asking, added before the sign-off. */
  note?: string | null;
};

/** The message in Settings › Messages that each draft uses. */
export function draftMessageId(template: DraftTemplate, f: Pick<DraftFacts, "interview">): string {
  if (template === "interview_invite") return f.interview?.online ? "interview_invite_online" : "interview_invite";
  if (template === "documents_request") return "documents_first_day";
  return template;
}

export function draftMessage(template: DraftTemplate, f: DraftFacts, saved?: SavedText | null) {
  const id = draftMessageId(template, f);
  const i = f.interview;
  const online = !!i?.online;
  const filled = fillMessage(
    id,
    {
      firstName: f.firstName,
      position: f.vacancy,
      yourName: f.sender.split(/\s+/)[0],
      when: i?.when,
      place: online ? null : i?.location,
      platform: online ? i?.platform : null,
      meetingLink: online ? i?.location : null,
      testLink: f.test?.code ? testLink(f.test.url, f.test.code) : null,
      accessCode: f.test?.code,
      completeBy: f.test?.expires,
    },
    saved,
  );
  // the person's own line goes before the sign-off (the last paragraph)
  let text = filled.body;
  const note = f.note?.trim();
  if (note) {
    const at = text.lastIndexOf("\n\n");
    text = at > 0 ? `${text.slice(0, at)}\n\n${note}${text.slice(at)}` : `${text}\n\n${note}`;
  }
  return { title: DRAFT_TEMPLATES[template], message: messageDef(id)?.label ?? id, subject: filled.subject, text, missing: filled.missing.map((m) => m.toLowerCase()) };
}
