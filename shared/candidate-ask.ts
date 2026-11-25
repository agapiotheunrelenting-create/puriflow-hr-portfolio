// What a candidate can be asked for through one Puriflow Forms link (the owner, 16 Nov 2026): documents to attach at
// the end of the form, and details to type in. The form is made in HR's browser from the details ticked
// (web/src/forms/detailsForm.ts); what comes back is filed as "Personal details & documents" and read by the AI.

export const CANDIDATE_ASK_DOCUMENTS = [
  { key: "id", label: "ID or passport", ask: "a copy of your ID or passport" },
  { key: "cv", label: "CV", ask: "your CV" },
  { key: "qualifications", label: "Degrees or certificates", ask: "your degrees or certificates" },
  { key: "bank", label: "Bank confirmation letter", ask: "a bank confirmation letter" },
  { key: "address", label: "Proof of address", ask: "a proof of address (not older than 3 months)" },
  { key: "tax", label: "SARS tax document", ask: "a letter from SARS or an IRP5 with your tax number" },
] as const;

/** Each detail and the questions it puts on the form (their labels are what Puriflow Forms shows). */
export const CANDIDATE_ASK_DETAILS = [
  { key: "emergency", label: "Emergency contact", fields: ["Next of kin full name", "Relationship", "Next of kin cell number"] },
  { key: "address", label: "Residential address", fields: ["Residential address", "Postal code"] },
  { key: "bank", label: "Bank details", fields: ["Bank name", "Account holder", "Account number", "Account type", "Branch code"] },
  { key: "tax", label: "SARS tax number", fields: ["Income tax reference number"] },
] as const;

export type CandidateDocKey = (typeof CANDIDATE_ASK_DOCUMENTS)[number]["key"];
export type CandidateDetailKey = (typeof CANDIDATE_ASK_DETAILS)[number]["key"];

/** The documents line Puriflow Forms shows at the top ("Documents: … Add them at the end of the form"). */
export const docsLine = (keys: string[]) =>
  CANDIDATE_ASK_DOCUMENTS.filter((d) => keys.includes(d.key))
    .map((d) => d.ask)
    .join("; ")
    .replace(/^./, (c) => c.toUpperCase());
