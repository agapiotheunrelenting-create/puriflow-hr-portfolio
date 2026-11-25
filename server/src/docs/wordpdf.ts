// A Word file (.docx) as a PDF that looks like the Word file: the same fonts, sizes and colours, the same
// tables, headers and footers (with their pictures) and page numbers. Puriflow's templates use a small part
// of Word (runs, paragraphs, tables, inline and page-anchored pictures, PAGE / NUMPAGES), and that part is
// laid out here the way Word lays it out, with pdfkit. Anything else in a Word file is skipped, never fatal.
//
// `sign`: the copy the employee signs online in Puriflow Forms. Where the employee signs, dates, initials
// and gives the details still missing, there is a box named for what goes in it; nothing else can be
// filled in, so Forms shows exactly those boxes and no others.
import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import PizZip from "pizzip";
import { fontPath } from "./assets.js";
import { repoPath } from "../paths.js";

type Doc = InstanceType<typeof PDFDocument>;

// ---------------------------------------------------------------- XML

type XNode = { n: string; a: Record<string, string>; c: XNode[]; t?: string };
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENT[e] ?? m)));

export function parseXml(xml: string): XNode {
  const root: XNode = { n: "#root", a: {}, c: [] };
  const stack: XNode[] = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1]!;
    if (m[6] !== undefined) {
      top.c.push({ n: "#text", a: {}, c: [], t: decode(m[6]) });
      continue;
    }
    if (m[1] !== undefined) {
      top.c.push({ n: "#text", a: {}, c: [], t: m[1] });
      continue;
    }
    if (!m[3]) continue;
    if (m[2]) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const a: Record<string, string> = {};
    for (const am of (m[4] ?? "").matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[am[1]!] = decode(am[2] ?? am[3] ?? "");
    const node: XNode = { n: m[3], a, c: [] };
    top.c.push(node);
    if (!m[5]) stack.push(node);
  }
  return root;
}
const kid = (n: XNode | undefined, name: string) => n?.c.find((x) => x.n === name);
const kids = (n: XNode | undefined, name: string) => (n ? n.c.filter((x) => x.n === name) : []);
const num = (s: string | undefined, d = 0) => {
  const v = Number(s);
  return s !== undefined && s !== "" && Number.isFinite(v) ? v : d;
};
const onOff = (n: XNode | undefined) => !!n && !/^(0|false|off|none)$/i.test(n.a["w:val"] ?? "");
/** twips → points */
const tw = (s: string | undefined, d = 0) => num(s, d * 20) / 20;
const EMU = 12700;
const textOf = (n: XNode): string => (n.n === "#text" ? (n.t ?? "") : n.c.map(textOf).join(""));
function find(n: XNode, name: string): XNode | undefined {
  for (const c of n.c) {
    if (c.n === name) return c;
    const f = find(c, name);
    if (f) return f;
  }
  return undefined;
}

// ---------------------------------------------------------------- the model

type RS = { font: string; size: number; color: string; b: boolean; i: boolean; caps: boolean; shd: string | null; u: boolean; strike: boolean; hidden: boolean };
type Bdr = { color: string; w: number; space: number };
type PS = {
  jc: "left" | "center" | "right" | "justify";
  before: number;
  after: number;
  line: number;
  rule: "auto" | "exact" | "atLeast";
  left: number;
  right: number;
  hanging: number;
  first: number;
  keepNext: boolean;
  keepLines: boolean;
  breakBefore: boolean;
  bdrBottom: Bdr | null;
  bdrTop: Bdr | null;
  shd: string | null;
  numId: string | null;
  ilvl: number;
  tabs: number[];
};
type Img = { key: string; data: Buffer; w: number; h: number };
type Box = { name: string; tip: string; kind: "text" | "signature" | "date" | "initials" };
type Inl =
  | { k: "t"; s: string; st: RS }
  | { k: "br" }
  | { k: "pb" }
  | { k: "tab"; st: RS }
  | { k: "img"; img: Img; w: number; h: number; st: RS }
  | { k: "box"; box: Box; w: number; h: number; st: RS }
  | { k: "fld"; f: "PAGE" | "NUMPAGES"; st: RS };
type Anchor = { img: Img; w: number; h: number; x: number; y: number; relH: string; relV: string; alignH?: string; alignV?: string; behind: boolean };
type Para = { k: "p"; ps: PS; inl: Inl[]; mark: RS; anchors: Anchor[]; label?: { s: string; st: RS } };
type Cell = { span: number; fill: string | null; mar: Mar; v: "top" | "center" | "bottom"; bdr: Partial<Record<Side, Bdr | null>>; blocks: Block[]; cont: boolean };
type Row = { cells: Cell[]; h: number; rule: "auto" | "atLeast" | "exact"; cantSplit: boolean; header: boolean };
type Tbl = { k: "tbl"; grid: number[]; width: number; ind: number; jc: string; rows: Row[]; bdr: Partial<Record<Side | "insideH" | "insideV", Bdr | null>>; mar: Mar };
type Block = Para | Tbl;
type Side = "top" | "left" | "bottom" | "right";
type Mar = { t: number; b: number; l: number; r: number };

const BASE_RS: RS = { font: "Calibri", size: 11, color: "000000", b: false, i: false, caps: false, shd: null, u: false, strike: false, hidden: false };
const BASE_PS: PS = { jc: "left", before: 0, after: 0, line: 240, rule: "auto", left: 0, right: 0, hanging: 0, first: 0, keepNext: false, keepLines: false, breakBefore: false, bdrBottom: null, bdrTop: null, shd: null, numId: null, ilvl: 0, tabs: [] };
const HIGHLIGHT: Record<string, string> = { yellow: "FFFF00", green: "00FF00", cyan: "00FFFF", magenta: "FF00FF", blue: "0000FF", red: "FF0000", darkBlue: "000080", darkCyan: "008080", darkGreen: "008000", darkMagenta: "800080", darkRed: "800000", darkYellow: "808000", darkGray: "808080", lightGray: "C0C0C0", black: "000000", white: "FFFFFF" };
const colour = (c: string | undefined, d: string) => (c && /^[0-9a-f]{6}$/i.test(c) ? c.toUpperCase() : d);

function border(n: XNode | undefined): Bdr | null | undefined {
  if (!n) return undefined;
  const v = n.a["w:val"] ?? "single";
  if (/^(none|nil)$/i.test(v)) return null;
  return { color: colour(n.a["w:color"], "000000"), w: Math.max(0.25, num(n.a["w:sz"], 4) / 8), space: num(n.a["w:space"], 0) };
}

type StyleDef = { type: string; basedOn?: string; pPr?: XNode; rPr?: XNode };

class Styles {
  defs = new Map<string, StyleDef>();
  defaultPara?: string;
  rDefault: RS;
  pDefault: PS;
  num = new Map<string, { abs: string; start: Map<number, number> }>();
  abs = new Map<string, Map<number, { fmt: string; text: string; start: number; pPr?: XNode; rPr?: XNode }>>();
  counters = new Map<string, number[]>();

  constructor(stylesXml: string | null, numberingXml: string | null) {
    this.rDefault = { ...BASE_RS };
    this.pDefault = { ...BASE_PS };
    if (stylesXml) {
      const root = parseXml(stylesXml);
      const styles = find(root, "w:styles");
      const dd = kid(styles, "w:docDefaults");
      this.rDefault = applyRPr(this, BASE_RS, kid(kid(dd, "w:rPrDefault"), "w:rPr"));
      this.pDefault = applyPPr(BASE_PS, kid(kid(dd, "w:pPrDefault"), "w:pPr"));
      for (const s of kids(styles, "w:style")) {
        const id = s.a["w:styleId"];
        if (!id) continue;
        this.defs.set(id, { type: s.a["w:type"] ?? "", basedOn: kid(s, "w:basedOn")?.a["w:val"], pPr: kid(s, "w:pPr"), rPr: kid(s, "w:rPr") });
        if (s.a["w:type"] === "paragraph" && onOff({ n: "", a: { "w:val": s.a["w:default"] ?? "0" }, c: [] })) this.defaultPara = id;
      }
    }
    if (numberingXml) {
      const root = find(parseXml(numberingXml), "w:numbering");
      for (const a of kids(root, "w:abstractNum")) {
        const lv = new Map<number, { fmt: string; text: string; start: number; pPr?: XNode; rPr?: XNode }>();
        for (const l of kids(a, "w:lvl"))
          lv.set(num(l.a["w:ilvl"]), { fmt: kid(l, "w:numFmt")?.a["w:val"] ?? "decimal", text: kid(l, "w:lvlText")?.a["w:val"] ?? "", start: num(kid(l, "w:start")?.a["w:val"], 1), pPr: kid(l, "w:pPr"), rPr: kid(l, "w:rPr") });
        this.abs.set(a.a["w:abstractNumId"] ?? "", lv);
      }
      for (const n of kids(root, "w:num")) {
        const start = new Map<number, number>();
        for (const o of kids(n, "w:lvlOverride")) {
          const so = kid(o, "w:startOverride");
          if (so) start.set(num(o.a["w:ilvl"]), num(so.a["w:val"], 1));
        }
        this.num.set(n.a["w:numId"] ?? "", { abs: kid(n, "w:abstractNumId")?.a["w:val"] ?? "", start });
      }
    }
  }

