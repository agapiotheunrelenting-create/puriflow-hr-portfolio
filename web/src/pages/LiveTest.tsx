// A test while it runs (the owner, 19 Oct 2026): the question the candidate has on screen and their answer as it is
// saved, where they are (in the test or away, full screen, online), what has happened, and what HR can do: send a
// short notice, give back minutes, let the test move to another device, or close it.
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { AlertTriangle, ArrowLeft, Clock, Laptop, Maximize, Send, Timer, Wifi, WifiOff, Eye, EyeOff, Crosshair } from "lucide-react";
import type { CandidateItem } from "@shared/assess";
import { openings } from "@shared/integrity";
import { SA_TZ } from "@shared/sa-time";
import { api } from "../api";
import { Badge, Loading, Modal, useToast } from "../ui";
import { EVENT_LABELS } from "../test/guard";
import "../styles/live.css";

type Resp = { choice?: number; choices?: number[]; values?: string[]; text?: string; order?: number[] } | null;
type Event = { at: string; kind: string; severity: string; detail: Record<string, unknown> | null };
type Live = {
  id: number;
  code: string;
  status: string;
  candidate: string;
  candidateId: number;
  role: string;
  startedAt: string | null;
  deadline: string | null;
  submittedAt: string | null;
  submitReason: string | null;
  now: string;
  violations: number;
  maxViolations: number;
  live: { cur?: number; away?: boolean; fs?: boolean; at?: string } | null;
  online: boolean;
  lastSeen: string | null;
  deviceAllowedUntil: string | null;
  paper?: { sections: { section: string; title: string; count: number }[]; items: CandidateItem[] };
  answers: Record<string, { response: Resp; flagged: boolean }>;
  events: Event[];
  messages: { id: number; text: string; created_at: string; delivered_at: string | null; by_name: string | null }[];
};

const QUICK = ["Please return to full screen.", "Please stay in the test window.", "Please work on your own."];
const time = (s: string) => new Date(s).toLocaleTimeString("en-ZA", { timeZone: SA_TZ, hour: "2-digit", minute: "2-digit" });
const ENDED: Record<string, string> = {
  candidate: "Submitted by the candidate",
  time: "Submitted when time ran out",
  violations: "Submitted automatically after too many warnings",
  admin: "Closed by staff",
  flagged: "Ended: text appeared in an answer without being typed",
};

function answered(item: CandidateItem, r: Resp | undefined) {
  if (!r) return false;
  if (r.choice !== undefined) return r.choice >= 0;
  if (r.choices) return r.choices.length > 0;
  if (r.values) return r.values.some((v) => v?.trim());
  if (r.text !== undefined) return r.text.trim().length > 0;
  if (r.order) return r.order.length > 0 && r.order.length === (item.options?.length ?? 0);
  return false;
}

