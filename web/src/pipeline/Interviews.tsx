// Interviews on the candidate page: book, move or cancel them, and open the scorecard.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarClock, CalendarPlus, MapPin, MessagesSquare, Play, Video, XCircle } from "lucide-react";
import { api, fmtDate } from "../api";
import { Badge, Empty, Field, Modal, decisionTone, useLoad, useToast, type Tone } from "../ui";
import { fmtWhen } from "./bits";
import { saInstant, saParts } from "@shared/sa-time";
import { ShowMoreButton, useShowMore } from "../components/ShowMore";
import { InterviewerLinksList, ShareInterviewButton, ShareInterviewModal } from "../components/InterviewerLinks";

export type InterviewRow = {
  id: number;
  status: "scheduled" | "in_progress" | "completed" | "cancelled";
  interview_date: string | null;
  interviewers: string | null;
  result: { total: number | null; decision: string } | null;
  scheduled_at: string | null;
  location: string | null;
  /** in person, or online with the meeting link in location */
  mode?: "in_person" | "online";
  platform?: string | null;
  duration_min: number;
  kind: "first" | "second" | "panel" | "other";
  cancel_reason: string | null;
  cancelled_at: string | null;
  completed_at: string | null;
  template_id: number;
  template_title: string;
  /** the role the scorecard is for, and how many of its questions are scored */
  template_role?: string | null;
  scored?: number;
};

export const PLATFORMS = ["Zoom", "Microsoft Teams", "Google Meet", "WhatsApp video"];
const isLink = (s: string | null | undefined) => /^https?:\/\//i.test(s ?? "");
/** Online: by its mode, or (booked before there was a choice) by a link as its place. */
export const isOnline = (iv: Pick<InterviewRow, "mode" | "location">) => iv.mode === "online" || (!iv.mode && isLink(iv.location));

export const KIND_LABEL: Record<string, string> = { first: "First interview", second: "Second interview", panel: "Panel interview", other: "Interview" };
const STATUS: Record<string, { label: string; tone: Tone }> = {
  scheduled: { label: "Booked", tone: "violet" },
  in_progress: { label: "In progress", tone: "warn" },
  completed: { label: "Completed", tone: "good" },
  cancelled: { label: "Cancelled", tone: "dim" },
};

/** Open the scorecard; a booked interview is marked as started first. */
export async function openScorecard(nav: (to: string) => void, iv: { id: number; status: string }) {
  if (iv.status === "scheduled") await api.post(`/api/interviews/${iv.id}/start`);
  nav(`/interviews/${iv.id}`);
}

