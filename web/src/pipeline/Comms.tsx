// Messages and calls. Templates are filled in for the candidate; staff send them from their
// own WhatsApp or email (nothing is sent automatically) and every use is logged here.
import { useEffect, useMemo, useState } from "react";
import { Copy, Mail, MessageCircle, MessageSquare, PenLine, PhoneCall } from "lucide-react";
import { Link } from "react-router-dom";
import { useSavedTexts } from "../messages";
import { CHANNEL_LABEL, MESSAGE_TEMPLATES, fillMessage, messageTemplate, templatesFor, type MessageTemplateId } from "@shared/candidate-messages";
import { waPhone } from "@shared/next-action";
import { api, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { Badge, Empty, Field, Modal, copyText, useAppConfig, useToast } from "../ui";
import { fmtWhen } from "./bits";

export type MessageRow = { id: number; channel: string; template: string | null; subject: string | null; body: string | null; at: string; by_name: string | null };

export type MessageWho = { id: number; first_name: string; phone: string | null; email: string | null; stage: string; position: string | null };
export type NextInterview = { scheduled_at: string | null; location: string | null; mode?: "in_person" | "online"; platform?: string | null } | null;
/** Their unused assessment, for the reminder: the direct link, the code and when it runs out. */
export type OpenTest = { link: string; code: string; expires_at: string | null } | null;
/** The documents checklist's upload link, for the "Missing documents" message. */
export type DocRequest = { missing: string; link: string; expires: string } | null;
const online = (i: NextInterview) => !!i && (i.mode === "online" || (!i.mode && /^https?:\/\//i.test(i.location ?? "")));

export function CommsCard({
  candidate,
  messages,
  interview,
  onLogged,
  openWith,
  onOpened,
  test = null,
  docRequest = null,
}: {
  candidate: MessageWho;
  messages: MessageRow[];
  interview: NextInterview;
  test?: OpenTest;
  docRequest?: DocRequest;
  onLogged: () => void;
  /** Open the composer with this template (e.g. straight after booking an interview). */
  openWith?: MessageTemplateId | null;
  onOpened?: () => void;
}) {
  const [compose, setCompose] = useState<MessageTemplateId | "pick" | null>(null);
  const [logging, setLogging] = useState(false);
  const [all, setAll] = useState(false);
  const active = openWith ?? (compose === "pick" ? null : compose);
  const open = !!openWith || compose !== null;
  const shown = all ? messages : messages.slice(0, 4);
  return (
    <div className="card" id="messages">
      <div className="card-head" style={{ flexWrap: "wrap" }}>
        <h2>Messages and calls</h2>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn btn-sm" onClick={() => setLogging(true)}>
            <PhoneCall size={14} /> Log a call or meeting
          </button>
          <button className="btn btn-sm btn-primary" onClick={() => setCompose("pick")}>
            <MessageSquare size={14} /> Send a message
          </button>
        </div>
      </div>
      {!messages.length ? (
        <Empty icon={<MessageSquare size={30} />} title="No messages logged yet">
        </Empty>
      ) : (
        <div className="pl-list">
          {shown.map((m) => (
            <div key={m.id} className="pl-item">
              <div className="pl-item-main">
                <div className="row" style={{ gap: 8 }}>
                  <Badge tone={m.channel === "phone" || m.channel === "in_person" ? "info" : "violet"}>{CHANNEL_LABEL[m.channel] ?? m.channel}</Badge>
                  <b>{m.template ? messageTemplate(m.template)?.label ?? m.template : m.subject ?? ""}</b>
                </div>
                {m.body && (
                  <div className="pl-note-body muted" style={{ marginTop: 4, fontSize: 13 }}>
                    {m.body.length > 220 ? `${m.body.slice(0, 220)}…` : m.body}
                  </div>
                )}
                <div className="dim" style={{ marginTop: 4 }}>
                  {m.by_name ?? "Someone"} · {fmtDateTime(m.at)}
                </div>
              </div>
            </div>
          ))}
          {messages.length > 4 && (
            <button className="btn btn-ghost btn-sm" style={{ margin: "4px 12px 10px" }} onClick={() => setAll((a) => !a)}>
              {all ? "Show fewer" : `Show all ${messages.length}`}
            </button>
          )}
        </div>
      )}
      {open && (
        <ComposeModal
          candidate={candidate}
          interview={interview}
          test={test}
          docRequest={docRequest}
          initial={active}
          onClose={() => {
            setCompose(null);
            onOpened?.();
          }}
          onLogged={onLogged}
        />
      )}
      {logging && (
        <LogModal
          candidateId={candidate.id}
          onClose={() => setLogging(false)}
          onLogged={() => {
            setLogging(false);
            onLogged();
          }}
        />
      )}
    </div>
  );
}

/** The message window: a ready-made message filled in for them, sent from your own WhatsApp or email, and logged. */
export function ComposeModal({
  candidate,
  interview,
  test = null,
  docRequest = null,
  initial,
  onClose,
  onLogged,
}: {
  candidate: MessageWho;
  interview: NextInterview;
  test?: OpenTest;
  docRequest?: DocRequest;
  initial: MessageTemplateId | null;
  onClose: () => void;
  onLogged: () => void;
}) {
  const { me, can } = useAuth();
  const toast = useToast();
  // HR's wording (Settings › Messages): filled in again when it arrives, unless the text was already changed here
  const saved = useSavedTexts();
  const templates = useMemo(() => {
    const list = templatesFor(candidate.stage, interview ? online(interview) : undefined);
    // a message opened from its own button (the upload link) heads the list
    const own = MESSAGE_TEMPLATES.find((t) => t.id === initial && t.ownButton);
    return own ? [own, ...list] : list;
  }, [candidate.stage, interview, initial]);
  const fill = (id: MessageTemplateId) =>
    fillMessage(
      id,
      {
        firstName: candidate.first_name,
        position: candidate.position ?? "",
        sender: me?.name.split(" ")[0],
        interviewWhen: interview?.scheduled_at ? fmtWhen(interview.scheduled_at) : null,
        // an online interview's place is its link: it goes in the online invitation, never as an address
        interviewWhere: online(interview) ? null : (interview?.location ?? null),
        interviewPlatform: online(interview) ? (interview?.platform ?? null) : null,
        interviewLink: online(interview) ? (interview?.location ?? null) : null,
        testLink: test?.link ?? null,
        accessCode: test?.code ?? null,
        completeBy: test?.expires_at ? fmtWhen(test.expires_at) : null,
        missingDocuments: docRequest?.missing ?? null,
        uploadLink: docRequest?.link ?? null,
        linkExpires: docRequest?.expires ?? null,
      },
      saved[id] ?? null,
    );
  // the invitation (or the move) that fits the booked interview: online (Zoom, Teams…) or in person
  const fits = (id: MessageTemplateId): MessageTemplateId => {
    const isOnline = online(interview);
    if (id === "interview_invite" && isOnline) return "interview_invite_online";
    if (id === "interview_invite_online" && interview && !isOnline) return "interview_invite";
    if (id === "interview_moved" && isOnline) return "interview_moved_online";
    if (id === "interview_moved_online" && interview && !isOnline) return "interview_moved";
    return id;
  };
  const [tid, setTid] = useState<MessageTemplateId>(fits(initial ?? templates[0].id));
  const [msg, setMsg] = useState(() => fill(fits(initial ?? templates[0].id)));
  // opened straight after booking, before the page has the booking: filled in again when it arrives, unless edited
  const [edited, setEdited] = useState(false);
  const booked = interview ? `${interview.scheduled_at}|${interview.location}|${interview.mode}|${interview.platform}` : "";
  useEffect(() => {
    if (edited) return;
    const id = fits(tid);
    setTid(id);
    setMsg(fill(id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booked, saved]);
  const blank = msg.missing.filter((m) => /\[/.test(m) || msg.body.includes(`[${m.toLowerCase()}]`));
  const [sent, setSent] = useState<string[]>([]);
  const wa = waPhone(candidate.phone);
  // with the careers mailbox set up, email goes from here, once HR has read it and pressed Send
  const emailOn = !!useAppConfig()?.emailEnabled;
  const [mailing, setMailing] = useState(false);
  const sendEmail = async () => {
    if (blank.length) return toast(`Add the ${blank.join(", ").toLowerCase()} first.`, true);
    setMailing(true);
    try {
      const r = await api.post<{ to: string }>(`/api/candidates/${candidate.id}/email`, { template: tid, subject: msg.subject, body: msg.body });
      toast(`Email sent to ${r.to}`);
      setSent((s) => [...s, "email"]);
      onLogged();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setMailing(false);
    }
  };

  const choose = (id: MessageTemplateId) => {
    setTid(id);
    setMsg(fill(id));
    setEdited(false);
  };

  // logging must never get in the way of sending: a failure is shown but the link still opens
  const log = async (channel: "whatsapp" | "email" | "other") => {
    try {
      await api.post(`/api/candidates/${candidate.id}/messages`, { channel, template: tid, subject: msg.subject, body: msg.body });
      setSent((s) => [...s, channel]);
      onLogged();
    } catch (e) {
      toast(`Couldn't log the message: ${(e as Error).message}`, true);
    }
  };

  return (
    <Modal
      wide
      title={`Message ${candidate.first_name}`}
      onClose={onClose}
      footer={
        <button className={`btn ${sent.length ? "btn-primary" : ""}`} onClick={onClose}>
          {sent.length ? "Done" : "Close"}
        </button>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="row" style={{ gap: 8, alignItems: "flex-end", flexWrap: "nowrap" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Field label="Message">
              <select className="select" value={tid} onChange={(e) => choose(e.target.value as MessageTemplateId)}>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                    {t.stages.includes(candidate.stage) ? " (suggested)" : ""}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {can("recruit.manage") && (
            <Link className="btn btn-ghost btn-sm" to={`/settings?tab=messages&m=${tid}`} title="Change this message's wording for everyone" data-testid="edit-wording">
              <PenLine size={14} /> Wording
            </Link>
          )}
        </div>
        <Field label="Email subject">
          <input className="input" value={msg.subject} onChange={(e) => (setEdited(true), setMsg((m) => ({ ...m, subject: e.target.value })))} />
        </Field>
        <Field label="Text">
          <textarea className="textarea" rows={9} value={msg.body} onChange={(e) => (setEdited(true), setMsg((m) => ({ ...m, body: e.target.value })))} />
        </Field>
        {blank.length > 0 && <div className="callout t-warn">Add the {blank.join(", ").toLowerCase()}.</div>}
        <div className="row">
          {wa ? (
            <a className="btn btn-primary" href={`https://wa.me/${wa}?text=${encodeURIComponent(msg.body)}`} target="_blank" rel="noreferrer" onClick={() => log("whatsapp")}>
              <MessageCircle size={16} /> Open WhatsApp
            </a>
          ) : (
            <button className="btn" disabled title="No valid cell number on file">
              <MessageCircle size={16} /> WhatsApp (no cell number)
            </button>
          )}
          {candidate.email && emailOn ? (
            <button className="btn" onClick={sendEmail} disabled={mailing || sent.includes("email")} data-testid="send-email">
              <Mail size={16} /> {mailing ? "Sending…" : sent.includes("email") ? "Email sent" : "Send email"}
            </button>
          ) : candidate.email ? (
            <a className="btn" href={`mailto:${candidate.email}?subject=${encodeURIComponent(msg.subject)}&body=${encodeURIComponent(msg.body)}`} onClick={() => log("email")}>
              <Mail size={16} /> Email
            </a>
          ) : (
            <button className="btn" disabled title="No email address on file">
              <Mail size={16} /> Email (no address)
            </button>
          )}
          <button
            className="btn"
            onClick={() =>
              copyText(msg.body)
                .then(() => {
                  toast("Message copied");
                  return log("other");
                })
                .catch(() => toast("Couldn't copy. Select the text and copy it yourself.", true))
            }
          >
            <Copy size={16} /> Copy
          </button>
        </div>
        {sent.length > 0 && (
          <p className="dim" style={{ margin: 0 }}>
            Logged: {sent.map((s) => CHANNEL_LABEL[s] ?? s).join(", ")}.
          </p>
        )}
      </div>
    </Modal>
  );
}

function LogModal({ candidateId, onClose, onLogged }: { candidateId: number; onClose: () => void; onLogged: () => void }) {
  const toast = useToast();
  const [channel, setChannel] = useState("phone");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    if (body.trim().length < 3) return setError("Say briefly what was discussed.");
    setBusy(true);
    try {
      await api.post(`/api/candidates/${candidateId}/messages`, { channel, body });
      toast(`${CHANNEL_LABEL[channel]} logged`);
      onLogged();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Log a call or meeting"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Log it"}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="field">
          <span>What was it?</span>
          <div className="pl-pills" role="group" aria-label="Kind of contact">
            {["phone", "in_person", "whatsapp", "email", "sms"].map((c) => (
              <button key={c} type="button" aria-pressed={channel === c} onClick={() => setChannel(c)}>
                {CHANNEL_LABEL[c]}
              </button>
            ))}
          </div>
        </div>
        <Field label="What was discussed">
          <textarea className="textarea" rows={4} value={body} maxLength={10000} onChange={(e) => setBody(e.target.value)} placeholder="e.g. Confirmed the interview time; asked about notice period (one month)." />
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}
