// The HR forms (shared/hrforms.ts) as document kinds: drafts take anything half-filled, finalising checks what the
// form requires, and every form is laid out the same way — employee and details, the long answers, signatures.
import { z } from "zod";
import { HR_FORMS, PROBATION_OUTCOMES, RATING_LABELS, formTitle, selectValue, type DutySection, type FormDef, type FormField, type Person, type Rating } from "../../../shared/hrforms.js";
import { longDate, type DocBlock } from "../../../shared/docmodel.js";
import { baseModel, employeeFields, registerDocKind, signatureBlock, textBlocks, type SignerSlot } from "../docs/kinds.js";
import { DR_DEFAULTS } from "../docs/wording.js";

/** The form's wording for a key, or the built-in text. */
type Words = (key: string, fallback: string) => string;
const wordsOf =
  (wording: Record<string, string> | undefined): Words =>
  (key, fallback) =>
    wording?.[key] || fallback;

const isoDate = z
  .string()
  .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Choose a valid date")
  .optional()
  .nullable();

/** One duty can be a full pasted paragraph or several (spec §11): about 1,500 words a line, 200 lines, 60 duties. */
export const DUTY_MAX = 10000;
export const DUTY_TOO_LONG = "A duty can be up to 10,000 characters. Split a longer one into two duties.";
export const dutySections = z
  .array(
    z.object({
      title: z.string().max(400, "Keep a duty's heading under 400 characters"),
      items: z.array(z.string().max(DUTY_MAX, DUTY_TOO_LONG)).max(200, "A duty can have up to 200 lines. Split it into two duties."),
    }),
  )
  .max(60, "A form can hold up to 60 duties.");

function fieldSchema(f: FormField): Record<string, z.ZodTypeAny> {
  switch (f.type) {
    case "text":
      return { [f.key]: z.string().max(f.max ?? 300).optional().default("") };
    case "date":
      return { [f.key]: isoDate };
    case "long":
      return { [f.key]: z.string().max(f.max ?? 20000, `${f.label}: keep it under ${f.max ?? 20000} characters`).optional().default("") };
    case "select":
      return { [f.key]: z.string().max(200).optional().default(""), ...(f.other ? { [`${f.key}Other`]: z.string().max(200).optional().default("") } : {}) };
    case "people":
      return { [f.key]: z.array(z.object({ employeeId: z.number().int().positive().nullable().optional(), name: z.string().trim().max(160) })).max(30).optional().default([]) };
    case "duties":
      return { [f.key]: dutySections.optional().default([]) };
    case "ratings":
      return {
        [f.key]: z
          .array(z.object({ area: z.string().max(DUTY_MAX, DUTY_TOO_LONG), rating: z.number().int().min(1).max(5).nullable(), comment: z.string().max(4000).optional().default("") }))
          .max(400, "A review can rate up to 400 responsibilities.")
          .optional()
          .default([]),
      };
    case "signatory":
      return { [f.key]: z.number().int().positive().nullable().optional().default(null) };
    case "notice":
      return {};
  }
}

/** What finalising needs that a draft may still lack. */
function missing(def: FormDef, d: Record<string, unknown>): { key: string; message: string }[] {
  const out: { key: string; message: string }[] = [];
  for (const f of def.fields) {
    const v = d[f.key];
    if (f.type === "select" && v && !f.options.includes(String(v)) && !(f.other && v === "Other"))
      out.push({ key: f.key, message: `${f.label}: choose one of the options` });
    if (f.type === "select" && f.other && v === "Other" && !String(d[`${f.key}Other`] ?? "").trim()) out.push({ key: `${f.key}Other`, message: `${f.label}: say what "Other" is` });
    if (!f.required) continue;
    const empty =
      f.type === "duties"
        ? !(v as DutySection[] | undefined)?.some((s) => s.title.trim() || s.items.some((i) => i.trim()))
        : f.type === "ratings"
          ? !(v as Rating[] | undefined)?.some((r) => r.area.trim() && r.rating)
          : f.type === "people"
            ? !(v as Person[] | undefined)?.length
            : v == null || String(v).trim() === "";
    if (empty)
      out.push({
        key: f.key,
        message: f.type === "signatory" ? `Choose who signs (${f.label})` : f.type === "ratings" ? "Rate at least one responsibility" : `${f.label} is required`,
      });
  }
  for (const [first, then, message] of DATE_ORDER[def.kind] ?? []) {
    const a = String(d[first] ?? ""), b = String(d[then] ?? "");
    if (a && b && a > b) out.push({ key: then, message });
  }
  if (def.kind === "probation_review") {
    const extended = d.outcome === PROBATION_OUTCOMES[1];
    if (extended && !d.extendedTo) out.push({ key: "extendedTo", message: "Probation extended to: needed when probation is extended" });
    if (!extended && d.extendedTo && d.outcome) out.push({ key: "extendedTo", message: "Clear \"Probation extended to\", or choose Probation extended as the outcome" });
  }
  if (def.kind === "disciplinary_outcome") {
    if (d.outcome === "Dismissal" && !d.dismissalDate) out.push({ key: "dismissalDate", message: "Date of dismissal: needed for a dismissal (the 30 days to refer to the CCMA count from it)" });
    if (d.dismissalDate && typeof d.outcome === "string" && d.outcome !== "Dismissal" && d.outcome !== "Other" && d.outcome !== "")
      out.push({ key: "dismissalDate", message: "Clear the date of dismissal, or choose Dismissal as the outcome" });
  }
  return out;
}

