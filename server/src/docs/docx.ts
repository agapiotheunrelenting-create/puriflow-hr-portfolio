// HR document → Word (.docx) with the "docx" library. Same layout as the PDF: letterhead on the first
// page, a compact header after it, and a footer on every page (Word repeats headers and footers by
// itself) with the employer and employee initials and "Page x of y" fields.
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeightRule,
  ImageRun,
  LevelFormat,
  LineRuleType,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
  type IBorderOptions,
  type ParagraphChild,
} from "docx";
import type { DocBlock, DocModel, FieldRow, Signer } from "../../../shared/docmodel.js";
import { BODY_FONT, LOGO, logoPng } from "./assets.js";
import { imageInfo } from "./png.js";

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const C = { navy: "0C4165", grey: "5F6F7C", green: "83BE3F", text: "1E2A35", line: "C9D5DE", shade: "EEF4F8", zebra: "F7FAFC", red: "B03A2E" };
// twips (1/20 pt): A4 with 56 pt side margins, as in the PDF
const PAGE = { width: 11906, height: 16838 };
const MARGIN = { left: 1120, right: 1120, top: 1500, bottom: 1500, header: 560, footer: 400 };
const CONTENT = PAGE.width - MARGIN.left - MARGIN.right;

const NONE: IBorderOptions = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const NO_BORDERS = { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE };
const LINE: IBorderOptions = { style: BorderStyle.SINGLE, size: 4, color: C.line };
const CELL_BORDERS = { top: LINE, bottom: LINE, left: LINE, right: LINE };
const CELL_NONE = { top: NONE, bottom: NONE, left: NONE, right: NONE };
const pad = { top: 80, bottom: 80, left: 100, right: 100 };

/** Text with its line breaks kept (a single newline inside a paragraph). */
function runs(text: string, o: { bold?: boolean; italics?: boolean; size?: number; color?: string; allCaps?: boolean } = {}): TextRun[] {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  return lines.map((line, i) => new TextRun({ text: line, break: i > 0 ? 1 : undefined, bold: o.bold, italics: o.italics, size: o.size, color: o.color, allCaps: o.allCaps }));
}

const para = (text: string, o: { bold?: boolean; italics?: boolean; size?: number; color?: string; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; after?: number; before?: number; keepNext?: boolean; allCaps?: boolean } = {}) =>
  new Paragraph({
    children: runs(text, o),
    alignment: o.align,
    spacing: { after: o.after ?? 120, before: o.before ?? 0 },
    keepNext: o.keepNext,
  });

function image(png: Buffer, maxW: number, maxH: number) {
  const info = imageInfo(png);
  const w0 = info?.width || maxW;
  const h0 = info?.height || maxH;
  const s = Math.min(maxW / w0, maxH / h0);
  return new ImageRun({ type: "png", data: png, transformation: { width: Math.max(1, Math.round(w0 * s)), height: Math.max(1, Math.round(h0 * s)) } });
}

const ALIGN = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED } as const;

class Builder {
  private listInstance = 0;
  constructor(private model: DocModel) {}

