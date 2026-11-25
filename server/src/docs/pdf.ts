// HR document → PDF with pdfkit (pure JavaScript), in the design of Puriflow's Word templates
// (content/templates/*.docx): the wave across the top with the logo, company details and QR code on the first
// page, a thin wave with PURIFLOW and the document's name on the pages after it, the faint logo behind the
// text, and on EVERY page the wave above a navy and green footer bar with the contact line, the employer and
// employee initials and "Page x of y" (pages are buffered so the total is known). Arial (as Liberation Sans),
// navy headings, a navy title band, tables with navy title rows and grey label cells, as the templates are.
// Long pasted text wraps and flows onto the next page instead of overflowing a box; very long words are broken.
import PDFDocument from "pdfkit";
import type { DocBlock, DocModel, FieldRow, Signer } from "../../../shared/docmodel.js";
import { HOUSE, HOUSE_FONT, fontBytes } from "./assets.js";

type Doc = InstanceType<typeof PDFDocument>;

export const PDF_MIME = "application/pdf";

/** The templates' colours. */
const C = {
  navy: "#0C4165",
  deep: "#06243B",
  grey: "#5F6F7C",
  green: "#83BE3F",
  text: "#243039",
  line: "#C9D3DB",
  label: "#F2F5F7",
  pale: "#B9D9EE",
  blank: "#A7B2BB",
  watermark: "#B03A2E",
};

const W = 595.28;
const H = 841.89;
/** The templates' margins: 51 pt at the sides; the body starts below the header and stops above the footer. */
const M = { left: 51, right: 51, top: 100, bottom: 90 };
/** Room for the first page's letterhead (the wave, logo, company details and QR code). */
const FIRST_TOP = 186;
const CW = W - M.left - M.right;
const FOOT_BAR = 24;

const F = { r: "Body", b: "Body-Bold", i: "Body-Italic", bi: "Body-BoldItalic" };
/** Body text: 9.5 pt at the templates' 1.1 line spacing. */
const BODY = 9.5;
const GAP = 1.1;

class Writer {
  doc: Doc;
  constructor(private model: DocModel) {
    this.doc = new PDFDocument({
      size: "A4",
      margins: M,
      autoFirstPage: false,
      bufferPages: true,
      lang: "en-ZA",
      displayTitle: true,
      info: {
        Title: model.title,
        Author: model.meta?.author ?? `${model.letterhead.legalName} t/a ${model.letterhead.tradingName}`,
        Subject: model.meta?.subject ?? model.title,
        Keywords: (model.meta?.keywords ?? []).join(", "),
        Creator: "Puriflow HR",
        Producer: "Puriflow HR",
      },
    });
    const d = this.doc;
    d.registerFont(F.r, fontBytes(HOUSE_FONT.regular));
    d.registerFont(F.b, fontBytes(HOUSE_FONT.bold));
    d.registerFont(F.i, fontBytes(HOUSE_FONT.italic));
    d.registerFont(F.bi, fontBytes(HOUSE_FONT.boldItalic));
    // every new page (added by us or by text flowing over) gets the right margins, and the faint logo behind its text
    d.on("pageAdded", () => {
      const first = d.bufferedPageRange().count === 1;
      d.page.margins = { ...M, top: first ? FIRST_TOP : M.top };
      try {
        d.image(HOUSE.watermark, 174.3, 297.6, { width: 247.5, height: 247.5 });
      } catch {
        /* without the picture the page is plain */
      }
      d.x = M.left;
      d.y = d.page.margins.top;
    });
    d.addPage();
  }

  get bottom() {
    return this.doc.page.height - this.doc.page.margins.bottom;
  }
  remaining() {
    return this.bottom - this.doc.y;
  }
  pageContentHeight() {
    return H - M.top - M.bottom;
  }
  newPage() {
    this.doc.addPage();
  }
  ensure(h: number) {
    if (h > this.remaining()) this.newPage();
  }
  gap(n: number) {
    // a gap never starts a page by itself
    this.doc.y = Math.min(this.doc.y + n, this.bottom);
  }
  atTop() {
    return this.doc.y <= this.doc.page.margins.top + 1;
  }
  height(text: string, font: string, size: number, width: number, lineGap = GAP) {
    return this.doc.font(font).fontSize(size).heightOfString(text || " ", { width, lineGap });
  }

