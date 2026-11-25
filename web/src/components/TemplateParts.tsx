// Pieces of the assessment-template screens: the answer key for one question, the editor for
// draft (AI or new) questions, the "Add from the bank" picker, the candidate preview, the AI
// generation fields and a small confirm dialog.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Plus, Search, Trash2, Library, CheckCircle2, GripVertical } from "lucide-react";
import { COMPETENCIES } from "@shared/stages";
import { api } from "../api";
import { Badge, Empty, Field, Loading, Modal, useLoad } from "../ui";
import { Sheet } from "./Sheet";
import "../styles/review.css";

// ---------------------------------------------------------------- shared types and labels

export type QOption = { text: string; correct?: boolean; knockout?: boolean; why?: string };
export type QBody = {
  key: string;
  roles: string[];
  section: string;
  type: string;
  topic: string;
  difficulty: number;
  competency?: string;
  scope?: "general" | "role";
  stage?: string;
  prompt: string;
  source?: string;
  options?: QOption[];
  parts?: { label: string; unit?: string }[];
  modelAnswer?: string;
  lookFors?: string[];
  redFlags?: string[];
  knockoutRule?: string;
  marks?: number;
  [k: string]: unknown;
};
export type TplQuestion = {
  id: number;
  key: string;
  section: string;
  type: string;
  topic: string;
  difficulty: number;
  status: string;
  origin: string;
  body: QBody;
  roles: string[];
  competency: string | null;
  scope: string | null;
  marks: number;
  problems: string[];
  updated_at?: string;
};

export const TYPE_LABEL: Record<string, string> = {
  mcq: "Multiple choice",
  multi: "Tick all that apply",
  rank: "Put in order",
  numeric: "Calculation",
  formula: "Spreadsheet",
  short: "Short answer",
  long: "Scenario",
};
export const SECTION_LABEL: Record<string, string> = { quick: "Quick checks", calc: "Calculations & spreadsheet", scenario: "Written scenarios" };
export const SECTIONS = ["quick", "calc", "scenario"] as const;
export const LEVEL_LABEL: Record<number, string> = { 1: "Core", 2: "Experienced", 3: "Senior" };
export const AI_TYPES = ["mcq", "multi", "rank", "short", "long"] as const;
export type AiType = (typeof AI_TYPES)[number];
const WRITTEN = (t: string) => t === "short" || t === "long";

/** Server checks come back as "key: problem"; people only need the problem. */
export const tidyProblem = (p: string) => p.replace(/^[^:\s]+:\s*/, "");
export const tidyError = (m: string) => m.split("; ").map(tidyProblem).join("; ");

// ---------------------------------------------------------------- confirm dialog

type Ask = { title: string; body: ReactNode; confirm: string; danger?: boolean };

/** `await confirm({...})` resolves true when the person confirms. Render `dialog` once in the page. */
export function useConfirm() {
  const [ask, setAsk] = useState<(Ask & { resolve: (ok: boolean) => void }) | null>(null);
  const confirm = useCallback((a: Ask) => new Promise<boolean>((resolve) => setAsk({ ...a, resolve })), []);
  const close = useCallback(
    (ok: boolean) =>
      setAsk((cur) => {
        cur?.resolve(ok);
        return null;
      }),
    [],
  );
  const cancel = useCallback(() => close(false), [close]);
  const dialog = ask ? (
    <Modal
      title={ask.title}
      onClose={cancel}
      footer={
        <>
          <button className="btn" onClick={cancel}>
            Cancel
          </button>
          <button className={`btn ${ask.danger ? "btn-danger" : "btn-primary"}`} onClick={() => close(true)} autoFocus>
            {ask.confirm}
          </button>
        </>
      }
    >
      <div className="muted">{ask.body}</div>
    </Modal>
  ) : null;
  return { confirm, dialog };
}

// ---------------------------------------------------------------- answer key (staff view)

