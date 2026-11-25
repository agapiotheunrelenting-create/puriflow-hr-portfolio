import { colLetter, evaluate, type SheetData } from "@shared/sheet";

/** Read-only spreadsheet grid. Clicking a column letter or header picks the
 *  whole data range (e.g. C2:C61); clicking a cell picks that cell (e.g. C5). */
export function Sheet({ data, onPick, maxHeight }: { data: SheetData; onPick?: (ref: string) => void; maxHeight?: number }) {
  const last = data.rows.length + 1;
  const pickCol = (ci: number) => onPick?.(`${colLetter(ci)}2:${colLetter(ci)}${last}`);
  return (
    <div className="sheet" style={maxHeight ? { maxHeight } : undefined}>
      <table>
        <thead>
          <tr>
            <th aria-label="Row" />
            {data.headers.map((_, ci) => (
              <th key={ci} onClick={() => pickCol(ci)} title={onPick ? `Insert ${colLetter(ci)}2:${colLetter(ci)}${last}` : undefined}>
                {colLetter(ci)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="hdr">
            <th>1</th>
            {data.headers.map((h, ci) => (
              <td key={ci} onClick={() => pickCol(ci)}>
                {h}
              </td>
            ))}
          </tr>
          {data.rows.map((r, ri) => (
            <tr key={ri}>
              <th>{ri + 2}</th>
              {r.map((v, ci) => (
                <td key={ci} onClick={() => onPick?.(`${colLetter(ci)}${ri + 2}`)} style={typeof v === "number" ? { textAlign: "right" } : undefined}>
                  {v ?? ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function formatResult(v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "number") return Number.isInteger(v) ? v.toLocaleString("en-US") : (Math.round(v * 10000) / 10000).toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (Array.isArray(v)) return "(range)";
  return String(v);
}

/** Live preview of what a formula gives on this sheet, like Excel would show. */
export function livePreview(formula: string, data: SheetData): { text: string; error?: boolean } {
  const f = formula.trim();
  if (!f) return { text: "" };
  if (!f.startsWith("=")) return { text: "Start with =", error: true };
  const r = evaluate(f, data);
  if (!r.ok) return { text: r.error === "Formula error" ? "Check the formula" : r.error, error: true };
  return { text: formatResult(r.value) };
}
