// The learner's path (Foundations, then 4 milestones × Compass → Ad-Min Log → Crisis Room → Proving Ground) and
// the summaries HR shows managers. Only published lesson versions count.
import { MILESTONE_THEMES, SECTIONS, trackById, type LearnerProgress, type LearnerState } from "../../../shared/academy.js";
import { moduleById } from "../../../shared/academy-curriculum.js";
import { q } from "./db.js";

/** "waiting": a Proving Ground task the learner has asked a manager to sign off. */
export type LessonCard = { id: string; title: string; minutes: number; state: "new" | "started" | "waiting" | "completed"; score: number | null; module: string; n: number };
export type ModuleView = { id: string; code: string; title: string; blurb: string; lessons: LessonCard[] };
export type SectionState = "coming" | "locked" | "open" | "done";
export type SectionView = { key: string; label: string; blurb: string; state: SectionState; lessons: LessonCard[]; modules: ModuleView[] };
export type MilestoneView = { n: number; theme: string; focus: string; sections: SectionView[] };
export type TrackMap = { track: { id: string; title: string; short: string }; foundations: SectionView; milestones: MilestoneView[]; done: number; total: number };

type Row = {
  lesson_id: string;
  title: string;
  minutes: number;
  milestone: number;
  section: string;
  module: string | null;
  state: string | null;
  score: number | null;
  waiting: boolean;
  completed_at: string | null;
  /** When the lesson was first published (any version). */
  first_published: string | null;
};

async function lessonRows(learnerId: number, track: string) {
  return (
    await q<Row>(
      `select v.lesson_id, v.title, v.minutes, v.milestone, v.section, v.module, p.state, p.score, p.completed_at,
              (select min(x.published_at) from lesson_versions x where x.lesson_id = v.lesson_id) as first_published,
              exists (select 1 from proving_signoffs s where s.learner_id = $1 and s.lesson_id = v.lesson_id and s.state = 'requested') as waiting
         from lesson_versions v
         left join lesson_progress p on p.learner_id = $1 and p.lesson_id = v.lesson_id
        where v.state = 'published' and (v.tracks @> array['all'] or v.tracks @> array[$2::text])
        order by v.milestone, v.sort, v.lesson_id`,
      [learnerId, track],
    )
  ).rows;
}

/** Lessons grouped into their modules (courses), numbered within each module. */
function modules(rows: Row[]): ModuleView[] {
  const out: ModuleView[] = [];
  for (const r of rows) {
    const id = r.module ?? "other";
    let m = out.find((x) => x.id === id);
    if (!m) {
      const def = moduleById(id);
      m = { id, code: def?.code ?? "", title: def?.title ?? "Lessons", blurb: def?.blurb ?? "", lessons: [] };
      out.push(m);
    }
    m.lessons.push({
      id: r.lesson_id,
      title: r.title,
      minutes: r.minutes,
      state: r.state === "completed" ? "completed" : r.waiting ? "waiting" : r.state === "started" ? "started" : "new",
      score: r.score,
      module: id,
      n: m.lessons.length + 1,
    });
  }
  return out;
}

/** A timestamp as milliseconds, whether the database gave a Date or a string. */
const ms = (v: string | Date) => new Date(v).getTime();

/**
 * Whether a section lets the learner on (spec 17 Oct 2026 §31: never take away progress). It does when every lesson
 * is completed, and also when the only lessons left were first published after the learner was already past this
 * section: after they finished the rest of it, or after they first completed a lesson further along the path
 * (`beyondAt`), as when a whole new section is added before where they'd reached. Such a lesson shows as new, but
 * doesn't lock again what the learner had already reached.
 */
export function passedForGating(rows: Pick<Row, "state" | "completed_at" | "first_published">[], beyondAt: string | null = null) {
  if (!rows.length) return true;
  const done = rows.filter((r) => r.state === "completed" && r.completed_at);
  if (done.length === rows.length) return true;
  const marks = [...(done.length ? [Math.max(...done.map((r) => ms(r.completed_at!)))] : []), ...(beyondAt ? [ms(beyondAt)] : [])];
  if (!marks.length) return false;
  const past = Math.min(...marks);
  return rows.every((r) => r.state === "completed" || (r.first_published !== null && ms(r.first_published) > past));
}

/** The learner's first completed lesson in each section's later sections (path order), or null: when they were past it. */
export function firstCompletedBeyond(groups: Pick<Row, "state" | "completed_at">[][]): (string | null)[] {
  const out: (string | null)[] = new Array(groups.length).fill(null);
  let first: string | null = null;
  for (let i = groups.length - 1; i >= 0; i--) {
    out[i] = first;
    for (const r of groups[i]!) {
      if (r.state === "completed" && r.completed_at && (first === null || ms(r.completed_at) < ms(first))) first = r.completed_at;
    }
  }
  return out;
}

