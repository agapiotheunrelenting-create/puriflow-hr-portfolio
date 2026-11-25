// Every answer form (schema) the app sends to Anthropic stays inside Anthropic's limits (the owner, 14 Oct 2026: every
// CV came back "The AI rejected the request" because the CV form had 22 fields that could be null, over the 16 allowed).
// The forms are counted as the SDK sends them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { CvSchema, fromWire } from "../src/ai/cv.js";
import { DocSchema, IdDocSchema, fromWireDoc } from "../src/ai/documents.js";
import { MarkSchema } from "../src/ai/marking.js";
import { EvalSchema, GenSchema } from "../src/ai/assessment.js";
import { SummarySchema } from "../src/ai/summary.js";
import { AdvertSchema } from "../src/ai/adverts.js";
import { DutiesSuggestion } from "../src/hrforms/routes.js";
import { refusedBecause } from "../src/ai.js";

const UNIONS = 16;
const OPTIONAL = 24;

/** Properties that may be null (anyOf or a list of types) and properties that aren't required, as Anthropic counts them. */
function count(schema: unknown) {
  let unions = 0;
  let optional = 0;
  const walk = (s: unknown) => {
    if (!s || typeof s !== "object") return;
    const o = s as Record<string, unknown>;
    if (o.properties && typeof o.properties === "object") {
      const req = new Set((o.required as string[] | undefined) ?? []);
      for (const [k, v] of Object.entries(o.properties as Record<string, Record<string, unknown>>)) {
        if (!req.has(k)) optional++;
        if (v.anyOf || Array.isArray(v.type)) unions++;
        walk(v);
      }
    }
    for (const key of ["items", "anyOf", "$defs"]) {
      const v = o[key];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") (key === "$defs" ? Object.values(v).forEach(walk) : walk(v));
    }
  };
  walk(schema);
  return { unions, optional };
}

test("every AI answer form is inside Anthropic's limits", () => {
  const forms = { CvSchema, DocSchema, IdDocSchema, MarkSchema, EvalSchema, GenSchema, SummarySchema, AdvertSchema, DutiesSuggestion };
  for (const [name, schema] of Object.entries(forms)) {
    const c = count((betaZodOutputFormat(schema as never) as { schema: unknown }).schema);
    assert.ok(c.unions <= UNIONS, `${name}: ${c.unions} fields that may be null (at most ${UNIONS})`);
    assert.ok(c.optional <= OPTIONAL, `${name}: ${c.optional} optional fields (at most ${OPTIONAL})`);
  }
});

test("text left empty by the AI is read as not stated", () => {
  const doc = fromWireDoc({
    documentType: "id_document", fullName: "Thandi Nkosi", firstName: " ", lastName: "", email: "", phone: "", address: "", currentEmployer: "",
    currentTitle: "", yearsExperience: null, highestQualification: "", qualifications: [{ name: "Matric", institution: "", year: "2015" }],
    employmentHistory: [{ employer: "Shoprite", title: "", from: "2019-03", to: "", summary: "" }], skills: [], driversLicence: "", summary: "An ID.",
    issues: [], idNumber: "", dateOfBirth: "1997-04-02",
  });
  assert.equal(doc.fullName, "Thandi Nkosi");
  assert.equal(doc.firstName, null);
  assert.equal(doc.idNumber, null);
  assert.equal(doc.dateOfBirth, "1997-04-02");
  assert.deepEqual(doc.qualifications[0], { name: "Matric", institution: null, year: "2015" });
  assert.equal(doc.employmentHistory[0]!.to, null);
  const cv = fromWire({
    fullName: "", contact: { email: "", phone: "082 000 0000", location: "" },
    employment: [{ employer: "Pick n Pay", title: "Cashier", from: "2020", to: "", current: true, summary: "", peopleManaged: null }],
    yearsExperienceStated: null, management: { hasManaged: null, years: null, teamSize: null, evidence: "" },
    relevantExperience: { summary: "Retail till work.", years: null }, qualifications: [], certifications: [], skills: [], software: [],
    driversLicence: "", otherLicences: [], suitability: { rating: null, rationale: "No vacancy.", requirements: [{ requirement: "Matric", met: "unclear", evidence: "" }] },
    strengths: [{ point: "Till work", evidence: "" }], concerns: [], missingInformation: [], interviewQuestions: [], flags: [{ kind: "ask", topic: "Gap in 2023", evidence: "" }], summary: "A cashier.",
  });
  assert.equal(cv.fullName, null);
  assert.equal(cv.contact.phone, "082 000 0000");
  assert.equal(cv.employment[0]!.to, null);
  assert.equal(cv.suitability.requirements[0]!.evidence, null);
  assert.equal(cv.strengths[0]!.evidence, null);
  assert.equal(cv.flags[0]!.evidence, null);
});

