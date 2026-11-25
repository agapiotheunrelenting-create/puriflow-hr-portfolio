// Adverts in Puriflow's house style (master spec §19, the owner's example adverts) and the qualifying rules on the
// application form. The pure parts always run; the apply checks run when TEST_DATABASE_URL points at a throwaway database.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { genericPhrases, parseYears, emailSubject } from "../../shared/adverts.js";
import { advertBrief, templateAdverts, writeAdvert, type TemplateVacancy } from "../src/ai/adverts.js";
import type { StructuredFn } from "../src/ai/documents.js";

const LINK = "https://hr.example/careers/admin-sales-assistant";
const ALLOWED = new Set(["✅", "⭐", "⏰", "📋", "🎯", "💰", "📩", "💧"]);
const emoji = (s: string) => [...s.matchAll(/\p{Extended_Pictographic}/gu)].map((m) => m[0]);

const adminSales: TemplateVacancy = {
  title: "Admin Sales Assistant",
  location: "Fourways, Gauteng",
  employment_type: "Full-time",
  salary: "Market-related, based on experience",
  closing_date: "2026-11-30",
  summary: null,
  duties: "Processing orders, quotes and invoices accurately and on time\n- Handling customer and sales enquiries (phone, email, WhatsApp)",
  requirements: "Strong Excel skills — formulas, not just data entry\nMatric certificate essential\nOwn reliable transport",
  benefits: null,
  seniority: "experienced",
  min_experience_years: 3,
  apply_email: "hello@example.com",
  screening: ["One example of a time you solved a tricky customer or admin problem on your own"],
};

