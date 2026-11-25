// Puriflow Academy, as managers see it from HR: the link to the Academy, inviting staff (each gets a random Academy
// number to sign up with once), PIN reset codes, and everyone's progress.
import { useEffect, useMemo, useRef, useState } from "react";
import { fillSaved } from "../../messages";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, BookOpenCheck, Check, Copy, ExternalLink, Gift, GraduationCap, KeyRound, Mic, MessageCircle, RefreshCw, Search, Send, Trophy, UserPlus, X } from "lucide-react";
import { changeNotesText, LEARNER_STATE_LABELS, type LearnerProgress, type LearnerState, type LessonChangeNotes } from "@shared/academy";
import { api, fmtDate, fmtDateTime } from "../../api";
import { Badge, copyLater, copyText, Empty, Modal, PageHead, useLoad, useToast, type Tone } from "../../ui";
import "../../styles/academy.css";

type Learner = {
  /** an employee, or an HR login given a number from Settings → Logins */
  employeeId: number | null;
  userId: number | null;
  name: string;
  jobTitle: string | null;
  branch: string | null;
  employeeStatus: string;
  academyNumber: string | null;
  track: string | null;
  trackSuggested: boolean;
  invitedAt: string | null;
  invitedBy: string | null;
  claimExpiresAt: string | null;
  state: LearnerState | null;
  progress: LearnerProgress | null;
  syncError: string | null;
  undertakingFiledAt: string | null;
};
type Data = { configured: boolean; problem: string | null; academyUrl: string | null; tracks: { id: string; title: string }[]; learners: Learner[] };
/** Who an invite or a PIN reset is for, and what it needs: also used from Settings → Logins. */
export type Invitee = Pick<Learner, "employeeId" | "userId" | "name" | "track" | "trackSuggested" | "academyNumber">;
export type AcademySetup = Pick<Data, "tracks" | "academyUrl">;
const base = (l: Invitee) => (l.userId != null ? `/api/academy/logins/${l.userId}` : `/api/academy/${l.employeeId}`);
const keyOf = (l: Learner) => (l.userId != null ? `u${l.userId}` : `e${l.employeeId}`);

const STATE_TONE: Record<LearnerState, Tone> = { invited: "info", expired: "warn", active: "good", locked: "bad", left: "dim" };
type Filter = "all" | "none" | "waiting" | "active" | "attention";

const needsAttention = (l: Learner) => l.state === "expired" || l.state === "locked" || !!l.syncError;
const firstName = (name: string) => name.split(/\s+/)[0] ?? name;

// both in the wording HR saved (Settings › Messages)
function inviteMessage(l: Invitee, number: string, url: string | null, expires: string | null) {
  return fillSaved("academy_invite", { firstName: firstName(l.name), academyLink: url, academyNumber: number, numberExpires: expires ? fmtDate(expires) : null }).body;
}

function resetMessage(l: Invitee, code: string, url: string | null) {
  return fillSaved("academy_reset", { firstName: firstName(l.name), resetCode: code, academyLink: url }).body;
}

function SendBox({ text }: { text: string }) {
  const toast = useToast();
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="academy-msg">{text}</div>
      <div className="row">
        <button
          className="btn btn-sm"
          onClick={() => copyText(text).then(() => toast("Message copied"))}
        >
          <Copy size={15} /> Copy message
        </button>
        <a className="btn btn-sm" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">
          <MessageCircle size={15} /> Send on WhatsApp
        </a>
      </div>
    </div>
  );
}

