// Before & after: the lines a document is compared by, and word-by-word differences between two versions of them.
// The server turns a document (a form, a contract, a letter or a template) into lines; this works out what was
// added, removed or changed, so the web can show the old words struck through and the new ones highlighted.
import type { DocBlock } from "./docmodel.js";

/** One line of a document as it is read: a heading, a paragraph, a "Label: value" detail, a list item, a table row. */
export type DocLine = { kind: "title" | "heading" | "text" | "field" | "item" | "row" | "sign" | "note"; text: string };

export type Part = { op: "same" | "add" | "del"; text: string };

/** A line in the comparison: unchanged, added, removed, or changed (with the word-level parts). */
export type LineDiff =
  | { op: "same"; kind: DocLine["kind"]; text: string }
  | { op: "add" | "del"; kind: DocLine["kind"]; text: string }
  | { op: "change"; kind: DocLine["kind"]; before: string; after: string; parts: Part[] };

/** A detail that differs between the two versions ("changed (restricted)" when the viewer may not see it). */
export type FieldDiff = { key: string; label: string; old: string | null; new: string | null; hidden?: boolean };

// ---------------------------------------------------------------- document → lines

const cleanText = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").trim();

/** The lines of a document model, in reading order. Spacers and page breaks are left out; so is the reference line (it names the version). */
export function linesOfBlocks(blocks: DocBlock[], head: { title?: string; subtitle?: string; date?: string } = {}): DocLine[] {
  const out: DocLine[] = [];
  const push = (kind: DocLine["kind"], text: string) => {
    const t = cleanText(text);
    if (t) out.push({ kind, text: t });
  };
  if (head.title) push("title", head.title);
  if (head.subtitle) push("text", head.subtitle);
  if (head.date) push("field", `Date: ${head.date}`);
  for (const b of blocks) {
    switch (b.type) {
      case "heading":
        push("heading", b.text);
        break;
      case "paragraph":
        push("text", b.text);
        break;
      case "note":
        push("note", b.text);
        break;
      case "fields":
        if (b.title) push("heading", b.title);
        for (const r of b.rows) push("field", r.value.trim() ? `${r.label.replace(/:\s*$/, "")}: ${r.value}` : r.label);
        break;
      case "list":
        b.items.forEach((it, i) => push("item", b.ordered ? `${i + 1}. ${it}` : it));
        break;
      case "table":
        if (b.columns.some((c) => c.trim())) push("row", b.columns.map((c) => cleanText(c)).join(" | "));
        for (const r of b.rows) push("row", r.map((c) => cleanText(c)).join(" | "));
        break;
      case "signatures":
        if (b.intro) push("text", b.intro);
        for (const s of b.signers) push("sign", [s.role, s.name, s.designation, s.date].filter((x) => x && x.trim()).join(" · "));
        break;
      case "signatureLine":
        push("sign", b.label);
        break;
      case "spacer":
      case "pageBreak":
        break;
    }
  }
  return out;
}

// ---------------------------------------------------------------- diff

/** Words (with apostrophes), single punctuation marks, and runs of space: joining the tokens gives the text back. */
export const tokensOf = (s: string) => s.match(/\s+|[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu) ?? [];

/** Above this many cells the middle of two texts is treated as replaced, so a huge paste never stalls the page. */
const MAX_CELLS = 2_500_000;

type Op<T> = { op: "same" | "add" | "del"; items: T[] };

/** Longest common subsequence: the shortest way from `a` to `b` in keeps, removals and additions. */
export function diffSeq<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean = (x, y) => x === y): Op<T>[] {
  let start = 0;
  while (start < a.length && start < b.length && eq(a[start]!, b[start]!)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && eq(a[endA - 1]!, b[endB - 1]!)) {
    endA--;
    endB--;
  }
  const ops: Op<T>[] = [];
  const add = (op: Op<T>["op"], item: T) => {
    const last = ops[ops.length - 1];
    if (last && last.op === op) last.items.push(item);
    else ops.push({ op, items: [item] });
  };
  for (let i = 0; i < start; i++) add("same", a[i]!);
  const ma = a.slice(start, endA);
  const mb = b.slice(start, endB);
  const n = ma.length;
  const m = mb.length;
  if (n && m && (n + 1) * (m + 1) <= MAX_CELLS) {
    // lengths of the common subsequence of ma[i..] and mb[j..]
    const w = m + 1;
    const L = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--) L[i * w + j] = eq(ma[i]!, mb[j]!) ? L[(i + 1) * w + j + 1]! + 1 : Math.max(L[(i + 1) * w + j]!, L[i * w + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (eq(ma[i]!, mb[j]!)) {
        add("same", ma[i]!);
        i++;
        j++;
      } else if (L[(i + 1) * w + j]! >= L[i * w + j + 1]!) add("del", ma[i++]!);
      else add("add", mb[j++]!);
    }
    while (i < n) add("del", ma[i++]!);
    while (j < m) add("add", mb[j++]!);
  } else {
    for (const x of ma) add("del", x);
    for (const x of mb) add("add", x);
  }
  for (let i = endA; i < a.length; i++) add("same", a[i]!);
  return ops;
}

