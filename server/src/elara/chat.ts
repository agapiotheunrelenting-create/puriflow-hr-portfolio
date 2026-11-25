// Elara's side of a conversation: the question goes to Claude with the tools this person may
// use; every tool Claude calls is run here, as that person (runTool: their role, their caps),
// and the result goes back until Claude has an answer. The key never leaves the server.
//
// One request per step (at most MAX_STEPS), streamed so the panel shows the answer as it is
// written. The tools and the frozen instructions are cached; earlier questions and answers of
// the conversation are replayed as plain text (no earlier thinking or tool blocks), so
// nothing in the history is ever edited under a thinking block.
//
// Questions and answers are kept encrypted (they can hold ID, tax or bank numbers when someone
// allowed to see them asked), readable only by their owner through this app. Every chat is kept, with a title, until
// its owner deletes it, and can be carried on any day (the owner, 25 Oct 2026).
import Anthropic from "@anthropic-ai/sdk";
import * as z from "zod/v4";
import { AiCallError, aiEnabled, aiError, aiModel, anthropic, effortFor, failureKind, logUsage, noteAiOk, structured, usageOf } from "../ai.js";
import type { SessionUser } from "../auth.js";
import { config } from "../config.js";
import { seal, unseal } from "../crypto.js";
import { one, q } from "../db.js";
import { HttpError } from "../http.js";
import { saDay } from "./format.js";
import { systemBlocks } from "./prompt.js";
import { apiTools, runTool, toolLabel, type ToolContext } from "./tools.js";
import { smallTalkKind, smallTalkReply } from "../../../shared/elara-smalltalk.js";

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type BetaContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type StreamParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

export const QUESTION_MAX = 2000;
// Thinking can't be switched off on the current models and counts towards max_tokens, so this
// leaves it room; the instructions and low effort keep the answers themselves short.
const MAX_TOKENS = 8000;
const MAX_STEPS = 8;
const TURN_MS = 120_000;
const HISTORY_MESSAGES = 20;
/** How long the count of each day's questions is kept (for the daily limit). */
const KEEP_DAYS = 30;

export const elaraOff = () => new HttpError(503, "Elara is off: an administrator needs to add ANTHROPIC_API_KEY in Render (see AI features).");

// ---------------------------------------------------------------- the model, swappable for tests

/** One request to the model: streams the answer's words through onText and resolves with the whole message. */
export type ElaraModel = (params: StreamParams, onText: (delta: string) => void, signal: AbortSignal) => Promise<BetaMessage>;

const claude: ElaraModel = async (params, onText, signal) => {
  const stream = anthropic().beta.messages.stream(params, { signal });
  stream.on("text", (delta) => onText(delta));
  return stream.finalMessage();
};

/** The request settings for this person (everything but the messages). */
export function requestFor(user: SessionUser, now = new Date()): Omit<StreamParams, "messages"> {
  return {
    model: aiModel(),
    max_tokens: MAX_TOKENS,
    // If a safety classifier declines, the API retries on the model it recommends, in the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: systemBlocks(user, now),
    tools: apiTools(user),
    output_config: { effort: effortFor("elara") },
    // The tools + system prefix is cached by the breakpoint on the last system block; this
    // caches the growing conversation between the steps of one answer.
    cache_control: { type: "ephemeral" },
    metadata: { user_id: `puriflow-hr-${user.id}` },
  };
}

// ---------------------------------------------------------------- one answer: the tool loop

export type ElaraEvent = { type: "delta"; text: string } | { type: "tool"; name: string; label: string };

/** Tokens spent over the steps of one answer (cache reads and writes apart: they are priced apart). */
export type Meter = { input: number; output: number; cacheRead?: number; cacheWrite?: number; model: string | null };

export { usageOf };

/**
 * The assistant turn as it may be sent back. After a mid-answer fallback, blocks before the
 * last `fallback` marker came from the declined attempt: only its text is kept (it is the
 * context the fallback model continued from); its thinking and tool calls are dropped.
 */
