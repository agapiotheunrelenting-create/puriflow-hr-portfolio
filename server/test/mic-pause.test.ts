// The microphone sends once they stop talking, speakers connected or not (the owner, 25 Oct 2026: "listens but never
// sends" with speakers on).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PauseDetector } from "../../shared/web/pause.js";

/** Readings ten a second; returns when the pause rule would send (3 s of quiet after 0.3 s of talk), or null. */
function run(readings: number[]) {
  const d = new PauseDetector();
  let spoke = 0;
  let quiet = 0;
  for (let i = 0; i < readings.length; i += 1) {
    if (d.talking(readings[i])) {
      spoke += 100;
      quiet = 0;
    } else if (spoke >= 300) {
      quiet += 100;
      if (quiet >= 3000) return { sentAt: i * 100, spoke };
    }
  }
  return null;
}
const steady = (level: number, n: number, wobble = 0.1) => Array.from({ length: n }, (_, i) => level * (1 + wobble * Math.sin(i * 1.7)));
/** Speech: loud syllables with short gaps. */
const speech = (seconds: number, loud = 0.12, gap = 0.01) => Array.from({ length: seconds * 10 }, (_, i) => (i % 4 === 3 ? gap : loud * (0.8 + 0.4 * Math.abs(Math.sin(i)))));

test("a quiet room: talk, stop, and it sends after the pause", () => {
  const r = run([...steady(0.003, 10), ...speech(3), ...steady(0.003, 50)]);
  assert.ok(r, "sent");
  assert.ok(r!.sentAt >= 4300 && r!.sentAt <= 4300 + 3500, `sent at ${r!.sentAt}`);
});

test("speakers humming loud enough to count as talking before: it still sends when they stop", () => {
  const hum = 0.03; // above the old fixed 0.012 from the first moment
  const r = run([...steady(hum, 10), ...speech(4, 0.15, hum), ...steady(hum, 60)]);
  assert.ok(r, "sent, not left listening until the 60-second limit");
  assert.ok(r!.sentAt < 10_000, `sent at ${r!.sentAt}`);
});

test("music or a voice playing softly in the background the whole time: still sends after they stop", () => {
  const bg = Array.from({ length: 200 }, (_, i) => 0.02 + 0.012 * Math.abs(Math.sin(i * 0.9)));
  const talk = speech(3, 0.16, 0.025);
  const r = run([...bg.slice(0, 10), ...talk, ...bg.slice(10, 120)]);
  assert.ok(r, "sent");
});

test("only the background, nobody talking: never counts as having spoken (it says it heard nothing)", () => {
  assert.equal(run(steady(0.03, 200)), null);
  assert.equal(run(steady(0.004, 200)), null);
});

test("someone who starts talking straight away is still heard", () => {
  const r = run([...speech(4), ...steady(0.003, 50)]);
  assert.ok(r, "sent");
  assert.ok(r!.spoke >= 1000, `spoke ${r!.spoke}`);
});

test("a short breath between sentences doesn't send it early", () => {
  const r = run([...steady(0.003, 10), ...speech(2), ...steady(0.003, 15), ...speech(2), ...steady(0.003, 50)]);
  assert.ok(r);
  assert.ok(r!.sentAt > 5500, `waited for the second sentence: ${r!.sentAt}`);
});
