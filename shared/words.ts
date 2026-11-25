// Numbers with their word: "1 answer", "3 answers". Screens never say "answer(s)".
export const countOf = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * An amount as people type it in South Africa: "9500", "9 500", "R9,500", "9500,00", "1 234,56" or "1,234.56".
 * A comma before the last one or two digits is the decimal comma; other commas and spaces group thousands.
 * Blank or unreadable: null. (Stripping the comma read "9500,00" as 950 000.)
 */
export function parseAmount(text: string | number | null | undefined): number | null {
  if (typeof text === "number") return Number.isFinite(text) ? text : null;
  let s = String(text ?? "").replace(/[\s R]/gi, "");
  if (!s) return null;
  if (s.includes(",") && !s.includes(".")) s = s.replace(/,(?=\d{1,2}$)/, ".");
  s = s.replace(/,/g, "");
  if (!/^-?\d*\.?\d*$/.test(s) || !/\d/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
