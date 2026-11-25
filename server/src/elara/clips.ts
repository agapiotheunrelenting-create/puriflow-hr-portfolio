// Elara's tutorial lines and short prompts as audio (master spec §32, §35). Each line is either the owner's own
// recording (uploaded with the line's key as its file name) or Elara's ElevenLabs voice. Her voice is made the first
// time a line is played and kept, so each line is paid for once (the owner, 14 Oct 2026: the tutorials were silent
// until someone found "Prepare" in AI features); a Senior Manager or Director can still prepare them all at once.
// Audio is only ever played for the line's current words: when the words change, her voice for the new words is made
// on the next play (once) and takes the old audio's place, the owner's recording included (the owner, 15 Oct 2026:
// the tutorial said the old words over the new text).
import crypto from "node:crypto";
import { allElaraLines, spokenStep } from "../../../shared/elara-tutorials.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { HttpError } from "../http.js";
import { linesVoiceState, synthesize, synthesizeStream, usedThisMonth } from "./voice.js";

const hashOf = (text: string) => crypto.createHash("sha256").update(spokenStep(text)).digest("hex").slice(0, 24);
const lineByKey = () => new Map(allElaraLines().map((l) => [l.key, l]));

export type ClipState = {
  key: string;
  label: string;
  text: string;
  /** none: nothing yet; recorded: the owner's file; generated: Elara's ElevenLabs voice. */
  source: "none" | "recorded" | "generated";
  /** The audio was made from the line's current words. */
  current: boolean;
  updatedAt: string | null;
  by: string | null;
};

type Row = { key: string; text_hash: string; source: "recorded" | "generated"; updated_at: string; by: string | null };

export async function clipStates(): Promise<ClipState[]> {
  const rows = (await q<Row>("select c.key, c.text_hash, c.source, c.updated_at, u.name as by from elara_clips c left join users u on u.id = c.updated_by")).rows;
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return allElaraLines().map((l) => {
    const r = byKey.get(l.key);
    return {
      key: l.key,
      label: l.label,
      text: spokenStep(l.text),
      source: r?.source ?? "none",
      current: !!r && r.text_hash === hashOf(l.text),
      updatedAt: r ? new Date(r.updated_at).toISOString() : null,
      by: r?.by ?? null,
    };
  });
}

/** The audio to play for a line, or null: only while it was made (or recorded) for the line's current words. */
export async function clipAudio(key: string): Promise<{ audio: Buffer; mime: string; etag: string } | null> {
  const line = lineByKey().get(key);
  if (!line) return null;
  const r = await one<{ audio: Buffer; mime: string; source: string; text_hash: string; updated_at: string }>(
    "select audio, mime, source, text_hash, updated_at from elara_clips where key = $1",
    [key],
  );
  if (!r) return null;
  if (r.text_hash !== hashOf(line.text)) return null;
  return { audio: r.audio, mime: r.mime, etag: `"${r.text_hash}-${new Date(r.updated_at).getTime()}"` };
}

/** The keys a player may ask for, and whether each has audio to play now (for the tutorial list). */
export async function playableKeys(): Promise<string[]> {
  return (await clipStates()).filter((c) => c.source !== "none" && c.current).map((c) => c.key);
}

/**
 * Makes Elara's voice for up to `limit` lines that have none, or whose audio is out of date. A recording of the current
 * words is never replaced. Counted against the month's voice allowance like her spoken answers.
 */
export async function prepareClips(userId: number, limit = 8, fetchFn: typeof fetch = fetch): Promise<{ made: number; left: number; chars: number }> {
  const state = await linesVoiceState();
  if (!state.enabled) throw new HttpError(503, state.reason ?? "Elara's voice is off.");
  const todo = (await clipStates()).filter((c) => !c.current);
  const cap = config.elaraVoiceMonthlyChars;
  let made = 0;
  let chars = 0;
  for (const c of todo.slice(0, limit)) {
    if (cap && (await usedThisMonth()) + c.text.length > cap) {
      if (!made) throw new HttpError(429, "This month's voice allowance won't cover the next line. Raise ELARA_VOICE_MONTHLY_CHARS in Render, or wait until the 1st.");
      break;
    }
    const audio = await synthesize(c.text, fetchFn);
    await saveGenerated(c.key, c.text, audio, userId);
    await q("insert into elara_voice_usage (user_id, chars) values ($1, $2)", [userId, c.text.length]);
    made++;
    chars += c.text.length;
  }
  return { made, left: Math.max(0, todo.length - made), chars };
}

/** Her voice for a line, kept. Replaces the owner's recording only when that was of other words. */
async function saveGenerated(key: string, text: string, audio: Buffer, userId: number): Promise<void> {
  await q(
    `insert into elara_clips (key, text_hash, source, mime, audio, updated_by) values ($1, $2, 'generated', 'audio/mpeg', $3, $4)
     on conflict (key) do update set text_hash = excluded.text_hash, source = 'generated', mime = excluded.mime, audio = excluded.audio,
       updated_at = now(), updated_by = excluded.updated_by
     where elara_clips.source = 'generated' or elara_clips.text_hash <> excluded.text_hash`,
    [key, hashOf(text), audio, userId],
  );
}

