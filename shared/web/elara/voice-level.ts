// How loud Elara is right now, read from the audio element that's actually playing her voice. One audio graph per
// element, made once (a media element can be routed through Web Audio only once), and only while the context runs:
// routed through a stopped context her voice would go silent. When it can't be measured, callers fall back to a
// gentle made-up movement, and say so (`measured: false`), never pretending it follows her voice.
type AudioCtx = typeof AudioContext;
let ctx: AudioContext | null = null;
const graphs = new WeakMap<HTMLMediaElement, AnalyserNode>();

/** Call inside a click (starting a tutorial, pressing play): browsers only allow sound to start from one. */
export function primeAudio() {
  try {
    const AC = (window.AudioContext || (window as unknown as { webkitAudioContext?: AudioCtx }).webkitAudioContext) as AudioCtx | undefined;
    if (!AC) return;
    ctx ??= new AC();
    if (ctx.state === "suspended") void ctx.resume();
  } catch {
    ctx = null;
  }
}

/** The analyser for a playing element, or null when its sound can't be measured. */
export function analyserFor(el: HTMLMediaElement): AnalyserNode | null {
  if (!ctx || ctx.state !== "running") return graphs.get(el) ?? null;
  const known = graphs.get(el);
  if (known) return known;
  try {
    const src = ctx.createMediaElementSource(el);
    const a = ctx.createAnalyser();
    // about 21 ms of sound at 48 kHz: long enough for a steady loudness, short enough to follow syllables
    a.fftSize = 1024;
    a.smoothingTimeConstant = 0;
    src.connect(a);
    a.connect(ctx.destination);
    graphs.set(el, a);
    return a;
  } catch {
    return null;
  }
}

/** True while the element is actually making sound (not paused, ended or waiting for data). */
export const isSounding = (el: HTMLMediaElement | null | undefined) => !!el && !el.paused && !el.ended && el.readyState >= 3;

const buffers = new WeakMap<AnalyserNode, Float32Array<ArrayBuffer>>();
/** The root-mean-square of the newest samples, 0…1. */
export function rmsOf(a: AnalyserNode): number {
  let buf = buffers.get(a);
  if (!buf || buf.length !== a.fftSize) buffers.set(a, (buf = new Float32Array(a.fftSize)));
  a.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i]! * buf[i]!;
  return Math.sqrt(sum / buf.length);
}
