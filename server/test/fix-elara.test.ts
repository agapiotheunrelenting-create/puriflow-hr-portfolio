// Fixes to the AI platform and Elara: cost estimates, the key's health, streamed calls that are
// neither cut off by the HTTP timeout nor sent three times, CV emails, links by role, malformed
// JSON, and (with a scratch database) the phone search, the atomic daily limit, sealed answers,
// the AI-failed next step and the CV queue's claim, retries and re-queue.
// Run: npm test. The database part runs only when FIX_ELARA_TEST_DATABASE_URL points at a scratch
// database whose name ends in _test (it is wiped); otherwise it is skipped.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import Anthropic from "@anthropic-ai/sdk";
import * as z from "zod/v4";
import { config } from "../src/config.js";
import { aiHealth, callLimits, currentHealth, estimateCost, logUsage, noteAiOk, structured, usageOf, AiCallError } from "../src/ai.js";
import { cvEmail, mergeCvIntoCandidate, type CvAnalysis } from "../src/ai/cv.js";
import { errorHandler } from "../src/http.js";
import { mayOpen, withoutClosedLinks } from "../src/elara/tools.js";
import { retryMinutes } from "../src/ai/cvqueue.js";
import type { Role, SessionUser } from "../src/auth.js";

const user = (role: Role, id = 1): SessionUser => ({ id, email: `${role}@puriflow.test`, name: `QA ${role}`, role, theme: "system", must_change_password: false });
const quiet = async <T>(fn: () => Promise<T>) => {
  const warn = console.warn;
  const err = console.error;
  console.warn = () => {};
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.warn = warn;
    console.error = err;
  }
};

// ---------------------------------------------------------------- cost estimate

describe("cost estimate", () => {
  test("Haiku 5.5 at its list price, cache reads and writes at their own rates", () => {
    // 1M in + 1M out on Haiku 5.5: $0.10 + $0.50
    assert.equal(estimateCost("claude-haiku-5-5", { input: 1e6, output: 1e6 }).toFixed(2), "0.60");
    // Opus 5.5: cache reads $0.20 per million (0.05x input), cache writes 1.25x input ($5)
    assert.equal(estimateCost("claude-opus-5-5", { input: 0, output: 0, cacheRead: 1e6 }).toFixed(2), "0.20");
    assert.equal(estimateCost("claude-opus-5-5", { input: 0, output: 0, cacheWrite: 1e6 }).toFixed(2), "5.00");
    assert.equal(estimateCost("claude-sonnet-5-5", { input: 1e6, output: 0, cacheRead: 1e6 }).toFixed(2), "2.20");
    // an unknown model (e.g. a fallback) is estimated at Opus prices
    assert.equal(estimateCost("claude-something", { input: 1e6, output: 0 }), estimateCost("claude-opus-5-5", { input: 1e6, output: 0 }));
  });

  test("usage keeps cache reads and writes apart and adds up every attempt", () => {
    assert.deepEqual(usageOf({ usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 900, cache_creation_input_tokens: 30 } }), {
      input: 10,
      output: 5,
      cacheRead: 900,
      cacheWrite: 30,
    });
    assert.deepEqual(
      usageOf({
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          iterations: [
            { input_tokens: 100, output_tokens: 0, cache_read_input_tokens: 50 },
            { input_tokens: 200, output_tokens: 40, cache_creation_input_tokens: 10 },
          ],
        },
      }),
      { input: 300, output: 40, cacheRead: 50, cacheWrite: 10 },
    );
    assert.deepEqual(usageOf(undefined), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  });
});

// ---------------------------------------------------------------- the key's health

