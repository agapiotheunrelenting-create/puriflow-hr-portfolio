import { useEffect, useState } from "react";
import { fillSaved } from "../messages";
import { Link } from "react-router-dom";
import { Copy, MessageCircle, Mail, CheckCircle2, Search, AlertTriangle, Link2 } from "lucide-react";
import { api, fmtDate, fmtDateTime } from "../api";
import { Field, Modal, STATUS_LABEL, copyText, useAppConfig, useToast } from "../ui";
import "../styles/review.css";
import { saWhen } from "@shared/sa-time";
import { cleanBaseUrl, testLink as buildTestLink } from "@shared/links";

export type RoleRow = { id: number; slug: string; title: string; department: string; active: boolean; blueprint: { durationMin: number; remoteExpiryHours: number }; question_count: number };

export function useRoles() {
  const [roles, setRoles] = useState<RoleRow[]>([]);
  useEffect(() => {
    api.get<{ roles: RoleRow[] }>("/api/roles").then((r) => setRoles(r.roles)).catch(() => {});
  }, []);
  return roles;
}

export function usePublicUrl() {
  const [url, setUrl] = useState(location.origin);
  useEffect(() => {
    api.get<{ publicUrl: string }>("/api/config").then((c) => cleanBaseUrl(c.publicUrl) && setUrl(cleanBaseUrl(c.publicUrl))).catch(() => {});
  }, []);
  return url;
}

export function waNumber(phone?: string | null) {
  if (!phone) return "";
  let d = phone.replace(/\D/g, "");
  if (d.startsWith("0")) d = "27" + d.slice(1);
  return d.length >= 11 ? d : "";
}

/** The candidate's direct link: opening it fills in the access code. Never relative: this page's own address stands in. */
export const testLink = (url: string, code: string) => buildTestLink(url, code, location.origin);

/** The assessment invitation, in the wording HR saved (Settings › Messages). */
export function inviteMessage(o: { firstName: string; role: string; url: string; code: string; minutes: number; expires?: string | null; mode: string }) {
  return fillSaved("test_invite", {
    firstName: o.firstName,
    position: o.role,
    testLink: testLink(o.url, o.code),
    accessCode: o.code,
    minutes: o.minutes,
    completeBy: o.expires ? saWhen(o.expires) : null,
  }).body;
}

/** Its email subject. */
export const inviteSubject = () => fillSaved("test_invite", {}).subject;

type Candidate = { id: number; first_name: string; last_name: string; phone?: string | null; email?: string | null; role_id?: number | null; role_title?: string | null };
type Existing = { id: number; code: string; status: string; created_at: string; submitted_at: string | null; expires_at: string | null; role_title: string };
type TemplateOpt = { id: number; title: string; role_id: number | null; role_title: string | null; question_count: number; duration_min: number };
type Issued = { id: number; code: string; expiresHours: number; durationMin: number; roleTitle: string; retakeOf: number | null; cancelled: number[]; questionCount: number | null };

const LIVE = ["issued", "in_progress", "submitted"];

/**
 * Send a test to a candidate (an existing one, a new one, or the one passed in).
 * The paper comes from the role's bank (drawn when they start) or an approved template.
 * Optional props preselect a template, vacancy or role (e.g. "Send to a candidate" on a template).
 */
