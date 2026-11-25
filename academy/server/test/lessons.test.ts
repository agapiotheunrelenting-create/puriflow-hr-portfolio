// Puriflow Academy lessons: the file format and its checks (health claims, prices), marking, track access, and the
// owner's review (one-time link from HR → approve → published). The database part needs ACADEMY_TEST_DATABASE_URL;
// it uses its own database (academy_lessons_test) so it can run beside the other Academy tests.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const url = process.env.ACADEMY_TEST_DATABASE_URL;
const SECRET = "test-link-secret-0123456789abcdef0123456789";
process.env.ACADEMY_LINK_SECRET = SECRET;

import { blocksForTrack, brokenRules, claimProblems, inline, markQuiz, mediaOf, parseLesson, priceProblems, quizForLearner, type Block } from "../../../shared/lesson-format.js";
import { lessonTracks, moduleById, MODULES } from "../../../shared/academy-curriculum.js";
import { signLink, signReviewToken, readReviewToken } from "../../../shared/server/academy-link.js";
import { CONFIDENTIALITY } from "../../../shared/confidentiality.js";

const lesson = (over: { id?: string; module?: string; body?: string; tracks?: string } = {}) => `---
id: ${over.id ?? "sample"}
title: "A sample: lesson"
module: ${over.module ?? "fnd-101"}
order: 1
minutes: 5
summary: A short lesson for the tests.
${over.tracks ? `tracks: ${over.tracks}\n` : ""}objectives:
  - Do the thing
sources:
  - OWN | The owner's guide
  - REF | A standard | https://example.org/std
---

## The rule

Always do **the thing** before *the other thing*. See [the guide](https://example.org/g).

> [!rule] The rule
> Never skip it.

| Step | Who |
|---|---|
| One | The office |

\`\`\`check
q: Practice?
- [x] Yes :: Because.
- [ ] No :: Tempting, but no.
\`\`\`

${over.body ?? ""}

\`\`\`quiz
q: First?
critical: yes
ref: the-rule
- [x] Right :: It's right.
- [ ] Wrong :: It's wrong.
\`\`\`

\`\`\`quiz
q: Second?
- [ ] A :: No.
- [x] B :: Yes.
- [x] C :: Also yes.
\`\`\`
`;

// ---- the format ------------------------------------------------------------------------------------------------

test("a lesson file parses into blocks, a marked quiz and sources", () => {
  const d = parseLesson("x.md", lesson());
  assert.equal(d.title, "A sample: lesson", "quotes around a header value aren't part of it");
  assert.deepEqual(
    d.blocks.map((b) => b.t),
    ["h", "p", "callout", "table", "check"],
  );
  assert.equal(d.quiz.length, 2);
  assert.equal(d.quiz[0]!.critical, true);
  assert.equal(d.quiz[0]!.ref, "the-rule");
  assert.equal(d.quiz[1]!.multi, true);
  assert.equal(d.sources[1]!.url, "https://example.org/std");
  // the phone never gets the answers or the reasons
  const sent = JSON.stringify(quizForLearner(d.quiz));
  assert.ok(!sent.includes("correct") && !sent.includes("It's right"));
});

