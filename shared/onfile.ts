// What the AI read from an employee's ID, bank letter or tax document, field by field, for HR to add to the file (the
// owner, 10 Nov 2026, asked: "AI reads it, I confirm"). Pure, so the screens (web/src/components/AddToFile.tsx) and the
// tests agree. A reading that looks wrong carries the reason (warn) and isn't ticked to be added.
import { checkSaId } from "./said.js";

/**
 * Forms filled in by the person with their particulars, read for the file the same way: the accountants' payroll form, and
 * a candidate's details form (the owner, 16 Nov 2026: ID, emergency contact, address, bank and tax through one link).
 */
export const PARTICULARS = ["payroll", "particulars"];
export const isParticulars = (category: string) => PARTICULARS.includes(category);

/**
 * Does this document count as the copy of `category` the file needs? Its own kind does; a details form counts as the
 * ID once the AI found an ID number in it and HR ticked it verified against the attached copy (the owner, 16 Nov 2026:
 * "After AI + your OK").
 */
export const countsAs = (d: { category: string; id_inside?: boolean | null; verified_at?: string | null }, category: string) =>
  d.category === category || (category === "id" && isParticulars(d.category) && !!d.id_inside && !!d.verified_at);

export type BankFound = { bankName: string | null; accountHolder: string | null; accountNumber: string | null; accountType: string | null; branchCode: string | null };
export type FoundForFile = {
  idNumber?: string | null;
  dateOfBirth?: string | null;
  bank?: BankFound | null;
  taxNumber?: string | null;
  // the payroll form (11 Nov 2026) also gives these
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  nextOfKin?: { name: string | null; cell: string | null; relationship?: string | null } | null;
};
export type FileKey = "idNumber" | "dateOfBirth" | "bank" | "taxNumber" | "address" | "phone" | "email" | "emergencyContact";
export type FileRow = { key: FileKey; label: string; found: string; onFile: string; warn?: string };

/** The employee file's bank details as one line, as the Details page asks for them: bank, account number, branch code. */
export const bankLine = (b: BankFound) => [b.bankName, b.accountNumber, b.branchCode].filter(Boolean).join(", ");
export const norm = (s: string) => s.toLowerCase().replace(/[\s\-.,]/g, "");

/** What this reading can add to the file, field by field. */
export function rowsFor(
  category: string,
  x: FoundForFile,
  e: {
    id_number: string | null;
    date_of_birth: string | null;
    bank: string | null;
    tax_number: string | null;
    last_name: string | null;
    address?: string | null;
    phone?: string | null;
    email?: string | null;
    emergency_contact?: string | null;
  },
): FileRow[] {
  const rows: FileRow[] = [];
  const payroll = isParticulars(category);
  if ((category === "id" || payroll) && x.idNumber) {
    const sa = checkSaId(x.idNumber);
    rows.push({ key: "idNumber", label: "ID number", found: x.idNumber, onFile: e.id_number ?? "", warn: sa.kind === "sa" && !sa.ok ? `${sa.problem} Check it against the document.` : undefined });
    if (x.dateOfBirth && /^\d{4}-\d{2}-\d{2}$/.test(x.dateOfBirth)) {
      const fromId = sa.kind === "sa" && sa.ok ? sa.dob : null;
      rows.push({
        key: "dateOfBirth",
        label: "Date of birth",
        found: x.dateOfBirth,
        onFile: e.date_of_birth?.slice(0, 10) ?? "",
        warn: fromId && fromId !== x.dateOfBirth ? `The ID number gives ${fromId}.` : undefined,
      });
    }
  }
  if ((category === "bank" || payroll) && x.bank && x.bank.accountNumber) {
    const holder = x.bank.accountHolder;
    rows.push({
      key: "bank",
      label: "Bank details",
      found: bankLine(x.bank),
      onFile: e.bank ?? "",
      // paying into someone else's account is the mistake that costs most
      warn: holder && e.last_name && !norm(holder).includes(norm(e.last_name)) ? `The account is in the name of ${holder}.` : undefined,
    });
  }
  if ((category === "tax" || payroll) && x.taxNumber) {
    const digits = x.taxNumber.replace(/\D/g, "");
    rows.push({ key: "taxNumber", label: "SARS tax number", found: x.taxNumber, onFile: e.tax_number ?? "", warn: digits.length !== 10 ? "A SARS tax number has 10 digits." : undefined });
  }
  if (payroll) {
    if (x.address) rows.push({ key: "address", label: "Residential address", found: x.address, onFile: e.address ?? "" });
    if (x.phone) rows.push({ key: "phone", label: "Cell number", found: x.phone, onFile: e.phone ?? "" });
    if (x.email) rows.push({ key: "email", label: "Email", found: x.email, onFile: e.email ?? "", warn: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x.email) ? undefined : "That doesn't look like an email address." });
    const kin = [x.nextOfKin?.name, x.nextOfKin?.relationship ? `(${x.nextOfKin.relationship})` : "", x.nextOfKin?.cell].filter(Boolean).join(" ");
    if (kin) rows.push({ key: "emergencyContact", label: "Emergency contact", found: kin, onFile: e.emergency_contact ?? "" });
  }
  return rows;
}

