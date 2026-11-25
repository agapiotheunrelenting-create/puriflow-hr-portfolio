// Fixes to the hiring flow, the candidate test, template scoring, contract dates and the upgrade
// from the first version. Run: npm test
// The pure rules always run. The checks against Postgres run when TEST_DATABASE_URL points at a
// throwaway database (they make their own rows, and the upgrade check its own schema).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { STANDARD_BLUEPRINT, type AutoMark, type ManualMark, type Paper, type QuestionBody, type Response } from "../../shared/assess.js";
import { canHire, canonicalStage, stageIndex, stageInfo, stageLabel } from "../../shared/stages.js";
import { nextAction } from "../../shared/next-action.js";
import { instantiate, templateSections } from "../src/assess/paper.js";
import { autoMark, computeResult, shareOut } from "../src/assess/marking.js";
import { applyCompetencies, submitReason } from "../src/assess/attempts.js";
import { startsLater, todaySA } from "../src/team/contracts.js";

// ---------------------------------------------------------------- hiring

describe("hiring only through an accepted offer", () => {
  const h = (to_stage: string, automatic = false) => ({ to_stage, automatic });
  test("an accepted offer can be hired", () => {
    assert.equal(canHire("offer_accepted", [h("new", true), h("offer_accepted")]), true);
  });
  test("anyone earlier, or closed off, can't", () => {
    for (const s of ["new", "shortlisted", "interview_completed", "offer_sent", "withdrawn", "rejected", "talent_pool"]) assert.equal(canHire(s, [h(s)]), false, s);
  });
  test("someone put at Hired by hand without an accepted offer can't get an employee file", () => {
    assert.equal(canHire("hired", [h("withdrawn"), h("hired")]), false);
  });
  test("Hired after an accepted offer, or carried over as hired from the first version, can", () => {
    assert.equal(canHire("hired", [h("offer_accepted"), h("hired")]), true);
    assert.equal(canHire("hired", [h("hired", true)]), true);
  });
});

// ---------------------------------------------------------------- stage ids from the first version

describe("stage ids written by the first version", () => {
  test("read as their new stages", () => {
    assert.equal(canonicalStage("applied"), "new");
    assert.equal(canonicalStage("test_sent"), "assessment_sent");
    assert.equal(canonicalStage("tested"), "assessment_completed");
    assert.equal(canonicalStage("interview"), "interview_scheduled");
    assert.equal(canonicalStage("offer"), "offer_pending");
    assert.equal(canonicalStage("offer_sent"), "offer_sent");
    assert.equal(canonicalStage("constructor"), "constructor");
    assert.equal(stageLabel("test_sent"), "Assessment sent");
    assert.equal(stageInfo("offer")?.phase, "offer");
    assert.equal(stageInfo("applied")?.phase, "applied");
    assert.equal(stageIndex("tested"), stageIndex("assessment_completed"));
    assert.equal(stageInfo("nonsense"), undefined);
  });
  test("get the right next step", () => {
    const now = new Date("2026-10-08T10:00:00Z");
    assert.equal(nextAction({ stage: "tested", stageChangedAt: now.toISOString(), now }).text, "Review and confirm the results");
  });
});

// ---------------------------------------------------------------- the candidate's test

describe("why a test was handed in", () => {
  const deadline = new Date("2026-10-08T13:02:09.272Z");
  const at = (ms: number) => new Date(deadline.getTime() + ms);
  test("at or after the deadline it is a time-out, whatever the page says", () => {
    assert.equal(submitReason(at(48), deadline), "time"); // the evidence: 48 ms after the deadline
    assert.equal(submitReason(at(48), deadline, "candidate"), "time");
    assert.equal(submitReason(at(-3000), deadline), "time");
  });
  test("the page's own time-out is believed a little before the server's deadline", () => {
    assert.equal(submitReason(at(-20_000), deadline, "time"), "time");
    assert.equal(submitReason(at(-20_000), deadline), "candidate");
  });
  test("handing in early is the candidate's choice, even if the page says otherwise", () => {
    assert.equal(submitReason(at(-10 * 60_000), deadline, "time"), "candidate");
    assert.equal(submitReason(at(-10 * 60_000), deadline, "candidate"), "candidate");
    assert.equal(submitReason(new Date(), null, "time"), "candidate");
  });
});

