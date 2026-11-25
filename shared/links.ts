// Links that go out in messages (the owner, 15 Oct 2026: a copied test link opened a Google search instead of the
// test). A space, line break or invisible character in an address makes a browser treat it as words to search for,
// so the site address is cleaned and checked before any link is built from it.

const STRAY = /[\s\u00A0\u00AD\u180E\u200B-\u200F\u2028-\u202F\u205F-\u206F\u3000\uFEFF]/g;

/** A site address as "https://host[/path]" with nothing stray in it, or "" when it isn't a web address. */
export function cleanBaseUrl(raw: string | null | undefined): string {
  let t = String(raw ?? "").replace(STRAY, "").replace(/^["'<(]+|[>"').,;]+$/g, "");
  if (!t) return "";
  if (!/^https?:\/\//i.test(t)) t = `https://${t}`;
  try {
    const u = new URL(t);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    if (!u.hostname.includes(".") && u.hostname !== "localhost") return "";
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

/** An access code as people type it: capitals, digits and the dash only. */
export const cleanCode = (code: string) => String(code ?? "").toUpperCase().replace(/[^A-Z0-9-]/g, "");

/** The candidate's direct test link (opening it fills in the access code), from the first usable address given. */
export function testLink(base: string | null | undefined, code: string, fallback?: string | null) {
  return `${cleanBaseUrl(base) || cleanBaseUrl(fallback)}/test/${cleanCode(code)}`;
}