/** Whether lines without audio can be made in her voice as they're played (for the tutorials). */
export async function linesOnFirstPlay(): Promise<boolean> {
  return (await linesVoiceState()).enabled;
}

const making = new Map<string, Promise<Buffer | null>>();

/**
 * The first play of a line with no audio: made in her voice now, handed to `out` as ElevenLabs makes it (so she starts
 * in about a second), then kept. Someone else playing the same line meanwhile gets it once it's made. Null when it
 * can't be made (no key, this month's allowance, ElevenLabs refusing): the words are on the card, so nothing is said.
 */
export async function firstPlay(
  key: string,
  userId: number,
  out: { start: () => void; write: (chunk: Buffer) => void },
  fetchFn: typeof fetch = fetch,
): Promise<Buffer | null> {
  const line = lineByKey().get(key);
  if (!line) return null;
  const busy = making.get(key);
  if (busy) {
    const audio = await busy;
    if (audio) {
      out.start();
      out.write(audio);
    }
    return audio;
  }
  let done!: (audio: Buffer | null) => void;
  making.set(key, new Promise((r) => (done = r)));
  let audio: Buffer | null = null;
  try {
    const text = spokenStep(line.text);
    const cap = config.elaraVoiceMonthlyChars;
    if (!(await linesOnFirstPlay()) || (cap && (await usedThisMonth()) + text.length > cap)) return null;
    // not stopped when the listener moves on: the characters are paid for once ElevenLabs starts, so the line is kept
    const upstream = await synthesizeStream(text, new AbortController().signal, fetchFn);
    await q("insert into elara_voice_usage (user_id, chars) values ($1, $2)", [userId, text.length]);
    out.start();
    const chunks: Buffer[] = [];
    for await (const c of upstream.body as unknown as AsyncIterable<Uint8Array>) {
      const b = Buffer.from(c);
      chunks.push(b);
      out.write(b);
    }
    if (chunks.length) {
      audio = Buffer.concat(chunks);
      await saveGenerated(key, line.text, audio, userId);
    }
    return audio;
  } catch (e) {
    console.warn(`[elara voice] ${key} couldn't be made on first play:`, (e as Error)?.message ?? e);
    audio = null;
    return null;
  } finally {
    making.delete(key);
    done(audio);
  }
}

/** What kind of audio a file really is, from its first bytes (not its name). */
export function audioKind(buf: Buffer): string | null {
  const is = (bytes: number[], at = 0) => buf.length >= at + bytes.length && bytes.every((b, i) => buf[at + i] === b);
  if (is([0x49, 0x44, 0x33]) || (buf.length > 2 && buf[0] === 0xff && (buf[1]! & 0xe0) === 0xe0)) return "audio/mpeg";
  if (is([0x66, 0x74, 0x79, 0x70], 4)) return "audio/mp4";
  if (is([0x52, 0x49, 0x46, 0x46]) && is([0x57, 0x41, 0x56, 0x45], 8)) return "audio/wav";
  if (is([0x4f, 0x67, 0x67, 0x53])) return "audio/ogg";
  if (is([0x1a, 0x45, 0xdf, 0xa3])) return "audio/webm";
  return null;
}

export const CLIP_MAX_BYTES = 5 * 1024 * 1024;

/** The owner's recording of a line, named by the line's key (`tut-vacancies-2.mp3`). */
export async function saveRecording(fileName: string, audio: Buffer, userId: number): Promise<string> {
  const key = String(fileName).split(/[\\/]/).pop()!.replace(/\.[a-z0-9]{2,5}$/i, "").trim().toLowerCase();
  const line = lineByKey().get(key);
  if (!line) throw new HttpError(400, `${fileName}: no line has this name. Name each file after its line, as in the script (for example tut-vacancies-2.mp3).`);
  if (audio.length > CLIP_MAX_BYTES) throw new HttpError(400, `${fileName}: over 5 MB.`);
  const mime = audioKind(audio);
  if (!mime) throw new HttpError(400, `${fileName}: not an audio file this app can play (MP3, M4A, WAV, OGG or WebM).`);
  await q(
    `insert into elara_clips (key, text_hash, source, mime, audio, updated_by) values ($1, $2, 'recorded', $3, $4, $5)
     on conflict (key) do update set text_hash = excluded.text_hash, source = 'recorded', mime = excluded.mime, audio = excluded.audio,
       updated_at = now(), updated_by = excluded.updated_by`,
    [key, hashOf(line.text), mime, audio, userId],
  );
  return key;
}

export async function removeClip(key: string): Promise<boolean> {
  return ((await q("delete from elara_clips where key = $1", [key])).rowCount ?? 0) > 0;
}
