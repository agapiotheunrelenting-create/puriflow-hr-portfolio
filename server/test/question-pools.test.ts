// Question pools (the owner, 26 Oct 2026): "I want the interview questions to be different each time for candidates…
// they should cycle randomly." A pack's pool merged in; each candidate drawn the same number of each kind per part;
// knock-outs always; calculations only with calculations; the next candidates get the questions asked least.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { drawScorecard, isKnockout, mergePool, scorecardProblems, type InterviewQuestion, type InterviewTemplate, type QuestionPool } from "../../shared/interview.js";

const q = (code: string, extra: Partial<InterviewQuestion> = {}): InterviewQuestion => ({ code, title: code, ask: `Ask ${code}?`, lookFors: [{ text: "x" }], redFlags: [], ...extra });
const pack = (): InterviewTemplate & { version?: number } => ({
  role: "admin-assistant", title: "Pack", howToRun: [], scoringScale: [], probingGuide: [], consistencyChecks: [], knockoutRule: "", decisionRules: [], version: 2,
  parts: [
    { code: "A", title: "A", tests: "", minutes: 10, points: 50, questions: [q("A1", { star: true }), q("A2"), q("A3"), q("A4", { knockout: "Lies" })] },
    { code: "B", title: "B", tests: "", minutes: 10, points: 50, questions: [q("B1", { answerKey: { rows: [{ problem: "VAT", strongAnswer: "R150" }] } }), q("B2")] },
  ],
});
const pool: QuestionPool = {
  version: 1, level: "experienced", retire: ["A3", "A4"],
  parts: { A: [q("A5", { star: true }), q("A6"), q("A7"), q("A8")], B: [q("B3", { answerKey: { rows: [{ problem: "Total", strongAnswer: "R90" }] } }), q("B4"), q("B5")] },
  change: { B: { draw: { other: 2 }, minutes: 14, intro: "Two each now." } },
};

test("a pool joins its pack: same counts of each kind, retired questions gone (never a knock-out), a new version", () => {
  const m = mergePool(pack(), pool);
  const A = m.parts[0]!, B = m.parts[1]!;
  assert.deepEqual(A.questions.map((x) => x.code), ["A1", "A2", "A4", "A5", "A6", "A7", "A8"], "A3 retired; the knock-out A4 stays");
  assert.deepEqual(A.draw, { star: 1, other: 2, calc: 0 }, "as many of each kind as the pack asked (A3 counted before it was retired)");
  assert.deepEqual(B.draw, { star: 0, other: 2, calc: 1 }, "a part asking more, as the pool says");
  assert.equal(B.minutes, 14);
  assert.equal(B.intro, "Two each now.");
  assert.equal(m.totalMinutes, 24);
  assert.equal(m.version, 201);
  assert.equal((m as { level?: string }).level, "experienced");
  assert.throws(() => mergePool(pack(), { version: 1, parts: { Z: [q("Z1")] } }), /part Z/);
  assert.throws(() => mergePool(pack(), { version: 1, parts: { A: [q("A2")] } }), /A2 is used twice/);
});

test("each candidate: knock-outs always, the same number of each kind, calculations only from calculations", () => {
  const m = mergePool(pack(), pool);
  for (let k = 0; k < 30; k++) {
    const d = drawScorecard(m);
    const A = d.parts[0]!.questions, B = d.parts[1]!.questions;
    assert.equal(A.length, 4);
    assert.ok(A.some(isKnockout), "the knock-out is asked of everyone");
    assert.equal(A.filter((x) => x.star).length, 1);
    assert.equal(B.length, 3);
    assert.equal(B.filter((x) => x.answerKey).length, 1, "one calculation, with its own worked answer");
    assert.ok(!("draw" in d.parts[0]!), "a candidate's scorecard is just their questions");
    assert.deepEqual(scorecardProblems(d), []);
  }
});

test("the next candidates get the questions asked least lately, in random order among equals", () => {
  const m = mergePool(pack(), pool);
  const used = new Map<string, number>();
  const seen: string[][] = [];
  for (let k = 0; k < 3; k++) {
    const d = drawScorecard(m, used);
    const others = d.parts[0]!.questions.filter((x) => !x.star && !isKnockout(x)).map((x) => x.code);
    seen.push(others);
    for (const p of d.parts) for (const x of p.questions) used.set(`${p.code}:${x.code}`, (used.get(`${p.code}:${x.code}`) ?? 0) + 1);
  }
  // A has four other questions (A2, A6, A7, A8) and asks two: the second candidate gets the other two
  assert.equal(new Set([...seen[0]!, ...seen[1]!]).size, 4, `${seen[0]} then ${seen[1]}`);
  // the order among the least-asked is random: two candidates in a row don't always start the same way
  const firsts = new Set(Array.from({ length: 20 }, () => drawScorecard(m).parts[0]!.questions.filter((x) => !x.star && !isKnockout(x))[0]!.code));
  assert.ok(firsts.size > 1);
});

