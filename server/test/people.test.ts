// Release 2 (the owner, 5 Nov 2026): the onboarding checklist, the probation tracker and its review form, the reminders
// (expiring licences and permits, fixed-term contracts, SARS and Compensation Fund dates) and payslips from the payroll
// figures. Run: npm test. The database part runs only when PEOPLE_TEST_DATABASE_URL points at a scratch database whose
// name ends in _test (it is wiped); otherwise it is skipped.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  OFFBOARDING,
  ONBOARDING,
  addDays,
  inOffboarding,
  offboardingReminders,
  offboardingStatus,
  businessDayOnOrBefore,
  emp201Due,
  onboardingStatus,
  payrollReminders,
  peopleReminders,
  probationStatus,
  sortReminders,
  type OnboardingFacts,
  type PersonFacts,
} from "../../shared/people.js";
import { HR_FORMS } from "../../shared/hrforms.js";
import { payDate, payslipModel, payslipProblem } from "../src/team/payslips.js";
import { renderPdf } from "../src/docs/pdf.js";
import { DEFAULT_LETTERHEAD } from "../src/docs/letterhead.js";
import { saToday } from "../../shared/sa-time.js";
import { jarOf } from "./cookies.js";
import { fakeSmtp, testCertificate } from "./fake-smtp.js";

const SETTINGS = { uifCeiling: 17712, uifRate: 0.01, sdlEnabled: false, sdlRate: 0.01 };

async function pdfText(pdf: Buffer) {
  const doc = await getDocument({ data: new Uint8Array(pdf), isEvalSupported: false, useSystemFonts: false, disableFontFace: true }).promise;
  let out = "";
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    out += tc.items.map((it) => ("str" in it ? it.str : "")).join(" ") + "\n";
  }
  return out.replace(/\s+/g, " ");
}

describe("SARS dates", () => {
  test("EMP201 is due on the 7th, or the working day before when that's a weekend or public holiday", () => {
    assert.equal(emp201Due("2026-10"), "2026-11-06", "7 November 2026 is a Saturday");
    assert.equal(emp201Due("2026-11"), "2026-12-07", "a Monday");
    assert.equal(emp201Due("2026-12"), "2027-01-07", "into the next year");
    assert.equal(emp201Due("2023-03"), "2023-04-06", "7 April 2023 was Good Friday");
    assert.equal(businessDayOnOrBefore("2026-12-26"), "2026-12-24", "Day of Goodwill (Saturday) and Christmas back to Thursday");
  });

  test("the reminders: EMP201 in its first week, the reconciliation and Return of Earnings windows", () => {
    const nov = payrollReminders({ today: "2026-11-05", payrollLastMonth: true, sdl: false, issuedLastMonth: { issued: 3, of: 5 } });
    const emp201 = nov.find((r) => r.kind === "emp201")!;
    assert.equal(emp201.due, "2026-11-06");
    assert.match(emp201.title, /EMP201 for October 2026 due tomorrow/);
    assert.match(emp201.detail!, /^PAYE and UIF to SARS/);
    assert.ok(emp201.canMarkDone);
    assert.match(nov.find((r) => r.kind === "payslips")!.title, /Payslips for October 2026: 2 not issued/);
    assert.equal(payrollReminders({ today: "2026-11-05", payrollLastMonth: false, sdl: false, issuedLastMonth: null }).length, 0, "no pay last month: no EMP201");
    assert.equal(payrollReminders({ today: "2026-11-20", payrollLastMonth: true, sdl: false, issuedLastMonth: null }).length, 0, "after mid-month it's gone");
    const may = payrollReminders({ today: "2027-05-20", payrollLastMonth: false, sdl: true, issuedLastMonth: null }).map((r) => r.kind);
    assert.deepEqual(may.sort(), ["coida", "emp501"]);
    const oct = payrollReminders({ today: "2026-10-01", payrollLastMonth: false, sdl: false, issuedLastMonth: null });
    assert.match(oct[0]!.title, /EMP501 interim reconciliation \(March to August 2026\)/);
  });

  test("pay day: the last working day of the month, or the day the file gives", () => {
    assert.equal(payDate("2026-11", "last working day"), "2026-11-30");
    assert.equal(payDate("2026-10", "last working day"), "2026-10-30", "31 October 2026 is a Saturday");
    assert.equal(payDate("2026-02", "30th"), "2026-02-28");
    assert.equal(payDate("2026-11", "when the client pays"), null);
  });
});

describe("probation", () => {
  const T = "2026-11-05";
  test("on probation, a review due from two weeks before the last day, overdue after it", () => {
    assert.equal(probationStatus("2026-12-31", [], T)!.state, "on");
    const due = probationStatus("2026-11-12", [], T)!;
    assert.deepEqual([due.state, due.daysLeft], ["due", 7]);
    assert.equal(probationStatus("2026-11-01", [], T)!.state, "overdue");
    assert.equal(probationStatus(null, [], T), null, "no probation");
  });
  test("a final Probation Review decides it; an extension moves the last day", () => {
    assert.equal(probationStatus("2026-11-01", [{ outcome: "Confirmed in the position", finalisedAt: "2026-10-30T10:00:00Z" }], T)!.state, "confirmed");
    assert.equal(probationStatus("2026-11-01", [{ outcome: "Not confirmed: employment ends", finalisedAt: "2026-10-30T10:00:00Z" }], T)!.state, "not_confirmed");
    const ext = probationStatus("2026-11-01", [{ outcome: "Probation extended", extendedTo: "2027-01-31", finalisedAt: "2026-10-30T10:00:00Z" }], T)!;
    assert.deepEqual([ext.state, ext.lastDay, "extended" in ext && ext.extended], ["on", "2027-01-31", true]);
    // the latest decides: extended, then confirmed
    assert.equal(
      probationStatus("2026-11-01", [{ outcome: "Probation extended", extendedTo: "2027-01-31", finalisedAt: "2026-10-30T10:00:00Z" }, { outcome: "Confirmed in the position", finalisedAt: "2027-01-20T10:00:00Z" }], T)!.state,
      "confirmed",
    );
  });
  test("the Probation Review form: outcome, extension date and the fairness rule", () => {
    const def = HR_FORMS.find((f) => f.kind === "probation_review")!;
    assert.ok(def, "a form in Warnings & forms");
    assert.equal(def.group, "Duties & performance");
    const keys = def.fields.map((f) => f.key);
    for (const k of ["periodFrom", "periodTo", "signatoryId", "performance", "outcome", "extendedTo", "reasons", "employeeComments"]) assert.ok(keys.includes(k), k);
    const notice = def.fields.find((f) => f.type === "notice") as { text: string };
    assert.match(notice.text, /Code of Good Practice: Dismissal, item 8/);
  });
});

describe("onboarding and reminders", () => {
  const facts: OnboardingFacts = { contractSigned: true, dutiesFinal: false, idCopy: true, taxNumber: false, bankDetails: true, emergencyContact: true, onPayroll: true, academy: false, undertaking: false };
  test("the file ticks what it shows; HR ticks the rest", () => {
    const s = onboardingStatus(facts, [{ item: "uif", done_at: "2026-11-03T08:00:00Z", by_name: "Lwazi N" }]);
    assert.equal(s.total, ONBOARDING.length);
    // payroll is HR's own tick now (a salary on the file doesn't mean they're on the payroll): 5 from the file + UIF
    assert.equal(s.done, 5);
    assert.equal(s.items.find((i) => i.key === "uif")!.by, "Lwazi N");
    // a tick on an automatic item counts for nothing
    assert.equal(onboardingStatus(facts, [{ item: "tax", done_at: "2026-11-03T08:00:00Z", by_name: null }]).items.find((i) => i.key === "tax")!.done, false);
  });

  test("the payroll step ticks itself once they're on a pay run (the owner, 23 Nov 2026: \"Payroll tick from Pay\")", () => {
    const payroll = (f: OnboardingFacts, ticks: Parameters<typeof onboardingStatus>[1] = []) => onboardingStatus(f, ticks).items.find((i) => i.key === "payroll")!.done;
    assert.equal(payroll(facts), false, "a salary on the file isn't the payroll");
    assert.equal(payroll({ ...facts, onPayRun: true }), true, "pay entered for a month");
    assert.equal(payroll(facts, [{ item: "payroll", done_at: "2026-11-03T08:00:00Z", by_name: null }]), true, "or HR ticks it");
  });

  test("leaving: final pay, the payslip and the Certificate of Service tick themselves; on notice and for 60 days after; a reminder until done", () => {
    const none = { finalPay: false, finalPayslip: false, certificate: false };
    const s = offboardingStatus({ ...none, finalPay: true }, [
      { item: "off_property", done_at: "2026-11-20T08:00:00Z", by_name: "Lwazi N" },
      { item: "off_certificate", done_at: "2026-11-20T08:00:00Z", by_name: null },
    ]);
    assert.equal(s.total, OFFBOARDING.length);
    assert.deepEqual(s.items.filter((i) => i.done).map((i) => i.key), ["off_final_pay", "off_property"], "a tick on an automatic step counts for nothing");
    assert.ok(OFFBOARDING.every((i) => i.key.startsWith("off_")), "kept apart from onboarding's ticks");
    assert.equal(inOffboarding("notice", "2026-12-31", "2026-11-24"), true);
    assert.equal(inOffboarding("left", "2026-09-25", "2026-11-24"), true, "60 days after");
    assert.equal(inOffboarding("left", "2026-09-24", "2026-11-24"), false, "61 days");
    assert.equal(inOffboarding("active", null, "2026-11-24"), false);
    const rs = offboardingReminders(
      [
        { employeeId: 7, name: "Thabo Ndlovu", status: "left", endDate: "2026-11-20", done: 2, total: 6 },
        { employeeId: 8, name: "Ayanda Zulu", status: "notice", endDate: "2026-12-05", done: 0, total: 6 },
        { employeeId: 9, name: "Done Already", status: "left", endDate: "2026-11-20", done: 6, total: 6 },
      ],
      "2026-11-24",
    );
    assert.deepEqual(
      rs.map((r) => [r.title, r.tone, r.link]),
      [
        ["Thabo Ndlovu: leaving checklist 2 of 6", "warn", "/team/7"],
        ["Ayanda Zulu: leaving checklist 0 of 6", "info", "/team/8"],
      ],
    );
  });

  test("people reminders: probation, fixed-term, a driver's licence, onboarding, expiring permits; most urgent first", () => {
    const T = "2026-11-05";
    const base: PersonFacts = { id: 1, name: "Sipho Dlamini", jobTitle: "Delivery Driver", startDate: "2026-08-10", contractType: "fixed_term", contractEndDate: "2026-11-30", probationLastDay: "2026-11-09", probationReviews: [], onboarding: { done: 9, total: 12 }, hasLicence: false };
    const rs = sortReminders(
      peopleReminders([base], [{ employeeId: 2, name: "Ama Mensah", documentId: 9, category: "work_permit", label: "Work permit", expiresOn: "2026-11-01" }], T),
    );
    const kinds = rs.map((r) => r.kind);
    assert.deepEqual(kinds.slice(0, 1), ["expiry"], "an expired work permit comes first");
    for (const k of ["probation", "fixed_term", "missing_licence", "onboarding"]) assert.ok(kinds.includes(k as never), k);
    assert.match(rs.find((r) => r.kind === "expiry")!.detail!, /may not work without a valid permit/);
    assert.match(rs.find((r) => r.kind === "probation")!.title, /probation ends in 4 days/);
    assert.equal(rs.find((r) => r.kind === "probation")!.link, "/hr-documents/new?kind=probation_review&employee=1");
    assert.match(rs.find((r) => r.kind === "fixed_term")!.title, /fixed-term contract ends in 25 days/);
    // far off or done: nothing
    const later = peopleReminders([{ ...base, jobTitle: "Retail Administrator", contractType: "permanent", probationLastDay: "2027-02-01", startDate: "2026-01-05" }], [{ employeeId: 2, name: "A", documentId: 9, category: "licence", label: "Driver's licence", expiresOn: addDays(T, 90) }], T);
    assert.equal(later.length, 0);
    // decided that employment ends, but the file says they still work here (the owner, 23 Nov 2026): one button
    const notConfirmed = peopleReminders([{ ...base, probationReviews: [{ outcome: "Not confirmed: employment ends", finalisedAt: "2026-11-04T10:00:00Z" }], status: "active" }], [], T);
    const end = notConfirmed.find((r) => r.kind === "ending")!;
    assert.deepEqual([end.title, end.action, end.link], ["Sipho Dlamini: probation not confirmed, still on file as working", "End employment", "/team/1?end=1&why=probation"]);
    const dismissed = peopleReminders([{ ...base, dismissal: { date: "2026-11-03" }, status: "active" }], [], T).find((r) => r.kind === "ending")!;
    assert.equal(dismissed.link, "/team/1?end=1&why=dismissal&date=2026-11-03");
    // on notice already (the end is being handled): no reminder
    assert.ok(!peopleReminders([{ ...base, dismissal: { date: "2026-11-03" }, status: "notice" }], [], T).some((r) => r.kind === "ending"));
  });

  test("notice in law (BCEA s37): one week in the first six months, two up to a year, four after", async () => {
    const { noticeWeeks } = await import("../../shared/team.js");
    assert.deepEqual(
      [noticeWeeks("2026-06-01", "2026-11-30"), noticeWeeks("2026-05-01", "2026-11-30"), noticeWeeks("2025-12-01", "2026-11-30"), noticeWeeks("2025-11-30", "2026-11-30"), noticeWeeks(null, "2026-11-30")],
      [1, 2, 2, 4, 1],
    );
  });
});

describe("payslips", () => {
  const e = {
    first_name: "Joy",
    last_name: "Masilela",
    employee_no: "PF-007",
    job_title: "Retail Administrator",
    department: null,
    branch: "Ferndale",
    start_date: "2026-11-12",
    end_date: null,
    salary: 8500,
    working_hours: "Mon–Fri 08:00–17:00, Sat 08:00–13:00",
    weekly_hours: "45 hours per week, excluding meal intervals",
    days_per_week: 6,
    pay_day: "last working day",
  };
  const f = { basic: 5380.32, overtime: 300, overtimeHours: 4, paye: 0, uifEmployee: 53.8, other: [{ label: "Uniform", amount: 150 }] };

  test("only figures that add up make a payslip", () => {
    assert.equal(payslipProblem(f, SETTINGS), null);
    assert.match(payslipProblem(null, SETTINGS)!, /No pay entered/);
    assert.match(payslipProblem({ ...f, netAccountant: 1000 }, SETTINGS)!, /differs from these figures/);
    assert.match(payslipProblem({ basic: 0, paye: 0, uifEmployee: 0 }, SETTINGS)!, /No earnings/);
  });

  test("what the BCEA (s33) asks for is on it, in the house style", async () => {
    const pdf = await renderPdf(payslipModel({ letterhead: DEFAULT_LETTERHEAD, period: "2026-11", e, f, settings: SETTINGS, annualLeave: 1.5 }));
    const text = await pdfText(pdf);
    for (const want of [
      /Demo Water Company \(Pty\) Ltd t\/a Puriflow/, // employer
      /1 Example Street, Johannesburg/, // employer's address
      /Joy Masilela/, // employee
      /Retail Administrator/, // occupation
      /12 November 2026 to 30 November 2026/, // period (from the first working day)
      /Basic salary \(pro rata: 119 of 188 hours\) R 5 380,32/,
      /Overtime \(4 hours\)/,
      /Income tax \(PAYE\)/,
      /Unemployment Insurance Fund \(UIF, 1%\)/,
      /Uniform/, // each deduction and what it is for
      /Totals R 5 680,32 R 203,80/,
      /Amount paid to you R 5 476,52/, // the actual amount paid
      /Ordinary hourly rate/, // the rate, since overtime was paid
      /Annual leave available 1.5 days/,
      /Paid 30 November 2026/,
      /UIF paid by Puriflow \(1%\)/,
      /Confidential/,
    ])
      assert.match(text, want);
    const doc = await getDocument({ data: new Uint8Array(pdf), isEvalSupported: false, useSystemFonts: false, disableFontFace: true }).promise;
    assert.equal(doc.numPages, 1, "one page");
  });
});

// ---------------------------------------------------------------- with a database

const DB_URL = process.env.PEOPLE_TEST_DATABASE_URL ?? "";
const dbReady = /_test(\?|$)/.test(DB_URL);
const cert = testCertificate();
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

