// Elara's voice: an answer, cleaned up for speaking, made into speech by ElevenLabs on the
// server. The key (ELEVENLABS_API_KEY) never leaves the server and the browser never talks to
// ElevenLabs. Every character spoken is counted (ElevenLabs bills characters) and a calendar
// month may not pass ELARA_VOICE_MONTHLY_CHARS (0 = no cap).
import crypto from "node:crypto";
import { aiEnabled, aiSettings } from "../ai.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { HttpError } from "../http.js";

export const VOICE_SETTINGS = { stability: 0.5, similarity_boost: 0.75 };
const OUTPUT_FORMAT = "mp3_44100_128";
const SPOKEN_MAX = 700;
const TIMEOUT_MS = 30_000;

/**
 * What of an answer is said aloud: the words without the markup, links read as their words,
 * money as people say it, cut at a sentence end near SPOKEN_MAX characters. Tables stay on
 * the screen.
 */
export function spokenText(answer: string, max = SPOKEN_MAX): string {
  let t = String(answer ?? "").replace(/\r/g, "");
  t = t
    .split("\n")
    .filter((l) => !/^\s*\|/.test(l)) // table rows
    .map((l) => {
      let s = l
        .replace(/^\s*#{1,6}\s+/, "")
        .replace(/^\s*[-*•]\s+/, "")
        .replace(/^\s*>\s?/, "")
        .trim();
      // A list item or short line with no full stop still needs a pause.
      if (s && !/[.!?:;,]$/.test(s)) s += ".";
      return s;
    })
    .filter(Boolean)
    .join(" ");
  t = t
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/(^|\s)[*_]([^*_\s][^*_]*)[*_](?=\s|[.,!?]|$)/g, "$1$2")
    .replace(/\s*(→|->)\s*/g, ", then ")
    .replace(/\bR\s?(\d[\d,]*(?:\.\d{1,2})?)\b/g, "$1 rand")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\.{2,}/g, ".")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  if (end > max * 0.3) return cut.slice(0, end + 1).trim();
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space > 0 ? space : max).trim()}…`;
}

/** ElevenLabs' answer in words HR can act on. Never includes the key. */
export function voiceError(status: number, body = ""): HttpError {
  if (status === 401 || status === 403) return new HttpError(503, "Elara's voice is paused: ElevenLabs didn't accept the key. Check ELEVENLABS_API_KEY in Render, and that the key has Text to Speech access.");
  if (status === 402 || /quota_exceeded|insufficient|credits/i.test(body)) return new HttpError(503, "Elara's voice is paused: the ElevenLabs account is out of credits. Top it up in ElevenLabs; Elara still answers in writing.");
  if (status === 404) return new HttpError(503, "Elara's voice is paused: ElevenLabs can't find her voice. Check ELARA_VOICE_ID in Render.");
  if (status === 429) return new HttpError(429, "ElevenLabs is busy just now. Try playing it again in a minute.");
  if (status === 400 || status === 422) return new HttpError(502, "ElevenLabs couldn't make that answer into speech. If it keeps happening, check ELARA_VOICE_MODEL in Render.");
  return new HttpError(502, "Elara's voice couldn't be made just now. Try again in a moment.");
}

/** Text in, MP3 out. The fetch is swappable so the tests never reach ElevenLabs. */
export async function synthesize(text: string, fetchFn: typeof fetch = fetch): Promise<Buffer> {
  if (!config.elevenLabsKey) throw new HttpError(503, "Elara's voice is off: an administrator needs to add ELEVENLABS_API_KEY in Render.");
  let res: Response;
  try {
    res = await fetchFn(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(config.elaraVoiceId)}?output_format=${OUTPUT_FORMAT}`, {
      method: "POST",
      headers: { "xi-api-key": config.elevenLabsKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: config.elaraVoiceModel, voice_settings: VOICE_SETTINGS }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const name = (e as Error)?.name;
    if (name === "TimeoutError" || name === "AbortError") throw new HttpError(504, "Elara's voice took too long. Try playing it again.");
    throw new HttpError(502, "Couldn't reach ElevenLabs for Elara's voice. Try again shortly.");
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    console.warn(`[elara voice] ElevenLabs ${res.status}: ${body.slice(0, 200)}`);
    throw voiceError(res.status, body);
  }
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Text in, MP3 as it's made: ElevenLabs' streaming endpoint, so playing can start within about a second instead of
 * after the whole clip (the owner, 14 Oct 2026). Resolves with the response once ElevenLabs has accepted the text.
 */