test("knock-outs rotate too (the owner, 5 Nov 2026): one of each group, the least asked first, and only knock-outs stand in for knock-outs", () => {
  const ko = (code: string, of: string) => q(code, { knockout: "Lies", variantOf: of });
  const vpool: QuestionPool = { ...pool, parts: { ...pool.parts, A: [...pool.parts.A!, ko("A9", "A4"), ko("A10", "A4")] } };
  const m = mergePool(pack(), vpool);
  assert.match(m.knockoutRule, /A4, A9 and A10/, "the rule names every knock-out a candidate might be asked");
  const used = new Map<string, number>();
  const asked: string[] = [];
  for (let k = 0; k < 6; k++) {
    const d = drawScorecard(m, used);
    const kos = d.parts[0]!.questions.filter(isKnockout);
    assert.equal(kos.length, 1, "one knock-out from the group, so the part keeps its length");
    assert.equal(d.parts[0]!.questions.length, 4);
    asked.push(kos[0]!.code);
    for (const p of d.parts) for (const x of p.questions) used.set(`${p.code}:${x.code}`, (used.get(`${p.code}:${x.code}`) ?? 0) + 1);
  }
  assert.deepEqual(new Set(asked.slice(0, 3)), new Set(["A4", "A9", "A10"]), `three candidates in a row, three different knock-outs: ${asked}`);
  assert.throws(() => mergePool(pack(), { ...pool, parts: { A: [q("A9", { variantOf: "A4" })] } }), /A9 is a variant of A4/, "a variant must be a knock-out");
  assert.throws(() => mergePool(pack(), { ...pool, parts: { A: [ko("A9", "A2")] } }), /A9 is a variant of A2/, "of a knock-out");
  assert.throws(() => mergePool(pack(), { ...pool, parts: { B: [ko("B9", "A4")] } }), /B9 is a variant of A4/, "in its own part");
});

test("a pack without a pool is asked in full, as before", () => {
  const d = drawScorecard(pack());
  assert.deepEqual(d.parts.map((p) => p.questions.length), [4, 2]);
});

test("every pool in the repository joins its pack and makes complete scorecards", () => {
  const dir = path.resolve(import.meta.dirname, "../../content/interviews");
  const files = fs.readdirSync(path.join(dir, "pools")).filter((f) => f.endsWith(".json"));
  assert.ok(files.includes("admin-assistant.json") && files.includes("admin-assistant-second.json"));
  for (const f of files) {
    const m = mergePool(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), JSON.parse(fs.readFileSync(path.join(dir, "pools", f), "utf8")));
    assert.deepEqual(scorecardProblems(m), [], f);
    for (const p of m.parts)
      for (const x of p.questions) {
        assert.ok(x.ask.trim() && x.title.trim(), `${f} ${x.code}`);
        assert.ok(x.lookFors.length >= 3 || x.answerKey, `${f} ${x.code}: at least three look-fors`);
        assert.ok(!/\bcures?\b|\bdetox/i.test(JSON.stringify(x.lookFors)), `${f} ${x.code}: no health claims in what's looked for`);
      }
    const d = drawScorecard(m);
    assert.deepEqual(scorecardProblems(d), [], `${f}: a drawn scorecard`);
    for (const p of m.parts)
      if (p.draw) {
        // every knock-out is asked, or one of its variants; and the questions marked always
        const fixed = new Set(p.questions.filter(isKnockout).map((x) => x.variantOf ?? x.code)).size + p.questions.filter((x) => x.always).length;
        assert.equal(d.parts.find((x) => x.code === p.code)!.questions.length, p.draw.star + p.draw.other + p.draw.calc + fixed, `${f} part ${p.code}`);
        // enough to rotate: each kind drawn has more questions than one interview asks
        const kind = (star: boolean) => p.questions.filter((x) => !isKnockout(x) && !x.always && !x.answerKey?.rows?.length && !!x.star === star).length;
        if (p.draw.star) assert.ok(kind(true) > p.draw.star, `${f} part ${p.code}: ★ questions rotate`);
        if (p.draw.other) assert.ok(kind(false) > p.draw.other, `${f} part ${p.code}: other questions rotate`);
      }
  }
});

