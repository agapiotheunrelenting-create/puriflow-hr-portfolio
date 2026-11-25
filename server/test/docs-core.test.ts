// The HR document foundation: the document model, Word and PDF output (checked by opening the files:
// page count, text on every page, footer initials, the signature picture), signature styles,
// uploaded signatures, and (with a scratch database) signatories, versioned documents that can't be
// changed once final, revisions, voiding, drafts and previews through the real HTTP API.
// Run: npm test. The database part runs only when DOCS_TEST_DATABASE_URL points at a scratch
// database whose name ends in _test (it is wiped); otherwise it is skipped.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import type http from "node:http";
import express from "express";
import pg from "pg";
import PizZip from "pizzip";
import {
  SIGNATURE_STYLES,
  canMoveHrDoc,
  canonicalJson,
  diffData,
  hrDocEditable,
  initialsOf,
  longDate,
  paragraphsOf,
  type DocModel,
} from "../../shared/docmodel.js";
import { config } from "../src/config.js";
import { renderPdf } from "../src/docs/pdf.js";
import { renderDocx } from "../src/docs/docx.js";
import { renderSignaturePng } from "../src/docs/signatures.js";
import { cleanSignatureImage, decodeImage, encodePng, imageInfo } from "../src/docs/png.js";
import { DEFAULT_LETTERHEAD, letterheadFrom } from "../src/docs/letterhead.js";
import { FONT_DIR, fontPath } from "../src/docs/assets.js";
import { letterTest, type ResolvedSigner } from "../src/docs/kinds.js";
import type { EmpRow } from "../src/team/letters.js";

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

// ---------------------------------------------------------------- reading the files back

type PdfObj = { dict: string; stream: Buffer | null };

/** Objects of a PDF (pdfkit's output: direct /Length, Flate streams). */
function pdfObjects(buf: Buffer) {
  const s = buf.toString("latin1");
  const objs = new Map<number, PdfObj>();
  const re = /(\d+) 0 obj/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const id = Number(m[1]);
    const start = m.index + m[0].length;
    const end = s.indexOf("endobj", start);
    const si = s.indexOf("stream", start);
    if (si !== -1 && si < end) {
      const dict = s.slice(start, si);
      const len = Number(/\/Length (\d+)/.exec(dict)?.[1]);
      let ds = si + 6;
      if (s[ds] === "\r") ds++;
      if (s[ds] === "\n") ds++;
      let data: Buffer = buf.subarray(ds, ds + len);
      if (/\/FlateDecode/.test(dict) && !/\/Subtype \/Image/.test(dict)) data = zlib.inflateSync(data);
      objs.set(id, { dict, stream: data });
      re.lastIndex = ds + len;
    } else {
      objs.set(id, { dict: s.slice(start, end), stream: null });
      re.lastIndex = end;
    }
  }
  return objs;
}

/** ToUnicode CMap → glyph id → text. */
function cmapOf(text: string) {
  const map = new Map<number, string>();
  const u16 = (hex: string) => {
    let out = "";
    for (let i = 0; i < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    return out;
  };
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const line of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(\[[^\]]*\]|<[0-9a-fA-F ]+>)/g)) {
      const lo = parseInt(line[1]!, 16);
      const hi = parseInt(line[2]!, 16);
      if (line[3]!.startsWith("[")) {
        // a ligature maps to several code points: <0074 0069>
        const items = [...line[3]!.matchAll(/<([0-9a-fA-F ]+)>/g)].map((x) => x[1]!.replace(/ /g, ""));
        items.forEach((h, i) => map.set(lo + i, u16(h)));
      } else {
        const base = parseInt(line[3]!.slice(1, -1), 16);
        for (let g = lo; g <= hi; g++) map.set(g, String.fromCharCode(base + g - lo));
      }
    }
  }
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const line of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) map.set(parseInt(line[1]!, 16), u16(line[2]!));
  }
  return map;
}

/** Pages of a PDF: the text on each (decoded through the fonts' ToUnicode maps) and the images used. */
function readPdf(buf: Buffer) {
  assert.equal(buf.subarray(0, 5).toString("latin1"), "%PDF-");
  const objs = pdfObjects(buf);
  const root = [...objs.values()].find((o) => /\/Type \/Pages/.test(o.dict))!;
  const kids = [...root.dict.matchAll(/(\d+) 0 R/g)].map((x) => Number(x[1]));
  const ref = (dict: string, key: string) => Number(new RegExp(`/${key} (\\d+) 0 R`).exec(dict)?.[1]);
  return kids.map((pid) => {
    const page = objs.get(pid)!;
    const res = objs.get(ref(page.dict, "Resources"))!.dict;
    const fontDict = /\/Font <<([^>]*)>>/.exec(res)?.[1] ?? "";
    const fonts = new Map<string, Map<number, string>>();
    for (const f of fontDict.matchAll(/\/(\w+) (\d+) 0 R/g)) {
      const fo = objs.get(Number(f[2]))!;
      fonts.set(f[1]!, cmapOf(objs.get(ref(fo.dict, "ToUnicode"))!.stream!.toString("latin1")));
    }
    const xobj = /\/XObject <<([^>]*)>>/.exec(res)?.[1] ?? "";
    const images = [...xobj.matchAll(/\/(\w+) (\d+) 0 R/g)].map((x) => {
      const d = objs.get(Number(x[2]))!.dict;
      return { width: Number(/\/Width (\d+)/.exec(d)?.[1]), height: Number(/\/Height (\d+)/.exec(d)?.[1]), alpha: /\/SMask/.test(d) };
    });
    const content = objs.get(ref(page.dict, "Contents"))!.stream!.toString("latin1");
    let font: Map<number, string> | undefined;
    const parts: string[] = [];
    for (const t of content.matchAll(/\/(\w+) [\d.]+ Tf|\[((?:[^\]])*)\] TJ|<([0-9a-fA-F]*)> Tj/g)) {
      if (t[1]) font = fonts.get(t[1]);
      const hexes = t[2] !== undefined ? [...t[2].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => x[1]!) : t[3] !== undefined ? [t[3]] : [];
      if (!hexes.length) continue;
      let line = "";
      for (const h of hexes) for (let i = 0; i < h.length; i += 4) line += font?.get(parseInt(h.slice(i, i + 4), 16)) ?? "?";
      parts.push(line);
    }
    return { text: parts.join(" ").replace(/\s+/g, " "), images };
  });
}

