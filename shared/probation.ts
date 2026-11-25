// The day-to-day probation (the owner, 23 Nov 2026): "it's not going to be a 1 week probation. It will be a day-to-day
// probation … if they come in the first day, second day, we're not happy with their performance, they get paid for
// those days and we dismiss them … the duration can be either 1 week or 2 weeks. We do not pay for the 2 weeks, we pay
// for day-to-day." One agreement for every position; the position's duties are filled in and can be added to.
import { WEEKS_PER_MONTH } from "./probationpay.js";

export const PROBATION_TEMPLATE = "probation-day-to-day";
/** The one-week agreements it replaces: kept for the letters already made from them, no longer offered. */
export const RETIRED_TEMPLATES = ["probation-week-agreement", "probation-week-driver-general-worker"];

/**
 * Which document a letter is, for "only the newest goes" (the owner, 24 Nov 2026: "only the latest versions must be
 * sent … not the old versions"): every probation agreement is one document, whichever template made it; any other
 * letter is its template.
 */
export const letterGroup = (templateKey: string) => (templateKey === PROBATION_TEMPLATE || RETIRED_TEMPLATES.includes(templateKey) ? "probation-agreement" : templateKey);

/** The newest letter of each document (letters ordered newest first): an older one is never offered to send. */
export function newestOfEach<T extends { template_key: string }>(letters: T[]): T[] {
  const seen = new Set<string>();
  return letters.filter((l) => {
    const g = letterGroup(l.template_key);
    if (seen.has(g)) return false;
    seen.add(g);
    return true;
  });
}

export const PROBATION_WEEKS = [1, 2] as const;
export type ProbationWeeks = (typeof PROBATION_WEEKS)[number];

/** "one (1) week", "two (2) weeks": as the agreement writes the period. */
export const probationPeriodText = (weeks: number) => (weeks === 2 ? "two (2) weeks" : "one (1) week");

/** The weeks in "two (2) weeks" (1 when it can't be read). */
export function probationWeeksOf(text?: string | null): ProbationWeeks {
  const t = (text ?? "").toLowerCase();
  return /\(2\)|\btwo\b|\b2\s*weeks?\b/.test(t) ? 2 : 1;
}

/**
 * The review at the end of a one-week probation: the Saturday that ends the working week they start in (the owner's own
 * agreement: start Tuesday 17 November, review Saturday 21 November 2026); a Saturday start, the next Saturday.
 * Dates are calendar days (YYYY-MM-DD), so no time zone moves them.
 */
export function probationWeekReview(startIso: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startIso);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  if (isNaN(d.getTime())) return null;
  const toSat = (6 - d.getUTCDay() + 7) % 7 || 7;
  d.setUTCDate(d.getUTCDate() + toSat);
  return d.toISOString().slice(0, 10);
}

/**
 * The review at the end of the probation: the Saturday that ends the week they start in (the owner's own agreement:
 * start Tuesday 17 November, review Saturday 21 November 2026), a week later for two weeks.
 */
export function probationReview(startIso: string, weeks: number): string | null {
  const first = probationWeekReview(startIso);
  if (!first || weeks <= 1) return first;
  const d = new Date(`${first}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 7 * (weeks - 1));
  return d.toISOString().slice(0, 10);
}

/**
 * When an unsuccessful probation is paid (the owner, 23 Nov 2026: "payment date for unsuccessful probation is on the
 * Saturday"): the Saturday of the week the last day is worked, that day itself when it's a Saturday. Always within the
 * seven days the BCEA (s32(3)) allows after employment ends.
 */
export function probationPayDay(lastDayIso: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(lastDayIso);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  if (isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7));
  return d.toISOString().slice(0, 10);
}

/**
 * A day's pay from the monthly salary, as End probation early works out pay: the monthly salary is 52/12 weeks' pay,
 * a week's pay is shared over the days worked in a week. 0 without a salary or days.
 */
export const dailyRate = (salary: number | null | undefined, daysPerWeek: number | null | undefined) =>
  salary && salary > 0 && daysPerWeek && daysPerWeek > 0 ? Math.round((salary / WEEKS_PER_MONTH / daysPerWeek) * 100) / 100 : 0;

/** A group of duties under a heading (no heading: a plain list). */
export type DutyGroup = { heading: string; items: string[] };

/**
 * The duties as the agreement's values keep them: one per line, a heading as "## Heading". Plain text, so a letter's
 * values stay text (compared, corrected and made again like any other).
 */
export function dutiesText(groups: DutyGroup[]): string {
  const out: string[] = [];
  for (const g of groups) {
    const items = g.items.map((x) => x.trim()).filter(Boolean);
    if (!items.length) continue;
    if (g.heading.trim()) out.push(`## ${g.heading.trim()}`);
    out.push(...items);
  }
  return out.join("\n");
}

/** The groups in the duties' text. Lines before any heading are a group without one; a heading with nothing under it goes. */
export function dutyGroups(text?: string | null): DutyGroup[] {
  const groups: DutyGroup[] = [];
  for (const raw of (text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const h = /^#{1,3}\s*(.+)$/.exec(line);
    if (h) groups.push({ heading: h[1]!.trim(), items: [] });
    else {
      if (!groups.length) groups.push({ heading: "", items: [] });
      groups[groups.length - 1]!.items.push(line.replace(/^[▪•\-*]\s*/, ""));
    }
  }
  return groups.filter((g) => g.items.length);
}

/** The duties, every one, without headings. */
export const dutyItems = (text?: string | null) => dutyGroups(text).flatMap((g) => g.items);

/** A duty as a line in the list: ends with ";" unless it already ends with a mark ("…; and", "…."). */
export const dutyLine = (s: string) => {
  const t = s.trim();
  return /[.;:!?]$/.test(t) ? t : `${t};`;
};