// ---------------------------------------------------------------- template papers

const mcq = (key: string): QuestionBody => ({
  key,
  roles: ["admin-assistant"],
  section: "quick",
  type: "mcq",
  topic: "Customer",
  difficulty: 1,
  competency: "Customer service",
  prompt: "Pick one",
  options: [{ text: "Right", correct: true }, { text: "Wrong" }],
});
const short: QuestionBody = {
  key: "t-short",
  roles: ["admin-assistant"],
  section: "scenario",
  type: "short",
  topic: "Customer",
  difficulty: 2,
  competency: "Communication",
  prompt: "A customer is upset. What do you say?",
  modelAnswer: "Listen and apologise",
};

/** A role paper weighted 15/25/60, so the sums below stay the same whatever the default balance is. */
const ROLE_15_25_60 = {
  ...STANDARD_BLUEPRINT,
  sections: STANDARD_BLUEPRINT.sections.map((s) => ({ ...s, weight: { quick: 15, calc: 25, scenario: 60 }[s.section] })),
};

/** "Admin quick 5-min": four quick checks and one short written answer. */
function quickTemplatePaper(durationMin = 5): Paper {
  const items = [mcq("t-1"), mcq("t-2"), mcq("t-3"), mcq("t-4"), short].map((b, i) => instantiate(i + 1, b, 100 + i));
  return { items, sections: templateSections(items, STANDARD_BLUEPRINT.sections, durationMin), drawnAt: "2026-10-08T10:00:00Z" };
}

describe("template papers use their own sections", () => {
  test("whole numbers shared out in proportion, adding up to the total", () => {
    assert.deepEqual(shareOut([15, 60], 100), [20, 80]);
    assert.deepEqual(shareOut([1, 1, 1], 100), [34, 33, 33]);
    assert.deepEqual(shareOut([15, 0, 60], 100), [20, 0, 80]);
    assert.deepEqual(shareOut([0, 0], 100), [0, 0]);
    assert.deepEqual(shareOut([0.75, 50], 20, 1), [1, 19]);
    assert.equal(shareOut([3, 7, 11], 37).reduce((a, b) => a + b, 0), 37);
  });

  test("suggested minutes add up to the template's length, not the role's full paper", () => {
    const p = quickTemplatePaper(5);
    assert.deepEqual(p.sections.map((s) => [s.section, s.count]), [["quick", 4], ["scenario", 1]]);
    assert.equal(p.sections.reduce((n, s) => n + s.suggestedMin, 0), 5);
    assert.ok(p.sections.every((s) => s.suggestedMin >= 1));
    const twenty = quickTemplatePaper(20);
    assert.equal(twenty.sections.reduce((n, s) => n + s.suggestedMin, 0), 20);
  });

  test("weights follow each section's share of the marks", () => {
    const p = quickTemplatePaper();
    // 4 one-mark checks and a 3-mark written answer
    assert.deepEqual(p.sections.map((s) => s.weight), [57, 43]);
  });

  test("one written answer out of five can't score as a strong candidate", () => {
    const p = quickTemplatePaper();
    const answers = new Map<number, { response: Response | null; pasted_chars: number }>([[4, { response: { text: "I would listen and apologise." }, pasted_chars: 0 }]]);
    const marking: Record<string, { auto?: AutoMark | null; manual?: ManualMark }> = {};
    p.items.forEach((it, i) => (marking[i] = { auto: autoMark(it, answers.get(i)?.response ?? null) }));
    marking[4] = { manual: { marks: 3, by: 0, at: "2026-10-08T10:00:00Z", source: "ai" } };
    const r = computeResult(p, { ...STANDARD_BLUEPRINT, sections: p.sections }, answers, marking, []);
    assert.equal(r.overall, 43);
    assert.equal(r.recommendation, "not_recommended");
    assert.deepEqual(r.sections.map((s) => s.weight), [57, 43]);
    // the same answers weighted by the role's full paper (15/25/60) were 80%: the bug
    const old = computeResult(p, ROLE_15_25_60, answers, marking, []);
    assert.equal(old.overall, 80);
  });

  test("results show the share each section really carries", () => {
    const p = quickTemplatePaper();
    const r = computeResult(p, ROLE_15_25_60, new Map(), {}, []);
    // role weights 15/25/60, no calculations on this paper: 20% and 80%
    assert.deepEqual(
      r.sections.map((s) => [s.section, s.weight]),
      [["quick", 20], ["calc", 0], ["scenario", 80]],
    );
  });

  test("most questions left unanswered is never better than 'Needs further review'", () => {
    const p = quickTemplatePaper();
    const answers = new Map<number, { response: Response | null; pasted_chars: number }>([
      [0, { response: { choice: 0 }, pasted_chars: 0 }],
      [4, { response: { text: "Listen and apologise." }, pasted_chars: 0 }],
    ]);
    const marking: Record<string, { auto?: AutoMark | null; manual?: ManualMark }> = {
      0: { auto: { marks: 1, max: 1, correct: true } },
      4: { manual: { marks: 3, by: 1, at: "t", source: "staff" } },
    };
    // a lenient role: everything above 10% would be strong
    const lenient = { ...STANDARD_BLUEPRINT, sections: p.sections, pass: { ...STANDARD_BLUEPRINT.pass, strong: 10, recommended: 8, consider: 6, review: 4, scenarioMin: 0 } };
    const r = computeResult(p, lenient, answers, marking, []);
    assert.equal(r.answered, 2);
    assert.equal(r.recommendation, "review");
  });
});

