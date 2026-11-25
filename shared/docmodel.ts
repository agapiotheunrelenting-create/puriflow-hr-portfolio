// The HR document model: one renderer-neutral description of a document (letterhead, title,
// reference, fields, sections, lists, tables, signatures, footer initials) that the server turns
// into both a Word (DOCX) and a PDF file. Contracts, warnings, grievances, performance reviews,
// terminations, Duties & Responsibilities and employee knowledge assessments all build one of these.
// Everything here is plain JSON so it can be stored, compared and sent to the browser.
import { saParts } from "./sa-time.js";

// ---------------------------------------------------------------- the model

/** Company details printed at the top of the first page (from Settings → Company, with Puriflow's defaults). */
export type Letterhead = {
  legalName: string;
  tradingName: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  vatNumber?: string;
  registrationNumber?: string;
  slogan?: string;
};

export type FieldRow = { label: string; value: string };

/** One person signing. `image` is a PNG (base64, no data: prefix); without it a blank line is printed to sign by hand. */
export type Signer = {
  /** e.g. "For and on behalf of the Employer", "Employee", "Witness" */
  role: string;
  name: string;
  designation?: string;
  /** printed date (already formatted), or blank for a "Date: ____" line */
  date?: string;
  image?: string | null;
};

export type DocBlock =
  | { type: "heading"; text: string; level?: 1 | 2 }
  | { type: "paragraph"; text: string; bold?: boolean; italic?: boolean; align?: "left" | "center" | "right" | "justify"; small?: boolean }
  | { type: "fields"; title?: string; rows: FieldRow[] }
  | { type: "list"; items: string[]; ordered?: boolean }
  /** titled: in each cell, the first line is a bold title and the lines after it are its description */
  | { type: "table"; columns: string[]; rows: string[][]; widths?: number[]; titled?: boolean; align?: ("left" | "right")[]; boldLast?: boolean }
  | { type: "signatures"; intro?: string; signers: Signer[] }
  /** one signature line inside running text (e.g. a contract's "Signature: ____"): the picture when signed, else a line */
  | { type: "signatureLine"; label: string; image?: string | null }
  | { type: "note"; text: string }
  | { type: "spacer" }
  | { type: "pageBreak" };

export type FooterInitials = {
  /** authorised employer / HR representative initials */
  employer?: string | null;
  employee?: string | null;
};

export type DocModel = {
  letterhead: Letterhead;
  title: string;
  subtitle?: string;
  /** e.g. "Ref PF-007/LT-12 · Version 2" */
  reference?: string;
  /** printed date line (already formatted) */
  date?: string;
  blocks: DocBlock[];
  footer?: {
    /** short document name for the footer, e.g. "Written Warning"; defaults to the title */
    label?: string;
    /** printed on every page: employer and employee initials (a blank box when not known) */
    initials?: FooterInitials | null;
  };
  /** a draft or a preview: "DRAFT" across every page, so it is never mistaken for the final document */
  watermark?: string | null;
  /** the copy sent to the employee to sign online (Puriflow Forms): their signature and date are boxes to fill in */
  fillable?: { employee: boolean } | null;
  meta?: { author?: string; subject?: string; keywords?: string[] };
};

// ---------------------------------------------------------------- status and versions

export const HR_DOC_STATUSES = ["draft", "final", "superseded", "void"] as const;
export type HrDocStatus = (typeof HR_DOC_STATUSES)[number];

export const HR_DOC_STATUS_LABEL: Record<HrDocStatus, string> = {
  draft: "Draft",
  final: "Final",
  superseded: "Superseded",
  void: "Void",
};

/** Only a draft can be changed. A final document is changed only by Revise (a new version). */
export const hrDocEditable = (status: string) => status === "draft";

/** The moves the server allows. A final is superseded only when its revision is finalised (never by hand). */
export function canMoveHrDoc(from: string, to: string, opts: { byRevision?: boolean } = {}) {
  if (from === "draft") return to === "final" || to === "void";
  if (from === "final") return to === "void" || (to === "superseded" && !!opts.byRevision);
  return false;
}

// ---------------------------------------------------------------- signature styles

export type SignatureStyleKey = "sans" | "elegant" | "formal" | "executive" | "restrained" | "classic";