  // ------------------------------------------------------------ title band
  titleBlock() {
    const d = this.doc;
    const { title, subtitle, reference, date } = this.model;
    const meta = [reference, date].filter(Boolean).join("   ·   ");
    const green = subtitle || meta;
    const padX = 13;
    const padY = 8.5;
    const tw = CW - padX * 2;
    const th = this.height(title, F.b, 14, tw, 1);
    const gh = green ? this.height(green, F.b, 8.5, tw, 1) + 2 : 0;
    const h = padY + th + gh + padY;
    const y = d.y;
    d.rect(M.left, y, CW, h).fillColor(C.navy).fill();
    d.font(F.b).fontSize(14).fillColor("#FFFFFF").text(title, M.left + padX, y + padY, { width: tw, lineGap: 1 });
    if (green) d.font(F.b).fontSize(8.5).fillColor(C.green).text(green, M.left + padX, d.y + 2, { width: tw, lineGap: 1 });
    d.y = y + h;
    if (subtitle && meta) {
      this.gap(4);
      d.font(F.r).fontSize(8).fillColor(C.grey).text(meta, M.left, d.y, { width: CW });
    }
    this.gap(14);
  }

  // ------------------------------------------------------------ blocks
  block(b: DocBlock) {
    switch (b.type) {
      case "heading":
        return this.heading(b.text, b.level ?? 1);
      case "paragraph":
        return this.paragraph(b.text, b);
      case "fields":
        return this.fields(b.rows, b.title);
      case "list":
        return this.list(b.items, !!b.ordered);
      case "table":
        return this.table(b.columns, b.rows, b.widths, !!b.titled, b.align, !!b.boldLast);
      case "signatures":
        return this.signatures(b.signers, b.intro);
      case "signatureLine":
        return this.signatureLine(b.label, b.image);
      case "note":
        return this.note(b.text);
      case "spacer":
        return this.gap(12);
      case "pageBreak":
        return this.newPage();
    }
  }

  /** Level 1: navy capitals over a thin grey rule, as the templates' numbered headings. Level 2: navy, bold. */
  heading(text: string, level: 1 | 2) {
    const d = this.doc;
    const size = level === 1 ? 10.5 : BODY;
    const shown = level === 1 ? text.toUpperCase() : text;
    const h = this.height(shown, F.b, size, CW, 1);
    if (!this.atTop()) this.gap(level === 1 ? 11 : 7);
    // keep a heading with at least two lines of what follows
    this.ensure(h + 36);
    d.font(F.b).fontSize(size).fillColor(C.navy).text(shown, M.left, d.y, { width: CW, lineGap: 1 });
    if (level === 1) {
      this.gap(3);
      d.moveTo(M.left, d.y).lineTo(W - M.right, d.y).lineWidth(0.5).strokeColor(C.line).stroke();
      this.gap(5.5);
    } else this.gap(3);
  }

  paragraph(text: string, o: { bold?: boolean; italic?: boolean; align?: "left" | "center" | "right" | "justify"; small?: boolean } = {}) {
    const d = this.doc;
    const font = o.bold && o.italic ? F.bi : o.bold ? F.b : o.italic ? F.i : F.r;
    const size = o.small ? 8.5 : BODY;
    // at least two lines on this page, or start on the next
    this.ensure(Math.min(this.height(text, font, size, CW), size * 2.8));
    d.font(font).fontSize(size).fillColor(o.small ? C.grey : C.text).text(text || " ", M.left, d.y, { width: CW, align: o.align ?? "left", lineGap: GAP });
    this.gap(5);
  }