export function InviteModal({ l, data, onClose, onDone }: { l: Invitee; data: AcademySetup; onClose: () => void; onDone: () => void }) {
  const [track, setTrack] = useState(l.track ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ academyNumber: string; claimExpiresAt: string } | null>(null);
  const again = !!l.academyNumber;

  async function invite() {
    setBusy(true);
    setError("");
    try {
      setResult(await api.post(`${base(l)}/invite`, { track }));
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={result ? `${firstName(l.name)}'s Academy number` : again ? `New Academy number for ${firstName(l.name)}` : `Invite ${firstName(l.name)} to the Academy`}
      onClose={onClose}
      footer={
        result ? (
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={invite} disabled={busy || !track}>
              <Send size={15} /> {busy ? "Inviting…" : again ? "Make a new number" : "Invite"}
            </button>
          </>
        )
      }
    >
      {result ? (
        <div className="stack">
          <div className="code-chip" style={{ alignSelf: "flex-start" }}>
            {result.academyNumber}
          </div>
          <p className="dim">
            Valid until {fmtDate(result.claimExpiresAt)}.
          </p>
          <SendBox text={inviteMessage(l, result.academyNumber, data.academyUrl, result.claimExpiresAt)} />
        </div>
      ) : (
        <div className="stack">
          {again && <div className="callout t-warn">The earlier number stops working as soon as the new one is made.</div>}
          <label className="field">
            <span>Track</span>
            <select className="input" value={track} onChange={(e) => setTrack(e.target.value)}>
              <option value="">Choose a track…</option>
              {data.tracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
          {l.trackSuggested && l.track && <p className="dim">Suggested from their {l.userId != null ? "access level" : "job title"}.</p>}
          {error && <div className="callout t-bad">{error}</div>}
        </div>
      )}
    </Modal>
  );
}

export function ResetModal({ l, data, onClose }: { l: Invitee; data: AcademySetup; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [code, setCode] = useState<string | null>(null);

  async function reset() {
    setBusy(true);
    setError("");
    try {
      setCode((await api.post<{ code: string }>(`${base(l)}/reset`)).code);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Reset ${firstName(l.name)}'s PIN`}
      onClose={onClose}
      footer={
        code ? (
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={reset} disabled={busy}>
              <KeyRound size={15} /> {busy ? "Making a code…" : "Make a reset code"}
            </button>
          </>
        )
      }
    >
      {code ? (
        <div className="stack">
          <div className="code-chip" style={{ alignSelf: "flex-start" }}>
            {code}
          </div>
          <p className="dim">Shown once. Works for 24 hours.</p>
          <SendBox text={resetMessage(l, code, data.academyUrl)} />
        </div>
      ) : (
        <div className="stack">
          <p>
            You'll get a one-time code to give {firstName(l.name)}. With it they choose a new PIN. Their username and progress stay as they are; nobody (including you) ever sees their PIN.
          </p>
          {error && <div className="callout t-bad">{error}</div>}
        </div>
      )}
    </Modal>
  );
}

function ProgressCell({ l }: { l: Learner }) {
  const p = l.progress;
  if (!l.academyNumber) return null;
  if (!p || !p.username) return <span className="dim">Not signed up yet</span>;
  const pct = p.sectionsTotal ? Math.round((p.sectionsDone / p.sectionsTotal) * 100) : 0;
  return (
    <div className="academy-progress">
      <div className="progress" title={`${p.sectionsDone} of ${p.sectionsTotal} sections`}>
        <i style={{ width: `${pct}%`, background: pct ? undefined : "transparent" }} />
      </div>
      <div className="dim">
        {p.sectionsDone} of {p.sectionsTotal} · {p.currentStep ?? (p.onboarding ? "Waiting for lessons" : "Hasn't done the welcome tour")}
      </div>
      <div className="dim">{p.lastActiveAt ? `Active ${fmtDateTime(p.lastActiveAt)}` : `Signed up ${fmtDate(p.signedUpAt)}`}</div>
      <div className="dim">
        {p.confidentialitySignedAt ? (
          <>
            Confidentiality signed {fmtDate(p.confidentialitySignedAt)}
            {l.undertakingFiledAt && l.employeeId != null && (
              <>
                {" · "}
                <Link to={`/team/${l.employeeId}`}>on file</Link>
              </>
            )}
          </>
        ) : (
          <span style={{ color: "var(--warn-fg)" }}>Confidentiality not signed yet</span>
        )}
      </div>
    </div>
  );
}

export function AcademyPage() {
  const { data, pending, reload } = useLoad(() => api.get<Data>("/api/academy"), []);
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [inviting, setInviting] = useState<Learner | null>(null);
  // from an employee's onboarding checklist (?invite=<employee>): their invite, ready to send
  const [sp] = useSearchParams();
  const inviteFor = Number(sp.get("invite")) || 0;
  const invitedOnce = useRef(false);
  useEffect(() => {
    if (!data || !inviteFor || invitedOnce.current) return;
    invitedOnce.current = true;
    const l = data.learners.find((x) => x.employeeId === inviteFor);
    if (l) {
      setQ(l.name);
      setInviting(l);
    }
  }, [data, inviteFor]);
  const [resetting, setResetting] = useState<Learner | null>(null);
  const [checking, setChecking] = useState(false);

  const rows = useMemo(() => {
    const all = data?.learners ?? [];
    const words = q.trim().toLowerCase();
    return all.filter((l) => {
      if (words && !`${l.name} ${l.jobTitle ?? ""} ${l.branch ?? ""} ${l.academyNumber ?? ""}`.toLowerCase().includes(words)) return false;
      if (filter === "none") return !l.academyNumber && l.employeeStatus !== "left";
      if (filter === "waiting") return l.state === "invited";
      if (filter === "active") return l.state === "active";
      if (filter === "attention") return needsAttention(l);
      return true;
    });
  }, [data, filter, q]);

  if (!data) return <div className="content">{pending}</div>;
  const count = (f: (l: Learner) => boolean) => data.learners.filter(f).length;
  const tiles = [
    { k: "active" as Filter, val: count((l) => l.state === "active"), lbl: "Signed up", tone: "good" },
    { k: "waiting" as Filter, val: count((l) => l.state === "invited"), lbl: "Waiting to sign up", tone: "info" },
    { k: "attention" as Filter, val: count(needsAttention), lbl: "Need attention", tone: "warn" },
    { k: "none" as Filter, val: count((l) => !l.academyNumber && l.employeeStatus !== "left"), lbl: "Not invited", tone: "dim" },
  ];

  async function check() {
    setChecking(true);
    try {
      await api.post("/api/academy/check");
      toast("The Academy is connected");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="content stack">
      <PageHead
        title="Puriflow Academy"
        sub="Invite staff to the Academy and follow their training."
        actions={
          data.academyUrl && (
            <>
              <button className="btn" onClick={() => copyText(data.academyUrl!).then(() => toast("Academy link copied"))}>
                <Copy size={15} /> Copy link
              </button>
              <a className="btn btn-primary" href={data.academyUrl} target="_blank" rel="noreferrer">
                <ExternalLink size={15} /> Open the Academy
              </a>
            </>
          )
        }
      />

      {!data.configured ? (
        <div className="callout t-warn">
          <b>The Academy isn't connected yet.</b> {data.problem}
        </div>
      ) : (
        data.problem && (
          <div className="callout t-warn row">
            <AlertTriangle size={16} /> <span style={{ flex: 1 }}>{data.problem}</span>
            <button className="btn btn-sm" onClick={check} disabled={checking}>
              <RefreshCw size={14} /> Check connection
            </button>
          </div>
        )
      )}

      <div className="card academy-how">
        <GraduationCap size={26} />
        <ol>
          <li>
            <b>Invite</b> someone below. They get a random <b>Academy number</b>, kept here.
          </li>
          <li>
            <b>Send</b> them the link and number (the message is written for you; WhatsApp works).
          </li>
          <li>
            They <b>sign up once</b> with the number and choose their own username and PIN (6 or more letters or numbers).
          </li>
        </ol>
      </div>

      {data.configured && <LessonsCard />}
      {data.configured && <ProvingCard />}
      {data.configured && <RewardsCard />}
      {data.configured && <ElaraVoiceCard />}

      <div className="academy-tiles">
        {tiles.map((t) => (
          <button key={t.k} className={`card stat academy-tile${filter === t.k ? " on" : ""}`} onClick={() => setFilter(filter === t.k ? "all" : t.k)} aria-pressed={filter === t.k}>
            <div>
              <div className="val">{t.val}</div>
              <div className="lbl">{t.lbl}</div>
            </div>
          </button>
        ))}
      </div>

      <div className="card">
        <div className="card-head academy-filters">
          <div className="search" style={{ flex: 1, minWidth: 180 }}>
            <Search size={16} />
            <input className="input" placeholder="Search name, job, branch or number" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="seg" role="group" aria-label="Show" style={{ flexShrink: 0 }}>
            {(
              [
                ["all", "All"],
                ["none", "Not invited"],
                ["waiting", "Waiting"],
                ["active", "Signed up"],
                ["attention", "Attention"],
              ] as [Filter, string][]
            ).map(([k, l]) => (
              <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
                {l}
              </button>
            ))}
          </div>
        </div>

        {!rows.length ? (
          <Empty icon={<GraduationCap size={30} />} title={data.learners.length ? "Nobody matches" : "No employees yet"}>
            {data.learners.length ? "Try another filter or search." : "Add employees under Employees first."}
          </Empty>
        ) : (
          <div className="academy-list">
            {rows.map((l) => {
              const track = data.tracks.find((t) => t.id === l.track);
              const canReset = l.state === "active" || l.state === "locked";
              const canInvite = l.employeeStatus !== "left" && !canReset;
              return (
                <div key={keyOf(l)} className="academy-row">
                  <div className="who">
                    {l.employeeId != null ? (
                      <Link to={`/team/${l.employeeId}`} className="doc-name">
                        {l.name}
                      </Link>
                    ) : (
                      <span className="doc-name">
                        {l.name} <Badge tone="info">HR login</Badge>
                      </span>
                    )}
                    <div className="dim">{[l.jobTitle || "No job title", l.branch].filter(Boolean).join(" · ")}</div>
                    <div className="dim">
                      {track ? (
                        <>
                          {track.title}
                          {l.trackSuggested && " (suggested)"}
                        </>
                      ) : (
                        "No matching track: choose one when inviting"
                      )}
                    </div>
                  </div>
                  <div className="num">
                    {l.academyNumber ? (
                      <button className="academy-number" onClick={() => copyText(l.academyNumber!).then(() => toast("Academy number copied"))} title="Copy">
                        {l.academyNumber} <Copy size={13} />
                      </button>
                    ) : (
                      <span className="dim">No number yet</span>
                    )}
                    {l.state ? <Badge tone={STATE_TONE[l.state]}>{LEARNER_STATE_LABELS[l.state]}</Badge> : l.academyNumber && <Badge>Unknown</Badge>}
                    {l.state === "invited" && l.claimExpiresAt && <div className="dim">Sign up by {fmtDate(l.claimExpiresAt)}</div>}
                    {l.syncError && <div className="dim" style={{ color: "var(--warn-fg)" }}>Last update didn't reach the Academy; it's retried.</div>}
                  </div>
                  <div className="prog">
                    <ProgressCell l={l} />
                  </div>
                  <div className="acts">
                    {canInvite && data.configured && (
                      <button className={`btn btn-sm${l.academyNumber ? "" : " btn-primary"}`} onClick={() => setInviting(l)}>
                        {l.academyNumber ? (
                          <>
                            <RefreshCw size={14} /> New number
                          </>
                        ) : (
                          <>
                            <UserPlus size={14} /> Invite
                          </>
                        )}
                      </button>
                    )}
                    {l.state === "invited" && l.academyNumber && (
                      <SendAgain l={l} data={data} />
                    )}
                    {canReset && data.configured && (
                      <button className="btn btn-sm" onClick={() => setResetting(l)}>
                        <KeyRound size={14} /> Reset PIN
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {inviting && <InviteModal l={inviting} data={data} onClose={() => setInviting(null)} onDone={reload} />}
      {resetting && (
        <ResetModal
          l={resetting}
          data={data}
          onClose={() => {
            setResetting(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

/** Elara's Academy lines, recorded once in her HR voice and sent to the Academy. */
type LessonsData = { summary: { waiting: number; live: number; changesRequested: number; total: number } | null; error: string | null; canApprove: boolean };

/** Lessons waiting for the owner's approval, and the way into the Academy's review (opens signed in as you). */
function LessonsCard() {
  const { data } = useLoad(() => api.get<LessonsData>("/api/academy/lessons"), []);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [copying, setCopying] = useState(false);
  if (!data) return null;
  const s = data.summary;

  async function open() {
    // open the tab first (phones block pop-ups opened after an await), then send it to the one-time link
    const tab = window.open("", "_blank");
    setBusy(true);
    try {
      const { url } = await api.post<{ url: string }>("/api/academy/review-link");
      if (tab) tab.location.href = url;
      else window.location.href = url;
    } catch (e) {
      tab?.close();
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }

  // every open change note in one block of text, to paste to whoever is making the changes
  async function copyNotes() {
    setCopying(true);
    let n = 0;
    const text = api.get<{ lessons: LessonChangeNotes[] }>("/api/academy/lessons/changes").then(({ lessons }) => {
      n = lessons.reduce((k, l) => k + l.notes.length, 0);
      if (!lessons.length) throw new Error("There are no open change notes");
      return changeNotesText(lessons, fmtDateTime);
    });
    try {
      await copyLater(text);
      toast(`Copied ${n} change note${n === 1 ? "" : "s"}`);
    } catch {
      // the fetch's own reason if it failed, else the clipboard refused
      toast(await text.then(() => "Couldn't copy. Try again.", (e: Error) => e.message), true);
    } finally {
      setCopying(false);
    }
  }

  return (
    <div className="card academy-how">
      <BookOpenCheck size={24} />
      <div style={{ flex: 1, minWidth: 0 }} className="stack">
        <div>
          <b>Lessons</b>
          <div className="dim">
            {s
              ? s.total === 0
                ? "No lessons have been written yet."
                : `${s.live} live · ${s.waiting} waiting for approval${s.changesRequested ? ` (${s.changesRequested} with change notes)` : ""}`
              : data.error}
          </div>
        </div>
        {data.canApprove && s && s.total > 0 && (
          <div>
            <button className="btn btn-sm btn-primary" onClick={open} disabled={busy}>
              <BookOpenCheck size={14} /> {busy ? "Opening…" : s.waiting ? "Review lessons" : "Open lesson review"}
            </button>
            {s.changesRequested > 0 && (
              <button className="btn btn-sm" onClick={copyNotes} disabled={copying} style={{ marginLeft: 8 }}>
                <Copy size={14} /> {copying ? "Copying…" : "Copy change notes"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ---- Proving Ground: a manager signs off a real task, point by point ----------------------------------------------

type ProvingRequest = {
  id: number;
  state: "requested" | "signed_off" | "not_yet";
  requestedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  note: string | null;
  checked: { point: string; seen: boolean }[] | null;
  task: { lessonId: string; version: number; title: string; where: string; points: string[] };
  learner: { academyNumber: string; name: string; branch: string | null; track: string };
};

function ProvingCard() {
  const { data, reload } = useLoad(() => api.get<{ requests: ProvingRequest[]; error: string | null }>("/api/academy/proving"), []);
  const [judging, setJudging] = useState<ProvingRequest | null>(null);
  const [showDone, setShowDone] = useState(false);
  if (!data) return null;
  const open = data.requests.filter((r) => r.state === "requested");
  const done = data.requests.filter((r) => r.state !== "requested").sort((a, b) => (b.decidedAt ?? "").localeCompare(a.decidedAt ?? ""));
  return (
    <div className="card academy-rewards">
      <div className="academy-how" style={{ paddingBottom: open.length || (showDone && done.length) ? 4 : undefined }}>
        <Trophy size={24} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <b>Proving Ground</b>
          <div className="dim">{data.error ?? (open.length ? `${open.length} to sign off` : "Nothing waiting")}</div>
        </div>
        {done.length > 0 && (
          <button className="btn btn-sm btn-ghost" onClick={() => setShowDone((v) => !v)}>
            {showDone ? "Hide decided" : `Decided (${done.length})`}
          </button>
        )}
      </div>
      <div className="academy-list">
        {[...open, ...(showDone ? done : [])].map((r) => (
          <div key={r.id} className="academy-reward">
            <div className="who">
              <b>{r.learner.name}</b>
              <span className="dim">{r.learner.branch ?? ""}</span>
            </div>
            <div className="what">
              <span>{r.task.title}</span>
              <span className="dim">
                {r.task.where} · asked {fmtDate(r.requestedAt)}
              </span>
            </div>
            <div className="acts">
              {r.state === "signed_off" ? (
                <Badge tone="good">Signed off {r.decidedAt ? fmtDate(r.decidedAt) : ""}</Badge>
              ) : r.state === "not_yet" ? (
                <Badge tone="warn">Not yet{r.note ? `: ${r.note}` : ""}</Badge>
              ) : (
                <button className="btn btn-sm btn-primary" onClick={() => setJudging(r)}>
                  <Check size={14} /> Sign off
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {judging && (
        <ProvingModal
          r={judging}
          onClose={() => setJudging(null)}
          onDone={() => {
            setJudging(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function ProvingModal({ r, onClose, onDone }: { r: ProvingRequest; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [seen, setSeen] = useState<boolean[]>(() => r.task.points.map(() => false));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const all = seen.every(Boolean);
  async function decide(action: "sign_off" | "not_yet") {
    setBusy(true);
    try {
      await api.post(`/api/academy/proving/${r.id}`, { action, seen, note: note.trim() || undefined });
      toast(action === "sign_off" ? `Signed off for ${firstName(r.learner.name)}` : "Sent back: not yet");
      onDone();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={`${r.task.title}: ${firstName(r.learner.name)}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" disabled={busy || all || !note.trim()} onClick={() => decide("not_yet")}>
            <X size={15} /> Not yet
          </button>
          <button className="btn btn-primary" disabled={busy || !all} onClick={() => decide("sign_off")}>
            <Check size={15} /> Sign off
          </button>
        </>
      }
    >
      <div className="proving-points" role="group" aria-label="What you saw">
        {r.task.points.map((p, i) => (
          <label key={i} className="proving-point">
            <input type="checkbox" checked={seen[i]} onChange={(e) => setSeen(seen.map((x, j) => (j === i ? e.target.checked : x)))} />
            <span>{p}</span>
          </label>
        ))}
      </div>
      <label className="field" style={{ marginTop: 14 }}>
        <span>{all ? "Note (optional)" : "What to work on"}</span>
        <textarea className="textarea" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <p className="dim" style={{ margin: "6px 0 0", fontSize: 13 }}>
        No customer names or details.
      </p>
    </Modal>
  );
}

// ---- Water XP rewards -----------------------------------------------------------------------------------------------

type RewardClaim = {
  id: number;
  reward: "coffee" | "mystery" | "day-off" | "bonus";
  title: string;
  n: number;
  xpAt: number;
  earnedAt: string;
  state: "earned" | "approved" | "declined" | "given";
  ready: boolean;
  queued: boolean;
  readyFrom: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
  givenAt: string | null;
  learner: { academyNumber: string; name: string; branch: string | null; track: string; xp: number };
};

/** What approving a reward still leaves to do by hand (package 03 §6: nothing changes leave or pay automatically). */
const REWARD_AFTER: Partial<Record<RewardClaim["reward"], string>> = {
  "day-off": "Book the day through leave as usual: nothing is booked automatically.",
  bonus: "Pay it through payroll as usual: nothing is paid automatically.",
};

function RewardsCard() {
  const { data, reload } = useLoad(() => api.get<{ claims: RewardClaim[]; error: string | null }>("/api/academy/rewards"), []);
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);
  const [deciding, setDeciding] = useState<{ c: RewardClaim; action: "approve" | "decline" } | null>(null);
  const [showDone, setShowDone] = useState(false);
  if (!data) return null;
  // later claims of the same reward wait behind the earliest one, so they're counted on its row instead of listed
  const behind = new Map<string, number>();
  for (const c of data.claims) if (c.queued) behind.set(`${c.learner.academyNumber}:${c.reward}`, (behind.get(`${c.learner.academyNumber}:${c.reward}`) ?? 0) + 1);
  const open = data.claims.filter((c) => (c.state === "earned" && !c.queued) || c.state === "approved");
  const done = data.claims.filter((c) => c.state === "declined" || c.state === "given").reverse();
  const order = (c: RewardClaim) => (c.state === "approved" ? 0 : c.ready ? 1 : c.readyFrom ? 2 : 3);
  open.sort((a, b) => order(a) - order(b));
  const counts = [
    [open.filter((c) => c.ready).length, "to approve"],
    [open.filter((c) => c.state === "approved").length, "to give"],
    [open.filter((c) => c.readyFrom).length, "waiting for their date"],
  ] as const;
  const summary = counts.filter(([n]) => n).map(([n, t]) => `${n} ${t}`).join(" · ") || "Nothing waiting";

  async function act(c: RewardClaim, action: "approve" | "decline" | "given", note?: string) {
    setBusy(c.id);
    try {
      await api.post(`/api/academy/rewards/${c.id}`, { action, note });
      toast(action === "approve" ? "Approved" : action === "decline" ? "Declined" : "Marked given");
      setDeciding(null);
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="card academy-rewards">
      <div className="academy-how" style={{ paddingBottom: open.length || done.length ? 4 : undefined }}>
        <Gift size={24} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <b>Rewards</b>
          <div className="dim">{data.error ?? summary}</div>
        </div>
        {done.length > 0 && (
          <button className="btn btn-sm btn-ghost" onClick={() => setShowDone((v) => !v)}>
            {showDone ? "Hide decided" : `Decided (${done.length})`}
          </button>
        )}
      </div>
      <div className="academy-list">
        {[...open, ...(showDone ? done : [])].map((c) => (
          <div key={c.id} className="academy-reward">
            <div className="who">
              <b>{c.learner.name}</b>
              <span className="dim">{[c.learner.branch, `${c.learner.xp.toLocaleString("en-ZA")} XP`].filter(Boolean).join(" · ")}</span>
            </div>
            <div className="what">
              <span>
                {c.title}
                {c.n > 1 && <span className="dim"> #{c.n}</span>}
              </span>
              <span className="dim">
                Earned {fmtDate(c.earnedAt)}
                {c.state === "earned" && behind.get(`${c.learner.academyNumber}:${c.reward}`) ? ` · ${behind.get(`${c.learner.academyNumber}:${c.reward}`)} more after this` : ""}
              </span>
            </div>
            <div className="acts">
              {c.state === "approved" ? (
                <>
                  <Badge tone="good">Approved</Badge>
                  <button className="btn btn-sm btn-primary" disabled={busy === c.id} onClick={() => act(c, "given")}>
                    <Gift size={14} /> Mark given
                  </button>
                </>
              ) : c.state === "given" ? (
                <Badge tone="dim">Given {c.givenAt ? fmtDate(c.givenAt) : ""}</Badge>
              ) : c.state === "declined" ? (
                <Badge tone="bad">Declined{c.note ? `: ${c.note}` : ""}</Badge>
              ) : c.readyFrom ? (
                <Badge tone="info">From {fmtDate(c.readyFrom)}</Badge>
              ) : (
                <>
                  <button className="btn btn-sm" disabled={busy === c.id} onClick={() => setDeciding({ c, action: "decline" })}>
                    <X size={14} /> Decline
                  </button>
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={busy === c.id}
                    onClick={() => (REWARD_AFTER[c.reward] ? setDeciding({ c, action: "approve" }) : act(c, "approve"))}
                  >
                    <Check size={14} /> Approve
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
      {deciding && <RewardModal {...deciding} busy={busy === deciding.c.id} onClose={() => setDeciding(null)} onDo={(note) => act(deciding.c, deciding.action, note)} />}
    </div>
  );
}

function RewardModal({ c, action, busy, onClose, onDo }: { c: RewardClaim; action: "approve" | "decline"; busy: boolean; onClose: () => void; onDo: (note?: string) => void }) {
  const [note, setNote] = useState("");
  const decline = action === "decline";
  return (
    <Modal
      title={`${c.title} for ${firstName(c.learner.name)}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className={`btn ${decline ? "btn-danger" : "btn-primary"}`} disabled={busy || (decline && !note.trim())} onClick={() => onDo(note.trim() || undefined)}>
            {decline ? <X size={15} /> : <Check size={15} />} {decline ? "Decline" : "Approve"}
          </button>
        </>
      }
    >
      {decline ? (
        <label className="field">
          <span>Why</span>
          <textarea className="textarea" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
        </label>
      ) : (
        <p>{REWARD_AFTER[c.reward]}</p>
      )}
    </Modal>
  );
}

function ElaraVoiceCard() {
  const { data, reload } = useLoad(() => api.get<{ problem: string | null; total: number; current: number; charsNeeded: number }>("/api/academy/elara"), []);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const done = data.current === data.total;

  async function record() {
    setBusy(true);
    try {
      const r = await api.post<{ recorded: number }>("/api/academy/elara/record");
      toast(r.recorded ? `Recorded ${r.recorded} of Elara's lines` : "Everything was already recorded");
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card academy-how">
      <Mic size={24} />
      <div style={{ flex: 1, minWidth: 0 }} className="stack">
        <div>
          <b>Elara's voice in the Academy</b>
          <div className="dim">
            {done
              ? `All ${data.total} of her welcome and tour lines are recorded in her voice.`
              : `${data.current} of ${data.total} lines recorded.`}
          </div>
          {data.problem && <div className="dim" style={{ color: "var(--warn-fg)", marginTop: 4 }}>{data.problem}</div>}
        </div>
        {!done && (
          <div>
            <button className="btn btn-sm btn-primary" onClick={record} disabled={busy || !!data.problem}>
              <Mic size={14} /> {busy ? "Recording… (about a minute)" : "Record her lines"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function SendAgain({ l, data }: { l: Learner; data: Data }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn btn-sm" onClick={() => setOpen(true)}>
        <Send size={14} /> Message
      </button>
      {open && (
        <Modal
          title={`Send ${firstName(l.name)} their invitation`}
          onClose={() => setOpen(false)}
          footer={
            <button className="btn btn-primary" onClick={() => setOpen(false)}>
              Done
            </button>
          }
        >
          <SendBox text={inviteMessage(l, l.academyNumber!, data.academyUrl, l.claimExpiresAt)} />
        </Modal>
      )}
    </>
  );
}