  chain(id: string | undefined): StyleDef[] {
    const out: StyleDef[] = [];
    for (let i = 0; id && i < 12; i++) {
      const d = this.defs.get(id);
      if (!d) break;
      out.unshift(d);
      id = d.basedOn;
    }
    return out;
  }

  paragraph(pPr: XNode | undefined) {
    const sid = kid(pPr, "w:pStyle")?.a["w:val"] ?? this.defaultPara;
    let ps = { ...this.pDefault };
    let rs = { ...this.rDefault };
    for (const d of this.chain(sid)) {
      ps = applyPPr(ps, d.pPr);
      rs = applyRPr(this, rs, d.rPr);
    }
    ps = applyPPr(ps, pPr);
    return { ps, rs };
  }

  /** The number or bullet in front of a list paragraph. */
  label(ps: PS, rs: RS): { s: string; st: RS; ps: PS } | null {
    if (!ps.numId || ps.numId === "0") return null;
    const n = this.num.get(ps.numId);
    const lv = n ? this.abs.get(n.abs) : undefined;
    const def = lv?.get(ps.ilvl);
    if (!n || !def) return null;
    const c = this.counters.get(ps.numId) ?? [];
    for (let i = 0; i <= ps.ilvl; i++) if (c[i] === undefined) c[i] = (n.start.get(i) ?? lv!.get(i)?.start ?? 1) - 1;
    c[ps.ilvl] = (c[ps.ilvl] ?? 0) + 1;
    c.length = ps.ilvl + 1;
    this.counters.set(ps.numId, c);
    let s: string;
    if (def.fmt === "bullet") s = /^[-]$/.test(def.text) || !def.text ? "•" : def.text;
    else s = def.text.replace(/%(\d)/g, (_m, d: string) => fmtNum(c[Number(d) - 1] ?? 1, lv!.get(Number(d) - 1)?.fmt ?? "decimal"));
    const st = applyRPr(this, rs, def.rPr);
    return { s, st: def.fmt === "bullet" && /symbol|wingdings/i.test(st.font) ? { ...st, font: "Arial" } : st, ps: applyPPr(ps, def.pPr, true) };
  }
}

function fmtNum(n: number, fmt: string) {
  if (fmt === "lowerLetter" || fmt === "upperLetter") {
    const s = String.fromCharCode(96 + (((n - 1) % 26) + 1)).repeat(Math.floor((n - 1) / 26) + 1);
    return fmt === "upperLetter" ? s.toUpperCase() : s;
  }
  if (fmt === "lowerRoman" || fmt === "upperRoman") {
    const r: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
    let out = "";
    let v = n;
    for (const [k, t] of r) while (v >= k) {
      out += t;
      v -= k;
    }
    return fmt === "upperRoman" ? out.toUpperCase() : out;
  }
  return String(n);
}

function applyRPr(styles: Styles, base: RS, rPr: XNode | undefined): RS {
  if (!rPr) return base;
  let s = { ...base };
  const rStyle = kid(rPr, "w:rStyle")?.a["w:val"];
  if (rStyle) for (const d of styles.chain(rStyle)) s = applyRPr(styles, s, d.rPr);
  for (const c of rPr.c) {
    switch (c.n) {
      case "w:rFonts":
        s.font = c.a["w:ascii"] ?? c.a["w:hAnsi"] ?? s.font;
        break;
      case "w:sz":
        s.size = num(c.a["w:val"], s.size * 2) / 2;
        break;
      case "w:color":
        s.color = colour(c.a["w:val"], c.a["w:val"] === "auto" ? "000000" : s.color);
        break;
      case "w:b":
        s.b = onOff(c);
        break;
      case "w:i":
        s.i = onOff(c);
        break;
      case "w:caps":
      case "w:smallCaps":
        s.caps = onOff(c);
        break;
      case "w:u":
        s.u = onOff(c);
        break;
      case "w:strike":
      case "w:dstrike":
        s.strike = onOff(c);
        break;
      case "w:vanish":
        s.hidden = onOff(c);
        break;
      case "w:shd": {
        const f = c.a["w:fill"];
        s.shd = f && f !== "auto" && /^[0-9a-f]{6}$/i.test(f) && f.toUpperCase() !== "FFFFFF" ? f.toUpperCase() : null;
        break;
      }
      case "w:highlight":
        s.shd = HIGHLIGHT[c.a["w:val"] ?? ""] ?? s.shd;
        break;
    }
  }
  return s;
}

function applyPPr(base: PS, pPr: XNode | undefined, numberingOnly = false): PS {
  if (!pPr) return base;
  const p = { ...base, tabs: [...base.tabs] };
  for (const c of pPr.c) {
    switch (c.n) {
      case "w:jc": {
        if (numberingOnly) break;
        const v = c.a["w:val"] ?? "left";
        p.jc = v === "both" || v === "distribute" ? "justify" : v === "center" ? "center" : v === "right" || v === "end" ? "right" : "left";
        break;
      }
      case "w:spacing":
        if (numberingOnly) break;
        if (c.a["w:before"] !== undefined) p.before = tw(c.a["w:before"]);
        if (c.a["w:after"] !== undefined) p.after = tw(c.a["w:after"]);
        if (onOff({ n: "", a: { "w:val": c.a["w:beforeAutospacing"] ?? "0" }, c: [] })) p.before = 14;
        if (onOff({ n: "", a: { "w:val": c.a["w:afterAutospacing"] ?? "0" }, c: [] })) p.after = 14;
        if (c.a["w:line"] !== undefined) {
          p.line = num(c.a["w:line"], 240);
          p.rule = c.a["w:lineRule"] === "exact" ? "exact" : c.a["w:lineRule"] === "atLeast" ? "atLeast" : "auto";
        }
        break;
      case "w:ind":
        if (c.a["w:left"] ?? c.a["w:start"]) p.left = tw(c.a["w:left"] ?? c.a["w:start"]);
        if (c.a["w:right"] ?? c.a["w:end"]) p.right = tw(c.a["w:right"] ?? c.a["w:end"]);
        if (c.a["w:hanging"] !== undefined) {
          p.hanging = tw(c.a["w:hanging"]);
          p.first = 0;
        }
        if (c.a["w:firstLine"] !== undefined) {
          p.first = tw(c.a["w:firstLine"]);
          p.hanging = 0;
        }
        break;
      case "w:keepNext":
        if (!numberingOnly) p.keepNext = onOff(c);
        break;
      case "w:keepLines":
        if (!numberingOnly) p.keepLines = onOff(c);
        break;
      case "w:pageBreakBefore":
        if (!numberingOnly) p.breakBefore = onOff(c);
        break;
      case "w:pBdr": {
        const b = border(kid(c, "w:bottom"));
        const t = border(kid(c, "w:top"));
        if (b !== undefined) p.bdrBottom = b;
        if (t !== undefined) p.bdrTop = t;
        break;
      }
      case "w:shd": {
        const f = c.a["w:fill"];
        p.shd = f && f !== "auto" && /^[0-9a-f]{6}$/i.test(f) ? f.toUpperCase() : null;
        break;
      }
      case "w:numPr":
        p.numId = kid(c, "w:numId")?.a["w:val"] ?? p.numId;
        p.ilvl = num(kid(c, "w:ilvl")?.a["w:val"], p.ilvl);
        break;
      case "w:tabs":
        for (const t of kids(c, "w:tab")) if (t.a["w:val"] !== "clear") p.tabs.push(tw(t.a["w:pos"]));
        p.tabs.sort((a, b) => a - b);
        break;
    }
  }
  return p;
}

// ---------------------------------------------------------------- reading a part (body, header, footer)