/** Dates that can't come the wrong way round: [earlier, later, what to say]. Same day is fine. */
const DATE_ORDER: Record<string, [string, string, string][]> = {
  probation_review: [
    ["periodFrom", "periodTo", "Probation ends: before it started"],
    ["periodTo", "extendedTo", "Probation extended to: before the date it was to end"],
  ],
  performance_review: [
    ["periodFrom", "periodTo", "Review period: the end date is before the start date"],
    ["periodTo", "nextReview", "Next review: before the end of this review period"],
  ],
  written_warning: [["occurrenceDate", "date", "Date of occurrence: after the date of the warning"]],
  final_written_warning: [["occurrenceDate", "date", "Date of occurrence: after the date of the warning"]],
  disciplinary_hearing_notice: [["date", "hearingDate", "Hearing date: before the date of this notice"]],
  disciplinary_outcome: [
    ["hearingDate", "date", "Date: before the hearing"],
    ["hearingDate", "dismissalDate", "Date of dismissal: before the hearing"],
  ],
  termination: [
    ["startDate", "terminationDate", "Termination date: before the employment start date"],
    ["startDate", "lastWorkingDay", "Last working day: before the employment start date"],
    ["lastWorkingDay", "terminationDate", "Last working day: after the termination date"],
  ],
};

const dateText = (v: unknown) => (typeof v === "string" && v ? longDate(v) : "");

function buildBlocks(def: FormDef, d: Record<string, unknown>, employee: Parameters<typeof employeeFields>[0], w: Words): DocBlock[] {
  const details: { label: string; value: string }[] = [];
  const body: DocBlock[] = [];
  for (const field of def.fields) {
    const v = d[field.key];
    const f = { ...field, label: w(`label.${field.key}`, field.label) } as FormField;
    switch (f.type) {
      case "text":
        // the witness signs in the signature block; their name isn't repeated in the details
        if (f.key !== "witnessName" && String(v ?? "").trim()) details.push({ label: f.label, value: String(v).trim() });
        break;
      case "date":
        if (v) details.push({ label: f.label, value: dateText(v) });
        break;
      case "select":
        if (v) details.push({ label: f.label, value: selectValue(d, f.key) });
        break;
      case "people": {
        const people = (v as Person[] | undefined) ?? [];
        if (people.length) details.push({ label: f.label, value: people.map((p) => p.name).join(", ") });
        break;
      }
      case "long":
        if (String(v ?? "").trim()) body.push({ type: "heading", text: f.label, level: 2 }, ...textBlocks(String(v)));
        break;
      case "notice":
        body.push({ type: "heading", text: f.label, level: 2 }, { type: "note", text: w(`notice.${f.key}`, f.text) });
        break;
      case "duties":
        for (const s of (v as DutySection[] | undefined) ?? []) {
          const items = s.items.map((i) => i.trim()).filter(Boolean);
          if (!items.length) continue;
          body.push({ type: "heading", text: s.title.trim() || "Responsibilities", level: 2 }, { type: "list", items, ordered: true });
        }
        break;
      case "ratings": {
        const rows = ((v as Rating[] | undefined) ?? []).filter((r) => r.area.trim());
        if (rows.length)
          body.push(
            { type: "heading", text: f.label, level: 2 },
            { type: "table", columns: ["Responsibility", "Rating", "Comment"], widths: [3, 1.4, 3], rows: rows.map((r) => [r.area, r.rating ? RATING_LABELS[r.rating - 1]! : "—", r.comment ?? ""]) },
          );
        break;
      }
      case "signatory":
        break;
    }
  }
  return [employeeFields(employee, details), ...body];
}

