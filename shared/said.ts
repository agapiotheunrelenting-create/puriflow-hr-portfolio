// South African ID numbers (the owner, 5 Nov 2026): 13 digits, YYMMDD SSSS C A Z. The first six are the date of birth,
// the next four say female (0000–4999) or male (5000–9999), C is 0 for a citizen, 1 for a permanent resident and 2 for
// a refugee, and Z is the Luhn check digit, so most typos (one wrong digit, two digits swapped) are caught. A number
// with letters, or of another length, is taken as a passport number and isn't checked.

export type SaIdCheck =
  | { kind: "sa"; ok: true; dob: string; gender: "female" | "male"; status: "citizen" | "permanent resident" | "refugee" }
  | { kind: "sa"; ok: false; problem: string }
  | { kind: "passport" }
  | { kind: "empty" };

const luhnOk = (digits: string) => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
};

export function checkSaId(raw: string | null | undefined, today = new Date()): SaIdCheck {
  const v = String(raw ?? "").replace(/[\s-]/g, "");
  if (!v) return { kind: "empty" };
  if (!/^\d+$/.test(v)) return { kind: "passport" };
  // all digits: 12 or 14 is an SA ID with a digit missing or added; other lengths are passport numbers
  if (v.length === 12 || v.length === 14) return { kind: "sa", ok: false, problem: `An SA ID number has 13 digits; this one has ${v.length}.` };
  if (v.length !== 13) return { kind: "passport" };
  const yy = Number(v.slice(0, 2));
  const mm = Number(v.slice(2, 4));
  const dd = Number(v.slice(4, 6));
  // the century: the latest year that isn't in the future
  const nowYY = today.getUTCFullYear() % 100;
  const year = (yy <= nowYY ? 2000 : 1900) + yy;
  const date = new Date(Date.UTC(year, mm - 1, dd));
  if (mm < 1 || mm > 12 || date.getUTCMonth() !== mm - 1 || date.getUTCDate() !== dd)
    return { kind: "sa", ok: false, problem: "The first six digits aren't a real date of birth (YYMMDD)." };
  const c = Number(v[10]);
  if (c > 2) return { kind: "sa", ok: false, problem: "The 11th digit must be 0, 1 or 2." };
  if (!luhnOk(v)) return { kind: "sa", ok: false, problem: "The last digit doesn't match the rest: check it for a typo." };
  return {
    kind: "sa",
    ok: true,
    dob: date.toISOString().slice(0, 10),
    gender: Number(v.slice(6, 10)) < 5000 ? "female" : "male",
    status: c === 0 ? "citizen" : c === 1 ? "permanent resident" : "refugee",
  };
}

/** Why an ID number can't be saved, or null. Passport numbers and empty values are fine. */
export const saIdProblem = (raw: string | null | undefined) => {
  const r = checkSaId(raw);
  return r.kind === "sa" && !r.ok ? r.problem : null;
};
