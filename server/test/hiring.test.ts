// Release 1 for hiring (the owner, 5 Nov 2026): the SA ID number check, the documents checklist (verified tick, the ID
// read against the number on file, the link asking for what's missing), the automatic "application received" email,
// the regrets a vacancy still owes, and the hiring report. Run: npm test. The database part runs only when
// HIRING_TEST_DATABASE_URL points at a scratch database whose name ends in _test (it is wiped); otherwise it is skipped.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";
import { checkSaId, saIdProblem } from "../../shared/said.js";
import { regretTemplate } from "../../shared/next-action.js";
import { fillMessage, messageDef, textProblems } from "../../shared/messages.js";
import { templatesFor } from "../../shared/candidate-messages.js";
import { hiringReport } from "../src/routes/hiring.js";
import { jarOf } from "./cookies.js";
import { fakeSmtp, testCertificate } from "./fake-smtp.js";

const TODAY = new Date("2026-11-05T10:00:00Z");

describe("the SA ID number check", () => {
  test("a valid number gives the date of birth, gender and citizenship", () => {
    assert.deepEqual(checkSaId("8001015009087", TODAY), { kind: "sa", ok: true, dob: "1980-01-01", gender: "male", status: "citizen" });
    assert.deepEqual(checkSaId("9202204720083", TODAY), { kind: "sa", ok: true, dob: "1992-02-20", gender: "female", status: "citizen" });
    assert.equal((checkSaId("8506150124186", TODAY) as { status: string }).status, "permanent resident");
    // born this century: the latest year that isn't in the future
    assert.equal((checkSaId("0505055800088", TODAY) as { dob: string }).dob, "2005-05-05");
    // spaces and dashes as people type them
    assert.equal(checkSaId("800101 5009 087", TODAY).kind === "sa" && (checkSaId("800101-5009-087", TODAY) as { ok: boolean }).ok, true);
  });

  test("typos are caught: one wrong digit, two swapped, a date that can't be, a digit too few", () => {
    assert.match(saIdProblem("8001015009088")!, /last digit doesn't match/);
    assert.match(saIdProblem("8010015009087")!, /last digit doesn't match/, "two digits swapped");
    assert.match(saIdProblem("8002305009087")!, /aren't a real date of birth/, "30 February");
    assert.match(saIdProblem("800101500908")!, /13 digits; this one has 12/);
    assert.match(saIdProblem("80010150090877")!, /13 digits; this one has 14/);
    assert.match(saIdProblem("8001015009387")!, /11th digit must be 0, 1 or 2/);
  });

  test("passport numbers and empty values are left alone", () => {
    assert.equal(checkSaId("A12345678").kind, "passport");
    assert.equal(checkSaId("12345678").kind, "passport");
    assert.equal(checkSaId("").kind, "empty");
    assert.equal(saIdProblem(null), null);
    assert.equal(saIdProblem("M00123456"), null);
  });
});

describe("messages", () => {
  test("the regret fits how far they got", () => {
    assert.equal(regretTemplate({ interviewed: true, tested: true }), "regret_interview");
    assert.equal(regretTemplate({ tested: true }), "regret_assessment");
    assert.equal(regretTemplate({}), "regret_screening");
  });

  test("application received fills in, and the missing-documents message can't lose its link", () => {
    const m = fillMessage("application_received", { firstName: "Thandi", position: "Retail Administrator" });
    assert.match(m.subject, /Acknowledgement of your application: Retail Administrator position/);
    assert.match(m.body, /^Dear Thandi,/);
    assert.match(m.body, /The Recruitment Team\nHuman Resources, Puriflow$/, "no sender: the team signs it");
    const def = messageDef("missing_documents")!;
    assert.ok(textProblems(def, { subject: def.subject!, body: "Hi {First name}, send your ID." }).length, "the upload link must stay in");
    const filled = fillMessage("missing_documents", {
      firstName: "Thandi",
      position: "Retail Administrator",
      missingDocuments: "- a copy of your ID or passport",
      uploadLink: "https://hr.example/careers/upload/abc",
      linkExpires: "12 November 2026",
    });
    assert.match(filled.body, /outstanding documents:\n- a copy of your ID or passport\n\nPlease upload them using this secure link: https:\/\/hr\.example\/careers\/upload\/abc\nThe link is valid until 12 November 2026\./);
    // neither is offered in Send a message: one sends itself, the other needs its link
    const offered = templatesFor("new").map((t) => t.id as string);
    assert.ok(!offered.includes("application_received") && !offered.includes("missing_documents"));
  });
});

test("the hiring report: funnel, time to hire, first reply and where hires came from", () => {
  const at = (d: string) => new Date(`${d}T08:00:00Z`);
  const row = (o: Partial<Parameters<typeof hiringReport>[0][number]>) => ({
    id: 1,
    vacancy_id: 7,
    vacancy_title: "Retail Administrator",
    vacancy_status: "open",
    source: "LinkedIn",
    applied: at("2026-10-01"),
    stages: ["new"],
    stage: "new",
    hired_at: null,
    interviewed: false,
    first_touch: null,
    via_careers: true,
    regret_owed: false,
    ...o,
  });
  const r = hiringReport([
    row({ id: 1, stages: ["new", "shortlisted", "interview_scheduled", "interview_completed", "offer_sent", "offer_accepted", "hired"], stage: "hired", hired_at: at("2026-10-21"), first_touch: new Date("2026-10-01T14:00:00Z"), interviewed: true }),
    row({ id: 2, stages: ["new", "shortlisted", "rejected"], stage: "rejected", first_touch: new Date("2026-10-02T08:00:00Z"), regret_owed: true }),
    row({ id: 3, source: "Gumtree", stage: "new" }),
    row({ id: 4, source: "Gumtree", stages: ["new", "screening", "shortlisted", "assessment_sent", "assessment_passed", "interview_scheduled", "interview_completed", "hired"], stage: "hired", hired_at: at("2026-10-11"), first_touch: new Date("2026-10-01T10:00:00Z") }),
    // added by staff: not counted for the first reply
    row({ id: 5, source: "Referral", via_careers: false, vacancy_id: null }),
  ]);
  // a hire counts as offered too, so each step holds everyone in the steps after it
  assert.deepEqual(r.totals, { applications: 5, shortlisted: 3, interviewed: 2, offered: 2, hired: 2 });
  assert.equal(r.rates.hired, 40);
  assert.deepEqual(r.timeToHire, { medianDays: 15, averageDays: 15, hires: 2 });
  // replies after 6 h, 24 h and 2 h; one applicant still waiting at New application
  assert.deepEqual(r.firstReply, { medianHours: 6, answered: 3, waiting: 1 });
  assert.equal(r.regretsOwed, 1);
  assert.deepEqual(
    r.sources.map((s) => [s.source, s.applications, s.hired, s.hiredRate]),
    [
      ["LinkedIn", 2, 1, 50],
      ["Gumtree", 2, 1, 50],
      ["Referral", 1, 0, 0],
    ],
  );
  assert.equal(r.vacancies.length, 1);
  assert.deepEqual([r.vacancies[0].applications, r.vacancies[0].hired, r.vacancies[0].medianDaysToHire, r.vacancies[0].regretsOwed], [4, 2, 15, 1]);
});

test("the upload link is never behind the device lock: candidates open it on their own phones", async () => {
  const { openWithoutDevice } = await import("../src/devices.js");
  for (const path of ["/careers/upload/Xq7abcdefghijklmnopqrstuvwx", "/api/careers/upload/Xq7abcdefghijklmnopqrstuvwx"])
    assert.ok(openWithoutDevice({ path } as import("express").Request), path);
});

// ---------------------------------------------------------------- with a database

const DB_URL = process.env.HIRING_TEST_DATABASE_URL ?? "";
const dbReady = /_test(\?|$)/.test(DB_URL);
const cert = testCertificate();
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

describe("hiring, end to end", { skip: dbReady ? (cert ? false : "openssl isn't installed") : "set HIRING_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let base = "";
  let server: import("node:http").Server;
  let db: typeof import("../src/db.js");
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let crypto: typeof import("../src/crypto.js");
  const ids: Record<string, number> = {};
  let jar = "";
  const PASSWORD = "Pass12345word";

  const call = async (method: string, path: string, body?: unknown, cookie = jar) => {
    const isForm = body instanceof FormData;
    const r = await fetch(base + path, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined && !isForm ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    const text = await r.text();
    let json: Record<string, any> | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: r.status, json };
  };
  const ok = (r: { status: number; json: unknown }) => assert.equal(r.status, 200, JSON.stringify(r.json));
  const until = async (check: () => Promise<boolean>, ms = 6000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };

  before(async () => {
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    smtp = await fakeSmtp({ tlsFromStart: true, key: cert!.key, cert: cert!.cert });
    Object.assign(process.env, {
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(smtp.port),
      SMTP_SECURE: "true",
      SMTP_USER: "careers@puriflow.test",
      SMTP_PASSWORD: "not-a-real-password",
      SMTP_FROM: "careers@puriflow.test",
    });
    const { config } = await import("../src/config.js");
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    await db.connect();
    crypto = await import("../src/crypto.js");
    const { trustTestCertificate } = await import("../src/email.js");
    trustTestCertificate(cert!.cert);
    const { sessionMiddleware, hashPassword, requireUser } = await import("../src/auth.js");
    const { errorHandler } = await import("../src/http.js");
    const { authRouter } = await import("../src/routes/auth.js");
    const { teamRouter } = await import("../src/routes/team.js");
    const { candidatesRouter } = await import("../src/routes/candidates.js");
    const { pipelineRouter } = await import("../src/routes/pipeline.js");
    const { recruitRouter, careersRouter } = await import("../src/routes/recruit.js");
    const { documentsRouter } = await import("../src/documents.js");
    const { docRequestsRouter, uploadLinkRouter } = await import("../src/routes/docrequests.js");
    const { hiringRouter } = await import("../src/routes/hiring.js");
    const { messagesRouter } = await import("../src/routes/messages.js");
    const { candidateRequestsRouter } = await import("../src/routes/candidaterequests.js");
    const { signingRouter } = await import("../src/routes/signing.js");
    const { interviewerLinksRouter, interviewerPublicRouter } = await import("../src/routes/interviewerlinks.js");
    const { questionsRouter } = await import("../src/routes/questions.js");
    const { interviewsRouter } = await import("../src/routes/interviews.js");
    const app = express();
    app.use(express.json());
    app.use(sessionMiddleware);
    app.use("/api/auth", authRouter);
    app.use("/api/careers/upload", uploadLinkRouter);
    app.use("/api/careers/interview", interviewerPublicRouter);
    app.use("/api/careers", careersRouter);
    app.use("/api/documents", requireUser, documentsRouter);
    app.use("/api/interviews", interviewsRouter);
    for (const r of [recruitRouter, teamRouter, candidatesRouter, pipelineRouter, messagesRouter, docRequestsRouter, hiringRouter, candidateRequestsRouter, signingRouter, interviewerLinksRouter, questionsRouter]) app.use("/api", r);
    app.use(errorHandler);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const hash = await hashPassword(PASSWORD);
    await db.q("insert into users (email, name, role, password_hash) values ('director@puriflow.test', 'Lwazi Nxumalo', 'director', $1)", [hash]);
    const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "director@puriflow.test", password: PASSWORD }) });
    assert.equal(r.status, 200);
    jar = jarOf(r);
    ids.vac = (await db.one<{ id: number }>("insert into vacancies (title, slug, location, status, screening) values ('Retail Administrator', 'retail-admin', 'Ferndale', 'open', '[]') returning id"))!.id;
  });

  after(async () => {
    server?.close();
    await db?.db().end().catch(() => {});
    await smtp?.close();
    for (const k of ["SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM"]) delete process.env[k];
  });

  test("an SA ID with a typo is refused; a valid one fills the date of birth; an old wrong one doesn't block other edits", async () => {
    const bad = await call("POST", "/api/employees", { firstName: "Joy", lastName: "Masilela", idNumber: "9202204720082" });
    assert.equal(bad.status, 400);
    assert.match(bad.json!.error, /^ID number: The last digit doesn't match the rest/);
    const good = await call("POST", "/api/employees", { firstName: "Joy", lastName: "Masilela", idNumber: "9202204720083" });
    ok(good);
    const e = await db.one<{ date_of_birth: string }>("select date_of_birth from employees where id = $1", [good.json!.id]);
    assert.equal(e!.date_of_birth, "1992-02-20");
    // a passport number goes through as typed
    ok(await call("POST", "/api/employees", { firstName: "Ama", lastName: "Mensah", idNumber: "G1234567" }));
    // an employee file with no date of birth gets it when the ID is added
    const later = (await db.one<{ id: number }>("insert into employees (first_name, last_name) values ('Sipho', 'Dlamini') returning id"))!.id;
    ok(await call("POST", "/api/auth/unlock", { password: PASSWORD }));
    const typo = await call("PUT", `/api/employees/${later}`, { idNumber: "8001015009088" });
    assert.equal(typo.status, 400);
    ok(await call("PUT", `/api/employees/${later}`, { idNumber: "8001015009087" }));
    assert.equal((await db.one<{ date_of_birth: string }>("select date_of_birth from employees where id = $1", [later]))!.date_of_birth, "1980-01-01");
    // a number saved before the check (wrong) stays editable around: the form sends it back unchanged
    const old = (await db.one<{ id: number }>("insert into employees (first_name, last_name, id_number_enc) values ('Old', 'File', $1) returning id", [crypto.seal("8001015009088")]))!.id;
    ok(await call("PUT", `/api/employees/${old}`, { idNumber: "8001015009088", jobTitle: "Driver" }));
    // candidates too
    const cand = await call("POST", "/api/candidates", { firstName: "Lerato", lastName: "Mokoena", idNumber: "8002305009087" });
    assert.equal(cand.status, 400);
    assert.match(cand.json!.error, /real date of birth/);
  });

  test("applying: the CV and ID are filed and an 'application received' email is sent and logged", async () => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ firstName: "Thandi", lastName: "Nkosi", phone: "072 555 0101", email: "thandi@example.com", consent: "true" })) fd.append(k, v);
    fd.append("cv", new Blob([PDF], { type: "application/pdf" }), "cv.pdf");
    fd.append("id", new Blob([PDF], { type: "application/pdf" }), "id.pdf");
    const before = smtp.messages.length;
    ok(await call("POST", "/api/careers/retail-admin/apply", fd, ""));
    const c = await db.one<{ id: number }>("select id from candidates where email = 'thandi@example.com'");
    ids.thandi = c!.id;
    assert.ok(await until(async () => !!(await db.one("select 1 from candidate_messages where candidate_id = $1 and template = 'application_received'", [ids.thandi]))), "logged on the candidate");
    assert.equal(smtp.messages.length, before + 1);
    const m = smtp.messages.at(-1)!;
    assert.deepEqual(m.to, ["thandi@example.com"]);
    assert.match(m.data.replace(/\r?\n[ \t]+/g, " "), /Subject: Acknowledgement of your application: Retail Administrator position/);
  });

  test("Settings › Messages can turn the automatic email off", async () => {
    const off = await call("PUT", "/api/messages/application_received/auto", { on: false });
    ok(off);
    assert.equal(off.json!.auto.application_received, false);
    assert.equal((await call("PUT", "/api/messages/regret_screening/auto", { on: false })).status, 400, "only automatic messages have the switch");
    const fd = new FormData();
    for (const [k, v] of Object.entries({ firstName: "Musa", lastName: "Zulu", phone: "072 555 0102", email: "musa@example.com", consent: "true" })) fd.append(k, v);
    fd.append("cv", new Blob([PDF], { type: "application/pdf" }), "cv.pdf");
    fd.append("id", new Blob([PDF], { type: "application/pdf" }), "id.pdf");
    const before = smtp.messages.length;
    ok(await call("POST", "/api/careers/retail-admin/apply", fd, ""));
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(smtp.messages.length, before, "nothing sent");
    ok(await call("PUT", "/api/messages/application_received/auto", { on: true }));
    assert.equal((await call("GET", "/api/messages")).json!.auto.application_received, true);
  });

  test("the documents checklist: verified tick, and the ID read by the AI against the number on file", async () => {
    await db.q("update candidates set id_number_enc = $2 where id = $1", [ids.thandi, crypto.seal("9202204720083")]);
    const idDoc = (await db.one<{ id: number }>("select id from documents where owner_type = 'candidate' and owner_id = $1 and category = 'id'", [ids.thandi]))!.id;
    await db.q("update documents set extracted = $2 where id = $1", [idDoc, JSON.stringify({ kind: "document", sealedIdentity: crypto.seal({ idNumber: "920220 4720 083", dateOfBirth: null }) })]);
    // locked: the protected ID can't be ticked until protected details are unlocked
    ok(await call("POST", "/api/auth/lock"));
    const locked = await call("POST", `/api/documents/${idDoc}/verify`, { verified: true });
    assert.equal(locked.status, 403);
    ok(await call("POST", "/api/auth/unlock", { password: PASSWORD }));
    ok(await call("POST", `/api/documents/${idDoc}/verify`, { verified: true }));
    let list = (await call("GET", `/api/documents?ownerType=candidate&ownerId=${ids.thandi}`)).json!.documents as { id: number; verified_at: string | null; verified_by: string | null; id_match: string | null; sealed_identity?: unknown }[];
    const d = list.find((x) => x.id === idDoc)!;
    assert.ok(d.verified_at);
    assert.equal(d.verified_by, "Lwazi Nxumalo");
    assert.equal(d.id_match, "same", "spaces in the number read don't matter");
    assert.ok(list.every((x) => !("sealed_identity" in x)), "the sealed reading never leaves the server");
    // a different number on file
    await db.q("update candidates set id_number_enc = $2 where id = $1", [ids.thandi, crypto.seal("8001015009087")]);
    list = (await call("GET", `/api/documents?ownerType=candidate&ownerId=${ids.thandi}`)).json!.documents;
    assert.equal(list.find((x) => x.id === idDoc)!.id_match, "different");
    // the tick comes off again
    ok(await call("POST", `/api/documents/${idDoc}/verify`, { verified: false }));
    assert.equal((await db.one<{ verified_at: string | null }>("select verified_at from documents where id = $1", [idDoc]))!.verified_at, null);
  });

  test("asking for what's missing: a link that takes only what was asked for, and stops when a new one is made", async () => {
    const made = await call("POST", `/api/candidates/${ids.thandi}/document-request`, { wanted: ["qualifications"] });
    ok(made);
    assert.match(made.json!.link, /^https?:\/\/[^/]+\/careers\/upload\/[A-Za-z0-9_-]{30,}$/, "a whole address, never a bare path");
    assert.equal(made.json!.missing, "- your degrees or certificates");
    const token = made.json!.link.split("/").pop();
    assert.ok(!(await db.one("select 1 from document_requests where token_hash = $1", [token])), "only the hash is kept");
    const page = await call("GET", `/api/careers/upload/${token}`, undefined, "");
    ok(page);
    assert.equal(page.json!.firstName, "Thandi");
    assert.equal(page.json!.position, "Retail Administrator");
    assert.deepEqual(page.json!.wanted.map((w: { key: string }) => w.key), ["qualifications"]);
    // something not asked for
    const wrong = new FormData();
    wrong.append("id", new Blob([PDF], { type: "application/pdf" }), "id.pdf");
    const refused = await call("POST", `/api/careers/upload/${token}`, wrong, "");
    assert.equal(refused.status, 400);
    assert.match(refused.json!.error, /doesn't ask for a copy of your ID/);
    // not a document
    const fake = new FormData();
    fake.append("qualifications", new Blob([Buffer.from("MZ not a pdf")], { type: "application/pdf" }), "degree.pdf");
    assert.equal((await call("POST", `/api/careers/upload/${token}`, fake, "")).status, 400);
    // two degrees
    const fd = new FormData();
    fd.append("qualifications", new Blob([PDF], { type: "application/pdf" }), "degree.pdf");
    fd.append("qualifications", new Blob([PDF], { type: "application/pdf" }), "certificate.pdf");
    const up = await call("POST", `/api/careers/upload/${token}`, fd, "");
    ok(up);
    assert.equal(up.json!.wanted[0].received, 2);
    const filed = await db.q<{ category: string; sensitive: boolean }>("select category, sensitive from documents where owner_type = 'candidate' and owner_id = $1 and category = 'qualification'", [ids.thandi]);
    assert.equal(filed.rows.length, 2);
    assert.ok(filed.rows.every((r) => r.sensitive), "protected like any qualification");
    assert.ok(await db.one("select 1 from candidate_notes where candidate_id = $1 and body like 'Uploaded through the documents link: 2 × Degrees or certificates.'", [ids.thandi]));
    const live = await call("GET", `/api/candidates/${ids.thandi}/document-request`);
    assert.equal(live.json!.request.files, 2);
    // a new link stops the old one
    ok(await call("POST", `/api/candidates/${ids.thandi}/document-request`, { wanted: ["cv"] }));
    const old = await call("GET", `/api/careers/upload/${token}`, undefined, "");
    assert.equal(old.status, 410);
    assert.match(old.json!.error, /replaced by a newer one/);
    // expired, and made up
    await db.q("update document_requests set expires_at = now() - interval '1 minute' where revoked_at is null");
    const latest = await db.one<{ id: number }>("select id from document_requests where revoked_at is null");
    assert.ok(latest);
    assert.equal((await call("GET", "/api/careers/upload/NotARealTokenButLongEnough123", undefined, "")).status, 404);
  });

  // the owner, 16 Nov 2026: "I want to send links to candidates … it asks them to submit the ID, the bank letter … I can
  // pick and choose … I need like an ID, emergency contact" (asked: one Forms link; kept on the candidate, moved on hire)
  test("a candidate's details and documents: asked through one link, filed from the inbox, and on the employee file when hired", async () => {
    const cid = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, vacancy_id, stage) values ('Refilwe', 'Sibiya', '083 691 4854', $1, 'offer_accepted') returning id", [ids.vac]))!.id;
    const first = await call("GET", `/api/candidates/${cid}/details-request`);
    ok(first);
    assert.deepEqual([first.json!.candidate.firstName, first.json!.sent], ["Refilwe", []]);
    const link = "https://puriflow-forms.onrender.com/?r=abcdefghij#k=abcdefghijklmnopqrstuvwxyz012345";
    assert.equal((await call("POST", `/api/candidates/${cid}/details-request`, { rid: "hr-cand-0", linkId: "l0", link, documents: [], details: [] })).status, 400, "something to ask for");
    assert.equal((await call("POST", `/api/candidates/${cid}/details-request`, { rid: "hr-cand-0", linkId: "l0", link, documents: ["salary"], details: [] })).status, 400);
    const made = await call("POST", `/api/candidates/${cid}/details-request`, { rid: "hr-cand-1", linkId: "l1", link, documents: ["id", "bank"], details: ["emergency", "address"] });
    ok(made);
    const listed = (await call("GET", `/api/candidates/${cid}/details-request`)).json!.sent;
    assert.deepEqual([listed.length, listed[0].asked, listed[0].link], [1, { documents: ["id", "bank"], details: ["emergency", "address"] }, link]);
    // what comes back to the inbox is filed on the candidate, protected, once
    const fd = new FormData();
    fd.append("file", new Blob([PDF], { type: "application/pdf" }), "back.pdf");
    const filed = await call("POST", `/api/candidate-requests/${made.json!.id}/file`, fd);
    ok(filed);
    const doc = (await db.one<{ id: number; category: string; sensitive: boolean; owner_type: string }>("select id, category, sensitive, owner_type from documents where id = $1", [filed.json!.documentId]))!;
    assert.deepEqual([doc.category, doc.sensitive, doc.owner_type], ["particulars", true, "candidate"]);
    const again = new FormData();
    again.append("file", new Blob([PDF], { type: "application/pdf" }), "back.pdf");
    assert.equal((await call("POST", `/api/candidate-requests/${made.json!.id}/file`, again)).status, 409);
    assert.ok(await db.one("select 1 from candidate_notes where candidate_id = $1 and body like 'Personal details and documents received%'", [cid]));
    // the AI's reading of it (as the reading queue stores it)
    const { sealedReading } = await import("../src/documents.js");
    const reading = sealedReading({ kind: "document", summary: "Details form", address: "Block 94 no 13 Jabulani Flats, 1868", nextOfKin: { name: "Sipho Sibiya", cell: "082 555 0101" }, idNumber: "8001015009087" }, "particulars");
    await db.q("update documents set extracted = $2, extract_status = 'done' where id = $1", [doc.id, JSON.stringify(reading)]);
    // hired: the form moves to the employee file, and what was read fills the empty details
    ok(await call("POST", "/api/auth/unlock", { password: PASSWORD }));
    const hired = await call("POST", `/api/candidates/${cid}/hire`, {});
    ok(hired);
    const eid = hired.json!.id as number;
    const emp = (await call("GET", `/api/employees/${eid}`)).json!.employee;
    assert.equal(emp.emergency_contact, "Sipho Sibiya 082 555 0101");
    assert.equal(emp.address, "Block 94 no 13 Jabulani Flats, 1868");
    assert.equal(emp.id_number, "8001015009087");
    assert.ok(await db.one("select 1 from documents where owner_type = 'employee' and owner_id = $1 and category = 'particulars'", [eid]));
    const hist = (await call("GET", `/api/employees/${eid}/history`)).json!.changes as { field: string; from: string | null }[];
    assert.ok(hist.some((h) => h.field === "emergency_contact" && /document/i.test(h.from ?? "")), JSON.stringify(hist));
  });

  // the owner, 16 Nov 2026: "if I add a new candidate and I want to send the trial probation quickly … the system should
  // … link the candidates … I enter the blank columns, get the link, send, done"
  test("a letter for a shortlisted candidate: their details filled in, sent for signing from Letters, the signed copy filed on them (on the employee once hired)", async () => {
    const { seedTemplates } = await import("../src/routes/team.js");
    await seedTemplates();
    const role = (await db.one<{ id: number }>("insert into job_roles (slug, title, blueprint) values ('rsa', 'Retail Sales Administrator', '{}') returning id"))!.id;
    const adminVac = (await db.one<{ id: number }>("insert into vacancies (title, slug, location, status, screening) values ('Admin', 'admin-rsa', 'Fourways', 'open', '[]') returning id"))!.id;
    const cid = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, email, vacancy_id, role_id, stage) values ('Lerato', 'Dube', '083 000 1111', 'lerato@example.com', $1, $2, 'shortlisted') returning id", [adminVac, role]))!.id;
    // filled in from the candidate: the job is the role they're hired into, not the advert's title
    const vals = await call("GET", `/api/candidates/${cid}/letter-values`);
    ok(vals);
    assert.equal(vals.json!.values["Employee full name"], "Lerato Dube");
    assert.equal(vals.json!.values["Job title"], "Retail Sales Administrator");
    // Send for signing on Letters: saved to their file, and its id comes back to open it in Send for signing
    const gen = await fetch(`${base}/api/letters/generate`, {
      method: "POST",
      headers: { cookie: jar, "content-type": "application/json" },
      body: JSON.stringify({ templateKey: "probation-week-agreement", candidateId: cid, values: { ...vals.json!.values, "Start date": "17 November 2026" }, saveToFile: true }),
    });
    assert.equal(gen.status, 200);
    const letterId = Number(gen.headers.get("x-letter-id"));
    assert.ok(letterId > 0, "the saved letter's id");
    const toSign = await call("GET", `/api/candidates/${cid}/to-sign`);
    ok(toSign);
    assert.deepEqual([toSign.json!.employee.firstName, toSign.json!.employee.position], ["Lerato", "Retail Sales Administrator"]);
    const opt = toSign.json!.options.find((o: { kind: string; refId: number }) => o.kind === "letter" && o.refId === letterId);
    assert.ok(opt?.ticked, JSON.stringify(toSign.json!.options));
    assert.equal(toSign.json!.fileValues["Job title"], "Retail Sales Administrator");
    const link = (n: number) => `https://puriflow-forms.onrender.com/?r=signcand${n}xx#k=abcdefghijklmnopqrstuvwxyz012345`;
    const item = (n: number) => ({ kind: "letter", refId: letterId, title: opt.title, rid: `cand-sign-${n}`, linkId: `link-${n}`, link: link(n) });
    // only this candidate's letters, and one person at a time
    const other = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, vacancy_id, stage) values ('Other', 'Person', $1, 'new') returning id", [adminVac]))!.id;
    assert.equal((await call("POST", "/api/signing", { candidateId: other, items: [item(0)] })).status, 404);
    assert.equal((await call("POST", "/api/signing", { items: [item(0)] })).status, 400);
    const sent = await call("POST", "/api/signing", { candidateId: cid, items: [item(1)] });
    ok(sent);
    assert.deepEqual([sent.json!.sent.length, sent.json!.sent[0].link], [1, link(1)]);
    // the signed copy in the inbox is matched to them, and filed on their candidate file
    const m = (await call("POST", "/api/signing/match", { rids: ["cand-sign-1"] })).json!.items[0];
    assert.deepEqual([m.candidate_id, m.employee_id, m.first_name], [cid, null, "Lerato"]);
    const fd = new FormData();
    fd.append("file", new Blob([PDF], { type: "application/pdf" }), "signed.pdf");
    const filed = await call("POST", `/api/signing/${m.id}/file`, fd);
    ok(filed);
    const doc = (await db.one<{ owner_type: string; owner_id: number; category: string }>("select owner_type, owner_id, category from documents where id = $1", [filed.json!.documentId]))!;
    assert.deepEqual([doc.owner_type, doc.owner_id, doc.category], ["candidate", cid, "letter"]);
    // a second one goes out, and they're hired before it comes back: it's filed on the employee
    ok(await call("POST", "/api/signing", { candidateId: cid, items: [item(2)] }));
    await db.q("update candidates set stage = 'offer_accepted' where id = $1", [cid]);
    const hired = await call("POST", `/api/candidates/${cid}/hire`, {});
    ok(hired);
    const eid = hired.json!.id as number;
    const m2 = (await call("POST", "/api/signing/match", { rids: ["cand-sign-2"] })).json!.items[0];
    assert.deepEqual([m2.employee_id, m2.candidate_id], [eid, null]);
    const fd2 = new FormData();
    fd2.append("file", new Blob([PDF], { type: "application/pdf" }), "signed.pdf");
    const filed2 = await call("POST", `/api/signing/${m2.id}/file`, fd2);
    ok(filed2);
    assert.ok(await db.one("select 1 from documents where id = $1 and owner_type = 'employee' and owner_id = $2", [filed2.json!.documentId, eid]));
    // an unsuccessful applicant's links go when their information is removed
    const { anonymiseCandidate } = await import("../src/routes/recruit.js");
    const otherLetter = await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('candidate', $1, 'letter', 'x.pdf', 'application/pdf', 1, '\\x00') returning id", [other]);
    assert.ok(otherLetter);
    await db.q("insert into signing_items (candidate_id, kind, ref_id, title, rid) values ($1, 'file', $2, 'x', 'cand-sign-other')", [other, otherLetter!.id]);
    await anonymiseCandidate(other);
    assert.equal(await db.one("select 1 from signing_items where candidate_id = $1", [other]), undefined);
  });

  // the owner's review, 16 Nov 2026 (D1–D3 and "Move them" in docs/open-items.md)
  test("after the hire: a details form that comes back goes on the employee; sending as a candidate is refused; documents moved, still shown on the candidate; candidates get letters, not contracts", async () => {
    const cid = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, phone, vacancy_id, stage) values ('Naledi', 'Khumalo', '082 111 2222', $1, 'offer_accepted') returning id", [ids.vac]))!.id;
    // a contract template isn't offered to a candidate any more: the contract is made from the employee file
    const vals = (await call("GET", `/api/candidates/${cid}/letter-values`)).json!.values;
    const contract = await call("POST", "/api/letters/generate", { templateKey: "contract-of-employment", candidateId: cid, values: vals, saveToFile: true });
    assert.equal(contract.status, 400);
    assert.match(contract.json!.error, /made from the employee file/);
    // their CV, and a details form asked for before the hire
    const cv = (await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('candidate', $1, 'cv', 'CV.pdf', 'application/pdf', 1, '\\x00') returning id", [cid]))!.id;
    const link = "https://puriflow-forms.onrender.com/?r=abcdefghij#k=abcdefghijklmnopqrstuvwxyz012345";
    const asked = await call("POST", `/api/candidates/${cid}/details-request`, { rid: "hr-cand-after", linkId: "la", link, documents: ["id"], details: ["emergency"] });
    ok(asked);
    const hired = await call("POST", `/api/candidates/${cid}/hire`, {});
    ok(hired);
    const eid = hired.json!.id as number;
    // moved, one copy, and still on the candidate page
    const cvNow = (await db.one<{ owner_type: string; owner_id: number; from_candidate: number }>("select owner_type, owner_id, from_candidate from documents where id = $1", [cv]))!;
    assert.deepEqual(cvNow, { owner_type: "employee", owner_id: eid, from_candidate: cid });
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from documents where owner_type = 'candidate' and owner_id = $1", [cid]))!.n, 0);
    const onCandidate = (await call("GET", `/api/documents?ownerType=candidate&ownerId=${cid}`)).json!.documents as { id: number }[];
    assert.ok(onCandidate.some((d) => d.id === cv), "the candidate page still shows it");
    // something added on the candidate page now goes on the employee file
    const fd = new FormData();
    fd.append("ownerType", "candidate");
    fd.append("ownerId", String(cid));
    fd.append("category", "other");
    fd.append("file", new Blob([PDF], { type: "application/pdf" }), "reference.pdf");
    const up = await call("POST", "/api/documents", fd);
    ok(up);
    assert.ok(await db.one("select 1 from documents where id = $1 and owner_type = 'employee' and owner_id = $2 and from_candidate = $3", [up.json!.id, eid, cid]));
    // the details form that comes back now is the employee's
    const m = (await call("POST", "/api/signing/match", { rids: ["hr-cand-after"] })).json!.items[0];
    assert.deepEqual([m.employee_id, m.candidate_id], [eid, null]);
    const back = new FormData();
    back.append("file", new Blob([PDF], { type: "application/pdf" }), "back.pdf");
    const filed = await call("POST", `/api/candidate-requests/${m.id}/file`, back);
    ok(filed);
    assert.ok(await db.one("select 1 from documents where id = $1 and owner_type = 'employee' and owner_id = $2 and category = 'particulars' and sensitive", [filed.json!.documentId, eid]));
    // sending to them as a candidate is refused, and says where to send from
    const toSign = await call("GET", `/api/candidates/${cid}/to-sign`);
    assert.equal(toSign.status, 409);
    assert.match(toSign.json!.error, /employee now/);
    assert.equal((await call("POST", "/api/signing", { candidateId: cid, items: [{ kind: "file", refId: cv, title: "x", rid: "hr-cand-refused", linkId: "lrefused1", link }] })).status, 409);
    assert.equal((await call("POST", `/api/candidates/${cid}/details-request`, { rid: "hr-cand-refused2", linkId: "lr2", link, documents: ["id"], details: [] })).status, 409);
  });

  // the owner, 16 Nov 2026: a candidate's details form back incomplete is sent back the same way
  test("a candidate's details form back incomplete is sent back: not filed, what they were asked comes back to ask again", async () => {
    const cid = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, vacancy_id, stage) values ('Sello', 'Mabe', $1, 'shortlisted') returning id", [ids.vac]))!.id;
    const link = "https://puriflow-forms.onrender.com/?r=detailsback1#k=abcdefghijklmnopqrstuvwxyz012345";
    const made = await call("POST", `/api/candidates/${cid}/details-request`, { rid: "hr-details-back", linkId: "detailsback1", link, documents: ["id"], details: ["emergency"], expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() });
    ok(made);
    const sentList = (await call("GET", `/api/candidates/${cid}/details-request`)).json!.sent;
    assert.ok(sentList[0].expires_at, "its end is known");
    const back = await call("POST", `/api/candidate-requests/${made.json!.id}/return`, { note: "Please attach your ID." });
    ok(back);
    assert.deepEqual([back.json!.linkId, back.json!.candidateId, back.json!.asked], ["detailsback1", cid, { documents: ["id"], details: ["emergency"] }]);
    assert.ok((await call("POST", "/api/signing/match", { rids: ["hr-details-back"] })).json!.items[0].returned_at);
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from documents where owner_type = 'candidate' and owner_id = $1", [cid]))!.n, 0, "nothing filed");
  });

  // the owner, 17 Nov 2026: "bulk select and bulk reject … if the AI has already read them and the reading is poor matches";
  // "It requires a reason. I think that should be optional"
  test("bulk reject: the ticked ones closed off together without a reason, the hired one left, all owed a regret; one on their own too", async () => {
    const vac = (await db.one<{ id: number }>("insert into vacancies (title, slug, location, status, screening) values ('Driver', 'driver-bulk', 'Fourways', 'open', '[]') returning id"))!.id;
    const add = async (first: string, stage = "screening") =>
      (await db.one<{ id: number }>("insert into candidates (first_name, last_name, email, vacancy_id, stage) values ($1, 'Bulk', $2, $3, $4) returning id", [first, `${first.toLowerCase()}@example.com`, vac, stage]))!.id;
    const [a, b2, c, solo] = [await add("Ann"), await add("Ben"), await add("Cat", "offer_accepted"), await add("Solo")];
    const tpl = (await db.one<{ id: number }>("insert into interview_templates (role_slug, key, title, body) values ('drv', 'drv-1', 'Driver', '{}') returning id"))!.id;
    await db.q("insert into interviews (candidate_id, template_id, status, scheduled_at) values ($1, $2, 'scheduled', now() + interval '2 days')", [a, tpl]);
    // Cat is hired: moved from their employee file, never from here
    ok(await call("POST", `/api/candidates/${c}/hire`, {}));
    // a reason is required for other closing moves, not for a rejection
    assert.equal((await call("POST", "/api/candidates/bulk-stage", { ids: [a, b2], stage: "withdrawn" })).status, 400);
    const r = await call("POST", "/api/candidates/bulk-stage", { ids: [a, b2, c], stage: "rejected" });
    ok(r);
    assert.deepEqual(r.json!.moved.map((m: { id: number }) => m.id).sort(), [a, b2].sort());
    assert.deepEqual(r.json!.skipped.map((s: { id: number; why: string }) => [s.id, s.why]), [[c, "hired"]]);
    const stages = (await db.q<{ id: number; stage: string }>("select id, stage from candidates where id = any($1) order by id", [[a, b2, c]])).rows.map((x) => x.stage);
    assert.deepEqual(stages, ["rejected", "rejected", "hired"]);
    assert.equal((await db.one<{ status: string }>("select status from interviews where candidate_id = $1", [a]))!.status, "cancelled", "their booked interview is closed off");
    assert.ok(await db.one("select 1 from candidate_stage_history where candidate_id = $1 and to_stage = 'rejected'", [a]), "in their history");
    // rejecting again changes nothing
    const again = await call("POST", "/api/candidates/bulk-stage", { ids: [a], stage: "rejected" });
    assert.deepEqual([again.json!.moved.length, again.json!.skipped[0].why], [0, "already rejected"]);
    // one on their own, without a reason
    ok(await call("PATCH", `/api/candidates/${solo}`, { stage: "rejected" }));
    // all three are owed a regret on the vacancy (sent from there)
    const owed = (await call("GET", `/api/vacancies/${vac}/regrets`)).json!.people.map((p: { id: number }) => p.id).sort();
    assert.deepEqual(owed, [a, b2, solo].sort());
    // and sent from there, together (the "Send regrets" button after a bulk reject opens this)
    const sent = await call("POST", `/api/vacancies/${vac}/regrets`, { ids: owed });
    ok(sent);
    assert.equal(sent.json!.sent.length, 3);
    assert.equal((await call("GET", `/api/vacancies/${vac}/regrets`)).json!.people.length, 0);
  });

  test("regrets owed on the vacancy: the right regret for each, emailed together, then nobody is left", async () => {
    // Thandi interviewed and was turned down; Musa turned down at screening
    const musa = (await db.one<{ id: number }>("select id from candidates where email = 'musa@example.com'"))!.id;
    await db.q("update candidates set stage = 'rejected', stage_changed_at = now() where id = any($1)", [[ids.thandi, musa]]);
    await db.q("update candidates set email = 'thandi@example.com' where id = $1", [ids.thandi]);
    const tpl = (await db.one<{ id: number }>("insert into interview_templates (role_slug, key, title, body) values ('ra', 'ra-1', 'RA', '{}') returning id"))!.id;
    await db.q("insert into interviews (candidate_id, template_id, status) values ($1, $2, 'completed')", [ids.thandi, tpl]);
    const owed = await call("GET", `/api/vacancies/${ids.vac}/regrets`);
    ok(owed);
    const byName = Object.fromEntries(owed.json!.people.map((p: { name: string; template: string }) => [p.name, p.template]));
    assert.deepEqual(byName, { "Thandi Nkosi": "regret_interview", "Musa Zulu": "regret_screening" });
    const before = smtp.messages.length;
    const sent = await call("POST", `/api/vacancies/${ids.vac}/regrets`, { ids: owed.json!.people.map((p: { id: number }) => p.id) });
    ok(sent);
    assert.equal(sent.json!.sent.length, 2);
    assert.equal(smtp.messages.length, before + 2);
    assert.ok(smtp.messages.slice(-2).some((m) => /Thank you for attending the interview/.test(m.data.replace(/=\r?\n/g, ""))), "the interview regret");
    assert.equal((await call("GET", `/api/vacancies/${ids.vac}/regrets`)).json!.people.length, 0);
  });

  // the owner, 22 Nov 2026: "not all the candidates may be able to join the interviews … send the … profile for someone
  // who's scheduled for an interview … a few questions, especially the ones that I read off the CV … another link I
  // can share to someone … perhaps maybe a scoreboard"
  test("interviewer link: the profile and the CV's questions for someone not in the app; their scores come back; it stops", async () => {
    const cand = (await db.one<{ id: number }>(
      `insert into candidates (first_name, last_name, email, phone, vacancy_id, stage, details, ai_profile)
       values ('Lindiwe', 'Khoza', 'lindiwe@example.com', '082 444 5555', $1, 'interview_scheduled', $2, $3) returning id`,
      [
        ids.vac,
        JSON.stringify({ cvSummary: "Five years as a retail administrator.", currentEmployer: "Pick n Pay" }),
        JSON.stringify({ cv: {
          summary: "Retail administrator", totalYears: 5, skills: ["Excel", "Cash-up"], concerns: [{ point: "Six-month gap in 2023" }],
          employment: [{ title: "Retail Administrator", employer: "Pick n Pay", from: "2021", to: "now", duties: ["Daily cash-up"] }],
          interviewQuestions: [{ question: "Walk me through a cash-up that didn't balance.", why: "Cash handling is the job" }, { question: "What did you do during 2023?", why: "Gap on the CV" }],
          suitability: { requirements: [{ status: "not_evidenced", requirement: "Stock counts", question: "How have you done stock counts?" }] },
        } }),
      ],
    ))!.id;
    await db.q("insert into candidate_questions (candidate_id, text, source, position) values ($1, 'Why Puriflow?', 'mine', 1)", [cand]);
    const tpl = (await db.one<{ id: number }>(
      "insert into interview_templates (role_slug, key, title, body) values ('retail-admin', 'ivl-test', 'Retail Administrator — Pack', $1) returning id",
      [JSON.stringify({ parts: [{ code: "A", title: "Accuracy", questions: [{ code: "A1", title: "Till", star: true, ask: "Count this till float.", lookFors: [], redFlags: [] }, { code: "A2", title: "Other", ask: "Not starred", lookFors: [], redFlags: [] }] }] })],
    ))!.id;
    const at = new Date(Date.now() + 86_400_000);
    const iv = (await db.one<{ id: number }>(
      "insert into interviews (candidate_id, template_id, status, scheduled_at, mode, platform, location, kind) values ($1, $2, 'scheduled', $3, 'online', 'Google Meet', 'https://meet.example.com/abc', 'first') returning id",
      [cand, tpl, at],
    ))!.id;

    // the questions offered: the CV's first (with why, and the "not on the CV" one), then HR's list, then starred scorecard ones
    const offered = (await call("GET", `/api/interviews/${iv}/interviewer-link/questions`)).json!.questions as { text: string; source: string; why?: string }[];
    assert.deepEqual(offered.map((q) => q.source), ["cv", "cv", "cv", "list", "scorecard"]);
    assert.equal(offered[0]!.why, "Cash handling is the job");
    assert.ok(!offered.some((q) => q.text === "Not starred"));
    // made for an interviewer with the CV's questions and one of HR's own
    assert.equal((await call("POST", `/api/interviews/${iv}/interviewer-links`, { name: "X", questions: [] })).status, 400);
    const made = await call("POST", `/api/interviews/${iv}/interviewer-links`, {
      name: "Sipho Dlamini",
      questions: [...offered.filter((q) => q.source === "cv"), { text: "Tell me about a difficult customer.", source: "added" }],
      includeCv: true,
    });
    ok(made);
    assert.match(made.json!.link, /\/careers\/interview\/[A-Za-z0-9_-]{30,}$/);
    assert.match(made.json!.message, /Please help interview Lindiwe Khoza for the Retail Administrator position/);
    const token = made.json!.link.split("/").pop();

    // the interviewer: the profile and the interview, never the phone, email or address; the questions
    const page = await call("GET", `/api/careers/interview/${token}`, undefined, "");
    ok(page);
    const text = JSON.stringify(page.json);
    assert.equal(page.json!.candidate.name, "Lindiwe Khoza");
    assert.equal(page.json!.candidate.position, "Retail Administrator");
    assert.deepEqual(page.json!.candidate.toCheck, ["Six-month gap in 2023"]);
    assert.equal(page.json!.interview.online, true);
    assert.equal(page.json!.interview.place, "https://meet.example.com/abc");
    assert.ok(!/082 444|lindiwe@example/.test(text), "no contact details");
    assert.equal(page.json!.questions.length, 4);
    assert.ok((await db.one<{ opened_at: Date | null }>("select opened_at from interviewer_links where interview_id = $1", [iv]))!.opened_at, "opened noted");
    // progress saved as they go
    const qs = page.json!.questions as { id: string }[];
    ok(await call("PUT", `/api/careers/interview/${token}`, { sheet: { answers: { [qs[0]!.id]: { score: 4, notes: "Clear" }, [qs[1]!.id]: { score: 9 } } } }, ""));
    const draft = (await db.one<{ draft: { answers: Record<string, { score: number | null }> } }>("select draft from interviewer_links where interview_id = $1", [iv]))!.draft;
    assert.equal(draft.answers[qs[0]!.id]!.score, 4);
    assert.equal(draft.answers[qs[1]!.id], undefined, "a score outside 1–5 isn't kept");
    // sending: every question scored or marked not asked, and a recommendation
    const early = await call("POST", `/api/careers/interview/${token}`, { sheet: { answers: { [qs[0]!.id]: { score: 4 } } } }, "");
    assert.equal(early.status, 400);
    assert.match(early.json!.error, /^Score 3 questions \(or mark them not asked\)\. Choose your recommendation$/);
    const answers = { [qs[0]!.id]: { score: 4, notes: "Clear" }, [qs[1]!.id]: { score: 3, notes: "" }, [qs[2]!.id]: { score: 5, notes: "" } };
    const sent = await call("POST", `/api/careers/interview/${token}`, { sheet: { answers, recommendation: "Hire", comments: "Strong on cash", notAsked: [qs[3]!.id] } }, "");
    ok(sent);
    assert.deepEqual(sent.json!.total, { total: 80, scored: 3, of: 4 });
    assert.equal((await call("POST", `/api/careers/interview/${token}`, { sheet: { answers, recommendation: "Hire" } }, "")).status, 409, "sent once");
    // HR sees it beside the interview
    const links = (await call("GET", `/api/interviews/${iv}/interviewer-links`)).json!.links;
    assert.equal(links.length, 1);
    assert.equal(links[0].name, "Sipho Dlamini");
    assert.equal(links[0].result.recommendation, "Hire");
    assert.equal(links[0].total.total, 80);
    assert.deepEqual(links[0].result.notAsked, [qs[3]!.id], "the one not asked is said, not left unscored");
    assert.equal(links[0].link, undefined, "a link that came back isn't offered to share again");
    // a second link, stopped; then the interview cancelled stops any left
    const second = await call("POST", `/api/interviews/${iv}/interviewer-links`, { name: "Thabo Nkosi", questions: [{ text: "Why retail?", source: "added" }], includeCv: false });
    ok(second);
    const t2 = second.json!.link.split("/").pop();
    assert.equal((await call("GET", `/api/careers/interview/${t2}/cv`, undefined, "")).status, 404, "the CV left out");
    const id2 = (await call("GET", `/api/interviews/${iv}/interviewer-links`)).json!.links.find((l: { name: string }) => l.name === "Thabo Nkosi").id;
    ok(await call("POST", `/api/interviewer-links/${id2}/revoke`));
    assert.equal((await call("GET", `/api/careers/interview/${t2}`, undefined, "")).status, 410);
    assert.equal((await call("GET", "/api/careers/interview/not-a-real-token-at-all-123", undefined, "")).status, 404);
    const { revokeInterviewLinks } = await import("../src/routes/interviewerlinks.js");
    const third = (await call("POST", `/api/interviews/${iv}/interviewer-links`, { name: "Zanele", questions: [{ text: "Why retail?", source: "added" }] })).json!.link.split("/").pop();
    await revokeInterviewLinks(iv);
    assert.equal((await call("GET", `/api/careers/interview/${third}`, undefined, "")).status, 410);
    // anyone without a link, or a candidate anonymised (POPIA): nothing
    await db.q("update candidates set anonymised_at = now() where id = $1", [cand]);
    assert.equal((await call("GET", `/api/careers/interview/${token}`, undefined, "")).status, 404);
  });

  // the owner, 22 Nov 2026: "let them see the full scorecard with look-fors too … a brief … quick scannable points … the
  // AI's questions … I want them to be simultaneously integrated there … without asking the same question twice"
  test("the AI's questions open the scorecard and aren't offered twice; the interviewer link carries the full scorecard and a brief in points", async () => {
    const cand = (await db.one<{ id: number }>(
      `insert into candidates (first_name, last_name, vacancy_id, stage, details, ai_profile) values ('Musa', 'Ndlovu', $1, 'interview_scheduled', '{}', $2) returning id`,
      [
        ids.vac,
        JSON.stringify({
          summary: { overview: "x" },
          interviewQuestions: [{ question: "Walk me through a cash-up that didn't balance: what did you do, step by step?", why: "Cash handling is the job" }],
          cv: {
            totalYears: 4,
            employment: [{ title: "Cashier", employer: "Spar", from: "2022", to: "now" }, { title: "Packer", employer: "Shoprite", from: "2020", to: "2022" }],
            skills: ["Till", "Excel"],
            concerns: [{ point: "No stock control shown" }],
            interviewQuestions: [{ question: "Walk me through a cash-up that did not balance and what you did.", why: "Same as the summary's" }, { question: "What did you do between leaving Shoprite and joining Spar?", why: "Gap" }],
          },
        }),
      ],
    ))!.id;
    await db.q("insert into candidate_questions (candidate_id, text, source, position, expect) values ($1, 'Walk me through a cash-up that didn''t balance: what did you do, step by step?', 'ai', 1, $2)", [cand, JSON.stringify(["Recounts", "Tells the supervisor"])]);
    const tpl = (await db.one<{ id: number }>(
      "insert into interview_templates (role_slug, key, title, body) values ('retail-admin', 'ivl-card', 'Retail Administrator — Pack', $1) returning id",
      [
        JSON.stringify({
          title: "Retail Administrator — Pack",
          howToRun: ["Ask the starred first"],
          scoringScale: [{ score: 5, meaning: "Excellent" }, { score: 1, meaning: "Poor" }],
          probingGuide: [],
          consistencyChecks: [],
          knockoutRule: "Any knock-out is a decline",
          decisionRules: [{ min: 70, decision: "Hire" }, { min: 0, decision: "Decline" }],
          parts: [
            { code: "A", title: "Cash", tests: "cash", minutes: 10, points: 60, questions: [
              { code: "A1", title: "Cash-up", star: true, ask: "Walk me through your daily cash-up and what you do when the cash doesn't balance.", lookFors: [{ text: "Counts twice" }], redFlags: ["Hides it"] },
              { code: "A2", title: "Float", ask: "How do you set up a till float?", lookFors: [{ text: "Counts it" }, { text: "Signs for it" }], redFlags: [] },
            ] },
            { code: "B", title: "Integrity", tests: "honesty", minutes: 10, points: 40, questions: [{ code: "B1", title: "Theft", ask: "A colleague takes R50 from the till.", lookFors: [{ text: "Reports it" }], redFlags: [], knockout: "Covers for theft" }] },
          ],
        }),
      ],
    ))!.id;
    const iv = (await db.one<{ id: number }>("insert into interviews (candidate_id, template_id, status, scheduled_at, kind) values ($1, $2, 'scheduled', now() + interval '1 day', 'first') returning id", [cand, tpl]))!.id;
    // a newer reading: the AI's questions put into this interview's own scorecard (nobody has scored it)
    const { refreshCandidateQuestions } = await import("../src/routes/interviews.js");
    await refreshCandidateQuestions(cand, null);
    const body = (await db.one<{ body: { parts: { code: string; title: string; points: number; questions: { code: string; ask: string; lookFors: { text: string }[]; star?: boolean }[] }[] } }>(
      "select t.body from interviews i join interview_templates t on t.id = i.template_id where i.id = $1",
      [iv],
    ))!.body;
    assert.deepEqual(body.parts.map((p) => [p.code, p.title, p.points]), [["C", "From the CV", 14], ["A", "Cash", 52], ["B", "Integrity", 34]]);
    // the summary's question first, once (the CV's same one dropped), with the points to listen for; the gap one after
    assert.deepEqual(body.parts[0]!.questions.map((x) => [x.code, x.star, x.ask.slice(0, 24)]), [["C1", true, "Walk me through a cash-u"], ["C2", true, "What did you do between "]]);
    assert.deepEqual(body.parts[0]!.questions[0]!.lookFors.map((l) => l.text), ["Recounts", "Tells the supervisor"]);
    // the pack's cash-up question gives way (not asked twice); the knock-out stays
    assert.deepEqual(body.parts.find((p) => p.code === "A")!.questions.map((x) => x.code), ["A2"]);
    assert.deepEqual(body.parts.find((p) => p.code === "B")!.questions.map((x) => x.code), ["B1"]);
    // with AI on, the look-fors a question without any gets are written in (the one with HR's points keeps them)
    const { fillCandidateLookFors } = await import("../src/routes/interviews.js");
    const asked: string[][] = [];
    await fillCandidateLookFors(iv, null, { expect: async (_role, qs) => (asked.push(qs), qs.map(() => ["Names the dates", "Says what they did"])) });
    assert.deepEqual(asked, [["What did you do between leaving Shoprite and joining Spar?"]]);
    const filled = (await db.one<{ body: { parts: { questions: { lookFors: { text: string }[] }[] }[] } }>("select t.body from interviews i join interview_templates t on t.id = i.template_id where i.id = $1", [iv]))!.body;
    assert.deepEqual(filled.parts[0]!.questions.map((x) => x.lookFors.map((l) => l.text)), [["Recounts", "Tells the supervisor"], ["Names the dates", "Says what they did"]]);
    // "Questions to ask": what the scorecard asks isn't suggested again; on the list, it says so
    const drawer = (await call("GET", `/api/candidates/${cand}/questions`)).json!;
    assert.equal(drawer.questions[0].in_scorecard, true);
    assert.ok(!drawer.suggestions.cv.some((x: string) => /cash-up/i.test(x)), "not suggested again");
    assert.ok(drawer.suggestions.cv.some((x: string) => /between leaving Shoprite/.test(x)) === false, "the gap one is in the scorecard too");

    // the link: the AI's questions in the scorecard are marked, not ticked again; the full scorecard goes with it
    const offer = (await call("GET", `/api/interviews/${iv}/interviewer-link/questions`)).json!;
    assert.equal(offer.scorecard.questions, 4);
    assert.ok(offer.questions.filter((x: { source: string }) => x.source === "summary" || x.source === "cv").every((x: { inCard?: boolean }) => x.inCard));
    const made = await call("POST", `/api/interviews/${iv}/interviewer-links`, { name: "Sipho Dlamini", questions: [], includeScorecard: true });
    ok(made);
    const token = made.json!.link.split("/").pop();
    const page = (await call("GET", `/api/careers/interview/${token}`, undefined, "")).json!;
    assert.deepEqual(page.scorecard.parts.map((p: { code: string }) => p.code), ["C", "A", "B"]);
    assert.deepEqual(page.scorecard.parts[0].questions.map((x: { lookFors: unknown[] }) => x.lookFors.length), [2, 2]);
    assert.equal(page.scorecard.parts[0].questions[0].title, "Walk me through a cash-up that…");
    assert.ok(!("candidate" in page.scorecard.parts[0]), "how it was put together stays with HR");
    // the brief in points (AI off here: from the CV reading), never a paragraph
    assert.equal(page.brief.ai, false);
    assert.equal(page.brief.headline, "Cashier, Spar · 4 years' experience");
    assert.deepEqual(page.brief.points.map((p: { kind: string }) => p.kind), ["now", "before", "fact", "check"]);
    assert.ok(page.brief.points.every((p: { text: string }) => p.text.split(" ").length <= 15));
    // scored the panel's way: only ticks and boxes that exist are kept; the total and decision as the panel's
    ok(await call("PUT", `/api/careers/interview/${token}`, { sheet: { card: { C1: { score: 5, ticks: { 0: "U", 7: "U" } }, A2: { score: 4, redFlags: [3] }, B1: { score: 4, knockout: false }, ZZ: { score: 5 } } } }, ""));
    const draft = (await db.one<{ draft: { card: Record<string, unknown> } }>("select draft from interviewer_links where interview_id = $1", [iv]))!.draft;
    assert.deepEqual(draft.card, { C1: { score: 5, ticks: { 0: "U" } }, A2: { score: 4 }, B1: { score: 4 } });
    const sent = await call("POST", `/api/careers/interview/${token}`, { sheet: { card: draft.card, recommendation: "Hire" } }, "");
    ok(sent);
    assert.equal(sent.json!.card.decision, "Hire");
    const back = (await call("GET", `/api/interviews/${iv}/interviewer-links`)).json!.links[0];
    assert.equal(back.card.result.total, sent.json!.card.total);
    assert.deepEqual(back.card.parts.map((p: { code: string }) => p.code), ["C", "A", "B"]);
  });

  // an interview booked before the AI's questions went into scorecards (22 Nov 2026), or given a plain pack with Change
  // scorecard: they're put in the first time HR opens it or shares it, once, and never once it's scored
  test("an interview booked earlier gets the AI's questions when it's opened, once, and not after scoring", async () => {
    const cand = (await db.one<{ id: number }>(
      "insert into candidates (first_name, last_name, vacancy_id, stage, details) values ('Lindiwe', 'Mokoena', $1, 'interview_scheduled', '{}') returning id",
      [ids.vac],
    ))!.id;
    const pack = (await db.one<{ id: number }>(
      "insert into interview_templates (role_slug, key, title, body) values ('retail-admin', 'earlier-pack', 'Retail Administrator — Earlier', $1) returning id",
      [
        JSON.stringify({
          title: "Retail Administrator — Earlier",
          howToRun: [],
          scoringScale: [{ score: 5, meaning: "Excellent" }, { score: 1, meaning: "Poor" }],
          probingGuide: [],
          consistencyChecks: [],
          knockoutRule: "Any knock-out is a decline",
          decisionRules: [{ min: 70, decision: "Hire" }, { min: 0, decision: "Decline" }],
          parts: [
            { code: "A", title: "Stock", tests: "stock", minutes: 10, points: 100, questions: [
              { code: "A1", title: "Count", ask: "How do you run a stock count?", lookFors: [{ text: "Counts twice" }], redFlags: [] },
              { code: "A2", title: "Variance", ask: "What do you do when the count doesn't match the system?", lookFors: [{ text: "Recounts" }], redFlags: [] },
            ] },
          ],
        }),
      ],
    ))!.id;
    // booked on the plain pack; the CV is read afterwards (as before this release, nothing put it in)
    const iv = (await db.one<{ id: number }>("insert into interviews (candidate_id, template_id, status, scheduled_at, kind) values ($1, $2, 'scheduled', now() + interval '1 day', 'first') returning id", [cand, pack]))!.id;
    await db.q("update candidates set ai_profile = $2 where id = $1", [
      cand,
      JSON.stringify({ cv: { interviewQuestions: [{ question: "Tell me about the gap between 2021 and 2023 on your CV.", why: "Gap" }] } }),
    ]);
    const parts = async () => (await db.one<{ template_id: number; body: { parts: { code: string; title: string; points: number }[] } }>(
      "select i.template_id, t.body from interviews i join interview_templates t on t.id = i.template_id where i.id = $1",
      [iv],
    ))!;
    // HR opens it: the AI's question opens the scorecard, still out of 100
    const opened = (await call("GET", `/api/interviews/${iv}`)).json!.interview;
    assert.deepEqual(opened.template.parts.map((p: { code: string; title: string; points: number }) => [p.code, p.title, p.points]), [["C", "From the CV", 7], ["A", "Stock", 93]]);
    const first = await parts();
    // opened again, or shared: the same scorecard, not put in twice
    ok(await call("GET", `/api/interviews/${iv}`));
    const offer = (await call("GET", `/api/interviews/${iv}/interviewer-link/questions`)).json!;
    assert.equal((await parts()).template_id, first.template_id);
    assert.equal(offer.scorecard.questions, 3);
    assert.ok(offer.questions.filter((x: { source: string }) => x.source === "cv").every((x: { inCard?: boolean }) => x.inCard));
    // Change scorecard to the plain pack: the AI's question goes back in
    ok(await call("POST", `/api/interviews/${iv}/scorecard`, { templateId: pack }));
    assert.deepEqual((await parts()).body.parts.map((p) => p.code), ["C", "A"]);
    // once scored, a newer reading never changes it
    const scored = await parts();
    await db.q("update interviews set scores = $2 where id = $1", [iv, JSON.stringify({ A1: { score: 4 } })]);
    await db.q("update candidates set ai_profile = $2 where id = $1", [
      cand,
      JSON.stringify({ cv: { interviewQuestions: [{ question: "Why did you leave your last job after only four months there?", why: "Short stay" }] } }),
    ]);
    ok(await call("GET", `/api/interviews/${iv}`));
    assert.equal((await parts()).template_id, scored.template_id);
    // a candidate with no reading: the pack as it is
    const plain = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, vacancy_id, stage, details) values ('Ayanda', 'Zulu', $1, 'interview_scheduled', '{}') returning id", [ids.vac]))!.id;
    const iv2 = (await db.one<{ id: number }>("insert into interviews (candidate_id, template_id, status, scheduled_at, kind) values ($1, $2, 'scheduled', now() + interval '1 day', 'first') returning id", [plain, pack]))!.id;
    assert.equal((await call("GET", `/api/interviews/${iv2}`)).json!.interview.template_id, pack);
  });

  // D21 (the owner, 22 Nov 2026, asked about the hires before 16 Nov 2026 whose documents were copied: "remove them")
  test("the second copies made on hire before 16 Nov 2026 go; whatever pointed at them keeps its file", async () => {
    const cand = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, vacancy_id, stage, details) values ('Nomvula', 'Dube', $1, 'hired', '{}') returning id", [ids.vac]))!.id;
    const emp = (await db.one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title, candidate_id) values ('D21-1', 'Nomvula', 'Dube', 'Retail Administrator', $1) returning id", [cand]))!.id;
    const doc = async (owner: "candidate" | "employee", id: number, category: string, filename: string, bytes: string) =>
      (await db.one<{ id: number }>(
        "insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ($1, $2, $3, $4, 'application/pdf', $5, $6) returning id",
        [owner, id, category, filename, Buffer.byteLength(bytes), Buffer.from(bytes)],
      ))!.id;
    // as the hire did before 16 Nov 2026: the same file on both sides
    const cvC = await doc("candidate", cand, "cv", "cv.pdf", "the CV");
    const cvE = await doc("employee", emp, "cv", "cv.pdf", "the CV");
    const offerC = await doc("candidate", cand, "letter", "Offer.pdf", "the offer");
    const offerE = await doc("employee", emp, "letter", "Offer.pdf", "the offer");
    const idC = await doc("candidate", cand, "id", "id.pdf", "the ID");
    const idE = await doc("employee", emp, "id", "id.pdf", "the ID");
    // one a contract points at: contracts never change, so it stays
    const ctC = await doc("candidate", cand, "contract", "Contract.pdf", "the contract");
    await doc("employee", emp, "contract", "Contract.pdf", "the contract");
    await db.q("insert into employment_contracts (employee_id, title, status, version, document_id) values ($1, 'Contract of employment', 'draft', 1, $2)", [emp, ctC]);
    // only on the candidate's side: the only copy, stays; the same name with a different file isn't a copy
    const onlyC = await doc("candidate", cand, "other", "reference.pdf", "only here");
    const formC = await doc("candidate", cand, "payroll", "form.pdf", "first answers");
    await doc("employee", emp, "payroll", "form.pdf", "answers corrected later");
    // someone not hired with the same file: untouched
    const other = (await db.one<{ id: number }>("insert into candidates (first_name, last_name, vacancy_id, stage, details) values ('Sizwe', 'Khumalo', $1, 'applied', '{}') returning id", [ids.vac]))!.id;
    const otherCv = await doc("candidate", other, "cv", "cv.pdf", "the CV");
    // what pointed at the candidate's copies
    const letter = (await db.one<{ id: number }>("insert into generated_letters (owner_type, owner_id, template_key, title, document_id, family_id) values ('candidate', $1, 'offer', 'Offer of employment', $2, 0) returning id", [cand, offerC]))!.id;
    const request = (await db.one<{ id: number }>("insert into candidate_requests (candidate_id, rid, document_id) values ($1, 'd21-request', $2) returning id", [cand, idC]))!.id;

    const run = () => db.q(`begin;\n${fs.readFileSync(new URL("../migrations/067_remove_hire_copies.sql", import.meta.url), "utf8")}\ncommit;`);
    await run();
    const left = (await db.q<{ id: number }>("select id from documents where id = any($1)", [[cvC, offerC, idC, ctC, onlyC, formC, otherCv, cvE, offerE, idE]])).rows.map((r) => r.id).sort((a, b) => a - b);
    assert.deepEqual(left, [ctC, onlyC, formC, otherCv, cvE, offerE, idE].sort((a, b) => a - b));
    // the employee file's copies show on the candidate page; the letter and the request keep their file
    assert.deepEqual((await db.q<{ id: number }>("select id from documents where from_candidate = $1 order by id", [cand])).rows.map((r) => r.id), [cvE, offerE, idE]);
    assert.equal((await db.one<{ document_id: number }>("select document_id from generated_letters where id = $1", [letter]))!.document_id, offerE);
    assert.equal((await db.one<{ document_id: number }>("select document_id from candidate_requests where id = $1", [request]))!.document_id, idE);
    // each removal in the audit log, with the copy kept
    const logged = (await db.q<{ detail: { documentId: number; keptOnEmployeeFile: number } }>("select detail from audit_log where action = 'document.deleted' and entity = 'candidate' and entity_id = $1 order by (detail->>'documentId')::int", [String(cand)])).rows;
    assert.deepEqual(logged.map((r) => [r.detail.documentId, r.detail.keptOnEmployeeFile]), [[cvC, cvE], [offerC, offerE], [idC, idE]]);
    // the candidate page: each of theirs once (the form corrected later on the employee file isn't theirs)
    const page = (await call("GET", `/api/candidates/${cand}`)).json!;
    const names = (page.documents as { id: number; filename: string; category: string }[]).map((d) => `${d.category}:${d.filename}:${d.id}`).sort();
    assert.deepEqual(names, [`contract:Contract.pdf:${ctC}`, `cv:cv.pdf:${cvE}`, `id:id.pdf:${idE}`, `letter:Offer.pdf:${offerE}`, `other:reference.pdf:${onlyC}`, `payroll:form.pdf:${formC}`].sort());
    // run again: nothing more goes
    await run();
    assert.equal((await db.q("select 1 from documents where id = any($1)", [[ctC, onlyC, formC, otherCv, cvE, offerE, idE]])).rowCount, 7);
  });

  // the owner, 23 Nov 2026 (automation release 2): the offer moves the stages by itself; the hire is filled from it;
  // details now, the contract pack once the probation is confirmed; documents not signed are chased; CV referees
  test("offer to hire: the stages move with the offer, the hire is filled from it, the contract pack, unsigned links chased, the CV's referees", async () => {
    const { seedTemplates } = await import("../src/routes/team.js");
    await seedTemplates();
    const role = (await db.one<{ id: number }>("select id from job_roles where slug = 'driver'"))?.id ?? null;
    const cid = (await db.one<{ id: number }>(
      "insert into candidates (first_name, last_name, phone, email, vacancy_id, role_id, stage, details) values ('Thabo', 'Ndlovu', '083 222 1111', 'thabo@example.com', $1, $2, 'selected', '{}') returning id",
      [ids.vac, role],
    ))!.id;
    const stage = async () => (await db.one<{ stage: string }>("select stage from candidates where id = $1", [cid]))!.stage;
    const vals = (await call("GET", `/api/candidates/${cid}/letter-values`)).json!.values as Record<string, string>;
    const gen = await fetch(`${base}/api/letters/generate`, {
      method: "POST",
      headers: { cookie: jar, "content-type": "application/json" },
      body: JSON.stringify({
        templateKey: "probation-day-to-day",
        candidateId: cid,
        values: { ...vals, Position: "Driver", "Start date": "1 December 2026", "Review date": "12 December 2026", "Monthly salary": "6,500.00", Duties: "## Driving\ndelivering on schedule\nchecking the vehicle each morning" },
        saveToFile: true,
      }),
    });
    assert.equal(gen.status, 200);
    const letterId = Number(gen.headers.get("x-letter-id"));
    // sent for signing: Offer sent, by itself; the signed copy filed: Offer accepted
    const link = "https://puriflow-forms.onrender.com/?r=offer1xx#k=abcdefghijklmnopqrstuvwxyz012345";
    ok(await call("POST", "/api/signing", { candidateId: cid, items: [{ kind: "letter", refId: letterId, title: "Day-to-Day Probation Agreement", rid: "offer-1", linkId: "link-offer-1", link }] }));
    assert.equal(await stage(), "offer_sent");
    const m = (await call("POST", "/api/signing/match", { rids: ["offer-1"] })).json!.items[0];
    const fd = new FormData();
    fd.append("file", new Blob([PDF], { type: "application/pdf" }), "signed.pdf");
    ok(await call("POST", `/api/signing/${m.id}/file`, fd));
    assert.equal(await stage(), "offer_accepted");
    const hist = (await db.q<{ to_stage: string; automatic: boolean }>("select to_stage, automatic from candidate_stage_history where candidate_id = $1 order by id", [cid])).rows;
    assert.deepEqual(hist.slice(-2).map((h) => [h.to_stage, h.automatic]), [["offer_sent", true], ["offer_accepted", true]]);
    // the hire starts from the agreement: start date, salary, position and the probation's last day
    const d = (await call("GET", `/api/candidates/${cid}/hire-defaults`)).json!;
    assert.deepEqual([d.startDate, d.salary, d.position, d.probationEndDate], ["2026-12-01", 6500, "Driver", "2026-12-12"]);
    const hired = await call("POST", `/api/candidates/${cid}/hire`, { startDate: d.startDate, salary: d.salary, position: d.position, probationEndDate: d.probationEndDate });
    ok(hired);
    const eid = hired.json!.id as number;
    const e = (await db.one<{ job_title: string; probation_end_date: string; start_date: string }>("select job_title, probation_end_date::text, start_date::text from employees where id = $1", [eid]))!;
    assert.deepEqual([e.job_title, e.probation_end_date, e.start_date], ["Driver", "2026-12-12", "2026-12-01"]);
    // confirmed: the contract pack is made ready: the hire's draft contract, a Letter of Employment, a D&R draft from
    // the duties in their probation agreement; asked again, nothing is made twice
    // (the app registers its HR forms at start-up)
    const { registerHrForms } = await import("../src/hrforms/kinds.js");
    registerHrForms();
    const pack = (await call("POST", `/api/employees/${eid}/contract-pack`, {})).json!;
    assert.equal(pack.contractId, hired.json!.contractId);
    assert.ok(pack.letterId > 0 && pack.dutiesDraftId > 0 && pack.dutiesFinal === false);
    const dr = await db.one<{ data_enc: string; status: string }>("select data_enc, status from hr_documents where id = $1", [pack.dutiesDraftId]);
    assert.deepEqual(crypto.unseal<{ sections: { title: string }[] }>(dr!.data_enc)!.sections.map((x) => x.title), ["delivering on schedule", "checking the vehicle each morning"]);
    const again = (await call("POST", `/api/employees/${eid}/contract-pack`, {})).json!;
    assert.deepEqual([again.contractId, again.letterId, again.dutiesDraftId], [pack.contractId, pack.letterId, pack.dutiesDraftId]);
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from generated_letters where owner_type = 'employee' and owner_id = $1 and template_key = 'letter-of-employment'", [eid]))!.n, 1);
    // a document not signed after three days is chased; once its copy is filed, it isn't
    const { unsignedReminders } = await import("../src/routes/people.js");
    await db.q(
      "insert into signing_items (employee_id, kind, ref_id, title, rid, sent_at, expires_at) values ($1, 'letter', $2, 'Letter of Employment', 'chase-1', now() - interval '4 days', now() + interval '3 days')",
      [eid, pack.letterId],
    );
    const chase = (await unsignedReminders(true)).find((r) => r.employeeId === eid)!;
    assert.deepEqual([chase.title, chase.action, chase.link, chase.tone], ["Thabo Ndlovu: a document not signed yet", "Send again", `/team/${eid}?sign=1&again=1`, "warn"]);
    await db.q("update signing_items set expires_at = now() - interval '1 day' where rid = 'chase-1'");
    assert.match((await unsignedReminders(true)).find((r) => r.employeeId === eid)!.title, /the link ran out/);
    await db.q("update signing_items set filed_at = now() where rid = 'chase-1'");
    assert.ok(!(await unsignedReminders(true)).some((r) => r.employeeId === eid));
    // the referees the CV gives: offered until added, never added by themselves
    const c2 = (await db.one<{ id: number }>(
      "insert into candidates (first_name, last_name, vacancy_id, stage, details, ai_profile) values ('Ref', 'Erees', $1, 'interview_scheduled', '{}', $2) returning id",
      [ids.vac, JSON.stringify({ cv: { referees: [{ name: "Mary Khumalo", company: "Spar", relationship: "Store manager", phone: "082 111 2222", email: null }, { name: "No Contact", company: null, relationship: null, phone: null, email: null }] } })],
    ))!.id;
    const offered = (await call("GET", `/api/candidates/${c2}/cv-referees`)).json!.referees;
    assert.deepEqual(offered.map((r: { name: string }) => r.name), ["Mary Khumalo"], "one with a way to reach them");
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from reference_checks where candidate_id = $1", [c2]))!.n, 0);
    ok(await call("POST", `/api/candidates/${c2}/references`, { refereeName: "Mary Khumalo", refereeCompany: "Spar", relationship: "Store manager", phone: "082 111 2222" }));
    assert.deepEqual((await call("GET", `/api/candidates/${c2}/cv-referees`)).json!.referees, []);
  });

  test("the hiring report answers for each period", async () => {
    const r = await call("GET", "/api/reports/hiring?days=90");
    ok(r);
    assert.equal(r.json!.totals.applications >= 2, true);
    assert.equal(r.json!.regretsOwed, 0);
    assert.ok(r.json!.sources.some((s: { source: string }) => s.source === "Careers page"));
    assert.equal((await call("GET", "/api/reports/hiring?days=7")).status, 400);
  });
});