/** A section with lessons is done when every lesson is completed; one with none yet is "coming". */
function section(key: string, label: string, blurb: string, rows: Row[], unlocked: boolean, beyondAt: string | null): SectionView & { passed: boolean } {
  const mods = modules(rows);
  const lessons = mods.flatMap((m) => m.lessons);
  const passed = passedForGating(rows, beyondAt);
  const state: SectionState = !lessons.length ? "coming" : lessons.every((l) => l.state === "completed") ? "done" : unlocked || passed ? "open" : "locked";
  return { key, label, blurb, state, lessons, modules: mods, passed };
}

export async function trackMap(learnerId: number, trackId: string): Promise<TrackMap> {
  const t = trackById(trackId) ?? { id: trackId, title: trackId, short: "", focus: ["", "", "", ""] as [string, string, string, string] };
  const rows = await lessonRows(learnerId, t.id);
  // The path in order, and when the learner was first past each part of it.
  const path = [rows.filter((r) => r.milestone === 0), ...[1, 2, 3, 4].flatMap((n) => SECTIONS.map((s) => rows.filter((r) => r.milestone === n && r.section === s.key)))];
  const beyond = firstCompletedBeyond(path);
  const { passed: foundationsPassed, ...foundations } = section("foundations", "Foundations", "The core curriculum: Puriflow, our water, our products and how we work", path[0]!, true, beyond[0] ?? null);
  // Sections open in order. A milestone opens once the previous milestone's Crisis Room is passed: learners don't wait
  // for a manager to observe their Proving Ground before moving on.
  let unlocked = foundationsPassed;
  const milestones: MilestoneView[] = [];
  for (let n = 1; n <= 4; n++) {
    const sections: SectionView[] = [];
    let milestoneGate = unlocked;
    for (const [i, s] of SECTIONS.entries()) {
      const at = 1 + (n - 1) * SECTIONS.length + i;
      const { passed, ...v } = section(s.key, s.label, s.blurb, path[at]!, milestoneGate, beyond[at] ?? null);
      sections.push(v);
      if (s.key !== "proving-ground") milestoneGate = milestoneGate && passed;
    }
    milestones.push({ n, theme: MILESTONE_THEMES[n - 1]!, focus: t.focus[n - 1] ?? "", sections });
    unlocked = milestoneGate;
  }
  const all = [foundations, ...milestones.flatMap((m) => m.sections)];
  return { track: { id: t.id, title: t.title, short: t.short }, foundations, milestones, done: all.filter((s) => s.state === "done").length, total: all.length };
}

type SummaryRow = {
  id: number;
  academy_number: string;
  status: string;
  username: string | null;
  track: string;
  claimed_at: string | null;
  expired: boolean;
  locked: boolean;
  onboarding: "done" | "skipped" | null;
  last_active_at: string | null;
  confidentiality_at: string | null;
};

/** What HR shows a manager about each learner (no answers, no PIN details). */
export async function progressSummaries(numbers?: string[]): Promise<LearnerProgress[]> {
  const rows = (
    await q<SummaryRow>(
      `select id, academy_number, status, username, track, claimed_at, onboarding, last_active_at,
              (select max(signed_at) from confidentiality_acks a where a.learner_id = learners.id) as confidentiality_at,
              (username is null and claim_expires_at is not null and claim_expires_at < now()) as expired,
              coalesce(locked_until > now(), false) as locked
         from learners ${numbers ? "where academy_number = any($1)" : ""} order by id`,
      numbers ? [numbers] : [],
    )
  ).rows;
  const out: LearnerProgress[] = [];
  for (const r of rows) {
    const state: LearnerState = r.status === "left" ? "left" : !r.username ? (r.expired ? "expired" : "invited") : r.locked ? "locked" : "active";
    let done = 0;
    let total = 17;
    let current: string | null = null;
    if (r.username) {
      const m = await trackMap(r.id, r.track);
      done = m.done;
      total = m.total;
      const next = [m.foundations, ...m.milestones.flatMap((x) => x.sections.map((s) => ({ ...s, label: `Milestone ${x.n} · ${s.label}` })))].find((s) => s.state === "open");
      current = next ? next.label : null;
    }
    out.push({
      academyNumber: r.academy_number,
      state,
      username: r.username,
      track: r.track,
      signedUpAt: r.claimed_at,
      onboarding: r.onboarding,
      lastActiveAt: r.last_active_at,
      sectionsDone: done,
      sectionsTotal: total,
      currentStep: current,
      confidentialitySignedAt: r.confidentiality_at,
    });
  }
  return out;
}