/** Duties & Responsibilities in the owner's layout: employee details, the numbered duties (title and what it involves), acknowledgement. */
function dutiesBlocks(d: Record<string, unknown>, employee: Parameters<typeof employeeFields>[0], w: Words): DocBlock[] {
  const t = (k: keyof typeof DR_DEFAULTS) => w(k, DR_DEFAULTS[k]);
  const str = (k: string) => String(d[k] ?? "").trim();
  const duties = ((d.sections as DutySection[] | undefined) ?? [])
    .map((s) => ({ title: s.title.trim(), text: s.items.map((i) => i.trim()).filter(Boolean).join("\n") }))
    .filter((s) => s.title || s.text);
  return [
    { type: "paragraph", text: t("para.intro"), align: "justify" },
    {
      type: "fields",
      title: t("heading.details"),
      rows: [
        { label: t("label.name"), value: `${employee.first_name} ${employee.last_name}`.trim() },
        { label: t("label.position"), value: str("position") || (employee.job_title ?? "") },
        { label: t("label.natureOfEmployment"), value: str("natureOfEmployment") },
        { label: t("label.reportsTo"), value: str("reportsTo") },
      ],
    },
    { type: "heading", text: t("heading.duties"), level: 2 },
    { type: "paragraph", text: t("para.listIntro"), align: "justify" },
    {
      type: "table",
      columns: ["No.", "Duty / Responsibility"],
      widths: [0.6, 8],
      titled: true,
      rows: duties.map((x, i) => [String(i + 1), x.title && x.text ? `${x.title}\n${x.text}` : x.title || x.text]),
    },
    { type: "heading", text: t("heading.signatures"), level: 2 },
    { type: "paragraph", text: t("para.ack"), align: "justify" },
  ];
}

export function registerHrForms() {
  for (const def of HR_FORMS) {
    const shape = Object.assign({}, ...def.fields.map(fieldSchema), def.witness ? { witnessName: z.string().trim().max(160).optional().default("") } : {});
    const draftSchema = z.object(shape);
    const finalSchema = draftSchema.superRefine((d, ctx) => {
      for (const m of missing(def, d as Record<string, unknown>)) ctx.addIssue({ code: "custom", path: [m.key], message: m.message });
    });
    const hrOnly = def.group !== "Duties & performance";
    registerDocKind<Record<string, unknown>>({
      kind: def.kind,
      label: def.label,
      code: def.code,
      category: def.category,
      draftSchema: draftSchema as unknown as z.ZodType<Record<string, unknown>>,
      finalSchema: finalSchema as unknown as z.ZodType<Record<string, unknown>>,
      // discipline, grievances and termination are HR-only, like warnings on the personnel file
      caps: hrOnly ? { view: "team.edit", edit: "team.edit" } : { view: "team", edit: "team.edit" },
      title: (d) => formTitle(def, d),
      dateOf: (d) => (d.date as string) || (d.effectiveDate as string) || (d.periodTo as string) || null,
      signers: (d, _employee, wording) => {
        const w = wordsOf(wording);
        const slots: SignerSlot[] = [{ party: "employer", role: w("role.employer", def.employerRole), signatoryId: (d.signatoryId as number | null) ?? null }];
        if (def.employeeRole) slots.push({ party: "employee", role: w("role.employee", def.employeeRole), date: null });
        if (def.witness && String(d.witnessName ?? "").trim()) slots.push({ party: "witness", role: "Witness", name: String(d.witnessName).trim(), date: null });
        return slots;
      },
      build: (ctx) => ({
        ...baseModel(ctx, { label: formTitle(def, ctx.data) }),
        blocks: [
          ...(def.kind === "duties_responsibilities" ? dutiesBlocks(ctx.data, ctx.employee, wordsOf(ctx.wording)) : buildBlocks(def, ctx.data, ctx.employee, wordsOf(ctx.wording))),
          signatureBlock(ctx),
        ],
      }),
    });
  }
}
