// Questions to ask a candidate (the owner, 25 Oct 2026): one list per candidate, on their page and beside every
// interview scorecard. Add the test review's and the CV check's suggestions, the AI's follow-ups while scoring, or your
// own (paste several, one per line). In an interview, tick what you asked and note the answer. Never scored.
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ListPlus, Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import { api } from "../api";
import { Badge, Loading, useAppConfig, useToast } from "../ui";

export type CandidateQuestion = {
  id: number;
  text: string;
  source: "mine" | "test" | "cv" | "ai";
  asked_at: string | null;
  asked_in: number | null;
  answer: string | null;
  by_name: string | null;
  /** asked in the scorecard already (its "From the CV" part) */
  in_scorecard?: boolean;
  /** What a strong answer covers (26 Oct 2026): written by the AI, ticked as heard instead of typing. */
  expect: string[] | null;
  heard: number[];
};
type Data = { questions: CandidateQuestion[]; suggestions: { test: string[]; cv: string[] } };

const SOURCE: Record<CandidateQuestion["source"], string | null> = { mine: null, test: "Test", cv: "CV", ai: "AI" };
/** Said when the list changes anywhere on the page (an AI follow-up added from a scorecard question). */
export const QUESTIONS_EVENT = "phr:candidate-questions";

/** Adds questions to a candidate's list; the open list shows them at once. */
export async function addQuestions(candidateId: number, texts: string[], source: CandidateQuestion["source"]) {
  const r = await api.post<{ added: number; skipped: number; questions: CandidateQuestion[] }>(`/api/candidates/${candidateId}/questions`, { texts, source });
  window.dispatchEvent(new CustomEvent(QUESTIONS_EVENT, { detail: { candidateId } }));
  return r;
}

export function useCandidateQuestions(candidateId: number) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api.get<Data>(`/api/candidates/${candidateId}/questions`).then(
        (d) => (setData(d), setError(null)),
        (e) => setError((e as Error).message),
      ),
    [candidateId],
  );
  useEffect(() => {
    void load();
    const on = (e: Event) => (e as CustomEvent<{ candidateId: number }>).detail?.candidateId === candidateId && void load();
    window.addEventListener(QUESTIONS_EVENT, on);
    return () => window.removeEventListener(QUESTIONS_EVENT, on);
  }, [candidateId, load]);
  return { data, error, reload: load, setQuestions: (questions: CandidateQuestion[]) => setData((d) => (d ? { ...d, questions } : d)) };
}

/**
 * The list. With `interviewId` (beside a scorecard), ticking a question records it as asked in that interview and the
 * answer box opens; on the candidate's page it shows what was asked and answered.
 */
