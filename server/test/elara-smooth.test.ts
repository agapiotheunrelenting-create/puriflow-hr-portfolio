// Elara, smooth (the owner, 14 Oct 2026): small talk answered at once without the AI, her spoken opening said while
// the rest of the answer is still being written, and the voice streamed. The pure parts run anywhere; the rest needs
// ELARA_TEST_DATABASE_URL (shared with elara.test.ts, so it runs with --test-concurrency=1 there).
import { test } from "node:test";
import assert from "node:assert/strict";
import { smallTalkKind, smallTalkLineId, smallTalkReply, SMALL_TALK_LINES, type SmallTalkKind } from "../../shared/elara-smalltalk.js";
import { afterOpening, openingWhenReady, spokenOpening, spokenParts } from "../../shared/elara-speech.js";
import { ELARA_PROMPTS, allElaraLines } from "../../shared/elara-tutorials.js";

const MORNING = new Date("2026-10-14T07:00:00Z"); // 09:00 in Johannesburg
const EVENING = new Date("2026-10-14T17:30:00Z"); // 19:30

test("small talk: greetings, thanks, how are you, okay and goodbye, and nothing more", () => {
  const cases: [string, string | null][] = [
    ["Hi", "hi"],
    ["hello!", "hi"],
    ["Hi Elara", "hi"],
    ["Hey there", "hi"],
    ["Howzit", "hi"],
    ["Hello, how are you?", "fine"],
    ["how are you doing today", "fine"],
    ["Thanks!", "welcome"],
    ["thank you so much", "welcome"],
    ["ok thanks", "welcome"],
    ["Okay.", "ok"],
    ["great", "ok"],
    ["Bye", "bye"],
    ["that's all", "bye"],
    ["thanks, bye", "bye"],
    // other ways in: slang, Afrikaans and the South African languages, typed or heard
    ["Yo", "hi"],
    ["What's up Elara?", "hi"],
    ["Sawubona", "hi"],
    ["Dumela", "hi"],
    ["Molo", "hi"],
    ["Hallo", "hi"],
    ["Hoe gaan dit?", "fine"],
    ["Unjani?", "fine"],
    ["Hi Elara, how's your day going?", "fine"],
    ["how have you been", "fine"],
    ["Are you there?", "here"],
    ["Hello, can you hear me?", "here"],
    ["Testing testing one two three", "here"],
    ["Who are you?", "who"],
    ["Hi, what can you do?", "who"],
    ["What's your name?", "who"],
    ["Dankie!", "welcome"],
    ["Ngiyabonga", "welcome"],
    ["Thanks a million Elara", "welcome"],
    ["Totsiens", "bye"],
    ["Sala kahle", "bye"],
    ["Sharp sharp", "ok"],
    ["Makes sense", "ok"],
    // left to the AI: they answer something she asked, or ask for more
    ["yes", null],
    ["no", null],
    ["more", null],
    ["tell me more", null],
    // anything with a real question in it goes to the AI
    ["Hi, who is on leave today?", null],
    ["hello can you help", null],
    ["thanks, and Sipho's score?", null],
    ["How are we doing on the Operations Manager vacancy?", null],
    ["ok so what's next for Thandi", null],
    ["", null],
  ];
  for (const [q, kind] of cases) assert.equal(smallTalkKind(q, MORNING), kind, q);
  // "good morning" is answered for the time it really is in Johannesburg
  assert.equal(smallTalkKind("Good morning", MORNING), "morning");
  assert.equal(smallTalkKind("Good morning", EVENING), "evening");
  assert.equal(smallTalkKind("evening elara", MORNING), "morning");
  assert.equal(smallTalkKind("Goeie môre!", MORNING), "morning", "accents don't matter");
  assert.equal(smallTalkKind("Goeienaand", EVENING), "evening");
});

