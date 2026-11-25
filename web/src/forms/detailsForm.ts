// The form a candidate fills in on Puriflow Forms (the owner, 16 Nov 2026): a page with one question per detail HR
// ticked (shared/candidate-ask.ts), each box named as Forms shows it, and the documents to attach listed at the end.
// Made here in the browser, so the link stays encrypted end to end like every other Forms link.
import { PDFDocument, PDFName, PDFString, StandardFonts, rgb } from "pdf-lib";
import { CANDIDATE_ASK_DETAILS, CANDIDATE_ASK_DOCUMENTS } from "../../../shared/candidate-ask";

const NAVY = rgb(0.047, 0.255, 0.396);
const INK = rgb(0.14, 0.19, 0.22);
const DIM = rgb(0.37, 0.44, 0.49);

export async function detailsFormPdf(o: { person: string; details: string[]; documents: string[] }) {
  const doc = await PDFDocument.create();
  doc.setTitle("Your details for Puriflow");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const form = doc.getForm();
  let page = doc.addPage([595.28, 841.89]);
  let y = 790;
  const text = (t: string, x: number, size = 10, f = font, color = INK) => page.drawText(t, { x, y, size, font: f, color });
  const header = () => {
    page.drawRectangle({ x: 0, y: 800, width: 595.28, height: 42, color: NAVY });
    page.drawText("OAMMIGJE INVESTMENTS (PTY) LTD  T/A  PURIFLOW", { x: 48, y: 816, size: 11, font: bold, color: rgb(1, 1, 1) });
    y = 770;
  };
  const room = (h: number) => {
    if (y - h > 60) return;
    page = doc.addPage([595.28, 841.89]);
    header();
  };
  header();
  text("YOUR DETAILS FOR PURIFLOW", 48, 15, bold, NAVY);
  y -= 22;
  text(o.person, 48, 11, font, DIM);
  y -= 28;
  let n = 0;
  const field = (label: string, value = "") => {
    room(46);
    text(label, 48, 9.5, bold, NAVY);
    y -= 22;
    const f = form.createTextField(label.replace(/[.]/g, ""));
    // every question must be answered before Forms sends it back (the owner, 22 Nov 2026)
    f.enableRequired();
    // the box's name is the question Forms asks; its tooltip says the same
    f.acroField.dict.set(PDFName.of("TU"), PDFString.of(label));
    if (value) f.setText(value);
    f.addToPage(page, { x: 48, y: y - 2, width: 499, height: 20, borderWidth: 0.6, borderColor: rgb(0.79, 0.83, 0.86), backgroundColor: rgb(0.97, 0.98, 0.99), font });
    y -= 26;
    n++;
  };
  field("Full names and surname", o.person);
  for (const d of CANDIDATE_ASK_DETAILS.filter((x) => o.details.includes(x.key))) {
    room(70);
    y -= 6;
    text(d.label.toUpperCase(), 48, 10.5, bold, NAVY);
    y -= 18;
    for (const f of d.fields) field(f);
  }
  const docs = CANDIDATE_ASK_DOCUMENTS.filter((d) => o.documents.includes(d.key));
  if (docs.length) {
    room(40 + docs.length * 16);
    y -= 8;
    text("PLEASE ATTACH", 48, 10.5, bold, NAVY);
    y -= 18;
    for (const d of docs) {
      text(`•  ${d.label}`, 56, 10);
      y -= 16;
    }
  }
  room(40);
  y -= 10;
  page.drawText("Your details are kept confidential and used only for your employment with Puriflow (POPIA).", { x: 48, y, size: 8.5, font, color: DIM });
  return { pdf: await doc.save(), questions: n };
}
