import { PROBATION_OUTCOMES } from "./people.js";

// HR forms (master spec §11, §12, §20–24): what each form asks, who signs it, and where it is filed. The server turns
// these into document kinds (drafts, versions, Word and PDF, signatures) and the web shows one editor for all of them.

export type EmployeePrefill = "job_title" | "department" | "branch" | "manager" | "contract_type" | "start_date";

export type FormField = { key: string; label: string; hint?: string; required?: boolean; half?: boolean } & (
  | { type: "text"; prefill?: EmployeePrefill | "me"; max?: number }
  | { type: "date"; prefill?: EmployeePrefill; defaultToday?: boolean; defaultMonths?: number }
  | { type: "long"; max?: number }
  /** a dropdown; with `other`, "Other" asks the user to specify (stored in `<key>Other`) */
  | { type: "select"; options: readonly string[]; other?: boolean; branches?: boolean }
  /** employees picked from the list, plus anyone else typed in */
  | { type: "people" }
  /** Duties & Responsibilities: titled sections of items, editable and reorderable */
  | { type: "duties" }
  /** performance review: a rating and a comment per responsibility */
  | { type: "ratings" }
  /** the authorised representative who signs for Puriflow (their own signature, applied only by them) */
  | { type: "signatory" }
  /** fixed wording printed in the document (shown, not edited) */
  | { type: "notice"; text: string }
);

export type FormDef = {
  kind: string;
  label: string;
  code: string;
  /** personnel-file category the final Word and PDF are filed under */
  category: string;
  group: "Duties & performance" | "Discipline" | "Grievances" | "Termination";
  /** one-line description in the "New document" list */
  blurb: string;
  fields: FormField[];
  /** the employer signer's role line, e.g. "For and on behalf of Puriflow" */
  employerRole: string;
  /** the employee signs (by hand) with this role line */
  employeeRole?: string;
  /** a witness line, filled from the `witnessName` field when given */
  witness?: boolean;
  /** draft/final titles, e.g. "Level 2 Written Warning" from the level field */
  titleField?: string;
};

export const BRANCHES = ["Fourways", "Ferndale / Bryanston"] as const;
export { PROBATION_OUTCOMES };

export const OFFENCE_CATEGORIES = [
  "Absenteeism or late coming",
  "Poor work performance",
  "Negligence or carelessness",
  "Breach of company procedure",
  "Hygiene, safety or water-quality breach",
  "Insubordination or refusing a reasonable instruction",
  "Dishonesty",
  "Unauthorised use of company property or vehicles",
  "Poor customer service",
  "Conduct towards colleagues or customers",
] as const;

export const GRIEVANCE_NATURES = [
  "Unfair treatment",
  "Harassment or bullying",
  "Discrimination",
  "Working conditions",
  "Pay or benefits",
  "Health and safety",
  "Workload or hours",
  "Conflict with a colleague or manager",
] as const;

export const TERMINATION_CATEGORIES = [
  "Resignation",
  "Dismissal — misconduct",
  "Dismissal — incapacity or poor performance",
  "Operational requirements (retrenchment)",
  "End of fixed-term contract",
  "Retirement",
  "Mutual agreement",
  "Abscondment",
  "Death",
] as const;

export const RATING_LABELS = ["1 — Not meeting expectations", "2 — Partly meeting", "3 — Meeting expectations", "4 — Exceeding", "5 — Outstanding"] as const;

const signedOn = { key: "date", label: "Date", type: "date", defaultToday: true, required: true, half: true } as const;
const place = { key: "location", label: "Location / branch", type: "select", options: BRANCHES, other: true, branches: true, half: true } as const;
const representative = { key: "signatoryId", label: "Signs for Puriflow", type: "signatory", required: true, hint: "the authorised representative; only they can finalise and sign" } as const;
const witnessField = { key: "witnessName", label: "Witness (if any)", type: "text", half: true } as const;

