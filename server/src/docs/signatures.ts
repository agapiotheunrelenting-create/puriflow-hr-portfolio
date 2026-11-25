// Typed-name signatures: the name drawn in one of the six bundled signature fonts as a transparent PNG
// (dark ink), for Word and PDF documents. Uploaded signature pictures are cleaned in png.ts.
import { Resvg } from "@resvg/resvg-js";
import { signatureStyle } from "../../../shared/docmodel.js";
import { signatureFontFile } from "./assets.js";

/** Dark blue-black ink, like a good pen. */
export const INK = "#1b2a4a";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

/** Collapse spaces and drop control characters; a signature is one line. */
export const cleanSignatureName = (name: string) =>
  name
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

const cache = new Map<string, Buffer>();

/**
 * A typed name in a signature style → transparent PNG. Rendered large (font size 120 px) so it stays
 * sharp when printed; documents scale it down to the signature box.
 */
export function renderSignaturePng(name: string, styleKey: string, opts: { color?: string } = {}): Buffer {
  const text = cleanSignatureName(name);
  if (!text) throw new Error("A signature needs a name");
  const style = signatureStyle(styleKey);
  const color = opts.color ?? INK;
  const key = `${style.key}|${color}|${text}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const size = 120;
  const font = { fontFiles: [signatureFontFile(style.key)], loadSystemFonts: false, defaultFontFamily: style.family };
  const textEl = (x: number, y: number) =>
    `<text x="${x}" y="${y}" font-family="${esc(style.family)}" font-size="${size}"${style.italic ? ' font-style="italic"' : ""}${
      style.key === "sans" ? ' font-weight="300"' : ""
    } fill="${esc(color)}">${esc(text)}</text>`;
  // first pass on a generous canvas to measure the ink, second pass cropped to it with a margin
  const w0 = Math.ceil(size * (text.length * 0.9 + 4));
  const h0 = size * 3;
  const probe = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${w0}" height="${h0}">${textEl(size, size * 1.8)}</svg>`, { font });
  const box = probe.getBBox();
  if (!box || box.width < 1 || box.height < 1) throw new Error("The signature font has no letters for this name");
  const pad = Math.round(size * 0.12);
  const vx = Math.floor(box.x - pad);
  const vy = Math.floor(box.y - pad);
  const vw = Math.ceil(box.width + pad * 2);
  const vh = Math.ceil(box.height + pad * 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="${vx} ${vy} ${vw} ${vh}">${textEl(size, size * 1.8)}</svg>`;
  const png = new Resvg(svg, { font }).render().asPng();
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  cache.set(key, png);
  return png;
}
