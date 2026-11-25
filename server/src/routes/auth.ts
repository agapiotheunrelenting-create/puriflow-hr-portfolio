import { Router, type Request } from "express";
import { ensureDevice } from "../devices.js";
import { z } from "zod";
import { one, q } from "../db.js";
import { KEEP_ON_FILE_MONTHS } from "../../../shared/popia.js";
import { HttpError, idParam, parse, rateLimiter } from "../http.js";
import {
  can,
  capsFor,
  checkPassword,
  effectiveCaps,
  endSession,
  hashPassword,
  IDLE_CHOICES,
  isUnlocked,
  lockSession,
  mayUnlock,
  passwordProblem,
  requireCap,
  requireOwner,
  requireSignedIn,
  requireUser,
  ROLE_LABELS,
  signOutMax,
  startSession,
  unlockSession,
  type Role,
} from "../auth.js";
import { audit } from "../audit.js";
import { config } from "../config.js";
import { randomToken } from "../crypto.js";
import { seal, unseal } from "../crypto.js";
import { createSignatory, updateSignatory } from "../docs/signatories.js";
import { authoriseAction } from "../passkeys.js";
import { syncAcademyLogin } from "../academy/routes.js";

export const authRouter = Router();
const loginLimiter = rateLimiter(10, 15 * 60 * 1000);

// ---------------------------------------------------------------- failed sign-ins
// One connection that keeps getting passwords wrong is slowed down on its own (any email), so
// it can't lock other people out. The whole account only locks when failures come from several
// places at once, and failures older than the window (or before a lock ran out) stop counting.
// One login gets 10 tries per connection (loginLimiter); the connection limit is higher so one
// person's typos don't stop the rest of an office on the same internet line from signing in.

export const FAIL_WINDOW_MS = 15 * 60 * 1000;
export const IP_FAIL_LIMIT = 30;
export const ACCOUNT_LOCK_AT = 20;

const ipFailures = new Map<string, number[]>();
const recentIpFailures = (ip: string, now = Date.now()) => (ipFailures.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
function noteIpFailure(ip: string) {
  ipFailures.set(ip, [...recentIpFailures(ip), Date.now()]);
  if (ipFailures.size > 5000) for (const [k] of ipFailures) if (!recentIpFailures(k).length) ipFailures.delete(k);
}

/** The account's failure count after one more failure, and whether that locks it. */
export function nextFailure(
  u: { failed_logins: number; last_failed_login_at: Date | string | null; locked_until: Date | string | null },
  now = new Date(),
) {
  const t = now.getTime();
  const lockRanOut = !!u.locked_until && new Date(u.locked_until).getTime() <= t;
  const recent = !!u.last_failed_login_at && t - new Date(u.last_failed_login_at).getTime() < FAIL_WINDOW_MS;
  const fails = (recent && !lockRanOut ? u.failed_logins : 0) + 1;
  return { fails, lockedUntil: fails >= ACCOUNT_LOCK_AT ? new Date(t + FAIL_WINDOW_MS) : null };
}

authRouter.post("/login", async (req, res) => {
  const { email, password } = parse(z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) }), req.body);
  const ip = req.ip ?? "?";
  if (recentIpFailures(ip).length >= IP_FAIL_LIMIT) throw new HttpError(429, "Too many wrong passwords from this connection. Please wait 15 minutes.");
  if (!loginLimiter(`${ip}|${email}`)) throw new HttpError(429, "Too many attempts. Please wait 15 minutes.");
  const u = await one<{ id: number; name: string; password_hash: string; active: boolean; locked_until: Date | null; failed_logins: number; last_failed_login_at: Date | null }>(
    "select id, name, password_hash, active, locked_until, failed_logins, last_failed_login_at from users where email = $1",
    [email],
  );
  if (u?.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(429, "This login is locked for a few minutes after repeated failures.");
  if (!u || !u.active || !(await checkPassword(password, u.password_hash))) {
    noteIpFailure(ip);
    if (u) {
      const f = nextFailure(u);
      await q("update users set failed_logins = $2, last_failed_login_at = now(), locked_until = $3 where id = $1", [u.id, f.fails, f.lockedUntil]);
      await audit(req, "login.failed", "user", u.id, f.lockedUntil ? { locked: true } : undefined);
    }
    throw new HttpError(401, "Email or password is incorrect.");
  }
  await q("update users set failed_logins = 0, last_failed_login_at = null, locked_until = null, last_login_at = now() where id = $1", [u.id]);
  // a sign-in that worked isn't a "try": every refresh signs in again, so only failures may use up the limit
  loginLimiter.undo(`${ip}|${email}`);
  // the device it is signed in on, registered by itself if it is not yet (devices.ts)
  await ensureDevice(req, res, u.id, u.name);
  await startSession(req, res, u.id);
  await q("insert into audit_log (user_id, action, entity, entity_id, ip) values ($1,'login','user',$2,$3)", [u.id, String(u.id), req.ip]);
  res.json({ ok: true });
});