export function InterviewsCard({
  candidateName = "the candidate",
  interviews,
  canSchedule,
  canRun,
  onSchedule,
  onReschedule,
  onChanged,
}: {
  candidateName?: string;
  interviews: InterviewRow[];
  canSchedule: boolean;
  canRun: boolean;
  onSchedule: () => void;
  onReschedule: (iv: InterviewRow) => void;
  onChanged: () => void;
}) {
  const nav = useNavigate();
  const toast = useToast();
  const [cancelling, setCancelling] = useState<InterviewRow | null>(null);
  const [switching, setSwitching] = useState<InterviewRow | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  // a link for an interviewer who can't be on the panel (22 Nov 2026)
  const [sharing, setSharing] = useState<InterviewRow | null>(null);
  const [linksTick, setLinksTick] = useState(0);
  // booked and running interviews always show; finished and cancelled ones start at the latest three
  const live = interviews.filter((iv) => iv.status === "scheduled" || iv.status === "in_progress");
  const done = interviews.filter((iv) => iv.status !== "scheduled" && iv.status !== "in_progress");
  const more = useShowMore(done, 3);
  const start = async (iv: InterviewRow) => {
    setBusy(iv.id);
    try {
      await openScorecard(nav, iv);
    } catch (e) {
      toast((e as Error).message, true);
      setBusy(null);
    }
  };
  return (
    <div className="card" id="interviews">
      <div className="card-head">
        <h2>Interviews</h2>
        {/* one booking at a time: while one is booked, it is moved with its own Reschedule */}
        {canSchedule && !interviews.some((iv) => iv.status === "scheduled") && (
          <button className="btn btn-sm" onClick={onSchedule}>
            <CalendarPlus size={14} /> Schedule interview
          </button>
        )}
      </div>
      {!interviews.length ? (
        <Empty icon={<MessagesSquare size={30} />} title="No interviews yet" />
      ) : (
        <div className="pl-list">
          {[...live, ...more.shown].map((iv) => {
            const late = iv.status === "scheduled" && iv.scheduled_at && new Date(iv.scheduled_at).getTime() < Date.now() - 2 * 3600_000;
            return (
              <div key={iv.id} className="pl-item">
                <div className="pl-item-main">
                  <div className="row" style={{ gap: 8 }}>
                    <b>{KIND_LABEL[iv.kind] ?? "Interview"}</b>
                    <Badge tone={STATUS[iv.status]?.tone ?? "dim"}>{STATUS[iv.status]?.label ?? iv.status}</Badge>
                    {iv.status === "completed" && iv.result && (
                      <Badge tone={decisionTone(iv.result.decision === "Incomplete" ? null : iv.result.decision)}>
                        {iv.result.total != null ? `${iv.result.total}/100 · ` : ""}
                        {iv.result.decision}
                      </Badge>
                    )}
                    {late && <Badge tone="warn">Time has passed</Badge>}
                  </div>
                  <div className="muted" style={{ marginTop: 2 }}>
                    {iv.scheduled_at ? (
                      <span className="row" style={{ gap: 5, display: "inline-flex" }}>
                        <CalendarClock size={13} /> {fmtWhen(iv.scheduled_at)} · {iv.duration_min} min
                      </span>
                    ) : (
                      fmtDate(iv.interview_date)
                    )}
                  </div>
                  {iv.location && (
                    <div className="dim row" style={{ gap: 5 }}>
                      {isOnline(iv) ? <Video size={12} /> : <MapPin size={12} />}
                      {isOnline(iv) && isLink(iv.location) ? (
                        <a href={iv.location} target="_blank" rel="noreferrer">
                          {iv.platform ? `${iv.platform} link` : "Online meeting link"}
                        </a>
                      ) : (
                        iv.location
                      )}
                    </div>
                  )}
                  <div className="dim">
                    {iv.template_title.split("—")[0]}
                    {iv.interviewers ? ` · ${iv.interviewers}` : ""}
                  </div>
                  {iv.status === "cancelled" && iv.cancel_reason && <div className="dim">Cancelled: {iv.cancel_reason}</div>}
                  {iv.status !== "cancelled" && <InterviewerLinksList interviewId={iv.id} canShare={canSchedule} reloadKey={linksTick} />}
                </div>
                <div className="pl-item-actions">
                  {iv.status === "scheduled" && canRun && (
                    <button className="btn btn-sm btn-primary" onClick={() => start(iv)} disabled={busy === iv.id}>
                      <Play size={14} /> {busy === iv.id ? "Opening…" : "Start scorecard"}
                    </button>
                  )}
                  {iv.status === "scheduled" && canSchedule && (
                    <>
                      <button className="btn btn-sm" onClick={() => onReschedule(iv)}>
                        Reschedule
                      </button>
                      <button className="btn btn-sm btn-danger" onClick={() => setCancelling(iv)} aria-label="Cancel this interview">
                        <XCircle size={14} /> Cancel
                      </button>
                    </>
                  )}
                  {(iv.status === "scheduled" || iv.status === "in_progress") && canSchedule && <ShareInterviewButton onClick={() => setSharing(iv)} />}
                  {(iv.status === "scheduled" || iv.status === "in_progress") && canSchedule && (
                    <button className="btn btn-sm btn-ghost" onClick={() => setSwitching(iv)} data-testid="change-scorecard">
                      Change scorecard
                    </button>
                  )}
                  {(iv.status === "in_progress" || iv.status === "completed") && canRun && (
                    <button className={`btn btn-sm ${iv.status === "in_progress" ? "btn-primary" : "btn-soft"}`} onClick={() => nav(`/interviews/${iv.id}`)}>
                      {iv.status === "in_progress" ? "Continue scorecard" : "Open scorecard"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          <ShowMoreButton hidden={more.hidden} open={more.open} onToggle={more.toggle} />
        </div>
      )}
      {sharing && (
        <ShareInterviewModal
          interviewId={sharing.id}
          candidateName={candidateName}
          onClose={() => setSharing(null)}
          onMade={() => setLinksTick((t) => t + 1)}
        />
      )}
      {switching && (
        <ChangeScorecardModal
          interview={switching}
          onClose={() => setSwitching(null)}
          onDone={() => {
            setSwitching(null);
            onChanged();
          }}
        />
      )}
      {cancelling && (
        <CancelInterviewModal
          interview={cancelling}
          onClose={() => setCancelling(null)}
          onDone={() => {
            setCancelling(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

type Tpl = { id: number; role_slug: string; title: string; minutes: number; round?: string };

/** The role's scorecard for this round: the harder second-interview one for a second interview, when there is one. */
export const scorecardFor = (templates: Tpl[], roleSlug: string | null, kind: string) =>
  templates.find((t) => t.role_slug === roleSlug && (t.round ?? "first") === (kind === "second" ? "second" : "first")) ??
  templates.find((t) => t.role_slug === roleSlug && (t.round ?? "first") === "first");

/** A scorecard's name without "— Structured Interview & Assessment Pack". */
const packName = (title: string) => title.split("—")[0]!.trim();

/** Another role's questions for a booked or started interview: the old scorecard and any scores on it go. */
function ChangeScorecardModal({ interview, onClose, onDone }: { interview: InterviewRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { data } = useLoad(() => api.get<{ templates: Tpl[] }>("/api/interviews/templates"), []);
  const [tid, setTid] = useState<number>(interview.template_id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const templates = [...(data?.templates ?? [])].sort((a, b) => a.title.localeCompare(b.title));
  const chosen = templates.find((t) => t.id === tid);
  const save = async () => {
    if (tid === interview.template_id) return onClose();
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/interviews/${interview.id}/scorecard`, { templateId: tid });
      toast(`Scorecard changed to ${packName(chosen?.title ?? "")}`);
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Change scorecard"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy || !data}>
            {busy ? "Saving…" : "Use this scorecard"}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <Field label="Scorecard">
          <select className="select" value={tid} onChange={(e) => setTid(Number(e.target.value))} data-testid="scorecard-select">
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {packName(t.title)}
                {t.id === interview.template_id ? " (now)" : ""}
              </option>
            ))}
          </select>
        </Field>
        {tid !== interview.template_id && !!interview.scored && (
          <div className="callout t-warn">
            The {interview.scored} question{interview.scored === 1 ? "" : "s"} already scored on {packName(interview.template_title)} are cleared.
          </div>
        )}
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}

/** The next weekday at 10:00, South African time. */
function nextWorkingMorning(): Date {
  let d = new Date(Date.now() + 86_400_000);
  while ([0, 6].includes(saParts(d).weekday)) d = new Date(d.getTime() + 86_400_000);
  return saInstant(saParts(d).date, "10:00");
}

/** Book an interview, or move one that is already booked. */
export function ScheduleInterviewModal({
  candidateId,
  candidateName,
  roleSlug,
  existing,
  defaultKind,
  onClose,
  onDone,
}: {
  candidateId: number;
  candidateName: string;
  roleSlug: string | null;
  existing?: InterviewRow | null;
  defaultKind?: InterviewRow["kind"];
  onClose: () => void;
  /** `moved`: an existing interview was moved (rather than a new one booked). */
  onDone: (when: string, moved: boolean) => void;
}) {
  const toast = useToast();
  const { data } = useLoad(() => api.get<{ templates: Tpl[] }>("/api/interviews/templates"), []);
  // what else is booked, to ask before two interviews land on the same slot
  const booked = useLoad(
    () => api.get<{ interviews: { id: number; status: string; scheduled_at: string | null; duration_min: number | null; candidate_id: number; first_name: string; last_name: string }[] }>("/api/interviews"),
    [],
  );
  // the day and time are South African, whatever the device's clock is set to
  const start = saParts(existing?.scheduled_at ? new Date(existing.scheduled_at) : nextWorkingMorning());
  const [kind, setKind] = useState<InterviewRow["kind"]>(existing?.kind ?? defaultKind ?? "first");
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time);
  const [duration, setDuration] = useState(existing?.duration_min ?? 60);
  // in person (an address) or online (Zoom, Teams…: the meeting link), so the invitation says the right thing
  const [online, setOnline] = useState(existing ? isOnline(existing) : false);
  const [place, setPlace] = useState(existing && !isOnline(existing) ? (existing.location ?? "") : "Puriflow office, Fourways");
  const [link, setLink] = useState(existing && isOnline(existing) ? (existing.location ?? "") : "");
  const [platform, setPlatform] = useState(existing?.platform || "Zoom");
  const location = online ? link.trim() : place.trim();
  const [interviewers, setInterviewers] = useState(existing?.interviewers ?? "");
  const [tid, setTid] = useState<number | "">(existing?.template_id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const templates = data?.templates ?? [];
  const chosen = tid || scorecardFor(templates, roleSlug, kind)?.id || "";

  const submit = async () => {
    setError(null);
    const when = saInstant(date, time);
    if (!date || !time || isNaN(when.getTime())) return setError("Choose the date and time.");
    if (!existing && !chosen) return setError("Choose the scorecard to use.");
    if (online && !/^https?:\/\/\S+$/i.test(link.trim())) return setError("Paste the meeting link (it starts with https://).");
    if (when.getTime() < Date.now() - 5 * 60_000 && !confirm("That time is in the past. Book it anyway?")) return;
    const end = when.getTime() + duration * 60_000;
    const clash = (booked.data?.interviews ?? []).find(
      (i) =>
        i.status === "scheduled" &&
        i.id !== existing?.id &&
        i.candidate_id !== candidateId &&
        !!i.scheduled_at &&
        new Date(i.scheduled_at).getTime() < end &&
        new Date(i.scheduled_at).getTime() + (i.duration_min ?? 60) * 60_000 > when.getTime(),
    );
    if (clash) {
      const from = saParts(new Date(clash.scheduled_at!)).time;
      const to = saParts(new Date(new Date(clash.scheduled_at!).getTime() + (clash.duration_min ?? 60) * 60_000)).time;
      if (!confirm(`${clash.first_name} ${clash.last_name} has an interview from ${from} to ${to} that day. Book this one at the same time anyway?`)) return;
    }
    const how = { location, mode: online ? "online" : "in_person", platform: online ? platform : undefined };
    setBusy(true);
    try {
      if (existing) {
        await api.post(`/api/interviews/${existing.id}/reschedule`, { scheduledAt: when.toISOString(), durationMin: duration, interviewers, ...how });
        toast(`Interview moved to ${fmtWhen(when.toISOString())}`);
      } else {
        await api.post("/api/interviews", { candidateId, templateId: chosen, scheduledAt: when.toISOString(), durationMin: duration, interviewers, kind, ...how });
        toast(`Interview booked for ${fmtWhen(when.toISOString())}`);
      }
      onDone(when.toISOString(), !!existing);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={existing ? `Reschedule: ${candidateName}` : `Schedule an interview with ${candidateName}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? "Saving…" : existing ? "Move interview" : "Book interview"}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        {!existing && (
          <div className="field">
            <span>Kind</span>
            <div className="pl-pills" role="group" aria-label="Kind of interview">
              {(["first", "second", "panel"] as const).map((k) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
                  {KIND_LABEL[k].replace(" interview", "")}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="grid grid-2">
          <Field label="Date">
            <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Time">
            <input className="input" type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
          <Field label="Duration">
            <select className="select" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
              {[30, 45, 60, 90, 120].map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </select>
          </Field>
          <Field label="Interviewers" hint="optional">
            <input className="input" value={interviewers} onChange={(e) => setInterviewers(e.target.value)} placeholder="e.g. Senior Manager, HR Manager" />
          </Field>
        </div>
        <div className="field">
          <span>Where</span>
          <div className="pl-pills" role="group" aria-label="In person or online">
            <button type="button" aria-pressed={!online} onClick={() => setOnline(false)} data-testid="interview-in-person">
              <MapPin size={13} /> In person
            </button>
            <button type="button" aria-pressed={online} onClick={() => setOnline(true)} data-testid="interview-online">
              <Video size={13} /> Online
            </button>
          </div>
        </div>
        {online ? (
          <div className="grid grid-2">
            <Field label="On">
              <select className="select" value={platform} onChange={(e) => setPlatform(e.target.value)}>
                {[...new Set([...PLATFORMS, platform])].map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </Field>
            <Field label="Meeting link">
              <input className="input" type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" data-testid="interview-link" />
            </Field>
          </div>
        ) : (
          <Field label="Address">
            <input className="input" value={place} onChange={(e) => setPlace(e.target.value)} />
          </Field>
        )}
        {!existing && (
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
        )}
        {!existing && data && !templates.length && <div className="callout t-warn">No interview scorecards are loaded yet, so an interview can't be booked.</div>}
        {!existing && templates.length > 0 && !templates.some((t) => t.role_slug === roleSlug) && (
          <p className="dim" style={{ margin: 0 }}>No scorecard for this role: choose the closest.</p>
        )}
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}

function CancelInterviewModal({ interview, onClose, onDone }: { interview: InterviewRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setError(null);
    if (reason.trim().length < 2) return setError("Say briefly why it was cancelled.");
    setBusy(true);
    try {
      await api.post(`/api/interviews/${interview.id}/cancel`, { reason });
      toast("Interview cancelled");
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Cancel this interview?"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Keep it
          </button>
          <button className="btn btn-danger" onClick={submit} disabled={busy}>
            {busy ? "Cancelling…" : "Cancel interview"}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="muted">
          {KIND_LABEL[interview.kind]} {interview.scheduled_at ? `on ${fmtWhen(interview.scheduled_at)}` : ""}
        </div>
        <Field label="Reason">
          <textarea className="textarea" rows={3} style={{ minHeight: 76 }} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Candidate asked to move it; not available this week" />
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}
