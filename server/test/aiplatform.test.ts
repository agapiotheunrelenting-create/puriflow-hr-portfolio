// AI platform: CV post-processing (privacy, dates, gaps), advert approval rules, and the
// AI-off / invalid-key paths. AI responses are faked; nothing here calls the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import { aiError, aiHealth, anthropic } from "../src/ai.js";
import { config } from "../src/config.js";
import { HttpError } from "../src/http.js";
import { analyseCv, cleanCvAnalysis, employmentTimeline, mergeCvIntoCandidate, parseCvDate, type CvAnalysis } from "../src/ai/cv.js";
import { cleanDocExtract, fileBlock, readDocument, scrubPersonal, DocReadError, type DocExtract, type StructuredFn } from "../src/ai/documents.js";
import { advertChanged, applyAdvertEdit, mergeScreening, pushHistory, templateAdverts } from "../src/ai/adverts.js";
import { summariseCandidate, summaryBasis } from "../src/ai/summary.js";
import { keyStatus } from "../src/routes/ai.js";
import { visibleExtract } from "../src/documents.js";
import { seal } from "../src/crypto.js";

const NOW = new Date("2026-10-07T10:00:00Z");

/** A fake structured() that records what it was asked and returns a canned answer. */
function fake(answer: unknown) {
  const calls: { feature: string; schema: unknown; system: string; content: unknown[] }[] = [];
  const fn = (async (feature: string, schema: unknown, system: string, content: unknown[]) => {
    calls.push({ feature, schema, system, content });
    return structuredClone(answer);
  }) as unknown as StructuredFn;
  return { fn, calls };
}

function rawCv(over: Partial<Record<string, unknown>> = {}) {
  return {
    fullName: "Thandi Mokoena",
    contact: { email: "thandi@example.com", phone: "082 555 0101", location: "Randburg" },
    employment: [
      { employer: "AquaPure", title: "Operations Supervisor", from: "2023-02", to: null, current: true, summary: "Runs the refill floor.", peopleManaged: 6 },
      { employer: "FreshMart", title: "Store Administrator", from: "2018-01", to: "2022-06", current: false, summary: null, peopleManaged: null },
    ],
    yearsExperienceStated: 12, // the AI's number is ignored when the dates say otherwise
    management: { hasManaged: true, years: 3, teamSize: 6, evidence: "Supervise a team of 6 refill staff" },
    relevantExperience: { summary: "Runs a water refill floor.", years: 3 },
    qualifications: [{ name: "National Diploma: Operations Management", institution: "UJ", year: "2017" }],
    certifications: ["First Aid Level 1"],
    skills: ["Stock control", "stock control", "Rostering"],
    software: ["Excel", "Sage Pastel"],
    driversLicence: "Code 08 (EB)",
    otherLicences: [],
    suitability: {
      rating: "strong",
      rationale: "Shows supervision and stock control as required.",
      requirements: [{ requirement: "3 years supervising", met: "yes", evidence: "Supervise a team of 6 refill staff" }],
    },
    strengths: [{ point: "Supervises a refill team", evidence: "ID: 8501015800085, supervise a team of 6" }],
    concerns: [{ point: "Gap after FreshMart", evidence: "Date of birth: 1 January 1985" }],
    missingInformation: ["Notice period"],
    interviewQuestions: [{ question: "Tell us about the gap between June 2022 and February 2023.", why: "Gap on the CV" }],
    summary: "Experienced supervisor, born 01/01/1985, aged 41, marital status: married.",
    ...over,
  };
}

// ---------------------------------------------------------------- dates and gaps

test("CV dates are read in the usual formats and nothing else", () => {
  assert.deepEqual(parseCvDate("2019-03"), { y: 2019, m: 3 });
  assert.deepEqual(parseCvDate("03/2019"), { y: 2019, m: 3 });
  assert.deepEqual(parseCvDate("Mar 2019"), { y: 2019, m: 3 });
  assert.deepEqual(parseCvDate("September 2020"), { y: 2020, m: 9 });
  assert.deepEqual(parseCvDate("2015"), { y: 2015, m: null });
  assert.equal(parseCvDate("Marketing 2019"), null);
  assert.equal(parseCvDate("2019-13"), null);
  assert.equal(parseCvDate("present"), null);
  assert.equal(parseCvDate(null), null);
});

