// The Word templates as PDFs (docs/wordpdf.ts): laid out like the Word file, with its letterhead, footer and
// pictures, and the employee's signing copy with boxes only where the employee signs, dates, initials and
// gives the details still missing.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { repoPath } from "../src/paths.js";
import { renderTemplate } from "../src/team/letters.js";
import { fillSignature, SIGNATURE_MARK } from "../src/docs/wordtemplates.js";
import { ruledHeading, wordToPdf } from "../src/docs/wordpdf.js";

const tpl = (key: string) => fs.readFileSync(repoPath("content/templates", `${key}.docx`));

const CONTRACT_VALUES: Record<string, string> = {
  "Contract title": "Contract of Employment",
  "Employee full name": "Joy Masilela",
  "Job title": "Retail Administrator",
  "Manager name and title": "Lwazi Nxumalo, Director",
  "Branch / place of work": "Ferndale",
  "Start date": "3 November 2026",
  "Probation months": "3 (three) months",
  Amount: "8 500.00",
  "Representative name": "Lwazi Nxumalo",
  "Representative designation": "Director",
  "Employer initials": "AN",
  "Employee initials": "CR",
  "Cell number": "072 555 0101",
  "Email address": "joy@example.com",
};
const filled = (key: string, values: Record<string, string>) => fillSignature(renderTemplate(tpl(key), { ...values, "Representative signature": SIGNATURE_MARK }), null);

async function read(pdf: Buffer) {
  const doc = await getDocument({ data: new Uint8Array(pdf), isEvalSupported: false, useSystemFonts: false, disableFontFace: true }).promise;
  const pages: { text: string; fields: { name: string; tip: string; required: boolean }[] }[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const tc = await p.getTextContent();
    const text = tc.items
      .map((it) => ("str" in it ? it.str : ""))
      .join(" ")
      .replace(/\s+/g, " ");
    const ann = (await p.getAnnotations()) as { fieldName?: string; alternativeText?: string; subtype: string; required?: boolean }[];
    pages.push({ text, fields: ann.filter((a) => a.subtype === "Widget").map((a) => ({ name: a.fieldName ?? "", tip: a.alternativeText ?? "", required: !!a.required })) });
  }
  await (doc as unknown as { cleanup?: () => Promise<void> }).cleanup?.();
  return pages;
}

