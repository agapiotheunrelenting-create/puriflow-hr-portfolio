// What Elara is told about the moment a question is asked (the owner, 14 Oct 2026): the screen the person is on, so
// "how is she doing?" on Thandi's page means Thandi, and whether they're listening, so she opens with a short spoken
// answer. The screen is worked out here from the page's address, and a record is named only if this person may open
// it. The note goes in front of this question only; it is never saved or shown.
import { can, type Cap, type SessionUser } from "../auth.js";
import { one } from "../db.js";
import { stageLabel } from "../../../shared/stages.js";

const SECTIONS: [RegExp, string][] = [
  [/^\/$/, "the dashboard"],
  [/^\/candidates\/?$/, "the Candidates list"],
  [/^\/pipeline\/?$/, "the recruitment pipeline"],
  [/^\/vacancies\/?$/, "the Vacancies list"],
  [/^\/tests\/?$/, "the Assessments list"],
  [/^\/questions\/?$/, "the question bank"],
  [/^\/assessments\/templates/, "the assessment templates"],
  [/^\/interviews\/?$/, "the Interviews list"],
  [/^\/team\/?$/, "the Employees list"],
  [/^\/contracts/, "Contracts"],
  [/^\/letters/, "Letters"],
  [/^\/hr-documents/, "Warnings & forms"],
  [/^\/knowledge/, "Knowledge checks"],
  [/^\/academy/, "the Academy page"],
  [/^\/leave/, "Leave"],
  [/^\/pay/, "Pay"],
  [/^\/settings/, "Settings"],
  [/^\/ai/, "AI features"],
];

const RECRUIT: Cap[] = ["recruit", "assess", "interview"];
const may = (u: SessionUser, caps: Cap[]) => caps.some((c) => can(u, c));
const name = (r: { first_name: string; last_name: string }) => `${r.first_name} ${r.last_name}`.trim();

/** The screen in words, naming the record on it when this person may open it. */
export async function screenFor(u: SessionUser, page: string | undefined): Promise<string | null> {
  const path = String(page ?? "").split(/[?#]/)[0].slice(0, 200);
  if (!path.startsWith("/")) return null;
  const m = /^\/(candidates|team|vacancies|interviews|tests)\/(\d{1,9})\/?$/.exec(path);
  if (m) {
    const id = Number(m[2]);
    if (m[1] === "candidates" && may(u, RECRUIT)) {
      const c = await one<{ first_name: string; last_name: string; stage: string; position: string | null }>(
        `select c.first_name, c.last_name, c.stage, coalesce(v.title, r.title) as position
           from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id where c.id = $1`,
        [id],
      );
      if (c) return `the page of candidate ${name(c)} (candidate ${id}${c.position ? `, ${c.position}` : ""}, ${stageLabel(c.stage)})`;
    }
    if (m[1] === "team" && may(u, ["team"])) {
      const e = await one<{ first_name: string; last_name: string; job_title: string | null }>("select first_name, last_name, job_title from employees where id = $1", [id]);
      if (e) return `the file of employee ${name(e)} (employee ${id}${e.job_title ? `, ${e.job_title}` : ""})`;
    }
    if (m[1] === "vacancies" && may(u, ["recruit"])) {
      const v = await one<{ title: string; status: string }>("select title, status from vacancies where id = $1", [id]);
      if (v) return `the ${v.title} vacancy (vacancy ${id}, ${v.status})`;
    }
    if (m[1] === "interviews" && may(u, ["interview"])) {
      const i = await one<{ first_name: string; last_name: string; candidate_id: number }>(
        "select c.first_name, c.last_name, c.id as candidate_id from interviews i join candidates c on c.id = i.candidate_id where i.id = $1",
        [id],
      );
      if (i) return `the interview with ${name(i)} (interview ${id}, candidate ${i.candidate_id})`;
    }
    if (m[1] === "tests" && may(u, ["assess"])) {
      const a = await one<{ first_name: string; last_name: string; candidate_id: number; role: string }>(
        "select c.first_name, c.last_name, c.id as candidate_id, r.title as role from attempts a join candidates c on c.id = a.candidate_id join job_roles r on r.id = a.role_id where a.id = $1",
        [id],
      );
      if (a) return `${name(a)}'s ${a.role} assessment (candidate ${a.candidate_id})`;
    }
  }
  return SECTIONS.find(([re]) => re.test(path))?.[1] ?? null;
}

/** The note in front of the question, or null when there's nothing to say. */
export async function appNote(u: SessionUser, page: string | undefined, listening: boolean): Promise<string | null> {
  const screen = await screenFor(u, page).catch(() => null);
  const parts = [screen ? `they're on ${screen}` : null, listening ? "they're listening to your answer" : null].filter(Boolean);
  return parts.length ? `[From the app, not typed by them: ${parts.join("; ")}.]` : null;
}