test("format mistakes are refused with the file and line", () => {
  assert.throws(() => parseLesson("a.md", lesson().replace("objectives:\n  - Do the thing\n", "")), /objective/);
  assert.throws(() => parseLesson("a.md", lesson().replace("ref: the-rule", "ref: nowhere")), /#nowhere/);
  assert.throws(() => parseLesson("a.md", lesson().replace("- [x] Right :: It's right.", "- [ ] Right :: It's right.")), /no correct option/);
  assert.throws(() => parseLesson("a.md", lesson().replace("- [ ] Wrong :: It's wrong.", "- [ ] Wrong")), /reason/);
  assert.throws(() => parseLesson("a.md", lesson({ body: "```video\nx\n```" })), /a\.md:\d+: Unknown block/);
  assert.throws(() => parseLesson("a.md", lesson({ body: "> [!shout] Hey\n> x" })), /Unknown callout/);
});

test("photos: a body photo and a cover, with alt text; a wrong path or a missing description is refused", () => {
  const d = parseLesson("a.md", lesson({ body: '![Three BB20 housings on a wall](/lesson-media/bb20-whole-house-uv.webp "Where the main enters.")' }).replace("summary:", "cover: /lesson-media/x-1.webp | A dosing tank\nsummary:"));
  assert.deepEqual(d.cover, { src: "/lesson-media/x-1.webp", alt: "A dosing tank" });
  assert.deepEqual(d.blocks.find((b) => b.t === "figure"), { t: "figure", alt: "Three BB20 housings on a wall", src: "/lesson-media/bb20-whole-house-uv.webp", caption: "Where the main enters." });
  assert.deepEqual(mediaOf(d), ["/lesson-media/x-1.webp", "/lesson-media/bb20-whole-house-uv.webp"]);
  assert.equal(parseLesson("a.md", lesson()).cover, null);
  assert.throws(() => parseLesson("a.md", lesson({ body: "![A photo](https://example.org/x.jpg)" })), /lesson-media/);
  assert.throws(() => parseLesson("a.md", lesson({ body: "![](/lesson-media/x.webp)" })), /a\.md:\d+: Write a photo/);
  assert.throws(() => parseLesson("a.md", lesson().replace("summary:", "cover: /lesson-media/x.webp\nsummary:")), /cover:/);
  assert.equal(claimProblems(parseLesson("a.md", lesson({ body: '![A tap](/lesson-media/x.webp "This water cures headaches.")' }))).length, 1, "captions are our voice");
});

test("read more: resource ids, checked against the Resources list", () => {
  assert.deepEqual(parseLesson("a.md", lesson().replace("summary:", "read: who-gdwq, nsf-listings\nsummary:")).read, ["who-gdwq", "nsf-listings"]);
  assert.deepEqual(parseLesson("a.md", lesson()).read, []);
  assert.throws(() => parseLesson("a.md", lesson().replace("summary:", "read: who-gdwq, not-a-link\nsummary:")), /not-a-link/);
  assert.throws(() => parseLesson("a.md", lesson().replace("summary:", "read: who-gdwq, who-gdwq\nsummary:")), /twice/);
});

test("Proving Ground tasks: an observe block lists the points a manager signs off", () => {
  const body = "## The task\n\nDo it for real.\n\n```observe\n- Reads the screen first\n- Counts the bottles\n```";
  const d = parseLesson("a.md", lesson({ body }));
  assert.deepEqual(d.blocks.find((b) => b.t === "observe"), { t: "observe", items: ["Reads the screen first", "Counts the bottles"] });
  assert.throws(() => parseLesson("a.md", lesson({ body: "```observe\n- Only one\n```" })), /2 to 10 points/);
  assert.throws(() => parseLesson("a.md", lesson({ body: "```observe\nReads the screen\n- Counts\n```" })), /- what the manager sees/);
});

const DECIDE = [
  "```decide",
  "title: 50 on paper, 42 on the floor",
  "situation: The delivery note and the invoice both say 50 cases.",
  "situation: You counted 42, twice.",
  "q: What do you do before the driver leaves?",
  "- [x] Write 42 on the delivery note, have the driver sign it, and tell your manager :: The paper matches what arrived.",
  "- [~] Phone the supplier first :: Fine, but get the note right while the driver is here.",
  "- [ ] Sign for 50 :: You'd confirm 8 cases you never got.",
  "check: Recount with the driver watching.",
  "assume: Don't assume the rest is on the next truck.",
  "why: We pay only for what arrived, and the stock stays true.",
  "```",
].join("\n");
const ORDER = [
  "```order",
  "title: Monday, 07:45",
  "situation: Three things are waiting.",
  "q: In what order?",
  "- The van leaves at 08:30 and its load isn't checked :: It holds up a driver and customers.",
  "- Customer emails are waiting :: A quick acknowledgement first; answers can follow.",
  "- The weekly report is due at 12:00 :: A deadline later today.",
  "before: 1 3 :: The van can't wait; the report can.",
  "before: 2 3 :: Customers before an internal report.",
  "best: 1 2 3",
  "```",
].join("\n");

test("thinking exercises: a 'what would you do?' and a prioritisation parse, and their mistakes are refused", () => {
  const d = parseLesson("a.md", lesson({ body: `## Practice\n\n${DECIDE}\n\n${ORDER}` }));
  const dec = d.blocks.find((b) => b.t === "decide") as Extract<Block, { t: "decide" }>;
  assert.deepEqual(dec.options.map((o) => o.grade), ["best", "fair", "poor"]);
  assert.deepEqual(dec.situation, ["The delivery note and the invoice both say 50 cases.", "You counted 42, twice."]);
  assert.deepEqual(dec.debrief.map((x) => x.part), ["check", "assume", "why"]);
  const ord = d.blocks.find((b) => b.t === "order") as Extract<Block, { t: "order" }>;
  assert.deepEqual(ord.best, [0, 1, 2]);
  // more than one order can be right: any order keeping the rules works
  assert.deepEqual(brokenRules(ord, [0, 1, 2]), []);
  assert.deepEqual(brokenRules(ord, [1, 0, 2]), [], "emails before the van keeps both rules");
  assert.deepEqual(brokenRules(ord, [2, 0, 1]), [0, 1]);
  const bad = (body: string) => () => parseLesson("a.md", lesson({ body }));
  assert.throws(bad(DECIDE.replace(/^why:.*$/m, "")), /needs a why: line/);
  assert.throws(bad(DECIDE.replace("- [x]", "- [ ]")), /no best choice/);
  assert.throws(bad(DECIDE.replace(":: The paper matches what arrived.", "")), /reason after ::/);
  assert.throws(bad(DECIDE.replace(/^situation:.*$/gm, "")), /situation: line/);
  assert.throws(bad(ORDER.replace("best: 1 2 3", "best: 3 1 2")), /breaks the rule/);
  assert.throws(bad(ORDER.replace("best: 1 2 3", "best: 1 2")), /names every task once/);
  assert.throws(bad(ORDER.replace(/^before:.*$/gm, "")), /at least one before: rule/);
});

test("a part for some roles: learners get only their own, already unwrapped; headings and marked questions stay outside", () => {
  const body = [
    "## Approvals",
    "",
    ":::for operations-manager",
    "> [!who] You approve this",
    "> You decide; the admin prepares the evidence.",
    ":::",
    "",
    ":::for -operations-manager",
    "> [!who] A manager approves this",
    "> You prepare the evidence; a manager decides.",
    ":::",
  ].join("\n");
  const d = parseLesson("a.md", lesson({ body }));
  const titles = (bs: Block[]) => bs.flatMap((b) => (b.t === "callout" && b.kind === "who" ? [b.title] : []));
  assert.deepEqual(titles(blocksForTrack(d.blocks, "operations-manager")), ["You approve this"]);
  assert.deepEqual(titles(blocksForTrack(d.blocks, "retail-administrator")), ["A manager approves this"]);
  assert.ok(!blocksForTrack(d.blocks, "retail-administrator").some((b) => b.t === "for"), "nothing role-specific is left wrapped");
  assert.throws(() => parseLesson("a.md", lesson({ body: ":::for operations-manager\n## A heading\n:::" })), /can't hold a heading/);
  assert.throws(() => parseLesson("a.md", lesson({ body: ":::for operations-manager\n```quiz\nq: x\n- [x] a :: b\n- [ ] c :: d\n```\n:::" })), /marked questions/);
  assert.throws(() => parseLesson("a.md", lesson({ body: ":::for Operations Manager\ntext\n:::" })), /Write :::for track-id/);
});

test("the price and claim checks read the new exercises too", () => {
  assert.equal(priceProblems(parseLesson("a.md", lesson({ body: DECIDE.replace("Phone the supplier first", "Offer R500 off") }))).length, 1);
  assert.equal(priceProblems(parseLesson("a.md", lesson({ body: ORDER.replace("A deadline later today.", "Worth R2 000.") }))).length, 1);
  assert.equal(claimProblems(parseLesson("a.md", lesson({ body: DECIDE.replace("We pay only for what arrived", "It cures headaches") }))).length, 1);
  assert.equal(claimProblems(parseLesson("a.md", lesson({ body: ":::for logistics\nAlkaline water lowers blood pressure.\n:::" }))).length, 1);
});

test("an amount the owner approved by name passes the price check; any other amount still fails", () => {
  const withLimit = (body: string, amounts = "R15 000") => lesson({ body }).replace("objectives:", `amounts: ${amounts}\nobjectives:`);
  assert.deepEqual(priceProblems(parseLesson("a.md", withLimit("Above R15 000, a Senior Manager approves it."))), []);
  assert.deepEqual(priceProblems(parseLesson("a.md", withLimit("Above R15,000. Below R15 000 it's the manager's."))), []);
  assert.equal(priceProblems(parseLesson("a.md", withLimit("Above R15 000; the call-out is R450."))).length, 1);
  assert.equal(priceProblems(parseLesson("a.md", lesson({ body: "Above R15 000, a Senior Manager approves it." }))).length, 1);
  assert.throws(() => parseLesson("a.md", withLimit("text", "fifteen thousand")), /amounts:/);
});

test("a lesson approved later in a finished section shows as new but never locks what the learner had reached", async () => {
  const { passedForGating } = await import("../src/progress.js");
  const at = (d: string) => `2026-10-${d}T09:00:00Z`;
  const done = (completed: string, published = at("01")) => ({ state: "completed", completed_at: at(completed), first_published: published });
  const todo = (published: string) => ({ state: null, completed_at: null, first_published: at(published) });
  assert.equal(passedForGating([]), true, "a section with nothing in it yet");
  assert.equal(passedForGating([done("05"), done("06")]), true);
  assert.equal(passedForGating([done("05"), todo("10")]), true, "the new lesson came after the learner finished");
  assert.equal(passedForGating([done("05"), todo("02")]), false, "it was there all along: still to do");
  assert.equal(passedForGating([todo("10")]), false, "nothing done yet");
});

test("a whole new section added before where the learner had reached doesn't lock them either", async () => {
  const { passedForGating, firstCompletedBeyond } = await import("../src/progress.js");
  const at = (d: string) => `2026-10-${d}T09:00:00Z`;
  const done = (completed: string) => ({ state: "completed", completed_at: at(completed), first_published: at("01") });
  const todo = (published: string) => ({ state: null, completed_at: null, first_published: at(published) });
  // Foundations done on the 3rd; a lesson further on done on the 6th; then a new milestone 1 published on the 10th.
  const path = [[done("03")], [todo("10")], [done("06"), todo("02")]];
  const beyond = firstCompletedBeyond(path);
  assert.deepEqual(beyond, [at("06"), at("06"), null], "the first lesson completed further along, for each part");
  assert.equal(passedForGating(path[1]!, beyond[1]), true, "published after the learner was already past it");
  assert.equal(passedForGating([todo("05")], at("06")), false, "it was there before they moved on: still to do");
  assert.equal(passedForGating([todo("10")], null), false, "a new learner still starts at the beginning");
  assert.equal(passedForGating([done("04"), todo("05")], at("06")), true, "either moment the learner was past it counts");
});

test("health claims are refused in our own voice, allowed as examples of what not to say", () => {
  const ok = parseLesson("a.md", lesson({ body: '> [!dont] Never say\n> It cures headaches.\n\nA customer said it "boosts immunity"; we never repeat that.' }));
  assert.deepEqual(claimProblems(ok), []);
  const bad = parseLesson("a.md", lesson({ body: "Alkaline water lowers blood pressure." }));
  assert.equal(claimProblems(bad).length, 1);
  const badAnswer = parseLesson("a.md", lesson().replace("- [x] B :: Yes.", "- [x] It detoxes the body :: Yes."));
  assert.equal(claimProblems(badAnswer).length, 1, "a right answer is our voice too");
});

test("prices are refused anywhere in a lesson (they're set per branch)", () => {
  assert.equal(priceProblems(parseLesson("a.md", lesson({ body: "The fee is R350 once-off." }))).length, 1);
  assert.equal(priceProblems(parseLesson("a.md", lesson().replace("- [ ] A :: No.", "- [ ] R 1 200 :: No."))).length, 1, "wrong answers too");
  assert.equal(priceProblems(parseLesson("a.md", lesson({ body: "Use the RO membrane and the BB20 housing; 4 bottles, 80 litres." }))).length, 0);
});

test("inline text becomes safe spans: no raw HTML, only safe links", () => {
  assert.deepEqual(inline("a **b** *c* `d` [e](https://x.org) [f](javascript:alert(1))"), [
    { k: "t", text: "a " },
    { k: "b", text: "b" },
    { k: "t", text: " " },
    { k: "i", text: "c" },
    { k: "t", text: " " },
    { k: "c", text: "d" },
    { k: "t", text: " " },
    { k: "a", text: "e", href: "https://x.org" },
    { k: "t", text: " " },
    { k: "t", text: "f" },
    { k: "t", text: ")" },
  ]);
});

test("marking: 80% and every must-get-right question; answers only after a pass", () => {
  const { quiz } = parseLesson("x.md", lesson());
  const pass = markQuiz(quiz, [[0], [1, 2]]);
  assert.equal(pass.passed, true);
  assert.equal(pass.score, 100);
  assert.deepEqual(pass.results[1]!.answer, [1, 2]);
  const critMiss = markQuiz(quiz, [[1], [1, 2]]);
  assert.equal(critMiss.passed, false, "a missed must-get-right question fails, whatever the score");
  assert.equal(critMiss.results[0]!.answer, null, "no answers revealed on a fail");
  assert.equal(critMiss.results[0]!.ref, "the-rule");
  assert.match(critMiss.results[0]!.chosen[0]!.why, /wrong/);
  assert.equal(markQuiz(quiz, [[0], [1]]).passed, false, "a multi-answer question needs every right option");
  assert.equal(markQuiz(quiz, [[0], [1, 2, 2, 99]]).passed, true, "duplicates and out-of-range picks are ignored");
});

test("audiences: drivers see the core and their own programme only", () => {
  const fnd = moduleById("fnd-104")!;
  assert.ok(!lessonTracks(fnd, ["-logistics"]).includes("logistics"));
  assert.ok(lessonTracks(fnd, ["-logistics"]).includes("retail-administrator"));
  assert.deepEqual(lessonTracks(fnd, null), ["all"]);
  for (const m of MODULES.filter((m) => m.id.startsWith("adm-"))) assert.ok(!m.tracks.includes("logistics") && !m.tracks.includes("all"), `${m.id} is not for drivers`);
  for (const m of MODULES.filter((m) => m.id.startsWith("log-"))) assert.deepEqual(m.tracks, ["logistics"]);
});

test("every real lesson file passes every check", async () => {
  // loaded here, not at the top: the server's config must see the test secret first
  const { loadLessons } = await import("../src/content.js");
  const { lessons, problems } = loadLessons();
  assert.deepEqual(problems, []);
  assert.ok(lessons.length >= 16);
});

test("the review link: genuine, unexpired and unforgeable", () => {
  const t = signReviewToken(SECRET, { u: "1", n: "Owner", e: "o@x.test" });
  const c = readReviewToken(SECRET, t);
  assert.equal(typeof c === "object" && c.e, "o@x.test");
  assert.equal(typeof readReviewToken("another-secret-0123456789abcdef0123456789", t), "string");
  assert.match(String(readReviewToken(SECRET, t, Date.now() + 11 * 60_000)), /expired/);
  const [p, s] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p!, "base64url").toString()), e: "evil@x.test" })).toString("base64url");
  assert.equal(typeof readReviewToken(SECRET, `${forged}.${s}`), "string");
});