describe("Word templates as PDFs", () => {
  test("a contract carries the template's letterhead, footer and page numbers on every page, and nothing to fill in", async () => {
    const pdf = await wordToPdf(filled("contract-of-employment", CONTRACT_VALUES), { title: "Contract of Employment" });
    assert.ok(pdf.length < 600_000, `light enough for a phone: ${pdf.length} bytes`);
    const pages = await read(pdf);
    assert.ok(pages.length >= 6, `pages: ${pages.length}`);
    assert.match(pages[0]!.text, /OAMMIGJE INVESTMENTS \(PTY\) LTD T\/A PURIFLOW/);
    assert.match(pages[0]!.text, /Contract of Employment/);
    assert.match(pages[0]!.text, /Joy Masilela/);
    pages.forEach((p, i) => {
      assert.match(p.text, new RegExp(`Page ${i + 1} of ${pages.length}`), `page number on page ${i + 1}`);
      assert.match(p.text, /010 000 0000/, `footer on page ${i + 1}`);
      assert.match(p.text, /Initials: AN \/ CR/, `initials on page ${i + 1}`);
      assert.equal(p.fields.length, 0, "the record copy has no boxes");
    });
    for (const p of pages.slice(1)) assert.match(p.text, /PURIFLOW/, "running header");
    const all = pages.map((p) => p.text).join(" ");
    // justified lines keep their spaces
    assert.match(all, /The Employee warrants that all information and documents supplied/);
    assert.match(all, /FOR THE EMPLOYER — PURIFLOW/);
    assert.doesNotMatch(all, /§§/);
  });

  test("the signing copy: boxes where the employee signs, dates, initials and gives missing details, none for the employer", async () => {
    const pdf = await wordToPdf(filled("contract-of-employment", CONTRACT_VALUES), { title: "Contract of Employment", sign: { name: "Joy Masilela" } });
    const pages = await read(pdf);
    const fields = pages.flatMap((p) => p.fields);
    const names = fields.map((f) => f.name);
    // two places to sign (the contract and its annexure), each with its date
    assert.equal(names.filter((n) => /^Employee signature/.test(n)).length, 2);
    assert.equal(names.filter((n) => /^Date signed/.test(n)).length, 2);
    assert.ok(fields.filter((f) => /^Employee signature/.test(f.name)).every((f) => f.tip === "Your signature"));
    // initials on every page
    pages.forEach((p, i) => assert.ok(p.fields.some((f) => /^Initials/.test(f.name) && f.tip === "Your initials"), `initials box on page ${i + 1}`));
    // the details HR doesn't have yet, named for what goes in them; the ones it has are printed
    for (const n of ["ID number", "Residential address", "Income tax number", "Bank details"]) assert.ok(names.includes(n), n);
    assert.ok(!names.includes("Cell number") && !names.includes("Email address"));
    // where and when it was signed
    for (const n of ["Signed at", "Day signed", "Month signed", "Year signed"]) assert.ok(names.includes(n), n);
    // nothing else: no box without a name
    assert.ok(fields.every((f) => f.name && f.tip), "every box is named");
    // every box must be filled before Forms sends it back (the owner, 22 Nov 2026), the details too
    assert.deepEqual(fields.filter((f) => !f.required).map((f) => f.name), []);
    assert.equal(fields.length, 4 + pages.length + 4 + 4);
    const all = pages.map((p) => p.text).join(" ");
    // the employee's name on their own "Name:" line
    assert.match(all, /THE EMPLOYEE Name: Joy Masilela/);
  });

  test("letters: the acknowledgement's full name, signature and date", async () => {
    const pdf = await wordToPdf(filled("letter-of-employment", { "Employee full name": "Joy Masilela", "Representative name": "Lwazi Nxumalo" }), {
      title: "Letter of Employment",
      sign: { name: "Joy Masilela" },
    });
    const pages = await read(pdf);
    const names = pages.flatMap((p) => p.fields).map((f) => f.name);
    assert.equal(names.filter((n) => /^Employee signature/.test(n)).length, 1);
    assert.equal(names.filter((n) => /^Date signed/.test(n)).length, 1);
    const all = pages.map((p) => p.text).join(" ");
    assert.match(all, /Full name: Joy Masilela/);
    // the representative's own line stays a line to sign by hand
    assert.match(all, /Yours sincerely/);
  });

  test("a Word file with nowhere to sign gets a place at the end", async () => {
    const pdf = await wordToPdf(filled("employment-verification-letter", { "Employee full name": "Joy Masilela" }), { sign: { name: "Joy Masilela" } });
    const pages = await read(pdf);
    const names = pages.flatMap((p) => p.fields).map((f) => f.name);
    assert.ok(names.some((n) => /^Employee signature/.test(n)));
    assert.match(pages[pages.length - 1]!.text, /Joy Masilela Signature: Date:/);
  });

  test("not a Word file: a plain error, never a crash", async () => {
    await assert.rejects(() => wordToPdf(Buffer.from("not a zip")));
  });
});

// the owner, 22 Nov 2026: "the app may identify a heading as a section that needs to be filled in … make sure that
// doesn't exist"
describe("a heading is never a box to fill in", () => {
  test("a heading with a rule after it is decoration; a label for a box is not", () => {
    for (const t of ["EMPLOYEE DECLARATION ", "ACKNOWLEDGEMENT OF RECEIPT", "TERMS AND CONDITIONS "]) assert.equal(ruledHeading(t), true, t);
    for (const t of ["EMPLOYEE SIGNATURE ", "FULL NAMES ", "Place: ", "Signed at ", "DATE ", "ID NUMBER ", "Employee declaration", "", "WITNESS:"]) assert.equal(ruledHeading(t), false, t);
  });

  test("the approved agreements and the contract: every box is a place to write, named for what goes there", async () => {
    for (const key of ["contract-of-employment", "probation-week-agreement", "probation-week-driver-general-worker", "letter-of-employment"]) {
      const pdf = await wordToPdf(filled(key, CONTRACT_VALUES), { sign: { name: "Joy Masilela" } });
      const fields = (await read(pdf)).flatMap((p) => p.fields);
      assert.ok(fields.length > 0, key);
      for (const f of fields) {
        assert.ok(!ruledHeading(f.name), `${key}: "${f.name}" is a heading`);
        assert.ok(f.required, `${key}: "${f.name}" must be filled`);
      }
    }
  });
});