describe("AI health", () => {
  test("only a service or set-up failure counts, a good call clears it, and a new key starts afresh", async () => {
    const saved = config.anthropicKey;
    try {
      config.anthropicKey = "sk-ant-health-test-key-1111111111111";
      currentHealth();
      noteAiOk();
      const okAt = aiHealth.lastOkAt;
      assert.ok(okAt);
      // a refusal, a person pressing Stop, an unreadable .doc and a slow answer are not the key's fault
      await quiet(async () => {
        for (const kind of ["refused", "cancelled", "document", "slow", "format"]) await logUsage({ feature: "elara", ok: false, error: kind, kind });
      });
      assert.equal(currentHealth().lastError, null);
      // a rejected key is
      await quiet(() => logUsage({ feature: "cv", ok: false, error: "The Anthropic API key was rejected.", kind: "auth" }));
      assert.equal(currentHealth().lastError?.kind, "auth");
      assert.equal(currentHealth().lastError?.feature, "CV reading & analysis");
      // the next good call clears it
      noteAiOk();
      assert.equal(currentHealth().lastError, null);
      // a different key (a restart with a new or fixed key): nothing is known about it yet
      config.anthropicKey = "sk-ant-health-test-key-2222222222222";
      assert.equal(currentHealth().lastOkAt, null);
      assert.equal(currentHealth().lastError, null);
      assert.doesNotMatch(JSON.stringify(aiHealth), /sk-ant/);
    } finally {
      config.anthropicKey = saved;
    }
  });
});

// ---------------------------------------------------------------- streamed structured calls

/** A stand-in for the Messages API that answers a structured call slowly, or not at all. */
function slowApi(mode: "slow-body" | "no-headers" | "endless") {
  let requests = 0;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      requests++;
      if (mode === "no-headers") return; // never answers; the client gives up
      const body = JSON.parse(raw);
      const send = (event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const usage = { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
      send("message_start", { message: { id: "m1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } });
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      if (mode === "endless") {
        const t = setInterval(() => send("content_block_delta", { index: 0, delta: { type: "text_delta", text: " " } }), 100);
        res.on("close", () => clearInterval(t));
        return;
      }
      setTimeout(() => {
        send("content_block_delta", { index: 0, delta: { type: "text_delta", text: JSON.stringify({ answer: "done" }) } });
        send("content_block_stop", { index: 0 });
        send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } });
        send("message_stop", {});
        res.end();
      }, 1200);
    });
  });
  return { server, requests: () => requests };
}

