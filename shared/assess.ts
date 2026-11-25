// Types shared by the server and the web app for tests, marking and results.
import type { Cell, SheetData, SheetSpec } from "./sheet.js";
import type { RecommendationId } from "./stages.js";

export type Section = "quick" | "calc" | "scenario";
// rank: put options[] in order; options are stored in the correct order, the candidate sees them shuffled.
export type QType = "mcq" | "multi" | "numeric" | "formula" | "short" | "long" | "rank";

export type NumericPart = {
  label: string;
  expr: string;
  kind?: "number" | "choice";
  choices?: string[];
  tolerance?: number;
  unit?: string;
};
export type FormulaPart = { label: string; reference: string; percent?: boolean };

export type ParamSpec =
  | { min: number; max: number; step?: number; format?: string }
  | { choices: (number | string)[]; format?: string };

export type QuestionBody = {
  key: string;
  roles: string[];
  section: Section;
  type: QType;
  topic: string;
  difficulty: number;
  /** One of COMPETENCIES in shared/stages.ts; drives score-by-competency. */
  competency?: string;
  /** general = transferable, usable for any role; role = specific to the listed roles. */
  scope?: "general" | "role";
  /** Where the question is meant to be used. */
  stage?: "screening" | "assessment" | "interview";
  /** Question type in the spec's sense (§17), e.g. "Situational judgement". One of QUESTION_STYLES. */
  style?: QuestionStyle;
  /** What it mainly tests (§15 balance): transferable capability, role competence, or reasonable Puriflow/industry awareness. */
  focus?: QuestionFocus;
  /** candidate = recruitment tests; employee = recurring knowledge assessments for staff (§18). Default candidate. */
  audience?: "candidate" | "employee";
  /** Where the content comes from: written by HR, taken from approved HR material, or (later) a Puriflow Academy module. */
  sourceType?: "manual" | "hr_content" | "academy";
  /** Reference inside that source, e.g. a document name and section, or an Academy module/lesson key. */
  sourceRef?: string;
  prompt: string;
  bluff?: boolean;
  source?: string;
  options?: { text: string; correct?: boolean; knockout?: boolean; why?: string }[];
  params?: Record<string, ParamSpec>;
  parts?: (NumericPart | FormulaPart)[];
  sheet?: SheetSpec;
  modelAnswer?: string;
  lookFors?: string[];
  redFlags?: string[];
  knockoutRule?: string;
  marks?: number;
};

/** Plain-English names for the question types (bank, editor, review). */
export const QTYPE_LABELS: Record<QType, string> = {
  mcq: "Multiple choice",
  multi: "Tick all that apply",
  rank: "Put in order",
  numeric: "Calculation",
  formula: "Spreadsheet formula",
  short: "Short written answer",
  long: "Scenario (long answer)",
};

/** Marks per question when the question does not set its own. Calculations score 1 per answer box. */
export const DEFAULT_MARKS: Partial<Record<QType, number>> = { mcq: 1, multi: 1, rank: 2, short: 3, long: 5 };

/** The one section rule: written answers take minutes, so they never go in quick checks. */
export function typeAllowedIn(section: Section, type: QType): string | null {
  if ((type === "short" || type === "long") && section === "quick") return "written answers belong in the scenario section, not quick checks";
  return null;
}

/** Question types from the master spec (§17). */
export const QUESTION_STYLES = [
  "Multiple choice",
  "Scenario-based",
  "Situational judgement",
  "Ranking / prioritisation",
  "Written response",
  "Problem solving",
  "Management scenario",
  "Customer service",
  "Administrative accuracy",
  "Numerical reasoning",
  "Sales reasoning",
  "Leadership judgement",
  "Communication",
  "Integrity / accountability",
] as const;
export type QuestionStyle = (typeof QUESTION_STYLES)[number];

/** The §15 balance: General Candidate Capability + Role-Specific Competence + Reasonable Puriflow/Industry Awareness. */
export const QUESTION_FOCUS = [
  { id: "capability", label: "General capability" },
  { id: "role", label: "Role competence" },
  { id: "industry", label: "Puriflow / industry awareness" },
] as const;
export type QuestionFocus = (typeof QUESTION_FOCUS)[number]["id"];

/** Target mix of a candidate assessment by focus, as a share of its questions (owner, 11 Oct 2026: "50% general,
 * 30% capability, 20% skill" — read as general capability / role competence / Puriflow and industry skill). */
export const ASSESSMENT_BALANCE: Record<QuestionFocus, number> = { capability: 0.5, role: 0.3, industry: 0.2 };

export type BlueprintSection = {
  section: Section;
  title: string;
  count: number;
  weight: number; // % of the final score
  suggestedMin: number;
};

