// Fair marking of calculations and spreadsheets (the owner, 21 Oct 2026): a candidate who typed their working
// ("219*24=5256") had every right answer marked wrong, and spreadsheet answers in capitals ("PRESENT") scored nothing
// though Excel ignores capitals. Results marked before are marked again once, with a note of the old score. Also the
// questions HR chooses to ask at the interview, and the sheet to print. Run: npm test. The database part runs only
// when MARKING_TEST_DATABASE_URL points at a scratch database whose name ends in _test (it is wiped).
// Then the balance (the owner, 21 Oct 2026): 8 calculations a test, more quick checks and written scenarios, and the
// AI report weighs judgement most.
import fs from "node:fs";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";
import { HANDS_ON_BLUEPRINT, STANDARD_BLUEPRINT, type Blueprint, type Paper, type QuestionBody } from "../../shared/assess.js";
import { calculate, evaluate, readAnswer } from "../../shared/sheet.js";
import { instantiate } from "../src/assess/paper.js";
import { evaluateAttempt, evaluationPrompt, type EvalInput } from "../src/ai/assessment.js";
import { autoMark, MARKING_VERSION } from "../src/assess/marking.js";
import { config } from "../src/config.js";
import { errorHandler } from "../src/http.js";
import { sessionMiddleware, requireUser, type Role } from "../src/auth.js";
import { jarOf } from "./cookies.js";

test("a calculation box takes the answer, the sum, or the sum with its result", () => {
  const v = (s: string) => readAnswer(s).value;
  // the candidate's own answers, from the test the owner looked at
  assert.equal(v("219*24=5256"), 5256);
  assert.equal(v("5256-4850=406"), 406);
  assert.equal(v("406/4850*100=8.4"), 8.4);
  assert.equal(v("7+30+21=58"), 58);
  assert.equal(v("354-391= -37"), -37);
  assert.equal(v("60090/1.15=52252.17"), 52252.17);
  assert.equal(v("52252.17*5%=2612.61"), 2612.61);
  assert.equal(v("17*R55=935"), 935, "the result they arrived at counts, right or wrong");
  // a sum on its own is worked out, like a spreadsheet cell
  assert.equal(v("219*24"), 5256);
  assert.equal(v("=34*2*5"), 340);
  assert.equal(v("34 x 2 x 5"), 340);
  assert.equal(v("60 ÷ 4"), 15);
  assert.ok(Math.abs(v("52252.17*5%")! - 2612.6085) < 1e-6);
  assert.equal(v("1,250.50+10"), 1260.5);
  // plain numbers as before, and a unit after the number is fine
  assert.equal(v("R 1 250,50"), 1250.5);
  assert.equal(v("8.4%"), 8.4);
  assert.equal(v("58 days"), 58);
  assert.equal(v("18 bottles"), 18);
  assert.equal(readAnswer("5256").working, false);
  assert.equal(readAnswer("219*24").working, true);
  // never code: only numbers and + - * / ^ ( ) %
  assert.equal(v("hello"), null);
  assert.equal(v("2+"), null);
  assert.equal(calculate("SUM(1,2)"), null);
  assert.equal(calculate("A1*2"), null);
});

test("spreadsheet answers ignore capitals and curly quotes, as Excel does", () => {
  const sheet = { headers: ["Name", "Day", "Hours", "Status"], rows: [["Thabo", 1, 8, "Present"], ["Lerato", 1, 0, "Absent"], ["Thabo", 2, 9, "Present"]] };
  const val = (f: string) => {
    const r = evaluate(f, sheet);
    return r.ok ? r.value : r.error;
  };
  assert.equal(val('=AVERAGEIF(D2:D4,"PRESENT",C2:C4)'), 8.5);
  assert.equal(val("=AVERAGEIF(D2:D4,“PRESENT”,C2:C4)"), 8.5, "curly quotes from a phone or Mac keyboard");
  assert.equal(val('=SUMIF(A2:A4,"THABO",C2:C4)'), 17);
  assert.equal(val('=COUNTIF(D2:D4,"absent")'), 1);
  assert.equal(val('=COUNTIFS(D2:D4,"PRESENT",A2:A4,"thabo")'), 2);
  assert.equal(val('=IF(A2="THABO","yes","no")'), "yes");
  assert.equal(val('=IF(A3<>"LERATO","yes","no")'), "no");
  assert.equal(val('=VLOOKUP("lerato",A2:C4,3,FALSE)'), 0);
  assert.equal(val('=VLOOKUP("THABO",A2:C4,3,FALSE)'), 8);
  assert.equal(val('=EXACT(A2,"THABO")'), false, "EXACT still tells capitals apart");
  // what still counts as wrong
  assert.equal(val('=COUNTIF(D2:D4,"ANSENT")'), 0, "a misspelling is still a different word");
  assert.notEqual(val("=AVERAGEIF(D2:D4,PRESENT,C2:C4)"), 8.5, "text without quotes isn't text");
  assert.equal(val('=SUMIFS(C2:C4,A2:A4,"Thabo",D2:D4,">=P")'), 17);
});

