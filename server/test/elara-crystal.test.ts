// Elara's crystal (owner's brief and 3D kit, 17 Oct 2026): the movement in each state, from the pure maths every
// surface shares (shared/web/elara/crystal-motion.ts).
import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_CORE,
  MAX_ORB,
  blendWeights,
  ease,
  follow,
  frameAt,
  gainedLevel,
  levelFromRms,
  newVoiceGain,
  restWeights,
  settled,
  syntheticLevel,
} from "../../shared/web/elara/crystal-motion.ts";

const run = (seconds: number, fps: number, f: (dt: number) => void) => {
  for (let i = 0; i < Math.round(seconds * fps); i++) f(1 / fps);
};

test("smoothing: the brief's 0.17 attack and 0.07 release at 60 fps, the same at any frame rate", () => {
  assert.ok(Math.abs(ease(0.17, 1 / 60) - 0.17) < 1e-9);
  assert.ok(Math.abs(ease(0.07, 1 / 60) - 0.07) < 1e-9);
  let a = 0;
  let b = 0;
  run(0.5, 60, (dt) => (a = follow(a, 1, dt)));
  run(0.5, 30, (dt) => (b = follow(b, 1, dt)));
  assert.ok(Math.abs(a - b) < 0.01, `60 fps ${a} vs 30 fps ${b}`);
  // quicker to rise with a syllable than to fall
  const up = follow(0, 1, 1 / 60);
  const down = 1 - follow(1, 0, 1 / 60);
  assert.ok(up > down);
});

test("loudness: silence is 0, full voice is 1, and louder is never less", () => {
  assert.equal(levelFromRms(0), 0);
  assert.equal(levelFromRms(Math.pow(10, -50 / 20)), 0);
  assert.equal(levelFromRms(Math.pow(10, -10 / 20)), 1);
  let last = -1;
  for (let db = -60; db <= 0; db += 2) {
    const v = levelFromRms(Math.pow(10, db / 20));
    assert.ok(v >= last && v >= 0 && v <= 1);
    last = v;
  }
});

test("speaking: the orb grows at most 4.5% and the core 6.5%, with her voice; quiet speech barely moves it", () => {
  const w = restWeights("speaking");
  const loud = frameAt(1, w, 1, false);
  assert.ok(Math.abs(loud.orb - (1 + MAX_ORB)) < 1e-9);
  assert.ok(loud.core <= 1 + MAX_CORE + 1e-9);
  const quiet = frameAt(1, w, 0.15, false);
  assert.ok(quiet.orb - 1 < 0.01, `quiet speech grows ${quiet.orb}`);
  assert.ok(frameAt(1, w, 0.6, false).orb > quiet.orb);
  // brighter as she speaks, softer in the pauses
  assert.ok(loud.coreLight > frameAt(1, w, 0, false).coreLight);
});

test("a pause, or the end, eases back to rest", () => {
  let level = 1;
  run(1.5, 60, (dt) => (level = follow(level, 0, dt)));
  assert.ok(level < 0.01, `still ${level} after 1.5 s`);
  const f = frameAt(3, restWeights("speaking"), level, false);
  assert.ok(f.orb < 1.001 && f.core < 1.001);
});

test("idle: barely-there bobbing, and the core breathes under 1.5%; never a spin", () => {
  for (let t = 0; t < 20; t += 0.25) {
    const f = frameAt(t, restWeights("idle"), 0, false);
    assert.ok(Math.abs(f.bob) <= 0.022 + 1e-9);
    assert.ok(Math.abs(f.core - 1) < 0.015);
    assert.equal(f.orb, 1);
  }
});

test("listening: the orb stays still while the core glows in rhythm", () => {
  const lights = new Set<string>();
  for (let t = 0; t < 3; t += 0.2) {
    const f = frameAt(t, restWeights("listening"), 0, false);
    assert.equal(f.orb, 1);
    assert.equal(f.bob, 0);
    lights.add(f.coreLight.toFixed(3));
  }
  assert.ok(lights.size > 5, "the core's light changes over time");
});

test("thinking: the centre dims a little and the facets light one after another", () => {
  const w = restWeights("thinking");
  assert.ok(frameAt(0, w, 0, false).coreLight < 1);
  // when each facet group is brightest, through one 3.6 s turn
  const peaks = [0, 1, 2, 3, 4].map((i) => {
    let best = 0;
    let at = 0;
    for (let t = 0; t < 3.6; t += 0.01) {
      const v = frameAt(t, w, 0, false).facets[i]!;
      if (v > best) [best, at] = [v, t];
    }
    return at;
  });
  assert.equal(new Set(peaks.map((p) => p.toFixed(1))).size, 5, `each group has its own turn: ${peaks}`);
});

test("reduced motion: nothing grows, bobs or travels; only light changes", () => {
  for (const mode of ["idle", "speaking", "listening", "thinking"] as const) {
    const f = frameAt(2.3, restWeights(mode), 0.8, true);
    assert.equal(f.orb, 1);
    assert.equal(f.bob, 0);
    assert.equal(f.orbit[0], 0);
  }
  assert.ok(Math.abs(frameAt(2.3, restWeights("idle"), 0, true).core - 1) < 1e-9);
  assert.equal(settled(restWeights("idle"), "idle", 0, true), true);
  assert.equal(settled(restWeights("idle"), "idle", 0, false), false);
  assert.equal(settled(restWeights("speaking"), "speaking", 0.3, true), false);
});

test("a change of state cross-fades in about half a second", () => {
  let w = restWeights("idle");
  run(0.6, 60, (dt) => (w = blendWeights(w, "thinking", dt)));
  assert.ok(w.thinking > 0.85 && w.idle < 0.15, JSON.stringify(w));
  const sum = w.idle + w.speaking + w.listening + w.thinking;
  assert.ok(Math.abs(sum - 1) < 1e-6);
});

test("the stand-in for an unmeasurable voice stays gentle", () => {
  for (let t = 0; t < 10; t += 0.01) {
    const v = syntheticLevel(t);
    assert.ok(v >= 0 && v <= 0.7);
  }
});

test("loudness against the line's own peak: a quietly recorded line still moves the crystal fully; silence is still 0", () => {
  const rms = (db: number) => Math.pow(10, db / 20);
  // a quiet recording: syllables at −46 dB, pauses at −80 dB
  const g = newVoiceGain();
  const quiet: number[] = [];
  for (let i = 0; i < 120; i++) quiet.push(gainedLevel(g, rms(i % 12 < 8 ? -46 : -80), 1 / 60));
  assert.ok(Math.max(...quiet) > 0.95, `a quiet line's syllables reach full: ${Math.max(...quiet)}`);
  assert.equal(quiet[11], 0, "its pauses are silence");
  // on the fixed scale the same line hardly moved
  assert.ok(levelFromRms(rms(-46)) < 0.05);
  // a normally recorded voice moves as before
  const n = newVoiceGain();
  const loud = gainedLevel(n, rms(-14), 1 / 60);
  assert.ok(Math.abs(loud - levelFromRms(rms(-14))) < 0.01, `${loud}`);
  const softer = gainedLevel(n, rms(-29), 1 / 60);
  assert.ok(softer > 0.4 && softer < 0.6, `a syllable 15 dB under the peak is about half: ${softer}`);
  // nothing: 0, whatever the line
  assert.equal(gainedLevel(newVoiceGain(), 0, 1 / 60), 0);
  assert.equal(gainedLevel(newVoiceGain(), rms(-75), 1 / 60), 0);
});