export type Blueprint = {
  durationMin: number;
  sections: BlueprintSection[];
  /** Recommendation bands on the overall %, highest first: strong ≥ strong, recommended ≥ recommended, consider ≥ consider, review ≥ review, else not recommended. */
  pass: { overall: number; strong: number; scenarioMin: number; recommended?: number; consider?: number; review?: number };
  maxViolations: number;
  remoteExpiryHours: number;
};

export type PassBands = { strong: number; recommended: number; consider: number; review: number; scenarioMin: number };

/** Recommendation bands used when a role (or an older test) does not set its own. */
export const DEFAULT_PASS: PassBands = { strong: 75, recommended: 65, consider: 55, review: 45, scenarioMin: 50 };

/** The bands for a blueprint, filling gaps from the defaults (tests issued before v2 only stored strong/overall/scenarioMin). */
export function passBands(pass?: Partial<Blueprint["pass"]> | null): PassBands {
  const n = (v: unknown, d: number) => (typeof v === "number" && isFinite(v) ? v : d);
  return {
    strong: n(pass?.strong, DEFAULT_PASS.strong),
    recommended: n(pass?.recommended, DEFAULT_PASS.recommended),
    consider: n(pass?.consider, DEFAULT_PASS.consider),
    review: n(pass?.review, DEFAULT_PASS.review),
    scenarioMin: n(pass?.scenarioMin, DEFAULT_PASS.scenarioMin),
  };
}

/** Score bands only (no knock-outs, nothing pending). scenarioPct null = the paper had no written scenarios. */
export function bandFor(overall: number, scenarioPct: number | null, bands: PassBands): RecommendationId {
  if (overall >= bands.strong && (scenarioPct === null || scenarioPct >= bands.scenarioMin)) return "strong";
  if (overall >= bands.recommended) return "recommended";
  if (overall >= bands.consider) return "consider";
  if (overall >= bands.review) return "review";
  return "not_recommended";
}

export const SECTION_TITLES: Record<Section, string> = {
  quick: "Quick checks",
  calc: "Calculations & spreadsheet",
  scenario: "Written scenarios",
};

// The owner, 21 Oct 2026: 8 calculations, more quick checks and written scenarios, and judgement counts most.
// Roles still on the earlier defaults move to these in migration 035.
export const STANDARD_BLUEPRINT: Blueprint = {
  durationMin: 65,
  sections: [
    { section: "quick", title: SECTION_TITLES.quick, count: 20, weight: 20, suggestedMin: 13 },
    { section: "calc", title: SECTION_TITLES.calc, count: 8, weight: 15, suggestedMin: 10 },
    { section: "scenario", title: SECTION_TITLES.scenario, count: 12, weight: 65, suggestedMin: 42 },
  ],
  pass: { overall: 60, strong: 75, scenarioMin: 50, recommended: 65, consider: 55, review: 45 },
  maxViolations: 3,
  remoteExpiryHours: 48,
};

export const HANDS_ON_BLUEPRINT: Blueprint = {
  ...STANDARD_BLUEPRINT,
  durationMin: 60,
  sections: [
    { section: "quick", title: SECTION_TITLES.quick, count: 26, weight: 35, suggestedMin: 19 },
    { section: "calc", title: SECTION_TITLES.calc, count: 8, weight: 20, suggestedMin: 11 },
    { section: "scenario", title: SECTION_TITLES.scenario, count: 6, weight: 45, suggestedMin: 30 },
  ],
};

// The owner, 26 Oct 2026: admin candidates weren't finishing in 65 minutes and were scoring low, the written scenarios
// taking longest. Admin roles get 90 minutes: under a minute a quick check, under two a calculation, nearly five a
// written scenario. Migration 045 moves the admin roles already set up, their saved templates and unstarted codes.
export const ADMIN_TEST_ROLES = new Set(["admin-assistant", "admin-receptionist", "senior-administrator", "retail-sales-administrator"]);
export const ADMIN_BLUEPRINT: Blueprint = {
  ...STANDARD_BLUEPRINT,
  durationMin: 90,
  sections: [
    { section: "quick", title: SECTION_TITLES.quick, count: 20, weight: 20, suggestedMin: 18 },
    { section: "calc", title: SECTION_TITLES.calc, count: 8, weight: 15, suggestedMin: 14 },
    { section: "scenario", title: SECTION_TITLES.scenario, count: 12, weight: 65, suggestedMin: 58 },
  ],
};

