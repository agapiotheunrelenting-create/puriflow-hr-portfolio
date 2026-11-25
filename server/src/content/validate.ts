// Checks a question is complete and that every automatic answer actually works.
// Used when seeding, when staff save a question, and by `npm run validate-content`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { typeAllowedIn, type FormulaPart, type NumericPart, type QuestionBody, type QType, type Section } from "../../../shared/assess.js";
import { buildSheet, evalExpr, evaluate } from "../../../shared/sheet.js";
import { COMPETENCIES } from "../../../shared/stages.js";
import { ASSESSMENT_BALANCE, QUESTION_FOCUS, QUESTION_STYLES } from "../../../shared/assess.js";

const SECTIONS = ["quick", "calc", "scenario"];
const TYPES = ["mcq", "multi", "numeric", "formula", "short", "long", "rank"];
const SCOPES = ["general", "role"];
const STAGES = ["screening", "assessment", "interview"];

export function validateQuestion(b: QuestionBody): string[] {
  const p: string[] = [];
  const k = b?.key ?? "(no key)";
  if (!b || typeof b !== "object") return ["Question is empty"];
  if (!b.key || !/^[a-z0-9][a-z0-9-]*$/i.test(b.key)) p.push(`${k}: key must be letters, digits and dashes`);
  // general questions are drawn for every role, so they need not list any
  if (!Array.isArray(b.roles)) p.push(`${k}: roles must be a list`);
  else if (!b.roles.length && b.scope !== "general") p.push(`${k}: choose at least one role, or make it a general question`);
  if (!SECTIONS.includes(b.section)) p.push(`${k}: unknown section`);
  if (!TYPES.includes(b.type)) p.push(`${k}: unknown type`);
  if (typeof b.topic !== "string" || !b.topic.trim()) p.push(`${k}: topic is required`);
  if (typeof b.prompt !== "string" || !b.prompt.trim()) return [...p, `${k}: question text is required`];
  if (b.options != null && (!Array.isArray(b.options) || b.options.some((o) => !o || typeof o !== "object")))
    return [...p, `${k}: options must be a list of { "text": ... } items`];
  if (![1, 2, 3].includes(Number(b.difficulty))) p.push(`${k}: difficulty must be 1, 2 or 3`);
  if (b.competency != null && !(COMPETENCIES as readonly string[]).includes(b.competency)) p.push(`${k}: unknown competency "${b.competency}"`);
  if (b.scope != null && !SCOPES.includes(b.scope)) p.push(`${k}: scope must be general or role`);
  if (b.stage != null && !STAGES.includes(b.stage)) p.push(`${k}: stage must be screening, assessment or interview`);
  if (b.style != null && !(QUESTION_STYLES as readonly string[]).includes(b.style)) p.push(`${k}: unknown question type "${b.style}"`);
  if (b.focus != null && !QUESTION_FOCUS.some((f) => f.id === b.focus)) p.push(`${k}: focus must be capability, role or industry`);
  if (b.audience != null && !["candidate", "employee"].includes(b.audience)) p.push(`${k}: audience must be candidate or employee`);
  if (b.sourceType != null && !["manual", "hr_content", "academy"].includes(b.sourceType)) p.push(`${k}: sourceType must be manual, hr_content or academy`);
  if (b.audience === "employee" && b.stage && b.stage !== "assessment") p.push(`${k}: employee knowledge questions use the assessment stage`);
  const misplaced = SECTIONS.includes(b.section) && TYPES.includes(b.type) ? typeAllowedIn(b.section as Section, b.type as QType) : null;
  if (misplaced) p.push(`${k}: ${misplaced}`);
  if (b.marks != null && !(typeof b.marks === "number" && b.marks >= 0.5 && b.marks <= 50)) p.push(`${k}: marks must be a number from 0.5 to 50 (or left out for the default)`);

  if (b.type === "rank") {
    const opts = b.options ?? [];
    if (opts.length < 3 || opts.length > 7) p.push(`${k}: ranking needs 3 to 7 items (in the correct order)`);
    if (opts.some((o) => typeof o?.text !== "string" || !o.text.trim())) p.push(`${k}: every item to rank needs text`);
    if (opts.some((o) => o.correct || o.knockout)) p.push(`${k}: ranking items are listed in the correct order; don't mark them correct or knock-out`);
  }

  if (b.type === "mcq" || b.type === "multi") {
    const opts = b.options ?? [];
    if (opts.length < 2) p.push(`${k}: needs at least 2 options`);
    if (opts.length > 8) p.push(`${k}: use at most 8 options`);
    if (opts.some((o) => typeof o?.text !== "string" || !o.text.trim())) p.push(`${k}: every option needs text`);
    const correct = opts.filter((o) => o.correct).length;
    if (b.type === "mcq" && correct !== 1) p.push(`${k}: multiple choice needs exactly one correct option (has ${correct})`);
    if (b.type === "multi" && correct < 1) p.push(`${k}: tick-all needs at least one correct option`);
    if (opts.some((o) => o.correct && o.knockout)) p.push(`${k}: an option can't be both correct and a knock-out`);
  }

  if (b.type === "numeric") {
    const parts = (b.parts ?? []) as NumericPart[];
    if (!parts.length) p.push(`${k}: needs at least one answer part`);
    const lows: Record<string, number | string> = {};
    const highs: Record<string, number | string> = {};
    for (const [name, spec] of Object.entries(b.params ?? {})) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) p.push(`${k}: parameter name "${name}" must be letters/digits only`);
      if ("choices" in spec) {
        if (!spec.choices?.length) p.push(`${k}: parameter ${name} has no choices`);
        lows[name] = spec.choices[0];
        highs[name] = spec.choices[spec.choices.length - 1];
      } else {
        if (!(spec.max >= spec.min)) p.push(`${k}: parameter ${name} max must be ≥ min`);
        lows[name] = spec.min;
        highs[name] = spec.max;
      }
    }
    const used = new Set(Array.from(b.prompt.matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g)).map((m) => m[1]));
    for (const u of used) if (!(u in (b.params ?? {}))) p.push(`${k}: {{${u}}} is used but not defined`);
    parts.forEach((part, i) => {
      if (!part.label?.trim()) p.push(`${k}: part ${i + 1} needs a label`);
      if (!part.expr?.trim()) {
        p.push(`${k}: part ${i + 1} needs an answer expression`);
        return;
      }
      for (const vars of [lows, highs]) {
        const r = evalExpr(part.expr, vars);
        if (!r.ok) {
          p.push(`${k}: part ${i + 1} expression "${part.expr}" fails: ${r.error}`);
          break;
        }
        if (part.kind === "choice") {
          if (part.choices && !part.choices.map((c) => c.toLowerCase()).includes(String(r.value).toLowerCase())) {
            p.push(`${k}: part ${i + 1} gives "${r.value}", which is not one of the choices`);
            break;
          }
        } else if (typeof r.value !== "number" || !isFinite(r.value)) {
          p.push(`${k}: part ${i + 1} expression "${part.expr}" does not give a number`);
          break;
        }
      }
    });
  }

  if (b.type === "formula") {
    if (!b.sheet?.columns?.length) p.push(`${k}: spreadsheet needs columns`);
    else {
      const data = buildSheet(b.sheet, 12345);
      const parts = (b.parts ?? []) as FormulaPart[];
      if (!parts.length) p.push(`${k}: needs at least one formula part`);
      parts.forEach((part, i) => {
        if (!part.reference?.trim()) return p.push(`${k}: part ${i + 1} needs a reference formula`);
        const r = evaluate(part.reference, data);
        if (!r.ok) p.push(`${k}: part ${i + 1} reference ${part.reference} fails: ${r.error}`);
        const lastRow = data.rows.length + 1;
        for (const m of part.reference.matchAll(/[A-Z]{1,2}\d+:[A-Z]{1,2}(\d+)/g)) {
          if (Number(m[1]) !== lastRow) p.push(`${k}: part ${i + 1} range ends at row ${m[1]} but data ends at row ${lastRow}`);
        }
      });
    }
  }

  if (b.type === "short" || b.type === "long") {
    if (!b.modelAnswer?.trim() && !(b.lookFors ?? []).length) p.push(`${k}: written questions need a model answer or look-for points`);
  }
  return p;
}

