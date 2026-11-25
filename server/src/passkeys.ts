// Passkeys instead of the authorisation code (the owner, 7 Nov 2026: "add passkey so I don't have to always type the
// authorization code which is annoying").
//
// The authorisation code (resetCode.ts) guards password resets and Senior Manager and Director changes, so a screen
// left signed in isn't enough on its own. A passkey does the same job more strongly: the browser asks the person's
// fingerprint, face or device PIN (user verification is required), on the device the passkey was made on. Adding a
// passkey needs the code once, so nobody at a screen left open can add their own and get round it; the code still works
// whenever a passkey isn't to hand. A passkey that passes gives a proof good for one guarded action within two minutes.
import crypto from "node:crypto";
import type { Request } from "express";
import { audit } from "./audit.js";
import { HttpError } from "./http.js";
import { checkResetCode } from "./resetCode.js";

/** The site a passkey belongs to (browsers bind it to the address it was made on) and the page's origin. */
export function passkeySite(req: Request): { rpID: string; origin: string } {
  const host = String(req.get("host") ?? "").toLowerCase();
  return { rpID: req.hostname.toLowerCase(), origin: `${req.protocol}://${host}` };
}

/* ── The challenge each ceremony signs: one at a time per login, for five minutes ── */
type Kind = "register" | "authorise";
const CHALLENGE_MS = 5 * 60_000;
const challenges = new Map<number, { challenge: string; kind: Kind; until: number }>();
export function keepChallenge(userId: number, kind: Kind, challenge: string) {
  challenges.set(userId, { challenge, kind, until: Date.now() + CHALLENGE_MS });
}
/** The challenge last given to this login for this ceremony, used up as it is read. */
export function takeChallenge(userId: number, kind: Kind): string {
  const c = challenges.get(userId);
  challenges.delete(userId);
  if (!c || c.kind !== kind || c.until < Date.now()) throw new HttpError(400, "That took too long. Try again.");
  return c.challenge;
}

/* ── The proof a passkey gives: one guarded action, by the same login, within two minutes ── */
const PROOF_MS = 2 * 60_000;
const proofs = new Map<string, { userId: number; until: number }>();
export function giveProof(userId: number): string {
  const now = Date.now();
  for (const [k, v] of proofs) if (v.until < now) proofs.delete(k);
  const token = crypto.randomBytes(32).toString("base64url");
  proofs.set(token, { userId, until: now + PROOF_MS });
  return token;
}
function takeProof(userId: number, token: string): boolean {
  const p = proofs.get(token);
  proofs.delete(token);
  return !!p && p.userId === userId && p.until >= Date.now();
}

/**
 * What a guarded action needs: a passkey's proof, or the authorisation code. Returns which was used. The fifth wrong
 * code in a row is recorded (somebody guessing, perhaps at a screen left signed in).
 */
export async function authoriseAction(req: Request, code: unknown, proof: unknown): Promise<"passkey" | "code"> {
  const userId = req.user!.id;
  if (typeof proof === "string" && proof) {
    if (takeProof(userId, proof)) return "passkey";
    throw new HttpError(403, "The passkey check has run out. Try again.", { needsCode: true });
  }
  try {
    checkResetCode(userId, code);
  } catch (e) {
    if ((e as HttpError).extra?.justLocked) await audit(req, "user.reset_code_locked", "user", userId, { note: "Five wrong authorisation codes in a row; locked for 15 minutes" });
    throw e;
  }
  return "code";
}

/** Tests only. */
export const _forgetPasskeyState = () => {
  challenges.clear();
  proofs.clear();
};
