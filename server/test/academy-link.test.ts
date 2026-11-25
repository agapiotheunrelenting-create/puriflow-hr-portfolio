// Puriflow Academy from HR (owner, 11 Oct 2026): HR invites an employee (random Academy number), the employee signs
// up in the Academy with it, HR sees their progress, a PIN reset code works once, a replaced number stops working, and
// someone who leaves loses access. Runs both apps in-process; needs TEST_DATABASE_URL (HR) and
// ACADEMY_TEST_DATABASE_URL (the Academy), both throwaway databases.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { trackForJobTitle } from "../../shared/academy.js";

const HR_DB = process.env.TEST_DATABASE_URL;
const AC_DB = process.env.ACADEMY_TEST_DATABASE_URL;
const SECRET = "hr-academy-test-secret-0123456789abcdef0123";

test("starting tracks from job titles", () => {
  assert.equal(trackForJobTitle("Delivery Driver"), "logistics");
  assert.equal(trackForJobTitle("Water Treatment Technician"), "technician");
  assert.equal(trackForJobTitle("Stock Taker (Warehouse)"), "workshop-inventory-assistant");
  assert.equal(trackForJobTitle("Inventory Coordinator"), "workshop-stock-coordinator");
  assert.equal(trackForJobTitle("Financial Accountant"), "financial-coordinator");
  assert.equal(trackForJobTitle("Store Manager"), "operations-manager");
  assert.equal(trackForJobTitle("Senior Administrator"), "senior-administrator");
  assert.equal(trackForJobTitle("Retail Administrator"), "retail-administrator");
  assert.equal(trackForJobTitle("Receptionist"), "admin-assistant");
  assert.equal(trackForJobTitle("Front Desk Coordinator"), "admin-assistant");
  assert.equal(trackForJobTitle("Marketing Manager"), "customer-service");
  assert.equal(trackForJobTitle("Gardener"), null);
});

