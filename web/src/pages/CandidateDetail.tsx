import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Send, Copy, MessageCircle, MessagesSquare, Clock, XCircle, Phone, Mail, Archive, BadgeCheck, CalendarPlus, Play, FileSignature, Inbox, MoveRight, Briefcase, Trash2, CalendarClock, Pencil, Link2, ClipboardList } from "lucide-react";
import { recommendationLabel, recommendationTone, stageIndex, stageInfo, stageLabel } from "@shared/stages";
import type { NextAction } from "@shared/next-action";
import { needsReason, regretTemplate, waPhone } from "@shared/next-action";
import { messageTemplate, type MessageTemplateId } from "@shared/candidate-messages";
import { api, fmtDate, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { Badge, Empty, Field, Modal, ScoreRing, STATUS_LABEL, copyText, decisionTone, statusTone, useLoad, useToast } from "../ui";
import { IssueTestModal, inviteMessage, testLink, usePublicUrl, useRoles } from "../components/IssueTest";
import { APPLICATION_FILE, DocumentsCard, type AskKind } from "../components/Documents";
import { AskDocumentsModal } from "../pipeline/AskDocuments";
import { CandidateDetailsRequest } from "../components/CandidateDetailsRequest";
import { SendForSigning } from "../components/SendForSigning";
import { candidatesListUrl } from "./Candidates";
import { UnlockButton } from "../components/Protected";
import { CandidateAi } from "../components/CandidateAi";
import { openChat } from "../components/TeamChat";
import { AttemptAiSummary } from "../components/AttemptAiSummary";
import { DaysInStage, SampleBadge, StageBadge, fmtWhen } from "../pipeline/bits";
import { StageMoveModal, cancelledNote, moveCandidate } from "../pipeline/StageMove";
import { DuplicateBanner, NotesCard, type NoteRow } from "../pipeline/Notes";
import { TimelineCard } from "../pipeline/Timeline";
import { ReferencesCard, type ReferenceRow } from "../pipeline/References";
import { CommsCard, type DocRequest, type MessageRow } from "../pipeline/Comms";
import { CandidateQuestions } from "../components/CandidateQuestions";
import { InterviewsCard, ScheduleInterviewModal, openScorecard, scorecardFor, type InterviewRow } from "../pipeline/Interviews";
import { useVacancyOptions } from "./Candidates";
import { CandidateDetailsCard, EditCandidateModal } from "../pipeline/CandidateDetails";
import { HireModal } from "../components/HireCandidate";
import { ShowMoreButton, useShowMore } from "../components/ShowMore";

type Attempt = {
  id: number;
  /** When HR sent the code; empty while it hasn't gone yet. */
  sent_at?: string | null;
  /** Only sent to people who send assessments (with the code anyone can start the test). */
  code: string | null;
  mode: string;
  status: string;
  expires_at: string;
  started_at: string | null;
  submitted_at: string | null;
  submit_reason: string | null;
  violation_count: number;
  role_title: string;
  duration_min: number;
  review_status: string;
  outcome: string | null;
  confirmed_at: string | null;
  ai_recommendation: string | null;
  result: {
    overall: number | null;
    decision: string;
    recommendation?: string;
    /** Set on results from the first version: their recommendation was worked out later from the score bands. */
    legacyDecision?: string;
    pendingManual?: number;
    sections: { title: string; pct: number | null }[];
  } | null;
};

type Detail = {
  candidate: {
    id: number;
    first_name: string;
    last_name: string;
    email: string | null;
    phone: string | null;
    stage: string;
    stage_changed_at: string;
    source: string | null;
    role_id: number | null;
    role_title: string | null;
    role_slug: string | null;
    vacancy_id: number | null;
    vacancy_title: string | null;
    vacancy_status: string | null;
    applied_at: string | null;
    screening: { q: string; a: string }[];
    keep_on_file: boolean;
    anonymised_at: string | null;
    details: Record<string, string> & { belowMinimum?: { said: string; minimum: number } };
    id_number: string | null;
    address: string | null;
    consent_at: string | null;
    notes: string | null;
    created_at: string;
    archived: boolean;
    is_demo: boolean;
  };
  next: NextAction;
  daysInStage: number;
  overdue: boolean;
  attempts: Attempt[];
  interviews: InterviewRow[];
  references: ReferenceRow[];
  notes: NoteRow[];
  messages: MessageRow[];
  history: { id: number; from_stage: string | null; to_stage: string; at: string; automatic: boolean; note: string | null; by_name: string | null }[];
  employeeId: number | null;
};

const REVIEW_LABEL: Record<string, string> = {
  ai_pending: "AI first marking is running",
  ai_marked: "AI marked: waiting for HR to confirm",
  ai_failed: "AI marking failed: mark by hand",
  confirmed: "Result confirmed",
};

const OFFER_STEPS = ["selected", "offer_pending", "offer_sent", "offer_accepted", "hired"] as const;
const OFFER_AREA = new Set(["final_review", "selected", "offer_pending", "offer_sent", "offer_accepted", "offer_declined", "hired"]);
const CLOSED = new Set(["rejected", "withdrawn", "talent_pool"]);

/** "from the earlier version": the label was worked out from the score bands for a result saved before v2. */
export const LegacyNote = ({ decision }: { decision?: string }) =>
  decision ? (
    <span className="dim" title={`The first version of the app called this result “${decision}”. The label now comes from the score bands.`}>
      from the earlier version
    </span>
  ) : null;

export function CandidateDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useAuth();
  const toast = useToast();
  const publicUrl = usePublicUrl();
  const { data, reload, pending } = useLoad(() => api.get<Detail>(`/api/candidates/${id}`), [id]);
  const [issue, setIssue] = useState(false);
  const [moving, setMoving] = useState<{ initial?: string; title?: string } | null>(null);
  const [schedule, setSchedule] = useState<{ existing?: InterviewRow; kind?: InterviewRow["kind"] } | null>(null);
  const [startNow, setStartNow] = useState(false);
  const [hiring, setHiring] = useState(false);
  const [editingCandidate, setEditingCandidate] = useState(false);
  const [compose, setCompose] = useState<MessageTemplateId | null>(null);
  // the documents checklist's "Ask for what's missing": what to ask for, then the link for the message
  const [asking, setAsking] = useState<AskKind[] | null>(null);
  // their details and documents through one Puriflow Forms link (16 Nov 2026)
  const [askDetails, setAskDetails] = useState(false);
  // their letters (a trial-week agreement, the offer) out to sign through Puriflow Forms (the owner, 16 Nov 2026)
  const [toSign, setToSign] = useState(false);
  const [docRequest, setDocRequest] = useState<DocRequest>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [params, setParams] = useSearchParams();
  const askReschedule = Number(params.get("reschedule")) || 0;
  const askMessage = params.get("message") ?? "";
  // from a "not signed yet" reminder (?sign=1&again=1): Send for signing, with what ran out ticked to go again
  const askSign = params.get("sign") === "1";
  const [again, setAgain] = useState(false);
  const asked = askReschedule ? `r${askReschedule}` : askMessage ? `m${askMessage}` : askSign ? `s${params.get("again") ?? ""}` : "";
  const handled = useRef("");

  // opened from the Interviews list with Reschedule or Message: that opens here at once, with no scrolling
  useEffect(() => {
    if (!data || !asked || handled.current === asked) return;
    handled.current = asked;
    const iv = askReschedule ? data.interviews.find((i) => i.id === askReschedule && i.status === "scheduled") : null;
    if (iv) setSchedule({ existing: iv });
    else if (askMessage && messageTemplate(askMessage)) setCompose(askMessage as MessageTemplateId);
    else if (askSign) {
      setAgain(params.get("again") === "1");
      setToSign(true);
    }
    setParams({}, { replace: true });
  }, [data, asked, askReschedule, askMessage, setParams]);

  if (!data) return <div className="content">{pending}</div>;
  const c = data.candidate;
  const name = `${c.first_name} ${c.last_name}`;
  const position = c.vacancy_title ?? c.role_title;
  const canManage = can("recruit.manage") || can("assess");
  const canAssess = can("assess");
  const canRun = can("interview");
  const lastTest = data.attempts.find((a) => a.status === "submitted");
  const latestAttempt = data.attempts[0];
  // a code waiting to be used: copy or cancel it from the top, without scrolling (the owner, 15 Oct 2026)
  const codeWaiting = canAssess ? data.attempts.find((a) => a.status === "issued" && a.code) : undefined;
  const lastInt = data.interviews.find((i) => i.status === "in_progress") ??
    [...data.interviews].filter((i) => i.status === "scheduled").sort((a, b) => +new Date(a.scheduled_at ?? 0) - +new Date(b.scheduled_at ?? 0))[0] ??
    data.interviews.find((i) => i.status === "completed") ??
    data.interviews[0];
  const nextBooked = data.interviews.filter((i) => i.status === "scheduled").sort((a, b) => +new Date(a.scheduled_at ?? 0) - +new Date(b.scheduled_at ?? 0))[0] ?? null;
  const closed = CLOSED.has(c.stage);
  // hired: the employee file carries on from here, so no more tests or interviews are offered
  const hired = c.stage === "hired";
  const showRefs = data.references.length > 0 || (!closed && stageIndex(c.stage) >= stageIndex("interview_completed"));
  const phase = stageInfo(c.stage)?.phase;
  const offerCardShown = OFFER_AREA.has(c.stage) && (canManage || can("team"));
  const interviewKind = c.stage === "interview_completed" || c.stage === "second_interview" || data.interviews.some((i) => i.status === "completed") ? "second" : "first";
  // sending an assessment or booking an interview belongs to these stages; anywhere else they sit under More actions
  const assessStep = canAssess && !closed && (phase === "applied" || phase === "shortlist" || phase === "assessment");
  // an interview is booked once they're shortlisted, never before (the owner, 25 Oct 2026)
  const shortlistedOrLater = stageIndex(c.stage) >= stageIndex("shortlisted");
  const interviewStep = canManage && !closed && !hired && shortlistedOrLater && phase !== "offer";
  const showInterviews = data.interviews.length > 0 || (!closed && phase !== "offer" && phase !== "hired");

  const update = async (body: Record<string, unknown>, msg = "Saved") => {
    try {
      const r = await api.patch<{ cancelled?: { interviews: number; tests: number } }>(`/api/candidates/${c.id}`, body);
      toast(`${msg}${cancelledNote(r.cancelled)}`);
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  const remove = async () => {
    setBusy("delete");
    try {
      await api.del(`/api/candidates/${c.id}`);
      toast(`${name} deleted`);
      nav(candidatesListUrl());
    } catch (e) {
      toast((e as Error).message, true);
      setBusy(null);
    }
  };

  const quickMove = async (stage: string) => {
    setBusy(stage);
    try {
      const { stage: landed, also } = await moveCandidate(c.id, stage);
      toast(`Moved to ${stageLabel(landed)}${also}`);
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  const scrollTo = (el: string) => document.getElementById(el)?.scrollIntoView({ behavior: "smooth", block: "start" });

  const startScorecard = async (iv: InterviewRow) => {
    try {
      await openScorecard(nav, iv);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  // The page's main button: the candidate's next action (the same one the board and lists show).
  // Offer and hire steps have their buttons on the offer card right below, so they aren't repeated here.
  const nextAction = (): { key: string; el: ReactNode } | null => {
    const t = data.next.target;
    if (t === "assessment") {
      if (lastTest && (c.stage === "assessment_completed" || c.stage === "assessment_sent" || c.stage === "assessment_in_progress") && canAssess)
        return {
          key: "review",
          el: (
            <Link className="btn btn-primary" to={`/tests/${lastTest.id}`}>
              Review the results
            </Link>
          ),
        };
      if (canAssess)
        return {
          key: "send",
          el: (
            <button className="btn btn-primary" onClick={() => setIssue(true)}>
              <Send size={16} /> Send an assessment
            </button>
          ),
        };
    }
    if (t === "interview") {
      // while one is booked, it's started or moved, never booked again (the owner, 15 Oct 2026)
      if (nextBooked && !canRun && canManage)
        return {
          key: "reschedule",
          el: (
            <button className="btn btn-primary" onClick={() => setSchedule({ existing: nextBooked })} data-testid="reschedule-top">
              <CalendarClock size={16} /> Reschedule
            </button>
          ),
        };
      if (lastInt?.status === "scheduled" && canRun)
        return {
          key: "scorecard",
          el: (
            <button className="btn btn-primary" onClick={() => startScorecard(lastInt)}>
              <Play size={16} /> Start scorecard
            </button>
          ),
        };
      if (lastInt?.status === "in_progress" && canRun)
        return {
          key: "scorecard",
          el: (
            <Link className="btn btn-primary" to={`/interviews/${lastInt.id}`}>
              Continue scorecard
            </Link>
          ),
        };
      if (canManage && !nextBooked)
        return {
          key: "schedule",
          el: (
            <button className="btn btn-primary" onClick={() => setSchedule({ kind: interviewKind })}>
              <CalendarPlus size={16} /> Schedule interview
            </button>
          ),
        };
    }
    if (t === "message" && canManage)
      return {
        key: "message",
        el: (
          <button className="btn btn-primary" onClick={() => setCompose((data.next.template as MessageTemplateId | undefined) ?? "regret_screening")}>
            <MessageCircle size={16} /> {data.next.template?.startsWith("regret") ? "Send the regret message" : "Send the message"}
          </button>
        ),
      };
    if (t === "references")
      return {
        key: "refs",
        el: (
          <button className="btn btn-primary" onClick={() => scrollTo("references")}>
            Go to reference checks
          </button>
        ),
      };
    if ((t === "offer" || t === "hire") && offerCardShown) return null;
    if (t === "offer" && canManage)
      return {
        key: "offer",
        el: (
          <button className="btn btn-primary" onClick={() => scrollTo("offer")}>
            Go to the offer
          </button>
        ),
      };
    if (t === "hire") {
      if (data.employeeId)
        return {
          key: "employee",
          el: (
            <Link className="btn btn-soft" to={`/team/${data.employeeId}`}>
              Open employee file
            </Link>
          ),
        };
      if (can("team.edit") && (c.stage === "offer_accepted" || c.stage === "hired"))
        return {
          key: "hire",
          el: (
            <button className="btn btn-primary" onClick={() => setHiring(true)}>
              <BadgeCheck size={16} /> Hire: create employee file
            </button>
          ),
        };
    }
    if (t === "stage" && canManage && c.stage === "interview_completed" && !nextBooked) {
      // the decision after an interview as buttons, the scorecard's suggestion as the main one (the owner, 15 Oct
      // 2026: "Decide: second interview, references or decline" had nothing to press)
      const said = lastInt?.status === "completed" ? lastInt.result?.decision : null;
      const main = said === "Second interview" ? "second" : said === "Decline" ? "decline" : "references";
      const choices: { k: string; el: (cls: string) => ReactNode }[] = [
        {
          k: "references",
          el: (cls) => (
            <button key="references" className={cls} disabled={!!busy} onClick={() => quickMove("reference_check")} data-testid="decide-references">
              <MoveRight size={16} /> {busy === "reference_check" ? "Moving…" : "Check references"}
            </button>
          ),
        },
        {
          k: "second",
          el: (cls) => (
            <button key="second" className={cls} onClick={() => setSchedule({ kind: "second" })} data-testid="decide-second">
              <CalendarPlus size={16} /> Book a second interview
            </button>
          ),
        },
        {
          k: "decline",
          el: (cls) => (
            <button key="decline" className={cls} onClick={() => setMoving({ initial: "rejected", title: `Decline ${c.first_name}` })} data-testid="decide-decline">
              <XCircle size={16} /> Decline
            </button>
          ),
        },
      ];
      return {
        key: "decide",
        el: <>{[...choices.filter((x) => x.k !== main).map((x) => x.el("btn")), choices.find((x) => x.k === main)!.el("btn btn-primary")]}</>,
      };
    }
    if (t === "stage" && canManage && data.next.moveTo) {
      const to = data.next.moveTo;
      // the obvious next stage in one click; closing someone off still asks for the reason ("Change stage" is in the Now panel)
      return {
        key: "move",
        el: (
          <button className="btn btn-primary" disabled={!!busy} onClick={() => (needsReason(to) ? setMoving({ initial: to }) : quickMove(to))}>
            <MoveRight size={16} /> {busy === to ? "Moving…" : `Move to ${stageLabel(to)}`}
          </button>
        ),
      };
    }
    return null;
  };
  const primary = nextAction();
  const liveCode = latestAttempt && (latestAttempt.status === "issued" || latestAttempt.status === "in_progress");
  // the owner, 26 Oct 2026: once an interview is done, the assessment goes from here, not from the Assessments tab
  const doneInt = data.interviews
    .filter((i) => i.status === "completed")
    .sort((a, b) => +new Date(b.completed_at ?? 0) - +new Date(a.completed_at ?? 0))[0];
  const testedSince =
    !!doneInt &&
    data.attempts.some((a) => {
      const at = a.submitted_at ?? a.started_at ?? a.sent_at;
      return !!at && new Date(at) > new Date(doneInt.completed_at ?? 0);
    });
  const afterInterview = canAssess && !closed && !hired && !!doneInt && !liveCode && !testedSince;
  const headerSend = ((assessStep && !lastTest) || afterInterview) && primary?.key !== "send" && primary?.key !== "review" && !liveCode;
  const headerSchedule = interviewStep && primary?.key !== "schedule" && primary?.key !== "decide" && !nextBooked;

  return (
    <div className="content">
      {/* back to the list as it was (its filter, search and vacancy): the owner, 17 Nov 2026 */}
      <Link to={candidatesListUrl()} className="btn btn-ghost btn-sm" style={{ marginBottom: 10 }}>
        <ArrowLeft size={15} /> Candidates
      </Link>
      <DuplicateBanner candidateId={c.id} version={`${c.phone}|${c.email}`} />
      {c.archived && <div className="callout t-info" style={{ marginBottom: 14 }}>Archived.</div>}
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <h1>
            {name} {c.is_demo && <SampleBadge />}
          </h1>
          <div className="sub row" style={{ gap: 14 }}>
            <span>
              {position ?? "No position set"}
              {c.applied_at ? ` · applied ${fmtDate(c.applied_at)}${c.source ? ` via ${c.source}` : ""}` : c.source ? ` · ${c.source}` : ""}
            </span>
            {c.phone && (
              <a href={`tel:${c.phone}`} className="row" style={{ gap: 5 }}>
                <Phone size={14} /> {c.phone}
              </a>
            )}
            {c.email && (
              <a href={`mailto:${c.email}`} className="row" style={{ gap: 5, overflowWrap: "anywhere" }}>
                <Mail size={14} /> {c.email}
              </a>
            )}
          </div>
        </div>
        <div className="row">
          {canManage && (
            <button className="btn" onClick={() => setEditingCandidate(true)} data-testid="edit-candidate-top">
              <Pencil size={16} /> Edit
            </button>
          )}
          {headerSchedule && (
            <button className="btn" onClick={() => setSchedule({ kind: interviewKind })} data-testid="schedule-top">
              <CalendarPlus size={16} /> Schedule interview
            </button>
          )}
          {nextBooked && canManage && primary?.key !== "reschedule" && (
            <button className="btn" onClick={() => setSchedule({ existing: nextBooked })} data-testid="reschedule-top">
              <CalendarClock size={16} /> Reschedule
            </button>
          )}
          {canManage && can("team.edit") && (
            <button className="btn" onClick={() => setToSign(true)} data-testid="sign-top">
              <FileSignature size={16} /> Send for signing
            </button>
          )}
          {headerSend && (
            <button className={`btn${afterInterview && !primary ? " btn-primary" : ""}`} onClick={() => setIssue(true)} data-testid="send-assessment-top">
              <Send size={16} /> Send an assessment
            </button>
          )}
          {primary?.el}
        </div>
      </div>

      {/* Now / Next / History: where they are, what happens next, how they got here */}
      <div className="card pl-strip" aria-label="Where this candidate is">
        <div>
          <div className="label">Now</div>
          <StageBadge stage={c.stage} />
          <div className="row" style={{ gap: 6 }}>
            <DaysInStage days={data.daysInStage} overdue={data.overdue} />
            <span className="dim">in this stage{data.overdue ? " · longer than usual" : ""}</span>
          </div>
          {canManage && (
            <button className="btn btn-sm" onClick={() => setMoving({})}>
              <MoveRight size={14} /> Change stage
            </button>
          )}
        </div>
        <div>
          <div className="label">Next</div>
          <div className={`pl-next-text${data.next.urgent ? " urgent" : ""}`}>{data.next.text}</div>
          {data.next.at && <div className="dim">{fmtWhen(data.next.at)}</div>}
          {codeWaiting && (
            <div className="row" style={{ gap: 6, marginTop: 6 }} data-testid="live-code">
              <span className="kbd">{codeWaiting.code}</span>
              {!codeWaiting.sent_at && <Badge tone="warn">Not sent</Badge>}
              <button
                className="btn btn-sm"
                onClick={() =>
                  copyText(testLink(publicUrl, codeWaiting.code ?? ""))
                    .then(() => {
                      toast("Link copied");
                      if (!codeWaiting.sent_at) api.post(`/api/attempts/${codeWaiting.id}/sent`, { via: "copy_link" }).then(reload).catch(() => {});
                    })
                    .catch(() => toast("Couldn't copy the link", true))
                }
              >
                <Link2 size={14} /> Copy link
              </button>
              <button
                className="btn btn-sm btn-danger"
                onClick={async () => {
                  if (!confirm("Cancel this access code? The candidate won't be able to start the assessment with it.")) return;
                  try {
                    await api.post(`/api/attempts/${codeWaiting.id}/cancel`);
                    toast("Access code cancelled");
                    reload();
                  } catch (e) {
                    toast((e as Error).message, true);
                  }
                }}
              >
                <XCircle size={14} /> Cancel code
              </button>
            </div>
          )}
        </div>
        <div>
          <div className="label">History</div>
          <ul className="pl-hist">
            {data.history.slice(0, 3).map((h) => (
              <li key={h.id}>
                <span title={[h.from_stage ? `${stageLabel(h.from_stage)} → ${stageLabel(h.to_stage)}` : `Started: ${stageLabel(h.to_stage)}`, h.note].filter(Boolean).join("\n")}>
                  <span className="pl-hist-to">{h.from_stage ? `→ ${stageLabel(h.to_stage)}` : `Started: ${stageLabel(h.to_stage)}`}</span>
                  {h.from_stage && <span className="pl-hist-from"> from {stageLabel(h.from_stage)}</span>}
                </span>
                <span className="dim nowrap">{fmtDate(h.at)}</span>
              </li>
            ))}
            {!data.history.length && <li>No stage changes yet.</li>}
          </ul>
          <a href="#timeline" onClick={(e) => { e.preventDefault(); scrollTo("timeline"); }} className="dim">
            Full timeline ({data.history.length} stage change{data.history.length === 1 ? "" : "s"})
          </a>
        </div>
      </div>

      {/* straight to a section instead of scrolling */}
      <nav className="row jump-links" aria-label="On this page">
        {[
          ["tests", "Assessments", data.attempts.length],
          ["interviews", "Interviews", data.interviews.length],
          ["messages", "Messages", data.messages.length],
          ["documents", "Documents", null],
          ["timeline", "Timeline", null],
        ]
          .filter(([id, , n]) => id !== "tests" || (n as number) > 0)
          .map(([id, label, n]) => (
            <a key={id as string} href={`#${id}`} onClick={(e) => { e.preventDefault(); scrollTo(id as string); }}>
              {label as string}
              {n ? ` (${n})` : ""}
            </a>
          ))}
      </nav>

      {OFFER_AREA.has(c.stage) && (canManage || can("team")) && (
        <OfferCard
          stage={c.stage}
          candidateId={c.id}
          employeeId={data.employeeId}
          canManage={canManage}
          busy={busy}
          onMove={quickMove}
          onMoveWith={(initial, title) => setMoving({ initial, title })}
          onHire={() => setHiring(true)}
        />
      )}

      <div className="grid grid-side">
        <div className="stack">
          {/* each fact once: the latest result (score, label, review state, AI points) in one card; codes sent are listed further down */}
          <div className="grid grid-2" style={{ alignItems: "start" }}>
            {lastTest ? (
              <AttemptAiSummary attemptId={lastTest.id} note={<LegacyNote decision={lastTest.result?.legacyDecision} />} />
            ) : (
              <div className="card card-pad">
                <div className="label">Assessment</div>
                <p className="muted" style={{ margin: "10px 0 0" }}>
                  {latestAttempt?.status === "issued"
                    ? `${latestAttempt.sent_at ? "Code sent" : "Code ready, not sent yet"}. It expires ${fmtDateTime(latestAttempt.expires_at)}.`
                    : latestAttempt?.status === "in_progress"
                      ? "The candidate is writing it now."
                      : "No assessment yet."}
                </p>
              </div>
            )}
            {showInterviews && <div className="card card-pad">
              <div className="label">Interview</div>
              {lastInt ? (
                <div className="row" style={{ marginTop: 10, gap: 14, alignItems: "flex-start" }}>
                  <ScoreRing value={lastInt.status === "completed" ? lastInt.result?.total ?? null : null} label="Interview score out of 100" />
                  <div style={{ minWidth: 0 }}>
                    {lastInt.status === "scheduled" ? (
                      <Badge tone="violet">Booked</Badge>
                    ) : lastInt.status === "cancelled" ? (
                      <Badge tone="dim">Cancelled</Badge>
                    ) : (
                      <Badge tone={decisionTone(lastInt.status === "completed" ? lastInt.result?.decision : null)}>{lastInt.status === "completed" ? lastInt.result?.decision ?? "Completed" : "In progress"}</Badge>
                    )}
                    <div className="dim" style={{ marginTop: 6 }}>
                      {lastInt.scheduled_at ? fmtWhen(lastInt.scheduled_at) : fmtDate(lastInt.interview_date)}
                      {lastInt.interviewers ? ` · ${lastInt.interviewers}` : ""}
                    </div>
                    {canRun && lastInt.status !== "cancelled" && !(primary?.key === "scorecard" && lastInt.status !== "completed") && (
                      <button className="btn btn-sm btn-soft" style={{ marginTop: 8 }} onClick={() => startScorecard(lastInt)}>
                        {lastInt.status === "completed" ? "Open scorecard" : lastInt.status === "scheduled" ? "Start scorecard" : "Continue interview"}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <p className="muted" style={{ marginTop: 10 }}>Not interviewed yet.</p>
              )}
            </div>}
          </div>

          <CandidateAi candidateId={c.id} vacancyId={c.vacancy_id} />

          {(c.details?.cvSummary || c.screening?.length > 0) && (
            <div className="card card-pad stack" style={{ gap: 10 }}>
              {c.details?.cvSummary && (
                <div>
                  <div className="label" style={{ marginBottom: 4 }}>CV summary</div>
                  <div>{c.details.cvSummary}</div>
                </div>
              )}
              {c.screening?.length > 0 && (
                <div>
                  <div className="label" style={{ marginBottom: 4 }}>Screening answers</div>
                  {c.screening.map((s, i) => (
                    <div key={i} style={{ marginBottom: 8 }}>
                      <div className="muted">{s.q}</div>
                      <div>{s.a || <span className="dim">No answer</span>}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {showInterviews && (
            <InterviewsCard
              candidateName={`${c.first_name} ${c.last_name}`}
              interviews={data.interviews}
              canSchedule={canManage && !closed && !hired && shortlistedOrLater}
              canRun={canRun}
              onSchedule={() => setSchedule({ kind: interviewKind })}
              onReschedule={(iv) => setSchedule({ existing: iv })}
              onChanged={reload}
            />
          )}
          {(canRun || canManage) && !c.anonymised_at && shortlistedOrLater && !closed && (
            <div className="card card-pad stack" style={{ gap: 10 }} id="questions">
              <h2>Questions to ask</h2>
              <CandidateQuestions candidateId={c.id} readOnly={!canRun} />
            </div>
          )}
          {canRun && canManage && !nextBooked && !hired && (
            <button className="btn" style={{ alignSelf: "flex-start" }} onClick={() => setStartNow(true)}>
              <Play size={15} /> Start an interview now
            </button>
          )}

          {showRefs && <ReferencesCard candidateId={c.id} refs={data.references} canEdit={canManage} onChange={reload} />}

          {canManage && (
            <CommsCard
              candidate={{ id: c.id, first_name: c.first_name, phone: c.phone, email: c.email, stage: c.stage, position }}
              messages={data.messages}
              interview={nextBooked ? { scheduled_at: nextBooked.scheduled_at, location: nextBooked.location, mode: nextBooked.mode, platform: nextBooked.platform } : null}
              test={codeWaiting?.code ? { link: testLink(publicUrl, codeWaiting.code), code: codeWaiting.code, expires_at: codeWaiting.expires_at } : null}
              onLogged={reload}
              openWith={compose}
              onOpened={() => setCompose(null)}
              docRequest={compose === "missing_documents" ? docRequest : null}
            />
          )}

          {/* the codes sent, when there is more to see than the result card above shows */}
          {(data.attempts.length > 1 || (latestAttempt && latestAttempt.id !== lastTest?.id)) && (
            <TestsCard candidate={c} attempts={data.attempts} publicUrl={publicUrl} canAssess={canAssess} onChanged={reload} />
          )}

          <div id="documents" />
          <DocumentsCard
            ownerType="candidate"
            ownerId={c.id}
            categories={["cv", "id", "certificate", "qualification", "licence", "sponsorship", "particulars", "other"]}
            checklist={APPLICATION_FILE}
            onAsk={canManage ? setAsking : undefined}
            extra={
              canManage && !data.employeeId ? (
                <div style={{ padding: "0 20px 12px" }}>
                  <button className="btn btn-sm" onClick={() => setAskDetails(true)} data-testid="ask-details">
                    <ClipboardList size={14} /> Ask for details and documents
                  </button>
                </div>
              ) : undefined
            }
            onApply={(x) =>
              update(
                {
                  ...(x.email && !c.email ? { email: x.email } : {}),
                  ...(x.phone && !c.phone ? { phone: x.phone } : {}),
                  details: {
                    ...(x.currentEmployer ? { currentEmployer: x.currentEmployer } : {}),
                    ...(x.yearsExperience != null ? { yearsExperience: String(x.yearsExperience) } : {}),
                    ...(x.highestQualification ? { qualification: x.highestQualification } : {}),
                    ...(x.summary ? { cvSummary: x.summary } : {}),
                  },
                },
                "Details updated from the document",
              )
            }
          />

          <TimelineCard candidateId={c.id} version={data} />
        </div>

        <div className="stack">
          <PositionCard candidate={c} canEdit={canManage} onEdit={() => setEditingCandidate(true)} />
          <CandidateDetailsCard c={c} canEdit={canManage} onEdit={() => setEditingCandidate(true)} />
          <NotesCard candidateId={c.id} notes={data.notes} legacy={c.notes} onAdded={reload} />
          {/* everyone who sees the candidate can ask the team about them; the rest is HR's */}
          <div className="card card-pad stack" style={{ gap: 8 }}>
            <h3>More actions</h3>
            {canManage && canAssess && !hired && !headerSend && primary?.key !== "send" && (
              <button className="btn btn-block" style={{ justifyContent: "flex-start" }} onClick={() => setIssue(true)}>
                <Send size={15} /> Send an assessment
              </button>
            )}
            {canManage && !hired && shortlistedOrLater && !headerSchedule && primary?.key !== "schedule" && !nextBooked && (
              <button className="btn btn-block" style={{ justifyContent: "flex-start" }} onClick={() => setSchedule({ kind: interviewKind })}>
                <CalendarPlus size={15} /> Schedule interview
              </button>
            )}
            <button className="btn btn-block" style={{ justifyContent: "flex-start" }} onClick={() => openChat({ channel: "hiring", candidate: { id: c.id, name } })} data-testid="ask-team">
              <MessagesSquare size={15} /> Ask the team
            </button>
            {canManage && c.stage !== "talent_pool" && c.stage !== "hired" && (
              <button className="btn btn-block" style={{ justifyContent: "flex-start" }} onClick={() => setMoving({ initial: "talent_pool", title: `Keep ${c.first_name} in the talent pool` })}>
                <Inbox size={15} /> Keep in talent pool
              </button>
            )}
            {canManage && (
              <button className="btn btn-block btn-ghost" style={{ justifyContent: "flex-start" }} onClick={() => update({ archived: !c.archived }, c.archived ? "Restored" : "Archived")}>
                <Archive size={15} /> {c.archived ? "Restore candidate" : "Archive candidate"}
              </button>
            )}
            {canManage && can("recruit.manage") && !data.employeeId && (
              <button className="btn btn-block btn-ghost" style={{ justifyContent: "flex-start", color: "var(--bad-fg)" }} onClick={() => setConfirmDelete(true)} data-testid="delete-candidate">
                <Trash2 size={15} /> Delete candidate
              </button>
            )}
          </div>
        </div>
      </div>

      {confirmDelete && (
        <Modal
          title={`Delete ${name}?`}
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setConfirmDelete(false)}>
                Keep them
              </button>
              <button className="btn btn-danger" disabled={busy === "delete"} onClick={remove} data-testid="confirm-delete-candidate">
                <Trash2 size={15} /> {busy === "delete" ? "Deleting…" : "Delete"}
              </button>
            </>
          }
        >
          <p>Their details, CV, documents, messages, interviews and test results are removed for good. This can't be undone.</p>
        </Modal>
      )}
      {issue && (
        <IssueTestModal
          candidate={c}
          onClose={() => {
            setIssue(false);
            reload();
          }}
        />
      )}
      {/* once hired, they're sent documents as the employee, so what comes back lands on the employee file */}
      {toSign && <SendForSigning {...(data.employeeId ? { employeeId: data.employeeId } : { candidateId: c.id })} again={again} onClose={() => { setToSign(false); setAgain(false); }} />}
      {askDetails && <CandidateDetailsRequest candidateId={c.id} position={position} onClose={() => setAskDetails(false)} />}
      {asking && (
        <AskDocumentsModal
          candidateId={c.id}
          missing={asking}
          onClose={() => setAsking(null)}
          onReady={(r) => {
            setAsking(null);
            setDocRequest(r);
            setCompose("missing_documents");
          }}
        />
      )}
      {moving && (
        <StageMoveModal
          candidate={{ id: c.id, name, stage: c.stage }}
          initial={moving.initial}
          title={moving.title}
          onClose={() => setMoving(null)}
          onMoved={(landed) => {
            setMoving(null);
            reload();
            // turned down: the regret message opens at once, ready to send (the owner, 15 Oct 2026)
            if (canManage && (landed === "rejected" || landed === "assessment_failed"))
              setCompose(
                landed === "assessment_failed"
                  ? "regret_assessment"
                  : regretTemplate({ interviewed: data.interviews.some((i) => i.status === "completed"), tested: !!lastTest }),
              );
          }}
        />
      )}
      {schedule && (
        <ScheduleInterviewModal
          candidateId={c.id}
          candidateName={c.first_name}
          roleSlug={c.role_slug}
          existing={schedule.existing}
          defaultKind={schedule.kind}
          onClose={() => setSchedule(null)}
          onDone={(_when, moved) => {
            setSchedule(null);
            reload();
            // the message straight away: the invitation, or that it has moved (the owner, 15 Oct 2026)
            if (canManage) setCompose(moved ? "interview_moved" : "interview_invite");
          }}
        />
      )}
      {startNow && (
        <StartInterviewModal
          candidateId={c.id}
          roleSlug={c.role_slug}
          defaultKind={data.interviews.some((i) => i.status === "completed") ? "second" : "first"}
          onClose={() => setStartNow(false)}
        />
      )}
      {editingCandidate && (
        <EditCandidate
          c={c}
          interviews={data.interviews}
          codes={data.attempts}
          canCancelCodes={canAssess}
          onClose={() => setEditingCandidate(false)}
          onSaved={() => {
            setEditingCandidate(false);
            reload();
          }}
        />
      )}
      {hiring && (
        <HireModal
          candidate={{ id: c.id, first_name: c.first_name, last_name: c.last_name, vacancy_title: c.vacancy_title }}
          onClose={() => setHiring(false)}
          onHired={() => reload()}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- offer

function OfferCard({
  stage,
  candidateId,
  employeeId,
  canManage,
  busy,
  onMove,
  onMoveWith,
  onHire,
}: {
  stage: string;
  candidateId: number;
  employeeId: number | null;
  canManage: boolean;
  busy: string | null;
  onMove: (stage: string) => void;
  onMoveWith: (stage: string, title: string) => void;
  onHire: () => void;
}) {
  const { can } = useAuth();
  const cur = OFFER_STEPS.indexOf(stage as (typeof OFFER_STEPS)[number]);
  const btn = (to: string, label: string, primary = true) => (
    <button className={`btn btn-sm ${primary ? "btn-primary" : ""}`} disabled={!!busy} onClick={() => onMove(to)}>
      {busy === to ? "Moving…" : label}
    </button>
  );
  return (
    <div className="card" id="offer" style={{ marginBottom: 16 }}>
      <div className="card-head" style={{ flexWrap: "wrap" }}>
        <h2>Decision and offer</h2>
        <div className="pl-steps" aria-label="Offer progress">
          {OFFER_STEPS.map((s, i) => (
            <span key={s} className={stage === s ? "cur" : cur > i ? "done" : ""} aria-current={stage === s ? "step" : undefined}>
              {stageLabel(s)}
            </span>
          ))}
          {stage === "offer_declined" && <span className="bad">Offer declined</span>}
        </div>
      </div>
      <div className="card-body row" style={{ gap: 8 }}>
        {canManage && stage === "final_review" && btn("selected", "Select this candidate")}
        {canManage && stage === "selected" && btn("offer_pending", "Prepare the offer")}
        {canManage && stage === "offer_pending" && btn("offer_sent", "Mark the offer as sent")}
        {canManage && stage === "offer_sent" && (
          <>
            {btn("offer_accepted", "Offer accepted")}
            <button className="btn btn-sm btn-danger" disabled={!!busy} onClick={() => onMoveWith("offer_declined", "Offer declined")}>
              Offer declined
            </button>
          </>
        )}
        {canManage && stage === "offer_declined" && (
          <button className="btn btn-sm" onClick={() => onMoveWith("offer_pending", "Reopen the offer")}>
            Make a new offer
          </button>
        )}
        {(stage === "offer_accepted" || stage === "hired") &&
          (employeeId ? (
            <Link className="btn btn-sm btn-soft" to={`/team/${employeeId}`}>
              <Briefcase size={14} /> Open employee file
            </Link>
          ) : can("team.edit") ? (
            <button className="btn btn-sm btn-primary" onClick={onHire}>
              <BadgeCheck size={14} /> Hire: create employee file
            </button>
          ) : (
            <span className="dim">Team creates the employee file.</span>
          ))}
        {can("team") && (
          <Link className="btn btn-sm btn-ghost" to={`/letters?candidate=${candidateId}`}>
            <FileSignature size={14} /> Prepare offer letter
          </Link>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- position

function PositionCard({ candidate: c, canEdit, onEdit }: { candidate: Detail["candidate"]; canEdit: boolean; onEdit: () => void }) {
  return (
    <div className="card card-pad">
      <div className="row-between" style={{ marginBottom: 10 }}>
        <h3>Position</h3>
        {canEdit && (
          <button className="btn btn-sm btn-ghost" onClick={onEdit} data-testid="change-position">
            Change
          </button>
        )}
      </div>
      <dl className="kv">
        <dt className="muted">Vacancy</dt>
        <dd style={{ margin: 0 }}>
          {c.vacancy_id ? <Link to={`/vacancies/${c.vacancy_id}`}>{c.vacancy_title}</Link> : <span className="dim">None</span>}
          {c.vacancy_status && c.vacancy_status !== "open" ? <span className="dim"> ({c.vacancy_status})</span> : null}
        </dd>
        <dt className="muted">Role</dt>
        <dd style={{ margin: 0 }}>{c.role_title ?? <span className="dim">Not set</span>}</dd>
      </dl>
    </div>
  );
}

/** The edit window with the role and vacancy lists it chooses from. */
function EditCandidate(props: Omit<Parameters<typeof EditCandidateModal>[0], "roles" | "vacancies">) {
  const roles = useRoles();
  const vacancies = useVacancyOptions();
  return <EditCandidateModal {...props} roles={roles} vacancies={vacancies} />;
}

// ---------------------------------------------------------------- assessments table

function TestsCard({
  candidate: c,
  attempts,
  publicUrl,
  canAssess,
  onChanged,
}: {
  candidate: Detail["candidate"];
  attempts: Attempt[];
  publicUrl: string;
  canAssess: boolean;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);
  const wa = waPhone(c.phone);
  // live codes and tests being written or marked always show; finished and cancelled ones start at the latest three
  const live = attempts.filter((a) => a.status === "issued" || a.status === "in_progress" || a.status === "submitted");
  const more = useShowMore(attempts.filter((a) => !live.includes(a)), 3);
  // sending (copy, WhatsApp) records that the code went, the first time
  const sentVia = (a: Attempt, via: string) => {
    if (a.sent_at) return;
    api.post(`/api/attempts/${a.id}/sent`, { via }).then(onChanged).catch(() => {});
  };
  const act = async (id: number, fn: () => Promise<unknown>, ok: string) => {
    setBusy(id);
    try {
      await fn();
      toast(ok);
      onChanged();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="card" id="tests">
      <div className="card-head">
        <h2>Assessments sent</h2>
      </div>
      {!attempts.length ? (
        <Empty title="No assessments sent" />
      ) : (
        <div className="table-wrap">
          <table className="tbl stackable">
            <thead>
              <tr>
                {canAssess && <th>Code</th>}
                <th>Position</th>
                <th>Status</th>
                <th>Result</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {[...live, ...more.shown].map((a) => {
                const msg = a.code ? inviteMessage({ firstName: c.first_name, role: a.role_title, url: publicUrl, code: a.code, minutes: a.duration_min, expires: a.expires_at, mode: a.mode }) : "";
                const rec = a.result?.recommendation && a.result.recommendation !== "pending" ? recommendationLabel(a.result.recommendation) : "Marking";
                return (
                  <tr key={a.id}>
                    {canAssess && (
                      <td className="primary" data-label="Code">
                        <span className="kbd">{a.code}</span>
                        <div className="dim">{a.mode === "remote" ? "Remote" : "At office"}</div>
                      </td>
                    )}
                    <td className={canAssess ? undefined : "primary"} data-label="Position">
                      {a.role_title}
                      {!canAssess && <div className="dim">{a.mode === "remote" ? "Remote" : "At office"}</div>}
                    </td>
                    <td data-label="Status">
                      {a.status === "issued" && !a.sent_at ? <Badge tone="warn">Not sent</Badge> : <Badge tone={statusTone(a.status)}>{STATUS_LABEL[a.status] ?? a.status}</Badge>}
                      <div className="dim">
                        {a.status === "issued" ? `Expires ${fmtDateTime(a.expires_at)}` : a.submitted_at ? fmtDateTime(a.submitted_at) : a.started_at ? `Started ${fmtDateTime(a.started_at)}` : ""}
                      </div>
                    </td>
                    <td data-label="Result">
                      {a.result ? (
                        <>
                          <Badge tone={a.outcome === "passed" ? "good" : a.outcome === "unsuccessful" ? "bad" : recommendationTone(a.result.recommendation)}>
                            {a.result.overall != null ? `${a.result.overall}% · ` : ""}
                            {a.outcome === "passed" ? "Passed" : a.outcome === "unsuccessful" ? "Unsuccessful" : rec}
                          </Badge>
                          {REVIEW_LABEL[a.review_status] && <div className="dim">{REVIEW_LABEL[a.review_status]}</div>}
                          <LegacyNote decision={a.result.legacyDecision} />
                        </>
                      ) : (
                        <span className="dim">—</span>
                      )}
                    </td>
                    <td className="num">
                      <div className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                        {a.status === "issued" && canAssess && (
                          <>
                            <button
                              className="btn btn-sm"
                              onClick={() =>
                                copyText(testLink(publicUrl, a.code ?? ""))
                                  .then(() => (toast("Link copied"), sentVia(a, "copy_link")))
                                  .catch(() => toast("Couldn't copy the link", true))
                              }
                              title="Copy the test link"
                              aria-label="Copy the test link"
                              data-testid="copy-test-link"
                            >
                              <Link2 size={14} />
                            </button>
                            <button
                              className="btn btn-sm"
                              onClick={() =>
                                copyText(msg)
                                  .then(() => (toast("Invitation copied"), sentVia(a, "copy_message")))
                                  .catch(() => toast("Couldn't copy the invitation", true))
                              }
                              title="Copy the invitation"
                              aria-label="Copy the invitation"
                            >
                              <Copy size={14} />
                            </button>
                            {wa && (
                              <a className="btn btn-sm" href={`https://wa.me/${wa}?text=${encodeURIComponent(msg)}`} target="_blank" rel="noreferrer" title="Send on WhatsApp" aria-label="Send the invitation on WhatsApp" onClick={() => sentVia(a, "whatsapp")}>
                                <MessageCircle size={14} />
                              </a>
                            )}
                            {canAssess && (
                              <button
                                className="btn btn-sm btn-danger"
                                title="Cancel this code"
                                aria-label="Cancel this access code"
                                disabled={busy === a.id}
                                onClick={() => {
                                  if (!confirm("Cancel this access code? The candidate won't be able to start the assessment with it.")) return;
                                  act(a.id, () => api.post(`/api/attempts/${a.id}/cancel`), "Access code cancelled");
                                }}
                              >
                                <XCircle size={14} />
                              </button>
                            )}
                          </>
                        )}
                        {a.status === "expired" && canAssess && (
                          <button className="btn btn-sm" disabled={busy === a.id} onClick={() => act(a.id, () => api.post(`/api/attempts/${a.id}/extend`, { hours: 48 }), "Code extended by 48 hours")}>
                            <Clock size={14} /> {busy === a.id ? "Extending…" : "Extend"}
                          </button>
                        )}
                        {(a.status === "submitted" || a.status === "in_progress") && canAssess && (
                          <Link className="btn btn-sm btn-soft" to={`/tests/${a.id}`}>
                            Open
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <ShowMoreButton hidden={more.hidden} open={more.open} onToggle={more.toggle} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- start an interview now (walk-in)

function StartInterviewModal({ candidateId, roleSlug, defaultKind, onClose }: { candidateId: number; roleSlug: string | null; defaultKind: "first" | "second"; onClose: () => void }) {
  const nav = useNavigate();
  const { data, error: tplError } = useLoad(() => api.get<{ templates: { id: number; role_slug: string; title: string; minutes: number; round?: string }[] }>("/api/interviews/templates"), []);
  const [tid, setTid] = useState<number | "">("");
  // after a completed interview this is the second one, with its harder scorecard (the owner, 15 Oct 2026)
  const [kind, setKind] = useState<"first" | "second">(defaultKind);
  const [interviewers, setInterviewers] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const templates = data?.templates ?? [];
  const chosen = tid || scorecardFor(templates, roleSlug, kind)?.id || "";
  const start = async () => {
    if (!chosen) return setError("Choose an interview scorecard.");
    setBusy(true);
    try {
      const r = await api.post<{ id: number }>("/api/interviews", { candidateId, templateId: chosen, interviewers, kind });
      nav(`/interviews/${r.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Start an interview now"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={start} disabled={busy}>
            {busy ? "Opening…" : "Open scorecard"}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="field">
          <span>Kind</span>
          <div className="pl-pills" role="group" aria-label="Kind of interview">
            {(["first", "second"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => (setKind(k), setTid(""))} data-testid={`kind-${k}`}>
                {k === "first" ? "First" : "Second"}
              </button>
            ))}
          </div>
        </div>
        <Field label="Scorecard">
          <select className="select" value={chosen} onChange={(e) => setTid(e.target.value ? Number(e.target.value) : "")}>
            <option value="">Choose…</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
                {t.minutes ? ` (${t.minutes} min)` : ""}
              </option>
            ))}
          </select>
        </Field>
        {data && !templates.length && <div className="callout t-warn">No interview scorecards are loaded yet.</div>}
        {tplError && <div className="callout t-bad">Couldn't load the scorecards: {tplError}</div>}
        {templates.length > 0 && !templates.some((t) => t.role_slug === roleSlug) && (
          <p className="dim" style={{ margin: 0 }}>No scorecard for this role: choose the closest.</p>
        )}
        <Field label="Interviewers" hint="optional">
          <input className="input" value={interviewers} onChange={(e) => setInterviewers(e.target.value)} placeholder="e.g. Senior Manager, HR Manager" />
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}
