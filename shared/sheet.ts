// Spreadsheet engine shared by the candidate test page (live results while typing)
// and the server (marking). Data rows start at spreadsheet row 2; row 1 holds headers.
import FormulaParser from "fast-formula-parser";
import operators from "fast-formula-parser/formulas/operators.js";
import { Rng, makeRng } from "./rng.js";

// Excel compares text without regard to capitals ("THABO" = "Thabo"); the library compares it exactly. Comparisons
// in formulas (=IF(A2="THABO",…)) follow Excel; EXACT() still tells capitals apart.
const exactCompare = operators.Infix.compareOp;
operators.Infix.compareOp = (a, op, b, isArray1, isArray2) => {
  const first = (v: unknown, arr: boolean) => (arr && Array.isArray(v) ? (v as unknown[][])[0]?.[0] : v);
  const x = first(a, isArray1);
  const y = first(b, isArray2);
  if (typeof x === "string" && typeof y === "string") return exactCompare(x.toLowerCase(), op, y.toLowerCase(), false, false);
  return exactCompare(a, op, b, isArray1, isArray2);
};

export type Cell = string | number | null;

export type ColumnGen =
  | { seq: number }
  | { choices: string[]; weights?: number[] }
  | { int: [number, number] }
  | { dec: [number, number, number] }
  | { cycle: string[] };

export type SheetSpec = {
  columns: { header: string; gen?: ColumnGen }[];
  rowCount?: number;
  rows?: Cell[][];
};

export type SheetData = { headers: string[]; rows: Cell[][] };

export function colLetter(i: number): string {
  let s = "";
  let n = i + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function genValue(gen: ColumnGen, rowIndex: number, rng: Rng): Cell {
  if ("seq" in gen) return gen.seq + rowIndex;
  if ("cycle" in gen) return gen.cycle[rowIndex % gen.cycle.length];
  if ("int" in gen) return rng.int(gen.int[0], gen.int[1]);
  if ("dec" in gen) {
    const [lo, hi, d] = gen.dec;
    const f = 10 ** d;
    return Math.round((lo + rng.next() * (hi - lo)) * f) / f;
  }
  return rng.weighted(gen.choices, gen.weights);
}

/** Build the data a candidate sees. Same seed → same data. */
export function buildSheet(spec: SheetSpec, seed: number): SheetData {
  const rng = makeRng(seed);
  const headers = spec.columns.map((c) => c.header);
  if (spec.rows && spec.rows.length) {
    return { headers, rows: spec.rows.map((r) => headers.map((_, i) => r[i] ?? null)) };
  }
  const n = spec.rowCount ?? 20;
  const rows: Cell[][] = [];
  for (let r = 0; r < n; r++) {
    rows.push(spec.columns.map((c) => (c.gen ? genValue(c.gen, r, rng) : null)));
  }
  return { headers, rows };
}

/**
 * A second copy used only for marking: rows shuffled and values re-drawn, so a
 * formula that hard-codes the visible answer gives a different result.
 */
export function buildCheckSheet(spec: SheetSpec, data: SheetData, seed: number): SheetData {
  const rng = makeRng(seed ^ 0x5bd1e995);
  const rows = data.rows.map((r) => r.slice());
  spec.columns.forEach((c, ci) => {
    const observed = rows.map((r) => r[ci]).filter((v) => v !== null && v !== "");
    const numeric = observed.length > 0 && observed.every((v) => typeof v === "number");
    const isSeq = c.gen && "seq" in c.gen;
    if (isSeq) return;
    if (c.gen && !("cycle" in c.gen)) {
      rows.forEach((r, ri) => (r[ci] = genValue(c.gen!, ri, rng)));
    } else if (!c.gen && numeric) {
      const nums = observed as number[];
      const lo = Math.min(...nums);
      const hi = Math.max(...nums);
      const ints = nums.every((v) => Number.isInteger(v));
      rows.forEach((r) => {
        if (typeof r[ci] !== "number") return;
        const v = lo + rng.next() * (hi - lo);
        r[ci] = ints ? Math.round(v) : Math.round(v * 100) / 100;
      });
    } else if (!c.gen && observed.length) {
      const distinct = Array.from(new Set(observed));
      if (distinct.length > 1 && distinct.length < observed.length) {
        rows.forEach((r) => {
          if (r[ci] !== null && r[ci] !== "") r[ci] = rng.pick(distinct);
        });
      }
    }
  });
  // keep any sequence column in order but shuffle the rest of each row together
  const seqCols = spec.columns.map((c, i) => (c.gen && "seq" in c.gen ? i : -1)).filter((i) => i >= 0);
  const shuffled = rng.shuffle(rows);
  seqCols.forEach((ci) => shuffled.forEach((r, ri) => (r[ci] = rows[ri][ci] ?? r[ci])));
  return { headers: data.headers, rows: shuffled };
}

// ---------------------------------------------------------------- criteria

function toNum(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v))) return Number(v);
  return null;
}