test("HR invites, the employee signs up in the Academy, HR follows progress, resets a PIN, and a leaver loses access", { skip: (!HR_DB || !AC_DB) && "set TEST_DATABASE_URL and ACADEMY_TEST_DATABASE_URL to throwaway databases" }, async (t) => {
  // ---- the Academy, on its own database ----
  process.env.ACADEMY_LINK_SECRET = SECRET;
  // the Academy's ids start again each run, HR's audit trail doesn't: count only this run's entries
  const since = new Date();
  const pg = (await import("pg")).default;
  const reset = new pg.Client({ connectionString: AC_DB });
  await reset.connect();
  await reset.query("drop schema public cascade; create schema public;");
  await reset.end();
  const acDb = await import("../../academy/server/src/db.js");
  await acDb.connect(AC_DB!, "");
  const academy = (await import("../../academy/server/src/app.js")).createApp().listen(0);
  const acBase = `http://127.0.0.1:${(academy.address() as AddressInfo).port}`;

  // ---- HR, signed in as the Senior Manager ----
  const { config } = await import("../src/config.js");
  config.databaseUrl = HR_DB!;
  config.academyUrl = acBase;
  config.academyLinkSecret = SECRET;
  const { connect, db, one, q } = await import("../src/db.js");
  await connect();
  // HR's throwaway database isn't wiped between runs: the voice recorded by earlier runs this month would count against
  // this one's allowance (it reached ELARA_VOICE_MONTHLY_CHARS after about 20 runs in a month), so each run starts at 0
  await q("delete from elara_voice_usage");
  const tag = Date.now().toString(36);
  const owner = (await one<{ id: number; name: string }>("insert into users (email, name, role, password_hash) values ($1, 'Owner', 'senior_manager', 'x') returning id, name", [`owner-${tag}@puriflow.test`]))!;
  const thandi = (await one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title, branch) values ($1, 'Thandi', 'Mokoena', 'Retail Sales Administrator', 'Dainfern') returning id", [`A-${tag}`]))!.id;
  const gardener = (await one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title) values ($1, 'Sam', 'Gumede', 'Gardener') returning id", [`B-${tag}`]))!.id;

  const express = (await import("express")).default;
  const { academyRouter, academySweep } = await import("../src/academy/routes.js");
  const { errorHandler } = await import("../src/http.js");
  const hrApp = express();
  hrApp.use(express.json());
  hrApp.use((req, _res, next) => {
    req.user = { id: owner.id, email: "o@p.test", name: owner.name, role: (req.headers["x-role"] as any) ?? "senior_manager", theme: "system", must_change_password: false };
    next();
  });
  hrApp.use("/api", academyRouter);
  hrApp.use(errorHandler);
  const hr = hrApp.listen(0);
  const hrBase = `http://127.0.0.1:${(hr.address() as AddressInfo).port}`;
  t.after(async () => {
    hr.close();
    academy.close();
    await db().end();
    await acDb.db().end();
  });

  const hrCall = async (method: string, path: string, body?: unknown, role?: string) => {
    const r = await fetch(hrBase + path, { method, headers: { "content-type": "application/json", ...(role ? { "x-role": role } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, data: (await r.json()) as any };
  };
  const phone = () => {
    let cookie = "";
    return async (method: string, path: string, body?: unknown) => {
      const r = await fetch(acBase + path, { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const set = r.headers.get("set-cookie");
      if (set) cookie = set.split(";")[0]!;
      return { status: r.status, data: (await r.json().catch(() => null)) as any };
    };
  };

  // only managers with the Academy permission see the section
  assert.equal((await hrCall("GET", "/api/academy", undefined, "finance_manager")).status, 403);
  assert.equal((await hrCall("GET", "/api/academy", undefined, "interviewer")).status, 403);

  let roster = await hrCall("GET", "/api/academy");
  assert.equal(roster.status, 200);
  assert.equal(roster.data.configured, true);
  const row = (id: number) => roster.data.learners.find((l: any) => l.employeeId === id);
  assert.equal(row(thandi).track, "retail-administrator", "suggested from the HR job role");
  assert.equal(row(thandi).trackSuggested, true);
  assert.equal(row(gardener).track, null);
  assert.equal((await hrCall("POST", "/api/academy/check")).status, 200);

  // a track is needed when the job title doesn't suggest one
  assert.match((await hrCall("POST", `/api/academy/${gardener}/invite`, {})).data.error, /Choose a track/);

  const inv = await hrCall("POST", `/api/academy/${thandi}/invite`, {});
  assert.equal(inv.status, 200, JSON.stringify(inv.data));
  const first = inv.data.academyNumber as string;
  assert.match(first, /^PA-[A-Z0-9]{8}$/);

  // a new number replaces the old one, which stops working
  const again = await hrCall("POST", `/api/academy/${thandi}/invite`, { track: "senior-administrator" });
  const number = again.data.academyNumber as string;
  assert.notEqual(number, first);
  const p = phone();
  assert.equal((await p("POST", "/api/auth/check-number", { academyNumber: first })).status, 404);
  const check = await p("POST", "/api/auth/check-number", { academyNumber: number });
  assert.equal(check.data.track, "Senior Administrator");
  assert.equal((await hrCall("PUT", `/api/academy/${thandi}/track`, { track: "retail-administrator" })).status, 200);
  assert.equal((await p("POST", "/api/auth/check-number", { academyNumber: number })).data.track, "Retail Administrator");

  assert.equal((await p("POST", "/api/auth/signup", { academyNumber: number, username: `thandi-${tag}`, pin: "River7x" })).status, 200);
  await p("POST", "/api/me/onboarding", { state: "done" });

  // the confidentiality undertaking, signed in the Academy, lands on the personnel file as a PDF
  const { CONFIDENTIALITY } = await import("../../shared/confidentiality.js");
  const { Resvg } = await import("@resvg/resvg-js");
  const sig = "data:image/png;base64," + Buffer.from(new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><path d="M10 80 C 60 10, 90 110, 140 50 S 220 30, 290 70" stroke="#0d2137" stroke-width="3" fill="none"/></svg>').render().asPng()).toString("base64");
  assert.equal((await p("POST", "/api/confidentiality", { version: CONFIDENTIALITY.version, fullName: "Thandi Mokoena", signature: sig, agreed: true })).status, 200);

  roster = await hrCall("GET", "/api/academy");
  assert.equal(row(thandi).academyNumber, number);
  assert.ok(row(thandi).progress.confidentialitySignedAt);
  assert.ok(row(thandi).undertakingFiledAt, "filed on the personnel file");
  const doc = await one<{ category: string; mime: string; filename: string }>("select category, mime, filename from documents where owner_type = 'employee' and owner_id = $1 and category = 'undertaking'", [thandi]);
  assert.equal(doc?.mime, "application/pdf");
  assert.match(doc!.filename, /Confidentiality undertaking/);
  await hrCall("GET", "/api/academy");
  assert.equal((await one<{ n: number }>("select count(*)::int as n from documents where owner_id = $1 and category = 'undertaking'", [thandi]))!.n, 1, "filed once");
  assert.equal(row(thandi).state, "active");
  assert.equal(row(thandi).progress.onboarding, "done");
  assert.equal(row(thandi).progress.sectionsTotal, 17);
  assert.equal((await hrCall("POST", `/api/academy/${thandi}/invite`, {})).status, 409, "already signed up: reset the PIN instead");

  // PIN reset: the code is shown once in HR and works once in the Academy
  const r = await hrCall("POST", `/api/academy/${thandi}/reset`);
  assert.match(r.data.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal((await p("GET", "/api/me")).data.learner, null, "the reset signed the phone out");
  assert.equal((await p("POST", "/api/auth/reset", { username: `thandi-${tag}`, code: r.data.code, pin: "Valve2026" })).status, 200);

  // leaving: the employee's file is marked left; the sweep (or the edit hook) tells the Academy
  await one("update employees set status = 'left', updated_at = now() + interval '1 second' where id = $1", [thandi]);
  await academySweep();
  assert.equal((await p("GET", "/api/me")).data.learner, null);
  assert.equal((await phone()("POST", "/api/auth/login", { username: `thandi-${tag}`, pin: "Valve2026" })).status, 401);
  roster = await hrCall("GET", "/api/academy");
  assert.equal(row(thandi).state, "left");
  assert.equal((await hrCall("POST", `/api/academy/${thandi}/invite`, {})).status, 409);

  // an HR login gets an Academy number without an employee file (Settings → Logins, the owner, 14 Oct 2026)
  const { syncAcademyLogin } = await import("../src/academy/routes.js");
  const mgr = (await one<{ id: number }>("insert into users (email, name, role, password_hash) values ($1, 'Lindiwe Nkosi', 'hr_manager', 'x') returning id", [`hrm-${tag}@puriflow.test`]))!.id;
  assert.equal((await hrCall("POST", `/api/academy/logins/${mgr}/invite`, {}, "hr_manager")).status, 403, "for whoever manages logins");
  const li = await hrCall("POST", `/api/academy/logins/${mgr}/invite`, {});
  assert.equal(li.status, 200, JSON.stringify(li.data));
  assert.equal(li.data.track, "operations-manager", "suggested from the login's access level");
  const lp = phone();
  assert.equal((await lp("POST", "/api/auth/check-number", { academyNumber: li.data.academyNumber })).data.track, "Operations Manager");
  assert.equal((await lp("POST", "/api/auth/signup", { academyNumber: li.data.academyNumber, username: `lindiwe-${tag}`, pin: "Filter9x" })).status, 200);
  roster = await hrCall("GET", "/api/academy");
  const lrow = roster.data.learners.find((l: any) => l.userId === mgr);
  assert.equal(lrow.employeeId, null);
  assert.equal(lrow.jobTitle, "HR Manager");
  assert.equal(lrow.state, "active");
  assert.equal((await hrCall("POST", `/api/academy/logins/${mgr}/invite`, {})).status, 409, "signed up: reset the PIN instead");
  assert.match((await hrCall("POST", `/api/academy/logins/${mgr}/reset`)).data.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  // the login switched off in HR: switched off in the Academy too
  await q("update users set active = false where id = $1", [mgr]);
  await syncAcademyLogin(mgr);
  roster = await hrCall("GET", "/api/academy");
  assert.equal(roster.data.learners.find((l: any) => l.userId === mgr).state, "left");
  assert.equal((await hrCall("POST", `/api/academy/logins/${mgr}/invite`, {})).status, 409, "a switched-off login can't be invited");

  // Elara's lines: recorded once in her HR voice (ElevenLabs simulated here), sent over the link, served to phones
  const fakeMp3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(3000, 7)]);
  const realFetch = globalThis.fetch;
  let tts = 0;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith("https://api.elevenlabs.io/")) {
      tts++;
      return new Response(fakeMp3, { status: 200, headers: { "content-type": "audio/mpeg" } });
    }
    return realFetch(url, init);
  }) as typeof fetch;
  t.after(() => void (globalThis.fetch = realFetch));
  const { LINE_IDS, ELARA_LINES } = await import("../../shared/elara-lines.js");
  assert.match((await hrCall("POST", "/api/academy/elara/record")).data.error, /ELEVENLABS_API_KEY/);
  config.elevenLabsKey = "test-key-not-real";
  let voice = await hrCall("GET", "/api/academy/elara");
  assert.equal(voice.data.current, 0);
  assert.equal(voice.data.total, LINE_IDS.length);
  assert.ok(!/Hi \{name\}|\{track\}/.test(Object.values(ELARA_LINES).map((l) => l.spoken).join(" ")), "recordings never contain a name placeholder");
  const rec = await hrCall("POST", "/api/academy/elara/record");
  assert.equal(rec.status, 200, JSON.stringify(rec.data));
  assert.equal(rec.data.recorded, LINE_IDS.length);
  assert.equal(tts, LINE_IDS.length);
  const manifest = await (await fetch(acBase + "/elara/manifest.json")).json();
  assert.equal(Object.keys(manifest.lines).length, LINE_IDS.length);
  const clip = await fetch(`${acBase}/elara/${manifest.lines.hello}`);
  assert.equal(clip.status, 200);
  assert.equal(clip.headers.get("content-type"), "audio/mpeg");
  assert.equal((await clip.arrayBuffer()).byteLength, fakeMp3.length);
  // a line reworded since it was recorded is ignored until it's recorded again
  await acDb.q("update elara_clips set spoken = 'Old words' where line_id = 'offer'");
  assert.equal(Object.keys((await (await fetch(acBase + "/elara/manifest.json")).json()).lines).length, LINE_IDS.length - 1);
  voice = await hrCall("GET", "/api/academy/elara");
  assert.equal(voice.data.current, LINE_IDS.length - 1);
  assert.equal((await hrCall("POST", "/api/academy/elara/record")).data.recorded, 1);
  // the Academy only accepts the current words, as an MP3, over the signed link
  const { linkFetch } = await import("../../shared/server/academy-link.js");
  await assert.rejects(linkFetch(acBase, SECRET, "PUT", "/link/elara/offer", { spoken: "Something else", audioBase64: fakeMp3.toString("base64"), mime: "audio/mpeg" }), /different words/);
  await assert.rejects(linkFetch(acBase, SECRET, "PUT", "/link/elara/offer", { spoken: ELARA_LINES.offer.spoken, audioBase64: Buffer.alloc(3000, 1).toString("base64"), mime: "audio/mpeg" }), /MP3/);
  assert.equal((await fetch(acBase + "/elara/clip/nope.mp3")).status, 404);

  // lessons: only the owner's account (Senior Manager) gets the review link, which opens the Academy's review as them
  const lessons = await hrCall("GET", "/api/academy/lessons");
  assert.equal(lessons.data.canApprove, true);
  assert.deepEqual(Object.keys(lessons.data.summary).sort(), ["changesRequested", "live", "total", "waiting"]);
  assert.equal((await hrCall("GET", "/api/academy/lessons", undefined, "hr_manager")).data.canApprove, false);
  assert.equal((await hrCall("POST", "/api/academy/review-link", {}, "hr_manager")).status, 403);
  const reviewLink = await hrCall("POST", "/api/academy/review-link", {});
  assert.equal(reviewLink.status, 200);
  const enter = await fetch(reviewLink.data.url, { redirect: "manual" });
  assert.equal(enter.status, 303);
  assert.match(enter.headers.get("set-cookie") ?? "", /pa_rev=/);
  assert.equal((await fetch(reviewLink.data.url, { redirect: "manual" })).status, 403, "the link works once");

  // the owner's change notes, copied in one go from HR (18 Oct 2026); a rewritten lesson's notes are no longer open
  const noted = await acDb.one<{ id: number }>(
    `insert into lesson_versions (lesson_id, version, content_hash, tracks, milestone, section, sort, title, body, module)
     values ('notes-test', 1, 'h1', '{all}', 0, 'foundations', 101, 'Who we are', '{"blocks":[],"quiz":[]}', 'fnd-101') returning id`,
  );
  await acDb.q("insert into content_reviews (lesson_version_id, reviewer, reviewer_email, area, decision, notes, content_hash) values ($1, 'Owner', 'o@p.test', 'owner', 'changes', 'Say who we serve first.', 'h1')", [noted!.id]);
  const notes = await hrCall("GET", "/api/academy/lessons/changes");
  assert.equal(notes.status, 200);
  assert.deepEqual(notes.data.lessons.map((l: any) => [l.lessonId, l.label, l.notes.map((n: any) => n.text)]), [["notes-test", "FND 101·1", ["Say who we serve first."]]]);
  assert.equal((await hrCall("GET", "/api/academy/lessons/changes", undefined, "hr_manager")).status, 403, "only those who approve lessons");
  const { changeNotesText } = await import("../../shared/academy.js");
  assert.match(changeNotesText(notes.data.lessons, (x) => x.slice(0, 10)), /^Puriflow Academy: 1 change note on 1 lesson\n\nFND 101·1 Who we are \(lesson notes-test, version 1\)\n- \d{4}-\d\d-\d\d, Owner: Say who we serve first\.$/);
  await acDb.q("insert into lesson_versions (lesson_id, version, content_hash, tracks, milestone, section, sort, title, body, module) values ('notes-test', 2, 'h2', '{all}', 0, 'foundations', 101, 'Who we are', '{\"blocks\":[],\"quiz\":[]}', 'fnd-101')");
  assert.equal((await hrCall("GET", "/api/academy/lessons/changes")).data.lessons.length, 0, "rewritten: the note is dealt with");

  // Proving Ground: HR lists the request, ticks every point to sign off, and can't sign off its own task
  const thandiNo = (await one<{ academy_number: string }>("select academy_number from academy_learners where employee_id = $1", [thandi]))!.academy_number;
  await acDb.q(
    `insert into lesson_versions (lesson_id, version, content_hash, tracks, milestone, section, title, body, module)
     values ('prove-test', 1, 'x', '{all}', 1, 'proving-ground', 'Prove it: a test', $1, 'adm-104')`,
    [JSON.stringify({ blocks: [{ t: "observe", items: ["Reads the screen", "Counts the bottles"] }], quiz: [] })],
  );
  await acDb.q("insert into proving_signoffs (learner_id, lesson_id, version) select id, 'prove-test', 1 from learners where academy_number = $1", [thandiNo]);
  const proving = await hrCall("GET", "/api/academy/proving");
  const ask = proving.data.requests.find((r: any) => r.learner.academyNumber === thandiNo);
  assert.deepEqual(ask.task.points, ["Reads the screen", "Counts the bottles"]);
  assert.equal((await hrCall("POST", `/api/academy/proving/${ask.id}`, { action: "not_yet", seen: [true, false] })).status, 400, "not yet needs a note");
  await q("update employees set email = 'O@P.test' where id = $1", [thandi]);
  assert.equal((await hrCall("POST", `/api/academy/proving/${ask.id}`, { action: "sign_off", seen: [true, true] })).status, 403, "not for themselves");
  await q("update employees set email = null where id = $1", [thandi]);
  assert.equal((await hrCall("POST", `/api/academy/proving/${ask.id}`, { action: "sign_off", seen: [true, false] })).status, 400, "every point seen");
  assert.equal((await hrCall("POST", `/api/academy/proving/${ask.id}`, { action: "sign_off", seen: [true, true] })).status, 200);
  assert.equal((await hrCall("GET", "/api/academy/proving")).data.requests.find((r: any) => r.id === ask.id).state, "signed_off");
  assert.equal((await one<{ n: number }>("select count(*)::int as n from audit_log where action = 'academy.proving_signed_off' and entity_id = $1 and at >= $2", [String(ask.id), since]))!.n, 1);

  // the audit trail on both sides
  const audits = await one<{ n: number }>("select count(*)::int as n from audit_log where entity = 'employee' and entity_id = $1 and action like 'academy.%'", [String(thandi)]);
  assert.ok(audits!.n >= 4);

  // invited by itself on their start date (the owner, 23 Nov 2026: "Academy invite on start date"): only someone who has
  // started, whose job title gives a track; once
  const { inviteStarters } = await import("../src/academy/routes.js");
  const { saToday } = await import("../../shared/sa-time.js");
  const today = saToday();
  const starter = (await one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title, start_date) values ($1, 'Lindiwe', 'Sithole', 'Retail Sales Administrator', $2) returning id", [`S-${tag}`, today]))!.id;
  const notYet = (await one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title, start_date) values ($1, 'Kabelo', 'Moloi', 'Retail Sales Administrator', $2::date + 5) returning id", [`T-${tag}`, today]))!.id;
  const noTrack = (await one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title, start_date) values ($1, 'Pule', 'Dlamini', 'Gardener', $2) returning id", [`U-${tag}`, today]))!.id;
  const invited = await inviteStarters(today);
  assert.ok(invited.includes(starter), "started today: invited");
  assert.ok(!invited.includes(notYet) && !invited.includes(noTrack), "not started yet, or no track: left for HR");
  const auto = (await one<{ invited_by: number | null; track: string; state: string }>("select invited_by, track, state from academy_learners where employee_id = $1", [starter]))!;
  assert.deepEqual(auto, { invited_by: null, track: "retail-administrator", state: "invited" }, "by the app, on the suggested track");
  assert.equal((await one<{ actor: string }>("select actor from audit_log where action = 'academy.invited' and entity_id = $1", [String(starter)]))!.actor, "system");
  assert.ok(!(await inviteStarters(today)).includes(starter), "once");
});