describe("people, end to end", { skip: dbReady ? (cert ? false : "openssl isn't installed") : "set PEOPLE_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let base = "";
  let server: import("node:http").Server;
  let db: typeof import("../src/db.js");
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let crypto: typeof import("../src/crypto.js");
  const ids: Record<string, number> = {};
  let jar = "";
  const PASSWORD = "Pass12345word";
  const today = saToday();
  const thisMonth = today.slice(0, 7);

  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { cookie: jar, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = r.headers.get("content-type") ?? "";
    if (type.includes("pdf")) return { status: r.status, json: null, pdf: Buffer.from(await r.arrayBuffer()) };
    const text = await r.text();
    let json: Record<string, any> | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: r.status, json, pdf: null };
  };
  const ok = (r: { status: number; json: unknown }) => assert.equal(r.status, 200, JSON.stringify(r.json));

  before(async () => {
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    smtp = await fakeSmtp({ tlsFromStart: true, key: cert!.key, cert: cert!.cert });
    Object.assign(process.env, { SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port), SMTP_SECURE: "true", SMTP_USER: "careers@puriflow.test", SMTP_PASSWORD: "not-a-real-password", SMTP_FROM: "careers@puriflow.test" });
    const { config } = await import("../src/config.js");
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    await db.connect();
    crypto = await import("../src/crypto.js");
    (await import("../src/email.js")).trustTestCertificate(cert!.cert);
    const { sessionMiddleware, hashPassword, requireUser } = await import("../src/auth.js");
    const { errorHandler } = await import("../src/http.js");
    const { authRouter } = await import("../src/routes/auth.js");
    const { teamRouter } = await import("../src/routes/team.js");
    const { documentsRouter } = await import("../src/documents.js");
    const { peopleRouter } = await import("../src/routes/people.js");
    const { signingRouter } = await import("../src/routes/signing.js");
    const { companyFormsRouter } = await import("../src/routes/companyforms.js");
    const { contractsRouter } = await import("../src/routes/contracts.js");
    const { docRequestsRouter, uploadLinkRouter } = await import("../src/routes/docrequests.js");
    const { versionsRouter } = await import("../src/docs/versionroutes.js");
    const { probationEndRouter } = await import("../src/routes/probationend.js");
    const { detailsIntakeRouter, detailsPublicRouter } = await import("../src/routes/detailsintake.js");
    const app = express();
    app.use(express.json());
    app.use(sessionMiddleware);
    app.use("/api/auth", authRouter);
    app.use("/api/documents", requireUser, documentsRouter);
    app.use("/api", teamRouter);
    app.use("/api", peopleRouter);
    app.use("/api", signingRouter);
    app.use("/api", companyFormsRouter);
    app.use("/api", contractsRouter);
    app.use("/api", docRequestsRouter);
    app.use("/api", versionsRouter);
    app.use("/api", probationEndRouter);
    app.use("/api", detailsIntakeRouter);
    app.use("/api/careers/details", detailsPublicRouter);
    app.use("/api/careers/upload", uploadLinkRouter);
    app.use(errorHandler);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await db.q("insert into users (email, name, role, password_hash) values ('director@puriflow.test', 'Lwazi Nxumalo', 'director', $1)", [await hashPassword(PASSWORD)]);
    const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "director@puriflow.test", password: PASSWORD }) });
    assert.equal(r.status, 200);
    jar = jarOf(r);
    ok(await call("POST", "/api/auth/unlock", { password: PASSWORD }));
    // a new driver: started 40 days ago, three months' probation ending in 10 days, a fixed-term contract
    const start = addDays(today, -40);
    ids.driver = (
      await db.one<{ id: number }>(
        `insert into employees (employee_no, first_name, last_name, email, job_title, branch, start_date, probation_months, probation_end_date, contract_type, contract_end_date, salary_enc, tax_number_enc, working_hours, weekly_hours, days_per_week)
         values ('PF-101', 'Sipho', 'Dlamini', 'sipho@example.com', 'Delivery Driver', 'Fourways', $1, 3, $2, 'fixed_term', $3, $4, $5, 'Mon–Fri 08:00–17:00', '40 hours', 5) returning id`,
        [start, addDays(today, 10), addDays(today, 20), crypto.seal(9000), crypto.seal("0123456789")],
      )
    )!.id;
  });

  after(async () => {
    server?.close();
    await db?.db().end().catch(() => {});
    await smtp?.close();
    for (const k of ["SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM"]) delete process.env[k];
  });

  // the owner, 10 Nov 2026: "i want to change title to retail admin but does not provide the option to select it"
  test("job titles to choose from: the standard Retail Administrator, the job roles and those in use; a new one saves and joins the list", async () => {
    await db.q("insert into job_roles (slug, title, department, blueprint) values ('admin-assistant', 'Admin Assistant (Retail Administrator)', 'Administration', '{}') on conflict do nothing");
    const before = await call("GET", "/api/employees/suggestions");
    ok(before);
    assert.ok(before.json!.titles.includes("Retail Administrator"));
    assert.ok(before.json!.titles.includes("Delivery Driver"));
    assert.ok(before.json!.titles.includes("Admin Assistant (Retail Administrator)"), "the job roles are on it");
    assert.equal(new Set(before.json!.titles).size, before.json!.titles.length, "each once");
    ok(await call("PUT", `/api/employees/${ids.driver}`, { jobTitle: "Retail Administrator" }));
    assert.equal((await db.one<{ job_title: string }>("select job_title from employees where id = $1", [ids.driver]))!.job_title, "Retail Administrator");
    ok(await call("PUT", `/api/employees/${ids.driver}`, { jobTitle: "Route Supervisor" }));
    const after = await call("GET", "/api/employees/suggestions");
    assert.ok(after.json!.titles.includes("Route Supervisor"));
    assert.ok(after.json!.titles.includes("Retail Administrator"), "still offered when no one has it");
    ok(await call("PUT", `/api/employees/${ids.driver}`, { jobTitle: "Delivery Driver" }));
  });

  // the owner, 10 Nov 2026 (asked): "any PDF in the file" can be prepared and sent for signing; boxes are remembered
  test("an uploaded file goes out to sign; its boxes are remembered; its signed copy comes back under the same kind", async () => {
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
    const doc = async (name: string, category: string, mime = "application/pdf") =>
      (await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee', $1, $2, $3, $4, 1, $5) returning id", [ids.driver, category, name, mime, crypto.encryptBuffer(pdf)]))!.id;
    const policy = await doc("Leave policy.pdf", "other");
    const word = await doc("Undertaking.docx", "undertaking", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    const slip = await doc("Payslip Oct.pdf", "payslip");
    const photo = await doc("Scan.jpg", "other", "image/jpeg");
    const opts = (await call("GET", `/api/employees/${ids.driver}/to-sign`)).json!.options as { kind: string; refId: number; title: string; layoutKey: string; ticked: boolean }[];
    const files = opts.filter((o) => o.kind === "file");
    assert.deepEqual(files.map((o) => o.refId).sort(), [policy, word].sort(), "PDF and Word files of kinds that are signed; never a payslip or a photo");
    assert.deepEqual(files.find((o) => o.refId === policy), { kind: "file", refId: policy, title: "Leave policy", detail: "Other · uploaded", ticked: false, layoutKey: `file:${policy}` });
    assert.ok(opts.every((o) => typeof o.layoutKey === "string" && o.layoutKey.includes(":")), "every document knows where its boxes are remembered");
    void slip;
    void photo;
    // the boxes HR placed are remembered: HR's text kept, never a signature
    const key = `file:${policy}`;
    ok(
      await call("PUT", `/api/signing/layouts/${encodeURIComponent(key)}`, {
        boxes: [
          { id: "n", kind: "text", who: "me", label: "Witness name", page: 0, x: 40, y: 700, w: 170, h: 20, value: "Themba Nxumalo" },
          { id: "s", kind: "signature", who: "me", label: "Signature for Puriflow", page: 0, x: 40, y: 730, w: 170, h: 42, value: "data:image/png;base64,AAAA" },
          { id: "c", kind: "choice", who: "her", label: "Do you accept?", page: 0, x: 40, y: 640, w: 200, h: 20, options: ["Yes", "No"] },
        ],
      }),
    );
    const got = (await call("GET", `/api/signing/layouts?keys=${encodeURIComponent(key)},contract:nothing`)).json!.layouts;
    assert.deepEqual(Object.keys(got), [key]);
    assert.equal(got[key][0].value, "Themba Nxumalo");
    assert.equal(got[key][1].value, undefined, "a signature is never kept");
    assert.deepEqual(got[key][2].options, ["Yes", "No"]);
    assert.equal((await call("PUT", "/api/signing/layouts/elsewhere", { boxes: [] })).status, 400);
    // sent: a link recorded for the file, and the signed copy filed under the same kind
    const link = "https://puriflow-forms.onrender.com/?r=abcdefghij#k=abcdefghijklmnopqrstuvwxyz012345";
    const sent = await call("POST", "/api/signing", { employeeId: ids.driver, items: [{ kind: "file", refId: policy, title: "Leave policy", rid: "rid-file-1", linkId: "link-file-1", link }] });
    ok(sent);
    const item = (sent.json!.sent as { id: number; kind: string; ref_id: number }[]).find((x) => x.kind === "file" && x.ref_id === policy)!;
    assert.ok(item);
    // someone else's file can't be sent as this employee's
    const other = (await db.one<{ id: number }>("insert into employees (first_name, last_name) values ('Other', 'Person') returning id"))!.id;
    assert.equal((await call("POST", "/api/signing", { employeeId: other, items: [{ kind: "file", refId: policy, title: "x", rid: "rid-file-2", linkId: "link-file-2", link }] })).status, 404);
    const fd = new FormData();
    fd.append("file", new Blob([pdf], { type: "application/pdf" }), "signed.pdf");
    const filed = await fetch(`${base}/api/signing/${item.id}/file`, { method: "POST", headers: { cookie: jar }, body: fd });
    assert.equal(filed.status, 200);
    const docId = ((await filed.json()) as { documentId: number }).documentId;
    const row = (await db.one<{ category: string; filename: string }>("select category, filename from documents where id = $1", [docId]))!;
    assert.deepEqual(row, { category: "other", filename: "Leave policy (signed).pdf" });
    // a signed copy isn't offered to sign again
    const again = (await call("GET", `/api/employees/${ids.driver}/to-sign`)).json!.options as { kind: string; refId: number }[];
    assert.ok(!again.some((o) => o.kind === "file" && o.refId === docId));
    await db.q("delete from signing_items where employee_id = $1", [ids.driver]);
    for (const id of [policy, word, slip, photo, docId]) await db.q("delete from documents where id = $1", [id]);
  });

  // the owner, 11 Nov 2026: the accountants' payroll form, "so they can fill it in as well" (asked: a sendable form in
  // Settings, read back by the AI for HR to add to the file)
  test("a company form: added in Settings as a PDF, ticked for a new employee, sent, and filed back as a protected payroll form", async () => {
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
    const multipart = async (path: string, fields: Record<string, string>, file?: { data: Buffer; name: string; type: string }) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.append(k, v);
      if (file) fd.append("file", new Blob([file.data], { type: file.type }), file.name);
      const r = await fetch(base + path, { method: "POST", headers: { cookie: jar }, body: fd });
      return { status: r.status, json: (await r.json().catch(() => null)) as Record<string, any> | null };
    };
    // a PDF only, and a name
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    assert.equal((await multipart("/api/company-forms", { title: "Employee particulars" }, { data: png, name: "form.png", type: "image/png" })).status, 400);
    assert.equal((await multipart("/api/company-forms", { title: "Employee particulars" })).status, 400);
    assert.equal((await multipart("/api/company-forms", { title: "E" }, { data: pdf, name: "eForm.pdf", type: "application/pdf" })).status, 400);
    const made = await multipart("/api/company-forms", { title: "Medical aid application", category: "payroll", forNew: "1" }, { data: pdf, name: "eForm.pdf", type: "application/pdf" });
    ok(made);
    const formId = made.json!.id as number;
    const listed = (await call("GET", "/api/company-forms")).json!.forms as Record<string, unknown>[];
    assert.deepEqual(
      { ...listed.find((f) => f.id === formId), updated_at: null },
      { id: formId, title: "Medical aid application", document_id: listed.find((f) => f.id === formId)!.document_id, category: "payroll", for_new: true, active: true, updated_at: null, filename: "eForm.pdf", size: pdf.length, categoryLabel: "Payroll form (employee particulars)" },
    );
    const blank = await call("GET", `/api/company-forms/${formId}/pdf`);
    assert.equal(blank.status, 200);
    assert.ok(blank.pdf!.equals(pdf), "the PDF as it was uploaded (kept encrypted)");
    const stored = (await db.one<{ data: Buffer }>("select data from documents where id = $1", [listed.find((f) => f.id === formId)!.document_id]))!;
    assert.ok(!stored.data.equals(pdf), "encrypted at rest");
    // offered to sign, ticked for the new driver (started 40 days ago); HR's boxes can be filled from the file
    const toSign = (await call("GET", `/api/employees/${ids.driver}/to-sign`)).json!;
    const opt = (toSign.options as { kind: string; refId: number }[]).find((o) => o.kind === "form" && o.refId === formId);
    assert.deepEqual(opt, { kind: "form", refId: formId, title: "Medical aid application", detail: "Form to fill in", ticked: true, layoutKey: `form:${formId}` });
    assert.equal(toSign.fileValues["Job title"], "Delivery Driver");
    assert.equal(toSign.fileValues["Employee number"], "PF-101");
    assert.equal(toSign.fileValues["Gross monthly salary"], "R9,000.00");
    assert.match(toSign.fileValues["Start date"], /^\d{1,2} [A-Z][a-z]+ \d{4}$/);
    // its boxes are remembered under the form
    ok(await call("PUT", `/api/signing/layouts/${encodeURIComponent(`form:${formId}`)}`, { boxes: [{ id: "j", kind: "text", who: "me", label: "Occupation", page: 0, x: 40, y: 700, w: 170, h: 20, source: "Job title", value: "Delivery Driver" }] }));
    const layout = (await call("GET", `/api/signing/layouts?keys=${encodeURIComponent(`form:${formId}`)}`)).json!.layouts[`form:${formId}`];
    assert.equal(layout[0].source, "Job title");
    assert.equal(layout[0].value, undefined, "a box filled from the file keeps where from, not this employee's value");
    // sent, and the filled-in copy filed as a payroll form, protected and read for the file
    const link = "https://puriflow-forms.onrender.com/?r=abcdefghij#k=abcdefghijklmnopqrstuvwxyz012345";
    const sent = await call("POST", "/api/signing", { employeeId: ids.driver, items: [{ kind: "form", refId: formId, title: "Medical aid application", rid: "rid-form-1", linkId: "link-form-1", link }] });
    ok(sent);
    const item = (sent.json!.sent as { id: number; kind: string; ref_id: number }[]).find((x) => x.kind === "form" && x.ref_id === formId)!;
    const fd = new FormData();
    fd.append("file", new Blob([pdf], { type: "application/pdf" }), "filled.pdf");
    const filed = await fetch(`${base}/api/signing/${item.id}/file`, { method: "POST", headers: { cookie: jar }, body: fd });
    assert.equal(filed.status, 200);
    const docId = ((await filed.json()) as { documentId: number }).documentId;
    assert.deepEqual((await db.one("select category, sensitive, filename from documents where id = $1", [docId]))!, { category: "payroll", sensitive: true, filename: "Medical aid application (signed).pdf" });
    // one has come back: still offered, no longer ticked
    const back = ((await call("GET", `/api/employees/${ids.driver}/to-sign`)).json!.options as { kind: string; refId: number; ticked: boolean; detail: string }[]).find((o) => o.kind === "form" && o.refId === formId)!;
    assert.deepEqual([back.ticked, back.detail], [false, "Form to fill in · one is on file"]);
    // a new version of the PDF replaces the old one
    const oldDoc = listed.find((f) => f.id === formId)!.document_id as number;
    ok(await multipart(`/api/company-forms/${formId}/file`, {}, { data: Buffer.concat([pdf, Buffer.from("\n")]), name: "eForm v2.pdf", type: "application/pdf" }));
    assert.ok(!(await db.one("select 1 from documents where id = $1", [oldDoc])), "the old PDF goes");
    assert.equal((await call("GET", `/api/company-forms/${formId}/pdf`)).pdf!.length, pdf.length + 1);
    // switched off: not offered, and can't be sent
    ok(await call("PUT", `/api/company-forms/${formId}`, { active: false }));
    assert.ok(!((await call("GET", `/api/employees/${ids.driver}/to-sign`)).json!.options as { kind: string }[]).some((o) => o.kind === "form"));
    const refused = await call("POST", "/api/signing", { employeeId: ids.driver, items: [{ kind: "form", refId: formId, title: "x", rid: "rid-form-2", linkId: "link-form-2", link }] });
    assert.equal(refused.status, 404);
    assert.match(refused.json!.error, /isn't in Settings any more/);
    await db.q("delete from signing_items where employee_id = $1", [ids.driver]);
    await db.q("delete from documents where id = $1", [docId]);
  });

  // the owner, 12 Nov 2026: "the app doesn't update all the previous contracts … update all the existing details, so I
  // don't have to constantly look back and forth"
  test("the employee file drives its documents: a draft contract follows every save, an unsent letter gets a corrected version", async () => {
    const { seedTemplates } = await import("../src/routes/team.js");
    await seedTemplates();
    // an employee of its own: sent and signed contracts are kept for good
    const emp = (
      await db.one<{ id: number }>(
        `insert into employees (employee_no, first_name, last_name, job_title, branch, start_date, contract_type, salary_enc, working_hours, weekly_hours, days_per_week)
         values ('PF-301', 'Thabo', 'Mokoena', 'Retail Administrator', 'Fourways', $1, 'permanent', $2, 'Mon–Fri 08:00–17:00', '40 hours', 5) returning id`,
        [today, crypto.seal(8000)],
      )
    )!.id;
    const sealed = async (sql: string, p: unknown[]) => crypto.unseal<Record<string, string>>((await db.one<{ v: string }>(sql, p))!.v)!;
    const made = await call("POST", "/api/contracts", { employeeId: emp, templateKey: "contract-of-employment" });
    ok(made);
    const contractId = made.json!.id as number;
    const lv = (await call("GET", `/api/employees/${emp}/letter-values`)).json!.values;
    const gen = await fetch(`${base}/api/letters/generate`, { method: "POST", headers: { cookie: jar, "content-type": "application/json" }, body: JSON.stringify({ templateKey: "letter-of-employment", employeeId: emp, saveToFile: true, values: lv }) });
    assert.equal(gen.status, 200);
    const letter = (await db.one<{ id: number; family_id: number }>("select id, family_id from generated_letters where owner_id = $1 and owner_type = 'employee' order by id desc limit 1", [emp]))!;
    // the file changes: the job title and the hours
    const saved = await call("PUT", `/api/employees/${emp}`, { jobTitle: "Senior Retail Administrator", workingHours: "Mon–Fri 07:00–16:00" });
    ok(saved);
    assert.equal(saved.json!.contractsUpdated, 1);
    assert.deepEqual(saved.json!.lettersCorrected, ["Letter of Employment"]);
    const cv = await sealed("select values_enc as v from employment_contracts where id = $1", [contractId]);
    assert.equal(cv["Job title"], "Senior Retail Administrator");
    assert.equal(cv["e.g. Mon–Fri 08:00–17:00, Sat 08:00–13:00"], "Mon–Fri 07:00–16:00", "the hours too");
    assert.ok(await db.one("select 1 from contract_events where contract_id = $1 and action = 'edited' and note = 'Updated from the employee file'", [contractId]), "in the contract's history");
    const v2 = (await db.one<{ id: number; version: number; reason: string; values_enc: string }>("select id, version, reason, values_enc from generated_letters where family_id = $1 order by version desc limit 1", [letter.family_id]))!;
    assert.equal(v2.version, 2);
    assert.match(v2.reason, /^Updated from the employee file: .*Job title/);
    assert.equal(crypto.unseal<Record<string, string>>(v2.values_enc)!["Job title"], "Senior Retail Administrator");
    // a detail HR typed differently in the contract stays when the file changes something else (it's offered to the file)
    const typed = (await call("GET", `/api/contracts/${contractId}`)).json!;
    ok(await call("PUT", `/api/contracts/${contractId}`, { values: { "Job title": "Contract-only title" }, expectedUpdatedAt: typed.contract.updated_at }));
    const other = await call("PUT", `/api/employees/${emp}`, { branch: "Ferndale/Bryanston" });
    ok(other);
    const cv2 = await sealed("select values_enc as v from employment_contracts where id = $1", [contractId]);
    assert.equal(cv2["Job title"], "Contract-only title", "not undone by an unrelated save");
    assert.equal(cv2["Branch / place of work"], "Ferndale/Bryanston", "what changed still follows");
    ok(await call("PUT", `/api/contracts/${contractId}`, { values: { "Job title": "Senior Retail Administrator" } }));
    // a letter already sent is never changed by itself: it says what differs, and Correct it makes the next version
    const sentL = (await db.one<{ id: number; version: number }>("select id, version from generated_letters where family_id = $1 order by version desc limit 1", [letter.family_id]))!;
    assert.equal(sentL.version, 3, "the branch changed too: v3");
    const link = "https://puriflow-forms.onrender.com/?r=abcdefghij#k=abcdefghijklmnopqrstuvwxyz012345";
    ok(await call("POST", "/api/signing", { employeeId: emp, items: [{ kind: "letter", refId: sentL.id, title: "Letter of Employment", rid: "rid-sync-1", linkId: "link-sync-1", link }] }));
    const again = await call("PUT", `/api/employees/${emp}`, { jobTitle: "Store Supervisor" });
    assert.deepEqual(again.json!.lettersCorrected, []);
    assert.equal(again.json!.contractsUpdated, 1, "the draft contract still follows");
    const opt = ((await call("GET", `/api/employees/${emp}/to-sign`)).json!.options as { kind: string; refId: number; differs?: string[] }[]).find((o) => o.kind === "letter" && o.refId === sentL.id)!;
    assert.ok(opt.differs?.length, "the sent letter says it differs");
    const fixed = await call("POST", `/api/letters/${sentL.id}/correct-from-file`);
    ok(fixed);
    assert.ok(fixed.json!.labels.length >= 1);
    const v3 = (await db.one<{ id: number; version: number }>("select id, version from generated_letters where family_id = $1 order by version desc limit 1", [letter.family_id]))!;
    assert.deepEqual([v3.id, v3.version], [fixed.json!.letterId, 4]);
    assert.equal((await call("POST", `/api/letters/${v3.id}/correct-from-file`)).status, 409, "already matches the file");
    // a file changed some other way: opening Send for signing brings the documents in line
    await db.q("update employees set job_title = 'Branch Administrator' where id = $1", [emp]);
    const synced = await call("POST", `/api/employees/${emp}/documents/sync`);
    ok(synced);
    assert.equal(synced.json!.contracts, 1);
    assert.deepEqual(synced.json!.letters, ["Letter of Employment"]);
    // the next version of a sent contract: an exact copy, brought in line with the file when Send for signing opens
    const fd = new FormData();
    fd.append("status", "sent");
    assert.equal((await fetch(`${base}/api/contracts/${contractId}/status`, { method: "POST", headers: { cookie: jar }, body: fd })).status, 200);
    await db.q("update employees set job_title = 'Head Administrator' where id = $1", [emp]);
    const nv = await call("POST", `/api/contracts/${contractId}/new-version`);
    ok(nv);
    assert.notEqual((await sealed("select values_enc as v from employment_contracts where id = $1", [nv.json!.id]))["Job title"], "Head Administrator");
    assert.equal((await call("POST", `/api/employees/${emp}/documents/sync`)).json!.contracts, 1);
    assert.equal((await sealed("select values_enc as v from employment_contracts where id = $1", [nv.json!.id]))["Job title"], "Head Administrator");
  });

  // the owner, 12 Nov 2026: "the contract of employment is there, but under contract, it shows nothing"
  test("a contract in the personnel file shows under Contracts and can be recorded as the signed contract", async () => {
    const emp = (await db.one<{ id: number }>("insert into employees (first_name, last_name, start_date) values ('Lerato', 'Khumalo', $1) returning id", [today]))!.id;
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
    const doc = (await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee', $1, 'contract', 'Contract of Employment.pdf', 'application/pdf', 1, $2) returning id", [emp, crypto.encryptBuffer(pdf)]))!.id;
    const listed = (await call("GET", `/api/employees/${emp}`)).json!.contractFiles as { id: number; filename: string }[];
    assert.deepEqual(listed.map((f) => [f.id, f.filename]), [[doc, "Contract of Employment.pdf"]]);
    const rec = await call("POST", "/api/contracts/from-file", { documentId: doc });
    ok(rec);
    const c = (await db.one<{ status: string; signed_document_id: number; title: string }>("select status, signed_document_id, title from employment_contracts where id = $1", [rec.json!.id]))!;
    assert.deepEqual(c, { status: "signed", signed_document_id: doc, title: "Contract of Employment" });
    assert.equal((await db.one<{ sensitive: boolean }>("select sensitive from documents where id = $1", [doc]))!.sensitive, true, "a signed contract is protected");
    assert.deepEqual((await call("GET", `/api/employees/${emp}`)).json!.contractFiles, []);
    assert.equal((await call("POST", "/api/contracts/from-file", { documentId: doc })).status, 409);
    const letter = (await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee', $1, 'other', 'Policy.pdf', 'application/pdf', 1, $2) returning id", [emp, crypto.encryptBuffer(pdf)]))!.id;
    assert.equal((await call("POST", "/api/contracts/from-file", { documentId: letter })).status, 400, "only a contract");
    // the onboarding checklist's Open goes where the step is done
    const items = (await call("GET", `/api/employees/${ids.driver}/people`)).json!.onboarding?.items as { key: string; goTo?: string; field?: string; category?: string }[] | undefined;
    if (items) {
      const by = Object.fromEntries(items.map((i) => [i.key, [i.goTo, i.field ?? i.category ?? null]]));
      assert.deepEqual([by.id, by.tax, by.bank, by.emergency, by.payroll, by.undertaking], [["documents", "id"], ["details", "taxNumber"], ["details", "bank"], ["details", "emergencyContact"], ["pay", null], ["documents", "undertaking"]]);
    }
  });

  // the owner, 11 Nov 2026: "on their file how much they need to get paid for the month" (pro rata, contract clause 6.5)
  test("the employee page shows pay for a month not worked in full, as Pay works it out", async () => {
    const { proRataPay, weekSchedule } = await import("../../shared/team.js");
    const [y, m] = thisMonth.split("-").map(Number) as [number, number];
    const lastMonth = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, "0")}`;
    const before = (await db.one<{ start_date: string }>("select start_date::text from employees where id = $1", [ids.driver]))!.start_date;
    await db.q("update employees set start_date = $2 where id = $1", [ids.driver, `${lastMonth}-15`]);
    const got = (await call("GET", `/api/employees/${ids.driver}/people`)).json!.proRata as { period: string; amount: number; started: boolean; from: string; full?: boolean }[];
    const expected = proRataPay({ salary: 9000, period: lastMonth, start: `${lastMonth}-15`, schedule: weekSchedule("Mon–Fri 08:00–17:00", "40 hours", 5) })!;
    // the owner, 22 Nov 2026: "her salary this month is 7000, why is it not updating as per month": this month always,
    // first (in full: the salary); last month's pro rata until its payslip is issued
    assert.deepEqual([got[0]!.period, got[0]!.amount, got[0]!.full], [thisMonth, 9000, true], "this month in full");
    assert.deepEqual(got[1], { ...expected, period: lastMonth }, "last month from the 15th");
    assert.ok(got[1]!.amount > 0 && got[1]!.amount < 9000);
    // last month's payslip issued: only this month
    await db.q("insert into payslips (employee_id, period) values ($1, $2)", [ids.driver, lastMonth]);
    assert.deepEqual(((await call("GET", `/api/employees/${ids.driver}/people`)).json!.proRata as { period: string }[]).map((r) => r.period), [thisMonth]);
    await db.q("delete from payslips where employee_id = $1 and period = $2", [ids.driver, lastMonth]);
    // started on the 1st of last month: both months in full, this month's salary shown
    await db.q("update employees set start_date = $2 where id = $1", [ids.driver, `${lastMonth}-01`]);
    assert.deepEqual(((await call("GET", `/api/employees/${ids.driver}/people`)).json!.proRata as { period: string; full?: boolean }[]).map((r) => [r.period, r.full]), [[thisMonth, true]]);
    await db.q("update employees set start_date = $2 where id = $1", [ids.driver, before]);
  });

  // the owner, 11 Nov 2026: "some of that information is incorrect, so I think the system pulled the wrong letter of
  // employment" (asked: warn and offer to correct it)
  test("a letter made before the file changed says what differs, before it goes out to sign", async () => {
    const { placeholderLabel } = await import("../../shared/team.js");
    const e = (await db.one<{ start_date: string }>("select start_date::text from employees where id = $1", [ids.driver]))!;
    const { fmtLongDate } = await import("../../shared/team.js");
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
    const doc = (await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee', $1, 'letter', 'Letter of Employment.pdf', 'application/pdf', 1, $2) returning id", [ids.driver, crypto.encryptBuffer(pdf)]))!.id;
    const letter = (
      await db.one<{ id: number }>(
        "insert into generated_letters (owner_type, owner_id, template_key, title, values_enc, document_id, family_id) values ('employee', $1, 'letter-of-employment', 'Letter of Employment', $2, $3, 0) returning id",
        [ids.driver, crypto.seal({ "Employee full name": "Sipho Dlamini", "Job title": "Admin Assistant", "Start date": fmtLongDate(e.start_date), Amount: "9,000.00", Department: "" }), doc],
      )
    )!.id;
    await db.q("update generated_letters set family_id = id where id = $1", [letter]);
    const opt = ((await call("GET", `/api/employees/${ids.driver}/to-sign`)).json!.options as { kind: string; refId: number; differs?: string[] }[]).find((o) => o.kind === "letter" && o.refId === letter)!;
    assert.deepEqual(opt.differs, [placeholderLabel("Job title")], "the job title changed; the name, start date and salary still agree; a detail the file lacks isn't a difference");
    // the file catches up: nothing to say
    await db.q("update employees set job_title = 'Admin Assistant' where id = $1", [ids.driver]);
    const again = ((await call("GET", `/api/employees/${ids.driver}/to-sign`)).json!.options as { kind: string; refId: number; differs?: string[] }[]).find((o) => o.kind === "letter" && o.refId === letter)!;
    assert.equal(again.differs, undefined);
    await db.q("update employees set job_title = 'Delivery Driver' where id = $1", [ids.driver]);
    await db.q("delete from documents where id = $1", [doc]);
  });

  // the owner, 11 Nov 2026: "an option for them to attach any other documents I may request from them" (asked: HR's
  // own upload link, sent with the documents to sign)
  test("documents asked of an employee: a link that takes only those, files each under its kind, and a reminder until HR has looked", async () => {
    const asked = await call("GET", `/api/employees/${ids.driver}/document-request`);
    ok(asked);
    assert.equal(asked.json!.request, null);
    assert.deepEqual(
      (asked.json!.offered as { key: string }[]).map((w) => w.key),
      ["cv", "id", "qualifications", "bank", "address", "tax", "licence", "work_permit"],
      "a CV too, since the details link (22 Nov 2026)",
    );
    assert.equal((asked.json!.offered as { key: string; onFile: boolean }[]).find((w) => w.key === "bank")!.onFile, false);
    // only what a personnel file keeps
    assert.equal((await call("POST", `/api/employees/${ids.driver}/document-request`, { wanted: ["payslip"] })).status, 400);
    const made = await call("POST", `/api/employees/${ids.driver}/document-request`, { wanted: ["bank", "id"] });
    ok(made);
    assert.match(made.json!.link, /^https?:\/\/[^/]+\/careers\/upload\/[A-Za-z0-9_-]{30,}$/);
    assert.equal(made.json!.missing, "- a copy of your ID or passport\n- a bank confirmation letter");
    const token = made.json!.link.split("/").pop();
    const pub = async (method: string, body?: FormData) => {
      const r = await fetch(`${base}/api/careers/upload/${token}`, { method, body });
      return { status: r.status, json: (await r.json().catch(() => null)) as Record<string, any> | null };
    };
    const page = await pub("GET");
    ok(page);
    assert.equal(page.json!.firstName, "Sipho");
    assert.equal(page.json!.position, null, "an employee isn't applying for a position");
    assert.deepEqual((page.json!.wanted as { key: string }[]).map((w) => w.key), ["id", "bank"]);
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
    const wrong = new FormData();
    wrong.append("tax", new Blob([pdf], { type: "application/pdf" }), "irp5.pdf");
    assert.equal((await pub("POST", wrong)).status, 400, "not asked for");
    const fd = new FormData();
    fd.append("bank", new Blob([pdf], { type: "application/pdf" }), "Bank letter.pdf");
    const up = await pub("POST", fd);
    ok(up);
    assert.deepEqual((up.json!.wanted as { key: string; received: number }[]).map((w) => [w.key, w.received]), [["id", 0], ["bank", 1]]);
    const filed = (await db.one<{ id: number; category: string; sensitive: boolean; uploaded_by: number | null }>("select id, category, sensitive, uploaded_by from documents where owner_type = 'employee' and owner_id = $1 and filename like 'Bank letter%'", [ids.driver]))!;
    assert.deepEqual({ ...filed, id: 0 }, { id: 0, category: "bank", sensitive: true, uploaded_by: null });
    const live = (await call("GET", `/api/employees/${ids.driver}/document-request`)).json!;
    assert.equal(live.request.files, 1);
    assert.equal((live.offered as { key: string; onFile: boolean }[]).find((w) => w.key === "bank")!.onFile, true);
    // HR is told, until it's marked done; a later upload brings it back
    const remind = async () => ((await call("GET", "/api/reminders")).json!.reminders as { key: string; kind: string; title: string; canMarkDone?: boolean }[]).filter((r) => r.kind === "documents_in");
    const first = await remind();
    assert.equal(first.length, 1);
    assert.equal(first[0]!.title, "Sipho Dlamini sent 1 document");
    ok(await call("POST", "/api/reminders/done", { key: first[0]!.key }));
    assert.equal((await remind()).length, 0);
    const more = new FormData();
    more.append("id", new Blob([pdf], { type: "application/pdf" }), "ID.pdf");
    ok(await pub("POST", more));
    const again = await remind();
    assert.equal(again.length, 1);
    assert.equal(again[0]!.title, "Sipho Dlamini sent 1 document", "only what came after");
    assert.notEqual(again[0]!.key, first[0]!.key);
    assert.equal((await call("POST", "/api/reminders/done", { key: "docs-in:x" })).status, 400);
    // a new link stops the old one; someone who has left can't use one
    ok(await call("POST", `/api/employees/${ids.driver}/document-request`, { wanted: ["tax"] }));
    assert.equal((await pub("GET")).status, 410);
    const latest = (await call("POST", `/api/employees/${ids.driver}/document-request`, { wanted: ["tax"] })).json!.link.split("/").pop();
    await db.q("update employees set status = 'left' where id = $1", [ids.driver]);
    assert.equal((await fetch(`${base}/api/careers/upload/${latest}`)).status, 404);
    await db.q("update employees set status = 'active' where id = $1", [ids.driver]);
    await db.q("delete from documents where owner_type = 'employee' and owner_id = $1 and category in ('bank', 'id')", [ids.driver]);
  });

  // the owner, 10 Nov 2026: "this section has a lot of bugs" — a drafted contract's file showed "Signed contract"
  test("onboarding's Signed contract: a signed contract or a signed copy, never the file of one still to be signed", async () => {
    const contractDone = async () =>
      ((await call("GET", `/api/employees/${ids.driver}/people`)).json!.onboarding.items as { key: string; done: boolean }[]).find((i) => i.key === "contract")!.done;
    const file = async (name: string) =>
      (await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee', $1, 'contract', $2, 'application/pdf', 1, '\\x00') returning id", [ids.driver, name]))!.id;
    assert.equal(await contractDone(), false);
    const draftFile = await file("Contract v1.docx");
    const c = (await db.one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version, document_id) values ($1, 'Contract', 'draft', 1, $2) returning id", [ids.driver, draftFile]))!.id;
    assert.equal(await contractDone(), false, "a draft's file is no signature");
    await db.q("update employment_contracts set status = 'sent', document_frozen = true where id = $1", [c]);
    assert.equal(await contractDone(), false, "nor one waiting for signature");
    await db.q("update employment_contracts set status = 'signed' where id = $1", [c]);
    assert.equal(await contractDone(), true);
    // a signed scan uploaded by hand counts too
    await db.q("update employment_contracts set status = 'superseded' where id = $1", [c]);
    assert.equal(await contractDone(), false, "a replaced version's own file doesn't");
    const scan = await file("Signed contract scan.pdf");
    assert.equal(await contractDone(), true);
    await db.q("delete from documents where id = $1", [scan]);
    await db.tx(async (cl) => {
      await cl.query("select set_config('puriflow.delete_old_file', 'on', true)");
      await cl.query("delete from documents where id = $1", [draftFile]);
    });
    await db.q("update employees set is_demo = true where id = $1", [ids.driver]);
    await db.q("delete from employment_contracts where id = $1", [c]);
    await db.q("update employees set is_demo = false where id = $1", [ids.driver]);
  });

  // the owner, 10 Nov 2026: "Im trying to edit these and send as a link for her to sign but i dont see an option"
  test("a file from a contract or a letter opens its record, and says whether it can go out for signing", async () => {
    const file = async (name: string, category: string) =>
      (await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee', $1, $2, $3, 'application/pdf', 1, '\\x00') returning id", [ids.driver, category, name]))!.id;
    const draftFile = await file("Contract v1.docx", "contract");
    const draft = (await db.one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version, template_key, document_id) values ($1, 'Contract', 'draft', 1, 'fixed-term', $2) returning id", [ids.driver, draftFile]))!.id;
    const plainFile = await file("Contract by hand.pdf", "contract");
    const plain = (await db.one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version, document_id) values ($1, 'Contract', 'draft', 2, $2) returning id", [ids.driver, plainFile]))!.id;
    const l1File = await file("Letter v1.docx", "letter");
    const l1 = (await db.one<{ id: number }>("insert into generated_letters (owner_type, owner_id, template_key, title, document_id, family_id, version) values ('employee', $1, 'letter-of-employment', 'Letter of Employment', $2, 0, 1) returning id", [ids.driver, l1File]))!.id;
    await db.q("update generated_letters set family_id = id where id = $1", [l1]);
    const l2File = await file("Letter v2.docx", "letter");
    const l2 = (await db.one<{ id: number }>("insert into generated_letters (owner_type, owner_id, template_key, title, document_id, family_id, version) values ('employee', $1, 'letter-of-employment', 'Letter of Employment', $2, $3, 2) returning id", [ids.driver, l2File, l1]))!.id;
    const upload = await file("Uploaded.pdf", "other");
    const r = await call("GET", `/api/documents?ownerType=employee&ownerId=${ids.driver}`);
    ok(r);
    const src = (id: number) => r.json!.documents.find((d: { id: number }) => d.id === id).source;
    assert.deepEqual(src(draftFile), { kind: "contract", id: draft, can_send: true });
    assert.deepEqual(src(plainFile), { kind: "contract", id: plain, can_send: false }, "not made from a template: nothing to sign online");
    assert.deepEqual(src(l2File), { kind: "letter", id: l2, can_send: true });
    // an earlier version never sent isn't in the file (one copy of a letter: the owner, 22 Nov 2026); it's in the letter's history
    assert.equal(r.json!.documents.some((d: { id: number }) => d.id === l1File), false);
    assert.equal(src(upload), null);
    const older = (id: number) => r.json!.documents.find((d: { id: number }) => d.id === id).old_version;
    assert.deepEqual([older(l2File), older(draftFile), older(upload)], [false, false, false]);
    // and the employee's Send for signing offers the same ones
    const toSign = await call("GET", `/api/employees/${ids.driver}/to-sign`);
    ok(toSign);
    const keys = toSign.json!.options.map((o: { kind: string; refId: number }) => `${o.kind}:${o.refId}`);
    assert.ok(keys.includes(`contract:${draft}`), "the draft contract");
    assert.ok(keys.includes(`letter:${l2}`), "the newest letter");
    assert.ok(!keys.includes(`letter:${l1}`) && !keys.includes(`contract:${plain}`), "not the older letter or the hand-made contract");
    await db.q("delete from generated_letters where owner_id = $1", [ids.driver]);
    await db.q("delete from employment_contracts where employee_id = $1", [ids.driver]);
    for (const id of [draftFile, plainFile, l1File, l2File, upload]) await db.q("delete from documents where id = $1", [id]);
  });

  test("the employee page: onboarding from the file plus HR's ticks, and probation due", async () => {
    const p = await call("GET", `/api/employees/${ids.driver}/people`);
    ok(p);
    const o = p.json!.onboarding;
    assert.equal(o.show, true);
    const done = (k: string) => o.items.find((i: { key: string }) => i.key === k).done;
    assert.equal(done("tax"), true, "the tax number on file");
    assert.equal(done("payroll"), false, "a salary on the file isn't being on the payroll (the owner, 10 Nov 2026)");
    ok(await call("PUT", `/api/employees/${ids.driver}/onboarding/payroll`, { done: true }));
    assert.equal(((await call("GET", `/api/employees/${ids.driver}/people`)).json!.onboarding.items as { key: string; done: boolean }[]).find((i) => i.key === "payroll")!.done, true, "HR ticks it");
    ok(await call("PUT", `/api/employees/${ids.driver}/onboarding/payroll`, { done: false }));
    assert.equal(done("id"), false);
    assert.equal(p.json!.probation.state, "due");
    ok(await call("PUT", `/api/employees/${ids.driver}/onboarding/uif`, { done: true }));
    assert.equal((await call("PUT", `/api/employees/${ids.driver}/onboarding/tax`, { done: true })).status, 400, "ticked by the file, not by hand");
    const again = (await call("GET", `/api/employees/${ids.driver}/people`)).json!.onboarding;
    assert.equal(again.items.find((i: { key: string }) => i.key === "uif").by, "Lwazi Nxumalo");
    assert.equal(again.done, o.done + 1);
  });

  test("reminders: probation, fixed-term, the missing licence, then a licence with its expiry date", async () => {
    let rs = (await call("GET", "/api/reminders")).json!.reminders as { kind: string; key: string; title: string }[];
    for (const k of ["probation", "fixed_term", "missing_licence", "onboarding"]) assert.ok(rs.some((r) => r.kind === k), k);
    const { saveDocument } = await import("../src/documents.js");
    const lic = await saveDocument({ ownerType: "employee", ownerId: ids.driver, category: "licence", filename: "licence.pdf", mime: "application/pdf", data: PDF });
    ok(await call("POST", `/api/documents/${lic}/expiry`, { expiresOn: addDays(today, 30) }));
    assert.equal((await call("POST", `/api/documents/${lic}/expiry`, { expiresOn: "2026-13-40" })).status, 400);
    rs = (await call("GET", "/api/reminders")).json!.reminders;
    assert.ok(!rs.some((r) => r.kind === "missing_licence"));
    assert.match(rs.find((r) => r.kind === "expiry")!.title, /Sipho Dlamini: driver's licence expires in 30 days/);
    // a renewed licence replaces the old one in the reminders
    const renewed = await saveDocument({ ownerType: "employee", ownerId: ids.driver, category: "licence", filename: "licence-new.pdf", mime: "application/pdf", data: PDF });
    ok(await call("POST", `/api/documents/${renewed}/expiry`, { expiresOn: addDays(today, 1500) }));
    rs = (await call("GET", "/api/reminders")).json!.reminders;
    assert.ok(!rs.some((r) => r.kind === "expiry"));
    const count = (await call("GET", "/api/reminders/count")).json!;
    assert.ok(count.count >= 2);
    // only dated duties are marked done by hand
    assert.equal((await call("POST", "/api/reminders/done", { key: `probation:${ids.driver}:x` })).status, 400);
    ok(await call("POST", "/api/reminders/done", { key: "emp201:2026-10" }));
  });

  test("payslips: refused until the figures add up, then issued, filed, emailed, and marked changed", async () => {
    const put = (body: Record<string, unknown>, expectedUpdatedAt: string | null) => call("PUT", `/api/pay/${thisMonth}/${ids.driver}`, { ...body, expectedUpdatedAt });
    ok(await put({ basic: 9000, paye: 420, uifEmployee: 90, netAccountant: 9999 }, null));
    const refused = await call("GET", `/api/pay/${thisMonth}/${ids.driver}/payslip`);
    assert.equal(refused.status, 409);
    assert.match(refused.json!.error, /differs from these figures/);
    let row = (await call("GET", `/api/pay?period=${thisMonth}`)).json!.rows.find((r: { employee: { id: number } }) => r.employee.id === ids.driver);
    ok(await put({ basic: 9000, overtime: 450, overtimeHours: 6, paye: 420, uifEmployee: 90 }, row.updated_at));
    const view = await call("GET", `/api/pay/${thisMonth}/${ids.driver}/payslip`);
    ok(view);
    const text = await pdfText(view.pdf!);
    assert.match(text, /Sipho Dlamini/);
    assert.match(text, /Overtime \(6 hours\)/);
    assert.match(text, /Amount paid to you R 8 940,00/);
    // issue and email it
    const before = smtp.messages.length;
    const issued = await call("POST", `/api/pay/${thisMonth}/payslips`, { email: true });
    ok(issued);
    assert.deepEqual(issued.json!.issued, [ids.driver]);
    assert.deepEqual(issued.json!.emailed, [ids.driver]);
    assert.equal(smtp.messages.length, before + 1);
    const mail = smtp.messages.at(-1)!;
    assert.deepEqual(mail.to, ["sipho@example.com"]);
    assert.match(mail.data, /Subject: Your Puriflow payslip for/);
    assert.match(mail.data, /Content-Type: application\/pdf/);
    const filed = await db.q<{ id: number; sensitive: boolean }>("select id, sensitive from documents where owner_type = 'employee' and owner_id = $1 and category = 'payslip'", [ids.driver]);
    assert.equal(filed.rows.length, 1);
    assert.ok(filed.rows[0]!.sensitive, "a payslip is a protected document");
    row = (await call("GET", `/api/pay?period=${thisMonth}`)).json!.rows.find((r: { employee: { id: number } }) => r.employee.id === ids.driver);
    assert.ok(row.payslip.issued_at && row.payslip.emailed_at && !row.payslip.changed);
    // the figures change: the payslip shows as changed; issuing again replaces the filed one
    ok(await put({ basic: 9000, overtime: 600, overtimeHours: 8, paye: 420, uifEmployee: 90 }, row.updated_at));
    row = (await call("GET", `/api/pay?period=${thisMonth}`)).json!.rows.find((r: { employee: { id: number } }) => r.employee.id === ids.driver);
    assert.equal(row.payslip.changed, true);
    ok(await call("POST", `/api/pay/${thisMonth}/payslips`, { employeeIds: [ids.driver] }));
    const refiled = await db.q<{ id: number }>("select id from documents where owner_type = 'employee' and owner_id = $1 and category = 'payslip'", [ids.driver]);
    assert.equal(refiled.rows.length, 1, "one payslip a month in the file");
    assert.notEqual(refiled.rows[0]!.id, filed.rows[0]!.id);
  });
  // the owner's review, 16 Nov 2026 (D5–D8, D10 in docs/open-items.md): "FINISH THE ENTIRE WORKFLOW. VERIFY THE ENTIRE WORKFLOW"
  test("Send for signing is all or nothing; a signed contract back through the Inbox is signed in one step, once; links only for senders; an ID in a verified details form counts", async () => {
    const add = async (first: string) =>
      (await db.one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title, start_date) values ($1, $2, 'Mokoena', 'Retail Administrator', $3) returning id", [`PF-${first}`, first, addDays(today, -5)]))!.id;
    const emp = await add("Thabo");
    const other = await add("Lindi");
    // a draft made from the template, as at hire (its Word file is frozen once it's sent)
    const c = (await db.one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version, template_key) values ($1, 'Contract of Employment', 'draft', 1, 'contract-of-employment') returning id", [emp]))!.id;
    const otherC = (await db.one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version) values ($1, 'Contract of Employment', 'draft', 1) returning id", [other]))!.id;
    const link = (n: number) => `https://puriflow-forms.onrender.com/?r=allornothing${n}#k=abcdefghijklmnopqrstuvwxyz012345`;
    const item = (refId: number, n: number) => ({ kind: "contract", refId, title: "Contract of Employment", rid: `aonrid-${n}`, linkId: `aon-link-${n}`, link: link(n) });
    const state = async () => ({
      status: (await db.one<{ status: string }>("select status from employment_contracts where id = $1", [c]))!.status,
      uploadLinks: (await db.one<{ n: number }>("select count(*)::int as n from document_requests where employee_id = $1", [emp]))!.n,
      links: (await db.one<{ n: number }>("select count(*)::int as n from signing_items where employee_id = $1", [emp]))!.n,
    });
    // one document isn't theirs: nothing happens (no contract marked sent, no upload link, no links recorded)
    const refused = await call("POST", "/api/signing", { employeeId: emp, items: [item(c, 1), item(otherC, 2)], markSent: [c], ask: ["id"] });
    assert.equal(refused.status, 404, JSON.stringify(refused.json));
    assert.deepEqual(await state(), { status: "draft", uploadLinks: 0, links: 0 });
    // all together
    const sent = await call("POST", "/api/signing", { employeeId: emp, items: [item(c, 3)], markSent: [c], ask: ["id", "bank"] });
    ok(sent);
    assert.match(sent.json!.upload.link, /\/careers\/upload\//);
    assert.deepEqual(sent.json!.warnings, [], "the Word file as sent was made");
    assert.deepEqual(await state(), { status: "sent", uploadLinks: 1, links: 1 });
    assert.ok(await db.one("select 1 from contract_events where contract_id = $1 and to_status = 'sent'", [c]));
    // not ticked to go again
    const opts = (await call("GET", `/api/employees/${emp}/to-sign`)).json!.options as { kind: string; refId: number; ticked: boolean }[];
    assert.equal(opts.find((o) => o.kind === "contract" && o.refId === c)!.ticked, false);
    // a view-only role sees what was sent, not the links that open it
    const { hashPassword } = await import("../src/auth.js");
    await db.q("insert into users (email, name, role, password_hash) values ('finance@puriflow.test', 'Finance', 'finance_manager', $1)", [await hashPassword(PASSWORD)]);
    const fin = jarOf(await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "finance@puriflow.test", password: PASSWORD }) }));
    const asFinance = (await (await fetch(`${base}/api/employees/${emp}/to-sign`, { headers: { cookie: fin } })).json()) as { sent: { link: string | null }[] };
    assert.deepEqual(asFinance.sent.map((x) => x.link), [null]);
    assert.equal((await call("GET", `/api/employees/${emp}/to-sign`)).json!.sent[0].link, link(3));
    // the signed contract back from the inbox: marked signed with its copy, in one step, once
    const contractDone = async (id: number) => ((await call("GET", `/api/employees/${id}/people`)).json!.onboarding.items as { key: string; done: boolean }[]).find((i) => i.key === "contract")!.done;
    assert.equal(await contractDone(emp), false);
    const fileIt = async (signingId: number) => {
      const fd = new FormData();
      fd.append("file", new Blob([Buffer.from("%PDF-1.4\n%%EOF\n")], { type: "application/pdf" }), "signed.pdf");
      const r = await fetch(`${base}/api/signing/${signingId}/file`, { method: "POST", headers: { cookie: jar }, body: fd });
      return { status: r.status, json: (await r.json()) as { documentId?: number } };
    };
    const m = (await call("POST", "/api/signing/match", { rids: ["aonrid-3"] })).json!.items[0];
    const filed = await fileIt(m.id);
    assert.equal(filed.status, 200, JSON.stringify(filed.json));
    const signed = (await db.one<{ status: string; signed_document_id: number }>("select status, signed_document_id from employment_contracts where id = $1", [c]))!;
    assert.deepEqual(signed, { status: "signed", signed_document_id: filed.json.documentId });
    assert.equal(await contractDone(emp), true);
    assert.equal((await fileIt(m.id)).status, 409, "filed once");
    // two people filing the same returned copy at the same moment: one copy
    ok(await call("POST", "/api/signing", { employeeId: emp, items: [item(c, 4)] }));
    const m2 = (await call("POST", "/api/signing/match", { rids: ["aonrid-4"] })).json!.items[0];
    const before = (await db.one<{ n: number }>("select count(*)::int as n from documents where owner_type = 'employee' and owner_id = $1", [emp]))!.n;
    const both = await Promise.all([fileIt(m2.id), fileIt(m2.id)]);
    assert.deepEqual(both.map((b) => b.status).sort(), [200, 409]);
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from documents where owner_type = 'employee' and owner_id = $1", [emp]))!.n, before + 1);
    assert.equal((await db.one<{ signed_document_id: number }>("select signed_document_id from employment_contracts where id = $1", [c]))!.signed_document_id, filed.json.documentId, "the first signed copy stays the contract's");
    // an uploaded contract out for signing isn't a signed contract; its signed copy is
    const scan = (await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee', $1, 'contract', 'Contract to sign.pdf', 'application/pdf', 1, '\\x00') returning id", [other]))!.id;
    assert.equal(await contractDone(other), true, "an uploaded contract file counts as a signed scan");
    ok(await call("POST", "/api/signing", { employeeId: other, items: [{ kind: "file", refId: scan, title: "Contract to sign", rid: "aonrid-5", linkId: "aon-link-5", link: link(5) }] }));
    assert.equal(await contractDone(other), false, "once sent to sign, it's the one waiting for a signature");
    const m3 = (await call("POST", "/api/signing/match", { rids: ["aonrid-5"] })).json!.items[0];
    assert.equal((await fileIt(m3.id)).status, 200);
    assert.equal(await contractDone(other), true, "its signed copy is");
    // an ID inside a details form counts once HR has ticked it verified
    const idDone = async () => ((await call("GET", `/api/employees/${emp}/people`)).json!.onboarding.items as { key: string; done: boolean }[]).find((i) => i.key === "id")!.done;
    const form = (await db.one<{ id: number }>(
      "insert into documents (owner_type, owner_id, category, filename, mime, size, data, extracted, extract_status) values ('employee', $1, 'particulars', 'Personal details.pdf', 'application/pdf', 1, '\\x00', $2, 'done') returning id",
      [emp, JSON.stringify({ kind: "document", sealedIdentity: crypto.seal({ idNumber: "8001015009087", dateOfBirth: null }) })],
    ))!.id;
    assert.equal(await idDone(), false, "not until HR has checked it");
    ok(await call("POST", `/api/documents/${form}/verify`, { verified: true }));
    assert.equal(await idDone(), true);
  });
  // the owner, 16 Nov 2026: "give an option for users to correct and resend also links work for 1 week before expiring"
  test("a copy back incomplete is sent back, not filed; each link records when it stops working (a week)", async () => {
    const emp = (await db.one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title, start_date) values ('PF-SB1', 'Joy', 'Masilela', 'Retail Administrator', $1) returning id", [addDays(today, -14)]))!.id;
    const letter = (await db.one<{ id: number }>(
      "insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee', $1, 'other', 'Policy.pdf', 'application/pdf', 1, '\\x00') returning id",
      [emp],
    ))!.id;
    const link = (n: number) => `https://puriflow-forms.onrender.com/?r=sendback${n}xx#k=abcdefghijklmnopqrstuvwxyz012345`;
    const week = new Date(Date.now() + 7 * 86_400_000).toISOString();
    // the link's end, as Forms gave it; without one, a week from now
    ok(await call("POST", "/api/signing", { employeeId: emp, items: [{ kind: "file", refId: letter, title: "Policy", rid: "sendback-1", linkId: "sendback1xx", link: link(1), expiresAt: week }] }));
    ok(await call("POST", "/api/signing", { employeeId: emp, items: [{ kind: "file", refId: letter, title: "Policy", rid: "sendback-2", linkId: "sendback2xx", link: link(2) }] }));
    const ends = (await db.q<{ rid: string; days: number }>("select rid, round(extract(epoch from expires_at - now()) / 86400)::int as days from signing_items where employee_id = $1 order by rid", [emp])).rows;
    assert.deepEqual(ends.map((r) => [r.rid, r.days]), [["sendback-1", 7], ["sendback-2", 7]]);
    const m = (await call("POST", "/api/signing/match", { rids: ["sendback-1"] })).json!.items[0];
    // what to correct is needed
    assert.equal((await call("POST", `/api/signing/${m.id}/return`, { note: "" })).status, 400);
    const back = await call("POST", `/api/signing/${m.id}/return`, { note: "Please add the date next to your signature." });
    ok(back);
    assert.deepEqual([back.json!.linkId, back.json!.preselect, back.json!.employeeId], ["sendback1xx", `file:${letter}`, emp]);
    const sent = (await call("GET", `/api/employees/${emp}/to-sign`)).json!.sent as { title: string; returned_at: string | null; filed_at: string | null; expires_at: string }[];
    const first = sent.find((x) => x.returned_at)!;
    assert.ok(first && !first.filed_at && first.expires_at, "sent back, not filed, its end known");
    assert.equal((await db.one<{ note: string }>("select return_note as note from signing_items where id = $1", [m.id]))!.note, "Please add the date next to your signature.");
    // the match says so (the Inbox shows it as sent back)
    assert.ok((await call("POST", "/api/signing/match", { rids: ["sendback-1"] })).json!.items[0].returned_at);
    // a filed one can't be sent back
    const m2 = (await call("POST", "/api/signing/match", { rids: ["sendback-2"] })).json!.items[0];
    const fd = new FormData();
    fd.append("file", new Blob([Buffer.from("%PDF-1.4\n%%EOF\n")], { type: "application/pdf" }), "signed.pdf");
    assert.equal((await fetch(`${base}/api/signing/${m2.id}/file`, { method: "POST", headers: { cookie: jar }, body: fd })).status, 200);
    assert.equal((await call("POST", `/api/signing/${m2.id}/return`, { note: "Please add the date." })).status, 409);
  });
  // the owner, 21 Nov 2026: the approved One-Week Probation Agreements, filled from the file and Settings
  test("the approved probation agreements: each role's own wording kept, filled from the file and Settings, the configured signatory, Word and PDF", async () => {
    const { seedTemplates } = await import("../src/routes/team.js");
    await seedTemplates();
    const tpls = (await call("GET", "/api/templates")).json!.templates as { key: string; title: string; placeholders: string[] }[];
    const retail = tpls.find((t) => t.key === "probation-week-agreement")!;
    const driver = tpls.find((t) => t.key === "probation-week-driver-general-worker")!;
    assert.deepEqual([retail.title, driver.title], ["One-Week Probation Agreement — Retail Sales Administrator", "One-Week Probation Agreement — Driver & General Worker"]);
    for (const k of ["Employee full name", "ID number", "Supervisor / Manager", "Branch / Work location", "Start date", "Review date", "Working days and hours", "Monthly salary", "Payment date", "Authorised representative", "Title"])
      assert.ok(driver.placeholders.includes(k) && retail.placeholders.includes(k), k);
    // Settings: who signs, the usual manager and branch
    const signer = (await db.one<{ id: number }>("insert into signatories (first_name, last_name, designation, initials) values ('Themba', 'Nxumalo', 'HR Manager', 'JN') returning id"))!.id;
    ok(await call("PUT", "/api/settings/company", { set: { signatoryId: String(signer), reportingManager: "Themba Nxumalo, HR Manager", defaultBranch: "Fourways" } }));
    const emp = (await db.one<{ id: number }>(
      "insert into employees (employee_no, first_name, last_name, job_title, start_date, salary_enc, id_number_enc) values ('PF-PRB1', 'Sello', 'Driver', 'Driver & General Worker', '2026-11-24', $1, $2) returning id",
      [crypto.seal(5200), crypto.seal("8001015009087")],
    ))!.id;
    const vals = (await call("GET", `/api/employees/${emp}/letter-values`)).json!.values as Record<string, string>;
    assert.deepEqual(
      [vals["Employee full name"], vals["Supervisor / Manager"], vals["Branch / Work location"], vals["Start date"], vals["Review date"], vals["Payment date"], vals["Monthly salary"], vals["Authorised representative"], vals["Title"]],
      ["Sello Driver", "Themba Nxumalo, HR Manager", "Fourways", "24 November 2026", "28 November 2026", "28 November 2026", "5,200.00", "Themba Nxumalo", "HR Manager"],
    );
    assert.match(vals["Working days and hours"]!, /09:00–18:00/);
    // made for them: every detail in, the approved wording and the letterhead pictures as they were
    const gen = await fetch(`${base}/api/letters/generate`, {
      method: "POST",
      headers: { cookie: jar, "content-type": "application/json" },
      body: JSON.stringify({ templateKey: driver.key, employeeId: emp, values: vals, saveToFile: true }),
    });
    assert.equal(gen.status, 200);
    const docx = Buffer.from(await gen.arrayBuffer());
    const PizZip = (await import("pizzip")).default;
    const out = new PizZip(docx);
    const src = new PizZip(fs.readFileSync(new URL("../../content/templates/probation-week-driver-general-worker.docx", import.meta.url)));
    const xml = out.file("word/document.xml")!.asText();
    const plain = xml.replace(/<[^>]+>/g, "");
    for (const v of ["Sello Driver", "8001015009087", "Themba Nxumalo, HR Manager", "24 November 2026", "28 November 2026", "5,200.00", "HR Manager"]) assert.ok(plain.includes(v), v);
    assert.ok(!/\[(Employee full name|Start date|Review date|Payment date|Monthly salary|Supervisor \/ Manager)\]/.test(plain), "no fill-in left blank");
    assert.ok(plain.includes("Driver &amp; General Worker") && plain.includes("loading and offloading dispensers, water bottles, stock and equipment with due care"), "the approved position and duties");
    assert.ok(!plain.includes("Retail Sales Administrator"), "never the Retail duties");
    const media = (z: InstanceType<typeof PizZip>) => Object.keys(z.files).filter((n) => n.startsWith("word/media/")).sort();
    assert.deepEqual(media(out), media(src), "the letterhead, logo and QR code pictures kept");
    for (const part of ["word/header1.xml", "word/footer1.xml"]) assert.equal(out.file(part)!.asText(), src.file(part)!.asText(), `${part} untouched`);
    // and as a PDF
    const letter = (await db.one<{ id: number }>("select id from generated_letters where owner_type = 'employee' and owner_id = $1 order by id desc limit 1", [emp]))!.id;
    const pdf = await call("GET", `/api/letters/${letter}/pdf`);
    assert.equal(pdf.status, 200);
    const text = await pdfText(pdf.pdf!);
    for (const v of ["Sello Driver", "28 November 2026", "Driver & General Worker", "Themba Nxumalo"]) assert.ok(text.includes(v), `PDF: ${v}`);
  });
  // the owner, 23 Nov 2026: "a day-to-day probation … the duration can be either 1 week or 2 weeks … when I'm selecting …
  // a driver, a financial coordinator, a workshop, or inventory, the roles are already filled in … I can also add a few …
  // AI suggestions"
  test("the day-to-day probation agreement: the position's duties filled in, two weeks, paid per day, a duty added, AI suggestions, the review read by End probation early", async () => {
    const { seedTemplates } = await import("../src/routes/team.js");
    await seedTemplates();
    const tpls = (await call("GET", "/api/templates")).json!.templates as { key: string; title: string; kind: string }[];
    const tpl = tpls.find((t) => t.key === "probation-day-to-day")!;
    assert.deepEqual([tpl.title, tpl.kind], ["Day-to-Day Probation Agreement", "letter"], "a letter: a candidate can be sent it too");
    // the positions, the owner's named ones first, each with duties
    const positions = (await call("GET", "/api/letters/probation-positions")).json!.positions as { key: string; position: string; status: string; duties: { heading: string; items: string[] }[] }[];
    for (const name of ["Driver", "Financial Coordinator", "Workshop Coordinator", "Inventory Coordinator"]) assert.ok(positions.some((p) => p.position === name && p.duties.length), name);
    // a driver on the file: the driver's duties, one week, a day's pay from the salary
    const start = addDays(today, 1);
    const emp = (await db.one<{ id: number }>(
      "insert into employees (employee_no, first_name, last_name, job_title, start_date, salary_enc, weekly_hours, days_per_week) values ('PF-D2D', 'Thabo', 'Ndlovu', 'Driver', $1, $2, '45 hours', 6) returning id",
      [start, crypto.seal(6500)],
    ))!.id;
    const vals = (await call("GET", `/api/employees/${emp}/letter-values`)).json!.values as Record<string, string>;
    const driver = positions.find((p) => p.key === "driver")!;
    assert.deepEqual([vals.Position, vals["Probation period"], vals["Daily rate"]], ["Driver", "one (1) week", "250.00"]);
    assert.equal(vals.Duties, driver.duties.flatMap((g) => [...(g.heading ? [`## ${g.heading}`] : []), ...g.items]).join("\n"));
    assert.match(vals["Assessment criteria"]!, /^safe driving/);
    // two weeks, and one duty of their own added: made, saved, read back
    const { probationReview } = await import("../../shared/probation.js");
    const { fmtLongDate } = await import("../../shared/team.js");
    const review = fmtLongDate(probationReview(start, 2)!);
    const values = { ...vals, "Probation period": "two (2) weeks", "Review date": review, "Payment date": review, Duties: `${vals.Duties}\nwashing the delivery vehicle at the end of each run` };
    const gen = await fetch(`${base}/api/letters/generate`, {
      method: "POST",
      headers: { cookie: jar, "content-type": "application/json" },
      body: JSON.stringify({ templateKey: tpl.key, employeeId: emp, values, saveToFile: true }),
    });
    assert.equal(gen.status, 200);
    const PizZip = (await import("pizzip")).default;
    const plain = new PizZip(Buffer.from(await gen.arrayBuffer()))
      .file("word/document.xml")!
      .asText()
      .replace(/<[^>]+>/g, "")
      .replace(/&apos;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&");
    for (const t of ["Thabo Ndlovu", "Up to two (2) weeks, day to day", review, "R 250.00 per day worked", "▪  washing the delivery vehicle at the end of each run;", driver.duties[0]!.items[0]!]) assert.ok(plain.includes(t), t);
    assert.ok(!/\[(Position|Duties|Daily rate|Probation period)\]|\[[#/]/.test(plain), "nothing left blank, no list tag left");
    const letter = Number(gen.headers.get("x-letter-id"));
    // as a PDF too: the gross monthly salary and the day's pay, each in its row
    const agreementPdf = await pdfText((await call("GET", `/api/letters/${letter}/pdf`)).pdf!);
    for (const t of ["Gross monthly salary", "R 6,500.00 per month", "Daily rate", "R 250.00 per day worked", "Saturday of the week"]) assert.ok(agreementPdf.includes(t), `PDF: ${t}`);
    const back = (await call("GET", `/api/letters/${letter}/values`)).json!;
    assert.equal(back.templateKey, "probation-day-to-day");
    assert.match(back.values.Duties, /washing the delivery vehicle/);
    // Send for signing has its terms for the message that goes with it (the owner, 24 Nov 2026)
    const toSign = (await call("GET", `/api/employees/${emp}/to-sign`)).json!.options as { refId: number; brief?: Record<string, string> }[];
    assert.deepEqual(toSign.find((o) => o.refId === letter)!.brief, {
      position: "Driver",
      startDate: vals["Start date"],
      probationPeriod: "two (2) weeks",
      reviewDate: review,
      dailyRate: "250.00",
      monthlySalary: "6,500.00",
    });
    // End probation early reads this agreement's review: the end of the second week; on it, the days worked only
    // (the owner, 23 Nov 2026), and leave already recorded is known day by day
    await db.q("insert into leave_records (employee_id, type, start_date, end_date, days) values ($1, 'sick', $2, $2, 1)", [emp, addDays(start, 1)]);
    const ending = (await call("GET", `/api/employees/${emp}/probation-ending`)).json!;
    assert.deepEqual([ending.facts.review, ending.facts.reviewFrom, ending.facts.dayToDay], [probationReview(start, 2), "agreement", true]);
    assert.deepEqual(ending.facts.leave, { [addDays(start, 1)]: "Sick leave" });
    // a list of duties longer than other details is accepted; another detail that long isn't
    assert.equal((await call("POST", "/api/letters/generate", { templateKey: tpl.key, values: { Duties: "x".repeat(3000) } })).status, 200);
    assert.equal((await call("POST", "/api/letters/generate", { templateKey: tpl.key, values: { Position: "x".repeat(3000) } })).status, 400);
    // AI off: suggestions say so; with AI, only duties not on the list already (in other words too), at most eight
    const off = await call("POST", "/api/letters/duty-suggestions", { position: "Driver", duties: ["loading the vehicle"] });
    assert.equal(off.status, 503);
    const { suggestDuties } = await import("../src/ai/probationduties.js");
    let sent = "";
    const got = await suggestDuties("Driver", ["loading the vehicle against the run sheet", "recording quantities delivered and collected at every stop"], {
      call: (async (_f: string, _s: unknown, _sys: string, content: { text: string }[]) => {
        sent = content[0]!.text;
        return { duties: ["Loading the vehicle against the run sheet.", "recording the quantities delivered and collected at each stop", "keeping the delivery vehicle clean and tidy;", "x", ...Array.from({ length: 10 }, (_, i) => `checking tyre pressure and oil level number ${i}`)] };
      }) as never,
    });
    assert.equal(got[0], "keeping the delivery vehicle clean and tidy");
    assert.ok(!got.some((d) => /run sheet|quantities delivered/i.test(d)), "never one already listed");
    assert.ok(got.length <= 8);
    assert.ok(sent.includes("<position>Driver</position>") && !/Thabo|6500/.test(sent), "only the position and the duties are sent");
  });

  // the owner, 23 Nov 2026 (A9, A8): "Fill this month" builds the month from each file; a leaver's last month carries
  // the leave owing and the notice paid in lieu
  test("Fill this month: the salary, pro rata for a starter, a leaver's leave and notice, UIF worked out; none twice; no salary said", async () => {
    const period = "2026-10";
    const tag = `F${Date.now() % 100000}`;
    const add = async (first: string, o: { start: string; salary?: number | null; end?: string; notice?: string }) =>
      (await db.one<{ id: number }>(
        `insert into employees (employee_no, first_name, last_name, job_title, start_date, salary_enc, weekly_hours, days_per_week, working_hours, status, end_date, end_notice)
         values ($1, $2, $3, 'Store Assistant', $4, $5, '45 hours', 6, 'Monday to Friday: 09:00–18:00; Saturday: 09:00–17:00', $6, $7, $8) returning id`,
        [`${tag}-${first}`, first, tag, o.start, o.salary == null ? null : crypto.seal(o.salary), o.end ? "left" : "active", o.end ?? null, o.notice ?? null],
      ))!.id;
    const full = await add("Full", { start: "2025-01-06", salary: 6500 });
    const starter = await add("Starter", { start: "2026-10-15", salary: 6500 });
    const leaver = await add("Leaver", { start: "2025-11-03", salary: 6500, end: "2026-10-20", notice: "paid" });
    const none = await add("Nosalary", { start: "2025-01-06", salary: null });
    const done = await add("Done", { start: "2025-01-06", salary: 6500 });
    // last month's PAYE and a regular deduction carry over; figures already entered aren't touched
    await db.q("insert into pay_records (employee_id, period, figures_enc) values ($1, '2026-09', $2)", [full, crypto.seal({ basic: 6500, paye: 120, uifEmployee: 65, other: [{ label: "Uniform", amount: 50 }] })]);
    await db.q("insert into pay_records (employee_id, period, figures_enc) values ($1, $2, $3)", [done, period, crypto.seal({ basic: 1, paye: 0, uifEmployee: 0 })]);
    const r = await call("POST", `/api/pay/${period}/fill`);
    ok(r);
    assert.ok(r.json!.skipped.some((x: { id: number; reason: string }) => x.id === none && x.reason === "No salary on file"));
    const fig = async (id: number) => crypto.unseal<{ basic: number; basicLabel?: string; paye: number; uifEmployee: number; other?: { label: string }[]; extra?: { label: string; amount: number }[] }>(
      (await db.one<{ figures_enc: string }>("select figures_enc from pay_records where employee_id = $1 and period = $2", [id, period]))!.figures_enc,
    )!;
    const f = await fig(full);
    assert.deepEqual([f.basic, f.paye, f.uifEmployee, f.other!.map((x) => x.label)], [6500, 120, 65, ["Uniform"]]);
    const s1 = await fig(starter);
    assert.ok(s1.basic > 0 && s1.basic < 6500 && /pro rata/.test(s1.basicLabel ?? ""), "pro rata from the 15th");
    assert.equal(s1.uifEmployee, Math.round(s1.basic * 0.01 * 100) / 100, "UIF worked out");
    const l = await fig(leaver);
    assert.ok(l.basic < 6500, "pro rata to the 20th");
    const labels = (l.extra ?? []).map((x) => x.label);
    assert.ok(labels.some((x) => /^Leave pay \(\d+(\.\d+)? days? owing\)$/.test(x)), labels.join(" | "));
    // 11 months' service: two weeks' notice (BCEA s37), a week's pay being the salary ÷ 52/12
    assert.deepEqual((l.extra ?? []).find((x) => /Notice/.test(x.label)), { label: "Notice pay in lieu (2 weeks)", amount: Math.round((6500 / (52 / 12)) * 2 * 100) / 100 });
    assert.equal((await fig(done)).basic, 1, "figures already entered are kept");
    // again: nothing more
    assert.equal((await call("POST", `/api/pay/${period}/fill`)).json!.filled, 0);
    // the exit dialog records how notice was handled
    ok(await call("POST", `/api/employees/${full}/end`, { status: "notice", endDate: addDays(today, 7), reason: "Resigned", notice: "paid" }));
    assert.equal((await db.one<{ end_notice: string }>("select end_notice from employees where id = $1", [full]))!.end_notice, "paid");
    ok(await call("POST", `/api/employees/${full}/end`, { status: "active" }));
    assert.equal((await db.one<{ end_notice: string | null }>("select end_notice from employees where id = $1", [full]))!.end_notice, null);
  });

  // the owner, 21 Nov 2026: "Separate active employee contracts from former employee records … without cluttering"
  test("contracts by view: current by default, upcoming, completed, former employees kept in their archive, all; search in each; a real file is never deleted", async () => {
    const tag = `V${Date.now() % 100000}`;
    const add = async (first: string, start: string) =>
      (await db.one<{ id: number }>("insert into employees (employee_no, first_name, last_name, start_date) values ($1, $2, $3, $4) returning id", [`${tag}-${first}`, first, tag, start]))!.id;
    const contract = async (emp: number, status: string, title = "Contract of Employment") =>
      (await db.one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version) values ($1, $2, $3, 1) returning id", [emp, title, status]))!.id;
    const [cur, soon, gone] = [await add("Current", addDays(today, -60)), await add("Starting", addDays(today, 10)), await add("Former", addDays(today, -400))];
    const curOld = await contract(cur, "superseded", "Old contract");
    const curNow = await contract(cur, "active");
    const soonDraft = await contract(soon, "draft");
    const goneSigned = await contract(gone, "active");
    // leaves: their contract ends, with its history
    ok(await call("POST", `/api/employees/${gone}/end`, { status: "left", endDate: today, reason: "Resigned" }));
    const list = async (view?: string, q = tag) => {
      const r = (await call("GET", `/api/contracts?${view ? `view=${view}&` : ""}q=${encodeURIComponent(q)}`)).json!;
      return { ids: (r.contracts as { id: number }[]).map((c) => c.id).sort(), views: r.views as Record<string, number> };
    };
    const byDefault = await list();
    assert.deepEqual(byDefault.ids, [curNow], "current employees' contract in force; not a starter's, not a replaced one, not a leaver's");
    assert.deepEqual((await list("upcoming")).ids, [soonDraft]);
    assert.deepEqual((await list("completed")).ids, [curOld]);
    assert.deepEqual((await list("former")).ids, [goneSigned], "the leaver's contract, in the archive");
    assert.deepEqual((await list("all")).ids, [curOld, curNow, soonDraft, goneSigned].sort());
    assert.deepEqual(byDefault.views, { current: 1, upcoming: 1, completed: 1, former: 1, all: 4 });
    // search works in the archive too
    assert.deepEqual((await list("former", "Former")).ids.filter((id) => id === goneSigned), [goneSigned]);
    assert.deepEqual((await list("current", "Former")).ids.filter((id) => id === goneSigned), []);
    // kept in full: the contract ended with its history, nothing removed
    assert.equal((await db.one<{ status: string }>("select status from employment_contracts where id = $1", [goneSigned]))!.status, "ended");
    assert.ok(await db.one("select 1 from contract_events where contract_id = $1 and to_status = 'ended'", [goneSigned]));
    // a real employee's file can't be deleted (it would take their contracts with it)
    await assert.rejects(db.q("delete from employees where id = $1", [gone]), /kept for the company's records/);
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from employment_contracts where employee_id = $1", [gone]))!.n, 1);
  });

  // the owner, 22 Nov 2026: "End Probation Early … Generate a final remuneration summary and payslip … Save the
  // calculation and termination details against the employee's HR record"
  test("End Probation Early: the hours worked are paid, the payslip filed, the person left, the calculation kept", async () => {
    const { probationPay, defaultAttendance } = await import("../../shared/probationpay.js");
    const start = addDays(today, -2);
    const emp = (
      await db.one<{ id: number }>(
        `insert into employees (employee_no, first_name, last_name, job_title, start_date, probation_months, probation_end_date, salary_enc, weekly_hours, days_per_week, date_of_birth)
         values ('PF-701', 'Patience', 'Mokoena', 'Retail Sales Administrator', $1, 0, $2, $3, '45 hours', 6, '1999-04-02') returning id`,
        [start, addDays(today, 4), crypto.seal(5500)],
      )
    )!.id;
    const contract = (await db.one<{ id: number }>("insert into employment_contracts (employee_id, title, status, version) values ($1, 'Probation agreement', 'active', 1) returning id", [emp]))!.id;
    const got = await call("GET", `/api/employees/${emp}/probation-ending`);
    ok(got);
    assert.equal(got.json!.refusal, null);
    assert.deepEqual([got.json!.facts.salary, got.json!.facts.weeklyHours, got.json!.facts.review, got.json!.facts.reviewFrom], [5500, 45, addDays(today, 4), "file"]);
    assert.ok(got.json!.facts.minimumWages.some((w: { from: string; hourly: number }) => w.from === "2026-03-01" && w.hourly === 30.23), "the gazetted rates are in Settings");
    // every day worked as scheduled, except the first: the meal break missed
    const attendance = defaultAttendance(start, today, { daysPerWeek: 6, holidays: got.json!.facts.holidays });
    attendance[0] = { ...attendance[0]!, worked: true, breakTaken: false };
    const values = {
      lastDay: today,
      attendance,
      notice: "paid",
      leavePay: false,
      otherEarnings: [],
      otherDeductions: [{ label: "Uniform not returned", amount: 50 }],
      paye: null,
      category: "Dismissal — incapacity or poor performance",
      reason: "Not suited to the role during the probation week",
    };
    // a draft, saved and read back; a second screen can't overwrite it unseen
    const draft = await call("PUT", `/api/employees/${emp}/probation-ending`, { values, expectedUpdatedAt: null });
    ok(draft);
    assert.equal((await call("PUT", `/api/employees/${emp}/probation-ending`, { values, expectedUpdatedAt: null })).status, 409);
    assert.deepEqual((await call("GET", `/api/employees/${emp}/probation-ending`)).json!.draft.values.otherDeductions, values.otherDeductions);
    // refused: after the review date, before the start, in the future
    for (const lastDay of [addDays(today, 5), addDays(start, -1), addDays(today, 1)])
      assert.equal((await call("POST", `/api/employees/${emp}/probation-ending/confirm`, { values: { ...values, lastDay } })).status, 400, lastDay);
    assert.equal((await call("POST", `/api/employees/${emp}/probation-ending/confirm`, { values: { ...values, reason: " " } })).status, 400, "a reason is needed");
    // the same calculation as the screen shows
    const expected = probationPay({
      salary: 5500, weeklyHours: 45, daysPerWeek: 6, start, lastDay: today, attendance, minimumWages: got.json!.facts.minimumWages, taxThresholds: got.json!.facts.taxThresholds,
      age: got.json!.facts.age, notice: "paid", leavePay: false, otherEarnings: [], otherDeductions: values.otherDeductions, paye: null,
      uifRate: got.json!.facts.uifRate, uifCeiling: got.json!.facts.uifCeiling, holidays: got.json!.facts.holidays,
    });
    assert.deepEqual(expected.problems, []);
    assert.equal(expected.paye, 0, "R5,500 a month is below the tax threshold");
    // pay already entered for the month: asked first
    await db.q("insert into pay_records (employee_id, period, figures_enc, created_by) values ($1, $2, $3, null)", [emp, thisMonth, crypto.seal({ basic: 5500, paye: 0, uifEmployee: 55 })]);
    const asked = await call("POST", `/api/employees/${emp}/probation-ending/confirm`, { values });
    assert.equal(asked.status, 409);
    assert.match(asked.json!.error, /already entered/);
    assert.equal((await db.one<{ status: string }>("select status from employees where id = $1", [emp]))!.status, "active", "nothing changed");
    const done = await call("POST", `/api/employees/${emp}/probation-ending/confirm`, { values, replacePay: true });
    ok(done);
    assert.equal(done.json!.result.net, expected.net);
    assert.equal(done.json!.payslipProblem, null);
    assert.ok(done.json!.payslipDocumentId);
    assert.deepEqual(done.json!.termination, {
      terminationDate: today, lastWorkingDay: today, category: values.category, reason: values.reason,
      notice: `One week's notice paid in lieu (BCEA s37, s38): R ${expected.noticePay.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`,
    });
    // the month's pay is the calculation, each earning named
    const rec = crypto.unseal<Record<string, any>>((await db.one<{ figures_enc: string }>("select figures_enc from pay_records where employee_id = $1 and period = $2", [emp, thisMonth]))!.figures_enc)!;
    assert.equal(rec.basic, expected.ordinaryPay);
    assert.equal(rec.overtime, expected.overtimePay);
    assert.equal(rec.uifEmployee, expected.uif);
    assert.deepEqual(rec.extra.find((x: { label: string }) => /Notice pay in lieu/.test(x.label)).amount, expected.noticePay);
    assert.deepEqual(rec.other, values.otherDeductions);
    // the payslip, on the personnel file, says so
    const slip = await db.one<{ id: number; category: string; data: Buffer }>("select d.id, d.category from documents d join payslips p on p.document_id = d.id where p.employee_id = $1 and p.period = $2", [emp, thisMonth]);
    assert.equal(slip!.id, done.json!.payslipDocumentId);
    const pdf = await call("GET", `/api/pay/${thisMonth}/${emp}/payslip`);
    const text = await pdfText(pdf.pdf!);
    assert.match(text, /Ordinary hours/);
    assert.match(text, /Notice pay in lieu/);
    assert.match(text, /Uniform not returned/);
    // paid on the Saturday of the week the last day was worked (the owner, 23 Nov 2026), however often it's opened
    const { probationPayDay } = await import("../../shared/probation.js");
    const { longDate } = await import("../../shared/docmodel.js");
    assert.ok(text.replace(/\s+/g, " ").includes(`Paid ${longDate(probationPayDay(today)!)}`), `paid ${probationPayDay(today)}`);
    // and the day-by-day calculation, filed under Termination, protected
    const calc = await db.one<{ category: string; sensitive: boolean }>("select category, sensitive from documents where id = $1", [done.json!.calculationDocumentId]);
    assert.deepEqual([calc!.category, calc!.sensitive], ["final_pay", true]);
    const calcText = await pdfText((await call("GET", `/api/documents/${done.json!.calculationDocumentId}/download`)).pdf!);
    assert.match(calcText, /Final pay calculation/);
    assert.match(calcText, /no break/, "the missed meal break shows");
    assert.match(calcText, new RegExp(`R ${expected.net!.toLocaleString("en-ZA", { minimumFractionDigits: 2 }).replace(/\s/g, "\\s")}`));
    // left on the last day, their contract ended, the calculation kept as confirmed
    const e = (await db.one<{ status: string; end_date: string; end_reason: string }>("select status, end_date::text, end_reason from employees where id = $1", [emp]))!;
    assert.deepEqual([e.status, e.end_date], ["left", today]);
    assert.match(e.end_reason, /^Probation ended early: Not suited/);
    assert.equal((await db.one<{ status: string }>("select status from employment_contracts where id = $1", [contract]))!.status, "ended");
    const kept = await call("GET", `/api/employees/${emp}/probation-ending`);
    assert.equal(kept.json!.draft, null);
    assert.equal(kept.json!.confirmed.length, 1);
    assert.equal(kept.json!.confirmed[0].gross, expected.gross);
    assert.match(kept.json!.refusal, /already left/);
    assert.equal((await call("POST", `/api/employees/${emp}/probation-ending/confirm`, { values })).status, 400, "not twice");
    assert.ok(await db.one("select 1 from audit_log where action = 'probation_ending.confirmed' and entity_id = $1", [String(emp)]));
  });

  test("Settings › Pay rules: the dated minimum wages and tax thresholds, edited; two from the same day refused", async () => {
    const cur = await call("GET", "/api/settings/pay-rates");
    ok(cur);
    const next = { ...cur.json!, minimumWages: [...cur.json!.minimumWages, { from: "2027-03-01", hourly: 31.5 }] };
    ok(await call("PUT", "/api/settings/pay-rates", next));
    assert.equal((await call("GET", "/api/settings/pay-rates")).json!.minimumWages.at(-1).hourly, 31.5);
    assert.equal((await call("PUT", "/api/settings/pay-rates", { ...next, minimumWages: [...next.minimumWages, { from: "2027-03-01", hourly: 32 }] })).status, 400);
    ok(await call("PUT", "/api/settings/pay-rates", cur.json));
  });

  // the owner, 22 Nov 2026: "a link … you send to our employees … they upload … and fill in the payroll … send
  // everything to me at once"
  test("details link: made for one or several, details + documents + signature sent once, the accountants' form filled and filed", async () => {
    const ANSWERS = {
      surname: "Mokoena", fullNames: "Thabo James", dateOfBirth: "1980-01-01", country: "South Africa", idNumber: "8001015009087", taxNumber: "0123456789",
      marital: "Married", gender: "Male", race: "African", disability: "None", cell: "072 555 0101", email: "thabo@example.com",
      physical: "12 Main Road, Fourways, 2191", kin1Name: "Lerato Mokoena", kin1Relation: "Spouse or partner", kin1Cell: "082 111 2222", bankName: "Capitec", accountType: "Savings",
      branchCode: "470010", accountNumber: "1234567890",
    };
    const emp = (
      await db.one<{ id: number }>(
        "insert into employees (employee_no, first_name, last_name, phone, email, job_title, start_date, duties) values ('PF-801', 'Thabo', 'Mokoena', '072 555 0101', 'thabo@example.com', 'Driver', '2026-11-17', $1) returning id",
        [JSON.stringify(["Deliver water to customers"])],
      )
    )!.id;
    const made = await call("POST", `/api/employees/${emp}/details-link`);
    ok(made);
    assert.match(made.json!.message, /fill in your details for Puriflow's payroll/);
    const token = made.json!.link.split("/careers/upload/")[1];
    const open = await call("GET", `/api/careers/upload/${token}`);
    ok(open);
    assert.equal(open.json!.details, true);
    assert.equal(open.json!.detailsDone, false);
    assert.deepEqual(open.json!.prefill, { surname: "Mokoena", fullNames: "Thabo", cell: "072 555 0101", email: "thabo@example.com" }, "only what isn't protected");
    assert.deepEqual(open.json!.wanted.map((w: { key: string; required: boolean }) => [w.key, w.required]), [["id", true], ["bank", false], ["cv", false], ["qualifications", false]]);
    // a signature picture (any real PNG)
    const sigPng = `data:image/png;base64,${fs.readFileSync(new URL("../../web/public/icons/icon-192.png", import.meta.url)).toString("base64")}`;
    const send = async (o: { answers?: Record<string, string>; consent?: boolean; signature?: string; files?: Record<string, Buffer> }) => {
      const fd = new FormData();
      fd.append("answers", JSON.stringify(o.answers ?? ANSWERS));
      if (o.consent !== false) fd.append("consent", "yes");
      fd.append("signature", o.signature ?? sigPng);
      for (const [k, b] of Object.entries(o.files ?? {})) fd.append(k, new Blob([b], { type: "application/pdf" }), `${k}.pdf`);
      const r = await fetch(`${base}/api/careers/upload/${token}/details`, { method: "POST", body: fd });
      return { status: r.status, json: (await r.json().catch(() => null)) as Record<string, any> | null };
    };
    // refused, nothing kept: a required answer missing, the ID and bank letter missing, no consent, no signature
    assert.match((await send({ answers: { ...ANSWERS, kin1Cell: "" }, files: { id: PDF, bank: PDF } })).json!.error, /Next of kin: cell/);
    assert.match((await send({ files: { cv: PDF } })).json!.error, /^Add a copy of your ID or passport\.$/, "the bank letter isn't required");
    assert.match((await send({ consent: false, files: { id: PDF, bank: PDF } })).json!.error, /consent/);
    assert.match((await send({ signature: "data:image/png;base64,AAAA", files: { id: PDF, bank: PDF } })).json!.error, /Sign/);
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from documents where owner_type = 'employee' and owner_id = $1", [emp]))!.n, 0);
    // everything at once
    const done = await send({ files: { id: PDF, bank: PDF, cv: PDF } });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    const docs = (await db.q<{ id: number; category: string; filename: string; sensitive: boolean; extracted: Record<string, unknown> | null }>("select id, category, filename, sensitive, extracted from documents where owner_type = 'employee' and owner_id = $1 order by id", [emp])).rows;
    // the bank letter, and their bank details as they typed them (the owner, 24 Nov 2026), both under Bank
    assert.deepEqual(docs.map((d) => d.category).sort(), ["bank", "bank", "cv", "id", "payroll"]);
    assert.ok(docs.some((d) => d.category === "bank" && d.filename === "Banking details - Thabo James Mokoena.pdf" && d.sensitive));
    const form = docs.find((d) => d.category === "payroll")!;
    assert.equal(form.filename, "Employee Particulars - Thabo James Mokoena.pdf");
    assert.ok(form.sensitive, "protected");
    // the answers are the form's reading (protected details sealed), ready for Add to file
    assert.equal(form.extracted!.idNumber, null);
    assert.ok(form.extracted!.sealedIdentity && form.extracted!.sealedFinance);
    assert.deepEqual(crypto.unseal<{ idNumber: string }>(String(form.extracted!.sealedIdentity))!.idNumber, "8001015009087");
    assert.equal(crypto.unseal<{ bank: { accountNumber: string } }>(String(form.extracted!.sealedFinance))!.bank.accountNumber, "1234567890");
    // and the file's empty details filled from it by itself (the owner, 24 Nov 2026), in the history as from their form
    const filledIn = (await db.one<{ id_number_enc: string; date_of_birth: string; address_enc: string; emergency_contact: string; tax_number_enc: string; bank_enc: string }>(
      "select id_number_enc, date_of_birth::text, address_enc, emergency_contact, tax_number_enc, bank_enc from employees where id = $1",
      [emp],
    ))!;
    assert.equal(crypto.unseal(filledIn.id_number_enc), "8001015009087");
    assert.equal(filledIn.date_of_birth, "1980-01-01");
    assert.equal(crypto.unseal(filledIn.address_enc), "12 Main Road, Fourways, 2191");
    assert.equal(filledIn.emergency_contact, "Lerato Mokoena (Spouse or partner) 082 111 2222");
    assert.equal(crypto.unseal(filledIn.tax_number_enc), "0123456789");
    assert.ok(filledIn.bank_enc, "the bank details");
    assert.equal((await db.one<{ source: string }>("select source from record_changes where entity = 'employee' and entity_id = $1 and field = 'id_number'", [emp]))!.source, `document:${form.id}`);
    // the form itself, with the office part from the file
    const pdfOf = await call("GET", `/api/documents/${form.id}/download`);
    const text = (await pdfText(pdfOf.pdf!)).replace(/\s+/g, " ");
    for (const v of ["Mokoena", "Capitec", "Driver", "17/11/2026", "Job Specification: Deliver water to customers", "Gross Salary:", "DECLARATION"]) assert.ok(text.includes(v), v);
    // once only
    assert.equal((await send({ files: { id: PDF, bank: PDF } })).status, 409);
    assert.equal((await call("GET", `/api/careers/upload/${token}`)).json!.detailsDone, true);
    const status = await call("GET", `/api/employees/${emp}/details-link`);
    assert.ok(status.json!.sent.details_at);
    // several at once
    const other = (await db.one<{ id: number }>("insert into employees (employee_no, first_name, last_name, phone) values ('PF-802', 'Ayanda', 'Zulu', '0829990000') returning id"))!.id;
    const many = await call("POST", "/api/employees/details-links", { ids: [emp, other] });
    ok(many);
    assert.deepEqual(many.json!.links.map((l: { firstName: string }) => l.firstName), ["Thabo", "Ayanda"]);
    assert.equal(new Set(many.json!.links.map((l: { link: string }) => l.link)).size, 2);
    // a new link stops the one before
    assert.equal((await call("GET", `/api/careers/upload/${token}`)).status, 410);
  });

  // the owner, 22 Nov 2026: "most of these are duplicates that need to be deleted and stop this nonsense where when I
  // create a draft and save it creates more drafts. It must not create more drafts, just save and use it"
  test("one copy of a letter until it's sent; New contract opens the draft there; duplicates listed and removed safely", async () => {
    const emp = (await db.one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title, start_date) values ('PF-901', 'Nandi', 'Dube', 'Cashier', '2026-11-02') returning id"))!.id;
    const docsOf = async (category: string) => (await db.q<{ id: number }>("select id from documents where owner_type = 'employee' and owner_id = $1 and category = $2", [emp, category])).rows.map((r) => r.id);
    const gen = async () => {
      const r = await fetch(`${base}/api/letters/generate`, { method: "POST", headers: { cookie: jar, "content-type": "application/json" }, body: JSON.stringify({ templateKey: "letter-of-employment", employeeId: emp, saveToFile: true, values: { "Employee full name": "Nandi Dube" } }) });
      assert.equal(r.status, 200);
      return Number(r.headers.get("x-letter-id"));
    };
    // the same letter made three times: one letter, one filed copy
    const first = await gen();
    await gen();
    const third = await gen();
    assert.deepEqual(await docsOf("letter"), [(await db.one<{ document_id: number }>("select document_id from generated_letters where id = $1", [third]))!.document_id]);
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from generated_letters where owner_type = 'employee' and owner_id = $1", [emp]))!.n, 1);
    assert.ok(third !== first);
    // a detail saved on the file: the unsent letter brought up to date in place, still one copy
    ok(await call("PUT", `/api/employees/${emp}`, { jobTitle: "Senior Cashier" }));
    assert.equal((await docsOf("letter")).length, 1);
    const now = (await db.one<{ id: number; document_id: number }>("select id, document_id from generated_letters where owner_type = 'employee' and owner_id = $1", [emp]))!;
    assert.match((await db.one<{ filename: string }>("select filename from documents where id = $1", [now.document_id]))!.filename, /^Letter of Employment - Nandi Dube\.docx$/, "no '(corrected)' copies");
    // once sent for signing it stays as sent; the next one is a new copy beside it
    await db.q("insert into signing_items (employee_id, kind, ref_id, title, rid, sent_by) values ($1, 'letter', $2, 'Letter of Employment', $3, null)", [emp, now.id, `rid-dup-${now.id}`]);
    await gen();
    assert.equal((await docsOf("letter")).length, 2, "the sent one kept");

    // New contract with a draft of it already there: that draft, not a second
    const c1 = await call("POST", "/api/contracts", { employeeId: emp, templateKey: "contract-of-employment" });
    ok(c1);
    const c2 = await call("POST", "/api/contracts", { employeeId: emp, templateKey: "contract-of-employment" });
    assert.deepEqual([c2.json!.id, c2.json!.existed], [c1.json!.id, true]);

    // duplicates already there: an identical upload, and a second draft made before this fix
    const { saveDocument } = await import("../src/documents.js");
    const a = await saveDocument({ ownerType: "employee", ownerId: emp, category: "bank", filename: "bank.pdf", mime: "application/pdf", data: PDF });
    const b2 = await saveDocument({ ownerType: "employee", ownerId: emp, category: "bank", filename: "bank (1).pdf", mime: "application/pdf", data: PDF });
    const used = await saveDocument({ ownerType: "employee", ownerId: emp, category: "payslip", filename: "slip.pdf", mime: "application/pdf", data: PDF });
    await saveDocument({ ownerType: "employee", ownerId: emp, category: "payslip", filename: "slip copy.pdf", mime: "application/pdf", data: PDF });
    await db.q("insert into payslips (employee_id, period, document_id) values ($1, '2026-10', $2)", [emp, used]);
    const extraDraftDoc = await saveDocument({ ownerType: "employee", ownerId: emp, category: "contract", filename: "Contract of Employment v1 - Nandi Dube.docx", mime: "application/pdf", data: Buffer.concat([PDF, Buffer.from("x")]) });
    const older = (await db.one<{ id: number }>("insert into employment_contracts (employee_id, template_key, title, status, version, document_id) values ($1, 'contract-of-employment', 'Contract of Employment', 'draft', 1, $2) returning id", [emp, extraDraftDoc]))!.id;
    const found = (await call("GET", `/api/employees/${emp}/duplicates`)).json!.duplicates as { id: number; reason: string }[];
    const ids = found.map((d) => d.id);
    assert.ok(ids.includes(a) !== ids.includes(b2), "one of the two identical bank letters");
    assert.ok(!ids.includes(used), "the payslip a month uses is never one");
    assert.ok(found.some((d) => /same file as "slip.pdf"/.test(d.reason)), "its copy is");
    assert.ok(!(await docsOf("letter")).some((id) => ids.includes(id)), "a sent letter and the one unsent are both kept");
    // the draft made earlier goes (cancelled, not deleted); the newest stays
    const draftDup = found.find((d) => /second draft/.test(d.reason));
    assert.ok(draftDup, "a second draft of the same contract");
    const removed = await call("POST", `/api/employees/${emp}/duplicates/remove`, { ids });
    assert.equal(removed.json!.removed, ids.length);
    assert.deepEqual((await call("GET", `/api/employees/${emp}/duplicates`)).json!.duplicates, []);
    assert.equal((await docsOf("bank")).length, 1);
    assert.deepEqual(await docsOf("payslip"), [used]);
    const drafts = (await db.q<{ status: string }>("select status from employment_contracts where employee_id = $1 order by id", [emp])).rows.map((r) => r.status);
    assert.deepEqual(drafts.sort(), ["cancelled", "draft"], "one draft left; the other cancelled with its history");
    void older;
    // a stale request removes nothing that isn't a duplicate any more
    assert.equal((await call("POST", `/api/employees/${emp}/duplicates/remove`, { ids: [used] })).json!.removed, 0);
    assert.deepEqual(await docsOf("payslip"), [used]);
  });

  // the owner, 22 Nov 2026: "An employee can't have more than one contract, there are too many versions here. If I
  // create version 1 then there should be an option to update version 1 or create a new version. I need to delete those
  // duplicates"
  test("one contract per employee: a second refused; Update vN keeps the number; the file shows one contract; old unsigned versions removable", async () => {
    const emp = (await db.one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title, start_date) values ('PF-902', 'Lerato', 'Mokoena', 'Cashier', '2026-11-02') returning id"))!.id;
    const status = async (id: number, to: string, file?: boolean) => {
      const fd = new FormData();
      fd.append("status", to);
      if (file) fd.append("file", new Blob([PDF], { type: "application/pdf" }), "signed.pdf");
      const r = await fetch(`${base}/api/contracts/${id}/status`, { method: "POST", headers: { cookie: jar }, body: fd });
      assert.equal(r.status, 200, await r.text());
    };
    const row = (id: number) => db.one<{ status: string; version: number; document_id: number | null; signed_document_id: number | null }>("select status, version, document_id, signed_document_id from employment_contracts where id = $1", [id]);
    const fileList = async () =>
      ((await call("GET", `/api/documents?ownerType=employee&ownerId=${emp}`)).json!.documents as { id: number; category: string; earlier: boolean }[]).filter((d) => d.category === "contract" && !d.earlier).map((d) => d.id);

    // v1 drafted; a second contract (another template, or an existing one recorded) refused, naming the one there
    const c1 = (await call("POST", "/api/contracts", { employeeId: emp, templateKey: "contract-of-employment" })).json!.id as number;
    const second = await call("POST", "/api/contracts", { employeeId: emp, templateKey: null, title: "Old contract (2023)" });
    assert.equal(second.status, 409);
    assert.match(second.json!.error, /already have a contract: Contract of Employment v1 \(draft\)\. Update it or make a new version/);
    assert.equal(second.json!.current.id, c1);
    const now = (await call("GET", `/api/employees/${emp}/contract-now`)).json!;
    assert.deepEqual([now.current.id, now.current.status, now.nextVersion], [c1, "draft", 2]);
    // Update on a draft opens it
    assert.deepEqual((await call("POST", `/api/contracts/${c1}/update`)).json, { id: c1, existed: true, stopLinks: [] });

    // sent with a link; Update v1: the same number, the one sent withdrawn and its link given back to stop
    ok(await call("POST", `/api/contracts/${c1}/document`));
    await status(c1, "sent");
    await db.q("insert into signing_items (employee_id, kind, ref_id, title, rid, link_id, sent_by) values ($1, 'contract', $2, 'Contract of Employment', 'rid-one-1', 'link-one-1', null)", [emp, c1]);
    const up = (await call("POST", `/api/contracts/${c1}/update`)).json!;
    assert.equal(up.existed, false);
    assert.deepEqual(up.stopLinks, ["link-one-1"]);
    const u1 = up.id as number;
    assert.deepEqual([(await row(u1))!.version, (await row(u1))!.status, (await row(c1))!.status], [1, "draft", "cancelled"]);
    assert.ok((await db.one<{ cancelled_at: Date | null }>("select cancelled_at from signing_items where rid = 'rid-one-1'"))!.cancelled_at, "its link noted as stopped");
    assert.equal((await call("GET", `/api/employees/${emp}/contract-now`)).json!.current.id, u1);

    // signed and in force; New version (v2) for the next change; v1's in force until v2 is
    ok(await call("POST", `/api/contracts/${u1}/document`));
    await status(u1, "sent");
    await status(u1, "signed", true);
    await status(u1, "active");
    const signedCopy = (await row(u1))!.signed_document_id!;
    const v2 = (await call("POST", `/api/contracts/${u1}/new-version`)).json!;
    assert.equal(v2.existed, false);
    assert.equal((await row(v2.id))!.version, 2);
    ok(await call("POST", `/api/contracts/${v2.id}/document`));
    // the file: the signed copy in force and the version being prepared; nothing from the withdrawn v1 or v1's Word copy
    assert.deepEqual((await fileList()).sort(), [signedCopy, (await row(v2.id))!.document_id!].sort());
    // v2 made active: v1 replaced; the file shows the one contract
    await status(v2.id, "signed", true);
    await status(v2.id, "active");
    assert.equal((await row(u1))!.status, "superseded");
    assert.deepEqual(await fileList(), [(await row(v2.id))!.signed_document_id!]);

    // duplicates: the withdrawn v1 (never signed) and v1's Word copy go; v1's signed copy and the one in force stay
    const found = (await call("GET", `/api/employees/${emp}/duplicates`)).json!.duplicates as { id: number; reason: string }[];
    const withdrawn = (await row(c1))!.document_id!;
    const v1Word = (await row(u1))!.document_id!;
    assert.ok(found.some((d) => d.id === withdrawn && /withdrawn and never signed/.test(d.reason)), JSON.stringify(found));
    assert.ok(found.some((d) => d.id === v1Word && /its signed copy stays/.test(d.reason)));
    assert.ok(!found.some((d) => d.id === signedCopy), "a signed copy is never a duplicate");
    ok(await call("POST", `/api/employees/${emp}/duplicates/remove`, { ids: found.map((d) => d.id) }));
    assert.equal((await row(c1))!.document_id, null);
    assert.equal((await row(u1))!.signed_document_id, signedCopy, "the signed record of v1 kept");
    assert.ok(await db.one("select 1 from documents where id = $1", [signedCopy]));
    // the contract in force can't be updated into a second one either
    assert.equal((await call("POST", "/api/contracts", { employeeId: emp, templateKey: "contract-of-employment" })).status, 409);
  });

  // the owner, 22 Nov 2026: "a general link like how it works in render where I can send to employees that are not on
  // file so they can fill in the details needed"
  test("general details link: anyone sends their details; HR adds them as a new employee or files it on someone on file", async () => {
    const ANSWERS = {
      surname: "Khumalo", fullNames: "Zanele", dateOfBirth: "1985-06-15", country: "South Africa", idNumber: "8506150123089",
      marital: "Single", gender: "Female", race: "African", disability: "None", cell: "073 222 3333", email: "zanele@example.com",
      physical: "5 Oak Street, Randburg", kin1Name: "Thandi Khumalo", kin1Relation: "Brother or sister", kin1Cell: "082 999 8888", bankName: "FNB", accountType: "Cheque",
      branchCode: "250655", accountNumber: "62000000000",
    };
    const sigPng = `data:image/png;base64,${fs.readFileSync(new URL("../../web/public/icons/icon-192.png", import.meta.url)).toString("base64")}`;
    const send = async (token: string, o: { answers?: Record<string, string>; files?: Record<string, Buffer> } = {}) => {
      const fd = new FormData();
      fd.append("answers", JSON.stringify(o.answers ?? ANSWERS));
      fd.append("consent", "yes");
      fd.append("signature", sigPng);
      for (const [k, b] of Object.entries(o.files ?? { id: PDF, bank: PDF })) fd.append(k, new Blob([b], { type: "application/pdf" }), `${k}.pdf`);
      const r = await fetch(`${base}/api/careers/details/${token}`, { method: "POST", body: fd });
      return { status: r.status, json: (await r.json().catch(() => null)) as Record<string, any> | null };
    };
    assert.equal((await call("GET", "/api/details-intake/link")).json!.link, null, "none until HR makes it");
    const made = await call("POST", "/api/details-intake/link");
    ok(made);
    const token = made.json!.link.split("/careers/details/")[1];
    assert.match(made.json!.message, /fill in your details for Puriflow's payroll/);
    const open = await fetch(`${base}/api/careers/details/${token}`).then((r) => r.json());
    assert.deepEqual(open.wanted.map((w: { key: string; required: boolean }) => [w.key, w.required]), [["id", true], ["bank", false], ["cv", false], ["qualifications", false]]);
    assert.equal((await fetch(`${base}/api/careers/details/notTheRightLinkAtAll123`)).status, 404);
    // refused, nothing kept: no ID or bank letter
    assert.match((await send(token, { files: { cv: PDF } })).json!.error, /^Add a copy of your ID or passport\.$/, "the bank letter isn't required");
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from details_intake"))!.n, 0);
    // sent: waiting for HR, the files kept encrypted
    assert.equal((await send(token)).status, 200);
    const files = (await db.q<{ kind: string; data: Buffer }>("select kind, data from details_intake_files")).rows;
    assert.deepEqual(files.map((f) => f.kind).sort(), ["bank", "id"]);
    assert.ok(!files[0]!.data.subarray(0, 5).equals(PDF.subarray(0, 5)), "stored encrypted");
    const list = (await call("GET", "/api/details-intake")).json!.waiting;
    assert.deepEqual(list.map((w: Record<string, unknown>) => [w.name, w.cell, w.files, w.match]), [["Zanele Khumalo", "073 222 3333", 2, null]]);
    const one = await call("GET", `/api/details-intake/${list[0].id}`);
    assert.equal(one.json!.answers.accountNumber, "62000000000", "shown to someone unlocked");
    // added as a new employee (Add employee prefilled on the screen), then filed on them
    const emp = (await call("POST", "/api/employees", { firstName: "Zanele", lastName: "Khumalo", phone: "073 222 3333", emergencyContact: "Nomsa Khumalo 082 000 0000" })).json!.id;
    const filed = await call("POST", `/api/details-intake/${list[0].id}/file`, { employeeId: emp });
    ok(filed);
    // the file's empty details filled from what they sent, by itself; never over a detail already there
    const z = (await db.one<{ id_number_enc: string; date_of_birth: string; address_enc: string; emergency_contact: string }>(
      "select id_number_enc, date_of_birth::text, address_enc, emergency_contact from employees where id = $1",
      [emp],
    ))!;
    assert.deepEqual([crypto.unseal(z.id_number_enc), z.date_of_birth, crypto.unseal(z.address_enc)], ["8506150123089", "1985-06-15", "5 Oak Street, Randburg"]);
    assert.equal(z.emergency_contact, "Nomsa Khumalo 082 000 0000", "what HR typed stays");
    const docs = (await db.q<{ category: string; extracted: Record<string, unknown> | null }>("select category, extracted from documents where owner_type = 'employee' and owner_id = $1", [emp])).rows;
    assert.deepEqual(docs.map((d) => d.category).sort(), ["bank", "bank", "id", "payroll"], "the bank letter, and the Banking details as typed");
    assert.equal(crypto.unseal<{ idNumber: string }>(String(docs.find((d) => d.category === "payroll")!.extracted!.sealedIdentity))!.idNumber, "8506150123089", "ready for Add to file");
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from details_intake_files"))!.n, 0, "the copies kept meanwhile are gone");
    assert.deepEqual((await call("GET", "/api/details-intake")).json!.waiting, []);
    assert.equal((await call("POST", `/api/details-intake/${list[0].id}/file`, { employeeId: emp })).status, 409, "once only");
    // someone already on file: matched by their ID number
    await db.q("update employees set id_number_enc = $2 where id = $1", [emp, crypto.seal("8506150123089")]);
    assert.equal((await send(token)).status, 200);
    const again = (await call("GET", "/api/details-intake")).json!.waiting;
    assert.deepEqual(again[0].match, { id: emp, name: "Zanele Khumalo" });
    ok(await call("DELETE", `/api/details-intake/${again[0].id}`));
    assert.deepEqual((await call("GET", "/api/details-intake")).json!.waiting, []);
    // a new general link stops the old one
    ok(await call("POST", "/api/details-intake/link"));
    assert.equal((await fetch(`${base}/api/careers/details/${token}`)).status, 404);
  });
  // the owner, 23 Nov 2026: "Notice → Has left on last day" automatic; A6 a leaving checklist; a Certificate of Service
  // drafted for approval; O9 "Approve per position on screen"
  test("notice ends by itself after the last day; the leaving checklist on the file and in Reminders; the Certificate of Service; a position's wording approved", async () => {
    const last = addDays(today, -1);
    const emp = (await db.one<{ id: number }>(
      "insert into employees (employee_no, first_name, last_name, job_title, start_date, status, end_date, end_reason, salary_enc, id_number_enc) values ('PF-OFF1', 'Musa', 'Khoza', 'Driver', $1, 'notice', $2, 'Resigned', $3, $4) returning id",
      [addDays(today, -200), last, crypto.seal(7000), crypto.seal("8001015009087")],
    ))!.id;
    const stays = (await db.one<{ id: number }>("insert into employees (employee_no, first_name, last_name, start_date, status, end_date) values ('PF-OFF2', 'Zodwa', 'Nkosi', $1, 'notice', $2) returning id", [addDays(today, -90), today]))!.id;
    const contract = (await db.one<{ id: number }>("insert into employment_contracts (employee_id, title, status) values ($1, 'Employment contract', 'active') returning id", [emp]))!.id;
    const { leaveAfterNotice } = await import("../src/team/sweeps.js");
    const moved = await leaveAfterNotice();
    assert.ok(moved.includes(emp), "their last day has passed: Has left");
    assert.ok(!moved.includes(stays), "their last day is today: still at work");
    assert.equal((await db.one<{ status: string }>("select status from employees where id = $1", [emp]))!.status, "left");
    assert.equal((await db.one<{ status: string }>("select status from employees where id = $1", [stays]))!.status, "notice");
    assert.equal((await db.one<{ status: string }>("select status from employment_contracts where id = $1", [contract]))!.status, "ended", "the contract ends with it");
    assert.equal((await db.one<{ source: string }>("select source from record_changes where entity = 'employee' and entity_id = $1 and field = 'status' order by id desc limit 1", [emp]))!.source, "system:notice-ended", "in the history, as done by the app");
    assert.equal((await db.one<{ actor: string }>("select actor from audit_log where action = 'employee.left' and entity_id = $1", [String(emp)]))!.actor, "system");
    assert.ok(!(await leaveAfterNotice()).includes(emp), "once");

    // the leaving checklist: on the page and in Reminders
    const page = async () => (await call("GET", `/api/employees/${emp}/people`)).json!.offboarding as { done: number; total: number; endDate: string; items: { key: string; done: boolean }[] };
    let o = await page();
    assert.deepEqual([o.done, o.total, o.endDate], [0, 6, last]);
    const reminder = async () => { const r = await call("GET", "/api/reminders"); ok(r); return (r.json!.reminders as { kind: string; employeeId: number; title: string }[]).find((x) => x.kind === "offboarding" && x.employeeId === emp); };
    assert.equal((await reminder())!.title, "Musa Khoza: leaving checklist 0 of 6");
    assert.equal((await call("PUT", `/api/employees/${emp}/onboarding/off_final_pay`, { done: true })).status, 400, "ticks itself from Pay");
    assert.equal((await call("PUT", `/api/employees/${emp}/onboarding/off_nothing`, { done: true })).status, 404);
    for (const k of ["off_ui19", "off_property", "off_access"]) ok(await call("PUT", `/api/employees/${emp}/onboarding/${k}`, { done: true }));
    // final pay and the payslip from Pay, for the month of the last day
    await db.q("insert into pay_records (employee_id, period, figures_enc) values ($1, $2, $3)", [emp, last.slice(0, 7), crypto.seal({})]);
    await db.q("insert into payslips (employee_id, period) values ($1, $2)", [emp, last.slice(0, 7)]);
    o = await page();
    assert.deepEqual(o.items.filter((i) => !i.done).map((i) => i.key), ["off_certificate"]);

    // the Certificate of Service: a draft for the owner's approval, not usable until it's finalised
    const { seedDraftTemplates } = await import("../src/routes/team.js");
    await seedDraftTemplates();
    await seedDraftTemplates();
    assert.equal((await db.one<{ n: number }>("select count(*)::int as n from doc_template_versions where template_key = 'certificate-of-service' and status = 'draft'"))!.n, 1, "drafted once");
    const listed = async () => ((await call("GET", "/api/templates")).json!.templates as { key: string }[]).some((t) => t.key === "certificate-of-service");
    assert.equal(await listed(), false, "not on Letters until approved");
    ok(await call("POST", "/api/doc-templates/certificate-of-service/draft/finalise", { note: "Approved" }));
    assert.equal(await listed(), true);
    const vals = (await call("GET", `/api/employees/${emp}/letter-values`)).json!.values as Record<string, string>;
    const { fmtLongDate } = await import("../../shared/team.js");
    assert.equal(vals["End date"], fmtLongDate(last));
    assert.equal(vals["Reason for leaving"], "Not stated (given only at the employee's request)", "the reason only if they ask (BCEA s42)");
    const gen = await fetch(`${base}/api/letters/generate`, {
      method: "POST",
      headers: { cookie: jar, "content-type": "application/json" },
      body: JSON.stringify({ templateKey: "certificate-of-service", employeeId: emp, values: vals, saveToFile: true }),
    });
    assert.equal(gen.status, 200, await gen.clone().text());
    const PizZip = (await import("pizzip")).default;
    const plain = new PizZip(Buffer.from(await gen.arrayBuffer())).file("word/document.xml")!.asText().replace(/<[^>]+>/g, "").replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&");
    for (const v of ["CERTIFICATE OF SERVICE", "section 42 of the Basic Conditions of Employment Act", "Musa Khoza", "8001015009087", "Driver", fmtLongDate(last), "7,000", "Not stated (given only at the employee's request)"]) assert.ok(plain.includes(v), `certificate: ${v}`);
    assert.deepEqual(plain.match(/\[[A-Z][^\]]{2,40}\]/g), null, "no fill-in left blank");
    o = await page();
    assert.equal(o.done, 6, "the certificate ticks itself");
    assert.equal(await reminder(), undefined, "done: no reminder");

    // O9: a draft position's wording approved on screen, as it stands
    const pos = async () => ((await call("GET", "/api/letters/probation-positions")).json!.positions as { key: string; status: string; approvedBy?: string }[]).find((p) => p.key === "financial-coordinator")!;
    assert.equal((await pos()).status, "draft");
    assert.equal((await call("POST", "/api/letters/probation-positions/nothing-here/approve", {})).status, 404);
    ok(await call("POST", "/api/letters/probation-positions/financial-coordinator/approve", {}));
    assert.deepEqual([(await pos()).status, (await pos()).approvedBy], ["approved", "Lwazi Nxumalo"]);
    // changed wording isn't covered by the approval
    await db.q("update settings set value = jsonb_set(value, '{financial-coordinator,print}', '\"0000\"') where key = 'probation_wording'");
    assert.equal((await pos()).status, "draft");
  });
  // the owner, 24 Nov 2026: bank details typed without a bank letter count as their banking details, and go under Bank
  test("details sent without a bank letter: accepted, the bank details on the file, and a Banking details document saying no letter came", async () => {
    const made = await call("POST", "/api/details-intake/link");
    ok(made);
    const token = made.json!.link.split("/careers/details/")[1];
    const fd = new FormData();
    fd.append(
      "answers",
      JSON.stringify({
        surname: "Dube", fullNames: "Sipho", dateOfBirth: "1985-06-15", country: "South Africa", idNumber: "8506155123084", marital: "Single", gender: "Male", race: "African",
        disability: "None", cell: "074 333 4444", physical: "7 Elm Street, Sandton", kin1Name: "Nomsa Dube", kin1Relation: "Parent", kin1Cell: "082 777 6666",
        bankName: "Capitec Bank", accountType: "Savings", branchCode: "470010", accountNumber: "1122334455",
      }),
    );
    fd.append("consent", "yes");
    fd.append("signature", `data:image/png;base64,${fs.readFileSync(new URL("../../web/public/icons/icon-192.png", import.meta.url)).toString("base64")}`);
    fd.append("id", new Blob([PDF], { type: "application/pdf" }), "id.pdf");
    const sent = await fetch(`${base}/api/careers/details/${token}`, { method: "POST", body: fd });
    assert.equal(sent.status, 200, await sent.clone().text());
    const waiting = (await call("GET", "/api/details-intake")).json!.waiting as { id: number; name: string }[];
    const mine = waiting.find((w) => w.name === "Sipho Dube")!;
    const emp = (await call("POST", "/api/employees", { firstName: "Sipho", lastName: "Dube" })).json!.id;
    ok(await call("POST", `/api/details-intake/${mine.id}/file`, { employeeId: emp }));
    const e = (await db.one<{ bank_enc: string | null; emergency_contact: string }>("select bank_enc, emergency_contact from employees where id = $1", [emp]))!;
    assert.match(JSON.stringify(crypto.unseal(e.bank_enc)), /1122334455/, "their bank details on the file");
    assert.equal(e.emergency_contact, "Nomsa Dube (Parent) 082 777 6666");
    const bankDocs = (await db.q<{ id: number; filename: string }>("select id, filename from documents where owner_type = 'employee' and owner_id = $1 and category = 'bank'", [emp])).rows;
    assert.deepEqual(bankDocs.map((d) => d.filename), ["Banking details - Sipho Dube.pdf"], "under Bank, with no letter");
    const pdf = await call("GET", `/api/documents/${bankDocs[0]!.id}/download`);
    const text = await pdfText(pdf.pdf!);
    for (const t of ["Banking details", "Sipho Dube", "Capitec Bank", "Savings", "470010", "1122334455", "No bank confirmation letter came with these details."]) assert.ok(text.includes(t), t);
    // the onboarding checklist counts it: no asking again
    const onb = (await call("GET", `/api/employees/${emp}/people`)).json!.onboarding as { items: { key: string; done: boolean }[] };
    assert.deepEqual(onb.items.filter((i) => ["id", "bank", "emergency"].includes(i.key)).map((i) => [i.key, i.done]), [["id", true], ["bank", true], ["emergency", true]]);
  });
  // the owner, 24 Nov 2026: "the system automatically selected both of them instead of the latest one … the old one must
  // be deleted … Only the latest versions must be sent"
  test("only the newest probation agreement is offered and ticked; made again after sending, it's the next version; sending it replaces the old link; an older one never sent can be removed", async () => {
    const { seedTemplates } = await import("../src/routes/team.js");
    await seedTemplates();
    const emp = (await db.one<{ id: number }>(
      "insert into employees (employee_no, first_name, last_name, job_title, start_date, salary_enc, weekly_hours, days_per_week) values ('PF-NEW1', 'Nomvula', 'Masondo', 'Retail Sales Administrator', $1, $2, '45 hours', 6) returning id",
      [addDays(today, 3), crypto.seal(7000)],
    ))!.id;
    // an older one-week agreement on file, never sent (from the template no longer offered)
    const oldDoc = (await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee', $1, 'letter', 'Probation Agreement - Nomvula Masondo.docx', 'application/octet-stream', 4, '\\x00') returning id", [emp]))!.id;
    const oldLetter = (await db.one<{ id: number }>(
      "insert into generated_letters (family_id, version, owner_type, owner_id, template_key, title, document_id) values (0, 1, 'employee', $1, 'probation-week-agreement', 'One-Week Probation Agreement', $2) returning id",
      [emp, oldDoc],
    ))!.id;
    await db.q("update generated_letters set family_id = id where id = $1", [oldLetter]);
    const make = async () => {
      const vals = (await call("GET", `/api/employees/${emp}/letter-values`)).json!.values as Record<string, string>;
      const r = await fetch(`${base}/api/letters/generate`, { method: "POST", headers: { cookie: jar, "content-type": "application/json" }, body: JSON.stringify({ templateKey: "probation-day-to-day", employeeId: emp, values: vals, saveToFile: true }) });
      assert.equal(r.status, 200, await r.clone().text());
      return Number(r.headers.get("x-letter-id"));
    };
    const letters = async () => ((await call("GET", `/api/employees/${emp}/to-sign`)).json!.options as { kind: string; refId: number; title: string }[]).filter((o) => o.kind === "letter");
    const first = await make();
    assert.deepEqual((await letters()).map((o) => o.refId), [first], "the day-to-day agreement only: the older one-week one isn't offered");
    // the older one, never sent, is offered for removal
    const dups = (await call("GET", `/api/employees/${emp}/duplicates`)).json!.duplicates as { id: number; reason: string }[];
    assert.ok(dups.some((d) => d.id === oldDoc && /made again, never sent: the newest is kept/.test(d.reason)), JSON.stringify(dups));
    // sent; then made again: the next version of it, not a second copy
    const link = "https://puriflow-forms.onrender.com/?r=abcdefghij#k=abcdefghijklmnopqrstuvwxyz012345";
    ok(await call("POST", "/api/signing", { employeeId: emp, items: [{ kind: "letter", refId: first, title: "Day-to-Day Probation Agreement", rid: "rid-d2d-1", linkId: "link-d2d-1", link }] }));
    const second = await make();
    assert.notEqual(second, first);
    const fam = (await db.q<{ id: number; family_id: number; version: number }>("select id, family_id, version from generated_letters where id = any($1) order by id", [[first, second]])).rows;
    assert.deepEqual([fam[1]!.family_id, fam[1]!.version], [fam[0]!.family_id, 2], "the same agreement, version 2");
    assert.deepEqual((await letters()).map((o) => o.refId), [second], "only the newest is offered");
    // sending the newest replaces the older one's link: a copy signed on it isn't filed, nothing chases it
    ok(await call("POST", "/api/signing", { employeeId: emp, items: [{ kind: "letter", refId: second, title: "Day-to-Day Probation Agreement", rid: "rid-d2d-2", linkId: "link-d2d-2", link }] }));
    const items = (await db.q<{ ref_id: number; returned_at: Date | null; return_note: string | null }>("select ref_id, returned_at, return_note from signing_items where employee_id = $1 order by id", [emp])).rows;
    assert.deepEqual(items.map((i) => [Number(i.ref_id), !!i.returned_at, i.return_note]), [
      [first, true, "Replaced by a newer version"],
      [second, false, null],
    ]);
  });
  // the owner, 24 Nov 2026: the payroll form sent as a PDF came back without the date of birth, ID and tax numbers (rows
  // of one-letter boxes): it goes as the details link, which fills every box of it
  test("the accountants' Employee Particulars goes as the details link, never as a PDF to box by hand", async () => {
    const fd = new FormData();
    fd.append("title", "Payroll form");
    fd.append("category", "payroll");
    fd.append("file", new Blob([fs.readFileSync(new URL("../../content/forms/employee-particulars-eform.pdf", import.meta.url))], { type: "application/pdf" }), "Ukuphila Kwezwe.pdf");
    const made = await fetch(`${base}/api/company-forms`, { method: "POST", headers: { cookie: jar }, body: fd });
    assert.equal(made.status, 200, await made.clone().text());
    const formId = ((await made.json()) as { id: number }).id;
    const emp = (await db.one<{ id: number }>("insert into employees (employee_no, first_name, last_name, job_title, start_date) values ('PF-PART1', 'Dineo', 'Masilela', 'Cashier', $1) returning id", [addDays(today, -3)]))!.id;
    const opt = ((await call("GET", `/api/employees/${emp}/to-sign`)).json!.options as { kind: string; refId: number; viaDetails?: boolean }[]).find((o) => o.kind === "form" && o.refId === formId)!;
    assert.equal(opt.viaDetails, true, "recognised by its own words, whatever it's called");
    const link = "https://puriflow-forms.onrender.com/?r=abcdefghij#k=abcdefghijklmnopqrstuvwxyz012345";
    const asPdf = await call("POST", "/api/signing", { employeeId: emp, items: [{ kind: "form", refId: formId, title: "Payroll form", rid: "rid-part-1", linkId: "link-part-1", link }] });
    assert.equal(asPdf.status, 400);
    assert.match(asPdf.json!.error, /goes as the details link/);
    // with a letter: the letter on its Forms link, and the details link (with the documents asked for) in the same send
    const letterDoc = (await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data) values ('employee', $1, 'letter', 'x.docx', 'application/octet-stream', 1, '\\x00') returning id", [emp]))!.id;
    const letter = (await db.one<{ id: number }>("insert into generated_letters (family_id, version, owner_type, owner_id, template_key, title, document_id) values (0, 1, 'employee', $1, 'letter-of-employment', 'Letter of Employment', $2) returning id", [emp, letterDoc]))!.id;
    const sent = await call("POST", "/api/signing", { employeeId: emp, items: [{ kind: "letter", refId: letter, title: "Letter of Employment", rid: "rid-part-2", linkId: "link-part-2", link }], ask: ["licence"], details: true });
    ok(sent);
    assert.equal(sent.json!.upload.details, true);
    assert.match(sent.json!.upload.link, /\/careers\/upload\//);
    const req = (await db.one<{ details: boolean; wanted: string[] }>("select details, wanted from document_requests where employee_id = $1 and revoked_at is null", [emp]))!;
    assert.equal(req.details, true);
    assert.deepEqual([...req.wanted].sort(), ["bank", "cv", "id", "licence", "qualifications"]);
  });
  // the owner, 24 Nov 2026: "candidates … have already submitted their ID … the AI will have to fill in the other rows on
  // the payroll particulars form"
  test("the payroll form from the file: the ID copy and bank letter as the AI read them, what the ID number says, the file; race and the like never guessed", async () => {
    const { sealedReading } = await import("../src/documents.js");
    const emp = (await db.one<{ id: number }>(
      "insert into employees (employee_no, first_name, last_name, phone, email, job_title, start_date, address_enc, emergency_contact) values ('PF-PFF1', 'Dineo', 'Masilela', '072 555 0101', 'dineo@example.com', 'Cashier', $1, $2, 'Lerato Masilela (Parent) 082 111 2222') returning id",
      [addDays(today, -10), crypto.seal("4 Elm Street, Diepsloot, 2189")],
    ))!.id;
    const read = async (category: string, reading: Record<string, unknown>) => {
      const d = (await db.one<{ id: number }>("insert into documents (owner_type, owner_id, category, filename, mime, size, data, sensitive) values ('employee', $1, $2, $3, 'application/pdf', 4, '\\x00', true) returning id", [emp, category, `${category}.pdf`]))!.id;
      await db.q("update documents set extracted = $2 where id = $1", [d, JSON.stringify(sealedReading({ kind: "document", summary: "", issues: [], ...reading }, category))]);
    };
    await read("id", { fullName: "Dineo Joy Masilela", idNumber: "8506150123089", dateOfBirth: "1985-06-15" });
    await read("bank", { bank: { bankName: "Capitec Bank", accountHolder: "M C Masilela", accountNumber: "1122334455", accountType: "Savings account", branchCode: "470010" } });
    const got = (await call("GET", `/api/employees/${emp}/particulars-from-file`)).json! as { answers: Record<string, string>; from: Record<string, string>; missing: { key: string; selfDeclared: boolean }[] };
    assert.deepEqual(
      [got.answers.idNumber, got.answers.dateOfBirth, got.answers.gender, got.answers.country, got.answers.fullNames, got.answers.bankName, got.answers.accountNumber, got.answers.accountType, got.answers.branchCode, got.answers.kin1Name, got.answers.kin1Relation, got.answers.kin1Cell, got.answers.physical],
      ["8506150123089", "1985-06-15", "Female", "South Africa", "Dineo Joy", "Capitec Bank", "1122334455", "Savings", "470010", "Lerato Masilela", "Parent", "082 111 2222", "4 Elm Street, Diepsloot, 2189"],
    );
    assert.equal(got.from.idNumber, "ID copy (read by AI)");
    assert.equal(got.from.gender, "From the ID number");
    assert.equal(got.from.physical, "Employee file");
    assert.deepEqual(got.missing.map((m) => [m.key, m.selfDeclared]), [["marital", true], ["race", true], ["disability", true]], "never guessed");
    assert.equal(got.answers.race, undefined);
    // what HR adds is checked as the link checks it
    assert.equal((await call("POST", `/api/employees/${emp}/particulars-from-file`, { answers: { marital: "Engaged" } })).status, 400);
    const made = await call("POST", `/api/employees/${emp}/particulars-from-file`, { answers: { marital: "Single" } });
    ok(made);
    const doc = (await db.one<{ category: string; filename: string; sensitive: boolean }>("select category, filename, sensitive from documents where id = $1", [made.json!.documentId]))!;
    assert.deepEqual(doc, { category: "payroll", filename: "Employee Particulars - Dineo Joy Masilela (from the file).pdf", sensitive: true });
    const text = await pdfText((await call("GET", `/api/documents/${made.json!.documentId}/download`)).pdf!);
    for (const t of ["Masilela", "Dineo Joy", "Capitec Bank", "Filled in by Puriflow HR", "ID copy (read by AI)", "Entered by HR: Marital status", "Not filled in or signed by the employee"]) assert.ok(text.includes(t), t);
    // the ID number, only on the ID copy, is on the file now
    assert.equal(crypto.unseal((await db.one<{ id_number_enc: string }>("select id_number_enc from employees where id = $1", [emp]))!.id_number_enc), "8506150123089");
  });
});

