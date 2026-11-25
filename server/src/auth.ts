import type { NextFunction, Request, Response } from "express";
import bcrypt from "bcryptjs";
import { config } from "./config.js";
import { one, q } from "./db.js";
import { randomToken, sha256 } from "./crypto.js";
import { HttpError } from "./http.js";

export type Role = "senior_manager" | "director" | "hr_manager" | "finance_manager" | "interviewer";

export type SessionUser = {
  id: number;
  email: string;
  name: string;
  role: Role;
  theme: string;
  must_change_password: boolean;
  /** The owner's own login: the only one that changes how protected details are kept. */
  is_owner?: boolean;
  /** Until when this session may see protected details (null or past = locked). */
  sensitive_until?: Date | string | null;
  /** Hash of this session's cookie token (to keep it when other sessions are ended). */
  session_hash?: string;
  /** Minutes without activity before this person is signed out: their choice, within the company's longest. */
  idle_minutes?: number;
  /** What they chose (null: the company's default). */
  idle_choice?: number | null;
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}

export const ROLE_LABELS: Record<Role, string> = {
  senior_manager: "Senior Manager",
  director: "Director",
  hr_manager: "HR Manager",
  finance_manager: "Finance Manager",
  interviewer: "Interviewer",
};

// What each role can do. "sensitive" = ID numbers, bank details, ID/certificate documents: a
// role that has it must also unlock its session with the password (see can() and mayUnlock()).
// "recruit" = see candidates and vacancies; "recruit.manage" = change them (vacancies, adverts, stages).
// "academy" = the Puriflow Academy section: the link, inviting staff, Academy numbers, PIN resets and progress.
// "academy.approve" = approve and publish Academy lessons (the owner, 11 Oct 2026: "I approve lessons").
export type Cap =
  | "users.manage"
  | "settings"
  | "audit.view"
  | "recruit"
  | "recruit.manage"
  | "assess"
  | "assess.bank"
  | "interview"
  | "team"
  | "team.edit"
  | "sensitive"
  | "pay"
  | "academy"
  | "academy.approve";

const CAPS: Record<Role, Cap[]> = {
  senior_manager: ["users.manage", "settings", "audit.view", "recruit", "recruit.manage", "assess", "assess.bank", "interview", "team", "team.edit", "sensitive", "pay", "academy", "academy.approve"],
  director: ["settings", "audit.view", "recruit", "recruit.manage", "assess", "assess.bank", "interview", "team", "team.edit", "sensitive", "pay", "academy"],
  hr_manager: ["audit.view", "recruit", "recruit.manage", "assess", "assess.bank", "interview", "team", "team.edit", "sensitive", "pay", "academy"],
  finance_manager: ["team", "pay"],
  interviewer: ["recruit", "interview"],
};

export const capsFor = (role: Role) => CAPS[role] ?? [];

/** The role allows protected details (Senior Manager, Director, HR Manager), whether or not the session is unlocked now. */
export const mayUnlock = (user: SessionUser | undefined) => !!user && capsFor(user.role).includes("sensitive");

/** The session has been unlocked with the password and the unlock hasn't run out. */
export const isUnlocked = (user: SessionUser | undefined, now = Date.now()) =>
  !!user?.sensitive_until && new Date(user.sensitive_until).getTime() > now;

/** "sensitive" needs both the role and an unlocked session; every other cap comes with the role. */
export const can = (user: SessionUser | undefined, cap: Cap) =>
  !!user && capsFor(user.role).includes(cap) && (cap !== "sensitive" || isUnlocked(user));

/** Caps as the web app should see them now: without "sensitive" while the session is locked. */
export const effectiveCaps = (user: SessionUser) => capsFor(user.role).filter((c) => can(user, c));

export const LOCKED_MESSAGE = "Protected details are locked. Enter your password to unlock them.";

/** Refused only because the session is locked: the web app opens the unlock dialog for this. */
export const lockedError = () => new HttpError(403, LOCKED_MESSAGE, { locked: true });

/**
 * The refusal for protected details: "unlock first" for roles that may unlock, otherwise the
 * role's own refusal (e.g. "Only Directors and HR Managers can…").
 */
export const protectedRefusal = (user: SessionUser | undefined, roleMessage: string) => (mayUnlock(user) ? lockedError() : new HttpError(403, roleMessage));

/** What to say in place of protected details someone can't see right now (e.g. in Elara's answers). */
export const protectedUnavailable = (user: SessionUser | undefined, roleMessage = "Not available to your role (needs HR, a Director or the Senior Manager).") =>
  mayUnlock(user) ? "Locked right now: unlock protected details with your password (the shield at the bottom of the menu), then ask again." : roleMessage;

const COOKIE = "phr_sid";

export function readCookie(req: Request, name: string) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

/** How long someone may choose to stay signed in without activity (the owner, 25 Oct 2026). */
export const IDLE_CHOICES = [15, 30, 60, 120] as const;
/** The longest a Director allows for everyone (every choice until one is set). */
const MAX_IDLE_SQL = `coalesce((select (value->>'maxMinutes')::int from settings where key = 'signout'), ${IDLE_CHOICES[IDLE_CHOICES.length - 1]})`;
/** A person's sign-out time: their choice or the company's default, never past the longest allowed. */
const IDLE_SQL = (defaultParam: string) => `least(coalesce(u.idle_minutes, ${defaultParam}), ${MAX_IDLE_SQL})`;