/** Smaller copies of the templates' pictures (same file names), so a PDF stays light on a phone. */
const LIGHT_DIR = repoPath("server/assets/letterhead");
const lightCache = new Map<string, Buffer | null>();
function lightCopy(name: string): Buffer | null {
  const stem = path.basename(name).replace(/\.[^.]+$/, "");
  if (lightCache.has(stem)) return lightCache.get(stem)!;
  let b: Buffer | null = null;
  for (const ext of [".jpg", ".png"]) {
    const f = path.join(LIGHT_DIR, stem + ext);
    if (fs.existsSync(f)) {
      b = fs.readFileSync(f);
      break;
    }
  }
  lightCache.set(stem, b);
  return b;
}

class Reader {
  rels = new Map<string, string>();
  constructor(
    private zip: PizZip,
    private styles: Styles,
    private part: string,
    private images: Map<string, Img | null>,
  ) {
    const relsPath = path.posix.join(path.posix.dirname(part), "_rels", path.posix.basename(part) + ".rels");
    const rels = zip.file(relsPath)?.asText();
    if (rels) for (const r of kids(find(parseXml(rels), "Relationships"), "Relationship")) this.rels.set(r.a.Id ?? "", r.a.Target ?? "");
  }

  image(rid: string | undefined): Img | null {
    const target = rid ? this.rels.get(rid) : undefined;
    if (!target) return null;
    const p = path.posix.normalize(path.posix.join(path.posix.dirname(this.part), target));
    if (this.images.has(p)) return this.images.get(p)!;
    let img: Img | null = null;
    const raw = this.zip.file(p)?.asNodeBuffer();
    if (raw) {
      const data = lightCopy(p) ?? raw;
      const isPng = data[0] === 0x89 && data[1] === 0x50;
      const isJpg = data[0] === 0xff && data[1] === 0xd8;
      if (isPng || isJpg) img = { key: p, data, w: 0, h: 0 };
    }
    this.images.set(p, img);
    return img;
  }

  blocks(container: XNode | undefined): Block[] {
    const out: Block[] = [];
    if (!container) return out;
    for (const c of container.c) {
      if (c.n === "w:p") out.push(this.para(c));
      else if (c.n === "w:tbl") out.push(this.table(c));
      else if (c.n === "w:sdt") out.push(...this.blocks(kid(c, "w:sdtContent")));
      else if (c.n === "w:customXml") out.push(...this.blocks(c));
    }
    return out;
  }

  para(p: XNode): Para {
    const pPr = kid(p, "w:pPr");
    const { ps, rs } = this.styles.paragraph(pPr);
    const mark = applyRPr(this.styles, rs, kid(pPr, "w:rPr"));
    const para: Para = { k: "p", ps, inl: [], mark, anchors: [] };
    const lab = this.styles.label(ps, rs);
    if (lab) {
      para.ps = lab.ps;
      para.label = { s: lab.s, st: lab.st };
    }
    const fld = { depth: 0, instr: "", skip: false, st: rs };
    const walk = (n: XNode) => {
      for (const c of n.c) {
        if (c.n === "w:r") this.run(c, rs, para, fld);
        else if (c.n === "w:fldSimple") {
          const instr = (c.a["w:instr"] ?? "").trim().split(/\s+/)[0]?.toUpperCase();
          if (instr === "PAGE" || instr === "NUMPAGES" || instr === "SECTIONPAGES") {
            const r = find(c, "w:r");
            para.inl.push({ k: "fld", f: instr === "PAGE" ? "PAGE" : "NUMPAGES", st: applyRPr(this.styles, rs, kid(r, "w:rPr")) });
          } else walk(c);
        } else if (["w:hyperlink", "w:ins", "w:smartTag", "w:customXml", "w:moveTo", "w:dir", "w:bdo"].includes(c.n)) walk(c);
        else if (c.n === "w:sdt") walk(kid(c, "w:sdtContent") ?? c);
      }
    };
    walk(p);
    return para;
  }

  run(r: XNode, base: RS, para: Para, fld: { depth: number; instr: string; skip: boolean; st: RS }) {
    const st = applyRPr(this.styles, base, kid(r, "w:rPr"));
    const push = (i: Inl) => {
      if (!fld.skip && !st.hidden) para.inl.push(i);
    };
    for (const c of r.c) {
      switch (c.n) {
        case "w:t":
          push({ k: "t", s: textOf(c), st });
          break;
        case "w:tab":
          push({ k: "tab", st });
          break;
        case "w:br":
          push(c.a["w:type"] === "page" ? { k: "pb" } : { k: "br" });
          break;
        case "w:cr":
          push({ k: "br" });
          break;
        case "w:noBreakHyphen":
          push({ k: "t", s: "-", st });
          break;
        case "w:sym":
          push({ k: "t", s: "•", st });
          break;
        case "w:fldChar": {
          const t = c.a["w:fldCharType"];
          if (t === "begin") {
            fld.depth++;
            fld.instr = "";
            fld.st = st;
          } else if (t === "separate") {
            const instr = fld.instr.trim().split(/\s+/)[0]?.toUpperCase();
            if (instr === "PAGE" || instr === "NUMPAGES" || instr === "SECTIONPAGES") {
              para.inl.push({ k: "fld", f: instr === "PAGE" ? "PAGE" : "NUMPAGES", st: fld.st });
              fld.skip = true;
            }
            fld.instr = "§";
          } else if (t === "end") {
            const instr = fld.instr.trim().split(/\s+/)[0]?.toUpperCase();
            // a field with no result shown yet
            if (fld.instr !== "§" && (instr === "PAGE" || instr === "NUMPAGES" || instr === "SECTIONPAGES")) para.inl.push({ k: "fld", f: instr === "PAGE" ? "PAGE" : "NUMPAGES", st: fld.st });
            fld.depth = Math.max(0, fld.depth - 1);
            fld.skip = false;
            fld.instr = "";
          }
          break;
        }
        case "w:instrText":
          if (fld.instr !== "§") fld.instr += textOf(c);
          break;
        case "w:drawing":
          this.drawing(c, st, para, push);
          break;
        case "mc:AlternateContent": {
          const d = find(c, "w:drawing");
          if (d) this.drawing(d, st, para, push);
          break;
        }
      }
    }
  }

  drawing(d: XNode, st: RS, para: Para, push: (i: Inl) => void) {
    for (const g of d.c) {
      if (g.n !== "wp:inline" && g.n !== "wp:anchor") continue;
      const ext = kid(g, "wp:extent");
      const w = num(ext?.a.cx) / EMU;
      const h = num(ext?.a.cy) / EMU;
      const blip = find(g, "a:blip");
      const img = this.image(blip?.a["r:embed"]);
      if (!img || !w || !h) continue;
      if (g.n === "wp:inline") push({ k: "img", img, w, h, st });
      else {
        const ph = kid(g, "wp:positionH");
        const pv = kid(g, "wp:positionV");
        para.anchors.push({
          img,
          w,
          h,
          x: num(kid(ph, "wp:posOffset") && textOf(kid(ph, "wp:posOffset")!)) / EMU,
          y: num(kid(pv, "wp:posOffset") && textOf(kid(pv, "wp:posOffset")!)) / EMU,
          relH: ph?.a.relativeFrom ?? "column",
          relV: pv?.a.relativeFrom ?? "paragraph",
          alignH: kid(ph, "wp:align") ? textOf(kid(ph, "wp:align")!) : undefined,
          alignV: kid(pv, "wp:align") ? textOf(kid(pv, "wp:align")!) : undefined,
          behind: onOff({ n: "", a: { "w:val": g.a.behindDoc ?? "0" }, c: [] }),
        });
      }
    }
  }

