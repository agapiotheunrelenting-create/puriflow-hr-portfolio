// Search (owner, 18 Oct 2026): lessons found by what they teach, at the right heading, forgiving of plurals, small typos
// and short forms, and never by a quiz answer or a "What would you do?" choice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lessonSections, markWords, queryTerms, searchDocs, textMatches, type SearchDoc } from "../../../shared/academy-search.js";
import type { Block } from "../../../shared/lesson-format.js";

const blocks: Block[] = [
  { t: "p", text: "Every payment is recorded once." },
  { t: "h", level: 2, text: "Refunds", id: "refunds" },
  { t: "p", text: "A **refund** needs the manager's approval before it is paid back by EFT." },
  { t: "h", level: 2, text: "Proof of payment", id: "pop" },
  { t: "p", text: "Attach the customer's proof of payment to the invoice in Ops." },
  {
    t: "decide",
    title: "A customer wants cash back",
    situation: ["They paid by card yesterday."],
    q: "What do you do?",
    options: [{ text: "Hand over cash from the till", correct: "wrong", why: "Secretanswerword" }],
    debrief: [{ part: "check", text: "Debriefword" }],
  } as unknown as Block,
];
const doc: SearchDoc = { lessonId: "money", title: "Money at the counter", course: "ADM 302 Money at the counter", sections: lessonSections("Recording in-store payments.", blocks) };
const other: SearchDoc = { lessonId: "ro", title: "Reverse osmosis enquiries", course: "ADM 102 Handling new enquiries", sections: lessonSections("", [{ t: "p", text: "Five-stage reverse osmosis systems." }]) };

test("a lesson is found by what it teaches, at its heading", () => {
  const [h] = searchDocs([doc, other], "refund");
  assert.equal(h!.lessonId, "money");
  assert.equal(h!.anchor, "refunds");
  assert.match(h!.snippet, /refund needs the manager/);
  assert.equal(searchDocs([doc, other], "refunds")[0]!.anchor, "refunds", "plurals");
  assert.equal(searchDocs([doc, other], "refnd")[0]!.lessonId, "money", "a letter missing");
  assert.equal(searchDocs([doc, other], "rfnd").length, 0, "too far off");
  assert.equal(searchDocs([doc, other], "approvel")[0]!.lessonId, "money", "one letter wrong");
});

test("short forms and full phrases count as the same thing", () => {
  assert.equal(searchDocs([doc, other], "POP")[0]!.anchor, "pop");
  assert.equal(searchDocs([doc, other], "how do I attach a proof of payment")[0]!.anchor, "pop");
  assert.equal(searchDocs([doc, other], "RO")[0]!.lessonId, "ro");
  assert.equal(searchDocs([doc, other], "bank transfer")[0]!.lessonId, "money", "EFT");
  assert.deepEqual(queryTerms("the of and").length, 0);
});

test("every word must be somewhere in the lesson, and answers are never searched", () => {
  assert.equal(searchDocs([doc, other], "refund osmosis").length, 0);
  assert.equal(searchDocs([doc], "card yesterday")[0]!.lessonId, "money", "the situation is searchable");
  assert.equal(searchDocs([doc], "secretanswerword").length, 0, "a choice's reason isn't");
  assert.equal(searchDocs([doc], "till").length, 0, "nor a choice");
  assert.equal(searchDocs([doc], "debriefword").length, 0, "nor the debrief");
});

test("courses and reading links match the same way; marks cover the other forms", () => {
  assert.ok(textMatches("ADM 302 Money at the counter: an invoice paid in store", "invoices"));
  assert.ok(!textMatches("RO systems", "possible"));
  assert.ok(markWords("POP").includes("proof of payment"));
});