authRouter.post("/logout", async (req, res) => {
  // the session row (and with it any unlock of protected details) is deleted
  await endSession(req, res);
  res.json({ ok: true });
});

// Lets the sign-in page explain first-time setup when no logins exist yet. Once someone can
// sign in, it says nothing more (no email hint, nothing about the environment).
authRouter.get("/setup-status", async (_req, res) => {
  const r = await one<{ n: number }>("select count(*)::int as n from users");
  if ((r?.n ?? 0) > 0) return void res.json({ hasUsers: true });
  const email = process.env.ADMIN_EMAIL ?? "";
  res.json({
    hasUsers: false,
    adminEmailHint: email ? email.replace(/^(.{2}).*(@.*)$/, "$1•••$2") : null,
    adminPasswordSet: !!process.env.ADMIN_PASSWORD,
  });
});

authRouter.get("/me", async (req, res) => {
  const u = req.user;
  if (!u) {
    res.json({ user: null });
    return;
  }
  // a device signed in before the lock was on is registered when the app opens (once, however many tabs ask)
  if (!req.device && u.session_hash) {
    const id = await ensureDevice(req, res, u.id, u.name, u.session_hash);
    if (id) await q("update sessions set device_id = $1 where token_hash = $2 and device_id is null", [id, u.session_hash]);
  }
  res.json({
    user: {
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      theme: u.theme,
      must_change_password: u.must_change_password,
      roleLabel: ROLE_LABELS[u.role],
      owner: !!u.is_owner,
      // the page signs out after this long without a click or a key (the Puriflow Ops rule): their own choice,
      // within the longest a Director allows
      idleMinutes: u.idle_minutes ?? config.idleMinutes,
      signOut: { minutes: u.idle_minutes ?? config.idleMinutes, mine: u.idle_choice ?? null, choices: IDLE_CHOICES, max: await signOutMax() },
      // without "sensitive" while protected details are locked, so the screens mask them
      caps: effectiveCaps(u),
      protected: {
        mayUnlock: mayUnlock(u),
        unlockedUntil: isUnlocked(u) ? new Date(u.sensitive_until!).toISOString() : null,
        minutes: mayUnlock(u) ? await unlockMinutes() : null,
      },
    },
  });
});

authRouter.post("/password", requireSignedIn, async (req, res) => {
  const { current, next } = parse(z.object({ current: z.string().max(200), next: z.string().max(200) }), req.body);
  const u = await one<{ password_hash: string }>("select password_hash from users where id = $1", [req.user!.id]);
  if (!u || !(await checkPassword(current, u.password_hash))) throw new HttpError(400, "Your current password is incorrect.");
  const problem = passwordProblem(next);
  if (problem) throw new HttpError(400, problem);
  if (next === current) throw new HttpError(400, "Choose a password different from the current one.");
  await q("update users set password_hash = $2, must_change_password = false where id = $1", [req.user!.id, await hashPassword(next)]);
  // a stolen or forgotten session elsewhere ends with the old password; this one stays, locked
  const others = await q("delete from sessions where user_id = $1 and token_hash <> $2", [req.user!.id, req.user!.session_hash ?? ""]);
  await lockSession(req.user!);
  await audit(req, "password.changed", "user", req.user!.id, { otherSessionsEnded: others.rowCount ?? 0 });
  res.json({ ok: true, otherSessionsEnded: others.rowCount ?? 0 });
});

