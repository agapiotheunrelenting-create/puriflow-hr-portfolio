// HR's answers drawn into the document before it's sent (shared/signing.ts): a date, a name, a tick, a choice or a
// signature becomes part of the page, so the person signing sees it but can't change or remove it (as Puriflow Forms
// does with what the sender filled in). Positions arrive in PDF space (points from the bottom-left of the page, worked
// out from the page view with pdf.js), so a page that is cropped or turned still gets them in the right place.
import { answers } from "../../../shared/signing";
import { PDFDocument, PDFName, PDFRef, StandardFonts, drawObject, popGraphicsState, pushGraphicsState, rgb, translate, type PDFField } from "pdf-lib";

export type Stamp = {
  page: number;
  /** PDF space: bottom-left corner, width and height */
  rect: { x: number; y: number; w: number; h: number };
  text?: string;
  /** a signature: a PNG data URL */
  image?: string;
  tick?: boolean;
  /** the document's own box here is left out: blanked, nothing drawn */
  omit?: boolean;
};

const INK = rgb(0.06, 0.12, 0.24);

const pngBytes = (dataUrl: string) => {
  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

// The standard font can't draw every character a name may hold: anything else becomes its plain letter, or goes
const plain = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7e]/g, "");

type Rect = { x: number; y: number; w: number; h: number };
/** How much of `r` the stamp covers (0 to 1). */
const coverOf = (r: Rect, s: Rect) => (Math.max(0, Math.min(r.x + r.w, s.x + s.w) - Math.max(r.x, s.x)) * Math.max(0, Math.min(r.y + r.h, s.y + s.h) - Math.max(r.y, s.y))) / Math.max(1, r.w * r.h);

/**
 * A fillable form's own boxes that HR answered over (the payroll form's "For office use": employer, start date,
 * occupation, the job description): each stops being a box, so HR's answer is what shows and the employee isn't asked
 * it again on Puriflow Forms. A box HR's answer fills (most of it) is cleared, with anything the form printed in it
 * ("Start Date" in grey), so the answer reads cleanly; a bigger box HR answered inside keeps what it showed printed in
 * the page ("Gross Salary:"). Gives the boxes to clear, per page.
 */
function dropAnsweredFields(doc: PDFDocument, stamps: Stamp[]) {
  const clear: { page: number; rect: Rect }[] = [];
  if (!doc.catalog.has(PDFName.of("AcroForm"))) return clear;
  const form = doc.getForm();
  const pages = doc.getPages();
  for (const field of form.getFields()) {
    const widgets = field.acroField.getWidgets().map((w) => {
      const ref = doc.context.getObjectRef(w.dict);
      const page = (ref && doc.findPageForAnnotationRef(ref)) || (w.P() ? pages.find((p) => p.ref === w.P()) : undefined);
      return { w, ref, page, rect: w.getRectangle() };
    });
    const covered = widgets.some(({ page, rect: r }) => {
      const at = page ? pages.indexOf(page) : -1;
      return stamps.some((s) => s.page === at && answers({ x: r.x, y: r.y, w: r.width, h: r.height }, s.rect));
    });
    if (!covered) continue;
    for (const { w, ref, page, rect } of widgets) {
      if (!page) continue;
      const at = pages.indexOf(page);
      const r = { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
      // filled by HR's answer (a tick in a tick box keeps the box it's drawn in)
      const whole = stamps.some((s) => s.page === at && !s.tick && (s.omit || coverOf(r, s.rect) >= 0.6));
      if (whole) clear.push({ page: at, rect: r });
      // otherwise printed into the page as it looked (as pdf-lib's flatten does)
      const look = whole ? null : appearanceOf(form, field, w);
      if (look) {
        const key = page.node.newXObject("FlatWidget", look);
        page.pushOperators(pushGraphicsState(), translate(rect.x, rect.y), drawObject(key), popGraphicsState());
      }
      // then its box off the page (pdf-lib's removeField leaves a box that is its own object behind)
      if (ref) page.node.removeAnnot(ref);
    }
    dropField(doc, form, field);
  }
  return clear;
}

/**
 * The field out of the form, its boxes already off the page. Not pdf-lib's removeField: it reads each box's look first
 * and fails on a box that has none ("Unexpected N type: undefined", the owner's "Make 3 links", 22 Nov 2026: the empty
 * boxes of a contract made from Word have no look of their own).
 */
function dropField(doc: PDFDocument, form: ReturnType<PDFDocument["getForm"]>, field: PDFField) {
  try {
    form.acroForm.removeField(field.acroField);
  } catch {
    // not listed in the form (only on the page): nothing more to take out
  }
  const kids = field.acroField.normalizedEntries().Kids;
  for (let i = 0; i < kids.size(); i++) {
    const kid = kids.get(i);
    if (kid instanceof PDFRef) doc.context.delete(kid);
  }
  doc.context.delete(field.ref);
}

/** How a form's box looks now, when it has a look of its own (an empty one may have none). */
function appearanceOf(form: ReturnType<PDFDocument["getForm"]>, field: PDFField, w: unknown): PDFRef | null {
  try {
    return (form as unknown as { findWidgetAppearanceRef: (f: PDFField, w: unknown) => PDFRef }).findWidgetAppearanceRef(field, w);
  } catch {
    return null;
  }
}

/** The PDF with the stamps drawn in. An empty list gives the same bytes back. */
export async function stampPdf(bytes: Uint8Array, stamps: Stamp[]): Promise<Uint8Array> {
  if (!stamps.length) return bytes;
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  // the form's boxes HR's answers fill, cleared (inside their lines) before the answers are drawn
  for (const c of dropAnsweredFields(doc, stamps)) {
    const inset = Math.min(1, c.rect.w / 4, c.rect.h / 4);
    pages[c.page]?.drawRectangle({ x: c.rect.x + inset, y: c.rect.y + inset, width: c.rect.w - 2 * inset, height: c.rect.h - 2 * inset, color: rgb(1, 1, 1) });
  }
  for (const s of stamps) {
    const page = pages[s.page];
    if (!page) continue;
    const { x, y, w, h } = s.rect;
    if (s.image) {
      const img = await doc.embedPng(pngBytes(s.image));
      const scale = Math.min(w / img.width, h / img.height);
      const iw = img.width * scale;
      const ih = img.height * scale;
      page.drawImage(img, { x: x + (w - iw) / 2, y: y + (h - ih) / 2, width: iw, height: ih });
    } else if (s.tick) {
      // a tick drawn with two strokes (the standard font has no ✓)
      const t = Math.max(1, Math.min(w, h) / 8);
      page.drawLine({ start: { x: x + w * 0.15, y: y + h * 0.5 }, end: { x: x + w * 0.42, y: y + h * 0.2 }, thickness: t, color: INK });
      page.drawLine({ start: { x: x + w * 0.42, y: y + h * 0.2 }, end: { x: x + w * 0.88, y: y + h * 0.85 }, thickness: t, color: INK });
    } else if (s.text) {
      const text = plain(s.text);
      if (!text) continue;
      // as large as fits the box's height, then smaller until it fits its width
      let size = Math.max(6, Math.min(11, h * 0.7));
      while (size > 6 && font.widthOfTextAtSize(text, size) > w - 2) size -= 0.5;
      page.drawText(text, { x: x + 1, y: y + (h - size) / 2 + size * 0.22, size, font, color: INK, maxWidth: w - 1 });
    }
  }
  return doc.save({ updateFieldAppearances: false });
}