export async function synthesizeStream(text: string, signal: AbortSignal, fetchFn: typeof fetch = fetch): Promise<Response> {
  if (!config.elevenLabsKey) throw new HttpError(503, "Elara's voice is off: an administrator needs to add ELEVENLABS_API_KEY in Render.");
  let res: Response;
  // the time limit is for ElevenLabs to start answering, not for the whole line: a long line streams for longer than
  // that, and cutting it off left her stopping half way (the owner, 15 Oct 2026)
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), TIMEOUT_MS);
  try {
    res = await fetchFn(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(config.elaraVoiceId)}/stream?output_format=${OUTPUT_FORMAT}`, {
      method: "POST",
      headers: { "xi-api-key": config.elevenLabsKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: config.elaraVoiceModel, voice_settings: VOICE_SETTINGS }),
      signal: AbortSignal.any([signal, late.signal]),
    });
  } catch (e) {
    if (late.signal.aborted && !signal.aborted) throw new HttpError(504, "Elara's voice took too long. Try playing it again.");
    if ((e as Error)?.name === "AbortError") throw new HttpError(499, "Stopped.");
    throw new HttpError(502, "Couldn't reach ElevenLabs for Elara's voice. Try again shortly.");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => "");
    console.warn(`[elara voice] ElevenLabs ${res.status}: ${body.slice(0, 200)}`);
    throw voiceError(res.status, body);
  }
  return res;
}

/**
 * An answer to be spoken, checked and counted now; the audio is streamed when the browser asks for it (an <audio>
 * element can only fetch a link). One use, by the same person, within two minutes.
 */
type Pending = { userId: number; text: string; at: number };
const pending = new Map<string, Pending>();
const PENDING_MS = 120_000;

export async function prepareSpeech(userId: number, answer: string): Promise<string> {
  const state = await voiceState();
  if (!state.enabled) throw new HttpError(state.reason?.includes("allowance") ? 429 : 503, state.reason!);
  const text = spokenText(answer);
  if (!text) throw new HttpError(400, "There's nothing to say.");
  const cap = config.elaraVoiceMonthlyChars;
  if (cap && (await usedThisMonth()) + text.length > cap) {
    throw new HttpError(429, "That would go over this month's voice allowance. Elara answers in writing until the 1st, or an administrator can raise ELARA_VOICE_MONTHLY_CHARS.");
  }
  const now = Date.now();
  for (const [k, v] of pending) if (now - v.at > PENDING_MS) pending.delete(k);
  const id = crypto.randomUUID();
  pending.set(id, { userId, text, at: now });
  return id;
}

/** The prepared words for this person, taken (once). */
export function takeSpeech(id: string, userId: number): string | null {
  const p = pending.get(id);
  if (!p || p.userId !== userId || Date.now() - p.at > PENDING_MS) return null;
  pending.delete(id);
  return p.text;
}

export async function usedThisMonth(): Promise<number> {
  const r = await one<{ n: number }>(
    `select coalesce(sum(chars), 0)::int as n from elara_voice_usage
      where at >= date_trunc('month', now() at time zone 'Africa/Johannesburg') at time zone 'Africa/Johannesburg'`,
  );
  return r?.n ?? 0;
}

/** Whether Elara may speak now, and if not, why (shown as the speaker button's tooltip). */
export async function voiceState(): Promise<{ enabled: boolean; reason: string | null }> {
  if (!aiEnabled()) return { enabled: false, reason: "Elara is off, so her voice is too." };
  if (!config.elevenLabsKey) return { enabled: false, reason: "Voice is off: an administrator needs to add ELEVENLABS_API_KEY in Render." };
  if (!(await aiSettings()).elaraVoice) return { enabled: false, reason: "Voice is switched off in AI features." };
  const cap = config.elaraVoiceMonthlyChars;
  if (cap && (await usedThisMonth()) >= cap) return { enabled: false, reason: "This month's voice allowance is used up. Elara answers in writing until the 1st." };
  return { enabled: true, reason: null };
}

/**
 * Whether her fixed lines (tutorials, short prompts) can be made now. They are set words, so they need only the
 * ElevenLabs key and this month's allowance, not Anthropic or the switch for spoken answers (the owner, 14 Oct 2026).
 */
export async function linesVoiceState(): Promise<{ enabled: boolean; reason: string | null }> {
  if (!config.elevenLabsKey) return { enabled: false, reason: "Voice is off: an administrator needs to add ELEVENLABS_API_KEY in Render." };
  const cap = config.elaraVoiceMonthlyChars;
  if (cap && (await usedThisMonth()) >= cap) return { enabled: false, reason: "This month's voice allowance is used up. Try again on the 1st." };
  return { enabled: true, reason: null };
}

/** An answer, spoken. Checks the switch and the monthly cap, then counts what was used. */
export async function speakAnswer(userId: number, answer: string, fetchFn: typeof fetch = fetch): Promise<Buffer> {
  const state = await voiceState();
  if (!state.enabled) throw new HttpError(state.reason?.includes("allowance") ? 429 : 503, state.reason!);
  const text = spokenText(answer);
  if (!text) throw new HttpError(400, "There's nothing to say.");
  const cap = config.elaraVoiceMonthlyChars;
  if (cap && (await usedThisMonth()) + text.length > cap) {
    throw new HttpError(429, "That would go over this month's voice allowance. Elara answers in writing until the 1st, or an administrator can raise ELARA_VOICE_MONTHLY_CHARS.");
  }
  const audio = await synthesize(text, fetchFn);
  await q("insert into elara_voice_usage (user_id, chars) values ($1, $2)", [userId, text.length]);
  return audio;
}
