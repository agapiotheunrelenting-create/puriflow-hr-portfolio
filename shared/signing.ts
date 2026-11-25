// Preparing a document for signing (the owner, 10 Nov 2026: "some section i want candidates to choose and sign … as well
// as for me to select what i want to fill in e.g. date, witness … the features to do this on Puriflow Forms … before i
// send final contract either single or in bulk"). Boxes are placed on the pages the way Puriflow Forms places its own
// (+ Add field), each filled by the employee, by HR now, or by a witness with the employee. HR's are drawn into the PDF
// before it's sent; the employee's and the witness's travel in the Forms link as Forms' own added boxes, so Forms shows
// and fills them as if they had been added there. Positions are in PDF points from the top-left of the page, as Forms
// keeps them (its viewport at scale 1).

export type BoxKind = "signature" | "initials" | "date" | "text" | "checkbox" | "choice";
/** her: the employee, on the link. me: HR, now, before sending. witness: someone with the employee, on the link. */
export type Who = "her" | "me" | "witness";

export type Box = {
  id: string;
  kind: BoxKind;
  who: Who;
  /** shown to whoever fills it; for the employee it's also how Forms recognises it (signature, initials, date signed) */
  label: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** a choice's options ("I accept", "I don't accept") */
  options?: string[];
  /** HR's answer (me): text, a date (YYYY-MM-DD), a tick, the option chosen, or a signature as a PNG data URL */
  value?: string | boolean;
  /** the same box on every page (initials) */
  group?: string;
  /** HR's answer taken from the employee file ("Start date", "Employer"…): filled in again for each employee */
  source?: string;
  /** the employee's or witness's box: must be filled before the link sends it back. Unset: every kind but a tick box. */
  required?: boolean;
  /** HR's: the document's own box under it is left out of what's sent (blanked), nothing written in its place */
  omit?: boolean;
};

/**
 * Whether the person on the link must fill this box before sending it back (the owner, 22 Nov 2026: "They're not
 * allowed to … send the form … unless they fill in all the required areas"). Every box HR put there for them, except a
 * tick box (often a choice, not a must), unless HR says otherwise.
 */
export const mustFill = (b: Pick<Box, "kind" | "required">) => b.required ?? b.kind !== "checkbox";

export const BOX_KINDS: { kind: BoxKind; label: string; w: number; h: number }[] = [
  { kind: "signature", label: "Signature", w: 170, h: 42 },
  { kind: "initials", label: "Initials", w: 60, h: 24 },
  { kind: "date", label: "Date", w: 100, h: 20 },
  { kind: "text", label: "Text", w: 170, h: 20 },
  { kind: "checkbox", label: "Tick box", w: 14, h: 14 },
  { kind: "choice", label: "Choice", w: 200, h: 20 },
];
export const boxSize = (kind: BoxKind) => BOX_KINDS.find((k) => k.kind === kind)!;

export const WHO_LABEL: Record<Who, string> = { her: "Employee", me: "Me, now", witness: "Witness with them" };

/** The label a new box starts with, by who fills it (Forms' Sign all fills "your" signature and initials, never a witness's). */
export function defaultLabel(kind: BoxKind, who: Who): string {
  if (who === "witness") return kind === "signature" ? "Witness signature" : kind === "date" ? "Witness date" : kind === "initials" ? "Witness initials" : "Witness name";
  if (kind === "signature") return who === "me" ? "Signature for Puriflow" : "Your signature";
  if (kind === "initials") return "Initials";
  if (kind === "date") return who === "me" ? "Date" : "Date signed";
  if (kind === "checkbox") return "I agree";
  if (kind === "choice") return "Your choice";
  return who === "me" ? "Name" : "Your answer";
}

/** HR's boxes still to fill in before sending (a tick box may be left unticked). */
export const unfilled = (boxes: Box[]) => boxes.filter((b) => b.who === "me" && !b.omit && b.kind !== "checkbox" && !(typeof b.value === "string" && b.value.trim()));

/** A Forms added-box definition (Forms' customDef): the employee's and the witness's boxes in the link. */
export type FormsCustomDef = {
  kind: string;
  label: string;
  key: string;
  rects: { page: number; x: number; y: number; w: number; h: number }[];
  options?: string[];
  multi?: boolean;
  /** Forms won't send it back without this box (a signature, initials, the date signed) */
  required?: boolean;
  /** a date that fills itself with the day it's signed */
  today?: boolean;
};

