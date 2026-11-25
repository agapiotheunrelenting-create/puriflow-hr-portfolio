// The accountants' Employee Particulars (content/forms/employee-particulars-eform.pdf) filled in from what the employee
// sent through the details link (shared/employeedetails.ts), with the office-use part from their file and a page
// recording their declaration and signature (the form itself has no place to sign). Printed flat: what was sent is
// what the accountants get.
import fs from "node:fs";
import { PDFDocument, StandardFonts, TextAlignment, rgb, type PDFTextField } from "pdf-lib";
import { repoPath } from "../paths.js";
import { EFORM, detailsName, type DetailAnswers } from "../../../shared/employeedetails.js";
import { longDate } from "../../../shared/docmodel.js";

export type OfficeUse = { employer: string; startDate: string | null; occupation: string | null; jobDescription: string | null; salary?: number | null };
/** prepared: made by HR from the documents on file, not filled in or signed by the person (the owner, 24 Nov 2026) */
export type Declaration = { signature: Buffer | null; signedAt: Date; consent: boolean; prepared?: { by: string; sources: string[] } };

const FORM = () => fs.readFileSync(repoPath("content/forms", "employee-particulars-eform.pdf"));

/** 2026-11-03 → "03/11/2026" as the form prints it. */
const ddmmyyyy = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");

