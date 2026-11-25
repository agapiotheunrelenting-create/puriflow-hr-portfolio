// Advert checks shared by the server and the vacancy screen (master spec §19: adverts must not read like generic AI text).

/** Phrases that make an advert sound generic or machine-written. Shown to HR as a hint; never changed automatically. */
export const GENERIC_PHRASES = [
  "dynamic",
  "fast-paced",
  "passionate about",
  "exciting opportunity",
  "vibrant",
  "we are seeking",
  "highly motivated",
  "self-starter",
  "go-getter",
  "rockstar",
  "ninja",
  "leverage",
  "synergy",
  "cutting-edge",
  "world-class",
  "embark",
  "elevate",
  "unlock your potential",
  "seamless",
  "delve",
  "foster",
  "in today's",
  "look no further",
  "wear many hats",
  "competitive salary",
] as const;

/** The generic phrases found in a text (case-insensitive, whole words), in list order. */
export function genericPhrases(text: string): string[] {
  const t = ` ${text.toLowerCase().replace(/[’']/g, "'")} `;
  return GENERIC_PHRASES.filter((p) => new RegExp(`(^|[^a-z])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(t));
}

/** Years of experience as typed by an applicant ("3", "3.5", "3,5", "5+ years", "about 4") — null when there is no number. */
export function parseYears(s: string | number | null | undefined): number | null {
  if (typeof s === "number") return Number.isFinite(s) ? s : null;
  const m = String(s ?? "").replace(",", ".").match(/\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/** The subject line applicants use when they email a CV. */
export const emailSubject = (title: string) => `${title} – [Your Name]`;