// ---------------------------------------------------------------- competencies on old papers

describe("competencies on papers from the first version", () => {
  test("filled from the question as it is now, by id then key, else Unassigned", () => {
    const v1 = (qid: number, key: string) => {
      const it = instantiate(qid, { ...mcq(key), competency: undefined }, 1);
      delete it.competency;
      return it;
    };
    const p: Paper = { items: [v1(1, "a"), v1(2, "b"), v1(3, "c"), instantiate(4, mcq("d"), 1)], sections: [], drawnAt: "t" };
    const filled = applyCompetencies(p, [
      { id: 1, key: "a", competency: "Communication" },
      { id: 99, key: "b", competency: "Problem solving" },
      { id: 3, key: "c", competency: null },
    ]);
    assert.equal(filled, true);
    assert.deepEqual(
      p.items.map((i) => i.competency),
      ["Communication", "Problem solving", "Unassigned", "Customer service"],
    );
    assert.equal(applyCompetencies(p, []), false, "nothing left to fill");
  });
});

// ---------------------------------------------------------------- contract dates

describe("contracts that start later", () => {
  test("today is the South African date", () => {
    assert.equal(todaySA(new Date("2026-10-08T22:30:00Z")), "2026-10-09");
    assert.equal(todaySA(new Date("2026-10-08T21:30:00Z")), "2026-10-08");
  });
  test("only a date after today waits", () => {
    const now = new Date("2026-10-08T10:00:00Z");
    assert.equal(startsLater("2027-03-01", now), true);
    assert.equal(startsLater("2026-10-08", now), false);
    assert.equal(startsLater("2026-11-01", now), true);
    assert.equal(startsLater(null, now), false);
  });
});

// ---------------------------------------------------------------- against Postgres

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB && "set TEST_DATABASE_URL to a throwaway database to run";