function readDocx(buf: Buffer) {
  const zip = new PizZip(buf);
  const file = (n: string) => zip.file(n)?.asText() ?? "";
  const text = (xml: string) => [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
  const media = Object.keys(zip.files)
    .filter((n) => n.startsWith("word/media/") && !zip.files[n]!.dir)
    .map((n) => zip.file(n)!.asNodeBuffer());
  return { zip, file, text, media };
}

// ---------------------------------------------------------------- a sample letter

const employee = (over: Partial<EmpRow> = {}): EmpRow => ({
  id: 1,
  candidate_id: null,
  employee_no: "PF-007",
  first_name: "Thabo",
  last_name: "Mokoena",
  email: null,
  phone: null,
  date_of_birth: null,
  emergency_contact: null,
  address_enc: null,
  id_number_enc: null,
  tax_number_enc: null,
  bank_enc: null,
  salary_enc: null,
  job_title: "Store Assistant",
  department: "Retail",
  branch: "Fourways",
  manager: null,
  employment_type: "Permanent",
  start_date: "2026-11-02",
  probation_months: 2,
  working_hours: null,
  weekly_hours: null,
  pay_day: "last working day",
  commission: "Not applicable",
  duties: [],
  status: "active",
  end_date: null,
  end_reason: null,
  notes: null,
  ...over,
});

const PARA =
  "The employee opens the Fourways store on time, checks the refill station, the ozone unit and the remineralisation cartridges, and records the daily water-quality readings. Every 20L bottle brought in is inspected for cracks and odours before it is filled.";
const longBody = Array.from({ length: 16 }, (_, i) => `Paragraph ${i + 1}. ${PARA}`).join("\n\n");
/** Long enough for three pages without the table and note of the sample. */
const longerBody = Array.from({ length: 24 }, (_, i) => `Paragraph ${i + 1}. ${PARA}`).join("\n\n");

function sampleModel(opts: { signature?: Buffer | null; watermark?: string | null; body?: string } = {}): DocModel {
  const sig = opts.signature === undefined ? renderSignaturePng("Gugu Dlamini", "formal") : opts.signature;
  const signers: ResolvedSigner[] = [
    { party: "employer", role: "For and on behalf of Puriflow", name: "Gugu Dlamini", designation: "HR Manager", initials: "GD", signatoryId: 1, style: "formal", mode: "style", date: "11 October 2026", image: sig },
    { party: "employee", role: "Employee", name: "Thabo Mokoena", designation: "Store Assistant", initials: "TM", signatoryId: null, style: null, mode: null, date: null, image: null },
  ];
  const model = letterTest.build({
    data: { subject: "Opening procedure", date: "2026-10-11", body: opts.body ?? longBody, points: ["Open at 07:45.", "Record the readings."], rows: [{ item: "Ozone unit", detail: "Checked daily" }], signatoryId: 1 },
    employee: employee(),
    letterhead: DEFAULT_LETTERHEAD,
    signers,
    status: opts.watermark ? "draft" : "final",
    version: 1,
    title: "Test Letter: Opening procedure",
    reference: "Ref PF-007/LT-1  ·  Version 1",
    date: "11 October 2026",
    initials: { employer: "GD", employee: "TM" },
  });
  return { ...model, watermark: opts.watermark ?? null };
}

// ---------------------------------------------------------------- pure checks

describe("document model helpers", () => {
  test("initials from names (letters only, double-barrelled names, at most four)", () => {
    assert.equal(initialsOf("Gugu", "Dlamini"), "GD");
    assert.equal(initialsOf("thabo", "van der Merwe"), "TVDM");
    assert.equal(initialsOf("Mary-Jane", "O'Neil"), "MJO");
    assert.equal(initialsOf("", ""), "");
    assert.equal(initialsOf("Émile", "Zulu"), "ÉZ");
  });

  test("pasted text keeps its paragraphs; blank lines split, single line breaks stay", () => {
    assert.deepEqual(paragraphsOf("One\r\nstill one\n\n\nTwo\n \nThree  "), ["One\nstill one", "Two", "Three"]);
    assert.deepEqual(paragraphsOf(""), []);
    assert.deepEqual(paragraphsOf(null), []);
  });

  test("dates are written out", () => {
    assert.equal(longDate("2026-10-11"), "11 October 2026");
    assert.equal(longDate("2026-01-01T10:00:00Z"), "1 January 2026");
    assert.equal(longDate(""), "");
    assert.equal(longDate("next week"), "next week");
  });

  test("field-level differences, nested and in lists", () => {
    const a = { subject: "A", points: ["x", "y"], rows: [{ item: "i", detail: "d" }], signatoryId: 1, blank: "" };
    const b = { subject: "A", points: ["x"], rows: [{ item: "i", detail: "D" }], signatoryId: 2, blank: null };
    assert.deepEqual(diffData(a, b), [
      { field: "points[1]", old: "y", new: null },
      { field: "rows[0].detail", old: "d", new: "D" },
      { field: "signatoryId", old: "1", new: "2" },
    ]);
    assert.deepEqual(diffData({}, { subject: "New" }), [{ field: "subject", old: null, new: "New" }]);
  });

  test("canonical JSON ignores key order", () => {
    assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }), canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }));
    assert.notEqual(canonicalJson({ a: 1 }), canonicalJson({ a: 2 }));
  });

  test("status moves: drafts finalise or void; finals are superseded only by a revision", () => {
    assert.ok(canMoveHrDoc("draft", "final"));
    assert.ok(canMoveHrDoc("draft", "void"));
    assert.ok(canMoveHrDoc("final", "void"));
    assert.ok(!canMoveHrDoc("final", "superseded"));
    assert.ok(canMoveHrDoc("final", "superseded", { byRevision: true }));
    assert.ok(!canMoveHrDoc("final", "draft"));
    assert.ok(!canMoveHrDoc("superseded", "final"));
    assert.ok(!canMoveHrDoc("void", "draft"));
    assert.ok(hrDocEditable("draft"));
    for (const s of ["final", "superseded", "void"]) assert.ok(!hrDocEditable(s));
  });

  test("letterhead: Puriflow's details unless Settings → Company overrides a line", () => {
    const lh = letterheadFrom({ letterheadPhone: " 011 555 0000 ", letterheadEmail: "", signatory: "x" });
    assert.equal(lh.phone, "011 555 0000");
    assert.equal(lh.email, DEFAULT_LETTERHEAD.email);
    assert.equal(lh.legalName, "Demo Water Company (Pty) Ltd");
    assert.equal(lh.tradingName, "Puriflow");
  });
});

describe("signature styles", () => {
  test("six styles, each a bundled OFL font with its licence", () => {
    assert.equal(SIGNATURE_STYLES.length, 6);
    assert.deepEqual(SIGNATURE_STYLES.map((s) => s.key), ["sans", "elegant", "formal", "executive", "restrained", "classic"]);
    const licences = fs.readdirSync(FONT_DIR).filter((f) => f.startsWith("OFL-"));
    for (const s of SIGNATURE_STYLES) {
      assert.ok(fs.existsSync(fontPath(s.file)), s.file);
      const family = s.file.split(/[-.]/)[0]!.toLowerCase();
      assert.ok(licences.some((l) => l.toLowerCase().includes(family.slice(0, 5))), `licence for ${s.file}`);
    }
    for (const l of licences) assert.match(fs.readFileSync(fontPath(l), "utf8"), /SIL Open Font License, Version 1\.1/);
  });

  test("a typed name renders as a transparent PNG in every style, sized to the ink", () => {
    for (const s of SIGNATURE_STYLES) {
      const png = renderSignaturePng("Gugu Dlamini", s.key);
      const info = imageInfo(png)!;
      assert.equal(info.type, "png");
      assert.ok(info.width > 300 && info.width < 1600, `${s.key} width ${info.width}`);
      assert.ok(info.height > 60 && info.height < 400, `${s.key} height ${info.height}`);
      const { width, height, pixels } = decodeImage(png);
      const alpha = (x: number, y: number) => pixels[(y * width + x) * 4 + 3]!;
      assert.equal(alpha(0, 0), 0, "transparent corner");
      assert.equal(alpha(width - 1, height - 1), 0, "transparent corner");
      let ink = 0;
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! > 200) ink++;
      assert.ok(ink > 500, `${s.key} has ink`);
    }
  });

  test("names with markup characters are drawn as text, and different names differ", () => {
    const a = renderSignaturePng(`O'Neil <script> & "Co"`, "sans");
    assert.ok(imageInfo(a));
    assert.notEqual(sha(renderSignaturePng("Gugu Dlamini", "sans")), sha(renderSignaturePng("Gugu Dlamin", "sans")));
    assert.throws(() => renderSignaturePng("   ", "sans"));
  });
});

