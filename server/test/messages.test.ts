// Settings › Messages (the owner, 25 Oct 2026): every message HR sends, with its wording changeable in one place.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIELDS, MESSAGES, fillMessage, messageDef, sampleValues, textProblems } from "../../shared/messages.js";
import { MESSAGE_TEMPLATES, fillMessage as fillCandidate, templatesFor } from "../../shared/candidate-messages.js";

test("the defaults are professional and formal (the owner, 5 Nov 2026): Dear, no apologies, a formal sign-off", () => {
  const invite = fillMessage("test_invite", {
    firstName: "Thandi", position: "Retail Administrator", testLink: "https://hr.puriflow.co.za/test/ABCD-EFGH", accessCode: "ABCD-EFGH", minutes: 65, completeBy: "Fri 31 Oct 2026, 17:00",
  });
  assert.equal(
    invite.body,
    "Dear Thandi,\n\nThank you for your application for the Retail Administrator position at Puriflow. As the next step in the selection process, we invite you to complete an online assessment.\n\n" +
      "Please open the link below on a laptop or desktop computer (not a mobile phone):\nhttps://hr.puriflow.co.za/test/ABCD-EFGH\nWhen prompted, enter your access code: ABCD-EFGH\n\n" +
      "The assessment must be completed in one sitting, in full-screen mode. You will have 65 minutes once you begin. Please complete it by Fri 31 Oct 2026, 17:00.\n\n" +
      "Kind regards,\nHuman Resources, Puriflow",
  );
  assert.equal(invite.subject, "Assessment for the Retail Administrator position at Puriflow");
  const academy = fillMessage("academy_invite", { firstName: "Sipho", academyLink: "https://academy.puriflow.co.za", academyNumber: "PA-4821", numberExpires: "1 Nov 2026" });
  assert.equal(
    academy.body,
    "Dear Sipho,\n\nYou are invited to join Puriflow Academy, where you will learn your role through short lessons on your phone.\n\n" +
      "Please open https://academy.puriflow.co.za and tap \"I'm new: sign up\". Your Academy number is PA-4821 (valid once, until 1 Nov 2026). You will then choose your own username and PIN.\n\n" +
      "Kind regards,\nHuman Resources, Puriflow",
  );
  assert.equal(
    fillCandidate("regret_screening", { firstName: "Thandi", position: "Driver", sender: "Themba" }).body,
    "Dear Thandi,\n\nThank you for your application for the Driver position at Puriflow, and for the time you invested in it.\n\n" +
      "After careful consideration, we regret to inform you that your application will not be taken further at this stage.\n\n" +
      "We wish you every success in your career.\n\nKind regards,\nThemba\nHuman Resources, Puriflow",
  );
  for (const m of MESSAGES) {
    const f = fillMessage(m.id, sampleValues(m));
    // sign-in details and device codes open "Good day" (the owner, 24 Nov 2026: "let's say, good day")
    assert.match(f.body, ["sign_in_details", "device_code"].includes(m.id) ? /^Good day[ ,]/ : /^Dear /, `${m.id}: opens with Dear`);
    assert.doesNotMatch(`${f.subject}\n${f.body}`, /\b(hi|hey|sorry|cheers|thanks|good luck|good news|we've|we're|you're|you'll)\b/i, `${m.id}: nothing casual`);
    assert.match(f.body, /Kind regards,\n.*\n?Human Resources, Puriflow$/, `${m.id}: signed by Human Resources`);
  }
});

test("a detail that isn't known: its sentence or brackets go, a stand-in is used, or [name] is left to fill in", () => {
  const invite = fillMessage("test_invite", { firstName: "Thandi", position: "Driver", testLink: "L", accessCode: "C", minutes: 60 });
  assert.match(invite.body, /You will have 60 minutes once you begin\.\n\nKind regards/, "no deadline: that sentence is left out");
  assert.match(invite.body, /in one sitting, in full-screen mode\./, "the rule stays");
  const academy = fillMessage("academy_invite", { firstName: "Sipho", academyLink: null, academyNumber: "PA-1" });
  assert.match(academy.body, /Please open the Academy and tap/);
  assert.match(academy.body, /Your Academy number is PA-1\. You will then choose/, "the brackets go, the sentence stays");
  const inv = fillCandidate("interview_invite", { firstName: "", position: "", interviewWhen: null, interviewWhere: null });
  assert.match(inv.body, /^Dear Sir or Madam,/);
  assert.match(inv.body, /the advertised position at Puriflow/);
  assert.match(inv.body, /Date and time: \[date and time\]\nVenue: our offices in Fourways\n/);
  assert.deepEqual(inv.missing, ["Date and time"]);
  assert.match(inv.body, /Kind regards,\nThe Recruitment Team\nHuman Resources, Puriflow$/);
});

test("changed wording is used everywhere, details in any case, and the subject too", () => {
  const saved = { subject: "Interview: {position}", body: "Hello {FIRST NAME}, see you {Date and time} at {place}.\n\n{Your name}" };
  const m = fillCandidate("interview_invite", { firstName: "Thandi", position: "Driver", sender: "Themba", interviewWhen: "Thu 30 Oct 2026, 10:00", interviewWhere: "Ferndale" }, saved);
  assert.equal(m.subject, "Interview: Driver");
  assert.equal(m.body, "Hello Thandi, see you Thu 30 Oct 2026, 10:00 at Ferndale.\n\nThemba");
});

