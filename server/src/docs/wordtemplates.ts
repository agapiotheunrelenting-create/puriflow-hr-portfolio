// Word templates filled with docxtemplater (contracts and letters) meet the document foundation here:
// the representative's signature is put into the Word file only when they sign themselves, and the same
// filled-in Word file is turned into blocks for the PDF, so both say exactly the same thing.
import PizZip from "pizzip";
import type { DocBlock } from "../../../shared/docmodel.js";
import { imageInfo } from "./png.js";

/** What a template's [Representative signature] placeholder is filled with, to be replaced afterwards. */
export const SIGNATURE_MARK = "§§PURIFLOW-SIGNATURE§§";
const BLANK_LINE = "______________________________";
const EMU_PER_PX = 9525;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Replace every signature mark in a filled-in Word file: with the signature picture when the representative
 * signs it themselves, otherwise with a line to sign by hand.
 */
export function fillSignature(docx: Buffer, png: Buffer | null): Buffer {
  const zip = new PizZip(docx);
  const file = zip.file("word/document.xml");
  if (!file) return docx;
  let xml = file.asText();
  if (!xml.includes(SIGNATURE_MARK)) return docx;
  if (!png) {
    zip.file("word/document.xml", xml.split(SIGNATURE_MARK).join(BLANK_LINE));
    return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
  }
  const info = imageInfo(png);
  const maxW = 170;
  const maxH = 48;
  const scale = Math.min(maxW / (info?.width || maxW), maxH / (info?.height || maxH));
  const cx = Math.round((info?.width || maxW) * scale * EMU_PER_PX);
  const cy = Math.round((info?.height || maxH) * scale * EMU_PER_PX);

  const rid = "rIdPuriflowSignature";
  zip.file("word/media/puriflow-signature.png", png);
  const relsPath = "word/_rels/document.xml.rels";
  const rels = zip.file(relsPath)?.asText() ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  if (!rels.includes(`Id="${rid}"`))
    zip.file(
      relsPath,
      rels.replace("</Relationships>", `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/puriflow-signature.png"/></Relationships>`),
    );
  const types = zip.file("[Content_Types].xml")?.asText();
  if (types && !/Extension="png"/i.test(types)) zip.file("[Content_Types].xml", types.replace("<Types ", "<Types ").replace(/(<Types[^>]*>)/, '$1<Default Extension="png" ContentType="image/png"/>'));

  let n = 0;
  const drawing = () => {
    n++;
    return (
      `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${9000 + n}" name="Signature ${n}"/>` +
      `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
      `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
      `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${9000 + n}" name="signature.png"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
      `</a:graphicData></a:graphic></wp:inline></w:drawing>`
    );
  };
  // the run holding the mark keeps any other text around it, in the same formatting
  const run = new RegExp(`<w:r(?: [^>]*)?>((?:(?!</w:r>).)*?)<w:t(?: [^>]*)?>([^<]*?)${escapeRe(SIGNATURE_MARK)}([^<]*)</w:t>((?:(?!</w:r>).)*?)</w:r>`, "gs");
  xml = xml.replace(run, (_m, pre: string, before: string, after: string) => {
    const rpr = /<w:rPr>.*?<\/w:rPr>/s.exec(pre)?.[0] ?? "";
    const text = (t: string) => (t ? `<w:r>${rpr}<w:t xml:space="preserve">${t}</w:t></w:r>` : "");
    return `${text(before)}<w:r>${rpr}${drawing()}</w:r>${text(after)}`;
  });
  // a mark the pattern didn't catch must never show: fall back to a line
  zip.file("word/document.xml", xml.split(SIGNATURE_MARK).join(BLANK_LINE));
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

// ---------------------------------------------------------------- Word → blocks for the PDF

const XML_ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (m) => XML_ENTITIES[m] ?? m).replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)));

/** The top-level paragraphs and tables of a body, in order (tables can hold paragraphs and other tables). */
function topLevel(body: string): { kind: "p" | "tbl"; xml: string }[] {
  const out: { kind: "p" | "tbl"; xml: string }[] = [];
  let i = 0;
  while (i < body.length) {
    const p = body.slice(i).search(/<w:p[ >]|<w:p\/>|<w:tbl>/);
    if (p < 0) break;
    const at = i + p;
    if (body.startsWith("<w:tbl>", at)) {
      let depth = 0;
      let j = at;
      const re = /<w:tbl>|<\/w:tbl>/g;
      re.lastIndex = at;
      let m: RegExpExecArray | null;
      while ((m = re.exec(body))) {
        depth += m[0] === "<w:tbl>" ? 1 : -1;
        if (depth === 0) {
          j = m.index + m[0].length;
          break;
        }
      }
      out.push({ kind: "tbl", xml: body.slice(at, j) });
      i = j;
    } else if (body.startsWith("<w:p/>", at)) {
      i = at + 6;
    } else {
      const end = body.indexOf("</w:p>", at);
      if (end < 0) break;
      out.push({ kind: "p", xml: body.slice(at, end + 6) });
      i = end + 6;
    }
  }
  return out;
}

function paraText(p: string) {
  let out = "";
  for (const m of p.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)) out += m[0] === "<w:tab/>" ? "\t" : m[0] === "<w:br/>" ? "\n" : m[1];
  return decode(out).replace(/\t+/g, "  ").replace(/[ \u00a0]{3,}/g, "  ").trim();
}

/** Every text run is bold: a heading in these templates. */
const allBold = (p: string) => {
  const runs = [...p.matchAll(/<w:r(?: [^>]*)?>(.*?)<\/w:r>/gs)].filter((m) => /<w:t[ >]/.test(m[1]!) && /<w:t(?: [^>]*)?>[^<]*\S/.test(m[1]!));
  return runs.length > 0 && runs.every((m) => /<w:b\/>|<w:b w:val="(1|true)"\/>/.test(m[1]!));
};

function tableRows(tbl: string): string[][] {
  // rows of the outer table only: nested tables are flattened into their cell's text
  return [...tbl.matchAll(/<w:tr[ >].*?<\/w:tr>/gs)].map((tr) =>
    [...tr[0].matchAll(/<w:tc>.*?<\/w:tc>/gs)].map((tc) =>
      topLevel(tc[0])
        .filter((x) => x.kind === "p")
        .map((x) => paraText(x.xml))
        .filter(Boolean)
        .join("\n"),
    ),
  );
}

/**
 * A table of signing blocks ("FOR THE EMPLOYER — PURIFLOW / Name / Designation / Signature / Date / Witness" beside
 * "THE EMPLOYEE / …") becomes the PDF's signature block: one signer per cell, plus a witness where the cell has one.
 */
function signingTable(tbl: string, sig: string | null): DocBlock | null {
  const cells = [...tbl.matchAll(/<w:tc>.*?<\/w:tc>/gs)].map((m) => m[0]);
  if (!cells.some((c) => /Signature:/.test(paraText(c)))) return null;
  const signers: Extract<DocBlock, { type: "signatures" }>["signers"] = [];
  const witnesses: typeof signers = [];
  for (const cell of cells) {
    const lines = topLevel(cell)
      .filter((x) => x.kind === "p")
      .map((x) => ({ text: paraText(x.xml), xml: x.xml }))
      .filter((l) => l.text);
    if (!lines.some((l) => /^Signature:/.test(l.text))) continue;
    const value = (label: string) => {
      const v = lines.find((l) => l.text.startsWith(label))?.text.slice(label.length).trim() ?? "";
      return /^_+$/.test(v) ? "" : v;
    };
    const signed = lines.some((l) => /^Signature:/.test(l.text) && (l.xml.includes("<w:drawing>") || l.text.includes(SIGNATURE_MARK)));
    signers.push({ role: lines[0]!.text, name: value("Name:"), designation: value("Designation:") || undefined, image: signed ? sig : null });
    if (lines.some((l) => /^Witness:/.test(l.text))) witnesses.push({ role: "Witness", name: "" });
  }
  return signers.length ? { type: "signatures", signers: [...signers, ...witnesses] } : null;
}

/**
 * The body of a filled-in Word template as document blocks: headings (bold, short paragraphs), paragraphs,
 * numbered items, two-column tables as label/value fields, other tables as tables, and a signature mark as a
 * signature line (with the picture when given). Headers and footers are left out: the PDF has its own letterhead
 * and footer with the initials.
 */
export function docxToBlocks(docx: Buffer, o: { signature?: Buffer | null; skipTitle?: string | RegExp } = {}): DocBlock[] {
  const zip = new PizZip(docx);
  const xml = zip.file("word/document.xml")?.asText() ?? "";
  const body = /<w:body>(.*)<\/w:body>/s.exec(xml)?.[1] ?? "";
  const blocks: DocBlock[] = [];
  const sig = o.signature ? o.signature.toString("base64") : null;
  let skipping = !!o.skipTitle;
  for (const el of topLevel(body)) {
    if (el.kind === "tbl") {
      const signing = signingTable(el.xml, sig);
      if (signing) {
        blocks.push(signing);
        continue;
      }
      const rows = tableRows(el.xml).filter((r) => r.some((c) => c.trim()));
      if (!rows.length) continue;
      // a title band (the title and its subtitle in a table): the PDF prints the title itself, so keep only the subtitle
      const [first = "", ...below] = (rows[0]![0] ?? "").split("\n").map((l) => l.trim());
      if (skipping && o.skipTitle && (o.skipTitle instanceof RegExp ? o.skipTitle.test(first) : first.toLowerCase() === o.skipTitle.toLowerCase())) {
        skipping = false;
        const rest = [...below, ...rows[0]!.slice(1), ...rows.slice(1).flat()].map((c) => c.trim()).filter(Boolean);
        for (const t of rest) blocks.push({ type: "paragraph", text: t, italic: true, small: true });
        continue;
      }
      if (rows.every((r) => r.length === 2)) blocks.push({ type: "fields", rows: rows.map(([label, value]) => ({ label: label!, value: value! })) });
      else {
        const width = Math.max(...rows.map((r) => r.length));
        const pad = (r: string[]) => [...r, ...Array(width - r.length).fill("")];
        blocks.push({ type: "table", columns: pad(rows[0]!), rows: rows.slice(1).map(pad) });
      }
      continue;
    }
    const text = paraText(el.xml);
    if (!text) continue;
    // the document's own title line (the PDF prints the title itself)
    if (skipping && o.skipTitle && (o.skipTitle instanceof RegExp ? o.skipTitle.test(text) : text.toLowerCase() === o.skipTitle.toLowerCase())) {
      skipping = false;
      continue;
    }
    skipping = false;
    if (text.includes(SIGNATURE_MARK) || (el.xml.includes("<w:drawing>") && /^signature:/i.test(text))) {
      blocks.push({ type: "signatureLine", label: text.split(SIGNATURE_MARK)[0]!.trim() || "Signature:", image: sig });
      continue;
    }
    if (/<w:numPr>/.test(el.xml)) {
      const last = blocks[blocks.length - 1];
      if (last?.type === "list") last.items.push(text);
      else blocks.push({ type: "list", items: [text] });
      continue;
    }
    const center = /<w:jc w:val="center"\/>/.test(el.xml);
    if (text.length <= 90 && !/[.:;]$/.test(text) && allBold(el.xml)) {
      blocks.push({ type: "heading", text, level: /^[A-Z0-9\s·.,&—–()'’-]+$/.test(text) && text.length > 3 ? 1 : 2 });
      continue;
    }
    blocks.push({ type: "paragraph", text, ...(center ? { align: "center" as const } : {}) });
  }
  return blocks;
}
