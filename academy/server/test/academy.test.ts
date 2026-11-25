// Puriflow Academy, Phase 1: sign-up with the Academy number, username + PIN, lock-out, reset from HR, leavers,
// the signed HR link, and the database guards. Needs ACADEMY_TEST_DATABASE_URL (an empty database it may reset).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const url = process.env.ACADEMY_TEST_DATABASE_URL;
const SECRET = "test-link-secret-0123456789abcdef0123456789";
process.env.ACADEMY_LINK_SECRET = SECRET;

import { normaliseAcademyNumber, pinProblem, trackForRole, TRACKS, usernameProblem } from "../../../shared/academy.js";
import { hashResetCode, linkProblem, newAcademyNumber, newResetCode, signLink } from "../../../shared/server/academy-link.js";

let base = "";
let server: Server | undefined;
let q: (typeof import("../src/db.js"))["q"];

before(async () => {
  if (!url) return;
  const pg = (await import("pg")).default;
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query("drop schema public cascade; create schema public;");
  await c.end();
  const db = await import("../src/db.js");
  await db.connect(url, "");
  q = db.q;
  const { createApp } = await import("../src/app.js");
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.close();
  if (url) await (await import("../src/db.js")).db().end();
});

// ---- the HR side of the link, as HR will call it ----
async function link(method: string, path: string, payload?: unknown, secret = SECRET) {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const res = await fetch(base + path, { method, headers: { ...signLink(secret, method, path, body), ...(body ? { "content-type": "application/json" } : {}) }, body: body || undefined });
  return { status: res.status, data: (await res.json().catch(() => null)) as any };
}

// ---- a phone: keeps its own cookie ----
function phone() {
  let cookie = "";
  return async (method: string, path: string, payload?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return { status: res.status, data: (await res.json().catch(() => null)) as any };
  };
}

/** A drawn signature, as the signature box would send it. */
async function signaturePng() {
  const { Resvg } = await import("@resvg/resvg-js");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><path d="M10 80 C 60 10, 90 110, 140 50 S 220 30, 290 70" stroke="#0d2137" stroke-width="3" fill="none"/></svg>';
  return "data:image/png;base64," + Buffer.from(new Resvg(svg).render().asPng()).toString("base64");
}

const learner = (over: Record<string, unknown> = {}) => ({
  displayName: "Thandi Mokoena",
  track: "retail-administrator",
  branch: "Dainfern",
  startDate: "2026-11-01",
  status: "active",
  claimExpiresAt: new Date(Date.now() + 14 * 864e5).toISOString(),
  actor: "Owner",
  ...over,
});