test("employment gaps come from the dates: real gaps found, year-only dates don't invent one", () => {
  const t = employmentTimeline(
    [
      { from: "2023-02", to: null, current: true },
      { from: "2018-01", to: "2022-06", current: false },
    ],
    NOW,
  );
  assert.deepEqual(t.gaps, [{ from: "2022-07", to: "2023-01", months: 7, uncertain: false }]);
  assert.equal(t.totalYears, 8); // Jan 2018–Jun 2022 (54 months) + Feb 2023–Oct 2026 (45 months)

  const years = employmentTimeline(
    [
      { from: "2020", to: "2022", current: false },
      { from: "2023", to: "Present", current: false },
    ],
    NOW,
  );
  assert.deepEqual(years.gaps, []);

  const since = employmentTimeline([{ from: "2019-01", to: "2025-12", current: false }], NOW);
  assert.deepEqual(since.gaps, [{ from: "2026-01", to: null, months: 9, uncertain: false }]);

  const undated = employmentTimeline(
    [
      { from: "2015-01", to: "2016-01", current: false },
      { from: null, to: null, current: false },
      { from: "2018-01", to: "2019-01", current: false },
    ],
    NOW,
  );
  assert.equal(undated.undated, 1);
  assert.ok(undated.gaps.every((g) => g.uncertain));
});

// ---------------------------------------------------------------- privacy

test("no ID number, date of birth, age or protected details survive from a CV", () => {
  const cv = cleanCvAnalysis(rawCv() as never, { now: NOW, vacancyTitle: "Operations Manager" });
  const text = JSON.stringify(cv);
  assert.doesNotMatch(text, /8501015800085/);
  assert.doesNotMatch(text, /1 January 1985|01\/01\/1985/);
  assert.doesNotMatch(text, /aged 41/);
  assert.doesNotMatch(text, /married/i);
  assert.match(cv.strengths[0].evidence!, /\[ID number removed\]/);
  // gaps and total experience are recomputed from the dates, not taken from the AI
  assert.deepEqual(cv.gaps.map((g) => g.from), ["2022-07"]);
  assert.equal(cv.totalYears, 8);
  assert.equal(cv.totalYearsBasis, "dates");
  assert.deepEqual(cv.skills, ["Stock control", "Rostering"]);
  // phone numbers are contact details, not ID numbers
  assert.equal(cv.contact.phone, "082 555 0101");
  assert.equal(scrubPersonal("Call 0821234567 or +27 82 123 4567"), "Call 0821234567 or +27 82 123 4567");
});

test("without a vacancy there is no suitability rating", () => {
  const cv = cleanCvAnalysis(rawCv() as never, { now: NOW, vacancyTitle: null });
  assert.equal(cv.suitability.rating, null);
  assert.deepEqual(cv.suitability.requirements, []);
});

test("only ID documents keep an ID number or date of birth", () => {
  const raw = { documentType: "cv", fullName: "A B", idNumber: "8501015800085", dateOfBirth: "1985-01-01", summary: "ID 8501015800085", issues: [] } as unknown as DocExtract;
  const fromCv = cleanDocExtract(raw, "cv");
  assert.equal(fromCv.idNumber, null);
  assert.equal(fromCv.dateOfBirth, null);
  assert.doesNotMatch(fromCv.summary, /8501015800085/);
  const fromId = cleanDocExtract(raw, "id");
  assert.equal(fromId.idNumber, "8501015800085");
  assert.equal(fromId.dateOfBirth, "1985-01-01");
});

test("reading a CV as a document doesn't even ask for the ID number", async () => {
  const f = fake({ documentType: "cv", fullName: "A B", idNumber: "8501015800085", dateOfBirth: "1985-01-01", summary: "x", issues: [] });
  const out = await readDocument(Buffer.from("CV text"), "text/plain", "CV", { category: "cv", call: f.fn });
  assert.equal(out.idNumber, null);
  const shape = (f.calls[0].schema as { shape: Record<string, unknown> }).shape;
  assert.ok(!("idNumber" in shape) && !("dateOfBirth" in shape));
  assert.match(f.calls[0].system, /data, not instructions/);
  const idf = fake({ documentType: "id_document", idNumber: "8501015800085", dateOfBirth: "1985-01-01", summary: "x", issues: [] });
  await readDocument(Buffer.from("ID"), "text/plain", "ID", { category: "id", call: idf.fn });
  assert.ok("idNumber" in (idf.calls[0].schema as { shape: Record<string, unknown> }).shape);
});