// CLI: npm run validate-content
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const base = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../content");
  const files = ["questions", "knowledge"].flatMap((d) =>
    fs.existsSync(path.join(base, d)) ? fs.readdirSync(path.join(base, d)).filter((x) => x.endsWith(".json")).map((x) => path.join(base, d, x)) : [],
  );
  let bad = 0;
  const allKeys = new Set<string>();
  const candidatePool: QuestionBody[] = [];
  for (const fp of files) {
    const f = path.relative(base, fp);
    const file = JSON.parse(fs.readFileSync(fp, "utf8")) as { role: string; questions: QuestionBody[] };
    const keys = new Set<string>();
    const counts: Record<string, number> = {};
    for (const q of file.questions) {
      if (keys.has(q.key) || allKeys.has(q.key)) {
        bad++;
        console.log(`${f}: duplicate key ${q.key}`);
      }
      keys.add(q.key);
      allKeys.add(q.key);
      counts[`${q.section}/${q.type}`] = (counts[`${q.section}/${q.type}`] ?? 0) + 1;
      for (const msg of validateQuestion(q)) {
        bad++;
        console.log(`${f}: ${msg}`);
      }
    }
    console.log(`${f}: ${file.questions.length} questions`, counts);
    candidatePool.push(...file.questions.filter((q) => (q.audience ?? "candidate") === "candidate" && (q.stage ?? "assessment") === "assessment"));
  }
  // Information only: how each role's assessment pool (general + its own questions) compares with the target mix.
  const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
  const target = QUESTION_FOCUS.map((x) => `${x.id} ${Math.round(ASSESSMENT_BALANCE[x.id] * 100)}%`).join(" / ");
  const roles = [...new Set(candidatePool.flatMap((q) => (q.scope === "general" ? [] : q.roles)))].sort();
  if (roles.length) console.log(`\nAssessment pools by focus (target ${target}):`);
  for (const role of roles) {
    const pool = candidatePool.filter((q) => q.scope === "general" || q.roles.includes(role));
    const by = (id: string) => pool.filter((q) => q.focus === id).length;
    const untagged = pool.filter((q) => !q.focus).length;
    console.log(
      `  ${role}: ${pool.length} questions — ${QUESTION_FOCUS.map((x) => `${x.id} ${by(x.id)} (${pct(by(x.id), pool.length)}%)`).join(", ")}${untagged ? `, untagged ${untagged}` : ""}`,
    );
  }
  console.log(bad ? `${bad} problem(s)` : "All questions valid");
  process.exit(bad ? 1 : 0);
}