export function echoable(content: BetaContentBlock[]): BetaContentBlock[] {
  const cut = content.map((b) => b.type).lastIndexOf("fallback");
  if (cut < 0) return content;
  return [...content.slice(0, cut).filter((b) => b.type === "text"), ...content.slice(cut)];
}

/** The tool calls to run: only those after the last fallback marker. */
export function toolCalls(content: BetaContentBlock[]) {
  const cut = content.map((b) => b.type).lastIndexOf("fallback");
  return content.slice(cut + 1).filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
}

const textOf = (content: BetaContentBlock[]) =>
  content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");

/**
 * Ask, run the tools Claude calls, and ask again, until there is an answer (at most maxSteps
 * requests). Streams the words and the look-ups through onEvent. Pure apart from the model and
 * tool runner it is given, so the tests can drive it with stand-ins.
 */
export async function runTurn(o: {
  model: ElaraModel;
  request: Omit<StreamParams, "messages">;
  messages: BetaMessageParam[];
  runTool: (name: string, input: unknown) => Promise<{ content: string; isError: boolean; files?: Anthropic.Beta.Messages.BetaContentBlockParam[] }>;
  onEvent?: (e: ElaraEvent) => void;
  signal: AbortSignal;
  meter: Meter;
  maxSteps?: number;
}): Promise<{ text: string; tools: string[]; stop: string }> {
  const emit = (e: ElaraEvent) => {
    try {
      o.onEvent?.(e);
    } catch {
      /* a closed connection must not stop the answer */
    }
  };
  const messages = [...o.messages];
  const maxSteps = o.maxSteps ?? MAX_STEPS;
  const tools: string[] = [];
  let text = "";
  let stop = "end_turn";
  for (let step = 0; step < maxSteps; step++) {
    let started = false;
    const msg = await o.model({ ...o.request, messages }, (delta) => {
      if (!delta) return;
      // A second stretch of words (after a look-up) starts a new paragraph, as the saved answer does.
      if (!started && text.trim()) emit({ type: "delta", text: "\n\n" });
      started = true;
      emit({ type: "delta", text: delta });
    }, o.signal);
    const used = usageOf(msg);
    o.meter.input += used.input;
    o.meter.output += used.output;
    o.meter.cacheRead = (o.meter.cacheRead ?? 0) + used.cacheRead;
    o.meter.cacheWrite = (o.meter.cacheWrite ?? 0) + used.cacheWrite;
    o.meter.model = msg.model ?? o.meter.model;
    if (msg.stop_reason === "refusal") throw new AiCallError(422, "Elara can't help with that one. Try asking it another way, or look it up on the screen.", "refused");
    const said = textOf(msg.content);
    if (said.trim()) text = text.trim() ? `${text}\n\n${said}` : said;
    const calls = toolCalls(msg.content);
    stop = msg.stop_reason ?? "end_turn";
    // A call cut off at max_tokens may have half its input: never run it.
    if (msg.stop_reason !== "tool_use" || !calls.length) break;
    if (step === maxSteps - 1) {
      stop = "max_steps";
      break;
    }
    messages.push({ role: "assistant", content: echoable(msg.content) as unknown as BetaMessageParam["content"] });
    // Look-ups that don't depend on each other run together; all results go back in one message.
    const results = await Promise.all(
      calls.map(async (c) => {
        emit({ type: "tool", name: c.name, label: toolLabel(c.name) });
        tools.push(c.name);
        const r = await o.runTool(c.name, c.input);
        // a scan's pages or a photo go with the result, for Claude to look at
        const content = r.files?.length ? ([{ type: "text", text: r.content }, ...r.files] as Anthropic.Beta.Messages.BetaToolResultBlockParam["content"]) : r.content;
        return { type: "tool_result" as const, tool_use_id: c.id, content, ...(r.isError ? { is_error: true } : {}) };
      }),
    );
    messages.push({ role: "user", content: results });
  }
  text = text.trim();
  if (stop === "max_tokens") text = `${text || "That answer ran too long."}\n\n(That was cut short. Ask me to carry on, or ask something narrower.)`;
  else if (stop === "max_steps") text = `${text ? `${text}\n\n` : ""}I couldn't finish looking that up. Try asking something narrower.`;
  if (!text) text = "Sorry, I have no answer to that. Try asking it another way.";
  return { text, tools, stop };
}