  table(t: XNode): Tbl {
    const pr = kid(t, "w:tblPr");
    const grid = kids(kid(t, "w:tblGrid"), "w:gridCol").map((g) => tw(g.a["w:w"]));
    const tb = kid(pr, "w:tblBorders");
    const bdr: Tbl["bdr"] = {};
    for (const s of ["top", "left", "bottom", "right", "insideH", "insideV"] as const) {
      const b = border(kid(tb, `w:${s}`) ?? (s === "left" ? kid(tb, "w:start") : s === "right" ? kid(tb, "w:end") : undefined));
      if (b !== undefined) bdr[s] = b;
    }
    const cm = kid(pr, "w:tblCellMar");
    const mar: Mar = {
      t: tw(kid(cm, "w:top")?.a["w:w"]),
      b: tw(kid(cm, "w:bottom")?.a["w:w"]),
      l: tw((kid(cm, "w:left") ?? kid(cm, "w:start"))?.a["w:w"], 5.4),
      r: tw((kid(cm, "w:right") ?? kid(cm, "w:end"))?.a["w:w"], 5.4),
    };
    const wEl = kid(pr, "w:tblW");
    const tbl: Tbl = {
      k: "tbl",
      grid,
      width: wEl?.a["w:type"] === "dxa" ? tw(wEl.a["w:w"]) : 0,
      ind: tw(kid(pr, "w:tblInd")?.a["w:w"]),
      jc: kid(pr, "w:jc")?.a["w:val"] ?? "left",
      rows: [],
      bdr,
      mar,
    };
    for (const tr of kids(t, "w:tr")) {
      const trPr = kid(tr, "w:trPr");
      const th = kid(trPr, "w:trHeight");
      const row: Row = {
        cells: [],
        h: tw(th?.a["w:val"]),
        rule: th ? (th.a["w:hRule"] === "exact" ? "exact" : "atLeast") : "auto",
        cantSplit: onOff(kid(trPr, "w:cantSplit")),
        header: onOff(kid(trPr, "w:tblHeader")),
      };
      for (const tc of kids(tr, "w:tc")) {
        const tcPr = kid(tc, "w:tcPr");
        const m = kid(tcPr, "w:tcMar");
        const fill = kid(tcPr, "w:shd")?.a["w:fill"];
        const cb = kid(tcPr, "w:tcBorders");
        const cbdr: Cell["bdr"] = {};
        for (const s of ["top", "left", "bottom", "right"] as const) {
          const b = border(kid(cb, `w:${s}`) ?? (s === "left" ? kid(cb, "w:start") : s === "right" ? kid(cb, "w:end") : undefined));
          if (b !== undefined) cbdr[s] = b;
        }
        const vm = kid(tcPr, "w:vMerge");
        row.cells.push({
          span: Math.max(1, num(kid(tcPr, "w:gridSpan")?.a["w:val"], 1)),
          fill: fill && fill !== "auto" && /^[0-9a-f]{6}$/i.test(fill) ? fill.toUpperCase() : null,
          mar: {
            t: kid(m, "w:top") ? tw(kid(m, "w:top")!.a["w:w"]) : mar.t,
            b: kid(m, "w:bottom") ? tw(kid(m, "w:bottom")!.a["w:w"]) : mar.b,
            l: kid(m, "w:left") ?? kid(m, "w:start") ? tw((kid(m, "w:left") ?? kid(m, "w:start"))!.a["w:w"]) : mar.l,
            r: kid(m, "w:right") ?? kid(m, "w:end") ? tw((kid(m, "w:right") ?? kid(m, "w:end"))!.a["w:w"]) : mar.r,
          },
          v: (kid(tcPr, "w:vAlign")?.a["w:val"] as Cell["v"]) ?? "top",
          bdr: cbdr,
          blocks: this.blocks(tc),
          cont: !!vm && vm.a["w:val"] !== "restart",
        });
      }
      tbl.rows.push(row);
    }
    return tbl;
  }
}

// ---------------------------------------------------------------- fonts

const FONTS = {
  sans: { r: "LiberationSans-Regular.ttf", b: "LiberationSans-Bold.ttf", i: "LiberationSans-Italic.ttf", bi: "LiberationSans-BoldItalic.ttf" },
  calibri: { r: "Carlito-Regular.ttf", b: "Carlito-Bold.ttf", i: "Carlito-Italic.ttf", bi: "Carlito-BoldItalic.ttf" },
};
const fontBuf = new Map<string, Buffer>();
const fontFile = (f: string) => {
  let b = fontBuf.get(f);
  if (!b) {
    b = fs.readFileSync(fontPath(f));
    fontBuf.set(f, b);
  }
  return b;
};

type Metrics = { asc: number; desc: number; gap: number };

class Fonts {
  metrics = new Map<string, Metrics>();
  constructor(private doc: Doc) {
    for (const [fam, files] of Object.entries(FONTS)) for (const [v, f] of Object.entries(files)) doc.registerFont(`${fam}-${v}`, fontFile(f));
  }
  key(st: RS) {
    const fam = /calibri|carlito/i.test(st.font) ? "calibri" : "sans";
    return `${fam}-${st.b && st.i ? "bi" : st.b ? "b" : st.i ? "i" : "r"}`;
  }
  width(s: string, st: RS) {
    if (!s) return 0;
    return this.doc.font(this.key(st)).fontSize(st.size).widthOfString(s);
  }
  /** Per point of font size: ascent, descent (positive) and line gap. */
  m(st: RS): Metrics {
    const k = this.key(st);
    let m = this.metrics.get(k);
    if (!m) {
      this.doc.font(k);
      const f = (this.doc as unknown as { _font: { ascender: number; descender: number; lineGap: number } })._font;
      m = { asc: f.ascender / 1000, desc: -f.descender / 1000, gap: Math.max(0, f.lineGap) / 1000 };
      this.metrics.set(k, m);
    }
    return m;
  }
}

// ---------------------------------------------------------------- layout

type Item =
  | { k: "text"; x: number; y: number; s: string; st: RS }
  | { k: "rect"; x: number; y: number; w: number; h: number; fill: string }
  | { k: "line"; x1: number; y1: number; x2: number; y2: number; color: string; w: number }
  | { k: "img"; x: number; y: number; w: number; h: number; img: Img }
  | { k: "box"; x: number; y: number; w: number; h: number; box: Box; size: number };
type Line = { h: number; items: Item[]; pb: boolean };
type PlacedAnchor = Anchor & { py: number };
type Ctx = { page: number; pages: number };

const shift = (items: Item[], dx: number, dy: number): Item[] =>
  items.map((it) =>
    it.k === "line" ? { ...it, x1: it.x1 + dx, x2: it.x2 + dx, y1: it.y1 + dy, y2: it.y2 + dy } : { ...it, x: it.x + dx, y: it.y + dy },
  );

type Atom = { k: "word" | "space" | "tab" | "br" | "pb" | "img" | "box"; s?: string; st: RS; w: number; h?: number; img?: Img; box?: Box };

class Layout {
  constructor(private f: Fonts) {}

  single(st: RS) {
    const m = this.f.m(st);
    return (m.asc + m.desc + m.gap) * st.size;
  }

  atoms(p: Para, ctx: Ctx, width: number): Atom[] {
    const out: Atom[] = [];
    for (const i of p.inl) {
      if (i.k === "t" || i.k === "fld") {
        const st = i.st;
        let s = i.k === "fld" ? String(i.f === "PAGE" ? ctx.page : ctx.pages) : i.s;
        if (st.caps) s = s.toUpperCase();
        for (const m of s.matchAll(/( +)|([^ ]+)/g)) {
          if (m[1]) out.push({ k: "space", s: m[1], st, w: this.f.width(m[1], st) });
          else out.push({ k: "word", s: m[2]!, st, w: this.f.width(m[2]!, st) });
        }
      } else if (i.k === "tab") out.push({ k: "tab", st: i.st, w: 0 });
      else if (i.k === "br") out.push({ k: "br", st: p.mark, w: 0 });
      else if (i.k === "pb") out.push({ k: "pb", st: p.mark, w: 0 });
      else if (i.k === "img") out.push({ k: "img", st: i.st, w: Math.min(i.w, width + 200), h: i.h, img: i.img });
      else if (i.k === "box") out.push({ k: "box", st: i.st, w: i.w, h: i.h, box: i.box });
    }
    return out;
  }