test("small talk replies: the name in writing, never in the recording, and every reply is a recorded line", () => {
  const first = () => 0;
  assert.deepEqual(smallTalkReply("morning", "Thandi", null, first), { text: "Good morning, Thandi! What can I help you with?", clip: "prompt-morning" });
  assert.deepEqual(smallTalkReply("welcome", "Thandi", null, first), { text: "You're welcome. Anything else?", clip: "prompt-welcome" });
  // a second wording, never the same words twice in a row
  assert.deepEqual(smallTalkReply("welcome", "Thandi", "You're welcome. Anything else?", first), { text: "My pleasure. Anything else?", clip: "prompt-welcome-2" });
  assert.deepEqual(smallTalkReply("hi", "Thandi", "Hi, Thandi! What can I help you with?", first), { text: "Hello, Thandi! How can I help?", clip: "prompt-hi-2" });
  // one wording only: it's used again
  assert.equal(smallTalkReply("bye", "Thandi", "Bye for now. I'm here whenever you need me.").clip, "prompt-bye");
  const keys = new Set(allElaraLines().map((l) => l.key));
  for (const [kind, lines] of Object.entries(SMALL_TALK_LINES) as [SmallTalkKind, string[]][]) {
    lines.forEach((line, i) => {
      const id = smallTalkLineId(kind, i);
      assert.ok(keys.has(`prompt-${id}`), `prompt-${id} is recorded with the rest`);
      assert.equal(ELARA_PROMPTS.find((p) => p.id === id)?.say, line);
    });
  }
});

test("she reads the opening, once it's complete, and never half a list", () => {
  const answer = "Three candidates are waiting on you.\n\n- Thandi: results to confirm\n- Sipho: interview to book\n- Lerato: CV to screen\n\nOpen Candidates to see them.";
  assert.equal(spokenOpening(answer), "Three candidates are waiting on you.");
  // still being written: nothing until the next paragraph begins
  assert.equal(openingWhenReady("Three candidates are waiting", false), null);
  assert.equal(openingWhenReady("Three candidates are waiting on you.", false), null);
  assert.equal(openingWhenReady("Three candidates are waiting on you.\n\n- Th", false), "Three candidates are waiting on you.");
  // a lead-in with a colon brings its list (four items at most), and waits for the list to finish
  const listed = "Five are waiting:\n\n- Thandi\n- Sipho\n- Lerato\n- Kagiso\n- Bongani\n\nMore on the board.";
  assert.equal(spokenOpening(listed), "Five are waiting:\n\n- Thandi\n- Sipho\n- Lerato\n- Kagiso");
  assert.equal(openingWhenReady("Five are waiting:\n\n- Thandi\n- Si", false), null);
  assert.equal(openingWhenReady(listed, false), "Five are waiting:\n\n- Thandi\n- Sipho\n- Lerato\n- Kagiso");
  // a one-word opening borrows the next paragraph
  assert.equal(spokenOpening("Sure.\n\nThandi Mokoena scored 78%, which is Recommended.\n\nDetails follow."), "Sure.\n\nThandi Mokoena scored 78%, which is Recommended.");
  // a one-paragraph answer is said whole when it's finished
  assert.equal(openingWhenReady("Thandi is at Assessment completed.", true), "Thandi is at Assessment completed.");
});

test("she reads the whole answer, in parts that never end mid-sentence, and nothing twice", () => {
  const long = "Each one has passed the assessment and needs a time booked with the hiring manager. ".repeat(12).trim();
  const answer = `Sure.\n\nThree candidates are waiting for an interview.\n\n${long}\n\nHere's who:\n\n- Ayanda Zulu\n- Bravo Tester\n- Naledi Mahlangu\n- Four\n- Five\n\n| Name | Stage |\n|---|---|\n| A | B |\n\nOpen Hiring to book them.`;
  const parts = spokenParts(answer);
  assert.ok(parts.length >= 2);
  for (const p of parts) {
    assert.ok(p.length <= 600, `a part of ${p.length} characters`);
    assert.match(p.trim(), /[.:!?a-z]$/i);
    assert.doesNotMatch(p, /\|/, "tables stay on the screen");
  }
  const said = parts.join(" ");
  for (const bit of ["Sure.", "Three candidates", "- Five", "Open Hiring to book them."]) assert.ok(said.includes(bit), bit);
  // every sentence of the long paragraph is said, whole
  assert.equal(said.split("Each one has passed").length - 1, 12);
  // the opening while it's being written, then the rest once it's done: together, the whole answer, once
  const opening = openingWhenReady(`${answer}\n\nMore`, false, Infinity)!;
  const rest = afterOpening(answer, opening);
  assert.ok(opening.startsWith("Sure.") && opening.includes("Three candidates"));
  assert.ok(!rest.includes("Three candidates") && rest.includes("Open Hiring"));
  assert.equal(spokenParts(opening).concat(spokenParts(rest)).join(" ").split("Each one has passed").length - 1, 12);
  // a sentence longer than a part is split between words, never cut off
  const run = "word ".repeat(300).trim();
  assert.ok(spokenParts(run).every((p) => p.length <= 600));
  assert.equal(spokenParts(run).join(" ").split(" ").length, 300);
  assert.deepEqual(spokenParts("| a | b |\n|---|---|"), []);
});
