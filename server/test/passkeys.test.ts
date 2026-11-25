// Passkeys instead of the authorisation code (the owner, 7 Nov 2026: "add passkey so I don't have to always type the
// authorization code"). A software authenticator (P-256, the browser's own format) adds a passkey and signs with it, so
// the real checks run: user verification required, the challenge used once, the signature, the counter, the proof good
// for one action by the same login. Needs PASSKEYS_TEST_DATABASE_URL: a scratch database whose name ends in _test.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";
import { sessionMiddleware, type Role } from "../src/auth.js";
import { config } from "../src/config.js";
import { errorHandler } from "../src/http.js";
import { jarOf } from "./cookies.js";

const DB_URL = process.env.PASSKEYS_TEST_DATABASE_URL ?? "";
const dbReady = /_test(\?|$)/.test(DB_URL);

/* ── A software authenticator ── */
const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
const sha256 = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest();
const u16 = (n: number) => Buffer.from([n >> 8, n & 255]);
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
function cbor(v: unknown): Buffer {
  const head = (major: number, n: number) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
    return Buffer.concat([Buffer.from([(major << 5) | 26]), u32(n)]);
  };
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") {
    const b = Buffer.from(v);
    return Buffer.concat([head(3, b.length), b]);
  }
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error("cbor: unsupported");
}
class Authenticator {
  keys = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  credId = crypto.randomBytes(32);
  counter = 0;
  constructor(readonly rpID: string, readonly origin: string) {}
  register(challenge: string, { userVerified = true } = {}) {
    const jwk = this.keys.publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
    const flags = 0x01 | 0x40 | (userVerified ? 0x04 : 0); // present, attested credential data, verified
    const authData = Buffer.concat([sha256(this.rpID), Buffer.from([flags]), u32(this.counter), Buffer.alloc(16), u16(this.credId.length), this.credId, cose]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin: this.origin, crossOrigin: false }));
    const att = cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: "public-key",
      response: { clientDataJSON: b64u(clientData), attestationObject: b64u(att), transports: ["internal"] },
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    };
  }
  sign(challenge: string, { userVerified = true, tamper = false } = {}) {
    this.counter += 1;
    const authData = Buffer.concat([sha256(this.rpID), Buffer.from([0x01 | (userVerified ? 0x04 : 0)]), u32(this.counter)]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: this.origin, crossOrigin: false }));
    const signed = Buffer.concat([authData, sha256(clientData)]);
    const signature = crypto.sign("sha256", tamper ? Buffer.concat([signed, Buffer.from("x")]) : signed, this.keys.privateKey);
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: "public-key",
      response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(signature) },
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    };
  }
}

