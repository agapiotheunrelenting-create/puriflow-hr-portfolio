// The accountants' Employee Particulars made from what is already on the file (the owner, 24 Nov 2026: copies filled in
// on Puriflow Forms were lost to a fault, "candidates … have already submitted their ID … the AI will have to fill in
// the other rows on the payroll particulars form"). From the employee file, the AI's readings of their ID copy, bank
// letter, tax document and earlier details forms, and what a valid SA ID number says (date of birth, gender,
// citizenship). Race, marital status and disability are never guessed: employment equity details are the person's own
// to give, so they stay blank unless HR enters what the person told them.
import { q } from "../db.js";
import { checkSaId } from "../../../shared/said.js";
import { DETAIL_QUESTIONS, fromSaId, type DetailAnswers } from "../../../shared/employeedetails.js";
import { visibleExtract } from "../documents.js";
import type { EmpRow } from "./letters.js";

type Bank = { bankName?: string | null; accountNumber?: string | null; accountType?: string | null; branchCode?: string | null };
type Reading = { idNumber?: string | null; dateOfBirth?: string | null; fullName?: string | null; taxNumber?: string | null; bank?: Bank | null; nextOfKin?: { name?: string | null; cell?: string | null; relationship?: string | null } | null };

/** Never filled from documents: the person's own to give. */
export const SELF_DECLARED = ["marital", "race", "disability"] as const;

const LABELS: Record<string, string> = { id: "ID copy", bank: "Bank letter", tax: "Tax document", payroll: "Earlier details form", particulars: "Earlier details form" };

/** "Lerato Mokoena (Parent) 082 111 2222" → name and cell. */
function kinOf(text: string | null | undefined) {
  const t = (text ?? "").trim();
  if (!t) return null;
  const cell = /(\+?\d[\d\s()-]{8,})\s*$/.exec(t)?.[1]?.trim() ?? "";
  const rest = (cell ? t.slice(0, t.length - cell.length) : t).trim();
  const rel = /\(([^)]+)\)\s*$/.exec(rest)?.[1] ?? "";
  return { name: rest.replace(/\s*\([^)]*\)\s*$/, "").trim(), cell, relationship: rel };
}

export async function particularsFromFile(e: EmpRow, plain: Record<string, unknown>) {
  const answers: DetailAnswers = {};
  const from: Record<string, string> = {};
  const put = (key: string, value: string | null | undefined, source: string) => {
    const v = (value ?? "").toString().trim();
    if (v && !answers[key]) {
      answers[key] = v;
      from[key] = source;
    }
  };
  const str = (k: string) => (plain[k] == null ? "" : String(plain[k]));

  // 1. the employee file
  put("surname", e.last_name, "Employee file");
  put("cell", str("phone"), "Employee file");
  put("email", str("email"), "Employee file");
  put("physical", str("address"), "Employee file");
  put("taxNumber", str("tax_number").replace(/\s/g, ""), "Employee file");
  const fileId = str("id_number").replace(/\s/g, "");
  if (fileId) put(checkSaId(fileId).kind === "sa" ? "idNumber" : "passport", fileId, "Employee file");
  put("dateOfBirth", str("date_of_birth").slice(0, 10), "Employee file");
  const kin = kinOf(str("emergency_contact"));
  if (kin) {
    put("kin1Name", kin.name, "Employee file");
    put("kin1Cell", kin.cell, "Employee file");
    put("kin1Relation", kin.relationship, "Employee file");
  }
  const fileBank = str("bank").split(",").map((x) => x.trim());
  if (fileBank.length >= 2) {
    put("bankName", fileBank[0], "Employee file");
    put("accountNumber", fileBank[1]?.replace(/\s/g, ""), "Employee file");
    put("branchCode", fileBank[2]?.replace(/\s/g, ""), "Employee file");
  }

  // 2. the AI's readings of their documents, newest first
  const docs = (
    await q<{ category: string; extracted: Record<string, unknown> | null }>(
      "select category, extracted from documents where owner_type = 'employee' and owner_id = $1 and extracted is not null and category = any($2) order by uploaded_at desc",
      [e.id, Object.keys(LABELS)],
    )
  ).rows;
  for (const d of docs) {
    const x = visibleExtract(d.extracted, d.category, true) as Reading | null;
    if (!x) continue;
    const src = `${LABELS[d.category] ?? "Document"} (read by AI)`;
    if (x.idNumber) put(checkSaId(x.idNumber.replace(/\s/g, "")).kind === "sa" ? "idNumber" : "passport", x.idNumber.replace(/\s/g, ""), src);
    put("dateOfBirth", x.dateOfBirth, src);
    put("taxNumber", x.taxNumber?.replace(/\s/g, ""), src);
    if (x.fullName && e.last_name) put("fullNames", x.fullName.replace(new RegExp(`\\s*\\b${e.last_name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b\\s*`, "i"), " ").trim(), src);
    if (x.bank) {
      put("bankName", x.bank.bankName, src);
      put("accountNumber", x.bank.accountNumber?.replace(/\s/g, ""), src);
      put("branchCode", x.bank.branchCode?.replace(/\s/g, ""), src);
      const type = /cheque|current|savings/i.exec(x.bank.accountType ?? "")?.[0];
      if (type) put("accountType", type[0]!.toUpperCase() + type.slice(1).toLowerCase(), src);
    }
    if (x.nextOfKin) {
      put("kin1Name", x.nextOfKin.name, src);
      put("kin1Cell", x.nextOfKin.cell, src);
      put("kin1Relation", x.nextOfKin.relationship, src);
    }
  }
  put("fullNames", e.first_name, "Employee file");

  // 3. what a valid SA ID number says
  const sa = fromSaId(answers.idNumber);
  if (sa) {
    put("dateOfBirth", sa.dateOfBirth, "From the ID number");
    put("gender", sa.gender, "From the ID number");
    if (sa.country) put("country", sa.country, "From the ID number");
  }

  const missing = DETAIL_QUESTIONS.filter((x) => x.required && !answers[x.key] && !(x.key === "idNumber" && answers.passport)).map((x) => ({ key: x.key, label: x.label, options: x.options ?? null, selfDeclared: (SELF_DECLARED as readonly string[]).includes(x.key) }));
  return { answers, from, missing };
}