export function matchCriteria(value: unknown, criteria: unknown): boolean {
  if (typeof criteria === "number" || typeof criteria === "boolean") {
    const n = toNum(value);
    return n !== null && n === toNum(criteria);
  }
  const c = String(criteria ?? "");
  const m = c.match(/^(<>|>=|<=|>|<|=)?(.*)$/s)!;
  const op = m[1] ?? "=";
  const rhs = m[2];
  const rhsNum = toNum(rhs);
  const lhsNum = toNum(value);
  if (op !== "=" && op !== "<>" && rhsNum !== null) {
    if (lhsNum === null) return false;
    if (op === ">") return lhsNum > rhsNum;
    if (op === "<") return lhsNum < rhsNum;
    if (op === ">=") return lhsNum >= rhsNum;
    if (op === "<=") return lhsNum <= rhsNum;
  }
  let eq: boolean;
  if (rhsNum !== null && lhsNum !== null && rhs.trim() !== "") eq = lhsNum === rhsNum;
  else if (/[*?]/.test(rhs)) {
    const re = new RegExp(
      "^" + rhs.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$",
      "is",
    );
    eq = re.test(String(value ?? ""));
  } else if (rhs === "") eq = value === null || value === "";
  else eq = String(value ?? "").toLowerCase() === rhs.toLowerCase();
  if (op === "<>") return !eq;
  if (op === "=") return eq;
  // text comparison with < > on strings
  const a = String(value ?? "").toLowerCase();
  const b = rhs.toLowerCase();
  if (op === ">") return a > b;
  if (op === "<") return a < b;
  if (op === ">=") return a >= b;
  return a <= b;
}

type Arg = { value: unknown; isRangeRef?: boolean; isArray?: boolean };
const flat = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]).flat(Infinity) : [v]);

function ifsCore(args: Arg[], valuesIndex: number | null) {
  const pairs: [unknown[], unknown][] = [];
  const start = valuesIndex === null ? 0 : 1;
  for (let i = start; i + 1 < args.length; i += 2) pairs.push([flat(args[i].value), args[i + 1].value]);
  const len = pairs[0]?.[0].length ?? 0;
  const hits: number[] = [];
  for (let k = 0; k < len; k++) if (pairs.every(([r, c]) => matchCriteria(r[k], c))) hits.push(k);
  return hits;
}

const nums = (args: Arg[]) =>
  args
    .flatMap((a) => flat(a.value).map((v) => (typeof v === "number" ? v : a.isRangeRef || Array.isArray(a.value) ? null : toNum(v))))
    .filter((v): v is number => v !== null);

