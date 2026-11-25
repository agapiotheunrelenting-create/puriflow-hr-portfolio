// Files the document renderers need: the body font (Carlito, metric-compatible with Calibri, so the
// Word and PDF versions lay out alike), the six signature fonts, and the Puriflow logo. All fonts are
// SIL Open Font License; the licence files sit next to them in server/assets/fonts.
import fs from "node:fs";
import { repoPath } from "../paths.js";
import { SIGNATURE_STYLES, signatureStyle } from "../../../shared/docmodel.js";

export const FONT_DIR = repoPath("server/assets/fonts");
export const fontPath = (file: string) => repoPath("server/assets/fonts", file);

/** Body text: Carlito in the PDF; the Word file names Calibri (which Carlito matches metric for metric). */
export const BODY_FONT = {
  regular: fontPath("Carlito-Regular.ttf"),
  bold: fontPath("Carlito-Bold.ttf"),
  italic: fontPath("Carlito-Italic.ttf"),
  boldItalic: fontPath("Carlito-BoldItalic.ttf"),
  wordName: "Calibri",
};

/** Only the bundled signature fonts may be served (by file name). */
export const SERVABLE_FONTS = new Set(SIGNATURE_STYLES.map((s) => s.file));

export const signatureFontFile = (key: string) => fontPath(signatureStyle(key).file);

const cache = new Map<string, Buffer>();
function cached(path: string) {
  let b = cache.get(path);
  if (!b) {
    b = fs.readFileSync(path);
    cache.set(path, b);
  }
  return b;
}

/** The colour logo for light paper (web/public/brand/full-light.png, 330 × 132). */
export const LOGO = { path: repoPath("web/public/brand/full-light.png"), width: 330, height: 132 };
export const logoPng = () => cached(LOGO.path);
export const fontBytes = (path: string) => cached(path);

/**
 * The pictures of the Word templates' letterhead (content/templates/*.docx, word/media), in lighter copies under
 * server/assets/letterhead with the same names, so the PDFs of HR's own documents carry the same header and footer.
 */
const LH = (file: string) => repoPath("server/assets/letterhead", file);
export const HOUSE = {
  /** first page: the wave across the top (595.5 × 97.5 pt in the templates) */
  waveFirst: LH("4b46e1ca91bf23d51eff2b486a2e487b2250c8e9.jpg"),
  /** later pages: the thin wave across the top (595.5 × 45 pt) */
  waveTop: LH("89bceddbd547339bb37c512490edb5257e752751.jpg"),
  /** every page: the wave above the footer bar (595.5 × 52.5 pt) */
  waveFoot: LH("2981c49d2429c3c67e758c7378a286fd87e9b87b.jpg"),
  /** the logo in its circle */
  logo: LH("939e3ae28f3956bb6108a9067b804769ca29b64b.jpg"),
  /** the faint logo behind the text */
  watermark: LH("d9124810ad0e9f30482917d6c63f0718e97c7192.jpg"),
  /** the QR code beside the company details */
  qr: LH("71190f6e669af21879503d9623bcfe3a6c97dba1.png"),
};

/** The templates' body font, Arial, is Liberation Sans in a PDF (metric-compatible, SIL Open Font License). */
export const HOUSE_FONT = {
  regular: fontPath("LiberationSans-Regular.ttf"),
  bold: fontPath("LiberationSans-Bold.ttf"),
  italic: fontPath("LiberationSans-Italic.ttf"),
  boldItalic: fontPath("LiberationSans-BoldItalic.ttf"),
};
