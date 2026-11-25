// The company details on every HR document. Settings → Company may override each line (keys below);
// otherwise Puriflow's details from the approved Word templates are used.
import type { Letterhead } from "../../../shared/docmodel.js";
import { loadCompany, type Runner } from "../team/letters.js";

export const DEFAULT_LETTERHEAD: Letterhead = {
  legalName: "Demo Water Company (Pty) Ltd",
  tradingName: "Puriflow",
  address: "1 Example Street, Johannesburg",
  phone: "010 000 0000",
  email: "hello@example.com",
  website: "www.puriflow.co.za",
  vatNumber: "4420324636",
  slogan: "Drink Well, Live Well",
};

/** Settings → Company keys that override the letterhead (all optional). */
export const LETTERHEAD_KEYS: Record<keyof Letterhead, string> = {
  legalName: "letterheadLegalName",
  tradingName: "letterheadTradingName",
  address: "letterheadAddress",
  phone: "letterheadPhone",
  email: "letterheadEmail",
  website: "letterheadWebsite",
  vatNumber: "letterheadVatNumber",
  registrationNumber: "letterheadRegistrationNumber",
  slogan: "letterheadSlogan",
};

export function letterheadFrom(company: Record<string, unknown>): Letterhead {
  const out: Letterhead = { ...DEFAULT_LETTERHEAD };
  for (const [field, key] of Object.entries(LETTERHEAD_KEYS) as [keyof Letterhead, string][]) {
    const v = company[key];
    if (typeof v === "string" && v.trim()) out[field] = v.trim();
  }
  return out;
}

export async function loadLetterhead(runner?: Runner) {
  return letterheadFrom(await loadCompany(runner));
}