describe("passkeys in place of the authorisation code", { skip: dbReady ? false : "set PASSKEYS_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let base = "";
  let server: import("node:http").Server;
  let db: typeof import("../src/db.js");
  let key: Authenticator;
  const ids: Record<string, number> = {};
  const jars: Record<string, string> = {};
  const PASSWORD = "Pass12345word";
  const call = async (who: string | null, method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, {
      method,
      headers: { ...(who ? { cookie: jars[who] } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: Record<string, any> | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: r.status, json, jar: jarOf(r) };
  };
  const audits = async (action: string) => Number((await db.one<{ n: number }>("select count(*)::int as n from audit_log where action = $1", [action]))!.n);
  const proof = async (who = "sm", a = key) => {
    const o = await call(who, "POST", "/api/passkeys/authorise/options", {});
    assert.equal(o.status, 200);
    const v = await call(who, "POST", "/api/passkeys/authorise/verify", { response: a.sign(o.json!.challenge) });
    assert.equal(v.status, 200, JSON.stringify(v.json));
    return v.json!.proof as string;
  };

  before(async () => {
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    await db.connect();
    const { hashPassword } = await import("../src/auth.js");
    const { authRouter, usersRouter } = await import("../src/routes/auth.js");
    const { passkeysRouter } = await import("../src/routes/passkeys.js");
    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    app.use(sessionMiddleware);
    app.use("/api/auth", authRouter);
    app.use("/api/users", usersRouter);
    app.use("/api/passkeys", passkeysRouter);
    app.use(errorHandler);
    server = app.listen(0);
    const port = (server.address() as AddressInfo).port;
    base = `http://localhost:${port}`;
    key = new Authenticator("localhost", base);
    const hash = await hashPassword(PASSWORD);
    for (const [who, role] of [["sm", "senior_manager"], ["sm2", "senior_manager"], ["hr", "hr_manager"], ["iv", "interviewer"]] as [string, Role][]) {
      ids[who] = (await db.one("insert into users (email, name, role, password_hash) values ($1, $2, $3, $4) returning id", [`${who}@puriflow.test`, `Test ${who}`, role, hash]))!.id;
      const r = await call(null, "POST", "/api/auth/login", { email: `${who}@puriflow.test`, password: PASSWORD });
      assert.equal(r.status, 200, `login ${who}`);
      jars[who] = r.jar;
    }
    await db.q("update users set is_owner = (id = $1)", [ids.sm]);
  });
  after(async () => {
    server?.close();
    await db?.db().end();
  });

  test("adding a passkey asks for the authorisation code once, and the device's own check", async () => {
    assert.match((await call("sm", "POST", "/api/passkeys/register/options", {})).json!.error, /authorisation code/);
    assert.equal((await call("sm", "POST", "/api/passkeys/register/options", { code: "99999" })).status, 403);
    // without the person's fingerprint, face or PIN (user verification), it isn't added
    let o = await call("sm", "POST", "/api/passkeys/register/options", { code: "13100" });
    assert.equal(o.status, 200);
    assert.equal(o.json!.rp.id, "localhost");
    assert.equal(o.json!.authenticatorSelection.userVerification, "required");
    const unverified = await call("sm", "POST", "/api/passkeys/register/verify", { response: key.register(o.json!.challenge, { userVerified: false }), name: "Windows · Chrome" });
    assert.equal(unverified.status, 400);
    // the challenge is used up: the same response can't be sent again
    o = await call("sm", "POST", "/api/passkeys/register/options", { code: "13100" });
    const added = await call("sm", "POST", "/api/passkeys/register/verify", { response: key.register(o.json!.challenge), name: "Windows · Chrome" });
    assert.equal(added.status, 200, JSON.stringify(added.json));
    assert.equal((await call("sm", "POST", "/api/passkeys/register/verify", { response: key.register(o.json!.challenge), name: "Again" })).status, 400);
    const list = await call("sm", "GET", "/api/passkeys");
    assert.deepEqual(
      list.json!.passkeys.map((p: { name: string; here: boolean }) => [p.name, p.here]),
      [["Windows · Chrome", true]],
    );
    assert.equal(await audits("passkey.added"), 1);
    // only the public key is kept
    const row = await db.one<{ public_key: Buffer }>("select public_key from passkeys where user_id = $1", [ids.sm]);
    assert.ok(row!.public_key.length > 60 && row!.public_key.length < 120);
  });

  test("the passkey stands in for the code on a password reset, once", async () => {
    const p = await proof();
    const reset = await call("sm", "POST", `/api/users/${ids.iv}/reset-password`, { proof: p });
    assert.equal(reset.status, 200, JSON.stringify(reset.json));
    assert.ok(reset.json!.tempPassword);
    // the proof is good for one action only
    const again = await call("sm", "POST", `/api/users/${ids.iv}/reset-password`, { proof: p });
    assert.equal(again.status, 403);
    assert.match(again.json!.error, /passkey/);
    // and the code still works without a passkey
    assert.equal((await call("sm", "POST", `/api/users/${ids.iv}/reset-password`, { code: "13100" })).status, 200);
    const used = await db.one<{ last_used_at: string | null; counter: string }>("select last_used_at, counter from passkeys where user_id = $1", [ids.sm]);
    assert.ok(used!.last_used_at);
    assert.equal(Number(used!.counter), key.counter);
  });

  test("Senior Manager and Director changes take the passkey too", async () => {
    const made = await call("sm", "POST", "/api/users", { firstName: "New", surname: "Director", email: "newdir@puriflow.test", role: "director", proof: await proof() });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    const off = await call("sm", "PATCH", `/api/users/${made.json!.id}`, { active: false, proof: await proof() });
    assert.equal(off.status, 200, JSON.stringify(off.json));
    assert.equal((await db.one<{ active: boolean }>("select active from users where id = $1", [made.json!.id]))!.active, false);
  });

  test("a bad signature, a missing fingerprint or someone else's passkey gives no proof", async () => {
    let o = await call("sm", "POST", "/api/passkeys/authorise/options", {});
    assert.equal((await call("sm", "POST", "/api/passkeys/authorise/verify", { response: key.sign(o.json!.challenge, { tamper: true }) })).status, 403);
    o = await call("sm", "POST", "/api/passkeys/authorise/options", {});
    assert.equal((await call("sm", "POST", "/api/passkeys/authorise/verify", { response: key.sign(o.json!.challenge, { userVerified: false }) })).status, 403);
    // a stranger's authenticator
    const other = new Authenticator("localhost", base);
    o = await call("sm", "POST", "/api/passkeys/authorise/options", {});
    assert.equal((await call("sm", "POST", "/api/passkeys/authorise/verify", { response: other.sign(o.json!.challenge) })).status, 403);
    // sm's passkey answering sm2's challenge isn't sm2's
    o = await call("sm2", "POST", "/api/passkeys/authorise/options", {});
    assert.deepEqual(o.json, { none: true });
    // a proof given to one login is no good to another
    const p = await proof();
    const theirs = await call("sm2", "POST", `/api/users/${ids.iv}/reset-password`, { proof: p });
    assert.equal(theirs.status, 403);
    // a reply to an old challenge is refused
    o = await call("sm", "POST", "/api/passkeys/authorise/options", {});
    const stale = key.sign("not-the-challenge");
    assert.equal((await call("sm", "POST", "/api/passkeys/authorise/verify", { response: stale })).status, 403);
  });

  test("passkeys are for those who manage logins, and each removes only their own", async () => {
    // (the interviewer was signed out by the password resets above: an HR Manager doesn't manage logins either)
    assert.equal((await call("hr", "GET", "/api/passkeys")).status, 403);
    assert.equal((await call("hr", "POST", "/api/passkeys/authorise/options", {})).status, 403);
    assert.equal((await call("hr", "POST", "/api/passkeys/register/options", { code: "13100" })).status, 403);
    const mine = (await call("sm", "GET", "/api/passkeys")).json!.passkeys[0];
    assert.equal((await call("sm2", "DELETE", `/api/passkeys/${mine.id}`)).status, 404);
    assert.equal((await call("sm", "DELETE", `/api/passkeys/${mine.id}`)).status, 200);
    assert.equal((await call("sm", "GET", "/api/passkeys")).json!.passkeys.length, 0);
    assert.equal(await audits("passkey.removed"), 1);
    assert.deepEqual((await call("sm", "POST", "/api/passkeys/authorise/options", {})).json, { none: true });
  });
});
