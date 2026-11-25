// Sign-up with the Academy number from HR, sign-in with username + PIN, and PIN reset with a code from HR.
import { Router, type Request } from "express";
import { z } from "zod";
import { normaliseAcademyNumber, pinProblem, trackById, usernameProblem } from "../../../../shared/academy.js";
import { hashResetCode, normaliseResetCode } from "../../../../shared/server/academy-link.js";
import { HttpError, parse, rateLimiter } from "../../../../server/src/http.js";
import { checkPin, endAllSessions, endSession, hashPin, requireLearner, startSession } from "../auth.js";
import { audit } from "../audit.js";
import { config } from "../config.js";
import { one, q, tx } from "../db.js";

export const authRouter = Router();

// per network address, on top of the per-account lock-out
const numberLimit = rateLimiter(20, 15 * 60_000);
const loginLimit = rateLimiter(30, 15 * 60_000);
const ipKey = (req: Request) => String(req.ip ?? "?");

const NOT_FOUND = "That Academy number isn't right. Check it with your manager.";
const USED = "This Academy number has already been used to sign up. Sign in with your username and PIN, or ask your manager to reset your PIN.";
const EXPIRED = "This Academy number has expired. Ask your manager for a new one.";
const WRONG = "That username or PIN isn't right.";

type Claimable = { id: number; display_name: string; track: string; status: string; username: string | null; expired: boolean };

async function claimable(raw: string) {
  const n = normaliseAcademyNumber(raw);
  if (!n) throw new HttpError(404, NOT_FOUND);
  const l = await one<Claimable>(
    "select id, display_name, track, status, username, (claim_expires_at is not null and claim_expires_at < now()) as expired from learners where academy_number = $1",
    [n],
  );
  if (!l || l.status !== "active") throw new HttpError(404, NOT_FOUND);
  if (l.username) throw new HttpError(409, USED);
  if (l.expired) throw new HttpError(410, EXPIRED);
  return { number: n, learner: l };
}

const firstName = (display: string) => display.trim().split(/\s+/)[0] ?? "";

/** Step 1 of sign-up: the number is checked and the person sees their first name and track before choosing a username. */
authRouter.post("/check-number", async (req, res) => {
  if (!numberLimit(ipKey(req))) throw new HttpError(429, "Too many tries. Wait 15 minutes, then try again.");
  const { academyNumber } = parse(z.object({ academyNumber: z.string().max(40) }), req.body);
  const { number, learner } = await claimable(academyNumber);
  // a number that was found isn't a failed try: only wrong ones use up the limit (a whole branch shares one connection)
  numberLimit.undo(ipKey(req));
  res.json({ academyNumber: number, firstName: firstName(learner.display_name), track: trackById(learner.track)?.title ?? learner.track });
});

authRouter.post("/signup", async (req, res) => {
  if (!numberLimit(ipKey(req))) throw new HttpError(429, "Too many tries. Wait 15 minutes, then try again.");
  const b = parse(z.object({ academyNumber: z.string().max(40), username: z.string().max(40), pin: z.string().max(64) }), req.body);
  const username = b.username.trim();
  const uProblem = usernameProblem(username);
  if (uProblem) throw new HttpError(400, `Username: ${uProblem}`);
  const pProblem = pinProblem(b.pin, username);
  if (pProblem) throw new HttpError(400, `PIN: ${pProblem}`);
  const { number } = await claimable(b.academyNumber);
  const pinHash = await hashPin(b.pin);
  const id = await tx(async (c) => {
    // the row is locked so two phones can't claim the same number at once
    const r = await c.query<Claimable>(
      "select id, display_name, track, status, username, (claim_expires_at is not null and claim_expires_at < now()) as expired from learners where academy_number = $1 for update",
      [number],
    );
    const l = r.rows[0];
    if (!l || l.status !== "active") throw new HttpError(404, NOT_FOUND);
    if (l.username) throw new HttpError(409, USED);
    if (l.expired) throw new HttpError(410, EXPIRED);
    const taken = await c.query("select 1 from learners where username_lc = $1", [username.toLowerCase()]);
    if (taken.rowCount) throw new HttpError(409, "That username is taken. Try another, for example with your branch or a number.");
    await c.query(
      "update learners set username = $2, username_lc = lower($2), pin_hash = $3, claimed_at = now(), claim_expires_at = null, updated_at = now() where id = $1",
      [l.id, username, pinHash],
    );
    return l.id;
  });
  numberLimit.undo(ipKey(req));
  await startSession(req, res, id);
  await audit(req, "learner", username, "signed_up", number);
  res.json({ ok: true });
});

