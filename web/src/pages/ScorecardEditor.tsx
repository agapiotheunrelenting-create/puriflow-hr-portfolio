// Interview scorecards, edited in the app (the owner, 15 Oct 2026: "I'm trying to edit a scorecard, I don't see where").
// Saving makes a new version, so interviews already scored keep the one they were scored on. AI can draft questions
// for a part; drafts are ordinary questions in the form until HR saves.
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowDown, ArrowLeft, ArrowUp, Plus, Sparkles, Star, Trash2 } from "lucide-react";
import type { InterviewPart, InterviewQuestion, InterviewTemplate } from "@shared/interview";
import { scorecardProblems } from "@shared/interview";
import { api, fmtDateTime } from "../api";
import { Badge, Field, PageHead, useLoad, useToast } from "../ui";
import "../styles/pipeline.css";

type Loaded = {
  template: { id: number; title: string; body: InterviewTemplate & { round?: string }; origin: string; active: boolean; content_hash: string | null; updated_at: string; edited_by_name: string | null; role_title: string | null };
  standardId: number | null;
  canEdit: boolean;
  aiEnabled: boolean;
};

type Q = InterviewQuestion & { _draft?: boolean };
const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);
const nextCode = (part: InterviewPart) => {
  const used = new Set(part.questions.map((q) => q.code));
  for (let n = part.questions.length + 1; ; n++) if (!used.has(`${part.code}${n}`)) return `${part.code}${n}`;
};