test("every role rotates fully, first and second interview: two candidates in a row are asked different questions, knock-outs and linked cases included (the owner, 5 Nov 2026)", () => {
  const dir = path.resolve(import.meta.dirname, "../../content/interviews");
  const files = fs.readdirSync(path.join(dir, "pools")).filter((f) => f.endsWith(".json"));
  assert.equal(files.length, 30, "fifteen roles, first and second interviews");
  for (const f of files) {
    const m = mergePool(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), JSON.parse(fs.readFileSync(path.join(dir, "pools", f), "utf8")));
    for (const p of m.parts) {
      const d = p.draw!;
      const free = p.questions.filter((x) => !isKnockout(x) && !x.always);
      const n = (pred: (x: (typeof free)[number]) => boolean) => free.filter(pred).length;
      assert.ok(n((x) => !!x.answerKey?.rows?.length) >= 2 * d.calc, `${f} part ${p.code}: linked cases`);
      assert.ok(n((x) => !x.answerKey?.rows?.length && !!x.star) >= 2 * d.star, `${f} part ${p.code}: ★ questions, twice what one interview asks`);
      assert.ok(n((x) => !x.answerKey?.rows?.length && !x.star) >= 2 * d.other, `${f} part ${p.code}: other questions, twice what one interview asks`);
      for (const k of p.questions.filter((x) => isKnockout(x) && !x.variantOf))
        assert.ok(p.questions.filter((x) => x.variantOf === k.code).length >= 2, `${f} ${k.code}: a knock-out with two variants`);
    }
    const D = m.parts.find((p) => p.code === "D");
    if (D) assert.ok(D.questions.length >= 3, `${f}: three linked cases`);
    assert.ok(!m.parts.some((p) => p.questions.some((x) => x.title === "Reference anchor")), `${f}: no generic reference question`);
    for (let run = 0; run < 5; run++) {
      const used = new Map<string, number>();
      const asked: Set<string>[] = [];
      for (let k = 0; k < 2; k++) {
        const d = drawScorecard(m, used);
        asked.push(new Set(d.parts.flatMap((p) => p.questions.filter((x) => !x.always).map((x) => `${p.code}:${x.code}`))));
        for (const p of d.parts) for (const x of p.questions) used.set(`${p.code}:${x.code}`, (used.get(`${p.code}:${x.code}`) ?? 0) + 1);
      }
      const both = [...asked[0]!].filter((c) => asked[1]!.has(c));
      assert.deepEqual(both, [], `${f}: the second candidate is asked none of the first one's questions`);
    }
  }
});

test("the owner's changes to the admin first interview: track record reworked, 8 on water with the store question always, 5 thinking it through", () => {
  const dir = path.resolve(import.meta.dirname, "../../content/interviews");
  const m = mergePool(JSON.parse(fs.readFileSync(path.join(dir, "admin-assistant.json"), "utf8")), JSON.parse(fs.readFileSync(path.join(dir, "pools/admin-assistant.json"), "utf8")));
  const part = (c: string) => m.parts.find((p) => p.code === c)!;
  const titles = part("A").questions.map((x) => x.title);
  assert.ok(!titles.includes("The dull part of the job") && !titles.includes("Pushing back on someone senior"), "the two the owner didn't like are gone");
  assert.ok(!titles.includes("Why retail, why water") && !titles.includes("Reference anchor"), "and the generic ones (27 Oct 2026)");
  assert.ok(titles.includes("Your biggest impact here"), "how they'd make the biggest impact");
  const d = drawScorecard(m);
  const count = (c: string) => d.parts.find((p) => p.code === c)!.questions.length;
  assert.equal(count("W"), 8, "the owner, 27 Oct 2026: eight on water and products");
  for (let k = 0; k < 10; k++) assert.ok(drawScorecard(m).parts.find((p) => p.code === "W")!.questions.some((x) => x.code === "W3"), "the false-detail store question every time");
  assert.equal(count("B"), 5);
  assert.equal(count("A"), 6);
  assert.equal(count("C"), 16);
  assert.ok(!JSON.stringify(m.consistencyChecks).includes("A4 —"), "no check on a question that's no longer asked");
  assert.match(m.shortOnTime ?? "", /four and eight/, "the short-on-time note counts the ★ questions actually asked");
});

test("a question asked every time comes out of its part's count; one the pack doesn't have is refused", () => {
  const m = mergePool(pack(), { ...pool, always: ["A2"] });
  const A = m.parts[0]!;
  assert.deepEqual(A.draw, { star: 1, other: 1, calc: 0 }, "A2 is no longer one of the others drawn");
  for (let k = 0; k < 20; k++) {
    const qs = drawScorecard(m).parts[0]!.questions;
    assert.ok(qs.some((x) => x.code === "A2"));
    assert.equal(qs.length, 4, "the part keeps its length");
  }
  assert.throws(() => mergePool(pack(), { ...pool, always: ["A9"] }), /A9 in every interview/);
  assert.throws(() => mergePool(pack(), { ...pool, always: ["A3"] }), /A3 in every interview/, "nor one it retires");
});