// ---------------------------------------------------------------- protected details (step-up unlock)
// ID numbers, tax and bank details, addresses and protected documents need the role AND a
// fresh password check. The password is checked here; the encryption key itself never leaves
// the server.

export const UNLOCK_MIN = 5;
export const UNLOCK_MAX = 60;

export async function unlockMinutes() {
  const r = await one<{ value: { unlockMinutes?: number } }>("select value from settings where key = 'security'");
  const m = Number(r?.value?.unlockMinutes ?? 15);
  return Number.isFinite(m) ? Math.min(UNLOCK_MAX, Math.max(UNLOCK_MIN, Math.round(m))) : 15;
}

// Wrong passwords are limited (5 per 15 minutes per person); unlocking again and again with the
// right one is normal (short unlocks, "Lock now") and only has a generous overall limit.
export const UNLOCK_WRONG_LIMIT = 5;
const unlockLimiter = rateLimiter(60, 15 * 60 * 1000);
const unlockFailures = new Map<number, number[]>();
const recentUnlockFailures = (userId: number, now = Date.now()) => (unlockFailures.get(userId) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);

authRouter.post("/unlock", requireUser, async (req, res) => {
  const { password } = parse(z.object({ password: z.string().max(200) }), req.body);
  const user = req.user!;
  if (!mayUnlock(user)) throw new HttpError(403, "Your role can't see protected details. Ask HR, a Director or the Senior Manager.");
  if (!unlockLimiter(`unlock|${user.id}`) || recentUnlockFailures(user.id).length >= UNLOCK_WRONG_LIMIT)
    throw new HttpError(429, "Too many tries. Please wait 15 minutes before unlocking again.");
  const u = await one<{ password_hash: string }>("select password_hash from users where id = $1", [user.id]);
  if (!u || !(await checkPassword(password, u.password_hash))) {
    unlockFailures.set(user.id, [...recentUnlockFailures(user.id), Date.now()]);
    await audit(req, "protected.unlock_failed", "user", user.id);
    throw new HttpError(400, "That password is incorrect.");
  }
  unlockFailures.delete(user.id);
  const minutes = await unlockMinutes();
  const until = await unlockSession(user, minutes);
  await audit(req, "protected.unlocked", "user", user.id, { minutes });
  res.json({ ok: true, unlockedUntil: until ? new Date(until).toISOString() : null, minutes });
});

authRouter.post("/lock", requireUser, async (req, res) => {
  if (isUnlocked(req.user)) await audit(req, "protected.locked", "user", req.user!.id);
  await lockSession(req.user!);
  res.json({ ok: true });
});

/** Protected views and unlocks, newest first, in plain words. */
const PROTECTED_ACTIONS: Record<string, string> = {
  "protected.unlocked": "Unlocked protected details",
  "protected.unlock_failed": "Wrong password when unlocking",
  "protected.locked": "Locked protected details",
  "protected.locked_all": "Locked protected details for everyone",
  "protected.settings": "Changed how long an unlock lasts",
  "candidate.viewed_sensitive": "Viewed the ID number",
  "employee.viewed_sensitive": "Viewed protected details",
  "employees.viewed_sensitive": "Viewed the employee list with protected details",
  "employee.history_viewed": "Viewed the change history of protected details",
  "document.viewed_sensitive": "Opened a protected document",
  "document.reading_viewed_sensitive": "Viewed what the AI read from an ID document",
  "contract.viewed_sensitive": "Viewed a contract with protected details",
  "letter.values_viewed": "Viewed protected details for a letter",
  "elara.viewed_sensitive": "Asked Elara for protected details",
};