test("upgrade from the first version (migrations 004-010 on v1 data)", { skip }, async () => {
  const pg = (await import("pg")).default;
  const c = new pg.Client({ connectionString: DB });
  await c.connect();
  const schema = `fixflow_${Date.now().toString(36)}`;
  try {
    await c.query(`create schema ${schema}; set search_path to ${schema}`);
    const dir = path.join(import.meta.dirname, "../migrations");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const run = async (f: string) => c.query(fs.readFileSync(path.join(dir, f), "utf8"));
    for (const f of files.filter((f) => f < "004")) await run(f);

    // v1 data: a tuned role, candidates in old stages, submitted tests, employees, filed contracts and a double hire
    const bp = { ...STANDARD_BLUEPRINT, pass: { overall: 55, strong: 80, scenarioMin: 45 } };
    await c.query("insert into job_roles (id, slug, title, blueprint) values (1,'ops','Ops',$1)", [JSON.stringify(bp)]);
    // a stricter pass mark, and one left at the first version's 60%
    const v1pass = (overall: number) => JSON.stringify({ ...STANDARD_BLUEPRINT, pass: { overall, strong: 75, scenarioMin: 50 } });
    await c.query("insert into job_roles (id, slug, title, blueprint) values (2,'strict','Strict',$1), (3,'plain','Plain',$2)", [v1pass(70), v1pass(60)]);
    const cand = async (id: number, stage: string) =>
      c.query("insert into candidates (id, first_name, last_name, role_id, stage, created_at, updated_at) values ($1,'C',$2,1,$3, now() - interval '60 days', now() - interval '21 days')", [id, stage, stage]);
    for (const [id, stage] of [[1, "applied"], [2, "tested"], [3, "interview"], [4, "offer"], [5, "hired"], [6, "rejected"], [7, "withdrawn"]] as const) await cand(id, stage);
    for (const cid of [2, 3, 4, 5, 6, 7])
      await c.query(
        "insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint, submitted_at, marked_at, result) values ($1,1,$2,'remote','submitted',1,60,$3, now() - interval '30 days', now() - interval '29 days', '{}')",
        [cid, `CODE${cid}`, JSON.stringify(bp)],
      );
    await c.query("insert into employees (id, candidate_id, employee_no, first_name, last_name, start_date) values (1,5,'PF-001','Mandla','S','2026-09-01'), (2,5,'PF-002','Mandla','S','2026-09-01'), (3,null,'PF-003','Sarah','J','2024-03-01'), (4,null,'PF-004','Peter','N',null)");
    await c.query("insert into doc_templates (key, title, data) values ('contract-of-employment','Contract of Employment','x'), ('letter-of-appointment','Letter of Appointment','x'), ('warning-letter','Warning Letter','x')");
    const doc = (owner: number, filename: string) =>
      c.query("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee',$1,'contract',$2,'application/pdf',1,'x') returning id", [owner, filename]);
    const generated = (await doc(3, "Contract of Employment - Sarah J.docx")).rows[0].id;
    const signed = (await doc(3, "Signed contract.pdf")).rows[0].id;
    await doc(1, "Letter of Appointment - Mandla S.docx");
    await doc(4, "Warning Letter - Peter N.docx");

    for (const f of files.filter((f) => f >= "004")) await run(f);

    const pass = (await c.query("select blueprint->'pass' as p from job_roles where id = 1")).rows[0].p;
    assert.equal(pass.strong, 80, "HR's own Strong threshold is kept");
    assert.equal(pass.recommended, 65, "missing thresholds are added");
    assert.equal(pass.consider, 55, "the old pass mark stays the line for Consider");
    const passOf = async (id: number) => (await c.query("select blueprint->'pass' as p from job_roles where id = $1", [id])).rows[0].p;
    assert.deepEqual(
      [(await passOf(2)).consider, (await passOf(2)).recommended, (await passOf(2)).strong],
      [70, 70, 75],
      "a stricter pass mark: nobody below it is Consider or Recommended",
    );
    assert.deepEqual([(await passOf(3)).consider, (await passOf(3)).recommended], [55, 65], "the first version's default gets the new defaults");

    const cands = (await c.query("select id, stage, stage_changed_at < now() - interval '20 days' as kept from candidates order by id")).rows;
    assert.deepEqual(cands.map((r) => r.stage), ["new", "assessment_completed", "interview_scheduled", "offer_pending", "hired", "rejected", "withdrawn"]);
    assert.ok(cands.every((r) => r.kept), "days in stage carry on from the last change");
    const hist = (await c.query("select bool_and(at < now() - interval '20 days') as dated, bool_and(note like 'Stage carried over%') as noted from candidate_stage_history")).rows[0];
    assert.equal(hist.dated, true);
    assert.equal(hist.noted, true);

    const att = Object.fromEntries((await c.query("select candidate_id, review_status, outcome, confirm_note from attempts")).rows.map((r) => [r.candidate_id, r]));
    assert.equal(att[2].review_status, "none", "still at Assessment completed: left for HR");
    for (const cid of [3, 4, 5]) assert.deepEqual([att[cid].review_status, att[cid].outcome], ["confirmed", "passed"], `candidate ${cid}`);
    for (const cid of [6, 7]) assert.deepEqual([att[cid].review_status, att[cid].outcome], ["confirmed", null], `candidate ${cid}`);
    assert.match(att[6].confirm_note, /before the update/);

    const emps = Object.fromEntries((await c.query("select id, candidate_id, status, end_reason from employees")).rows.map((r) => [r.id, r]));
    assert.equal(emps[1].candidate_id, 5);
    assert.equal(emps[2].candidate_id, null);
    assert.equal(emps[2].status, "left");
    assert.match(emps[2].end_reason, /Duplicate of employee file PF-001/);
    assert.equal((await c.query("select count(*)::int as n from employee_notes where employee_id = 2")).rows[0].n, 1);

    const cats = (await c.query("select filename, category from documents order by id")).rows.map((r) => r.category);
    assert.deepEqual(cats, ["contract", "contract", "letter", "letter"]);
    const contracts = (await c.query("select employee_id, status, document_id, signed_document_id, values_enc from employment_contracts")).rows;
    assert.deepEqual(contracts, [{ employee_id: 3, status: "active", document_id: generated, signed_document_id: signed, values_enc: null }]);
    const letters = (await c.query("select owner_id, template_key from generated_letters order by owner_id")).rows;
    assert.deepEqual(letters, [{ owner_id: 1, template_key: "letter-of-appointment" }, { owner_id: 4, template_key: "warning-letter" }]);
  } finally {
    await c.query(`drop schema if exists ${schema} cascade`).catch(() => {});
    await c.end();
  }
});