const r1 = (n: number) => Math.round(n * 10) / 10;

/** The boxes the employee and the witness fill, as Forms' added boxes (initials are text boxes called "Initials" there). */
export function formsCustomDefs(boxes: Box[]): FormsCustomDef[] {
  return boxes
    .filter((b) => b.who !== "me")
    .map((b) => ({
      kind: b.kind === "initials" ? "text" : b.kind,
      label: b.label.trim() || defaultLabel(b.kind, b.who),
      key: `hr-${b.id}`,
      rects: [{ page: b.page, x: r1(b.x), y: r1(b.y), w: r1(b.w), h: r1(b.h) }],
      ...(b.kind === "choice" ? { options: (b.options ?? []).map((o) => o.trim()).filter(Boolean), multi: false } : {}),
      ...(mustFill(b) ? { required: true } : {}),
      ...(b.kind === "date" ? { today: true } : {}),
    }));
}

/** What is remembered for the next document of the same kind: the boxes, with HR's typed text but never a signature. */
export function rememberable(boxes: Box[]): Box[] {
  return boxes.map((b) => {
    const { value, ...rest } = b;
    // a box filled from the file keeps where it comes from, not this employee's value
    if (b.source) return rest;
    const keep = b.who === "me" && (b.kind === "text" || b.kind === "choice" || b.kind === "checkbox") && value !== undefined && value !== "";
    return keep ? { ...rest, value } : rest;
  });
}

/** Boxes filled from the file get this employee's values (a value no longer on the file leaves the box empty). */
export function fillFromFile(boxes: Box[], values: Record<string, string>): Box[] {
  return boxes.map((b) => (b.who === "me" && b.source ? { ...b, value: values[b.source] ?? "" } : b));
}

/** A signature HR drew, as kept with a send in progress (a PNG, not too large). */
const isSignaturePng = (v: unknown): v is string => typeof v === "string" && v.startsWith("data:image/png;base64,") && v.length < 200_000;

/**
 * Remembered boxes on a document with `pages` pages: those that still fit, a date of HR's set to today. `keep` (a send
 * saved part-way, to carry on with) keeps every answer as it was, HR's date and signature too.
 */
export function restoreLayout(saved: unknown, pages: number, today: string, opts: { keep?: boolean } = {}): Box[] {
  if (!Array.isArray(saved)) return [];
  const out: Box[] = [];
  for (const raw of saved) {
    const b = raw as Partial<Box>;
    if (!b || typeof b !== "object" || !BOX_KINDS.some((k) => k.kind === b.kind) || !(b.who === "her" || b.who === "me" || b.who === "witness")) continue;
    if (typeof b.page !== "number" || b.page < 0 || b.page >= pages) continue;
    if (![b.x, b.y, b.w, b.h].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) continue;
    out.push({
      id: typeof b.id === "string" && /^[\w-]{1,40}$/.test(b.id) ? b.id : `b${out.length}`,
      kind: b.kind!,
      who: b.who,
      label: String(b.label ?? "").slice(0, 80),
      page: b.page,
      x: b.x!,
      y: b.y!,
      w: b.w!,
      h: b.h!,
      ...(b.kind === "choice" ? { options: (Array.isArray(b.options) ? b.options : []).map(String).slice(0, 10) } : {}),
      ...(b.group ? { group: String(b.group).slice(0, 40) } : {}),
      ...(b.who === "me" && typeof b.source === "string" && b.source ? { source: b.source.slice(0, 60) } : {}),
      ...(b.who !== "me" && typeof b.required === "boolean" ? { required: b.required } : {}),
      ...(b.who === "me" && b.omit === true ? { omit: true } : {}),
      ...(opts.keep
        ? b.who === "me" && (b.kind === "signature" ? isSignaturePng(b.value) : typeof b.value === "string" || typeof b.value === "boolean")
          ? { value: b.kind === "signature" ? b.value : typeof b.value === "string" ? b.value.slice(0, 500) : b.value }
          : {}
        : b.who === "me" && b.kind === "date"
          ? { value: today }
          : b.value !== undefined && b.kind !== "signature"
            ? { value: b.value }
            : {}),
    });
  }
  return out;
}

