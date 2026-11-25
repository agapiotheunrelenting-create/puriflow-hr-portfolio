// Checks for the recruitment pipeline: "what happens next", which moves are allowed
// automatically, and that every move is written to the history. Run: npm test
import { test } from "node:test";
import type pg from "pg";
import assert from "node:assert/strict";
import { canAutoAdvance, CLOSED_STAGES, STAGES, type StageId } from "../../shared/stages.js";
import { daysSince, isOverdue, moveKind, needsReason, nextAction, phoneKey, waPhone, type NextActionInput } from "../../shared/next-action.js";
import { fillMessage, MESSAGE_TEMPLATES, templatesFor } from "../../shared/candidate-messages.js";
import { saInstant, saParts, saWhen } from "../../shared/sa-time.js";
import { letterValues } from "../../shared/team.js";
import { longDate } from "../../shared/docmodel.js";
import { moveStage, withNext } from "../src/pipeline.js";

const NOW = new Date("2026-10-08T10:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const next = (i: Omit<NextActionInput, "now">) => nextAction({ stageChangedAt: daysAgo(0), ...i, now: NOW });

test("closed and hired candidates never move automatically", () => {
  for (const from of [...CLOSED_STAGES, "hired"])
    for (const s of STAGES) assert.equal(canAutoAdvance(from, s.id), false, `${from} -> ${s.id}`);
});

test("automatic moves only go forward", () => {
  assert.equal(canAutoAdvance("shortlisted", "assessment_sent"), true);
  assert.equal(canAutoAdvance("assessment_sent", "assessment_completed"), true);
  // a late "test started" event must not undo a decision already made
  assert.equal(canAutoAdvance("interview_scheduled", "assessment_in_progress"), false);
  assert.equal(canAutoAdvance("second_interview", "interview_completed"), false);
  assert.equal(canAutoAdvance("offer_sent", "reference_check"), false);
  assert.equal(canAutoAdvance("reference_check", "reference_check"), false);
  // a stage from an old version (unknown) can always be moved on
  assert.equal(canAutoAdvance("something_old", "new"), true);
});

test("move kinds: forward, backward, closing and reopening", () => {
  assert.equal(moveKind("new", "shortlisted"), "forward");
  assert.equal(moveKind("interview_completed", "assessment_passed"), "backward");
  assert.equal(moveKind("offer_sent", "rejected"), "close");
  assert.equal(moveKind("rejected", "review"), "reopen");
  assert.equal(moveKind("talent_pool", "shortlisted"), "reopen");
  assert.equal(moveKind("review", "review"), "same");
  assert.deepEqual(
    STAGES.filter((s) => needsReason(s.id)).map((s) => s.id).sort(),
    ["assessment_failed", "offer_declined", "rejected", "withdrawn"],
  );
});

test("next action follows the assessment state", () => {
  assert.equal(next({ stage: "shortlisted" }).target, "assessment");

  const issued = next({ stage: "assessment_sent", lastAttempt: { status: "issued", expiresAt: daysAgo(-1) } });
  assert.equal(issued.waiting, true);
  assert.equal(issued.at, daysAgo(-1));

  const expired = next({ stage: "assessment_sent", lastAttempt: { status: "expired" } });
  assert.equal(expired.urgent, true);
  assert.match(expired.text, /expired/);

  assert.equal(next({ stage: "assessment_in_progress", lastAttempt: { status: "in_progress" } }).waiting, true);

  const manual = next({ stage: "assessment_completed", lastAttempt: { status: "submitted", reviewStatus: "none", pendingManual: 3 } });
  assert.equal(manual.text, "Mark 3 written answers, then confirm the result");
  assert.equal(next({ stage: "assessment_completed", lastAttempt: { status: "submitted", reviewStatus: "none", pendingManual: 1 } }).text, "Mark 1 written answer, then confirm the result");

  assert.equal(next({ stage: "assessment_completed", lastAttempt: { status: "submitted", reviewStatus: "ai_pending" } }).waiting, true);
  assert.equal(next({ stage: "assessment_completed", lastAttempt: { status: "submitted", reviewStatus: "ai_failed" } }).urgent, true);
  assert.match(next({ stage: "assessment_completed", lastAttempt: { status: "submitted", reviewStatus: "ai_marked" } }).text, /AI's marks/);

  const passed = next({ stage: "assessment_completed", lastAttempt: { status: "submitted", reviewStatus: "confirmed", outcome: "passed" } });
  assert.equal(passed.target, "interview");
  const failed = next({ stage: "assessment_completed", lastAttempt: { status: "submitted", reviewStatus: "confirmed", outcome: "unsuccessful" } });
  assert.match(failed.text, /regret/);

  // unsuccessful: the obvious next step is the regret message
  const regret = next({ stage: "assessment_failed" });
  assert.equal(regret.target, "message");
  assert.equal(regret.template, "regret_assessment");
  assert.ok(MESSAGE_TEMPLATES.some((t) => t.id === regret.template));
});

test("next action follows the interview state", () => {
  const booked = next({ stage: "interview_scheduled", interview: { status: "scheduled", scheduledAt: daysAgo(-2), kind: "first" } });
  assert.equal(booked.waiting, true);
  assert.equal(booked.text, "Hold the interview");

  const late = next({ stage: "interview_scheduled", interview: { status: "scheduled", scheduledAt: daysAgo(1), kind: "first" } });
  assert.equal(late.urgent, true);

  assert.match(next({ stage: "interview_scheduled", interview: { status: "cancelled", kind: "first" } }).text, /cancelled/);
  assert.equal(next({ stage: "assessment_passed" }).text, "Schedule the interview");
  assert.equal(next({ stage: "interview_scheduled", interview: { status: "in_progress", kind: "first" } }).text, "Finish the interview scorecard");

  // a second interview that is done has no later "completed" stage: the decision is next
  const secondDone = next({ stage: "second_interview", interview: { status: "completed", kind: "second" } });
  assert.equal(secondDone.target, "stage");
  assert.match(secondDone.text, /decide/);
  assert.equal(next({ stage: "second_interview", interview: { status: "completed", kind: "first" } }).text, "Schedule the second interview");
});

test("next action for references, offers and closed candidates", () => {
  assert.match(next({ stage: "reference_check", references: { total: 0, pending: 0 } }).text, /Add the referees/);
  assert.equal(next({ stage: "reference_check", references: { total: 2, pending: 1 } }).text, "Complete 1 reference check");
  assert.equal(next({ stage: "reference_check", references: { total: 2, pending: 0 } }).target, "stage");

  assert.equal(next({ stage: "offer_sent", stageChangedAt: daysAgo(2) }).waiting, true);
  const chase = next({ stage: "offer_sent", stageChangedAt: daysAgo(9) });
  assert.equal(chase.urgent, true);
  assert.match(chase.text, /follow up/);
  assert.equal(next({ stage: "offer_accepted" }).target, "hire");

  for (const s of CLOSED_STAGES) {
    const n = next({ stage: s, stageChangedAt: daysAgo(40) });
    assert.equal(n.waiting, true, s);
    assert.equal(n.urgent, false, s);
  }
  assert.equal(next({ stage: "not_a_stage" }).text, "Choose the right stage");
});

test("the suggested next stage is always a forward move, and never a closing one without a reason", () => {
  assert.equal(next({ stage: "new" }).moveTo, "screening");
  assert.equal(next({ stage: "review" }).moveTo, "shortlisted");
  assert.equal(next({ stage: "reference_check", references: { total: 2, pending: 0 } }).moveTo, "final_review");
  assert.equal(next({ stage: "reference_check", references: { total: 2, pending: 1 } }).moveTo, undefined);
  assert.equal(next({ stage: "second_interview", interview: { status: "completed", kind: "second" } }).moveTo, "reference_check");
  assert.equal(next({ stage: "final_review" }).moveTo, "selected");
  // an unsuccessful result suggests the closing stage; the screen asks for the reason before moving
  const failed = next({ stage: "assessment_completed", lastAttempt: { status: "submitted", reviewStatus: "confirmed", outcome: "unsuccessful" } });
  assert.equal(failed.moveTo, "assessment_failed");
  assert.equal(needsReason(failed.moveTo!), true);
  // waiting on the candidate: nothing to move
  assert.equal(next({ stage: "assessment_sent", lastAttempt: { status: "issued" } }).moveTo, undefined);
  for (const s of STAGES) {
    const n = nextAction({ stage: s.id, stageChangedAt: daysAgo(0), now: NOW });
    if (n.moveTo) assert.equal(moveKind(s.id, n.moveTo), "forward", `${s.id} -> ${n.moveTo}`);
  }
});

test("days in stage and held-up candidates", () => {
  assert.equal(daysSince(daysAgo(0), NOW), 0);
  assert.equal(daysSince(daysAgo(3.5), NOW), 3);
  // calendar days in SA time: late yesterday evening is "1 day", not "today"
  assert.equal(daysSince("2026-10-07T20:00:00Z", NOW), 1);
  assert.equal(daysSince("2026-10-07T23:30:00Z", NOW), 0);
  assert.equal(daysSince(null, NOW), 0);
  assert.equal(daysSince("not a date", NOW), 0);
  assert.equal(isOverdue("new", daysAgo(2), NOW), false);
  assert.equal(isOverdue("new", daysAgo(5), NOW), true);
  // waiting stages (and closed ones) are never "held up" on our side
  assert.equal(isOverdue("assessment_sent", daysAgo(30), NOW), false);
  assert.equal(isOverdue("rejected", daysAgo(300), NOW), false);
  const overdue = next({ stage: "review", stageChangedAt: daysAgo(6) });
  assert.equal(overdue.urgent, true);
  assert.equal(overdue.tone, "warn");
});

test("South African numbers for WhatsApp and duplicate checks", () => {
  assert.equal(waPhone("082 123 4567"), "27821234567");
  assert.equal(waPhone("+27 82 123 4567"), "27821234567");
  assert.equal(waPhone("0027821234567"), "27821234567");
  assert.equal(waPhone("821234567"), "27821234567");
  assert.equal(waPhone("1234"), "");
  assert.equal(waPhone(null), "");
  assert.equal(phoneKey("082 123 4567"), phoneKey("+27821234567"));
  assert.equal(phoneKey("123"), "");
});

test("message templates are filled for the candidate", () => {
  const m = fillMessage("interview_invite", { firstName: "Thabo", position: "Operations Manager", interviewWhen: "Tue 13 Oct, 10:00", interviewWhere: "Fourways" });
  assert.match(m.body, /^Dear Thabo,/);
  assert.match(m.body, /Operations Manager position at Puriflow/);
  assert.match(m.body, /Date and time: Tue 13 Oct, 10:00\nVenue: Fourways/);
  assert.match(m.subject, /Operations Manager/);
  // no time yet: a clear placeholder instead of a made-up date
  assert.match(fillMessage("interview_invite", { firstName: "Thabo", position: "Driver" }).body, /\[date and time\]/);
  assert.match(fillMessage("regret_screening", { firstName: " ", position: "" }).body, /^Dear Sir or Madam,/);
  assert.equal(templatesFor("assessment_failed")[0].id, "regret_assessment");
  for (const t of MESSAGE_TEMPLATES) assert.ok(!/undefined|null/.test(fillMessage(t.id, { firstName: "A", position: "B" }).body), t.id);
  // an online interview has its own invitation: the platform and the link, never "at our offices"
  const online = fillMessage("interview_invite_online", {
    firstName: "Thabo",
    position: "Driver",
    interviewWhen: "Tue 13 Oct, 10:00",
    interviewPlatform: "Microsoft Teams",
    interviewLink: "https://teams.microsoft.com/l/meetup-join/abc",
  });
  assert.match(online.subject, /^Invitation to an online interview/);
  assert.match(online.body, /Date and time: Tue 13 Oct, 10:00\nPlatform: Microsoft Teams/);
  assert.match(online.body, /Meeting link: https:\/\/teams\.microsoft\.com\/l\/meetup-join\/abc/);
  assert.doesNotMatch(online.body, /offices/);
  assert.match(fillMessage("interview_invite_online", { firstName: "T", position: "Driver" }).body, /Platform: Zoom\nMeeting link: \[meeting link\]/);
  // the invitation that fits the booked interview comes first
  assert.equal(templatesFor("interview_scheduled", true)[0].id, "interview_invite_online");
  assert.equal(templatesFor("interview_scheduled", false)[0].id, "interview_invite");
});

/** A stand-in database connection that remembers what was written. */
function fakeClient(stage: string | null) {
  const writes: { sql: string; params: unknown[] }[] = [];
  return {
    writes,
    client: {
      query: async (sql: string, params: unknown[] = []) => {
        if (/^select stage from candidates/.test(sql)) return { rows: stage == null ? [] : [{ stage }] };
        writes.push({ sql, params });
        return { rows: [] };
      },
    } as unknown as Pick<pg.PoolClient, "query">,
  };
}

test("a manual move backwards is made and recorded with its note", async () => {
  const f = fakeClient("interview_completed");
  const landed = await moveStage(7, "assessment_passed", { by: 3, note: "Scores were entered for the wrong candidate", client: f.client });
  assert.equal(landed, "assessment_passed");
  assert.equal(f.writes.length, 2);
  assert.match(f.writes[0].sql, /^update candidates set stage/);
  assert.deepEqual(f.writes[0].params, [7, "assessment_passed", false]);
  assert.match(f.writes[1].sql, /insert into candidate_stage_history/);
  assert.deepEqual(f.writes[1].params, [7, "interview_completed", "assessment_passed", 3, false, "Scores were entered for the wrong candidate"]);
});

test("automatic moves never go backwards or out of a closed stage", async () => {
  const back = fakeClient("interview_scheduled");
  assert.equal(await moveStage(1, "assessment_completed", { automatic: true, client: back.client }), "interview_scheduled");
  assert.equal(back.writes.length, 0);

  for (const closed of [...CLOSED_STAGES, "hired"] as StageId[]) {
    const f = fakeClient(closed);
    assert.equal(await moveStage(1, "reference_check", { automatic: true, client: f.client }), closed);
    assert.equal(f.writes.length, 0, closed);
  }

  const fwd = fakeClient("interview_completed");
  assert.equal(await moveStage(1, "reference_check", { automatic: true, note: "Referee added", client: fwd.client }), "reference_check");
  assert.equal(fwd.writes[1].params[4], true);

  const same = fakeClient("shortlisted");
  assert.equal(await moveStage(1, "shortlisted", { client: same.client }), "shortlisted");
  assert.equal(same.writes.length, 0);

  const missing = fakeClient(null);
  assert.equal(await moveStage(99, "shortlisted", { client: missing.client }), null);
});

test("the talent pool keeps the candidate on file; reopening is a normal manual move", async () => {
  const pool = fakeClient("interview_completed");
  await moveStage(4, "talent_pool", { by: 1, note: "Good, but not enough experience yet", client: pool.client });
  assert.equal(pool.writes[0].params[2], true);

  const reopen = fakeClient("rejected");
  assert.equal(await moveStage(4, "review", { by: 1, client: reopen.client }), "review");
  assert.equal(reopen.writes.length, 2);
});

test("list rows get days in stage, held-up flag and next action", () => {
  const [row] = withNext(
    [
      {
        id: 1, first_name: "A", last_name: "B", email: null, phone: null, stage: "assessment_completed", stage_changed_at: daysAgo(4),
        source: null, created_at: daysAgo(10), updated_at: daysAgo(4), role_id: null, vacancy_id: null, applied_at: null, is_demo: false,
        keep_on_file: false, archived: false, cv_summary: null, role_title: null, vacancy_title: null,
        last_test: { id: 1, status: "submitted", decision: null, overall: 70, recommendation: null, mode: "remote", reviewStatus: "ai_marked", outcome: null, expiresAt: null, pendingManual: 0 },
        last_result: null, last_interview: null, refs_total: 0, refs_pending: 0,
      },
    ],
    NOW,
  );
  assert.equal(row.days_in_stage, 4);
  assert.equal(row.overdue, true);
  assert.equal(row.next.urgent, true);
  assert.match(row.next.text, /AI's marks/);
});

test("an interview moved: the message says the new time, in person or online", () => {
  const base = { firstName: "Thandi", position: "Driver", interviewWhen: "Tue, 3 Nov, 14:30" };
  const office = fillMessage("interview_moved", { ...base, interviewWhere: "Puriflow office, Fourways" });
  assert.match(office.body, /interview for the Driver position at Puriflow has been rescheduled, as follows:\n\nDate and time: Tue, 3 Nov, 14:30\nVenue: Puriflow office, Fourways\n/);
  assert.match(office.subject, /^Rescheduled interview/);
  const online = fillMessage("interview_moved", { ...base, interviewPlatform: "Microsoft Teams", interviewLink: "https://teams.microsoft.com/l/x" });
  assert.match(online.body, /Date and time: Tue, 3 Nov, 14:30\nPlatform: Microsoft Teams\nMeeting link: https:\/\/teams\.microsoft\.com\/l\/x/);
  assert.ok(MESSAGE_TEMPLATES.some((t) => t.id === "interview_moved"));
});

test("South African time, whatever the device or server clock says", () => {
  // 10:00 typed on the form is 10:00 in South Africa (08:00 UTC), and shown as 10:00 again
  const at = saInstant("2026-10-16", "10:00");
  assert.equal(at.toISOString(), "2026-10-16T08:00:00.000Z");
  assert.equal(saWhen(at), "Fri, 16 Oct, 10:00");
  assert.deepEqual(saParts(at), { date: "2026-10-16", time: "10:00", weekday: 5 });
  // just after midnight in South Africa it is still yesterday in UTC: dates follow South Africa
  const late = new Date("2026-10-15T22:30:00Z");
  assert.deepEqual(saParts(late), { date: "2026-10-16", time: "00:30", weekday: 5 });
  assert.equal(longDate(late), "16 October 2026");
  const v = letterValues(null, {}, late);
  assert.equal(v.Day, "16");
  assert.equal(v.YY, "26");
  assert.equal(v.Month, "October");
  assert.equal(v.Date, "16 October 2026");
});

test("turned down: the regret message is the next step until it has gone", () => {
  const before = next({ stage: "rejected" });
  assert.equal(before.urgent, false);
  assert.equal(before.text, "Send the regret message");
  assert.equal(before.target, "message");
  assert.equal(before.template, "regret_screening");
  assert.equal(next({ stage: "rejected", lastAttempt: { status: "submitted" } }).template, "regret_assessment");
  assert.equal(next({ stage: "rejected", regretSent: true }).waiting, true);
  // turned down weeks ago (often told by phone): not asked for now
  assert.equal(next({ stage: "rejected", stageChangedAt: daysAgo(20) }).waiting, true);
  assert.equal(next({ stage: "assessment_failed" }).template, "regret_assessment");
  assert.equal(next({ stage: "assessment_failed", regretSent: true }).text, "Regret message sent");
  // withdrawn and the talent pool don't need one
  assert.notEqual(next({ stage: "withdrawn" }).target, "message");
  assert.notEqual(next({ stage: "talent_pool" }).target, "message");
});