test("tidying up after the first version, and contracts coming into force", { skip }, async (t) => {
  const { config } = await import("../src/config.js");
  config.databaseUrl = DB!;
  const { connect, db, one, q } = await import("../src/db.js");
  const { reconcileStages, withStartupLock } = await import("../src/upgrade.js");
  const { activateDueContracts } = await import("../src/team/contracts.js");
  const { recompute } = await import("../src/assess/attempts.js");
  await connect();
  t.after(() => db().end());
  const tag = Date.now().toString(36);

  // the startup lock lets one caller in at a time
  const order: string[] = [];
  await Promise.all(
    ["a", "b"].map((k) =>
      withStartupLock(async () => {
        order.push(`${k}+`);
        await new Promise((r) => setTimeout(r, 50));
        order.push(`${k}-`);
      }),
    ),
  );
  assert.ok(order.join() === "a+,a-,b+,b-" || order.join() === "b+,b-,a+,a-", order.join());

  // writes by the old version: an old stage id, a move without history, a candidate without history
  const mk = async (stage: string, created = "now()") =>
    (await one<{ id: number }>(`insert into candidates (first_name, last_name, stage, created_at) values ('Old',$1,$2,${created}) returning id`, [tag, stage]))!.id;
  const legacy = await mk("assessment_sent");
  await q("insert into candidate_stage_history (candidate_id, to_stage, automatic) values ($1,'shortlisted',true)", [legacy]);
  await q("update candidates set stage = 'test_sent', updated_at = now() where id = $1", [legacy]);
  const moved = await mk("shortlisted");
  await q("insert into candidate_stage_history (candidate_id, to_stage, automatic) values ($1,'shortlisted',true)", [moved]);
  await q("update candidates set stage = 'rejected', updated_at = now() where id = $1", [moved]);
  const added = await mk("shortlisted", "now() - interval '10 minutes'");
  const fresh = await mk("new"); // just added by this version: its history row follows a moment later
  const careers = await mk("applied"); // the old careers page, with the old first stage

  await reconcileStages();
  const stage = async (id: number) => (await one<{ stage: string }>("select stage from candidates where id = $1", [id]))!.stage;
  const rows = async (id: number) => (await q<{ from_stage: string | null; to_stage: string }>("select from_stage, to_stage from candidate_stage_history where candidate_id = $1 order by at, id", [id])).rows;
  assert.equal(await stage(legacy), "assessment_sent");
  assert.deepEqual(await rows(legacy), [{ from_stage: null, to_stage: "shortlisted" }, { from_stage: "shortlisted", to_stage: "assessment_sent" }]);
  assert.deepEqual((await rows(moved)).at(-1), { from_stage: "shortlisted", to_stage: "rejected" });
  assert.deepEqual(await rows(added), [{ from_stage: null, to_stage: "shortlisted" }]);
  assert.deepEqual(await rows(fresh), []);
  assert.equal(await stage(careers), "new");
  const careersRows = (await q<{ to_stage: string; note: string }>("select to_stage, note from candidate_stage_history where candidate_id = $1", [careers])).rows;
  assert.deepEqual(careersRows.map((r) => r.to_stage), ["new"]);
  assert.match(careersRows[0].note, /^Added by the previous version/);
  await reconcileStages();
  assert.equal((await rows(legacy)).length, 2, "a second run changes nothing it already fixed");
  assert.equal((await rows(moved)).length, 2);
  assert.equal((await rows(added)).length, 1);

  // a v1 paper without competencies gets them from the questions now
  const role = (await one<{ id: number }>("insert into job_roles (slug, title, blueprint) values ($1,'Flow role',$2) returning id", [`flow-${tag}`, JSON.stringify(STANDARD_BLUEPRINT)]))!.id;
  const qid = (await one<{ id: number }>("insert into questions (key, roles, section, type, topic, body, competency) values ($1,$2,'quick','mcq','t',$3,'Communication') returning id", [`flow-q-${tag}`, [`flow-${tag}`], JSON.stringify(mcq(`flow-q-${tag}`))]))!.id;
  const item = instantiate(qid, { ...mcq(`flow-q-${tag}`), competency: undefined }, 1);
  delete item.competency;
  const paper: Paper = { items: [item], sections: STANDARD_BLUEPRINT.sections, drawnAt: "t" };
  const cand = await mk("rejected");
  const att = (await one<{ id: number }>(
    "insert into attempts (candidate_id, role_id, code, mode, status, seed, duration_min, blueprint, paper, submitted_at, result) values ($1,$2,$3,'remote','submitted',1,60,$4,$5,now(),'{}') returning id",
    [cand, role, `F${tag}`.toUpperCase().slice(0, 20), JSON.stringify(STANDARD_BLUEPRINT), JSON.stringify(paper)],
  ))!.id;
  const r = await recompute(att);
  assert.deepEqual(r?.result.competencies?.map((x) => x.competency), ["Communication"]);
  const stored = await one<{ c: string }>("select paper->'items'->0->>'competency' as c from attempts where id = $1", [att]);
  assert.equal(stored?.c, "Communication");

  // a signed contract set to start today comes into force, and replaces the one in force
  const emp = (await one<{ id: number }>("insert into employees (first_name, last_name) values ('Flow',$1) returning id", [tag]))!.id;
  const v1 = (await one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version) values ($1,'Contract','active',1) returning id", [emp]))!.id;
  const v2 = (await one<{ id: number }>(
    "insert into employment_contracts (employee_id, title, status, version, supersedes, effective_date) values ($1,'Contract','signed',2,$2,$3) returning id",
    [emp, v1, todaySA()],
  ))!.id;
  const v3 = (await one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version, effective_date) values ($1,'Other','signed',1,$2) returning id", [emp, "2099-01-01"]))!.id;
  for (const id of [v2, v3]) await q("insert into contract_events (contract_id, action) values ($1,'activation_scheduled')", [id]);
  const done = await activateDueContracts();
  assert.deepEqual(done.filter((d) => d.id === v2 || d.id === v3), [{ id: v2, superseded: [v1] }]);
  const st = Object.fromEntries((await q("select id, status from employment_contracts where employee_id = $1", [emp])).rows.map((x) => [x.id, x.status]));
  assert.deepEqual(st, { [v1]: "superseded", [v2]: "active", [v3]: "signed" });
});
