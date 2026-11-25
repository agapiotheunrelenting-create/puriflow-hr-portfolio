// Elara's tutorials, short prompts and asking aloud (master spec §32–35). The data checks run anywhere; the rest needs
// TUTOR_TEST_DATABASE_URL, a scratch database whose name ends in _test (it is wiped).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import express from "express";
import pg from "pg";
import { allElaraLines, ELARA_PROMPTS, promptClipKey, spokenStep, stepsFor, tutorialById, TUTORIALS, tutorialClipKey } from "../../shared/elara-tutorials.js";
import type { Cap, Role, SessionUser } from "../src/auth.js";
import { capsFor } from "../src/auth.js";
import { config } from "../src/config.js";
import { audioKind } from "../src/elara/clips.js";
import { hear, setListenClient } from "../src/elara/listen.js";
import { errorHandler } from "../src/http.js";

const appRoutes = [...readFileSync(new URL("../../web/src/App.tsx", import.meta.url), "utf8").matchAll(/path="([^"]+)"/g)].map((m) => m[1]!);
const ALL_CAPS = new Set<string>(["senior_manager", "director", "hr_manager", "finance_manager", "interviewer"].flatMap((r) => capsFor(r as Role)));

describe("the tutorials", () => {
  test("every screen a tutorial opens is a real page, and every permission named exists", () => {
    for (const t of TUTORIALS) {
      for (const route of [t.route, ...t.steps.map((s) => s.route).filter(Boolean)]) assert.ok(appRoutes.includes(route!), `${t.id}: ${route} is not a page`);
      for (const c of t.caps) assert.ok(ALL_CAPS.has(c as Cap), `${t.id}: no permission called ${c}`);
    }
  });

  test("short: a sentence or two a step, and no line said twice", () => {
    for (const t of TUTORIALS) for (const s of t.steps) assert.ok(spokenStep(s.say).length <= 260, `${t.id} · ${s.title} is ${spokenStep(s.say).length} characters`);
    const keys = allElaraLines().map((l) => l.key);
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(keys.every((k) => /^(tut|prompt)-[a-z0-9-]+$/.test(k)), "keys are file names");
    assert.equal(tutorialClipKey("vacancies", 1), "tut-vacancies-2");
    assert.equal(promptClipKey("listening"), "prompt-listening");
  });

  test("the welcome tour opens each section a person can use, and skips the ones they can't", () => {
    const tour = tutorialById("welcome")!;
    const titlesFor = (role: Role) => stepsFor(tour, (c) => capsFor(role).includes(c as Cap)).map((i) => tour.steps[i]!.title);
    const all = titlesFor("director");
    for (const t of ["Hello", "Dashboard", "Hiring", "Assessments", "Employees", "Documents", "Training", "Leave and pay", "Settings", "The top bar"]) assert.ok(all.includes(t), t);
    const interviewer = titlesFor("interviewer");
    assert.ok(interviewer.includes("Hiring") && interviewer.includes("Settings"));
    assert.ok(!interviewer.includes("Employees") && !interviewer.includes("Leave and pay"), "no step for a screen they can't open");
    // each section's step opens its screen and points at its menu entry
    for (const s of tour.steps.filter((x) => x.caps)) assert.ok(s.route && s.spot, s.title);
    // the ending says how to hear it again
    assert.match(ELARA_PROMPTS.find((p) => p.id === "done")!.say, /Start again/);
  });

  test("the spec's areas are covered, and its short prompts are all there", () => {
    const titles = TUTORIALS.map((t) => t.title.toLowerCase()).join(" | ");
    for (const area of ["dashboard", "vacancies", "candidates", "pipeline", "assessments", "question bank", "interviews", "employees", "contracts", "duties", "performance", "disciplinary", "employee files", "settings", "elara"])
      assert.ok(titles.includes(area), `no tutorial for ${area}`);
    const said = ELARA_PROMPTS.map((p) => p.say);
    for (const line of ["I'm listening.", "Let me check that for you.", "One moment.", "Here's what I found.", "Let me explain that.", "Would you like me to go over that again?", "I couldn't find that yet.", "Have a question? Ask right away — I'm listening."])
      assert.ok(said.includes(line), line);
  });
});