export function LiveTest() {
  const { id } = useParams();
  const toast = useToast();
  const [data, setData] = useState<Live | null>(null);
  const [error, setError] = useState<string | null>(null);
  const paper = useRef<Live["paper"]>(undefined);
  const [follow, setFollow] = useState(true);
  const [view, setView] = useState(0);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [ask, setAsk] = useState<null | "time" | "device" | "close">(null);

  const load = async () => {
    try {
      const r = await api.get<Live>(`/api/attempts/${id}/live${paper.current ? "" : "?full=1"}`);
      if (r.paper) paper.current = r.paper;
      setOffset(new Date(r.now).getTime() - Date.now());
      setData(r);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    paper.current = undefined;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const running = data?.status === "in_progress";
  useEffect(() => {
    // every 3 seconds while it runs (this also tells the candidate's page to report more often)
    const t = window.setInterval(() => void load(), running ? 3000 : 30000);
    const c = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.clearInterval(t);
      window.clearInterval(c);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, running]);
  const cur = data?.live?.cur ?? 0;
  useEffect(() => {
    if (follow) setView(cur);
  }, [cur, follow]);

  if (!data) return <Loading error={error} onRetry={load} />;
  const items = paper.current?.items ?? [];
  const item = items[view];
  const left = data.deadline ? new Date(data.deadline).getTime() - (now + offset) : 0;
  const mm = Math.max(0, Math.floor(left / 60000));
  const ss = Math.max(0, Math.floor((left % 60000) / 1000));
  const count = items.filter((it, i) => answered(it, data.answers[i]?.response)).length;
  const away = !!data.live?.away;
  const fs = data.live?.fs !== false;
  const tried = [...data.events].reverse().find((e) => e.kind === "other_device");
  const allowedSince = [...data.events].reverse().find((e) => e.kind === "device_allowed" || e.kind === "device_moved");
  const deviceWaiting = !!tried && (!allowedSince || new Date(tried.at) > new Date(allowedSince.at));
  const opened = new Map(openings(data.events).map((o) => [o.at + o.kind, o]));

  return (
    <div className="content live">
      <Link to={`/tests/${data.id}`} className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start", marginBottom: 10 }}>
        <ArrowLeft size={15} /> Result
      </Link>
      <div className="live-head card card-pad">
        <div style={{ minWidth: 0 }}>
          <h1 style={{ fontSize: 22 }}>{data.candidate}</h1>
          <div className="dim">
            {data.role} · code <span className="kbd">{data.code}</span>
          </div>
        </div>
        {running ? (
          <div className={`live-timer${left < 5 * 60e3 ? " low" : ""}`} role="timer">
            <Clock size={18} /> {String(mm).padStart(2, "0")}:{String(ss).padStart(2, "0")}
          </div>
        ) : (
          <Badge tone="dim">{ENDED[data.submitReason ?? ""] ?? data.status.replace("_", " ")}</Badge>
        )}
      </div>

      {running && (
        <div className="live-chips">
          {data.online ? (
            <Badge tone="good">
              <Wifi size={12} /> Online
            </Badge>
          ) : (
            <Badge tone="warn">
              <WifiOff size={12} /> Offline{data.lastSeen ? ` since ${time(data.lastSeen)}` : ""}
            </Badge>
          )}
          {away ? (
            <Badge tone="bad">
              <EyeOff size={12} /> Away from the test
            </Badge>
          ) : (
            <Badge tone="good">
              <Eye size={12} /> In the test
            </Badge>
          )}
          {!fs && (
            <Badge tone="bad">
              <Maximize size={12} /> Not in full screen
            </Badge>
          )}
          <Badge tone={data.violations ? "bad" : "dim"}>
            <AlertTriangle size={12} /> {data.violations}/{data.maxViolations} warnings
          </Badge>
          <Badge tone="dim">
            {count} of {items.length} answered
          </Badge>
          {left <= 0 && <Badge tone="warn">Time is up: waiting for the candidate's connection</Badge>}
        </div>
      )}

      <div className="live-grid">
        <aside className="card card-pad live-nav" aria-label="Questions">
          <div className="qgrid">
            {items.map((it, i) => (
              <button
                key={i}
                className={`qbtn${i === view ? " cur" : ""}${answered(it, data.answers[i]?.response) ? " done" : ""}${i === cur && running ? " here" : ""}`}
                onClick={() => {
                  setFollow(false);
                  setView(i);
                }}
                aria-label={`Question ${i + 1}${i === cur ? ", the candidate is here" : ""}`}
              >
                {i + 1}
              </button>
            ))}
          </div>
          {running && (
            <button className={`btn btn-sm${follow ? " btn-soft" : ""}`} style={{ marginTop: 12, width: "100%" }} onClick={() => setFollow(true)} aria-pressed={follow}>
              <Crosshair size={14} /> {follow ? "Following the candidate" : "Follow the candidate"}
            </button>
          )}
        </aside>

        <main className="card card-pad live-q">
          {item ? (
            <>
              <div className="row-between" style={{ marginBottom: 8 }}>
                <span className="label">
                  Question {view + 1} of {items.length}
                </span>
                {view === cur && running && <Badge tone="info">On screen now</Badge>}
              </div>
              <div className="q-prompt">{item.prompt}</div>
              <LiveAnswer item={item} r={data.answers[view]?.response ?? null} />
            </>
          ) : (
            <div className="empty muted">Not started yet.</div>
          )}
        </main>

        <aside className="stack live-side">
          {running && (
            <div className="card card-pad stack" style={{ gap: 10 }}>
              <NoticeBox id={data.id} onSent={load} />
              <div className="row" style={{ gap: 8 }}>
                <button className="btn btn-sm" onClick={() => setAsk("time")}>
                  <Timer size={14} /> Give back minutes
                </button>
                <button className={`btn btn-sm${deviceWaiting ? " btn-primary" : ""}`} onClick={() => setAsk("device")}>
                  <Laptop size={14} /> Allow another device
                </button>
                <button className="btn btn-sm btn-danger" onClick={() => setAsk("close")}>
                  Close assessment now
                </button>
              </div>
              {deviceWaiting && tried && (
                <div className="callout t-warn" style={{ margin: 0 }}>
                  Tried another device at {time(tried.at)}.
                </div>
              )}
              {data.deviceAllowedUntil && new Date(data.deviceAllowedUntil).getTime() > Date.now() && (
                <div className="callout t-info" style={{ margin: 0 }}>
                  Another device may open the test until {time(data.deviceAllowedUntil)}.
                </div>
              )}
            </div>
          )}
          <div className="card card-pad">
            <h3 style={{ marginBottom: 8 }}>Activity</h3>
            <div className="live-feed">
              {[...data.events].reverse().map((e, i) => {
                const o = opened.get(e.at + e.kind);
                return (
                  <div key={i} className="live-ev">
                    <span className="tabular dim">{time(e.at)}</span>
                    <span className={`sev ${e.severity}`} aria-hidden />
                    <span>
                      {EVENT_LABELS[e.kind.replace(/^repeat_/, "")] ?? e.kind}
                      {e.kind === "notice" && typeof e.detail?.text === "string" ? `: “${e.detail.text}”` : ""}
                      {e.kind === "extension_found" && typeof e.detail?.name === "string" ? `: ${e.detail.name}` : ""}
                      {o?.device ? <span className="dim"> · {o.device}</span> : null}
                      {o?.otherDevice ? <Badge tone="bad">Different device</Badge> : null}
                      {o?.otherNetwork ? <Badge tone="warn">Different network</Badge> : null}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </aside>
      </div>

      {ask === "time" && <GiveTime id={data.id} onClose={() => setAsk(null)} onDone={load} />}
      {ask === "device" && (
        <ConfirmAct
          title="Allow another device?"
          body="The test can then be opened once on another device within 30 minutes. The clock keeps running."
          yes="Allow"
          onClose={() => setAsk(null)}
          act={async () => {
            await api.post(`/api/attempts/${data.id}/allow-device`);
            toast("Another device is allowed");
            await load();
          }}
        />
      )}
      {ask === "close" && (
        <ConfirmAct
          title="Close this assessment now?"
          body="The candidate's saved answers will be marked."
          yes="Close it"
          danger
          onClose={() => setAsk(null)}
          act={async () => {
            await api.post(`/api/attempts/${data.id}/force-submit`);
            toast("Assessment closed");
            await load();
          }}
        />
      )}
    </div>
  );
}

function LiveAnswer({ item, r }: { item: CandidateItem; r: Resp }) {
  if (item.type === "mcq" || item.type === "multi") {
    const picked = new Set(item.type === "mcq" ? (r?.choice !== undefined ? [r.choice] : []) : (r?.choices ?? []));
    return (
      <div className="choices">
        {item.options?.map((o, k) => (
          <div key={o.id} className={`choice${picked.has(o.id) ? " on" : ""}`}>
            <span className="choice-letter">{String.fromCharCode(65 + k)}</span>
            <span>{o.text}</span>
          </div>
        ))}
      </div>
    );
  }
  if (item.type === "rank") {
    const order = r?.order ?? [];
    if (!order.length) return <div className="dim">No order yet.</div>;
    return (
      <ol className="live-rank">
        {order.map((i) => (
          <li key={i}>{item.options?.find((o) => o.id === i)?.text ?? "?"}</li>
        ))}
      </ol>
    );
  }
  if (item.type === "numeric" || item.type === "formula") {
    return (
      <div className="stack" style={{ gap: 8 }}>
        {item.parts?.map((p, i) => (
          <div key={i} className="row" style={{ gap: 10, alignItems: "baseline" }}>
            <span className="dim">{p.label}</span>
            <b className={item.type === "formula" ? "answer-cell" : undefined}>{r?.values?.[i]?.trim() || "—"}</b>
          </div>
        ))}
      </div>
    );
  }
  const text = r?.text ?? "";
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return (
    <div>
      <div className="live-text">{text || <span className="dim">Nothing written yet.</span>}</div>
      <div className="dim tabular" style={{ marginTop: 6 }}>
        {words} words
      </div>
    </div>
  );
}

function NoticeBox({ id, onSent }: { id: number; onSent: () => void }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (t: string) => {
    if (!t.trim()) return;
    setBusy(true);
    try {
      await api.post(`/api/attempts/${id}/message`, { text: t.trim() });
      setText("");
      toast("Notice sent");
      onSent();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="stack"
      style={{ gap: 8 }}
      onSubmit={(e) => {
        e.preventDefault();
        void send(text);
      }}
    >
      <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
        <input className="input" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder="Notice on the candidate's screen" aria-label="Notice" />
        <button className="btn btn-primary" disabled={busy || !text.trim()} aria-label="Send the notice">
          <Send size={15} />
        </button>
      </div>
      <div className="row" style={{ gap: 6 }}>
        {QUICK.map((q) => (
          <button key={q} type="button" className="chip-btn" disabled={busy} onClick={() => void send(q)}>
            {q}
          </button>
        ))}
      </div>
    </form>
  );
}

function GiveTime({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [minutes, setMinutes] = useState(10);
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title="Give back minutes"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api.post(`/api/attempts/${id}/add-time`, { minutes });
                toast(`${minutes} minutes added`);
                onDone();
                onClose();
              } catch (e) {
                toast((e as Error).message, true);
                setBusy(false);
              }
            }}
          >
            Add {minutes} min
          </button>
        </>
      }
    >
      <div className="seg" role="group" aria-label="Minutes">
        {[5, 10, 15, 20, 30].map((m) => (
          <button key={m} type="button" aria-pressed={minutes === m} onClick={() => setMinutes(m)}>
            {m} min
          </button>
        ))}
      </div>
    </Modal>
  );
}

function ConfirmAct({ title, body, yes, danger, onClose, act }: { title: string; body: string; yes: string; danger?: boolean; onClose: () => void; act: () => Promise<void> }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className={`btn ${danger ? "btn-danger" : "btn-primary"}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await act();
                onClose();
              } catch (e) {
                toast((e as Error).message, true);
                setBusy(false);
              }
            }}
          >
            {yes}
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>{body}</p>
    </Modal>
  );
}