// ---------------------------------------------------------------- daily limit and conversations

/** Senior Manager and Directors have no daily limit. */
export const unlimited = (u: SessionUser) => u.role === "senior_manager" || u.role === "director";

const limitReached = () =>
  new HttpError(429, `You've asked ${config.elaraDailyLimit} questions today, which is the daily limit. Elara is back tomorrow; everything is still on the screens.`);

/** Questions left today (Johannesburg), or null for no limit. A question being answered right now counts. */
export async function dailyLeft(u: SessionUser): Promise<number | null> {
  const limit = config.elaraDailyLimit;
  if (!limit || unlimited(u)) return null;
  const r = await one<{ used: number }>("select used from elara_daily_questions where user_id = $1 and day = $2::date", [u.id, saDay()]);
  return Math.max(0, limit - (r?.used ?? 0));
}

/** A place in today's limit: taken before the question goes to Claude, given back if it isn't answered. */
export type Slot = { userId: number; day: string } | null;

/**
 * Take one of today's questions in a single statement, so two questions asked at the same moment
 * (two tabs, a double press) can't both take the last place. Null when there is no limit.
 */
export async function takeSlot(u: SessionUser): Promise<Slot> {
  const limit = config.elaraDailyLimit;
  if (!limit || unlimited(u)) return null;
  const day = saDay();
  const r = await one<{ used: number }>(
    `insert into elara_daily_questions as d (user_id, day, used) values ($1, $2::date, 1)
     on conflict (user_id, day) do update set used = d.used + 1 where d.used < $3
     returning used`,
    [u.id, day, limit],
  );
  if (!r) throw limitReached();
  return { userId: u.id, day };
}

export async function giveBack(slot: Slot) {
  if (!slot) return;
  await q("update elara_daily_questions set used = used - 1 where user_id = $1 and day = $2::date and used > 0", [slot.userId, slot.day]).catch((e) =>
    console.error("[elara] daily count not given back:", (e as Error).message),
  );
}

/** Starts a fresh conversation (reusing an empty one, so pressing New chat twice doesn't make two). */
export async function newConversation(u: SessionUser): Promise<number> {
  await q(`delete from elara_daily_questions where day < current_date - $1::int`, [KEEP_DAYS]);
  const empty = await one<{ id: number }>(
    `select c.id from elara_conversations c where c.user_id = $1
        and not exists (select 1 from elara_messages m where m.conversation_id = c.id and m.ok)
      order by c.id desc limit 1`,
    [u.id],
  );
  if (empty) return empty.id;
  const r = await one<{ id: number }>("insert into elara_conversations (user_id, day) values ($1, $2::date) returning id", [u.id, saDay()]);
  return r!.id;
}

/** The conversation to carry on: only its owner may, on any day. */
async function conversationFor(u: SessionUser, id: number | null): Promise<number> {
  if (id) {
    const c = await one<{ id: number }>("select id from elara_conversations where id = $1 and user_id = $2", [id, u.id]);
    if (!c) throw new HttpError(404, "That conversation wasn't found. Start a new one.");
    return c.id;
  }
  return newConversation(u);
}

/** A stored question or answer, decrypted; null if it can't be read (it is then left out). */
const opened = (content: string) => {
  const t = unseal<string>(content);
  return typeof t === "string" ? t : null;
};

