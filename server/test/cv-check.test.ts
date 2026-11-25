// The CV check (14 Oct 2026): short flags HR scans first, strong in, lacks, ask about, kept tidy from what the AI
// returns; worked out for CVs read before the flags existed; and carried on the candidate list and board. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyseCv, cleanCvAnalysis, CvSchema, fromWire, ROLE_SETTING } from "../src/ai/cv.js";
import { ROLE_CHECKS, roleChecksText } from "../src/ai/cvroles.js";
import type { StructuredFn } from "../src/ai/documents.js";
import { cvCheck, cvFlags } from "../../shared/cvcheck.js";

const NOW = new Date("2026-10-14T10:00:00Z");

function rawCv(over: Record<string, unknown> = {}) {
  return {
    fullName: "Lerato Dube",
    contact: { email: null, phone: null, location: "Fourways" },
    employment: [{ employer: "Sizwe Attorneys", title: "Office Administrator", from: "2016-01", to: null, current: true, summary: "Runs the front office.", peopleManaged: null }],
    yearsExperienceStated: null,
    management: { hasManaged: false, years: null, teamSize: null, evidence: null },
    relevantExperience: { summary: "Office administration only.", years: null },
    qualifications: [],
    certifications: [],
    skills: ["Filing", "Reception"],
    software: ["Excel"],
    driversLicence: null,
    otherLicences: [],
    suitability: {
      rating: "possible",
      rationale: "Strong administration; no retail or till work shown.",
      requirements: [
        { requirement: "Administration", met: "yes", evidence: "Runs the front office" },
        { requirement: "Retail or till experience", met: "no", evidence: null },
      ],
    },
    strengths: [],
    concerns: [],
    missingInformation: [],
    interviewQuestions: [],
    flags: [
      { kind: "strong", topic: "  Office administration (10 years). ", evidence: "Runs the front office, ID 8501015800085" },
      { kind: "lacks", topic: "Retail experience", evidence: null },
      { kind: "lacks", topic: "retail experience", evidence: null },
      { kind: "ask", topic: "Till and cash handling", evidence: null },
      { kind: "ask", topic: "Why retail now", evidence: null },
      { kind: "ask", topic: "Weekend work", evidence: null },
      { kind: "ask", topic: "Notice period", evidence: null },
      { kind: "ask", topic: "Transport to Fourways", evidence: null },
    ],
    summary: "Office administrator.",
    ...over,
  };
}

test("flags are kept short and tidy: trimmed, no repeats, four a kind at most, quotes scrubbed", () => {
  const cv = cleanCvAnalysis(rawCv() as never, { now: NOW, vacancyTitle: "Retail Administrator" });
  assert.deepEqual(
    cv.flags.map((f) => `${f.kind}:${f.topic}`),
    ["strong:Office administration (10 years)", "lacks:Retail experience", "ask:Till and cash handling", "ask:Why retail now", "ask:Weekend work", "ask:Notice period"],
  );
  assert.doesNotMatch(JSON.stringify(cv.flags), /8501015800085/);
});

test("without a vacancy only the things to ask about stand: lacking needs a role", () => {
  const cv = cleanCvAnalysis(rawCv() as never, { now: NOW, vacancyTitle: null });
  assert.ok(cv.flags.length > 0);
  assert.ok(cv.flags.every((f) => f.kind === "ask"));
});

test("the AI is told to flag the experience the role needs that the career doesn't show", async () => {
  let system = "";
  const call = (async (_f: string, _s: unknown, sys: string) => {
    system = sys;
    return rawCv();
  }) as unknown as StructuredFn;
  const cv = await analyseCv({ data: Buffer.from("%PDF-1.4"), mime: "application/pdf" }, { title: "Retail Administrator" }, { call, now: NOW });
  assert.match(system, /full work history has no job in the setting the role needs/);
  assert.match(system, /never a personal attribute/);
  assert.equal(cv.flags.find((f) => f.kind === "lacks")?.topic, "Retail experience");
});

