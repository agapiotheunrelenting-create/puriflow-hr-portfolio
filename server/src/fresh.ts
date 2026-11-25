// A save made from a screen opened before someone else's save is refused instead of silently overwriting the newer
// change (audit §15, 15 Oct 2026). Screens that don't say what they started from are let through as before.
import { z } from "zod";
import { HttpError } from "./http.js";

export const RELOAD = "Reload to see the change, then make yours again.";

/** What the screen showed for each field the save overwrites, keyed by column ("details.qualification" reaches one level into a JSON column). */
export const wasField = z.record(z.string(), z.unknown()).optional();

/** The record's updated_at as the screen had it; null when there was no record yet. */
export const sinceField = z.string().max(40).nullable().optional();

const sorted = (_k: string, v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v;

const blank = (v: unknown) => v === undefined || v === null || v === "" || (typeof v === "object" && Object.keys(v as object).length === 0);

/** Blank, null, missing and empty are the same; text ignores outer spaces; objects compare whatever their key order. */
const canon = (v: unknown): string => (blank(v) ? "" : typeof v === "string" ? v.trim() : JSON.stringify(v, sorted));

/** Field by field: only a field this save overwrites, changed since the screen showed it, refuses the save. */
export function assertUnchanged(row: Record<string, unknown> | null | undefined, was: Record<string, unknown> | undefined, message: string) {
  if (!was || !row) return;
  // as JSON, the way the screen received it, so dates and numbers compare like for like
  const now = JSON.parse(JSON.stringify(row)) as Record<string, unknown>;
  for (const [key, then] of Object.entries(was)) {
    const [col, sub] = key.split(".", 2);
    if (!(col in now)) continue;
    const cur = sub === undefined ? now[col] : (now[col] as Record<string, unknown> | null | undefined)?.[sub];
    if (canon(cur) !== canon(then)) throw new HttpError(409, `${message} ${RELOAD}`);
  }
}

/** The whole record: refused when it was saved again after the screen loaded it. */
export function assertFresh(current: Date | string | null | undefined, since: string | null | undefined, message: string) {
  if (since === undefined) return;
  const a = current == null ? null : new Date(current).getTime();
  const b = since == null ? null : new Date(since).getTime();
  if (a !== b) throw new HttpError(409, `${message} ${RELOAD}`);
}
