// The employee details link (the owner, 22 Nov 2026: "a link … you send to our employees. It asks for their name, cell
// phone number, address, all those details. They upload their CV, bank confirmation letter, ID document, …
// qualifications … as well as … fill in the payroll … send everything to me at once"). The questions are the
// accountants' Employee Particulars form (Ukuphila Kwezwe Accountants), so their answers fill that form for them: the
// same questions on the page and in the PDF, never typed twice. Used by the page (web) and the server (the check and
// the filled form).
import { checkSaId } from "./said.js";
import { countryOf } from "./countries.js";

export type DetailKind = "text" | "name" | "date" | "choice" | "digits" | "tel" | "email" | "long" | "country" | "bank";
export type DetailQuestion = {
  key: string;
  label: string;
  kind: DetailKind;
  section: string;
  required?: boolean;
  options?: readonly string[];
  /** digits: how many boxes the form has */
  max?: number;
  hint?: string;
};

// the next of kin is who we call in an emergency (the owner, 24 Nov 2026: "Emergency contact number and information …
// add it to … the link"): the heading says so, and their relationship is asked
export const DETAIL_SECTIONS = ["Personal details", "Contact", "Emergency contact (next of kin)", "Bank details"] as const;
export const RELATIONSHIPS = ["Parent", "Spouse or partner", "Child", "Brother or sister", "Other relative", "Friend"] as const;

// The ID number first: a valid SA ID fills the date of birth, gender and country (the owner, 22 Nov 2026: "Where is the
// data verification? Someone can literally say they're 1 year old").
export const DETAIL_QUESTIONS: DetailQuestion[] = [
  { key: "surname", label: "Surname", kind: "name", section: "Personal details", required: true },
  { key: "fullNames", label: "Full names (as on your ID)", kind: "name", section: "Personal details", required: true },
  { key: "idNumber", label: "SA ID number", kind: "digits", max: 13, section: "Personal details", hint: "or a passport number below" },
  { key: "passport", label: "Passport number (not an SA resident)", kind: "text", max: 13, section: "Personal details" },
  { key: "workPermit", label: "Work permit number (with a passport)", kind: "text", max: 13, section: "Personal details" },
  { key: "dateOfBirth", label: "Date of birth", kind: "date", section: "Personal details", required: true },
  { key: "country", label: "Country of origin", kind: "country", section: "Personal details", required: true },
  { key: "taxNumber", label: "Income tax reference number", kind: "digits", max: 10, section: "Personal details", hint: "if you have one" },
  { key: "marital", label: "Marital status", kind: "choice", options: ["Single", "Married", "Divorced", "Widowed"], section: "Personal details", required: true },
  { key: "gender", label: "Gender", kind: "choice", options: ["Male", "Female"], section: "Personal details", required: true },
  { key: "race", label: "Race (employment equity)", kind: "choice", options: ["African", "Coloured", "Indian", "White"], section: "Personal details", required: true },
  { key: "disability", label: "Disability", kind: "choice", options: ["None", "Disability"], section: "Personal details", required: true },
  { key: "cell", label: "Cell number", kind: "tel", section: "Contact", required: true },
  { key: "home", label: "Home number", kind: "tel", section: "Contact" },
  { key: "email", label: "Email", kind: "email", section: "Contact" },
  { key: "physical", label: "Physical address", kind: "long", section: "Contact", required: true },
  { key: "postal", label: "Postal address", kind: "long", section: "Contact", hint: "if different" },
  { key: "kin1Name", label: "Next of kin: name and surname", kind: "name", section: "Emergency contact (next of kin)", required: true },
  { key: "kin1Relation", label: "Next of kin: relationship to you", kind: "choice", options: RELATIONSHIPS, section: "Emergency contact (next of kin)", required: true },
  { key: "kin1Cell", label: "Next of kin: cell", kind: "tel", section: "Emergency contact (next of kin)", required: true },
  { key: "kin2Name", label: "Second next of kin: name and surname", kind: "name", section: "Emergency contact (next of kin)" },
  { key: "kin2Cell", label: "Second next of kin: cell", kind: "tel", section: "Emergency contact (next of kin)" },
  { key: "bankName", label: "Bank", kind: "bank", section: "Bank details", required: true },
  { key: "accountType", label: "Account type", kind: "choice", options: ["Cheque", "Current", "Savings"], section: "Bank details", required: true },
  { key: "branchCode", label: "Branch code", kind: "digits", max: 6, section: "Bank details", required: true },
  { key: "accountNumber", label: "Account number", kind: "digits", max: 13, section: "Bank details", required: true },
];

