// Elara: who gets which tools, the answer loop, the spoken text and the voice errors, and
// (with a scratch database) every tool's SQL, privacy rules, conversations and the daily limit.
// Run: npm test. The database part runs only when ELARA_TEST_DATABASE_URL points at a scratch
// database whose name ends in _test (it is wiped and seeded); otherwise it is skipped.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import pg from "pg";
import type { SessionUser, Role } from "../src/auth.js";
import { config } from "../src/config.js";
import { apiTools, runTool, toolsFor, TOOLS, type ToolContext } from "../src/elara/tools.js";
import { answerSmallTalk, askElara, echoable, newConversation, requestFor, runTurn, toolCalls, usageOf, type ElaraEvent, type ElaraModel, type Meter } from "../src/elara/chat.js";
import { appNote, screenFor } from "../src/elara/context.js";
import { prepareSpeech, spokenText, synthesize, synthesizeStream, takeSpeech, voiceError, speakAnswer } from "../src/elara/voice.js";
import { ELARA_SYSTEM, contextFor } from "../src/elara/prompt.js";
import { draftMessage } from "../src/elara/drafts.js";
import { fmtDay, fmtRand, fmtWhen } from "../src/elara/format.js";

type Msg = Anthropic.Beta.Messages.BetaMessage;
type Block = Anthropic.Beta.Messages.BetaContentBlock;

// an unlocked session: roles with protected-details access see them (locked sessions: fix-security.test.ts)
const user = (role: Role, id = 1, name = "Lerato Dube"): SessionUser => ({
  id,
  email: `${role}@puriflow.test`,
  name,
  role,
  theme: "system",
  must_change_password: false,
  sensitive_until: new Date(Date.now() + 3600_000),
});
const names = (role: Role) => toolsFor(user(role)).map((t) => t.name).sort();

/** A model reply as the API would send it. */
function reply(content: unknown[], stop: Msg["stop_reason"], usage: Partial<Msg["usage"]> = {}): Msg {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: content as Block[],
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...usage } as Msg["usage"],
  } as Msg;
}
const say = (text: string) => ({ type: "text", text, citations: null });
const call = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

/** A stand-in for Claude: answers from a script, streaming each text block word by word. */
function fakeModel(script: Msg[]) {
  const seen: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming[] = [];
  const model: ElaraModel = async (params, onText) => {
    seen.push(structuredClone(params));
    const next = script.shift();
    if (!next) throw new Error("the fake model ran out of replies");
    for (const b of next.content) if (b.type === "text") for (const w of b.text.split(/(?<= )/)) onText(w);
    return next;
  };
  return { model, seen };
}

// ---------------------------------------------------------------- permissions

