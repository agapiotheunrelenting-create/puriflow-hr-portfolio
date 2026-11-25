// The cross-site check shared by Puriflow HR and Puriflow Academy (pure: no settings, no I/O).
// Every request that changes something must come from the app's own pages: browsers say so in Sec-Fetch-Site (or, in
// older ones, Origin), and a page elsewhere can't fake either. A body must be JSON, a file upload, or a recording
// (Ask Elara's microphone sends the audio as it is). A recording's type isn't one a plain form on another site can
// send, so allowing it opens nothing: the browser would have to ask first, and this server never says yes.
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

type Headers = Record<string, string | string[] | undefined>;
const header = (h: Headers, name: string) => {
  const v = h[name];
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
};

/** Why a request must be refused as cross-site, or null when it's fine. `hosts` are this app's own host names (with port). */
export function crossSiteProblem(method: string, headers: Headers, hosts: string[]): string | null {
  if (SAFE.has(method.toUpperCase())) return null;
  const site = header(headers, "sec-fetch-site").toLowerCase();
  if (site) {
    if (site !== "same-origin") return "sent from another site";
  } else {
    const origin = header(headers, "origin");
    if (origin) {
      let host = "";
      try {
        host = new URL(origin).host.toLowerCase();
      } catch {
        host = "";
      }
      if (!host || !hosts.includes(host)) return "sent from another site";
    }
  }
  const hasBody = Number(header(headers, "content-length") || 0) > 0 || !!header(headers, "transfer-encoding");
  const type = header(headers, "content-type").toLowerCase();
  if (hasBody && !/^(application\/json|multipart\/form-data|audio\/[a-z0-9.+-]+)(\s*;|$)/.test(type)) return "not JSON or a file upload";
  return null;
}