describe("structured calls are streamed", () => {
  const saved = { key: config.anthropicKey, base: process.env.ANTHROPIC_BASE_URL, limits: structuredClone(callLimits) };
  after(() => {
    config.anthropicKey = saved.key;
    if (saved.base === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = saved.base;
    Object.assign(callLimits, saved.limits);
  });
  const use = async (mode: Parameters<typeof slowApi>[0], key: string) => {
    const api = slowApi(mode);
    await new Promise<void>((r) => api.server.listen(0, r));
    process.env.ANTHROPIC_BASE_URL = `http://localhost:${(api.server.address() as AddressInfo).port}`;
    config.anthropicKey = key; // a new key gives a new client, which reads the base URL
    return api;
  };
  const Answer = z.object({ answer: z.string() });

  test("a long answer is not cut off by the HTTP timeout (it only times the start) and is sent once", async () => {
    const api = await use("slow-body", "sk-ant-stream-test-key-aaaaaaaaaaaa");
    callLimits.startMs = 300; // the answer takes 1.2 s, well past this
    try {
      const out = await quiet(() => structured("generation", Answer, "sys", [{ type: "text", text: "hi" }]));
      assert.deepEqual(out, { answer: "done" });
      assert.equal(api.requests(), 1);
    } finally {
      api.server.close();
    }
  });

  test("a request that never starts times out, and a long feature sends it at most twice", async () => {
    const api = await use("no-headers", "sk-ant-stream-test-key-bbbbbbbbbbbb");
    callLimits.startMs = 300;
    try {
      await quiet(() =>
        assert.rejects(structured("generation", Answer, "sys", [{ type: "text", text: "hi" }]), (e: unknown) => e instanceof AiCallError && e.kind === "timeout" && e.status === 504),
      );
      assert.equal(api.requests(), 2, "one try and one retry, not three");
      assert.equal(currentHealth().lastError?.kind, "timeout", "a service that doesn't answer is a service problem");
    } finally {
      api.server.closeAllConnections();
      api.server.close();
    }
  });

  test("an answer that runs past the feature's limit is stopped, without blaming the key", async () => {
    const api = await use("endless", "sk-ant-stream-test-key-cccccccccccc");
    callLimits.long = { ...callLimits.long, generation: 700 };
    try {
      await quiet(() =>
        assert.rejects(structured("generation", Answer, "sys", [{ type: "text", text: "hi" }]), (e: unknown) => e instanceof AiCallError && e.kind === "slow"),
      );
      assert.equal(currentHealth().lastError, null);
      assert.equal(api.requests(), 1);
    } finally {
      api.server.closeAllConnections();
      api.server.close();
    }
  });
});

// ---------------------------------------------------------------- CV email

describe("email read from a CV", () => {
  test("only one plain address is used", () => {
    assert.equal(cvEmail("thandi@example.co.za"), "thandi@example.co.za");
    assert.equal(cvEmail(" mailto:Sipho.D@Gmail.com "), "Sipho.D@Gmail.com");
    for (const bad of ["Sample email (mock AI)", "sipho at gmail dot com", "a@b.co, c@d.co", "a@b.co c@d.co", "sipho@gmail", "@gmail.com", "", null, undefined]) {
      assert.equal(cvEmail(bad), null, String(bad));
    }
  });

  test("an unusable email from the CV is left empty, not filled in", () => {
    const cv = {
      contact: { email: "Sample email (mock AI)", phone: null, location: null },
      employment: [],
      qualifications: [],
      totalYears: null,
      summary: "",
      interviewQuestions: [],
    } as unknown as CvAnalysis;
    const m = mergeCvIntoCandidate({ email: null, details: {}, ai_profile: null }, cv, { documentId: 1, vacancyId: null, model: "m", at: "t" })!;
    assert.equal(m.email, null);
    assert.equal(m.profile.filled?.email, undefined);
  });
});

// ---------------------------------------------------------------- links by role

describe("Elara's links", () => {
  test("a role only gets links to screens it can open", () => {
    const iv = user("interviewer");
    const result = {
      link: "/candidates/5",
      assessments: { latest: { score: "72%", link: "/tests/16" } },
      vacancy: { title: "Ops", link: "/vacancies/1" },
      interviews: [{ link: "/interviews/3" }],
      more_link: "/candidates",
      links: { pipeline: "/pipeline", assessments: "/tests", vacancies: "/vacancies" },
      note: "/tests is mentioned in text, which is left alone",
    };
    assert.deepEqual(withoutClosedLinks(result, iv), {
      link: "/candidates/5",
      assessments: { latest: { score: "72%" } },
      vacancy: { title: "Ops", link: "/vacancies/1" },
      interviews: [{ link: "/interviews/3" }],
      more_link: "/candidates",
      links: { pipeline: "/pipeline", vacancies: "/vacancies" },
      note: "/tests is mentioned in text, which is left alone",
    });
    assert.deepEqual(withoutClosedLinks(result, user("hr_manager")), result);
    // the AI Features page: not for interviewers; Finance sees the cost
    assert.equal(mayOpen(iv, "/ai"), false);
    assert.equal(mayOpen(user("finance_manager"), "/ai"), true);
    assert.equal(mayOpen(user("finance_manager"), "/candidates/2"), false);
    assert.equal(mayOpen(user("finance_manager"), "/team/2"), true);
    assert.equal(mayOpen(iv, "/"), true);
  });
});

// ---------------------------------------------------------------- malformed JSON

describe("malformed JSON", () => {
  test("is a 400 with a plain message, not a 500", () => {
    const res = { code: 0, body: null as unknown, status(n: number) { this.code = n; return this; }, json(b: unknown) { this.body = b; return this; } };
    const err = Object.assign(new SyntaxError("Unexpected end of JSON input"), { type: "entity.parse.failed", status: 400 });
    errorHandler(err, {} as never, res as never, (() => {}) as never);
    assert.equal(res.code, 400);
    assert.deepEqual(res.body, { error: "The request couldn't be read. Please try again." });
  });
});

describe("CV retries", () => {
  test("wait a little longer each time", () => {
    assert.deepEqual([1, 2].map(retryMinutes), [2, 6]);
  });
});

// ---------------------------------------------------------------- with a database

const DB_URL = process.env.FIX_ELARA_TEST_DATABASE_URL ?? "";
const dbReady = !!DB_URL && /_test$/.test(new URL(DB_URL).pathname);

describe("with a database", { skip: dbReady ? false : "set FIX_ELARA_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let db: typeof import("../src/db.js");
  let mock: http.Server;
  const saved = { key: config.anthropicKey, base: process.env.ANTHROPIC_BASE_URL, limit: config.elaraDailyLimit };
  const ids: Record<string, number> = {};

  before(async () => {
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    await db.connect();
    const { startMockAnthropic } = await import("./mock-anthropic.js");
    mock = startMockAnthropic(0);
    await new Promise((r) => mock.once("listening", r));
    process.env.ANTHROPIC_BASE_URL = `http://localhost:${(mock.address() as AddressInfo).port}`;
    config.anthropicKey = "sk-ant-mock-db-test-0000000000000000";
    for (const role of ["senior_manager", "hr_manager", "interviewer"] as Role[]) {
      ids[role] = (await db.one("insert into users (email, name, role, password_hash) values ($1, $2, $3, 'x') returning id", [`${role}@puriflow.test`, `QA ${role}`, role]))!.id;
    }
    const role = (await db.one("insert into job_roles (slug, title, department, blueprint) values ('ops', 'Operations Manager', 'Operations', '{}') returning id"))!.id;
    ids.role = role;
    ids.vacancy = (await db.one("insert into vacancies (role_id, title, slug, status) values ($1, 'Operations Manager', 'ops', 'open') returning id", [role]))!.id;
    const cand = async (first: string, phone: string | null, stage = "new") =>
      (await db.one(
        `insert into candidates (first_name, last_name, phone, vacancy_id, role_id, stage, stage_changed_at, applied_at, consent_at)
         values ($1, 'Test', $2, $3, $4, $5, now() - interval '1 day', now() - interval '2 days', now()) returning id`,
        [first, phone, ids.vacancy, role, stage],
      ))!.id as number;
    ids.zero = await cand("Zero", "0821110001");
    ids.plus = await cand("Plus", "+27 83 222 0002");
  });

  after(async () => {
    config.anthropicKey = saved.key;
    config.elaraDailyLimit = saved.limit;
    if (saved.base === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = saved.base;
    mock?.close();
    await db?.db().end();
  });

  test("a cell number is found however it is written", async () => {
    const { runTool } = await import("../src/elara/tools.js");
    const ctx = { user: { ...user("hr_manager"), id: ids.hr_manager }, audit: async () => {} };
    const find = async (s: string) => JSON.parse((await runTool(ctx, "find_candidates", { name_or_contact: s })).content).candidates.map((c: { name: string }) => c.name);
    for (const s of ["+27 82 111 0001", "27821110001", "0821110001", "082 111 0001", "821110001"]) assert.deepEqual(await find(s), ["Zero Test"], s);
    for (const s of ["083 222 0002", "0832220002", "+27 83 222 0002", "27832220002"]) assert.deepEqual(await find(s), ["Plus Test"], s);
    assert.deepEqual(await find("2220002"), ["Plus Test"], "part of a number still matches");
    assert.deepEqual(await find("0829999999"), []);
  });

  test("the AI-failed and AI-still-marking next steps match the dashboard", async () => {
    const { needingAction } = await import("../src/elara/tools.js");
    const mk = async (first: string, review: string) => {
      const c = await db.one<{ id: number }>(
        `insert into candidates (first_name, last_name, vacancy_id, role_id, stage, stage_changed_at, consent_at) values ($1, 'Marked', $2, $3, 'assessment_completed', now(), now()) returning id`,
        [first, ids.vacancy, ids.role],
      );
      await db.q(
        `insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint, review_status, submitted_at)
         values ($1, $2, $3, 'remote', 'submitted', 1, 60, '{}', $4, now())`,
        [c!.id, ids.role, `CODE-${first}`, review],
      );
    };
    await mk("Failed", "ai_failed");
    await mk("Pending", "ai_pending");
    const all = await needingAction();
    assert.equal(all.find((c) => c.name === "Failed Marked")?.action, "AI marking failed: mark the written answers yourself");
    assert.equal(all.find((c) => c.name === "Pending Marked")?.action, "AI first marking is running; review once it is done");
  });

  test("the daily limit holds when questions arrive at the same moment", async () => {
    const { takeSlot, giveBack, dailyLeft } = await import("../src/elara/chat.js");
    const iv = { ...user("interviewer"), id: ids.interviewer };
    config.elaraDailyLimit = 5;
    for (let i = 0; i < 3; i++) await takeSlot(iv);
    assert.equal(await dailyLeft(iv), 2);
    const tries = await Promise.allSettled(Array.from({ length: 6 }, () => takeSlot(iv)));
    assert.equal(tries.filter((t) => t.status === "fulfilled").length, 2);
    assert.ok(tries.filter((t) => t.status === "rejected").every((t) => (t as PromiseRejectedResult).reason.status === 429));
    assert.equal(await dailyLeft(iv), 0);
    // a question that isn't answered gives its place back
    await giveBack((tries.find((t) => t.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof takeSlot>>>).value);
    assert.equal(await dailyLeft(iv), 1);
    // no limit for the Senior Manager
    assert.equal(await takeSlot({ ...user("senior_manager"), id: ids.senior_manager }), null);
  });

  test("Elara's questions and answers are stored encrypted and read back for their owner", async () => {
    const { askElara, currentConversation } = await import("../src/elara/chat.js");
    const hr = { ...user("hr_manager"), id: ids.hr_manager };
    config.elaraDailyLimit = 0;
    const answer = "Her ID number is 9001015009087.";
    const model = async () =>
      ({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: answer, citations: null }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }) as never;
    await askElara(hr, "What is Thandi's ID number 9001015009087?", null, { model });
    const raw = await db.q<{ content: string }>("select content from elara_messages where user_id = $1", [hr.id]);
    assert.equal(raw.rows.length, 2);
    for (const r of raw.rows) assert.doesNotMatch(r.content, /9001015009087/);
    const conv = await currentConversation(hr);
    assert.deepEqual(conv!.messages.map((m) => m.content), ["What is Thandi's ID number 9001015009087?", answer]);
  });

  test("a refusal or a Stop is logged, but not as a failure, and doesn't touch the key's health", async () => {
    const { askElara } = await import("../src/elara/chat.js");
    const hr = { ...user("hr_manager"), id: ids.hr_manager };
    noteAiOk();
    const refuse = async () =>
      ({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: "refusal", stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } }) as never;
    await assert.rejects(askElara(hr, "MOCK_REFUSE", null, { model: refuse }), (e: Error & { status?: number }) => e.status === 422);
    const ctrl = new AbortController();
    const slow = (_p: unknown, _t: unknown, signal: AbortSignal) => new Promise<never>((_r, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))));
    const pending = askElara(hr, "Slow one", null, { model: slow as never, signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 20);
    await assert.rejects(pending, (e: Error & { status?: number }) => e.status === 499);
    const kinds = await db.q<{ failure_kind: string }>("select failure_kind from ai_usage where feature = 'elara' and not ok order by id");
    assert.deepEqual(kinds.rows.map((r) => r.failure_kind), ["refused", "cancelled"]);
    assert.equal(currentHealth().lastError, null);
    assert.ok(currentHealth().lastOkAt);
  });

  test("CV queue: claimed once across instances, finished CVs never read again", async () => {
    const { cvReadSweep } = await import("../src/ai/cvqueue.js");
    const { encryptBuffer } = await import("../src/crypto.js");
    const doc = async (owner: number, status: string | null, extra: Record<string, unknown> = {}) =>
      (await db.one(
        `insert into documents (owner_type, owner_id, category, filename, mime, size, data, extract_status, extract_error_kind, extract_attempts)
         values ('candidate', $1, 'cv', 'cv.txt', 'text/plain', 10, $2, $3, $4, $5) returning id`,
        [owner, encryptBuffer(Buffer.from("Zero Test. Driver, 2019 to now.")), status, extra.kind ?? null, extra.attempts ?? 0],
      ))!.id as number;
    const done = await doc(ids.plus, "done");
    const pending = await doc(ids.zero, "pending");
    // two instances sweep at the same moment
    const sweeps = await Promise.all([import("../src/ai/cvqueue.js?a" as string), import("../src/ai/cvqueue.js?b" as string)]);
    await quiet(() => Promise.all(sweeps.map((m: { cvReadSweep: () => Promise<void> }) => m.cvReadSweep())));
    await cvReadSweep();
    const rows = await db.q<{ id: number; extract_status: string; extract_attempts: number }>("select id, extract_status, extract_attempts from documents where id = any($1)", [[done, pending]]);
    const by = new Map(rows.rows.map((r) => [r.id, r]));
    assert.equal(by.get(pending)!.extract_status, "done");
    assert.equal(by.get(pending)!.extract_attempts, 1, "read once");
    assert.equal(by.get(done)!.extract_attempts, 0, "a finished CV is left alone");
    const calls = await db.one<{ n: number }>("select count(*)::int as n from ai_usage where feature = 'cv'");
    assert.equal(calls!.n, 1);
    // the mock's placeholder email is not put on the candidate
    const c = await db.one<{ email: string | null }>("select email from candidates where id = $1", [ids.zero]);
    assert.equal(c!.email, null);
  });

  test("CV queue: when AI comes on with a key, CVs that missed it are queued again once", async () => {
    const { encryptBuffer } = await import("../src/crypto.js");
    const doc = async (status: string, kind: string, attempts: number) =>
      (await db.one(
        `insert into documents (owner_type, owner_id, category, filename, mime, size, data, extract_status, extract_error_kind, extract_attempts, extract_error)
         values ('candidate', $1, 'cv', 'cv.txt', 'text/plain', 10, $2, $3, $4, $5, 'reason') returning id`,
        [ids.plus, encryptBuffer(Buffer.from("Plus Test CV")), status, kind, attempts],
      ))!.id as number;
    const off = await doc("off", "ai_off", 0);
    const switchedOff = await doc("off", "switched_off", 0);
    const badKey = await doc("failed", "auth", 1);
    const badFile = await doc("failed", "document", 1);
    const noTriesLeft = await doc("failed", "rate", 3);
    // a fresh module stands for a server that has just started with a working key
    const fresh = (await import("../src/ai/cvqueue.js?restart" as string)) as typeof import("../src/ai/cvqueue.js");
    await quiet(() => fresh.cvReadSweep());
    await quiet(() => fresh.cvReadSweep());
    await quiet(() => fresh.cvReadSweep());
    const st = async (id: number) => (await db.one<{ s: string; a: number }>("select extract_status as s, extract_attempts as a from documents where id = $1", [id]))!;
    assert.equal((await st(off)).s, "done");
    assert.equal((await st(badKey)).s, "done");
    assert.equal((await st(switchedOff)).s, "off", "HR switched automatic reading off for this one");
    assert.equal((await st(badFile)).s, "failed", "the file itself can't be read: a person has to act");
    assert.equal((await st(noTriesLeft)).s, "failed");
    // once per key: a CV that fails for the key again after this is not queued again by the same server
    await db.q("update documents set extract_status = 'failed', extract_error_kind = 'auth', extract_attempts = 1 where id = $1", [badKey]);
    await quiet(() => fresh.cvReadSweep());
    assert.equal((await st(badKey)).s, "failed");
  });

  test("CV queue: HR chooses whether a CV added with the candidate is read; one they chose not to read stays unread", async () => {
    const { queueOnUpload } = await import("../src/ai/cvqueue.js");
    const { encryptBuffer } = await import("../src/crypto.js");
    const doc = async () =>
      (await db.one(
        `insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('candidate', $1, 'cv', 'cv.txt', 'text/plain', 10, $2) returning id`,
        [ids.plus, encryptBuffer(Buffer.from("Plus Test CV"))],
      ))!.id as number;
    const cv = { ownerType: "candidate", category: "cv" };
    const no = await doc();
    const yes = await doc();
    const byDefault = await doc();
    assert.equal(await queueOnUpload(no, cv, { read: false }), "off");
    // automatic reading is off in the settings, but HR asked for this one
    await db.q(`insert into settings (key, value) values ('ai', '{"autoReadCvOnApply": false}') on conflict (key) do update set value = excluded.value`);
    try {
      assert.equal(await queueOnUpload(yes, cv, { read: true }), "pending");
      assert.equal(await queueOnUpload(byDefault, cv), "off", "without a choice the settings decide");
      assert.equal(await queueOnUpload(await doc(), { ownerType: "candidate", category: "licence" }, { read: true }), null, "only a CV is read");
      const fresh = (await import("../src/ai/cvqueue.js?chosen" as string)) as typeof import("../src/ai/cvqueue.js");
      await quiet(() => fresh.cvReadSweep());
      await quiet(() => fresh.cvReadSweep());
    } finally {
      await db.q("delete from settings where key = 'ai'");
    }
    const st = async (id: number) => (await db.one<{ s: string; kind: string | null; error: string | null }>("select extract_status as s, extract_error_kind as kind, extract_error as error from documents where id = $1", [id]))!;
    assert.equal((await st(yes)).s, "done");
    assert.deepEqual(await st(no), { s: "off", kind: "not_chosen", error: "Not read: you chose not to read it with AI." });
    assert.equal((await st(byDefault)).kind, "switched_off");
  });

  test("CV queue: passing trouble at the AI service is tried again by itself, a few times", async () => {
    const { encryptBuffer } = await import("../src/crypto.js");
    const fresh = (await import("../src/ai/cvqueue.js?retry" as string)) as typeof import("../src/ai/cvqueue.js");
    await quiet(() => fresh.cvReadSweep()); // the once-per-key re-queue is done
    const id = (await db.one(
      `insert into documents (owner_type, owner_id, category, filename, mime, size, data, extract_status) values ('candidate', $1, 'cv', 'cv.txt', 'text/plain', 10, $2, 'pending') returning id`,
      [ids.plus, encryptBuffer(Buffer.from("Plus Test CV"))],
    ))!.id as number;
    config.anthropicKey = "sk-ant-ratelimit-db-test-000000000000"; // the mock answers 429
    try {
      await quiet(() => fresh.cvReadSweep());
    } finally {
      config.anthropicKey = "sk-ant-mock-db-test-0000000000000000";
    }
    const failed = (await db.one<{ s: string; kind: string; due: boolean }>(
      "select extract_status as s, extract_error_kind as kind, extract_retry_at > now() as due from documents where id = $1",
      [id],
    ))!;
    assert.deepEqual(failed, { s: "failed", kind: "rate", due: true });
    // the wait is over: the next sweep reads it
    await db.q("update documents set extract_retry_at = now() - interval '1 second' where id = $1", [id]);
    await quiet(() => fresh.cvReadSweep());
    assert.equal((await db.one<{ s: string }>("select extract_status as s from documents where id = $1", [id]))!.s, "done");
  });
});

// keep the type import used when the database part is skipped
void Anthropic;
