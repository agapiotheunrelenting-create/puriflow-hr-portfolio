import type { NextFunction, Request, Response } from "express";
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import type pg from "pg";
import { config } from "./config.js";
import { one, q } from "./db.js";
import { randomToken, sha256 } from "./crypto.js";
import { readCookie } from "./auth.js";
import { repoPath } from "./paths.js";
import { addressReady, ownAddress } from "./address.js";

/*
 * Only registered devices (the owner, 4 November 2026: "if someone happens to get the link by accident and they open
 * the app … show a blank screen, sorry, don't have access … if I input a certain code … then it can open the login.
 * Only for new unregistered devices"; one-time codes made by Senior Managers, the code box hidden; Ops, HR and
 * Expansion alike).
 *
 * A registered device carries its own random key in a cookie (only its hash is kept). With the lock on, any other
 * device opening a staff page gets "Sorry, you don't have access." (five taps on the line show the code box) and its
 * staff API calls 403 device_not_registered — the sign-in too. Never locked: what candidates and applicants use (the
 * test at /test and its API, the careers pages and their API), the health check, the Android app's assetlinks, the
 * built app's own files, robots.txt and the code box's route.
 *
 * Before the lock is on, every device that signs in (or opens the app signed in) is registered by itself.
 */
declare global {
  namespace Express {
    interface Request {
      device?: { id: number };
      deviceRemoved?: boolean;
    }
  }
}

export const DEVICE_COOKIE = "phr_d";
const COOKIE_DAYS = 400;
export const UNUSED_DAYS = 180;
export const CODE_HOURS = 24;
const cookieOptions = () => ({ httpOnly: true, secure: config.isProd, sameSite: "lax" as const, path: "/", maxAge: COOKIE_DAYS * 86400_000 });

/* ── The lock ── */
export const lockForcedOff = () => (process.env.DEVICE_GATE ?? "").trim().toLowerCase() === "off";
let lockSeen: { on: boolean; at: number } | null = null;
export async function lockOn(): Promise<boolean> {
  if (lockForcedOff()) return false;
  if (lockSeen && Date.now() - lockSeen.at < 10_000) return lockSeen.on;
  const r = await one<{ on: boolean | null }>("select (value->>'on')::boolean as on from settings where key = 'device_gate'");
  lockSeen = { on: r?.on === true, at: Date.now() };
  return lockSeen.on;
}
export const forgetLock = () => {
  lockSeen = null;
};

