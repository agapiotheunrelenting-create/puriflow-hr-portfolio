// Small helpers for what Elara's tools hand the model: dates and money already written
// the office's way (8 Oct 2026, R1,234.56, Johannesburg time), in-app links, short text.
// The model copies these as given, so it never has to do time-zone or currency maths.

export const TZ = "Africa/Johannesburg";

const asDate = (v: string | Date | null | undefined) => {
  if (v === null || v === undefined || v === "") return null;
  // A bare YYYY-MM-DD is a calendar date: read it as midday so no time zone moves it a day.
  const d = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00Z`) : new Date(v);
  return isNaN(d.getTime()) ? null : d;
};

const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const weekdayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short" });
const isoFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const longFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });

/** "8 Oct 2026" (Johannesburg date). en-GB writes "Sept" for September; the office writes "Sep". */
export const fmtDay = (v: string | Date | null | undefined) => {
  const d = asDate(v);
  return d ? dayFmt.format(d).replace("Sept", "Sep") : null;
};

/** "Thu 8 Oct 2026, 14:30" (Johannesburg time). */
export const fmtWhen = (v: string | Date | null | undefined) => {
  const d = asDate(v);
  return d ? `${weekdayFmt.format(d)} ${fmtDay(d)}, ${timeFmt.format(d)}` : null;
};

/** "2026-10-08": today's date in Johannesburg (or of the given moment). */
export const saDay = (v: Date = new Date()) => isoFmt.format(v);

/** "Wednesday, 7 October 2026" for Elara's note on what day it is. */
export const saDayWords = (v: Date = new Date()) => longFmt.format(v);

/** Whole days between a moment and now (never negative). */
export const daysSince = (v: string | Date | null | undefined, now = new Date()) => {
  const d = asDate(v);
  return d ? Math.max(0, Math.floor((now.getTime() - d.getTime()) / 864e5)) : null;
};

/** R1,234.56 — the office's way of writing money. */
export const fmtRand = (n: number | null | undefined) =>
  n === null || n === undefined || !isFinite(Number(n))
    ? null
    : `${Number(n) < 0 ? "-" : ""}R${Math.abs(Number(n)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A score as people say it: 67%. */
export const fmtPct = (n: number | null | undefined) => (n === null || n === undefined || !isFinite(Number(n)) ? null : `${Math.round(Number(n))}%`);

export const fullName = (r: { first_name: string; last_name: string }) => `${r.first_name} ${r.last_name}`.trim();

/** Trim free text written by people (notes, CV summaries) so one record can't flood an answer. */
export const clip = (s: unknown, n = 300) => {
  const t = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return null;
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** In-app links the answers may carry (the panel turns them into buttons). */
export const link = {
  candidate: (id: number) => `/candidates/${id}`,
  attempt: (id: number) => `/tests/${id}`,
  interview: (id: number) => `/interviews/${id}`,
  vacancy: (id: number) => `/vacancies/${id}`,
  employee: (id: number) => `/team/${id}`,
  contract: (id: number) => `/contracts/${id}`,
  pipeline: () => "/pipeline",
  tests: () => "/tests",
  interviews: () => "/interviews",
  leave: () => "/leave",
  contracts: () => "/contracts",
  vacancies: () => "/vacancies",
  candidates: () => "/candidates",
  team: () => "/team",
  dashboard: () => "/",
  ai: () => "/ai",
};

/** Digits only, for matching phone numbers typed any way (082 123 4567, +27 82…). */
export const digits = (s: string) => s.replace(/\D/g, "");