test("rules: Academy numbers, usernames, PINs and the role mapping", () => {
  for (let i = 0; i < 200; i++) {
    const n = newAcademyNumber();
    assert.match(n, /^PA-[A-HJKMNP-Z2-9]{8}$/);
    assert.equal(normaliseAcademyNumber(n.toLowerCase().replace("-", " ")), n);
  }
  assert.equal(normaliseAcademyNumber("PA-0OIL1234"), null, "look-alike characters are never issued");
  assert.match(newResetCode(), /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(hashResetCode("abcd efgh"), hashResetCode("ABCD-EFGH"));

  assert.equal(usernameProblem("thandi.m"), null);
  assert.ok(usernameProblem("ab"));
  assert.ok(usernameProblem("has space"));
  assert.ok(usernameProblem("PA-7K3M9QX2"), "not the Academy number");
  assert.ok(usernameProblem("pa7k3m9qx2"));
  for (const ok of ["themba.t4", "themba42", "thembat2", "zanele.k", "pa.mokoena", "abcdefgh"]) assert.equal(usernameProblem(ok), null, `${ok} is an ordinary username`);

  assert.equal(pinProblem("river7"), null, "letters and numbers, 6 characters");
  assert.equal(pinProblem("Tide42!"), null);
  assert.match(pinProblem("ab12")!, /at least 6/);
  assert.match(pinProblem("123456")!, /runs|common/);
  assert.match(pinProblem("aaaaaa")!, /repeat/);
  assert.match(pinProblem("abcdef")!, /runs/);
  assert.match(pinProblem("qwerty")!, /common/);
  assert.match(pinProblem("thandi1", "thandi")!, /username/);
  assert.match(pinProblem("my pin1")!, /spaces/);

  assert.equal(trackForRole("driver"), "logistics");
  assert.equal(trackForRole("technician"), "technician");
  assert.equal(trackForRole("store-manager"), "operations-manager");
  assert.equal(trackForRole("sales-assistant"), "retail-administrator");
  assert.equal(trackForRole("marketing-manager"), "customer-service");
  assert.equal(TRACKS.length, 10);
  for (const t of TRACKS) assert.equal(t.focus.length, 4, t.id);
});

test("signed link: refuses tampering, old requests, replays and a missing secret", async () => {
  const path = "/link/learners/PA-7K3M9QX2";
  const body = JSON.stringify({ a: 1 });
  const h = signLink(SECRET, "PUT", path, body);
  const seen = new Set<string>();
  const once = async (n: string) => (seen.has(n) ? true : (seen.add(n), false));
  assert.equal(await linkProblem(SECRET, "PUT", path, h, body, once), null);
  assert.match((await linkProblem(SECRET, "PUT", path, h, body, once))!, /already used/);
  const h2 = signLink(SECRET, "PUT", path, body);
  assert.match((await linkProblem(SECRET, "PUT", path, h2, JSON.stringify({ a: 2 }), once))!, /signature/);
  assert.match((await linkProblem(SECRET, "PUT", "/link/learners/PA-AAAAAAAA", h2, body, once))!, /signature/);
  assert.match((await linkProblem("another-secret-0123456789abcdef0123456789", "PUT", path, h2, body, once))!, /signature/);
  const old = signLink(SECRET, "PUT", path, body, Date.now() - 6 * 60_000);
  assert.match((await linkProblem(SECRET, "PUT", path, old, body, once))!, /too old/);
  assert.match((await linkProblem("", "PUT", path, h2, body, once))!, /isn't set up/);
  assert.match((await linkProblem(SECRET, "PUT", path, {}, body, once))!, /Unsigned/);
});

test("HR invites, the employee signs up once, signs in, and sees their track", { skip: !url }, async () => {
  const n = newAcademyNumber();
  assert.equal((await link("PUT", `/link/learners/${n}`, learner(), "wrong-secret-0123456789abcdef0123456789")).status, 401);
  assert.equal((await link("PUT", `/link/learners/${n}`, learner())).status, 200);

  const p = phone();
  const check = await p("POST", "/api/auth/check-number", { academyNumber: n.toLowerCase() });
  assert.equal(check.status, 200);
  assert.equal(check.data.firstName, "Thandi");
  assert.equal(check.data.track, "Retail Administrator");
  assert.equal((await p("POST", "/api/auth/check-number", { academyNumber: "PA-2222AAAA" })).status, 404);

  assert.match((await p("POST", "/api/auth/signup", { academyNumber: n, username: "thandi", pin: "123456" })).data.error, /PIN/);
  const signed = await p("POST", "/api/auth/signup", { academyNumber: n, username: "Thandi.M", pin: "River7x" });
  assert.equal(signed.status, 200, JSON.stringify(signed.data));
  const me = await p("GET", "/api/me");
  assert.equal(me.data.learner.username, "Thandi.M");
  assert.equal(me.data.learner.track.title, "Retail Administrator");
  assert.equal(me.data.learner.onboarding, null);

  // the number works once
  const again = await phone()("POST", "/api/auth/signup", { academyNumber: n, username: "someone", pin: "Other99z" });
  assert.equal(again.status, 409);

  // username is unique regardless of case
  const n2 = newAcademyNumber();
  await link("PUT", `/link/learners/${n2}`, learner({ displayName: "Sipho Dube", track: "logistics" }));
  assert.equal((await phone()("POST", "/api/auth/signup", { academyNumber: n2, username: "thandi.m", pin: "Truck55r" })).status, 409);

  // nothing to learn until the confidentiality undertaking is signed
  assert.equal((await p("GET", "/api/learn/track")).status, 403);
  const { CONFIDENTIALITY } = await import("../../../shared/confidentiality.js");
  assert.equal((await p("GET", "/api/me")).data.learner.confidentiality.signedAt, null);
  const sig = await signaturePng();
  assert.equal((await p("POST", "/api/confidentiality", { version: CONFIDENTIALITY.version, fullName: "Thandi", signature: sig, agreed: true })).status, 400, "first name and surname");
  assert.equal((await p("POST", "/api/confidentiality", { version: CONFIDENTIALITY.version, fullName: "Thandi Mokoena", signature: "data:image/png;base64,AAAA", agreed: true })).status, 400, "a real signature");
  assert.equal((await p("POST", "/api/confidentiality", { version: "2020-01-01", fullName: "Thandi Mokoena", signature: sig, agreed: true })).status, 409, "the current version only");
  assert.equal((await p("POST", "/api/confidentiality", { version: CONFIDENTIALITY.version, fullName: "Thandi Mokoena", signature: sig, agreed: false })).status, 400, "must confirm");
  const ack = await p("POST", "/api/confidentiality", { version: CONFIDENTIALITY.version, fullName: "Thandi  Mokoena", signature: sig, agreed: true });
  assert.equal(ack.status, 200, JSON.stringify(ack.data));
  assert.ok((await p("GET", "/api/me")).data.learner.confidentiality.signedAt);
  const u = await link("GET", `/link/confidentiality/${n}`);
  assert.equal(u.data.fullName, "Thandi Mokoena");
  assert.match(u.data.text, /sole use/);
  assert.ok(Buffer.from(u.data.signaturePng, "base64").subarray(1, 4).toString() === "PNG");
  await assert.rejects(q("update confidentiality_acks set full_name = 'Someone else'"), /cannot be changed/);
  await assert.rejects(q("delete from confidentiality_acks"), /cannot be changed/);

  const map = await p("GET", "/api/learn/track");
  assert.equal(map.status, 200);
  assert.equal(map.data.milestones.length, 4);
  assert.deepEqual(map.data.milestones[0].sections.map((s: any) => s.label), ["Compass", "Ad-Min Log", "Crisis Room", "Proving Ground"]);
  assert.equal(map.data.total, 17);
  assert.ok(map.data.milestones.every((m: any) => m.sections.every((s: any) => s.state === "coming")), "no lessons published yet");

  assert.equal((await p("POST", "/api/me/onboarding", { state: "skipped" })).status, 200);
  assert.equal((await p("POST", "/api/me/onboarding", { state: "done" })).status, 200);
  await p("POST", "/api/me/onboarding", { state: "skipped" });
  assert.equal((await p("GET", "/api/me")).data.learner.onboarding, "done", "a replay that is skipped keeps done");

  await p("POST", "/api/auth/logout");
  assert.equal((await p("GET", "/api/me")).data.learner, null);
  assert.equal((await p("POST", "/api/auth/login", { username: "THANDI.M", pin: "River7x" })).status, 200);
  assert.equal((await p("GET", "/api/me")).data.learner.username, "Thandi.M");

  const prog = await link("GET", `/link/progress?numbers=${n},${n2}`);
  assert.equal(prog.status, 200);
  const byNo = Object.fromEntries(prog.data.learners.map((l: any) => [l.academyNumber, l]));
  assert.equal(byNo[n].state, "active");
  assert.ok(byNo[n].confidentialitySignedAt);
  assert.equal(byNo[n2].confidentialitySignedAt, null);
  assert.equal(byNo[n].onboarding, "done");
  assert.ok(byNo[n].lastActiveAt);
  assert.equal(byNo[n2].state, "invited");
});

test("five wrong PINs lock the account; a reset code from HR unlocks it and signs out every device", { skip: !url }, async () => {
  const n = newAcademyNumber();
  await link("PUT", `/link/learners/${n}`, learner({ displayName: "Lerato Khumalo", track: "technician" }));
  const a = phone();
  await a("POST", "/api/auth/signup", { academyNumber: n, username: "lerato", pin: "Filter88" });
  const b = phone();
  for (let i = 0; i < 4; i++) assert.equal((await b("POST", "/api/auth/login", { username: "lerato", pin: "wrong-" + i })).status, 401);
  const fifth = await b("POST", "/api/auth/login", { username: "lerato", pin: "wrong-5" });
  assert.equal(fifth.status, 423);
  assert.match(fifth.data.error, /15 minutes/);
  assert.equal((await b("POST", "/api/auth/login", { username: "lerato", pin: "Filter88" })).status, 423, "locked even with the right PIN");
  assert.equal((await link("GET", `/link/progress?numbers=${n}`)).data.learners[0].state, "locked");

  // the manager resets in HR: a code only HR saw, stored here as a hash
  const code = newResetCode();
  const r = await link("POST", `/link/learners/${n}/reset`, { resetHash: hashResetCode(code), expiresAt: new Date(Date.now() + 864e5).toISOString(), actor: "Owner" });
  assert.equal(r.status, 200);
  assert.equal((await a("GET", "/api/me")).data.learner, null, "the reset signed out the other phone");
  assert.equal((await b("POST", "/api/auth/reset", { username: "lerato", code: "WRON-GCOD", pin: "NewPin77" })).status, 400);
  const ok = await b("POST", "/api/auth/reset", { username: "lerato", code: code.toLowerCase(), pin: "Valve2026" });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await b("GET", "/api/me")).data.learner.username, "lerato");
  assert.equal((await b("POST", "/api/auth/reset", { username: "lerato", code, pin: "Again999x" })).status, 400, "the code works once");
  assert.equal((await phone()("POST", "/api/auth/login", { username: "lerato", pin: "Valve2026" })).status, 200);
});

