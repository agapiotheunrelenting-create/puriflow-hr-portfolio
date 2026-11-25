// Elara's voice in the Academy, for her crystal (owner, 19 Oct 2026: the crystal, never a visualiser): one analyser her
// lines play through, read for her loudness (shared/web/elara). Until a line is recorded, a silent synthetic voice
// feeds the same analyser, so the crystal answers to real audio either way.

/** About 21 ms of sound at 48 kHz: long enough for a steady loudness, short enough to follow syllables. */
export function makeAnalyser(ctx: AudioContext) {
  const a = ctx.createAnalyser();
  a.fftSize = 1024;
  a.smoothingTimeConstant = 0;
  return a;
}

/**
 * A silent stand-in voice for the analyser: a buzzing source (a voice's pitch, with a little vibrato) and breath noise
 * through three formant filters that move with each syllable, shaped into syllables (~5 a second) and short phrase
 * pauses. Its output is never heard (gain 0 to the speakers); only the analyser sees it.
 */
export function synthVoice(ctx: AudioContext, analyser: AnalyserNode, seconds: number) {
  const now = ctx.currentTime + 0.02;
  const end = now + seconds;
  const src = ctx.createOscillator();
  src.type = "sawtooth";
  src.frequency.value = 205;
  const vib = ctx.createOscillator();
  vib.frequency.value = 5.2;
  const vibAmt = ctx.createGain();
  vibAmt.gain.value = 6;
  vib.connect(vibAmt).connect(src.frequency);
  // breath / sibilance
  const noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const ch = noiseBuf.getChannelData(0);
  for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuf;
  noise.loop = true;
  const hiss = ctx.createBiquadFilter();
  hiss.type = "highpass";
  hiss.frequency.value = 4200;
  const hissGain = ctx.createGain();
  hissGain.gain.value = 0;
  noise.connect(hiss).connect(hissGain);

  const env = ctx.createGain();
  env.gain.value = 0;
  const formants = [
    [520, 7],
    [1450, 9],
    [2600, 11],
  ].map(([f, q]) => {
    const b = ctx.createBiquadFilter();
    b.type = "bandpass";
    b.frequency.value = f!;
    b.Q.value = q!;
    src.connect(b).connect(env);
    return b;
  });
  hissGain.connect(env);
  env.connect(analyser);

  // syllables: rise, hold, fall; vowels move the formants; every few syllables a pause; the odd "s" adds hiss
  let t = now;
  let n = 0;
  const vowels = [
    [730, 1090, 2440],
    [530, 1840, 2480],
    [390, 1990, 2550],
    [570, 840, 2410],
    [440, 1020, 2240],
    [660, 1720, 2410],
  ];
  while (t < end - 0.15) {
    const len = 0.13 + Math.random() * 0.12;
    const peak = 0.55 + Math.random() * 0.45;
    const v = vowels[Math.floor(Math.random() * vowels.length)]!;
    formants.forEach((b, i) => b.frequency.setTargetAtTime(v[i]!, t, 0.02));
    src.frequency.setTargetAtTime(170 + Math.random() * 70, t, 0.04);
    env.gain.setTargetAtTime(peak, t, 0.018);
    env.gain.setTargetAtTime(0.04, t + len * 0.7, 0.03);
    if (Math.random() < 0.18) {
      hissGain.gain.setTargetAtTime(0.35, t + len * 0.6, 0.01);
      hissGain.gain.setTargetAtTime(0, t + len * 0.95, 0.02);
    }
    t += len + 0.03;
    if (++n % (4 + Math.floor(Math.random() * 4)) === 0) t += 0.18 + Math.random() * 0.2;
  }
  env.gain.setTargetAtTime(0, Math.min(t, end), 0.04);
  src.start(now);
  vib.start(now);
  noise.start(now);
  const stopAt = end + 0.3;
  src.stop(stopAt);
  vib.stop(stopAt);
  noise.stop(stopAt);
  return () => {
    try {
      env.gain.cancelScheduledValues(ctx.currentTime);
      env.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
      src.stop(ctx.currentTime + 0.1);
      vib.stop(ctx.currentTime + 0.1);
      noise.stop(ctx.currentTime + 0.1);
    } catch {
      /* already stopped */
    }
  };
}
