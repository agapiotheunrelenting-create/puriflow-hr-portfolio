// The positions the Day-to-Day Probation Agreement is filled in for, each with its duties (the owner, 23 Nov 2026:
// "when I'm selecting … a driver, a financial coordinator, a workshop, or inventory, the roles are already filled in").
// The owner's own wording first (content/duties/probation.json), else the role's Duties & Responsibilities template
// (content/duties/templates.json): one place for a role's duties.
import crypto from "node:crypto";
import fs from "node:fs";
import { one, q } from "../db.js";
import { repoPath } from "../paths.js";
import { ROLES } from "../content/seed.js";
import { dutiesText, dutyLine, type DutyGroup } from "../../../shared/probation.js";
import { DEFAULT_ASSESSMENT } from "../../../shared/team.js";

export type ProbationPosition = {
  key: string;
  position: string;
  /** approved: the owner's own wording; draft: for the owner to review */
  status: "approved" | "draft";
  source: string;
  assessment: string;
  duties: DutyGroup[];
  /** approved on screen (the owner, 23 Nov 2026: O9 "Approve per position on screen"): by whom, when */
  approvedBy?: string;
  approvedAt?: string;
};

type Own = { position?: string; status?: string; source?: string; assessment?: string; duties?: DutyGroup[] };
type DrTemplate = { status: string; source: string; sections: { title: string; items: string[] }[] };

let cache: ProbationPosition[] | null = null;

/** A Duties & Responsibilities template as the agreement lists duties: each duty a line, "Report to …" left out. */
function fromTemplate(t: DrTemplate): DutyGroup[] {
  const lines = t.sections.flatMap((s) => [s.title, ...s.items]).map((x) => x.trim()).filter((x) => x && !/^report to\b/i.test(x));
  return [{ heading: "", items: lines.map((x) => dutyLine(x.replace(/\.$/, ""))) }];
}

export function probationPositions(): ProbationPosition[] {
  if (cache) return cache;
  const own = JSON.parse(fs.readFileSync(repoPath("content/duties/probation.json"), "utf8")) as { order: string[]; positions: Record<string, Own> };
  const dr = (JSON.parse(fs.readFileSync(repoPath("content/duties/templates.json"), "utf8")) as { roles: Record<string, DrTemplate> }).roles;
  const titles = new Map(ROLES.map((r) => [r.slug, r.title]));
  const keys = [...own.order, ...Object.keys(own.positions), ...ROLES.map((r) => r.slug)].filter((k, i, a) => a.indexOf(k) === i);
  const out: ProbationPosition[] = [];
  for (const key of keys) {
    const o = own.positions[key] ?? {};
    const t = dr[key];
    const duties = o.duties?.length ? o.duties : t ? fromTemplate(t) : [];
    const position = o.position ?? titles.get(key);
    if (!position || !duties.length) continue;
    out.push({
      key,
      position,
      status: (o.duties?.length ? o.status : t?.status) === "approved" ? "approved" : "draft",
      source: (o.duties?.length ? o.source : t?.source) ?? "",
      assessment: o.assessment ?? DEFAULT_ASSESSMENT,
      duties,
    });
  }
  return (cache = out);
}

const words = (s: string) => new Set(s.toLowerCase().replace(/&/g, " and ").split(/[^a-z]+/).filter((w) => w.length > 2 && !["and", "the", "assistant"].includes(w)));

/**
 * The position a job title is: the same title, else the one sharing most of its words ("Driver" is the Driver; "Driver
 * and general worker" the Driver & General Worker). Null when nothing is shared.
 */
export function positionFor(jobTitle?: string | null): ProbationPosition | null {
  const title = (jobTitle ?? "").trim().toLowerCase();
  if (!title) return null;
  const all = probationPositions();
  const same = all.find((p) => p.position.toLowerCase() === title);
  if (same) return same;
  const mine = words(title);
  let best: ProbationPosition | null = null;
  let bestScore = 0;
  for (const p of all) {
    const theirs = words(p.position);
    const shared = [...mine].filter((w) => theirs.has(w)).length;
    // most shared, then the fewest words left over (Driver before Driver & General Worker for "Driver")
    const score = shared ? shared * 10 - [...theirs].filter((w) => !mine.has(w)).length : 0;
    if (score > bestScore) [best, bestScore] = [p, score];
  }
  return best;
}

/** The agreement's position, duties and assessment for a job title (empty when no position fits). */
export function probationValuesFor(jobTitle?: string | null): Record<string, string> {
  const p = positionFor(jobTitle);
  return p ? { Duties: dutiesText(p.duties), "Assessment criteria": p.assessment } : {};
}

// ---------------------------------------------------------------- approving the wording on screen (O9)

/** What an approval is of: the wording as it stands. Changed wording needs approving again. */
export const wordingPrint = (p: Pick<ProbationPosition, "position" | "assessment" | "duties">) =>
  crypto.createHash("sha256").update(JSON.stringify([p.position, p.assessment, p.duties])).digest("hex").slice(0, 16);

type Approvals = Record<string, { print: string; by: string; at: string }>;
const APPROVALS = "probation_wording";

/** The positions with the wording approved on screen shown as approved. */
export async function positionsWithApprovals(): Promise<ProbationPosition[]> {
  const a = (await one<{ value: Approvals }>("select value from settings where key = $1", [APPROVALS]))?.value ?? {};
  return probationPositions().map((p) => {
    const x = a[p.key];
    return p.status === "draft" && x && x.print === wordingPrint(p) ? { ...p, status: "approved" as const, approvedBy: x.by, approvedAt: x.at } : p;
  });
}

/** Approve a position's draft wording as it stands. */
export async function approveWording(key: string, by: string) {
  const p = probationPositions().find((x) => x.key === key);
  if (!p) return null;
  const entry = { [key]: { print: wordingPrint(p), by, at: new Date().toISOString() } };
  await q(
    "insert into settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = settings.value || excluded.value, updated_at = now()",
    [APPROVALS, JSON.stringify(entry)],
  );
  return p;
}