  /** A paragraph's lines, each with its items at x from the container's left edge and y from the line's top. */
  para(p: Para, width: number, ctx: Ctx): { lines: Line[]; before: number; after: number; top: number; bottom: number } {
    const ps = p.ps;
    const atoms = this.atoms(p, ctx, width);
    const lines: Line[] = [];
    const firstIndent = ps.left + ps.first - ps.hanging;
    let cur: { atoms: Atom[]; x: number; start: number; end: "wrap" | "br" | "pb" | "last" }[] = [];
    let line: Atom[] = [];
    let lineIdx = 0;
    const indentOf = (i: number) => (i === 0 ? firstIndent : ps.left);
    const availOf = (i: number) => Math.max(10, width - ps.right - indentOf(i));
    let x = 0; // advance within the line, from its indent
    const commit = (end: "wrap" | "br" | "pb" | "last") => {
      cur.push({ atoms: line, x, start: indentOf(lineIdx), end });
      line = [];
      x = 0;
      lineIdx++;
    };
    // the number or bullet sits in the hanging indent, the text starts at the left indent
    if (p.label) {
      const lw = this.f.width(p.label.s, p.label.st);
      line.push({ k: "word", s: p.label.s, st: p.label.st, w: lw });
      x = lw;
      const stop = ps.hanging > 0 ? ps.hanging : Math.ceil((lw + 1) / 36) * 36;
      const gap = Math.max(this.f.width(" ", p.label.st), stop - lw);
      line.push({ k: "space", s: " ", st: p.label.st, w: gap });
      x += gap;
    }
    const pending: Atom[] = [];
    for (const a of atoms) {
      if (a.k === "space") {
        pending.push(a);
        continue;
      }
      if (a.k === "br" || a.k === "pb") {
        line.push(...pending);
        pending.length = 0;
        commit(a.k === "pb" ? "pb" : "br");
        continue;
      }
      if (a.k === "tab") {
        line.push(...pending);
        x += pending.reduce((s, q) => s + q.w, 0);
        pending.length = 0;
        const abs = indentOf(lineIdx) + x;
        const stops = [...ps.tabs, ...(lineIdx === 0 && ps.hanging > 0 ? [ps.left] : [])].filter((t) => t > abs + 0.5).sort((m, n) => m - n);
        const next = stops[0] ?? (Math.floor(abs / 36) + 1) * 36;
        const w = Math.min(next - abs, Math.max(0, availOf(lineIdx) - x));
        line.push({ k: "tab", st: a.st, w });
        x += w;
        continue;
      }
      const spaceW = pending.reduce((s, q) => s + q.w, 0);
      const avail = availOf(lineIdx);
      if (a.k === "box" && a.w > avail) a.w = avail;
      if (line.length && x + spaceW + a.w > avail + 0.01) {
        commit("wrap");
        pending.length = 0;
      } else {
        line.push(...pending);
        x += spaceW;
        pending.length = 0;
      }
      // a word longer than the line is broken
      if (a.k === "word" && a.w > availOf(lineIdx) && a.s) {
        let rest = a.s;
        while (rest) {
          const room = availOf(lineIdx) - x;
          let n = rest.length;
          while (n > 1 && this.f.width(rest.slice(0, n), a.st) > room) n--;
          const piece = rest.slice(0, n);
          const w = this.f.width(piece, a.st);
          line.push({ ...a, s: piece, w });
          x += w;
          rest = rest.slice(n);
          if (rest) commit("wrap");
        }
        continue;
      }
      line.push(a);
      x += a.w;
    }
    line.push(...pending);
    commit("last");

    for (const l of cur) {
      // trailing spaces don't count
      const atomsL = [...l.atoms];
      while (atomsL.length && atomsL[atomsL.length - 1]!.k === "space") atomsL.pop();
      const used = atomsL.reduce((s, a) => s + a.w, 0);
      const textAtoms = atomsL.filter((a) => a.k === "word" || a.k === "space" || a.k === "tab");
      const styles = textAtoms.length ? textAtoms.map((a) => a.st) : [p.mark];
      let asc = 0;
      let desc = 0;
      let single = 0;
      for (const st of styles) {
        const m = this.f.m(st);
        asc = Math.max(asc, m.asc * st.size);
        desc = Math.max(desc, m.desc * st.size);
        single = Math.max(single, this.single(st));
      }
      let objH = 0;
      for (const a of atomsL) if ((a.k === "img" || a.k === "box") && a.h) objH = Math.max(objH, a.h - (a.k === "box" ? 2 : 0));
      let h: number;
      if (ps.rule === "exact") h = ps.line / 20;
      else if (ps.rule === "atLeast") h = Math.max(single, objH + desc, ps.line / 20);
      else h = Math.max(single * (ps.line / 240), objH + desc);
      const baseline = ps.rule === "exact" ? h * 0.8 : h - desc;
      const avail = width - ps.right - l.start;
      const free = Math.max(0, avail - used);
      let x0 = l.start;
      let extraPerSpace = 0;
      if (ps.jc === "center") x0 += free / 2;
      else if (ps.jc === "right") x0 += free;
      else if (ps.jc === "justify" && l.end === "wrap") {
        // spaces after a tab or the label don't stretch
        const lastTab = atomsL.map((a) => a.k).lastIndexOf("tab");
        const stretch = atomsL.filter((a, i) => a.k === "space" && i > lastTab && i > (p.label && l === cur[0] ? 1 : -1)).length;
        if (stretch) extraPerSpace = free / stretch;
      }
      const items: Item[] = [];
      let xx = x0;
      const lastTab = atomsL.map((a) => a.k).lastIndexOf("tab");
      atomsL.forEach((a, i) => {
        let w = a.w;
        if (a.k === "space" && extraPerSpace && i > lastTab && !(p.label && l === cur[0] && i <= 1)) w += extraPerSpace;
        if (a.st.shd && (a.k === "word" || a.k === "space")) {
          const m = this.f.m(a.st);
          items.push({ k: "rect", x: xx, y: baseline - m.asc * a.st.size, w, h: (m.asc + m.desc) * a.st.size, fill: a.st.shd });
        }
        if (a.k === "word" && a.s) {
          // a stretched line keeps a real space after each word, so the text reads and copies with its spaces
          items.push({ k: "text", x: xx, y: baseline, s: extraPerSpace && atomsL[i + 1]?.k === "space" ? `${a.s} ` : a.s, st: a.st });
          if (a.st.u) items.push({ k: "line", x1: xx, y1: baseline + 1.2, x2: xx + w, y2: baseline + 1.2, color: a.st.color, w: 0.5 });
          if (a.st.strike) items.push({ k: "line", x1: xx, y1: baseline - a.st.size * 0.3, x2: xx + w, y2: baseline - a.st.size * 0.3, color: a.st.color, w: 0.5 });
        } else if (a.k === "img" && a.img && a.h) items.push({ k: "img", x: xx, y: baseline - a.h, w: a.w, h: a.h, img: a.img });
        else if (a.k === "box" && a.box && a.h) items.push({ k: "box", x: xx, y: baseline - a.h + 2, w: a.w, h: a.h, box: a.box, size: a.st.size });
        xx += w;
      });
      // adjoining text in the same style becomes one piece (when nothing was stretched)
      const merged: Item[] = [];
      for (const it of items) {
        const prev = merged[merged.length - 1];
        if (!extraPerSpace && it.k === "text" && prev?.k === "text" && prev.st === it.st && Math.abs(prev.y - it.y) < 0.01) {
          const gap = it.x - (prev.x + this.f.width(prev.s, prev.st));
          const sp = this.f.width(" ", it.st);
          if (gap >= -0.01 && Math.abs(gap - Math.round(gap / sp) * sp) < 0.05) {
            prev.s += " ".repeat(Math.round(gap / sp)) + it.s;
            continue;
          }
        }
        merged.push(it);
      }
      lines.push({ h, items: merged, pb: l.end === "pb" });
    }
    const top = ps.bdrTop ? ps.bdrTop.space + ps.bdrTop.w : 0;
    const bottom = ps.bdrBottom ? ps.bdrBottom.space + ps.bdrBottom.w : 0;
    return { lines, before: ps.before, after: ps.after, top, bottom };
  }

  /** Decorations of a laid-out paragraph: its shading and borders (x from the container's left). */
  paraFrame(p: Para, width: number, y0: number, y1: number): Item[] {
    const items: Item[] = [];
    const x1 = p.ps.left;
    const x2 = width - p.ps.right;
    if (p.ps.shd) items.push({ k: "rect", x: x1, y: y0, w: x2 - x1, h: y1 - y0, fill: p.ps.shd });
    if (p.ps.bdrTop) items.push({ k: "line", x1, y1: y0 + p.ps.bdrTop.w / 2, x2, y2: y0 + p.ps.bdrTop.w / 2, color: p.ps.bdrTop.color, w: p.ps.bdrTop.w });
    if (p.ps.bdrBottom) {
      const y = y1 - p.ps.bdrBottom.w / 2;
      items.push({ k: "line", x1, y1: y, x2, y2: y, color: p.ps.bdrBottom.color, w: p.ps.bdrBottom.w });
    }
    return items;
  }