export function QuestionDetail({ q }: { q: TplQuestion }) {
  const b = q.body;
  return (
    <div className="tpl-detail">
      {(b.type === "mcq" || b.type === "multi") &&
        (b.options ?? []).map((o, i) => (
          <div key={i} className={`opt${o.correct ? " correct" : ""}${o.knockout ? " knock" : ""}`}>
            {o.correct ? <CheckCircle2 size={16} color="var(--good-fg)" aria-label="Correct" /> : <span style={{ width: 16, flexShrink: 0 }} />}
            <div>
              {o.text} {o.knockout && <Badge tone="bad">knock-out</Badge>}
              {o.why && <div className="dim">{o.why}</div>}
            </div>
          </div>
        ))}
      {b.type === "rank" && (
        <div>
          <div className="label" style={{ marginBottom: 4 }}>
            Correct order (each candidate sees the items shuffled)
          </div>
          <ol className="rv-list">
            {(b.options ?? []).map((o, i) => (
              <li key={i}>
                {o.text}
                {o.why && <div className="dim">{o.why}</div>}
              </li>
            ))}
          </ol>
        </div>
      )}
      {(b.type === "numeric" || b.type === "formula") && (
        <div className="dim">
          {b.type === "numeric" ? "Calculation" : "Spreadsheet formula"} · numbers change per candidate.
          {b.parts?.length ? ` Answer boxes: ${b.parts.map((p) => p.label).join("; ")}.` : ""}
        </div>
      )}
      {b.modelAnswer && (
        <div>
          <div className="label">Strong answer</div>
          <div className="pre">{b.modelAnswer}</div>
        </div>
      )}
      {!!b.lookFors?.length && (
        <div>
          <div className="label">Look for</div>
          <ul className="rv-list">
            {b.lookFors.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </div>
      )}
      {!!b.redFlags?.length && (
        <div>
          <div className="label">Red flags</div>
          <ul className="rv-list">
            {b.redFlags.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </div>
      )}
      {b.knockoutRule && (
        <div className="callout t-bad">
          <b>Knock-out</b>
          {b.knockoutRule}
        </div>
      )}
      {b.source && <div className="dim">Source: {b.source}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- draft question editor

const lines = (s: string) =>
  s
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * Edit a draft question (AI or new) or write a new one. Bank questions that are already active
 * are edited in the Question bank instead, because other templates and tests use them.
 */
export function QuestionEditModal({
  initial,
  create,
  onClose,
  onSaved,
}: {
  initial?: TplQuestion;
  create?: { templateId: number; roleSlug: string };
  onClose: () => void;
  onSaved: (id: number, created: boolean) => void;
}) {
  const b = initial?.body;
  const [type, setType] = useState<string>(b?.type ?? "mcq");
  const [prompt, setPrompt] = useState(b?.prompt ?? "");
  const [topic, setTopic] = useState(b?.topic ?? "");
  const [competency, setCompetency] = useState(b?.competency ?? initial?.competency ?? "");
  const [difficulty, setDifficulty] = useState(b?.difficulty ?? 2);
  const [scope, setScope] = useState<"general" | "role">(b?.scope === "general" ? "general" : "role");
  const [marks, setMarks] = useState<number | "">(b?.marks ?? "");
  const [options, setOptions] = useState<QOption[]>(
    b?.options?.length ? b.options.map((o) => ({ ...o })) : [{ text: "", correct: true }, { text: "" }, { text: "" }, { text: "" }],
  );
  const [modelAnswer, setModelAnswer] = useState(b?.modelAnswer ?? "");
  const [lookFors, setLookFors] = useState((b?.lookFors ?? []).join("\n"));
  const [redFlags, setRedFlags] = useState((b?.redFlags ?? []).join("\n"));
  const [knockoutRule, setKnockoutRule] = useState(b?.knockoutRule ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const written = WRITTEN(type);
  const editable = !initial || AI_TYPES.includes(initial.type as AiType);
  const setOpt = (i: number, patch: Partial<QOption>) => setOptions((os) => os.map((o, k) => (k === i ? { ...o, ...patch } : o)));
  const moveOpt = (i: number, d: -1 | 1) =>
    setOptions((os) => {
      const j = i + d;
      if (j < 0 || j >= os.length) return os;
      const next = [...os];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const pickType = (t: string) => {
    setType(t);
    // a ranking question has no "correct" option; multiple choice needs exactly one
    if (t === "rank") setOptions((os) => os.map((o) => ({ text: o.text, why: o.why })));
    if (t === "mcq") setOptions((os) => os.map((o, k) => ({ ...o, correct: k === Math.max(0, os.findIndex((x) => x.correct)) })));
  };

  const save = async () => {
    setError(null);
    const text = prompt.trim();
    if (text.length < 10) return setError("Write the question (at least a full sentence).");
    const opts = options.map((o) => ({ ...o, text: o.text.trim(), why: o.why?.trim() || undefined })).filter((o) => o.text);
    if (type === "mcq" && opts.filter((o) => o.correct).length !== 1) return setError("Multiple choice needs exactly one correct option.");
    if (type === "multi" && !opts.some((o) => o.correct)) return setError("Tick at least one correct option.");
    if ((type === "mcq" || type === "multi") && opts.length < 2) return setError("Give at least two options.");
    if (type === "rank" && opts.length < 3) return setError("Give at least three items to put in order.");
    if (written && !modelAnswer.trim() && !lines(lookFors).length) return setError("Give a strong answer or look-for points, so the answer can be marked.");
    const body: QBody = {
      ...(b ?? {}),
      key: b?.key ?? `tpl${create?.templateId ?? 0}-${Date.now().toString(36)}`,
      roles: b?.roles?.length ? b.roles : [create?.roleSlug ?? ""],
      // written answers always go in the scenario section; other types keep the section they had
      section: written ? "scenario" : b && !WRITTEN(b.type) ? b.section : "quick",
      type,
      topic: topic.trim() || competency || TYPE_LABEL[type],
      difficulty,
      competency: competency || undefined,
      scope,
      stage: "assessment",
      prompt: text,
      source: b?.source ?? "Written by HR",
      marks: marks === "" ? undefined : marks,
      options: written ? undefined : type === "rank" ? opts.map((o) => ({ text: o.text, ...(o.why ? { why: o.why } : {}) })) : opts.map((o) => ({ text: o.text, ...(o.correct ? { correct: true } : {}), ...(o.knockout && !o.correct ? { knockout: true } : {}), ...(o.why ? { why: o.why } : {}) })),
      modelAnswer: written ? modelAnswer.trim() || undefined : undefined,
      lookFors: written ? lines(lookFors) : undefined,
      redFlags: written ? lines(redFlags) : undefined,
      knockoutRule: written && knockoutRule.trim() ? knockoutRule.trim() : undefined,
    };
    setBusy(true);
    try {
      if (initial) {
        await api.put(`/api/questions/${initial.id}`, { body, status: initial.status === "retired" ? "draft" : initial.status, expectedUpdatedAt: initial.updated_at });
        onSaved(initial.id, false);
      } else {
        const r = await api.post<{ id: number }>("/api/questions", { body, status: "draft" });
        onSaved(r.id, true);
      }
    } catch (e) {
      setError(tidyError((e as Error).message));
      setBusy(false);
    }
  };

  return (
    <Modal
      wide
      title={initial ? "Edit draft question" : "Write a new question"}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy || !editable}>
            {busy ? "Saving…" : initial ? "Save question" : "Add question"}
          </button>
        </>
      }
    >
      {!editable ? (
        <div className="callout t-info">Calculation and spreadsheet questions are edited in the Question bank.</div>
      ) : (
        <div className="stack">
          {!initial && (
            <div className="field">
              <span>Type</span>
              <div className="tpl-chips" role="group" aria-label="Question type">
                {AI_TYPES.map((t) => (
                  <button key={t} type="button" className="tpl-chip" aria-pressed={type === t} onClick={() => pickType(t)}>
                    {TYPE_LABEL[t]}
                  </button>
                ))}
              </div>
            </div>
          )}
          <Field label="Question">
            <textarea className="textarea" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </Field>
          <div className="grid grid-2">
            <Field label="Competency">
              <select className="select" value={competency} onChange={(e) => setCompetency(e.target.value)}>
                <option value="">Not set</option>
                {COMPETENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Topic" hint="a short label">
              <input className="input" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. Customer complaint" />
            </Field>
            <div className="field">
              <span>Level</span>
              <div className="seg" role="group" aria-label="Level">
                {[1, 2, 3].map((d) => (
                  <button key={d} type="button" aria-pressed={difficulty === d} onClick={() => setDifficulty(d)}>
                    {LEVEL_LABEL[d]}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <span>Used for</span>
              <div className="seg" role="group" aria-label="Used for">
                <button type="button" aria-pressed={scope === "role"} onClick={() => setScope("role")}>
                  This role
                </button>
                <button type="button" aria-pressed={scope === "general"} onClick={() => setScope("general")}>
                  Any role
                </button>
              </div>
            </div>
          </div>

          {(type === "mcq" || type === "multi") && (
            <fieldset className="tpl-fieldset">
              <legend className="label">{type === "mcq" ? "Options: choose the one correct answer" : "Options: tick every correct answer"}</legend>
              {options.map((o, i) => (
                <div key={i} className="opt-edit">
                  <input className="input" value={o.text} onChange={(e) => setOpt(i, { text: e.target.value })} aria-label={`Option ${i + 1}`} placeholder={`Option ${i + 1}`} />
                  <label className="check nowrap">
                    <input
                      type={type === "mcq" ? "radio" : "checkbox"}
                      name="correct"
                      checked={!!o.correct}
                      onChange={(e) => (type === "mcq" ? setOptions((os) => os.map((x, k) => ({ ...x, correct: k === i, knockout: k === i ? false : x.knockout }))) : setOpt(i, { correct: e.target.checked, knockout: e.target.checked ? false : o.knockout }))}
                    />
                    <span>Correct</span>
                  </label>
                  <label className="check nowrap" title="Choosing this option is unsafe or dishonest">
                    <input type="checkbox" checked={!!o.knockout} disabled={!!o.correct} onChange={(e) => setOpt(i, { knockout: e.target.checked })} />
                    <span>Knock-out</span>
                  </label>
                  <button type="button" className="icon-btn" onClick={() => setOptions((os) => os.filter((_, k) => k !== i))} aria-label={`Remove option ${i + 1}`} disabled={options.length <= 2}>
                    <Trash2 size={15} />
                  </button>
                  <input className="input opt-why" value={o.why ?? ""} onChange={(e) => setOpt(i, { why: e.target.value })} aria-label={`Why, for the marker (option ${i + 1})`} placeholder="Why (for the marker, optional)" />
                </div>
              ))}
              {options.length < 6 && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setOptions((os) => [...os, { text: "" }])}>
                  <Plus size={14} /> Add option
                </button>
              )}
              <div className="hint">Options are shuffled: avoid “All of the above”.</div>
            </fieldset>
          )}

          {type === "rank" && (
            <fieldset className="tpl-fieldset">
              <legend className="label">Items in the correct order, best or most urgent first</legend>
              {options.map((o, i) => (
                <div key={i} className="opt-edit rank">
                  <span className="q-num" aria-hidden>
                    {i + 1}
                  </span>
                  <input className="input" value={o.text} onChange={(e) => setOpt(i, { text: e.target.value })} aria-label={`Item ${i + 1}`} placeholder={`Item ${i + 1}`} />
                  <span className="row" style={{ gap: 2, flexWrap: "nowrap" }}>
                    <button type="button" className="icon-btn" onClick={() => moveOpt(i, -1)} disabled={i === 0} aria-label={`Move item ${i + 1} up`}>
                      <ChevronUp size={15} />
                    </button>
                    <button type="button" className="icon-btn" onClick={() => moveOpt(i, 1)} disabled={i === options.length - 1} aria-label={`Move item ${i + 1} down`}>
                      <ChevronDown size={15} />
                    </button>
                    <button type="button" className="icon-btn" onClick={() => setOptions((os) => os.filter((_, k) => k !== i))} aria-label={`Remove item ${i + 1}`} disabled={options.length <= 3}>
                      <Trash2 size={15} />
                    </button>
                  </span>
                  <input className="input opt-why" value={o.why ?? ""} onChange={(e) => setOpt(i, { why: e.target.value })} aria-label={`Why, for the marker (item ${i + 1})`} placeholder="Why it goes here (for the marker, optional)" />
                </div>
              ))}
              {options.length < 7 && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setOptions((os) => [...os, { text: "" }])}>
                  <Plus size={14} /> Add item
                </button>
              )}
              <div className="hint">Say what to rank by, e.g. “most urgent first”.</div>
            </fieldset>
          )}

          {written && (
            <>
              <Field label="Strong answer">
                <textarea className="textarea" rows={3} value={modelAnswer} onChange={(e) => setModelAnswer(e.target.value)} />
              </Field>
              <div className="grid grid-2">
                <Field label="Look-for points" hint="one per line">
                  <textarea className="textarea" rows={4} value={lookFors} onChange={(e) => setLookFors(e.target.value)} />
                </Field>
                <Field label="Red flags" hint="one per line, optional">
                  <textarea className="textarea" rows={4} value={redFlags} onChange={(e) => setRedFlags(e.target.value)} />
                </Field>
              </div>
              <Field label="Knock-out rule" hint="optional: safety or honesty only">
                <input className="input" value={knockoutRule} onChange={(e) => setKnockoutRule(e.target.value)} />
              </Field>
            </>
          )}
          <Field label="Marks" hint={`optional (default ${written ? (type === "long" ? 5 : 3) : type === "rank" ? 2 : 1})`}>
            <input className="input" type="number" min={1} max={20} step={1} style={{ maxWidth: 120 }} value={marks} onChange={(e) => setMarks(e.target.value === "" ? "" : Math.max(1, Math.min(20, Math.round(Number(e.target.value)))))} />
          </Field>
          {error && (
            <div className="callout t-bad" role="alert">
              {error}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- add from the bank

type BankRow = { id: number; key: string; section: string; type: string; topic: string; difficulty: number; origin: string; prompt: string; competency: string | null; scope: string | null };

export function BankPickerModal({
  roleId,
  roleTitle,
  existing,
  section: presetSection,
  onClose,
  onAdd,
}: {
  roleId: number | null;
  roleTitle?: string | null;
  existing: number[];
  section?: string;
  onClose: () => void;
  onAdd: (ids: number[]) => Promise<boolean>;
}) {
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [section, setSection] = useState(presetSection ?? "");
  const [type, setType] = useState("");
  const [competency, setCompetency] = useState("");
  const [scope, setScope] = useState("");
  const [picked, setPicked] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);
  const qs = new URLSearchParams({ role: String(roleId ?? 0), section, type, competency, scope, q: term }).toString();
  const { data, error } = useLoad(() => api.get<{ questions: BankRow[] }>(`/api/assessment-templates/bank?${qs}`), [qs]);
  const inTpl = new Set(existing);
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const add = async () => {
    setBusy(true);
    const ok = await onAdd(picked);
    if (!ok) setBusy(false);
  };
  return (
    <Modal
      wide
      title="Add questions from the bank"
      onClose={onClose}
      footer={
        <>
          <span className="dim" style={{ marginRight: "auto" }}>
            {picked.length ? `${picked.length} selected` : "Tick the questions to add"}
          </span>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={add} disabled={busy || !picked.length}>
            {busy ? "Adding…" : `Add ${picked.length || ""} question${picked.length === 1 ? "" : "s"}`}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="tpl-filters">
          <div className="search" style={{ flex: "2 1 220px" }}>
            <Search size={16} />
            <input className="input" placeholder="Search question text or topic" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search questions" />
          </div>
          <select className="select" value={section} onChange={(e) => setSection(e.target.value)} aria-label="Section">
            <option value="">All sections</option>
            {SECTIONS.map((s) => (
              <option key={s} value={s}>
                {SECTION_LABEL[s]}
              </option>
            ))}
          </select>
          <select className="select" value={type} onChange={(e) => setType(e.target.value)} aria-label="Type">
            <option value="">All types</option>
            {Object.entries(TYPE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select className="select" value={competency} onChange={(e) => setCompetency(e.target.value)} aria-label="Competency">
            <option value="">All competencies</option>
            {COMPETENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select className="select" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Role-specific or general">
            <option value="">Role and general</option>
            <option value="role">Role-specific only</option>
            <option value="general">General only</option>
          </select>
        </div>
        {error ? (
          <div className="callout t-bad">{error}</div>
        ) : !data ? (
          <Loading />
        ) : !data.questions.length ? (
          <Empty icon={<Library size={30} />} title="No questions match" />
        ) : (
          <div className="bank-list" role="group" aria-label="Questions">
            {data.questions.map((r) => {
              const already = inTpl.has(r.id);
              return (
                <label key={r.id} className={`bank-row${already ? " is-in" : ""}`}>
                  <input type="checkbox" checked={already || picked.includes(r.id)} disabled={already} onChange={() => toggle(r.id)} />
                  <span style={{ minWidth: 0, flex: 1 }}>
                    <span className="tpl-q-prompt clamp">{r.prompt}</span>
                    <span className="tpl-q-meta" style={{ margin: "4px 0 0" }}>
                      <span className="dim">
                        {SECTION_LABEL[r.section] ?? r.section} · {TYPE_LABEL[r.type] ?? r.type}
                        {r.competency ? ` · ${r.competency}` : ""} · {LEVEL_LABEL[r.difficulty] ?? r.difficulty}
                      </span>
                      {r.scope === "general" && <Badge tone="info">Any role</Badge>}
                      {already && <Badge tone="good">Already in this template</Badge>}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        )}
        {data && data.questions.length >= 300 && <div className="dim">First 300 shown. Search to narrow.</div>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- preview as the candidate

type PreviewItem = {
  idx: number;
  section: string;
  type: string;
  prompt: string;
  marks: number;
  options?: { text: string }[];
  parts?: { label: string; unit?: string; kind?: string; choices?: string[] }[];
  sheet?: { headers: string[]; rows: (string | number | null)[][] };
};
type Preview = {
  title: string;
  role: string | null;
  durationMin: number;
  sections: { section: string; title: string; count: number; suggestedMin: number }[];
  items: PreviewItem[];
  shortfall: string[] | null;
};

export function PreviewModal({ templateId, onClose }: { templateId: number; onClose: () => void }) {
  const { data, error } = useLoad(() => api.get<Preview>(`/api/assessment-templates/${templateId}/preview`), [templateId]);
  return (
    <Modal
      wide
      title="Preview as the candidate sees it"
      onClose={onClose}
      footer={
        <button className="btn btn-primary" onClick={onClose}>
          Close preview
        </button>
      }
    >
      {error ? (
        <div className="callout t-bad">{error}</div>
      ) : !data ? (
        <Loading />
      ) : (
        <div className="stack">
          <div className="pv-head">
            <div className="label">Puriflow assessment</div>
            <h2 style={{ margin: "2px 0 4px" }}>{data.role ?? data.title}</h2>
            <div className="dim">
              {data.items.length} questions · {data.durationMin} minutes
            </div>
          </div>
          <div className="callout t-info">
            Sample draw. Option order and numbers change per candidate.
          </div>
          {data.shortfall?.length ? <div className="callout t-warn">{data.shortfall.join("; ")}</div> : null}
          {!data.items.length && <Empty title="No questions yet" />}
          {data.sections.map((s) => (
            <div key={s.section}>
              <h3 style={{ margin: "8px 0" }}>
                {s.title} <span className="dim">· {s.count} question{s.count === 1 ? "" : "s"}</span>
              </h3>
              {data.items
                .filter((it) => it.section === s.section)
                .map((it) => (
                  <PreviewQuestion key={it.idx} it={it} />
                ))}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

function PreviewQuestion({ it }: { it: PreviewItem }) {
  return (
    <div className="pv-q">
      <div className="row-between" style={{ marginBottom: 6 }}>
        <b>Question {it.idx + 1}</b>
        <span className="dim">
          {it.marks} mark{it.marks === 1 ? "" : "s"}
        </span>
      </div>
      <div className="pre" style={{ color: "var(--ink)" }}>
        {it.prompt}
      </div>
      {(it.type === "mcq" || it.type === "multi") && (
        <div role="group" aria-label="Options">
          {it.type === "multi" && <div className="dim" style={{ marginTop: 6 }}>Tick all that apply.</div>}
          {(it.options ?? []).map((o, k) => (
            <div key={k} className="pv-opt">
              <input type={it.type === "mcq" ? "radio" : "checkbox"} disabled aria-label={o.text} />
              <span>{o.text}</span>
            </div>
          ))}
        </div>
      )}
      {it.type === "rank" && (
        <div>
          <div className="dim" style={{ marginTop: 6 }}>
            The candidate puts these in order:
          </div>
          {(it.options ?? []).map((o, k) => (
            <div key={k} className="pv-opt">
              <GripVertical size={16} className="muted" aria-hidden />
              <span>{o.text}</span>
            </div>
          ))}
        </div>
      )}
      {(it.type === "short" || it.type === "long") && <div className="pv-blank" aria-label="Written answer box">{it.type === "long" ? "Written answer (a few paragraphs)" : "Written answer (a few sentences)"}</div>}
      {it.sheet && (
        <div style={{ marginTop: 8 }}>
          <Sheet data={it.sheet} maxHeight={200} />
        </div>
      )}
      {(it.type === "numeric" || it.type === "formula") &&
        (it.parts ?? []).map((p, k) => (
          <div key={k} className="pv-opt">
            <span style={{ flex: 1 }}>{p.label}</span>
            <span className="pv-box">{it.type === "formula" ? "=" : ""}</span>
            {p.unit && <span className="dim">{p.unit}</span>}
          </div>
        ))}
    </div>
  );
}

// ---------------------------------------------------------------- AI generation fields

export type AiInput = { seniority: string; competencies: string[]; counts: Record<AiType, number>; difficulty: 1 | 2 | 3; notes: string };
export const DEFAULT_AI_INPUT: AiInput = { seniority: "", competencies: [], counts: { mcq: 4, multi: 2, rank: 2, short: 2, long: 2 }, difficulty: 2, notes: "" };
const MINUTES: Record<AiType, number> = { mcq: 0.75, multi: 1, rank: 1.5, short: 3, long: 5 };
export const aiTotal = (v: AiInput) => AI_TYPES.reduce((s, t) => s + (v.counts[t] || 0), 0);
export const aiMinutes = (v: AiInput) => Math.max(10, Math.ceil(AI_TYPES.reduce((s, t) => s + (v.counts[t] || 0) * MINUTES[t], 0) / 5) * 5);

export function AiFields({ value, onChange, showSeniority = true }: { value: AiInput; onChange: (v: AiInput) => void; showSeniority?: boolean }) {
  const set = (patch: Partial<AiInput>) => onChange({ ...value, ...patch });
  const toggle = (c: string) =>
    set({ competencies: value.competencies.includes(c) ? value.competencies.filter((x) => x !== c) : value.competencies.length >= 8 ? value.competencies : [...value.competencies, c] });
  const total = aiTotal(value);
  return (
    <>
      <div className="grid grid-2">
        {showSeniority && (
          <Field label="Seniority">
            <input className="input" list="tpl-seniority" value={value.seniority} onChange={(e) => set({ seniority: e.target.value })} placeholder="e.g. Supervisor" />
            <datalist id="tpl-seniority">
              {["Entry level", "Junior", "Intermediate", "Senior", "Supervisor", "Manager"].map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </Field>
        )}
        <div className="field">
          <span>Difficulty</span>
          <div className="seg" role="group" aria-label="Difficulty">
            {([1, 2, 3] as const).map((d) => (
              <button key={d} type="button" aria-pressed={value.difficulty === d} onClick={() => set({ difficulty: d })}>
                {LEVEL_LABEL[d]}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="field">
        <span>
          Competencies to focus on <span className="hint">· up to 8, optional</span>
        </span>
        <div className="tpl-chips" role="group" aria-label="Competencies">
          {COMPETENCIES.map((c) => (
            <button key={c} type="button" className="tpl-chip" aria-pressed={value.competencies.includes(c)} onClick={() => toggle(c)} disabled={!value.competencies.includes(c) && value.competencies.length >= 8}>
              {c}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span>
          Number of questions <span className="hint">· {total} in total, about {aiMinutes(value)} minutes{total > 25 ? " — 25 at most per request" : ""}</span>
        </span>
        <div className="tpl-counts">
          {AI_TYPES.map((t) => (
            <label key={t} className="field">
              <span className="hint">{TYPE_LABEL[t]}</span>
              <input
                className="input"
                type="number"
                min={0}
                max={12}
                value={value.counts[t]}
                onChange={(e) => set({ counts: { ...value.counts, [t]: Math.max(0, Math.min(12, Math.round(Number(e.target.value) || 0))) } })}
              />
            </label>
          ))}
        </div>
      </div>
      <Field label="Notes for the AI" hint="optional">
        <textarea className="textarea" rows={2} style={{ minHeight: 60 }} value={value.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="e.g. Include handling walk-in customers during load-shedding and cash-up accuracy" />
      </Field>
    </>
  );
}