/** Six professional signature styles (all SIL Open Font License fonts bundled under server/assets/fonts). */
export const SIGNATURE_STYLES: { key: SignatureStyleKey; label: string; description: string; file: string; family: string; italic?: boolean }[] = [
  { key: "sans", label: "Professional sans-serif", description: "Clean, light italic lettering. The most readable.", file: "Lato-LightItalic.ttf", family: "Lato Light", italic: true },
  { key: "elegant", label: "Elegant handwritten", description: "Light, flowing handwriting.", file: "Allura-Regular.ttf", family: "Allura" },
  { key: "formal", label: "Formal cursive", description: "Traditional copperplate cursive.", file: "PinyonScript-Regular.ttf", family: "Pinyon Script" },
  { key: "executive", label: "Executive", description: "Bold, confident signature stroke.", file: "MrDafoe-Regular.ttf", family: "Mr Dafoe" },
  { key: "restrained", label: "Restrained script", description: "Fine, even script with little flourish.", file: "Sacramento-Regular.ttf", family: "Sacramento" },
  { key: "classic", label: "Classic signature", description: "Natural pen signature, still easy to read.", file: "MsMadi-Regular.ttf", family: "Ms Madi" },
];
export const SIGNATURE_STYLE_KEYS = SIGNATURE_STYLES.map((s) => s.key) as [SignatureStyleKey, ...SignatureStyleKey[]];
export const DEFAULT_SIGNATURE_STYLE: SignatureStyleKey = "formal";
export const signatureStyle = (key: string | null | undefined) => SIGNATURE_STYLES.find((s) => s.key === key) ?? SIGNATURE_STYLES.find((s) => s.key === DEFAULT_SIGNATURE_STYLE)!;
/** The CSS font-family the web app uses for a style's live preview (served from /api/docs/fonts). */
export const signatureCssFamily = (key: string) => `PF Signature ${key}`;

// ---------------------------------------------------------------- small helpers

/** "Thabo" "van der Merwe" → "TVDM"; "Gugu" "Dlamini" → "GD". Letters only, at most 4. */
export function initialsOf(first: string | null | undefined, last?: string | null) {
  const words = `${first ?? ""} ${last ?? ""}`
    .split(/[\s-]+/)
    .map((w) => w.replace(/[^\p{L}]/gu, ""))
    .filter(Boolean);
  return words
    .map((w) => w[0]!.toUpperCase())
    .join("")
    .slice(0, 4);
}

/** Pasted text → paragraphs: blank lines separate paragraphs, single line breaks are kept inside one. */
export function paragraphsOf(text: string | null | undefined): string[] {
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .split(/\n\s*\n/)
    .map((p) => p.replace(/[  ]+$/gm, "").replace(/^\n+|\n+$/g, ""))
    .filter((p) => p.trim() !== "");
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "2026-10-11" (or a Date) → "11 October 2026". Anything else is returned as given. */
export function longDate(d: string | Date | null | undefined) {
  if (!d) return "";
  if (d instanceof Date) d = saParts(d).date; // dated in South Africa, not by the server's UTC clock
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  if (!m) return d;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

export type DataChange = { field: string; old: string | null; new: string | null };

function flatten(v: unknown, path: string, out: Map<string, string | null>) {
  if (v === null || v === undefined || v === "") {
    if (path) out.set(path, null);
    return;
  }
  if (Array.isArray(v)) {
    if (!v.length && path) out.set(path, null);
    v.forEach((x, i) => flatten(x, `${path}[${i}]`, out));
    return;
  }
  if (typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>);
    if (!entries.length && path) out.set(path, null);
    for (const [k, x] of entries) flatten(x, path ? `${path}.${k}` : k, out);
    return;
  }
  out.set(path, String(v));
}

/** Field-level differences between two versions of a form's data (nested objects and lists included). */
export function diffData(before: unknown, after: unknown): DataChange[] {
  const a = new Map<string, string | null>();
  const b = new Map<string, string | null>();
  flatten(before ?? {}, "", a);
  flatten(after ?? {}, "", b);
  const keys = [...new Set([...a.keys(), ...b.keys()])];
  const changes: DataChange[] = [];
  for (const k of keys) {
    const o = a.get(k) ?? null;
    const n = b.get(k) ?? null;
    if (o !== n) changes.push({ field: k, old: o, new: n });
  }
  return changes;
}

/** Stable JSON (sorted keys) so the same content always hashes the same. */
export function canonicalJson(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

/** Keys for server drafts: letters, digits and : _ - . only. */
export const DRAFT_KIND_RE = /^[a-z0-9][a-z0-9_-]{0,59}$/;
export const DRAFT_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,119}$/;