authRouter.post("/login", async (req, res) => {
  if (!loginLimit(ipKey(req))) throw new HttpError(429, "Too many tries from this device. Wait 15 minutes, then try again.");
  const b = parse(z.object({ username: z.string().max(40), pin: z.string().max(64) }), req.body);
  const l = await one<{ id: number; academy_number: string; username: string; pin_hash: string; status: string; locked_mins: number | null }>(
    `select id, academy_number, username, pin_hash, status,
            case when locked_until > now() then ceil(extract(epoch from locked_until - now()) / 60) end as locked_mins
       from learners where username_lc = $1`,
    [b.username.trim().toLowerCase()],
  );
  if (l?.locked_mins) throw new HttpError(423, `Too many wrong tries. Try again in ${l.locked_mins} minute${l.locked_mins === 1 ? "" : "s"}, or ask your manager to reset your PIN.`);
  const ok = await checkPin(b.pin, l?.status === "active" ? l.pin_hash : null);
  if (!l || !ok || l.status !== "active") {
    if (l && l.status === "active") {
      const r = await one<{ locked: boolean }>(
        `update learners set failed_attempts = case when failed_attempts + 1 >= $2 then 0 else failed_attempts + 1 end,
                locked_until = case when failed_attempts + 1 >= $2 then now() + make_interval(mins => $3) else locked_until end
          where id = $1 returning locked_until > now() as locked`,
        [l.id, config.lockAfter, config.lockMinutes],
      );
      if (r?.locked) {
        await audit(req, "system", null, "locked_out", l.academy_number);
        throw new HttpError(423, `Too many wrong tries. Try again in ${config.lockMinutes} minutes, or ask your manager to reset your PIN.`);
      }
    }
    throw new HttpError(401, WRONG);
  }
  await q("update learners set failed_attempts = 0, locked_until = null where id = $1", [l.id]);
  loginLimit.undo(ipKey(req));
  await startSession(req, res, l.id);
  res.json({ ok: true });
});

/** Choose a new PIN with the one-time code a manager issued in HR. */
authRouter.post("/reset", async (req, res) => {
  if (!numberLimit(ipKey(req))) throw new HttpError(429, "Too many tries. Wait 15 minutes, then try again.");
  const b = parse(z.object({ username: z.string().max(40), code: z.string().max(20), pin: z.string().max(64) }), req.body);
  const l = await one<{ id: number; academy_number: string; username: string; reset_hash: string | null; ok: boolean }>(
    `select id, academy_number, username, reset_hash, (reset_expires_at > now()) as ok
       from learners where username_lc = $1 and status = 'active'`,
    [b.username.trim().toLowerCase()],
  );
  const code = normaliseResetCode(b.code);
  if (!l || !l.reset_hash || !l.ok || hashResetCode(code) !== l.reset_hash)
    throw new HttpError(400, "That reset code isn't right or has expired. Ask your manager for a new one.");
  const pProblem = pinProblem(b.pin, l.username);
  if (pProblem) throw new HttpError(400, `PIN: ${pProblem}`);
  await q(
    "update learners set pin_hash = $2, reset_hash = null, reset_expires_at = null, failed_attempts = 0, locked_until = null, updated_at = now() where id = $1",
    [l.id, await hashPin(b.pin)],
  );
  await endAllSessions(l.id);
  numberLimit.undo(ipKey(req));
  await startSession(req, res, l.id);
  await audit(req, "learner", l.username, "pin_reset_used", l.academy_number);
  res.json({ ok: true });
});

authRouter.post("/logout", async (req, res) => {
  await endSession(req, res);
  res.json({ ok: true });
});

authRouter.post("/change-pin", requireLearner, async (req, res) => {
  const b = parse(z.object({ current: z.string().max(64), pin: z.string().max(64) }), req.body);
  const l = await one<{ pin_hash: string }>("select pin_hash from learners where id = $1", [req.learner!.id]);
  if (!(await checkPin(b.current, l?.pin_hash))) throw new HttpError(400, "Your current PIN isn't right.");
  const pProblem = pinProblem(b.pin, req.learner!.username);
  if (pProblem) throw new HttpError(400, `New PIN: ${pProblem}`);
  if (b.pin === b.current) throw new HttpError(400, "Choose a PIN different from your current one.");
  await q("update learners set pin_hash = $2, updated_at = now() where id = $1", [req.learner!.id, await hashPin(b.pin)]);
  await audit(req, "learner", req.learner!.username, "pin_changed", req.learner!.academy_number);
  res.json({ ok: true });
});
