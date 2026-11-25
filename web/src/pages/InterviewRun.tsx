import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Star, AlertOctagon, CheckCircle2, BookOpen, Printer, ListChecks, Flag, MessageSquarePlus, Plus, Sparkles, X, RefreshCw, Loader2, Pencil } from "lucide-react";
import { LEVEL_LABEL } from "@shared/levels";
import { computeInterview, suggestScore, type InterviewQuestion, type InterviewTemplate, type QuestionScore } from "@shared/interview";
import { api, fmtDate, fmtDateTime } from "../api";
import { Badge, ScoreRing, decisionTone, useAppConfig, useLoad, useToast } from "../ui";
import { CandidateQuestions, addQuestions, useCandidateQuestions } from "../components/CandidateQuestions";
import { Markdown } from "../components/Markdown";
import { useAuth } from "../auth";
import { InterviewerLinksList } from "../components/InterviewerLinks";
import { ScorecardQuestionCard } from "../components/ScorecardQuestion";

type Data = {
  interview: {
    id: number;
    candidate_id: number;
    first_name: string;
    last_name: string;
    template: InterviewTemplate;
    template_title: string;
    interview_date: string;
    interviewers: string | null;
    scores: Record<string, QuestionScore>;
    notes: string | null;
    status: string;
    scheduled_at: string | null;
    location: string | null;
    cancel_reason: string | null;
    template_id: number;
    /** The level the role is interviewed at (26 Oct 2026). */
    level: string | null;
    scorecard_origin: string;
  };
};

