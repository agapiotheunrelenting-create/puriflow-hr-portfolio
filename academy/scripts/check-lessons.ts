// Checks every Academy lesson file: format, module, ids and the no-health-claims rule; and every case game stage
// (RO Matchmaker…): its format, the same rules, and that the lessons it opens after exist.
// npm run academy:lessons
import { loadLessons } from "../server/src/content.js";
import { loadCaseGames } from "../server/src/games.js";

const { lessons, problems } = loadLessons();
const ids = new Set(lessons.map((l) => l.doc.id));
const cases = loadCaseGames();
problems.push(...cases.problems);
for (const [g, stages] of cases.games)
  for (const st of stages) for (const id of st.lessons) if (!ids.has(id)) problems.push(`${g} stage ${st.n}: no lesson "${id}"`);
for (const p of problems) console.error(`✗ ${p}`);
const byModule = new Map<string, { n: number; minutes: number; quiz: number }>();
let words = 0;
for (const l of lessons) {
  const m = byModule.get(l.doc.module) ?? { n: 0, minutes: 0, quiz: 0 };
  m.n++;
  m.minutes += l.doc.minutes;
  m.quiz += l.doc.quiz.length;
  byModule.set(l.doc.module, m);
  words += JSON.stringify(l.doc.blocks).replace(/"[a-z]+":/g, " ").split(/\s+/).length;
}
console.log(`${lessons.length} lesson(s) OK, about ${Math.round(words / 100) * 100} words${problems.length ? `, ${problems.length} problem(s)` : ""}`);
for (const [m, s] of [...byModule].sort()) console.log(`  ${m}: ${s.n} lesson(s), ${s.minutes} min, ${s.quiz} marked questions`);
for (const [g, stages] of cases.games) console.log(`  game ${g}: ${stages.length} stage(s), ${stages.reduce((t, x) => t + x.steps.length, 0)} decisions`);
process.exit(problems.length ? 1 : 0);