export type DetailAnswers = Record<string, string>;

/**
 * The documents the link asks for, and which must come with it (a CV or certificates not everyone has). The bank letter
 * is asked for but not required (the owner, 24 Nov 2026: typed bank details count as their banking details, with or
 * without a letter; a "Banking details" document of what they typed goes on their file either way).
 */
export const DETAIL_DOCUMENTS = [
  { key: "id", required: true },
  { key: "bank", required: false },
  { key: "cv", required: false },
  { key: "qualifications", required: false },
] as const;

const digits = (s: string) => s.replace(/[\s()-]/g, "");

/** South Africa's banks with their universal branch codes (filled in when the bank is chosen). */
export const SA_BANKS = [
  { name: "ABSA", branch: "632005" },
  { name: "African Bank", branch: "430000" },
  { name: "Bidvest Bank", branch: "462005" },
  { name: "Capitec Bank", branch: "470010" },
  { name: "Discovery Bank", branch: "679000" },
  { name: "First National Bank (FNB)", branch: "250655" },
  { name: "Investec", branch: "580105" },
  { name: "Nedbank", branch: "198765" },
  { name: "Standard Bank", branch: "051001" },
  { name: "TymeBank", branch: "678910" },
] as const;

/** Old enough to be employed (BCEA s43: no one under 15) and a year of birth that isn't a slip. */
export const MIN_AGE = 15;
export const MAX_AGE = 80;

/** Whole years from a YYYY-MM-DD birth date to `today`. */
export function ageOn(dob: string, today = new Date()): number {
  const [y, m, d] = dob.split("-").map(Number) as [number, number, number];
  // today in South Africa
  const [ty, tm, td] = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(today).split("-").map(Number) as [number, number, number];
  let age = ty - y;
  if (tm < m || (tm === m && td < d)) age--;
  return age;
}