  // ------------------------------------------------------------ header and footer
  letterhead() {
    const lh = this.model.letterhead;
    const right = (t: string, size: number, color: string, bold = false) =>
      new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { after: 20 }, children: [new TextRun({ text: t, size, color, bold })] });
    const lines = [right(`${lh.legalName} t/a ${lh.tradingName}`.toUpperCase(), 18, C.navy, true)];
    if (lh.address) lines.push(right(lh.address, 15, C.grey));
    lines.push(right([lh.phone, lh.email, lh.website].filter(Boolean).join("   ·   "), 15, C.grey));
    const extra = [lh.registrationNumber ? `Reg. ${lh.registrationNumber}` : "", lh.vatNumber ? `VAT Reg. ${lh.vatNumber}` : "", lh.slogan ? `“${lh.slogan}”` : ""].filter(Boolean).join("   ·   ");
    if (extra) lines.push(right(extra, 15, C.green, true));
    const logoW = 2700;
    return new Header({
      children: [
        new Table({
          width: { size: CONTENT, type: WidthType.DXA },
          columnWidths: [logoW, CONTENT - logoW],
          layout: TableLayoutType.FIXED,
          borders: NO_BORDERS,
          rows: [
            new TableRow({
              children: [
                new TableCell({
                  width: { size: logoW, type: WidthType.DXA },
                  borders: { ...CELL_NONE, bottom: { style: BorderStyle.SINGLE, size: 12, color: C.green } },
                  verticalAlign: VerticalAlign.CENTER,
                  margins: { bottom: 80 },
                  children: [new Paragraph({ children: [image(logoPng(), 162, (162 * LOGO.height) / LOGO.width)] })],
                }),
                new TableCell({
                  width: { size: CONTENT - logoW, type: WidthType.DXA },
                  borders: { ...CELL_NONE, bottom: { style: BorderStyle.SINGLE, size: 12, color: C.green } },
                  verticalAlign: VerticalAlign.CENTER,
                  margins: { bottom: 80 },
                  children: lines,
                }),
              ],
            }),
          ],
        }),
        ...this.watermarkLine(),
      ],
    });
  }

  runningHeader() {
    const logoW = 1600;
    return new Header({
      children: [
        new Table({
          width: { size: CONTENT, type: WidthType.DXA },
          columnWidths: [logoW, CONTENT - logoW],
          layout: TableLayoutType.FIXED,
          borders: NO_BORDERS,
          rows: [
            new TableRow({
              children: [
                new TableCell({
                  width: { size: logoW, type: WidthType.DXA },
                  borders: { ...CELL_NONE, bottom: { style: BorderStyle.SINGLE, size: 8, color: C.green } },
                  margins: { bottom: 60 },
                  children: [new Paragraph({ children: [image(logoPng(), 85, (85 * LOGO.height) / LOGO.width)] })],
                }),
                new TableCell({
                  width: { size: CONTENT - logoW, type: WidthType.DXA },
                  borders: { ...CELL_NONE, bottom: { style: BorderStyle.SINGLE, size: 8, color: C.green } },
                  verticalAlign: VerticalAlign.CENTER,
                  margins: { bottom: 60 },
                  children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: this.model.footer?.label ?? this.model.title, size: 17, color: C.grey })] })],
                }),
              ],
            }),
          ],
        }),
        ...this.watermarkLine(),
      ],
    });
  }

  watermarkLine() {
    const w = this.model.watermark;
    if (!w) return [];
    return [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 80 },
        children: [new TextRun({ text: `${w.toUpperCase()} — not the final document`, bold: true, size: 20, color: C.red, allCaps: true })],
      }),
    ];
  }

  footer() {
    const lh = this.model.letterhead;
    const ini = this.model.footer?.initials;
    const label = this.model.footer?.label ?? this.model.title;
    const box = (value: string | null | undefined) =>
      new TableCell({
        width: { size: 760, type: WidthType.DXA },
        borders: { top: { style: BorderStyle.SINGLE, size: 6, color: C.grey }, bottom: { style: BorderStyle.SINGLE, size: 6, color: C.grey }, left: { style: BorderStyle.SINGLE, size: 6, color: C.grey }, right: { style: BorderStyle.SINGLE, size: 6, color: C.grey } },
        verticalAlign: VerticalAlign.CENTER,
        margins: { top: 20, bottom: 20, left: 40, right: 40 },
        children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: value ?? "", bold: true, size: 18, color: C.text })] })],
      });
    const text = (t: string, w: number, o: { bold?: boolean; color?: string; size?: number; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; children?: ParagraphChild[] } = {}) =>
      new TableCell({
        width: { size: w, type: WidthType.DXA },
        borders: CELL_NONE,
        verticalAlign: VerticalAlign.CENTER,
        margins: { left: 40, right: 40 },
        children: [new Paragraph({ alignment: o.align, run: { size: o.size ?? 15, color: o.color ?? C.grey }, children: o.children ?? [new TextRun({ text: t, bold: o.bold, size: o.size ?? 15, color: o.color ?? C.grey })] })],
      });
    const widths = ini === null ? [CONTENT] : [800, 1000, 760, 1060, 760, CONTENT - 800 - 1000 - 760 - 1060 - 760];
    // each field in its own run with the same size, so every viewer formats the numbers like the text
    const fp = { size: 16, color: C.grey };
    const pageText = [
      new TextRun({ text: `${label}  ·  Page `, ...fp }),
      new TextRun({ children: [PageNumber.CURRENT], ...fp }),
      new TextRun({ text: " of ", ...fp }),
      new TextRun({ children: [PageNumber.TOTAL_PAGES], ...fp }),
    ];
    const cells =
      ini === null
        ? [text("", widths[0]!, { align: AlignmentType.RIGHT, children: pageText })]
        : [
            text("Initials", 800, { bold: true, color: C.navy, size: 16 }),
            text("Employer", 1000, { align: AlignmentType.RIGHT }),
            box(ini?.employer),
            text("Employee", 1060, { align: AlignmentType.RIGHT }),
            box(ini?.employee),
            text("", widths[5]!, { align: AlignmentType.RIGHT, children: pageText }),
          ];
    return new Footer({
      children: [
        new Paragraph({ border: { top: { style: BorderStyle.SINGLE, size: 4, color: C.line, space: 4 } }, spacing: { after: 60 }, children: [] }),
        new Table({
          width: { size: CONTENT, type: WidthType.DXA },
          columnWidths: widths,
          layout: TableLayoutType.FIXED,
          borders: NO_BORDERS,
          rows: [new TableRow({ height: { value: 340, rule: HeightRule.ATLEAST }, children: cells })],
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 100 },
          children: [new TextRun({ text: [lh.phone, lh.email, lh.website].filter(Boolean).join("   ·   "), size: 14, color: C.grey })],
        }),
      ],
    });
  }

  // ------------------------------------------------------------ body
  titleBlock(): (Paragraph | Table)[] {
    const { title, subtitle, reference, date } = this.model;
    const out: (Paragraph | Table)[] = [para(title, { bold: true, size: 34, color: C.navy, after: subtitle ? 40 : 60, allCaps: true })];
    if (subtitle) out.push(para(subtitle, { size: 22, color: C.grey, after: 40 }));
    const line = [reference, date].filter(Boolean).join("   ·   ");
    out.push(
      new Paragraph({
        border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: C.line, space: 6 } },
        spacing: { after: 240 },
        children: line ? [new TextRun({ text: line, size: 18, color: C.grey })] : [],
      }),
    );
    return out;
  }

  block(b: DocBlock): (Paragraph | Table)[] {
    switch (b.type) {
      case "heading":
        return [para(b.text, { bold: true, size: b.level === 2 ? 22 : 25, color: C.navy, before: b.level === 2 ? 120 : 200, after: 80, keepNext: true })];
      case "paragraph":
        return [para(b.text || " ", { bold: b.bold, italics: b.italic, size: b.small ? 18 : undefined, align: ALIGN[b.align ?? "left"], after: 140 })];
      case "fields":
        return [this.fields(b.rows, b.title), para("", { after: 120 })];
      case "list":
        return this.list(b.items, !!b.ordered);
      case "table":
        return [this.table(b.columns, b.rows, b.widths, !!b.titled), para("", { after: 120 })];
      case "signatures":
        return [...(b.intro ? [para(b.intro, { after: 160, keepNext: true })] : []), this.signatures(b.signers)];
      case "signatureLine":
        return [
          new Paragraph({
            children: [new TextRun({ text: `${b.label} `, font: "Calibri", size: 21, color: C.text }), b.image ? image(Buffer.from(b.image, "base64"), 170, 48) : new TextRun({ text: "______________________________", font: "Calibri", size: 21 })],
            spacing: { after: 140 },
          }),
        ];
      case "note":
        return [this.note(b.text), para("", { after: 80 })];
      case "spacer":
        return [para("", { after: 200 })];
      case "pageBreak":
        return [new Paragraph({ children: [new PageBreak()] })];
    }
  }

  fields(rows: FieldRow[], title?: string) {
    const labelW = Math.round(CONTENT * 0.34);
    const valueW = CONTENT - labelW;
    const trs: TableRow[] = [];
    if (title)
      trs.push(
        new TableRow({
          tableHeader: true,
          cantSplit: true,
          children: [
            new TableCell({
              columnSpan: 2,
              width: { size: CONTENT, type: WidthType.DXA },
              shading: { type: ShadingType.CLEAR, color: "auto", fill: C.navy },
              borders: CELL_BORDERS,
              margins: pad,
              children: [new Paragraph({ children: [new TextRun({ text: title.toUpperCase(), bold: true, size: 19, color: "FFFFFF" })] })],
            }),
          ],
        }),
      );
    for (const r of rows)
      trs.push(
        new TableRow({
          // long values may run on over a page break; short rows stay whole
          cantSplit: (r.value ?? "").length < 600,
          children: [
            new TableCell({
              width: { size: labelW, type: WidthType.DXA },
              shading: { type: ShadingType.CLEAR, color: "auto", fill: C.shade },
              borders: CELL_BORDERS,
              margins: pad,
              children: [new Paragraph({ children: runs(r.label, { bold: true, size: 19, color: C.navy }) })],
            }),
            new TableCell({
              width: { size: valueW, type: WidthType.DXA },
              borders: CELL_BORDERS,
              margins: pad,
              children: [new Paragraph({ children: runs(r.value || "—", { size: 20, color: r.value ? C.text : C.grey }) })],
            }),
          ],
        }),
      );
    return new Table({ width: { size: CONTENT, type: WidthType.DXA }, columnWidths: [labelW, valueW], layout: TableLayoutType.FIXED, rows: trs });
  }

  list(items: string[], ordered: boolean) {
    const instance = ++this.listInstance;
    return [
      ...items.map(
        (item) =>
          new Paragraph({
            children: runs(item || " "),
            numbering: { reference: ordered ? "pf-number" : "pf-bullet", level: 0, instance },
            spacing: { after: 80 },
          }),
      ),
      para("", { after: 60 }),
    ];
  }

  table(columns: string[], rows: string[][], widths?: number[], titled = false) {
    const n = Math.max(1, columns.length);
    // a titled cell: its first line bold (navy), the rest below it
    const cellRuns = (t: string) => {
      const i = t.indexOf("\n");
      return titled && i > 0 ? [...runs(t.slice(0, i), { bold: true, size: 19, color: C.navy }), new TextRun({ text: "", break: 1 }), ...runs(t.slice(i + 1), { size: 19 })] : runs(t, { size: 19 });
    };
    const fr = widths && widths.length === n && widths.every((x) => x > 0) ? widths : columns.map(() => 1);
    const total = fr.reduce((a, b) => a + b, 0);
    const colW = fr.map((x) => Math.floor((x / total) * CONTENT));
    const head = new TableRow({
      tableHeader: true,
      cantSplit: true,
      children: columns.map(
        (c, i) =>
          new TableCell({
            width: { size: colW[i]!, type: WidthType.DXA },
            shading: { type: ShadingType.CLEAR, color: "auto", fill: C.navy },
            borders: CELL_BORDERS,
            margins: pad,
            children: [new Paragraph({ children: runs(c, { bold: true, size: 19, color: "FFFFFF" }) })],
          }),
      ),
    });
    const body = rows.map(
      (row, ri) =>
        new TableRow({
          children: columns.map(
            (_, i) =>
              new TableCell({
                width: { size: colW[i]!, type: WidthType.DXA },
                shading: ri % 2 ? { type: ShadingType.CLEAR, color: "auto", fill: C.zebra } : undefined,
                borders: CELL_BORDERS,
                margins: pad,
                children: [new Paragraph({ children: cellRuns(row[i] ?? "") })],
              }),
          ),
        }),
    );
    return new Table({ width: { size: CONTENT, type: WidthType.DXA }, columnWidths: colW, layout: TableLayoutType.FIXED, rows: [head, ...body] });
  }

  signatures(signers: Signer[]) {
    const gap = 560;
    const colW = Math.floor((CONTENT - gap) / 2);
    const cell = (s: Signer | undefined) => {
      if (!s) return [new Paragraph({ children: [] })];
      const img = s.image ? Buffer.from(s.image, "base64") : null;
      return [
        new Paragraph({ spacing: { after: 40 }, keepNext: true, children: [new TextRun({ text: (s.role || "Signature").toUpperCase(), size: 15, bold: true, color: C.grey })] }),
        new Paragraph({
          keepNext: true,
          spacing: { after: 0 },
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: C.text, space: 2 } },
          children: img ? [image(img, 260, 62)] : [new TextRun({ text: " ", size: 60 })],
        }),
        new Paragraph({ keepNext: true, spacing: { before: 60, after: 0 }, children: runs(s.name || " ", { bold: true, size: 21 }) }),
        ...(s.designation ? [new Paragraph({ keepNext: true, spacing: { after: 0 }, children: runs(s.designation, { size: 19, color: C.grey }) })] : []),
        new Paragraph({ spacing: { before: 40, after: 0 }, children: [new TextRun({ text: `Date: ${s.date || "____________________"}`, size: 19 })] }),
      ];
    };
    const rows: TableRow[] = [];
    for (let i = 0; i < signers.length; i += 2) {
      rows.push(
        new TableRow({
          cantSplit: true,
          children: [
            new TableCell({ width: { size: colW, type: WidthType.DXA }, borders: CELL_NONE, margins: { bottom: 240 }, children: cell(signers[i]) }),
            new TableCell({ width: { size: gap, type: WidthType.DXA }, borders: CELL_NONE, children: [new Paragraph({ children: [] })] }),
            new TableCell({ width: { size: colW, type: WidthType.DXA }, borders: CELL_NONE, margins: { bottom: 240 }, children: cell(signers[i + 1]) }),
          ],
        }),
      );
    }
    return new Table({ width: { size: CONTENT, type: WidthType.DXA }, columnWidths: [colW, gap, colW], layout: TableLayoutType.FIXED, borders: NO_BORDERS, rows });
  }

  note(text: string) {
    return new Table({
      width: { size: CONTENT, type: WidthType.DXA },
      columnWidths: [CONTENT],
      layout: TableLayoutType.FIXED,
      rows: [
        new TableRow({
          children: [
            new TableCell({
              width: { size: CONTENT, type: WidthType.DXA },
              shading: { type: ShadingType.CLEAR, color: "auto", fill: C.shade },
              borders: { top: NONE, bottom: NONE, right: NONE, left: { style: BorderStyle.SINGLE, size: 24, color: C.green } },
              margins: { top: 120, bottom: 120, left: 180, right: 180 },
              children: [new Paragraph({ children: runs(text, { size: 20 }) })],
            }),
          ],
        }),
      ],
    });
  }

  build() {
    const m = this.model;
    const children: (Paragraph | Table)[] = [...this.titleBlock()];
    for (const b of m.blocks) children.push(...this.block(b));
    const footer = this.footer();
    return new Document({
      creator: "Puriflow HR",
      title: m.title,
      subject: m.meta?.subject ?? m.title,
      keywords: (m.meta?.keywords ?? []).join(", "),
      description: m.reference ?? undefined,
      styles: {
        default: {
          document: { run: { font: BODY_FONT.wordName, size: 21, color: C.text }, paragraph: { spacing: { line: 264, lineRule: LineRuleType.AUTO } } },
        },
      },
      numbering: {
        config: [
          {
            reference: "pf-bullet",
            levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 400, hanging: 260 } }, run: { color: C.green } } }],
          },
          {
            reference: "pf-number",
            levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 440, hanging: 340 } }, run: { color: C.navy } } }],
          },
        ],
      },
      sections: [
        {
          properties: {
            titlePage: true,
            page: { size: { width: PAGE.width, height: PAGE.height }, margin: MARGIN },
          },
          headers: { first: this.letterhead(), default: this.runningHeader() },
          footers: { first: footer, default: this.footer() },
          children,
        },
      ],
    });
  }
}

/** Render an HR document as a Word file. */
export function renderDocx(model: DocModel): Promise<Buffer> {
  return Packer.toBuffer(new Builder(model).build());
}
