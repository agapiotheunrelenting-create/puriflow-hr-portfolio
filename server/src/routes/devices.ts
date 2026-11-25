import { Router } from "express";
import { z } from "zod";
import { one, q, tx } from "../db.js";
import { HttpError, parse, rateLimiter } from "../http.js";
import { requireCap, requireOwner } from "../auth.js";
import { audit } from "../audit.js";
import { CODE_HOURS, codeHash, forgetDevice, forgetLock, isRescueCode, lockForcedOff, lockOn, newCode, registerDevice, rescueSet, UNUSED_DAYS } from "../devices.js";

/*
 * Only registered devices (devices.ts).
 *   POST /api/device/register                the code typed on an unregistered device (open; ten tries per 15 minutes)
 *   GET  /api/devices                        Settings → Devices (Senior Managers)
 *   POST /api/devices/codes                  a one-time code (shown once, 24 hours, one device)
 *   POST /api/devices/codes/:id/cancel
 *   POST /api/devices/:id/remove             off the list; its sessions end
 *   PUT  /api/devices/lock                   on or off (the owner)
 */
export const deviceAccessRouter = Router();
const tries = rateLimiter(10, 15 * 60_000);
deviceAccessRouter.post("/register", async (req, res) => {
  if (!tries(`device-code:${req.ip}`)) throw new HttpError(429, "Too many tries. Wait 15 minutes.");
  if (!req.is("application/json")) throw new HttpError(403, "Not from this page.");
  const { code } = parse(z.object({ code: z.string().trim().min(1).max(40) }), req.body);
  if (req.device) return res.json({ ok: true });
  if (isRescueCode(code)) {
    const id = await registerDevice(null, req, res, { via: "rescue", by: null, name: "Emergency code" });
    await audit(req, "device registered", "device", id, { via: "the emergency code in Render" }, "system");
    console.warn("[devices] a device was registered with the emergency code");
    return res.json({ ok: true });
  }
  const out = await tx(async (c) => {
    const k = (await c.query<{ id: number; name: string; made_by: number; maker: string }>(
      `select k.id, k.name, k.made_by, u.name as maker from device_codes k join users u on u.id = k.made_by
        where k.code_hash = $1 and k.used_at is null and k.cancelled_at is null and k.expires_at > now() for update of k`,
      [codeHash(code)],
    )).rows[0];
    if (!k) return null;
    const id = await registerDevice(c, req, res, { via: "code", by: k.made_by, name: k.name });
    await c.query("update device_codes set used_at = now(), device_id = $2 where id = $1", [k.id, id]);
    return { id, name: k.name, maker: k.maker };
  });
  if (!out) throw new HttpError(400, "That code doesn't work.");
  await audit(req, "device registered", "device", out.id, { name: out.name, codeFrom: out.maker }, "system");
  res.json({ ok: true });
});

export const devicesRouter = Router();
devicesRouter.use(requireCap("users.manage"));

devicesRouter.get("/", async (req, res) => {
  const [devices, codes, missing] = await Promise.all([
    q(
      `select d.id, d.name, d.kind, d.via, d.registered_at, d.last_seen_at, r.name as registered_by,
              coalesce((select array_agg(u.name order by du.last_at desc) from device_users du join users u on u.id = du.user_id
                         where du.device_id = d.id), '{}') as used_by
         from devices d left join users r on r.id = d.registered_by
        where d.removed_at is null order by d.last_seen_at desc`,
    ),
    q(
      `select k.id, k.name, k.made_at, k.expires_at, u.name as made_by from device_codes k join users u on u.id = k.made_by
        where k.used_at is null and k.cancelled_at is null and k.expires_at > now() order by k.made_at desc`,
    ),
    /* Who has signed in in the last 30 days on no registered device: the people the lock would stop. */
    q<{ name: string }>(
      `select u.name from users u
        where u.active and u.last_login_at > now() - interval '30 days'
          and not exists (select 1 from device_users du join devices d on d.id = du.device_id where du.user_id = u.id and d.removed_at is null)
        order by u.name`,
    ),
  ]);
  res.json({
    on: await lockOn(),
    forcedOff: lockForcedOff(),
    rescue: rescueSet(),
    mayLock: !!req.user!.is_owner,
    thisDevice: req.device?.id ?? null,
    unusedDays: UNUSED_DAYS,
    devices: devices.rows,
    codes: codes.rows,
    missing: missing.rows.map((r) => r.name),
  });
});

const codesPerHour = rateLimiter(30, 60 * 60_000);
devicesRouter.post("/codes", async (req, res) => {
  if (!codesPerHour(`device-codes:${req.user!.id}`)) throw new HttpError(429, "Too many codes this hour.");
  const { name } = parse(z.object({ name: z.string().trim().min(1, "Say who the device is for.").max(80) }), req.body);
  const code = newCode();
  const k = (await one<{ id: number; expires_at: Date }>(
    "insert into device_codes (code_hash, name, made_by, expires_at) values ($1, $2, $3, now() + make_interval(hours => $4)) returning id, expires_at",
    [codeHash(code), name, req.user!.id, CODE_HOURS],
  ))!;
  await audit(req, "device code made", "device_code", k.id, { name });
  res.status(201).json({ id: k.id, code, name, expiresAt: k.expires_at });
});

devicesRouter.post("/codes/:id/cancel", async (req, res) => {
  const id = parse(z.coerce.number().int().positive(), req.params.id);
  const k = await one<{ name: string }>("update device_codes set cancelled_at = now() where id = $1 and used_at is null and cancelled_at is null returning name", [id]);
  if (!k) throw new HttpError(404, "That code is not waiting.");
  await audit(req, "device code cancelled", "device_code", id, { name: k.name });
  res.json({ ok: true });
});

devicesRouter.post("/:id/remove", async (req, res) => {
  const id = parse(z.coerce.number().int().positive(), req.params.id);
  const out = await tx(async (c) => {
    const d = (await c.query<{ name: string }>(
      "update devices set removed_at = now(), removed_by = $2, removed_why = 'removed' where id = $1 and removed_at is null returning name",
      [id, req.user!.id],
    )).rows[0];
    if (!d) return null;
    const r = await c.query("delete from sessions where device_id = $1", [id]);
    return { name: d.name, signedOut: r.rowCount ?? 0 };
  });
  if (!out) throw new HttpError(404, "That device is not on the list.");
  forgetDevice(id);
  await audit(req, "device removed", "device", id, { name: out.name });
  res.json({ ok: true, ...out });
});

devicesRouter.put("/lock", requireOwner, async (req, res) => {
  const { on } = parse(z.object({ on: z.boolean() }), req.body);
  if (on && !req.device) throw new HttpError(409, "This device is not registered. Sign out and in again first.");
  const before = await lockOn();
  await q(
    `insert into settings (key, value) values ('device_gate', jsonb_build_object('on', $1::boolean))
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [on],
  );
  forgetLock();
  if (before !== on) await audit(req, "device lock", "settings", "device_gate", { from: before ? "on" : "off", to: on ? "on" : "off" });
  res.json({ on: await lockOn(), forcedOff: lockForcedOff() });
});