  /** Blocks stacked without pages (a cell, a header or a footer): items from (0,0), and the height used. */
  stack(blocks: Block[], width: number, ctx: Ctx, anchors?: PlacedAnchor[]): { items: Item[]; h: number } {
    const items: Item[] = [];
    let y = 0;
    blocks.forEach((b, i) => {
      if (b.k === "p") {
        const L = this.para(b, width, ctx);
        y += L.before;
        const y0 = y;
        y += L.top;
        for (const l of L.lines) {
          items.push(...shift(l.items, 0, y));
          y += l.h;
        }
        y += L.bottom;
        items.unshift(...this.paraFrame(b, width, y0, y));
        if (anchors) for (const a of b.anchors) anchors.push({ ...a, py: y0 });
        y += L.after;
      } else {
        const T = this.table(b, width, ctx);
        for (const r of T.rows) {
          items.push(...shift(r.items, 0, y));
          if (anchors) for (const a of r.anchors) anchors.push({ ...a, py: a.py + y });
          y += r.h;
        }
      }
    });
    return { items, h: y };
  }

  table(t: Tbl, width: number, ctx: Ctx): { rows: { h: number; items: Item[]; cantSplit: boolean; header: boolean; anchors: PlacedAnchor[] }[] } {
    let grid = t.grid.length ? [...t.grid] : [];
    const cols = Math.max(grid.length, ...t.rows.map((r) => r.cells.reduce((s, c) => s + c.span, 0)));
    if (grid.length < cols || grid.every((g) => !g)) grid = Array.from({ length: cols }, () => (t.width || width) / cols);
    const total = grid.reduce((a, b) => a + b, 0);
    const x0 = t.jc === "center" ? (width - total) / 2 : t.jc === "right" ? width - total : t.ind;
    const colX = [x0];
    for (const g of grid) colX.push(colX[colX.length - 1]! + g);
    const nRows = t.rows.length;
    const out: { h: number; items: Item[]; cantSplit: boolean; header: boolean; anchors: PlacedAnchor[] }[] = [];
    t.rows.forEach((row, ri) => {
      let gi = 0;
      const laid = row.cells.map((c) => {
        const start = gi;
        gi += c.span;
        const cx = colX[start] ?? x0;
        const cw = (colX[Math.min(gi, grid.length)] ?? cx) - cx;
        const inner = Math.max(4, cw - c.mar.l - c.mar.r);
        const an: PlacedAnchor[] = [];
        const s = c.cont ? { items: [], h: 0 } : this.stack(c.blocks, inner, ctx, an);
        return { c, cx, cw, start, end: gi, s, an };
      });
      const content = Math.max(0, ...laid.map((l) => l.s.h + l.c.mar.t + l.c.mar.b));
      const h = row.rule === "exact" ? row.h : Math.max(content, row.h);
      const items: Item[] = [];
      const lines: Item[] = [];
      const rowAnchors: PlacedAnchor[] = [];
      for (const l of laid) {
        if (l.c.fill) items.push({ k: "rect", x: l.cx, y: 0, w: l.cw, h, fill: l.c.fill });
        const off = l.c.v === "center" ? (h - l.s.h - l.c.mar.t - l.c.mar.b) / 2 : l.c.v === "bottom" ? h - l.s.h - l.c.mar.t - l.c.mar.b : 0;
        items.push(...shift(l.s.items, l.cx + l.c.mar.l, l.c.mar.t + off));
        for (const a of l.an) rowAnchors.push({ ...a, py: a.py + l.c.mar.t + off });
        const side = (s: Side) => {
          if (s in l.c.bdr) return l.c.bdr[s] ?? null;
          if (s === "top") return (ri === 0 ? t.bdr.top : t.bdr.insideH) ?? null;
          if (s === "bottom") return (ri === nRows - 1 ? t.bdr.bottom : t.bdr.insideH) ?? null;
          if (s === "left") return (l.start === 0 ? t.bdr.left : t.bdr.insideV) ?? null;
          return (l.end >= grid.length ? t.bdr.right : t.bdr.insideV) ?? null;
        };
        const top = l.c.cont ? null : side("top");
        const bottom = side("bottom");
        const left = side("left");
        const right = side("right");
        if (top) lines.push({ k: "line", x1: l.cx, y1: 0, x2: l.cx + l.cw, y2: 0, color: top.color, w: top.w });
        if (bottom) lines.push({ k: "line", x1: l.cx, y1: h, x2: l.cx + l.cw, y2: h, color: bottom.color, w: bottom.w });
        if (left) lines.push({ k: "line", x1: l.cx, y1: 0, x2: l.cx, y2: h, color: left.color, w: left.w });
        if (right) lines.push({ k: "line", x1: l.cx + l.cw, y1: 0, x2: l.cx + l.cw, y2: h, color: right.color, w: right.w });
      }
      out.push({ h, items: [...items, ...lines], cantSplit: row.cantSplit, header: row.header, anchors: rowAnchors });
    });
    return { rows: out };
  }
}

// ---------------------------------------------------------------- signing copy

/** Details the employee gives on the copy they sign, when HR doesn't have them yet: [placeholder] → box. */
const EMPLOYEE_GIVES: Record<string, { name: string; tip: string; w: number; kind?: Box["kind"] }> = {
  "ID number": { name: "ID number", tip: "ID or passport number", w: 170 },
  "Residential address": { name: "Residential address", tip: "Residential address", w: 300 },
  "Cell number": { name: "Cell number", tip: "Cell number", w: 110 },
  "Email address": { name: "Email address", tip: "Email address", w: 170 },
  "SARS tax number": { name: "Income tax number", tip: "SARS income tax number", w: 130 },
  "Bank, account number, branch code": { name: "Bank details", tip: "Bank, account number and branch code", w: 300 },
  Place: { name: "Signed at", tip: "Signed at (town or city)", w: 96 },
  Day: { name: "Day signed", tip: "Day of the month signed", w: 26 },
  Month: { name: "Month signed", tip: "Month signed", w: 66 },
  YY: { name: "Year signed", tip: "Year signed (last two digits)", w: 24 },
};

type Party = "none" | "employer" | "employee";

function plain(p: Para) {
  return p.inl.map((i) => (i.k === "t" ? i.s : "")).join("");
}

function headingParty(p: Para): Party | null {
  const text = plain(p).replace(/\s+/g, " ").trim();
  if (!text || text.length > 70 || /_{3,}/.test(text)) return null;
  if (/^yours (sincerely|faithfully)/i.test(text)) return "employer";
  const texts = p.inl.filter((i): i is Extract<Inl, { k: "t" }> => i.k === "t" && i.s.trim() !== "");
  const heading = texts.length > 0 && (texts.every((i) => i.st.b) || (text === text.toUpperCase() && /[A-Z]{3}/.test(text)));
  if (!heading) return null;
  if (/employee|acknowledg|acceptance|accepted by/i.test(text)) return "employee";
  if (/employer|on behalf of/i.test(text)) return "employer";
  return "none";
}

/**
 * A heading with a rule drawn after it ("EMPLOYEE DECLARATION ________"): the line is decoration, not a place to write
 * (the owner, 22 Nov 2026: a heading must never become a box to fill in). A label for a box ends with a colon, or names
 * what goes there (signature, date, name, initials, ID…).
 */
export function ruledHeading(label: string) {
  const t = label.replace(/\s+/g, " ").trim();
  if (!t || /:\s*$/.test(t)) return false;
  if (/\b(signature|signed|sign|date|name|names|initials|id|number|no\.?|address|tel|cell|phone|email|place|designation|capacity)\b/i.test(t)) return false;
  const words = t.split(" ").filter((w) => /[A-Za-z]/.test(w));
  return words.length >= 2 && t === t.toUpperCase() && /[A-Z]{3}/.test(t);
}