/** Word-level parts from `before` to `after`. A lone space kept between two changes joins them, so it reads as one edit. */
export function diffWords(before: string, after: string): Part[] {
  const raw = diffSeq(tokensOf(before), tokensOf(after)).map((o) => ({ op: o.op, text: o.items.join("") }));
  // unchanged text, or one edit (what went and what came)
  type Group = { same: string } | { del: string; add: string };
  const groups: Group[] = [];
  for (let k = 0; k < raw.length; k++) {
    const p = raw[k]!;
    const last = groups[groups.length - 1];
    if (p.op === "same") {
      // "old words" → "new words" reads as one edit, not [-old-][+new+] [-words-][+words+]
      const next = raw[k + 1];
      if (/^\s+$/.test(p.text) && last && !("same" in last) && next && next.op !== "same") {
        if (last.del) last.del += p.text;
        if (last.add) last.add += p.text;
        continue;
      }
      if (last && "same" in last) last.same += p.text;
      else groups.push({ same: p.text });
    } else if (last && !("same" in last)) last[p.op] += p.text;
    else groups.push(p.op === "del" ? { del: p.text, add: "" } : { del: "", add: p.text });
  }
  return groups.flatMap((g): Part[] =>
    "same" in g ? [{ op: "same", text: g.same }] : [...(g.del ? [{ op: "del" as const, text: g.del }] : []), ...(g.add ? [{ op: "add" as const, text: g.add }] : [])],
  );
}

const words = (s: string) => tokensOf(s.toLowerCase()).filter((t) => /[\p{L}\p{N}]/u.test(t));

/** How alike two lines are (0 to 1): shared words over all words. */
export function similarity(a: string, b: string) {
  const wa = words(a);
  const wb = words(b);
  if (!wa.length && !wb.length) return 1;
  if (!wa.length || !wb.length) return 0;
  const same = diffSeq(wa, wb)
    .filter((o) => o.op === "same")
    .reduce((n, o) => n + o.items.length, 0);
  return (2 * same) / (wa.length + wb.length);
}

/** A changed line is shown as one edited line when at least this much of it stayed; otherwise as removed and added. */
const PAIR_AT = 0.4;

/** Line-by-line comparison; lines that were edited (rather than replaced) carry their word-level parts. */
export function diffLines(before: DocLine[], after: DocLine[]): LineDiff[] {
  const key = (l: DocLine) => `${l.kind}\u0000${l.text}`;
  const out: LineDiff[] = [];
  const ops = diffSeq(before, after, (x, y) => key(x) === key(y));
  for (let k = 0; k < ops.length; k++) {
    const o = ops[k]!;
    if (o.op === "same") {
      for (const l of o.items) out.push({ op: "same", kind: l.kind, text: l.text });
      continue;
    }
    // a run of removals next to a run of additions: pair the lines that were edited
    const next = ops[k + 1];
    const dels = o.op === "del" ? o.items : next?.op === "del" ? next.items : [];
    const adds = o.op === "add" ? o.items : next?.op === "add" ? next.items : [];
    if (next && next.op !== "same" && next.op !== o.op) k++;
    let j = 0;
    for (const d of dels) {
      let match = -1;
      for (let t = j; t < adds.length; t++) {
        if (adds[t]!.kind === d.kind && similarity(d.text, adds[t]!.text) >= PAIR_AT) {
          match = t;
          break;
        }
      }
      if (match < 0) {
        out.push({ op: "del", kind: d.kind, text: d.text });
        continue;
      }
      for (; j < match; j++) out.push({ op: "add", kind: adds[j]!.kind, text: adds[j]!.text });
      out.push({ op: "change", kind: d.kind, before: d.text, after: adds[match]!.text, parts: diffWords(d.text, adds[match]!.text) });
      j = match + 1;
    }
    for (; j < adds.length; j++) out.push({ op: "add", kind: adds[j]!.kind, text: adds[j]!.text });
  }
  return out;
}

/** How many lines differ. */
export const changedLines = (d: LineDiff[]) => d.filter((l) => l.op !== "same").length;