/** Earlier questions and answers of the conversation, as plain text, oldest first. */
async function historyOf(conversationId: number): Promise<BetaMessageParam[]> {
  const { rows } = await q<{ role: "user" | "assistant"; content: string }>(
    "select role, content from elara_messages where conversation_id = $1 and ok order by id desc limit $2",
    [conversationId, HISTORY_MESSAGES],
  );
  const msgs = rows
    .reverse()
    .map((m) => ({ role: m.role, content: opened(m.content) }))
    .filter((m): m is { role: "user" | "assistant"; content: string } => m.content !== null);
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  return msgs;
}

export type ElaraMessage = { id: number; role: "user" | "assistant"; content: string; tools: string[]; at: string };

/** This person's latest conversation, whatever day it was, to show again when the panel opens. */
export async function currentConversation(u: SessionUser): Promise<{ id: number; title: string | null; messages: ElaraMessage[] } | null> {
  const c = await one<{ id: number }>(
    `select c.id from elara_conversations c where c.user_id = $1
        and exists (select 1 from elara_messages m where m.conversation_id = c.id and m.ok) order by c.updated_at desc, c.id desc limit 1`,
    [u.id],
  );
  return c ? conversationById(u, c.id) : null;
}

/** One of this person's conversations with its messages; someone else's is "not found". */
export async function conversationById(u: SessionUser, id: number): Promise<{ id: number; title: string | null; messages: ElaraMessage[] } | null> {
  const c = await one<{ id: number; title_enc: string | null }>("select id, title_enc from elara_conversations where id = $1 and user_id = $2", [id, u.id]);
  if (!c) return null;
  const { rows } = await q<{ id: number; role: "user" | "assistant"; content: string; tools: string[]; at: string }>(
    "select id, role, content, tools, at from elara_messages where conversation_id = $1 and ok order by id",
    [c.id],
  );
  const messages: ElaraMessage[] = [];
  for (const m of rows) {
    const content = opened(m.content);
    if (content !== null) messages.push({ ...m, content, tools: [...new Set((m.tools ?? []).map(toolLabel))] });
  }
  return { id: c.id, title: opened(c.title_enc ?? "") ?? titleFrom(messages.find((m) => m.role === "user")?.content ?? ""), messages };
}

// ---------------------------------------------------------------- the list of chats, and their titles

export type ChatSummary = { id: number; title: string; started_at: string; updated_at: string; messages: number };

/** A title from the first question, when there's no better one: its first words, as a heading. */
export function titleFrom(question: string) {
  const t = question.replace(/\s+/g, " ").replace(/[?!.]+$/, "").trim();
  if (!t) return "New chat";
  const short = t.length > 48 ? `${t.slice(0, 48).replace(/\s+\S*$/, "")}…` : t;
  return short.charAt(0).toUpperCase() + short.slice(1);
}

/** This person's chats with something in them, newest first; a search looks in the titles. */
export async function listConversations(u: SessionUser, search = ""): Promise<ChatSummary[]> {
  const { rows } = await q<{ id: number; title_enc: string | null; first: string | null; started_at: string; updated_at: string; n: number }>(
    `select c.id, c.title_enc, c.started_at, c.updated_at,
            (select count(*)::int from elara_messages m where m.conversation_id = c.id and m.ok) as n,
            (select m.content from elara_messages m where m.conversation_id = c.id and m.ok and m.role = 'user' order by m.id limit 1) as first
       from elara_conversations c where c.user_id = $1 order by c.updated_at desc, c.id desc limit 300`,
    [u.id],
  );
  const s = search.trim().toLowerCase();
  return rows
    .filter((r) => r.n > 0)
    .map((r) => ({ id: r.id, title: opened(r.title_enc ?? "") ?? titleFrom(opened(r.first ?? "") ?? ""), started_at: r.started_at, updated_at: r.updated_at, messages: r.n }))
    .filter((r) => !s || r.title.toLowerCase().includes(s));
}