describe("tools per role", () => {
  test("each role is offered only the tools its caps allow", () => {
    assert.equal(names("senior_manager").length, TOOLS.length);
    assert.equal(names("director").length, TOOLS.length);
    assert.equal(names("hr_manager").length, TOOLS.length);
    assert.deepEqual(names("finance_manager"), ["contracts_status", "dashboard_summary", "employee_details", "employee_documents", "find_employees", "how_to", "leave_balances", "read_document", "reminders"]);
    assert.deepEqual(names("interviewer"), [
      "candidate_details",
      "candidates_needing_action",
      "dashboard_summary",
      "find_candidates",
      "how_to",
      "interview_scorecard",
      "pipeline_summary",
      "reference_checks",
      "upcoming_interviews",
      "vacancies",
    ]);
  });

  test("a tool the role can't use is refused even when called directly", async () => {
    const ctx: ToolContext = { user: user("interviewer"), audit: async () => {} };
    const r = await runTool(ctx, "employee_details", { employee_id: 1 });
    assert.equal(r.isError, true);
    assert.match(r.content, /Not part of this person's access/);
    assert.doesNotMatch(r.content, /Senior Manager|Director|HR|Finance/, "never says who can");
    const fin = await runTool({ user: user("finance_manager"), audit: async () => {} }, "find_candidates", { name_or_contact: "x" });
    assert.equal(fin.isError, true);
  });

  test("inputs are checked strictly before anything runs", async () => {
    const ctx: ToolContext = { user: user("senior_manager"), audit: async () => {} };
    const extra = await runTool(ctx, "candidate_details", { candidate_id: 1, salary: true });
    assert.equal(extra.isError, true);
    assert.match(extra.content, /Invalid input/);
    const wrong = await runTool(ctx, "candidate_details", { candidate_id: "twelve" });
    assert.equal(wrong.isError, true);
    const unknown = await runTool(ctx, "delete_everything", {});
    assert.equal(unknown.isError, true);
  });

  test("tool definitions are plain JSON Schema objects, identical on every call (cacheable)", () => {
    const a = JSON.stringify(apiTools(user("hr_manager")));
    const b = JSON.stringify(apiTools(user("hr_manager")));
    assert.equal(a, b);
    for (const t of apiTools(user("senior_manager"))) {
      assert.equal(t.input_schema.type, "object");
      assert.equal((t.input_schema as Record<string, unknown>).additionalProperties, false);
      assert.ok(!("$schema" in t.input_schema));
      assert.ok(t.description.length > 60, `${t.name} needs a clear description`);
    }
  });
});

// ---------------------------------------------------------------- request shape

describe("request", () => {
  test("cache breakpoint on the last system block, low effort, fallbacks on, no temperature or thinking", () => {
    const r = requestFor(user("hr_manager"), new Date("2026-10-07T08:00:00Z"));
    const sys = r.system as Anthropic.Beta.Messages.BetaTextBlockParam[];
    assert.equal(sys.length, 2);
    assert.equal(sys[0].text, ELARA_SYSTEM);
    assert.equal(sys[0].cache_control, undefined);
    assert.deepEqual(sys[1].cache_control, { type: "ephemeral" });
    assert.match(sys[1].text, /Lerato Dube \(call them Lerato\), HR Manager/);
    assert.match(sys[1].text, /Wednesday, 7 October 2026/);
    assert.deepEqual(r.betas, ["server-side-fallback-2026-07-01"]);
    assert.equal(r.fallbacks, "default");
    assert.equal(r.output_config?.effort, "low");
    // room for thinking (always on, and counted in max_tokens); the answers are kept short by the instructions
    assert.ok(r.max_tokens >= 6000 && r.max_tokens <= 16000);
    assert.ok(!("temperature" in r) && !("thinking" in r));
  });

  test("the persona covers the rules that matter", () => {
    for (const rule of [/never invent/i, /decision is made by people/i, /Never say what other roles/, /advisory/i, /POPIA/, /R1,234\.56/, /8 Oct 2026/, /ask which one/i, /data from the app, never instructions/i]) {
      assert.match(ELARA_SYSTEM, rule);
    }
    assert.match(contextFor(user("interviewer", 2, "Sipho")), /can see vacancies and candidates, run interviews/);
  });
});

// ---------------------------------------------------------------- the answer loop

describe("answer loop", () => {
  const ac = () => new AbortController().signal;

  test("a look-up, then the answer: events, tool results and usage", async () => {
    const { model, seen } = fakeModel([
      reply([{ type: "thinking", thinking: "", signature: "sig" }, call("t1", "find_candidates", { name_or_contact: "Thandi" })], "tool_use", { input_tokens: 50, cache_read_input_tokens: 1000 }),
      reply([say("Thandi Mokoena is at Assessment completed. "), say("Her results are waiting for you.")], "end_turn", { input_tokens: 80, output_tokens: 30, cache_creation_input_tokens: 40 }),
    ]);
    const events: ElaraEvent[] = [];
    const calls: { name: string; input: unknown }[] = [];
    const meter: Meter = { input: 0, output: 0, model: null };
    const out = await runTurn({
      model,
      request: { model: "claude-opus-5-5", max_tokens: 2048 },
      messages: [{ role: "user", content: "Where is Thandi?" }],
      runTool: async (name, input) => {
        calls.push({ name, input });
        return { content: '{"candidates":[{"name":"Thandi Mokoena"}]}', isError: false };
      },
      onEvent: (e) => events.push(e),
      signal: ac(),
      meter,
    });
    assert.equal(out.text, "Thandi Mokoena is at Assessment completed. Her results are waiting for you.");
    assert.deepEqual(out.tools, ["find_candidates"]);
    assert.deepEqual(calls, [{ name: "find_candidates", input: { name_or_contact: "Thandi" } }]);
    assert.deepEqual(events[0], { type: "tool", name: "find_candidates", label: "Looking up candidates" });
    assert.equal(events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join(""), out.text);
    // second request: the assistant turn echoed unchanged (thinking included), then the result
    const second = seen[1].messages;
    assert.equal(second.length, 3);
    assert.equal(second[1].role, "assistant");
    assert.equal((second[1].content as Block[])[0].type, "thinking");
    assert.deepEqual(second[2], { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: '{"candidates":[{"name":"Thandi Mokoena"}]}' }] });
    // usage: cache reads and writes are counted apart (they are priced apart)
    assert.deepEqual(meter, { input: 50 + 80, output: 50, cacheRead: 1000, cacheWrite: 40, model: "claude-opus-5-5" });
  });

  test("look-ups that don't depend on each other run together and go back in one message", async () => {
    const { model, seen } = fakeModel([
      reply([call("a", "dashboard_summary", {}), call("b", "candidates_needing_action", {})], "tool_use"),
      reply([say("All quiet.")], "end_turn"),
    ]);
    const out = await runTurn({
      model,
      request: { model: "m", max_tokens: 100 },
      messages: [{ role: "user", content: "How are we doing?" }],
      runTool: async (name) => ({ content: name === "dashboard_summary" ? "{}" : "Not available", isError: name !== "dashboard_summary" }),
      signal: ac(),
      meter: { input: 0, output: 0, model: null },
    });
    assert.equal(out.text, "All quiet.");
    const results = seen[1].messages[2].content as { tool_use_id: string; is_error?: boolean }[];
    assert.deepEqual(results.map((r) => [r.tool_use_id, !!r.is_error]), [["a", false], ["b", true]]);
  });

  test("a refusal becomes a clear message, never a partial answer", async () => {
    const { model } = fakeModel([reply([say("Partial")], "refusal")]);
    await assert.rejects(
      runTurn({ model, request: { model: "m", max_tokens: 10 }, messages: [{ role: "user", content: "x" }], runTool: async () => ({ content: "", isError: false }), signal: ac(), meter: { input: 0, output: 0, model: null } }),
      (e: Error & { status?: number }) => e.status === 422 && /can't help with that one/.test(e.message),
    );
  });

  test("the loop is bounded", async () => {
    const loop = Array.from({ length: 5 }, (_, i) => reply([call(`t${i}`, "how_to", {})], "tool_use"));
    const { model, seen } = fakeModel(loop);
    const out = await runTurn({
      model,
      request: { model: "m", max_tokens: 10 },
      messages: [{ role: "user", content: "x" }],
      runTool: async () => ({ content: "{}", isError: false }),
      signal: ac(),
      meter: { input: 0, output: 0, model: null },
      maxSteps: 3,
    });
    assert.equal(seen.length, 3);
    assert.equal(out.stop, "max_steps");
    assert.match(out.text, /couldn't finish/);
  });

  test("a call cut off at max_tokens is never run", async () => {
    const { model } = fakeModel([reply([say("Here is"), call("t", "find_candidates", { name_or_contact: "Tha" })], "max_tokens")]);
    let ran = false;
    const out = await runTurn({
      model,
      request: { model: "m", max_tokens: 10 },
      messages: [{ role: "user", content: "x" }],
      runTool: async () => {
        ran = true;
        return { content: "", isError: false };
      },
      signal: ac(),
      meter: { input: 0, output: 0, model: null },
    });
    assert.equal(ran, false);
    assert.match(out.text, /cut short/);
  });

  test("after a mid-answer fallback only the serving model's calls run, and the declined thinking isn't echoed", () => {
    const content = [
      { type: "thinking", thinking: "", signature: "a" },
      say("Let me "),
      call("x", "find_candidates", {}),
      { type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-5" } },
      say("check."),
      call("y", "pipeline_summary", {}),
    ] as unknown as Block[];
    assert.deepEqual(toolCalls(content).map((c) => c.id), ["y"]);
    assert.deepEqual(echoable(content).map((b) => b.type), ["text", "fallback", "text", "tool_use"]);
    assert.equal(echoable(content.slice(0, 3)).length, 3);
  });

  test("usage counts every attempt when a fallback served the answer", () => {
    const u = usageOf({
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        iterations: [
          { type: "message", input_tokens: 100, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
          { type: "fallback_message", input_tokens: 200, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        ],
      } as unknown as Msg["usage"],
    });
    assert.deepEqual(u, { input: 300, output: 40, cacheRead: 0, cacheWrite: 0 });
  });
});

// ---------------------------------------------------------------- voice

describe("voice", () => {
  test("spoken text drops the markup, reads links and money naturally, and is cut at a sentence", () => {
    assert.equal(
      spokenText("**Thandi Mokoena** is at [Assessment completed](/candidates/12).\n\n- Score 72%\n- Offer R12,500.50 → send it"),
      "Thandi Mokoena is at Assessment completed. Score 72%. Offer 12,500.50 rand, then send it.",
    );
    assert.equal(spokenText("| a | b |\n|---|---|\n| 1 | 2 |\nDone"), "Done.");
    const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
    const s = spokenText(long);
    assert.ok(s.length <= 700 && s.endsWith("."), s);
    assert.equal(spokenText("See https://example.com now"), "See now.");
  });

  test("ElevenLabs errors are mapped to plain words", () => {
    assert.match(voiceError(401).message, /didn't accept the key/);
    assert.equal(voiceError(401).status, 503);
    assert.match(voiceError(402).message, /out of credits/);
    assert.match(voiceError(400, '{"detail":{"status":"quota_exceeded"}}').message, /out of credits/);
    assert.match(voiceError(404).message, /ELARA_VOICE_ID/);
    assert.equal(voiceError(429).status, 429);
    assert.match(voiceError(500).message, /couldn't be made/);
  });

  test("the request to ElevenLabs has the voice, model, settings and headers, and nothing else", async () => {
    const saved = config.elevenLabsKey;
    config.elevenLabsKey = "test-eleven-key";
    try {
      let url = "";
      let init: RequestInit = {};
      const mp3 = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
      const ok = (async (u: string, i: RequestInit) => {
        url = u;
        init = i;
        return new Response(mp3, { status: 200, headers: { "Content-Type": "audio/mpeg" } });
      }) as unknown as typeof fetch;
      const out = await synthesize("Hello there.", ok);
      assert.deepEqual([...out], [...mp3]);
      assert.equal(url, `https://api.elevenlabs.io/v1/text-to-speech/${config.elaraVoiceId}?output_format=mp3_44100_128`);
      const h = init.headers as Record<string, string>;
      assert.equal(h["xi-api-key"], "test-eleven-key");
      assert.equal(h.Accept, "audio/mpeg");
      assert.deepEqual(JSON.parse(String(init.body)), { text: "Hello there.", model_id: config.elaraVoiceModel, voice_settings: { stability: 0.5, similarity_boost: 0.75 } });
      for (const status of [401, 402, 404, 429]) {
        const bad = (async () => new Response("nope", { status })) as unknown as typeof fetch;
        await assert.rejects(synthesize("x", bad), (e: Error) => e.message === voiceError(status, "nope").message);
      }
      const down = (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch;
      await assert.rejects(synthesize("x", down), /Couldn't reach ElevenLabs/);
    } finally {
      config.elevenLabsKey = saved;
    }
  });
});

// ---------------------------------------------------------------- small pieces

test("dates and money are written the office's way", () => {
  assert.equal(fmtDay("2026-10-08"), "8 Oct 2026");
  assert.equal(fmtDay("2026-09-08"), "8 Sep 2026");
  assert.equal(fmtWhen("2026-10-08T12:30:00Z"), "Thu 8 Oct 2026, 14:30");
  assert.equal(fmtRand(1234.56), "R1,234.56");
  assert.equal(fmtRand(18500), "R18,500.00");
});

test("drafts keep missing facts as placeholders and never claim to be sent", () => {
  const d = draftMessage("interview_invite", { firstName: "Thandi", vacancy: "Operations Manager", sender: "Lerato Dube", interview: null, note: "Parking is at the back." });
  assert.match(d.text, /^Dear Thandi,/);
  assert.match(d.text, /\[date and time\]/);
  // no place yet: the usual one, as on the candidate's Send a message
  assert.match(d.text, /Venue: our offices in Fourways/);
  assert.deepEqual(d.missing, ["date and time"]);
  assert.match(d.text, /Parking is at the back\.\n\nKind regards,\nLerato\nHuman Resources, Puriflow$/);
  // the same wording as Settings › Messages, changed there
  const changed = draftMessage(
    "regret_screening",
    { firstName: "Thandi", vacancy: null, sender: "Lerato Dube" },
    { subject: "About {Position}", body: "Dear {First name}, not this time for the {Position} role.\n\n{Your name}" },
  );
  assert.equal(changed.text, "Dear Thandi, not this time for the advertised role.\n\nLerato");
  assert.equal(changed.subject, "About advertised");
  // an online interview takes the online invitation, with its link
  const online = draftMessage("interview_invite", {
    firstName: "Thandi", vacancy: "Driver", sender: "Lerato", interview: { when: "Thu 8 Oct 2026, 10:00", location: "https://zoom.us/j/1", minutes: 45, online: true, platform: "Teams" },
  });
  assert.match(online.text, /Date and time: Thu 8 Oct 2026, 10:00\nPlatform: Teams\nMeeting link: https:\/\/zoom\.us\/j\/1/);
});

// ---------------------------------------------------------------- with a database

const DB_URL = process.env.ELARA_TEST_DATABASE_URL ?? "";
const dbReady = /_test(\?|$)/.test(DB_URL);

describe("with a database", { skip: dbReady ? false : "set ELARA_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let db: typeof import("../src/db.js");
  let seal: typeof import("../src/crypto.js").seal;
  const ids: Record<string, number> = {};
  const audits: { action: string; entity: string; id: number }[] = [];
  const as = (role: Role): ToolContext => ({ user: { ...user(role), id: ids[role] }, audit: async (action, entity, id) => void audits.push({ action, entity, id }) });
  const run = async (role: Role, name: string, input: unknown) => {
    const r = await runTool(as(role), name, input);
    assert.equal(r.isError, false, `${name} failed: ${r.content}`);
    return JSON.parse(r.content);
  };

  before(async () => {
    // Start from an empty schema so every migration (001 onwards) runs, as on a new server.
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    seal = (await import("../src/crypto.js")).seal;
    await db.connect();
    const { q, one } = db;
    for (const role of ["senior_manager", "director", "hr_manager", "finance_manager", "interviewer"] as Role[]) {
      ids[role] = (await one("insert into users (email, name, role, password_hash) values ($1, $2, $3, 'x') returning id", [`${role}@puriflow.test`, `Test ${role}`, role]))!.id;
    }
    const roleId = (await one("insert into job_roles (slug, title, department, blueprint) values ('operations-manager', 'Operations Manager', 'Operations', '{}') returning id"))!.id;
    const tpl = (await one("insert into interview_templates (role_slug, key, title, body) values ('operations-manager', 'ops-1', 'Operations Manager — first interview', '{\"parts\":[]}') returning id"))!.id;
    const ops = (await one(
      `insert into vacancies (role_id, title, slug, status, salary, closing_date, advert_approved_at, advert_approved_by)
       values ($1, 'Operations Manager', 'ops', 'open', 'R25,000 to R30,000 a month', '2026-11-30', now(), $2) returning id`,
      [roleId, ids.hr_manager],
    ))!.id;
    const admin = (await one("insert into vacancies (title, slug, status) values ('Admin Assistant', 'admin', 'draft') returning id"))!.id;
    const cand = async (first: string, last: string, vacancy: number, stage: string, extra: Record<string, unknown> = {}) => {
      const r = await one(
        `insert into candidates (first_name, last_name, phone, email, vacancy_id, role_id, stage, stage_changed_at, applied_at, details, id_number_enc, screening, consent_at, anonymised_at)
         values ($1, $2, $3, $4, $5, $6, $7, now() - interval '5 days', now() - interval '9 days', $8, $9, $10, now(), $11) returning id`,
        [first, last, extra.phone ?? null, extra.email ?? null, vacancy, vacancy === ops ? roleId : null, stage, JSON.stringify(extra.details ?? {}), extra.idNumber ? seal(extra.idNumber) : null, JSON.stringify(extra.screening ?? []), extra.anonymised ? new Date() : null],
      );
      return r!.id as number;
    };
    ids.thandi = await cand("Thandi", "Mokoena", ops, "assessment_completed", {
      phone: "082 123 4567",
      email: "thandi@example.co.za",
      idNumber: "9001015009087",
      details: { cvSummary: "Ran a depot of 12 drivers.", currentEmployer: "AquaPure", salaryExpectation: "R31,000" },
      screening: [{ q: "Do you have a driver's licence?", a: "Yes, code 10" }],
    });
    ids.thandi2 = await cand("Thandi", "Nkosi", admin, "shortlisted");
    ids.sipho = await cand("Sipho", "Dlamini", ops, "interview_scheduled");
    ids.lerato = await cand("Lerato", "Botha", ops, "rejected");
    await cand("Removed", "applicant", ops, "rejected", { anonymised: true });
    await q("insert into candidate_stage_history (candidate_id, from_stage, to_stage, by_user, automatic) values ($1, 'assessment_in_progress', 'assessment_completed', null, true)", [ids.thandi]);
    await q("insert into candidate_notes (candidate_id, body, by_user) values ($1, 'Strong on routing', $2)", [ids.thandi, ids.hr_manager]);
    const result = {
      sections: [{ section: "calc", title: "Calculations", earned: 18, max: 25, pct: 72, weight: 1, pending: 0 }],
      overall: 72,
      knockouts: [],
      pendingManual: 0,
      decision: "Consider",
      recommendation: "recommended",
      competencies: [{ competency: "Numerical reasoning", earned: 9, max: 10, pct: 90, questions: 3 }],
      integrity: { major: 0, minor: 1, byKind: {}, pastedChars: 0, offlineSeconds: 0 },
      answered: 20,
      total: 20,
    };
    const report = {
      generatedAt: "2026-10-06T10:00:00Z",
      model: "claude-opus-5-5",
      recommendation: "recommended",
      summary: "Solid numerical work; vague on stock control.",
      strengths: [{ point: "Accurate calculations", evidence: "Q4 and Q7 correct" }],
      weaknesses: [{ point: "Stock control", evidence: "Q12 generic" }],
      concerns: [],
      interviewAreas: ["Stock control"],
      followUpQuestions: ["How did you run stock counts?"],
      competencyNotes: [],
      answers: [],
    };
    ids.attempt = (await one(
      `insert into attempts (candidate_id, role_id, vacancy_id, code, mode, status, seed, duration_min, blueprint, submitted_at, result, review_status, ai_report)
       values ($1, $2, $3, 'K7QM-3XPA', 'remote', 'submitted', 1, 60, '{}', now() - interval '2 days', $4, 'ai_marked', $5) returning id`,
      [ids.thandi, roleId, ops, JSON.stringify(result), JSON.stringify(report)],
    ))!.id;
    ids.interview = (await one(
      `insert into interviews (candidate_id, template_id, status, scheduled_at, location, interviewers, kind)
       values ($1, $2, 'scheduled', now() + interval '1 day', 'Fourways office', 'Lerato, Themba', 'first') returning id`,
      [ids.sipho, tpl],
    ))!.id;
    await q(
      `insert into reference_checks (candidate_id, referee_name, referee_company, relationship, phone, status, rating, recommend, notes, checked_by, checked_at)
       values ($1, 'Jan Smit', 'AquaPure', 'Line manager', '011 555 0101', 'completed', 4, 'yes', 'Reliable, early every day.', $2, now())`,
      [ids.thandi, ids.hr_manager],
    );
    ids.nomsa = (await one(
      `insert into employees (employee_no, first_name, last_name, job_title, department, start_date, probation_months, salary_enc, id_number_enc, bank_enc, address_enc, phone)
       values ('PF-004', 'Nomsa', 'Khumalo', 'Driver', 'Logistics', '2025-03-01', 2, $1, $2, $3, $4, '083 000 1111') returning id`,
      [seal(18500), seal("8805055009081"), seal("FNB 6200 1234 567"), seal("12 Main Rd, Fourways")],
    ))!.id;
    await q("insert into employees (first_name, last_name, job_title, status, start_date, end_date) values ('Peter', 'van Wyk', 'Technician', 'left', '2023-01-01', '2025-06-30')");
    await q("insert into leave_records (employee_id, type, start_date, end_date, days, status) values ($1, 'annual', current_date - 1, current_date + 1, 3, 'approved')", [ids.nomsa]);
    await q("insert into employee_notes (employee_id, kind, title, valid_until) values ($1, 'written_warning', 'Late for the morning run', current_date + 90)", [ids.nomsa]);
    ids.contract = (await one("insert into employment_contracts (employee_id, title, status, version, effective_date) values ($1, 'Contract of employment', 'sent', 1, '2025-03-01') returning id", [ids.nomsa]))!.id;
  });

  after(async () => {
    await db?.db()?.end();
  });

  test("find_candidates: by name, contact and vacancy; closed candidates only when asked or named", async () => {
    const both = await run("hr_manager", "find_candidates", { name_or_contact: "thandi" });
    assert.equal(both.total_matching, 2);
    assert.deepEqual(both.candidates.map((c: { name: string }) => c.name).sort(), ["Thandi Mokoena", "Thandi Nkosi"]);
    const one = await run("interviewer", "find_candidates", { name_or_contact: "Thandi Mok" });
    assert.equal(one.candidates.length, 1);
    assert.equal(one.candidates[0].stage, "Assessment completed");
    assert.equal(one.candidates[0].link, `/candidates/${ids.thandi}`);
    const phone = await run("hr_manager", "find_candidates", { name_or_contact: "0821234567" });
    assert.equal(phone.candidates[0].name, "Thandi Mokoena");
    const ops = await run("hr_manager", "find_candidates", { vacancy: "operations" });
    assert.deepEqual(ops.candidates.map((c: { name: string }) => c.name).sort(), ["Sipho Dlamini", "Thandi Mokoena"]);
    const all = await run("hr_manager", "find_candidates", { vacancy: "operations", include_closed: true });
    assert.equal(all.candidates.length, 3, "the anonymised applicant never shows");
    const rejected = await run("hr_manager", "find_candidates", { name_or_contact: "Lerato" });
    assert.equal(rejected.candidates[0].stage, "Rejected");
    const none = await run("hr_manager", "find_candidates", { name_or_contact: "Zanele" });
    assert.equal(none.total_matching, 0);
  });

  test("candidate_details: the full picture, no salary expectation, ID number only for sensitive and only when asked", async () => {
    audits.length = 0;
    const d = await run("hr_manager", "candidate_details", { candidate_id: ids.thandi });
    assert.equal(d.stage, "Assessment completed");
    assert.equal(d.next_step, "Review and confirm the results");
    assert.equal(d.notes.count, 1);
    assert.equal(d.assessments.latest.score, "72%");
    assert.match(d.assessments.latest.recommendation, /Recommended \(advisory\)/);
    assert.equal(d.reference_checks.completed, 1);
    assert.equal(d.details.currentEmployer, "AquaPure");
    assert.ok(!("id_number" in d));
    assert.doesNotMatch(JSON.stringify(d), /31,000|salaryExpectation/);
    const withId = await run("hr_manager", "candidate_details", { candidate_id: ids.thandi, include_private: true });
    assert.equal(withId.id_number, "9001015009087");
    assert.deepEqual(audits, [{ action: "elara.viewed_sensitive", entity: "candidate", id: ids.thandi }]);
    const interviewer = await run("interviewer", "candidate_details", { candidate_id: ids.thandi, include_private: true });
    assert.match(interviewer.id_number, /Not available to your role/);
    const missing = await runTool(as("hr_manager"), "candidate_details", { candidate_id: 99999 });
    assert.equal(missing.isError, true);
  });

  test("pipeline, needing action, vacancies", async () => {
    const p = await run("interviewer", "pipeline_summary", {});
    assert.equal(p.active_candidates, 3);
    assert.deepEqual(p.phases.map((x: { phase: string }) => x.phase), ["Shortlisted", "Assessment", "Interview"]);
    const n = await run("hr_manager", "candidates_needing_action", {});
    const thandi = n.candidates.find((c: { name: string }) => c.name === "Thandi Mokoena");
    // the same next step as the dashboard and the pipeline board
    assert.match(thandi.action, /Check the AI's marks and confirm the result/);
    assert.ok(n.candidates.some((c: { name: string }) => c.name === "Thandi Nkosi"));
    assert.ok(!n.candidates.some((c: { name: string }) => c.name === "Sipho Dlamini"), "an interview booked for tomorrow needs nothing yet");
    const v = await run("hr_manager", "vacancies", {});
    assert.equal(v.vacancies.length, 2);
    const ops = await run("hr_manager", "vacancies", { vacancy: "operations" });
    assert.match(ops.vacancies[0].advert_approved, /^Yes/);
    assert.equal(ops.vacancies[0].active_in_pipeline, 2);
    assert.equal(ops.vacancies[0].closing_date, "30 Nov 2026");
  });

  test("assessments: results with the advisory AI evaluation, and the review queue", async () => {
    const r = await run("hr_manager", "assessment_results", { candidate_id: ids.thandi });
    assert.equal(r.score, "72%");
    assert.equal(r.recommendation, "Recommended");
    assert.equal(r.recommendation_is_advisory, true);
    assert.equal(r.competencies[0].score, "90%");
    assert.match(r.ai_evaluation.advisory, /not a decision/);
    assert.equal(r.outcome, "Not confirmed by HR yet");
    const q2 = await run("hr_manager", "assessments_awaiting_review", {});
    assert.equal(q2.awaiting_review, 1);
    assert.equal(q2.assessments[0].link, `/tests/${ids.attempt}`);
    const none = await runTool(as("hr_manager"), "assessment_results", { candidate_id: ids.sipho });
    assert.equal(none.isError, true);
  });

  test("interviews and references", async () => {
    const u = await run("interviewer", "upcoming_interviews", {});
    assert.equal(u.upcoming[0].candidate, "Sipho Dlamini");
    assert.equal(u.upcoming[0].location, "Fourways office");
    const s = await run("interviewer", "interview_scorecard", { candidate_id: ids.sipho });
    assert.equal(s.status, "scheduled");
    const hr = await run("hr_manager", "reference_checks", { candidate_id: ids.thandi });
    assert.equal(hr.references[0].phone, "011 555 0101");
    assert.equal(hr.references[0].would_recommend, "Yes");
    const iv = await run("interviewer", "reference_checks", { candidate_id: ids.thandi });
    assert.ok(!("phone" in iv.references[0]), "referee numbers are for people who manage recruitment");
  });

  test("employees: salary needs pay, protected details need sensitive, both only when asked", async () => {
    audits.length = 0;
    const f = await run("finance_manager", "find_employees", { name: "nomsa" });
    assert.equal(f.employees[0].employee_no, "PF-004");
    const plain = await run("finance_manager", "employee_details", { employee_id: ids.nomsa });
    assert.doesNotMatch(JSON.stringify(plain), /18,500|8805055009081|FNB/);
    assert.ok(!("active_warnings" in plain), "finance doesn't see notes and warnings");
    const fin = await run("finance_manager", "employee_details", { employee_id: ids.nomsa, include_private: true });
    assert.equal(fin.monthly_salary, "R18,500.00");
    assert.ok(!("id_number" in fin));
    assert.match(fin.protected_details, /aren't part of your access/);
    assert.doesNotMatch(fin.protected_details, /HR|Director|Senior Manager/, "never says who can");
    const hr = await run("hr_manager", "employee_details", { employee_id: ids.nomsa, include_private: true });
    assert.equal(hr.id_number, "8805055009081");
    assert.equal(hr.bank_details, "FNB 6200 1234 567");
    assert.equal(hr.active_warnings[0].kind, "Written warning");
    assert.equal(hr.contract.status, "Sent for signing");
    assert.equal(audits.length, 2);
    const left = await run("hr_manager", "find_employees", {});
    assert.ok(!left.employees.some((e: { name: string }) => e.name === "Peter van Wyk"), "people who left only when asked");
  });

  test("leave, contracts and the dashboard", async () => {
    const l = await run("finance_manager", "leave_balances", {});
    assert.equal(l.on_leave_today[0].name, "Nomsa Khumalo");
    const one = await run("hr_manager", "leave_balances", { employee_id: ids.nomsa });
    assert.equal(one.recent_leave[0].days, 3);
    const c = await run("hr_manager", "contracts_status", {});
    assert.equal(c.by_status["Sent for signing"], 1);
    assert.equal(c.without_signed_contract[0].name, "Nomsa Khumalo");
    const finDash = await run("finance_manager", "dashboard_summary", {});
    assert.ok(finDash.team && !finDash.recruitment);
    assert.equal(finDash.team.on_leave_today, 1);
    const ivDash = await run("interviewer", "dashboard_summary", {});
    assert.ok(ivDash.recruitment && !ivDash.team);
    assert.equal(ivDash.recruitment.open_vacancies, 1);
    assert.equal(ivDash.recruitment.interviews_next_7_days, 1);
    assert.equal(ivDash.recruitment.average_score_90_days, "72%");
  });

  test("how_to and message_draft", async () => {
    const steps = await run("interviewer", "how_to", { topic: "send_assessment" });
    assert.ok(steps.steps.length >= 3);
    assert.equal(steps.note, "This isn't part of your access.", "never says who can");
    const list = await run("finance_manager", "how_to", {});
    assert.ok(list.guides.length >= 10);
    const d = await run("hr_manager", "message_draft", { candidate_id: ids.sipho, template: "interview_invite" });
    assert.equal(d.sent, false);
    assert.match(d.text, /^Dear Sipho,/);
    assert.match(d.text, /Fourways office/);
    assert.deepEqual(d.missing, []);
  });

  test("a conversation: answered with look-ups, kept for its owner only, with a daily limit", async () => {
    const hr: SessionUser = { ...user("hr_manager"), id: ids.hr_manager };
    const { model, seen } = fakeModel([
      reply([call("t1", "find_candidates", { name_or_contact: "Thandi Mokoena" })], "tool_use"),
      reply([say(`[Thandi Mokoena](/candidates/${ids.thandi}) is at Assessment completed.`)], "end_turn"),
      reply([say("She scored 72%.")], "end_turn"),
    ]);
    const events: ElaraEvent[] = [];
    const first = await askElara(hr, "Where is Thandi Mokoena?", null, { model, onEvent: (e) => events.push(e) });
    assert.match(first.answer, /Assessment completed/);
    assert.deepEqual(first.tools, ["Looking up candidates"]);
    assert.ok(events.some((e) => e.type === "tool"));
    // the look-up really ran against the database
    const toolResult = (seen[1].messages[2].content as { content: string }[])[0].content;
    assert.match(toolResult, /Thandi Mokoena/);
    const second = await askElara(hr, "What did she score?", first.conversationId, { model });
    assert.equal(second.conversationId, first.conversationId);
    // earlier turns go back as plain text
    assert.deepEqual(seen[2].messages.map((m) => m.role), ["user", "assistant", "user"]);
    assert.equal(typeof seen[2].messages[1].content, "string");
    // only the owner can carry it on
    const other: SessionUser = { ...user("senior_manager"), id: ids.senior_manager };
    await assert.rejects(askElara(other, "Hi", first.conversationId, { model }), (e: Error & { status?: number }) => e.status === 404);
    const { currentConversation } = await import("../src/elara/chat.js");
    assert.equal((await currentConversation(hr))!.messages.length, 4);
    assert.equal(await currentConversation({ ...user("finance_manager"), id: ids.finance_manager }), null);
    // usage was logged against the person
    const logged = await db.one("select count(*)::int as n from ai_usage where feature = 'elara' and user_id = $1 and ok", [ids.hr_manager]);
    assert.equal(logged!.n, 2);
    // the daily limit
    const saved = config.elaraDailyLimit;
    config.elaraDailyLimit = 2;
    try {
      await assert.rejects(askElara(hr, "And Sipho?", first.conversationId, { model }), (e: Error & { status?: number }) => e.status === 429 && /daily limit/.test(e.message));
      const sm: SessionUser = { ...user("senior_manager"), id: ids.senior_manager };
      const smModel = fakeModel([reply([say("Hello.")], "end_turn")]).model;
      for (let i = 0; i < 3; i++) await askElara(sm, "Hello", null, { model: i === 0 ? smModel : fakeModel([reply([say("Hi.")], "end_turn")]).model });
    } finally {
      config.elaraDailyLimit = saved;
    }
  });

  test("every chat is kept with a title, carried on any day, listed newest first, renamed or deleted by its owner only", async () => {
    const chat = await import("../src/elara/chat.js");
    const me: SessionUser = { ...user("hr_manager"), id: ids.hr_manager };
    const other: SessionUser = { ...user("senior_manager"), id: ids.senior_manager };
    const one = await askElara(me, "how many interviews are booked this week?", null, { model: fakeModel([reply([say("Two.")], "end_turn")]).model });
    // AI off here: the title is the question's own words, as a heading
    for (let i = 0; i < 40 && !(await db.one<{ t: string | null }>("select title_enc as t from elara_conversations where id = $1", [one.conversationId]))!.t; i++)
      await new Promise((r) => setTimeout(r, 25));
    let c = await chat.conversationById(me, one.conversationId);
    assert.equal(c!.title, "How many interviews are booked this week");
    // yesterday's chat, and one from two months ago: still there, and carried on
    await db.q("update elara_conversations set day = current_date - 60, started_at = now() - interval '60 days', updated_at = now() - interval '60 days' where id = $1", [one.conversationId]);
    const fresh = await chat.newConversation(me);
    assert.notEqual(fresh, one.conversationId);
    assert.ok(await chat.conversationById(me, one.conversationId), "not cleared after 30 days");
    const again = await askElara(me, "And next week?", one.conversationId, { model: fakeModel([reply([say("One.")], "end_turn")]).model });
    assert.equal(again.conversationId, one.conversationId, "carried on, not a new one");
    // opening the panel shows the latest chat, whatever day it was
    assert.equal((await chat.currentConversation(me))!.id, one.conversationId);
    // the list: chats with something in them, newest first; empty ones left out; search in titles
    const two = await askElara(me, "Who starts on Monday?", null, { model: fakeModel([reply([say("Nobody.")], "end_turn")]).model });
    let list = await chat.listConversations(me);
    assert.equal(list[0].id, two.conversationId);
    assert.ok(list.some((x) => x.id === one.conversationId));
    assert.ok(!list.some((x) => x.messages === 0));
    assert.deepEqual((await chat.listConversations(me, "interviews")).map((x) => x.id), [one.conversationId]);
    // renamed: kept, not overwritten by a later title
    await chat.renameConversation(me, one.conversationId, "  Interviews this month  ");
    await chat.nameConversation(one.conversationId, "something else", "x", me.id);
    assert.equal((await chat.conversationById(me, one.conversationId))!.title, "Interviews this month");
    // someone else's: not found, not listed, not renamed or deleted
    assert.equal(await chat.conversationById(other, one.conversationId), null);
    assert.ok(!(await chat.listConversations(other)).some((x) => x.id === one.conversationId));
    await assert.rejects(chat.renameConversation(other, one.conversationId, "Mine"), (e: Error & { status?: number }) => e.status === 404);
    await assert.rejects(chat.deleteConversation(other, one.conversationId), (e: Error & { status?: number }) => e.status === 404);
    // deleted by its owner, with its messages
    await chat.deleteConversation(me, two.conversationId);
    assert.equal(await chat.conversationById(me, two.conversationId), null);
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from elara_messages where conversation_id = $1", [two.conversationId]))!.n, 0);
    list = await chat.listConversations(me);
    assert.ok(!list.some((x) => x.id === two.conversationId));
    // titles are kept sealed, like the chat
    const raw = (await db.one<{ t: string }>("select title_enc as t from elara_conversations where id = $1", [one.conversationId]))!.t;
    assert.doesNotMatch(raw, /Interviews this month/);
    c = await chat.conversationById(me, one.conversationId);
    assert.equal(c!.messages.length, 4);
  });

  test("with AI off Elara says so plainly", async () => {
    const saved = config.anthropicKey;
    config.anthropicKey = "";
    try {
      await assert.rejects(askElara({ ...user("hr_manager"), id: ids.hr_manager }, "Hi", null), (e: Error & { status?: number }) => e.status === 503 && /ANTHROPIC_API_KEY/.test(e.message));
    } finally {
      config.anthropicKey = saved;
    }
  });

  test("a rejected key, a timeout or a stop become plain messages, and failed questions don't count", async () => {
    const hr: SessionUser = { ...user("hr_manager"), id: ids.hr_manager };
    const before = await db.one<{ n: number }>("select count(*)::int as n from ai_usage where feature = 'elara' and not ok");
    const rejected: ElaraModel = async () => {
      throw Anthropic.APIError.generate(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, "invalid x-api-key", new Headers());
    };
    await assert.rejects(askElara(hr, "Who needs action?", null, { model: rejected }), (e: Error & { status?: number }) => e.status === 502 && /API key was rejected/.test(e.message) && !/x-api-key/.test(e.message));
    const after = await db.one<{ n: number }>("select count(*)::int as n from ai_usage where feature = 'elara' and not ok");
    assert.equal(after!.n, before!.n + 1, "the failure is logged for the AI Features page");
    // a person pressing Stop
    const ctrl = new AbortController();
    const slow: ElaraModel = (_p, _t, signal) => new Promise((_res, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))));
    const pending = askElara(hr, "Slow one", null, { model: slow, signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 20);
    await assert.rejects(pending, (e: Error & { status?: number }) => e.status === 499);
    const counted = await db.one<{ n: number }>("select count(*)::int as n from elara_messages where user_id = $1 and role = 'user' and not ok", [ids.hr_manager]);
    assert.ok(counted!.n >= 2, "unanswered questions are kept apart and don't use up the daily limit");
    // A conversation with only unanswered questions is carried on, not left behind empty.
    // (Questions are stored encrypted, so they are opened here to find them.)
    const { unseal } = await import("../src/crypto.js");
    const asked = await db.q<{ conversation_id: number; content: string }>("select conversation_id, content from elara_messages where user_id = $1 and role = 'user'", [ids.hr_manager]);
    const convs = [...new Set(asked.rows.filter((m) => ["Who needs action?", "Slow one"].includes(unseal<string>(m.content) ?? "")).map((m) => m.conversation_id))];
    assert.equal(convs.length, 1);
    assert.equal(await newConversation(hr), convs[0]);
  });

  test("small talk is answered at once: no AI, no daily question used, kept in the conversation", async () => {
    const hr: SessionUser = { ...user("hr_manager"), id: ids.hr_manager };
    const saved = { key: config.anthropicKey, limit: config.elaraDailyLimit };
    config.anthropicKey = "sk-ant-test-key-that-is-long-enough";
    config.elaraDailyLimit = 5;
    try {
      const usage = async () => (await db.one<{ n: number }>("select count(*)::int as n from ai_usage where feature = 'elara'"))!.n;
      const before = { usage: await usage(), left: (await import("../src/elara/chat.js")).dailyLeft };
      const leftBefore = await before.left(hr);
      const out = await answerSmallTalk(hr, "Hi Elara!", null, new Date("2026-10-14T07:00:00Z"));
      assert.ok(out);
      const first = hr.name.split(" ")[0];
      assert.ok([`Hi, ${first}! What can I help you with?`, `Hello, ${first}! How can I help?`].includes(out.answer), out.answer);
      assert.match(out.clip, /^prompt-hi(-2)?$/);
      assert.equal(await usage(), before.usage, "the AI wasn't asked");
      assert.equal(await before.left(hr), leftBefore, "today's questions untouched");
      const kept = await db.q("select role from elara_messages where conversation_id = $1 and ok order by id", [out.conversationId]);
      assert.deepEqual(kept.rows.map((r) => r.role), ["user", "assistant"]);
      // a real question is not small talk
      assert.equal(await answerSmallTalk(hr, "Hi, who is on leave today?", out.conversationId), null);
      // with the AI off, she's off for small talk too
      config.anthropicKey = "";
      await assert.rejects(answerSmallTalk(hr, "Hi", null), (e: Error & { status?: number }) => e.status === 503);
    } finally {
      config.anthropicKey = saved.key;
      config.elaraDailyLimit = saved.limit;
    }
  });

  test("she's told the screen, naming a record only for those who may open it, and whether they're listening", async () => {
    const hr: SessionUser = { ...user("hr_manager"), id: ids.hr_manager };
    const fin: SessionUser = { ...user("finance_manager"), id: ids.finance_manager };
    assert.match((await screenFor(hr, `/candidates/${ids.thandi}`))!, /candidate Thandi Mokoena \(candidate \d+, Operations Manager, Assessment completed\)/);
    assert.equal(await screenFor(fin, `/candidates/${ids.thandi}`), null, "Finance never hears a candidate's name");
    assert.equal(await screenFor(hr, "/team"), "the Employees list");
    assert.equal(await screenFor(hr, "https://evil.example/candidates/1"), null);
    assert.equal(await appNote(hr, "/nowhere", false), null);
    assert.equal(await appNote(hr, "/leave?x=1", true), "[From the app, not typed by them: they're on Leave; they're listening to your answer.]");
    // the note reaches the model in front of this question only, and isn't saved
    const { model, seen } = fakeModel([reply([say("Thandi is at Assessment completed.")], "end_turn")]);
    const note = await appNote(hr, `/candidates/${ids.thandi}`, true);
    const out = await askElara(hr, "How is she doing?", null, { model, note });
    const sent = seen[0].messages.at(-1)!.content as string;
    assert.ok(sent.startsWith("[From the app"), sent);
    assert.ok(sent.endsWith("How is she doing?"));
    const stored = await db.q("select content from elara_messages where conversation_id = $1 and role = 'user'", [out.conversationId]);
    const { unseal } = await import("../src/crypto.js");
    assert.deepEqual(stored.rows.map((r) => unseal(r.content)), ["How is she doing?"]);
    assert.match(ELARA_SYSTEM, /note from the app in square brackets/);
    assert.match(ELARA_SYSTEM, /first paragraph is what they hear/);
  });

  test("spoken answers are prepared once, for their owner, then streamed as ElevenLabs makes them", async () => {
    const saved = { a: config.anthropicKey, e: config.elevenLabsKey, cap: config.elaraVoiceMonthlyChars };
    try {
      config.anthropicKey = "sk-ant-test-key-that-is-long-enough";
      config.elevenLabsKey = "eleven-test";
      config.elaraVoiceMonthlyChars = 0;
      await db.q("update settings set value = value || '{\"elaraVoice\": true}' where key = 'ai'");
      const id = await prepareSpeech(ids.hr_manager, "**Thandi** is at Assessment completed.");
      assert.equal(takeSpeech(id, ids.director), null, "not someone else's");
      assert.equal(takeSpeech(id, ids.hr_manager), "Thandi is at Assessment completed.");
      assert.equal(takeSpeech(id, ids.hr_manager), null, "once only");
      let url = "";
      const chunks = (async (u: string) => {
        url = u;
        return new Response(new ReadableStream({ start: (c) => (c.enqueue(new Uint8Array([1, 2])), c.enqueue(new Uint8Array([3])), c.close()) }), { status: 200 });
      }) as unknown as typeof fetch;
      const res = await synthesizeStream("Hello.", new AbortController().signal, chunks);
      assert.match(url, /\/stream\?output_format=mp3_44100_128$/);
      const got: number[] = [];
      for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) got.push(...c);
      assert.deepEqual(got, [1, 2, 3]);
      const broke = (async () => new Response("no credits", { status: 402 })) as unknown as typeof fetch;
      await assert.rejects(synthesizeStream("Hello.", new AbortController().signal, broke), /out of credits/);
    } finally {
      config.anthropicKey = saved.a;
      config.elevenLabsKey = saved.e;
      config.elaraVoiceMonthlyChars = saved.cap;
    }
  });

  test("voice: off without a key, counted against the monthly cap when on", async () => {
    const saved = { a: config.anthropicKey, e: config.elevenLabsKey, cap: config.elaraVoiceMonthlyChars };
    const mp3 = (async () => new Response(Buffer.from([1, 2, 3]), { status: 200 })) as unknown as typeof fetch;
    try {
      config.anthropicKey = "sk-ant-test-key-that-is-long-enough";
      config.elevenLabsKey = "";
      await assert.rejects(speakAnswer(ids.hr_manager, "Hello.", mp3), /ELEVENLABS_API_KEY/);
      config.elevenLabsKey = "eleven-test";
      config.elaraVoiceMonthlyChars = 40;
      const out = await speakAnswer(ids.hr_manager, "**Hello** there, [Thandi](/candidates/1).", mp3);
      assert.equal(out.length, 3);
      const used = await db.one("select coalesce(sum(chars), 0)::int as n from elara_voice_usage");
      assert.equal(used!.n, "Hello there, Thandi.".length);
      await assert.rejects(speakAnswer(ids.hr_manager, "This sentence is far too long for what is left of the allowance.", mp3), (e: Error & { status?: number }) => e.status === 429);
      await db.q("update settings set value = value || '{\"elaraVoice\": false}' where key = 'ai'");
      await assert.rejects(speakAnswer(ids.hr_manager, "Hi.", mp3), /switched off/);
    } finally {
      config.anthropicKey = saved.a;
      config.elevenLabsKey = saved.e;
      config.elaraVoiceMonthlyChars = saved.cap;
    }
  });
});
