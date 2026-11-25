// The authorisation code, as in Puriflow Ops (api/src/auth/resetCode.ts; the owner, 14 Oct 2026). A password reset
// hands out a working password, so a Senior Manager's screen left open isn't enough on its own: the person at it must
// also know this code. It also guards adding, promoting, demoting and switching off a Senior Manager or Director login.
//
// On a live system the code comes only from Render (PASSWORD_RESET_CODE). A default in the code would be known to
// everyone who can read the repository, so with none set a live system refuses and says which setting is missing.
// Outside Render (local copies and tests) it is 13100, as in Ops. Capitals, spaces and dashes are ignored.
import crypto from "node:crypto";
import { HttpError } from "./http.js";

export const normaliseCode = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export function resetCodeFrom(env: Record<string, string | undefined>): string {
  const live = env.NODE_ENV === "production" || env.RENDER === "true";
  return normaliseCode(env.PASSWORD_RESET_CODE) || (live ? "" : "13100");
}

const CODE = resetCodeFrom(process.env);
export const resetCodeMissing = () => !CODE;

// Five wrong in a row lock it for that login for fifteen minutes: the code is short enough to type, so it mustn't be
// short enough to guess. Kept in memory: HR runs one server, and a restart (a release) clearing it is harmless.
const WRONG_LIMIT = 5;
const LOCK_MS = 15 * 60_000;
const wrong = new Map<number, { n: number; until: number }>();

/**
 * Throws unless `supplied` is the code. The wrong attempt that locks it carries `locked: true`, so the caller can
 * record it: five wrong codes in a row is somebody guessing, perhaps at a screen left signed in.
 */
export function checkResetCode(userId: number, supplied: unknown, code = CODE): void {
  if (!code) throw new HttpError(503, "Password resets are off until PASSWORD_RESET_CODE (the authorisation code) is added to HR in Render.");
  const now = Date.now();
  const rec = wrong.get(userId);
  if (rec && rec.until > now) {
    const mins = Math.ceil((rec.until - now) / 60_000);
    throw new HttpError(429, `Too many wrong authorisation codes. Try again in ${mins} minute${mins === 1 ? "" : "s"}.`, { codeLocked: true });
  }
  const given = normaliseCode(supplied);
  if (!given) throw new HttpError(400, "Enter the authorisation code.", { needsCode: true });
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(code).digest();
  if (crypto.timingSafeEqual(a, b)) {
    wrong.delete(userId);
    return;
  }
  const n = (rec && rec.until <= now && rec.n >= WRONG_LIMIT ? 0 : (rec?.n ?? 0)) + 1;
  const locked = n >= WRONG_LIMIT;
  wrong.set(userId, { n, until: locked ? now + LOCK_MS : 0 });
  throw new HttpError(
    403,
    locked ? "That authorisation code isn't right. That was the fifth wrong one: locked for 15 minutes." : "That authorisation code isn't right.",
    { needsCode: true, ...(locked ? { codeLocked: true, justLocked: true } : {}) },
  );
}

/** Tests only: forget the wrong attempts. */
export const _resetWrongCodes = () => wrong.clear();
