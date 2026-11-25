import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ArrowLeft,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Sparkles,
  Printer,
  ShieldAlert,
  Info,
  PhoneCall,
  Loader2,
  RotateCcw,
  RefreshCw,
  BadgeCheck,
  Copy,
  MessageCircle,
  Mail,
  History,
  Eye,
  Laptop,
  MessagesSquare,
  Clock,
  X,
  ListPlus,
} from "lucide-react";
import { openedFrom, openings } from "@shared/integrity";
import { useAuth } from "../auth";
import type { AiReport, AttemptResult, CompetencyResult } from "@shared/assess";
import { stageLabel } from "@shared/stages";
import { api, fmtDateTime } from "../api";
import { Badge, Field, Loading, Modal, ScoreRing, copyText, useLoad, useToast, type Tone } from "../ui";
import { Sheet, formatResult } from "../components/Sheet";
import { readAnswer } from "@shared/sheet";
import { EVENT_LABELS } from "../test/guard";
import { RecBadge } from "../components/reviewBits";
import { inviteMessage, inviteSubject, testLink, usePublicUrl, waNumber } from "../components/IssueTest";
import { addQuestions } from "../components/CandidateQuestions";
import "../styles/review.css";
import { RankCompare, type RankReview as RankData } from "../components/RankView";
import { SA_TZ } from "@shared/sa-time";
import { countOf } from "@shared/words";

type AiSuggestion = { marks: number; reasoning: string; concerns: string[]; lookForsFound: number[]; knockout: boolean; at?: string };
type Manual = { marks: number; lookForsHit?: number[]; knockout?: boolean; note?: string; by?: number; at?: string; source?: "ai" | "staff"; ai?: AiSuggestion };

type ReviewItem = {
  idx: number;
  key: string;
  section: string;
  type: string;
  topic: string;
  competency: string | null;
  prompt: string;
  marks: number;
  options?: { text: string; correct?: boolean; knockout?: boolean; why?: string; i: number }[];
  rank?: RankData;
  parts?: { label: string; unit?: string }[];
  sheet?: { headers: string[]; rows: (string | number | null)[][] };
  modelAnswer?: string;
  lookFors?: string[];
  redFlags?: string[];
  knockoutRule?: string;
  bluff?: boolean;
  expected?: unknown[];
  references?: { reference: string; value: unknown }[];
  answer: {
    response: { choice?: number; choices?: number[]; values?: string[]; text?: string; order?: number[] } | null;
    keystrokes: number;
    pasted_chars: number;
    time_spent_ms: number;
    max_idle_ms?: number;
    flagged: boolean;
  } | null;
  marking: {
    auto?: { marks: number; max: number; correct?: boolean; knockout?: boolean; note?: string; agreement?: number; parts?: { ok: boolean; expected?: unknown; got?: unknown; note?: string }[] } | null;
    manual?: Manual;
  } | null;
};

type FullReport = AiReport & { unverifiedPoints?: number };
type StoredReport = (FullReport & { previous?: FullReport }) | { error: string; at: string; previous?: FullReport } | { skipped: string; at: string } | null;
type ReviewState = {
  status: "none" | "ai_pending" | "ai_marked" | "ai_failed" | "confirmed";
  report: StoredReport;
  outcome: "passed" | "unsuccessful" | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  note: string | null;
  recommendation: string | null;
  suggestedOutcome: "passed" | "unsuccessful" | null;
  pendingWritten: number;
  canUndo: boolean;
  autoMarkOnSubmit: boolean;
  history: { at: string; action: string; detail: Record<string, unknown> | null; who: string | null }[];
  /** questions to ask about at the interview: three they got right, then HR's own choice */
  interviewCheck: number[];
  /** marked again under fairer rules (21 Oct 2026): the score before and after */
  remarked: { at: string; before: number | null; after: number | null } | null;
};

type Review = {
  attempt: {
    id: number;
    code: string;
    mode: string;
    status: string;
    candidateId: number;
    candidate: string;
    firstName: string;
    phone: string | null;
    email: string | null;
    role: string;
    startedAt: string;
    deadlineAt: string;
    submittedAt: string;
    submitReason: string;
    durationMin: number;
    clientInfo: Record<string, unknown> | null;
    shortfall?: string[];
    template: { id: number; title: string } | null;
    vacancy: { id: number; title: string } | null;
    retakeOf: number | null;
    retakes: { id: number; code: string; status: string; created_at: string; submitted_at: string | null }[];
    integrityCheck: IntegrityCheck | null;
    deviceAllowedUntil: string | null;
    waiting: boolean;
    waitHours: number;
  };
  review: ReviewState;
  items: ReviewItem[];
  result: AttemptResult | null;
  events: { at: string; kind: string; severity: string; detail: Record<string, unknown> | null }[];
  aiEnabled: boolean;
};

type IntegrityCheck = { kind: string; q: number; chars: number; how: string; at: string; decision?: "disqualified" | "cleared"; byName?: string; decidedAt?: string; note?: string | null };

const REASON: Record<string, string> = {
  candidate: "Submitted by the candidate",
  time: "Submitted automatically when time ran out",
  violations: "Submitted automatically after too many warnings",
  admin: "Closed by staff",
  flagged: "Ended: text appeared in an answer without being typed",
};

const isWritten = (it: { type: string }) => it.type === "short" || it.type === "long";
const hasText = (it: ReviewItem) => !!it.answer?.response?.text?.trim();
const fullReport = (r: StoredReport): FullReport | null => (r && "summary" in r ? r : null);
const pctTone = (p: number | null) => (p == null ? "" : p >= 65 ? "rv-good" : p >= 45 ? "rv-warn" : "rv-bad");

