// Asking Elara aloud (master spec §34): the browser records the question; this server sends it to Groq's Whisper with
// GROQ_API_KEY and returns the words. The key never reaches a browser. Without it the microphone is off and typing
// works as always.
import { config } from "../config.js";
import { HttpError } from "../http.js";

/** Kept short: Whisper reads at most 224 tokens of prompt. It steers the spelling of Puriflow's own words. */
const VOCABULARY =
  "Puriflow, Puriflow HR, Elara, Dainfern, Ferndale, vacancy, candidate, shortlisted, assessment, interview, scorecard, " +
  "pipeline, employee, personnel file, contract, duties and responsibilities, performance review, written warning, " +
  "disciplinary hearing, grievance, leave, UIF, BCEA, Puriflow Academy, knowledge check.";

export type ListenClient = (audio: Buffer, type: string) => Promise<string>;
let stub: ListenClient | null = null;
/** For the tests: hear with this instead of Groq (null puts Groq back). */
export function setListenClient(c: ListenClient | null) {
  stub = c;
}

export const listenOn = () => !!config.groqKey || !!stub;

async function groq(audio: Buffer, type: string): Promise<string> {
  if (!config.groqKey) throw new HttpError(503, "The microphone is off: an administrator needs to add GROQ_API_KEY in Render. Typing works as usual.");
  const ext = /mp4|m4a|aac/.test(type) ? "m4a" : /ogg/.test(type) ? "ogg" : /wav/.test(type) ? "wav" : "webm";
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio)], { type: type || "audio/webm" }), `question.${ext}`);
  form.append("model", config.elaraListenModel);
  form.append("language", "en");
  form.append("prompt", VOCABULARY);
  form.append("response_format", "json");
  form.append("temperature", "0");
  let res: Response;
  try {
    res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.groqKey}` },
      body: form,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new HttpError(502, "I couldn't hear that just now. Try again, or type it.");
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    console.warn(`[elara listen] Groq ${res.status}: ${body.slice(0, 200)}`);
    if (res.status === 401 || res.status === 403) throw new HttpError(503, "The microphone is paused: Groq didn't accept GROQ_API_KEY in Render. Typing works as usual.");
    if (res.status === 429) throw new HttpError(503, "The microphone has reached Groq's limit for now. Type your question, or try again shortly.");
    throw new HttpError(502, "I couldn't hear that just now. Try again, or type it.");
  }
  const j = (await res.json().catch(() => ({}))) as { text?: string };
  return String(j.text ?? "").trim();
}

/** Whisper sometimes "hears" these in silence: treated as nothing said. */
const NOTHING = /^(thank you\.?|thanks for watching!?|you\.?|\.+|bye\.?)$/i;

export async function hear(audio: Buffer, type: string): Promise<string> {
  if (!audio.length) throw new HttpError(400, "Nothing was recorded.");
  const text = await (stub ?? groq)(audio, type);
  return NOTHING.test(text) && audio.length < 40_000 ? "" : text.slice(0, 2000);
}