export async function fillEmployeeParticulars(a: DetailAnswers, office: OfficeUse, decl: Declaration, opts: { flatten?: boolean } = {}): Promise<Buffer> {
  const doc = await PDFDocument.load(FORM());
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const form = doc.getForm();
  /** one character in each of a row of boxes, centred; on white where the form prints a hint in the box ("D", "Start Date") */
  const centred = new Set<string>(Object.values(EFORM.boxes).flat().concat(EFORM.dateOfBirth.day, EFORM.dateOfBirth.month, EFORM.dateOfBirth.year));
  const onWhite = new Set<string>([...EFORM.dateOfBirth.day, ...EFORM.dateOfBirth.month, ...EFORM.dateOfBirth.year, EFORM.office.startDate, EFORM.office.endDate]);
  const look = (f: PDFTextField, name: string) => {
    if (centred.has(name)) f.setAlignment(TextAlignment.Center);
    if (onWhite.has(name)) for (const w of f.acroField.getWidgets()) w.getOrCreateAppearanceCharacteristics().setBackgroundColor([1, 1, 1]);
  };
  const set = (name: string, v: string | null | undefined) => {
    if (!v) return;
    // the standard font draws plain letters only
    const plain = v.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\x20-\x7e]/g, "").replace(/\s+/g, " ").trim();
    const f = form.getTextField(name);
    look(f, name);
    f.setText(plain);
  };
  for (const [key, name] of Object.entries(EFORM.text)) set(name, a[key]);
  // a row of boxes: one character in each
  for (const [key, names] of Object.entries(EFORM.boxes)) {
    const v = (a[key] ?? "").replace(/\s+/g, "").toUpperCase();
    names.forEach((n, i) => set(n, v[i] ?? ""));
  }
  if (a.dateOfBirth) {
    const [y, m, d] = a.dateOfBirth.split("-");
    EFORM.dateOfBirth.day.forEach((n, i) => set(n, d?.[i]));
    EFORM.dateOfBirth.month.forEach((n, i) => set(n, m?.[i]));
    EFORM.dateOfBirth.year.forEach((n, i) => set(n, y?.[i]));
  }
  // the form's own tick needs a font the file doesn't carry ("NO GLYPH" when printed): a tick is drawn instead
  const ticks: { x: number; y: number; w: number; h: number }[] = [];
  for (const [key, options] of Object.entries(EFORM.ticks)) {
    const name = (options as Record<string, string>)[a[key] ?? ""];
    if (!name) continue;
    const box = form.getCheckBox(name);
    if (opts.flatten === false) box.check();
    else {
      const r = box.acroField.getWidgets()[0]!.getRectangle();
      ticks.push({ x: r.x, y: r.y, w: r.width, h: r.height });
    }
  }
  set(EFORM.office.employer, office.employer);
  set(EFORM.office.startDate, ddmmyyyy(office.startDate));
  set(EFORM.office.occupation, office.occupation);
  // the form's own wording kept: "Job Specification:" and "Gross Salary:"
  const job = form.getTextField(EFORM.office.jobDescription);
  job.enableMultiline();
  job.setText(
    `Job Specification: ${(office.jobDescription ?? "").replace(/[^\x20-\x7e]/g, "")}\n\nGross Salary: ${office.salary ? `R ${office.salary.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\u00a0/g, " ")} a month` : ""}`,
  );
  form.updateFieldAppearances(font);
  // printed flat (a test reads the boxes before)
  if (opts.flatten !== false) form.flatten();
  const first = doc.getPage(0);
  for (const t of ticks) {
    const s = Math.min(t.w, t.h) * 0.7;
    const x = t.x + (t.w - s) / 2;
    const y = t.y + (t.h - s) / 2;
    const ink = rgb(0.06, 0.12, 0.24);
    first.drawLine({ start: { x: x + s * 0.1, y: y + s * 0.5 }, end: { x: x + s * 0.4, y: y + s * 0.15 }, thickness: 1.6, color: ink });
    first.drawLine({ start: { x: x + s * 0.4, y: y + s * 0.15 }, end: { x: x + s * 0.95, y: y + s * 0.9 }, thickness: 1.6, color: ink });
  }

  // the declaration, signed on the link
  const page = doc.addPage([595.28, 841.89]);
  const ink = rgb(0.12, 0.16, 0.24);
  let y = 770;
  const line = (t: string, size = 10.5, f = font) => {
    page.drawText(t.replace(/[^\x20-\x7e]/g, " "), { x: 56, y, size, font: f, color: ink });
    y -= size + 9;
  };
  if (decl.prepared) {
    // made from the file: said as it is, never as signed by the person
    line("EMPLOYEE PARTICULARS: HOW THIS FORM WAS FILLED IN", 13, bold);
    y -= 6;
    line(`Employee: ${detailsName(a)}`);
    line(`Filled in by Puriflow HR (${decl.prepared.by}) on ${longDate(decl.signedAt)} from what is on the employee's file:`);
    for (const src of decl.prepared.sources) line(`  - ${src}`);
    y -= 6;
    line("Not filled in or signed by the employee. Details left blank were not on file.");
    doc.setTitle(`Employee Particulars - ${detailsName(a)}`);
    return Buffer.from(await doc.save());
  }
  line("EMPLOYEE PARTICULARS: DECLARATION", 13, bold);
  y -= 6;
  line(`Employee: ${detailsName(a)}`);
  line("I confirm that the details on this form are true and correct, and I consent to Puriflow and its");
  line("accountants processing them for my employment and payroll (Protection of Personal Information Act).");
  y -= 10;
  line(decl.consent ? "Consent given: yes" : "Consent given: no");
  line(`Signed: ${longDate(decl.signedAt)} at ${decl.signedAt.toLocaleTimeString("en-ZA", { timeZone: "Africa/Johannesburg", hour: "2-digit", minute: "2-digit" })}, through Puriflow HR's details link`);
  y -= 8;
  if (decl.signature) {
    const img = await doc.embedPng(decl.signature);
    const scale = Math.min(220 / img.width, 70 / img.height, 1);
    page.drawText("Signature:", { x: 56, y: y - 40, size: 10.5, font, color: ink });
    page.drawImage(img, { x: 120, y: y - 60, width: img.width * scale, height: img.height * scale });
    page.drawLine({ start: { x: 120, y: y - 62 }, end: { x: 360, y: y - 62 }, thickness: 0.6, color: rgb(0.6, 0.65, 0.7) });
  }
  doc.setTitle(`Employee Particulars - ${detailsName(a)}`);
  return Buffer.from(await doc.save());
}
