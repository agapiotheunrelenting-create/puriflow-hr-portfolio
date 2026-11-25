import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { MessagesSquare, BookOpen, CalendarClock, MapPin, MessageSquare, Search, Video, RefreshCw } from "lucide-react";
import { LEVEL_LABEL } from "@shared/levels";
import { FilterPills, ShowMoreButton, useShowMore } from "../components/ShowMore";
import type { MessageTemplateId } from "@shared/candidate-messages";
import { api, fmtDate } from "../api";
import { useAuth } from "../auth";
import { Badge, Empty, PageHead, decisionTone, useLoad, useToast } from "../ui";
import { SampleBadge, fmtWhen } from "../pipeline/bits";
import { KIND_LABEL, ScheduleInterviewModal, isOnline, openScorecard, type InterviewRow } from "../pipeline/Interviews";
import { ComposeModal } from "../pipeline/Comms";

type Row = {
  id: number;
  status: "scheduled" | "in_progress" | "completed" | "cancelled";
  interview_date: string | null;
  interviewers: string | null;
  decision: string | null;
  total: number | null;
  scheduled_at: string | null;
  duration_min: number;
  location: string | null;
  mode?: "in_person" | "online";
  platform?: string | null;
  kind: InterviewRow["kind"];
  template_id: number;
  stage: string;
  phone: string | null;
  email: string | null;
  role_slug: string | null;
  cancel_reason: string | null;
  cancelled_at: string | null;
  completed_at: string | null;
  updated_at: string;
  candidate_id: number;
  first_name: string;
  last_name: string;
  is_demo: boolean;
  position: string | null;
  template_title: string;
  /** Each interview's own questions, drawn from the role's pool (26 Oct 2026), and the level the role is asked at. */
  level: string | null;
  has_scores: boolean;
  scorecard_origin: string;
};
type Tpl = { id: number; title: string; role_title: string | null; parts: number; minutes: number; origin?: string; round?: string };

