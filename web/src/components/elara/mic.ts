// Asking Elara aloud (master spec §34), as Clara listens in Puriflow Ops (the owner, 14 Oct 2026: the microphone
// stopped after a second and caught nothing). It keeps listening through pauses and sends once the person has been
// quiet for about 3 seconds, counting down 3, 2, 1 so they can see it coming (or press Send now). Nothing said in
// 9 seconds, or anything that goes wrong, says so plainly.
//
// The words: Groq's Whisper on the server (GROQ_API_KEY), the same in every browser. Where the server has no key,
// Groq turns the request away, or the browser can't record, the browser's own speech-to-text (Chrome, Edge, Safari)
// does it instead.
import { useCallback, useEffect, useRef, useState } from "react";
import { PauseDetector } from "@shared/web/pause";

export const PAUSE_MS = 3000;
export const NOTHING_MS = 9000;
export const LONGEST_MS = 60000;
export const HEARD_NOTHING = "I didn't catch anything. Press the microphone and try again, or type it.";

export type MicState = "idle" | "starting" | "listening" | "hearing";
/** Run once the microphone is open: how long her own line ("I'm listening.") lasts, so it isn't taken for speech. */
export type MicGate = () => number | Promise<number>;

/** Her own "I'm listening", if the microphone caught it. */
export const ownWordsOut = (t: string) => String(t || "").replace(/^\s*(i'?m\s+)?listening[\s,.!…-]*(go ahead[\s,.!…-]*)?/i, "").trim();

/** What went wrong with the microphone, in words. */
export function micSays(e: unknown): string {
  const x = e as { name?: string; error?: string } | null;
  const name = x?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError" || x?.error === "not-allowed" || x?.error === "service-not-allowed") {
    return "The microphone is blocked for Puriflow HR. Allow it (the icon in the address bar), then press the microphone again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError" || x?.error === "audio-capture") return "No microphone was found on this device.";
  if (name === "NotReadableError") return "Another app is using the microphone. Close it, then try again.";
  if (x?.error === "network") return "The browser's speech service couldn't be reached. Check the connection, or type it.";
  return "The microphone couldn't start. Try again, or type your question.";
}

type Result = ArrayLike<{ transcript: string }> & { isFinal: boolean };
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((e: { results: ArrayLike<Result> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};
const SR = (): (new () => Recognition) | null => {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};

const recorderType = () => {
  if (typeof MediaRecorder === "undefined") return null;
  for (const t of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) if (MediaRecorder.isTypeSupported?.(t)) return t;
  return "";
};
const canRecord = () => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && recorderType() !== null;

/** Whether this browser can take a spoken question at all. */
export const micAvailable = (server: boolean) => (server && canRecord()) || !!SR();

type Job = {
  kind: "rec" | "sr" | "hearing";
  stopped?: boolean;
  stop?: (why: "send" | "cancel" | "nothing") => void;
  tick?: number;
  stream?: MediaStream;
  ctx?: AudioContext;
};

class Problem extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function whisper(blob: Blob): Promise<string> {
  let res: Response;
  try {
    res = await fetch("/api/elara/listen", { method: "POST", credentials: "same-origin", headers: { "content-type": blob.type || "audio/webm" }, body: blob });
  } catch {
    throw new Problem("I couldn't hear that just now. Check the connection, or type it.", 0);
  }
  const j = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
  if (!res.ok) throw new Problem(j.error || "I couldn't hear that just now. Try again, or type it.", res.status);
  return String(j.text ?? "").trim();
}

export function useMic({ server, onWords, onSend, onHeard }: { server: boolean; onWords?: (words: string) => void; onSend: (words: string) => void; onHeard?: (what: "nothing" | "failed" | "blocked") => void }) {
  const [state, setState] = useState<MicState>("idle");
  const [left, setLeft] = useState<number | null>(null);
  const [level, setLevel] = useState(0);
  const [metered, setMetered] = useState(false);
  const [error, setError] = useState("");
  const serverOff = useRef(false);
  const job = useRef<Job | null>(null);
  const cb = useRef({ onWords, onSend, onHeard });
  cb.current = { onWords, onSend, onHeard };
  const viaServer = () => server && canRecord() && !serverOff.current;

  const close = (j: Job) => {
    window.clearInterval(j.tick);
    try {
      j.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* gone */
    }
    try {
      void j.ctx?.close();
    } catch {
      /* gone */
    }
    if (job.current === j) job.current = null;
    setLeft(null);
    setLevel(0);
  };

  /** Whisper on the server. */
  const startRecording = async (gate?: MicGate) => {
    const j: Job = { kind: "rec" };
    job.current = j;
    setMetered(false);
    setState("starting");
    setError("");
    try {
      j.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      if (job.current === j) job.current = null;
      setState("idle");
      setError(micSays(e));
      cb.current.onHeard?.("blocked");
      return;
    }
    if (job.current !== j) return close(j);
    const type = recorderType() || "";
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(j.stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined);
    } catch (e) {
      close(j);
      setState("idle");
      setError(micSays(e));
      return;
    }
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data?.size) chunks.push(e.data);
    };
    // loudness, to tell speech from a pause
    let an: AnalyserNode | null = null;
    let buf: Float32Array<ArrayBuffer> | null = null;
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      j.ctx = new Ctx!();
      an = j.ctx.createAnalyser();
      an.fftSize = 1024;
      j.ctx.createMediaStreamSource(j.stream).connect(an);
      buf = new Float32Array(an.fftSize);
      setMetered(true);
    } catch {
      /* no meter: Send now still works, and the 60-second limit */
    }
    const until = Date.now() + ((await gate?.()) || 0);
    if (job.current !== j) return close(j);
    const t0 = Date.now();
    // the room's own level, learnt all the time (speakers connected: a hum or music isn't taken for talking)
    const pause = new PauseDetector();
    let spoke = 0;
    let quietSince = 0;
    j.stop = (why) => {
      if (j.stopped) return;
      j.stopped = true;
      window.clearInterval(j.tick);
      if (why === "cancel" || why === "nothing") {
        rec.onstop = () => close(j);
        try {
          rec.stop();
        } catch {
          close(j);
        }
        setState("idle");
        if (why === "nothing") {
          setError(HEARD_NOTHING);
          cb.current.onHeard?.("nothing");
        }
        return;
      }
      rec.onstop = async () => {
        close(j);
        const blob = new Blob(chunks, { type: (rec.mimeType || type || "audio/webm").split(";")[0] });
        // Cancel while the words are on their way: they're dropped.
        const h: Job = { kind: "hearing" };
        job.current = h;
        setState("hearing");
        try {
          const words = ownWordsOut(await whisper(blob));
          if (job.current !== h) return;
          job.current = null;
          setState("idle");
          if (!words) {
            setError(HEARD_NOTHING);
            cb.current.onHeard?.("nothing");
          } else cb.current.onSend(words);
        } catch (e) {
          if (job.current !== h) return;
          job.current = null;
          setState("idle");
          // no key, a rejected key or Groq's limit: the browser's own listening from the next press
          if ((e as Problem).status === 503) serverOff.current = true;
          setError(`${(e as Error).message}${serverOff.current && SR() ? " Press the microphone again to use the browser's own listening." : ""}`);
          cb.current.onHeard?.("failed");
        }
      };
      try {
        rec.stop();
      } catch {
        close(j);
        setState("idle");
      }
    };
    j.tick = window.setInterval(() => {
      const now = Date.now();
      let rms = 0;
      if (an && buf) {
        an.getFloatTimeDomainData(buf);
        for (let i = 0; i < buf.length; i += 1) rms += buf[i]! * buf[i]!;
        rms = Math.sqrt(rms / buf.length);
        setLevel(Math.min(1, rms * 9));
      }
      if (now - t0 > LONGEST_MS) return j.stop!("send");
      if (!an || now < until) return; // her own line still playing
      const talking = pause.talking(rms);
      if (talking) {
        spoke += 100;
        quietSince = 0;
        setLeft(null);
        return;
      }
      if (spoke < 300) {
        if (now - until > NOTHING_MS) j.stop!("nothing");
        return;
      }
      if (!quietSince) quietSince = now;
      const q = now - quietSince;
      if (q >= PAUSE_MS) j.stop!("send");
      else if (q >= 700) setLeft(Math.ceil((PAUSE_MS - q) / 1000));
    }, 100);
    try {
      rec.start(250);
    } catch (e) {
      close(j);
      setState("idle");
      setError(micSays(e));
      return;
    }
    setState("listening");
  };

  /** The browser's own, where there's no Whisper. */
  const startBrowser = async (gate?: MicGate) => {
    const Rec = SR()!;
    const j: Job = { kind: "sr" };
    job.current = j;
    setMetered(false);
    setState("starting");
    setError("");
    const wait = (await gate?.()) || 0;
    if (wait) await new Promise((r) => window.setTimeout(r, wait));
    if (job.current !== j) return;
    // Phones end a listening session at the first pause however it's set up, so a session that ends before the
    // countdown does is started again, keeping what was said.
    const android = /android/i.test(navigator.userAgent);
    let said = "";
    let now = "";
    let lastAt = 0;
    const t0 = Date.now();
    let why: "send" | "cancel" | "nothing" | "error" | null = null;
    let quick = 0;
    let r: Recognition;
    const words = () => ownWordsOut(`${said} ${now}`.replace(/\s+/g, " "));
    const finish = () => {
      window.clearInterval(j.tick);
      if (job.current === j) job.current = null;
      setLeft(null);
      setState("idle");
      if (why === "cancel") return;
      if (why === "error") return void cb.current.onHeard?.("failed");
      const w = words();
      if (w) cb.current.onSend(w);
      else {
        setError(HEARD_NOTHING);
        cb.current.onHeard?.("nothing");
      }
    };
    const session = () => {
      const x = new Rec();
      x.lang = "en-ZA";
      x.interimResults = true;
      x.maxAlternatives = 1;
      x.continuous = !android;
      // this session's words, rebuilt from all its results each time (phones repeat earlier results otherwise)
      x.onresult = (e) => {
        now = Array.from(e.results)
          .map((res) => res[0]?.transcript ?? "")
          .join(" ")
          .trim();
        lastAt = Date.now();
        setLeft(null);
        cb.current.onWords?.(words());
      };
      x.onerror = (e) => {
        if (e.error === "no-speech" || e.error === "aborted") return;
        why = "error";
        setError(micSays(e));
      };
      const began = Date.now();
      x.onend = () => {
        said = `${said} ${now}`.trim();
        now = "";
        if (j.stopped || why === "error") return finish();
        // a browser that ends every session at once isn't listening at all
        quick = Date.now() - began < 500 ? quick + 1 : 0;
        if (quick >= 5) {
          why = "error";
          setError(micSays(null));
          return finish();
        }
        try {
          r = session();
          r.start();
        } catch {
          finish();
        }
      };
      return x;
    };
    j.stop = (w) => {
      if (j.stopped) return;
      j.stopped = true;
      why = w;
      window.clearInterval(j.tick);
      try {
        r.stop();
      } catch {
        finish();
      }
    };
    j.tick = window.setInterval(() => {
      const t = Date.now();
      if (t - t0 > LONGEST_MS) return j.stop!("send");
      if (!lastAt) {
        if (t - t0 > NOTHING_MS) j.stop!("nothing");
        return;
      }
      const q = t - lastAt;
      if (q >= PAUSE_MS) j.stop!("send");
      else if (q >= 700) setLeft(Math.ceil((PAUSE_MS - q) / 1000));
    }, 100);
    try {
      r = session();
      r.start();
      setState("listening");
    } catch (e) {
      window.clearInterval(j.tick);
      job.current = null;
      setState("idle");
      setError(micSays(e));
    }
  };

  /** gate: run once the microphone is open, returning how long her own line takes (not heard as speech). */
  const start = useCallback(
    (gate?: MicGate) => {
      if (job.current) return;
      if (viaServer()) void startRecording(gate);
      else if (SR()) void startBrowser(gate);
      else setError("This browser can't take spoken questions. Type it instead.");
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [server],
  );
  const sendNow = useCallback(() => job.current?.stop?.("send"), []);
  const cancel = useCallback(() => {
    const j = job.current;
    if (j?.stop) j.stop("cancel");
    else if (j) {
      job.current = null;
      setState("idle");
    }
  }, []);
  useEffect(
    () => () => {
      const j = job.current;
      if (j?.stop) j.stop("cancel");
      else job.current = null;
    },
    [],
  );

  return {
    supported: micAvailable(server),
    state,
    listening: state === "listening",
    hearing: state === "hearing",
    active: state !== "idle",
    left,
    level,
    metered,
    error,
    setError,
    start,
    sendNow,
    cancel,
  };
}

export type Mic = ReturnType<typeof useMic>;