  /** "Signature: ____" inside running text, with the signature picture standing on the line when there is one. */
  signatureLine(label: string, image?: string | null) {
    const d = this.doc;
    const imgH = 40;
    this.ensure(imgH + 14);
    const y0 = d.y;
    d.font(F.r).fontSize(8.5).fillColor(C.grey);
    const lw = d.widthOfString(`${label} `);
    const lineY = y0 + imgH;
    if (image) {
      try {
        d.image(Buffer.from(image, "base64"), M.left + lw, y0, { fit: [190, imgH], valign: "bottom" });
      } catch {
        /* an unreadable picture leaves the line to sign by hand */
      }
    }
    d.text(label, M.left, lineY - 10, { lineBreak: false });
    d.moveTo(M.left + lw, lineY).lineTo(M.left + lw + 200, lineY).lineWidth(0.6).strokeColor(C.blank).stroke();
    d.x = M.left;
    d.y = lineY + 8;
    this.gap(4);
  }

  note(text: string) {
    const d = this.doc;
    const pad = 8;
    const h = this.height(text, F.r, BODY, CW - pad * 2 - 4) + pad * 2;
    if (h > this.pageContentHeight() * 0.8) {
      // too long for a box: plain text
      return this.paragraph(text, { italic: true });
    }
    this.ensure(h);
    const y = d.y;
    d.rect(M.left, y, CW, h).fillColor(C.label).fill();
    d.rect(M.left, y, 3, h).fillColor(C.green).fill();
    d.font(F.r).fontSize(BODY).fillColor(C.text).text(text, M.left + pad + 4, y + pad, { width: CW - pad * 2 - 4, lineGap: GAP });
    d.y = y + h;
    this.gap(9);
  }

  /** Green squares or navy numbers in a hanging indent, as the templates' lists. */
  list(items: string[], ordered: boolean) {
    const d = this.doc;
    const at = 30;
    const indent = 45;
    items.forEach((item, i) => {
      const h = this.height(item, F.r, BODY, CW - indent);
      this.ensure(Math.min(h, 30));
      const y = d.y;
      if (ordered) d.font(F.b).fontSize(BODY).fillColor(C.navy).text(`${i + 1}.`, M.left + at - 8, y, { width: indent - at + 8, lineBreak: false });
      else d.font(F.b).fontSize(BODY).fillColor(C.green).text("▪", M.left + at, y, { lineBreak: false });
      d.font(F.r).fontSize(BODY).fillColor(C.text).text(item || " ", M.left + indent, y, { width: CW - indent, lineGap: GAP });
      this.gap(3.5);
    });
    this.gap(4);
  }

  /** Label and value rows: a navy title row, grey bold labels, navy values, thin grey rules. */
  fields(rows: FieldRow[], title?: string) {
    const d = this.doc;
    const labelW = Math.round(CW * 0.3345);
    const valueW = CW - labelW;
    const padX = 5.5;
    const padY = 3.5;
    const rowH = (r: FieldRow) => Math.max(17, Math.max(this.height(r.label, F.b, 9, labelW - padX * 2, 1), this.height(r.value || "—", F.r, BODY, valueW - padX * 2, GAP)) + padY * 2);
    if (title) {
      const th = this.height(title.toUpperCase(), F.b, 8.5, CW - padX * 2, 1) + 6;
      this.ensure(th + Math.min(rows[0] ? rowH(rows[0]) : 0, 60));
      const y = d.y;
      d.rect(M.left, y, CW, th).fillColor(C.navy).fill();
      d.font(F.b).fontSize(8.5).fillColor("#FFFFFF").text(title.toUpperCase(), M.left + padX, y + 3, { width: CW - padX * 2, lineGap: 1 });
      d.y = y + th;
    }
    for (const r of rows) {
      const h = rowH(r);
      if (h > this.remaining()) {
        if (h <= this.pageContentHeight()) this.newPage();
        else {
          this.longRow(r, labelW, valueW, padX);
          continue;
        }
      }
      const y = d.y;
      d.rect(M.left, y, labelW, h).fillColor(C.label).fill();
      d.rect(M.left, y, CW, h).lineWidth(0.5).strokeColor(C.line).stroke();
      d.moveTo(M.left + labelW, y).lineTo(M.left + labelW, y + h).stroke();
      const lh = this.height(r.label, F.b, 9, labelW - padX * 2, 1);
      const vh = this.height(r.value || "—", F.r, BODY, valueW - padX * 2, GAP);
      d.font(F.b).fontSize(9).fillColor(C.navy).text(r.label, M.left + padX, y + (h - lh) / 2, { width: labelW - padX * 2, lineGap: 1 });
      d.font(F.r).fontSize(BODY).fillColor(r.value ? C.navy : C.grey).text(r.value || "—", M.left + labelW + padX, y + (h - vh) / 2, { width: valueW - padX * 2, lineGap: GAP });
      d.y = y + h;
    }
    this.gap(12);
  }

