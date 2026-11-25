// The interviewer link on HR's side (the owner, 22 Nov 2026: "not all the candidates may be able to join the
// interviews … send the … profile … a list of a few questions, especially the ones that I read off the CV … another link
// I can share to someone … perhaps maybe a scoreboard"): make it for someone, share it, and see what they sent back.
import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Copy, Mail, MessageCircle, Plus, UserPlus, X } from "lucide-react";
import { LINK_SCALE, SOURCE_LABEL, tickedAtFirst, type LinkQuestion, type LinkSheet } from "@shared/interviewerlink";
import { api, fmtDate, fmtDateTime } from "../api";
import { Badge, Field, Modal, useLoad, useToast } from "../ui";

type LinkRow = {
  id: number;
  name: string;
  questions: LinkQuestion[];
  made_at: string;
  expires_at: string;
  revoked_at: string | null;
  opened_at: string | null;
  submitted_at: string | null;
  result: LinkSheet | null;
  total: { total: number | null; scored: number; of: number } | null;
  /** the full scorecard they scored, and its result */
  card: { parts: { code: string; title: string; questions: { code: string; title: string }[] }[]; result: { total: number | null; decision: string; parts: { code: string; points: number | null; weight: number }[] } | null } | null;
  live: boolean;
  link?: string;
  by_name: string | null;
};
type Made = { id: number; link: string; message: string; expiresAt: string };

/** Share a link, or its message, the way the details links are shared. */
function ShareLink({ link, message }: { link: string; message: string }) {
  const toast = useToast();
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what} copied`);
    } catch {
      toast("Couldn't copy: select the link and copy it", true);
    }
  };
  return (
    <div className="details-made" data-testid="ivl-made">
      <input className="input" readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="The link" />
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <a className="btn btn-sm btn-primary" href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noopener noreferrer">
          <MessageCircle size={14} /> WhatsApp
        </a>
        <a className="btn btn-sm" href={`mailto:?subject=${encodeURIComponent("Interview at Puriflow")}&body=${encodeURIComponent(message)}`}>
          <Mail size={14} /> Email
        </a>
        <button className="btn btn-sm" onClick={() => void copy(link, "Link")}>
          <Copy size={14} /> Copy link
        </button>
        <button className="btn btn-sm" onClick={() => void copy(message, "Message")}>
          <Copy size={14} /> Copy message
        </button>
      </div>
    </div>
  );
}

/** Make a link for an interviewer: their name, the questions (the CV's ticked), the CV or not. */
export function ShareInterviewModal({ interviewId, candidateName, onClose, onMade }: { interviewId: number; candidateName: string; onClose: () => void; onMade: () => void }) {
  const toast = useToast();
  const { data, error } = useLoad(
    () => api.get<{ questions: LinkQuestion[]; scorecard: { title: string; questions: number } | null }>(`/api/interviews/${interviewId}/interviewer-link/questions`),
    [interviewId],
  );
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [typing, setTyping] = useState("");
  const [includeCv, setIncludeCv] = useState(true);
  // the full scorecard with its look-fors (22 Nov 2026), on unless there's none
  const [withCard, setWithCard] = useState(true);
  const cardOn = withCard && !!data?.scorecard;
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const offered = data?.questions ?? [];
  // one the scorecard already asks isn't ticked again beside it
  const chosen = picked ?? new Set(offered.filter((q) => tickedAtFirst(q, cardOn)).map((q) => q.id));
  const toggle = (id: string) => {
    const n = new Set(chosen);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setPicked(n);
  };
  const count = chosen.size + added.length;
  const make = async () => {
    setErr(null);
    if (name.trim().length < 2) return setErr("Type the interviewer's name.");
    if (!count && !cardOn) return setErr("Choose at least one question, or include the scorecard.");
    setBusy(true);
    try {
      const questions = [
        ...offered.filter((q) => chosen.has(q.id)).map((q) => ({ text: q.text, why: q.why, source: q.source })),
        ...added.map((text) => ({ text, source: "added" as const })),
      ];
      setMade(await api.post<Made>(`/api/interviews/${interviewId}/interviewer-links`, { name: name.trim(), questions, includeCv, includeScorecard: cardOn }));
      onMade();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // with the full scorecard, its starred questions are in it already
  const groups = (["summary", "cv", "list", "scorecard"] as const)
    .filter((s) => !(cardOn && s === "scorecard"))
    .map((s) => ({ s, qs: offered.filter((q) => q.source === s) }))
    .filter((g) => g.qs.length);
  return (
    <Modal
      title={`Share ${candidateName}'s interview`}
      onClose={onClose}
      wide
      footer={
        made ? (
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={() => void make()} disabled={busy || !data} data-testid="ivl-make">
              {busy ? "Making…" : cardOn ? `Make the link · scorecard${count ? ` + ${count}` : ""}` : `Make the link · ${count} question${count === 1 ? "" : "s"}`}
            </button>
          </>
        )
      }
    >
      {made ? (
        <div className="stack">
          <ShareLink link={made.link} message={made.message} />
          <div className="dim">Works until {fmtDateTime(made.expiresAt)}.</div>
        </div>
      ) : (
        <div className="stack">
          <Field label="Interviewer">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Name and surname" autoFocus data-testid="ivl-name" />
          </Field>
          {error && <div className="callout t-bad">{error}</div>}
          {!data && !error && <div className="dim">Loading the questions…</div>}
          {data?.scorecard && (
            <label className="check-row ivl-card-opt" data-testid="ivl-with-card">
              <input type="checkbox" checked={withCard} onChange={(e) => setWithCard(e.target.checked)} />
              <span>
                <b>The full scorecard</b> · {data.scorecard.questions} questions with look-fors, scored as the panel does
              </span>
            </label>
          )}
          {groups.map((g) => (
            <div key={g.s} className="stack" style={{ gap: 4 }}>
              <div className="label">{SOURCE_LABEL[g.s]}</div>
              {g.qs.map((q) => (
                <label key={q.id} className="check-row ivl-pick" data-testid="ivl-pick">
                  <input type="checkbox" checked={chosen.has(q.id)} onChange={() => toggle(q.id)} />
                  <span>
                    {q.text}
                    {q.why && <span className="dim"> · {q.why}</span>}
                    {cardOn && q.inCard && <Badge tone="info">In the scorecard</Badge>}
                  </span>
                </label>
              ))}
            </div>
          ))}
          {data && !offered.length && <div className="dim">No questions from the CV yet: add your own.</div>}
          {added.map((t, i) => (
            <div key={i} className="row-between ivl-added">
              <span>{t}</span>
              <button className="icon-btn" aria-label="Remove" onClick={() => setAdded(added.filter((_, j) => j !== i))}>
                <X size={15} />
              </button>
            </div>
          ))}
          <div className="row" style={{ gap: 6 }}>
            <input
              className="input"
              value={typing}
              onChange={(e) => setTyping(e.target.value)}
              placeholder="Add a question"
              maxLength={600}
              onKeyDown={(e) => {
                if (e.key === "Enter" && typing.trim().length >= 3) {
                  setAdded([...added, typing.trim()]);
                  setTyping("");
                }
              }}
              data-testid="ivl-add-text"
            />
            <button
              className="btn"
              disabled={typing.trim().length < 3}
              onClick={() => {
                setAdded([...added, typing.trim()]);
                setTyping("");
              }}
            >
              <Plus size={14} /> Add
            </button>
          </div>
          <label className="check-row">
            <input type="checkbox" checked={includeCv} onChange={(e) => setIncludeCv(e.target.checked)} /> Include the CV
          </label>
          {err && <div className="callout t-bad">{err}</div>}
        </div>
      )}
    </Modal>
  );
}