authRouter.get("/protected", requireUser, async (req, res) => {
  const seesActivity = !!req.user!.is_owner;
  const recent = seesActivity
    ? (
        await q<{ at: string; action: string; entity: string | null; entity_id: string | null; detail: Record<string, unknown> | null; user_name: string | null; subject: string | null }>(
          `select a.at, a.action, a.entity, a.entity_id, a.detail, u.name as user_name,
                  case a.entity
                    when 'candidate' then (select c.first_name || ' ' || c.last_name from candidates c where c.id::text = a.entity_id)
                    when 'employee' then (select e.first_name || ' ' || e.last_name from employees e where e.id::text = a.entity_id)
                    when 'contract' then (select e.first_name || ' ' || e.last_name from employment_contracts k join employees e on e.id = k.employee_id where k.id::text = a.entity_id)
                  end as subject
             from audit_log a left join users u on u.id = a.user_id
            where a.action = any($1::text[])
            order by a.at desc, a.id desc limit 20`,
          [Object.keys(PROTECTED_ACTIONS)],
        )
      ).rows.map((r) => ({
        at: r.at,
        who: r.user_name ?? "System",
        what:
          PROTECTED_ACTIONS[r.action] +
          (r.action === "protected.unlocked" && r.detail?.minutes ? ` for ${r.detail.minutes} minutes` : "") +
          (r.action === "protected.settings" && r.detail?.unlockMinutes ? ` (${r.detail.unlockMinutes} minutes)` : ""),
        // whose details (never the details themselves)
        about: r.entity === "user" || r.entity === "settings" ? null : r.subject ?? (r.entity && r.entity_id ? `${r.entity} #${r.entity_id}` : null),
      }))
    : null;
  const owner = !!req.user!.is_owner;
  res.json({
    unlockRoles: (Object.keys(ROLE_LABELS) as Role[]).filter((r) => capsFor(r).includes("sensitive")).map((r) => ROLE_LABELS[r]),
    unlockMinutes: await unlockMinutes(),
    // how long applicants are kept (POPIA): what the clean-up does each night
    retention: {
      unsuccessfulMonths: Math.max(1, Number((await one<{ value: { unsuccessfulMonths?: number } }>("select value from settings where key = 'retention'"))?.value?.unsuccessfulMonths ?? 12)),
      keptOnFileMonths: KEEP_ON_FILE_MONTHS,
    },
    // how it is kept, and who looked, are the owner's alone (14 Oct 2026)
    isOwner: owner,
    owner: owner
      ? {
          limits: { min: UNLOCK_MIN, max: UNLOCK_MAX },
          // whether the server has its encryption key; nothing about the key itself is ever sent
          keySet: !!process.env.DATA_KEY,
          // the first-login password should go once there is a login
          adminPasswordSet: !!process.env.ADMIN_PASSWORD,
          recent,
        }
      : null,
  });
});

authRouter.put("/protected/settings", requireOwner, async (req, res) => {
  const b = parse(z.object({ unlockMinutes: z.number().int().min(UNLOCK_MIN).max(UNLOCK_MAX) }), req.body);
  await q("insert into settings (key, value) values ('security', $1) on conflict (key) do update set value = excluded.value, updated_at = now()", [JSON.stringify(b)]);
  await audit(req, "protected.settings", "settings", "security", b);
  res.json({ ok: true, unlockMinutes: b.unlockMinutes });
});

authRouter.post("/protected/lock-all", requireOwner, async (req, res) => {
  const r = await q("update sessions set sensitive_until = null where sensitive_until is not null");
  await audit(req, "protected.locked_all", "settings", "security", { sessions: r.rowCount ?? 0 });
  res.json({ ok: true, sessions: r.rowCount ?? 0 });
});

// ---------------------------------------------------------------- sign-out time
// Each person picks how long they stay signed in without activity; a Director (or the Senior Manager) sets the longest
// allowed for everyone (the owner, 25 Oct 2026). The session check on every request uses the same numbers.

const minutesText = (m: number) => (m >= 60 && m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : `${m} minutes`);
const idleChoice = z.number().int().refine((m) => (IDLE_CHOICES as readonly number[]).includes(m), `Choose ${IDLE_CHOICES.join(", ")} minutes.`);

