// HR document kinds. Each kind (written warning, grievance, performance review, termination, D&R,
// knowledge assessment…) registers how its form data is checked, who signs, and how it is laid out as
// a DocModel. The versioned-document service (hrdocs.ts) does the rest: drafts, finalising with
// frozen signatures, DOCX and PDF, filing on the employee, revisions and history.
import { z } from "zod";
import type { Cap } from "../auth.js";
import { initialsOf, longDate, paragraphsOf, type DocBlock, type DocModel, type FooterInitials, type HrDocStatus, type Letterhead, type Signer } from "../../../shared/docmodel.js";
import type { EmpRow } from "../team/letters.js";

/** Who signs a document, in order. Employer slots name an authorised signatory (from the signatories list). */
export type SignerSlot =
  | { party: "employer"; role: string; signatoryId: number | null; date?: string | null }
  | { party: "employee"; role: string; date?: string | null }
  | { party: "witness" | "other"; role: string; name?: string; designation?: string; date?: string | null };

/** A signer with the details and picture that will be (or were, once final) printed. */
export type ResolvedSigner = {
  party: SignerSlot["party"];
  role: string;
  name: string;
  designation: string | null;
  initials: string | null;
  signatoryId: number | null;
  style: string | null;
  mode: "style" | "image" | null;
  date: string | null;
  image: Buffer | null;
};

export type BuildContext<T> = {
  data: T;
  employee: EmpRow;
  letterhead: Letterhead;
  signers: ResolvedSigner[];
  status: HrDocStatus | "preview";
  version: number;
  title: string;
  reference: string;
  /** the document's date, already written out ("11 October 2026") */
  date: string;
  /** employer and employee initials for the footer of every page */
  initials: FooterInitials;
  /** the form's printed wording (labels, fixed notices, signing lines): the version in force, or the one it was finalised with */
  wording?: Record<string, string>;
};

export type DocKind<T = any> = {
  kind: string;
  label: string;
  /** short code used in the reference line, e.g. "WW" */
  code: string;
  /** documents category the final DOCX and PDF are filed under (see CATEGORIES in documents.ts) */
  category: string;
  /** for checks and previews only: never filed on a real employee in production */
  internal?: boolean;
  /** what a draft may hold (lenient: half-filled forms are fine) */
  draftSchema: z.ZodType<T>;
  /** what finalising requires; defaults to the draft schema */
  finalSchema?: z.ZodType<T>;
  title: (data: T, employee: EmpRow) => string;
  /** the document's own date (ISO), if the form has one; otherwise the day it is finalised */
  dateOf?: (data: T) => string | null | undefined;
  signers: (data: T, employee: EmpRow, wording?: Record<string, string>) => SignerSlot[];
  build: (ctx: BuildContext<T>) => DocModel;
  /** who may see / change documents of this kind (defaults: team / team.edit) */
  caps?: { view?: Cap; edit?: Cap };
  /** top-level data fields hidden from people without the `sensitive` or `pay` right */
  restricted?: (field: string) => "sensitive" | "pay" | null;
};

const kinds = new Map<string, DocKind>();

export function registerDocKind<T>(def: DocKind<T>) {
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(def.kind)) throw new Error(`Bad document kind "${def.kind}"`);
  kinds.set(def.kind, def as DocKind);
  return def;
}
export const docKind = (kind: string) => kinds.get(kind);
export const listDocKinds = () => [...kinds.values()];

// ---------------------------------------------------------------- helpers for kinds

export const employeeName = (e: Pick<EmpRow, "first_name" | "last_name">) => `${e.first_name} ${e.last_name}`.trim();

/** The common parts of every HR document: letterhead, title, reference, date, footer initials, DRAFT mark. */
export function baseModel(ctx: BuildContext<unknown>, opts: { subtitle?: string; label?: string } = {}): Omit<DocModel, "blocks"> {
  return {
    letterhead: ctx.letterhead,
    title: ctx.title,
    subtitle: opts.subtitle,
    reference: ctx.reference,
    date: ctx.date,
    footer: { label: opts.label ?? ctx.title, initials: ctx.initials },
    watermark: ctx.status === "draft" || ctx.status === "preview" ? "Draft" : ctx.status === "void" ? "Void" : null,
    meta: { subject: ctx.title, keywords: ["Puriflow HR", ctx.reference] },
  };
}