// ---- the database flow -----------------------------------------------------------------------------------------

let base = "";
let server: Server | undefined;
let tmp = "";

before(async () => {
  if (!url) return;
  const pg = (await import("pg")).default;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  if (!(await admin.query("select 1 from pg_database where datname = 'academy_lessons_test'")).rowCount) await admin.query("create database academy_lessons_test");
  await admin.end();
  const u = new URL(url);
  u.pathname = "/academy_lessons_test";
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  await c.query("drop schema public cascade; create schema public;");
  await c.end();
  const db = await import("../src/db.js");
  await db.connect(u.toString(), "");
  const { createApp } = await import("../src/app.js");
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pa-lessons-"));
});

after(async () => {
  server?.close();
  if (url) await (await import("../src/db.js")).db().end();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

function write(rel: string, text: string) {
  fs.mkdirSync(path.join(tmp, path.dirname(rel)), { recursive: true });
  fs.writeFileSync(path.join(tmp, rel), text);
}

async function link(method: string, p: string, payload?: unknown) {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const res = await fetch(base + p, { method, headers: { ...signLink(SECRET, method, p, body), ...(body ? { "content-type": "application/json" } : {}) }, body: body || undefined });
  return { status: res.status, data: (await res.json().catch(() => null)) as any };
}

function client(cookie = "") {
  const call = async (method: string, p: string, payload?: unknown) => {
    const res = await fetch(base + p, {
      method,
      redirect: "manual",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...(call.cookie ? { cookie: call.cookie } : {}) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const set = res.headers.get("set-cookie");
    if (set) call.cookie = set.split(";")[0]!;
    return { status: res.status, data: (await res.json().catch(() => null)) as any };
  };
  call.cookie = cookie;
  return call;
}

async function signaturePng() {
  const { Resvg } = await import("@resvg/resvg-js");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><path d="M10 80 C 60 10, 90 110, 140 50 S 220 30, 290 70" stroke="#0d2137" stroke-width="3" fill="none"/></svg>';
  return "data:image/png;base64," + Buffer.from(new Resvg(svg).render().asPng()).toString("base64");
}

async function learner(number: string, track: string, username: string) {
  assert.equal((await link("PUT", `/link/learners/${number}`, { displayName: "Test Person", track, branch: null, startDate: null, status: "active", claimExpiresAt: new Date(Date.now() + 864e5).toISOString() })).status, 200);
  const p = client();
  assert.equal((await p("POST", "/api/auth/signup", { academyNumber: number, username, pin: "Water2026x" })).status, 200);
  assert.equal((await p("POST", "/api/confidentiality", { version: CONFIDENTIALITY.version, fullName: "Test Person", signature: await signaturePng(), agreed: true })).status, 200);
  return p;
}

test("drafts stay hidden until the owner approves; drivers never get administration lessons; marking and completion", { skip: !url && "ACADEMY_TEST_DATABASE_URL not set" }, async () => {
  const { importLessons } = await import("../src/content.js");
  write("fnd-101/01-a.md", lesson({ id: "test-a" }));
  write("adm-101/01-b.md", lesson({ id: "test-b", module: "adm-101" }).replace(/```quiz[\s\S]*$/, ""));
  write("log-101/01-c.md", lesson({ id: "test-c", module: "log-101" }));
  write("fnd-101/02-bad.md", lesson({ id: "test-bad", body: "It cures everything." }));
  const first = await importLessons(tmp);
  assert.equal(first.added, 3);
  assert.equal(first.problems.length, 1, "the lesson with a health claim is refused");

  const admin = await learner("PA-TTTTTTTA", "retail-administrator", "admin.t");
  const driver = await learner("PA-TTTTTTTB", "logistics", "driver.t");

  // drafts are invisible
  assert.equal((await admin("GET", "/api/learn/lesson/test-a")).status, 404);
  assert.equal((await admin("GET", "/api/learn/track")).data.foundations.state, "coming");

  // the review link: refused without a valid token, works once
  const rev = client();
  assert.equal((await rev("GET", "/api/review/lessons")).status, 401);
  assert.equal((await rev("GET", "/review/enter?t=nonsense")).status, 403);
  const token = signReviewToken(SECRET, { u: "7", n: "The Owner", e: "owner@puriflow.test" });
  assert.equal((await rev("GET", `/review/enter?t=${encodeURIComponent(token)}`)).status, 303);
  assert.equal((await client()("GET", `/review/enter?t=${encodeURIComponent(token)}`)).status, 403, "a review link works once");
  // the page the link opened takes the session once (the Puriflow Ops rule): a refresh or a new tab finds it taken
  const took = (await rev("POST", "/api/review/claim")).data;
  assert.equal(took.reviewer.email, "owner@puriflow.test");
  assert.equal(took.idleMinutes, 30);
  assert.deepEqual((await rev("POST", "/api/review/claim")).data, { reviewer: null, carried: true });
  assert.deepEqual((await client()("POST", "/api/review/claim")).data, { reviewer: null, carried: false });
  const list = (await rev("GET", "/api/review/lessons")).data;
  assert.equal(list.lessons.length, 3);
  assert.ok(list.lessons.every((l: any) => l.state === "draft"));
  // a learner's session is not a reviewer's
  assert.equal((await admin("GET", "/api/review/lessons")).status, 401);

  const full = async (id: string) => (await rev("GET", `/api/review/lesson/${id}`)).data.lesson;
  const a = await full("test-a");
  assert.ok(a.quiz[0].options[0].why, "the owner sees the answer key");
  assert.equal((await rev("POST", "/api/review/lesson/test-a/decision", { version: a.version, hash: "0".repeat(64), decision: "approve" })).status, 409, "approving content that changed is refused");
  assert.equal((await rev("POST", "/api/review/lesson/test-a/decision", { version: a.version, hash: a.hash, decision: "changes" })).status, 400, "change requests need notes");
  for (const id of ["test-a", "test-b", "test-c"]) {
    const l = await full(id);
    const r = await rev("POST", `/api/review/lesson/${id}/decision`, { version: l.version, hash: l.hash, decision: "approve" });
    assert.equal(r.data.state, "published");
  }

  // the learner sees it, without answers
  const got = await admin("GET", "/api/learn/lesson/test-a");
  assert.equal(got.status, 200);
  assert.ok(!JSON.stringify(got.data.lesson.quiz).includes("It's right"));
  assert.equal(got.data.lesson.module.code, "FND 101");

  // tracks: a driver can't open an administration lesson, an administrator can't open a driver's
  assert.equal((await driver("GET", "/api/learn/lesson/test-b")).status, 404);
  assert.equal((await admin("GET", "/api/learn/lesson/test-c")).status, 404);
  assert.equal((await driver("GET", "/api/learn/lesson/test-a")).status, 200, "the core is for everyone");

  // order: milestone 1 opens once the Foundations are passed
  assert.equal((await admin("GET", "/api/learn/lesson/test-b")).status, 403);
  const fail = await admin("POST", "/api/learn/lesson/test-a/quiz", { version: 1, answers: [[1], [1, 2]], idem: "attempt-0001" });
  assert.equal(fail.data.passed, false);
  assert.equal(fail.data.results[0].answer, null);
  const pass = await admin("POST", "/api/learn/lesson/test-a/quiz", { version: 1, answers: [[0], [1, 2]], idem: "attempt-0002" });
  assert.equal(pass.data.passed, true);
  const again = await admin("POST", "/api/learn/lesson/test-a/quiz", { version: 1, answers: [[0], [1, 2]], idem: "attempt-0002" });
  assert.equal(again.data.passed, true, "a resent attempt is marked again but counted once");
  const track = (await admin("GET", "/api/learn/track")).data;
  assert.equal(track.foundations.state, "done");
  assert.equal(track.foundations.modules[0].lessons[0].score, 100);
  assert.equal((await admin("GET", "/api/learn/lesson/test-b")).status, 200);
  assert.equal((await admin("POST", "/api/learn/lesson/test-b/complete", { version: 1 })).status, 200);
  assert.equal((await admin("POST", "/api/learn/lesson/test-a/complete", { version: 1 })).status, 400, "a lesson with questions completes by passing them");

  // HR's summary
  const sum = await link("GET", "/link/lessons/summary");
  assert.deepEqual(sum.data, { waiting: 0, live: 3, changesRequested: 0, total: 3 });

  // a published lesson that changes becomes a new draft; the approved version stays live until approved again
  write("fnd-101/01-a.md", lesson({ id: "test-a", body: "A new paragraph." }));
  const second = await importLessons(tmp);
  assert.equal(second.added, 1);
  const a2 = await full("test-a");
  assert.equal(a2.version, 2);
  assert.equal((await admin("GET", "/api/learn/lesson/test-a")).data.lesson.version, 1);
  assert.equal((await rev("POST", "/api/review/lesson/test-a/decision", { version: 2, hash: a2.hash, decision: "changes", notes: "Say which branch." })).data.state, "draft");
  assert.equal((await link("GET", "/link/lessons/summary")).data.changesRequested, 1);
  // a draft that changes again is updated in place (no new version)
  write("fnd-101/01-a.md", lesson({ id: "test-a", body: "A newer paragraph." }));
  assert.equal((await importLessons(tmp)).updated, 1);
  assert.equal((await full("test-a")).version, 2);
});

test("the Puriflow Ops sign-in rule: cookies end with the browser, unused sessions are refused, 12 hours at most", { skip: !url && "ACADEMY_TEST_DATABASE_URL not set" }, async () => {
  const { q } = await import("../src/db.js");
  const { sha256 } = await import("../src/auth.js");
  const tokenOf = (cookie: string) => sha256(decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1)));
  const moved = async (table: string, hash: string) => {
    for (let i = 0; i < 20; i++) {
      const r = await q<{ age: number }>(`select extract(epoch from now() - last_seen_at)::float as age from ${table} where token_hash = $1`, [hash]);
      if (r.rows[0] && r.rows[0].age < 60) return true;
      await new Promise((ok) => setTimeout(ok, 50));
    }
    return false;
  };

  // a learner: the cookie carries no expiry, so it ends when the browser closes
  assert.equal((await link("PUT", "/link/learners/PA-TTTTTTTD", { displayName: "Rule Person", track: "retail-administrator", branch: null, startDate: null, status: "active", claimExpiresAt: new Date(Date.now() + 864e5).toISOString() })).status, 200);
  const res = await fetch(base + "/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ academyNumber: "PA-TTTTTTTD", username: "rule.person", pin: "Water2026x" }),
  });
  assert.equal(res.status, 200);
  const set = res.headers.get("set-cookie") ?? "";
  assert.match(set, /^pa_sid=/);
  assert.doesNotMatch(set, /expires=|max-age=/i, "a browser-session cookie");
  const cookie = set.split(";")[0]!;
  const hash = tokenOf(cookie);
  const p = client(cookie);
  const me = (await p("GET", "/api/me")).data;
  assert.equal(me.learner.username, "rule.person");
  assert.equal(me.idleMinutes, 30, "the page is told when to sign out");
  const life = await q<{ hours: number }>("select extract(epoch from expires_at - created_at)::float / 3600 as hours from sessions where token_hash = $1", [hash]);
  assert.ok(Math.abs(life.rows[0]!.hours - 12) < 0.01, "12 hours at most");

  // used within the time: still signed in, and using it moves the clock on
  await q("update sessions set last_seen_at = now() - interval '20 minutes' where token_hash = $1", [hash]);
  assert.ok((await p("GET", "/api/me")).data.learner);
  assert.ok(await moved("sessions", hash), "a request counts as use");
  // unused for longer than the idle time and its margin: refused, whatever the cookie says
  await q("update sessions set last_seen_at = now() - interval '36 minutes' where token_hash = $1", [hash]);
  assert.equal((await p("GET", "/api/me")).data.learner, null);
  assert.equal((await p("GET", "/api/learn/track")).status, 401);
  // and past the 12 hours, even in use
  const again = client();
  assert.equal((await again("POST", "/api/auth/login", { username: "rule.person", pin: "Water2026x" })).status, 200);
  await q("update sessions set expires_at = now() - interval '1 second' where token_hash = $1", [tokenOf(again.cookie)]);
  assert.equal((await again("GET", "/api/me")).data.learner, null);

  // the owner's review: the same cookie rule and the same clock
  const entered = await fetch(base + `/review/enter?t=${encodeURIComponent(signReviewToken(SECRET, { u: "7", n: "The Owner", e: "owner@puriflow.test" }))}`, { redirect: "manual" });
  assert.equal(entered.status, 303);
  const rset = entered.headers.get("set-cookie") ?? "";
  assert.match(rset, /^pa_rev=/);
  assert.doesNotMatch(rset, /expires=|max-age=/i);
  const rev = client(rset.split(";")[0]!);
  assert.equal((await rev("GET", "/api/review/lessons")).status, 200);
  await q("update reviewer_sessions set last_seen_at = now() - interval '36 minutes' where token_hash = $1", [tokenOf(rev.cookie)]);
  assert.equal((await rev("GET", "/api/review/lessons")).status, 401);
  assert.deepEqual((await rev("POST", "/api/review/claim")).data, { reviewer: null, carried: false });
});
