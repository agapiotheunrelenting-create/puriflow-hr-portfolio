// Changing the wording of a Word template in the app, one paragraph at a time, without losing its layout:
// every paragraph keeps its own settings, and every word that stays keeps its own formatting (an inserted word
// takes the formatting of the word before it, as in Word). Paragraphs with pictures, fields or text boxes are
// left as they are (they are changed by uploading a new Word file).
import PizZip from "pizzip";
import { diffSeq, tokensOf } from "../../../shared/redline.js";
import { HttpError } from "../http.js";

/** A paragraph as the editor shows it. `cell` places it in a table (the table's number, its row and its column). */
export type TemplateParagraph = {
  i: number;
  text: string;
  style: "heading" | "text" | "item";
  center: boolean;
  cell: { t: number; r: number; c: number } | null;
  /** has a picture, a field or a text box: shown, not edited here */
  locked: boolean;
  /** the only paragraph of a table cell, or the one holding the page layout: it can be cleared, not removed */
  keep: boolean;
};

type Run = { start: number; end: number; open: string; rPr: string; atoms: string[] | null };
type Para = { start: number; end: number; xml: string; cell: { t: number; r: number; c: number } | null; tc: number | null; locked: boolean; keep: boolean };

const ENT: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (m) => ENT[m] ?? m).replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)));
const encode = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** What a run may hold for its text to be edited here: formatting, text, tabs, line breaks. */
const PLAIN_CHILD = /^<w:(?:t|tab|br|cr|lastRenderedPageBreak|softHyphen|noBreakHyphen)(?=[\s>/])/;

function loadXml(docx: Buffer) {
  let zip: PizZip;
  try {
    zip = new PizZip(docx);
  } catch {
    throw new HttpError(400, "This isn't a Word (.docx) file.");
  }
  const xml = zip.file("word/document.xml")?.asText();
  if (!xml) throw new HttpError(400, "This Word file has no document body.");
  return { zip, xml };
}

const save = (zip: PizZip, xml: string) => {
  zip.file("word/document.xml", xml);
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" }) as Buffer;
};

/** The paragraphs of the body in reading order (those in tables too), with where each one sits in the XML. */
function scan(xml: string): Para[] {
  const bodyAt = xml.indexOf("<w:body>");
  const bodyEnd = xml.lastIndexOf("</w:body>");
  if (bodyAt < 0 || bodyEnd < 0) return [];
  const re = /<(\/?)w:(p|tbl|tr|tc|txbxContent)(?=[\s>/])[^>]*?(\/?)>/g;
  re.lastIndex = bodyAt;
  const out: Para[] = [];
  // what we are inside: tables (with their row and cell counters), cells, paragraphs
  const tables: { index: number; row: number; cell: number }[] = [];
  let tableCount = 0;
  let tcCount = 0;
  const cells: number[] = [];
  let para: { start: number; nested: boolean } | null = null;
  let depthP = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) && m.index < bodyEnd) {
    const [tag, close, name, self] = m;
    if (name === "txbxContent") {
      if (para) para.nested = true;
      continue;
    }
    if (name === "p") {
      if (self === "/" && !close) {
        if (depthP === 0) out.push(paraOf(m.index, m.index + tag.length));
        continue;
      }
      if (!close) {
        if (depthP === 0) para = { start: m.index, nested: false };
        else if (para) para.nested = true;
        depthP++;
      } else {
        depthP--;
        if (depthP === 0 && para) {
          const p = paraOf(para.start, m.index + tag.length);
          if (para.nested) p.locked = true;
          out.push(p);
          para = null;
        }
      }
      continue;
    }
    if (depthP > 0) continue; // tables inside text boxes belong to the paragraph that holds them
    if (name === "tbl") {
      if (!close) tables.push({ index: tables.length ? tables[0]!.index : tableCount++, row: -1, cell: -1 });
      else tables.pop();
    } else if (name === "tr" && !close && tables.length) {
      const t = tables[tables.length - 1]!;
      t.row++;
      t.cell = -1;
    } else if (name === "tc") {
      if (!close) {
        if (tables.length) tables[tables.length - 1]!.cell++;
        cells.push(tcCount++);
      } else cells.pop();
    }
  }
  function paraOf(start: number, end: number): Para {
    const t = tables[tables.length - 1];
    const body = xml.slice(start, end);
    const locked = /<w:(?:drawing|pict|object|fldChar|fldSimple|instrText|sym|ins|del|moveFrom|moveTo)[\s>/]/.test(body) || /<w:br [^>]*w:type="page"/.test(body);
    return {
      start,
      end,
      xml: body,
      cell: t && cells.length ? { t: tables[0]!.index, r: t.row, c: t.cell } : null,
      tc: cells.length ? cells[cells.length - 1]! : null,
      locked,
      keep: /<w:sectPr[\s>]/.test(body),
    };
  }
  // the only paragraph of a cell stays (Word needs one in every cell)
  const perCell = new Map<number, number>();
  for (const p of out) if (p.tc !== null) perCell.set(p.tc, (perCell.get(p.tc) ?? 0) + 1);
  for (const p of out) if (p.tc !== null && perCell.get(p.tc) === 1) p.keep = true;
  return out;
}