test("a refusal says what to do about it", () => {
  assert.match(refusedBecause("400 image exceeds 5 MB maximum: 6123456 bytes > 5242880 bytes"), /photo is too large/);
  assert.match(refusedBecause("400 The PDF specified was not valid."), /couldn't open this PDF/);
  assert.match(refusedBecause("400 PDF is password protected"), /password-protected/);
  assert.match(refusedBecause("400 Schema is too complex"), /server log/);
});

// ---------------------------------------------------------------- an answer form too large for Anthropic

import Anthropic from "@anthropic-ai/sdk";
import * as z from "zod/v4";
import { _useAiForTests, jsonIn, structured } from "../src/ai.js";

type Sent = { strict: boolean; system: string; messages: { role: string; content: unknown }[] };

/** A stand-in for Anthropic: refuses strict forms as too large, and answers plain JSON requests with `answers` in turn. */
function fakeAnthropic(answers: string[], opts: { refuseStrict?: boolean } = {}) {
  const sent: Sent[] = [];
  const api = {
    beta: {
      messages: {
        stream(params: { system: string; messages: Sent["messages"]; output_config?: { format?: unknown } }) {
          const strict = !!params.output_config?.format;
          sent.push({ strict, system: params.system, messages: [...params.messages] });
          const message = async () => {
            if (strict && opts.refuseStrict !== false)
              // as Anthropic sent it (15 Oct 2026)
              throw new Anthropic.BadRequestError(
                400,
                { type: "error", error: { type: "invalid_request_error", message: "The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools." } },
                undefined,
                new Headers(),
              );
            const text = answers.shift() ?? "{}";
            return { model: "test", stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 5 }, parsed_output: null };
          };
          return { on: () => undefined, finalMessage: message };
        },
      },
    },
  };
  return { api: api as unknown as Pick<Anthropic, "beta">, sent };
}

const Shape = z.object({ name: z.string(), years: z.number().nullable() });

test("an answer form Anthropic won't compile is asked for as plain JSON instead, and remembered", async () => {
  const { api, sent } = fakeAnthropic(['{"name": "Thandi", "years": 4}', 'Here it is:\n```json\n{"name": "Sipho", "years": null}\n```']);
  _useAiForTests(api);
  try {
    assert.deepEqual(await structured("evaluation", Shape, "Read it.", [{ type: "text", text: "x" }]), { name: "Thandi", years: 4 });
    assert.deepEqual(sent.map((s) => s.strict), [true, false], "refused as too large, then asked for JSON");
    assert.match(sent[1]!.system, /JSON Schema/);
    // the next call for that feature goes straight to JSON
    assert.deepEqual(await structured("evaluation", Shape, "Read it.", [{ type: "text", text: "y" }]), { name: "Sipho", years: null });
    assert.deepEqual(sent.map((s) => s.strict), [true, false, false]);
  } finally {
    _useAiForTests(null);
  }
});

test("plain JSON that doesn't fit is asked for again with the reason, once", async () => {
  const { api, sent } = fakeAnthropic(['{"name": "Thandi", "years": "four"}', '{"name": "Thandi", "years": 4}']);
  _useAiForTests(api);
  try {
    assert.deepEqual(await structured("cv", Shape, "Read it.", [{ type: "text", text: "x" }], { strict: false }), { name: "Thandi", years: 4 });
    assert.equal(sent.length, 2);
    assert.deepEqual(sent.map((s) => s.strict), [false, false], "a form marked plain JSON never tries strict");
    const retry = sent[1]!.messages;
    assert.equal(retry.length, 3);
    assert.match(String(retry[2]!.content), /years/);
    const { api: api2 } = fakeAnthropic(["not json at all", '{"name": 3}']);
    _useAiForTests(api2);
    await assert.rejects(structured("cv", Shape, "Read it.", [{ type: "text", text: "x" }], { strict: false }), /couldn't be read|could not be read/);
  } finally {
    _useAiForTests(null);
  }
});

test("the JSON in a written answer is found", () => {
  assert.deepEqual(jsonIn('Sure.\n```json\n{"a": {"b": 1}}\n```'), { a: { b: 1 } });
  assert.throws(() => jsonIn("no braces here"));
});