  /** A value longer than a page: the label on the left, the text flowing on over the next pages. */
  longRow(r: FieldRow, labelW: number, valueW: number, pad: number) {
    const d = this.doc;
    if (this.remaining() < 60) this.newPage();
    const y = d.y;
    d.moveTo(M.left, y).lineTo(W - M.right, y).lineWidth(0.5).strokeColor(C.line).stroke();
    d.font(F.b).fontSize(9).fillColor(C.navy).text(r.label, M.left + pad, y + pad, { width: labelW - pad * 2, lineGap: 1 });
    d.font(F.r).fontSize(BODY).fillColor(C.navy).text(r.value, M.left + labelW + pad, y + pad, { width: valueW - pad * 2, lineGap: GAP });
    this.gap(pad);
    d.moveTo(M.left, d.y).lineTo(W - M.right, d.y).lineWidth(0.5).strokeColor(C.line).stroke();
  }

  table(columns: string[], rows: string[][], widths?: number[], titled = false, align?: ("left" | "right")[], boldLast = false) {
    const d = this.doc;
    const al = (i: number) => align?.[i] ?? "left";
    const n = Math.max(1, columns.length);
    const fr = widths && widths.length === n && widths.every((x) => x > 0) ? widths : columns.map(() => 1);
    const total = fr.reduce((a, b) => a + b, 0);
    const colW = fr.map((x) => (x / total) * CW);
    const pad = 5;
    const size = 9;
    // a titled cell: its first line bold, the rest below it
    const split = (t: string) => {
      const i = t.indexOf("\n");
      return titled && i > 0 ? [t.slice(0, i), t.slice(i + 1)] : null;
    };
    const textH = (t: string, font: string, w: number) => {
      const s2 = font === F.r ? split(t) : null;
      return s2 ? this.height(s2[0]!, F.b, size, w, 1) + 2 + this.height(s2[1]!, F.r, size, w, 1) : this.height(t || " ", font, size, w, 1);
    };
    const cellH = (cells: string[], font: string) => Math.max(17, Math.max(...cells.map((t, i) => textH(t, font, colW[i]! - pad * 2))) + 7);
    const header = () => {
      const h = cellH(columns, F.b);
      const y = d.y;
      d.rect(M.left, y, CW, h).fillColor(C.navy).fill();
      let x = M.left;
      columns.forEach((c, i) => {
        d.font(F.b).fontSize(8.5).fillColor("#FFFFFF").text(c, x + pad, y + 3.5, { width: colW[i]! - pad * 2, lineGap: 1, align: al(i) });
        x += colW[i]!;
      });
      d.y = y + h;
      return h;
    };
    const headH = cellH(columns, F.b);
    this.ensure(headH + Math.min(rows[0] ? cellH(rows[0], F.r) : 0, 60));
    header();
    rows.forEach((row, ri) => {
      const cells = columns.map((_, i) => row[i] ?? "");
      const font = boldLast && ri === rows.length - 1 ? F.b : F.r;
      const h = cellH(cells, F.r);
      if (h > this.remaining()) {
        if (h + headH <= this.pageContentHeight()) {
          this.newPage();
          header();
        } else {
          // a row longer than a page: each cell as a labelled paragraph, flowing on
          this.gap(4);
          cells.forEach((t, i) => {
            d.font(F.b).fontSize(size).fillColor(C.navy).text(`${columns[i]}:`, M.left, d.y, { width: CW, continued: false });
            d.font(F.r).fontSize(size).fillColor(C.text).text(t || "—", M.left, d.y, { width: CW, lineGap: 1 });
            this.gap(3);
          });
          d.moveTo(M.left, d.y).lineTo(W - M.right, d.y).lineWidth(0.5).strokeColor(C.line).stroke();
          return;
        }
      }
      const y = d.y;
      d.rect(M.left, y, CW, h).lineWidth(0.5).strokeColor(C.line).stroke();
      let x = M.left;
      cells.forEach((t, i) => {
        if (i > 0) d.moveTo(x, y).lineTo(x, y + h).lineWidth(0.5).strokeColor(C.line).stroke();
        const s2 = split(t);
        if (s2) {
          d.font(F.b).fontSize(size).fillColor(C.navy).text(s2[0]!, x + pad, y + 3.5, { width: colW[i]! - pad * 2, lineGap: 1 });
          d.font(F.r).fontSize(size).fillColor(C.text).text(s2[1]!, x + pad, d.y + 2, { width: colW[i]! - pad * 2, lineGap: 1 });
        } else d.font(font).fontSize(size).fillColor(C.text).text(t, x + pad, y + 3.5, { width: colW[i]! - pad * 2, lineGap: 1, align: al(i) });
        x += colW[i]!;
      });
      d.y = y + h;
    });
    this.gap(12);
  }