test("a CV read before the flags existed gets them from its requirements and gaps, so it needn't be read again", () => {
  const old = {
    suitability: {
      rating: "weak" as const,
      requirements: [
        { requirement: "Code 08 driver's licence", met: "no" },
        { requirement: "Plumbing or installation work", met: "unclear" },
        { requirement: "Customer service", met: "yes" },
      ],
    },
    gaps: [{ from: "2024-03", to: "2025-01", months: 11 }],
  };
  assert.deepEqual(cvFlags(old).map((f) => `${f.kind}:${f.topic}`), [
    "lacks:Code 08 driver's licence",
    "ask:Plumbing or installation work",
    "strong:Customer service",
    "ask:Gap Mar 2024 to Jan 2025",
  ]);
  const c = cvCheck(old, 4, 4)!;
  assert.equal(c.rating, "weak");
  assert.deepEqual(c.lacks, ["Code 08 driver's licence"]);
  assert.deepEqual(c.ask, ["Plumbing or installation work", "Gap Mar 2024 to Jan 2025"]);
});

test("a CV read for another vacancy keeps no verdict, nothing strong or lacking; only what to ask", () => {
  const cv = cleanCvAnalysis(rawCv() as never, { now: NOW, vacancyTitle: "Retail Administrator" });
  const c = cvCheck(cv, 3, 9)!;
  assert.equal(c.otherVacancy, true);
  assert.equal(c.rating, null);
  assert.deepEqual(c.strong, []);
  assert.deepEqual(c.lacks, []);
  assert.ok(c.ask.length > 0);
  assert.equal(cvCheck(null, null, 3), null);
});

// ---------------------------------------------------------------- the role-aware reading (the owner, 24 Oct 2026)

const row = (requirement: string, status: string, essential = true, finding = "") => ({ requirement, essential, basis: "role", status, evidence: null, finding });

/** A Retail Administrator read: office admin proven, POS transferable, retail a gap, quotations and supplier invoices not on the CV. */
function retailRead(over: Record<string, unknown> = {}) {
  return rawCv({
    suitability: {
      rating: "weak",
      rationale: "Ten years of office administration; no retail job.",
      requirements: [
        row("Office administration", "proven", true, "Ten years running a law firm's front office, including filing and diaries."),
        row("Quotations and invoicing", "not_evidenced", true, "The CV doesn't mention quotations or invoices; ask rather than assume."),
        row("POS system use", "transferable", true, "Uses Excel and a billing system at the firm, which may carry over; POS itself isn't shown."),
        row("Retail store or counter work", "gap", true, "Every job on the CV is in an office; none in a store."),
        row("Supplier invoices", "not_evidenced", false),
      ],
    },
    flags: [
      { kind: "strong", topic: "Office administration (10 years)", evidence: null },
      { kind: "lacks", topic: "Quotations", evidence: null },
    ],
    ...over,
  });
}