/** VLOOKUP / HLOOKUP as Excel does them: an exact match ignores capitals; an approximate one takes the last value not above. */
function lookupIn(lookup: Arg, table: Arg, index: Arg, approx: Arg | undefined, by: "rows" | "cols") {
  const grid = (Array.isArray(table.value) ? table.value : [[table.value]]) as unknown[][];
  const lines = by === "rows" ? grid : grid[0]?.map((_, c) => grid.map((r) => r[c])) ?? [];
  const i = toNum(index.value);
  if (i === null || i < 1 || i > (lines[0]?.length ?? 0)) return { _error: "#REF!" };
  const exact = approx !== undefined && (approx.value === false || toNum(approx.value) === 0);
  const key = lookup.value;
  let hit = -1;
  if (exact) hit = lines.findIndex((l) => matchCriteria(l[0], typeof key === "string" ? "=" + key : key));
  else {
    const kn = toNum(key);
    lines.forEach((l, k) => {
      const v = l[0];
      const vn = toNum(v);
      if (kn !== null && vn !== null ? vn <= kn : typeof v === "string" && typeof key === "string" && v.toLowerCase() <= key.toLowerCase()) hit = k;
    });
  }
  return hit < 0 ? { _error: "#N/A" } : lines[hit]![i - 1] ?? null;
}

const extraFunctions: Record<string, (...args: Arg[]) => unknown> = {
  MAX: (...args) => {
    const n = nums(args);
    return n.length ? Math.max(...n) : 0;
  },
  MIN: (...args) => {
    const n = nums(args);
    return n.length ? Math.min(...n) : 0;
  },
  MEDIAN: (...args) => {
    const n = nums(args).sort((a, b) => a - b);
    if (!n.length) return { _error: "#NUM!" };
    const m = Math.floor(n.length / 2);
    return n.length % 2 ? n[m] : (n[m - 1] + n[m]) / 2;
  },
  LARGE: (range, k) => {
    const n = nums([range]).sort((a, b) => b - a);
    const i = (toNum(k.value) ?? 1) - 1;
    return i >= 0 && i < n.length ? n[i] : { _error: "#NUM!" };
  },
  SMALL: (range, k) => {
    const n = nums([range]).sort((a, b) => a - b);
    const i = (toNum(k.value) ?? 1) - 1;
    return i >= 0 && i < n.length ? n[i] : { _error: "#NUM!" };
  },
  MAXIFS: (...args) => {
    const vals = flat(args[0].value);
    const n = ifsCore(args, 0).map((k) => toNum(vals[k])).filter((v): v is number => v !== null);
    return n.length ? Math.max(...n) : 0;
  },
  MINIFS: (...args) => {
    const vals = flat(args[0].value);
    const n = ifsCore(args, 0).map((k) => toNum(vals[k])).filter((v): v is number => v !== null);
    return n.length ? Math.min(...n) : 0;
  },
  UPPER: (a) => String(a.value ?? "").toUpperCase(),
  LOWER: (a) => String(a.value ?? "").toLowerCase(),
  COUNTA: (...args) => args.reduce((n, a) => n + flat(a.value).filter((v) => v !== null && v !== "").length, 0),
  COUNTBLANK: (a) => flat(a.value).filter((v) => v === null || v === "").length,
  // Excel's criteria ignore capitals ("PRESENT" counts "Present"); the library's own versions don't
  COUNTIF: (range, criteria) => ifsCore([range, criteria], null).length,
  // (the library hands its own SUMIF and AVERAGEIF unread references, so these go by other names: see evaluate)
  PF_SUMIF: (range, criteria, sumRange) => {
    const vals = flat((sumRange ?? range).value);
    return ifsCore([range, criteria], null).reduce((s, k) => s + (toNum(vals[k]) ?? 0), 0);
  },
  PF_AVERAGEIF: (range, criteria, avgRange) => {
    const vals = flat((avgRange ?? range).value);
    const n = ifsCore([range, criteria], null).map((k) => toNum(vals[k])).filter((v): v is number => v !== null);
    if (!n.length) return { _error: "#DIV/0!" };
    return n.reduce((s, v) => s + v, 0) / n.length;
  },
  VLOOKUP: (lookup, table, col, approx) => lookupIn(lookup, table, col, approx, "rows"),
  HLOOKUP: (lookup, table, row, approx) => lookupIn(lookup, table, row, approx, "cols"),
  COUNTIFS: (...args) => ifsCore(args, null).length,
  SUMIFS: (...args) => {
    const vals = flat(args[0].value);
    return ifsCore(args, 0).reduce((s, k) => s + (toNum(vals[k]) ?? 0), 0);
  },
  AVERAGEIFS: (...args) => {
    const vals = flat(args[0].value);
    const nums = ifsCore(args, 0).map((k) => toNum(vals[k])).filter((v): v is number => v !== null);
    if (!nums.length) return { _error: "#DIV/0!" };
    return nums.reduce((s, v) => s + v, 0) / nums.length;
  },
  MATCH: (lookup, range, type) => {
    const arr = flat(range.value);
    const t = type ? toNum(type.value) ?? 1 : 1;
    if (t === 0) {
      const i = arr.findIndex((v) => matchCriteria(v, typeof lookup.value === "string" ? "=" + lookup.value : lookup.value));
      return i < 0 ? { _error: "#N/A" } : i + 1;
    }
    let best = -1;
    arr.forEach((v, i) => {
      const a = toNum(v);
      const b = toNum(lookup.value);
      if (a === null || b === null) return;
      if ((t > 0 && a <= b) || (t < 0 && a >= b)) best = i;
    });
    return best < 0 ? { _error: "#N/A" } : best + 1;
  },
  XLOOKUP: (lookup, lookupRange, returnRange, notFound) => {
    const a = flat(lookupRange.value);
    const r = flat(returnRange.value);
    const i = a.findIndex((v) => matchCriteria(v, typeof lookup.value === "string" ? "=" + lookup.value : lookup.value));
    if (i < 0) return notFound ? notFound.value : { _error: "#N/A" };
    return r[i] ?? null;
  },
};

