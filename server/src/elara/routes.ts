// Elara assistant: chat (tool use over HR data, permission-aware) and voice (ElevenLabs).
// Mounted at /api/elara behind requireUser.
//
//   GET  /status              { enabled, voiceEnabled, voiceReason, dailyLeft, dailyLimit }
//   GET  /conversation        their latest conversation (owner only, any day) with its messages
//   POST /conversations       start a new conversation → { conversation }
//   GET  /conversations       every chat they have, titled, newest first (?q= searches the titles)
//   GET|PATCH|DELETE /conversations/:id   open one, rename it { title }, delete it
//   POST /chat                { question, conversationId? } → { conversationId, answer, tools, dailyLeft }
//   POST /chat/stream         the same as server-sent events:
//                               tool  {name, label}   a look-up started ("Looking up candidates")
//                               delta {text}          words of the answer as they are written
//                               done  {conversationId, answer, tools, dailyLeft}
//                               error {message, status}
//   POST /voice               { text } → audio/mpeg (the answer, cleaned up and spoken)
//   POST /listen              audio (the request body) → { text }: a question asked aloud, heard by Groq's Whisper
//   GET  /tutorials           { progress, playable, linesVoice }: where this person is in each tutorial, which lines have
//                             audio, and whether the others are made in her voice as they're played
//   PUT  /tutorials/:id       { step, completed } → saves their place
//   GET  /clips/:key          the audio for one tutorial line or short prompt; made in her voice on its first play
//   Senior Manager and Directors (settings): GET /clips (every line and its audio), POST /clips/prepare (make Elara's
//   voice for the next lines), POST /clips/upload (the owner's recordings, named by line), DELETE /clips/:key
import express, { Router, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import { tutorialById } from "../../../shared/elara-tutorials.js";
import { requireCap } from "../auth.js";
import { q } from "../db.js";
import { aiEnabled } from "../ai.js";
import { audit } from "../audit.js";
import { config } from "../config.js";
import { HttpError, messageFor, rateLimiter } from "../http.js";
import {
  answerSmallTalk,
  askElara,
  conversationById,
  currentConversation,
  dailyLeft,
  deleteConversation,
  giveBack,
  listConversations,
  newConversation,
  preflight,
  QUESTION_MAX,
  renameConversation,
  unlimited,
  type ElaraEvent,
} from "./chat.js";
import { appNote } from "./context.js";
import { CLIP_MAX_BYTES, clipAudio, clipStates, firstPlay, linesOnFirstPlay, playableKeys, prepareClips, removeClip, saveRecording } from "./clips.js";
import { hear, listenOn } from "./listen.js";
import { linesVoiceState, prepareSpeech, speakAnswer, synthesizeStream, takeSpeech, voiceState } from "./voice.js";

export const elaraRouter = Router();

const askSchema = z.object({
  question: z.string({ error: "Ask Elara something first." }).trim().min(1, "Ask Elara something first.").max(QUESTION_MAX, `Keep it under ${QUESTION_MAX.toLocaleString("en-US")} characters.`),
  conversationId: z.number({ error: "That conversation wasn't found. Start a new one." }).int().positive().nullish(),
  /** The page they asked from (its address), so "this candidate" means the one on screen. */
  page: z.string().max(300).optional(),
  /** They asked aloud, or her voice is on: she opens with a short spoken answer. */
  listening: z.boolean().optional(),
});

// A person types a question every few seconds at most; anything faster is a stuck client.
const askLimiter = rateLimiter(12, 60_000);
const voiceLimiter = rateLimiter(20, 60_000);
const slowDown = (ok: boolean) => {
  if (!ok) throw new HttpError(429, "That's a lot of questions in a minute. Wait a moment, then try again.");
};

/** Like parse(), but the message is just the plain words (people read it in the panel). */
function check<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, r.error.issues[0]?.message ?? "Check your question and try again.");
  return r.data;
}

/** Audit entries written while answering are recorded as the person asking. */
const auditAs = (req: Request) => (action: string, entity: string, id: number, detail?: Record<string, unknown>) => audit(req, action, entity, id, detail);

elaraRouter.get("/status", async (req, res) => {
  const u = req.user!;
  const voice = await voiceState();
  res.json({
    enabled: aiEnabled(),
    voiceEnabled: voice.enabled,
    voiceReason: voice.reason,
    listen: listenOn(),
    dailyLeft: await dailyLeft(u),
    dailyLimit: unlimited(u) || !config.elaraDailyLimit ? null : config.elaraDailyLimit,
  });
});

elaraRouter.get("/conversation", async (req, res) => {
  res.json({ conversation: await currentConversation(req.user!) });
});

elaraRouter.post("/conversations", async (req, res) => {
  res.json({ conversation: { id: await newConversation(req.user!), title: null, messages: [] } });
});

// every chat, kept until its owner deletes it, with a title (the owner, 25 Oct 2026)
elaraRouter.get("/conversations", async (req, res) => {
  res.json({ conversations: await listConversations(req.user!, String(req.query.q ?? "").slice(0, 100)) });
});

const convId = (req: Request) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, "That conversation wasn't found.");
  return id;
};

