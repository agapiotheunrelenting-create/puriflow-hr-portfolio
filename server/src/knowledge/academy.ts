// Employee knowledge checks from Puriflow Academy (spec 17 Oct 2026 §27–28). The questions of every published lesson
// are copied into the Question bank as employee questions, read-only here (they change when the owner approves a new
// version of the lesson). A paper draws first on the lessons the employee has completed, then on HR's own approved
// employee questions, then on the rest of their track. Without the Academy, papers use HR's questions as before.
import crypto from "node:crypto";
import { trackById, trackForJobTitle, trackForRole } from "../../../shared/academy.js";
import type { QuestionBody } from "../../../shared/assess.js";
import type { AcademyKnowledge } from "../../../shared/knowledge.js";
import { academyCall, academyConfigured } from "../academy/routes.js";
import { one, q, tx } from "../db.js";

export type AcademyBankRow = {
  key: string;
  type: "mcq" | "multi";
  topic: string;
  competency: string;
  tracks: string[];
  scope: "general" | "role";
  sourceRef: string;
  hash: string;
  body: QuestionBody & { critical: boolean; lessonId: string };
};

/** Each Academy question as a bank row. The key follows the lesson and the wording, so a reworded question is a new
 *  question and the old one is retired; the same question in a new version of the lesson keeps its key. */
export function academyBankRows(k: AcademyKnowledge): AcademyBankRow[] {
  return k.lessons.flatMap((l) =>
    l.questions.map((x) => {
      const words = [x.prompt, ...x.options.map((o) => `${o.correct ? "+" : "-"}${o.text}`)].join("\n");
      const id = crypto.createHash("sha1").update(words).digest("hex").slice(0, 12);
      const type: "mcq" | "multi" = x.options.filter((o) => o.correct).length > 1 ? "multi" : "mcq";
      const scope: "general" | "role" = l.tracks.includes("all") ? "general" : "role";
      const competency = l.moduleCode ? `${l.moduleCode} ${l.moduleTitle ?? ""}`.trim() : l.title;
      const sourceRef = `Academy · ${l.label}`;
      const body: AcademyBankRow["body"] = {
        key: `academy:${l.lessonId}:${id}`,
        roles: [],
        section: "quick",
        type,
        topic: l.title,
        difficulty: 2,
        competency,
        scope,
        audience: "employee",
        sourceType: "academy",
        sourceRef,
        prompt: x.prompt,
        options: x.options.map((o) => ({ text: o.text, correct: o.correct })),
        lookFors: [],
        marks: 1,
        critical: x.critical,
        lessonId: l.lessonId,
      };
      const hash = crypto.createHash("sha256").update(JSON.stringify([body, l.tracks])).digest("hex");
      return { key: body.key, type, topic: l.title, competency, tracks: l.tracks, scope, sourceRef, hash, body };
    }),
  );
}

/** Copy the Academy's published questions into the bank, and retire those no published lesson asks any more. */
export async function storeAcademyQuestions(rows: AcademyBankRow[]) {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const data = [...byKey.values()].map((r) => ({ key: r.key, type: r.type, topic: r.topic, body: r.body, hash: r.hash, competency: r.competency, scope: r.scope, source_ref: r.sourceRef, tracks: r.tracks }));
  await tx(async (cl) => {
    await cl.query(
      `insert into questions (key, roles, section, type, topic, difficulty, body, status, origin, content_hash, competency, scope, stage, audience, source_type, source_ref, tracks)
       select x.key, '{}', 'quick', x.type, x.topic, 2, x.body, 'active', 'academy', x.hash, x.competency, x.scope, 'assessment', 'employee', 'academy', x.source_ref,
              array(select jsonb_array_elements_text(x.tracks))
         from jsonb_to_recordset($1::jsonb) as x(key text, type text, topic text, body jsonb, hash text, competency text, scope text, source_ref text, tracks jsonb)
       on conflict (key) do update set type = excluded.type, topic = excluded.topic, body = excluded.body, status = 'active', content_hash = excluded.content_hash,
              competency = excluded.competency, scope = excluded.scope, source_ref = excluded.source_ref, tracks = excluded.tracks, updated_at = now()
        where questions.source_type = 'academy' and (questions.content_hash is distinct from excluded.content_hash or questions.status <> 'active')`,
      [JSON.stringify(data)],
    );
    await cl.query("update questions set status = 'retired', updated_at = now() where source_type = 'academy' and status = 'active' and not (key = any($1))", [[...byKey.keys()]]);
  });
}