test("a changed wording is checked before it is saved", () => {
  const def = messageDef("test_invite")!;
  assert.deepEqual(textProblems(def, { subject: "Your assessment", body: def.body }), []);
  assert.deepEqual(textProblems(def, { subject: "x", body: "Hi {First name}, open {Test link}." }), ["Keep {Access code} in the message: they need it."]);
  assert.deepEqual(textProblems(def, { subject: "x", body: "{Test link} {Access code} {Salary}" }), ["{Salary} isn't a detail this message can fill in."]);
  assert.deepEqual(textProblems(def, { subject: "", body: " " }), ["The message can't be empty.", "The email subject can't be empty.", "Keep {Test link} in the message: they need it.", "Keep {Access code} in the message: they need it."]);
  // the Academy messages have no subject
  assert.deepEqual(textProblems(messageDef("academy_reset")!, { subject: null, body: "Code {Reset code}" }), []);
});

test("every message: its default is valid, every detail it names is one it can fill, and the preview fills them all", () => {
  for (const m of MESSAGES) {
    assert.deepEqual(textProblems(m, { subject: m.subject ?? null, body: m.body }), [], m.id);
    const p = fillMessage(m.id, sampleValues(m));
    assert.doesNotMatch(`${p.subject}\n${p.body}`, /[{}]|\[/, `${m.id} preview fills every detail`);
    for (const k of m.required ?? []) assert.ok(m.fields.includes(k), `${m.id}: ${k}`);
  }
  assert.equal(new Set(MESSAGES.map((m) => m.id)).size, MESSAGES.length, "ids are unique");
  assert.ok(Object.values(FIELDS).every((f) => f.label && f.sample));
});

test("the candidate's Send a message offers every candidate message, the fitting ones first", () => {
  assert.deepEqual(MESSAGE_TEMPLATES.map((t) => t.id).sort(), MESSAGES.filter((m) => m.group === "Candidates").map((m) => m.id).sort());
  assert.equal(templatesFor("talent_pool")[0].id, "talent_pool");
  assert.equal(templatesFor("interview_scheduled", true)[0].id, "interview_invite_online");
  assert.equal(templatesFor("interview_scheduled", false)[0].id, "interview_invite");
});

// the owner, 24 Nov 2026: "the message just says sign the link, but it doesn't … brief the worker … on the terms"
test("the day-to-day probation agreement goes with its terms, as the agreement puts them; a figure not given is left for HR", () => {
  const m = fillMessage("probation_to_sign", {
    firstName: "Thabo", position: "Driver", yourName: "Themba", startDate: "Monday, 1 December 2026", probationPeriod: "two (2) weeks", reviewDate: "Saturday, 13 December 2026",
    dailyRate: "250.00", monthlySalary: "6,500.00", documentLinks: "https://puriflow-forms.onrender.com/?r=abc - Day-to-Day Probation Agreement", linkExpires: "Mon 1 Dec 2026",
  });
  assert.equal(m.subject, "Your Day-to-Day Probation Agreement: Driver position");
  for (const line of [
    "Dear Thabo,",
    "- Start date: Monday, 1 December 2026",
    "- Probation: up to two (2) weeks, ending on Saturday, 13 December 2026.",
    "- Pay: R 250.00 for each day worked, before statutory deductions. You are paid for the days you work, not for the whole period.",
    "the days worked are paid at the end of the month with the monthly salary of R 6,500.00.",
    "- If the probation is not successful: the days worked are paid on the Saturday of the week in which your last day is worked.",
    "https://puriflow-forms.onrender.com/?r=abc - Day-to-Day Probation Agreement",
    "The link works until Mon 1 Dec 2026.",
    "Kind regards,\nThemba\nHuman Resources, Puriflow",
  ])
    assert.ok(m.body.includes(line), line);
  assert.deepEqual(m.missing, []);
  // someone who doesn't see pay: the figures are left for HR to fill in, never guessed
  const noPay = fillMessage("probation_to_sign", { firstName: "Thabo", position: "Driver", startDate: "Monday, 1 December 2026", probationPeriod: "one (1) week", reviewDate: "Saturday, 6 December 2026", documentLinks: "x", linkExpires: "Mon 1 Dec 2026" });
  assert.ok(noPay.body.includes("R [daily rate] for each day worked") && noPay.body.includes("R [monthly salary]"));
  assert.deepEqual(noPay.missing.sort(), ["Daily rate", "Monthly salary"]);
});

// the owner, 24 Nov 2026: "a message I can copy and paste … a friendly message, the link … log into Puriflow with the
// link and the password or the code"
test("sign-in details and a device code go as a friendly message with the link and the password or code", () => {
  const signIn = fillMessage("sign_in_details", { firstName: "Thandi", signInLink: "https://hr.puriflow.co.za/login", signInEmail: "hello@example.com", oneTimePassword: "Kx7-mQ2p-9Tz", yourName: "Themba" });
  assert.equal(signIn.subject, "Your Puriflow HR sign-in");
  assert.equal(
    signIn.body,
    "Good day Thandi,\n\nYou can sign in to Puriflow HR with this link:\nhttps://hr.puriflow.co.za/login\n\nEmail: hello@example.com\nOne-time password: Kx7-mQ2p-9Tz\n\n" +
      "You will choose your own password when you sign in. Please keep this message to yourself.\n\nKind regards,\nThemba\nHuman Resources, Puriflow",
  );
  const device = fillMessage("device_code", { signInLink: "https://hr.puriflow.co.za/login", deviceCode: "482 913", codeExpires: "Tue 24 Nov 2026, 20:30", yourName: "Themba" });
  assert.match(device.body, /^Good day,\n\nTo use Puriflow HR on your phone or computer, open this link and sign in:\nhttps:\/\/hr\.puriflow\.co\.za\/login\n\nWhen it asks for a device code, enter: 482 913\nThe code works once \(until Tue 24 Nov 2026, 20:30\)\./);
  assert.deepEqual(device.missing, []);
});