export async function signOutMax() {
  const r = await one<{ m: number }>(`select ${MAX_IDLE_SQL} as m`);
  return Number(r?.m ?? IDLE_CHOICES[IDLE_CHOICES.length - 1]);
}

/**
 * Minutes past a person's sign-out time that the server still accepts their session. The page signs out after their
 * time without a click or a key and, while someone is active, tells the server every few minutes; this covers that gap.
 */
export const IDLE_MARGIN_MINUTES = 5;

export async function sessionMiddleware(req: Request, _res: Response, next: NextFunction) {
  const token = readCookie(req, COOKIE);
  if (token) {
    const row = await one<SessionUser & { stale: boolean }>(
      `select u.id, u.email, u.name, u.role, u.theme, u.must_change_password, u.is_owner, s.sensitive_until, s.token_hash as session_hash,
              ${IDLE_SQL("$2")} as idle_minutes, u.idle_minutes as idle_choice,
              s.last_seen_at < now() - interval '1 minute' as stale
         from sessions s join users u on u.id = s.user_id
        where s.token_hash = $1 and s.expires_at > now() and u.active
          and s.last_seen_at > now() - make_interval(mins => ${IDLE_SQL("$2")} + $3)`,
      [sha256(token), config.idleMinutes, IDLE_MARGIN_MINUTES],
    );
    if (row) {
      const { stale, ...user } = row;
      req.user = user;
      // in use: at most one write a minute
      if (stale) q("update sessions set last_seen_at = now() where token_hash = $1", [user.session_hash]).catch(() => {});
    }
  }
  next();
}

export async function startSession(req: Request, res: Response, userId: number) {
  const token = randomToken();
  const expires = new Date(Date.now() + config.sessionHours * 3600_000);
  // the registered device it began on (devices.ts), so removing the device ends it
  await q("insert into sessions (token_hash, user_id, expires_at, ip, user_agent, device_id) values ($1,$2,$3,$4,$5,$6)", [
    sha256(token),
    userId,
    expires,
    req.ip,
    String(req.headers["user-agent"] ?? "").slice(0, 300),
    req.device?.id ?? null,
  ]);
  await q("delete from sessions where expires_at < now() or last_seen_at < now() - interval '1 day'");
  // No expiry on the cookie: it ends when the browser closes (the Puriflow Ops rule); the server holds the 12 hours.
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.isProd,
    path: "/",
  });
}

/** Unlock protected details on this session for a number of minutes; returns until when. */
export async function unlockSession(user: SessionUser, minutes: number) {
  const r = await one<{ until: Date }>(
    "update sessions set sensitive_until = now() + make_interval(mins => $2) where token_hash = $1 returning sensitive_until as until",
    [user.session_hash, minutes],
  );
  return r?.until ?? null;
}

/** Lock protected details on this session again. */
export async function lockSession(user: SessionUser) {
  await q("update sessions set sensitive_until = null where token_hash = $1", [user.session_hash]);
}

export async function endSession(req: Request, res: Response) {
  const token = readCookie(req, COOKIE);
  if (token) await q("delete from sessions where token_hash = $1", [sha256(token)]);
  res.clearCookie(COOKIE, { path: "/" });
}

const MUST_CHANGE = "Choose your own password first: the temporary one only lets you change it.";

/** Signed in, even with a temporary password (only for changing it, /me and logging out). */
export function requireSignedIn(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, "Please log in"));
  next();
}

export function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, "Please log in"));
  if (req.user.must_change_password) return next(new HttpError(403, MUST_CHANGE, { mustChangePassword: true }));
  next();
}

export function requireCap(...caps: Cap[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new HttpError(401, "Please log in"));
    if (req.user.must_change_password) return next(new HttpError(403, MUST_CHANGE, { mustChangePassword: true }));
    if (!caps.some((c) => can(req.user, c))) return next(new HttpError(403, "You don't have access to this"));
    next();
  };
}

export async function hashPassword(pw: string) {
  return bcrypt.hash(pw, 11);
}

export async function checkPassword(pw: string, hash: string) {
  return bcrypt.compare(pw, hash);
}

export function passwordProblem(pw: string): string | null {
  if (pw.length < 10) return "Use at least 10 characters";
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) return "Use letters and at least one number";
  return null;
}

/** First start: create the Senior Manager login from ADMIN_EMAIL / ADMIN_PASSWORD. */
export async function bootstrapAdmin() {
  const { rows } = await q("select count(*)::int as n from users");
  if (rows[0].n > 0) return;
  if (!config.adminEmail || !config.adminPassword) {
    console.warn("No users yet. Set ADMIN_EMAIL and ADMIN_PASSWORD to create the first Senior Manager login.");
    return;
  }
  await q(
    "insert into users (email, name, role, password_hash, must_change_password, is_owner) values ($1,$2,'senior_manager',$3,true,true)",
    [config.adminEmail, config.adminName, await hashPassword(config.adminPassword)],
  );
  console.log(`Created Senior Manager login for ${config.adminEmail}`);
}

/** Only the owner's own login gets through. */
export function requireOwner(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, "Please sign in."));
  if (!req.user.is_owner) return next(new HttpError(403, "Only the owner can change this."));
  next();
}
