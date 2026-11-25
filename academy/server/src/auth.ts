import crypto from "node:crypto";
import { promisify } from "node:util";
import type { NextFunction, Request, Response } from "express";
import { config } from "./config.js";
import { one, q } from "./db.js";
import { HttpError } from "../../../server/src/http.js";

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
const N = 16384;
const R = 8;
const P = 1;

/** PINs are stored only as a slow salted hash: "scrypt$N$r$p$salt$hash". */
export async function hashPin(pin: string) {
  const salt = crypto.randomBytes(16);
  const h = await scrypt(pin, salt, 32, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${h.toString("base64")}`;
}

export async function checkPin(pin: string, stored: string | null | undefined) {
  if (!stored) {
    // same work as a real check, so an unknown username takes as long as a wrong PIN
    await hashPin(pin);
    return false;
  }
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = await scrypt(pin, Buffer.from(salt, "base64"), want.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(got, want);
}

export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

/**
 * Minutes a session may go unused before the server refuses it (the Puriflow Ops rule). The page signs out after
 * `idleMinutes` without activity and, while someone is active, tells the server every few minutes; the margin covers that.
 */
export const serverIdleMinutes = () => config.idleMinutes + 5;

export type Learner = {
  id: number;
  academy_number: string;
  display_name: string;
  track: string;
  branch: string | null;
  username: string;
  avatar: string | null;
  theme: string | null;
  onboarding: "done" | "skipped" | null;
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      learner?: Learner;
    }
  }
}

const COOKIE = "pa_sid";

function readCookie(req: Request, name: string) {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

export async function sessionMiddleware(req: Request, _res: Response, next: NextFunction) {
  const token = readCookie(req, COOKIE);
  if (token) {
    const row = await one<Learner & { stale: boolean }>(
      `select l.id, l.academy_number, l.display_name, l.track, l.branch, l.username, l.avatar, l.theme, l.onboarding,
              s.last_seen_at < now() - interval '1 minute' as stale
         from sessions s join learners l on l.id = s.learner_id
        where s.token_hash = $1 and s.expires_at > now() and s.last_seen_at > now() - make_interval(mins => $2)
          and l.status = 'active' and l.username is not null`,
      [sha256(token), serverIdleMinutes()],
    );
    if (row) {
      const { stale, ...learner } = row;
      req.learner = learner;
      // the session is in use (at most one write a minute)
      if (stale) q("update sessions set last_seen_at = now() where token_hash = $1", [sha256(token)]).catch(() => {});
      // "last active" for the manager's view; at most one write a minute per learner
      q("update learners set last_active_at = now() where id = $1 and (last_active_at is null or last_active_at < now() - interval '1 minute')", [row.id]).catch(() => {});
    }
  }
  next();
}

export async function startSession(req: Request, res: Response, learnerId: number) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + config.sessionHours * 3600_000);
  await q("insert into sessions (token_hash, learner_id, expires_at, user_agent) values ($1,$2,$3,$4)", [
    sha256(token),
    learnerId,
    expires,
    String(req.headers["user-agent"] ?? "").slice(0, 300),
  ]);
  await q("delete from sessions where expires_at < now() or last_seen_at < now() - interval '1 day'");
  // No expiry on the cookie: it ends when the browser closes (the Puriflow Ops rule); the server holds the 12 hours.
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: config.isProd, path: "/" });
}

export async function endSession(req: Request, res: Response) {
  const token = readCookie(req, COOKIE);
  if (token) await q("delete from sessions where token_hash = $1", [sha256(token)]);
  res.clearCookie(COOKIE, { path: "/" });
}

export const endAllSessions = (learnerId: number) => q("delete from sessions where learner_id = $1", [learnerId]);

export function requireLearner(req: Request, _res: Response, next: NextFunction) {
  if (!req.learner) return next(new HttpError(401, "Please sign in"));
  next();
}