export async function renameConversation(u: SessionUser, id: number, title: string) {
  const r = await q("update elara_conversations set title_enc = $3 where id = $1 and user_id = $2", [id, u.id, seal(title.trim().slice(0, 80))]);
  if (!r.rowCount) throw new HttpError(404, "That conversation wasn't found.");
}

export async function deleteConversation(u: SessionUser, id: number) {
  const r = await q("delete from elara_conversations where id = $1 and user_id = $2", [id, u.id]);
  if (!r.rowCount) throw new HttpError(404, "That conversation wasn't found.");
}

const TitleSchema = z.object({ title: z.string().describe("Three to six words naming what the chat is about, like a heading; no quotes, no full stop") });

/**
 * After the first answer, a short heading for the chat (as Claude and ChatGPT name theirs). From the AI when it's on,
 * else from the question; never blocks the answer, and a title someone gave it themselves stays.
 */
export async function nameConversation(convId: number, question: string, answer: string, userId: number) {
  const has = await one<{ title_enc: string | null }>("select title_enc from elara_conversations where id = $1", [convId]);
  if (!has || has.title_enc) return;
  let title = titleFrom(question);
  try {
    const r = await structured(
      "elara",
      TitleSchema,
      "Name this chat between someone at Puriflow (a South African water business) and Elara, its HR assistant, with a short heading of three to six words. Use the subject, not the people's ID numbers or private details. South African English.",
      [{ type: "text", text: `Question: ${question.slice(0, 600)}\n\nAnswer: ${answer.slice(0, 600)}` }],
      { effort: "low", maxTokens: 300, userId },
    );
    const t = r.title.replace(/["“”.]+/g, "").replace(/\s+/g, " ").trim();
    if (t.length >= 3) title = t.slice(0, 80);
  } catch {
    /* the question's own words will do */
  }
  await q("update elara_conversations set title_enc = coalesce(title_enc, $2) where id = $1", [convId, seal(title)]);
}

// ---------------------------------------------------------------- small talk, answered at once

/**
 * A greeting, thanks, "how are you", "okay" or goodbye, answered at once without the AI (shared/elara-smalltalk.ts):
 * saved in the conversation like any answer, so the next question has it, and not counted against today's questions.
 * Null when the message is anything more.
 */
export async function answerSmallTalk(u: SessionUser, question: string, conversationId: number | null, now = new Date()): Promise<(AskResult & { clip: string }) | null> {
  const kind = smallTalkKind(question, now);
  if (!kind) return null;
  if (!aiEnabled()) throw elaraOff();
  const convId = await conversationFor(u, conversationId);
  // her last reply here, so a second wording is used rather than the same words twice in a row
  const prev = await one<{ content: string }>("select content from elara_messages where conversation_id = $1 and role = 'assistant' and ok order by id desc limit 1", [convId]);
  const reply = smallTalkReply(kind, u.name.trim().split(/\s+/)[0] || undefined, prev ? opened(prev.content) : null);
  await q("insert into elara_messages (conversation_id, user_id, role, content) values ($1, $2, 'user', $3), ($1, $2, 'assistant', $4)", [
    convId,
    u.id,
    seal(question) ?? "",
    seal(reply.text) ?? "",
  ]);
  await q("update elara_conversations set updated_at = now() where id = $1", [convId]);
  return { conversationId: convId, answer: reply.text, tools: [], dailyLeft: await dailyLeft(u), clip: reply.clip };
}

// ---------------------------------------------------------------- a question, from the route

export type AskResult = { conversationId: number; answer: string; tools: string[]; dailyLeft: number | null };
export type Prepared = { conversationId: number; slot: Slot };

/**
 * Checks that can fail before an answer starts (so the stream route can still reply with a status
 * code), and takes the question's place in today's limit. Pass the result on to askElara.
 */
export async function preflight(u: SessionUser, conversationId: number | null, model?: ElaraModel): Promise<Prepared> {
  if (!model && !aiEnabled()) throw elaraOff();
  const slot = await takeSlot(u);
  try {
    return { conversationId: await conversationFor(u, conversationId), slot };
  } catch (e) {
    await giveBack(slot);
    throw e;
  }
}

export async function askElara(
  u: SessionUser,
  question: string,
  conversationId: number | null,
  opts: {
    onEvent?: (e: ElaraEvent) => void;
    signal?: AbortSignal;
    audit?: ToolContext["audit"];
    model?: ElaraModel;
    now?: Date;
    prepared?: Prepared;
    /** The app's note on the screen they're on and whether they're listening (context.ts); for this question only. */
    note?: string | null;
  } = {},
): Promise<AskResult> {
  const model = opts.model ?? claude;
  const prep = opts.prepared ?? (await preflight(u, conversationId, opts.model));
  const convId = prep.conversationId;
  let answered = false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TURN_MS);
  const stopped = () => ctrl.abort();
  opts.signal?.addEventListener("abort", stopped);
  const meter: Meter = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, model: null };
  const ctx: ToolContext = { user: u, audit: opts.audit ?? (async () => {}) };
  try {
    const history = await historyOf(convId);
    const asked = await one<{ id: number }>(
      "insert into elara_messages (conversation_id, user_id, role, content, ok) values ($1, $2, 'user', $3, false) returning id",
      [convId, u.id, seal(question) ?? ""],
    );
    const out = await runTurn({
      model,
      request: requestFor(u, opts.now),
      messages: [...history, { role: "user", content: opts.note ? `${opts.note}\n\n${question}` : question }],
      runTool: (name, input) => runTool(ctx, name, input),
      onEvent: opts.onEvent,
      signal: ctrl.signal,
      meter,
    });
    await q("insert into elara_messages (conversation_id, user_id, role, content, tools) values ($1, $2, 'assistant', $3, $4)", [
      convId,
      u.id,
      seal(out.text) ?? "",
      JSON.stringify(out.tools),
    ]);
    await q("update elara_messages set ok = true where id = $1", [asked!.id]);
    answered = true;
    await q("update elara_conversations set updated_at = now() where id = $1", [convId]);
    // its heading, once (after the first real question, not a "hi"): in the background, so the answer isn't kept waiting
    void nameConversation(convId, question, out.text, u.id).catch((e) => console.error("[elara] title:", (e as Error).message));
    await logUsage({ feature: "elara", model: meter.model ?? aiModel(), ...tokens(meter), ok: true, userId: u.id });
    noteAiOk();
    return { conversationId: convId, answer: out.text, tools: [...new Set(out.tools.map(toolLabel))], dailyLeft: await dailyLeft(u) };
  } catch (e) {
    let err: HttpError;
    if (ctrl.signal.aborted)
      err = opts.signal?.aborted
        ? new AiCallError(499, "Stopped.", "cancelled")
        : new AiCallError(504, "Elara took too long over that one. Try asking it more simply.", "slow");
    else err = e instanceof HttpError ? e : aiError(e);
    if (!(e instanceof HttpError) || err instanceof AiCallError || meter.input) {
      await logUsage({ feature: "elara", model: meter.model ?? aiModel(), ...tokens(meter), ok: false, error: err.message, kind: failureKind(err), userId: u.id });
    }
    // Claude answered, it just declined: the key and the service are fine.
    if (failureKind(err) === "refused") noteAiOk();
    if (!(e instanceof HttpError) && !ctrl.signal.aborted) console.error("[elara]", (e as Error)?.message ?? e);
    throw err;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", stopped);
    // an unanswered question gives its place in today's limit back
    if (!answered) await giveBack(prep.slot);
  }
}

const tokens = (m: Meter) => ({ input: m.input, output: m.output, cacheRead: m.cacheRead ?? 0, cacheWrite: m.cacheWrite ?? 0 });