export type AcademySource = { track: string | null; trackTitle: string | null; completed: Set<string>; problem: string | null };

/** The employee's Academy track: the one they were given in the Academy, else from their role or job title. */
export async function trackOf(employeeId: number, role: string | null, jobTitle: string | null) {
  const a = await one<{ track: string; academy_number: string; state: string | null }>("select track, academy_number, state from academy_learners where employee_id = $1", [employeeId]);
  const track = a?.track ?? trackForRole(role) ?? trackForJobTitle(jobTitle);
  return { track, number: a?.academy_number ?? null };
}

/** Bring the bank up to date with the Academy and learn what this employee has completed. Never blocks a paper:
 *  when the Academy can't be reached, the questions already copied are used and the reason is returned. */
export async function academySource(employeeId: number, role: string | null, jobTitle: string | null): Promise<AcademySource> {
  const { track, number } = await trackOf(employeeId, role, jobTitle);
  const trackTitle = trackById(track)?.title ?? null;
  if (!academyConfigured()) return { track, trackTitle, completed: new Set(), problem: "The Academy isn't connected, so the paper uses HR's questions only." };
  try {
    const k = await academyCall<AcademyKnowledge>("GET", `/link/knowledge${number ? `?number=${encodeURIComponent(number)}` : ""}`);
    await storeAcademyQuestions(academyBankRows(k));
    return { track, trackTitle, completed: new Set(k.completed), problem: null };
  } catch (e) {
    console.warn(`Knowledge check: the Academy couldn't be reached: ${(e as Error).message}`);
    return { track, trackTitle, completed: new Set(), problem: "The Academy couldn't be reached just now, so the paper uses the questions HR already has." };
  }
}

type Pooled = { id: number; competency: string | null; body: QuestionBody & { critical?: boolean; lessonId?: string } };

/** The Academy questions for a track (lessons for everyone, plus the track's own). */
export async function academyPool<T extends Pooled>(track: string | null, columns: string): Promise<T[]> {
  return (
    await q<T>(
      `select ${columns} from questions
        where source_type = 'academy' and audience = 'employee' and status = 'active' and (tracks && $1::text[])
        order by key`,
      [track ? ["all", track] : ["all"]],
    )
  ).rows;
}

/** A paper's pool in the order it should be drawn: what they were taught, HR's own questions, then the rest of their
 *  track. Critical Academy questions (safety, legal, money) come first within each module. */
export function tiers<T extends Pooled>(academy: T[], bank: T[], completed: Set<string>): T[][] {
  const critical = (xs: T[]) => [...xs.filter((x) => x.body.critical), ...xs.filter((x) => !x.body.critical)];
  const taught = academy.filter((x) => x.body.lessonId && completed.has(x.body.lessonId));
  const rest = academy.filter((x) => !(x.body.lessonId && completed.has(x.body.lessonId)));
  return [critical(taught), bank, critical(rest)];
}

/** Each linked employee's latest marked knowledge check, sent to the Academy as the Competence on their Home (owner,
 *  18 Oct 2026); a voided check falls back to the one before it, or to none. Never blocks HR: a failure is logged and
 *  the next send (a marking, a void, or opening HR's Academy page) catches up. */
export async function sendCompetence(employeeId?: number) {
  if (!academyConfigured()) return;
  try {
    await send(employeeId);
  } catch (e) {
    console.warn(`Knowledge check: couldn't send Competence to the Academy: ${(e as Error).message}`);
  }
}

async function send(employeeId?: number) {
  const { rows } = await q<{ academy_number: string; pct: number | null; at: Date | null }>(
    `select a.academy_number, m.pct, m.at
       from academy_learners a
       left join lateral (select round(k.score / nullif(k.max_score, 0) * 100)::int as pct, k.marked_at as at from knowledge_checks k
                           where k.employee_id = a.employee_id and k.status = 'marked' and k.max_score > 0 order by k.marked_at desc limit 1) m on true
      where a.employee_id is not null and ($1::int is null or a.employee_id = $1)`,
    [employeeId ?? null],
  );
  if (!rows.length) return;
  await academyCall("PUT", "/link/competence", { learners: rows.map((r) => ({ number: r.academy_number, pct: r.pct, at: r.at ? r.at.toISOString() : null })) });
}