const warningFields = (levels: readonly string[] | null): FormField[] => [
  ...(levels ? [{ key: "level", label: "Warning", type: "select", options: levels, required: true, half: true } as const] : []),
  signedOn,
  place,
  representative,
  { key: "offenceCategory", label: "Offence category", type: "select", options: OFFENCE_CATEGORIES, other: true, required: true, half: true },
  { key: "occurrenceDate", label: "Date of occurrence", type: "date", half: true },
  { key: "description", label: "Description / reason", type: "long", required: true },
  { key: "employeeExplanation", label: "Employee's explanation", type: "long" },
  { key: "action", label: "Disciplinary action", type: "long", required: true },
  { key: "correctiveAction", label: "Corrective action / improvement required", type: "long" },
  { key: "notes", label: "Notes", type: "long" },
  witnessField,
];

export const HR_FORMS: FormDef[] = [
  {
    // the owner, 5 Nov 2026: probation ends in writing, with reasons, before the last day
    kind: "probation_review",
    label: "Probation Review",
    code: "PB",
    category: "review",
    group: "Duties & performance",
    blurb: "Before probation ends: confirm the appointment, extend probation, or end it, with reasons.",
    employerRole: "For and on behalf of Puriflow",
    employeeRole: "Employee",
    fields: [
      { key: "date", label: "Date", type: "date", defaultToday: true, required: true, half: true },
      { key: "position", label: "Position", type: "text", prefill: "job_title", half: true },
      { key: "periodFrom", label: "Probation started", type: "date", prefill: "start_date", required: true, half: true },
      { key: "periodTo", label: "Probation ends", type: "date", required: true, half: true },
      { ...representative, label: "Reviewer", hint: "only the reviewer can finalise and sign" },
      { key: "performance", label: "Work performance during probation", type: "long", required: true },
      { key: "conduct", label: "Conduct, attendance and timekeeping", type: "long" },
      { key: "support", label: "Guidance, training and support given", type: "long" },
      { key: "outcome", label: "Outcome", type: "select", options: PROBATION_OUTCOMES, required: true, half: true },
      { key: "extendedTo", label: "Probation extended to", type: "date", half: true },
      { key: "reasons", label: "Reasons for the outcome", type: "long", required: true },
      { key: "employeeComments", label: "Employee's response", type: "long" },
      {
        key: "fairness",
        label: "",
        type: "notice",
        text: "Probation may be extended only for a reason that relates to its purpose, and for a period in proportion to it. Before probation is extended or the appointment is not confirmed, the employee must be told what falls short, be given guidance and a fair chance to improve, and be heard (Code of Good Practice: Dismissal, item 8).",
      },
    ],
  },
  {
    kind: "duties_responsibilities",
    label: "Duties & Responsibilities",
    code: "DR",
    category: "duties",
    group: "Duties & performance",
    blurb: "The employee's duties, built from the role's template and edited by HR.",
    employerRole: "Employer",
    employeeRole: "Employee",
    // the owner's layout (Duties and Responsibilities, Retail Administrator, Oct 2026), without ID number and address:
    // the D&R goes to supervisors, who don't need them (owner, 11 Oct 2026)
    fields: [
      { key: "effectiveDate", label: "Date", type: "date", defaultToday: true, half: true },
      { key: "position", label: "Position", type: "text", prefill: "job_title", required: true, half: true },
      { key: "natureOfEmployment", label: "Nature of employment", type: "text", prefill: "contract_type", half: true },
      { key: "reportsTo", label: "Reports to", type: "text", prefill: "manager", half: true },
      representative,
      { key: "sections", label: "Duties and responsibilities", type: "duties", required: true, hint: "one numbered duty per section: its title, then what it involves" },
    ],
  },
  {
    kind: "performance_review",
    label: "Performance Review",
    code: "PR",
    category: "review",
    group: "Duties & performance",
    blurb: "Rates the responsibilities in the current Duties & Responsibilities; about every two months.",
    employerRole: "Reviewer",
    employeeRole: "Employee",
    fields: [
      { key: "periodFrom", label: "Review period from", type: "date", required: true, half: true },
      { key: "periodTo", label: "Review period to", type: "date", defaultToday: true, required: true, half: true },
      { ...representative, label: "Reviewer", hint: "only the reviewer can finalise and sign" },
      { key: "ratings", label: "Responsibilities assessed", type: "ratings", required: true },
      { key: "overall", label: "Overall performance rating", type: "select", options: RATING_LABELS, required: true, half: true },
      { key: "nextReview", label: "Next review", type: "date", defaultMonths: 2, half: true },
      { key: "strengths", label: "Strengths", type: "long" },
      { key: "improvements", label: "Areas requiring improvement", type: "long" },
      { key: "comments", label: "Comments", type: "long" },
      { key: "actions", label: "Required actions / training", type: "long" },
      { key: "employeeComments", label: "Employee comments", type: "long" },
    ],
  },
  {
    kind: "written_warning",
    label: "Written Warning (Level 1, 2 or 3)",
    code: "WW",
    category: "warning",
    group: "Discipline",
    blurb: "A Level 1, 2 or 3 written warning.",
    employerRole: "Manager / employer",
    employeeRole: "Employee (received; signing does not mean agreeing)",
    witness: true,
    titleField: "level",
    fields: warningFields(["Level 1 Written Warning", "Level 2 Written Warning", "Level 3 Written Warning"]),
  },
  {
    kind: "final_written_warning",
    label: "Final Written Warning",
    code: "FW",
    category: "final_warning",
    group: "Discipline",
    blurb: "The last warning before a disciplinary hearing.",
    employerRole: "Manager / employer",
    employeeRole: "Employee (received; signing does not mean agreeing)",
    witness: true,
    fields: warningFields(null),
  },
  {
    kind: "disciplinary_hearing_notice",
    label: "Notice of Disciplinary Hearing",
    code: "DH",
    category: "disciplinary",
    group: "Discipline",
    blurb: "Calls the employee to a hearing and states the allegations.",
    employerRole: "For and on behalf of Puriflow",
    employeeRole: "Employee (notice received)",
    fields: [
      signedOn,
      representative,
      { key: "hearingDate", label: "Hearing date", type: "date", required: true, half: true },
      { key: "hearingTime", label: "Time", type: "text", required: true, half: true, hint: "e.g. 10:00" },
      { ...place, label: "Place of the hearing", required: true },
      { key: "offenceCategory", label: "Offence category", type: "select", options: OFFENCE_CATEGORIES, other: true, half: true },
      { key: "allegations", label: "Allegations", type: "long", required: true, hint: "what happened, when and where" },
      {
        key: "rights",
        label: "The employee's rights",
        type: "notice",
        text: "At the hearing you may be represented by a fellow employee, use an interpreter, call witnesses, question the company's witnesses and present evidence. Please tell us before the hearing if you need an interpreter.",
      },
      { key: "notes", label: "Notes", type: "long" },
    ],
  },
  {
    kind: "disciplinary_outcome",
    label: "Disciplinary Outcome / Dismissal",
    code: "DO",
    category: "disciplinary",
    group: "Discipline",
    blurb: "Records the outcome of a hearing, including dismissal where applicable.",
    employerRole: "For and on behalf of Puriflow",
    employeeRole: "Employee (outcome received)",
    witness: true,
    fields: [
      signedOn,
      representative,
      { key: "hearingDate", label: "Date of the hearing", type: "date", required: true, half: true },
      { key: "outcome", label: "Outcome", type: "select", options: ["Not guilty — no action", "Written warning", "Final written warning", "Dismissal"], other: true, required: true, half: true },
      { key: "findings", label: "Findings", type: "long", required: true },
      { key: "sanction", label: "Sanction and reasons", type: "long" },
      { key: "dismissalDate", label: "Date of dismissal (if dismissed)", type: "date", half: true },
      {
        key: "referral",
        label: "If dismissed",
        type: "notice",
        text: "If you disagree with a dismissal, you may refer a dispute to the CCMA within 30 days of the date of dismissal.",
      },
      { key: "notes", label: "Notes", type: "long" },
      witnessField,
    ],
  },
  {
    kind: "grievance",
    label: "Employee Grievance",
    code: "GR",
    category: "grievance",
    group: "Grievances",
    blurb: "An employee's grievance, management's response and the outcome.",
    employerRole: "Management",
    employeeRole: "Employee",
    fields: [
      signedOn,
      place,
      { key: "nature", label: "Nature of the grievance", type: "select", options: GRIEVANCE_NATURES, other: true, required: true, half: true },
      { key: "peopleInvolved", label: "People involved", type: "people" },
      { key: "description", label: "Description", type: "long", required: true },
      { key: "supporting", label: "Supporting information", type: "long" },
      { key: "previousAttempts", label: "Previous attempts to resolve", type: "long" },
      { key: "desiredResolution", label: "Desired resolution", type: "long" },
      { ...representative, label: "Management representative" },
      { key: "managementResponse", label: "Management response", type: "long" },
      { key: "outcome", label: "Outcome / action taken", type: "long" },
    ],
  },
  {
    kind: "termination",
    label: "Termination of Employment",
    code: "TE",
    category: "termination",
    group: "Termination",
    blurb: "Ends employment: dates, reason, notice, property and handover.",
    employerRole: "Employer / authorised representative",
    employeeRole: "Employee (acknowledged)",
    witness: true,
    fields: [
      signedOn,
      { key: "contractType", label: "Contract type", type: "text", prefill: "contract_type", half: true },
      { key: "startDate", label: "Employment start date", type: "date", prefill: "start_date", half: true },
      { key: "terminationDate", label: "Termination date", type: "date", required: true, half: true },
      { key: "lastWorkingDay", label: "Last working day", type: "date", half: true },
      { key: "category", label: "Termination category", type: "select", options: TERMINATION_CATEGORIES, other: true, required: true, half: true },
      { key: "reason", label: "Reason", type: "long", required: true },
      { key: "notice", label: "Notice details", type: "long", hint: "notice given, worked or paid in lieu" },
      { ...representative, label: "On behalf of (director / representative)" },
      { key: "completedBy", label: "Person completing the form", type: "text", prefill: "me", half: true },
      { key: "property", label: "Outstanding company property", type: "long", hint: "keys, uniform, phone, tools, cash, stock" },
      { key: "information", label: "Outstanding information", type: "long" },
      { key: "handover", label: "Handover", type: "select", options: ["Complete", "In progress", "Not started", "Not applicable"], half: true },
      { key: "notes", label: "Notes", type: "long" },
      {
        key: "acknowledgement",
        label: "Employee acknowledgement",
        type: "notice",
        text: "I acknowledge that I have received this notice of termination of my employment and that the details above were explained to me.",
      },
      witnessField,
    ],
  },
];