authRouter.put("/idle", requireSignedIn, async (req, res) => {
  const { minutes } = parse(z.object({ minutes: idleChoice }), req.body);
  const max = await signOutMax();
  if (minutes > max) throw new HttpError(400, `The longest allowed is ${minutesText(max)}.`);
  await q("update users set idle_minutes = $2 where id = $1", [req.user!.id, minutes]);
  res.json({ ok: true, minutes });
});

authRouter.put("/signout-limit", requireCap("settings"), async (req, res) => {
  const { maxMinutes } = parse(z.object({ maxMinutes: idleChoice }), req.body);
  await q("insert into settings (key, value) values ('signout', $1) on conflict (key) do update set value = excluded.value, updated_at = now()", [
    JSON.stringify({ maxMinutes }),
  ]);
  await audit(req, "settings.signout_limit", "settings", "signout", { maxMinutes });
  res.json({ ok: true, maxMinutes });
});

authRouter.put("/theme", requireSignedIn, async (req, res) => {
  const { theme } = parse(z.object({ theme: z.enum(["system", "light", "dark"]) }), req.body);
  await q("update users set theme = $2 where id = $1", [req.user!.id, theme]);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- users (Senior Manager only)

export const usersRouter = Router();
usersRouter.use(requireCap("users.manage"));

const roleEnum = z.enum(["senior_manager", "director", "hr_manager", "finance_manager", "interviewer"]);

// Management logins (as Puriflow Ops' Management role; the owner, 14 Oct 2026): only the owner adds them, promotes to
// or demotes from them, switches them off or on and resets their passwords, each with the authorisation code.
const MANAGEMENT: Role[] = ["senior_manager", "director"];
const isManagement = (role: string) => MANAGEMENT.includes(role as Role);

/** The authorisation code (server/src/resetCode.ts), or a passkey in its place (server/src/passkeys.ts). */
const authorise = (req: Request, code: unknown, proof: unknown) => authoriseAction(req, code, proof);
function ownerOnly(req: Request, what: string) {
  if (!req.user!.is_owner) throw new HttpError(403, `Only the owner can ${what}.`);
}

usersRouter.get("/", async (_req, res) => {
  const { rows } = await q(
    `select u.id, u.email, u.name, u.surname, u.phone, u.role, u.active, u.must_change_password, u.created_at, u.last_login_at, u.is_owner,
            s.id as signatory_id, s.designation, s.initials, s.signature_style, s.signature_mode, s.active as signatory_active,
            a.academy_number, a.state as academy_state, a.track as academy_track
       from users u left join signatories s on s.user_id = u.id left join academy_learners a on a.user_id = u.id
      order by u.active desc, u.name`,
  );
  res.json({ users: rows.map((u) => ({ ...u, first_name: firstNameOf(u.name, u.surname) })), roles: ROLE_LABELS });
});

/** The first name(s) of a stored full name, given its surname (older logins have only a full name). */
export function firstNameOf(name: string, surname: string | null) {
  const n = name.trim();
  if (surname && n.toLowerCase().endsWith(` ${surname.trim().toLowerCase()}`)) return n.slice(0, n.length - surname.trim().length).trim();
  return n;
}

const USER_FIELDS: Record<string, string> = { name: "Name", surname: "Surname", email: "Email", phone: "Contact number", role: "Role", active: "Active", designation: "Designation", initials: "Initials" };

usersRouter.post("/", async (req, res) => {
  const b = parse(
    z.object({
      email: z.string().trim().toLowerCase().min(5).max(200),
      name: z.string().trim().min(2).max(120).optional(),
      firstName: z.string().trim().min(1).max(80).optional(),
      surname: z.string().trim().max(80).optional(),
      phone: z.string().trim().max(40).optional(),
      role: roleEnum,
      code: z.string().max(40).optional(),
      proof: z.string().max(100).optional(),
    }),
    req.body,
  );
  const name = (b.firstName ? `${b.firstName} ${b.surname ?? ""}` : (b.name ?? "")).trim();
  if (name.length < 2) throw new HttpError(400, "Enter the person's name.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) throw new HttpError(400, "Enter a valid email address.");
  const exists = await one("select 1 from users where email = $1", [b.email]);
  if (exists) throw new HttpError(409, "A login with that email already exists.");
  if (isManagement(b.role)) {
    ownerOnly(req, `add a ${ROLE_LABELS[b.role]} login`);
    await authorise(req, b.code, b.proof);
  }
  // a one-time password the new person must change on first login
  const temp = randomToken(9).replace(/[-_]/g, "x").slice(0, 10) + "7";
  const r = await one<{ id: number }>(
    "insert into users (email, name, surname, phone, role, password_hash, must_change_password) values ($1,$2,nullif($3,''),nullif($4,''),$5,$6,true) returning id",
    [b.email, name, b.surname ?? "", b.phone ?? "", b.role, await hashPassword(temp)],
  );
  await audit(req, "user.created", "user", r!.id, { email: b.email, role: b.role });
  res.json({ id: r!.id, tempPassword: temp });
});

usersRouter.patch("/:id", async (req, res) => {
  const id = idParam(req);
  const b = parse(
    z.object({
      name: z.string().trim().min(2).max(120).optional(),
      firstName: z.string().trim().min(1).max(80).optional(),
      surname: z.string().trim().max(80).optional(),
      email: z.string().trim().toLowerCase().min(5).max(200).optional(),
      phone: z.string().trim().max(40).optional(),
      role: roleEnum.optional(),
      active: z.boolean().optional(),
      designation: z.string().trim().max(120).optional(),
      initials: z.string().trim().max(6).optional(),
      code: z.string().max(40).optional(),
      proof: z.string().max(100).optional(),
    }),
    req.body,
  );
  const cur = await one<{ id: number; email: string; name: string; surname: string | null; phone: string | null; role: Role; active: boolean; is_owner: boolean }>(
    "select id, email, name, surname, phone, role, active, is_owner from users where id = $1",
    [id],
  );
  if (!cur) throw new HttpError(404, "Login not found");
  // the owner's login is changed by the owner alone
  if (cur.is_owner && !req.user!.is_owner) throw new HttpError(403, "Only the owner can change the owner's login.");
  if (id === req.user!.id && (b.active === false || (b.role && b.role !== "senior_manager"))) {
    throw new HttpError(400, "You can't deactivate or demote your own login.");
  }
  const roleMoves = b.role !== undefined && b.role !== cur.role && (isManagement(cur.role) || isManagement(b.role));
  const switches = b.active !== undefined && b.active !== cur.active && isManagement(cur.role);
  if (roleMoves || switches) {
    ownerOnly(req, roleMoves ? "give or take away Senior Manager or Director access" : `switch a ${ROLE_LABELS[cur.role]} login ${b.active ? "on" : "off"}`);
    await authorise(req, b.code, b.proof);
  }
  // someone must always be able to manage logins
  if (cur.role === "senior_manager" && cur.active && (b.active === false || (b.role && b.role !== "senior_manager"))) {
    const others = await one<{ n: number }>("select count(*)::int as n from users where role = 'senior_manager' and active and id <> $1", [id]);
    if (!others?.n) throw new HttpError(400, "There must always be at least one active Senior Manager.");
  }
  if (b.email !== undefined && b.email !== cur.email) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) throw new HttpError(400, "Enter a valid email address.");
    if (await one("select 1 from users where email = $1 and id <> $2", [b.email, id])) throw new HttpError(409, "Another login already uses that email address.");
  }
  const surname = b.surname !== undefined ? b.surname || null : cur.surname;
  const name = b.firstName !== undefined ? `${b.firstName} ${surname ?? ""}`.trim() : (b.name ?? cur.name);
  const next = { name, surname, email: b.email ?? cur.email, phone: b.phone !== undefined ? b.phone || null : cur.phone, role: b.role ?? cur.role, active: b.active ?? cur.active };
  const changes = (Object.keys(next) as (keyof typeof next)[]).filter((k) => String(next[k] ?? "") !== String(cur[k] ?? ""));
  if (changes.length) {
    await q("update users set name = $2, surname = $3, email = $4, phone = $5, role = $6, active = $7 where id = $1", [id, next.name, next.surname, next.email, next.phone, next.role, next.active]);
    for (const f of changes)
      await q("insert into record_changes (entity, entity_id, field, old_enc, new_enc, sensitive, by_user) values ('user', $1, $2, $3, $4, false, $5)", [
        id,
        f,
        seal(String(cur[f] ?? "")),
        seal(String(next[f] ?? "")),
        req.user!.id,
      ]);
  }
  if (b.active === false) await q("delete from sessions where user_id = $1", [id]);
  // their Academy account follows the login's name and on/off
  if (changes.includes("name") || changes.includes("active")) await syncAcademyLogin(id, req);
  // designation and initials are the login's signatory record (created and linked here when it has none)
  if (b.designation !== undefined || b.initials !== undefined) {
    const sig = await one<{ id: number; designation: string; initials: string }>("select id, designation, initials from signatories where user_id = $1", [id]);
    const parts = { firstName: firstNameOf(next.name, next.surname) || next.name, lastName: next.surname || next.name.split(" ").slice(1).join(" ") || "-" };
    if (sig) {
      const patch: Record<string, string> = {};
      if (b.designation !== undefined && b.designation !== sig.designation) patch.designation = b.designation;
      if (b.initials !== undefined && b.initials && b.initials !== sig.initials) patch.initials = b.initials;
      if (Object.keys(patch).length) await updateSignatory(sig.id, patch, req.user!.id);
    } else if (b.designation) {
      await createSignatory({ ...parts, designation: b.designation, initials: b.initials || undefined, userId: id, email: next.email } as Parameters<typeof createSignatory>[0], req.user!.id);
    }
  }
  await audit(req, "user.updated", "user", id, { fields: [...changes, ...(b.designation !== undefined ? ["designation"] : []), ...(b.initials !== undefined ? ["initials"] : [])] });
  res.json({ ok: true, changed: changes });
});

/** Who changed what on a login (and its signatory record), newest first. */
usersRouter.get("/:id/history", async (req, res) => {
  const id = idParam(req);
  const { rows } = await q<{ entity: string; field: string; old_enc: string | null; new_enc: string | null; at: Date; by: string | null }>(
    `select rc.entity, rc.field, rc.old_enc, rc.new_enc, rc.at, u.name as by from record_changes rc left join users u on u.id = rc.by_user
      where (rc.entity = 'user' and rc.entity_id = $1) or (rc.entity = 'signatory' and rc.entity_id in (select id from signatories where user_id = $1))
      order by rc.at desc, rc.id desc limit 200`,
    [id],
  );
  res.json({
    changes: rows.map((r) => ({ field: USER_FIELDS[r.field] ?? r.field.replace(/_/g, " "), old: unseal<string>(r.old_enc), new: unseal<string>(r.new_enc), at: r.at, by: r.by })),
  });
});

/**
 * Reset and show once, as in Puriflow Ops: nobody can read a password (it is kept only as a hash). A Senior Manager
 * sets a one-time password with the authorisation code and gives it to the person, who signs in with it and chooses
 * their own. They are signed out everywhere first.
 */
usersRouter.post("/:id/reset-password", async (req, res) => {
  const id = idParam(req);
  const { code, proof } = parse(z.object({ code: z.string().max(40).optional(), proof: z.string().max(100).optional() }), req.body ?? {});
  const target = await one<{ id: number; role: Role; is_owner: boolean; active: boolean }>("select id, role, is_owner, active from users where id = $1", [id]);
  if (!target) throw new HttpError(404, "Login not found");
  if (id === req.user!.id) throw new HttpError(400, "Change your own password from your name at the bottom of the menu.");
  if (target.is_owner || isManagement(target.role)) ownerOnly(req, `reset ${target.is_owner ? "the owner's" : `a ${ROLE_LABELS[target.role]}'s`} password`);
  await authorise(req, code, proof);
  const temp = randomToken(9).replace(/[-_]/g, "x").slice(0, 10) + "7";
  await q("update users set password_hash = $2, must_change_password = true, failed_logins = 0, locked_until = null where id = $1", [
    id,
    await hashPassword(temp),
  ]);
  await q("delete from sessions where user_id = $1", [id]);
  await audit(req, "user.password_reset", "user", id);
  res.json({ tempPassword: temp });
});
