// When someone has stopped talking, from the microphone's loudness ten times a second (Elara in HR and the Academy;
// the same rule as Clara in Puriflow Ops). The owner, 25 Oct 2026: with speakers connected the microphone "listens but
// never sends". The room's own level was only learnt before the first word, so a speaker's hum or music loud enough
// to count as talking from the start kept it "talking" until the 60-second limit. Now the room's level is learnt all
// the time, from the quietest moments of the last few seconds: speech always has gaps, steady background sound
// doesn't, so the background stops counting as talking within a second or so and the countdown starts when they stop.

/** The quietest level that counts as talking at all. */
const MIN_TALK = 0.012;
/** Readings kept for the room's level: the last 3 seconds. */
const WINDOW = 30;
/** The first readings only learn the room (half a second). */
const WARMUP = 5;

export class PauseDetector {
  private floor = 0.004;
  private recent: number[] = [];
  private seen = 0;

  /** The room's level as it stands (for tests). */
  get level() {
    return this.floor;
  }

  /** One loudness reading (RMS, 0–1): true while they're talking. */
  talking(rms: number): boolean {
    const v = Number.isFinite(rms) && rms > 0 ? rms : 0;
    this.seen += 1;
    this.recent.push(v);
    if (this.recent.length > WINDOW) this.recent.shift();
    const sorted = [...this.recent].sort((a, b) => a - b);
    // the quietest fifth of the last few seconds: the gaps between words, or the steady sound of the room
    const low = sorted[Math.floor((sorted.length - 1) * 0.2)] ?? 0;
    if (this.seen <= WARMUP) {
      this.floor = Math.max(0.004, low);
      return false;
    }
    // down at once when it's quieter; up gently, so a steady sound is learnt within about a second
    this.floor = low < this.floor ? low : this.floor + (low - this.floor) * 0.15;
    return v > Math.max(MIN_TALK, this.floor * 2.2 + 0.004);
  }
}
