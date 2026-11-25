// The interviewer link (the owner, 22 Nov 2026: "send the … profile for someone who's scheduled for an interview …
// a list of a few questions, especially the ones that I read off the CV … ask a few questions, perhaps maybe a
// scoreboard"). Someone not in the app opens it on their phone: the candidate's profile, the interview's time and place,
// the questions with a 1–5 score and notes each, a recommendation, and Send. Saved as they go. Since 22 Nov 2026 also the
// candidate in quick points (the AI's brief) and, when HR includes it, the full scorecard with its look-fors, scored as
// the panel scores it.
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { AlertTriangle, Briefcase, CalendarClock, CheckCircle2, Clock, ExternalLink, FileText, GraduationCap, MapPin, Sparkles, ThumbsUp, Video } from "lucide-react";
import { LINK_SCALE, RECOMMENDATIONS, cardResult, cleanSheet, sheetProblems, sheetTotal, type Brief, type BriefKind, type LinkQuestion, type LinkSheet } from "@shared/interviewerlink";
import type { InterviewPart, InterviewTemplate, QuestionScore } from "@shared/interview";
import { ScorecardQuestionCard } from "../../components/ScorecardQuestion";
import { ApiError, api } from "../../api";
import { Loading, useLoad } from "../../ui";
import { CareersFrame } from "../Careers";

type Data = {
  interviewer: string;
  candidate: {
    name: string;
    position: string | null;
    summary: string | null;
    relevantExperience: string | null;
    years: number | string | null;
    currentEmployer: string | null;
    employment: { title: string; employer: string; from: string; to: string; duties: string[] }[];
    qualifications: string[];
    skills: string[];
    strengths: string[];
    toCheck: string[];
    hasCv: boolean;
  };
  interview: { at: string | null; minutes: number; online: boolean; platform: string | null; place: string | null; kind: string } | null;
  brief: Brief;
  briefWriting: boolean;
  scorecard: (Pick<InterviewTemplate, "title" | "howToRun" | "scoringScale" | "probingGuide" | "knockoutRule" | "decisionRules"> & { parts: InterviewPart[] }) | null;
  questions: LinkQuestion[];
  expiresAt: string;
  sheet: LinkSheet;
  sent: boolean;
  sentAt: string | null;
};

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const isLink = (s: string | null) => /^https?:\/\//i.test(s ?? "");

const BRIEF_ICON: Record<BriefKind, React.ReactNode> = {
  now: <Briefcase size={14} />,
  before: <Clock size={14} />,
  strength: <ThumbsUp size={14} />,
  check: <AlertTriangle size={14} />,
  fact: <GraduationCap size={14} />,
};

export function CareerInterview() {
  const { token } = useParams();
  const { data, error } = useLoad(() => api.get<Data>(`/api/careers/interview/${token}`), [token]);
  if (error)
    return (
      <CareersFrame>
        <div className="card card-pad" style={{ maxWidth: 560, margin: "0 auto" }} data-testid="ivl-problem">
          {error}
        </div>
      </CareersFrame>
    );
  if (!data)
    return (
      <CareersFrame>
        <Loading />
      </CareersFrame>
    );
  return <Sheet token={token!} data={data} />;
}