elaraRouter.get("/conversations/:id", async (req, res) => {
  const c = await conversationById(req.user!, convId(req));
  if (!c) throw new HttpError(404, "That conversation wasn't found.");
  res.json({ conversation: c });
});

elaraRouter.patch("/conversations/:id", async (req, res) => {
  const { title } = check(z.object({ title: z.string().trim().min(1, "Give it a name.").max(80, "Keep the name under 80 characters.") }), req.body);
  await renameConversation(req.user!, convId(req), title);
  res.json({ ok: true });
});

elaraRouter.delete("/conversations/:id", async (req, res) => {
  await deleteConversation(req.user!, convId(req));
  res.json({ ok: true });
});

elaraRouter.post("/chat", async (req, res) => {
  const b = check(askSchema, req.body);
  slowDown(askLimiter(`u${req.user!.id}`));
  const quick = await answerSmallTalk(req.user!, b.question, b.conversationId ?? null);
  if (quick) return void res.json(quick);
  const ctrl = new AbortController();
  res.on("close", () => !res.writableFinished && ctrl.abort());
  const note = await appNote(req.user!, b.page, !!b.listening);
  res.json(await askElara(req.user!, b.question, b.conversationId ?? null, { audit: auditAs(req), signal: ctrl.signal, note }));
});

elaraRouter.post("/chat/stream", async (req, res: Response) => {
  const b = check(askSchema, req.body);
  slowDown(askLimiter(`u${req.user!.id}`));
  // Small talk is answered at once, in the same events, without the AI.
  const quick = await answerSmallTalk(req.user!, b.question, b.conversationId ?? null);
  if (quick) {
    res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
    res.write(`event: delta\ndata: ${JSON.stringify({ text: quick.answer })}\n\n`);
    res.write(`event: done\ndata: ${JSON.stringify(quick)}\n\n`);
    return void res.end();
  }
  // Problems known before the answer starts (Elara off, daily limit, someone else's
  // conversation) go back as a normal JSON error with its status code. This also takes the
  // question's place in today's limit, which askElara gives back if it isn't answered.
  const prepared = await preflight(req.user!, b.conversationId ?? null);
  try {
    res.status(200).set({
      "Content-Type": "text/event-stream; charset=utf-8",
      // no-transform keeps the compression middleware from buffering the stream
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
      Connection: "keep-alive",
    });
    res.flushHeaders();
  } catch (e) {
    await giveBack(prepared.slot);
    throw e;
  }
  const flush = () => (res as Response & { flush?: () => void }).flush?.();
  const send = (event: string, data: unknown) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    flush();
  };
  // A comment line now and then keeps proxies from closing a quiet connection.
  const beat = setInterval(() => {
    if (!res.writableEnded) res.write(": still here\n\n");
    flush();
  }, 15_000);
  const ctrl = new AbortController();
  res.on("close", () => !res.writableFinished && ctrl.abort());
  try {
    const out = await askElara(req.user!, b.question, prepared.conversationId, {
      prepared,
      note: await appNote(req.user!, b.page, !!b.listening),
      audit: auditAs(req),
      signal: ctrl.signal,
      onEvent: (e: ElaraEvent) => (e.type === "tool" ? send("tool", { name: e.name, label: e.label }) : send("delta", { text: e.text })),
    });
    send("done", out);
  } catch (e) {
    const err = e instanceof HttpError ? e : null;
    if (!err) console.error("[elara stream]", (e as Error)?.message ?? e);
    send("error", { message: err ? messageFor(err, req) : "Elara couldn't answer that just now. Try again in a moment.", status: err?.status ?? 500 });
  } finally {
    clearInterval(beat);
    res.end();
  }
});

