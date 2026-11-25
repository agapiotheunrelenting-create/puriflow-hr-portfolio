// The confidentiality undertaking every learner signs before their first lesson (owner, 12 Oct 2026). It follows
// clause 11 (Confidentiality and IT Policy) and clause 16.1 (social media) of Puriflow's contracts of employment.
// A new VERSION asks everyone to sign again; signed copies are filed on the personnel file in HR.

export const CONFIDENTIALITY = {
  version: "2026-10-12",
  title: "Confidentiality undertaking",
  intro: "Before you start, please read this carefully. It protects Puriflow, our customers and you.",
  points: [
    "Everything in Puriflow Academy belongs to Demo Water Company (Pty) Ltd t/a Puriflow and is for Puriflow's sole use: to train Puriflow's own employees.",
    "That includes every lesson, procedure, rule, price and pricing method, email template, document, recording, picture, game and test question, and any customer or supplier detail, even where an example is made up.",
    "You may not copy, screenshot, photograph, record, print, forward, post or otherwise share any of it with anyone outside Puriflow: not competitors, suppliers, customers, former colleagues, friends or family, and not on social media or any public platform.",
    "This is part of your duty of confidentiality under clauses 11 and 16.1 of your contract of employment, and it continues after your employment ends.",
    "Sharing Academy content with a third party is serious misconduct. Puriflow may take disciplinary action under its disciplinary code, which can lead to dismissal, and may take legal action to protect its interests.",
    "If something is shared by mistake, tell your manager straight away.",
  ],
  confirm: "I have read and understood this undertaking, and I agree to keep everything in Puriflow Academy confidential.",
} as const;

/** The exact words signed, as one text (kept with each signature so it can be shown later as it was). */
export const confidentialityText = () => [CONFIDENTIALITY.title, CONFIDENTIALITY.intro, ...CONFIDENTIALITY.points.map((p, i) => `${i + 1}. ${p}`), CONFIDENTIALITY.confirm].join("\n\n");

/** A signer's typed name: at least a first name and a surname. */
export function signerNameProblem(name: string): string | null {
  const v = String(name ?? "").trim().replace(/\s+/g, " ");
  if (v.length < 4 || v.split(" ").length < 2) return "Type your first name and surname";
  if (v.length > 120) return "That name is too long";
  if (!/^[\p{L}][\p{L}'’.\- ]+$/u.test(v)) return "Use letters only";
  return null;
}