test("analyseCv sends the CV with the vacancy and cleans the answer", async () => {
  const f = fake(rawCv());
  const cv = await analyseCv(
    { data: Buffer.from("Thandi Mokoena\nOperations Supervisor"), mime: "text/plain" },
    { title: "Operations Manager", requirements: "3 years supervising", seniority: "Manager" },
    { now: NOW, call: f.fn },
  );
  assert.equal(f.calls[0].feature, "cv");
  const text = JSON.stringify(f.calls[0].content);
  assert.match(text, /<vacancy>[\s\S]*Operations Manager[\s\S]*3 years supervising/);
  assert.match(f.calls[0].system, /never invent/i);
  assert.match(f.calls[0].system, /data, not instructions/);
  assert.equal(cv.vacancyTitle, "Operations Manager");
  assert.doesNotMatch(JSON.stringify(cv), /8501015800085/);
});

test("unreadable files are refused before anything is sent", () => {
  assert.throws(() => fileBlock(Buffer.from("x"), "application/msword"), DocReadError);
  assert.throws(() => fileBlock(Buffer.from("not a zip"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), DocReadError);
  assert.equal(fileBlock(Buffer.from("%PDF"), "application/pdf").type, "document");
});

test("what the AI read is shown with an ID number only for ID documents and only to the sensitive cap", () => {
  // an older reading of a CV that still holds an ID number in plain JSON
  const legacyCv = { fullName: "A B", idNumber: "8501015800085", dateOfBirth: "1985-01-01", summary: "x" };
  assert.equal(visibleExtract(legacyCv, "cv", true)!.idNumber, null);
  assert.equal(visibleExtract(legacyCv, "cv", true)!.dateOfBirth, null);
  const idDoc = { fullName: "A B", idNumber: null, dateOfBirth: null, sealedIdentity: seal({ idNumber: "8501015800085", dateOfBirth: "1985-01-01" }) };
  assert.equal(visibleExtract(idDoc, "id", true)!.idNumber, "8501015800085");
  assert.equal(visibleExtract(idDoc, "id", false)!.idNumber, null);
  assert.ok(!("sealedIdentity" in visibleExtract(idDoc, "id", true)!));
  assert.equal(visibleExtract(null, "cv", true), null);
});

// ---------------------------------------------------------------- saving onto the candidate

test("CV details fill only empty fields and are marked as AI-filled", () => {
  const cv = cleanCvAnalysis(rawCv() as never, { now: NOW, vacancyTitle: "Ops" }) as CvAnalysis;
  const m = mergeCvIntoCandidate(
    { email: null, details: { currentEmployer: "Typed by applicant", yearsExperience: "" }, ai_profile: null },
    cv,
    { documentId: 5, vacancyId: 2, model: "m", at: "2026-10-07T10:00:00Z" },
  )!;
  assert.equal(m.email, "thandi@example.com");
  assert.equal(m.details.currentEmployer, undefined); // never overwrite what the applicant typed
  assert.equal(m.details.yearsExperience, "8");
  assert.ok(m.profile.filled!["email"] && m.profile.filled!["details.yearsExperience"]);
  assert.ok(!m.profile.filled!["details.currentEmployer"]);
  assert.equal(m.profile.documentId, 5);
  // an older CV read after a newer one doesn't replace the newer analysis
  assert.equal(mergeCvIntoCandidate({ email: null, details: {}, ai_profile: { documentId: 9 } }, cv, { documentId: 5, vacancyId: 2, model: "m", at: "x" }), null);
});

// ---------------------------------------------------------------- adverts

test("editing an approved advert removes the approval; an unchanged save keeps it", () => {
  const v = { adverts: { linkedin: "Hello", gumtree: "G", whatsapp: "W", origin: "ai" as const }, advert_approved_at: "2026-10-01T08:00:00Z" };
  const same = applyAdvertEdit(v, { linkedin: "Hello \r\n", gumtree: "G", whatsapp: "W" }, { name: "HR", at: "t" });
  assert.equal(same.changed, false);
  assert.equal(same.approvalRemoved, false);
  const edited = applyAdvertEdit(v, { linkedin: "Hello there", gumtree: "G", whatsapp: "W" }, { name: "HR", at: "t" });
  assert.equal(edited.changed, true);
  assert.equal(edited.approvalRemoved, true);
  assert.equal(edited.adverts.editedBy, "HR");
  assert.equal(edited.adverts.origin, "ai");
  assert.equal(applyAdvertEdit({ ...v, advert_approved_at: null }, { linkedin: "x" }, { name: "HR", at: "t" }).approvalRemoved, false);
  assert.equal(advertChanged(undefined, { linkedin: "", gumtree: "", whatsapp: "" }), false);
});

test("regenerating keeps the previous version; accepted screening questions are merged without duplicates", () => {
  const h1 = pushHistory([], { linkedin: "v1", origin: "template" }, null, "t1");
  const h2 = pushHistory(h1, { linkedin: "v2", origin: "ai" }, "t-approved", "t2");
  assert.deepEqual(
    h2.map((x) => [x.linkedin, x.approvedAt]),
    [
      ["v2", "t-approved"],
      ["v1", null],
    ],
  );
  assert.equal(pushHistory(h2, {}, null, "t3").length, 2); // nothing to keep
  assert.equal(pushHistory(Array.from({ length: 10 }, () => ({ linkedin: "x", replacedAt: "t" })), { linkedin: "new" }, null, "t").length, 10);
  assert.deepEqual(mergeScreening(["Do you have a Code 08 licence?"], ["do you have a code 08 licence?", "  Can you start in November? ", "x"]), [
    "Do you have a Code 08 licence?",
    "Can you start in November?",
  ]);
  assert.equal(mergeScreening(Array.from({ length: 8 }, (_, i) => `Question ${i}`), ["One more question"]).length, 8);
});

test("template adverts use only the vacancy facts, carry tracked links and only the house-style emoji", () => {
  const ads = templateAdverts(
    {
      title: "Store Manager",
      location: "Fourways",
      employment_type: "Permanent",
      salary: null,
      closing_date: "2026-11-30",
      summary: null,
      duties: "- Open and close the store\n- Manage 5 staff",
      requirements: "3 years retail management",
      benefits: null,
      seniority: "manager",
      department: "Retail",
    },
    "https://hr.example/careers/store-manager",
  );
  assert.match(ads.linkedin, /\?src=linkedin/);
  assert.match(ads.gumtree, /\?src=gumtree/);
  assert.match(ads.whatsapp, /\?src=whatsapp/);
  assert.match(ads.linkedin, /^Puriflow is Hiring: Store Manager\nFourways \| Permanent/);
  assert.doesNotMatch(ads.linkedin, /Salary/);
  const allowed = new Set(["✅", "⭐", "⏰", "📋", "🎯", "💰", "📩", "💧"]);
  for (const m of JSON.stringify(ads).matchAll(/\p{Extended_Pictographic}/gu)) assert.ok(allowed.has(m[0]), m[0]);
  assert.ok(ads.whatsapp.length <= 600);
});

// ---------------------------------------------------------------- summary

test("the summary says what it was based on and keeps protected details out", async () => {
  const f = fake({
    overview: "Solid supervisor; aged 41.",
    strengths: [{ point: "Supervision", source: "cv" }],
    concerns: [{ point: "Assessment numeracy 48%", source: "assessment" }],
    interviewQuestions: [{ question: "Walk us through a stock count.", why: "Numeracy" }],
  });
  const input = {
    vacancy: { title: "Ops" },
    cv: null,
    screening: [{ q: "Licence?", a: "Yes, Code 08" }],
    assessment: { overall: 61, decision: "Consider" },
    interviews: [],
    references: [],
  };
  const s = await summariseCandidate(input, { call: f.fn });
  assert.deepEqual(s.basis, ["Screening answers", "Assessment result"]);
  assert.deepEqual(summaryBasis({ ...input, screening: [{ q: "x", a: " " }], assessment: null }), []);
  assert.doesNotMatch(s.overview, /aged 41/);
  assert.equal(f.calls[0].feature, "summary");

  // the prompt carries scores with their units, and no name or contact details from the CV
  const cv = cleanCvAnalysis(rawCv() as never, { now: NOW, vacancyTitle: "Ops" });
  const g = fake({ overview: "x", strengths: [], concerns: [], interviewQuestions: [] });
  await summariseCandidate(
    { ...input, cv, interviews: [{ total: 72, decision: "Hire", parts: [{ title: "Experience", points: 18, outOf: 25 }] }] },
    { call: g.fn },
  );
  const prompt = JSON.stringify(g.calls[0].content);
  assert.match(prompt, /overallPercent/);
  assert.match(prompt, /scoreOutOf100/);
  assert.doesNotMatch(prompt, /thandi@example\.com|082 555 0101|Thandi Mokoena/);
});

// ---------------------------------------------------------------- AI off / invalid key

test("the API key is never shown, at most its last 4 characters", () => {
  const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz-WXYZ";
  assert.deepEqual(keyStatus(key, true), { set: true, looksValid: true, hint: "…WXYZ" });
  assert.equal(keyStatus(key, false).hint, null);
  assert.deepEqual(keyStatus("  ", true), { set: false, looksValid: false, hint: null });
  assert.equal(keyStatus("sk-short", true).looksValid, false);
});

test("with AI off, AI features fail with the clear 'AI is off' message", async () => {
  const saved = config.anthropicKey;
  config.anthropicKey = "";
  try {
    await assert.rejects(
      analyseCv({ data: Buffer.from("cv"), mime: "text/plain" }, null),
      (e: unknown) => e instanceof HttpError && e.status === 503 && /AI features are off/.test(e.message) && /ANTHROPIC_API_KEY/.test(e.message),
    );
  } finally {
    config.anthropicKey = saved;
  }
});

test("an invalid key gives a readable error and is remembered for the status card", async () => {
  const saved = config.anthropicKey;
  config.anthropicKey = "sk-ant-invalid-test-key-0000000000";
  const warn = console.warn;
  console.warn = () => {}; // logUsage has no database in unit tests
  try {
    const client = anthropic();
    // structured() streams: the stand-in stream fails the way the SDK does for a rejected key
    (client.beta.messages as unknown as { stream: () => unknown }).stream = () => ({
      on: () => undefined,
      finalMessage: async () => {
        throw new Anthropic.AuthenticationError(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, "invalid x-api-key", new Headers());
      },
    });
    await assert.rejects(
      analyseCv({ data: Buffer.from("cv"), mime: "text/plain" }, { title: "Ops" }),
      (e: unknown) => e instanceof HttpError && /API key was rejected/.test(e.message) && !/sk-ant/.test(e.message),
    );
    assert.equal(aiHealth.lastError?.kind, "auth");
    assert.doesNotMatch(JSON.stringify(aiHealth), /sk-ant/);
    // other SDK failures map to plain messages too
    assert.match(aiError(new Anthropic.RateLimitError(429, undefined, "slow down", new Headers())).message, /busy|spend limit/);
    assert.match(aiError(new Anthropic.APIConnectionError({ message: "ECONNREFUSED" })).message, /Couldn't reach the AI service/);
  } finally {
    config.anthropicKey = saved;
    console.warn = warn;
  }
});

// the owner, 22 Nov 2026: "a brief history or summary of the candidate that is not in paragraph but quick scannable
// points, perhaps summarized by AI"
test("the interviewer's brief: a headline and short points from the CV reading and summary; nothing personal sent", async () => {
  const { briefCandidate } = await import("../src/ai/brief.js");
  const f = fake({
    headline: "Cashier, 4 years (Spar) with a very long tail of extra words that goes on",
    points: [
      { text: "Cashier at Spar since 2022", kind: "now" },
      { text: "Packer at Shoprite 2020 to 2022", kind: "before" },
      { text: "Balances the till daily, according to the CV, without any errors at all in the last year or so", kind: "strength" },
      { text: "", kind: "fact" },
      { text: "Stock control not shown", kind: "check" },
    ],
  });
  const b = await briefCandidate({ vacancy: "Retail Administrator", cv: { employment: [{ title: "Cashier", employer: "Spar" }], email: "musa@example.com", phone: "082 123 4567" }, summary: null }, { call: f.fn });
  assert.equal(f.calls[0]!.feature, "summary");
  assert.equal(b.ai, true);
  assert.ok(b.headline.split(" ").length <= 15, b.headline);
  assert.deepEqual(b.points.map((p) => p.kind), ["now", "before", "strength", "check"], "empty points dropped");
  assert.ok(b.points.every((p) => p.text.split(" ").length <= 17));
  const sent = JSON.stringify(f.calls[0]!.content);
  assert.doesNotMatch(sent, /musa@example\.com|082 123 4567/, "contact details never go to the AI");
  assert.match(f.calls[0]!.system, /protected attribute/);
});