function makeSigning(body: Block[], footers: Block[][], name: string) {
  const count = { signature: 0, date: 0 };
  const sigBox = (st: RS): Inl => ({ k: "box", box: { name: "Employee signature", tip: "Your signature", kind: "signature" }, w: 190, h: 30, st });
  const dateBox = (st: RS): Inl => ({ k: "box", box: { name: "Date signed", tip: "Date signed", kind: "date" }, w: 110, h: Math.max(13, st.size + 5), st });

  const para = (p: Para, party: Party) => {
    const out: Inl[] = [];
    let label = "";
    for (const i of p.inl) {
      if (i.k !== "t") {
        out.push(i);
        continue;
      }
      for (const part of i.s.split(/(_{4,}|\[[^\]]{1,60}\])/)) {
        if (!part) continue;
        const ph = /^\[([^\]]+)\]$/.exec(part)?.[1];
        const give = ph ? EMPLOYEE_GIVES[ph] : undefined;
        if (give) {
          out.push({ k: "box", box: { name: give.name, tip: give.tip, kind: give.kind ?? "text" }, w: give.w, h: Math.max(13, i.st.size + 5), st: i.st });
          label = "";
          continue;
        }
        if (/^_{4,}$/.test(part) && party === "employee") {
          const lab = label.replace(/[\s:]+$/, "").trim().toLowerCase();
          if (/witness/.test(lab) || ruledHeading(label)) out.push({ k: "t", s: part, st: i.st });
          else if (/signature|signed|^$/.test(lab)) {
            out.push(sigBox(i.st));
            count.signature++;
          } else if (/date/.test(lab)) {
            out.push(dateBox(i.st));
            count.date++;
          } else if (/name/.test(lab)) out.push({ k: "t", s: name, st: { ...i.st, color: "243039", b: true } });
          else {
            const tip = label.replace(/[\s:]+$/, "").trim().slice(0, 60);
            out.push({ k: "box", box: { name: tip || "Answer", tip: tip || "Answer", kind: "text" }, w: 150, h: Math.max(13, i.st.size + 5), st: i.st });
          }
          label = "";
          continue;
        }
        out.push({ ...i, s: part });
        label = (label + part).slice(-40);
      }
    }
    p.inl = out;
  };

  const walk = (blocks: Block[], party: Party): Party => {
    for (const b of blocks) {
      if (b.k === "p") {
        const h = headingParty(b);
        if (h) party = h;
        para(b, party);
      } else for (const r of b.rows) for (const c of r.cells) walk(c.blocks, party);
    }
    return party;
  };
  walk(body, "none");

  // the employee's initials in the footer, on every page: the text after the last "/" on the Initials line
  for (const blocks of footers) {
    const each = (bs: Block[]) => {
      for (const b of bs) {
        if (b.k === "tbl") {
          for (const r of b.rows) for (const c of r.cells) each(c.blocks);
          continue;
        }
        if (!/initials/i.test(plain(b))) continue;
        const idx = b.inl.map((i) => i.k === "t" && i.s.includes("/")).lastIndexOf(true);
        if (idx < 0) continue;
        const t = b.inl[idx] as Extract<Inl, { k: "t" }>;
        const cut = t.s.lastIndexOf("/");
        const box: Inl = { k: "box", box: { name: "Initials", tip: "Your initials", kind: "initials" }, w: 34, h: Math.max(11, t.st.size + 4), st: t.st };
        b.inl = [...b.inl.slice(0, idx), { ...t, s: t.s.slice(0, cut + 1) + "  " }, box, ...b.inl.slice(idx + 1).filter((i) => i.k !== "t")];
      }
    };
    each(blocks);
  }

  // no place to sign in the document: one at the end
  if (!count.signature) {
    const last = [...body].reverse().find((b): b is Para => b.k === "p");
    const st: RS = { ...(last?.mark ?? BASE_RS), b: false, i: false, shd: null, caps: false };
    const lab: RS = { ...st, color: "5F6F7C" };
    body.push({ k: "p", ps: { ...BASE_PS, before: 18, after: 6 }, inl: [{ k: "t", s: name, st: { ...st, b: true } }], mark: st, anchors: [] });
    body.push({ k: "p", ps: { ...BASE_PS, after: 6, line: 264 }, inl: [{ k: "t", s: "Signature: ", st: lab }, sigBox(st), { k: "t", s: "     Date: ", st: lab }, dateBox(st)], mark: st, anchors: [] });
  }
}

// ---------------------------------------------------------------- the PDF

export type WordPdfOptions = {
  title?: string;
  author?: string;
  subject?: string;
  /** "DRAFT" or "Preview" across every page */
  watermark?: string | null;
  /** the copy the employee signs online: their name for the "Name: ____" lines */
  sign?: { name: string } | null;
};