function Sheet({ token, data }: { token: string; data: Data }) {
  const { candidate: c, interview: iv, questions } = data;
  const card = data.scorecard as InterviewTemplate | null;
  const [sheet, setSheet] = useState<LinkSheet>(() => cleanSheet(data.sheet, questions, card));
  const [sent, setSent] = useState(data.sent);
  const [saved, setSaved] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const first = useRef(true);

  // saved as they go, a moment after each change
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (sent) return;
    setSaved("saving");
    const t = window.setTimeout(() => {
      api
        .put(`/api/careers/interview/${token}`, { sheet })
        .then(() => setSaved("saved"))
        .catch(() => setSaved("error"));
    }, 900);
    return () => window.clearTimeout(t);
  }, [sheet, sent, token]);

  const total = useMemo(() => sheetTotal(sheet, questions), [sheet, questions]);
  const cardTotal = useMemo(() => cardResult(sheet, card), [sheet, card]);
  const scoreCard = (code: string, change: Partial<QuestionScore>) => setSheet((s) => ({ ...s, card: { ...(s.card ?? {}), [code]: { ...(s.card?.[code] ?? {}), ...change } } }));
  const problems = useMemo(() => sheetProblems(sheet, questions), [sheet, questions]);
  const notAsked = useMemo(() => new Set(sheet.notAsked ?? []), [sheet.notAsked]);
  const answer = (id: string, change: Partial<{ score: number | null; notes: string }>) =>
    setSheet((s) => ({ ...s, answers: { ...s.answers, [id]: { score: s.answers[id]?.score ?? null, notes: s.answers[id]?.notes ?? "", ...change } } }));

  const send = async () => {
    setTried(true);
    setErr(null);
    if (problems.length) return;
    setBusy(true);
    try {
      await api.post(`/api/careers/interview/${token}`, { sheet });
      setSent(true);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <CareersFrame>
      <div className="ivl stack" style={{ maxWidth: 760, margin: "0 auto" }}>
        {sent && (
          <div className="callout t-good" data-testid="ivl-sent">
            <CheckCircle2 size={16} style={{ verticalAlign: -3 }} /> Sent to Puriflow HR. Thank you, {data.interviewer.split(/\s+/)[0]}.
          </div>
        )}
        <div className="card card-pad stack" style={{ gap: 8 }}>
          <h1 style={{ margin: 0 }}>{c.name}</h1>
          {c.position && <div className="ivl-sub">{c.position}</div>}
          {iv && (
            <div className="ivl-when">
              {iv.at && (
                <span>
                  <CalendarClock size={15} /> {when(iv.at)} · {iv.minutes} min
                </span>
              )}
              {iv.place &&
                (iv.online && isLink(iv.place) ? (
                  <a className="btn btn-sm btn-primary" href={iv.place} target="_blank" rel="noopener noreferrer" data-testid="ivl-join">
                    <Video size={14} /> Join{iv.platform ? ` on ${iv.platform}` : ""}
                  </a>
                ) : (
                  <span>
                    <MapPin size={15} /> {iv.place}
                  </span>
                ))}
            </div>
          )}
        </div>

        <section className="card card-pad stack" style={{ gap: 10 }} data-testid="ivl-profile">
          <div className="row-between">
            <h2 className="ivl-h">Profile</h2>
            {c.hasCv && (
              <a className="btn btn-sm" href={`/api/careers/interview/${token}/cv`} target="_blank" rel="noopener noreferrer" data-testid="ivl-cv">
                <FileText size={14} /> CV <ExternalLink size={12} />
              </a>
            )}
          </div>
          <div className="ivl-brief" data-testid="ivl-brief">
            <div className="ivl-headline">
              {data.brief.headline}
              {data.brief.ai && (
                <span className="ivl-ai" title="Summarised by AI from the CV">
                  <Sparkles size={12} /> AI
                </span>
              )}
            </div>
            <ul className="ivl-points">
              {data.brief.points.map((p, i) => (
                <li key={i} className={`k-${p.kind}`}>
                  {BRIEF_ICON[p.kind]} <span>{p.text}</span>
                </li>
              ))}
            </ul>
          </div>
          <details className="ivl-more">
            <summary>Full history</summary>
          {(c.years != null || c.currentEmployer) && (
            <div className="ivl-facts">
              {c.years != null && c.years !== "" && (
                <span>
                  <b>{c.years}</b> years' experience
                </span>
              )}
              {c.currentEmployer && (
                <span>
                  Now at <b>{c.currentEmployer}</b>
                </span>
              )}
            </div>
          )}
          {c.employment.length > 0 && (
            <div>
              <div className="label">Work</div>
              <ul className="ivl-list">
                {c.employment.map((e, i) => (
                  <li key={i}>
                    <b>{e.title || "Role"}</b>
                    {e.employer ? `, ${e.employer}` : ""}
                    {e.from || e.to ? <span className="dim"> · {[e.from, e.to].filter(Boolean).join(" to ")}</span> : null}
                    {e.duties.length > 0 && <div className="dim">{e.duties.join("; ")}</div>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {c.qualifications.length > 0 && (
            <div>
              <div className="label">Qualifications</div>
              <ul className="ivl-list">
                {c.qualifications.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </div>
          )}
          {c.skills.length > 0 && (
            <div className="ivl-chips">
              {c.skills.map((s) => (
                <span key={s} className="ivl-chip">
                  {s}
                </span>
              ))}
            </div>
          )}
          {c.toCheck.length > 0 && (
            <div>
              <div className="label">To check</div>
              <ul className="ivl-list">
                {c.toCheck.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </div>
          )}
          </details>
        </section>

        {card && (
          <section className="stack" style={{ gap: 10 }} data-testid="ivl-scorecard">
            <div className="row-between" style={{ alignItems: "baseline" }}>
              <h2 className="ivl-h">Scorecard</h2>
              {cardTotal?.total != null && (
                <span className="dim">
                  <b>{cardTotal.total}/100</b> · {cardTotal.decision}
                </span>
              )}
            </div>
            {(card.howToRun?.length > 0 || card.scoringScale?.length > 0) && (
              <details className="card card-pad ivl-guide">
                <summary>How to run it and score</summary>
                {card.howToRun?.length > 0 && (
                  <ul className="ivl-list">
                    {card.howToRun.map((x, i) => (
                      <li key={i}>{x}</li>
                    ))}
                  </ul>
                )}
                {card.scoringScale?.length > 0 && (
                  <ul className="ivl-list">
                    {card.scoringScale.map((x) => (
                      <li key={x.score}>
                        <b>{x.score}</b> {x.meaning}
                      </li>
                    ))}
                  </ul>
                )}
                {card.knockoutRule && <div className="dim">{card.knockoutRule}</div>}
              </details>
            )}
            {card.parts.map((p, pi) => {
              const pr = cardTotal?.parts.find((x) => x.code === p.code);
              return (
                <details key={p.code} className="card ivl-part" open={pi === 0}>
                  <summary className="ivl-part-head">
                    <b>
                      {p.code} · {p.title}
                    </b>
                    <span className="dim">
                      {p.minutes ? `${p.minutes} min · ` : ""}
                      {pr?.points != null ? `${pr.points}/${p.points}` : `${p.points} points`}
                    </span>
                  </summary>
                  <div className="stack" style={{ gap: 10, padding: "0 12px 12px" }}>
                    {p.intro && <div className="dim">{p.intro.split("\n\n")[0]}</div>}
                    {p.questions.map((q) => (
                      <ScorecardQuestionCard key={q.code} q={q} s={sheet.card?.[q.code]} scale={card.scoringScale ?? []} readOnly={sent} onChange={(change) => scoreCard(q.code, change)} />
                    ))}
                  </div>
                </details>
              );
            })}
          </section>
        )}

        {questions.length > 0 && (
        <section className="stack" style={{ gap: 10 }} data-testid="ivl-questions">
          <div className="row-between" style={{ alignItems: "baseline" }}>
            <h2 className="ivl-h">{card ? "More questions" : "Questions"}</h2>
            <span className="dim ivl-scale">{LINK_SCALE.slice().reverse().map((s) => `${s.score} ${s.label}`).join(" · ")}</span>
          </div>
          {questions.map((q, i) => {
            const a = sheet.answers[q.id];
            const skip = notAsked.has(q.id);
            const missing = tried && !sent && a?.score == null && !skip;
            return (
              <div key={q.id} className={`card card-pad ivl-q${missing ? " is-missing" : ""}`} data-testid="ivl-question">
                <div className="ivl-q-text">
                  <span className="ivl-n">{i + 1}</span> {q.text}
                </div>
                {q.why && <div className="dim ivl-why">{q.why}</div>}
                <div className="ivl-scores" role="radiogroup" aria-label={`Score for question ${i + 1}`}>
                  {LINK_SCALE.slice()
                    .reverse()
                    .map((s) => (
                      <button
                        key={s.score}
                        type="button"
                        role="radio"
                        aria-checked={a?.score === s.score}
                        title={`${s.label}: ${s.meaning}`}
                        className={`ivl-score${a?.score === s.score ? " on" : ""}`}
                        disabled={sent || skip}
                        onClick={() => answer(q.id, { score: a?.score === s.score ? null : s.score })}
                      >
                        <b>{s.score}</b>
                        <small>{s.label}</small>
                      </button>
                    ))}
                  {!sent && (
                    <label className="ivl-skip">
                      <input
                        type="checkbox"
                        checked={skip}
                        onChange={(e) => {
                          const n = new Set(notAsked);
                          if (e.target.checked) n.add(q.id);
                          else n.delete(q.id);
                          setSheet((s) => ({
                            ...s,
                            notAsked: [...n],
                            answers: e.target.checked ? { ...s.answers, [q.id]: { score: null, notes: s.answers[q.id]?.notes ?? "" } } : s.answers,
                          }));
                        }}
                      />{" "}
                      Not asked
                    </label>
                  )}
                </div>
                <textarea
                  className="textarea"
                  rows={2}
                  placeholder="Notes"
                  aria-label={`Notes for question ${i + 1}`}
                  value={a?.notes ?? ""}
                  disabled={sent}
                  maxLength={2000}
                  onChange={(e) => answer(q.id, { notes: e.target.value })}
                />
              </div>
            );
          })}
        </section>
        )}

        <section className="card card-pad stack" style={{ gap: 10 }} data-testid="ivl-overall">
          <h2 className="ivl-h">Your recommendation</h2>
          <div className="ivl-recs" role="radiogroup" aria-label="Recommendation">
            {RECOMMENDATIONS.map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={sheet.recommendation === r}
                className={`chip-btn${sheet.recommendation === r ? " on" : ""}`}
                disabled={sent}
                onClick={() => setSheet((s) => ({ ...s, recommendation: s.recommendation === r ? "" : r }))}
              >
                {r}
              </button>
            ))}
          </div>
          <textarea
            className="textarea"
            rows={3}
            placeholder="Comments"
            aria-label="Comments"
            value={sheet.comments}
            disabled={sent}
            maxLength={4000}
            onChange={(e) => setSheet((s) => ({ ...s, comments: e.target.value }))}
          />
        </section>

        {tried && !sent && problems.length > 0 && (
          <div className="callout t-warn" data-testid="ivl-todo">
            {problems.join(". ")}.
          </div>
        )}
        {err && <div className="callout t-bad">{err}</div>}
        <div className="ivl-foot">
          <span data-testid="ivl-total">
            {cardTotal && (
              <>
                <b>{cardTotal.total != null ? `Scorecard ${cardTotal.total}/100` : "Scorecard not scored"}</b>
                {questions.length > 0 && <span className="dim"> · </span>}
              </>
            )}
            {questions.length > 0 && (
              <>
                <b>{total.total != null ? `${card ? "Questions " : ""}${total.total}/100` : "No scores yet"}</b>
                <span className="dim"> · {total.scored} of {total.of} scored</span>
              </>
            )}
            <span className="dim">{!sent && saved === "saved" ? " · saved" : !sent && saved === "error" ? " · not saved: check the connection" : ""}</span>
          </span>
          {!sent && (
            <button className="btn btn-primary" onClick={() => void send()} disabled={busy} data-testid="ivl-send">
              {busy ? "Sending…" : "Send"}
            </button>
          )}
        </div>
      </div>
    </CareersFrame>
  );
}