test("template adverts follow the house style: headline, deal-breaker first, ✅ duties, ⭐ needs, how to apply", () => {
  const ads = templateAdverts(adminSales, LINK);
  const li = ads.linkedin;
  assert.match(li, /^Puriflow is Hiring: Admin Sales Assistant\nFourways, Gauteng \| Full-time/);
  // the deal-breaker comes before the intro and the duties
  assert.ok(li.indexOf("⏰ 3+ years' experience essential — please don't apply if you don't meet this.") < li.indexOf("📋 What you'll be doing:"));
  assert.match(li, /This isn't an entry-level role\./);
  assert.match(li, /✅ Processing orders, quotes and invoices accurately and on time\n✅ Handling customer and sales enquiries/);
  // the minimum experience leads the requirements when HR didn't write a line about years
  assert.match(li, /🎯 What you need:\n⭐ Minimum 3 years' relevant experience\n⭐ Strong Excel skills/);
  assert.match(li, /💰 Salary: Market-related, based on experience/);
  assert.match(li, /Apply online and upload your CV and a copy of your ID: https:\/\/hr\.example\/careers\/admin-sales-assistant\?src=linkedin/);
  assert.match(li, /Or email your CV and a copy of your ID to careers@puriflow\.co\.za with the subject "Admin Sales Assistant – \[Your Name\]"\./);
  assert.match(li, /Answer this question when you apply \(in your email if you email your CV\):\n1\. One example of a time you solved/);
  assert.match(li, /Applications without that answer, or with less than 3 years' experience, won't be considered\./);
  assert.match(li, /Closing date: 30 November 2026\. Only shortlisted applicants will be contacted\./);
  assert.match(ads.gumtree, /\?src=gumtree/);
  assert.match(ads.whatsapp, /⏰ 3\+ years' experience essential\.\n⭐ Strong Excel skills/, "no second line about years");
  for (const text of [ads.linkedin, ads.gumtree, ads.whatsapp]) for (const e of emoji(text)) assert.ok(ALLOWED.has(e), `unexpected emoji ${e}`);
  assert.deepEqual(genericPhrases(ads.linkedin), []);
});

test("template adverts never invent facts and keep WhatsApp under 600 characters", () => {
  const ads = templateAdverts(
    { ...adminSales, salary: null, apply_email: null, screening: [], min_experience_years: null, closing_date: null, requirements: "3 years retail management\n" + "Long requirement ".repeat(30) },
    LINK,
  );
  assert.doesNotMatch(ads.linkedin, /Salary|💰|⏰|email your CV|Closing date|won't be considered/);
  assert.doesNotMatch(ads.linkedin, /Minimum \d+ years/, "no minimum added when none is set");
  assert.ok(ads.whatsapp.length <= 600, `${ads.whatsapp.length}`);
  assert.match(ads.whatsapp, /^💧 Puriflow is hiring: Admin Sales Assistant \(Fourways, Gauteng\)/);
  assert.match(ads.whatsapp, /\?src=whatsapp/);
  // HR's own line about years is kept and not repeated
  const own = templateAdverts({ ...adminSales, requirements: "Minimum 3 years' experience in admin, sales support or customer service" }, LINK);
  assert.equal((own.linkedin.match(/years' (relevant )?experience in admin|Minimum 3 years' relevant/g) ?? []).length, 1);
  // two questions: plural wording, numbered
  const two = templateAdverts({ ...adminSales, apply_email: null, screening: ["Question one?", "Question two?"] }, LINK);
  assert.match(two.linkedin, /Answer these questions when you apply:\n1\. Question one\?\n2\. Question two\?/);
  assert.match(two.linkedin, /Applications without those answers, or with less than 3 years' experience, won't be considered\./);
});

test("generic phrases are found as whole words, the owner's own wording is not flagged", () => {
  assert.deepEqual(genericPhrases("Join our dynamic, fast-paced team. Competitive salary!"), ["dynamic", "fast-paced", "competitive salary"]);
  assert.deepEqual(genericPhrases("This role suits someone who thrives on structure, accountability, and keeping a growing business running smoothly."), []);
  assert.deepEqual(genericPhrases("Mr Forster fosters nothing"), []);
  assert.deepEqual(genericPhrases("We're seeking someone… In today’s market"), ["in today's"]);
});

test("years of experience are read from what applicants type", () => {
  assert.equal(parseYears("3"), 3);
  assert.equal(parseYears("3,5"), 3.5);
  assert.equal(parseYears("5+ years"), 5);
  assert.equal(parseYears(" about 4 years "), 4);
  assert.equal(parseYears("about four"), null);
  assert.equal(parseYears(""), null);
  assert.equal(emailSubject("Operations Manager"), "Operations Manager – [Your Name]");
});

test("the AI brief carries the deal-breaker, the questions and the email; the prompt carries the house style", async () => {
  const calls: { system: string; content: unknown[] }[] = [];
  const fn = (async (_f: string, _s: unknown, system: string, content: unknown[]) => {
    calls.push({ system, content });
    return { title: "x", linkedin: "a", gumtree: "b", whatsapp: "c", screeningQuestions: [] };
  }) as unknown as StructuredFn;
  const input = {
    roleTitle: "Operations Manager",
    location: "Fourways, Gauteng",
    employmentType: "Full-time",
    minExperienceYears: 6,
    applyEmail: "hello@example.com",
    applicationQuestions: ["Describe a high-pressure scenario…"],
    applyUrl: LINK,
  };
  const brief = advertBrief(input);
  assert.match(brief, /Minimum experience \(deal-breaker\):\n6 years/);
  assert.match(brief, /Qualifying questions applicants must answer[^\n]*:\nDescribe a high-pressure scenario/);
  assert.match(brief, /Apply by email too:\ncareers@puriflow\.co\.za \(subject: "Operations Manager – \[Your Name\]"\)/);
  await writeAdvert(input, { call: fn });
  assert.match(calls[0].system, /<house_style>[\s\S]*Puriflow is Hiring: <Job title>[\s\S]*<\/house_style>/);
  assert.match(calls[0].system, /never facts/);
  assert.doesNotMatch(calls[0].system, /Do not use emoji/);
});

// ---------------------------------------------------------------- the application form (database)

const DB = process.env.TEST_DATABASE_URL;
test("applications need every answer and a number of years; below the minimum is flagged, not rejected", { skip: !DB && "set TEST_DATABASE_URL to a throwaway database to run" }, async (t) => {
  const { config } = await import("../src/config.js");
  config.databaseUrl = DB!;
  const { connect, db, one, q } = await import("../src/db.js");
  const { careersRouter } = await import("../src/routes/recruit.js");
  const { errorHandler } = await import("../src/http.js");
  await connect();
  const app = express();
  app.use(express.json());
  app.use("/api/careers", careersRouter);
  app.use(errorHandler);
  const server = app.listen(0);
  t.after(async () => {
    server.close();
    await db().end();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/careers`;
  const slug = `adverts-test-${Date.now().toString(36)}`;
  await q(
    `insert into vacancies (title, slug, status, screening, min_experience_years, apply_email) values ('Admin Sales Assistant', $1, 'open', $2, 3, 'hello@example.com')`,
    [slug, JSON.stringify(["One example of a tricky problem you solved"])],
  );
  const PDF = () => new Blob([Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n")], { type: "application/pdf" });
  const apply = async (fields: Record<string, string>, docs: { id?: boolean; qualifications?: number; badQualification?: boolean } = { id: true }) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ firstName: "Lerato", lastName: "Dlamini", phone: "082 000 9911", consent: "true", ...fields })) fd.append(k, v);
    fd.append("cv", PDF(), "cv.pdf");
    if (docs.id) fd.append("id", PDF(), "id.pdf");
    for (let i = 0; i < (docs.qualifications ?? 0); i++) fd.append("qualifications", PDF(), `certificate-${i + 1}.pdf`);
    if (docs.badQualification) fd.append("qualifications", new Blob(["not a document"], { type: "application/pdf" }), "fake.pdf");
    const r = await fetch(`${base}/${slug}/apply`, { method: "POST", body: fd });
    return { status: r.status, json: (await r.json()) as Record<string, any> };
  };

  const shown = await (await fetch(`${base}/${slug}`)).json();
  assert.equal(shown.vacancy.min_experience_years, 3);
  assert.equal(shown.vacancy.apply_email, undefined, "the email isn't needed on the online form");

  let r = await apply({ yearsExperience: "4", answers: JSON.stringify([""]) });
  assert.equal(r.status, 400);
  assert.match(r.json.error ?? r.json.message ?? "", /Please answer question 1/);
  r = await apply({ yearsExperience: "", answers: JSON.stringify(["I sorted a double-billing"]) });
  assert.equal(r.status, 400);
  assert.match(r.json.error ?? r.json.message ?? "", /years of relevant experience/);

  // the CV and the ID are required (the owner, 5 Nov 2026); nothing is kept from a refused application
  const ok = { yearsExperience: "2", answers: JSON.stringify(["I sorted a double-billing"]) };
  r = await apply(ok, {});
  assert.equal(r.status, 400);
  assert.match(r.json.error ?? r.json.message ?? "", /copy of your ID or passport/);
  r = await apply(ok, { id: true, badQualification: true });
  assert.equal(r.status, 400);
  assert.match(r.json.error ?? r.json.message ?? "", /"fake\.pdf" isn't a PDF, Word document or photo/);
  assert.equal((await one<{ n: number }>("select count(*)::int as n from candidates c join vacancies v on v.id = c.vacancy_id where v.slug = $1", [slug]))!.n, 0);

  r = await apply(ok, { id: true, qualifications: 2 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const c = await one<{ id: number; stage: string; details: Record<string, any> }>(
    "select c.id, c.stage, c.details from candidates c join vacancies v on v.id = c.vacancy_id where v.slug = $1",
    [slug],
  );
  assert.equal(c!.stage, "new", "still a new application for HR to decide on");
  assert.deepEqual(c!.details.belowMinimum, { said: "2", minimum: 3 });
  const h = await one<{ note: string }>("select note from candidate_stage_history where candidate_id = $1 order by id limit 1", [c!.id]);
  assert.match(h!.note, /Below the advertised minimum experience: said 2, minimum 3 years\./);
  // filed on the candidate: the CV, and the ID and qualifications as protected documents
  const docs = (await q<{ category: string; sensitive: boolean }>("select category, sensitive from documents where owner_type = 'candidate' and owner_id = $1 order by id", [c!.id])).rows;
  assert.deepEqual(
    docs.map((d) => `${d.category}:${d.sensitive}`),
    ["cv:false", "id:true", "qualification:true", "qualification:true"],
  );
});