export async function wordToPdf(docx: Buffer, o: WordPdfOptions = {}): Promise<Buffer> {
  const zip = new PizZip(docx);
  const docXml = zip.file("word/document.xml")?.asText();
  if (!docXml) throw new Error("not a Word document");
  const styles = new Styles(zip.file("word/styles.xml")?.asText() ?? null, zip.file("word/numbering.xml")?.asText() ?? null);
  const images = new Map<string, Img | null>();
  const main = new Reader(zip, styles, "word/document.xml", images);
  const root = parseXml(docXml);
  const bodyEl = find(root, "w:body");
  // a numbered line left empty (an unused duty, "8.") carries nothing
  const emptyNumber = (b: Block) => b.k === "p" && !b.inl.some((i) => i.k !== "t") && /^\s*\d{1,2}[.)]\s*$/.test(plain(b));
  const prune = (bs: Block[]): Block[] =>
    bs.filter((b) => !emptyNumber(b)).map((b) => (b.k === "tbl" ? { ...b, rows: b.rows.map((r) => ({ ...r, cells: r.cells.map((c) => ({ ...c, blocks: prune(c.blocks) })) })) } : b));
  const body = prune(main.blocks(bodyEl));
  const sect = kids(bodyEl, "w:sectPr").pop() ?? find(bodyEl ?? root, "w:sectPr");
  const pgSz = kid(sect, "w:pgSz");
  const pgMar = kid(sect, "w:pgMar");
  const W = tw(pgSz?.a["w:w"], 595.3);
  const H = tw(pgSz?.a["w:h"], 841.9);
  const M = { top: tw(pgMar?.a["w:top"], 72), bottom: tw(pgMar?.a["w:bottom"], 72), left: tw(pgMar?.a["w:left"], 72), right: tw(pgMar?.a["w:right"], 72), header: tw(pgMar?.a["w:header"], 36), footer: tw(pgMar?.a["w:footer"], 36) };
  const titlePg = onOff(kid(sect, "w:titlePg"));
  const part = (kind: "w:headerReference" | "w:footerReference", type: string) => {
    const ref = kids(sect, kind).find((r) => (r.a["w:type"] ?? "default") === type);
    const target = ref ? main.rels.get(ref.a["r:id"] ?? "") : undefined;
    if (!target) return null;
    const p = path.posix.normalize(path.posix.join("word", target));
    const xml = zip.file(p)?.asText();
    if (!xml) return null;
    const r = new Reader(zip, styles, p, images);
    return r.blocks(find(parseXml(xml), kind === "w:headerReference" ? "w:hdr" : "w:ftr"));
  };
  const headers = { first: titlePg ? part("w:headerReference", "first") : null, default: part("w:headerReference", "default") };
  const footers = { first: titlePg ? part("w:footerReference", "first") : null, default: part("w:footerReference", "default") };
  if (o.sign) makeSigning(body, [footers.first, footers.default].filter((x): x is Block[] => !!x), o.sign.name);

  const doc = new PDFDocument({
    size: [W, H],
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    autoFirstPage: false,
    bufferPages: false,
    lang: "en-ZA",
    displayTitle: true,
    info: { Title: o.title ?? "", Author: o.author ?? "Puriflow", Subject: o.subject ?? o.title ?? "", Creator: "Puriflow HR", Producer: "Puriflow HR" },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const fonts = new Fonts(doc);
  const L = new Layout(fonts);
  const CW = W - M.left - M.right;

  // header and footer heights (page numbers don't change them)
  const probe: Ctx = { page: 88, pages: 88 };
  const hdrFor = (first: boolean) => (first && titlePg ? headers.first : headers.default);
  const ftrFor = (first: boolean) => (first && titlePg ? footers.first : footers.default);
  const frame = (first: boolean) => {
    const hb = hdrFor(first);
    const fb = ftrFor(first);
    const hh = hb ? L.stack(hb, CW, probe).h : 0;
    const fh = fb ? L.stack(fb, CW, probe).h : 0;
    return { top: Math.max(M.top, M.header + hh), bottom: Math.min(H - M.bottom, H - M.footer - fh) };
  };
  const frames = { first: frame(true), rest: frame(false) };

  // ------------------------------------------------ flow the body over pages
  type PageOut = { items: Item[]; anchors: PlacedAnchor[] };
  const pages: PageOut[] = [];
  let y = 0;
  let top = 0;
  let bottom = 0;
  const newPage = () => {
    const f = pages.length === 0 ? frames.first : frames.rest;
    pages.push({ items: [], anchors: [] });
    top = f.top;
    bottom = f.bottom;
    y = top;
  };
  newPage();
  const atTop = () => y <= top + 0.01;
  const page = () => pages[pages.length - 1]!;
  const ctx: Ctx = { page: 1, pages: 1 };

  const firstChunk = (b: Block | undefined): number => {
    if (!b) return 0;
    if (b.k === "p") {
      const P = L.para(b, CW, ctx);
      return P.before + P.top + (P.lines[0]?.h ?? 0) + (P.lines[1]?.h ?? 0);
    }
    const T = L.table(b, CW, ctx);
    return T.rows.slice(0, 2).reduce((s, r) => s + r.h, 0);
  };

  body.forEach((b, bi) => {
    if (b.k === "p") {
      const P = L.para(b, CW, ctx);
      if (b.ps.breakBefore && !atTop()) newPage();
      const linesH = P.lines.reduce((s, l) => s + l.h, 0);
      const before = () => (atTop() ? 0 : P.before);
      if (!atTop()) {
        const need = before() + P.top + linesH + P.bottom;
        if (b.ps.keepNext && y + need + P.after + firstChunk(body[bi + 1]) > bottom && need < bottom - top) newPage();
        else if (b.ps.keepLines && y + need > bottom && need < bottom - top) newPage();
        else if (P.lines.length > 1 && y + before() + P.top + P.lines[0]!.h + P.lines[1]!.h > bottom) newPage(); // no lone first line
      }
      y += before();
      let y0 = y;
      y += P.top;
      P.lines.forEach((l, li) => {
        // no lone last line at the top of the next page
        const lastTwo = li === P.lines.length - 2 && P.lines.length > 2 && y + l.h <= bottom && y + l.h + P.lines[li + 1]!.h > bottom;
        if ((y + l.h > bottom || lastTwo) && !atTop()) {
          page().items.unshift(...shift(L.paraFrame(b, CW, y0, y), M.left, 0));
          newPage();
          y0 = y;
        }
        page().items.push(...shift(l.items, M.left, y));
        y += l.h;
        if (l.pb) {
          newPage();
          y0 = y;
        }
      });
      y += P.bottom;
      page().items.unshift(...shift(L.paraFrame(b, CW, y0, y), M.left, 0));
      for (const a of b.anchors) page().anchors.push({ ...a, py: y0 });
      y += P.after;
    } else {
      const T = L.table(b, CW, ctx);
      const heads: typeof T.rows = [];
      for (const r of T.rows) if (r.header) heads.push(r);
      else break;
      T.rows.forEach((r, ri) => {
        if (y + r.h > bottom && !atTop()) {
          newPage();
          if (ri >= heads.length)
            for (const hr of heads) {
              page().items.push(...shift(hr.items, M.left, y));
              y += hr.h;
            }
        }
        page().items.push(...shift(r.items, M.left, y));
        for (const a of r.anchors) page().anchors.push({ ...a, py: a.py + y });
        y += r.h;
      });
    }
  });
  // a trailing empty page (a last page break) isn't printed
  if (pages.length > 1 && !page().items.length) pages.pop();

  // ------------------------------------------------ paint
  const opened = new Map<string, unknown>();
  const openImg = (img: Img) => {
    let o2 = opened.get(img.key);
    if (!o2) {
      o2 = (doc as unknown as { openImage(b: Buffer): unknown }).openImage(img.data);
      opened.set(img.key, o2);
    }
    return o2;
  };
  const boxes = new Map<string, number>();
  let formReady = false;
  const paint = (items: Item[]) => {
    for (const it of items) {
      if (it.k === "rect") doc.rect(it.x, it.y, it.w, it.h).fillColor(`#${it.fill}`).fill();
      else if (it.k === "line") doc.moveTo(it.x1, it.y1).lineTo(it.x2, it.y2).lineWidth(it.w).strokeColor(`#${it.color}`).stroke();
      else if (it.k === "img") {
        try {
          doc.image(openImg(it.img) as Buffer, it.x, it.y, { width: it.w, height: it.h });
        } catch {
          /* a picture pdfkit can't read is left out */
        }
      } else if (it.k === "text") {
        const m = fonts.m(it.st);
        doc.font(fonts.key(it.st)).fontSize(it.st.size).fillColor(`#${it.st.color}`).text(it.s, it.x, it.y - m.asc * it.st.size, { lineBreak: false, lineGap: 0 });
      } else if (it.k === "box") {
        doc.roundedRect(it.x, it.y, it.w, it.h, 2).fillColor("#FFFFFF").fill();
        doc.roundedRect(it.x, it.y, it.w, it.h, 2).lineWidth(0.6).strokeColor("#8FA5B8").stroke();
        if (!formReady) {
          formReady = true;
          doc.font(fonts.key(BASE_RS));
          doc.initForm();
          // the tooltip (TU) is the label Puriflow Forms shows first; pdfkit has no option for it
          const d = doc as Doc & { _fieldDict: (n: string, t: string | null, o: Record<string, unknown>) => Record<string, unknown> };
          const base = d._fieldDict.bind(d);
          d._fieldDict = (n, t, op) => Object.assign(base(n, t, op), op.tooltip ? { TU: new String(op.tooltip) } : {});
        }
        const n = (boxes.get(it.box.name) ?? 0) + 1;
        boxes.set(it.box.name, n);
        // every box left for them to fill: Forms won't send it back while one is empty (the owner, 16 Nov 2026: "They
        // need to put a signing date"; 22 Nov 2026: "not allowed to … send … unless they fill in all the required
        // areas"). A detail already on file is printed instead of a box, so it isn't asked again.
        doc.formText(n === 1 ? it.box.name : `${it.box.name} ${n}`, it.x, it.y, it.w, it.h, {
          fontSize: it.box.kind === "signature" ? 0 : Math.min(10, Math.max(7, it.h - 4)),
          tooltip: it.box.tip,
          required: true,
        } as Record<string, unknown>);
      }
    }
  };
  const anchorXY = (a: PlacedAnchor, origin: { x: number; y: number }) => {
    const boxW = a.relH === "page" ? W : CW;
    const x0 = a.relH === "page" ? 0 : M.left;
    const x = a.alignH === "center" ? x0 + (boxW - a.w) / 2 : a.alignH === "right" ? x0 + boxW - a.w : a.alignH === "left" ? x0 : x0 + a.x;
    const y0 = a.relV === "page" ? 0 : a.relV === "margin" || a.relV === "topMargin" ? M.top : origin.y + a.py;
    const y2 = a.alignV === "center" ? (a.relV === "page" ? (H - a.h) / 2 : y0) : y0 + a.y;
    return { x, y: y2 };
  };
  const total = pages.length;
  pages.forEach((pg, i) => {
    doc.addPage({ size: [W, H], margins: { top: 0, bottom: 0, left: 0, right: 0 } });
    const c: Ctx = { page: i + 1, pages: total };
    const hb = hdrFor(i === 0);
    const fb = ftrFor(i === 0);
    const hAnch: PlacedAnchor[] = [];
    const fAnch: PlacedAnchor[] = [];
    const hs = hb ? L.stack(hb, CW, c, hAnch) : null;
    const fs2 = fb ? L.stack(fb, CW, c, fAnch) : null;
    const hOrigin = { x: M.left, y: M.header };
    const fOrigin = { x: M.left, y: H - M.footer - (fs2?.h ?? 0) };
    const all = [...hAnch.map((a) => ({ a, o: hOrigin })), ...fAnch.map((a) => ({ a, o: fOrigin })), ...pg.anchors.map((a) => ({ a, o: { x: M.left, y: 0 } }))];
    const anchorItems = (behind: boolean): Item[] =>
      all.filter(({ a }) => a.behind === behind).map(({ a, o }) => ({ k: "img" as const, ...anchorXY(a, o), w: a.w, h: a.h, img: a.img }));
    paint(anchorItems(true));
    if (hs) paint(shift(hs.items, hOrigin.x, hOrigin.y));
    if (fs2) paint(shift(fs2.items, fOrigin.x, fOrigin.y));
    paint(anchorItems(false));
    paint(pg.items);
    if (o.watermark) {
      doc.save();
      doc.rotate(-35, { origin: [W / 2, H / 2] });
      doc.opacity(0.08);
      doc.font(fonts.key({ ...BASE_RS, b: true })).fontSize(110).fillColor("#B03A2E").text(o.watermark.toUpperCase(), 0, H / 2 - 64, { width: W, align: "center", lineBreak: false });
      doc.restore();
      doc.opacity(1);
    }
  });
  doc.end();
  return done;
}
