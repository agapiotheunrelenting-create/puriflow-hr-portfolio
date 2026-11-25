// Test integrity (the owner, 19 Oct 2026): one window on one device, a second window turned away (noted the first
// time, a warning after that), HR letting a test move device, giving back minutes, notices on the candidate's screen,
// text that wasn't typed (the test ends, HR decides), the three interview questions, and fairness for honest
// candidates: events sent twice count once, a crashed window isn't a second window, answers kept offline at the end
// still count. Run: npm test. The database part runs only when INTEGRITY_TEST_DATABASE_URL points at a scratch
// database whose name ends in _test (it is wiped).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";
import { STANDARD_BLUEPRINT, type Paper, type QuestionBody } from "../../shared/assess.js";
import { openedFrom, openings, uaLabel } from "../../shared/integrity.js";
import { insertedLength, judgeInput } from "../../web/src/test/guard.js";
import { instantiate } from "../src/assess/paper.js";
import { interviewCheck } from "../src/assess/integrity.js";
import { lateSaveAllowed } from "../src/routes/test.js";
import { config } from "../src/config.js";
import { errorHandler } from "../src/http.js";
import { sessionMiddleware, requireUser, type Role } from "../src/auth.js";
import { jarOf } from "./cookies.js";

// ---------------------------------------------------------------- the rules on their own

test("typing is fine; undo, redo and a held key are too; bursts and text from software are not", () => {
  const at = 1_000_000;
  const typed = { trusted: true, recent: [], now: at };
  assert.equal(judgeInput({ ...typed, inserted: 1 }), "ok");
  assert.equal(judgeInput({ ...typed, inserted: 25 }), "ok");
  assert.equal(judgeInput({ ...typed, inserted: 26 }), "burst", "more than 25 characters at once no keyboard makes");
  assert.equal(judgeInput({ ...typed, inserted: 100 }), "injected", "a paragraph at once");
  assert.equal(judgeInput({ ...typed, inserted: 400, inputType: "historyUndo" }), "ok", "undo brings back the candidate's own words");
  assert.equal(judgeInput({ ...typed, inserted: 400, inputType: "historyRedo" }), "ok");
  assert.equal(judgeInput({ inserted: 20, trusted: false, recent: [], now: at }), "injected", "written by a script");
  assert.equal(judgeInput({ inserted: 19, trusted: false, recent: [], now: at }), "ok");
  // faster than anyone types: 70 characters in two seconds
  const quick = Array.from({ length: 14 }, (_, i) => ({ at: at - 1900 + i * 100, n: 5 }));
  assert.equal(judgeInput({ ...typed, inserted: 2, recent: quick }), "injected");
  assert.equal(judgeInput({ ...typed, inserted: 2, recent: quick, repeat: true }), "ok", "a held-down key repeats one character at a time");
  const human = Array.from({ length: 20 }, (_, i) => ({ at: at - 1900 + i * 95, n: 1 }));
  assert.equal(judgeInput({ ...typed, inserted: 1, recent: human }), "ok", "a fast typist is not a machine");
  assert.equal(insertedLength("Hello world", "Hello big world"), 4);
  assert.equal(insertedLength("abc", "abc"), 0);
  assert.equal(insertedLength("abc", "ab"), 0);
  assert.equal(insertedLength("", "x".repeat(120)), 120);
  assert.equal(insertedLength("aaaa", "aaaaaa"), 2);
});