export function AttemptReview() {
  const { id } = useParams();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.get<Review>(`/api/attempts/${id}`), [id]);
  const [filter, setFilterNow] = useState<"all" | "mark" | "ai" | "wrong" | "knock">("all");
  // opens on what still needs doing (answers to mark, then AI marks to check), so nobody scrolls through all forty
  // questions to find them; once someone picks a tab, that's theirs (the owner, 15 Oct 2026: less scrolling)
  const picked = useRef(false);
  const setFilter = (f: typeof filter) => {
    picked.current = true;
    setFilterNow(f);
  };
  useEffect(() => {
    if (!data || picked.current || data.review.status === "confirmed") return;
    const written = data.items.filter((it) => isWritten(it) && hasText(it));
    if (written.some((it) => !it.marking?.manual)) setFilterNow("mark");
    else if (written.some((it) => it.marking?.manual?.source === "ai")) setFilterNow("ai");
    else setFilterNow("all");
  }, [data]);
  const toAnswers = (f: typeof filter) => {
    setFilter(f);
    requestAnimationFrame(() => document.getElementById("answers")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };
  const [dialog, setDialog] = useState<"confirm" | "undo" | "retake" | null>(null);
  const [askedNow, setAsked] = useState<number[] | null>(null);
  useEffect(() => setAsked(null), [data]);
  const [busy, setBusy] = useState(false);

  // while the AI works, check back every few seconds
  const pending = data?.review.status === "ai_pending" && data.aiEnabled;
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(reload, 8000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);

  const items = useMemo(() => {
    if (!data) return [];
    return data.items.filter((it) => {
      const written = isWritten(it);
      if (filter === "mark") return written && !it.marking?.manual && hasText(it);
      if (filter === "ai") return written && it.marking?.manual?.source === "ai";
      if (filter === "wrong") return !written && it.marking?.auto && !it.marking.auto.correct;
      if (filter === "knock") return it.marking?.auto?.knockout || it.marking?.manual?.knockout;
      return true;
    });
  }, [data, filter]);

  if (error)
    return (
      <div className="content">
        <div className="callout t-bad">{error}</div>
      </div>
    );
  if (!data) return <Loading />;
  const a = data.attempt;
  const r = data.result;
  const rv = data.review;
  const asked = askedNow ?? rv.interviewCheck;
  const report = fullReport(rv.report) ?? (rv.report && "previous" in rv.report ? rv.report.previous ?? null : null);
  const submitted = a.status === "submitted";
  const toMark = data.items.filter((it) => isWritten(it) && !it.marking?.manual && hasText(it)).length;
  const aiToCheck = data.items.filter((it) => it.marking?.manual?.source === "ai").length;
  // warnings: the text that wasn't typed has its own banner
  const majors = data.events.filter((e) => e.severity === "major" && e.kind !== "text_injected");
  const competencies = (r?.competencies ?? []).filter((c) => c.max > 0);
  const flagOpen = !!a.integrityCheck && !a.integrityCheck.decision;
  const toggleAsk = async (idx: number, on: boolean) => {
    try {
      const r = await api.put<{ interviewCheck: number[] }>(`/api/attempts/${a.id}/interview-check`, { idx, on });
      setAsked(r.interviewCheck);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const from = openedFrom(data.events);
  const opened = new Map(openings(data.events).map((o) => [`${o.at}|${o.kind}`, o]));
  const extensions = Array.from(new Set(data.events.filter((e) => e.kind === "extension_found").map((e) => String(e.detail?.name ?? "")).filter(Boolean)));
  const afterAway = new Map(
    data.events.filter((e) => e.kind === "answered_after_away" && typeof e.detail?.q === "number").map((e) => [Number(e.detail!.q) - 1, Number(e.detail!.awaySeconds ?? 0)]),
  );

  const retryAi = async () => {
    setBusy(true);
    try {
      await api.post(`/api/attempts/${a.id}/ai-review`);
      toast("AI review queued");
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="content">
      <Link to={`/candidates/${a.candidateId}`} className="btn btn-ghost btn-sm no-print" style={{ marginBottom: 10 }}>
        <ArrowLeft size={15} /> {a.candidate}
      </Link>
      <div className="page-head">
        <div>
          <h1>Assessment results — {a.candidate}</h1>
          <div className="sub">
            {a.role} · {a.mode === "remote" ? "Remote (unsupervised)" : "At office"} · code <span className="kbd">{a.code}</span>
            {a.template ? (
              <>
                {" "}
                · template <Link to={`/assessments/templates/${a.template.id}`}>{a.template.title}</Link>
              </>
            ) : null}
            {a.retakeOf ? (
              <>
                {" "}
                · retake of <Link to={`/tests/${a.retakeOf}`}>assessment #{a.retakeOf}</Link>
              </>
            ) : null}
          </div>
        </div>
        <div className="row no-print">
          {a.status === "in_progress" && (
            <Link to={`/tests/${a.id}/live`} className="btn btn-primary">
              <Eye size={16} /> Watch live
            </Link>
          )}
          {a.status === "in_progress" && (
            <button
              className="btn btn-danger"
              disabled={busy}
              onClick={async () => {
                if (!confirm("Close this assessment now? The candidate's saved answers will be marked.")) return;
                setBusy(true);
                try {
                  await api.post(`/api/attempts/${a.id}/force-submit`);
                  toast("Assessment closed");
                  reload();
                } catch (e) {
                  toast((e as Error).message, true);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Close assessment now
            </button>
          )}
          {submitted && (
            <button className="btn" onClick={() => setDialog("retake")}>
              <RotateCcw size={16} /> Authorise retake
            </button>
          )}
          <button className="btn" onClick={() => window.print()}>
            <Printer size={16} /> Print
          </button>
          {submitted && rv.status !== "confirmed" && (
            <button
              className="btn btn-primary"
              onClick={() => setDialog("confirm")}
              disabled={rv.pendingWritten > 0 || flagOpen}
              title={flagOpen ? "Check the flagged answer first" : rv.pendingWritten > 0 ? `Mark ${countOf(rv.pendingWritten, "written answer")} first` : undefined}
            >
              <BadgeCheck size={16} /> Confirm result
            </button>
          )}
        </div>
      </div>

      {a.status === "in_progress" && (
        <div className="callout t-violet" style={{ marginBottom: 16 }}>
          {a.waiting ? `Time is up. Waiting up to ${a.waitHours} hours for answers kept on the candidate's device.` : "Still in progress."}
        </div>
      )}
      {a.integrityCheck && <FlagBanner attemptId={a.id} check={a.integrityCheck} onDone={reload} />}
      {rv.remarked && rv.remarked.before !== rv.remarked.after && (
        <div className="callout t-info" style={{ marginBottom: 16 }}>
          Re-marked on {fmtDateTime(rv.remarked.at)}, now that working typed in a calculation counts and spreadsheet answers ignore capitals:
          was {rv.remarked.before ?? "—"}%, now {rv.remarked.after ?? "—"}%.{rv.status === "confirmed" ? " The confirmed outcome stays as decided." : ""}
        </div>
      )}
      {submitted && <ReviewBanner data={data} busy={busy} onRetry={retryAi} onUndo={() => setDialog("undo")} />}
      {a.shortfall && <div className="callout t-warn" style={{ marginBottom: 16 }}>The question bank was short when this assessment was drawn: {a.shortfall.join("; ")}.</div>}
      {a.retakes.length > 0 && (
        <div className="callout t-info" style={{ marginBottom: 16 }}>
          <b>Retake authorised</b>
          {a.retakes.map((t) => (
            <div key={t.id}>
              {t.status === "submitted" || t.status === "in_progress" ? <Link to={`/tests/${t.id}`}>Test #{t.id}</Link> : `Code ${t.code}`} · {t.status.replace("_", " ")} ·{" "}
              {fmtDateTime(t.submitted_at ?? t.created_at)}
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-side" style={{ marginBottom: 18 }}>
        <div className="card card-pad">
          <div className="row" style={{ gap: 20, alignItems: "center" }}>
            <ScoreRing value={r?.overall ?? null} size={96} label={`Overall score ${r?.overall ?? "not final"}`} />
            <div style={{ flex: 1, minWidth: 220 }}>
              <div className="rv-recs" style={{ marginBottom: 10 }}>
                {submitted && (
                  <span className="rv-rec">
                    Score band <RecBadge id={rv.recommendation} />
                  </span>
                )}
                {report && (
                  <span className="rv-rec">
                    <RecBadge id={report.recommendation} ai />
                  </span>
                )}
                {rv.status === "confirmed" && rv.outcome && <Badge tone={rv.outcome === "passed" ? "good" : "bad"}>HR: {rv.outcome === "passed" ? "Passed" : "Unsuccessful"}</Badge>}
                {toMark > 0 && (
                  <button type="button" className="badge t-warn rv-jump" onClick={() => toAnswers("mark")}>
                    {countOf(toMark, "written answer")} to mark
                  </button>
                )}
                {aiToCheck > 0 && (
                  <button type="button" className="badge t-violet rv-jump" onClick={() => toAnswers("ai")}>
                    {countOf(aiToCheck, "AI mark")} to check
                  </button>
                )}
              </div>
              <div className="rv-bars">
                {r?.sections.map((s) => (
                  <div key={s.section}>
                    <div className="rv-bar-head">
                      <span>
                        {s.title} <span className="dim">· {s.weight}% of score</span>
                      </span>
                      <span className="tabular">
                        {s.pct == null ? "—" : `${s.pct}%`} <span className="dim">({Math.round(s.earned * 10) / 10}/{s.max})</span>
                      </span>
                    </div>
                    <div className="progress" role="img" aria-label={`${s.title} ${s.pct ?? 0}%`}>
                      <i style={{ width: `${s.pct ?? 0}%`, background: s.section === "scenario" ? "var(--leaf)" : undefined }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
          {!!r?.knockouts.length && (
            <div className="callout t-bad" style={{ marginTop: 14 }}>
              <b>Knock-out triggered</b>
              {r.knockouts.map((k) => (
                <div key={k.qidx}>
                  Q{k.qidx + 1}: {k.reason}
                </div>
              ))}
            </div>
          )}
          <div className="dim" style={{ marginTop: 12 }}>
            {REASON[a.submitReason] ?? ""} {a.submittedAt ? `· ${fmtDateTime(a.submittedAt)}` : ""} · {r?.answered ?? 0}/{r?.total ?? 0} answered
          </div>
        </div>

        <div className="card card-pad">
          <div className="row" style={{ marginBottom: 8 }}>
            <ShieldAlert size={18} color={majors.length ? "var(--bad-fg)" : "var(--good-fg)"} />
            <h3>Integrity</h3>
          </div>
          {majors.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>No warnings.</p>
          ) : (
            <p style={{ margin: 0 }}>
              <b>{majors.length}</b> {majors.length === 1 ? "warning" : "warnings"}.
            </p>
          )}
          {(from.devices > 1 || from.networks > 1) && (
            <div className="row" style={{ gap: 6, marginTop: 8 }}>
              {from.devices > 1 && (
                <Badge tone="bad">
                  <Laptop size={12} /> Opened on {from.devices} devices
                </Badge>
              )}
              {from.networks > 1 && <Badge tone="warn">{from.networks} networks</Badge>}
            </div>
          )}
          {extensions.length > 0 && (
            <div className="callout t-warn" style={{ marginTop: 8 }}>
              Browser extensions on the page: {extensions.join(", ")}
            </div>
          )}
          <div className="dim" style={{ marginTop: 8 }}>
            {r?.integrity.pastedChars ? `${r.integrity.pastedChars} characters appeared faster than typing. ` : ""}
            {r?.integrity.offlineSeconds ? `Offline for ${Math.round(r.integrity.offlineSeconds / 60)} min. ` : ""}
          </div>
          <details style={{ marginTop: 10 }}>
            <summary className="dim" style={{ cursor: "pointer" }}>
              Timeline ({data.events.length})
            </summary>
            <div style={{ maxHeight: 260, overflow: "auto", marginTop: 8 }}>
              {data.events.map((e, i) => {
                const o = opened.get(`${e.at}|${e.kind}`);
                return (
                  <div key={i} className="row" style={{ fontSize: 12.5, gap: 8, padding: "3px 0", alignItems: "baseline" }}>
                    <span className="tabular dim" style={{ width: 54 }}>
                      {new Date(e.at).toLocaleTimeString("en-ZA", { timeZone: SA_TZ, hour: "2-digit", minute: "2-digit" })}
                    </span>
                    <Badge tone={e.severity === "major" ? "bad" : e.severity === "minor" ? "warn" : "dim"}>{e.severity}</Badge>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      {EVENT_LABELS[e.kind.replace(/^repeat_/, "")] ?? e.kind}
                      {typeof e.detail?.seconds === "number" ? ` (${e.detail.seconds}s)` : ""}
                      {e.kind === "answered_after_away" ? ` (question ${e.detail?.q}, ${e.detail?.after}s after ${e.detail?.awaySeconds}s away)` : ""}
                      {e.kind === "extension_found" && e.detail?.name ? `: ${e.detail.name}` : ""}
                      {e.kind === "notice" && e.detail?.text ? `: “${e.detail.text}”` : ""}
                      {e.kind === "time_added" ? ` (${e.detail?.minutes} min)` : ""}
                      {e.kind === "second_window" && e.detail?.counted === false ? " (its first window had closed: not counted)" : ""}
                      {e.kind === "second_window" && e.detail?.pending ? " (to be counted once the first window shows it is open)" : ""}
                      {o && (o.device || o.ip) ? (
                        <span className="dim">
                          {" "}
                          · {[o.device, o.ip].filter(Boolean).join(" · ")}
                        </span>
                      ) : null}
                      {o?.otherDevice ? (
                        <>
                          {" "}
                          <Badge tone="bad">Different device</Badge>
                        </>
                      ) : null}
                      {o?.otherNetwork ? (
                        <>
                          {" "}
                          <Badge tone="warn">Different network</Badge>
                        </>
                      ) : null}
                    </span>
                  </div>
                );
              })}
            </div>
          </details>
          {a.mode === "remote" && submitted && !report && <FollowUps items={data.items} />}
        </div>
      </div>

      {asked.length > 0 && <InterviewCheck attemptId={a.id} items={data.items.filter((it) => asked.includes(it.idx))} onRemove={(idx) => void toggleAsk(idx, false)} />}
      {competencies.length > 0 && <CompetencyCard competencies={competencies} notes={report?.competencyNotes ?? []} />}
      {report && <AiReportCard report={report} stale={!!(rv.report && "error" in rv.report)} candidateId={a.candidateId} />}

      <div className="tabs no-print" role="tablist" aria-label="Show questions" id="answers" style={{ scrollMarginTop: 76 }}>
        {(
          [
            ["all", `All questions (${data.items.length})`],
            ["mark", `To mark (${toMark})`],
            ["ai", `AI marks to check (${aiToCheck})`],
            ["wrong", "Wrong answers"],
            ["knock", "Knock-outs"],
          ] as const
        ).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={filter === k} onClick={() => setFilter(k)}>
            {label}
          </button>
        ))}
      </div>

      {items.map((it) => (
        <QuestionReview
          key={`${it.idx}-${it.marking?.manual?.at ?? ""}-${it.marking?.manual?.source ?? ""}`}
          item={it}
          attemptId={a.id}
          aiEnabled={data.aiEnabled}
          onMarked={reload}
          afterAway={afterAway.get(it.idx)}
          flagged={a.integrityCheck && a.integrityCheck.q === it.idx + 1 ? a.integrityCheck : null}
          asked={submitted ? asked.includes(it.idx) : undefined}
          onAsk={(on) => void toggleAsk(it.idx, on)}
        />
      ))}
      {!items.length && <div className="empty muted">{filter === "mark" ? "Every written answer has a mark." : filter === "ai" ? "No provisional AI marks left to check." : "Nothing in this view."}</div>}

      {rv.history.length > 0 && <HistoryCard history={rv.history} />}

      {dialog === "confirm" && <ConfirmModal data={data} onClose={() => setDialog(null)} onDone={reload} />}
      {dialog === "undo" && <UndoModal attemptId={a.id} outcome={rv.outcome} onClose={() => setDialog(null)} onDone={reload} />}
      {dialog === "retake" && <RetakeModal data={data} onClose={() => setDialog(null)} onDone={reload} />}
    </div>
  );
}

// ---------------------------------------------------------------- text that wasn't typed, and the interview check

/** Text went into an answer without being typed: the test ended there. HR looks at the answer, then decides. */
function FlagBanner({ attemptId, check, onDone }: { attemptId: number; check: IntegrityCheck; onDone: () => void }) {
  const toast = useToast();
  const [ask, setAsk] = useState<null | "disqualify" | "clear">(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const what = `Question ${check.q}: ${check.chars} characters appeared without being typed${check.how === "fast" ? ", faster than anyone types" : ""}.`;
  if (check.decision)
    return (
      <div className={`callout ${check.decision === "disqualified" ? "t-bad" : "t-info"}`} style={{ marginBottom: 16 }}>
        <span style={{ fontWeight: 700 }}>{check.decision === "disqualified" ? "Disqualified." : "Checked: not cheating."}</span> {what}
        {check.byName ? ` ${check.byName}, ${fmtDateTime(check.decidedAt ?? null)}.` : ""}
        {check.note ? ` “${check.note}”` : ""}
      </div>
    );
  const decide = async (decision: "disqualify" | "clear") => {
    setBusy(true);
    try {
      await api.post(`/api/attempts/${attemptId}/integrity`, { decision, note: note.trim() || undefined });
      toast(decision === "disqualify" ? "Disqualified" : "Marked as not cheating");
      setAsk(null);
      onDone();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Banner
        tone="bad"
        icon={<ShieldAlert size={20} />}
        actions={
          <>
            <button className="btn btn-sm" onClick={() => document.getElementById(`q-${check.q - 1}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
              See the answer
            </button>
            <button className="btn btn-sm" onClick={() => setAsk("clear")}>
              Not cheating
            </button>
            <button className="btn btn-sm btn-danger" onClick={() => setAsk("disqualify")}>
              Disqualify
            </button>
          </>
        }
      >
        <b>Check before deciding.</b> {what} The test ended there.
      </Banner>
      {ask && (
        <Modal
          title={ask === "disqualify" ? "Disqualify this candidate?" : "Not cheating?"}
          onClose={() => setAsk(null)}
          footer={
            <>
              <button className="btn" onClick={() => setAsk(null)}>
                Cancel
              </button>
              <button className={`btn ${ask === "disqualify" ? "btn-danger" : "btn-primary"}`} disabled={busy} onClick={() => void decide(ask)}>
                {ask === "disqualify" ? "Disqualify" : "Not cheating"}
              </button>
            </>
          }
        >
          <div className="stack">
            {ask === "disqualify" ? (
              <p style={{ margin: 0 }}>The result is confirmed as unsuccessful.</p>
            ) : (
              <p style={{ margin: 0 }}>Mark and confirm the result as usual. Authorise a retake if they should finish the test.</p>
            )}
            <Field label="Note (optional)">
              <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
            </Field>
          </div>
        </Modal>
      )}
    </>
  );
}

/** Questions to ask about at the interview: ask how they got there. Someone who had help can't explain it. */
function InterviewCheck({ attemptId, items, onRemove }: { attemptId: number; items: ReviewItem[]; onRemove: (idx: number) => void }) {
  return (
    <div className="card card-pad" style={{ marginBottom: 18 }}>
      <div className="row-between" style={{ marginBottom: 10 }}>
        <div className="row">
          <MessagesSquare size={18} color="var(--brand)" />
          <h3>Ask at the interview</h3>
        </div>
        <Link to={`/tests/${attemptId}/interview-sheet`} className="btn btn-sm no-print">
          <Printer size={14} /> Print for the interview
        </Link>
      </div>
      <ol className="stack" style={{ margin: 0, paddingLeft: 20, gap: 10 }}>
        {items.map((it) => {
          const resp = it.answer?.response;
          const answer =
            resp?.text?.trim() ||
            (resp?.values?.filter((v) => v?.trim()).join(" · ") ?? "") ||
            (it.type === "mcq" ? it.options?.find((o) => o.i === resp?.choice)?.text : "") ||
            (it.type === "multi" ? (it.options ?? []).filter((o) => resp?.choices?.includes(o.i)).map((o) => o.text).join("; ") : "");
          return (
            <li key={it.idx}>
              <div className="row-between" style={{ alignItems: "flex-start", gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <a href={`#q-${it.idx}`} onClick={(e) => { e.preventDefault(); document.getElementById(`q-${it.idx}`)?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>
                    Question {it.idx + 1}
                  </a>{" "}
                  <span className="dim">· {TYPE_TEXT[it.type] ?? it.type}</span>
                </div>
                <button className="icon-btn no-print" aria-label={`Don't ask about question ${it.idx + 1}`} title="Remove" onClick={() => onRemove(it.idx)}>
                  <X size={14} />
                </button>
              </div>
              <div className="clamp-2">{it.prompt}</div>
              {answer && <div className="dim clamp-2">Their answer: {answer}</div>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** "3 min 20 s", "45 s". */
function duration(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
}

// ---------------------------------------------------------------- banner

function Banner({ tone, icon, children, actions }: { tone: Tone; icon: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className={`callout t-${tone} rv-banner`} role="status">
      {icon}
      <div className="rv-banner-text">{children}</div>
      {actions && <div className="rv-banner-actions no-print">{actions}</div>}
    </div>
  );
}

/** Where the review stands and the one next step. "Confirm result" lives in the page header, so it isn't repeated here. */
function ReviewBanner({ data, busy, onRetry, onUndo }: { data: Review; busy: boolean; onRetry: () => void; onUndo: () => void }) {
  const rv = data.review;
  const rep = rv.report;
  const aiToCheck = data.items.filter((it) => it.marking?.manual?.source === "ai").length;
  const markFirst = rv.pendingWritten > 0 ? ` Mark the ${countOf(rv.pendingWritten, "remaining written answer")}, then confirm.` : "";

  if (rv.status === "confirmed")
    return (
      <Banner
        tone={rv.outcome === "passed" ? "good" : "bad"}
        icon={rv.outcome === "passed" ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
        actions={
          rv.canUndo && (
            <button className="btn btn-sm" onClick={onUndo}>
              Undo confirmation
            </button>
          )
        }
      >
        <b>Confirmed: {rv.outcome === "passed" ? "passed" : "unsuccessful"}</b> by {rv.confirmedBy ?? "staff"} on {fmtDateTime(rv.confirmedAt)}.
        {rv.note ? <> Note: “{rv.note}”</> : null}
      </Banner>
    );
  if (rv.status === "ai_failed")
    return (
      <Banner
        tone="bad"
        icon={<AlertTriangle size={18} />}
        actions={
          data.aiEnabled && (
            <button className="btn btn-sm" onClick={onRetry} disabled={busy}>
              <RefreshCw size={14} /> {busy ? "Queuing…" : "Retry AI review"}
            </button>
          )
        }
      >
        <b>AI review failed.</b> {rep && "error" in rep ? rep.error : ""} You can still mark the written answers yourself and confirm the result.
        {!data.aiEnabled && " AI is now off, so retrying isn't possible."}
      </Banner>
    );
  if (rv.status === "ai_pending")
    return data.aiEnabled ? (
      <Banner tone="violet" icon={<Loader2 size={18} className="rv-spin" />}>
        <b>AI marking in progress.</b> This usually takes a minute or two and the page updates by itself. You can mark answers meanwhile: your marks are never overwritten.
      </Banner>
    ) : (
      <Banner tone="info" icon={<Info size={18} />}>
        <b>Queued for AI marking, but AI is off.</b> Mark the written answers yourself, then confirm the result.
      </Banner>
    );
  if (rv.status === "ai_marked")
    return (
      <Banner tone="warn" icon={<Sparkles size={18} />}>
        <b>AI-marked: provisional, awaiting your confirmation.</b>{" "}
        {aiToCheck ? `Check the ${countOf(aiToCheck, "AI mark")} below (accept or change each), then press “Confirm result”.` : "Check the AI evaluation, then press “Confirm result”."} The AI's
        recommendation is a suggestion; you decide.{markFirst}
      </Banner>
    );
  // none
  if (rep && "skipped" in rep)
    return (
      <Banner tone="info" icon={<Info size={18} />}>
        <b>No answers were given</b>, so there was nothing for the AI to review. Confirm the result when you're ready.
      </Banner>
    );
  if (!data.aiEnabled)
    return (
      <Banner tone="info" icon={<Info size={18} />}>
        <b>AI is off: mark manually.</b> Mark the written answers below, then confirm the result.{" "}
        <Link to="/ai" className="no-print">
          How to switch AI on
        </Link>
      </Banner>
    );
  return (
    <Banner
      tone="info"
      icon={<Info size={18} />}
      actions={
        <button className="btn btn-sm" onClick={onRetry} disabled={busy}>
          <Sparkles size={14} /> {busy ? "Queuing…" : "Run AI review"}
        </button>
      }
    >
      <b>{rv.autoMarkOnSubmit ? "Not reviewed yet." : "AI first-marking is switched off."}</b> Mark the written answers yourself, or let the AI give provisional marks and an evaluation for you to check.{markFirst}
    </Banner>
  );
}

// ---------------------------------------------------------------- competency and AI report

function CompetencyCard({ competencies, notes }: { competencies: CompetencyResult[]; notes: { competency: string; note: string }[] }) {
  const byName = new Map(notes.map((n) => [n.competency, n.note]));
  return (
    <div className="card" style={{ marginBottom: 18 }}>
      <div className="card-head">
        <h2>Score by competency</h2>
      </div>
      <div className="card-body rv-bars">
        {competencies.map((c) => (
          <div key={c.competency}>
            <div className="rv-bar-head">
              <span>
                {c.competency} <span className="dim">· {countOf(c.questions, "question")}</span>
              </span>
              <span className="tabular">{c.pct == null ? "—" : `${c.pct}%`}</span>
            </div>
            <div className="progress" role="img" aria-label={`${c.competency} ${c.pct ?? 0}%`}>
              <i className={pctTone(c.pct)} style={{ width: `${c.pct ?? 0}%` }} />
            </div>
            {byName.get(c.competency) && (
              <div className="dim" style={{ marginTop: 3 }}>
                <Sparkles size={11} /> {byName.get(c.competency)}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function Points({ title, points, tone, empty }: { title: string; points: { point: string; evidence: string }[]; tone: "good" | "warn" | "bad"; empty: string }) {
  return (
    <div>
      <h3 style={{ marginBottom: 8 }}>{title}</h3>
      {points.length ? (
        <ul className={`rv-points ${tone}`}>
          {points.map((p, i) => (
            <li key={i}>
              {p.point}
              <span className="rv-evidence">{p.evidence}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="dim" style={{ margin: 0 }}>
          {empty}
        </p>
      )}
    </div>
  );
}

function AiReportCard({ report, stale, candidateId }: { report: FullReport; stale: boolean; candidateId: number }) {
  const { can } = useAuth();
  const toast = useToast();
  const [addedAll, setAddedAll] = useState(false);
  const addAll = () =>
    addQuestions(candidateId, report.followUpQuestions, "test").then(
      (r) => (setAddedAll(true), toast(r.added ? `Added to their questions to ask (${r.added})` : "Already on their questions to ask")),
      (e) => toast((e as Error).message, true),
    );
  return (
    <div className="card" style={{ marginBottom: 18 }}>
      <div className="card-head" style={{ flexWrap: "wrap" }}>
        <div className="row" style={{ gap: 10 }}>
          <h2>AI evaluation</h2>
          <span className="rv-ai-tag">
            <Sparkles size={12} /> AI suggestion
          </span>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <RecBadge id={report.recommendation} ai />
          <span className="dim">{fmtDateTime(report.generatedAt)}</span>
        </div>
      </div>
      <div className="card-body stack">
        {stale && <div className="callout t-warn">The last AI update failed. Showing the previous review.</div>}
        <p style={{ margin: 0 }}>{report.summary}</p>
        <div className="rv-report-grid">
          <Points title="Strengths" points={report.strengths} tone="good" empty="None the AI could back with the candidate's own words." />
          <Points title="Weaknesses" points={report.weaknesses} tone="warn" empty="None noted." />
          <Points title="Potential concerns" points={report.concerns} tone="bad" empty="No concerns noted." />
        </div>
        <div className="grid grid-2">
          <div>
            <h3 style={{ marginBottom: 8 }}>Recommended interview areas</h3>
            {report.interviewAreas.length ? (
              <ul className="rv-list">
                {report.interviewAreas.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            ) : (
              <p className="dim">None suggested.</p>
            )}
          </div>
          <div>
            <div className="row-between" style={{ marginBottom: 8 }}>
              <h3>Suggested follow-up questions</h3>
              {report.followUpQuestions.length > 0 && (
                <div className="row no-print" style={{ gap: 4 }}>
                  {can("interview") && (
                    <button className="btn btn-sm" onClick={() => void addAll()} disabled={addedAll} data-testid="add-followups">
                      <ListPlus size={14} /> {addedAll ? "Added" : "Add to questions to ask"}
                    </button>
                  )}
                  <button className="btn btn-sm btn-ghost" onClick={() => copyText(report.followUpQuestions.map((x, i) => `${i + 1}. ${x}`).join("\n")).then(() => toast("Questions copied"))}>
                    <Copy size={14} /> Copy
                  </button>
                </div>
              )}
            </div>
            {report.followUpQuestions.length ? (
              <ol className="rv-list">
                {report.followUpQuestions.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ol>
            ) : (
              <p className="dim">None suggested.</p>
            )}
          </div>
        </div>
        {report.unverifiedPoints ? <div className="dim">{countOf(report.unverifiedPoints, "point")} left out: the AI couldn't quote the candidate.</div> : null}
      </div>
    </div>
  );
}

function HistoryCard({ history }: { history: ReviewState["history"] }) {
  const label = (h: ReviewState["history"][number]) => {
    const d = h.detail ?? {};
    switch (h.action) {
      case "test.issued":
        return d.retakeOf ? `Retake code issued${d.reason ? `: “${d.reason}”` : ""}` : "Code issued";
      case "test.ai_review_queued":
        return "AI review requested";
      case "test.ai_marked":
        return `AI first-marking done${typeof d.marked === "number" ? ` (${countOf(d.marked, "answer")} marked)` : ""}`;
      case "test.confirmed":
        return `Confirmed as ${d.outcome === "passed" ? "passed" : "unsuccessful"}${d.note ? `: “${d.note}”` : ""}`;
      case "test.unconfirmed":
        return `Confirmation undone${d.reason ? `: “${d.reason}”` : ""}`;
      case "test.retake_authorised":
        return `Retake authorised${d.reason ? `: “${d.reason}”` : ""}`;
      case "test.force_submitted":
        return "Closed by staff";
      default:
        return h.action;
    }
  };
  return (
    <div className="card card-pad" style={{ marginTop: 18 }}>
      <h3 className="row" style={{ gap: 8, marginBottom: 10 }}>
        <History size={16} /> Review history
      </h3>
      <ul className="rv-history">
        {history.map((h, i) => (
          <li key={i}>
            <time dateTime={h.at}>{fmtDateTime(h.at)}</time>
            <span>{label(h)}</span>
            <span className="dim">{h.who === "system" ? "automatic" : h.who ?? ""}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- dialogs

function ConfirmModal({ data, onClose, onDone }: { data: Review; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const rv = data.review;
  const report = fullReport(rv.report);
  const [outcome, setOutcome] = useState<"passed" | "unsuccessful" | "">(rv.suggestedOutcome ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const provisional = data.items.filter((it) => it.marking?.manual?.source === "ai").length;
  const submit = async () => {
    if (!outcome) return setError("Choose passed or unsuccessful.");
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ stage: string | null; moved: boolean }>(`/api/attempts/${data.attempt.id}/confirm`, { outcome, note: note.trim() || undefined });
      toast(`Result confirmed. ${r.moved && r.stage ? `${data.attempt.firstName} moved to “${stageLabel(r.stage)}”.` : r.stage ? `Stage left at “${stageLabel(r.stage)}”.` : ""}`);
      onClose();
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Confirm ${data.attempt.firstName}'s result`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !outcome || rv.pendingWritten > 0}>
            {busy ? "Confirming…" : "Confirm result"}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="rv-recs">
          <span className="rv-rec">
            Score {data.result?.overall ?? "—"}% · band <RecBadge id={rv.recommendation} />
          </span>
          {report && <RecBadge id={report.recommendation} ai />}
        </div>
        {rv.pendingWritten > 0 && <div className="callout t-bad">Mark the {countOf(rv.pendingWritten, "remaining written answer")} first.</div>}
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="label" style={{ marginBottom: 8 }}>
            Your decision
          </legend>
          <div className="rv-choice">
            <label className={outcome === "passed" ? "on" : ""}>
              <input type="radio" name="outcome" checked={outcome === "passed"} onChange={() => setOutcome("passed")} />
              <span>
                <b>Passed</b>
              </span>
            </label>
            <label className={outcome === "unsuccessful" ? "on" : ""}>
              <input type="radio" name="outcome" checked={outcome === "unsuccessful"} onChange={() => setOutcome("unsuccessful")} />
              <span>
                <b>Unsuccessful</b>
              </span>
            </label>
          </div>
        </fieldset>
        <Field label="Note" hint="optional">
          <textarea className="textarea" rows={3} style={{ minHeight: 70 }} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Strong practical answers; check delegation in the interview" />
        </Field>
        {provisional > 0 && <div className="dim">{countOf(provisional, "provisional AI mark")} will be confirmed in your name.</div>}
        {error && (
          <div className="callout t-bad" role="alert">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
}

function UndoModal({ attemptId, outcome, onClose, onDone }: { attemptId: number; outcome: string | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (reason.trim().length < 3) return setError("Give a reason.");
    setBusy(true);
    try {
      await api.post(`/api/attempts/${attemptId}/unconfirm`, { reason: reason.trim() });
      toast("Confirmation undone");
      onClose();
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Undo the confirmed result?"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Keep it
          </button>
          <button className="btn btn-danger" onClick={submit} disabled={busy}>
            {busy ? "Undoing…" : "Undo confirmation"}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          The result goes back to awaiting confirmation. Marks stay as they are.
        </p>
        <Field label="Reason">
          <textarea className="textarea" rows={3} style={{ minHeight: 70 }} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {error && (
          <div className="callout t-bad" role="alert">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
}

function RetakeModal({ data, onClose, onDone }: { data: Review; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const publicUrl = usePublicUrl();
  const a = data.attempt;
  const [reason, setReason] = useState("");
  const [mode, setMode] = useState<"onsite" | "remote">(a.mode === "onsite" ? "onsite" : "remote");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ code: string; expiresHours: number; durationMin: number; roleTitle: string } | null>(null);
  const submit = async () => {
    if (reason.trim().length < 3) return setError("Give a reason for the retake.");
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ code: string; expiresHours: number; durationMin: number; roleTitle: string }>(`/api/attempts/${a.id}/retake`, { reason: reason.trim(), mode });
      setIssued(r);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (issued) {
    const expires = new Date(Date.now() + issued.expiresHours * 3600e3).toISOString();
    const msg = inviteMessage({ firstName: a.firstName, role: issued.roleTitle, url: publicUrl, code: issued.code, minutes: issued.durationMin, expires, mode });
    const wa = waNumber(a.phone);
    return (
      <Modal
        title="Retake authorised"
        onClose={onClose}
        footer={
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        }
      >
        <div className="stack">
          <div className="row">
            <div className="code-chip">{issued.code}</div>
            <span className="dim">valid until {fmtDateTime(expires)}</span>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <a className="it-link" href={testLink(publicUrl, issued.code)} target="_blank" rel="noreferrer">
              {testLink(publicUrl, issued.code)}
            </a>
            <button className="btn btn-sm" onClick={() => copyText(testLink(publicUrl, issued.code)).then(() => toast("Link copied"))}>
              <Copy size={14} /> Copy link
            </button>
          </div>
          <textarea className="textarea" readOnly value={msg} rows={7} aria-label="Invitation message" />
          <div className="row">
            <button className="btn btn-soft" onClick={() => copyText(msg).then(() => toast("Message copied"))}>
              <Copy size={16} /> Copy message
            </button>
            {wa && (
              <a className="btn" href={`https://wa.me/${wa}?text=${encodeURIComponent(msg)}`} target="_blank" rel="noreferrer">
                <MessageCircle size={16} /> WhatsApp
              </a>
            )}
            {a.email && (
              <a className="btn" href={`mailto:${a.email}?subject=${encodeURIComponent(inviteSubject())}&body=${encodeURIComponent(msg)}`}>
                <Mail size={16} /> Email
              </a>
            )}
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal
      title={`Authorise a retake for ${a.firstName}?`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? "Creating…" : "Authorise and create code"}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          A new code is issued for the same position{a.template ? ` and template` : ""}. This one stays on record; unused codes are cancelled.
        </p>
        <Field label="Reason for the retake">
          <textarea className="textarea" rows={3} style={{ minHeight: 70 }} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Load-shedding cut the assessment short" />
        </Field>
        <div className="field">
          <span>Where will they take it?</span>
          <div className="seg" role="group" aria-label="Where">
            <button type="button" aria-pressed={mode === "onsite"} onClick={() => setMode("onsite")}>
              At our office
            </button>
            <button type="button" aria-pressed={mode === "remote"} onClick={() => setMode("remote")}>
              Remotely (send link)
            </button>
          </div>
        </div>
        {error && (
          <div className="callout t-bad" role="alert">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- questions

function FollowUps({ items }: { items: ReviewItem[] }) {
  const picks = items
    .filter((i) => isWritten(i) && (i.answer?.response?.text?.trim().length ?? 0) > 60)
    .sort((a, b) => (b.marking?.manual?.marks ?? b.marks) / b.marks - (a.marking?.manual?.marks ?? a.marks) / a.marks)
    .slice(0, 3);
  if (!picks.length) return null;
  return (
    <div className="callout t-info" style={{ marginTop: 12 }}>
      <b className="row" style={{ gap: 6 }}>
        <PhoneCall size={14} /> Follow-up call (remote assessment)
      </b>
      Ask them to talk you through these answers without notes.
      <ol style={{ margin: "6px 0 0", paddingLeft: 18 }}>
        {picks.map((p) => (
          <li key={p.idx} style={{ marginBottom: 4 }}>
            Q{p.idx + 1}: “{p.answer!.response!.text!.trim().slice(0, 110)}…” — <i>Walk me through how you would actually do this. What would you do first, and why?</i>
          </li>
        ))}
      </ol>
    </div>
  );
}

const TYPE_TEXT: Record<string, string> = { mcq: "multiple choice", multi: "tick all", rank: "ranking", numeric: "calculation", formula: "spreadsheet", short: "short answer", long: "scenario" };

function QuestionReview({
  item,
  attemptId,
  aiEnabled,
  onMarked,
  afterAway,
  flagged,
  asked,
  onAsk,
}: {
  item: ReviewItem;
  attemptId: number;
  aiEnabled: boolean;
  onMarked: () => void;
  afterAway?: number;
  flagged?: IntegrityCheck | null;
  /** on the list to ask at the interview (undefined: the test isn't finished) */
  asked?: boolean;
  onAsk?: (on: boolean) => void;
}) {
  const written = isWritten(item);
  const auto = item.marking?.auto;
  const manual = item.marking?.manual;
  const resp = item.answer?.response;
  let tone: Tone = "dim";
  let scoreText = "";
  if (written) {
    if (manual) {
      tone = manual.source === "ai" ? "violet" : manual.marks >= item.marks * 0.6 ? "good" : manual.marks > 0 ? "warn" : "bad";
      scoreText = `${manual.marks}/${item.marks}${manual.source === "ai" ? " · AI, provisional" : ""}`;
    } else if (resp?.text?.trim()) {
      tone = "warn";
      scoreText = "To mark";
    } else scoreText = "Blank — 0";
  } else if (auto) {
    tone = auto.correct ? "good" : auto.marks > 0 ? "warn" : "bad";
    scoreText = `${auto.marks}/${item.marks}`;
  }
  // how long on the question, how much was typed, and the longest wait before a key (recorded from 21 Oct 2026)
  const ans = item.answer;
  const typedType = item.type === "numeric" || item.type === "formula";
  const idleMin = ans?.max_idle_ms ? ans.max_idle_ms / 60000 : 0;
  const timing = ans && ans.time_spent_ms > 0 && !written ? `${duration(ans.time_spent_ms)} on this question${typedType ? ` · ${ans.keystrokes} keys` : ""}` : "";
  const onlyFinal = item.type === "numeric" && !!resp?.values?.some((v) => v?.trim()) && !resp.values!.some((v) => readAnswer(v ?? "").working);
  const waited =
    typedType && idleMin >= 2
      ? item.type === "numeric" && onlyFinal
        ? `Waited ${Math.round(idleMin)} min, then typed only the answer`
        : `Waited ${Math.round(idleMin)} min before typing`
      : "";
  return (
    <div className="q-card" id={`q-${item.idx}`} style={{ scrollMarginTop: 76 }}>
      <div className="q-head">
        <div className="q-num">{item.idx + 1}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="dim">
            {item.competency ? `${item.competency} · ` : ""}
            {item.topic} · {TYPE_TEXT[item.type] ?? item.type}
            {item.bluff ? " · bluff check" : ""}
          </div>
        </div>
        {(auto?.knockout || manual?.knockout) && <Badge tone="bad">Knock-out</Badge>}
        {item.answer?.flagged && <Badge tone="warn">Flagged by candidate</Badge>}
        {flagged && <Badge tone="bad">Text not typed</Badge>}
        {afterAway !== undefined && <Badge tone="warn">Answered after {afterAway}s away</Badge>}
        {waited && <Badge tone="warn">{waited}</Badge>}
        <Badge tone={tone}>{scoreText}</Badge>
        {asked !== undefined && onAsk && (
          <button className={`btn btn-sm no-print${asked ? " btn-soft" : " btn-ghost"}`} aria-pressed={asked} onClick={() => onAsk(!asked)} title="Ask at interview">
            <MessagesSquare size={14} /> {asked ? "Asking" : "Ask at interview"}
          </button>
        )}
      </div>
      {timing && (
        <div className="dim q-timing">
          <Clock size={12} /> {timing}
        </div>
      )}
      <div className="q-body">
        <div className="pre" style={{ marginBottom: 12, color: "var(--ink)" }}>
          {item.prompt}
        </div>

        {(item.type === "mcq" || item.type === "multi") &&
          item.options?.map((o) => {
            const chosen = item.type === "mcq" ? resp?.choice === o.i : resp?.choices?.includes(o.i);
            return (
              <div key={o.i} className={`opt${o.correct ? " correct" : ""}${chosen && !o.correct ? " chosen-wrong" : ""}${o.knockout ? " knock" : ""}`}>
                {chosen ? (o.correct ? <CheckCircle2 size={17} color="var(--good-fg)" /> : <XCircle size={17} color="var(--bad-fg)" />) : <span style={{ width: 17 }} />}
                <div>
                  <div>
                    {o.text} {o.knockout && <Badge tone="bad">knock-out</Badge>}
                    {chosen && <span className="sr-only"> (chosen)</span>}
                  </div>
                  {o.why && <div className="dim">{o.why}</div>}
                </div>
              </div>
            );
          })}

        {item.type === "rank" && (item.rank ? <RankCompare rank={item.rank} /> : <RankReview item={item} />)}
        {item.type === "rank" && item.marking?.auto?.note && <div className="dim" style={{ marginTop: 6 }}>{item.marking.auto.note}</div>}

        {item.type === "numeric" && (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Part</th>
                  <th>Answer given</th>
                  <th>Correct answer</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {item.parts?.map((p, i) => (
                  <tr key={i}>
                    <td>{p.label}</td>
                    <td className="tabular">
                      {resp?.values?.[i] || <span className="dim">blank</span>}
                      {(() => {
                        const r = readAnswer(resp?.values?.[i] ?? "");
                        return r.working && r.value !== null ? <div className="dim">counted as {formatResult(r.value)}</div> : null;
                      })()}
                    </td>
                    <td className="tabular">
                      {formatResult(item.expected?.[i])} {p.unit && p.unit !== "R" ? p.unit : ""}
                    </td>
                    <td>{auto?.parts?.[i]?.ok ? <CheckCircle2 size={17} color="var(--good-fg)" aria-label="correct" /> : <XCircle size={17} color="var(--bad-fg)" aria-label="wrong" />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {item.type === "formula" && (
          <div className="stack" style={{ gap: 10 }}>
            {item.sheet && (
              <details>
                <summary className="dim" style={{ cursor: "pointer" }}>
                  Show the candidate's spreadsheet ({item.sheet.rows.length} rows)
                </summary>
                <div style={{ marginTop: 8 }}>
                  <Sheet data={item.sheet} maxHeight={220} />
                </div>
              </details>
            )}
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Part</th>
                    <th>Formula given</th>
                    <th>A correct formula</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {item.parts?.map((p, i) => (
                    <tr key={i}>
                      <td>{p.label}</td>
                      <td>
                        <code>{resp?.values?.[i] || "—"}</code>
                        {auto?.parts?.[i]?.note && <div className="dim">{auto.parts[i].note}</div>}
                      </td>
                      <td>
                        <code>{item.references?.[i]?.reference}</code>
                        <div className="dim">= {formatResult(item.references?.[i]?.value)}</div>
                      </td>
                      <td>{auto?.parts?.[i]?.ok ? <CheckCircle2 size={17} color="var(--good-fg)" aria-label="correct" /> : <XCircle size={17} color="var(--bad-fg)" aria-label="wrong" />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {written && <WrittenMarking item={item} attemptId={attemptId} aiEnabled={aiEnabled} onMarked={onMarked} />}
      </div>
    </div>
  );
}

function RankReview({ item }: { item: ReviewItem }) {
  const order = item.answer?.response?.order ?? [];
  const opts = [...(item.options ?? [])].sort((a, b) => a.i - b.i);
  const text = (i: number) => opts.find((o) => o.i === i)?.text ?? `Item ${i + 1}`;
  return (
    <div className="grid grid-2">
      <div>
        <div className="label" style={{ marginBottom: 6 }}>
          Candidate's order
        </div>
        {order.length ? (
          <ol className="rv-list">
            {order.map((i, n) => (
              <li key={n} style={{ color: i === n ? "var(--good-fg)" : undefined }}>
                {text(i)}
              </li>
            ))}
          </ol>
        ) : (
          <span className="dim">No answer</span>
        )}
      </div>
      <div>
        <div className="label" style={{ marginBottom: 6 }}>
          Best order
        </div>
        <ol className="rv-list">
          {opts.map((o) => (
            <li key={o.i}>
              {o.text}
              {o.why && <div className="dim">{o.why}</div>}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function WrittenMarking({ item, attemptId, aiEnabled, onMarked }: { item: ReviewItem; attemptId: number; aiEnabled: boolean; onMarked: () => void }) {
  const toast = useToast();
  const m = item.marking?.manual;
  const provisional = m?.source === "ai";
  const [hits, setHits] = useState<number[]>(m?.lookForsHit ?? []);
  const [marks, setMarks] = useState<number | "">(m?.marks ?? "");
  const [knock, setKnock] = useState(!!m?.knockout);
  const [note, setNote] = useState(provisional ? "" : (m?.note ?? ""));
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState<AiSuggestion | null>(null);
  const text = item.answer?.response?.text ?? "";
  const lf = item.lookFors ?? [];
  const suggested = lf.length ? Math.round((hits.length / lf.length) * item.marks * 2) / 2 : null;
  const typedRatio = item.answer && text.length ? item.answer.keystrokes / text.length : null;
  const sameSet = (x: number[], y: number[] = []) => x.length === y.length && x.every((v) => y.includes(v));
  const unchanged = provisional && marks === m!.marks && sameSet(hits, m!.lookForsHit) && knock === !!m!.knockout && !note.trim();

  const save = async () => {
    const value = marks === "" ? (suggested ?? 0) : marks;
    setBusy(true);
    try {
      await api.put(`/api/attempts/${attemptId}/marks/${item.idx}`, { marks: value, lookForsHit: hits, knockout: knock, note: note.trim() || undefined });
      toast(unchanged ? `Q${item.idx + 1}: AI mark accepted (${value}/${item.marks})` : `Q${item.idx + 1} marked ${value}/${item.marks}`);
      onMarked();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const askAi = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ suggestion: AiSuggestion }>(`/api/attempts/${attemptId}/ai-mark/${item.idx}`);
      setAi(r.suggestion);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const aiHits = provisional ? (m?.ai?.lookForsFound ?? []) : (ai?.lookForsFound ?? []);
  return (
    <div className="grid grid-2" style={{ alignItems: "start" }}>
      <div>
        <div className="label" style={{ marginBottom: 6 }}>
          Candidate's answer
        </div>
        <div className="answer-box">{text.trim() ? text : <span className="dim">No answer given</span>}</div>
        {item.answer && text.trim() && (
          <div className="dim" style={{ marginTop: 6 }}>
            {text.trim().split(/\s+/).length} words · {Math.round(item.answer.time_spent_ms / 60000)} min on this question
            {typedRatio !== null && typedRatio < 0.5 && (
              <span style={{ color: "var(--bad-fg)" }}>
                {" "}
                · <AlertTriangle size={12} /> far fewer keystrokes than characters — possibly not typed
              </span>
            )}
          </div>
        )}
      </div>
      <div className="stack" style={{ gap: 10 }}>
        {provisional && m?.ai && (
          <div className="rv-aimark">
            <div className="rv-aimark-head">
              <b className="row" style={{ gap: 6 }}>
                <Sparkles size={14} /> AI provisional mark: {m.ai.marks}/{item.marks}
                {m.ai.knockout ? " · knock-out" : ""}
              </b>
              <span className="dim">Not confirmed — accept or change it</span>
            </div>
            <div>{m.ai.reasoning}</div>
            {m.ai.concerns.length > 0 && <div style={{ marginTop: 4 }}>Concerns: {m.ai.concerns.join("; ")}</div>}
          </div>
        )}
        {!provisional && m?.ai && m.ai.marks !== m.marks && (
          <details>
            <summary className="dim" style={{ cursor: "pointer" }}>
              AI suggested {m.ai.marks}/{item.marks}; marked {m.marks}/{item.marks} by staff
            </summary>
            <div className="dim" style={{ marginTop: 4 }}>
              {m.ai.reasoning}
            </div>
          </details>
        )}
        {item.modelAnswer && (
          <details open={!m}>
            <summary className="label" style={{ cursor: "pointer" }}>
              Strong answer
            </summary>
            <div className="pre" style={{ fontSize: 13.5, marginTop: 6 }}>
              {item.modelAnswer}
            </div>
          </details>
        )}
        {lf.length > 0 && (
          <div>
            <div className="label" style={{ marginBottom: 6 }}>
              Look for — tick what the answer covers
            </div>
            {lf.map((l, i) => (
              <label key={i} className="lookfor check" style={{ background: aiHits.includes(i) && !hits.includes(i) ? "var(--leaf-soft)" : undefined }}>
                <input type="checkbox" checked={hits.includes(i)} onChange={() => setHits((h) => (h.includes(i) ? h.filter((x) => x !== i) : [...h, i]))} />
                <span>
                  {l}
                  {aiHits.includes(i) && <span className="sr-only"> (the AI found this)</span>}
                </span>
              </label>
            ))}
          </div>
        )}
        {!!item.redFlags?.length && (
          <div className="callout t-warn">
            <b>Red flags</b>
            {item.redFlags.map((r, i) => (
              <div key={i}>• {r}</div>
            ))}
          </div>
        )}
        {item.knockoutRule && (
          <label className="check callout t-bad">
            <input type="checkbox" checked={knock} onChange={(e) => setKnock(e.target.checked)} />
            <span>
              <b>Knock-out</b> {item.knockoutRule}
            </span>
          </label>
        )}
        {ai && (
          <div className="callout t-info">
            <b className="row" style={{ gap: 6 }}>
              <Sparkles size={14} /> AI suggestion: {ai.marks}/{item.marks}
              {ai.knockout ? " · knock-out" : ""}
            </b>
            <div>{ai.reasoning}</div>
            {ai.concerns.length > 0 && <div style={{ marginTop: 4 }}>Concerns: {ai.concerns.join("; ")}</div>}
            <button
              className="btn btn-sm btn-soft"
              style={{ marginTop: 8 }}
              onClick={() => {
                setHits(ai.lookForsFound);
                setMarks(ai.marks);
                if (item.knockoutRule) setKnock(ai.knockout);
              }}
            >
              Use these ticks and marks
            </button>
          </div>
        )}
        <div className="row">
          <label className="field" style={{ width: 130 }}>
            <span>Marks (out of {item.marks})</span>
            <input
              className="input"
              type="number"
              min={0}
              max={item.marks}
              step={0.5}
              value={marks}
              placeholder={suggested != null ? String(suggested) : ""}
              onChange={(e) => setMarks(e.target.value === "" ? "" : Math.min(item.marks, Math.max(0, Number(e.target.value))))}
            />
          </label>
          <label className="field" style={{ flex: 1, minWidth: 180 }}>
            <span>Note (optional)</span>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>
        {suggested != null && marks === "" && (
          <div className="dim row" style={{ gap: 5 }}>
            <Info size={13} /> From the ticks: {suggested}/{item.marks}
          </div>
        )}
        <div className="row">
          <button className="btn btn-primary" onClick={save} disabled={busy || !text.trim()}>
            {busy ? "Saving…" : provisional ? (unchanged ? `Accept AI mark (${m!.marks}/${item.marks})` : "Save my mark") : m ? "Update mark" : "Save mark"}
          </button>
          {aiEnabled && text.trim() && !m?.ai && (
            <button className="btn" onClick={askAi} disabled={busy}>
              <Sparkles size={15} /> Suggest with AI
            </button>
          )}
        </div>
        {!aiEnabled && !m && text.trim() && <div className="dim">Mark this answer yourself (AI marking is off).</div>}
      </div>
    </div>
  );
}