export function ScorecardEditor() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { data, pending } = useLoad(() => api.get<Loaded>(`/api/interviews/templates/${id}`), [id]);
  const [title, setTitle] = useState("");
  const [parts, setParts] = useState<InterviewPart[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setTitle(data.template.title);
    setParts(JSON.parse(JSON.stringify(data.template.body.parts)));
    setDirty(false);
    setOpen(data.template.body.parts[0]?.code ?? null);
  }, [data]);

  // leaving with unsaved changes asks first
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const total = parts.reduce((n, p) => n + (Number(p.points) || 0), 0);
  const problems = useMemo(() => (data ? scorecardProblems({ title, parts }) : []), [data, title, parts]);
  if (!data) return <div className="content">{pending}</div>;
  const t = data.template;
  const edit = data.canEdit;

  const change = (fn: (ps: InterviewPart[]) => InterviewPart[]) => {
    setParts((ps) => fn(JSON.parse(JSON.stringify(ps))));
    setDirty(true);
  };
  const setQ = (pi: number, qi: number, patch: Partial<Q>) => change((ps) => ((ps[pi]!.questions[qi] = { ...ps[pi]!.questions[qi]!, ...patch }), ps));
  const move = (pi: number, qi: number, by: number) =>
    change((ps) => {
      const qs = ps[pi]!.questions;
      const j = qi + by;
      if (j < 0 || j >= qs.length) return ps;
      [qs[qi], qs[j]] = [qs[j]!, qs[qi]!];
      return ps;
    });

  const save = async () => {
    if (problems.length) return toast(problems[0]!, true);
    setBusy(true);
    try {
      const body = { ...t.body, title, parts: parts.map((p) => ({ ...p, questions: p.questions.map(({ _draft, ...q }: Q) => (void _draft, q)) })) };
      const r = await api.post<{ id: number; unchanged?: boolean }>(`/api/interviews/templates/${t.id}/edit`, { body, was: t.content_hash });
      setDirty(false);
      if (r.unchanged) toast("No changes to save");
      else {
        toast("Saved. Interviews already scored keep the version they used.");
        nav(`/scorecards/${r.id}`, { replace: true });
      }
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const standard = async () => {
    if (!data.standardId || !confirm("Go back to the standard scorecard? Your edited version stays on record but is no longer used for new interviews.")) return;
    try {
      const r = await api.post<{ id: number }>(`/api/interviews/templates/${t.id}/standard`);
      toast("The standard scorecard is in use again");
      nav(`/scorecards/${r.id}`, { replace: true });
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  return (
    <div className="content">
      <button className="btn btn-ghost btn-sm" style={{ marginBottom: 10 }} onClick={() => (!dirty || confirm("Leave without saving your changes?")) && nav("/interviews")}>
        <ArrowLeft size={15} /> Interviews
      </button>
      <PageHead
        title={
          <>
            {t.role_title ?? "Scorecard"} {t.body.round === "second" && <Badge tone="violet">Second interview</Badge>}{" "}
            {t.origin === "edited" ? <Badge tone="info">Edited</Badge> : <Badge tone="dim">Standard</Badge>}
          </>
        }
        actions={
          edit && (
            <>
              {t.origin === "edited" && data.standardId && (
                <button className="btn" onClick={standard} data-testid="use-standard">
                  Use the standard pack
                </button>
              )}
              <button className="btn btn-primary" onClick={save} disabled={busy || !dirty} data-testid="save-scorecard">
                {busy ? "Saving…" : "Save as a new version"}
              </button>
            </>
          )
        }
      />
      {!t.active && <div className="callout t-warn" style={{ marginBottom: 12 }}>This version is no longer in use. <Link to="/interviews">Open the current one from Interviews.</Link></div>}
      {t.origin === "edited" && t.edited_by_name && <div className="dim" style={{ marginBottom: 10 }}>Edited by {t.edited_by_name}, {fmtDateTime(t.updated_at)}</div>}
      <div className="card card-pad stack" style={{ marginBottom: 12 }}>
        <Field label="Title">
          <input className="input" value={title} disabled={!edit} onChange={(e) => (setTitle(e.target.value), setDirty(true))} />
        </Field>
        <div className="row" style={{ gap: 10 }}>
          <span>
            Points: <b className={total === 100 ? undefined : "t-bad"}>{total}</b> of 100
          </span>
          {dirty && problems.length > 0 && <span className="t-bad">{problems[0]}</span>}
        </div>
      </div>

      {parts.map((p, pi) => (
        <div key={p.code} className="card" style={{ marginBottom: 12 }}>
          <button type="button" className="card-head sc-part-head" onClick={() => setOpen(open === p.code ? null : p.code)} aria-expanded={open === p.code}>
            <h2>
              Part {p.code}: {p.title}
            </h2>
            <span className="dim">
              {p.questions.length} question{p.questions.length === 1 ? "" : "s"} · {p.points} points · {p.minutes} min
            </span>
          </button>
          {open === p.code && (
            <div className="card-body stack">
              <div className="grid grid-3">
                <Field label="Part title">
                  <input className="input" value={p.title} disabled={!edit} onChange={(e) => change((ps) => ((ps[pi]!.title = e.target.value), ps))} />
                </Field>
                <Field label="Points">
                  <input className="input" inputMode="numeric" value={p.points} disabled={!edit} onChange={(e) => change((ps) => ((ps[pi]!.points = Number(e.target.value.replace(/\D/g, "")) || 0), ps))} />
                </Field>
                <Field label="Minutes">
                  <input className="input" inputMode="numeric" value={p.minutes} disabled={!edit} onChange={(e) => change((ps) => ((ps[pi]!.minutes = Number(e.target.value.replace(/\D/g, "")) || 0), ps))} />
                </Field>
              </div>
              {p.questions.map((q: Q, qi) => (
                <QuestionForm
                  key={qi}
                  q={q}
                  edit={edit}
                  first={qi === 0}
                  last={qi === p.questions.length - 1}
                  onChange={(patch) => setQ(pi, qi, patch)}
                  onMove={(by) => move(pi, qi, by)}
                  onDelete={() => confirm(`Delete ${q.code} “${q.title}”?`) && change((ps) => (ps[pi]!.questions.splice(qi, 1), ps))}
                />
              ))}
              {edit && (
                <PartTools
                  templateId={t.id}
                  part={p}
                  aiEnabled={data.aiEnabled}
                  onAdd={(qs) =>
                    change((ps) => {
                      for (const q of qs) ps[pi]!.questions.push({ ...q, code: nextCode(ps[pi]!) });
                      return ps;
                    })
                  }
                />
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function QuestionForm({ q, edit, first, last, onChange, onMove, onDelete }: { q: Q; edit: boolean; first: boolean; last: boolean; onChange: (p: Partial<Q>) => void; onMove: (by: number) => void; onDelete: () => void }) {
  const area = (label: string, value: string, set: (v: string) => void, rows = 2, hint?: string) => (
    <Field label={label} hint={hint}>
      <textarea className="textarea" rows={rows} value={value} disabled={!edit} onChange={(e) => set(e.target.value)} />
    </Field>
  );
  return (
    <div className={`sc-q${q._draft ? " sc-draft" : ""}`} data-testid="scorecard-question">
      <div className="row" style={{ gap: 8, alignItems: "flex-end" }}>
        <Field label="Code">
          <input className="input" style={{ width: 70 }} value={q.code} disabled={!edit} onChange={(e) => onChange({ code: e.target.value.trim().toUpperCase() })} />
        </Field>
        <div style={{ flex: 1, minWidth: 180 }}>
          <Field label="Title">
            <input className="input" value={q.title} disabled={!edit} onChange={(e) => onChange({ title: e.target.value })} />
          </Field>
        </div>
        <button type="button" className={`icon-btn${q.star ? " on" : ""}`} disabled={!edit} title="Short-on-time question" aria-pressed={!!q.star} onClick={() => onChange({ star: !q.star })}>
          <Star size={16} fill={q.star ? "currentColor" : "none"} />
        </button>
        {edit && (
          <>
            <button type="button" className="icon-btn" aria-label="Move up" disabled={first} onClick={() => onMove(-1)}>
              <ArrowUp size={16} />
            </button>
            <button type="button" className="icon-btn" aria-label="Move down" disabled={last} onClick={() => onMove(1)}>
              <ArrowDown size={16} />
            </button>
            <button type="button" className="icon-btn" aria-label={`Delete ${q.code}`} onClick={onDelete}>
              <Trash2 size={16} />
            </button>
          </>
        )}
        {q._draft && <Badge tone="violet">AI draft</Badge>}
      </div>
      {area("For the interviewer only", q.interviewerNote ?? "", (v) => onChange({ interviewerNote: v || undefined }))}
      {area("Read aloud", q.readAloud ?? "", (v) => onChange({ readAloud: v || undefined }), 3)}
      {area("Ask", q.ask, (v) => onChange({ ask: v }))}
      {area("Probes", (q.probes ?? []).join("\n"), (v) => onChange({ probes: lines(v) }), 2, "one per line")}
      {area("Look-fors", q.lookFors.map((l) => l.text).join("\n"), (v) => onChange({ lookFors: lines(v).map((text) => ({ text, mode: "UP" as const })) }), 4, "one per line")}
      {area("Red flags", q.redFlags.join("\n"), (v) => onChange({ redFlags: lines(v) }), 2, "one per line")}
      <Field label="Knock-out" hint="leave empty if none">
        <input className="input" value={q.knockout ?? ""} disabled={!edit} onChange={(e) => onChange({ knockout: e.target.value || undefined })} />
      </Field>
      {!!q.answerKey?.rows?.length && <div className="dim">Answer key: {q.answerKey.rows.length} rows, kept as they are.</div>}
    </div>
  );
}

function PartTools({ templateId, part, aiEnabled, onAdd }: { templateId: number; part: InterviewPart; aiEnabled: boolean; onAdd: (qs: Q[]) => void }) {
  const toast = useToast();
  const [count, setCount] = useState(1);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const blank: Q = { code: "", title: "New question", ask: "", lookFors: [{ text: "", mode: "UP" }], redFlags: [] };
  const draft = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ questions: { title: string; interviewerNote: string; readAloud: string; ask: string; probes: string[]; lookFors: string[]; redFlags: string[]; knockout: string }[] }>(
        `/api/interviews/templates/${templateId}/draft`,
        { part: part.code, count, note: note.trim() || undefined },
      );
      onAdd(
        r.questions.map((d) => ({
          code: "",
          title: d.title,
          interviewerNote: d.interviewerNote || undefined,
          readAloud: d.readAloud || undefined,
          ask: d.ask,
          probes: d.probes,
          lookFors: d.lookFors.map((text) => ({ text, mode: "UP" as const })),
          redFlags: d.redFlags,
          knockout: d.knockout || undefined,
          _draft: true,
        })),
      );
      toast(`${r.questions.length} draft${r.questions.length === 1 ? "" : "s"} added: check them before saving`);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="row sc-tools" style={{ gap: 8, flexWrap: "wrap" }}>
      <button type="button" className="btn btn-sm" onClick={() => onAdd([{ ...blank }])} data-testid="add-question">
        <Plus size={14} /> Add a question
      </button>
      <span className="row" style={{ gap: 6 }}>
        <select className="select" style={{ width: "auto" }} value={count} onChange={(e) => setCount(Number(e.target.value))} aria-label="How many to draft" disabled={!aiEnabled}>
          {[1, 2, 3].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <input className="input" style={{ width: 240 }} placeholder="What to focus on (optional)" value={note} onChange={(e) => setNote(e.target.value)} disabled={!aiEnabled} aria-label="What the AI should focus on" />
        <button type="button" className="btn btn-sm btn-soft" onClick={draft} disabled={!aiEnabled || busy} data-testid="ai-draft" title={aiEnabled ? undefined : "AI is off"}>
          <Sparkles size={14} /> {busy ? "Drafting…" : "Draft with AI"}
        </button>
        {!aiEnabled && <Link to="/ai" className="dim">AI is off</Link>}
      </span>
    </div>
  );
}
