import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Send,
  UserPlus,
  AlertTriangle,
  Clock,
  Megaphone,
  Inbox,
  ClipboardCheck,
  CalendarClock,
  FileSignature,
  BadgeCheck,
  Database,
  Trash2,
  IdCard,
  Wallet,
  CheckCircle2,
  Users,
  Play,
  Plane,
} from "lucide-react";
import type { NextAction } from "@shared/next-action";
import { recommendationLabel, recommendationTone } from "@shared/stages";
import { pickGreeting } from "@shared/greetings";
import { api, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { Badge, Empty, Modal, PageHead, useLoad, useToast } from "../ui";
import { SeasonBanner } from "../components/Season";
import { IssueTestModal } from "../components/IssueTest";
import { AddCandidateModal } from "./Candidates";
import { DaysInStage, NextActionLine, SampleBadge, StageBadge, fmtWhen } from "../pipeline/bits";

type Recruitment = {
  open_vacancies: number;
  new_applicants: number;
  under_review: number;
  shortlisted: number;
  assessments_outstanding: number;
  awaiting_review: number;
  interviews_this_week: number;
  offers_pending: number;
  hired_this_month: number;
  avg_score: number | null;
  scored_30d: number;
};

type Upcoming = { id: number; scheduled_at: string; duration_min: number; location: string | null; platform?: string | null; kind: string; interviewers: string | null; candidate_id: number; first_name: string; last_name: string; is_demo: boolean; position: string | null };
type TeamFigures = {
  period: string;
  headcount: number;
  on_notice: number;
  started_this_month: number;
  probation_ending: number;
  pay_expected: number;
  pay_entered: number;
  on_leave_today: number;
  leave_next_14: number;
  leave_requested: number;
  contracts_to_sign: number;
  starting_soon: number;
  knowledge_due: number;
};
type DemoCounts = { vacancies: number; candidates: number; employees: number; realOnSample?: { id: number; name: string; vacancy: string }[] };

type Dash = {
  counts: { live: number; issued: number; to_mark: number; to_confirm: number; ai_failed: number; active_candidates: number; open_interviews: number };
  recruitment: Recruitment | null;
  action: { id: number; first_name: string; last_name: string; stage: string; position: string | null; days_in_stage: number; overdue: boolean; is_demo: boolean; next: NextAction }[];
  upcoming: Upcoming[];
  live: { id: number; deadline_at: string; violation_count: number; last_seen_at: string; first_name: string; last_name: string; role_title: string; answered: number; total: number }[];
  recent: { id: number; submitted_at: string; overall: number | null; recommendation: string | null; review_status: string; outcome: string | null; candidate_id: number; first_name: string; last_name: string; is_demo: boolean; role_title: string }[];
  interviewing: {
    open: { id: number; kind: string; scheduled_at: string | null; updated_at: string; candidate_id: number; first_name: string; last_name: string; is_demo: boolean; position: string | null }[];
    toInterview: { id: number; first_name: string; last_name: string; stage: string; position: string | null; is_demo: boolean; next: NextAction }[];
  } | null;
  team: TeamFigures | null;
  demo: DemoCounts | null;
};

const LAST_GREETING = "hr:last-greeting";
const monthName = (p: string) => new Date(p + "-01T12:00:00").toLocaleDateString("en-ZA", { month: "long", year: "numeric" });
const kindLabel = (k: string) => (k === "second" ? "Second interview" : k === "panel" ? "Panel" : "First interview");

export function Dashboard() {
  const { me, can } = useAuth();
  const nav = useNavigate();
  const { data, error, reload } = useLoad(() => api.get<Dash>("/api/dashboard"), []);
  const [issue, setIssue] = useState(false);
  const [addCand, setAddCand] = useState(false);
  const [demoAsk, setDemoAsk] = useState<"load" | "remove" | null>(null);
  // one line per visit, as in Puriflow Ops; never the same twice in a row on this computer
  const [greeting] = useState(() => {
    let last = "";
    try {
      last = localStorage.getItem(LAST_GREETING) ?? "";
    } catch {
      /* private window: any line will do */
    }
    const g = pickGreeting(me?.name ?? "", { last });
    try {
      localStorage.setItem(LAST_GREETING, g);
    } catch {
      /* as above */
    }
    return g;
  });
  const r = data?.recruitment;
  const canManage = can("recruit.manage") || can("assess");
  const hasDemo = !!data?.demo && data.demo.candidates + data.demo.vacancies + data.demo.employees > 0;
  const nothingYet = !!r && !r.open_vacancies && !data?.counts.active_candidates && !r.hired_this_month && !r.new_applicants;
  // interviewers (no HR rights) get their own work in the main column; finance gets pay, leave and the team
  const interviewerOnly = can("interview") && !canManage;
  const teamOnly = !r && !can("assess") && !can("interview");

  return (
    <div className="content">
      <SeasonBanner />
      <PageHead
        title={greeting}
        actions={
          <>
            {canManage && (
              <button className="btn" onClick={() => setAddCand(true)}>
                <UserPlus size={16} /> Add candidate
              </button>
            )}
            {can("assess") && (
              <button className="btn btn-primary" onClick={() => setIssue(true)}>
                <Send size={16} /> Send an assessment
              </button>
            )}
          </>
        }
      />

      {error && <div className="callout t-bad" style={{ marginBottom: 16 }}>{error}</div>}

      {hasDemo && (
        <div className="callout t-info row-between" style={{ marginBottom: 16 }}>
          <span>
            <b style={{ display: "inline" }}>Sample data is loaded</b> ({data!.demo!.candidates} candidates, {data!.demo!.vacancies} vacancies, {data!.demo!.employees} employees).
          </span>
          <button className="btn btn-sm" onClick={() => setDemoAsk("remove")}>
            <Trash2 size={14} /> Remove sample data
          </button>
        </div>
      )}

      {nothingYet && !hasDemo && (
        <div className="card card-pad" style={{ marginBottom: 16 }}>
          <Empty icon={<Megaphone size={34} />} title="No vacancies or candidates yet">
            <div className="stack" style={{ gap: 12, alignItems: "center" }}>
              <div className="row" style={{ justifyContent: "center" }}>
                {can("recruit.manage") && (
                  <Link className="btn btn-primary" to="/vacancies/new">
                    <Megaphone size={16} /> Open a vacancy
                  </Link>
                )}
                {data?.demo && (
                  <button className="btn" onClick={() => setDemoAsk("load")}>
                    <Database size={16} /> Load sample data
                  </button>
                )}
              </div>
            </div>
          </Empty>
        </div>
      )}

      {r && !interviewerOnly && (
        // six figures (the owner, 14 Oct 2026); stages are on the Pipeline, the average score on Results
        <div className="pl-tiles six" role="list" aria-label="Recruitment at a glance">
          <Tile to="/candidates?recent=7" icon={<Inbox size={18} />} tone="info" value={r.new_applicants} label="New applicants (7 days)" />
          <Tile to="/candidates?stage=assessment_completed" icon={<ClipboardCheck size={18} />} tone="warn" value={r.awaiting_review} label="Results to review" />
          <Tile to={can("interview") ? "/interviews" : "/candidates?phase=interview"} icon={<CalendarClock size={18} />} tone="violet" value={r.interviews_this_week} label="Interviews this week" />
          <Tile to="/candidates?stages=offer_pending,offer_sent" icon={<FileSignature size={18} />} tone="warn" value={r.offers_pending} label="Offers pending" />
          <Tile to="/vacancies" icon={<Megaphone size={18} />} tone="info" value={r.open_vacancies} label="Open vacancies" />
          <Tile to="/candidates?stage=hired" icon={<BadgeCheck size={18} />} tone="good" value={r.hired_this_month} label="Hired this month" />
        </div>
      )}

      <div className="grid grid-side">
        <div className="stack">
          {interviewerOnly && data?.interviewing && (
            <>
              <OpenScorecards rows={data.interviewing.open} />
              <UpcomingCard rows={data.upcoming} canManage={false} title="My interviews" />
            </>
          )}
          {teamOnly && data?.team && <PayLeaveCards t={data.team} canPay={can("pay")} canTeam={can("team")} />}
          {r && canManage && (
            <div className="card">
              <div className="card-head">
                <h2>Candidates requiring action</h2>
                <Link to="/candidates?filter=action" className="btn btn-sm btn-ghost">
                  See all
                </Link>
              </div>
              {!data ? null : !data.action.length ? (
                <Empty icon={<CheckCircle2 size={30} />} title="Nothing waiting on you" />
              ) : (
                <div className="table-wrap">
                  <table className="tbl stackable">
                    <thead>
                      <tr>
                        <th>Candidate</th>
                        <th>Stage</th>
                        <th>Next action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.action.slice(0, 6).map((a) => (
                        <tr key={a.id} className="clickable" onClick={() => nav(`/candidates/${a.id}`)}>
                          <td className="primary" data-label="Candidate">
                            <Link to={`/candidates/${a.id}`} onClick={(e) => e.stopPropagation()} style={{ color: "inherit", textDecoration: "none" }}>
                              <b>
                                {a.first_name} {a.last_name}
                              </b>
                            </Link>{" "}
                            {a.is_demo && <SampleBadge />}
                            <div className="dim">{a.position ?? "No position set"}</div>
                          </td>
                          <td data-label="Stage">
                            <div className="pl-stage-cell">
                              <StageBadge stage={a.stage} />
                              <DaysInStage days={a.days_in_stage} overdue={a.overdue} />
                            </div>
                          </td>
                          <td data-label="Next action" style={{ maxWidth: 300 }}>
                            <NextActionLine next={a.next} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {can("assess") && !!data?.live.length && (
            <div className="card">
              <div className="card-head">
                <h2>Live now</h2>
                <button className="btn btn-sm btn-ghost" onClick={reload}>
                  Refresh
                </button>
              </div>
              {(

                <div className="table-wrap">
                  <table className="tbl stackable">
                    <thead>
                      <tr>
                        <th>Candidate</th>
                        <th>Progress</th>
                        <th>Time left</th>
                        <th>Warnings</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.live.map((l) => {
                        const left = Math.max(0, Math.round((new Date(l.deadline_at).getTime() - Date.now()) / 60000));
                        const quiet = Date.now() - new Date(l.last_seen_at).getTime() > 90_000;
                        return (
                          <tr key={l.id} className="clickable" onClick={() => nav(`/tests/${l.id}/live`)}>
                            <td className="primary" data-label="Candidate">
                              <b>
                                {l.first_name} {l.last_name}
                              </b>
                              <div className="dim">{l.role_title}</div>
                            </td>
                            <td data-label="Progress">
                              <div className="row" style={{ gap: 8 }}>
                                <div className="progress" style={{ width: 90 }}>
                                  <i style={{ width: `${(l.answered / Math.max(1, l.total)) * 100}%` }} />
                                </div>
                                <span className="tabular dim">
                                  {l.answered}/{l.total}
                                </span>
                              </div>
                            </td>
                            <td data-label="Time left" className="tabular">
                              <span className="row" style={{ gap: 6 }}>
                                <Clock size={14} /> {left} min
                              </span>
                              {quiet && <div className="dim">No signal for {Math.round((Date.now() - new Date(l.last_seen_at).getTime()) / 60000)} min</div>}
                            </td>
                            <td data-label="Warnings">
                              {l.violation_count ? (
                                <Badge tone="bad">
                                  <AlertTriangle size={12} /> {l.violation_count}
                                </Badge>
                              ) : (
                                <Badge tone="good">None</Badge>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {can("assess") && (
            <div className="card">
              <div className="card-head">
                <h2>Recently submitted</h2>
                <Link to="/tests?status=submitted" className="btn btn-sm btn-ghost">
                  All assessments
                </Link>
              </div>
              {!data?.recent.length ? (
                <Empty title="No assessments submitted yet" />
              ) : (
                <table className="tbl stackable">
                  <thead className="sr-only">
                    <tr>
                      <th>Candidate</th>
                      <th>Submitted</th>
                      <th>Score</th>
                      <th>Result or suggestion</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recent.slice(0, 5).map((t) => (
                      <tr key={t.id} className="clickable" onClick={() => nav(`/tests/${t.id}`)}>
                        <td className="primary" data-label="Candidate">
                          <b>
                            {t.first_name} {t.last_name}
                          </b>{" "}
                          {t.is_demo && <SampleBadge />}
                          <div className="dim">{t.role_title}</div>
                        </td>
                        <td data-label="Submitted" className="dim">
                          {fmtDateTime(t.submitted_at)}
                        </td>
                        <td data-label="Score" className="num tabular">
                          {t.overall == null ? "—" : `${t.overall}%`}
                        </td>
                        <td data-label={t.outcome ? "Result" : "Suggestion"}>
                          {/* a confirmed result says Passed or Unsuccessful; anything else is only the score band's suggestion until HR confirms */}
                          {t.outcome ? (
                            <Badge tone={t.outcome === "passed" ? "good" : "bad"}>{t.outcome === "passed" ? "Passed" : "Unsuccessful"}</Badge>
                          ) : (
                            <span className="row" style={{ gap: 6 }}>
                              {t.recommendation ? <Badge tone={recommendationTone(t.recommendation)}>{recommendationLabel(t.recommendation)}</Badge> : <Badge tone="dim">Marking</Badge>}
                              <Badge tone="warn">To confirm</Badge>
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

        </div>

        <div className="stack">
          {interviewerOnly && data?.interviewing && <ToInterviewCard rows={data.interviewing.toInterview} />}
          {can("interview") && !interviewerOnly && <UpcomingCard rows={data?.upcoming ?? []} canManage={canManage} title="Upcoming interviews" />}
          {data?.team && <TeamCard t={data.team} canPay={can("pay")} canTeam={can("team")} compact={!teamOnly} />}

        </div>
      </div>

      {issue && (
        <IssueTestModal
          onClose={() => {
            setIssue(false);
            reload();
          }}
        />
      )}
      {addCand && <AddCandidateModal onClose={() => setAddCand(false)} onCreated={(id) => nav(`/candidates/${id}`)} />}
      {demoAsk && <DemoModal mode={demoAsk} counts={data?.demo ?? null} onClose={() => setDemoAsk(null)} onDone={() => { setDemoAsk(null); reload(); }} />}
    </div>
  );
}

function Tile({ to, icon, tone, value, label }: { to?: string; icon: ReactNode; tone: string; value?: number | string; label: string }) {
  const body = (
    <>
      <div className="pl-tile-top">
        <div className="val">{value ?? "–"}</div>
        <div className={`ic t-${tone}`} aria-hidden="true">
          {icon}
        </div>
      </div>
      <div className="lbl">{label}</div>
    </>
  );
  return to ? (
    <Link to={to} className="card pl-tile" role="listitem">
      {body}
    </Link>
  ) : (
    <div className="card pl-tile" role="listitem">
      {body}
    </div>
  );
}

function OpenScorecards({ rows }: { rows: NonNullable<Dash["interviewing"]>["open"] }) {
  if (!rows.length) return null;
  return (
    <div className="card">
      <div className="card-head">
        <h2>Scorecards to finish</h2>
        <Badge tone="warn">{rows.length}</Badge>
      </div>
      <div className="pl-list">
        {rows.map((i) => (
          <div key={i.id} className="pl-item">
            <div className="pl-item-main">
              <div className="row" style={{ gap: 6 }}>
                <b>
                  {i.first_name} {i.last_name}
                </b>
                {i.is_demo && <SampleBadge />}
              </div>
              <div className="dim">
                {i.position ?? ""} · {kindLabel(i.kind)} · last saved {fmtDateTime(i.updated_at)}
              </div>
            </div>
            <div className="pl-item-actions">
              <Link className="btn btn-sm btn-primary" to={`/interviews/${i.id}`}>
                <Play size={14} /> Continue
              </Link>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function UpcomingCard({ rows, canManage, title }: { rows: Upcoming[]; canManage: boolean; title: string }) {
  const today = new Date().toDateString();
  return (
    <div className="card">
      <div className="card-head">
        <h2>{title}</h2>
        <Link to="/interviews" className="btn btn-sm btn-ghost">
          All
        </Link>
      </div>
      {!rows.length ? (
        <Empty icon={<CalendarClock size={30} />} title="No interviews booked">
          {canManage ? "Book one from a candidate's page." : null}
        </Empty>
      ) : (
        <div className="pl-list">
          {rows.map((u) => (
            <Link key={u.id} to={`/candidates/${u.candidate_id}`} className="pl-item" style={{ textDecoration: "none", color: "inherit" }}>
              <div className="pl-item-main">
                <div className="row" style={{ gap: 6 }}>
                  <b>
                    {u.first_name} {u.last_name}
                  </b>
                  {u.is_demo && <SampleBadge />}
                  {new Date(u.scheduled_at).toDateString() === today && <Badge tone="violet">Today</Badge>}
                </div>
                <div className="dim">{u.position ?? ""}</div>
                <div className="muted" style={{ fontSize: 13 }}>
                  {fmtWhen(u.scheduled_at)} · {kindLabel(u.kind)}
                </div>
                {u.location && <div className="dim">{/^https?:\/\//i.test(u.location) ? `Online${u.platform ? `, ${u.platform}` : ""}` : u.location}</div>}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function ToInterviewCard({ rows }: { rows: NonNullable<Dash["interviewing"]>["toInterview"] }) {
  return (
    <div className="card">
      <div className="card-head">
        <h2>Waiting for an interview</h2>
      </div>
      {!rows.length ? (
        <Empty icon={<CheckCircle2 size={30} />} title="Nobody is waiting" />
      ) : (
        <div className="pl-list">
          {rows.map((c) => (
            <Link key={c.id} to={`/candidates/${c.id}`} className="pl-item" style={{ textDecoration: "none", color: "inherit" }}>
              <div className="pl-item-main">
                <div className="row" style={{ gap: 6 }}>
                  <b>
                    {c.first_name} {c.last_name}
                  </b>
                  {c.is_demo && <SampleBadge />}
                </div>
                <div className="dim">{c.position ?? "No position set"}</div>
                <NextActionLine next={c.next} />
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** Finance's main view: this month's pay, and who is away. */
function PayLeaveCards({ t, canPay, canTeam }: { t: TeamFigures; canPay: boolean; canTeam: boolean }) {
  const left = Math.max(0, t.pay_expected - t.pay_entered);
  return (
    <>
      {canPay && (
        <div className="card card-pad stack" style={{ gap: 10 }}>
          <div className="row-between">
            <h2>Pay for {monthName(t.period)}</h2>
            <Badge tone={left ? "warn" : "good"}>{left ? `${left} to enter` : "All entered"}</Badge>
          </div>
          <div className="stat" style={{ padding: 0 }}>
            <div className="val">
              {t.pay_entered} <span className="dim" style={{ fontSize: 15, fontWeight: 500 }}>of {t.pay_expected} entered</span>
            </div>
          </div>
          <div className="progress" aria-hidden="true">
            <i style={{ width: `${t.pay_expected ? Math.round((t.pay_entered / t.pay_expected) * 100) : 0}%` }} />
          </div>
          <div>
            <Link className="btn btn-primary btn-sm" to="/pay">
              <Wallet size={14} /> {left ? "Enter this month's pay" : "Open pay"}
            </Link>
          </div>
        </div>
      )}
      {canTeam && (
        <div className="card card-pad stack" style={{ gap: 10 }}>
          <div className="row-between">
            <h2>Leave</h2>
            <Link className="btn btn-sm btn-ghost" to="/leave">
              Open leave
            </Link>
          </div>
          <dl className="kv">
            <dt className="muted">On leave today</dt>
            <dd style={{ margin: 0 }}>{t.on_leave_today}</dd>
            <dt className="muted">Starting in the next 2 weeks</dt>
            <dd style={{ margin: 0 }}>{t.leave_next_14}</dd>
            <dt className="muted">Requests to decide</dt>
            <dd style={{ margin: 0 }}>{t.leave_requested ? <Badge tone="warn">{t.leave_requested}</Badge> : 0}</dd>
          </dl>
        </div>
      )}
    </>
  );
}

/** Headcount and what is coming up for the team; a short version beside the recruitment view. */
function TeamCard({ t, canPay, canTeam, compact }: { t: TeamFigures; canPay: boolean; canTeam: boolean; compact: boolean }) {
  return (
    <div className="card card-pad stack" style={{ gap: 10 }}>
      <div className="row-between">
        <h3>Team</h3>
        {canTeam && (
          <Link className="btn btn-sm btn-ghost" to="/team">
            <IdCard size={14} /> Employees
          </Link>
        )}
      </div>
      <dl className="kv">
        <dt className="muted">Headcount</dt>
        <dd style={{ margin: 0 }}>
          <Users size={13} style={{ verticalAlign: -2 }} /> {t.headcount}
          {t.on_notice ? <span className="dim"> · {t.on_notice} on notice</span> : null}
        </dd>
        {!!t.started_this_month && (
          <>
            <dt className="muted">Started this month</dt>
            <dd style={{ margin: 0 }}>{t.started_this_month}</dd>
          </>
        )}
        <dt className="muted">Starting in the next 30 days</dt>
        <dd style={{ margin: 0 }}>{t.starting_soon && canTeam ? <Link to="/team?show=starting">{t.starting_soon}</Link> : t.starting_soon}</dd>
        <dt className="muted">Probation ending (30 days)</dt>
        <dd style={{ margin: 0 }}>{t.probation_ending}</dd>
        {canTeam && (
          <>
            <dt className="muted">Knowledge checks due (2 weeks)</dt>
            <dd style={{ margin: 0 }}>{t.knowledge_due ? <Link to="/knowledge">{t.knowledge_due}</Link> : 0}</dd>
          </>
        )}
        {canTeam && (
          <>
            <dt className="muted">Contracts waiting for signature</dt>
            <dd style={{ margin: 0 }}>{t.contracts_to_sign ? <Link to="/contracts">{t.contracts_to_sign}</Link> : 0}</dd>
          </>
        )}
        {compact && canPay && (
          <>
            <dt className="muted">Pay for {monthName(t.period)}</dt>
            <dd style={{ margin: 0 }}>
              <Link to="/pay">
                {t.pay_entered} of {t.pay_expected} entered
              </Link>
            </dd>
          </>
        )}
        {compact && canTeam && (
          <>
            <dt className="muted">On leave today</dt>
            <dd style={{ margin: 0 }}>
              <Plane size={13} style={{ verticalAlign: -2 }} /> {t.on_leave_today}
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}

function DemoModal({ mode, counts, onClose, onDone }: { mode: "load" | "remove"; counts: Dash["demo"]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // real candidates on a sample vacancy would lose their vacancy: they have to be moved first
  const blocked = counts?.realOnSample ?? [];
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      if (mode === "load") {
        const r = await api.post<{ candidates: number; vacancies: number; employees: number }>("/api/demo/load");
        toast(`Sample data loaded: ${r.candidates} candidates, ${r.vacancies} vacancies, ${r.employees} employees`);
      } else {
        const r = await api.del<{ candidates: number; vacancies: number; employees: number }>("/api/demo");
        toast(`Sample data removed (${r.candidates} candidates, ${r.vacancies} vacancies, ${r.employees} employees)`);
      }
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={mode === "load" ? "Load sample data?" : "Remove sample data?"}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className={`btn ${mode === "load" ? "btn-primary" : "btn-danger"}`} onClick={go} disabled={busy || (mode === "remove" && !!blocked.length)}>
            {busy ? (mode === "load" ? "Loading…" : "Removing…") : mode === "load" ? "Load sample data" : "Remove sample data"}
          </button>
        </>
      }
    >
      {mode === "load" ? (
        <p className="muted" style={{ margin: 0 }}>
          Adds made-up vacancies, candidates and employees, marked Sample. Real records aren't touched.
        </p>
      ) : (
        <p className="muted" style={{ margin: 0 }}>
          Deletes {counts ? `${counts.candidates} sample candidates, ${counts.vacancies} vacancies and ${counts.employees} employees` : "the sample records"}. Real records aren't touched. Can't be undone.
        </p>
      )}
      {mode === "remove" && blocked.length > 0 && (
        <div className="callout t-warn" style={{ marginTop: 12 }}>
          <b>First move {blocked.length === 1 ? "this real candidate" : `these ${blocked.length} real candidates`} off the sample vacancies</b>
          Use Position › Change on each.
          <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
            {blocked.map((b) => (
              <li key={b.id}>
                <Link to={`/candidates/${b.id}`} onClick={onClose}>
                  {b.name}
                </Link>{" "}
                <span className="dim">· {b.vacancy}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <div className="callout t-bad" style={{ marginTop: 12 }}>{error}</div>}
    </Modal>
  );
}