test("each need is proven, transferable, a gap or not on the CV, and the older yes/partly/no/unclear follows it", () => {
  const cv = cleanCvAnalysis(retailRead() as never, { now: NOW, vacancyTitle: "Retail Administrator" });
  assert.deepEqual(
    cv.suitability.requirements.map((r) => `${r.status}:${r.met}`),
    ["proven:yes", "not_evidenced:unclear", "transferable:partly", "gap:no", "not_evidenced:unclear"],
  );
  assert.match(cv.suitability.requirements[0]!.finding!, /law firm's front office/);
});

test("Not on the CV and gaps each come with their question; the finding is kept as written; other rows have none", async () => {
  const read = retailRead();
  const reqs = (read as { suitability: { requirements: Record<string, unknown>[] } }).suitability.requirements;
  reqs[0]!.question = "Should not be kept on a proven row?";
  reqs[1]!.question = "  Have you prepared or sent quotations or invoices? Which system did you use, or was a supervisor or admin responsible?  ";
  reqs[2]!.question = "Not on a transferable row?";
  reqs[3]!.question = "Have you worked behind a counter or in a store?";
  const cv = cleanCvAnalysis(read as never, { now: NOW, vacancyTitle: "Retail Administrator" });
  assert.deepEqual(
    cv.suitability.requirements.map((r) => r.question ?? null),
    [null, "Have you prepared or sent quotations or invoices? Which system did you use, or was a supervisor or admin responsible?", null, "Have you worked behind a counter or in a store?", null],
  );
  assert.equal(cv.suitability.requirements[1]!.finding, "The CV doesn't mention quotations or invoices; ask rather than assume.", "the finding unchanged");
  // the AI is asked for it, with the owner's examples, keeping the meaning
  let system = "";
  const call = (async (_f: string, _s: unknown, sys: string) => ((system = sys), rawCv())) as unknown as StructuredFn;
  await analyseCv({ data: Buffer.from("%PDF-1.4"), mime: "application/pdf" }, { title: "Retail Administrator" }, { call, now: NOW });
  assert.match(system, /4b\. For each not_evidenced and gap row, write its question/);
  assert.match(system, /Keep its meaning exactly/);
  assert.match(system, /was a supervisor or admin responsible for that/);
  assert.match(system, /the cash on hand against the system, the card machine against the system/);
  assert.ok("question" in (CvSchema.shape.suitability.shape.requirements.element.shape as Record<string, unknown>), "the row asks for it");
});

test("missing evidence alone never makes a CV weak: one essential gap is a possible match", () => {
  const cv = cleanCvAnalysis(retailRead() as never, { now: NOW, vacancyTitle: "Retail Administrator" });
  assert.equal(cv.suitability.rating, "possible", "the AI's 'weak' rested on things the CV just doesn't mention");
  // two essential gaps: weak
  const two = retailRead();
  (two.suitability as { requirements: unknown[] }).requirements.push(row("Cash and card handling, cash-ups", "gap"));
  assert.equal(cleanCvAnalysis(two as never, { now: NOW, vacancyTitle: "Retail Administrator" }).suitability.rating, "weak");
  // strong only when every essential is proven
  const allProven = retailRead({
    suitability: { rating: "strong", rationale: "", requirements: [row("Office administration", "proven"), row("Supplier invoices", "not_evidenced", false)] },
  });
  assert.equal(cleanCvAnalysis(allProven as never, { now: NOW, vacancyTitle: "Retail Administrator" }).suitability.rating, "strong");
  const oneTransferable = retailRead({ suitability: { rating: "strong", rationale: "", requirements: [row("Office administration", "proven"), row("POS system use", "transferable")] } });
  assert.equal(cleanCvAnalysis(oneTransferable as never, { now: NOW, vacancyTitle: "Retail Administrator" }).suitability.rating, "possible");
});

test("a gap is listed under Lacks; an essential the CV doesn't mention is something to ask about, never a lack", () => {
  const cv = cleanCvAnalysis(retailRead() as never, { now: NOW, vacancyTitle: "Retail Administrator" });
  const by = (k: string) => cv.flags.filter((f) => f.kind === k).map((f) => f.topic);
  assert.deepEqual(by("lacks"), ["Retail store or counter work"]);
  assert.ok(by("ask").includes("Quotations"), "the AI's own 'lacks' for it moved to ask");
  assert.ok(!by("ask").includes("Quotations and invoicing"), "and isn't listed twice");
  assert.deepEqual(by("ask"), ["Quotations"]);
  // an essential not on the CV that the AI didn't flag is added to ask, after the AI's own
  const more = retailRead();
  (more.suitability as { requirements: unknown[] }).requirements.push(row("Cash and card handling, cash-ups", "not_evidenced"));
  const flagged = cleanCvAnalysis(more as never, { now: NOW, vacancyTitle: "Retail Administrator" }).flags;
  assert.deepEqual(flagged.filter((f) => f.kind === "ask").map((f) => f.topic), ["Quotations", "Cash and card handling, cash-ups"]);
  assert.deepEqual(flagged.filter((f) => f.kind === "lacks").map((f) => f.topic), ["Retail store or counter work"]);
  assert.ok(!by("ask").includes("Supplier invoices"), "only essentials are added");
  // the candidate list reads the same
  const c = cvCheck(cv, 1, 1)!;
  assert.deepEqual(c.lacks, ["Retail store or counter work"]);
  assert.ok(c.ask.includes("Quotations"));
});

test("every role has its own checklist, and the AI checks the CV against it", async () => {
  for (const slug of Object.keys(ROLE_SETTING)) {
    const checks = ROLE_CHECKS[slug];
    assert.ok(checks && checks.length >= 6, `${slug} has a checklist`);
    assert.ok(checks.filter((c) => c.essential).length >= 3, `${slug} marks its essentials`);
    assert.equal(new Set(checks.map((c) => c.area.toLowerCase())).size, checks.length, `${slug}: no repeats`);
  }
  assert.equal(roleChecksText("no-such-role"), null);
  const prompts: Record<string, string> = {};
  for (const slug of ["admin-assistant", "store-manager"]) {
    const call = (async (_f: string, _s: unknown, _sys: string, content: { type: string; text?: string }[]) => {
      prompts[slug] = content.map((c) => c.text ?? "").join("\n");
      return rawCv();
    }) as unknown as StructuredFn;
    await analyseCv({ data: Buffer.from("%PDF-1.4"), mime: "application/pdf" }, { title: slug, checks: roleChecksText(slug) }, { call, now: NOW });
  }
  // the Retail Administrator list the owner gave
  for (const area of ["Quotations and invoicing", "POS system use", "Supplier invoices", "Stock control and stock-on-hand accuracy", "Coordinating with other departments"])
    assert.match(prompts["admin-assistant"]!, new RegExp(area.replace(/[()]/g, "\\$&")));
  assert.match(prompts["admin-assistant"]!, /<role_checks>[\s\S]*\* Quotations and invoicing[\s\S]*- Supplier invoices/);
  // a different role is checked for different work
  assert.match(prompts["store-manager"]!, /\* Managing staff and rosters/);
  assert.doesNotMatch(prompts["store-manager"]!, /Quotations and invoicing/);
});

test("the AI is told not to invent, to keep proven apart from transferable, and to test what's missing rather than assume", async () => {
  let system = "";
  const call = (async (_f: string, _s: unknown, sys: string) => {
    system = sys;
    return rawCv();
  }) as unknown as StructuredFn;
  await analyseCv({ data: Buffer.from("%PDF-1.4"), mime: "application/pdf" }, { title: "Retail Administrator" }, { call, now: NOW });
  assert.match(system, /Never invent or assume[^.]*duties/);
  assert.match(system, /what it reasonably suggests/);
  assert.match(system, /Look past the job title to the work/);
  assert.match(system, /never call it proven/);
  assert.match(system, /A skill only listed on the CV, with no job where it was used, is transferable at most/);
  assert.match(system, /don't assume the person can't: it is something to verify, not a gap/);
  assert.match(system, /Missing evidence alone never makes a CV weak/);
  assert.match(system, /'good communication skills'/);
  assert.match(system, /No generic questions/);
  assert.match(system, /no Puriflow prices, products or procedures/);
});

test("duties, questions and scenarios are kept tidy; no scenarios without a vacancy", () => {
  const duties = ["Prepared quotations for corporate clients", "ID 8501015800085 checked", ...Array.from({ length: 10 }, (_, i) => `Duty ${i}`)];
  const raw = retailRead({
    employment: [{ employer: "Sizwe Attorneys", title: "Office Administrator", from: "2016-01", to: null, current: true, summary: "Front office.", duties, peopleManaged: null }],
    interviewQuestions: [
      { question: "Have you prepared quotations or invoices? Walk us through one.", why: "Not on the CV; essential for the role.", requirement: "Quotations and invoicing" },
      { question: "What would you do first on a busy Saturday?", why: "Prioritising.", requirement: null },
    ],
    scenarios: [
      { scenario: "A supplier invoice doesn't match the stock delivered.", tests: "Supplier invoices", lookFor: ["Count again", "Check the delivery note", "Count again", "Tell the supplier", "Don't change records yet", "Escalate", "Extra"] },
      { scenario: " ", tests: "", lookFor: [] },
    ],
  });
  const cv = cleanCvAnalysis(raw as never, { now: NOW, vacancyTitle: "Retail Administrator" });
  assert.equal(cv.employment[0]!.duties!.length, 8);
  assert.doesNotMatch(JSON.stringify(cv.employment), /8501015800085/, "ID numbers are scrubbed");
  assert.equal(cv.interviewQuestions[0]!.requirement, "Quotations and invoicing");
  assert.ok(!("requirement" in cv.interviewQuestions[1]!));
  assert.equal(cv.scenarios!.length, 1);
  assert.deepEqual(cv.scenarios![0]!.lookFor, ["Count again", "Check the delivery note", "Tell the supplier", "Don't change records yet", "Escalate"]);
  assert.deepEqual(cleanCvAnalysis(raw as never, { now: NOW, vacancyTitle: null }).scenarios, []);
  // an empty requirement from the AI reads as none
  const wire = fromWire({ ...(raw as object), interviewQuestions: [{ question: "Q", why: "W", requirement: "" }] } as never);
  assert.equal(wire.interviewQuestions[0]!.requirement, null);
});

test("a CV read before the role-aware reading still shows: no status, its own yes/no", () => {
  const cv = cleanCvAnalysis(rawCv() as never, { now: NOW, vacancyTitle: "Retail Administrator" });
  assert.deepEqual(cv.suitability.requirements.map((r) => [r.met, r.status]), [["yes", undefined], ["no", undefined]]);
  assert.equal(cv.scenarios, undefined);
  assert.equal(cv.employment[0]!.duties, undefined);
});

test("the answer form asks for each job's duties before the rows, and the rows before the verdict", () => {
  const keys = Object.keys(CvSchema.shape);
  assert.ok(keys.indexOf("employment") < keys.indexOf("suitability"));
  assert.ok(keys.indexOf("suitability") < keys.indexOf("interviewQuestions"));
  assert.ok(keys.indexOf("interviewQuestions") < keys.indexOf("scenarios"));
  const job = CvSchema.shape.employment.element.shape;
  assert.ok("duties" in job);
  const reqKeys = Object.keys(CvSchema.shape.suitability.shape.requirements.element.shape);
  assert.ok(reqKeys.indexOf("status") < reqKeys.indexOf("finding"));
  const sKeys = Object.keys(CvSchema.shape.suitability.shape);
  assert.ok(sKeys.indexOf("requirements") < sKeys.indexOf("rating"));
});

// ---------------------------------------------------------------- with a throwaway database

const DB = process.env.TEST_DATABASE_URL;
test("the candidate list and board carry the CV check", { skip: !DB && "set TEST_DATABASE_URL to a throwaway database to run" }, async (t) => {
  const { config } = await import("../src/config.js");
  config.databaseUrl = DB!;
  const { connect, db, one, q } = await import("../src/db.js");
  const { candidateRows } = await import("../src/pipeline.js");
  await connect();
  const tag = Date.now().toString(36);
  const vac = (await one<{ id: number }>("insert into vacancies (title, slug, status) values ('Retail Administrator', $1, 'open') returning id", [`cv-${tag}`]))!.id;
  const cv = cleanCvAnalysis(rawCv() as never, { now: NOW, vacancyTitle: "Retail Administrator" });
  const read = (await one<{ id: number }>(
    "insert into candidates (first_name, last_name, vacancy_id, ai_profile) values ('Lerato', $1, $2, $3) returning id",
    [`Dube-${tag}`, vac, JSON.stringify({ cv, vacancyId: vac })],
  ))!.id;
  const unread = (await one<{ id: number }>("insert into candidates (first_name, last_name, vacancy_id) values ('Sipho', $1, $2) returning id", [`Ndlovu-${tag}`, vac]))!.id;
  // tidy up, then close the pool
  t.after(async () => {
    await q("delete from candidates where id = any($1::int[])", [[read, unread]]);
    await q("delete from vacancies where id = $1", [vac]);
    await db().end();
  });

  const rows = await candidateRows({ ids: [read, unread] });
  const a = rows.find((r) => r.id === read)!;
  assert.equal(a.cv?.rating, "possible");
  assert.deepEqual(a.cv?.lacks, ["Retail experience"]);
  assert.ok(!("cv_raw" in a) && !("cv_for" in a), "the raw analysis stays on the server");
  assert.equal(rows.find((r) => r.id === unread)!.cv, null);
});

test("an essential need the CV doesn't show is always listed under Lacks, and the verdict follows the essentials", () => {
  // the AI called it strong and forgot the flag: an admin-only CV for a retail role
  const over = {
    suitability: {
      rating: "strong",
      rationale: "Strong administration.",
      requirements: [
        { requirement: "Office administration", essential: true, basis: "stated", met: "yes", evidence: "Runs the front office" },
        { requirement: "Retail or till experience", essential: true, basis: "implied", met: "no", evidence: null },
        { requirement: "Pastel", essential: false, basis: "stated", met: "no", evidence: null },
      ],
    },
    flags: [{ kind: "strong", topic: "Office administration", evidence: null }],
  };
  const cv = cleanCvAnalysis(rawCv(over) as never, { now: NOW, vacancyTitle: "Retail Administrator" });
  assert.equal(cv.suitability.rating, "possible");
  assert.deepEqual(cv.flags.filter((f) => f.kind === "lacks").map((f) => f.topic), ["Retail or till experience"], "only essentials are added");
  // already flagged in other words: not listed twice
  const flagged = cleanCvAnalysis(rawCv({ ...over, flags: [{ kind: "lacks", topic: "Retail experience", evidence: null }] }) as never, { now: NOW, vacancyTitle: "Retail Administrator" });
  assert.equal(flagged.flags.filter((f) => f.kind === "lacks").length, 1);
  // two essentials missing: weak
  const two = { ...over, suitability: { ...over.suitability, requirements: [...over.suitability.requirements, { requirement: "Cash handling", essential: true, basis: "implied", met: "no", evidence: null }] } };
  assert.equal(cleanCvAnalysis(rawCv(two) as never, { now: NOW, vacancyTitle: "Retail Administrator" }).suitability.rating, "weak");
  // without a vacancy there is nothing to lack
  assert.ok(cleanCvAnalysis(rawCv(over) as never, { now: NOW, vacancyTitle: null }).flags.every((f) => f.kind === "ask"));
});

test("the AI works step by step and is told where the role's experience comes from", async () => {
  let system = "";
  let user = "";
  const call = (async (_f: string, _s: unknown, sys: string, content: { type: string; text?: string }[]) => {
    system = sys;
    user = content.map((c) => c.text ?? "").join("\n");
    return rawCv();
  }) as unknown as StructuredFn;
  await analyseCv({ data: Buffer.from("%PDF-1.4"), mime: "application/pdf" }, { title: "Retail Administrator", setting: ROLE_SETTING["admin-assistant"] }, { call, now: NOW });
  assert.match(system, /1\. Read each job's duties[\s\S]*2\. What the career shows[\s\S]*3\. What the role needs[\s\S]*4\. Judge each row[\s\S]*5\. The verdict comes last/);
  assert.match(user, /comes from: retail store administration/);
});

// the owner, 23 Nov 2026: "Add N referees from the CV": the reading keeps the referees with a way to reach them
test("referees on the CV: empty details are null; one with no phone or email isn't kept", () => {
  const out = fromWire({ referees: [{ name: "Mary Khumalo", company: "Spar", relationship: "", phone: "082 111 2222", email: "" }, { name: "Available on request", company: "", relationship: "", phone: "", email: "" }] } as never) as unknown as { referees: unknown[] };
  assert.deepEqual(out.referees, [{ name: "Mary Khumalo", company: "Spar", relationship: null, phone: "082 111 2222", email: null }]);
  assert.ok("referees" in CvSchema.shape, "asked of the AI");
});