describe("uploaded signature pictures", () => {
  /** A white page with a dark scribble (and light grey paper texture). */
  function scan(w = 400, h = 200) {
    const px = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const paper = 238 + ((x * 7 + y * 13) % 12);
        const onStroke = Math.abs(y - (100 + 40 * Math.sin(x / 18))) < 3 && x > 60 && x < 340;
        const v = onStroke ? 30 : paper;
        px[i] = v;
        px[i + 1] = v;
        px[i + 2] = onStroke ? 80 : v;
        px[i + 3] = 255;
      }
    return encodePng(w, h, px);
  }

  test("PNG round trip and size reading", () => {
    const px = Buffer.alloc(3 * 2 * 4, 0);
    px[3] = 255;
    const png = encodePng(3, 2, px);
    assert.deepEqual(imageInfo(png), { type: "png", width: 3, height: 2 });
    const back = decodeImage(png);
    assert.equal(back.width, 3);
    assert.equal(back.pixels[3], 255);
    assert.equal(back.pixels[7], 0);
    assert.equal(imageInfo(Buffer.from("not an image")), null);
  });

  test("paper becomes transparent, ink stays, picture is cropped to the signature", () => {
    const out = cleanSignatureImage(scan())!;
    assert.ok(out, "found ink");
    assert.ok(out.width < 400 && out.width > 250, `cropped width ${out.width}`);
    assert.ok(out.height < 200 && out.height > 70, `cropped height ${out.height}`);
    const { width, height, pixels } = decodeImage(out.png);
    assert.equal(pixels[3], 0, "corner is transparent");
    let opaque = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! === 255) opaque++;
    assert.ok(opaque > 500 && opaque < width * height * 0.3, `ink pixels ${opaque}`);
  });

  test("a blank page has no signature; a JPEG photo is read too", () => {
    const blank = encodePng(50, 50, Buffer.alloc(50 * 50 * 4, 255));
    assert.equal(cleanSignatureImage(blank), null);
    // a JPEG from the supplied Word templates (a photo): readable, and decodes to its size
    const zip = new PizZip(fs.readFileSync(new URL("../../content/templates/contract-of-employment.docx", import.meta.url)));
    const jpgName = Object.keys(zip.files).find((n) => n.endsWith(".jpg"))!;
    const jpg = zip.file(jpgName)!.asNodeBuffer();
    const info = imageInfo(jpg)!;
    assert.equal(info.type, "jpeg");
    const dec = decodeImage(jpg, 800, 800);
    assert.equal(dec.width, Math.min(800, info.width));
  });
});

describe("PDF output", () => {
  test("a letter of several pages: letterhead, initials and page x of y on every page, signature embedded", async () => {
    const sig = renderSignaturePng("Gugu Dlamini", "formal");
    const pdf = await renderPdf(sampleModel({ signature: sig }));
    const pages = readPdf(pdf);
    assert.ok(pages.length >= 2, `pages: ${pages.length}`);
    pages.forEach((p, i) => {
      assert.match(p.text, /Initials/, `page ${i + 1}`);
      // as the templates' footer: employer / employee
      assert.match(p.text, /Initials: GD \/ TM/, `initials on page ${i + 1}`);
      assert.match(p.text, new RegExp(`Page ${i + 1} of ${pages.length}`), `page number on page ${i + 1}`);
      assert.match(p.text, /010 000 0000/);
    });
    assert.match(pages[0]!.text, /OAMMIGJE INVESTMENTS \(PTY\) LTD T\/A PURIFLOW/);
    assert.match(pages[0]!.text, /Test Letter: Opening procedure/);
    assert.match(pages[0]!.text, /Thabo Mokoena/);
    assert.match(pages[0]!.text, /PF-007/);
    const all = pages.map((p) => p.text).join(" ");
    assert.match(all, /Paragraph 1\. The employee opens/);
    assert.match(all, /Paragraph 16\. The employee opens/);
    assert.match(all, /Name: Gugu Dlamini Designation: HR Manager .*Date: 11 October 2026/);
    assert.doesNotMatch(all, /DRAFT/, "no draft mark on a final document");
    const info = imageInfo(sig)!;
    const last = pages[pages.length - 1]!;
    assert.ok(last.images.some((im) => im.width === info.width && im.height === info.height && im.alpha), "signature picture with transparency");
    // the templates' letterhead: the wave across the top and the logo in its circle
    assert.ok(pages[0]!.images.some((im) => im.width === 1240), "wave on the first page");
    assert.ok(pages[0]!.images.some((im) => im.width === 300), "logo on the first page");
  });

  test("a draft is marked DRAFT on every page", async () => {
    const pages = readPdf(await renderPdf(sampleModel({ watermark: "Draft" })));
    for (const p of pages) assert.match(p.text, /DRAFT/);
  });

  test("long pastes never break the layout: 30,000 characters and a 5,000-character word", async () => {
    const huge = Array.from({ length: 120 }, (_, i) => `Section ${i}. ${PARA}`).join(" ");
    const word = "Z".repeat(5000);
    const model = sampleModel({ body: `${huge}\n\n${word}\n\nThe end of the pasted text.` });
    model.blocks.splice(1, 0, { type: "fields", rows: [{ label: "Pasted into a field", value: huge }] });
    const t0 = Date.now();
    const pdf = await renderPdf(model);
    assert.ok(Date.now() - t0 < 20_000);
    const pages = readPdf(pdf);
    assert.ok(pages.length >= 8, `pages: ${pages.length}`);
    const all = pages.map((p) => p.text).join(" ");
    assert.match(all, /Section 0\./);
    assert.match(all, /Section 119\./);
    assert.match(all, /The end of the pasted text\./);
    assert.ok((all.match(/Z/g) ?? []).length >= 5000, "the long word is printed in full");
    pages.forEach((p, i) => assert.match(p.text, new RegExp(`Page ${i + 1} of ${pages.length}`)));
    // and in Word
    const docx = readDocx(await renderDocx(model));
    const body = docx.text(docx.file("word/document.xml"));
    assert.ok(body.includes("Section 119.") && body.includes(word));
  });
});