/* ── Which device a cookie names ── */
type Seen = { id: number; removed: boolean; at: number };
const known = new Map<string, Seen>();
async function deviceOf(token: string | null): Promise<Seen | null> {
  if (!token || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;
  const h = sha256(token);
  const hit = known.get(h);
  if (hit && Date.now() - hit.at < 30_000) return hit;
  const r = await one<{ id: number; removed: boolean }>("select id, removed_at is not null as removed from devices where token_hash = $1 or alt_token_hash = $1", [h]);
  const seen = r ? { id: r.id, removed: r.removed, at: Date.now() } : null;
  if (seen) known.set(h, seen);
  else known.delete(h);
  if (known.size > 2000) known.clear();
  return seen;
}
export function forgetDevice(id: number) {
  for (const [k, v] of known) if (v.id === id) known.delete(k);
}

export function kindOf(ua: string | undefined): string {
  const s = ua ?? "";
  const os = /iPhone/.test(s) ? "iPhone" : /iPad/.test(s) ? "iPad" : /Android/.test(s) ? "Android" : /Windows/.test(s) ? "Windows" : /Mac OS X/.test(s) ? "Mac" : /CrOS/.test(s) ? "Chromebook" : /Linux/.test(s) ? "Linux" : "";
  const browser = /Edg\//.test(s) ? "Edge" : /Firefox\/|FxiOS/.test(s) ? "Firefox" : /SamsungBrowser/.test(s) ? "Samsung Internet" : /Chrome\/|CriOS/.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : "";
  return [browser, os].filter(Boolean).join(" on ").slice(0, 60);
}

type Db = { query: pg.PoolClient["query"] } | null;
export type Via = "code" | "signed-in" | "rescue";
export async function registerDevice(db: Db, req: Request, res: Response, d: { via: Via; by: number | null; name: string; userId?: number | null }): Promise<number> {
  const token = randomToken();
  const run = (text: string, params: unknown[]) => (db ? db.query(text, params) : q(text, params));
  const r = (await run("insert into devices (token_hash, name, kind, via, registered_by) values ($1, $2, $3, $4, $5) returning id", [
    sha256(token),
    d.name.slice(0, 80),
    kindOf(req.get("user-agent")),
    d.via,
    d.by,
  ])).rows[0] as { id: number };
  if (d.userId) await run("insert into device_users (device_id, user_id) values ($1, $2) on conflict do nothing", [r.id, d.userId]);
  res.cookie(DEVICE_COOKIE, token, cookieOptions());
  req.device = { id: r.id };
  req.deviceRemoved = false;
  known.set(sha256(token), { id: r.id, removed: false, at: Date.now() });
  return r.id;
}

/* ── What is never locked ── */
const OPEN_EXACT = new Set(["/health", "/robots.txt", "/.well-known/assetlinks.json", "/api/device/register", "/test", "/careers", "/api/test", "/api/careers", "/api/config"]);
const OPEN_UNDER = ["/test/", "/careers/", "/api/test/", "/api/careers/", "/assets/", "/pdfjs/", "/api/docs/fonts/"];
/* The built app's own files (scripts, styles, icons, the manifest, the service worker): any path with a file's ending. */
const STATIC_FILE = /^\/(?!api\/)[\w./-]+\.(js|mjs|css|png|svg|ico|webp|jpg|jpeg|gif|woff2?|ttf|webmanifest|json|map|mp3|mp4|wasm|txt)$/;
export const openWithoutDevice = (req: Request) => OPEN_EXACT.has(req.path) || OPEN_UNDER.some((b) => req.path.startsWith(b)) || STATIC_FILE.test(req.path);

/* The no-access page's photo (the owner's, 4 November 2026): wide screens, and phones held upright. */
const PHOTOS = new Map<string, Buffer | null>(
  ["no-access.webp", "no-access-phone.webp"].map((f) => {
    const at = repoPath("server", "assets", f);
    return [`/${f}`, fs.existsSync(at) ? fs.readFileSync(at) : null];
  }),
);

export async function deviceGate(req: Request, res: Response, next: NextFunction) {
  try {
    const photo = PHOTOS.get(req.path);
    if (photo !== undefined && (req.method === "GET" || req.method === "HEAD")) {
      if (!photo) return next();
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      return res.type("image/webp").send(photo);
    }
    const d = await deviceOf(readCookie(req, DEVICE_COOKIE));
    if (d && !d.removed) req.device = { id: d.id };
    else if (d?.removed) req.deviceRemoved = true;
    // HR's own address (address.ts): a device sent on from the old one arrives registered; pages opened on the old
    // address go to the new one, once it is known to reach this service.
    if (isPage(req) && typeof req.query.pf_device === "string") return await arrive(req, res);
    if (isPage(req) && shouldMove(req)) return move(req, res);
    if (req.device || req.method === "OPTIONS" || openWithoutDevice(req) || !(await lockOn())) return next();
    // Signed in on this device before the lock was turned on (a session is only ever made on a device the lock let
    // through, or before it was on): registered now, so nobody already working is stopped.
    const sid = readCookie(req, "phr_sid");
    if (sid && !req.deviceRemoved) {
      const u = await one<{ id: number; name: string }>(
        "select u.id, u.name from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now() and u.active",
        [sha256(sid)],
      );
      if (u && (await ensureDevice(req, res, u.id, u.name, sha256(sid)))) return next();
    }
    refuse(req, res);
  } catch (e) {
    next(e);
  }
}

const isPage = (req: Request) => (req.method === "GET" || req.method === "HEAD") && /text\/html/.test(req.get("accept") ?? "");

/* ── Moving to HR's own address ── */
// What is never sent elsewhere: the API, the checks, the Android app's link file, the app's own files.
const STAYS = ["/api/", "/health", "/robots.txt", "/.well-known/", "/assets/", "/pdfjs/"];
function shouldMove(req: Request): boolean {
  const to = ownAddress();
  if (!to || !addressReady()) return false;
  if (STAYS.some((b) => req.path === b || req.path.startsWith(b))) return false;
  try {
    return new URL(to).hostname !== req.hostname;
  } catch {
    return false;
  }
}
// A registered device carries a one-minute, once-only pass to the new address, so it arrives registered there too.
const carryKey = () => createHash("sha256").update(`phr-device-carry:${config.databaseUrl}`).digest();
const carried = new Map<string, number>();
export function carryPass(deviceId: number, now = Date.now()): string {
  const body = `${deviceId}.${now + 60_000}.${randomBytes(9).toString("base64url")}`;
  return `${Buffer.from(body).toString("base64url")}.${createHmac("sha256", carryKey()).update(body).digest("base64url")}`;
}
function readPass(pass: string): number | null {
  const [b, sig] = pass.split(".");
  if (!b || !sig) return null;
  const body = Buffer.from(b, "base64url").toString("utf8");
  const want = createHmac("sha256", carryKey()).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const [id, exp, nonce] = body.split(".");
  if (!id || !nonce || Number(exp) < Date.now() || carried.has(nonce)) return null;
  carried.set(nonce, Number(exp));
  for (const [k, e] of carried) if (e < Date.now()) carried.delete(k);
  return Number(id) || null;
}
function move(req: Request, res: Response) {
  const target = new URL(req.originalUrl, ownAddress());
  if (req.device) target.searchParams.set("pf_device", carryPass(req.device.id));
  res.setHeader("Cache-Control", "no-store");
  return res.redirect(302, target.toString());
}
async function arrive(req: Request, res: Response) {
  const id = readPass(String(req.query.pf_device));
  if (id && !req.device) {
    const token = randomToken();
    const { rowCount } = await q("update devices set alt_token_hash = $2 where id = $1 and removed_at is null", [id, sha256(token)]);
    if (rowCount) {
      res.cookie(DEVICE_COOKIE, token, cookieOptions());
      known.set(sha256(token), { id, removed: false, at: Date.now() });
    }
  }
  const clean = new URL(req.originalUrl, "http://x");
  clean.searchParams.delete("pf_device");
  res.setHeader("Cache-Control", "no-store");
  return res.redirect(302, `${clean.pathname}${clean.search}`);
}

export function refuse(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  const page = (req.method === "GET" || req.method === "HEAD") && /text\/html/.test(req.get("accept") ?? "");
  if (!page) return res.status(403).json({ error: "Sorry, you don't have access.", code: "device_not_registered" });
  res.setHeader("Content-Security-Policy", NO_ACCESS_POLICY);
  return res.status(403).type("html").send(NO_ACCESS_PAGE);
}

/* ── Registered by itself (the lock off), who uses each device, the session's device ── */
const touched = new Map<string, number>();
const linked = new Set<string>();
const pending = new Map<string, Promise<number | null>>();

export async function ensureDevice(req: Request, res: Response, userId: number, name: string, sessionKey?: string): Promise<number | null> {
  if (req.device) return req.device.id;
  if (req.deviceRemoved) return null;
  if (!sessionKey) return registerDevice(null, req, res, { via: "signed-in", by: userId, name, userId }).catch(() => null);
  let p = pending.get(sessionKey);
  if (!p) {
    p = registerDevice(null, req, res, { via: "signed-in", by: userId, name, userId }).catch(() => null);
    pending.set(sessionKey, p);
    setTimeout(() => pending.delete(sessionKey), 60_000).unref?.();
  }
  const id = await p;
  if (id) req.device = { id };
  return id;
}

/** On every signed-in request: a device not on the list yet registered (once), the session tied to its device, and
    who used the device (every few minutes). */
export async function touchDevice(req: Request, res: Response) {
  const u0 = req.user;
  if (u0?.session_hash && !req.device && !req.deviceRemoved) await ensureDevice(req, res, u0.id, u0.name, u0.session_hash);
  const id = req.device?.id;
  const u = req.user;
  if (!id || !u?.session_hash) return;
  if (!linked.has(u.session_hash)) {
    linked.add(u.session_hash);
    if (linked.size > 5000) linked.clear();
    q("update sessions set device_id = $1 where token_hash = $2 and device_id is null", [id, u.session_hash]).catch(() => linked.delete(u.session_hash!));
  }
  const k = `${id}:${u.id}`;
  if (Date.now() - (touched.get(k) ?? 0) < 5 * 60_000) return;
  touched.set(k, Date.now());
  if (touched.size > 5000) touched.clear();
  const token = readCookie(req, DEVICE_COOKIE);
  if (token) res.cookie(DEVICE_COOKIE, token, cookieOptions());
  q(
    `with d as (update devices set last_seen_at = now() where id = $1 and removed_at is null returning id)
     insert into device_users (device_id, user_id, last_at) select id, $2, now() from d
     on conflict (device_id, user_id) do update set last_at = now()`,
    [id, u.id],
  ).catch(() => touched.delete(k));
}

/* ── One-time codes ── */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function newCode(): string {
  let s = "";
  for (let i = 0; i < 8; i += 1) s += ALPHABET[randomInt(ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
export const codeKey = (typed: string) => String(typed ?? "").toUpperCase().replace(/[\s-]/g, "");
export const codeHash = (typed: string) => createHash("sha256").update(`phr-device:${codeKey(typed)}`).digest("hex");
export const rescueSet = () => (process.env.DEVICE_RESCUE_CODE ?? "").trim().length >= 12;
export function isRescueCode(typed: string): boolean {
  const want = (process.env.DEVICE_RESCUE_CODE ?? "").trim();
  if (want.length < 12) return false;
  return timingSafeEqual(createHash("sha256").update(codeKey(typed)).digest(), createHash("sha256").update(codeKey(want)).digest());
}

export async function pruneDevices(): Promise<number> {
  const { rows } = await q<{ id: number }>(
    "update devices set removed_at = now(), removed_why = 'unused' where removed_at is null and last_seen_at < now() - make_interval(days => $1) returning id",
    [UNUSED_DAYS],
  );
  if (rows.length) {
    await q("delete from sessions where device_id = any($1::int[])", [rows.map((r) => r.id)]);
    rows.forEach((r) => forgetDevice(r.id));
  }
  return rows.length;
}

/* ── The page an unregistered device sees: nothing on it names HR; five taps on the line show the code box ── */
const STYLE = `html,body{height:100%;margin:0}body{display:grid;place-items:center;background:#dfe7ec url(/no-access.webp?v=1) center/cover no-repeat;color:#0d2137;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}@media (max-aspect-ratio:3/4){body{background-image:url(/no-access-phone.webp?v=1)}}main{position:relative;margin:16px;padding:20px 26px;text-align:center;max-width:320px;background:rgba(255,255,255,.74);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);border-radius:14px;box-shadow:0 10px 34px rgba(13,33,55,.16)}p{margin:0;font-weight:600;cursor:default;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}form{display:grid;gap:10px;margin-top:18px}form[hidden]{display:none}input{font:inherit;font-size:18px;letter-spacing:.12em;text-align:center;text-transform:uppercase;padding:10px 12px;border:1px solid #b9c4cd;border-radius:8px;background:#fff;color:#0d2137}button{font:inherit;font-weight:600;padding:10px 12px;border:0;border-radius:8px;background:#0f766e;color:#fff;cursor:pointer}button:disabled{opacity:.6}#e{min-height:1.5em;font-size:14px;color:#b42318}@media (prefers-color-scheme:dark){body{background-color:#111417}body::before{content:"";position:fixed;inset:0;background:rgba(6,12,20,.5)}main{background:rgba(17,22,28,.74);color:#e6e9ec}input{background:#1b2025;color:#e6e9ec;border-color:#3a434c}#e{color:#ff8a80}}`;
const SCRIPT = `(function(){var m=document.getElementById("m"),f=document.getElementById("f"),i=document.getElementById("c"),b=document.getElementById("b"),e=document.getElementById("e"),n=0,t=0;
m.addEventListener("click",function(){var now=Date.now();n=now-t<1500?n+1:1;t=now;if(n>=5&&f.hidden){f.hidden=false;i.focus();}});
f.addEventListener("submit",function(ev){ev.preventDefault();if(!i.value.trim())return;b.disabled=true;e.textContent="";
fetch("/api/device/register",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({code:i.value})})
.then(function(r){return r.json().catch(function(){return{}}).then(function(j){if(r.ok){location.reload();return;}
e.textContent=r.status===429?"Too many tries. Wait 15 minutes.":(j&&j.error)||"That code doesn't work.";i.select();b.disabled=false;});})
.catch(function(){e.textContent="No connection.";b.disabled=false;});});})();`;
const sha = (s: string) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;
export const NO_ACCESS_POLICY = `default-src 'none'; script-src ${sha(SCRIPT)}; style-src ${sha(STYLE)}; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
export const NO_ACCESS_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
  + `<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>No access</title><style>${STYLE}</style></head>`
  + `<body><main><p id="m" data-testid="no-access">Sorry, you don't have access.</p>`
  + `<form id="f" hidden autocomplete="off"><input id="c" aria-label="Code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="40" data-testid="device-code">`
  + `<button id="b" type="submit" data-testid="device-open">Open</button><div id="e" role="alert" data-testid="device-error"></div></form></main>`
  + `<script>${SCRIPT}</script></body></html>`;