export function Interviews() {
  const nav = useNavigate();
  const toast = useToast();
  const { can } = useAuth();
  // moving and messaging are HR's, as on the candidate page (the owner, 15 Oct 2026: Reschedule meant opening the
  // candidate and scrolling to the bottom)
  const canManage = can("recruit.manage") || can("assess");
  const { data, pending, reload } = useLoad(() => api.get<{ interviews: Row[] }>("/api/interviews"), []);
  const [moving, setMoving] = useState<Row | null>(null);
  const [messaging, setMessaging] = useState<{ id: number; template: MessageTemplateId | null } | null>(null);
  const { data: tpl, error: tplError } = useLoad(() => api.get<{ templates: Tpl[] }>("/api/interviews/templates"), []);
  const [opening, setOpening] = useState<number | null>(null);
  const all = data?.interviews ?? [];
  const [asking, setAsking] = useState(false);
  const newQuestions = async (i?: Row) => {
    if (!i && !confirm("Draw new questions for every booked interview nobody has scored yet?")) return;
    setAsking(true);
    try {
      if (i) {
        await api.post(`/api/interviews/${i.id}/new-questions`, {});
        toast(`New questions for ${i.first_name}`);
      } else {
        const r = await api.post<{ count: number }>("/api/interviews/new-questions", {});
        toast(r.count ? `New questions for ${r.count} interview${r.count === 1 ? "" : "s"}` : "None of the booked interviews has more questions to draw from yet");
      }
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setAsking(false);
    }
  };
  const upcoming = all.filter((i) => i.status === "scheduled").sort((a, b) => +new Date(a.scheduled_at ?? 0) - +new Date(b.scheduled_at ?? 0));
  // booked twice before that was stopped: shown, so one can be cancelled
  const twice = new Set(upcoming.filter((i, n) => upcoming.findIndex((j) => j.candidate_id === i.candidate_id) !== n).map((i) => i.candidate_id));
  const messageRow = messaging ? all.find((i) => i.id === messaging.id) : null;
  const running = all.filter((i) => i.status === "in_progress");
  const pastAll = all
    .filter((i) => i.status === "completed" || i.status === "cancelled")
    .sort((a, b) => +new Date(b.completed_at ?? b.cancelled_at ?? b.updated_at) - +new Date(a.completed_at ?? a.cancelled_at ?? a.updated_at));
  // finished interviews start short: the latest three, then a filter and "Show more" (the owner, 15 Oct 2026)
  const [pastView, setPastView] = useState<"all" | "completed" | "cancelled">("all");
  const [pastFind, setPastFind] = useState("");
  const needle = pastFind.trim().toLowerCase();
  const past = pastAll.filter(
    (i) => (pastView === "all" || i.status === pastView) && (!needle || `${i.first_name} ${i.last_name} ${i.position ?? ""}`.toLowerCase().includes(needle)),
  );
  const more = useShowMore(past, needle || pastView !== "all" ? 10 : 3);

  const open = async (i: Row) => {
    setOpening(i.id);
    try {
      await openScorecard(nav, i);
    } catch (e) {
      toast((e as Error).message, true);
      setOpening(null);
    }
  };

  const who = (i: Row) => (
    <div>
      <Link to={`/candidates/${i.candidate_id}`} onClick={(e) => e.stopPropagation()} style={{ color: "inherit" }}>
        <b>
          {i.first_name} {i.last_name}
        </b>
      </Link>{" "}
      {i.is_demo && <SampleBadge />}
      {i.position && <div className="dim">{i.position}</div>}
    </div>
  );

  return (
    <div className="content">
      <PageHead title="Interviews" />
      <div className="grid grid-side">
        <div className="stack">
          <div className="card">
            <div className="card-head ivl-head">
              <h2>Upcoming</h2>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <span className="dim">{upcoming.length ? `${upcoming.length} booked` : ""}</span>
                {canManage && upcoming.some((i) => !i.has_scores && i.scorecard_origin === "generated") && (
                  <button className="btn btn-sm" disabled={asking} onClick={() => void newQuestions()} data-testid="iv-new-questions-all">
                    <RefreshCw size={14} /> New questions for booked interviews
                  </button>
                )}
              </div>
            </div>
            {!data ? (
              pending
            ) : !upcoming.length ? (
              <Empty icon={<CalendarClock size={32} />} title="No interviews booked">
                <Link to="/pipeline">Go to the pipeline</Link>
              </Empty>
            ) : (
              <div className="table-wrap">
                <table className="tbl stackable">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Candidate</th>
                      <th>Where</th>
                      <th>With</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {upcoming.map((i) => {
                      const late = i.scheduled_at && new Date(i.scheduled_at).getTime() < Date.now() - 2 * 3600_000;
                      return (
                        <tr key={i.id}>
                          <td className="primary" data-label="When">
                            <span className="row" style={{ gap: 6 }}>
                              <CalendarClock size={15} /> {fmtWhen(i.scheduled_at)}
                            </span>
                            <div className="dim">
                              {KIND_LABEL[i.kind] ?? "Interview"} · {i.duration_min} min
                            </div>
                            {i.level && <Badge tone="violet">{LEVEL_LABEL[i.level] ?? i.level}</Badge>}
                            {late && <Badge tone="warn">Time has passed</Badge>}
                            {twice.has(i.candidate_id) && <Badge tone="warn">Booked twice: cancel one</Badge>}
                          </td>
                          <td data-label="Candidate">{who(i)}</td>
                          <td data-label="Where">
                            {i.location ? (
                              isOnline(i) && /^https?:\/\//i.test(i.location) ? (
                                <a href={i.location} target="_blank" rel="noreferrer" className="row" style={{ gap: 4, display: "inline-flex" }}>
                                  <Video size={13} /> {i.platform ? `${i.platform} link` : "Online meeting link"}
                                </a>
                              ) : (
                                <span className="row" style={{ gap: 4, display: "inline-flex" }}>
                                  <MapPin size={13} /> {i.location}
                                </span>
                              )
                            ) : (
                              <span className="dim">—</span>
                            )}
                          </td>
                          <td data-label="With" className={i.interviewers ? undefined : "stack-skip"}>{i.interviewers ? <span>{i.interviewers}</span> : <span className="dim">—</span>}</td>
                          <td className="num">
                            <div className="row ivl-actions">
                              {canManage && (
                                <>
                                  <button className="btn btn-sm" onClick={() => setMessaging({ id: i.id, template: null })} data-testid="list-message">
                                    <MessageSquare size={14} /> Message
                                  </button>
                                  <button className="btn btn-sm" onClick={() => setMoving(i)} data-testid="list-reschedule">
                                    Reschedule
                                  </button>
                                  {!i.has_scores && i.scorecard_origin === "generated" && (
                                    <button className="btn btn-sm" disabled={asking} onClick={() => void newQuestions(i)} data-testid="list-new-questions" title="New questions for this candidate">
                                      <RefreshCw size={14} /> New questions
                                    </button>
                                  )}
                                </>
                              )}
                              <button className="btn btn-sm btn-primary" onClick={() => open(i)} disabled={opening === i.id}>
                                {opening === i.id ? "Opening…" : "Start scorecard"}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {running.length > 0 && (
            <div className="card">
              <div className="card-head">
                <h2>In progress</h2>
              </div>
              <table className="tbl stackable">
                <tbody>
                  {running.map((i) => (
                    <tr key={i.id} className="clickable" onClick={() => nav(`/interviews/${i.id}`)}>
                      <td className="primary" data-label="Candidate">
                        {who(i)}
                      </td>
                      <td data-label="Date">{i.scheduled_at ? fmtWhen(i.scheduled_at) : fmtDate(i.interview_date)}</td>
                      <td className="num">
                        <Link className="btn btn-sm btn-soft" to={`/interviews/${i.id}`} onClick={(e) => e.stopPropagation()}>
                          Continue scorecard
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="card">
            <div className="card-head">
              <h2>Completed and cancelled</h2>
            </div>
            {pastAll.length > 3 && (
              <div className="list-tools">
                <FilterPills
                  label="Show"
                  value={pastView}
                  onChange={setPastView}
                  options={[
                    { id: "all", label: "All", count: pastAll.length },
                    { id: "completed", label: "Completed", count: pastAll.filter((i) => i.status === "completed").length },
                    { id: "cancelled", label: "Cancelled", count: pastAll.filter((i) => i.status === "cancelled").length },
                  ]}
                />
                <div className="search" style={{ flex: "1 1 200px", maxWidth: 280 }}>
                  <Search size={15} />
                  <input className="input" placeholder="Find a name" aria-label="Find a finished interview" value={pastFind} onChange={(e) => setPastFind(e.target.value)} />
                </div>
              </div>
            )}
            {!data ? (
              pending
            ) : !pastAll.length ? (
              <Empty icon={<MessagesSquare size={32} />} title="No finished interviews yet" />
            ) : !past.length ? (
              <Empty icon={<MessagesSquare size={32} />} title="None match" />
            ) : (
              <div className="table-wrap">
                <table className="tbl stackable">
                  <thead>
                    <tr>
                      <th>Candidate</th>
                      <th>Date</th>
                      <th className="num">Score</th>
                      <th>Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    {more.shown.map((i) => (
                      <tr key={i.id} className={i.status === "completed" ? "clickable" : undefined} onClick={i.status === "completed" ? () => nav(`/interviews/${i.id}`) : undefined}>
                        <td className="primary" data-label="Candidate">
                          {who(i)}
                        </td>
                        <td data-label="Date">
                          <div>
                            {fmtDate(i.completed_at ?? i.cancelled_at ?? i.scheduled_at ?? i.interview_date)}
                            <div className="dim">{KIND_LABEL[i.kind] ?? "Interview"}</div>
                          </div>
                        </td>
                        <td data-label="Score" className="num tabular">
                          {i.status === "completed" && i.total != null ? `${i.total}/100` : "—"}
                        </td>
                        <td data-label="Outcome">
                          {i.status === "cancelled" ? (
                            <div>
                              <Badge tone="dim">Cancelled</Badge>
                              {i.cancel_reason && <div className="dim">{i.cancel_reason}</div>}
                            </div>
                          ) : (
                            <Badge tone={decisionTone(i.decision === "Incomplete" ? null : i.decision)}>{i.decision ?? "Completed"}</Badge>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <ShowMoreButton hidden={more.hidden} open={more.open} onToggle={more.toggle} />
          </div>
        </div>
        <div className="card card-pad">
          <div className="row" style={{ marginBottom: 10 }}>
            <BookOpen size={18} color="var(--brand)" />
            <h3>Interview scorecards</h3>
          </div>
          {/* open a scorecard to read or edit it (the owner, 15 Oct 2026: "I don't see where to edit a scorecard") */}
          {tpl?.templates.map((t) => (
            <Link key={t.id} to={`/scorecards/${t.id}`} className="lookfor sc-link" style={{ display: "block" }} data-testid="scorecard-link">
              <b>{t.title.split("—")[0]}</b> {t.origin === "edited" && <Badge tone="info">Edited</Badge>}
              <div className="dim">
                {t.parts} parts{t.minutes ? ` · about ${t.minutes} min` : ""}
              </div>
            </Link>
          ))}
          {tpl && !tpl.templates.length && <p className="muted">No scorecards loaded.</p>}
          {tplError && <p className="muted">Couldn't load the scorecards: {tplError}</p>}
        </div>
      </div>

      {moving && (
        <ScheduleInterviewModal
          candidateId={moving.candidate_id}
          candidateName={moving.first_name}
          roleSlug={moving.role_slug}
          existing={{ ...moving, result: null, template_title: moving.template_title }}
          onClose={() => setMoving(null)}
          onDone={() => {
            const id = moving.id;
            setMoving(null);
            reload();
            // then the message that says so, with WhatsApp, email or copy (the owner, 15 Oct 2026)
            setMessaging({ id, template: "interview_moved" });
          }}
        />
      )}
      {messaging && messageRow && (
        <ComposeModal
          candidate={{ id: messageRow.candidate_id, first_name: messageRow.first_name, phone: messageRow.phone, email: messageRow.email, stage: messageRow.stage, position: messageRow.position }}
          interview={{ scheduled_at: messageRow.scheduled_at, location: messageRow.location, mode: messageRow.mode, platform: messageRow.platform }}
          initial={messaging.template}
          onClose={() => setMessaging(null)}
          onLogged={() => {}}
        />
      )}
    </div>
  );
}