  /** Grey panels side by side, as the templates' signature panels: who signs, name, signature and date. */
  signatures(signers: Signer[], intro?: string) {
    const d = this.doc;
    if (intro) this.paragraph(intro);
    const colGap = 12;
    const colW = (CW - colGap) / 2;
    const padX = 8;
    const padY = 7.5;
    const inner = colW - padX * 2;
    const imgH = 40;
    const lineGapY = 6.5;
    for (let i = 0; i < signers.length; i += 2) {
      const pair = signers.slice(i, i + 2);
      const blockH = (s: Signer) =>
        padY +
        this.height((s.role || "Signature").toUpperCase(), F.b, BODY, inner, 1) +
        5 +
        (s.name ? this.height(s.name, F.b, 9, inner - 30, 1) + lineGapY : 0) +
        (s.designation ? this.height(s.designation, F.b, 9, inner - 60, 1) + lineGapY : 0) +
        imgH +
        lineGapY +
        14 +
        padY;
      const h = Math.max(...pair.map(blockH));
      this.ensure(h + 6);
      const y0 = d.y;
      pair.forEach((s, j) => {
        const x = M.left + j * (colW + colGap);
        d.rect(x, y0, colW, h).fillColor(C.label).fill();
        let y = y0 + padY;
        const tx = x + padX;
        d.font(F.b).fontSize(BODY).fillColor(C.navy).text((s.role || "Signature").toUpperCase(), tx, y, { width: inner, lineGap: 1 });
        y = d.y + 5;
        const labelled = (label: string, value: string) => {
          d.font(F.r).fontSize(8.5).fillColor(C.grey).text(`${label} `, tx, y, { lineBreak: false });
          const lw = d.widthOfString(`${label} `);
          d.font(F.b).fontSize(9).fillColor(C.text).text(value, tx + lw, y - 0.3, { width: inner - lw, lineGap: 1 });
          y = d.y + lineGapY;
        };
        if (s.name) labelled("Name:", s.name);
        if (s.designation) labelled("Designation:", s.designation);
        // signature: the picture, a box to sign in online, or a line to sign by hand
        const fill = !s.image && !!this.model.fillable?.employee && /employee/i.test(s.role);
        d.font(F.r).fontSize(8.5).fillColor(C.grey).text("Signature:", tx, fill ? y + imgH / 2 - 3 : y + imgH - 10, { lineBreak: false });
        const sw = d.widthOfString("Signature: ");
        if (s.image) {
          try {
            d.image(Buffer.from(s.image, "base64"), tx + sw, y, { fit: [Math.min(inner - sw, 190), imgH], valign: "bottom" });
          } catch {
            /* an unreadable picture leaves the line blank to sign by hand */
          }
        } else if (fill) this.field("Employee signature", tx + sw, y + 4, Math.min(inner - sw, 190), imgH - 4, "Your signature");
        else d.moveTo(tx + sw, y + imgH).lineTo(tx + inner, y + imgH).lineWidth(0.6).strokeColor(C.blank).stroke();
        y += imgH + lineGapY;
        d.font(F.r).fontSize(8.5).fillColor(C.grey).text("Date:", tx, y, { lineBreak: false });
        const dw = d.widthOfString("Date: ");
        if (s.date) d.font(F.b).fontSize(9).fillColor(C.text).text(s.date, tx + dw, y - 0.3, { width: inner - dw, lineBreak: false });
        else if (fill) this.field("Date", tx + dw, y - 3, Math.min(inner - dw, 120), 14, "Date signed");
        else d.moveTo(tx + dw, y + 9).lineTo(tx + inner, y + 9).lineWidth(0.6).strokeColor(C.blank).stroke();
      });
      d.x = M.left;
      d.y = y0 + h;
      this.gap(8);
    }
    this.gap(4);
  }