describe("asking aloud", () => {
  test("audio is recognised by what it is, not its name", () => {
    assert.equal(audioKind(Buffer.from("ID3\u0004\u0000\u0000\u0000")), "audio/mpeg");
    assert.equal(audioKind(Buffer.from([0xff, 0xfb, 0x90, 0x00])), "audio/mpeg");
    assert.equal(audioKind(Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypM4A ")])), "audio/mp4");
    assert.equal(audioKind(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE")])), "audio/wav");
    assert.equal(audioKind(Buffer.from("OggS\u0000")), "audio/ogg");
    assert.equal(audioKind(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01])), "audio/webm");
    assert.equal(audioKind(Buffer.from("%PDF-1.4")), null);
  });

  test("Whisper's words come back; silence it imagines as 'Thank you.' is nothing", async () => {
    setListenClient(async () => "Who is on leave this week?");
    assert.equal(await hear(Buffer.alloc(60_000, 1), "audio/webm"), "Who is on leave this week?");
    setListenClient(async () => "Thank you.");
    assert.equal(await hear(Buffer.alloc(9_000, 1), "audio/webm"), "");
    await assert.rejects(hear(Buffer.alloc(0), "audio/webm"), /Nothing was recorded/);
    setListenClient(null);
    const saved = config.groqKey;
    config.groqKey = "";
    try {
      await assert.rejects(hear(Buffer.alloc(100, 1), "audio/webm"), /GROQ_API_KEY/);
    } finally {
      config.groqKey = saved;
    }
  });
});

const DB_URL = process.env.TUTOR_TEST_DATABASE_URL ?? "";
const dbReady = /_test(\?|$)/.test(DB_URL);

describe("with a database", { skip: dbReady ? false : "set TUTOR_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let db: typeof import("../src/db.js");
  let clips: typeof import("../src/elara/clips.js");
  let base = "";
  let server: import("node:http").Server;
  const ids: Record<string, number> = {};
  let who: Role = "senior_manager";

  before(async () => {
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    await db.connect();
    clips = await import("../src/elara/clips.js");
    for (const role of ["senior_manager", "hr_manager", "interviewer"] as Role[])
      ids[role] = (await db.one("insert into users (email, name, role, password_hash) values ($1, $2, $3, 'x') returning id", [`${role}@puriflow.test`, `Test ${role}`, role]))!.id;
    const { elaraRouter } = await import("../src/elara/routes.js");
    const { sameOriginOnly } = await import("../src/csrf.js");
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: ids[who]!, email: `${who}@puriflow.test`, name: `Test ${who}`, role: who, theme: "system", must_change_password: false } as SessionUser;
      next();
    });
    // the app's own cross-site check sits in front of every /api route (it once refused the microphone's recordings)
    app.use("/api", sameOriginOnly);
    app.use("/api/elara", elaraRouter);
    app.use(errorHandler);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    await db?.db()?.end();
  });

  test("tutorial progress is each person's own, and a finished tutorial stays finished", async () => {
    who = "interviewer";
    const put = (id: string, body: unknown) => fetch(`${base}/api/elara/tutorials/${id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await put("welcome", { step: 1 })).status, 200);
    assert.equal((await put("nonsense", { step: 0 })).status, 404);
    assert.equal((await put("welcome", { step: 99 })).status, 400);
    let mine = await (await fetch(`${base}/api/elara/tutorials`)).json();
    assert.deepEqual(mine.progress.welcome, { step: 1, completed: false });
    await put("welcome", { step: 2, completed: true });
    await put("welcome", { step: 0 });
    mine = await (await fetch(`${base}/api/elara/tutorials`)).json();
    assert.deepEqual(mine.progress.welcome, { step: 0, completed: true });
    who = "hr_manager";
    assert.deepEqual((await (await fetch(`${base}/api/elara/tutorials`)).json()).progress, {});
  });

  test("Elara's lines: only for Senior Managers and Directors; recordings by name; her voice prepared on request and counted", async () => {
    who = "hr_manager";
    assert.equal((await fetch(`${base}/api/elara/clips`)).status, 403, "an HR manager can't manage the lines");
    who = "senior_manager";
    const list = await (await fetch(`${base}/api/elara/clips`)).json();
    assert.equal(list.clips.length, allElaraLines().length);
    assert.ok(list.clips.every((c: { source: string }) => c.source === "none"));
    assert.equal((await fetch(`${base}/api/elara/clips/tut-welcome-1`)).status, 404, "nothing to play yet");

    // the owner's recordings, named after their lines
    const form = new FormData();
    form.append("files", new Blob([Buffer.concat([Buffer.from("ID3\u0004\u0000"), Buffer.alloc(400, 7)])], { type: "audio/mpeg" }), "tut-welcome-1.mp3");
    form.append("files", new Blob([Buffer.from("not audio at all")], { type: "audio/mpeg" }), "tut-welcome-2.mp3");
    form.append("files", new Blob([Buffer.from("ID3\u0004\u0000xx")], { type: "audio/mpeg" }), "my-voice-note.mp3");
    const up = await (await fetch(`${base}/api/elara/clips/upload`, { method: "POST", body: form })).json();
    assert.deepEqual(up.saved, ["tut-welcome-1"]);
    assert.equal(up.refused.length, 2);
    const played = await fetch(`${base}/api/elara/clips/tut-welcome-1`);
    assert.equal(played.status, 200);
    assert.equal(played.headers.get("content-type"), "audio/mpeg");
    assert.equal((await fetch(`${base}/api/elara/clips/tut-welcome-1`, { headers: { "if-none-match": played.headers.get("etag")! } })).status, 304);

    // her voice: off without the keys; on, it makes the missing lines (never over a recording) and counts them
    await assert.rejects(clips.prepareClips(ids.senior_manager!, 3), (e: Error & { status?: number }) => e.status === 503);
    const saved = { a: config.anthropicKey, e: config.elevenLabsKey, cap: config.elaraVoiceMonthlyChars };
    const asked: string[] = [];
    const tts = (async (_u: string, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)).text);
      return new Response(Buffer.from([0xff, 0xfb, 1, 2]), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      config.anthropicKey = "sk-ant-test-key-that-is-long-enough";
      config.elevenLabsKey = "eleven-test";
      config.elaraVoiceMonthlyChars = 0;
      const first = await clips.prepareClips(ids.senior_manager!, 3, tts);
      assert.equal(first.made, 3);
      assert.equal(first.left, allElaraLines().length - 1 - 3);
      assert.ok(!asked.includes(spokenStep(TUTORIALS[0]!.steps[0]!.say)), "a recorded line isn't voiced over");
      assert.ok(asked.every((t) => !t.includes("**")), "the bold markers aren't read out");
      const used = await db.one<{ n: number }>("select coalesce(sum(chars), 0)::int as n from elara_voice_usage");
      assert.equal(used!.n, asked.reduce((n, t) => n + t.length, 0));
      // the monthly allowance holds
      config.elaraVoiceMonthlyChars = used!.n + 5;
      await assert.rejects(clips.prepareClips(ids.senior_manager!, 3, tts), (e: Error & { status?: number }) => e.status === 429);
    } finally {
      config.anthropicKey = saved.a;
      config.elevenLabsKey = saved.e;
      config.elaraVoiceMonthlyChars = saved.cap;
    }
    const states = await clips.clipStates();
    assert.equal(states.filter((c) => c.source === "generated").length, 3);
    assert.equal((await (await fetch(`${base}/api/elara/tutorials`)).json()).playable.length, 4);

    // audio for words that have since changed is never played over the new text: a generated line or a recording
    await db.q("update elara_clips set text_hash = 'old' where source = 'generated' and key = $1", [states.find((c) => c.source === "generated")!.key]);
    assert.equal((await (await fetch(`${base}/api/elara/tutorials`)).json()).playable.length, 3);
    await db.q("update elara_clips set text_hash = 'old' where key = 'tut-welcome-1'");
    assert.equal((await fetch(`${base}/api/elara/clips/tut-welcome-1`)).status, 404, "her voice is off here, so nothing is said");
    assert.equal((await clips.clipStates()).find((c) => c.key === "tut-welcome-1")!.current, false);
    // the browser checks with the server each time (new words or a new recording are heard at once)
    assert.match(played.headers.get("cache-control") ?? "", /no-cache/);

    assert.equal((await fetch(`${base}/api/elara/clips/tut-welcome-1`, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(`${base}/api/elara/clips/tut-welcome-1`)).status, 404);
  });

  test("a line nobody prepared is made in her voice on its first play, streamed, kept, and paid for once", async () => {
    who = "interviewer";
    const [line, other] = [allElaraLines().at(-1)!, allElaraLines().at(-2)!];
    const saved = { e: config.elevenLabsKey, cap: config.elaraVoiceMonthlyChars };
    let calls = 0;
    const tts = (async (u: string) => {
      calls++;
      assert.match(u, /\/stream\?output_format=/);
      return new Response(new ReadableStream({ start: (c) => (c.enqueue(new Uint8Array([0xff, 0xfb, 1])), c.enqueue(new Uint8Array([2, 3])), c.close()) }), { status: 200 });
    }) as unknown as typeof fetch;
    const sink = () => {
      const o = { started: 0, got: [] as number[], start: () => void o.started++, write: (b: Buffer) => void o.got.push(...b) };
      return o;
    };
    const usage = async () => (await db.one<{ n: number }>("select coalesce(sum(chars), 0)::int as n from elara_voice_usage"))!.n;
    try {
      // without the ElevenLabs key, nothing is made and the words stay on the card
      config.elevenLabsKey = "";
      assert.equal((await (await fetch(`${base}/api/elara/tutorials`)).json()).linesVoice, false);
      assert.equal(await clips.firstPlay(line.key, ids.interviewer!, sink(), tts), null);
      assert.equal((await fetch(`${base}/api/elara/clips/${line.key}`)).status, 404);
      assert.equal(calls, 0);

      config.elevenLabsKey = "eleven-test";
      config.elaraVoiceMonthlyChars = 0;
      assert.equal((await (await fetch(`${base}/api/elara/tutorials`)).json()).linesVoice, true);
      const before = await usage();
      const [a, b] = [sink(), sink()];
      const [x, y] = await Promise.all([clips.firstPlay(line.key, ids.interviewer!, a, tts), clips.firstPlay(line.key, ids.interviewer!, b, tts)]);
      assert.equal(calls, 1, "made once, though two asked for it");
      assert.deepEqual([a.started, b.started], [1, 1]);
      assert.deepEqual(a.got, [0xff, 0xfb, 1, 2, 3]);
      assert.deepEqual(b.got, a.got);
      assert.deepEqual([...x!], a.got);
      assert.deepEqual([...y!], a.got);
      assert.equal((await usage()) - before, spokenStep(line.text).length, "counted once");
      // kept: the next play is the saved line, not another one made
      const again = await fetch(`${base}/api/elara/clips/${line.key}`);
      assert.equal(again.status, 200);
      assert.deepEqual([...new Uint8Array(await again.arrayBuffer())], a.got);
      assert.equal(calls, 1);
      assert.ok((await (await fetch(`${base}/api/elara/tutorials`)).json()).playable.includes(line.key));

      // the monthly allowance holds
      config.elaraVoiceMonthlyChars = (await usage()) + 1;
      assert.equal(await clips.firstPlay(other.key, ids.interviewer!, sink(), tts), null);
      assert.equal((await fetch(`${base}/api/elara/clips/${other.key}`)).status, 404);
      assert.equal(calls, 1);
      // ElevenLabs refusing: nothing said, nothing kept
      config.elaraVoiceMonthlyChars = 0;
      const broke = (async () => new Response("no credits", { status: 402 })) as unknown as typeof fetch;
      const c = sink();
      assert.equal(await clips.firstPlay(other.key, ids.interviewer!, c, broke), null);
      assert.equal(c.started, 0);
      assert.equal(await clips.clipAudio(other.key), null);
      // a recording of words that have since changed: her voice for the new words takes its place, once
      await db.q("insert into elara_clips (key, text_hash, source, mime, audio) values ($1, 'old', 'recorded', 'audio/mpeg', '\\xfffb09')", [other.key]);
      assert.equal(await clips.clipAudio(other.key), null, "the old words aren't played");
      assert.ok(await clips.firstPlay(other.key, ids.interviewer!, sink(), tts));
      const now = await db.one<{ source: string }>("select source from elara_clips where key = $1", [other.key]);
      assert.equal(now!.source, "generated");
      assert.ok(await clips.clipAudio(other.key));
      assert.equal(calls, 2);
    } finally {
      config.elevenLabsKey = saved.e;
      config.elaraVoiceMonthlyChars = saved.cap;
    }
  });

  test("asking aloud over the route", async () => {
    who = "interviewer";
    setListenClient(async (audio, type) => `heard ${audio.length} bytes of ${type}`);
    try {
      const r = await fetch(`${base}/api/elara/listen`, { method: "POST", headers: { "content-type": "audio/webm", "sec-fetch-site": "same-origin" }, body: Buffer.alloc(50_000, 3) });
      assert.deepEqual(await r.json(), { text: "heard 50000 bytes of audio/webm" });
      // an iPhone's recording, sent the same way
      const ios = await fetch(`${base}/api/elara/listen`, { method: "POST", headers: { "content-type": "audio/mp4", "sec-fetch-site": "same-origin" }, body: Buffer.alloc(2_000, 3) });
      assert.deepEqual(await ios.json(), { text: "heard 2000 bytes of audio/mp4" });
      // a plain form from another site still isn't let in
      const forged = await fetch(`${base}/api/elara/listen`, { method: "POST", headers: { "content-type": "text/plain" }, body: "x".repeat(10) });
      assert.equal(forged.status, 403);
      const status = await (await fetch(`${base}/api/elara/status`)).json();
      assert.equal(status.listen, true);
    } finally {
      setListenClient(null);
    }
  });
});