const statusOf = (l: LinkRow): { label: string; tone: "good" | "info" | "dim" | "warn" } =>
  l.submitted_at ? { label: "Scores in", tone: "good" } : l.revoked_at ? { label: "Stopped", tone: "dim" } : !l.live ? { label: "Expired", tone: "dim" } : l.opened_at ? { label: "Opened", tone: "info" } : { label: "Not opened", tone: "warn" };

/** The interviewers sent a link for this interview, and what they scored. */
export function InterviewerLinksList({ interviewId, canShare, reloadKey = 0, heading }: { interviewId: number; canShare: boolean; reloadKey?: number; heading?: string }) {
  const toast = useToast();
  const { data, reload } = useLoad(() => api.get<{ links: LinkRow[] }>(`/api/interviews/${interviewId}/interviewer-links`), [interviewId, reloadKey]);
  // scores come in while the page is open: looked for again whenever HR comes back to it
  useEffect(() => {
    const again = () => document.visibilityState === "visible" && reload();
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [reload]);
  const [open, setOpen] = useState<number | null>(null);
  const [sharing, setSharing] = useState<LinkRow | null>(null);
  const links = data?.links ?? [];
  if (!links.length) return null;
  const stop = async (l: LinkRow) => {
    try {
      await api.post(`/api/interviewer-links/${l.id}/revoke`);
      toast(`${l.name}'s link stopped`);
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const list = (
    <div className={heading ? "ivl-links is-card" : "ivl-links"} data-testid="ivl-links">
      {links.map((l) => {
        const st = statusOf(l);
        const r = l.result;
        return (
          <div key={l.id} className="ivl-link">
            <div className="row-between" style={{ gap: 8, flexWrap: "wrap" }}>
              <span className="row" style={{ gap: 6 }}>
                <b>{l.name}</b>
                <Badge tone={st.tone}>{st.label}</Badge>
                {r && l.card?.result?.total != null && <Badge tone="info">Scorecard {l.card.result.total}/100</Badge>}
                {r && l.total?.total != null && <Badge tone="info">{l.card ? "Questions " : ""}{l.total.total}/100</Badge>}
                {r?.recommendation && <Badge tone={r.recommendation === "Hire" ? "good" : r.recommendation === "Decline" ? "bad" : "warn"}>{r.recommendation}</Badge>}
              </span>
              <span className="row" style={{ gap: 4 }}>
                {r && (
                  <button className="btn btn-xs" onClick={() => setOpen(open === l.id ? null : l.id)} data-testid="ivl-view">
                    {open === l.id ? <ChevronUp size={13} /> : <ChevronDown size={13} />} Scores
                  </button>
                )}
                {canShare && l.live && l.link && (
                  <button className="btn btn-xs" onClick={() => setSharing(l)}>
                    Share again
                  </button>
                )}
                {canShare && l.live && (
                  <button className="btn btn-xs btn-ghost" onClick={() => void stop(l)}>
                    Stop
                  </button>
                )}
              </span>
            </div>
            {open === l.id && r && (
              <div className="ivl-result" data-testid="ivl-result">
                {l.card?.result && (
                  <div className="stack" style={{ gap: 4 }} data-testid="ivl-card-result">
                    <div>
                      <b>Scorecard</b> · {l.card.result.total ?? "—"}/100 · {l.card.result.decision}
                    </div>
                    {l.card.parts.map((p) => {
                      const pr = l.card!.result!.parts.find((x) => x.code === p.code);
                      return (
                        <div key={p.code} className="ivl-result-row">
                          <div>
                            <b>{p.title}</b> <span className="dim">{pr?.points != null ? `${pr.points}/${pr.weight}` : "not scored"}</span>
                          </div>
                          {p.questions
                            .filter((x) => r.card?.[x.code]?.score != null || r.card?.[x.code]?.notes)
                            .map((x) => (
                              <div key={x.code} className="dim">
                                {x.code} {x.title}: {r.card![x.code]!.score ?? "—"}
                                {r.card![x.code]!.knockout ? " · knock-out" : ""}
                                {r.card![x.code]!.notes ? ` · ${r.card![x.code]!.notes}` : ""}
                              </div>
                            ))}
                        </div>
                      );
                    })}
                  </div>
                )}
                {l.questions.map((q, i) => {
                  const a = r.answers[q.id];
                  const lab = LINK_SCALE.find((s) => s.score === a?.score)?.label;
                  return (
                    <div key={q.id} className="ivl-result-row">
                      <div>
                        <b>{i + 1}.</b> {q.text}
                      </div>
                      <div className="dim">
                        {a?.score != null ? `${a.score} · ${lab}` : r.notAsked?.includes(q.id) ? "Not asked" : "Not scored"}
                        {a?.notes ? ` · ${a.notes}` : ""}
                      </div>
                    </div>
                  );
                })}
                {r.comments && (
                  <div>
                    <b>Comments:</b> {r.comments}
                  </div>
                )}
                <div className="dim">Sent {fmtDateTime(l.submitted_at!)}</div>
              </div>
            )}
          </div>
        );
      })}
      {sharing?.link && (
        <Modal title={`${sharing.name}'s link`} onClose={() => setSharing(null)} footer={<button className="btn btn-primary" onClick={() => setSharing(null)}>Done</button>}>
          <div className="stack">
            <ShareLink link={sharing.link} message={`Hi ${sharing.name.split(/\s+/)[0]},\n\nHere is the interview link again:\n${sharing.link}\n\nPuriflow HR`} />
            <div className="dim">Works until {fmtDate(sharing.expires_at)}.</div>
          </div>
        </Modal>
      )}
    </div>
  );
  return heading ? (
    <div className="card card-pad">
      <h3 style={{ marginBottom: 4 }}>{heading}</h3>
      {list}
    </div>
  ) : (
    list
  );
}

/** The button for the interview's actions. */
export function ShareInterviewButton({ onClick }: { onClick: () => void }) {
  return (
    <button className="btn btn-sm" onClick={onClick} data-testid="ivl-share">
      <UserPlus size={14} /> Share with an interviewer
    </button>
  );
}