  /**
   * A box for the employee to fill in on the copy sent to sign online. Its name is what Puriflow Forms shows (a name with
   * "signature" in it opens the signature pad; "Date", a date), so a second one on the same document is numbered.
   */
  private boxes = new Map<string, number>();
  field(name: string, x: number, y: number, w: number, h: number, tooltip: string) {
    const d = this.doc as Doc & { _fieldDict: (n: string, t: string | null, o: Record<string, unknown>) => Record<string, unknown> };
    if (!this.boxes.size) {
      d.font(F.r);
      d.initForm();
      // the tooltip (TU) is the label Puriflow Forms shows first; pdfkit has no option for it
      const base = d._fieldDict.bind(d);
      d._fieldDict = (n, t, o) => Object.assign(base(n, t, o), o.tooltip ? { TU: new String(o.tooltip) } : {});
    }
    d.roundedRect(x, y, w, h, 2).fillColor("#FFFFFF").fill();
    d.roundedRect(x, y, w, h, 2).lineWidth(0.6).strokeColor("#8FA5B8").stroke();
    const n = (this.boxes.get(name) ?? 0) + 1;
    this.boxes.set(name, n);
    // their signature, its date and their initials: Forms won't send it back without them (the owner, 16 Nov 2026:
    // "They need to put a signing date")
    d.formText(n === 1 ? name : `${name} ${n}`, x, y, w, h, { fontSize: h > 20 ? 0 : Math.min(10, h - 4), tooltip, required: true } as Record<string, unknown>);
  }

