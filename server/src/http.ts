import { parse as parseQuery } from "node:querystring";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";

export class HttpError extends Error {
  /** shown instead of the message to people who can't act on it (see errorHandler) */
  forStaff?: string;
  constructor(
    public status: number,
    message: string,
    /** Extra fields for the JSON reply, e.g. { locked: true } when protected details need unlocking. */
    public extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/**
 * The first problem with a form, in words for people: a message written for the field is shown as it is ("Choose who
 * signs"); a library default ("Too small: …") gets the field's name in plain words first ("Start date: …"). The code
 * name of a field ("signatoryId: …") never shows.
 */
export function issueMessage(issue: z.core.$ZodIssue | undefined, fallback = "Check the form") {
  if (!issue?.message) return fallback;
  const generic = /^(Invalid|Too (small|big)|Required|Expected|Unrecognized|Number must|String must)/i.test(issue.message);
  if (!generic || !issue.path?.length) return issue.message;
  const field = String(issue.path.filter((p) => typeof p === "string").at(-1) ?? "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
  // the place in a list, when the field is one of several ("Items 3")
  const at = issue.path.at(-1);
  const where = field ? `${field[0]!.toUpperCase()}${field.slice(1)}${typeof at === "number" ? ` ${at + 1}` : ""}` : "";
  const plain = plainIssue(issue) ?? issue.message;
  return where ? `${where}: ${plain}` : plain;
}

/** The validator's own words ("Too big: expected string to have <=2000 characters") in plain ones. */
function plainIssue(issue: z.core.$ZodIssue): string | null {
  const n = (v: unknown) => Number(v).toLocaleString("en-US");
  if (issue.code === "too_big") return issue.origin === "string" ? `keep it under ${n(issue.maximum)} characters` : `at most ${n(issue.maximum)}`;
  if (issue.code === "too_small")
    return issue.origin === "string" ? (Number(issue.minimum) <= 1 ? "fill this in" : `at least ${n(issue.minimum)} characters`) : `at least ${n(issue.minimum)}`;
  if (issue.code === "invalid_type") return /received (undefined|null)$/.test(issue.message) ? "fill this in" : "check this value";
  return null;
}

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, issueMessage(r.error.issues[0], "Invalid input"));
  return r.data;
}

/** Ids are Postgres integers: a word, 1.5 or a number past 2,147,483,647 is refused here, not sent to the database. */
export const isId = (n: number) => Number.isInteger(n) && n > 0 && n <= 2147483647;

export const idParam = (req: Request, name = "id") => {
  const n = Number(req.params[name]);
  if (!isId(n)) throw new HttpError(400, "Bad id");
  return n;
};

/** An optional id in the query string (?employee=12): 0 when it's missing or isn't a valid id. */
export const queryId = (req: Request, name: string) => {
  const n = Number(req.query[name] ?? 0);
  return isId(n) ? n : 0;
};

/** A month as YYYY-MM, with a real month. */
export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Postgres text can't hold a NUL character: it's dropped from every JSON body (a JSON.parse reviver). */
export const withoutNul = (_key: string, v: unknown) => (typeof v === "string" && v.includes("\u0000") ? v.replaceAll("\u0000", "") : v);

/** The query string, without NUL characters. Express passes null when there is none. */
export const parseQueryString = (str: string | null) => parseQuery((str ?? "").replace(/%00/gi, ""));

/** Logins that change the system's set-up (Settings, AI features): they get the exact fix. */
const SETUP_ROLES = ["senior_manager", "director"];

/** An error's words for the person who hit it: a set-up fix only for those who can make it. */
export function messageFor(err: HttpError, req: Request) {
  const role = (req as Request & { user?: { role?: string } }).user?.role ?? "";
  return err.forStaff && !SETUP_ROLES.includes(role) ? err.forStaff : err.message;
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ ...err.extra, error: messageFor(err, req) });
    return;
  }
  const e = err as { type?: string; status?: number; message?: string; code?: string; name?: string };
  if (e?.type === "entity.too.large" || e?.code === "LIMIT_FILE_SIZE") {
    res.status(413).json({ error: "That file is too large (10 MB max)" });
    return;
  }
  // a body that isn't valid JSON (cut off, or not JSON at all) is the sender's problem, not ours
  if (e?.type === "entity.parse.failed") {
    res.status(400).json({ error: "The request couldn't be read. Please try again." });
    return;
  }
  // an extra file, too many fields and the like: the request is wrong, not the server
  if (e?.name === "MulterError") {
    res.status(400).json({ error: e.code === "LIMIT_UNEXPECTED_FILE" || e.code === "LIMIT_FILE_COUNT" ? "Send one file at a time." : "That upload couldn't be read. Please try again." });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "Something went wrong on our side. Please try again." });
}

/** Tiny in-memory rate limiter (per key, sliding window). */
export function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  const take = (key: string) => {
    const now = Date.now();
    const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    arr.push(now);
    hits.set(key, arr);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    return arr.length <= limit;
  };
  /** A try that worked gives its place back, so only failed tries count (the sign-in rule means many sign-ins a day). */
  take.undo = (key: string) => {
    hits.get(key)?.pop();
  };
  return take;
}