test("leavers lose access at once; expired and withdrawn invitations", { skip: !url }, async () => {
  const n = newAcademyNumber();
  await link("PUT", `/link/learners/${n}`, learner({ displayName: "Musa Nkosi", track: "logistics" }));
  const p = phone();
  await p("POST", "/api/auth/signup", { academyNumber: n, username: "musa", pin: "Route66x" });
  assert.ok((await p("GET", "/api/me")).data.learner);
  assert.equal((await link("PUT", `/link/learners/${n}`, learner({ displayName: "Musa Nkosi", track: "logistics", status: "left", claimExpiresAt: null }))).status, 200);
  assert.equal((await p("GET", "/api/me")).data.learner, null);
  assert.equal((await phone()("POST", "/api/auth/login", { username: "musa", pin: "Route66x" })).status, 401);
  assert.equal((await link("GET", `/link/progress?numbers=${n}`)).data.learners[0].state, "left");
  assert.equal((await link("DELETE", `/link/learners/${n}`)).status, 409, "a used number can't be withdrawn");

  const e = newAcademyNumber();
  await link("PUT", `/link/learners/${e}`, learner({ claimExpiresAt: new Date(Date.now() - 1000).toISOString() }));
  assert.equal((await phone()("POST", "/api/auth/check-number", { academyNumber: e })).status, 410);
  assert.equal((await link("GET", `/link/progress?numbers=${e}`)).data.learners[0].state, "expired");
  assert.equal((await link("DELETE", `/link/learners/${e}`)).status, 200);
  assert.equal((await phone()("POST", "/api/auth/check-number", { academyNumber: e })).status, 404);

  assert.equal((await link("PUT", `/link/learners/${newAcademyNumber()}`, learner({ track: "astronaut" }))).status, 400);
});