/** "10 November 2026" for a YYYY-MM-DD date drawn into the document. */
export function longDate(iso: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}

/** The text HR's answer is drawn as (a signature is a picture, a tick is drawn). */
export function stampText(b: Box): string {
  if (b.kind === "date" && typeof b.value === "string") return longDate(b.value);
  return typeof b.value === "string" ? b.value.trim() : "";
}

type Rect = { x: number; y: number; w: number; h: number };
const inside = (x: number, y: number, r: Rect) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
/**
 * One of HR's boxes answers one of a form's own boxes when the middle of either is inside the other (either way up:
 * the page seen from the top or PDF space from the bottom). That box of the form's then shows HR's answer instead.
 */
export const answers = (field: Rect, mine: Rect) => inside(field.x + field.w / 2, field.y + field.h / 2, mine) || inside(mine.x + mine.w / 2, mine.y + mine.h / 2, field);

/** Layout keys: one per kind of document (the same template or form), or the uploaded file itself. */
export const layoutKey = (kind: "contract" | "hrdoc" | "letter" | "file" | "form", ref: string | number) => `${kind}:${String(ref).slice(0, 120)}`;

// ---------------------------------------------------------------- filling HR's own boxes in one go (the owner, 11 Nov 2026,
// "Add these features": Puriflow Forms' Sign all, initials everywhere, "Use these … in N more places?", remembered answers)