const realDate = (v: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

/** Letters in any language, with spaces, hyphens, apostrophes and full stops between them. */
const NAME_RE = /^\p{L}[\p{L}\p{M}' .-]*$/u;
const letterCount = (s: string) => (s.match(/\p{L}/gu) ?? []).length;
/** A cell phone: a South African mobile (06x, 07x, 08x) or a number with another country's code. */
const isCell = (v: string) => /^0[6-8]\d{8}$/.test(v) || /^(\+?27)[6-8]\d{8}$/.test(v) || /^\+(?!27)\d{8,15}$/.test(v);
/** Any phone: a South African number (landline or mobile) or one with another country's code. */
const isPhone = (v: string) => /^0[1-8]\d{8}$/.test(v) || /^(\+?27)[1-8]\d{8}$/.test(v) || /^\+(?!27)\d{8,15}$/.test(v);
const CELLS = new Set(["cell", "kin1Cell", "kin2Cell"]);
/** A South African number written the usual way ("072 555 0101", "+27 72 555 0101"); others as typed, without spaces. */
const phoneText = (n: string) =>
  /^0\d{9}$/.test(n) ? `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}` : /^\+?27\d{9}$/.test(n) ? `+27 ${n.slice(-9, -7)} ${n.slice(-7, -4)} ${n.slice(-4)}` : n;
const BOTH_NAMES = new Set(["kin1Name", "kin2Name"]);

/** The answers tidied: trimmed, digits without spaces, one way of writing each, nothing outside the questions. */
export function cleanAnswers(raw: Record<string, unknown>): DetailAnswers {
  const out: DetailAnswers = {};
  for (const q of DETAIL_QUESTIONS) {
    const v = typeof raw[q.key] === "string" ? (raw[q.key] as string).replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 300) : "";
    if (!v) continue;
    if (q.kind === "digits") out[q.key] = digits(v);
    else if (q.kind === "tel") out[q.key] = phoneText(digits(v));
    else if (q.key === "passport" || q.key === "workPermit") out[q.key] = v.replace(/\s+/g, "").toUpperCase();
    else if (q.kind === "country") out[q.key] = countryOf(v) ?? v;
    else out[q.key] = v;
  }
  return out;
}

/** What a valid SA ID number says, for the page to fill in: the date of birth, gender, and South Africa for a citizen. */
export function fromSaId(idNumber: string | undefined): { dateOfBirth: string; gender: "Male" | "Female"; country: string | null } | null {
  const c = checkSaId(idNumber ?? "");
  if (c.kind !== "sa" || !c.ok) return null;
  return { dateOfBirth: c.dob, gender: c.gender === "male" ? "Male" : "Female", country: c.status === "citizen" ? "South Africa" : null };
}

/**
 * What still needs to be filled in or corrected, as the person reads it (empty: ready to send). The page shows each
 * under its question as they go; the server refuses the same (the owner, 22 Nov 2026: "better error handling or
 * verification").
 */
export function detailsProblems(a: DetailAnswers, today = new Date()): { key: string; problem: string }[] {
  const out: { key: string; problem: string }[] = [];
  const say = (key: string, problem: string) => {
    if (!out.some((p) => p.key === key)) out.push({ key, problem });
  };
  for (const q of DETAIL_QUESTIONS) {
    const v = a[q.key] ?? "";
    if (!v) {
      if (q.required) say(q.key, `${q.label}: required`);
      continue;
    }
    if (q.options && !q.options.includes(v)) say(q.key, `${q.label}: choose one`);
    if (q.kind === "digits" && !/^\d+$/.test(v)) say(q.key, `${q.label}: numbers only`);
    if (q.max && v.length > q.max) say(q.key, `${q.label}: at most ${q.max} characters`);
    if (q.kind === "name") {
      if (!NAME_RE.test(v) || letterCount(v) < 2) say(q.key, `${q.label}: letters only, as on the ID`);
      // a first name with no vowel is a slip ("Sj"); a surname may have none ("Ng")
      else if (q.key !== "surname" && !/[aeiouy]/i.test(v.normalize("NFD"))) say(q.key, `${q.label}: check the spelling, as on the ID`);
      else if (BOTH_NAMES.has(q.key) && v.split(" ").filter((w) => letterCount(w) >= 1).length < 2) say(q.key, `${q.label}: their name and surname`);
    }
    if (q.kind === "date") {
      if (!realDate(v)) say(q.key, `${q.label}: choose the day, month and year`);
      else {
        const age = ageOn(v, today);
        if (age < 0) say(q.key, `${q.label}: can't be in the future`);
        else if (age < MIN_AGE) say(q.key, `${q.label}: you must be ${MIN_AGE} or older to work`);
        else if (age > MAX_AGE) say(q.key, `${q.label}: check the year`);
      }
    }
    if (q.kind === "country" && !countryOf(v)) say(q.key, `${q.label}: choose it from the list`);
    if (q.kind === "email" && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v)) say(q.key, `${q.label}: check the address`);
    if (q.kind === "tel") {
      const n = digits(v);
      if (CELLS.has(q.key) ? !isCell(n) : !isPhone(n)) say(q.key, `${q.label}: ${CELLS.has(q.key) ? "a cell number, e.g. 082 123 4567" : "check the number"}`);
    }
    if (q.kind === "long" && (v.length < 12 || v.split(" ").length < 2)) say(q.key, `${q.label}: street or stand number, area and town`);
    if (q.kind === "bank" && letterCount(v) < 2) say(q.key, `${q.label}: choose your bank`);
  }
  // an SA ID number, or (someone without one) a passport number and work permit
  if (!a.idNumber && !a.passport) say("idNumber", "SA ID number or passport number: required");
  if (a.idNumber) {
    const c = checkSaId(a.idNumber);
    if (c.kind !== "sa") say("idNumber", "SA ID number: 13 digits (a passport number goes below)");
    else if (!c.ok) say("idNumber", `SA ID number: ${c.problem}`);
    else {
      const age = ageOn(c.dob, today);
      if (age < MIN_AGE || age > MAX_AGE) say("idNumber", "SA ID number: the date of birth in it isn't possible here: check it");
      else if (a.dateOfBirth && c.dob !== a.dateOfBirth) say("dateOfBirth", "Date of birth: doesn't match the ID number");
    }
  }
  if (a.passport && !(/^[A-Z0-9]{6,13}$/.test(a.passport) && /\d/.test(a.passport))) say("passport", "Passport number: letters and numbers, as in your passport");
  if (a.passport && !a.idNumber && !a.workPermit) say("workPermit", "Work permit number: required with a passport");
  if (a.workPermit && !(/^[A-Z0-9/-]{5,13}$/.test(a.workPermit) && /\d/.test(a.workPermit))) say("workPermit", "Work permit number: as on your permit or visa");
  // SARS: 10 digits, starting 0, 1, 2, 3 or 9
  if (a.taxNumber && !/^[01239]\d{9}$/.test(a.taxNumber)) say("taxNumber", "Income tax reference number: 10 digits, as on SARS letters");
  if (a.branchCode && !/^\d{6}$/.test(a.branchCode)) say("branchCode", "Branch code: 6 digits");
  if (a.accountNumber && !/^\d{7,13}$/.test(a.accountNumber)) say("accountNumber", "Account number: check it (7 to 13 digits)");
  if (a.cell && a.kin1Cell && digits(a.cell) === digits(a.kin1Cell)) say("kin1Cell", "Next of kin: cell: their number, not yours");
  if (a.surname && a.fullNames && a.surname.toLowerCase() === a.fullNames.toLowerCase()) say("fullNames", "Full names: your first names, as on the ID (the surname goes above)");
  return out;
}