/** One question as drawn for a candidate (server copy keeps `body` for marking). */
export type PaperItem = {
  qid: number;
  key: string;
  section: Section;
  type: QType;
  topic: string;
  difficulty: number;
  competency?: string;
  /** general = transferable question shared by every role. */
  scope?: "general" | "role";
  prompt: string;
  marks: number;
  seed: number;
  options?: { text: string; i: number }[];
  params?: Record<string, number | string>;
  parts?: { label: string; unit?: string; kind?: "number" | "choice"; choices?: string[]; percent?: boolean }[];
  sheet?: SheetData;
  body?: QuestionBody;
};

export type Paper = { items: PaperItem[]; sections: BlueprintSection[]; drawnAt: string; shortfall?: string[] };

/** One question as the candidate's browser receives it. Option ids are positions in the shown (shuffled) order, so the
 *  payload never hints at which option is correct or what the right order is; the server maps them back. */
export type CandidateItem = {
  idx: number;
  section: Section;
  type: QType;
  prompt: string;
  marks: number;
  options?: { text: string; id: number }[];
  parts?: { label: string; unit?: string; kind?: "number" | "choice"; choices?: string[] }[];
  sheet?: SheetData;
};

/** What the candidate's browser sends for each answer type. */
export type Response =
  | { choice: number } // mcq: original option index
  | { choices: number[] } // multi
  | { values: string[] } // numeric parts (as typed) / formula parts (formula text)
  | { text: string } // short / long
  | { order: number[] }; // rank: original option indexes, first = top priority

export type AutoMark = {
  marks: number;
  max: number;
  correct?: boolean;
  knockout?: boolean;
  parts?: { ok: boolean; expected?: unknown; got?: unknown; note?: string }[];
  /** One line for the marker, e.g. "8 of 10 pairs in the right order". */
  note?: string;
  /** rank: share of item pairs in the right relative order (0–1). */
  agreement?: number;
};

export type ManualMark = {
  marks: number;
  lookForsHit?: number[];
  knockout?: boolean;
  note?: string;
  by?: number;
  at?: string;
  /** "ai" = provisional first mark from the AI, counted in the score until a person confirms or changes it. */
  source?: "ai" | "staff";
  /** The AI's suggestion for this answer, kept even after a person changes the mark. */
  ai?: { marks: number; reasoning: string; concerns: string[]; lookForsFound: number[]; knockout: boolean; at: string };
};

export type SectionResult = { section: Section; title: string; earned: number; max: number; pct: number | null; weight: number; pending: number };

/** Legacy single-word outcome kept for older screens. "Decline — knock-out" only appears on results saved before v2:
 *  knock-outs now cap the recommendation at "Needs further review" instead. */
export type Decision = "Strong" | "Recommended" | "Consider" | "Needs further review" | "Not suitable" | "Decline — knock-out" | "Marking in progress";

/** Score for one competency. earned/max cover marked questions only; pending = written answers still waiting for a mark;
 *  provisional = answers whose mark so far is the AI's first mark. */
export type CompetencyResult = { competency: string; earned: number; max: number; pct: number | null; questions: number; pending?: number; provisional?: number };

export type AttemptResult = {
  sections: SectionResult[];
  overall: number | null;
  /** Flags for HR (never an automatic decline). source: the candidate's chosen option, a marker, or the AI's first mark. */
  knockouts: { qidx: number; key: string; reason: string; source?: "answer" | "staff" | "ai" }[];
  pendingManual: number;
  /** Written answers whose only mark is the AI's first mark (counted, awaiting a person). */
  provisional?: number;
  decision: Decision;
  /** Spec labels (Strong candidate … Not recommended), from the score bands. A suggestion: HR confirms the outcome. */
  recommendation?: RecommendationId | "pending";
  competencies?: CompetencyResult[];
  integrity: {
    major: number;
    minor: number;
    byKind: Record<string, number>;
    pastedChars: number;
    offlineSeconds: number;
  };
  answered: number;
  total: number;
  /** The marking rules this was worked out with (server/src/assess/marking.ts MARKING_VERSION). */
  markingVersion?: number;
};

export type Cellish = Cell;

/** Whole-attempt AI evaluation (attempts.ai_report). Every point cites evidence from the answers. */
export type AiReport = {
  generatedAt: string;
  model: string;
  recommendation: RecommendationId;
  summary: string;
  strengths: { point: string; evidence: string }[];
  weaknesses: { point: string; evidence: string }[];
  concerns: { point: string; evidence: string }[];
  interviewAreas: string[];
  followUpQuestions: string[];
  competencyNotes: { competency: string; note: string }[];
  /** Per written answer: suggested marks (also saved into marking[idx].ai). */
  answers: { idx: number; suggestedMarks: number; max: number; reasoning: string; concerns: string[] }[];
};

/** Review state of a submitted attempt. */
export type ReviewStatus = "none" | "ai_pending" | "ai_marked" | "ai_failed" | "confirmed";
