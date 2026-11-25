// Cross-site request protection for the API. The session cookie is SameSite=Lax, and on top of
// that every request that changes something must come from this app's own pages: browsers say
// so in Sec-Fetch-Site (or, in older ones, Origin), and a page elsewhere can't fake either. A
// body must be JSON, a file upload or a recording, the only kinds the app sends.
import type { NextFunction, Request, Response } from "express";
import { config } from "./config.js";
import { HttpError } from "./http.js";
import { crossSiteProblem } from "../../shared/server/csrf-check.js";

export { crossSiteProblem };

const publicHost = (() => {
  try {
    return config.publicUrl ? new URL(config.publicUrl).host.toLowerCase() : "";
  } catch {
    return "";
  }
})();

export function sameOriginOnly(req: Request, _res: Response, next: NextFunction) {
  const hosts = [String(req.headers.host ?? "").toLowerCase(), String(req.get("x-forwarded-host") ?? "").toLowerCase(), publicHost].filter(Boolean);
  const problem = crossSiteProblem(req.method, req.headers, hosts);
  if (problem) return next(new HttpError(403, `This request was refused (${problem}). Please use the Puriflow HR app itself.`));
  next();
}