// ---------------------------------------------------------------- the accountants' form (content/forms)

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `untitled${from + i}`);

/**
 * Where each answer goes on the accountants' Employee Particulars (its boxes are unnamed: "untitledN", matched to the
 * printed labels by position; one box per character where the form has a row of boxes).
 */
export const EFORM = {
  text: { surname: "untitled1", fullNames: "untitled2", country: "untitled11", cell: "untitled69", home: "untitled70", email: "untitled71", physical: "untitled72", postal: "untitled73", kin1Name: "untitled77", kin2Name: "untitled74", kin1Cell: "untitled76", kin2Cell: "untitled75", bankName: "untitled78" },
  boxes: {
    idNumber: range(20, 32),
    taxNumber: range(33, 42),
    passport: range(43, 55),
    workPermit: range(56, 68),
    accountNumber: range(79, 91),
    branchCode: ["untitled98", "untitled97", "untitled96", "untitled95", "untitled94", "untitled93", "untitled92"],
  },
  dateOfBirth: { day: ["untitled3", "untitled12"], month: ["untitled5", "untitled6"], year: ["untitled7", "untitled8", "untitled10", "untitled9"] },
  ticks: {
    marital: { Single: "untitled107", Married: "untitled112", Divorced: "untitled111", Widowed: "untitled110" },
    gender: { Male: "untitled109", Female: "untitled108" },
    race: { African: "untitled113", Coloured: "untitled114", Indian: "untitled115", White: "untitled116" },
    disability: { Disability: "untitled117", None: "untitled118" },
    accountType: { Cheque: "untitled104", Current: "untitled105", Savings: "untitled106" },
  },
  /** For office use only: filled in from the employee file */
  office: { employer: "untitled99", startDate: "untitled100", endDate: "untitled101", occupation: "untitled102", jobDescription: "untitled103" },
} as const;

/** "Mr Thabo Nkosi" from the answers, for the file and the form's declaration. */
export const detailsName = (a: DetailAnswers) => `${a.fullNames ?? ""} ${a.surname ?? ""}`.replace(/\s+/g, " ").trim();

const nameWords = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z']+/)
    .filter((w) => w.length > 1);

/**
 * Whether the name read from an ID document is this person's (the owner, 22 Nov 2026: "full names on ID, surname"):
 * the surname and the first name typed are among the names on the ID. Null when either is missing.
 */
export function nameOnIdAgrees(onId: string | null | undefined, firstNames: string | null | undefined, surname: string | null | undefined): boolean | null {
  const id = new Set(nameWords(onId ?? ""));
  const first = nameWords(firstNames ?? "");
  const last = nameWords(surname ?? "");
  if (!id.size || !first.length || !last.length) return null;
  return last.every((w) => id.has(w)) && id.has(first[0]!);
}

/** The emergency contact as the employee file keeps it: "Lerato Mokoena (Parent) 082 111 2222". */
export const emergencyContactOf = (a: DetailAnswers) =>
  [a.kin1Name, a.kin1Relation ? `(${a.kin1Relation})` : "", a.kin1Cell].filter(Boolean).join(" ");