elaraRouter.post("/voice", async (req, res) => {
  const b = check(z.object({ text: z.string({ error: "There's nothing to say." }).trim().min(1, "There's nothing to say.").max(8000, "That answer is too long to read aloud.") }), req.body);
  slowDown(voiceLimiter(`u${req.user!.id}`));
  const audio = await speakAnswer(req.user!.id, b.text);
  res.set({ "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "Content-Length": String(audio.length) });
  res.send(audio);
});

// Spoken answers, streamed (the owner, 14 Oct 2026): POST /voice/prepare checks and keeps the words, then the
// <audio> element fetches GET /voice/play/:id, which passes ElevenLabs' audio on as it is made, so she starts speaking
// in about a second. The characters are counted when the audio starts.
elaraRouter.post("/voice/prepare", async (req, res) => {
  const b = check(z.object({ text: z.string({ error: "There's nothing to say." }).trim().min(1, "There's nothing to say.").max(8000, "That answer is too long to read aloud.") }), req.body);
  slowDown(voiceLimiter(`u${req.user!.id}`));
  const id = await prepareSpeech(req.user!.id, b.text);
  res.json({ url: `/api/elara/voice/play/${id}` });
});

elaraRouter.get("/voice/play/:id", async (req, res) => {
  const text = takeSpeech(String(req.params.id), req.user!.id);
  if (!text) throw new HttpError(404, "That answer has already been played. Press play again.");
  const ctrl = new AbortController();
  res.on("close", () => !res.writableFinished && ctrl.abort());
  const upstream = await synthesizeStream(text, ctrl.signal);
  await q("insert into elara_voice_usage (user_id, chars) values ($1, $2)", [req.user!.id, text.length]);
  res.status(200).set({ "Content-Type": "audio/mpeg", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  try {
    for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
      if (ctrl.signal.aborted) break;
      res.write(Buffer.from(chunk));
    }
  } catch (e) {
    if (!ctrl.signal.aborted) console.warn("[elara voice] stream cut:", (e as Error)?.message ?? e);
  } finally {
    res.end();
  }
});

// ------------------------------------------------------------------ asking aloud (§34)

const listenLimiter = rateLimiter(20, 60_000);
elaraRouter.post("/listen", express.raw({ type: () => true, limit: "8mb" }), async (req, res) => {
  slowDown(listenLimiter(`u${req.user!.id}`));
  const audio = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const text = await hear(audio, String(req.headers["content-type"] ?? "audio/webm"));
  res.json({ text });
});

// ------------------------------------------------------------------ tutorials (§32)

elaraRouter.get("/tutorials", async (req, res) => {
  const rows = (
    await q<{ tutorial_id: string; step: number; completed_at: string | null }>(
      "select tutorial_id, step, completed_at from elara_tutorial_progress where user_id = $1",
      [req.user!.id],
    )
  ).rows;
  res.json({
    progress: Object.fromEntries(rows.map((r) => [r.tutorial_id, { step: r.step, completed: !!r.completed_at }])),
    playable: await playableKeys(),
    linesVoice: await linesOnFirstPlay(),
  });
});

elaraRouter.put("/tutorials/:id", async (req, res) => {
  const t = tutorialById(String(req.params.id));
  if (!t) throw new HttpError(404, "That tutorial wasn't found.");
  const b = check(z.object({ step: z.number().int().min(0).max(t.steps.length - 1), completed: z.boolean().optional() }), req.body);
  await q(
    `insert into elara_tutorial_progress (user_id, tutorial_id, step, completed_at) values ($1, $2, $3, case when $4 then now() end)
     on conflict (user_id, tutorial_id) do update set step = excluded.step, updated_at = now(),
       completed_at = coalesce(elara_tutorial_progress.completed_at, excluded.completed_at)`,
    [req.user!.id, t.id, b.step, !!b.completed],
  );
  res.json({ ok: true });
});

// ------------------------------------------------------------------ Elara's lines as audio (§32, §35)

elaraRouter.get("/clips", requireCap("settings"), async (_req, res) => {
  const voice = await linesVoiceState();
  res.json({ clips: await clipStates(), voiceEnabled: voice.enabled, voiceReason: voice.reason });
});

elaraRouter.post("/clips/prepare", requireCap("settings"), async (req, res) => {
  const out = await prepareClips(req.user!.id);
  await audit(req, "elara.clips_prepared", "elara", 0, { made: out.made, chars: out.chars });
  res.json(out);
});

const recordings = multer({ storage: multer.memoryStorage(), limits: { fileSize: CLIP_MAX_BYTES, files: 80 } });
elaraRouter.post("/clips/upload", requireCap("settings"), recordings.array("files", 80), async (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!files.length) throw new HttpError(400, "Choose the recordings to upload.");
  const saved: string[] = [];
  const refused: { file: string; why: string }[] = [];
  for (const f of files) {
    try {
      saved.push(await saveRecording(f.originalname, f.buffer, req.user!.id));
    } catch (e) {
      refused.push({ file: f.originalname, why: e instanceof HttpError ? e.message : "Couldn't be saved." });
    }
  }
  if (saved.length) await audit(req, "elara.clips_uploaded", "elara", 0, { keys: saved });
  res.json({ saved, refused });
});

elaraRouter.delete("/clips/:key", requireCap("settings"), async (req, res) => {
  const key = String(req.params.key);
  if (!(await removeClip(key))) throw new HttpError(404, "There's no audio for that line.");
  await audit(req, "elara.clip_removed", "elara", 0, { key });
  res.json({ ok: true });
});

elaraRouter.get("/clips/:key", async (req, res) => {
  const key = String(req.params.key);
  const clip = await clipAudio(key);
  if (clip) {
    if (req.headers["if-none-match"] === clip.etag) return void res.status(304).end();
    // checked with the server on every play (a 304 when unchanged), so new words or a new recording are heard at once
    res.set({ "Content-Type": clip.mime, "Cache-Control": "private, no-cache", ETag: clip.etag, "Content-Length": String(clip.audio.length) });
    return void res.send(clip.audio);
  }
  // nobody has prepared this line: made in her voice now, streamed as it's made, and kept for next time
  let started = false;
  await firstPlay(key, req.user!.id, {
    start: () => {
      started = true;
      res.status(200).set({ "Content-Type": "audio/mpeg", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
      res.flushHeaders();
    },
    write: (chunk) => {
      if (!res.destroyed) res.write(chunk);
    },
  });
  if (!started) throw new HttpError(404, "No audio for that line yet.");
  res.end();
});
