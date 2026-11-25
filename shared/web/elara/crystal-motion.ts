// Elara's crystal: how it moves in each state (owner's brief, 17 Oct 2026). Pure numbers, no DOM or WebGL, so the
// behaviour can be tested on its own (server/test/elara-crystal.test.ts) and every surface moves the same way.
//
// Idle: barely-there bobbing and a slow breath of the core (under 1.5%). Speaking: the whole orb grows with her voice
// (up to 4.5%) and the core a little more (up to 6.5%) and brighter; pauses and the end ease back. Listening: still,
// with a calm rhythmic glow and a wave of light outwards through the rim. Thinking: the centre dims a little while
// the facets light one after another. Never a spin. With reduced motion nothing grows, bobs or travels: only light.

export type CrystalMode = "idle" | "speaking" | "listening" | "thinking";
export const MODES: CrystalMode[] = ["idle", "speaking", "listening", "thinking"];

/** Per-frame smoothing written for 60 frames a second, made the same at any frame rate. */
export const ease = (perFrame: number, dt: number) => 1 - Math.pow(1 - perFrame, Math.max(0, dt) * 60);

/** Attack and release from the brief (0.17 and 0.07 at 60 fps): quick to rise with a syllable, slower to fall. */
export function follow(current: number, target: number, dt: number) {
  return current + (target - current) * ease(target > current ? 0.17 : 0.07, dt);
}

/** Loudness from the samples' root-mean-square: −48 dB and below is silence, −14 dB and above is full voice. */
export function levelFromRms(rms: number) {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  const v = Math.min(1, Math.max(0, (db + 48) / 34));
  return Math.pow(v, 1.15);
}

/**
 * Her loudness measured against the line's own loudest moments (owner, 19 Oct 2026: the crystal must answer every
 * line clearly). Recordings differ in level: on the fixed scale above, a quietly recorded line barely moves the
 * crystal. So the top of the scale follows the line: it rises at once to a louder moment and lets go slowly (6 dB a
 * second, never below −60 dB); 30 dB under it is silence, and anything under −70 dB is silence whatever the line.
 * A normally recorded voice peaks near −14 dB, so it moves as on the fixed scale.
 */
export type VoiceGain = { top: number };
/** A new line: the scale starts a little under a normal voice's peak, and the first syllable sets it. */
export const newVoiceGain = (): VoiceGain => ({ top: -40 });
export function gainedLevel(g: VoiceGain, rms: number, dt: number) {
  const db = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
  g.top = db > g.top ? db : Math.max(-60, g.top - 6 * Math.max(0, dt));
  if (db < -70) return 0;
  const v = Math.min(1, Math.max(0, (db - (g.top - 30)) / 30));
  return Math.pow(v, 1.15);
}

/**
 * A gentle stand-in for her voice when the sound can't be measured (the browser won't let it be analysed): syllable-
 * like rises and falls at a talking pace, never at full strength. Only used while the audio is actually playing.
 */
export function syntheticLevel(t: number) {
  const v = 0.4 + 0.2 * Math.sin(t * 2 * Math.PI * 3.1) * Math.sin(t * 2 * Math.PI * 0.73) + 0.07 * Math.sin(t * 2 * Math.PI * 5.3 + 1.1);
  return Math.min(0.7, Math.max(0, v));
}

export type Weights = Record<CrystalMode, number>;
export const restWeights = (mode: CrystalMode = "idle"): Weights => ({ idle: 0, speaking: 0, listening: 0, thinking: 0, [mode]: 1 });

/** Moves each state's share towards the current state, so a change of state cross-fades (about half a second). */
export function blendWeights(w: Weights, mode: CrystalMode, dt: number): Weights {
  const k = ease(0.06, dt);
  const out = { ...w };
  for (const m of MODES) out[m] += ((m === mode ? 1 : 0) - out[m]) * k;
  return out;
}

export const MAX_ORB = 0.045;
export const MAX_CORE = 0.065;
export const FACETS = 5;

export type Frame = {
  /** The whole orb's scale (1 = at rest). */
  orb: number;
  /** The inner core's scale. */
  core: number;
  /** The orb's vertical offset, in model units (it's about 2 across). */
  bob: number;
  /** The core's light, 1 = at rest. */
  coreLight: number;
  /** How far the core's edge turns a deeper blue (listening), 0…1. */
  blue: number;
  /** The halo ring's and the rim's light, 1 = at rest. */
  halo: number;
  rim: number;
  /** Each facet group's added light, 0…1. */
  facets: number[];
  /** Where the moving key light sits, so reflections travel across the facets. */
  key: [number, number];
  /** The light circling inside the crystal while she thinks, and how strong it is (0…1). */
  orbit: [number, number, number];
};

const TAU = Math.PI * 2;
const wave = (t: number, period: number, phase = 0) => 0.5 + 0.5 * Math.sin((t / period) * TAU - phase);
/** A soft bump as a group's turn comes round: 0 most of the time, rising to 1 and back. */
const turn = (x: number) => Math.pow(Math.max(0, Math.sin(Math.PI * (((x % 1) + 1) % 1))), 6);

/** Everything the renderer needs for one frame. `level` is her smoothed loudness (0 unless she's speaking). */
export function frameAt(t: number, w: Weights, level: number, reduced: boolean): Frame {
  const motion = reduced ? 0 : 1;
  const lvl = Math.min(1, Math.max(0, level));
  const breath = 0.012 * Math.sin((t / 5.2) * TAU) * w.idle * motion;
  const listen = wave(t, 2.6);
  return {
    orb: 1 + MAX_ORB * lvl * motion,
    core: 1 + MAX_CORE * lvl * motion + breath,
    bob: reduced ? 0 : 0.022 * Math.sin((t / 6.5) * TAU) * (w.idle + 0.25 * w.thinking),
    coreLight:
      1 +
      0.08 * (wave(t, 5.2) - 0.5) * w.idle +
      (0.06 + 0.3 * lvl) * w.speaking +
      0.32 * (listen - 0.5) * w.listening -
      0.2 * w.thinking,
    blue: w.listening * (0.45 + 0.55 * listen),
    halo: 1 + 1.1 * wave(t, 2.6, 0.9) * w.listening + 0.25 * lvl * w.speaking,
    rim: 1 + 0.9 * wave(t, 2.6, 1.8) * w.listening + 0.3 * lvl * w.speaking,
    facets: Array.from({ length: FACETS }, (_, i) => w.thinking * 0.85 * turn(t / 3.6 - i / FACETS)),
    key: reduced ? [1.6, 1.8] : [1.6 + 0.7 * Math.sin((t / 14) * TAU), 1.8 + 0.35 * Math.cos((t / 17) * TAU)],
    // between the core and the shell, so it lights the facets from inside rather than the core
    orbit: reduced ? [0, 0, w.thinking] : [Math.cos((t / 4.8) * TAU) * 0.82, Math.sin((t / 4.8) * TAU) * 0.82, w.thinking],
  };
}

/** True when nothing on screen would change from one frame to the next (reduced motion, settled, silent). */
export function settled(w: Weights, mode: CrystalMode, level: number, reduced: boolean) {
  if (!reduced) return false;
  const done = MODES.every((m) => Math.abs(w[m] - (m === mode ? 1 : 0)) < 0.002);
  return done && level < 0.002 && (mode === "idle" || mode === "speaking");
}