/** The employee details most HR documents start with. */
export function employeeFields(e: EmpRow, extra: { label: string; value: string }[] = []): DocBlock {
  const base = [
    { label: "Employee", value: employeeName(e) },
    { label: "Employee number", value: e.employee_no ?? "" },
    { label: "Position", value: e.job_title ?? "" },
    { label: "Department", value: e.department ?? "" },
    ...(e.branch ? [{ label: "Branch / place of work", value: e.branch }] : []),
  ];
  // a form's own value for one of these (e.g. the position in a Duties & Responsibilities) replaces the file's
  const own = new Map(extra.map((r) => [r.label, r.value]));
  return {
    type: "fields",
    title: "Employee",
    rows: [...base.map((r) => (own.has(r.label) ? { label: r.label, value: own.get(r.label)! } : r)), ...extra.filter((r) => !base.some((b) => b.label === r.label))],
  };
}

/** Pasted text as paragraph blocks (blank lines separate paragraphs). */
export const textBlocks = (text: string | null | undefined): DocBlock[] => paragraphsOf(text).map((p) => ({ type: "paragraph", text: p }));

export function signatureBlock(ctx: BuildContext<unknown>, intro?: string): DocBlock {
  return {
    type: "signatures",
    intro,
    signers: ctx.signers.map(
      (s): Signer => ({
        role: s.role,
        name: s.name,
        designation: s.designation ?? undefined,
        date: s.date ?? undefined,
        image: s.image ? s.image.toString("base64") : null,
      }),
    ),
  };
}

export const employeeInitials = (e: Pick<EmpRow, "first_name" | "last_name">) => initialsOf(e.first_name, e.last_name);

const isoDate = z
  .string()
  .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Choose a valid date")
  .optional()
  .nullable();

// ---------------------------------------------------------------- internal test letter

const letterTestDraft = z.object({
  subject: z.string().trim().max(200).optional().default(""),
  date: isoDate,
  body: z.string().max(20000, "Keep the letter under 20,000 characters").optional().default(""),
  points: z.array(z.string().max(2000)).max(50).optional().default([]),
  rows: z
    .array(z.object({ item: z.string().max(500), detail: z.string().max(4000) }))
    .max(50)
    .optional()
    .default([]),
  signatoryId: z.number().int().positive().nullable().optional().default(null),
});
export type LetterTestData = z.infer<typeof letterTestDraft>;

const letterTestFinal = letterTestDraft.superRefine((d, ctx) => {
  if (!d.subject.trim()) ctx.addIssue({ code: "custom", path: ["subject"], message: "Enter a subject" });
  if (!d.body.trim()) ctx.addIssue({ code: "custom", path: ["body"], message: "Write the letter" });
  if (!d.signatoryId) ctx.addIssue({ code: "custom", path: ["signatoryId"], message: "Choose the authorised signatory" });
});

/** A plain letter used to check the whole pipeline (fields, long text, lists, a table, signatures). */
export const letterTest = registerDocKind<LetterTestData>({
  kind: "letter_test",
  label: "Test letter (internal check)",
  code: "LT",
  category: "letter",
  internal: true,
  draftSchema: letterTestDraft,
  finalSchema: letterTestFinal,
  title: (d) => (d.subject?.trim() ? `Test Letter: ${d.subject.trim()}` : "Test Letter"),
  dateOf: (d) => d.date,
  signers: (d) => [
    { party: "employer", role: "For and on behalf of Puriflow", signatoryId: d.signatoryId ?? null },
    { party: "employee", role: "Employee", date: null },
  ],
  build: (ctx) => {
    const d = ctx.data;
    const blocks: DocBlock[] = [employeeFields(ctx.employee, ctx.employee.start_date ? [{ label: "Start date", value: longDate(ctx.employee.start_date) }] : [])];
    blocks.push({ type: "heading", text: d.subject?.trim() || "Subject" });
    blocks.push(...textBlocks(d.body));
    if (d.points?.length) blocks.push({ type: "heading", text: "Points", level: 2 }, { type: "list", items: d.points });
    if (d.rows?.length) blocks.push({ type: "table", columns: ["Item", "Detail"], widths: [1, 2], rows: d.rows.map((r) => [r.item, r.detail]) });
    blocks.push(signatureBlock(ctx, "Signed on the dates below."));
    return { ...baseModel(ctx, { label: "Test Letter" }), blocks };
  },
});
