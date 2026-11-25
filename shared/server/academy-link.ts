// The signed server-to-server link between Puriflow HR and Puriflow Academy (Node only).
// Each request carries a timestamp, a one-time nonce and an HMAC-SHA256 over method, path, timestamp, nonce and the
// body's hash, keyed with ACADEMY_LINK_SECRET (typed into Render for both services by the owner). The receiver refuses
// a wrong signature, a timestamp more than 5 minutes off, and a nonce it has already seen.
import crypto from "node:crypto";
import { NUMBER_ALPHABET, NUMBER_LENGTH } from "../academy.js";

export const LINK_TOLERANCE_MS = 5 * 60_000;
export const MIN_SECRET_LENGTH = 32;

const H = { ts: "x-academy-timestamp", nonce: "x-academy-nonce", sig: "x-academy-signature" } as const;

const sha256hex = (s: string | Buffer) => crypto.createHash("sha256").update(s).digest("hex");

export function linkSignature(secret: string, method: string, path: string, ts: string, nonce: string, body: string) {
  return crypto.createHmac("sha256", secret).update(`${method.toUpperCase()}\n${path}\n${ts}\n${nonce}\n${sha256hex(body)}`).digest("hex");
}

/** Headers for a signed request. `path` includes the query string exactly as sent. */
export function signLink(secret: string, method: string, path: string, body = "", now = Date.now()) {
  const ts = String(now);
  const nonce = crypto.randomBytes(16).toString("hex");
  return { [H.ts]: ts, [H.nonce]: nonce, [H.sig]: linkSignature(secret, method, path, ts, nonce, body) };
}

type Headers = Record<string, string | string[] | undefined>;
const one = (h: Headers, k: string) => {
  const v = h[k];
  return (Array.isArray(v) ? v[0] : v) ?? "";
};

/**
 * Why a signed request must be refused, or null when it is genuine. `seen(nonce)` must record the nonce and return
 * true if it was already recorded (so a captured request can't be replayed within the time window).
 */
export async function linkProblem(
  secret: string,
  method: string,
  path: string,
  headers: Headers,
  body: string,
  seen: (nonce: string) => Promise<boolean>,
  now = Date.now(),
): Promise<string | null> {
  if (!secret || secret.length < MIN_SECRET_LENGTH) return "The link isn't set up (ACADEMY_LINK_SECRET)";
  const ts = one(headers, H.ts);
  const nonce = one(headers, H.nonce);
  const sig = one(headers, H.sig);
  if (!ts || !nonce || !sig) return "Unsigned request";
  if (!/^\d{10,16}$/.test(ts) || Math.abs(now - Number(ts)) > LINK_TOLERANCE_MS) return "Request too old or clock out of step";
  if (!/^[a-f0-9]{32}$/.test(nonce)) return "Bad nonce";
  const want = Buffer.from(linkSignature(secret, method, path, ts, nonce, body), "hex");
  const got = Buffer.from(/^[a-f0-9]{64}$/.test(sig) ? sig : "", "hex");
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return "Bad signature";
  if (await seen(nonce)) return "Request already used";
  return null;
}

/** A signed JSON call to the other app. Throws with the other side's message on failure. */
export async function linkFetch<T = unknown>(baseUrl: string, secret: string, method: string, path: string, payload?: unknown, timeoutMs = 10_000): Promise<T> {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const res = await fetch(baseUrl.replace(/\/$/, "") + path, {
    method,
    headers: { ...signLink(secret, method, path, body), ...(body ? { "content-type": "application/json" } : {}) },
    body: body || undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) throw Object.assign(new Error(data?.error || `The Academy answered ${res.status}`), { status: res.status });
  return data as T;
}

/** A new random Academy number, e.g. "PA-7K3M9QX2" (about 40 bits; not derived from anything about the person). */
export function newAcademyNumber() {
  const b = crypto.randomBytes(NUMBER_LENGTH * 2);
  let s = "";
  // rejection sampling keeps every character equally likely
  for (let i = 0; s.length < NUMBER_LENGTH; i++) {
    const v = i < b.length ? b[i]! : crypto.randomBytes(1)[0]!;
    if (v < 256 - (256 % NUMBER_ALPHABET.length)) s += NUMBER_ALPHABET[v % NUMBER_ALPHABET.length];
  }
  return `PA-${s}`;
}

/** A one-time PIN reset code the manager reads out or sends, e.g. "R7KM-3QXA". */
export function newResetCode() {
  return newAcademyNumber().slice(3, 7) + "-" + newAcademyNumber().slice(3, 7);
}

export const normaliseResetCode = (s: string) => {
  const c = String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
};

/** Reset codes are stored only as a hash. */
export const hashResetCode = (code: string) => sha256hex("academy-reset:" + normaliseResetCode(code));

// ---- The owner's review link ---------------------------------------------------------------------------------------
// HR (signed in, allowed to approve lessons) hands the owner a one-time link into the Academy's lesson review. The
// token names the HR user and expires after 10 minutes; the Academy records its nonce so it works once.

export const REVIEW_LINK_TTL_MS = 10 * 60_000;

export type ReviewClaims = { u: string; n: string; e: string; exp: number; nonce: string };

const reviewSig = (secret: string, payload: string) => crypto.createHmac("sha256", secret).update(`review-link\n${payload}`).digest("base64url");

export function signReviewToken(secret: string, who: { u: string; n: string; e: string }, now = Date.now()) {
  const claims: ReviewClaims = { ...who, exp: now + REVIEW_LINK_TTL_MS, nonce: crypto.randomBytes(16).toString("hex") };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${reviewSig(secret, payload)}`;
}

/** The claims of a genuine, unexpired token, or a reason to refuse it. (The caller checks the nonce is unused.) */
export function readReviewToken(secret: string, token: string, now = Date.now()): ReviewClaims | string {
  if (!secret || secret.length < MIN_SECRET_LENGTH) return "The link isn't set up (ACADEMY_LINK_SECRET)";
  const [payload, sig] = String(token ?? "").split(".");
  if (!payload || !sig || payload.length > 2000) return "This review link isn't valid";
  const want = Buffer.from(reviewSig(secret, payload));
  const got = Buffer.from(sig);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return "This review link isn't valid";
  let c: ReviewClaims;
  try {
    c = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return "This review link isn't valid";
  }
  if (typeof c.exp !== "number" || c.exp < now || c.exp > now + REVIEW_LINK_TTL_MS + 60_000) return "This review link has expired. Open the review again from Puriflow HR.";
  if (!/^[a-f0-9]{32}$/.test(c.nonce) || !c.u || !c.n || !c.e) return "This review link isn't valid";
  return c;
}
