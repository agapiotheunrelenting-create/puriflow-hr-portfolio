// Pro rata pay (the owner, 3 Nov 2026): a month not worked in full is paid by the ordinary hours scheduled, from the
// first working day (not the day the contract was signed) or up to the last; contract clause 6.5 says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import PizZip from "pizzip";
import { proRataPay, weekSchedule } from "../../shared/team.js";
import { repoPath } from "../src/paths.js";

const SIX_DAY = weekSchedule("Mon–Fri 08:00–17:00, Sat 08:00–13:00", "45 hours per week, excluding meal intervals");

test("the week from the working hours: the meal hour comes off the long days, Saturday is 5 hours", () => {
  assert.deepEqual(SIX_DAY, [0, 8, 8, 8, 8, 8, 5]);
  // without weekly hours, the contract's 30-minute meal interval
  assert.deepEqual(weekSchedule("Mon–Fri 08:00–17:00, Sat 08:00–13:00"), [0, 8.5, 8.5, 8.5, 8.5, 8.5, 5]);
  assert.deepEqual(weekSchedule("Monday to Friday 8am - 5pm", "40 hours"), [0, 8, 8, 8, 8, 8, 0]);
  // only how many days a week: the weekly hours shared equally
  assert.deepEqual(weekSchedule("", "40 hours", 5), [0, 8, 8, 8, 8, 8, 0]);
  assert.equal(weekSchedule("", "", null), null, "nothing to go on");
});

test("a new starter is paid from the first working day: salary ÷ the month's scheduled hours × the hours from the start", () => {
  // November 2026: 21 weekdays × 8 h + 4 Saturdays × 5 h = 188 h; from Thursday 12 November, 13 weekdays and 3 Saturdays = 119 h
  const p = proRataPay({ salary: 8500, period: "2026-11", start: "2026-11-12", schedule: SIX_DAY })!;
  assert.equal(p.monthHours, 188);
  assert.equal(p.workedHours, 119);
  assert.equal(p.amount, 5380.32);
  assert.ok(p.started && !p.left);
  assert.equal(p.from, "2026-11-12");
});

test("public holidays on a working day are paid, so they count on both sides", () => {
  // December 2026: the 16th (Wednesday), 25th (Friday) and 26th (Saturday) stay in: 23 weekdays × 8 + 4 Saturdays × 5 = 204 h
  const p = proRataPay({ salary: 10000, period: "2026-12", start: "2026-01-05", end: "2026-12-15", schedule: SIX_DAY })!;
  assert.equal(p.monthHours, 204);
  assert.equal(p.workedHours, 98, "1–15 December: 11 weekdays and 2 Saturdays");
  assert.ok(p.left && !p.started);
  assert.equal(p.amount, Math.round((10000 * 98 * 100) / 204) / 100);
});

test("a full month, an unknown week or no salary gives no pro rata", () => {
  assert.equal(proRataPay({ salary: 8500, period: "2026-11", start: "2026-03-02", schedule: SIX_DAY }), null);
  assert.equal(proRataPay({ salary: 8500, period: "2026-11", start: "2026-11-01", schedule: SIX_DAY }), null, "starting on the 1st is the whole month");
  assert.equal(proRataPay({ salary: 8500, period: "2026-11", start: "2026-11-12", schedule: null }), null);
  assert.equal(proRataPay({ salary: 0, period: "2026-11", start: "2026-11-12", schedule: SIX_DAY }), null);
});

test("both contract templates carry clause 6.5, pro rata pay from the first working day", () => {
  for (const key of ["contract-of-employment", "permanent-employee-contract"]) {
    const xml = new PizZip(fs.readFileSync(repoPath("content/templates", `${key}.docx`))).file("word/document.xml")!.asText();
    const text = xml.replace(/<[^>]+>/g, "");
    assert.match(text, /6\.5\s+Pro rata pay\.\s+For the month in which employment starts/, key);
    assert.match(text, /first working day \(the commencement date in Part A\), not from the date this contract is signed/, key);
    assert.match(text, /divided by the ordinary hours scheduled in that whole month/, key);
  }
});