export type EvalResult = { ok: true; value: unknown } | { ok: false; error: string };

/** Evaluate a formula (with or without a leading "=") against sheet data. */
export function evaluate(formula: string, data: SheetData): EvalResult {
  const grid: Cell[][] = [data.headers, ...data.rows];
  const parser = new (FormulaParser as unknown as new (o: object) => {
    parse: (f: string, pos: object) => unknown;
  })({
    onCell: ({ row, col }: { row: number; col: number }) => grid[row - 1]?.[col - 1] ?? null,
    onRange: (ref: { from: { row: number; col: number }; to: { row: number; col: number } }) => {
      const out: Cell[][] = [];
      const toRow = Math.min(ref.to.row, grid.length + 5);
      for (let r = ref.from.row; r <= toRow; r++) {
        const row: Cell[] = [];
        for (let c = ref.from.col; c <= ref.to.col; c++) row.push(grid[r - 1]?.[c - 1] ?? null);
        out.push(row);
      }
      return out;
    },
    functions: extraFunctions,
  });
  // curly quotes from a phone or Mac keyboard are read as the straight ones Excel expects
  const f = formula
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .trim()
    .replace(/^=/, "")
    .trim()
    .replace(/\b(SUMIF|AVERAGEIF)\s*\(/gi, (_m, name: string) => `PF_${name.toUpperCase()}(`);
  if (!f) return { ok: false, error: "Empty" };
  try {
    const v = parser.parse(f, { sheet: "Sheet1", row: 1, col: 1 }) as unknown;
    if (v && typeof v === "object" && "_error" in (v as object)) {
      return { ok: false, error: String((v as { _error: string })._error) };
    }
    return { ok: true, value: v };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: /Function .* is not implemented/.test(msg) ? msg : "Formula error" };
  }
}

/** Evaluate a plain expression over named numbers, e.g. "daily*lead+safety". */
export function evalExpr(expr: string, vars: Record<string, number | string>): EvalResult {
  let f = expr.trim().replace(/^=/, "");
  // substitute longest names first so "lead" does not clobber "leadTime"
  const names = Object.keys(vars).sort((a, b) => b.length - a.length);
  for (const n of names) {
    const v = vars[n];
    const lit = typeof v === "number" ? `(${v})` : JSON.stringify(v);
    f = f.replace(new RegExp(`(?<![A-Za-z0-9_"])${n}(?![A-Za-z0-9_(])`, "g"), lit);
  }
  return evaluate(f, { headers: [], rows: [] });
}

