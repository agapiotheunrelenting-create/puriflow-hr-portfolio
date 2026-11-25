// Elara in the Academy: her voice and her captions. Her face is the crystal she has in Puriflow HR
// (shared/web/elara), which grows with her voice through one audio analyser (viz.ts); never a visualiser (owner,
// 19 Oct 2026). Her lines (shared/elara-lines.ts) are recorded once in her HR voice and listed in
// /elara/manifest.json; until a line is recorded a silent synthetic voice feeds the analyser, so the crystal answers
// to real audio either way and the captions carry the words.
import { useCallback, useEffect, useRef, useState } from "react";
import { makeAnalyser, synthVoice } from "./viz";

import type { LineId } from "@shared/elara-lines";
export { ELARA_LINES, lineText, type LineId } from "@shared/elara-lines";

export const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

let manifest: Promise<Record<string, string>> | null = null;
const loadManifest = () =>
  (manifest ??= fetch("/elara/manifest.json")
    .then((r) => (r.ok ? r.json() : { lines: {} }))
    .then((m: { lines?: Record<string, string> }): Record<string, string> => m.lines ?? {})
    .catch(() => ({} as Record<string, string>)));

const SOUND_KEY = "pa:elara-sound";
const readSound = () => {
  try {
    return localStorage.getItem(SOUND_KEY) !== "off";
  } catch {
    return true;
  }
};

// One audio graph for the page: clip → speakers and → analyser; the synthetic voice → analyser → silence.
type Graph = { ctx: AudioContext; analyser: AnalyserNode; el: HTMLAudioElement };
let graph: Graph | null = null;
function audioGraph(): Graph | null {
  if (graph) return graph;
  try {
    const ctx = new AudioContext();
    const analyser = makeAnalyser(ctx);
    const silent = ctx.createGain();
    silent.gain.value = 0;
    analyser.connect(silent).connect(ctx.destination);
    const el = new Audio();
    el.preload = "auto";
    const src = ctx.createMediaElementSource(el);
    src.connect(ctx.destination);
    src.connect(analyser);
    graph = { ctx, analyser, el };
  } catch {
    graph = null;
  }
  return graph;
}

/** A tenth of a second of silence: what a tap plays so that iPhones and iPads allow her voice afterwards. */
function silence() {
  const n = 800;
  const b = new Uint8Array(44 + n).fill(0x80);
  const v = new DataView(b.buffer);
  [..."RIFF"].forEach((c, i) => (b[i] = c.charCodeAt(0)));
  v.setUint32(4, 36 + n, true);
  [..."WAVEfmt "].forEach((c, i) => (b[8 + i] = c.charCodeAt(0)));
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true);
  v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  [..."data"].forEach((c, i) => (b[36 + i] = c.charCodeAt(0)));
  v.setUint32(40, n, true);
  return URL.createObjectURL(new Blob([b], { type: "audio/wav" }));
}

/** Call from a tap (a button's click handler): browsers only let sound start from one, and iPhones only after it. */
export function unlockVoice() {
  const g = audioGraph();
  if (!g) return;
  void g.ctx.resume().catch(() => {});
  if (!g.el.src) {
    const quiet = silence();
    g.el.src = quiet;
    void g.el.play().then(() => g.el.src === quiet && g.el.pause(), () => {});
  }
}

// Her clips, fetched ahead so each line starts the moment it's due (and isn't cut short waiting for the network).
const clips = new Map<string, Promise<string | null>>();
/** Fetch these lines' recordings now, in the background. */
export function preloadVoice(ids: readonly LineId[]) {
  void loadManifest().then((m) => {
    for (const id of ids) {
      const file = m[id];
      if (!file || clips.has(file)) continue;
      clips.set(
        file,
        fetch(`/elara/${file}`)
          .then((r) => (r.ok ? r.blob() : null))
          .then((b) => (b ? URL.createObjectURL(b) : null))
          .catch(() => null),
      );
    }
  });
}
/** The fetched clip if it's ready within a few seconds, otherwise straight from the server (a stalled download never
 *  holds a line back). */
const clipSrc = async (file: string) => {
  const ready = clips.get(file);
  const got = ready ? await Promise.race([ready, new Promise<null>((r) => window.setTimeout(() => r(null), 4000))]) : null;
  return got ?? `/elara/${file}`;
};

/** How a line ended: heard to the end (or read, without sound), or stopped for another line or a tap. */
export type Said = "ended" | "stopped";

