// The line under an ID number box (the owner, 5 Nov 2026): a 13-digit SA ID shows the date of birth it holds, so a
// wrong number is seen at once; a typo shows what's wrong; a date of birth entered that differs from the ID is flagged.
// Passport numbers show nothing.
import { checkSaId } from "@shared/said";
import { fmtDate } from "../api";

export function IdHint({ value, dob, testId = "id-hint" }: { value: string; dob?: string | null; testId?: string }) {
  const r = checkSaId(value);
  if (r.kind !== "sa") return null;
  if (!r.ok)
    return (
      <span className="id-hint bad" role="alert" data-testid={testId}>
        {r.problem}
      </span>
    );
  const given = (dob ?? "").slice(0, 10);
  if (given && given !== r.dob)
    return (
      <span className="id-hint warn" data-testid={testId}>
        The ID says born {fmtDate(r.dob)}; the date of birth says {fmtDate(given)}.
      </span>
    );
  return (
    <span className="id-hint" data-testid={testId}>
      Born {fmtDate(r.dob)} · {r.gender} · {r.status}
    </span>
  );
}