/** The runs of a paragraph, each with its text split into characters (tabs and line breaks as "\t" and "\n"). */
function runsOf(p: string): Run[] {
  const out: Run[] = [];
  const re = /<w:r(?=[\s>])[^>]*>([\s\S]*?)<\/w:r>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(p))) {
    const open = m[0].slice(0, m[0].indexOf(">") + 1);
    const inner = m[1]!;
    const rPr = /^\s*(<w:rPr>[\s\S]*?<\/w:rPr>|<w:rPr\/>)/.exec(inner)?.[1] ?? "";
    const rest = inner.slice(inner.indexOf(rPr) + rPr.length);
    const atoms: string[] = [];
    let plain = true;
    const child = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:t\s*\/>|<w:tab\s*\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>|<w:(?:lastRenderedPageBreak|softHyphen|noBreakHyphen)\s*\/>|<[^>]+>/g;
    let c: RegExpExecArray | null;
    while ((c = child.exec(rest))) {
      const tag = c[0];
      if (!PLAIN_CHILD.test(tag)) {
        plain = false;
        break;
      }
      if (tag.startsWith("<w:t>") || tag.startsWith("<w:t ")) atoms.push(...decode(c[1] ?? "").split(""));
      else if (tag.startsWith("<w:tab")) atoms.push("\t");
      else if (tag.startsWith("<w:br") || tag.startsWith("<w:cr")) atoms.push("\n");
      else if (tag.startsWith("<w:noBreakHyphen")) atoms.push("‑");
    }
    out.push({ start: m.index, end: m.index + m[0].length, open, rPr, atoms: plain ? atoms : null });
  }
  return out;
}

const textOf = (runs: Run[]) => runs.map((r) => (r.atoms ?? []).join("")).join("");

function atomsXml(atoms: string[]) {
  let out = "";
  let buf = "";
  const flush = () => {
    if (buf) out += `<w:t xml:space="preserve">${encode(buf)}</w:t>`;
    buf = "";
  };
  for (const a of atoms) {
    if (a === "\t") {
      flush();
      out += "<w:tab/>";
    } else if (a === "\n") {
      flush();
      out += "<w:br/>";
    } else buf += a;
  }
  flush();
  return out;
}

const allBold = (runs: Run[]) => {
  const withText = runs.filter((r) => r.atoms?.some((a) => a.trim()));
  return withText.length > 0 && withText.every((r) => /<w:b\/>|<w:b w:val="(1|true)"\/>/.test(r.rPr));
};

/** The template's paragraphs as the editor shows them. */
export function templateParagraphs(docx: Buffer): TemplateParagraph[] {
  const { xml } = loadXml(docx);
  return scan(xml).map((p, i) => {
    const runs = runsOf(p.xml);
    const locked = p.locked || runs.some((r) => r.atoms === null);
    const text = locked ? runs.map((r) => (r.atoms ?? []).join("")).join("") || "" : textOf(runs);
    const plain = text.replace(/\s+/g, " ").trim();
    const style = /<w:numPr>/.test(p.xml) ? "item" : plain && plain.length <= 90 && !/[.:;]$/.test(plain) && allBold(runs) ? "heading" : "text";
    return { i, text, style, center: /<w:jc w:val="center"\/>/.test(p.xml), cell: p.cell, locked, keep: p.keep };
  });
}

function paragraphAt(xml: string, index: number) {
  const all = scan(xml);
  const p = all[index];
  if (!p) throw new HttpError(404, "That paragraph isn't in the template any more. Reload it.");
  return p;
}