test("requests from other sites are refused; the link refuses a replay", { skip: !url }, async () => {
  const res = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" }, body: "{}" });
  assert.equal(res.status, 403);
  const path = "/link/ping";
  const h = signLink(SECRET, "GET", path);
  assert.equal((await fetch(base + path, { headers: h })).status, 200);
  assert.equal((await fetch(base + path, { headers: h })).status, 401);
});

test("database guards: approved lessons are frozen, logs are append-only", { skip: !url }, async () => {
  const ins = await q<{ id: number }>(
    `insert into lesson_versions (lesson_id, version, content_hash, tracks, milestone, section, title, body)
     values ('w1-water', 1, 'h1', '{all}', 0, 'foundations', 'Water as a substance', '[]') returning id`,
  );
  const id = ins.rows[0]!.id;
  await assert.rejects(q("update lesson_versions set state = 'published' where id = $1", [id]), /cannot go from draft to published/);
  await q("update lesson_versions set state = 'in_review' where id = $1", [id]);
  await assert.rejects(q("update lesson_versions set state = 'approved' where id = $1", [id]), /approver/);
  await q("update lesson_versions set state = 'approved', approved_by = 'Owner', approved_at = now() where id = $1", [id]);
  await assert.rejects(q("update lesson_versions set title = 'Changed' where id = $1", [id]), /cannot be changed/);
  await assert.rejects(q("delete from lesson_versions where id = $1", [id]), /Only a draft/);
  await q("update lesson_versions set state = 'published', published_at = now() where id = $1", [id]);
  await q(`insert into lesson_versions (lesson_id, version, content_hash, tracks, milestone, section, title, body, state, approved_by, approved_at)
           values ('w1-water', 2, 'h2', '{all}', 0, 'foundations', 'Water as a substance', '[]', 'draft', null, null)`);
  await assert.rejects(
    q("update lesson_versions set state = 'in_review' where lesson_id = 'w1-water' and version = 2").then(() =>
      q("update lesson_versions set state = 'approved', approved_by = 'Owner', approved_at = now() where lesson_id = 'w1-water' and version = 2"),
    ).then(() => q("update lesson_versions set state = 'published' where lesson_id = 'w1-water' and version = 2")),
    /duplicate key|one_published/,
    "only one published version per lesson",
  );
  await assert.rejects(q("update audit_log set action = 'x'"), /cannot be changed/);
  await assert.rejects(q("delete from audit_log"), /cannot be changed/);
});