test("every admin role, first and second interview, rotates at Experienced, without the generic questions (27 Oct 2026)", () => {
  const dir = path.resolve(import.meta.dirname, "../../content/interviews");
  const generic = ["Why retail, why water", "Why sales admin, why water", "Why this role, and the risks in it", "Reference anchor", "Saying no within your authority", "The dull part of the job", "Pushing back on someone senior"];
  for (const role of ["admin-assistant", "admin-receptionist", "retail-sales-administrator", "senior-administrator"])
    for (const f of [`${role}.json`, `${role}-second.json`]) {
      assert.ok(fs.existsSync(path.join(dir, "pools", f)), `${f} has a pool`);
      const m = mergePool(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), JSON.parse(fs.readFileSync(path.join(dir, "pools", f), "utf8")));
      assert.equal((m as { level?: string }).level, "experienced", f);
      const titles = m.parts.flatMap((p) => p.questions.map((x) => x.title));
      for (const g of generic) assert.ok(!titles.includes(g), `${f}: "${g}" is gone`);
      // two candidates in a row rarely get the same questions
      const used = new Map<string, number>();
      const sets = [0, 1].map(() => {
        const d = drawScorecard(m, used);
        for (const p of d.parts) for (const x of p.questions) used.set(`${p.code}:${x.code}`, (used.get(`${p.code}:${x.code}`) ?? 0) + 1);
        return d.parts.flatMap((p) => p.questions.filter((x) => !isKnockout(x) && !x.always && p.questions.length > 1).map((x) => x.code));
      });
      const same = sets[1]!.filter((c) => sets[0]!.includes(c)).length;
      assert.ok(same < sets[1]!.length / 2, `${f}: ${same} of ${sets[1]!.length} repeated`);
    }
  // the rent-to-own scenario that said 24 months (it's nine) is no longer asked
  const rsa = mergePool(JSON.parse(fs.readFileSync(path.join(dir, "retail-sales-administrator.json"), "utf8")), JSON.parse(fs.readFileSync(path.join(dir, "pools/retail-sales-administrator.json"), "utf8")));
  assert.ok(!JSON.stringify(rsa.parts).includes("24 months"));
});

test("second interviews: Part A is the job's real processes, talked through step by step, with pressure at the end (the owner, 3 Nov 2026)", () => {
  const dir = path.resolve(import.meta.dirname, "../../content/interviews");
  for (const role of ["admin-assistant", "admin-receptionist", "retail-sales-administrator", "senior-administrator"]) {
    const f = `${role}-second.json`;
    const m = mergePool(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), JSON.parse(fs.readFileSync(path.join(dir, "pools", f), "utf8")));
    const A = m.parts.find((p) => p.code === "A")!;
    assert.equal(A.title, "Show me how you do it", f);
    assert.ok(!A.questions.some((x) => x.code === "A2"), `${f}: the generic "decision you'd take back" is retired`);
    for (const x of A.questions.filter((x) => !["A1", "A3"].includes(x.code))) {
      assert.match(x.ask, /Talk me through/, `${f} ${x.code}: a walk-through`);
      assert.ok((x.probes ?? []).length >= 3, `${f} ${x.code}: probes down to the pressure`);
      assert.ok(x.lookFors.length >= 5, `${f} ${x.code}: the steps and checks a competent person names`);
      assert.ok(x.redFlags.length >= 3, `${f} ${x.code}`);
    }
    // the claim from the first interview, plus two processes that change from candidate to candidate
    for (let k = 0; k < 10; k++) {
      const qs = drawScorecard(m).parts.find((p) => p.code === "A")!.questions;
      assert.equal(qs.length, 3, f);
      assert.ok(qs.some((x) => x.code === "A1"), `${f}: A1 every time`);
    }
    const C = m.parts.find((p) => p.code === "C")!;
    assert.ok(C.questions.some((x) => x.code === "C12") && C.questions.some((x) => x.code === "C13"), `${f}: two integrity dilemmas added`);
  }
  // the owner's example: receive against the PO first, then the till
  for (const role of ["admin-assistant", "retail-sales-administrator"]) {
    const pool = JSON.parse(fs.readFileSync(path.join(dir, "pools", `${role}-second.json`), "utf8"));
    const van = pool.parts.A.find((x: { title: string }) => x.title === "From the supplier's van to the till");
    assert.ok(van?.star, role);
    assert.ok(van.lookFors.some((l: { text: string }) => /against the PO in Puriflow Inventory first/.test(l.text)), role);
  }
});
