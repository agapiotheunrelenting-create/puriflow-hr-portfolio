// The copy of a document the employee signs online, through Puriflow Forms (the owner, 1 Nov 2026: "share the contract
// as a link … people can read it, sign"). The same document, with the employee's name on their signature block and their
// signature and date as boxes to fill in (renderPdf's `fillable`). A letter's "Full name: ___ Signature: ___ Date: ___"
// line becomes a signature block of its own, so there is one place to sign.
import type { DocBlock } from "../../../shared/docmodel.js";

const LINE = /_{4,}/;
const textOf = (b: Extract<DocBlock, { type: "table" }>) => [...b.columns, ...b.rows.flat()].join("\n");

export function forEmployeeSigning(blocks: DocBlock[], name: string): DocBlock[] {
  let signer = false;
  const out: DocBlock[] = [];
  for (const b of blocks) {
    if (b.type === "table" && /signature/i.test(textOf(b)) && LINE.test(textOf(b))) {
      // ACKNOWLEDGEMENT OF RECEIPT / ACCEPTANCE BY THE EMPLOYEE: its wording, then the employee's signature block
      const lines = textOf(b).split("\n").map((l) => l.trim()).filter((l) => l && !LINE.test(l));
      lines.forEach((text, i) => out.push({ type: "paragraph", text, bold: i === 0 && lines.length > 1 }));
      out.push({ type: "signatures", signers: [{ role: "Employee", name }] });
      signer = true;
      continue;
    }
    if (b.type === "signatures") {
      out.push({ ...b, signers: b.signers.map((s) => (/employee/i.test(s.role) ? ((signer = true), { ...s, name: s.name?.trim() ? s.name : name }) : s)) });
      continue;
    }
    out.push(b);
  }
  if (!signer) out.push({ type: "signatures", signers: [{ role: "Employee", name }] });
  return out;
}