/** Do two results agree (numbers within tolerance, text case-insensitive)? */
export function sameValue(a: unknown, b: unknown, opts: { tolerance?: number; percent?: boolean } = {}): boolean {
  const tol = opts.tolerance ?? 0.01;
  const na = toNum(a);
  const nb = toNum(b);
  if (na !== null && nb !== null) {
    if (Math.abs(na - nb) <= tol + 1e-9) return true;
    if (opts.percent) {
      if (Math.abs(na - nb * 100) <= tol * 100 + 1e-9) return true;
      if (Math.abs(na * 100 - nb) <= tol + 1e-9) return true;
    }
    return false;
  }
  if (typeof a === "boolean" || typeof b === "boolean") return String(a).toLowerCase() === String(b).toLowerCase();
  return String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
}

/**
 * What a candidate typed into a number box: a number ("25.8%", "R 1 250,50", "58 days"), a sum worked out like a
 * spreadsheet cell ("219*24", "=60090/1.15", "34 x 2 x 5"), or a sum with its result ("219*24=5256": the answer they
 * arrived at, the last number, counts). `working` is true when they typed a sum.
 */
export function readAnswer(raw: string): { value: number | null; working: boolean } {
  const s = (raw ?? "").trim();
  if (!s) return { value: null, working: false };
  const plain = numberWithUnit(s);
  if (plain !== null) return { value: plain, working: false };
  const parts = s.split("=").map((p) => p.trim()).filter(Boolean);
  const last = parts[parts.length - 1];
  if (!last) return { value: null, working: false };
  const stated = numberWithUnit(last);
  if (stated !== null) return { value: stated, working: true };
  return { value: calculate(last), working: true };
}

/** A number, with a word after it allowed ("58 days", "18 bottles", "340 L"). */
function numberWithUnit(s: string): number | null {
  const n = parseTypedNumber(s);
  if (n !== null) return n;
  const m = s.match(/^(.*?\d)\s*[A-Za-z][A-Za-z.]*$/);
  return m && !/[A-Za-z]/.test(m[1]!.replace(/^R/i, "")) ? parseTypedNumber(m[1]!) : null;
}

/** Work out a sum: numbers, + − × ÷ ^, brackets and percentages, nothing else. */
export function calculate(expr: string): number | null {
  let e = expr
    .replace(/[\u2212\u2013\u2014]/g, "-")
    .replace(/[\u00F7]/g, "/")
    .replace(/(^|[^A-Za-z])R\s?(?=[\d.])/gi, "$1")
    .replace(/(?<=[\d).%])\s*[xX\u00D7]\s*(?=[\d(.])/g, "*")
    .replace(/\s+/g, "");
  // thousands commas (1,250 or 52,252.17); any other comma is a decimal comma (1250,50)
  e = e.replace(/(\d),(?=\d{3}(?!\d))/g, "$1").replace(/(\d),(\d)/g, "$1.$2");
  if (!e || !/^[\d.+\-*/^()%]+$/.test(e) || !/\d/.test(e)) return null;
  const r = evaluate(e, { headers: [], rows: [] });
  return r.ok && typeof r.value === "number" && isFinite(r.value) ? r.value : null;
}

/** Parse what a candidate typed into a number box ("25.8%", "R 1 250,50", "1,250.50"). */
export function parseTypedNumber(raw: string): number | null {
  let s = raw.trim().replace(/^R\s*/i, "").replace(/\s/g, "");
  if (!s) return null;
  const pct = s.endsWith("%");
  if (pct) s = s.slice(0, -1);
  // "1,250.50" → thousands comma; "1250,50" → decimal comma
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
  else if (/^-?\d+,\d+$/.test(s)) s = s.replace(",", ".");
  const n = Number(s);
  return isNaN(n) ? null : n;
}

export function formatParam(v: number | string, format?: string): string {
  if (typeof v === "string") return v;
  switch (format) {
    case "money":
      return "R" + v.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
    case "pct":
      return `${v}%`;
    case "dec1":
      return v.toFixed(1);
    case "dec2":
      return v.toFixed(2);
    default:
      return Number.isInteger(v) ? v.toLocaleString("en-US") : String(v);
  }
}
