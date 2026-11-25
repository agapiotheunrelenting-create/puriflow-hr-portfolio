// Only registered devices (the owner, 4 November 2026, for Ops, HR and Expansion alike), against HR's real server in its
// own process and a throwaway database (DEVICES_TEST_DATABASE_URL):
//   1  lock off (as it ships): a sign-in registers its device, named for the person; a session from before is
//      registered when the app opens, once
//   2  Settings → Devices is the Senior Managers'; the lock the owner's, never on from an unregistered device
//   3  lock on: an unregistered browser opening a staff page sees only "Sorry, you don't have access."; its API calls
//      and its sign-in are refused before the password is checked
//   4  never locked: a candidate's test and the careers pages (and their API), health, assetlinks, robots.txt, the
//      app's own files
//   5  a one-time code opens one browser, once; expired, cancelled, wrong: no; ten tries per 15 minutes
//   6  the emergency code; a short one never
//   7  removed: its sessions end at once, the page again; not put back by itself
//   8  DEVICE_GATE=off in Render wins; who has no device yet; unused six months: off the list; the audit trail
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import bcrypt from "bcryptjs";
import pg from "pg";

const DB = process.env.DEVICES_TEST_DATABASE_URL;
const skip = !DB && "set DEVICES_TEST_DATABASE_URL to a throwaway database";
const PORT = 3291;
const BASE = `http://127.0.0.1:${PORT}`;
const OWNER = { email: "owner@puriflow.test", password: "Owner-pass-2026x" };
const RESCUE = "Rescue-Fourways-2026-x";
const procs: ChildProcess[] = [];
let db: pg.Client;