test("where a test was opened: device, network, and what differs from the start", () => {
  const ua = (b: string) => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ${b} Safari/537.36`;
  assert.equal(uaLabel(ua("Chrome/129.0")), "Chrome on Windows");
  assert.equal(uaLabel(ua("Chrome/129.0 Edg/129.0")), "Edge on Windows");
  assert.equal(uaLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:131.0) Gecko/20100101 Firefox/131.0"), "Firefox on Mac");
  assert.equal(uaLabel(""), "");
  const ev = (kind: string, detail: Record<string, unknown>) => ({ at: "2026-10-19T08:00:00Z", kind, severity: "info", detail });
  const events = [
    ev("started", { ip: "1.1.1.1", ua: ua("Chrome/129.0"), dev: "aaaa" }),
    ev("tab_hidden", {}),
    ev("second_window", { ip: "1.1.1.1", ua: ua("Chrome/129.0"), dev: "aaaa" }),
    ev("other_device", { ip: "2.2.2.2", ua: ua("Chrome/129.0 Edg/129.0"), dev: "bbbb" }),
  ];
  const o = openings(events);
  assert.equal(o.length, 3, "only openings");
  assert.deepEqual(
    o.map((x) => [x.kind, x.otherDevice, x.otherNetwork]),
    [
      ["started", false, false],
      ["second_window", false, false],
      ["other_device", true, true],
    ],
  );
  assert.deepEqual(openedFrom(events), { devices: 2, networks: 2 });
  // tests started before this change recorded only the IP at the start, and the browser on a re-open
  const old = [ev("started", { ip: "1.1.1.1" }), ev("resumed", { ip: "3.3.3.3", ua: ua("Chrome/129.0") }), ev("resumed", { ip: "1.1.1.1", ua: ua("Chrome/129.0") })];
  assert.deepEqual(
    openings(old).map((x) => x.otherNetwork),
    [false, true, false],
  );
});

const mcq = (key: string): QuestionBody => ({
  key,
  roles: ["test-role"],
  section: "quick",
  type: "mcq",
  topic: "Customer",
  difficulty: 1,
  competency: "Customer service",
  prompt: `Question ${key}`,
  options: [{ text: "Right", correct: true }, { text: "Wrong" }, { text: "Also wrong" }],
});
const long = (key: string): QuestionBody => ({
  key,
  roles: ["test-role"],
  section: "scenario",
  type: "long",
  topic: "Scenario",
  difficulty: 2,
  competency: "Problem solving",
  prompt: `Scenario ${key}`,
  marks: 6,
  modelAnswer: "Phone the customers first.",
  lookFors: ["Phones the customers", "Hires transport"],
});
function paper(): Paper {
  const bodies = [mcq("m1"), mcq("m2"), mcq("m3"), long("l1"), long("l2")];
  return {
    items: bodies.map((b, i) => instantiate(200 + i, b, 2000 + i)),
    sections: STANDARD_BLUEPRINT.sections.filter((s) => s.section === "quick" || s.section === "scenario").map((s) => ({ ...s, count: s.section === "quick" ? 3 : 2 })),
    drawnAt: new Date().toISOString(),
  };
}

test("three questions to ask at the interview: ones they got right, written answers first, the same every time", () => {
  const p = paper();
  const marking = {
    0: { auto: { marks: 1, max: 1, correct: true } },
    1: { auto: { marks: 0, max: 1, correct: false } },
    2: { auto: { marks: 1, max: 1, correct: true } },
    3: { manual: { marks: 5, source: "staff" as const } },
    4: { manual: { marks: 2, source: "staff" as const } },
  };
  const picked = interviewCheck(p, marking, 42);
  assert.equal(picked.length, 3);
  assert.ok(picked.includes(3), "the well-answered scenario is asked about");
  assert.ok(!picked.includes(1) && !picked.includes(4), "never a wrong answer or a weak one");
  assert.deepEqual(interviewCheck(p, marking, 42), picked, "the same three each time");
  assert.deepEqual(interviewCheck(p, {}, 42), [], "nothing right, nothing to ask");
});

test("answers kept offline at the end count when they were given in time and arrive within the hours allowed", () => {
  const deadline = new Date("2026-10-19T10:00:00Z");
  const at = (min: number) => new Date(deadline.getTime() + min * 60_000);
  assert.ok(lateSaveAllowed(deadline, at(90), at(-2).toISOString(), true));
  assert.ok(!lateSaveAllowed(deadline, at(90), at(-2).toISOString(), false), "only an answer the page says waited offline");
  assert.ok(!lateSaveAllowed(deadline, at(90), at(1).toISOString(), true), "given after the time was up");
  assert.ok(!lateSaveAllowed(deadline, at(4 * 60), at(-2).toISOString(), true), "back too late");
  assert.ok(!lateSaveAllowed(deadline, at(5), undefined, true));
});

// ---------------------------------------------------------------- against the database

const DB_URL = process.env.INTEGRITY_TEST_DATABASE_URL ?? "";
const dbReady = /_test(\?|$)/.test(DB_URL);

describe("with a database", { skip: dbReady ? false : "set INTEGRITY_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let base = "";
  let server: import("node:http").Server;
  let db: typeof import("../src/db.js");
  let sweep: typeof import("../src/assess/attempts.js").sweep;
  let hrJar = "";
  let seniorJar = "";
  let roleId = 0;
  const PASSWORD = "Pass12345word";

  type Res = { status: number; json: Record<string, any> | null; cookie: string | null };
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> => {
    const r = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: Record<string, any> | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: r.status, json, cookie: r.headers.get("set-cookie"), jar: jarOf(r) };
  };

  /** A browser: its own device cookie, and a test token once it holds the test. */
  class Browser {
    jar = "";
    token = "";
    constructor(public win = Math.random().toString(36).slice(2)) {}
    async send(method: string, path: string, body?: unknown) {
      const r = await call(method, path, body, { ...(this.jar ? { cookie: this.jar } : {}), ...(this.token ? { "x-test-token": this.token } : {}) });
      const c = r.cookie?.match(/phr_tdev=[^;]+/)?.[0];
      if (c) this.jar = c;
      return r;
    }
    window() {
      const b = new Browser();
      b.jar = this.jar;
      return b;
    }
    lookup(code: string, probe = false) {
      return this.send("POST", "/api/test/lookup", { code, win: this.win, ...(probe ? { probe } : {}) });
    }
    async begin(code: string) {
      const r = await this.send("POST", "/api/test/begin", {
        code,
        win: this.win,
        consent: true,
        details: { firstName: "Lerato", lastName: "Dube", phone: "0821234567" },
        client: { ua: "test" },
      });
      if (r.json?.token) this.token = r.json.token;
      return r;
    }
    beat(body: Record<string, unknown> = {}) {
      return this.send("POST", "/api/test/heartbeat", body);
    }
  }

  const ok = (r: Res) => assert.equal(r.status, 200, JSON.stringify(r.json));
  const hr = (method: string, path: string, body?: unknown, jar = hrJar) => call(method, path, body, { cookie: jar });
  const attempt = (id: number) => db.one<Record<string, any>>("select * from attempts where id = $1", [id]).then((a) => a!);
  const events = (id: number, kind?: string) =>
    db.q<{ kind: string; severity: string; detail: Record<string, any> }>(`select kind, severity, detail from attempt_events where attempt_id = $1 ${kind ? "and kind = $2" : ""} order by id`, kind ? [id, kind] : [id]).then((r) => r.rows);

  let n = 0;
  async function newTest(minutes = 60) {
    n++;
    const cand = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, role_id, stage) values ('Lerato','Dube','0821234567',$1,'assessment_sent') returning id", [roleId]))!.id;
    const code = `TS${String(n).padStart(2, "0")}-QQ${String(n).padStart(2, "0")}`;
    const id = (await db.one<{ id: number }>(
      `insert into attempts (candidate_id, role_id, code, mode, seed, duration_min, blueprint, paper, expires_at, sent_at)
       values ($1,$2,$3,'remote',7,$4,$5,$6, now() + interval '2 days', now()) returning id`,
      [cand, roleId, code, minutes, JSON.stringify(STANDARD_BLUEPRINT), JSON.stringify(paper())],
    ))!.id;
    return { id, code, cand };
  }

  before(async () => {
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    await db.connect();
    ({ sweep } = await import("../src/assess/attempts.js"));
    const { hashPassword } = await import("../src/auth.js");
    const { authRouter } = await import("../src/routes/auth.js");
    const { testRouter } = await import("../src/routes/test.js");
    const { attemptsRouter } = await import("../src/routes/attempts.js");

    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    app.use(sessionMiddleware);
    app.use("/api/auth", authRouter);
    app.use("/api/test", testRouter);
    app.use("/api", requireUser, attemptsRouter);
    app.use(errorHandler);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const hash = await hashPassword(PASSWORD);
    for (const role of ["hr_manager", "director"] as Role[]) {
      await db.q("insert into users (email, name, role, password_hash) values ($1, $2, $3, $4)", [`${role}@puriflow.test`, `Test ${role}`, role, hash]);
      const r = await call("POST", "/api/auth/login", { email: `${role}@puriflow.test`, password: PASSWORD });
      assert.equal(r.status, 200, `login ${role}`);
      if (role === "hr_manager") hrJar = r.jar;
      else seniorJar = r.jar;
    }
    roleId = (await db.one<{ id: number }>("insert into job_roles (slug, title, blueprint) values ('test-role','Retail Administrator',$1) returning id", [JSON.stringify(STANDARD_BLUEPRINT)]))!.id;
  });

  after(async () => {
    server?.close();
    await db?.close?.();
  });

  test("a second window on the same device is turned away while the first is open: noted once, a warning after that", async () => {
    const t = await newTest();
    const first = new Browser();
    ok(await first.lookup(t.code));
    ok(await first.begin(t.code));
    assert.ok(first.token);
    ok(await first.send("GET", "/api/test/state"));

    // the link opened again in another tab: a blank screen, no questions and no personal details
    const second = first.window();
    const l = await second.lookup(t.code);
    ok(l);
    assert.equal(l.json!.blocked, "window");
    assert.equal(l.json!.candidate, undefined);
    const b = await second.begin(t.code);
    ok(b);
    assert.deepEqual(b.json, { blocked: "window" }, "Start in the second tab doesn't take the test");
    // recorded once for that window, and only counted once the first window shows it is still open
    let ev = await events(t.id, "second_window");
    assert.equal(ev.length, 1);
    assert.equal(ev[0]!.detail.pending, true);
    assert.equal((await attempt(t.id)).violation_count, 0);
    const hb = await first.beat({ cur: 2, away: false, fs: true });
    ok(hb);
    ev = await events(t.id, "second_window");
    assert.equal(ev[0]!.severity, "minor", "the first time is a note");
    assert.equal(ev[0]!.detail.pending, undefined);
    assert.equal((await attempt(t.id)).violation_count, 0);
    // checking back while it waits records nothing more
    ok(await second.lookup(t.code, true));
    ok(await second.lookup(t.code, true));
    assert.equal((await events(t.id, "second_window")).length, 1);

    // another window a while later: a warning
    await db.q("update attempt_events set at = at - interval '5 minutes' where attempt_id = $1", [t.id]);
    const third = first.window();
    assert.equal((await third.lookup(t.code)).json!.blocked, "window");
    const hb2 = await first.beat({ cur: 2 });
    ok(hb2);
    assert.equal(hb2.json!.violations, 1);
    assert.equal(hb2.json!.strike, "second_window");
    assert.equal((await events(t.id, "second_window")).at(-1)!.severity, "major");
    // the first window kept the test throughout
    assert.equal((await first.send("GET", "/api/test/state")).status, 200);
  });

  test("a window that crashed isn't a second window: the next one opens the test, with one warning for re-opening", async () => {
    const t = await newTest();
    const first = new Browser();
    ok(await first.begin(t.code));
    ok(await first.send("GET", "/api/test/state"));
    // a new window a moment after the crash: turned away while the first still looks open
    const next = first.window();
    assert.equal((await next.lookup(t.code)).json!.blocked, "window");
    // the crashed window never speaks again; after a minute the new one can continue
    await db.q("update attempts set token_seen_at = now() - interval '2 minutes' where id = $1", [t.id]);
    const probe = await next.lookup(t.code, true);
    assert.equal(probe.json!.blocked, null);
    assert.ok(probe.json!.candidate, "the details step is filled in again");
    const r = await next.begin(t.code);
    ok(r);
    assert.ok(r.json!.token && r.json!.resumed);
    const a = await attempt(t.id);
    assert.equal(a.violation_count, 1, "re-opening is one warning, the window turned away isn't another");
    assert.equal(a.blocked_count, 0);
    const ev = await events(t.id, "second_window");
    assert.equal(ev[0]!.detail.counted, false);
    assert.equal((await first.beat()).status, 401, "the old window is told the test continues elsewhere");
  });

  test("closing the window frees the test at once on the same device", async () => {
    const t = await newTest();
    const first = new Browser();
    ok(await first.begin(t.code));
    ok(await first.send("GET", "/api/test/state"));
    ok(await first.send("POST", "/api/test/release", { token: first.token }));
    const next = first.window();
    assert.equal((await next.lookup(t.code)).json!.blocked, null);
    ok(await next.begin(t.code));
    assert.equal((await attempt(t.id)).violation_count, 1);
  });

  test("Start pressed twice (or a retried request) before the test is used is not held against anyone", async () => {
    const t = await newTest();
    const b = new Browser();
    ok(await b.begin(t.code));
    const again = await b.begin(t.code);
    ok(again);
    assert.ok(again.json!.token);
    assert.equal((await attempt(t.id)).violation_count, 0);
    assert.equal((await events(t.id, "double_start")).length, 1);
  });

  test("another device is turned away until HR allows it; then the test moves, with no warning", async () => {
    const t = await newTest();
    const laptop = new Browser();
    ok(await laptop.begin(t.code));
    ok(await laptop.send("GET", "/api/test/state"));
    const other = new Browser();
    const l = await other.lookup(t.code);
    assert.equal(l.json!.blocked, "device");
    assert.equal(l.json!.candidate, undefined);
    assert.deepEqual((await other.begin(t.code)).json, { blocked: "device" });
    const ev = await events(t.id, "other_device");
    assert.equal(ev.length, 1, "one entry for that device, however often it tries");
    assert.equal(ev[0]!.severity, "minor");
    assert.equal(ev[0]!.detail.first, true);
    // the laptop died: HR allows another device
    ok(await hr("POST", `/api/attempts/${t.id}/allow-device`));
    const free = await other.lookup(t.code, true);
    assert.equal(free.json!.blocked, null);
    assert.equal(free.json!.allowed, true);
    const r = await other.begin(t.code);
    ok(r);
    assert.ok(r.json!.token);
    const a = await attempt(t.id);
    assert.equal(a.violation_count, 0, "a move HR allowed is not a warning");
    assert.equal(a.device_allowed_until, null, "allowed once");
    assert.equal((await events(t.id, "device_moved")).length, 1);
    assert.equal((await laptop.beat()).status, 401);
    // and now the laptop is the other device
    assert.equal((await laptop.window().lookup(t.code)).json!.blocked, "device");
  });

  test("a second window and another device are each noted the first time, not counted against each other", async () => {
    const t = await newTest();
    const main = new Browser();
    ok(await main.begin(t.code));
    ok(await main.send("GET", "/api/test/state"));
    assert.equal((await main.window().lookup(t.code)).json!.blocked, "window");
    assert.equal((await new Browser().lookup(t.code)).json!.blocked, "device");
    ok(await main.beat());
    const a = await attempt(t.id);
    assert.equal(a.violation_count, 0);
    assert.deepEqual(
      (await events(t.id)).filter((e) => e.kind === "second_window" || e.kind === "other_device").map((e) => [e.kind, e.severity]),
      [
        ["second_window", "minor"],
        ["other_device", "minor"],
      ],
    );
  });

  test("warnings from second windows and devices reach the limit like any other", async () => {
    const t = await newTest();
    const main = new Browser();
    ok(await main.begin(t.code));
    ok(await main.send("GET", "/api/test/state"));
    for (let i = 0; i < 4; i++) {
      const r = await new Browser().lookup(t.code);
      if (r.status === 410) break;
      assert.equal(r.json!.blocked, "device");
    }
    const a = await attempt(t.id);
    assert.equal(a.status, "submitted");
    assert.equal(a.submit_reason, "violations");
    assert.equal(a.violation_count, 3, "the first device was a note, the next three were warnings");
  });

  test("an event sent twice (its reply was lost) is stored and counted once", async () => {
    const t = await newTest();
    const b = new Browser();
    ok(await b.begin(t.code));
    const batch = { events: [{ id: "ev-1", kind: "tab_hidden", at: new Date().toISOString() }] };
    const r1 = await b.send("POST", "/api/test/events", batch);
    const r2 = await b.send("POST", "/api/test/events", batch);
    assert.equal(r1.json!.violations, 1);
    assert.equal(r2.json!.violations, 1);
    assert.equal((await events(t.id, "tab_hidden")).length, 1);
    // a repeat while still away, and a blip under a second, are recorded but never counted
    const r3 = await b.send("POST", "/api/test/events", { events: [{ id: "ev-2", kind: "repeat_window_blur" }, { id: "ev-3", kind: "away_blip", detail: { ms: 300 } }] });
    assert.equal(r3.json!.violations, 1);
  });

  test("text that wasn't typed ends the test; HR checks it, then disqualifies or clears", async () => {
    const t = await newTest();
    const b = new Browser();
    ok(await b.begin(t.code));
    ok(await b.send("PUT", "/api/test/answer", { qidx: 3, shown: true, response: { text: "x".repeat(300) } }));
    const r = await b.send("POST", "/api/test/events", { events: [{ id: "inj-1", kind: "text_injected", detail: { q: 4, chars: 300, how: "block" } }] });
    ok(r);
    assert.equal(r.json!.submitted, true);
    assert.equal(r.json!.reason, "flagged");
    let a = await attempt(t.id);
    assert.equal(a.status, "submitted");
    assert.equal(a.submit_reason, "flagged");
    assert.equal(a.integrity_check.q, 4);
    // nothing is confirmed before HR has looked
    const blocked = await hr("POST", `/api/attempts/${t.id}/confirm`, { outcome: "passed" });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.json));
    const detail = await hr("GET", `/api/attempts/${t.id}`);
    assert.equal(detail.json!.attempt.integrityCheck.q, 4);
    // disqualify: confirmed as unsuccessful, whatever is still unmarked
    ok(await hr("POST", `/api/attempts/${t.id}/integrity`, { decision: "disqualify", note: "Pasted from an AI tool" }));
    a = await attempt(t.id);
    assert.equal(a.review_status, "confirmed");
    assert.equal(a.outcome, "unsuccessful");
    assert.equal(a.integrity_check.decision, "disqualified");
    assert.match(a.confirm_note, /Disqualified/);
    assert.equal((await hr("POST", `/api/attempts/${t.id}/integrity`, { decision: "clear" })).status, 409, "decided once");
    // a senior undoing it puts the answer back to be checked
    ok(await hr("POST", `/api/attempts/${t.id}/unconfirm`, { reason: "Voice typing, checked with the candidate" }, seniorJar));
    a = await attempt(t.id);
    assert.equal(a.integrity_check.decision, undefined);
    ok(await hr("POST", `/api/attempts/${t.id}/integrity`, { decision: "clear" }));
    assert.equal((await attempt(t.id)).integrity_check.decision, "cleared");
  });

  test("HR watches live, sends a notice and gives back minutes; the page hears within seconds", async () => {
    const t = await newTest(30);
    const b = new Browser();
    ok(await b.begin(t.code));
    ok(await b.beat({ cur: 1, away: false, fs: true }));
    const live = await hr("GET", `/api/attempts/${t.id}/live?full=1`);
    ok(live);
    assert.equal(live.json!.paper.items.length, 5);
    assert.equal(live.json!.live.cur, 1);
    assert.equal(live.json!.online, true);
    assert.equal(live.json!.paper.items[0].options[0].correct, undefined, "HR's live view shows what the candidate sees, not the answers");
    ok(await b.send("PUT", "/api/test/answer", { qidx: 1, shown: true, response: { choice: 0 } }));
    assert.ok((await hr("GET", `/api/attempts/${t.id}/live`)).json!.answers["1"]);
    const before = (await attempt(t.id)).deadline_at as Date;
    ok(await hr("POST", `/api/attempts/${t.id}/message`, { text: "Please return to full screen." }));
    ok(await hr("POST", `/api/attempts/${t.id}/add-time`, { minutes: 10 }));
    const hb = await b.beat({ cur: 1 });
    assert.equal(hb.json!.fast, true, "watched: the page reports every few seconds");
    assert.equal(hb.json!.messages.length, 1);
    assert.equal(hb.json!.messages[0].text, "Please return to full screen.");
    assert.equal(new Date(hb.json!.deadline).getTime() - new Date(before).getTime(), 10 * 60_000);
    // shown and acknowledged: not sent again
    const hb2 = await b.beat({ ack: [hb.json!.messages[0].id] });
    assert.equal(hb2.json!.messages.length, 0);
    assert.equal((await hr("POST", `/api/attempts/${t.id}/add-time`, { minutes: 90 })).status, 400);
  });

  test("answering soon after coming back is noted once per question each time", async () => {
    const t = await newTest();
    const b = new Browser();
    ok(await b.begin(t.code));
    const put = (episode: number) => b.send("PUT", "/api/test/answer", { qidx: 3, shown: true, response: { text: "First I phone them." }, afterAway: { awaySeconds: 40, after: 6, episode } });
    ok(await put(1));
    ok(await put(1));
    ok(await put(2));
    const ev = await events(t.id, "answered_after_away");
    assert.equal(ev.length, 2);
    assert.deepEqual(ev[0]!.detail, { q: 4, awaySeconds: 40, after: 6 });
  });

  test("offline at the end: the test waits for answers kept on the device, and takes those given in time", async () => {
    const t = await newTest();
    const b = new Browser();
    ok(await b.begin(t.code));
    // the page went quiet ten minutes before the end (load-shedding) and the time is now up
    await db.q("update attempts set deadline_at = now() - interval '5 minutes', last_seen_at = now() - interval '15 minutes', token_seen_at = now() - interval '15 minutes' where id = $1", [t.id]);
    await sweep();
    assert.equal((await attempt(t.id)).status, "in_progress", "not closed under answers that may be waiting offline");
    // the connection is back: a heartbeat with answers still to send doesn't close it
    ok(await b.beat({ pending: 2 }));
    assert.equal((await attempt(t.id)).status, "in_progress");
    const madeAt = new Date(Date.now() - 8 * 60_000).toISOString();
    ok(await b.send("PUT", "/api/test/answer", { qidx: 0, shown: true, response: { choice: 0 }, madeAt, late: true }));
    // an answer given after the time was up is refused, and the test is handed in
    const lateOne = await b.send("PUT", "/api/test/answer", { qidx: 1, shown: true, response: { choice: 0 }, madeAt: new Date().toISOString(), late: true });
    assert.equal(lateOne.status, 410);
    const a = await attempt(t.id);
    assert.equal(a.status, "submitted");
    const saved = await db.one<{ response: unknown }>("select response from answers where attempt_id = $1 and qidx = 0", [t.id]);
    assert.ok(saved?.response, "the answer given in time was kept");
    assert.equal((await events(t.id, "late_save")).length, 1);

    // a page that was online at the end and then went quiet is closed as before
    const t2 = await newTest();
    const b2 = new Browser();
    ok(await b2.begin(t2.code));
    await db.q("update attempts set deadline_at = now() - interval '2 minutes', last_seen_at = now() - interval '110 seconds' where id = $1", [t2.id]);
    await sweep();
    assert.equal((await attempt(t2.id)).status, "submitted");
  });

  test("a submitted test lists three questions to ask at the interview", async () => {
    const t = await newTest();
    const b = new Browser();
    ok(await b.begin(t.code));
    const st = await b.send("GET", "/api/test/state");
    assert.equal(st.json!.code, t.code, "the code for the watermark");
    // answer every multiple-choice question with its correct option
    const items = st.json!.paper.items as { idx: number; type: string; options?: { text: string; id: number }[] }[];
    for (const it of items.filter((x) => x.type === "mcq")) ok(await b.send("PUT", "/api/test/answer", { qidx: it.idx, shown: true, response: { choice: it.options!.find((o) => o.text === "Right")!.id } }));
    ok(await b.send("POST", "/api/test/submit", { reason: "candidate" }));
    const d = await hr("GET", `/api/attempts/${t.id}`);
    ok(d);
    assert.deepEqual(d.json!.review.interviewCheck, [0, 1, 2]);
  });
});