export function CandidateQuestions({ candidateId, interviewId, readOnly = false }: { candidateId: number; interviewId?: number; readOnly?: boolean }) {
  const toast = useToast();
  const { data, error, reload, setQuestions } = useCandidateQuestions(candidateId);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  // what to listen for: written for questions without it when the list opens or one is added (the owner, 26 Oct 2026)
  const aiOn = !!useAppConfig()?.aiEnabled;
  const [expecting, setExpecting] = useState(false);
  const asked = useRef("");
  const missing = (data?.questions ?? []).filter((x) => !x.expect).map((x) => x.id).join(",");
  useEffect(() => {
    if (!aiOn || readOnly || !missing || asked.current === missing) return;
    asked.current = missing;
    setExpecting(true);
    api
      .post<{ questions: CandidateQuestion[] }>(`/api/candidates/${candidateId}/questions/expect`)
      .then((r) => setQuestions(r.questions), () => undefined)
      .finally(() => setExpecting(false));
  }, [aiOn, readOnly, missing, candidateId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <div className="callout t-bad">{error}</div>;
  if (!data) return <Loading />;
  const { questions, suggestions } = data;

  const run = async (fn: () => Promise<{ questions: CandidateQuestion[] }>) => {
    try {
      setQuestions((await fn()).questions);
    } catch (e) {
      toast((e as Error).message, true);
      void reload();
    }
  };
  const add = async (texts: string[], source: CandidateQuestion["source"]) => {
    setBusy(true);
    try {
      const r = await addQuestions(candidateId, texts, source);
      setQuestions(r.questions);
      if (r.skipped && !r.added) toast("Already on the list");
      return true;
    } catch (e) {
      toast((e as Error).message, true);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const patch = (id: number, body: Record<string, unknown>) => run(() => api.patch(`/api/candidate-questions/${id}`, { ...body, ...(interviewId ? { interviewId } : {}) }));

  const askedCount = questions.filter((x) => x.asked_at).length;
  return (
    <div className="stack cq" style={{ gap: 10 }} data-testid="candidate-questions">
      {questions.length > 0 && (
        <div className="dim" aria-live="polite">
          {askedCount} of {questions.length} asked
        </div>
      )}
      {questions.length === 0 && <div className="muted">No questions yet</div>}
      <ol className="cq-list">
        {questions.map((x) => (
          <li key={x.id} className={x.asked_at ? "asked" : ""} data-testid="cq-item">
            <div className="cq-row">
              <label className="cq-tick" title={x.asked_at ? "Asked" : "Mark as asked"}>
                <input
                  type="checkbox"
                  checked={!!x.asked_at}
                  disabled={readOnly}
                  onChange={(e) => {
                    const on = e.target.checked;
                    // ticked at once; the server's answer follows
                    setQuestions(questions.map((k) => (k.id === x.id ? { ...k, asked_at: on ? new Date().toISOString() : null, asked_in: on ? (interviewId ?? k.asked_in) : null } : k)));
                    void patch(x.id, { asked: on });
                  }}
                  aria-label="Asked"
                />
              </label>
              {editing?.id === x.id ? (
                <div className="cq-edit">
                  <textarea
                    className="textarea"
                    rows={2}
                    value={editing.text}
                    autoFocus
                    onChange={(e) => setEditing({ id: x.id, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setEditing(null);
                    }}
                  />
                  <div className="row" style={{ gap: 6 }}>
                    <button className="btn btn-sm btn-primary" onClick={() => void patch(x.id, { text: editing.text }).then(() => setEditing(null))}>
                      <Check size={14} /> Save
                    </button>
                    <button className="btn btn-sm" onClick={() => setEditing(null)}>
                      <X size={14} /> Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="cq-text">
                  {x.text} {SOURCE[x.source] && <Badge tone="violet">{SOURCE[x.source]}</Badge>}
                  {x.in_scorecard && <Badge tone="info">In the scorecard</Badge>}
                </div>
              )}
              {!readOnly && editing?.id !== x.id && (
                <span className="cq-tools">
                  <button className="icon-btn" aria-label="Edit question" title="Edit" onClick={() => setEditing({ id: x.id, text: x.text })}>
                    <Pencil size={14} />
                  </button>
                  <button className="icon-btn" aria-label="Remove question" title="Remove" onClick={() => void run(() => api.del(`/api/candidate-questions/${x.id}`))}>
                    <Trash2 size={14} />
                  </button>
                </span>
              )}
            </div>
            {x.expect?.length ? (
              <ul className="cq-expect" aria-label="What a strong answer covers">
                {x.expect.map((point, i) => {
                  const on = x.heard.includes(i);
                  return (
                    <li key={i}>
                      <label className={on ? "on" : undefined}>
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={readOnly}
                          onChange={() => {
                            const heard = on ? x.heard.filter((h) => h !== i) : [...x.heard, i];
                            // ticked at once; the server's answer follows (hearing a point means it was asked)
                            setQuestions(
                              questions.map((k) =>
                                k.id === x.id
                                  ? { ...k, heard, asked_at: heard.length ? (k.asked_at ?? new Date().toISOString()) : k.asked_at, asked_in: heard.length ? (k.asked_in ?? interviewId ?? null) : k.asked_in }
                                  : k,
                              ),
                            );
                            void patch(x.id, { heard });
                          }}
                        />
                        <span>{point}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            ) : (
              !x.expect && expecting && aiOn && !readOnly && (
                <div className="dim cq-expect-wait">
                  <Loader2 size={13} className="spin" />
                </div>
              )
            )}
            {(x.asked_at || x.answer) && (
              <AnswerBox key={x.id} value={x.answer ?? ""} readOnly={readOnly} onSave={(answer) => patch(x.id, { answer })} />
            )}
          </li>
        ))}
      </ol>
      {!readOnly && (
        <div className="stack" style={{ gap: 6 }}>
          <textarea
            className="textarea"
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Your own questions: type or paste, one per line"
            aria-label="Add questions"
            data-testid="cq-new"
          />
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <button className="btn btn-sm btn-primary" disabled={busy || !draft.trim()} onClick={() => void add([draft], "mine").then((ok) => ok && setDraft(""))} data-testid="cq-add">
              <Plus size={14} /> Add
            </button>
            {suggestions.test.length > 0 && (
              <button className="btn btn-sm" disabled={busy} onClick={() => void add(suggestions.test, "test")} data-testid="cq-add-test">
                <ListPlus size={14} /> From the test review ({suggestions.test.length})
              </button>
            )}
            {suggestions.cv.length > 0 && (
              <button className="btn btn-sm" disabled={busy} onClick={() => void add(suggestions.cv, "cv")} data-testid="cq-add-cv">
                <ListPlus size={14} /> From the CV check ({suggestions.cv.length})
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** What they answered: saved when you leave the box (or stop typing for a moment). */
function AnswerBox({ value, readOnly, onSave }: { value: string; readOnly: boolean; onSave: (v: string) => Promise<void> }) {
  const [v, setV] = useState(value);
  const last = useRef(value);
  const timer = useRef<number | undefined>(undefined);
  const save = (now: string) => {
    window.clearTimeout(timer.current);
    if (now.trim() === last.current.trim()) return;
    last.current = now;
    void onSave(now);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (readOnly) return value ? <div className="cq-answer-text">{value}</div> : null;
  return (
    <input
      className="input cq-answer"
      value={v}
      maxLength={4000}
      placeholder="What they said…"
      onChange={(e) => {
        setV(e.target.value);
        window.clearTimeout(timer.current);
        const now = e.target.value;
        timer.current = window.setTimeout(() => save(now), 1500);
      }}
      onBlur={() => save(v)}
      aria-label="Their answer"
    />
  );
}