async function startHr(port: number, extra: Record<string, string> = {}) {
  const p = spawn(process.execPath, ["--import", "tsx", "server/src/index.ts"], {
    env: { ...process.env, DATABASE_URL: DB!, PORT: String(port), NODE_ENV: "development", ADMIN_EMAIL: OWNER.email, ADMIN_NAME: "The Owner",
      ADMIN_PASSWORD: OWNER.password, DEVICE_RESCUE_CODE: RESCUE, ANTHROPIC_API_KEY: "", ...extra },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log: string[] = [];
  p.stdout!.on("data", (b) => log.push(String(b)));
  p.stderr!.on("data", (b) => log.push(String(b)));
  procs.push(p);
  for (let i = 0; i < 90; i++) {
    if (await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`HR did not start: ${log.join("").slice(-1500)}`);
}

let ipSeq = 10;
function browser(base = BASE) {
  const jar = new Map<string, string>();
  const ip = `10.40.0.${++ipSeq}`;
  const call = async (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      redirect: "manual",
      headers: { "X-Forwarded-For": ip, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(jar.size ? { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const m = /^([^=]+)=([^;]*)/.exec(c);
      if (m) {
        if (m[2] && !/Expires=Thu, 01 Jan 1970/i.test(c)) jar.set(m[1]!, m[2]!);
        else jar.delete(m[1]!);
      }
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* a page */
    }
    return { status: res.status, headers: res.headers, body: json, text };
  };
  const page = (path = "/") => call("GET", path, undefined, { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" });
  const login = (email: string, password: string) => call("POST", "/api/auth/login", { email, password });
  return Object.assign(call, { jar, page, login });
}
const devOf = async (b: ReturnType<typeof browser>) =>
  (await db.query("select * from devices where token_hash = encode(sha256(convert_to($1, 'utf8')), 'hex')", [b.jar.get("phr_d")])).rows[0];
const owner = browser();
const lock = (on: boolean, who = owner) => who("PUT", "/api/devices/lock", { on });
const SM = { email: "sm@puriflow.test", password: "Senior-pass-2026x" };
const HRM = { email: "hrm@puriflow.test", password: "Hrman-pass-2026x" };

before(async () => {
  if (!DB) return;
  db = new pg.Client({ connectionString: DB });
  await db.connect();
  await db.query("drop schema public cascade; create schema public;");
  await startHr(PORT);
  await db.query("update users set must_change_password = false");
  for (const [u, role] of [[SM, "senior_manager"], [HRM, "hr_manager"]] as const) {
    await db.query("insert into users (email, name, role, password_hash) values ($1, $2, $3, $4)", [u.email, role === "senior_manager" ? "Sipho" : "Lerato", role, await bcrypt.hash(u.password, 10)]);
  }
});
after(async () => {
  for (const p of procs) p.kill();
  await db?.end();
});

test("1. lock off: a sign-in registers its device; a session from before is registered when the app opens, once", { skip }, async () => {
  assert.equal((await owner.login(OWNER.email, OWNER.password)).status, 200);
  const d = await devOf(owner);
  assert.ok(d, "a device cookie and its device");
  assert.deepEqual([d.via, d.name], ["signed-in", "The Owner"]);
  assert.equal((await owner("GET", "/api/auth/me")).status, 200);
  const { rows: [s] } = await db.query("select device_id from sessions where user_id = (select id from users where email = $1) order by created_at desc limit 1", [OWNER.email]);
  assert.equal(s.device_id, d.id);

  const older = browser();
  assert.equal((await older.login(HRM.email, HRM.password)).status, 200);
  older.jar.delete("phr_d");
  await db.query("update sessions set device_id = null where user_id = (select id from users where email = $1)", [HRM.email]);
  const n0 = Number((await db.query("select count(*) from devices")).rows[0].count);
  const all = await Promise.all([older("GET", "/api/auth/me"), older("GET", "/api/auth/me"), older("GET", "/api/auth/me")]);
  assert.ok(all.every((r) => r.status === 200));
  assert.equal(Number((await db.query("select count(*) from devices")).rows[0].count) - n0, 1, "one device");
});

test("2. Settings → Devices is the Senior Managers'; the lock the owner's, never on from an unregistered device", { skip }, async () => {
  const hrm = browser();
  await hrm.login(HRM.email, HRM.password);
  assert.equal((await hrm("GET", "/api/devices")).status, 403, "an HR Manager");
  assert.equal((await hrm("POST", "/api/devices/codes", { name: "x" })).status, 403);
  const sm = browser();
  await sm.login(SM.email, SM.password);
  const v = await sm("GET", "/api/devices");
  assert.equal(v.status, 200);
  assert.deepEqual([v.body.on, v.body.mayLock, v.body.rescue], [false, false, true]);
  assert.equal((await lock(true, sm)).status, 403, "a Senior Manager who is not the owner");
  // the owner on a device that was removed: not turned on from there (any other signed-in device is on the list by its
  // first request)
  const elsewhere = browser();
  await elsewhere.login(OWNER.email, OWNER.password);
  const gone = await devOf(elsewhere);
  await db.query("update devices set removed_at = now() where id = $1", [gone.id]);
  await new Promise((r) => setTimeout(r, 31_000)); // the server's half-minute memory of which cookie is which device
  assert.equal((await lock(true, elsewhere)).status, 409);
});

test("3. lock on: an unregistered browser sees only the line; its API and its sign-in are refused", { skip }, async () => {
  assert.equal((await lock(true)).status, 200);
  const s = browser();
  const p = await s.page("/");
  assert.equal(p.status, 403);
  const visible = p.text.replace(/<script>[\s\S]*?<\/script>|<style>[\s\S]*?<\/style>|<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert.equal(visible, "No access Sorry, you don't have access. Open");
  assert.ok(!/Puriflow|HR\b|sign in|log in/i.test(p.text), "no name");
  assert.match(p.headers.get("content-security-policy") ?? "", /^default-src 'none'; script-src 'sha256-/);
  assert.equal((await s.page("/team")).status, 403);
  const me = await s("GET", "/api/auth/me");
  assert.deepEqual([me.status, me.body.code], [403, "device_not_registered"]);
  const li = await s.login(OWNER.email, OWNER.password);
  assert.deepEqual([li.status, li.body.code], [403, "device_not_registered"]);
  assert.equal(s.jar.has("phr_sid"), false);
  const { rows: [u] } = await db.query("select failed_logins from users where email = $1", [OWNER.email]);
  assert.equal(u.failed_logins, 0, "the password not even checked");
  assert.equal((await owner("GET", "/api/auth/me")).status, 200, "a registered device carries on");
  assert.equal((await owner.page("/")).status, 200);
});

test("4. never locked: a candidate's test, the careers pages, their API, health, assetlinks, robots.txt, the app's files", { skip }, async () => {
  const s = browser();
  for (const p of ["/test", "/test/ABCD-EFGH", "/careers", "/careers/retail-administrator"]) assert.equal((await s.page(p)).status, 200, p);
  assert.notEqual((await s("GET", "/api/careers")).body?.code, "device_not_registered");
  assert.notEqual((await s("POST", "/api/test/lookup", { code: "ABCD-EFGH" })).body?.code, "device_not_registered");
  assert.equal((await s("GET", "/health")).status, 200);
  assert.equal((await s("GET", "/.well-known/assetlinks.json")).status, 200);
  const r = await s("GET", "/robots.txt");
  // crawlers may read it, so they see every answer's noindex (a page they are told not to fetch can still be listed)
  assert.deepEqual([r.status, r.text, r.headers.get("x-robots-tag")], [200, "User-agent: *\nAllow: /\n", "noindex, nofollow"]);
  for (const f of ["/no-access.webp", "/no-access-phone.webp"]) {
    const p = await s("GET", f);
    assert.deepEqual([p.status, p.headers.get("content-type")], [200, "image/webp"], f);
  }
  const html = (await s.page("/careers")).text;
  const asset = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  assert.ok(asset, "the page names its script");
  assert.equal((await s("GET", asset!)).status, 200, "the app's own files");
});

test("5. a one-time code opens one browser, once; expired, cancelled, wrong: no; ten tries per 15 minutes", { skip }, async () => {
  const sm = browser();
  await sm.login(SM.email, SM.password);
  assert.equal(sm.jar.has("phr_sid"), false, "lock on: the Senior Manager's new browser is refused too");
  const made = await owner("POST", "/api/devices/codes", { name: "Front desk" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.match(made.body.code, /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
  const { rows: [k] } = await db.query("select * from device_codes where id = $1", [made.body.id]);
  assert.ok(!JSON.stringify(k).includes(made.body.code.replace("-", "")), "only its hash kept");
  assert.equal((await sm("POST", "/api/device/register", { code: "ABCD-EFGH" })).status, 400);
  assert.equal((await sm("POST", "/api/device/register", { code: made.body.code }, { Origin: "https://evil.example" })).status, 403, "from another site");
  const ok = await sm("POST", "/api/device/register", { code: ` ${made.body.code.toLowerCase()} ` });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await sm.login(SM.email, SM.password)).status, 200, "then the sign-in");
  const d = await devOf(sm);
  assert.deepEqual([d.name, d.via], ["Front desk", "code"]);
  const list = (await owner("GET", "/api/devices")).body;
  assert.equal(list.devices.find((x: any) => x.id === d.id).registered_by, "The Owner");
  assert.equal((await browser()("POST", "/api/device/register", { code: made.body.code })).status, 400, "never twice");
  const exp = await owner("POST", "/api/devices/codes", { name: "Expired" });
  await db.query("update device_codes set expires_at = now() - interval '1 minute' where id = $1", [exp.body.id]);
  assert.equal((await browser()("POST", "/api/device/register", { code: exp.body.code })).status, 400, "expired");
  const can = await owner("POST", "/api/devices/codes", { name: "Cancelled" });
  assert.equal((await owner("POST", `/api/devices/codes/${can.body.id}/cancel`, {})).status, 200);
  assert.equal((await browser()("POST", "/api/device/register", { code: can.body.code })).status, 400, "cancelled");
  const flood = browser();
  const st: number[] = [];
  for (let i = 0; i < 11; i++) st.push((await flood("POST", "/api/device/register", { code: `WRNG-${i}QQQ` })).status);
  assert.deepEqual(st, [...Array(10).fill(400), 429]);
});

test("6. the emergency code; a short one never", { skip }, async () => {
  const b = browser();
  assert.equal((await b("POST", "/api/device/register", { code: RESCUE.toLowerCase() })).status, 200);
  assert.equal((await devOf(b)).via, "rescue");
  const { isRescueCode } = await import("../src/devices.js");
  process.env.DEVICE_RESCUE_CODE = "short-1234";
  assert.equal(isRescueCode("short-1234"), false);
  process.env.DEVICE_RESCUE_CODE = RESCUE;
  assert.equal(isRescueCode(RESCUE), true);
});

test("7. removed: its sessions end at once, the page again; not put back by itself", { skip }, async () => {
  const made = await owner("POST", "/api/devices/codes", { name: "Lost phone" });
  const lost = browser();
  assert.equal((await lost("POST", "/api/device/register", { code: made.body.code })).status, 200);
  assert.equal((await lost.login(HRM.email, HRM.password)).status, 200);
  const d = await devOf(lost);
  const rm = await owner("POST", `/api/devices/${d.id}/remove`, {});
  assert.equal(rm.status, 200, JSON.stringify(rm.body));
  assert.ok(rm.body.signedOut >= 1);
  assert.equal((await lost("GET", "/api/auth/me")).status, 403);
  assert.equal((await lost.page("/")).status, 403);
  assert.equal((await lock(false)).status, 200);
  assert.equal((await lost.login(HRM.email, HRM.password)).status, 200, "lock off: anyone may sign in");
  assert.equal((await lost("GET", "/api/auth/me")).status, 200);
  const live = await db.query("select count(*)::int as n from devices where removed_at is null and token_hash = encode(sha256(convert_to($1, 'utf8')), 'hex')", [lost.jar.get("phr_d")]);
  assert.equal(live.rows[0].n, 0, "not put back by itself");
});

test("8. DEVICE_GATE=off wins; who has no device yet; unused six months: off the list; the audit trail", { skip }, async () => {
  assert.equal((await lock(true)).status, 200);
  await startHr(PORT + 1, { DEVICE_GATE: "off" });
  const s = browser(`http://127.0.0.1:${PORT + 1}`);
  assert.equal((await s.page("/")).status, 200, "the lock off in Render");
  assert.equal((await browser().page("/")).status, 403, "…on the other server, still on");
  procs.pop()!.kill();

  await db.query("update users set last_login_at = now() where email = $1", [HRM.email]);
  await db.query("update devices set removed_at = now() where id in (select device_id from device_users du join users u on u.id = du.user_id where u.email = $1)", [HRM.email]);
  const v = (await owner("GET", "/api/devices")).body;
  assert.ok(v.missing.includes("Lerato"), JSON.stringify(v.missing));
  assert.ok(!v.missing.includes("The Owner"));

  const d = await devOf(owner);
  await db.query("update devices set last_seen_at = now() - interval '181 days' where id = $1", [d.id]);
  const { config } = await import("../src/config.js");
  config.databaseUrl = DB!;
  const dbm = await import("../src/db.js");
  await dbm.connect();
  const { pruneDevices } = await import("../src/devices.js");
  assert.ok((await pruneDevices()) >= 1);
  assert.equal((await db.query("select removed_why from devices where id = $1", [d.id])).rows[0].removed_why, "unused");
  assert.equal(Number((await db.query("select count(*) from sessions where device_id = $1", [d.id])).rows[0].count), 0, "signed out");
  const acts = (await db.query("select action from audit_log where action like 'device%'")).rows.map((r) => r.action);
  for (const a of ["device code made", "device code cancelled", "device registered", "device removed", "device lock"]) assert.ok(acts.includes(a), a);
  await db.query("delete from settings where key = 'device_gate'");
});

test("9. lock on: a device already signed in (a session from before) is registered at its next request, not stopped", { skip }, async () => {
  await new Promise((r) => setTimeout(r, 11_000)); // test 8 took the switch out of the database: the server's 10-second memory of it
  const w = browser();
  assert.equal((await w.login(HRM.email, HRM.password)).status, 200);
  w.jar.delete("phr_d");
  await db.query("update sessions set device_id = null where user_id = (select id from users where email = $1)", [HRM.email]);
  const reg = browser();
  await reg.login(OWNER.email, OWNER.password);
  assert.equal((await lock(true, reg)).status, 200);
  assert.equal((await w("GET", "/api/auth/me")).status, 200, "signed in before: carries on");
  assert.ok(w.jar.get("phr_d"), "registered now");
  assert.equal((await browser().page("/")).status, 403, "without a session: the page, as before");
  assert.equal((await lock(false, reg)).status, 200);
});

test("10. HR's own address: pages go there once it answers; a registered device arrives registered; the API and candidates' links stay working", { skip }, async () => {
  const P2 = PORT + 2;
  await startHr(P2, { CUSTOM_DOMAIN_URL: `http://localhost:${P2}` });
  const old = `http://127.0.0.1:${P2}`;
  const b = browser(old);
  assert.equal((await b.login(OWNER.email, OWNER.password)).status, 200);
  assert.equal((await b.page("/team")).status, 200, "nobody is sent there before it answers");
  await new Promise((r) => setTimeout(r, 17_000)); // the server's first look at its own address (15 seconds after start)
  const go = await b.page("/team?x=1");
  assert.equal(go.status, 302, "then pages go there");
  const to = new URL(go.headers.get("location")!);
  assert.deepEqual([to.origin, to.pathname, to.searchParams.get("x")], [`http://localhost:${P2}`, "/team", "1"]);
  const n0 = Number((await db.query("select count(*) from devices")).rows[0].count);
  const arrive = await fetch(to, { redirect: "manual", headers: { Accept: "text/html" } });
  assert.equal(arrive.status, 302);
  assert.equal(arrive.headers.get("location"), "/team?x=1");
  assert.ok(arrive.headers.getSetCookie().some((c) => c.startsWith("phr_d=")), "a device cookie for the new address");
  assert.equal(Number((await db.query("select count(*) from devices")).rows[0].count), n0, "the same device");
  const twice = await fetch(to, { redirect: "manual", headers: { Accept: "text/html" } });
  assert.equal(twice.headers.getSetCookie().some((c) => c.startsWith("phr_d=")), false, "a pass works once");
  const cfg = await b("GET", "/api/config");
  assert.equal(cfg.body.publicUrl, `http://localhost:${P2}`, "candidates' links use the new address");
  assert.equal((await b("GET", "/api/auth/me")).status, 200, "the API answers where it is called");
  const cand = await browser(old).page("/careers");
  assert.equal(cand.status, 302, "a careers link sent before goes to the new address too");
  assert.equal((await fetch(cand.headers.get("location")!, { headers: { Accept: "text/html" } })).status, 200, "…and opens there");
  procs.pop()!.kill();
});