describe("Word output", () => {
  test("footer with initials and page fields on the first and the following pages; signature embedded", async () => {
    const sig = renderSignaturePng("Gugu Dlamini", "formal");
    const d = readDocx(await renderDocx(sampleModel({ signature: sig })));
    const docXml = d.file("word/document.xml");
    const sect = /<w:sectPr>[\s\S]*<\/w:sectPr>/.exec(docXml)![0];
    assert.match(sect, /<w:titlePg\/>/);
    for (const t of ["default", "first"]) {
      assert.match(sect, new RegExp(`<w:headerReference w:type="${t}"`));
      assert.match(sect, new RegExp(`<w:footerReference w:type="${t}"`));
    }
    const rels = d.file("word/_rels/document.xml.rels");
    const footers = [...sect.matchAll(/<w:footerReference w:type="(\w+)" r:id="(\w+)"\/>/g)].map((m) => {
      const target = new RegExp(`Id="${m[2]}"[^>]*Target="([^"]+)"`).exec(rels)?.[1] ?? new RegExp(`Target="([^"]+)"[^>]*Id="${m[2]}"`).exec(rels)?.[1];
      return d.file(`word/${target}`);
    });
    assert.equal(footers.length, 2);
    for (const f of footers) {
      const text = d.text(f);
      assert.match(text, /Initials/);
      assert.match(text, /Employer.*GD.*Employee.*TM/);
      assert.match(text, /Test Letter {2}· {2}Page/);
      assert.match(f, /<w:instrText[^>]*>PAGE<\/w:instrText>/);
      assert.match(f, /<w:instrText[^>]*>NUMPAGES<\/w:instrText>/);
    }
    const headers = ["header1.xml", "header2.xml"].map((h) => d.text(d.file(`word/${h}`))).join(" | ");
    assert.match(headers, /OAMMIGJE INVESTMENTS \(PTY\) LTD T\/A PURIFLOW/);
    const text = d.text(docXml);
    assert.match(text, /Paragraph 16\. The employee opens/);
    assert.match(text, /Thabo Mokoena/);
    assert.ok(d.media.some((m) => sha(m) === sha(sig)), "the signature picture is in the file");
    assert.doesNotMatch(headers, /DRAFT/);
  });

  test("a draft says so in the header", async () => {
    const d = readDocx(await renderDocx(sampleModel({ watermark: "Draft" })));
    const headers = ["header1.xml", "header2.xml"].map((h) => d.text(d.file(`word/${h}`))).join(" ");
    assert.match(headers, /DRAFT — not the final document/);
  });

  test("no initials (null) leaves the boxes out; unknown initials leave empty boxes to initial by hand", async () => {
    const m = sampleModel();
    const blank = readDocx(await renderDocx({ ...m, footer: { label: "X", initials: {} } }));
    assert.match(blank.text(blank.file("word/footer1.xml")), /Initials/);
    const none = readDocx(await renderDocx({ ...m, footer: { label: "X", initials: null } }));
    assert.doesNotMatch(none.text(none.file("word/footer1.xml")), /Initials/);
    const pages = readPdf(await renderPdf({ ...m, footer: { label: "X", initials: {} } }));
    assert.match(pages[0]!.text, /Initials: \//);
  });
});

// ---------------------------------------------------------------- with a database, through the HTTP API

const DB_URL = process.env.DOCS_TEST_DATABASE_URL ?? "";
const dbReady = !!DB_URL && /_test$/.test(new URL(DB_URL).pathname);

describe("with a database", { skip: dbReady ? false : "set DOCS_TEST_DATABASE_URL to a scratch database ending in _test" }, () => {
  let db: typeof import("../src/db.js");
  let server: http.Server;
  let base = "";
  const ids: Record<string, number> = {};
  const cookie: Record<string, string> = {};
  let finalPdfSha = "";

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const isForm = body instanceof FormData;
    const r = await fetch(base + path, {
      method,
      headers: { cookie: cookie[who] ? `phr_sid=${cookie[who]}` : "", ...(body !== undefined && !isForm ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    const type = r.headers.get("content-type") ?? "";
    const data = type.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, data: data as any, headers: r.headers };
  };
  const ok = async (who: string, method: string, path: string, body?: unknown) => {
    const r = await call(who, method, path, body);
    assert.ok(r.status < 300, `${method} ${path} → ${r.status} ${JSON.stringify(r.data?.error ?? "")}`);
    return r.data;
  };

  before(async () => {
    const wipe = new pg.Pool({ connectionString: DB_URL });
    await wipe.query("drop schema public cascade; create schema public;");
    await wipe.end();
    config.databaseUrl = DB_URL;
    config.hrDatabaseName = "";
    db = await import("../src/db.js");
    await db.connect();
    const { sessionMiddleware } = await import("../src/auth.js");
    const { errorHandler } = await import("../src/http.js");
    const { docsRouter } = await import("../src/docs/routes.js");
    const { documentsRouter } = await import("../src/documents.js");
    const { requireUser } = await import("../src/auth.js");
    for (const role of ["senior_manager", "hr_manager", "finance_manager", "interviewer"]) {
      ids[role] = (await db.one("insert into users (email, name, role, password_hash) values ($1, $2, $3, 'x') returning id", [`${role}@puriflow.test`, `QA ${role}`, role]))!.id;
      const token = crypto.randomBytes(24).toString("base64url");
      await db.q("insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + interval '1 day')", [crypto.createHash("sha256").update(token).digest("hex"), ids[role]]);
      cookie[role] = token;
    }
    ids.emp = (await db.one(
      "insert into employees (employee_no, first_name, last_name, job_title, department, branch, start_date) values ('PF-007', 'Thabo', 'Mokoena', 'Store Assistant', 'Retail', 'Fourways', '2026-11-02') returning id",
    ))!.id;
    ids.demo = (await db.one("insert into employees (employee_no, first_name, last_name, job_title, is_demo) values ('PF-900', 'Demo', 'Person', 'Driver', true) returning id"))!.id;
    const app = express();
    app.use(express.json({ limit: "2mb" }));
    app.use(sessionMiddleware);
    app.use("/api/docs", docsRouter);
    app.use("/api/documents", requireUser, documentsRouter);
    app.use(errorHandler);
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    await db?.db().end();
  });

  test("fonts are served for previews; styles and a server preview of a typed name", async () => {
    const font = await call("nobody", "GET", "/api/docs/fonts/PinyonScript-Regular.ttf");
    assert.equal(font.status, 200);
    assert.equal(font.headers.get("content-type"), "font/ttf");
    assert.equal((await call("nobody", "GET", "/api/docs/fonts/..%2Fpaths.ts")).status, 404);
    assert.equal((await call("nobody", "GET", "/api/docs/fonts/Carlito-Regular.ttf")).status, 404, "only signature fonts");
    const styles = await ok("finance_manager", "GET", "/api/docs/signature-styles");
    assert.equal(styles.styles.length, 6);
    const png = await call("hr_manager", "GET", "/api/docs/signature-preview?style=executive&name=Gugu%20Dlamini");
    assert.equal(png.headers.get("content-type"), "image/png");
    assert.equal(imageInfo(png.data)?.type, "png");
    assert.equal((await call("nobody", "GET", "/api/docs/signature-styles")).status, 401);
  });

  test("signatories: HR adds and edits, initials suggested, never deleted, others only read names", async () => {
    const g = await ok("hr_manager", "POST", "/api/docs/signatories", { firstName: "Gugu", lastName: "Dlamini", designation: "HR Manager", signatureStyle: "formal", email: "gugu@puriflow.test" });
    ids.gugu = g.signatory.id;
    assert.equal(g.signatory.initials, "GD");
    assert.equal(g.signatory.signature_mode, "style");
    // linking a login is what lets it sign, so only the Senior Manager links
    const d = await ok("senior_manager", "POST", "/api/docs/signatories", { firstName: "Themba", lastName: "Nxumalo", designation: "Director", initials: "j.n.", userId: ids.senior_manager });
    ids.director = d.signatory.id;
    assert.equal(d.signatory.initials, "JN");
    const linkTry = await call("hr_manager", "POST", "/api/docs/signatories", { firstName: "A", lastName: "B", designation: "Clerk", userId: ids.finance_manager });
    assert.equal(linkTry.status, 403);
    assert.match(linkTry.data.error, /Only the Senior Manager can link a login/);
    assert.equal((await call("hr_manager", "PATCH", `/api/docs/signatories/${ids.gugu}`, { userId: ids.hr_manager })).status, 403, "HR can't link a login either");
    await ok("senior_manager", "PATCH", `/api/docs/signatories/${ids.gugu}`, { userId: ids.hr_manager });
    const c = await ok("senior_manager", "POST", "/api/docs/signatories", { firstName: "Lerato", lastName: "Nkosi", designation: "Finance Manager", userId: ids.finance_manager });
    ids.clerk = c.signatory.id;
    assert.equal((await call("finance_manager", "POST", "/api/docs/signatories", { firstName: "X", lastName: "Y", designation: "Clerk" })).status, 403);
    assert.equal((await call("senior_manager", "POST", "/api/docs/signatories", { firstName: "A", lastName: "B", designation: "Clerk", userId: ids.finance_manager })).status, 409, "one signatory per login");
    assert.equal((await call("hr_manager", "POST", "/api/docs/signatories", { firstName: "", lastName: "B", designation: "Clerk" })).status, 400);

    // read-only roles see names and designations, not signature details
    assert.equal((await call("interviewer", "GET", "/api/docs/signatories")).status, 403, "interviewers have no team access");
    const fin = await ok("finance_manager", "GET", "/api/docs/signatories");
    const gugu = fin.signatories.find((s: { id: number }) => s.id === ids.gugu);
    assert.equal(gugu.signature_style, undefined);
    assert.equal(fin.me, ids.clerk, "the finance manager is linked to their own record");

    // the linked person may choose their own style, but not change their designation
    await ok("finance_manager", "PATCH", `/api/docs/signatories/${ids.clerk}`, { signatureStyle: "executive" });
    assert.equal((await call("finance_manager", "PATCH", `/api/docs/signatories/${ids.clerk}`, { designation: "CEO" })).status, 403);
    assert.equal((await call("finance_manager", "PATCH", `/api/docs/signatories/${ids.gugu}`, { signatureStyle: "sans" })).status, 403);
    assert.equal((await call("finance_manager", "GET", `/api/docs/signatories/${ids.gugu}/signature.png`)).status, 403);
    assert.equal((await call("finance_manager", "GET", `/api/docs/signatories/${ids.clerk}/signature.png`)).status, 200);
    // a linked signature belongs to that person: not even the Senior Manager changes it
    const notMine = await call("senior_manager", "PATCH", `/api/docs/signatories/${ids.gugu}`, { signatureStyle: "sans" });
    assert.equal(notMine.status, 403);
    assert.match(notMine.data.error, /Only Gugu Dlamini can change their own signature/);
    await ok("senior_manager", "PATCH", `/api/docs/signatories/${ids.gugu}`, { designation: "HR Manager", signatureStyle: "formal" }); // unchanged style: other details still editable
    await ok("senior_manager", "PATCH", `/api/docs/signatories/${ids.director}`, { signatureStyle: "executive" });

    // never deleted: the API refuses and so does the database
    assert.equal((await call("senior_manager", "DELETE", `/api/docs/signatories/${ids.gugu}`)).status, 405);
    await assert.rejects(db.q("delete from signatories where id = $1", [ids.gugu]), /never deleted/);

    // deactivate and back; inactive ones are listed only on request
    const t = await ok("hr_manager", "POST", "/api/docs/signatories", { firstName: "Temp", lastName: "Person", designation: "Store Manager" });
    await ok("hr_manager", "PATCH", `/api/docs/signatories/${t.signatory.id}`, { active: false });
    assert.ok(!(await ok("hr_manager", "GET", "/api/docs/signatories")).signatories.some((s: { id: number }) => s.id === t.signatory.id));
    assert.ok((await ok("hr_manager", "GET", "/api/docs/signatories?all=1")).signatories.some((s: { id: number; active: boolean }) => s.id === t.signatory.id && !s.active));
    ids.inactive = t.signatory.id;

    // the history keeps every change
    const h = await ok("hr_manager", "GET", `/api/docs/signatories/${ids.director}/history`);
    assert.ok((await ok("hr_manager", "GET", `/api/docs/signatories/${ids.gugu}/history`)).changes.some((c: { field: string; by: string }) => c.field === "user_id" && c.by === "QA senior_manager"));
    assert.ok(h.changes.some((c: { field: string; old: string; new: string }) => c.field === "signature_style" && c.old === "formal" && c.new === "executive"));
    assert.ok(h.changes.some((c: { field: string; by: string }) => c.field === "designation" && c.by === "QA senior_manager"));
  });

  test("an uploaded signature picture is cleaned and used instead of the typed style", async () => {
    const w = 300;
    const hgt = 120;
    const px = Buffer.alloc(w * hgt * 4, 255);
    for (let x = 40; x < 260; x++)
      for (let dy = -2; dy <= 2; dy++) {
        const y = Math.round(60 + 25 * Math.sin(x / 15)) + dy;
        px.fill(20, (y * w + x) * 4, (y * w + x) * 4 + 3);
      }
    const form = new FormData();
    form.append("file", new Blob([encodePng(w, hgt, px)], { type: "image/png" }), "signature.png");
    assert.equal((await call("senior_manager", "POST", `/api/docs/signatories/${ids.gugu}/signature-image`, form)).status, 403, "only Gugu uploads Gugu's signature");
    const r = await ok("hr_manager", "POST", `/api/docs/signatories/${ids.gugu}/signature-image`, form);
    assert.equal(r.signatory.signature_mode, "image");
    assert.equal(r.signatory.has_image, true);
    const png = (await call("hr_manager", "GET", `/api/docs/signatories/${ids.gugu}/signature.png`)).data as Buffer;
    const dec = decodeImage(png);
    assert.ok(dec.width < w, "cropped");
    assert.equal(dec.pixels[3], 0, "transparent paper");
    const bad = new FormData();
    bad.append("file", new Blob([Buffer.from("%PDF-1.4 nope")], { type: "image/png" }), "x.png");
    assert.equal((await call("hr_manager", "POST", `/api/docs/signatories/${ids.gugu}/signature-image`, bad)).status, 400);
  });

  test("a document from draft to final: autosaved edits, checks, frozen signatures, files filed on the employee", async () => {
    const created = await ok("hr_manager", "POST", "/api/docs/hr-documents", { kind: "letter_test", employeeId: ids.emp, data: { subject: "", body: "Draft", signatoryId: ids.gugu } });
    const id = created.document.id as number;
    ids.doc = id;
    assert.equal(created.document.status, "draft");
    assert.equal(created.document.version, 1);
    assert.equal((await call("finance_manager", "POST", "/api/docs/hr-documents", { kind: "letter_test", employeeId: ids.emp, data: {} })).status, 403);

    // a draft can be previewed (marked DRAFT) and edited
    const draftPdf = await call("hr_manager", "GET", `/api/docs/hr-documents/${id}/file/pdf?inline=1`);
    assert.equal(draftPdf.headers.get("content-type"), "application/pdf");
    assert.match(draftPdf.headers.get("content-security-policy") ?? "", /frame-ancestors 'self'/);
    assert.match(readPdf(draftPdf.data)[0]!.text, /DRAFT/);
    assert.equal((await call("hr_manager", "POST", `/api/docs/hr-documents/${id}/finalise`)).status, 400, "subject missing");

    const edited = await ok("hr_manager", "PATCH", `/api/docs/hr-documents/${id}`, {
      data: { subject: "Opening procedure", date: "2026-10-11", body: longerBody, points: ["Open at 07:45"], signatoryId: ids.gugu },
      baseUpdatedAt: created.document.updatedAt,
    });
    const editEvent = edited.events.find((e: { action: string }) => e.action === "edited");
    assert.ok(editEvent.changes.some((c: { field: string; new: string }) => c.field === "subject" && c.new === "Opening procedure"));
    // a stale copy can't overwrite a newer save
    assert.equal((await call("hr_manager", "PATCH", `/api/docs/hr-documents/${id}`, { data: { subject: "Old" }, baseUpdatedAt: created.document.updatedAt })).status, 409);
    // an inactive signatory can't sign
    await ok("hr_manager", "PATCH", `/api/docs/hr-documents/${id}`, { data: { ...edited.document.data, signatoryId: ids.inactive } });
    const refused = await call("hr_manager", "POST", `/api/docs/hr-documents/${id}/finalise`);
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /no longer an active signatory/);
    await ok("hr_manager", "PATCH", `/api/docs/hr-documents/${id}`, { data: { ...edited.document.data, signatoryId: ids.gugu } });

    // only Gugu (signed in as herself) applies Gugu's signature
    const other = await ok("senior_manager", "GET", `/api/docs/hr-documents/${id}`);
    assert.equal(other.can.finalise, false);
    assert.match(other.can.finaliseBlocked, /Only Gugu Dlamini can sign this document/);
    const notTheirs = await call("senior_manager", "POST", `/api/docs/hr-documents/${id}/finalise`);
    assert.equal(notTheirs.status, 403);
    assert.match(notTheirs.data.error, /Only Gugu Dlamini can sign this document/);
    assert.equal((await ok("hr_manager", "GET", `/api/docs/hr-documents/${id}`)).can.finaliseBlocked, null);

    const fin = await ok("hr_manager", "POST", `/api/docs/hr-documents/${id}/finalise`);
    assert.equal(fin.document.status, "final");
    assert.equal(fin.document.intact, true);
    assert.equal(fin.document.signers[0].name, "Gugu Dlamini");
    assert.equal(fin.document.signers[0].mode, "image");
    assert.equal(fin.document.signers[0].hasImage, true);
    assert.deepEqual(fin.can, { edit: false, finalise: false, finaliseBlocked: null, revise: true, void: false }, "HR can't void a final document");

    // both files are filed on the employee's record
    const files = (await db.q("select id, mime, owner_type, owner_id, category from documents where id = any($1::int[]) order by id", [[fin.document.files.docx, fin.document.files.pdf]])).rows;
    assert.equal(files.length, 2);
    assert.ok(files.every((f) => f.owner_type === "employee" && f.owner_id === ids.emp && f.category === "letter"));
    const pdf = (await call("hr_manager", "GET", `/api/docs/hr-documents/${id}/file/pdf`)).data as Buffer;
    const pages = readPdf(pdf);
    assert.ok(pages.length >= 2);
    pages.forEach((p, i) => {
      assert.match(p.text, /Initials: GD \/ TM/, `initials on page ${i + 1}`);
      assert.match(p.text, new RegExp(`Page ${i + 1} of ${pages.length}`));
      assert.doesNotMatch(p.text, /DRAFT/);
    });
    assert.match(pages[0]!.text, /Ref PF-007\/LT-\d+ · Version 1/);
    const docx = readDocx((await call("hr_manager", "GET", `/api/docs/hr-documents/${id}/file/docx`)).data);
    const frozen = (await db.q("select image, image_sha256, signatory_id from hr_document_signatures where document_id = $1 order by position", [id])).rows;
    assert.equal(frozen.length, 2);
    assert.equal(frozen[0].signatory_id, ids.gugu);
    assert.equal(frozen[1].image, null, "the employee signs by hand");
    assert.ok(docx.media.some((m) => sha(m) === frozen[0].image_sha256), "the frozen signature is the one in the Word file");
    finalPdfSha = sha(pdf);
  });

  test("a final document can't be changed, and its signature can't be removed or replaced (API and database)", async () => {
    const id = ids.doc;
    const before = await ok("hr_manager", "GET", `/api/docs/hr-documents/${id}`);
    const tries = [
      call("hr_manager", "PATCH", `/api/docs/hr-documents/${id}`, { data: { ...before.document.data, body: "Changed after signing" } }),
      call("hr_manager", "PATCH", `/api/docs/hr-documents/${id}`, { data: { ...before.document.data, signatoryId: ids.director } }),
      call("senior_manager", "PATCH", `/api/docs/hr-documents/${id}`, { data: { ...before.document.data, signatoryId: null } }),
      call("hr_manager", "DELETE", `/api/docs/hr-documents/${id}/signatures/0`),
      call("hr_manager", "PUT", `/api/docs/hr-documents/${id}/signatures/0`, { signatoryId: ids.director }),
      call("hr_manager", "POST", `/api/docs/hr-documents/${id}/signatures`, { signatoryId: ids.director }),
      call("senior_manager", "DELETE", `/api/docs/hr-documents/${id}`),
      call("hr_manager", "POST", `/api/docs/hr-documents/${id}/finalise`),
    ];
    const statuses = (await Promise.all(tries)).map((r) => r.status);
    assert.deepEqual(statuses, [409, 409, 409, 405, 405, 405, 405, 409]);

    // straight to the database: refused as well
    await assert.rejects(db.q("update hr_documents set data_enc = $2 where id = $1", [id, "x"]), /can't be changed/);
    await assert.rejects(db.q("update hr_documents set status = 'draft' where id = $1", [id]), /can't move/);
    await assert.rejects(db.q("update hr_documents set pdf_document_id = null where id = $1", [id]), /can't be changed/);
    await assert.rejects(db.q("delete from hr_documents where id = $1", [id]), /never deleted/);
    await assert.rejects(db.q("update hr_document_signatures set image = null where document_id = $1", [id]), /can't be removed or replaced/);
    await assert.rejects(db.q("delete from hr_document_signatures where document_id = $1", [id]), /can't be removed or replaced/);
    await assert.rejects(db.q("insert into hr_document_signatures (document_id, position, party, details_enc) values ($1, 9, 'other', 'x')", [id]), /only when a draft is finalised/);
    await assert.rejects(db.q("delete from documents where id = $1", [before.document.files.pdf]), /can't be changed/, "the filed PDF can't be deleted either");
    // deleting it from the employee's documents is refused plainly, not with the database's error (31 Oct 2026)
    for (const file of [before.document.files.pdf, before.document.files.docx]) {
      const del = await call("hr_manager", "DELETE", `/api/documents/${file}`);
      assert.equal(del.status, 409);
      assert.match(del.data.error, /can't be deleted.*Revise.*Void/);
    }
    const listed = await ok("hr_manager", "GET", `/api/documents?ownerType=employee&ownerId=${ids.emp}`);
    assert.ok(listed.documents.filter((x: { in_hr_document: boolean }) => x.in_hr_document).length >= 2, "the list marks them, so Delete is off");
    await assert.rejects(db.q("delete from hr_document_events where document_id = $1", [id]), /history/);

    // changing the signatory afterwards changes nothing that was signed
    await ok("hr_manager", "PATCH", `/api/docs/signatories/${ids.gugu}`, { lastName: "Dlamini-Zulu", designation: "Head of HR" });
    await ok("hr_manager", "DELETE", `/api/docs/signatories/${ids.gugu}/signature-image`);
    const after = await ok("hr_manager", "GET", `/api/docs/hr-documents/${id}`);
    assert.deepEqual(after.document.data, before.document.data);
    assert.equal(after.document.signers[0].name, "Gugu Dlamini");
    assert.equal(after.document.signers[0].designation, "HR Manager");
    assert.equal(after.document.intact, true);
    const pdf = (await call("hr_manager", "GET", `/api/docs/hr-documents/${id}/file/pdf`)).data as Buffer;
    assert.equal(sha(pdf), finalPdfSha, "the same signed file");
  });

  test("Revise: a reason is required; the next version is a draft; finalising it supersedes the old one", async () => {
    const id = ids.doc;
    assert.equal((await call("hr_manager", "POST", `/api/docs/hr-documents/${id}/revise`, { reason: "" })).status, 400);
    const v2 = await ok("hr_manager", "POST", `/api/docs/hr-documents/${id}/revise`, { reason: "Wrong opening time in point 1" });
    assert.equal(v2.document.version, 2);
    assert.equal(v2.document.status, "draft");
    assert.equal(v2.document.supersedesId, id);
    assert.equal(v2.document.revisionReason, "Wrong opening time in point 1");
    assert.equal(v2.existed, false);
    const again = await ok("hr_manager", "POST", `/api/docs/hr-documents/${id}/revise`, { reason: "Second click" });
    assert.equal(again.document.id, v2.document.id);
    assert.equal(again.existed, true);
    // version 1 is still the one in force
    assert.equal((await ok("hr_manager", "GET", `/api/docs/hr-documents/${id}`)).document.status, "final");

    await ok("hr_manager", "PATCH", `/api/docs/hr-documents/${v2.document.id}`, { data: { ...v2.document.data, points: ["Open at 07:30"], signatoryId: ids.director } });
    assert.equal((await call("hr_manager", "POST", `/api/docs/hr-documents/${v2.document.id}/finalise`)).status, 403, "HR can't apply the director's signature");
    const f2 = await ok("senior_manager", "POST", `/api/docs/hr-documents/${v2.document.id}/finalise`);
    assert.equal(f2.document.status, "final");
    assert.equal(f2.document.signers[0].name, "Themba Nxumalo");
    assert.deepEqual(f2.versions.map((v: { version: number; status: string }) => [v.version, v.status]), [
      [2, "final"],
      [1, "superseded"],
    ]);
    const v1 = await ok("hr_manager", "GET", `/api/docs/hr-documents/${id}`);
    assert.ok(v1.events.some((e: { action: string; note: string }) => e.action === "superseded" && /version 2/.test(e.note)));
    assert.equal(v1.document.intact, true);
    assert.equal((await call("hr_manager", "POST", `/api/docs/hr-documents/${id}/revise`, { reason: "From the old one" })).status, 409, "revise the newest version");
    const pages = readPdf((await call("hr_manager", "GET", `/api/docs/hr-documents/${v2.document.id}/file/pdf`)).data);
    pages.forEach((p) => assert.match(p.text, /Initials: JN \/ TM/));
    assert.match(pages[0]!.text, /Version 2/);

    // the employee's list shows both versions
    const list = await ok("finance_manager", "GET", `/api/docs/hr-documents?employeeId=${ids.emp}`);
    assert.deepEqual(list.documents.map((d: { version: number; status: string }) => [d.version, d.status]), [
      [2, "final"],
      [1, "superseded"],
    ]);
    ids.v2 = v2.document.id;

    // the older version's Word and PDF can now be deleted from the personnel file (the owner, 10 Nov 2026: "Allow
    // deleting any old version"); the current version's stay, and the database still refuses anything else
    const files = (await db.one<{ docx_document_id: number; pdf_document_id: number; pdf_sha256: string }>("select docx_document_id, pdf_document_id, pdf_sha256 from hr_documents where id = $1", [id]))!;
    const current = (await db.one<{ docx_document_id: number; pdf_document_id: number }>("select docx_document_id, pdf_document_id from hr_documents where id = $1", [ids.v2]))!;
    const rows = (await ok("hr_manager", "GET", `/api/documents?ownerType=employee&ownerId=${ids.emp}`)).documents as { id: number; old_version: boolean; keep_reason: string | null }[];
    const row = (docId: number) => rows.find((r) => r.id === docId)!;
    assert.equal(row(files.pdf_document_id).old_version, true);
    assert.equal(row(files.pdf_document_id).keep_reason, null);
    assert.equal(row(current.pdf_document_id).old_version, false);
    // each file opens its document to edit it; only the version in force can go out for signing
    type Src = { source: { kind: string; id: number; can_send: boolean } | null };
    assert.deepEqual((row(current.pdf_document_id) as unknown as Src).source, { kind: "hrdoc", id: ids.v2, can_send: true });
    assert.deepEqual((row(files.docx_document_id) as unknown as Src).source, { kind: "hrdoc", id, can_send: false });
    assert.match(row(current.pdf_document_id).keep_reason!, /the current version, so it can't be deleted.*Revise/);
    await assert.rejects(db.q("delete from documents where id = $1", [files.pdf_document_id]), /can't be changed/, "only through the app's delete");
    await assert.rejects(
      db.tx(async (c) => {
        await c.query("select set_config('puriflow.delete_old_file', 'on', true)");
        await c.query("update hr_documents set title = 'Changed', pdf_document_id = null where id = $1", [id]);
      }),
      /can't be changed/,
      "the flag lets only the file link go",
    );
    for (const file of [files.pdf_document_id, files.docx_document_id]) assert.equal((await call("hr_manager", "DELETE", `/api/documents/${file}`)).status, 200);
    for (const file of [current.pdf_document_id, current.docx_document_id]) assert.equal((await call("hr_manager", "DELETE", `/api/documents/${file}`)).status, 409);
    const after = (await db.one<{ status: string; docx_document_id: number | null; pdf_document_id: number | null; pdf_sha256: string }>("select status, docx_document_id, pdf_document_id, pdf_sha256 from hr_documents where id = $1", [id]))!;
    assert.deepEqual(after, { status: "superseded", docx_document_id: null, pdf_document_id: null, pdf_sha256: files.pdf_sha256 }, "the version's record and fingerprint stay");
    const old = await ok("hr_manager", "GET", `/api/docs/hr-documents/${id}`);
    assert.deepEqual(old.document.files, { docx: null, pdf: null });
    assert.equal(old.document.intact, true);
    const gone = await call("hr_manager", "GET", `/api/docs/hr-documents/${id}/file/pdf`);
    assert.equal(gone.status, 404);
    assert.match(gone.data.error, /older version's file was deleted/);
    assert.equal((await call("hr_manager", "GET", `/api/docs/hr-documents/${ids.v2}/file/pdf`)).status, 200);
  });

  test("void needs a reason, keeps everything, and is final; a final document is voided only by a Director or the Senior Manager", async () => {
    const hr = await call("hr_manager", "POST", `/api/docs/hr-documents/${ids.v2}/void`, { reason: "Issued to the wrong branch" });
    assert.equal(hr.status, 403);
    assert.match(hr.data.error, /Only a Director or the Senior Manager/);
    assert.equal((await call("senior_manager", "POST", `/api/docs/hr-documents/${ids.v2}/void`, { reason: "" })).status, 400);
    const v = await ok("senior_manager", "POST", `/api/docs/hr-documents/${ids.v2}/void`, { reason: "Issued to the wrong branch" });
    assert.equal(v.document.status, "void");
    assert.equal(v.document.voidReason, "Issued to the wrong branch");
    assert.equal(v.document.intact, true);
    assert.equal((await call("senior_manager", "POST", `/api/docs/hr-documents/${ids.v2}/void`, { reason: "Again please" })).status, 409);
    assert.equal((await call("senior_manager", "POST", `/api/docs/hr-documents/${ids.doc}/void`, { reason: "Superseded one" })).status, 409);
    await assert.rejects(db.q("update hr_documents set void_reason = 'other' where id = $1", [ids.v2]), /can't be changed/);
    assert.equal((await call("hr_manager", "GET", `/api/docs/hr-documents/${ids.v2}/file/pdf`)).status, 200, "a void document's file stays available");
    // a draft voided before it was final has no files: it is shown marked VOID
    const d = await ok("hr_manager", "POST", "/api/docs/hr-documents", { kind: "letter_test", employeeId: ids.emp, data: { subject: "Never sent", body: "x" } });
    await ok("hr_manager", "POST", `/api/docs/hr-documents/${d.document.id}/void`, { reason: "Started by mistake" });
    const pages = readPdf((await call("hr_manager", "GET", `/api/docs/hr-documents/${d.document.id}/file/pdf`)).data);
    assert.match(pages[0]!.text, /VOID/);
    assert.equal((await call("hr_manager", "PATCH", `/api/docs/hr-documents/${d.document.id}`, { data: { subject: "Again" } })).status, 409);
  });

  test("form drafts: per person, restored, conflict-safe, removable", async () => {
    const path = "/api/docs/drafts/written_warning/new:employee:" + ids.emp;
    assert.equal((await ok("hr_manager", "GET", path)).draft, null);
    const long = "A long pasted paragraph. ".repeat(4000);
    const s1 = await ok("hr_manager", "PUT", path, { data: { reason: long, level: 2 }, title: "Warning for Thabo" });
    assert.equal(s1.revision, 1);
    const back = await ok("hr_manager", "GET", path);
    assert.equal(back.draft.data.reason, long);
    assert.equal(back.draft.title, "Warning for Thabo");
    assert.equal((await ok("senior_manager", "GET", path)).draft, null, "someone else's drafts stay theirs");
    const s2 = await ok("hr_manager", "PUT", path, { data: { reason: "Shorter", level: 2 }, baseRevision: 1 });
    assert.equal(s2.revision, 2);
    const stale = await call("hr_manager", "PUT", path, { data: { reason: "From an old tab" }, baseRevision: 1 });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.revision, 2);
    assert.equal((await ok("hr_manager", "GET", path)).draft.data.reason, "Shorter");
    await ok("hr_manager", "PUT", path, { data: { reason: "Keep mine" }, baseRevision: 1, force: true });
    const mine = await ok("hr_manager", "GET", "/api/docs/drafts");
    assert.deepEqual(mine.drafts.map((d: { kind: string; title: string }) => [d.kind, d.title]), [["written_warning", "Warning for Thabo"]]);
    assert.equal((await ok("hr_manager", "DELETE", path)).deleted, true);
    assert.equal((await ok("hr_manager", "GET", path)).draft, null);
    assert.equal((await call("hr_manager", "GET", "/api/docs/drafts/Bad Kind/x")).status, 400);
    assert.equal((await call("nobody", "GET", path)).status, 401);
    const stored = (await db.q("select data_enc from form_drafts limit 1")).rows;
    assert.equal(stored.length, 0);
    await ok("hr_manager", "PUT", path, { data: { secret: "9001015800087" } });
    const raw = (await db.q("select data_enc from form_drafts")).rows[0].data_enc as string;
    assert.ok(!raw.includes("9001015800087"), "drafts are sealed");
  });

  test("preview of unsaved form data, only for the person who asked", async () => {
    const p = await ok("hr_manager", "POST", "/api/docs/preview", { kind: "letter_test", data: { subject: "Preview", body: "Hello", signatoryId: ids.director } });
    const pdf = await call("hr_manager", "GET", p.url);
    assert.equal(pdf.status, 200);
    const pages = readPdf(pdf.data);
    assert.match(pages[0]!.text, /Sample Employee/);
    assert.match(pages[0]!.text, /DRAFT/);
    assert.match(pages[0]!.text, /Initials: JN \/ SE/);
    assert.equal((await call("senior_manager", "GET", p.url)).status, 404);
    assert.equal((await call("finance_manager", "POST", "/api/docs/preview", { kind: "letter_test", data: {} })).status, 403);
  });

  test("demo data can still be removed with its documents (as demo.ts does)", async () => {
    const d = await ok("hr_manager", "POST", "/api/docs/hr-documents", { kind: "letter_test", employeeId: ids.demo, data: { subject: "Demo", body: "Demo letter", signatoryId: ids.director } });
    await ok("senior_manager", "POST", `/api/docs/hr-documents/${d.document.id}/finalise`);
    await db.tx(async (c) => {
      await c.query("delete from documents where owner_type = 'employee' and owner_id = any($1::int[])", [[ids.demo]]);
      await c.query("delete from employees where id = any($1::int[])", [[ids.demo]]);
    });
    assert.equal((await db.q("select count(*)::int as n from hr_documents where employee_id = $1", [ids.demo])).rows[0].n, 0);
    assert.equal((await db.q("select count(*)::int as n from hr_documents where employee_id = $1", [ids.emp])).rows[0].n, 3, "real documents untouched");
  });
});
