// Live previews of the six signature styles: the same open-licence fonts the server draws signatures
// with, loaded from the app itself (/api/docs/fonts), so what you see is what is printed.
import type { CSSProperties } from "react";
import { SIGNATURE_STYLES, signatureCssFamily } from "@shared/docmodel";

let added = false;

/** Add the @font-face rules once per page load (the browser fetches a font when it is first used). */
export function ensureSignatureFonts() {
  if (added || typeof document === "undefined") return;
  added = true;
  const el = document.createElement("style");
  el.setAttribute("data-signature-fonts", "");
  el.textContent = SIGNATURE_STYLES.map(
    (s) => `@font-face{font-family:"${signatureCssFamily(s.key)}";src:url("/api/docs/fonts/${s.file}") format("truetype");font-display:swap;}`,
  ).join("\n");
  document.head.appendChild(el);
}

/** Inline style for a signature preview in a given style (the font files carry their own weight and slant). */
export const signatureFont = (key: string, size = 34): CSSProperties => ({
  fontFamily: `"${signatureCssFamily(key)}", cursive`,
  fontSize: size,
  fontWeight: 400,
  fontStyle: "normal",
  lineHeight: 1.25,
});