/** What one of HR's boxes takes, so one answer goes everywhere the same answer belongs. Null: someone else's, or one of a kind. */
export type Slot = "signature" | "initials" | "name" | "designation" | "date" | `label:${string}`;
/** A box HR fills on someone else's behalf (a witness's name): never filled with HR's own name or signature. */
const SOMEONE_ELSE = /\b(witness|employee|candidate)\b/i;
export function slotOf(b: Box): Slot | null {
  if (b.who !== "me" || b.omit || SOMEONE_ELSE.test(b.label)) return null;
  if (b.kind === "signature") return "signature";
  if (b.kind === "initials" || (b.kind === "text" && /\binitials?\b/i.test(b.label))) return "initials";
  if (b.kind === "date") return "date";
  if (b.kind !== "text" || b.source) return null;
  const l = b.label.trim().toLowerCase();
  if (/^(name|names|full names?|print(ed)? name|name and surname|(authori[sz]ed )?(signatory|representative)('?s)?( full)?( name)?|name of (the )?(authori[sz]ed )?(signatory|representative)|signed by|for and on behalf of( the employer)?)$/.test(l)) return "name";
  if (/\b(designation|capacity)\b/.test(l)) return "designation";
  return l ? `label:${l}` : null;
}

const empty = (b: Box) => b.value === undefined || b.value === "" || b.value === false;

/** The other empty boxes of HR's that take the same answer as `b` ("Use these initials in 8 more places?"). */
export const sameAnswerBoxes = (all: Box[], b: Box) => {
  const slot = slotOf(b);
  return slot && slot !== "date" ? all.filter((x) => x.id !== b.id && empty(x) && slotOf(x) === slot) : [];
};

/** What Sign all fills: HR's empty signature, initials, name, designation and date boxes (never a witness's). */
export const signAllBoxes = (all: Box[]) => all.filter((b) => empty(b) && ["signature", "initials", "name", "designation", "date"].includes(slotOf(b) ?? ""));

/** The places to sign or initial still empty (Sign all is offered for one or more). */
export const signAllCount = (all: Box[]) => all.filter((b) => empty(b) && (slotOf(b) === "signature" || slotOf(b) === "initials")).length;

/** Who HR is when signing (Settings › Signatories, else the user): what fills HR's boxes by themselves. */
export type MyDetails = { name: string; designation: string; initials: string; signature: string | null; today: string };

/**
 * What one of HR's boxes is filled with the moment it's placed (the owner, 22 Nov 2026: "signing as myself … it would
 * automatically put my name, date"): the signature saved for the signatory, their initials, name, designation, today.
 * Undefined: nothing known for it (a box of someone else's, or a question only HR can answer).
 */
export function autoValue(b: Box, me: MyDetails): string | undefined {
  const slot = slotOf(b);
  const v = slot === "signature" ? me.signature : slot === "initials" ? me.initials : slot === "name" ? me.name : slot === "designation" ? me.designation : slot === "date" ? me.today : null;
  return v || undefined;
}

/** HR's boxes filled with what's known about them, where still empty (a box filled from the file keeps its source). */
export const withMyDetails = (boxes: Box[], me: MyDetails | null): Box[] =>
  me ? boxes.map((b) => (b.who === "me" && empty(b) ? { ...b, ...(autoValue(b, me) !== undefined ? { value: autoValue(b, me) } : {}) } : b)) : boxes;

/** Never remembered on the device: identity, tax, bank and pay details. */
const NEVER_REMEMBER = /\b(id|identity|passport|tax|income|bank|account|branch|salary|wage|pay|permit)\b/i;
/** A plain answer of HR's worth offering again on the next document with a box of the same name ("Use “Themba”"). */
export function rememberedAnswer(b: Box): { label: string; value: string } | null {
  const slot = slotOf(b);
  if (!slot || !slot.startsWith("label:") || NEVER_REMEMBER.test(b.label)) return null;
  if (typeof b.value !== "string" || !b.value.trim() || b.value.length > 120) return null;
  return { label: slot.slice(6), value: b.value.trim() };
}

// ---------------------------------------------------------------- the employee's signature on every page

/**
 * The employee's (or candidate's) signature at the bottom right of every page (the owner, 21 Nov 2026: "an employee or
 * candidate signature field at the bottom-right corner of every page … without interfering with existing text, footers,
 * company branding or page numbering"; 22 Nov: "you didn't even build that"). One box per page, all one group, so
 * Forms' Sign all fills every page with one signature.
 */
export const PAGE_SIGN = { group: "every-page-signature", label: "Your signature", w: 130, h: 34, margin: 20 } as const;

/** Documents that get it: contracts, letters, HR documents and uploaded files; never a company form (the payroll form). */
export const pageSignFor = (itemKey: string) => /^(contract|letter|hrdoc|file):/.test(itemKey);

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Where the signature goes on a page: the clear space nearest the bottom-right corner. `ink` marks what the page draws
 * (rows × cols cells of `cell` points: text, the letterhead, the footer, page numbers, lines); `avoid` adds what's there
 * but not drawn (an empty box of the form, a box already placed). Searched from the bottom margin up and from the right
 * margin left, over the bottom right part of the page only; a smaller box when the full one doesn't fit; null when the
 * page has no clear space there (HR places it by hand).
 */
export function pageSignSpot(ink: Uint8Array, cols: number, rows: number, cell: number, page: { w: number; h: number }, avoid: Rect[] = []): Rect | null {
  const pad = 2;
  const clear = (r: Rect) => {
    if (avoid.some((a) => overlaps({ x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad }, a))) return false;
    const c0 = Math.max(0, Math.floor((r.x - pad) / cell));
    const c1 = Math.min(cols, Math.ceil((r.x + r.w + pad) / cell));
    const r0 = Math.max(0, Math.floor((r.y - pad) / cell));
    const r1 = Math.min(rows, Math.ceil((r.y + r.h + pad) / cell));
    for (let y = r0; y < r1; y++) for (let x = c0; x < c1; x++) if (ink[y * cols + x]) return false;
    return true;
  };
  // the full size where there's room; smaller where the text runs close to the footer (the letters' first page)
  for (const size of [
    { w: PAGE_SIGN.w, h: PAGE_SIGN.h },
    { w: 110, h: 28 },
    { w: 90, h: 20 },
  ]) {
    const m = PAGE_SIGN.margin;
    for (let y = page.h - m - size.h; y >= page.h * 0.55; y -= cell / 2)
      for (let x = page.w - m - size.w; x >= page.w * 0.4; x -= cell / 2) {
        const r = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, ...size };
        if (clear(r)) return r;
      }
  }
  return null;
}

/** The every-page signature boxes for a document, from each page's spot (null: that page has no clear space). */
export function pageSignBoxes(spots: (Rect | null)[]): Box[] {
  return spots.flatMap((r, page) =>
    r ? [{ id: `ps${page}`, kind: "signature" as const, who: "her" as const, label: PAGE_SIGN.label, page, ...r, group: PAGE_SIGN.group, required: true }] : [],
  );
}