export function IssueTestModal({
  candidate,
  onClose,
  onDone,
  templateId: presetTemplate,
  vacancyId,
  roleId: presetRole,
}: {
  candidate?: Candidate;
  onClose: () => void;
  onDone?: (candidateId: number) => void;
  templateId?: number;
  vacancyId?: number;
  roleId?: number;
}) {
  const roles = useRoles();
  const publicUrl = usePublicUrl();
  const toast = useToast();
  const [who, setWho] = useState<"existing" | "new">("existing");
  const [picked, setPicked] = useState<Candidate | null>(candidate ?? null);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Candidate[] | null>(null);
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [phone, setPhone] = useState(candidate?.phone ?? "");
  const [email, setEmail] = useState(candidate?.email ?? "");
  const [source, setSource] = useState<"bank" | "template">(presetTemplate ? "template" : "bank");
  const [templates, setTemplates] = useState<TemplateOpt[] | null>(null);
  const [templateId, setTemplateId] = useState<number | "">(presetTemplate ?? "");
  const [roleId, setRoleId] = useState<number | "">(presetRole ?? candidate?.role_id ?? "");
  const [mode, setMode] = useState<"onsite" | "remote">("remote");
  const [existing, setExisting] = useState<Existing[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<(Issued & { candidateId: number; expires: string; firstName: string }) | null>(null);
  const [sent, setSent] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const markSent = (via: SentVia) => {
    if (!issued) return;
    setSent(true);
    setLeaving(false);
    api.post(`/api/attempts/${issued.id}/sent`, { via }).then(() => onDone?.(issued.candidateId)).catch(() => {});
  };

  const target = candidate ?? (who === "existing" ? picked : null);

  useEffect(() => {
    api
      .get<{ templates: TemplateOpt[] }>("/api/assessment-templates?status=approved")
      .then((r) => setTemplates(r.templates))
      .catch(() => setTemplates([]));
  }, []);

  // the candidate's earlier tests, so we can warn before sending another
  useEffect(() => {
    setExisting([]);
    setReason("");
    if (!target) return;
    // a slower answer for someone picked earlier never lands on the one picked now
    let live = true;
    api
      .get<{ attempts: Existing[] }>(`/api/candidates/${target.id}/attempts`)
      .then((r) => live && setExisting(r.attempts.filter((a) => LIVE.includes(a.status))))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [target?.id]);

  useEffect(() => {
    if (candidate || who !== "existing") return;
    let live = true;
    const t = setTimeout(() => {
      api
        .get<{ candidates: Candidate[] }>(`/api/candidates?open=1&q=${encodeURIComponent(search.trim())}`)
        .then((r) => live && setResults(r.candidates.slice(0, 30)))
        .catch(() => live && setResults([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [search, who, candidate]);

  // a picked candidate's position becomes the default
  useEffect(() => {
    if (picked?.role_id && !candidate) setRoleId((r) => r || picked.role_id || "");
  }, [picked?.id]);

  const role = roles.find((r) => r.id === roleId);
  const tpl = templates?.find((t) => t.id === templateId);
  const needsReason = existing.length > 0;

  const submit = async () => {
    setError(null);
    if (source === "template" && !templateId) return setError("Choose an approved template.");
    if (source === "bank" && !roleId) return setError("Choose the position.");
    if (!candidate && who === "existing" && !picked) return setError("Choose the candidate.");
    if (!candidate && who === "new" && (!first.trim() || !last.trim())) return setError("Enter the candidate's first and last name.");
    if (needsReason && reason.trim().length < 3) return setError("Give a reason for another attempt.");
    setBusy(true);
    try {
      let cid = target?.id;
      let firstName = target?.first_name ?? first.trim();
      if (!cid) {
        const c = await api.post<{ id: number }>("/api/candidates", {
          firstName: first,
          lastName: last,
          phone,
          email,
          roleId: (source === "template" ? tpl?.role_id : roleId) || undefined,
          stage: "shortlisted",
        });
        cid = c.id;
        firstName = first.trim();
      }
      const r = await api.post<Issued>(`/api/candidates/${cid}/attempts`, {
        mode,
        ...(source === "template" ? { templateId } : { roleId }),
        ...(vacancyId ? { vacancyId } : {}),
        ...(needsReason ? { retakeReason: reason.trim() } : {}),
        // the candidate shows as "Assessment sent" once it has actually gone, from the next screen
        sendLater: true,
      });
      setIssued({ ...r, candidateId: cid, firstName, expires: new Date(Date.now() + r.expiresHours * 3600e3).toISOString() });
      if (r.cancelled.length) toast(`Older unused code${r.cancelled.length === 1 ? "" : "s"} cancelled`);
      onDone?.(cid);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (issued) {
    const link = testLink(publicUrl, issued.code);
    const msg = inviteMessage({ firstName: issued.firstName, role: issued.roleTitle, url: publicUrl, code: issued.code, minutes: issued.durationMin, expires: issued.expires, mode });
    const wa = waNumber(target?.phone ?? phone);
    const mail = target?.email ?? email;
    // closing before anything was sent asks: keep the code for later, or cancel it (the owner, 15 Oct 2026)
    const close = () => (sent ? onClose() : setLeaving(true));
    const cancelCode = async () => {
      try {
        await api.post(`/api/attempts/${issued.id}/cancel`);
        toast("Code cancelled");
        onClose();
      } catch (e) {
        toast((e as Error).message, true);
      }
    };
    return (
      <Modal
        title={sent ? "Assessment sent" : "Code ready to send"}
        onClose={close}
        footer={
          <button className="btn btn-primary" onClick={close}>
            Done
          </button>
        }
      >
        <div className="stack" style={{ alignItems: "stretch" }}>
          {leaving && (
            <div className="callout t-warn" role="alert" data-testid="not-sent">
              <b>Not sent yet.</b>
              <div className="row" style={{ marginTop: 8, gap: 8 }}>
                <button className="btn btn-sm" onClick={onClose} data-testid="keep-code">
                  Keep the code to send later
                </button>
                <button className="btn btn-sm btn-danger" onClick={cancelCode} data-testid="cancel-code">
                  Cancel the code
                </button>
                <button className="btn btn-sm btn-ghost" onClick={() => setLeaving(false)}>
                  Back
                </button>
              </div>
            </div>
          )}
          <div className="row" style={{ color: sent ? "var(--good-fg)" : undefined }}>
            <CheckCircle2 size={20} /> <b>{sent ? `Sent to ${issued.firstName}` : `Access code created for ${issued.firstName}`}</b>
          </div>
          <div className="row">
            <div className="code-chip" aria-label="Access code">
              {issued.code}
            </div>
            <div className="dim">
              {issued.durationMin} minutes{issued.questionCount ? ` · ${issued.questionCount} questions` : ""} · valid until {fmtDateTime(issued.expires)}
              {issued.retakeOf ? ` · retake of assessment #${issued.retakeOf}` : ""}
            </div>
          </div>
          <div>
            <div className="label" style={{ marginBottom: 4 }}>
              Direct link
            </div>
            <a className="it-link" href={link} target="_blank" rel="noreferrer" onClick={() => mode === "onsite" && markSent("by_hand")}>
              {link}
            </a>
          </div>
          {mode === "onsite" && (
            <div className="muted">Open the link on the office computer, or give the candidate the code to enter at {publicUrl.replace(/^https?:\/\//, "")}/test.</div>
          )}
          <label className="field">
            <span>Invitation message</span>
            <textarea className="textarea" readOnly value={msg} rows={8} />
          </label>
          <SendButtons link={link} msg={msg} wa={wa} mail={mail} onSent={markSent} candidateId={issued.candidateId} attemptId={issued.id} />
        </div>
      </Modal>
    );
  }

  const approved = templates ?? [];
  return (
    <Modal
      title={candidate ? `Send an assessment to ${candidate.first_name}` : "Send an assessment"}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? "Creating…" : needsReason ? "Authorise and create code" : "Create access code"}
          </button>
        </>
      }
    >
      <div className="stack">
        {!candidate && (
          <div className="field">
            <span>Candidate</span>
            <div className="seg" role="group" aria-label="Candidate">
              <button type="button" aria-pressed={who === "existing"} onClick={() => setWho("existing")}>
                Existing candidate
              </button>
              <button type="button" aria-pressed={who === "new"} onClick={() => setWho("new")}>
                New candidate
              </button>
            </div>
          </div>
        )}
        {!candidate && who === "existing" && (
          <div className="stack" style={{ gap: 8 }}>
            <div className="search">
              <Search size={16} />
              <input className="input" placeholder="Search by name, phone or email" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search candidates" />
            </div>
            <div className="it-results" role="listbox" aria-label="Candidates">
              {results === null ? (
                <div className="dim" style={{ padding: 12 }}>
                  Loading…
                </div>
              ) : !results.length ? (
                <div className="dim" style={{ padding: 12 }}>
                  No match. Use “New candidate”.
                </div>
              ) : (
                results.map((c) => (
                  <button key={c.id} type="button" role="option" aria-selected={picked?.id === c.id} aria-pressed={picked?.id === c.id} onClick={() => setPicked(c)}>
                    <span>
                      <b>
                        {c.first_name} {c.last_name}
                      </b>
                      <span className="dim"> {c.role_title ?? ""}</span>
                    </span>
                    {picked?.id === c.id && <CheckCircle2 size={16} color="var(--brand)" />}
                  </button>
                ))
              )}
            </div>
          </div>
        )}
        {!candidate && who === "new" && (
          <div className="grid grid-2">
            <Field label="First name">
              <input className="input" value={first} onChange={(e) => setFirst(e.target.value)} />
            </Field>
            <Field label="Last name">
              <input className="input" value={last} onChange={(e) => setLast(e.target.value)} />
            </Field>
            <Field label="Cell number" hint="for WhatsApp">
              <input className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="082 123 4567" />
            </Field>
            <Field label="Email" hint="optional">
              <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
          </div>
        )}

        <div className="field">
          <span>Questions</span>
          <div className="seg" role="group" aria-label="Where the questions come from">
            <button type="button" aria-pressed={source === "bank"} onClick={() => setSource("bank")}>
              Random from the role's bank
            </button>
            <button type="button" aria-pressed={source === "template"} onClick={() => setSource("template")}>
              Approved template
            </button>
          </div>
        </div>

        {source === "bank" ? (
          <Field label="Position shortlisted for">
            <select className="select" value={roleId} onChange={(e) => setRoleId(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Choose…</option>
              {roles
                .filter((r) => r.active)
                .map((r) => (
                  <option key={r.id} value={r.id} disabled={!r.question_count}>
                    {r.title}
                    {!r.question_count ? " — questions coming soon" : ""}
                  </option>
                ))}
            </select>
          </Field>
        ) : (
          <Field label="Assessment template">
            <select className="select" value={templateId} onChange={(e) => setTemplateId(e.target.value ? Number(e.target.value) : "")}>
              <option value="">{templates === null ? "Loading…" : approved.length ? "Choose…" : "No approved templates yet"}</option>
              {approved.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                  {t.role_title ? ` (${t.role_title})` : ""}
                </option>
              ))}
            </select>
          </Field>
        )}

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
          <span className="hint">
            {mode === "onsite"
              ? "Supervised · code valid 12 hours"
              : `Unsupervised · code valid ${role?.blueprint.remoteExpiryHours ?? 48} hours`}
          </span>
        </div>

        {source === "bank" && role && (
          <div className="callout t-info">
            {role.blueprint.durationMin} minutes · random questions from the {role.title} bank.
          </div>
        )}
        {source === "template" && tpl && (
          <div className="callout t-info">
            {tpl.duration_min} minutes · {tpl.question_count} questions from “{tpl.title}”.
          </div>
        )}

        {needsReason && (
          <div className="callout t-warn stack" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 8, alignItems: "flex-start", flexWrap: "nowrap" }}>
              <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <b>{target?.first_name} already has an assessment</b>
                {existing.map((a) => (
                  <div key={a.id}>
                    {STATUS_LABEL[a.status] ?? a.status} · {a.role_title} ·{" "}
                    {a.status === "submitted" ? `submitted ${fmtDate(a.submitted_at)}` : a.status === "issued" ? `expires ${fmtDateTime(a.expires_at)}` : "writing now"}{" "}
                    {/* in this tab: a new tab opens signed out (the sign-in lives in the page) */}
                    {a.status !== "issued" && (
                      <Link to={`/tests/${a.id}`} aria-label={`Open assessment ${a.code}`}>
                        Open
                      </Link>
                    )}
                  </div>
                ))}
                <div style={{ marginTop: 4 }}>Sending another is a retake; unused codes are cancelled.</div>
              </div>
            </div>
            <label className="field">
              <span>Reason for another attempt</span>
              <textarea className="textarea" rows={2} style={{ minHeight: 60 }} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Load-shedding cut the first attempt short" />
            </label>
          </div>
        )}
        {error && (
          <div className="callout t-bad" role="alert">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
}

export type SentVia = "whatsapp" | "email" | "copy_message" | "copy_link" | "by_hand";

/** The ways to send a code: each one also records that it went (so the candidate shows as "Assessment sent"). */
export function SendButtons({
  link,
  msg,
  wa,
  mail,
  onSent,
  compact,
  candidateId,
  attemptId,
}: {
  link: string;
  msg: string;
  wa: string;
  mail?: string | null;
  onSent: (via: SentVia) => void;
  compact?: boolean;
  candidateId?: number;
  attemptId?: number;
}) {
  const toast = useToast();
  const sz = compact ? 14 : 16;
  // from the careers mailbox when it is set up; otherwise the user's own email app
  const emailOn = !!useAppConfig()?.emailEnabled && !!candidateId;
  const [mailing, setMailing] = useState<"" | "busy" | "done">("");
  const sendEmail = async () => {
    setMailing("busy");
    try {
      const r = await api.post<{ to: string }>(`/api/candidates/${candidateId}/email`, { subject: inviteSubject(), body: msg, attemptId });
      toast(`Email sent to ${r.to}`);
      setMailing("done");
      onSent("email");
    } catch (e) {
      toast((e as Error).message, true);
      setMailing("");
    }
  };
  return (
    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
      {wa && (
        <a className={`btn${compact ? " btn-sm" : ""}`} href={`https://wa.me/${wa}?text=${encodeURIComponent(msg)}`} target="_blank" rel="noreferrer" onClick={() => onSent("whatsapp")}>
          <MessageCircle size={sz} /> WhatsApp
        </a>
      )}
      {mail && emailOn && (
        <button className={`btn${compact ? " btn-sm" : ""}`} onClick={sendEmail} disabled={mailing !== ""} data-testid="send-email">
          <Mail size={sz} /> {mailing === "busy" ? "Sending…" : mailing === "done" ? "Email sent" : "Send email"}
        </button>
      )}
      {mail && !emailOn && (
        <a className={`btn${compact ? " btn-sm" : ""}`} href={`mailto:${mail}?subject=${encodeURIComponent(inviteSubject())}&body=${encodeURIComponent(msg)}`} onClick={() => onSent("email")}>
          <Mail size={sz} /> Email
        </a>
      )}
      <button
        className={`btn btn-soft${compact ? " btn-sm" : ""}`}
        onClick={() =>
          copyText(msg)
            .then(() => (toast("Message copied"), onSent("copy_message")))
            .catch(() => toast("Couldn't copy the message", true))
        }
      >
        <Copy size={sz} /> Copy message
      </button>
      <button
        className={`btn${compact ? " btn-sm" : ""}`}
        onClick={() =>
          copyText(link)
            .then(() => (toast("Link copied"), onSent("copy_link")))
            .catch(() => toast("Couldn't copy the link", true))
        }
        data-testid="copy-test-link"
      >
        <Link2 size={sz} /> Copy link
      </button>
      <button className={`btn btn-ghost${compact ? " btn-sm" : ""}`} onClick={() => (onSent("by_hand"), toast("Marked as sent"))} data-testid="mark-sent">
        Mark as sent
      </button>
    </div>
  );
}