  // ------------------------------------------------------------ on every page
  decorate() {
    const d = this.doc;
    const range = d.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      d.switchToPage(i);
      const keep = d.page.margins.bottom;
      // drawing in the margins must never start a new page
      d.page.margins.bottom = 0;
      if (this.model.watermark) this.watermark(this.model.watermark);
      if (i === range.start) this.letterhead();
      else this.runningHeader();
      this.footer(i - range.start + 1, range.count);
      d.page.margins.bottom = keep;
    }
  }

  private picture(path: string, x: number, y: number, w: number, h: number) {
    try {
      this.doc.image(path, x, y, { width: w, height: h });
    } catch {
      /* a missing picture leaves its place empty */
    }
  }

  letterhead() {
    const d = this.doc;
    const lh = this.model.letterhead;
    this.picture(HOUSE.waveFirst, 0, 0, W, 97.5);
    this.picture(HOUSE.logo, M.left, 100.6, 66, 66);
    this.picture(HOUSE.qr, 485.9, 103.5, 58.5, 58.5);
    const x = 161;
    const w = 477 - x;
    let y = 106;
    const line = (t: string, font: string, size: number, color: string, after: number) => {
      d.font(font).fontSize(size).fillColor(color).text(t, x, y, { width: w, align: "right", lineGap: 0.6 });
      y = d.y + after;
    };
    line(`${lh.legalName}  t/a  ${lh.tradingName}`.toUpperCase(), F.b, 8.5, C.navy, 3.5);
    if (lh.address) line(lh.address, F.r, 6.5, C.grey, 2.5);
    line([lh.phone, lh.email, lh.website].filter(Boolean).join("   ·   "), F.r, 6.5, C.grey, 2.5);
    const extra = [lh.registrationNumber ? `Reg. ${lh.registrationNumber}` : "", lh.vatNumber ? `VAT Reg. ${lh.vatNumber}` : "", lh.slogan ? `“${lh.slogan}”` : ""].filter(Boolean).join("   ·   ");
    if (extra) line(extra, F.b, 6.5, C.green, 0);
    d.moveTo(0, 170.5).lineTo(W, 170.5).lineWidth(1).strokeColor(C.green).stroke();
  }

  runningHeader() {
    const d = this.doc;
    this.picture(HOUSE.waveTop, 0, 0, W, 45);
    this.picture(HOUSE.logo, M.left, 48, 24, 24);
    d.font(F.b).fontSize(7.5).fillColor(C.navy).text("PURIFLOW", M.left + 30, 64, { lineBreak: false });
    d.font(F.i).fontSize(7).fillColor(C.grey).text(this.model.footer?.label ?? this.model.title, M.left + 120, 64.5, { width: CW - 120, align: "right", lineBreak: false });
    d.moveTo(0, 76).lineTo(W, 76).lineWidth(1).strokeColor(C.green).stroke();
  }

  footer(page: number, pages: number) {
    const d = this.doc;
    const lh = this.model.letterhead;
    const barY = H - FOOT_BAR;
    this.picture(HOUSE.waveFoot, 0, barY - 52.5, W, 52.5);
    const split = 370;
    d.rect(0, barY, split, FOOT_BAR).fillColor(C.navy).fill();
    d.rect(split, barY, W - split, FOOT_BAR).fillColor(C.green).fill();
    const ty = barY + (FOOT_BAR - 6.5) / 2;
    d.font(F.r).fontSize(6.5).fillColor("#FFFFFF").text([lh.phone, lh.email, lh.website].filter(Boolean).join("   ·   "), M.left, ty, { width: 210, lineBreak: false });
    // initials, employer and employee, on every page
    const ini = this.model.footer?.initials;
    if (ini !== null) {
      let x = 265;
      d.font(F.r).fontSize(6.5).fillColor(C.pale).text("Initials:", x, ty, { lineBreak: false });
      x += d.widthOfString("Initials:") + 5;
      const mark = (value: string | null | undefined, employee: boolean) => {
        if (value) {
          d.font(F.b).fontSize(6.5).fillColor("#FFFFFF").text(value, x, ty, { lineBreak: false });
          x += d.widthOfString(value) + 4;
        } else if (employee && this.model.fillable?.employee) {
          this.field("Initials", x, barY + 5.5, 34, 13, "Your initials");
          x += 38;
        } else {
          d.moveTo(x, ty + 7).lineTo(x + 22, ty + 7).lineWidth(0.5).strokeColor(C.pale).stroke();
          x += 26;
        }
      };
      mark(ini?.employer, false);
      d.font(F.r).fontSize(6.5).fillColor(C.pale).text("/", x, ty, { lineBreak: false });
      x += 8;
      mark(this.model.fillable?.employee ? null : ini?.employee, true);
    }
    const label = this.model.footer?.label ?? this.model.title;
    d.font(F.b).fontSize(6.5).fillColor(C.deep).text(`${label}   ·   Page ${page} of ${pages}`, split + 6, ty, { width: W - split - 6 - M.right, align: "right", lineBreak: false });
  }

  watermark(text: string) {
    const d = this.doc;
    d.save();
    d.rotate(-35, { origin: [W / 2, H / 2] });
    d.opacity(0.08);
    d.font(F.b).fontSize(110).fillColor(C.watermark).text(text.toUpperCase(), 0, H / 2 - 64, { width: W, align: "center", lineBreak: false });
    d.restore();
    d.opacity(1);
  }

  async render(): Promise<Buffer> {
    const d = this.doc;
    const chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
      d.on("data", (c: Buffer) => chunks.push(c));
      d.on("end", () => resolve(Buffer.concat(chunks)));
      d.on("error", reject);
    });
    this.titleBlock();
    for (const b of this.model.blocks) this.block(b);
    this.decorate();
    d.end();
    return done;
  }
}

/** Render an HR document as a PDF file. */
export function renderPdf(model: DocModel): Promise<Buffer> {
  return new Writer(model).render();
}