/** New wording for one paragraph. Unchanged words keep their formatting; new words take the formatting of the word before. */
export function setParagraphText(docx: Buffer, index: number, text: string): Buffer {
  const { zip, xml } = loadXml(docx);
  const p = paragraphAt(xml, index);
  const runs = runsOf(p.xml);
  if (p.locked || runs.some((r) => r.atoms === null)) throw new HttpError(400, "This paragraph has a picture or a field in it. Change it in Word and upload the file.");
  const next = text.replace(/\r\n?/g, "\n");
  const old = textOf(runs);
  if (next === old) return docx;

  // which run each old character is in
  const owner: number[] = [];
  runs.forEach((r, k) => r.atoms!.forEach(() => owner.push(k)));
  const fresh: string[][] = runs.map(() => []);
  let pos = 0;
  let extra: string[] = []; // text typed into a paragraph that had none
  for (const op of diffSeq(tokensOf(old), tokensOf(next))) {
    const chars = op.items.join("").split("");
    if (op.op === "same") for (const ch of chars) fresh[owner[pos++]!]!.push(ch);
    else if (op.op === "del") pos += chars.length;
    else {
      const k = owner.length ? owner[Math.max(0, Math.min(pos - 1, owner.length - 1))]! : -1;
      for (const ch of chars) (k >= 0 ? fresh[k]! : extra).push(ch);
    }
  }

  let body = "";
  let at = 0;
  runs.forEach((r, k) => {
    body += p.xml.slice(at, r.start);
    // a run whose text is all gone goes too
    if (fresh[k]!.length || !r.atoms!.length) body += r.atoms!.length ? `${r.open}${r.rPr}${atomsXml(fresh[k]!)}</w:r>` : p.xml.slice(r.start, r.end);
    at = r.end;
  });
  body += p.xml.slice(at);
  if (extra.length) {
    // the paragraph mark's own formatting, if it has one
    const rPr = /<w:pPr>[\s\S]*?(<w:rPr>[\s\S]*?<\/w:rPr>)[\s\S]*?<\/w:pPr>/.exec(p.xml)?.[1] ?? "";
    const run = `<w:r>${rPr}${atomsXml(extra)}</w:r>`;
    body = body.endsWith("/>") && !body.includes("</w:p>") ? body.replace(/\/>$/, `>${run}</w:p>`) : body.replace(/<\/w:p>$/, `${run}</w:p>`);
  }
  return save(zip, xml.slice(0, p.start) + body + xml.slice(p.end));
}

/** A new paragraph after this one, with the same paragraph settings and the formatting of its last words. */
export function insertParagraphAfter(docx: Buffer, index: number, text: string): Buffer {
  const { zip, xml } = loadXml(docx);
  const p = paragraphAt(xml, index);
  const next = text.replace(/\r\n?/g, "\n");
  if (!next.trim()) throw new HttpError(400, "Type the new paragraph first.");
  const pPr = (/^<w:p(?:\s[^>]*)?>\s*(<w:pPr>[\s\S]*?<\/w:pPr>)/.exec(p.xml)?.[1] ?? "").replace(/<w:sectPr[\s>][\s\S]*?<\/w:sectPr>/, "");
  const runs = runsOf(p.xml).filter((r) => r.atoms?.length);
  const rPr = runs[runs.length - 1]?.rPr ?? /<w:pPr>[\s\S]*?(<w:rPr>[\s\S]*?<\/w:rPr>)[\s\S]*?<\/w:pPr>/.exec(p.xml)?.[1] ?? "";
  const para = `<w:p>${pPr}<w:r>${rPr}${atomsXml(next.split(""))}</w:r></w:p>`;
  return save(zip, xml.slice(0, p.end) + para + xml.slice(p.end));
}

/** Remove a paragraph (not the only one in a table cell, nor the one holding the page layout). */
export function removeParagraph(docx: Buffer, index: number): Buffer {
  const { zip, xml } = loadXml(docx);
  const p = paragraphAt(xml, index);
  if (p.keep) throw new HttpError(400, p.cell ? "A table cell keeps one paragraph. Clear its text instead." : "This paragraph holds the page layout. Clear its text instead.");
  return save(zip, xml.slice(0, p.start) + xml.slice(p.end));
}