export function InterviewRun() {
  const { id } = useParams();
  const toast = useToast();
  const { can } = useAuth();
  const { data, pending, reload } = useLoad(() => api.get<Data>(`/api/interviews/${id}`), [id]);
  const [scores, setScores] = useState<Record<string, QuestionScore>>({});
  const [notes, setNotes] = useState("");
  const [status, setStatus] = useState("in_progress");
  const [tab, setTab] = useState<string>("A");
  const [starOnly, setStarOnly] = useState(false);
  const [saved, setSaved] = useState(true);
  const [finishing, setFinishing] = useState(false);
  // the candidate's questions to ask, beside the scorecard from any part (the owner, 25 Oct 2026)
  const [asking, setAsking] = useState(false);
  const aiOn = !!useAppConfig()?.aiEnabled;
  const loaded = useRef(false);
  const saveTimer = useRef<number | undefined>(undefined);
  // what changed here since the last save: only that is sent, so two interviewers scoring at once both keep theirs
  const dirty = useRef<Set<string>>(new Set());
  const notesDirty = useRef(false);
  const notesBase = useRef<string | null>(null);

  // drawn again from the role's pool (26 Oct 2026): the new questions, and their empty scores, replace what's on screen
  const [drawing, setDrawing] = useState(false);
  const newQuestions = async (replaceScores = false) => {
    setDrawing(true);
    try {
      window.clearTimeout(saveTimer.current);
      await api.post(`/api/interviews/${id}/new-questions`, replaceScores ? { replaceScores } : {});
      loaded.current = false;
      dirty.current = new Set();
      reload();
      toast("New questions");
    } catch (e) {
      const err = e as Error & { status?: number; data?: { scored?: boolean } | null };
      if (err.status === 409 && err.data?.scored) {
        if (confirm("Scoring has started. New questions clear the scores given so far (they're kept in the history). Write new questions anyway?")) void newQuestions(true);
      } else toast(err.message, true);
    } finally {
      setDrawing(false);
    }
  };

  useEffect(() => {
    if (data && !loaded.current) {
      loaded.current = true;
      setScores(data.interview.scores ?? {});
      setNotes(data.interview.notes ?? "");
      notesBase.current = data.interview.notes ?? null;
      setStatus(data.interview.status);
      setTab(data.interview.template.parts[0]?.code ?? "summary");
    }
  }, [data]);

  const persist = useCallback(
    async (s: Record<string, QuestionScore>, n: string, st?: string) => {
      const codes = [...dirty.current].filter((c) => s[c]);
      const sendNotes = notesDirty.current;
      dirty.current = new Set();
      notesDirty.current = false;
      try {
        const r = await api.put<{ scores?: Record<string, QuestionScore>; notes?: string | null; notesMerged?: boolean }>(`/api/interviews/${id}`, {
          scores: Object.fromEntries(codes.map((c) => [c, s[c]])),
          merge: true,
          ...(sendNotes ? { notes: n, notesWas: notesBase.current } : {}),
          status: st,
        });
        // the other interviewer's scores arrive with each save; anything changed here since this one was sent stays
        const theirs = r.scores;
        if (theirs)
          setScores((cur) => {
            const next = { ...theirs };
            for (const c of dirty.current) if (cur[c]) next[c] = cur[c];
            return next;
          });
        if (sendNotes) notesBase.current = r.notes ?? n;
        if (r.notesMerged && r.notes != null) {
          const merged = r.notes;
          setNotes((cur) => (cur.startsWith(n) ? merged + cur.slice(n.length) : merged));
          toast("Someone else wrote notes at the same time: both are kept.");
        }
        setSaved(dirty.current.size === 0 && !notesDirty.current);
        return true;
      } catch (e) {
        for (const c of codes) dirty.current.add(c);
        if (sendNotes) notesDirty.current = true;
        toast((e as Error).message, true);
        return false;
      }
    },
    [id, toast],
  );

  const schedule = (s: Record<string, QuestionScore>, n = notes) => {
    setSaved(false);
    // scoring a booked interview starts it (the server does the same)
    setStatus((st) => (st === "scheduled" ? "in_progress" : st));
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => persist(s, n), 800);
  };

  const t = data?.interview.template;
  const result = useMemo(() => (t ? computeInterview(t, scores) : null), [t, scores]);
  if (!data || !t || !result) return <div className="content">{pending}</div>;
  const iv = data.interview;

  const cancelled = status === "cancelled";
  const canSchedule = can("recruit.manage") || can("assess");
  const canEditScorecard = can("assess.bank");
  // a completed scorecard is a record: only HR corrects it (the server keeps the earlier scores)
  const finished = status === "completed" && !can("recruit.manage") && !can("assess");
  const update = (code: string, patch: Partial<QuestionScore>) => {
    // a cancelled interview keeps what was scored before; nothing new is saved
    if (cancelled) return toast("This interview was cancelled, so it can't be scored. Book a new one from the candidate's page.", true);
    if (finished) return toast("This interview is completed, so its scores are locked. Ask HR if something needs correcting.", true);
    const next = { ...scores, [code]: { ...(scores[code] ?? {}), ...patch } };
    dirty.current.add(code);
    setScores(next);
    schedule(next);
  };

  const part = t.parts.find((p) => p.code === tab);
  const qs = part ? part.questions.filter((q) => !starOnly || q.star) : [];

  return (
    <div className="content">
      <Link to={`/candidates/${iv.candidate_id}`} className="btn btn-ghost btn-sm no-print" style={{ marginBottom: 10 }}>
        <ArrowLeft size={15} /> {iv.first_name} {iv.last_name}
      </Link>
      <div className="page-head">
        <div>
          <h1>
            Interview — {iv.first_name} {iv.last_name}
          </h1>
          <div className="sub">
            {t.title} · {iv.scheduled_at ? fmtDateTime(iv.scheduled_at) : fmtDate(iv.interview_date)}
            {iv.location ? ` · ${iv.location}` : ""}
            {iv.interviewers ? ` · ${iv.interviewers}` : ""}
          </div>
          {(iv.level || (iv.scorecard_origin === "generated" && status !== "completed" && !cancelled)) && (
            <div className="row no-print" style={{ gap: 8, marginTop: 6, flexWrap: "wrap" }} data-testid="iv-level">
              {iv.level && <Badge tone="violet">{LEVEL_LABEL[iv.level] ?? iv.level}</Badge>}
              {canSchedule && iv.scorecard_origin === "generated" && status !== "completed" && !cancelled && (
                <button className="btn btn-sm" disabled={drawing} onClick={() => void newQuestions()} data-testid="iv-new-questions">
                  {drawing ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} New questions
                </button>
              )}
              {canEditScorecard && iv.scorecard_origin === "generated" && status !== "completed" && !cancelled && (
                <Link className="btn btn-sm btn-ghost" to={`/scorecards/${iv.template_id}`}>
                  <Pencil size={14} /> Edit questions
                </Link>
              )}
            </div>
          )}
        </div>
        <div className="row">
          <span className="dim">{saved ? "Saved" : "Saving…"}</span>
          <div className="row" style={{ gap: 10 }}>
            <ScoreRing value={result.total} size={54} label="Total out of 100" />
            <Badge tone={decisionTone(result.decision === "Incomplete" ? null : result.decision)}>{result.decision}</Badge>
          </div>
          {status === "cancelled" ? (
            <Badge tone="dim">Cancelled</Badge>
          ) : status !== "completed" ? (
            <button
              className="btn btn-primary no-print"
              disabled={finishing}
              onClick={async () => {
                setFinishing(true);
                window.clearTimeout(saveTimer.current);
                const ok = await persist(scores, notes, "completed");
                setFinishing(false);
                if (ok) {
                  setStatus("completed");
                  toast("Interview marked complete");
                }
              }}
            >
              <CheckCircle2 size={16} /> {finishing ? "Saving…" : "Finish interview"}
            </button>
          ) : (
            <Badge tone="good">Completed</Badge>
          )}
        </div>
      </div>

      {status === "scheduled" && (
        <div className="callout t-info no-print" style={{ marginBottom: 14 }}>
          <b>Booked{iv.scheduled_at ? ` for ${fmtDateTime(iv.scheduled_at)}` : ""}.</b>
        </div>
      )}
      {status === "cancelled" && (
        <div className="callout t-warn" style={{ marginBottom: 14 }}>
          <b>This interview was cancelled.</b>
          {iv.cancel_reason ?? ""}
        </div>
      )}
      <div className="tabs no-print" role="tablist">
        {t.parts.map((p) => {
          const done = p.questions.filter((q) => scores[q.code]?.score).length;
          return (
            <button key={p.code} role="tab" aria-selected={tab === p.code} onClick={() => setTab(p.code)}>
              {p.code} · {p.title.replace(/^Part [A-Z] — /, "")}{" "}
              <span className="dim">
                {done}/{p.questions.length}
              </span>
            </button>
          );
        })}
        <button role="tab" aria-selected={tab === "summary"} onClick={() => setTab("summary")}>
          <ListChecks size={14} style={{ verticalAlign: -2 }} /> Summary
        </button>
        {!!t.handouts?.length && (
          <button role="tab" aria-selected={tab === "handouts"} onClick={() => setTab("handouts")}>
            Handouts
          </button>
        )}
        <button role="tab" aria-selected={tab === "guide"} onClick={() => setTab("guide")}>
          <BookOpen size={14} style={{ verticalAlign: -2 }} /> Guide
        </button>
      </div>

      {part && (
        <>
          <div className="row-between" style={{ marginBottom: 12 }}>
            <div>
              <h2>{part.title}</h2>
              <div className="dim">
                {part.tests} · about {part.minutes} min · worth {part.points} points
              </div>
            </div>
            <label className="check" style={{ alignItems: "center" }}>
              <input type="checkbox" checked={starOnly} onChange={(e) => setStarOnly(e.target.checked)} /> Short on time: ★ questions only
            </label>
          </div>
          {part.intro && <div className="callout t-info pre" style={{ marginBottom: 12 }}>{part.intro}</div>}
          {qs.map((q) => (
            <ScorecardQuestionCard
              key={q.code}
              q={q}
              s={scores[q.code]}
              scale={t.scoringScale}
              onChange={(p) => update(q.code, p)}
              extra={aiOn && status !== "cancelled" ? <SuggestFollowUps q={q} s={scores[q.code]} interviewId={iv.id} candidateId={iv.candidate_id} /> : null}
            />
          ))}
          <div className="row-between" style={{ marginTop: 14 }}>
            <span />
            <button
              className="btn btn-primary"
              onClick={() => {
                const i = t.parts.findIndex((p) => p.code === tab);
                setTab(t.parts[i + 1]?.code ?? "summary");
                window.scrollTo({ top: 0 });
              }}
            >
              Next part
            </button>
          </div>
        </>
      )}

      {tab === "summary" && (
        <div className="grid grid-side">
          <div className="stack">
            <div className="card">
              <div className="card-head">
                <h2>Score summary</h2>
                <button className="btn btn-sm no-print" onClick={() => window.print()}>
                  <Printer size={14} /> Print
                </button>
              </div>
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Part</th>
                    <th className="num">Scored</th>
                    <th className="num">Raw</th>
                    <th className="num">Points</th>
                  </tr>
                </thead>
                <tbody>
                  {result.parts.map((p) => (
                    <tr key={p.code}>
                      <td>
                        {p.code} — {p.title.replace(/^Part [A-Z] — /, "")}
                      </td>
                      <td className="num tabular">
                        {p.answered}/{p.total}
                      </td>
                      <td className="num tabular">
                        {p.raw}/{p.max || "—"}
                      </td>
                      <td className="num tabular">
                        <b>{p.points ?? "—"}</b> / {p.weight}
                      </td>
                    </tr>
                  ))}
                  <tr>
                    <td>
                      <b>Total</b>
                    </td>
                    <td />
                    <td />
                    <td className="num tabular">
                      <b>{result.total ?? "—"}</b> / 100
                    </td>
                  </tr>
                </tbody>
              </table>
              <div className="card-body">
                <div className="row">
                  <Badge tone={decisionTone(result.decision === "Incomplete" ? null : result.decision)}>{result.decision}</Badge>
                  {result.decisionNote && <span className="muted">{result.decisionNote}</span>}
                </div>
                {!result.complete && <div className="dim" style={{ marginTop: 8 }}>Score each part to get a decision.</div>}
                {result.knockouts.length > 0 && (
                  <div className="callout t-bad" style={{ marginTop: 12 }}>
                    <b>Knock-out</b>
                    {result.knockouts.map((k) => (
                      <div key={k.code}>
                        {k.code} {k.title}: {k.rule}
                      </div>
                    ))}
                  </div>
                )}
                <div className="dim" style={{ marginTop: 10 }}>
                  Rules: {t.decisionRules.map((r) => `${r.decision} ${r.min > 0 ? `from ${r.min}` : "below that"}`).join(" · ")}. {t.knockoutRule}
                </div>
              </div>
            </div>
            <div className="card card-pad">
              <h3 style={{ marginBottom: 8 }}>Overall notes</h3>
              <textarea
                className="textarea"
                rows={6}
                value={notes}
                readOnly={cancelled || finished}
                onChange={(e) => {
                  notesDirty.current = true;
                  setNotes(e.target.value);
                  schedule(scores, e.target.value);
                }}
                placeholder="Strengths, concerns, what to check with references…"
              />
            </div>
            <AskedInInterview candidateId={iv.candidate_id} interviewId={iv.id} />
            {/* scores from interviewers sent a link (22 Nov 2026) */}
            <InterviewerLinksList interviewId={iv.id} canShare={false} heading="Other interviewers" />
          </div>
          <div className="card card-pad">
            <h3 style={{ marginBottom: 8 }}>Consistency checks</h3>
            {result.consistency.map((c, i) => (
              <div key={i} className="lookfor" style={{ display: "block", borderColor: c.flag ? "var(--bad-bd)" : undefined, background: c.flag ? "var(--bad-bg)" : undefined }}>
                <div>
                  <b>{c.claim}</b>
                </div>
                <div className="muted">→ {c.checkIn}</div>
                <div className="dim" style={{ marginTop: 4 }}>
                  {c.flag ? (
                    <span style={{ color: "var(--bad-fg)" }}>
                      <Flag size={12} /> Doesn't hold up:{" "}
                    </span>
                  ) : null}
                  {c.detail}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "handouts" && (
        <div className="stack">
          <div className="callout t-info no-print">Hand these to the candidate. Never show the answer keys.</div>
          {t.handouts?.map((h, i) => (
            <div className="card card-pad" key={i} style={{ breakInside: "avoid" }}>
              <h2 style={{ marginBottom: 10 }}>{h.title}</h2>
              <Markdown text={h.body} />
            </div>
          ))}
          <button className="btn no-print" style={{ alignSelf: "flex-start" }} onClick={() => window.print()}>
            <Printer size={16} /> Print handouts
          </button>
        </div>
      )}

      {tab === "guide" && (
        <div className="grid grid-2">
          <div className="card card-pad">
            <h3 style={{ marginBottom: 8 }}>How to run this interview</h3>
            <ul style={{ paddingLeft: 18, margin: 0, display: "grid", gap: 6 }}>
              {t.howToRun.map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ul>
            {t.shortOnTime && <div className="callout t-warn" style={{ marginTop: 12 }}>{t.shortOnTime}</div>}
          </div>
          <div className="stack">
            <div className="card card-pad">
              <h3 style={{ marginBottom: 8 }}>Scoring scale</h3>
              {t.scoringScale.map((s) => (
                <div key={s.score} className="row" style={{ alignItems: "flex-start", marginBottom: 6, flexWrap: "nowrap" }}>
                  <b style={{ width: 20 }}>{s.score}</b>
                  <span className="muted">{s.meaning}</span>
                </div>
              ))}
            </div>
            <div className="card card-pad">
              <h3 style={{ marginBottom: 8 }}>Neutral probes</h3>
              <ul style={{ paddingLeft: 18, margin: 0 }}>
                {t.probingGuide.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </div>
          </div>
          {!!t.questionBank?.length && (
            <div className="card card-pad" style={{ gridColumn: "1 / -1" }}>
              <h3 style={{ marginBottom: 8 }}>Extra questions you can draw on</h3>
              {t.questionBank.map((c) => (
                <details key={c.category} style={{ marginBottom: 6 }}>
                  <summary style={{ cursor: "pointer", fontWeight: 600 }}>
                    {c.category} <span className="dim">({c.questions.length})</span>
                  </summary>
                  <ol style={{ paddingLeft: 22 }}>
                    {c.questions.map((q, i) =>
                      typeof q === "string" ? (
                        <li key={i}>{q}</li>
                      ) : (
                        <li key={i}>
                          {q.q}
                          {q.followUps && (
                            <ul className="muted">
                              {q.followUps.map((f, j) => (
                                <li key={j}>{f}</li>
                              ))}
                            </ul>
                          )}
                          {q.note && <div className="dim">{q.note}</div>}
                        </li>
                      ),
                    )}
                  </ol>
                </details>
              ))}
            </div>
          )}
        </div>
      )}

      {/* the candidate's questions to ask: reachable from every part without scrolling */}
      {!cancelled && (
        <button className="btn btn-primary cq-fab no-print" onClick={() => setAsking((v) => !v)} aria-expanded={asking} data-testid="cq-open">
          <MessageSquarePlus size={16} /> Questions to ask
          <QuestionCount candidateId={iv.candidate_id} />
        </button>
      )}
      {asking && (
        <aside className="cq-drawer no-print" aria-label="Questions to ask" data-testid="cq-drawer">
          <div className="row-between cq-drawer-head">
            <h3>Questions to ask</h3>
            <button className="icon-btn" onClick={() => setAsking(false)} aria-label="Close">
              <X size={18} />
            </button>
          </div>
          <div className="cq-drawer-body">
            <CandidateQuestions candidateId={iv.candidate_id} interviewId={iv.id} readOnly={finished} />
          </div>
        </aside>
      )}
    </div>
  );
}

/** How many of the candidate's questions are still to ask, on the button that opens them. */
function QuestionCount({ candidateId }: { candidateId: number }) {
  const { data } = useCandidateQuestions(candidateId);
  const left = data?.questions.filter((x) => !x.asked_at).length ?? 0;
  return left ? <span className="cq-count">{left}</span> : null;
}

/** The extra questions asked in this interview, with what they said, on the summary (and its printout). */
function AskedInInterview({ candidateId, interviewId }: { candidateId: number; interviewId: number }) {
  const { data } = useCandidateQuestions(candidateId);
  const asked = data?.questions.filter((x) => x.asked_in === interviewId) ?? [];
  if (!asked.length) return null;
  return (
    <div className="card card-pad" data-testid="asked-in-interview">
      <h3 style={{ marginBottom: 8 }}>Extra questions asked</h3>
      <ol className="cq-list">
        {asked.map((x) => (
          <li key={x.id}>
            <div className="cq-text">{x.text}</div>
            {x.answer && <div className="cq-answer-text">{x.answer}</div>}
          </li>
        ))}
      </ol>
    </div>
  );
}

type FollowUp = { question: string; checks: string };

/** "Suggest follow-ups": the AI's follow-ups for this question from what's been heard and noted so far. */
function SuggestFollowUps({ q, s, interviewId, candidateId }: { q: InterviewQuestion; s?: QuestionScore; interviewId: number; candidateId: number }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState<FollowUp[] | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const ask = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ followUps: FollowUp[] }>(`/api/interviews/${interviewId}/followups`, { code: q.code, current: s ?? {} });
      setList(r.followUps);
      setAdded([]);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const add = async (f: FollowUp) => {
    try {
      await addQuestions(candidateId, [f.question], "ai");
      setAdded((a) => [...a, f.question]);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div>
        <button className="btn btn-sm btn-ghost" onClick={() => void ask()} disabled={busy} data-testid="suggest-followups">
          <Sparkles size={14} /> {busy ? "Thinking…" : list ? "Suggest others" : "Suggest follow-ups"}
        </button>
      </div>
      {list && (
        <ul className="cq-suggest" data-testid="followup-list">
          {list.map((f) => (
            <li key={f.question}>
              <div>
                {f.question}
                <div className="dim">{f.checks}</div>
              </div>
              {added.includes(f.question) ? (
                <Badge tone="good">Added</Badge>
              ) : (
                <button className="btn btn-sm" onClick={() => void add(f)} aria-label="Add to questions to ask">
                  <Plus size={14} /> Add
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