/**
 * Speak a line: her clip if there is one (and sound is on), otherwise the silent stand-in voice for the visuals.
 * The promise settles when the line has finished, so the next one can follow it rather than a guess at its length.
 */
export function useElaraVoice() {
  const [speaking, setSpeaking] = useState(false);
  const [sound, setSoundState] = useState(readSound);
  // read at the moment each line starts, so turning sound on or off mid-tour applies to the very next line
  const soundNow = useRef(sound);
  const analyser = useRef<AnalyserNode | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const stopSynth = useRef<(() => void) | null>(null);
  const seq = useRef(0);
  const settle = useRef<((r: Said) => void) | null>(null);
  const keep = useRef(false);

  const finished = (r: Said) => {
    const f = settle.current;
    settle.current = null;
    f?.(r);
  };

  const stop = useCallback(() => {
    seq.current++;
    window.clearTimeout(timer.current);
    stopSynth.current?.();
    stopSynth.current = null;
    graph?.el.pause();
    setSpeaking(false);
    finished("stopped");
  }, []);

  const say = useCallback(
    (id: LineId, text: string) => {
      stop();
      const mine = seq.current;
      return new Promise<Said>((resolve) => {
        settle.current = resolve;
        const end = () => {
          if (mine !== seq.current) return;
          window.clearTimeout(timer.current);
          setSpeaking(false);
          finished("ended");
        };
        void (async () => {
          const g = audioGraph();
          analyser.current = g?.analyser ?? null;
          await g?.ctx.resume().catch(() => {});
          const file = (await loadManifest())[id];
          const src = file && soundNow.current ? await clipSrc(file) : null;
          if (mine !== seq.current) return; // a newer line started meanwhile
          // sound turned off while her clip was loading: the line is read, not heard (the owner, 24 Oct 2026)
          if (g && src && soundNow.current && g.ctx.state === "running") {
            g.el.src = src;
            g.el.onended = end;
            g.el.onerror = end;
            try {
              await g.el.play();
              if (mine !== seq.current) return;
              setSpeaking(true);
              // if the clip stalls, carry on rather than wait for ever
              timer.current = window.setTimeout(end, 30000);
              return;
            } catch {
              if (mine !== seq.current) return;
              // the clip couldn't play: fall through to the stand-in voice and captions
            }
          }
          // without her voice, as long as the words take to read
          const seconds = Math.min(16, 0.6 + text.split(/\s+/).length * 0.36);
          if (g && g.ctx.state === "running") stopSynth.current = synthVoice(g.ctx, g.analyser, seconds);
          setSpeaking(true);
          timer.current = window.setTimeout(end, seconds * 1000);
        })();
      });
    },
    [stop],
  );

  const setSound = (on: boolean) => {
    soundNow.current = on;
    setSoundState(on);
    try {
      localStorage.setItem(SOUND_KEY, on ? "on" : "off");
    } catch {
      /* the choice lasts this visit */
    }
    if (!on && graph && !graph.el.paused) {
      // the line she was saying counts as said, so whatever follows it still comes
      graph.el.pause();
      seq.current++;
      window.clearTimeout(timer.current);
      setSpeaking(false);
      finished("ended");
    }
  };

  /** Let the line she's saying finish after this screen closes (her goodbye as the Academy opens). */
  const release = () => {
    keep.current = true;
  };

  useEffect(
    () => () => {
      if (keep.current) {
        settle.current = null;
        return;
      }
      stop();
    },
    [stop],
  );
  return { say, stop, release, speaking, sound, setSound, analyser };
}

/** Captions that appear as she speaks (all at once with reduced motion). */
export function Caption({ text, className = "" }: { text: string; className?: string }) {
  const [shown, setShown] = useState(reducedMotion() ? text.length : 0);
  useEffect(() => {
    if (reducedMotion()) return setShown(text.length);
    setShown(0);
    const step = Math.max(1, Math.round(text.length / 90));
    const id = window.setInterval(() => setShown((n) => (n >= text.length ? (window.clearInterval(id), n) : n + step)), 24);
    return () => window.clearInterval(id);
  }, [text]);
  return (
    <div className={`caption ${className}`}>
      {/* typed for the eye; the full line once for screen readers */}
      <p aria-hidden="true">
        <span>{text.slice(0, shown)}</span>
        <span className="caption-rest">{text.slice(shown)}</span>
      </p>
      <p className="sr-only" aria-live="polite">
        {text}
      </p>
    </div>
  );
}