const calcBody: QuestionBody = {
  key: "calc-rto",
  roles: ["test-role"],
  section: "calc",
  type: "numeric",
  topic: "Puriflow business",
  difficulty: 2,
  competency: "Numerical reasoning",
  prompt: "A dispenser costs R{{cash}} cash, or R{{monthly}} a month for {{months}} months.",
  params: { cash: { choices: [4850, 5200] }, monthly: { min: 199, max: 259, step: 10 }, months: { choices: [24, 36] } },
  parts: [
    { label: "a) Total paid on rent-to-own", expr: "monthly*months", unit: "R" },
    { label: "b) More than cash", expr: "monthly*months-cash", unit: "R" },
  ],
} as unknown as QuestionBody;

test("working typed in a calculation box is marked on the result it gives", () => {
  const item = instantiate(1, calcBody, 4);
  const p = item.params as Record<string, number>;
  const total = p.monthly! * p.months!;
  const mark = autoMark(item, { values: [`${p.monthly}*${p.months}=${total}`, `${total}-${p.cash}`] })!;
  assert.equal(mark.marks, item.marks, JSON.stringify(mark));
  assert.equal(autoMark(item, { values: [String(total), "1"] })!.parts![1]!.ok, false);
  assert.match(autoMark(item, { values: ["2+", ""] })!.parts![0]!.note ?? "", /can't be worked out/);
  assert.equal(MARKING_VERSION, 2);
});

test("a test has 8 calculations, and the written scenarios count most", () => {
  for (const bp of [STANDARD_BLUEPRINT, HANDS_ON_BLUEPRINT]) {
    const by = Object.fromEntries(bp.sections.map((s) => [s.section, s]));
    assert.equal(by.calc!.count, 8);
    assert.equal(bp.sections.reduce((n, s) => n + s.count, 0), 40);
    assert.equal(bp.sections.reduce((n, s) => n + s.weight, 0), 100);
    assert.equal(bp.sections.reduce((n, s) => n + s.suggestedMin, 0), bp.durationMin, "the section times add up to the time allowed");
    assert.ok(by.scenario!.weight > by.quick!.weight && by.quick!.weight > by.calc!.weight);
  }
  assert.ok(STANDARD_BLUEPRINT.sections.find((s) => s.section === "scenario")!.count >= 12);
});

test("the AI report knows what each section counts for, and weighs judgement most", async () => {
  const input: EvalInput = {
    role: "Admin Assistant",
    mode: "remote",
    overall: 70,
    sections: [
      { title: "Calculations & spreadsheet", pct: 25, weight: 15 },
      { title: "Written scenarios", pct: 80, weight: 65 },
    ],
    competencies: [],
    knockouts: [],
    scoreRecommendation: "Recommended",
    integrity: { major: 0, minor: 0, pastedChars: 0, offlineSeconds: 0 },
    items: [],
  };
  const prompt = evaluationPrompt(input);
  assert.match(prompt, /Calculations & spreadsheet 25% \(counts 15% of the score\)/);
  assert.match(prompt, /Written scenarios 80% \(counts 65% of the score\)/);
  let system = "";
  const fake = (async (_kind: string, _schema: unknown, sys: string) => {
    system = sys;
    return { recommendation: "review", summary: "", strengths: [], weaknesses: [], concerns: [], interviewAreas: [], followUpQuestions: [], competencyNotes: [] };
  }) as unknown as Parameters<typeof evaluateAttempt>[2];
  await evaluateAttempt(input, {}, fake);
  assert.match(system, /written scenarios show judgement and count most/);
  assert.match(system, /calculation slips must not outweigh sound judgement/);
});

// ---------------------------------------------------------------- against the database

const DB_URL = process.env.MARKING_TEST_DATABASE_URL ?? "";
const dbReady = /_test(\?|$)/.test(DB_URL);

describe("with a database", { skip: dbReady ? false : "set MARKING_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let base = "";
  let server: import("node:http").Server;
  let db: typeof import("../src/db.js");
  let jar = "";
  let interviewerJar = "";
  let roleId = 0;
  const PASSWORD = "Pass12345word";
  const call = async (method: string, path: string, body?: unknown, who = jar) => {
    const r = await fetch(base + path, { method, headers: { cookie: who, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json: Record<string, any> | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: r.status, json };
  };

  before(async () => {
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    await db.connect();
    const { hashPassword } = await import("../src/auth.js");
    const { authRouter } = await import("../src/routes/auth.js");
    const { attemptsRouter } = await import("../src/routes/attempts.js");
    const app = express();
    app.use(express.json());
    app.use(sessionMiddleware);
    app.use("/api/auth", authRouter);
    app.use("/api", requireUser, attemptsRouter);
    app.use(errorHandler);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const hash = await hashPassword(PASSWORD);
    for (const role of ["hr_manager", "interviewer"] as Role[]) {
      await db.q("insert into users (email, name, role, password_hash) values ($1,$2,$3,$4)", [`${role}@puriflow.test`, `Test ${role}`, role, hash]);
      const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${role}@puriflow.test`, password: PASSWORD }) });
      const c = jarOf(r);
      if (role === "hr_manager") jar = c;
      else interviewerJar = c;
    }
    roleId = (await db.one<{ id: number }>("insert into job_roles (slug, title, blueprint) values ('test-role','Admin Assistant',$1) returning id", [JSON.stringify(STANDARD_BLUEPRINT)]))!.id;
  });
  after(async () => {
    server?.close();
    await db?.close?.();
  });

  async function oldResult(result: string | null = '{"overall": 0, "sections": []}') {
    const item = instantiate(1, calcBody, 4);
    const p = item.params as Record<string, number>;
    const paper: Paper = {
      items: [item],
      sections: STANDARD_BLUEPRINT.sections.filter((s) => s.section === "calc").map((s) => ({ ...s, count: 1 })),
      drawnAt: new Date().toISOString(),
    };
    const cand = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, role_id, stage) values ('Lerato','Dube',$1,'assessment_completed') returning id", [roleId]))!.id;
    const id = (await db.one<{ id: number }>(
      `insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint, paper, submitted_at, review_status, result)
       values ($1,$2,$3,'remote','submitted',7,60,$4,$5,now(),'confirmed',$6) returning id`,
      [cand, roleId, `OLD${Math.random().toString(36).slice(2, 7)}`.toUpperCase(), JSON.stringify(STANDARD_BLUEPRINT), JSON.stringify(paper), result],
    ))!.id;
    const total = p.monthly! * p.months!;
    await db.q("insert into answers (attempt_id, qidx, response) values ($1, 0, $2)", [id, JSON.stringify({ values: [`${p.monthly}*${p.months}=${total}`, `${total}-${p.cash}=${total - p.cash!}`] })]);
    return id;
  }

  test("results marked before are marked again once, with the old score noted; the confirmed outcome stays", async () => {
    const id = await oldResult();
    await db.q("update attempts set outcome = 'unsuccessful' where id = $1", [id]);
    const { remarkOldResults } = await import("../src/upgrade.js");
    const r = await remarkOldResults();
    assert.equal(r.changed, 1);
    const a = (await db.one<Record<string, any>>("select * from attempts where id = $1", [id]))!;
    assert.equal(a.result.markingVersion, MARKING_VERSION);
    assert.equal(a.result.overall, 100);
    assert.deepEqual([a.remarked.before, a.remarked.after], [0, 100]);
    assert.equal(a.outcome, "unsuccessful", "HR's decision stays as it was");
    assert.equal(a.review_status, "confirmed");
    assert.deepEqual(await remarkOldResults(), { remarked: 0, changed: 0 }, "once only");
    const d = await call("GET", `/api/attempts/${id}`);
    assert.deepEqual([d.json!.review.remarked.before, d.json!.review.remarked.after], [0, 100]);
  });

  test("roles still on the old setup move to 8 calculations; a role HR changed keeps its own", async () => {
    const sec = (section: "quick" | "calc" | "scenario", title: string, count: number, weight: number, suggestedMin: number) => ({ section, title, count, weight, suggestedMin });
    const old: Blueprint = {
      ...STANDARD_BLUEPRINT,
      durationMin: 60,
      sections: [sec("quick", "Quick checks", 15, 15, 10), sec("calc", "Calculations & spreadsheet", 15, 25, 15), sec("scenario", "Written scenarios", 10, 60, 35)],
    };
    const oldHands: Blueprint = { ...old, sections: [sec("quick", "Quick checks", 25, 30, 18), sec("calc", "Calculations & spreadsheet", 10, 30, 15), sec("scenario", "Written scenarios", 5, 40, 22)] };
    const custom: Blueprint = { ...old, sections: old.sections.map((s) => (s.section === "calc" ? { ...s, count: 12 } : s)) };
    const renamed: Blueprint = { ...old, pass: { ...old.pass, overall: 70 }, sections: old.sections.map((s) => (s.section === "quick" ? { ...s, title: "Quick ones" } : s)) };
    const ids: Record<string, number> = {};
    for (const [slug, bp] of Object.entries({ std: old, hands: oldHands, custom, renamed })) {
      ids[slug] = (await db.one<{ id: number }>("insert into job_roles (slug, title, blueprint) values ($1, $1, $2) returning id", [`bal-${slug}`, JSON.stringify(bp)]))!.id;
    }
    await db.q(fs.readFileSync(new URL("../migrations/035_test_balance.sql", import.meta.url), "utf8"));
    const get = async (k: string) => (await db.one<{ blueprint: Blueprint }>("select blueprint from job_roles where id = $1", [ids[k]]))!.blueprint;
    const shape = (bp: Blueprint) => bp.sections.map((s) => [s.section, s.count, s.weight, s.suggestedMin]);
    const want = (bp: Blueprint) => bp.sections.map((s) => [s.section, s.count, s.weight, s.suggestedMin]);
    const std = await get("std");
    assert.deepEqual(shape(std), want(STANDARD_BLUEPRINT));
    assert.equal(std.durationMin, STANDARD_BLUEPRINT.durationMin);
    const hands = await get("hands");
    assert.deepEqual(shape(hands), want(HANDS_ON_BLUEPRINT));
    assert.equal(hands.durationMin, HANDS_ON_BLUEPRINT.durationMin);
    assert.deepEqual(await get("custom"), custom, "HR's own setup is left alone");
    const r = await get("renamed");
    assert.deepEqual(shape(r), want(STANDARD_BLUEPRINT));
    assert.equal(r.sections[0]!.title, "Quick ones", "a title HR changed is kept");
    assert.equal(r.pass.overall, 70, "pass marks stay");
  });

  test("HR chooses the questions to ask at the interview, and prints them with new numbers", async () => {
    const id = await oldResult(null);
    const d = await call("GET", `/api/attempts/${id}`);
    assert.deepEqual(d.json!.review.interviewCheck, [0], "the right answer is picked to begin with");
    const off = await call("PUT", `/api/attempts/${id}/interview-check`, { idx: 0, on: false });
    assert.deepEqual(off.json!.interviewCheck, []);
    assert.deepEqual((await call("GET", `/api/attempts/${id}`)).json!.review.interviewCheck, [], "HR's own list is kept");
    assert.deepEqual((await call("PUT", `/api/attempts/${id}/interview-check`, { idx: 0, on: true })).json!.interviewCheck, [0]);
    assert.equal((await call("PUT", `/api/attempts/${id}/interview-check`, { idx: 9, on: true })).status, 400);
    // the interviewer can print it, not change it
    assert.equal((await call("PUT", `/api/attempts/${id}/interview-check`, { idx: 0, on: false }, interviewerJar)).status, 403);
    const sheet = await call("GET", `/api/attempts/${id}/interview-sheet`, undefined, interviewerJar);
    assert.equal(sheet.status, 200, JSON.stringify(sheet.json));
    const it = sheet.json!.items[0];
    assert.equal(it.type, "numeric");
    assert.ok(it.expected.length === 2 && it.answer.values.length === 2);
    assert.ok(it.fresh, "the calculation again with new numbers");
    assert.notEqual(it.fresh.prompt, it.prompt);
    assert.equal(it.fresh.expected.length, 2);
  });
});