export const hrForm = (kind: string) => HR_FORMS.find((f) => f.kind === kind);

/** A form with its printed wording (labels, fixed notices, signing lines) as reworded in the templates. */
export function rewordForm(def: FormDef, wording: Record<string, string> | null | undefined): FormDef {
  if (!wording || !Object.keys(wording).length) return def;
  return {
    ...def,
    employerRole: wording["role.employer"] || def.employerRole,
    employeeRole: def.employeeRole && (wording["role.employee"] || def.employeeRole),
    fields: def.fields.map((f) => ({
      ...f,
      label: wording[`label.${f.key}`] || f.label,
      ...(f.type === "notice" ? { text: wording[`notice.${f.key}`] || f.text } : {}),
    })) as FormField[],
  };
}

/** The value printed for a dropdown with "Other / specify". */
export const selectValue = (data: Record<string, unknown>, key: string) => {
  const v = String(data[key] ?? "");
  return v === "Other" ? String(data[`${key}Other`] ?? "").trim() || "Other" : v;
};

/** One numbered duty: its title and what it involves (older documents grouped several lines under one title). */
export type DutySection = { title: string; items: string[] };

/** What a performance review rates: each duty by its title (or its lines, when a section has no title). */
export const dutyAreas = (sections: DutySection[]) =>
  sections.flatMap((s) => (s.title.trim() ? [s.title.trim()] : s.items.map((i) => i.trim()).filter(Boolean)));
export type Rating = { area: string; rating: number | null; comment: string };
export type Person = { employeeId?: number | null; name: string };

/** A form's title: the level for warnings, otherwise the form's name. */
export const formTitle = (def: FormDef, data: Record<string, unknown>) => (def.titleField && String(data[def.titleField] ?? "").trim()) || def.label.replace(/ \(.*\)$/, "");

/** Add months to an ISO date (the next review, two months on). */
export function addMonths(iso: string, months: number) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const out = new Date(Date.UTC(y, m - 1 + months, d));
  if (out.getUTCDate() !== d) out.setUTCDate(0);
  return out.toISOString().slice(0, 10);
}
