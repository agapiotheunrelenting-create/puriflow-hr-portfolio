// The CV check HR scans first: the verdict for the vacancy and three short lists, what the person is strong in,
// what they lack for this role, and what to ask about. A CV read since 14 Oct 2026 carries the AI's own flags;
// one read before that has them worked out here from the requirements it checked and the gaps in its dates,
// so no CV has to be read (and paid for) again.

export type CvRating = "strong" | "possible" | "weak";
export type CvFlagKind = "strong" | "lacks" | "ask";
export type CvFlag = { kind: CvFlagKind; topic: string; evidence?: string | null };

/** What a list row needs: the verdict and the three lists, a few words each. */
export type CvCheck = {
  rating: CvRating | null;
  strong: string[];
  lacks: string[];
  ask: string[];
  /** Read against a vacancy the candidate is no longer linked to: the verdict doesn't apply. */
  otherVacancy: boolean;
};

export const CV_FLAG: Record<CvFlagKind, { label: string }> = {
  strong: { label: "Strong in" },
  lacks: { label: "Lacks" },
  ask: { label: "Ask about" },
};

/** Per list: enough to scan, never a wall of chips. */
export const FLAGS_PER_KIND = 4;
const TOPIC_MAX = 60;

type CvLike = {
  flags?: CvFlag[] | null;
  suitability?: { rating?: CvRating | null; requirements?: { requirement: string; met: string }[] | null } | null;
  gaps?: { from: string; to: string | null; months: number }[] | null;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const month = (ym: string | null) => {
  if (!ym) return "now";
  const [y, m] = ym.split("-");
  return m ? `${MONTHS[Number(m) - 1] ?? m} ${y}` : y;
};

export function cleanTopic(s: string) {
  const t = s.replace(/\s+/g, " ").trim().replace(/[.;:,]+$/, "");
  return t.length > TOPIC_MAX ? `${t.slice(0, TOPIC_MAX - 1).trimEnd()}…` : t;
}

/** The flags for a CV analysis: the AI's own, or worked out from the requirements and gaps of an earlier read. */
export function cvFlags(cv: CvLike): CvFlag[] {
  if (cv.flags?.length) return cv.flags;
  const out: CvFlag[] = [];
  for (const r of cv.suitability?.requirements ?? []) {
    const kind: CvFlagKind | null = r.met === "yes" ? "strong" : r.met === "no" ? "lacks" : r.met === "partly" || r.met === "unclear" ? "ask" : null;
    if (kind) out.push({ kind, topic: r.requirement });
  }
  for (const g of cv.gaps ?? []) out.push({ kind: "ask", topic: `Gap ${month(g.from)} to ${month(g.to)}` });
  return out;
}

/** The verdict and lists for a row, or null when the CV hasn't been read. */
export function cvCheck(cv: CvLike | null | undefined, readFor: number | null | undefined, linkedTo: number | null | undefined): CvCheck | null {
  if (!cv) return null;
  const otherVacancy = readFor != null && linkedTo != null && readFor !== linkedTo;
  const lists: Record<CvFlagKind, string[]> = { strong: [], lacks: [], ask: [] };
  for (const f of cvFlags(cv)) {
    const list = lists[f.kind];
    const topic = cleanTopic(f.topic);
    if (!list || !topic || list.length >= FLAGS_PER_KIND || list.some((x) => x.toLowerCase() === topic.toLowerCase())) continue;
    list.push(topic);
  }
  return {
    rating: otherVacancy ? null : (cv.suitability?.rating ?? null),
    // what someone lacks or is strong in is about the role, so it only stands for the vacancy it was read for
    strong: otherVacancy ? [] : lists.strong,
    lacks: otherVacancy ? [] : lists.lacks,
    ask: lists.ask,
    otherVacancy,
  };
}
