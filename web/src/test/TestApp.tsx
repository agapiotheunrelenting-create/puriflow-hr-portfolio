import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { ShieldCheck, Clock, Maximize, Flag, ChevronLeft, ChevronRight, AlertTriangle, CheckCircle2, Wifi, WifiOff, Laptop, Send, Info, Hourglass } from "lucide-react";
import type { CandidateItem } from "@shared/assess";
import { api, ApiError } from "../api";
import { Field, Modal } from "../ui";
import { Sheet, livePreview } from "../components/Sheet";
import { readAnswer } from "@shared/sheet";
import { enterFullscreen, exitFullscreen, fsElement, insertedLength, judgeInput, unsuitableDevice, useGuard, type GuardEvent } from "./guard";
import { RankInput } from "./RankInput";
import "../styles/engine.css";

type Block = "window" | "device";
type Lookup = {
  status: string;
  mode: string;
  role: string;
  durationMin: number;
  sections: { title: string; count: number; suggestedMin: number }[];
  maxViolations: number;
  /** a running test this window can't open: another window has it, or it was started on another device */
  blocked?: Block | null;
  /** HR let the test move to this device */
  allowed?: boolean;
  candidate?: { firstName: string; lastName: string; email: string; phone: string; details: Record<string, string> };
};

// Option ids are positions in the order shown; the server maps them back to the stored options.
type Item = CandidateItem;
type Resp = { choice: number } | { choices: number[] } | { values: string[] } | { text: string } | { order: number[] } | null;
type State = {
  paper: { sections: { section: string; title: string; count: number; suggestedMin: number }[]; items: Item[] };
  answers: Record<string, { response: Resp; flagged: boolean }>;
  role?: string;
  candidate?: string;
  code?: string;
  deadline: string;
  now: string;
  violations: number;
  maxViolations: number;
};

const TOKEN_KEY = "phr_test_token";
const tokenHeader = () => ({ "x-test-token": sessionStorage.getItem(TOKEN_KEY) ?? "" });
// this window, so the server recognises it when it checks again (a refresh keeps it)
const WIN_KEY = "phr_test_win";
function winId() {
  try {
    let w = sessionStorage.getItem(WIN_KEY);
    if (!w) {
      w = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
      sessionStorage.setItem(WIN_KEY, w);
    }
    return w;
  } catch {
    return "";
  }
}

type Stage = "code" | "details" | "rules" | "running" | "done" | "device" | "elsewhere" | "blocked";

/** Why the test ended, in the candidate's words. */
function endedText(reason: string | null | undefined, max: number) {
  switch (reason) {
    case "violations":
      return `Your test was submitted automatically after ${max} warnings.`;
    case "flagged":
      return "Your test was handed in: text appeared in an answer without being typed.";
    case "admin":
      return "Your test was closed by Puriflow.";
    case "time":
      return "Time is up. Your answers were submitted.";
    default:
      return "Your test has been submitted.";
  }
}

const STRIKE_TEXT: Record<string, string> = {
  fullscreen_exit: "You left full-screen mode.",
  tab_hidden: "You switched away from the test.",
  window_blur: "You left the test window.",
  typing_burst: "Text appeared faster than it can be typed.",
  second_window: "The test was opened in another window.",
  other_device: "The test was opened on another device.",
  resumed: "The test was opened again.",
};

/** A code in the link (/test/ABCD-2345), tidied to the form people type. */
function codeFromLink(raw?: string) {
  const c = (raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : "";
}

export function TestApp() {
  const linkCode = codeFromLink(useParams()["*"]);
  const [stage, setStage] = useState<Stage>(() => (unsuitableDevice() ? "device" : sessionStorage.getItem(TOKEN_KEY) ? "running" : "code"));
  const [code, setCode] = useState(linkCode);
  const [info, setInfo] = useState<Lookup | null>(null);
  const [details, setDetails] = useState<Record<string, string>>({});
  const [doneReason, setDoneReason] = useState<string>("");
  const [block, setBlock] = useState<Block>("window");

  useEffect(() => {
    document.title = "Puriflow assessment";
    document.documentElement.setAttribute("data-theme", "light");
  }, []);

  const found = (l: Lookup) => {
    if (l.blocked) {
      setBlock(l.blocked);
      setStage("blocked");
      return;
    }
    setInfo(l);
    const c = l.candidate;
    setDetails({
      firstName: c?.firstName ?? "",
      lastName: c?.lastName ?? "",
      email: c?.email ?? "",
      phone: c?.phone ?? "",
      yearsExperience: c?.details?.yearsExperience ?? "",
      currentEmployer: c?.details?.currentEmployer ?? "",
      qualification: c?.details?.qualification ?? "",
    });
    setStage(l.status === "in_progress" ? "rules" : "details");
  };

  if (stage === "device") return <DeviceBlock code={linkCode} onOverride={() => setStage("code")} />;
  if (stage === "done") return <Done reason={doneReason} />;
  if (stage === "elsewhere") return <Elsewhere />;
  if (stage === "blocked") return <Blocked code={code} kind={block} onFree={found} />;
  if (stage === "running")
    return (
      <Runner
        onFinished={(reason) => {
          sessionStorage.removeItem(TOKEN_KEY);
          setDoneReason(reason);
          setStage("done");
        }}
        onLost={() => {
          sessionStorage.removeItem(TOKEN_KEY);
          setStage("code");
        }}
        onElsewhere={() => {
          sessionStorage.removeItem(TOKEN_KEY);
          setStage("elsewhere");
        }}
      />
    );

  return (
    <div className="test-gate">
      <div className="test-gate-card card">
        <div className="test-gate-head">
          <img src="/brand/full-light.png" alt="Puriflow" style={{ height: 52 }} />
          <div className="dim">Candidate assessment</div>
        </div>
        {stage === "code" && (
          <CodeStep code={code} setCode={setCode} auto={!!code && !!linkCode && code === linkCode} onFound={found} />
        )}
        {stage === "details" && info && <DetailsStep info={info} details={details} setDetails={setDetails} onNext={() => setStage("rules")} onBack={() => setStage("code")} />}
        {stage === "rules" && info && (
          <RulesStep
            info={info}
            code={code}
            details={details}
            onStarted={() => setStage("running")}
            onBlocked={(b) => {
              setBlock(b);
              setStage("blocked");
            }}
            onBack={() => setStage(info.status === "in_progress" ? "code" : "details")}
          />
        )}
      </div>
      <div className="dim" style={{ textAlign: "center", marginTop: 14 }}>
        Demo Water Company (Pty) Ltd t/a Puriflow · Your information is protected under POPIA.
      </div>
    </div>
  );
}

function CodeStep({ code, setCode, auto, onFound }: { code: string; setCode: (s: string) => void; auto: boolean; onFound: (l: Lookup) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a code that exists but can't be used (expired, cancelled, already submitted): shown calmly, not as an error
  const [closed, setClosed] = useState<string | null>(null);
  const tried = useRef(false);
  const lookup = async () => {
    setBusy(true);
    setError(null);
    setClosed(null);
    try {
      onFound(await api.post<Lookup>("/api/test/lookup", { code, win: winId() }));
    } catch (err) {
      const e = err as ApiError;
      if (e.status === 410) setClosed(e.message);
      else setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  // opened from the link in the message: check the code straight away
  useEffect(() => {
    if (auto && !tried.current) {
      tried.current = true;
      lookup();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    lookup();
  };
  if (closed)
    return (
      <div className="stack">
        <h1>This code can't be used</h1>
        <div className="gate-closed" role="status">
          <Info size={22} />
          <div>
            <p style={{ margin: 0 }}>{closed}</p>
          </div>
        </div>
        <button type="button" className="btn btn-ghost" style={{ alignSelf: "flex-start" }} onClick={() => { setClosed(null); setCode(""); }}>
          Enter a different code
        </button>
      </div>
    );
  return (
    <form onSubmit={submit} className="stack">
      <div>
        <h1>Welcome</h1>
        <p className="muted" style={{ marginTop: 6 }}>
          {auto ? "Checking your access code…" : "Enter your access code."}
        </p>
      </div>
      <Field label="Access code">
        <input
          className="input code-input"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="XXXX-XXXX"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={12}
          required
          autoFocus={!auto}
          aria-invalid={!!error}
        />
      </Field>
      {error && (
        <div className="callout t-bad" role="alert">
          {error}
        </div>
      )}
      <button className="btn btn-primary btn-lg" disabled={busy || code.replace(/[^A-Z0-9]/gi, "").length < 8}>
        {busy ? "Checking…" : "Continue"}
      </button>
    </form>
  );
}

function DetailsStep({
  info,
  details,
  setDetails,
  onNext,
  onBack,
}: {
  info: Lookup;
  details: Record<string, string>;
  setDetails: (d: Record<string, string>) => void;
  onNext: () => void;
  onBack: () => void;
}) {
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setDetails({ ...details, [k]: e.target.value });
  const [error, setError] = useState<string | null>(null);
  const next = (e: FormEvent) => {
    e.preventDefault();
    if (!details.firstName?.trim() || !details.lastName?.trim()) return setError("Please enter your full name.");
    if ((details.phone ?? "").replace(/\D/g, "").length < 9) return setError("Please enter a valid cell number.");
    onNext();
  };
  return (
    <form className="stack" onSubmit={next}>
      <div>
        <h1>Your details</h1>
        <p className="muted" style={{ marginTop: 6 }}>
          Assessment for <b>{info.role}</b>. Check your details.
        </p>
      </div>
      <div className="grid grid-2">
        <Field label="First name">
          <input className="input" value={details.firstName} onChange={set("firstName")} required />
        </Field>
        <Field label="Surname">
          <input className="input" value={details.lastName} onChange={set("lastName")} required />
        </Field>
        <Field label="Cell number">
          <input className="input" inputMode="tel" value={details.phone} onChange={set("phone")} required />
        </Field>
        <Field label="Email">
          <input className="input" type="email" value={details.email} onChange={set("email")} />
        </Field>
        <Field label="Years of relevant experience">
          <input className="input" inputMode="numeric" value={details.yearsExperience} onChange={set("yearsExperience")} />
        </Field>
        <Field label="Current or last employer">
          <input className="input" value={details.currentEmployer} onChange={set("currentEmployer")} />
        </Field>
        <Field label="Highest qualification">
          <input className="input" value={details.qualification} onChange={set("qualification")} />
        </Field>
      </div>
      {error && <div className="callout t-bad">{error}</div>}
      <div className="row-between">
        <button type="button" className="btn btn-ghost" onClick={onBack}>
          Back
        </button>
        <button className="btn btn-primary btn-lg">Continue</button>
      </div>
    </form>
  );
}

function RulesStep({
  info,
  code,
  details,
  onStarted,
  onBlocked,
  onBack,
}: {
  info: Lookup;
  code: string;
  details: Record<string, string>;
  onStarted: () => void;
  onBlocked: (b: Block) => void;
  onBack: () => void;
}) {
  const [consent, setConsent] = useState(false);
  const [rules, setRules] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  const starting = useRef(false);
  const resuming = info.status === "in_progress";

  const start = async () => {
    if (starting.current) return; // one start per click, however fast the clicks
    starting.current = true;
    setBusy(true);
    setError(null);
    // Full screen must be requested inside the click.
    const fs = await enterFullscreen();
    if (!fs) {
      setBusy(false);
      starting.current = false;
      return setError("Your browser did not allow full-screen mode. Please use Google Chrome, Microsoft Edge or Firefox on a computer.");
    }
    try {
      const scr = window.screen as Screen & { isExtended?: boolean };
      const r = await api.post<{ token?: string; blocked?: Block }>("/api/test/begin", {
        code,
        details,
        consent: true,
        win: winId(),
        client: { ua: navigator.userAgent, screen: `${screen.width}x${screen.height}`, extended: !!scr.isExtended, tz: Intl.DateTimeFormat().resolvedOptions().timeZone },
      });
      if (r.blocked || !r.token) {
        await exitFullscreen();
        return onBlocked(r.blocked ?? "window");
      }
      sessionStorage.setItem(TOKEN_KEY, r.token);
      onStarted();
    } catch (err) {
      await exitFullscreen();
      const e = err as ApiError;
      if (e.status === 410) setClosed(e.message);
      else setError(e.message);
      setBusy(false);
      starting.current = false;
    }
  };

  if (closed)
    return (
      <div className="stack">
        <h1>This test can't be opened</h1>
        <div className="gate-closed" role="status">
          <Info size={22} />
          <p style={{ margin: 0 }}>{closed}</p>
        </div>
      </div>
    );

  return (
    <div className="stack">
      <div>
        <h1>{resuming ? "Continue your test" : "Before you start"}</h1>
        <p className="muted" style={{ marginTop: 6 }}>
          {details.firstName ? `${details.firstName} ${details.lastName} · ` : ""}
          {info.role} · <b>{info.durationMin} minutes</b> · {info.sections.reduce((n, s) => n + s.count, 0)} questions
        </p>
      </div>
      {resuming && (
        <div className="callout t-warn">
          <b>Your timer is still running.</b> Re-opening is recorded. Your answers are restored.
        </div>
      )}
      <div className="rules-list">
        {info.sections.map((s) => (
          <div key={s.title} className="row-between">
            <span>{s.title}</span>
            <span className="dim">
              {s.count} questions · about {s.suggestedMin} min
            </span>
          </div>
        ))}
      </div>
      <div className="card card-pad" style={{ background: "var(--surface-2)" }}>
        <div className="row" style={{ marginBottom: 8 }}>
          <ShieldCheck size={18} color="var(--brand)" />
          <b>Test rules</b>
        </div>
        <ul style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 5 }}>
          <li>
            <b>Charge your device</b> before you start. Use one window on one device from start to finish: don't open the test in a second window or on another device.
          </li>
          <li>
            The test runs in <b>full screen</b>. Don't switch tabs, windows or apps. Leaving is recorded, and after <b>{info.maxViolations}</b> warnings your test is submitted automatically.
          </li>
          <li>Type every answer yourself. Copying, pasting, other people, notes, phones and AI tools are not allowed.</li>
          <li>Switch off browser extensions and helpers such as Grammarly. They are detected and may lead to disqualification.</li>
          <li>The clock keeps running if the browser closes or the internet drops. Answers save automatically. If your device stops working, contact Puriflow.</li>
          <li>Answer from your own experience. Specific, honest answers score higher. Puriflow may ask about your answers at the interview.</li>
        </ul>
      </div>
      <label className="check">
        <input type="checkbox" checked={rules} onChange={(e) => setRules(e.target.checked)} />
        <span>I understand the rules and will complete the test on my own.</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>
          I consent to Puriflow processing my personal information and test answers for this recruitment process, in line with the Protection of Personal Information Act (POPIA).
        </span>
      </label>
      {error && <div className="callout t-bad">{error}</div>}
      <div className="row-between">
        <button className="btn btn-ghost" onClick={onBack}>
          Back
        </button>
        <button className="btn btn-primary btn-lg" disabled={!consent || !rules || busy} onClick={start}>
          <Maximize size={18} /> {busy ? "Starting…" : resuming ? "Continue in full screen" : "Start test in full screen"}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the test itself

type SaveState = "saved" | "saving" | "offline" | "error";
type Stat = { keys: number; pasted: number; ms: number; idle: number; lastKey: number };
type Pending = {
  response: Resp;
  flagged?: boolean;
  keystrokes: number;
  pastedChars: number;
  timeSpentMs: number;
  maxIdleMs: number;
  /** when it was given (server time): an answer kept offline past the end still counts if it was given in time */
  madeAt: string;
  afterAway?: { awaySeconds: number; after: number; episode: number };
};
type Beat = {
  now: string;
  deadline: string;
  status: string;
  reason: string | null;
  violations: number;
  maxViolations: number;
  strike: string | null;
  fast: boolean;
  messages: { id: number; text: string }[];
};
// v3: answers kept here carry when they were given; v2 (an older page) is read once and sent as given now
const pendingKey = (v = 3) => `phr_pending${v}_${(sessionStorage.getItem(TOKEN_KEY) ?? "").slice(0, 12)}`;
const AWAY_KINDS = new Set(["tab_hidden", "window_blur", "fullscreen_exit"]);
let eventSeq = 0;
const eventId = () => `${Date.now().toString(36)}${(eventSeq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The code, faint and repeated across the question: a photo or screenshot shows which test it came from. */
function watermark(code: string) {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='280' height='170'><text x='20' y='110' transform='rotate(-24 140 85)' font-family='Arial, sans-serif' font-size='22' font-weight='700' fill='rgba(10,40,70,0.075)'>${code.replace(/[^A-Z0-9-]/gi, "")}</text></svg>`;
  return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
}

function Runner({ onFinished, onLost, onElsewhere }: { onFinished: (reason: string) => void; onLost: () => void; onElsewhere: () => void }) {
  const [st, setSt] = useState<State | null>(null);
  const [answers, setAnswers] = useState<Record<number, Resp>>({});
  const [flags, setFlags] = useState<Record<number, boolean>>({});
  const [cur, setCur] = useState(0);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [save, setSave] = useState<SaveState>("saved");
  const [fullscreen, setFullscreen] = useState(!!fsElement());
  const [away, setAway] = useState(false);
  const [violations, setViolations] = useState(0);
  const [warning, setWarning] = useState<string | null>(null);
  const [notices, setNotices] = useState<{ id: number; text: string }[]>([]);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const finishing = useRef(false);
  const lost = useRef(false);
  // a hand-in waiting for the connection: retried every few seconds until the server has it
  const handIn = useRef<{ reason: string; why: "candidate" | "time" } | null>(null);
  const [waiting, setWaiting] = useState(false);
  const pending = useRef<Map<number, Pending>>(new Map());
  // per question: keys typed, characters that weren't typed, time on it, and the longest time on it before a key
  const stats = useRef<Record<number, Stat>>({});
  const viewStart = useRef(Date.now());
  const timers = useRef<Record<number, number>>({});
  const evQueue = useRef<(GuardEvent & { id: string })[]>([]);
  const warned = useRef<{ w15?: boolean; w5?: boolean }>({});
  const shownAt = useRef(Date.now());
  const offsetRef = useRef(0);
  offsetRef.current = offset;
  const deadlineRef = useRef(0);
  deadlineRef.current = st ? new Date(st.deadline).getTime() : 0;
  const curRef = useRef(0);
  curRef.current = cur;
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const flagsRef = useRef(flags);
  flagsRef.current = flags;
  const seenViolations = useRef(0);
  const maxRef = useRef(3);
  maxRef.current = st?.maxViolations ?? 3;
  // one warning each time away: leaving full screen usually also hides or blurs the window
  const struck = useRef(false);
  const lastBurst = useRef(0);
  // coming back from another window: when, after how long, and which time
  const awayRef = useRef(false);
  const awaySince = useRef(0);
  const episodes = useRef(0);
  const lastReturn = useRef<{ at: number; awayMs: number; episode: number } | null>(null);
  const reportedAfterAway = useRef(new Set<string>());
  // fast typing: what went into the boxes in the last moments, and whether the last key was held down
  const recentInput = useRef<{ at: number; n: number }[]>([]);
  const lastKeyRepeat = useRef<{ at: number; repeat: boolean }>({ at: 0, repeat: false });

  const statFor = (qidx: number) => (stats.current[qidx] ??= { keys: 0, pasted: 0, ms: 0, idle: 0, lastKey: 0 });
  const serverNow = () => Date.now() + offsetRef.current;
  const timeUp = () => !!deadlineRef.current && serverNow() >= deadlineRef.current;

  // 401: the test moved to another window (this one had gone quiet) or device (HR allowed it). Nothing was handed in
  // from here, so this is never shown as "Test complete" (that is only for a submit, or a 410 from the server).
  const elsewhere = useCallback(async () => {
    if (lost.current) return;
    lost.current = true;
    finishing.current = true;
    await exitFullscreen();
    onElsewhere();
  }, [onElsewhere]);

  const finish = useCallback(
    async (reason: string, callServer = true, why: "candidate" | "time" = "candidate") => {
      if (finishing.current) return;
      finishing.current = true;
      if (callServer) {
        // Offline, the test is never shown as handed in: the answers stay on this device and it is handed in as
        // soon as the connection is back (it said "submitted" before, with answers still waiting to be sent).
        const waitForConnection = () => {
          handIn.current = { reason, why };
          finishing.current = false;
          setWaiting(true);
          setSubmitting(false);
          setConfirmSubmit(false);
          setNotice("No connection. Your answers are kept on this device: keep this page open and your test is handed in as soon as the connection is back.");
        };
        await flushAll().catch(() => {});
        if (lost.current) return;
        if (pending.current.size) return waitForConnection();
        try {
          await api.post("/api/test/submit", { reason: why }, tokenHeader());
        } catch (e) {
          const err = e as ApiError;
          if (err.status === 401) return elsewhere();
          // 410: the server has already closed it (handed in, or time up), which is the end either way
          if (err.status !== 410) return waitForConnection();
        }
        handIn.current = null;
      }
      await exitFullscreen();
      onFinished(reason);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onFinished, elsewhere],
  );

  /** A warning the server counted: say why, once. */
  const noteViolations = (n: number, kind: string | null, max: number) => {
    if (n > seenViolations.current) {
      const what = (kind && STRIKE_TEXT[kind]) || "You left the test.";
      setWarning(`${what} This is warning ${n} of ${max}. At ${max} your test is submitted automatically.`);
    }
    seenViolations.current = Math.max(seenViolations.current, n);
    setViolations((v) => Math.max(v, n));
  };

  // load state
  useEffect(() => {
    api
      .get<State>("/api/test/state", tokenHeader())
      .then((s) => {
        setSt(s);
        setOffset(new Date(s.now).getTime() - Date.now());
        const a: Record<number, Resp> = {};
        const f: Record<number, boolean> = {};
        for (const [k, v] of Object.entries(s.answers)) {
          a[Number(k)] = v.response;
          f[Number(k)] = v.flagged;
        }
        // answers typed while offline in a previous page load
        try {
          const saved = JSON.parse(localStorage.getItem(pendingKey()) ?? "{}") as Record<string, { r: Resp; at: string }>;
          for (const [k, v] of Object.entries(saved)) {
            a[Number(k)] = v.r;
            queueSave(Number(k), v.r, undefined, undefined, v.at);
          }
          const old = JSON.parse(localStorage.getItem(pendingKey(2)) ?? "{}") as Record<string, Resp>;
          for (const [k, v] of Object.entries(old)) {
            if (k in saved) continue;
            a[Number(k)] = v;
            queueSave(Number(k), v);
          }
          localStorage.removeItem(pendingKey(2));
        } catch {
          /* ignore */
        }
        setAnswers(a);
        setFlags(f);
        seenViolations.current = s.violations;
        setViolations(s.violations);
      })
      .catch((e: ApiError) => {
        if (e.status === 410) finish(e.message, false);
        else if (e.status === 401) elsewhere();
        else onLost();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the clock
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // The heartbeat: says this window is open (so a second one is turned away), where the candidate is, and brings back
  // the clock, warnings counted elsewhere and any notice. Every 10 seconds; every 3 while HR is watching.
  const kick = useRef<() => void>(() => {});
  // notices shown, and those still to acknowledge: kept across a restart of the loop, so none shows twice
  const acksRef = useRef<number[]>([]);
  const shownRef = useRef(new Set<number>());
  useEffect(() => {
    if (!st) return;
    let stop = false;
    let timer: number | undefined;
    let fast = false;
    const acks = acksRef.current;
    const shown = shownRef.current;
    const beat = async () => {
      window.clearTimeout(timer);
      const ack = acks.splice(0);
      try {
        const r = await api.post<Beat>(
          "/api/test/heartbeat",
          { cur: curRef.current, away: awayRef.current, fs: !!fsElement(), pending: pending.current.size, ack },
          tokenHeader(),
        );
        setOffset(new Date(r.now).getTime() - Date.now());
        setOnline(true);
        if (r.status !== "in_progress") return void finish(endedText(r.reason, r.maxViolations), false);
        setSt((s) => (s && r.deadline && s.deadline !== r.deadline ? { ...s, deadline: r.deadline } : s));
        // HR gave back minutes after the clock ran out: back to the test, nothing is handed in yet
        if (r.deadline && new Date(r.deadline).getTime() > new Date(r.now).getTime() && handIn.current?.why === "time") {
          handIn.current = null;
          setWaiting(false);
          setNotice(null);
        }
        noteViolations(r.violations, r.strike, r.maxViolations);
        for (const m of r.messages) {
          acks.push(m.id);
          if (shown.has(m.id)) continue;
          shown.add(m.id);
          setNotices((n) => [...n, m]);
        }
        fast = r.fast;
      } catch (e) {
        acks.unshift(...ack);
        const err = e as ApiError;
        if (err.status === 401) return void elsewhere();
        if (err.status === 410) return void finish(err.message, false);
        setOnline(false);
      }
      if (!stop) timer = window.setTimeout(beat, fast ? 3000 : 10000);
    };
    kick.current = () => {
      if (!fast) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(beat, 300);
    };
    timer = window.setTimeout(beat, 1500);
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!st, finish, elsewhere]);
  useEffect(() => kick.current(), [cur, away, fullscreen]);

  // Closing (or reloading) this window frees the test at once, so a window opened next on this device can continue.
  useEffect(() => {
    const onHide = () => {
      const token = sessionStorage.getItem(TOKEN_KEY);
      if (!token || finishing.current) return;
      fetch("/api/test/release", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) }).catch(() => {});
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);

  const remainingMs = st ? new Date(st.deadline).getTime() - (now + offset) : 0;
  useEffect(() => {
    // (a hand-in waiting for the connection is retried by the 5-second loop, not on every tick)
    if (!st || finishing.current || handIn.current) return;
    if (remainingMs <= 0) void finish("Time is up. Your answers were submitted automatically.", true, "time");
    else if (remainingMs <= 5 * 60e3 && !warned.current.w5) {
      warned.current.w5 = true;
      setNotice("5 minutes left.");
    } else if (remainingMs <= 15 * 60e3 && !warned.current.w15) {
      warned.current.w15 = true;
      setNotice("15 minutes left.");
    }
  }, [remainingMs, st, finish]);

  // ---------------- in the test, or away from it (the question is hidden while away)
  useEffect(() => {
    if (!st) return;
    let t: number | undefined;
    const update = () => {
      const isAway = document.visibilityState === "hidden" || !document.hasFocus();
      if (isAway === awayRef.current) return;
      awayRef.current = isAway;
      setAway(isAway);
      if (isAway) awaySince.current = Date.now();
      else lastReturn.current = { at: Date.now(), awayMs: Date.now() - awaySince.current, episode: ++episodes.current };
    };
    // a focus flicker shorter than this doesn't hide the question
    const onBlur = () => {
      window.clearTimeout(t);
      t = window.setTimeout(update, 250);
    };
    const onFocus = () => {
      window.clearTimeout(t);
      update();
    };
    document.addEventListener("visibilitychange", update);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    update();
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, [!!st]);

  // ---------------- saving
  const persistLocal = () => {
    const obj: Record<number, { r: Resp; at: string }> = {};
    for (const [k, v] of pending.current) obj[k] = { r: v.response, at: v.madeAt };
    try {
      localStorage.setItem(pendingKey(), JSON.stringify(obj));
    } catch {
      /* ignore */
    }
  };

  const flushOne = async (qidx: number) => {
    const p = pending.current.get(qidx);
    if (!p) return;
    setSave("saving");
    try {
      await api.put("/api/test/answer", { qidx, ...p, shown: true, late: timeUp() }, tokenHeader());
      if (pending.current.get(qidx) === p) pending.current.delete(qidx);
      persistLocal();
      setOnline(true);
      setSave(pending.current.size ? "saving" : "saved");
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 401) return elsewhere();
      if (err.status === 410) return finish(err.message, false);
      if (err.status === 400) {
        // the server refused this answer (it doesn't fit the question): retrying won't help, so ask for it again
        if (pending.current.get(qidx) === p) pending.current.delete(qidx);
        persistLocal();
        setSave("error");
        setNotice(`Your answer to question ${qidx + 1} was not saved. Please answer it again.`);
        return;
      }
      setOnline(false);
      setSave("offline");
    }
  };

  const flushAll = async () => {
    for (const k of Array.from(pending.current.keys())) await flushOne(k);
  };

  function queueSave(qidx: number, response: Resp, flagged?: boolean, afterAway?: Pending["afterAway"], madeAt?: string) {
    const s = statFor(qidx);
    const before = pending.current.get(qidx);
    // time on the question so far, this visit included (it used to count only once they had moved on)
    const onIt = qidx === curRef.current ? Date.now() - shownAt.current : 0;
    pending.current.set(qidx, {
      response,
      flagged,
      keystrokes: s.keys,
      pastedChars: s.pasted,
      timeSpentMs: Math.round(s.ms + onIt),
      maxIdleMs: Math.round(s.idle),
      madeAt: madeAt ?? new Date(serverNow()).toISOString(),
      afterAway: afterAway ?? before?.afterAway,
    });
    persistLocal();
    setSave("saving");
    window.clearTimeout(timers.current[qidx]);
    timers.current[qidx] = window.setTimeout(() => flushOne(qidx), 700);
  }

  // retry anything unsaved every 5s, then a hand-in that was waiting for the connection
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    const t = window.setInterval(() => {
      void (async () => {
        if (pending.current.size) await flushAll();
        const h = handIn.current;
        if (h && !pending.current.size && !finishing.current) await finishRef.current(h.reason, true, h.why);
      })();
    }, 5000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // time spent per question (and, for the longest wait before a key, each visit starts afresh)
  useEffect(() => {
    shownAt.current = Date.now();
    viewStart.current = Date.now();
    statFor(cur).lastKey = 0;
    return () => {
      statFor(cur).ms += Date.now() - shownAt.current;
      // moving on from an answered question: its time on it goes to the server too
      const r = answersRef.current[cur];
      if (r !== undefined && r !== null && !timeUp() && !finishing.current) {
        shownAt.current = Date.now();
        queueSave(cur, r, flagsRef.current[cur]);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur]);

  const setAnswer = (qidx: number, response: Resp) => {
    // time is up: nothing changes now (answers given in time are still being handed in)
    if (timeUp() || finishing.current) return;
    setAnswers((a) => ({ ...a, [qidx]: response }));
    // answered soon after coming back from another window: noted once per question each time
    const back = lastReturn.current;
    let afterAway: Pending["afterAway"];
    if (back && back.awayMs >= 10_000 && Date.now() - back.at <= 20_000 && !reportedAfterAway.current.has(`${qidx}-${back.episode}`)) {
      reportedAfterAway.current.add(`${qidx}-${back.episode}`);
      afterAway = { awaySeconds: Math.round(back.awayMs / 1000), after: Math.round((Date.now() - back.at) / 1000), episode: back.episode };
    }
    queueSave(qidx, response, flags[qidx], afterAway);
  };
  const toggleFlag = (qidx: number) => {
    if (timeUp()) return;
    const f = !flags[qidx];
    setFlags((x) => ({ ...x, [qidx]: f }));
    queueSave(qidx, answers[qidx] ?? null, f);
  };

  // ---------------- integrity events
  const flushEvents = useCallback(async () => {
    if (!evQueue.current.length) return;
    const batch = evQueue.current.splice(0, evQueue.current.length);
    try {
      const r = await api.post<{ violations: number; maxViolations: number; submitted: boolean; reason?: string }>("/api/test/events", { events: batch }, tokenHeader());
      if (r.submitted) return void finish(endedText(r.reason ?? "violations", r.maxViolations), false);
      const kind = batch.find((b) => b.kind in STRIKE_TEXT)?.kind ?? null;
      noteViolations(r.violations, kind, r.maxViolations);
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 401) elsewhere();
      else if (err.status === 410) finish(err.message, false);
      // sent again later with the same ids: the server stores (and counts) each one once
      else evQueue.current.unshift(...batch);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finish, elsewhere]);

  useEffect(() => {
    const t = window.setInterval(flushEvents, 4000);
    return () => window.clearInterval(t);
  }, [flushEvents]);

  const present = () => document.visibilityState === "visible" && document.hasFocus() && !!fsElement();
  const report = useCallback(
    (e: GuardEvent) => {
      if (finishing.current) return;
      if (e.kind === "online") setOnline(true);
      if (e.kind === "offline") setOnline(false);
      let kind = e.kind;
      if (AWAY_KINDS.has(kind)) {
        // one warning per time away; back means in full screen, in the window, with the tab showing
        if (struck.current) kind = `repeat_${kind}`;
        else struck.current = true;
      } else if (kind === "typing_burst") {
        if (Date.now() - lastBurst.current < 20_000) kind = "repeat_typing_burst";
        else lastBurst.current = Date.now();
      } else if (kind === "focus_return" || kind === "fullscreen_enter") {
        window.setTimeout(() => {
          if (present()) struck.current = false;
        }, 0);
      }
      evQueue.current.push({ ...e, kind, id: eventId() });
      if (kind !== e.kind || ["tab_hidden", "window_blur", "fullscreen_exit", "typing_burst", "text_injected"].includes(kind)) flushEvents();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [flushEvents],
  );

  useGuard(!!st, report, setFullscreen);
  useEffect(() => {
    // back in full screen with the window focused: the next time away is a new one
    if (fullscreen && present()) struck.current = false;
  }, [fullscreen]);

  // ---------------- typing analysis: bursts no keyboard makes, and text put in by software
  const onTyping = (qidx: number): Typing => ({
    handlers: {
      onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
        const t = Date.now();
        lastKeyRepeat.current = { at: t, repeat: e.repeat };
        if (e.repeat) return;
        const s = statFor(qidx);
        s.keys++;
        // the longest time on the question without a key: reading and thinking, or working it out elsewhere
        s.idle = Math.max(s.idle, t - (s.lastKey || viewStart.current));
        s.lastKey = t;
      },
      onBeforeInput: (e: React.FormEvent<HTMLElement>) => {
        const ne = e.nativeEvent as InputEvent;
        if (ne.inputType && /^insertFrom(Paste|Drop|PasteAsQuotation)$/.test(ne.inputType)) {
          e.preventDefault();
          report({ kind: "paste_blocked", at: new Date().toISOString() });
        }
      },
    },
    check: (native: Event, prev: string, next: string) => {
      if (finishing.current) return;
      const inserted = insertedLength(prev, next);
      if (inserted <= 0) return;
      const nowMs = Date.now();
      const k = lastKeyRepeat.current;
      const repeat = k.repeat && nowMs - k.at < 150;
      recentInput.current = recentInput.current.filter((r) => nowMs - r.at <= 2000);
      const verdict = judgeInput({ inserted, trusted: native.isTrusted, inputType: (native as InputEvent).inputType, recent: recentInput.current, now: nowMs, repeat });
      if (!repeat) recentInput.current.push({ at: nowMs, n: inserted });
      if (verdict === "ok") return;
      statFor(qidx).pasted += inserted;
      const how = !native.isTrusted ? "script" : inserted >= 100 ? "block" : verdict === "injected" ? "fast" : (native as InputEvent).inputType || "input";
      report({ kind: verdict === "injected" ? "text_injected" : "typing_burst", at: new Date().toISOString(), detail: { q: qidx + 1, chars: inserted, how } });
    },
  });

  if (!st) return <div className="test-gate"><div className="empty">Loading your test…</div></div>;

  const items = st.paper.items;
  const item = items[cur];
  const answered = (i: number) => isAnswered(items[i], answers[i]);
  const answeredCount = items.filter((_, i) => answered(i)).length;
  const flaggedCount = items.filter((_, i) => flags[i]).length;
  const submitNow = () => {
    setSubmitting(true);
    void finish("Thank you. Your test has been submitted.");
  };
  const mm = Math.max(0, Math.floor(remainingMs / 60000));
  const ss = Math.max(0, Math.floor((remainingMs % 60000) / 1000));
  const low = remainingMs < 5 * 60e3;
  const over = remainingMs <= 0;

  return (
    <div className="test-app">
      <header className="test-top">
        <img src="/brand/drop-light.png" alt="" style={{ height: 30 }} />
        <div className="test-title test-who">
          <b>{st.candidate || "Puriflow assessment"}</b>
          <span className="dim">
            {st.role ? `${st.role} · ` : ""}
            {answeredCount} of {items.length} answered
          </span>
        </div>
        <div className="spacer" />
        <div className={`save-state ${save}`} aria-live="polite">
          {online ? <Wifi size={14} /> : <WifiOff size={14} />}
          {save === "saved" ? "All answers saved" : save === "saving" ? "Saving…" : save === "offline" ? "Offline — answers kept on this computer" : "Not saved"}
        </div>
        {violations > 0 && (
          <div className="badge t-bad" title="Warnings for leaving the test">
            <AlertTriangle size={13} /> {violations}/{st.maxViolations}
          </div>
        )}
        <div className={`timer${low ? " low" : ""}`} role="timer" aria-label={`${mm} minutes ${ss} seconds left`}>
          <Clock size={18} /> {String(mm).padStart(2, "0")}:{String(ss).padStart(2, "0")}
        </div>
        <button className="btn btn-primary" onClick={() => setConfirmSubmit(true)} disabled={over}>
          <Send size={16} /> Submit
        </button>
      </header>

      <div className="test-body">
        <aside className="test-nav" aria-label="Questions">
          {st.paper.sections.map((s) => {
            const idxs = items.map((it, i) => (it.section === s.section ? i : -1)).filter((i) => i >= 0);
            if (!idxs.length) return null;
            return (
              <div key={s.section} className="test-nav-sec">
                <div className="label">{s.title}</div>
                <div className="dim" style={{ marginBottom: 6 }}>
                  About {s.suggestedMin} min
                </div>
                <div className="qgrid">
                  {idxs.map((i) => (
                    <button
                      key={i}
                      className={`qbtn${i === cur ? " cur" : ""}${answered(i) ? " done" : ""}${flags[i] ? " flag" : ""}`}
                      onClick={() => setCur(i)}
                      aria-label={`Question ${i + 1}${answered(i) ? ", answered" : ""}${flags[i] ? ", flagged" : ""}`}
                    >
                      {i + 1}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
          <div className="dim test-legend">
            <span><i className="lg done" /> Answered</span>
            <span><i className="lg flag" /> Flagged</span>
          </div>
        </aside>

        <main className="test-main">
          <div className="test-q card">
            {st.code && <div className="test-watermark" aria-hidden style={{ backgroundImage: watermark(st.code) }} />}
            <div className="row-between" style={{ marginBottom: 10 }}>
              <div className="label">
                Question {cur + 1} of {items.length} · {st.paper.sections.find((s) => s.section === item.section)?.title}
              </div>
              <div className="row">
                <span className="dim">
                  {item.marks} mark{item.marks === 1 ? "" : "s"}
                </span>
                <button className={`btn btn-sm${flags[cur] ? " btn-soft" : " btn-ghost"}`} onClick={() => toggleFlag(cur)} aria-pressed={!!flags[cur]}>
                  <Flag size={14} /> {flags[cur] ? "Flagged" : "Flag for review"}
                </button>
              </div>
            </div>
            <div className="q-prompt">{item.prompt}</div>
            <QuestionInput item={item} value={answers[cur] ?? null} onChange={(r) => setAnswer(cur, r)} typing={onTyping(cur)} />
          </div>
          <div className="row-between test-pager">
            <button className="btn btn-lg" disabled={cur === 0} onClick={() => setCur((c) => c - 1)}>
              <ChevronLeft size={18} /> Previous
            </button>
            {cur < items.length - 1 ? (
              <button className="btn btn-lg btn-primary" onClick={() => setCur((c) => c + 1)}>
                Next <ChevronRight size={18} />
              </button>
            ) : (
              <button className="btn btn-lg btn-primary" onClick={() => setConfirmSubmit(true)} disabled={over}>
                Review and submit
              </button>
            )}
          </div>
        </main>

        {away && fullscreen && !over && (
          <div className="away-cover">
            <button className="btn btn-primary btn-lg" onClick={() => window.focus()}>
              Continue
            </button>
          </div>
        )}
      </div>

      {over && (
        <div className="fs-overlay">
          <div className="card card-pad stack" style={{ maxWidth: 460, textAlign: "center", alignItems: "center" }}>
            <Hourglass size={36} color="var(--brand)" />
            <h2>Time is up</h2>
            <p className="muted" style={{ margin: 0 }}>
              {waiting ? "Keep this page open. Your answers are handed in as soon as the connection is back." : "Handing in your answers…"}
            </p>
          </div>
        </div>
      )}

      {!fullscreen && !over && (
        <div className="fs-overlay">
          <div className="card card-pad stack" style={{ maxWidth: 460, textAlign: "center", alignItems: "center" }}>
            <Maximize size={36} color="var(--brand)" />
            <h2>Return to full screen</h2>
            <p className="muted">Return to full screen to continue. Leaving was recorded.</p>
            <button className="btn btn-primary btn-lg" onClick={() => enterFullscreen()}>
              Back to my test
            </button>
          </div>
        </div>
      )}

      {warning && fullscreen && !over && (
        <Modal title="Warning" onClose={() => setWarning(null)} footer={<button className="btn btn-primary" onClick={() => setWarning(null)}>I understand</button>}>
          <div className="row" style={{ alignItems: "flex-start", gap: 12 }}>
            <AlertTriangle size={28} color="var(--bad-fg)" style={{ flexShrink: 0 }} />
            <p style={{ margin: 0 }}>{warning}</p>
          </div>
        </Modal>
      )}

      {/* a notice shows over everything, out of full screen too ("Please return to full screen") */}
      {(!warning || !fullscreen) && notices.length > 0 && !over && (
        <div className="test-message" role="alertdialog" aria-labelledby="test-message-title">
          <div className="card card-pad stack" style={{ maxWidth: 440, width: "100%" }}>
            <div className="row" style={{ gap: 10 }}>
              <Info size={22} color="var(--brand)" />
              <h2 id="test-message-title" style={{ fontSize: 18, margin: 0 }}>
                Notice
              </h2>
            </div>
            <p style={{ margin: 0 }}>{notices[0]!.text}</p>
            <button className="btn btn-primary" style={{ alignSelf: "flex-end" }} onClick={() => setNotices((n) => n.slice(1))} autoFocus>
              OK
            </button>
          </div>
        </div>
      )}

      {notice && !over && (
        <div className="test-notice" role="alert" onClick={() => setNotice(null)}>
          <Clock size={16} /> {notice}
        </div>
      )}

      {confirmSubmit && !over && (
        <Modal
          wide
          title="Check your answers, then submit"
          onClose={() => setConfirmSubmit(false)}
          footer={
            <>
              <button className="btn" onClick={() => setConfirmSubmit(false)}>
                Keep working
              </button>
              <button className="btn btn-primary" disabled={submitting} onClick={submitNow}>
                {submitting ? "Submitting…" : "Submit now"}
              </button>
            </>
          }
        >
          <p>
            You have answered <b>{answeredCount}</b> of <b>{items.length}</b> questions
            {flaggedCount ? ` and flagged ${flaggedCount} for review` : ""}.
          </p>
          {answeredCount < items.length && (
            <div className="callout t-warn" style={{ marginBottom: 12 }}>
              Unanswered questions score zero. You still have {mm} minute{mm === 1 ? "" : "s"}.
            </div>
          )}
          {st.paper.sections.map((s) => {
            const idxs = items.map((it, i) => (it.section === s.section ? i : -1)).filter((i) => i >= 0);
            if (!idxs.length) return null;
            return (
              <div key={s.section} className="review-sec">
                <div className="label">
                  {s.title} · {idxs.filter(answered).length} of {idxs.length} answered
                </div>
                <div className="review-grid">
                  {idxs.map((i) => (
                    <button
                      key={i}
                      type="button"
                      className={`review-chip${answered(i) ? " done" : " todo"}${flags[i] ? " flag" : ""}`}
                      onClick={() => {
                        setCur(i);
                        setConfirmSubmit(false);
                      }}
                      aria-label={`Go to question ${i + 1}: ${answered(i) ? "answered" : "not answered"}${flags[i] ? ", flagged" : ""}`}
                    >
                      {i + 1}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
          <div className="dim" style={{ marginTop: 10 }}>
            Click a number to go back. Answers can't change after you submit.
          </div>
        </Modal>
      )}
    </div>
  );
}

function isAnswered(item: Item, r: Resp | undefined) {
  if (!r) return false;
  if ("choice" in r) return r.choice >= 0;
  if ("choices" in r) return r.choices.length > 0;
  if ("values" in r) return r.values.some((v) => v && v.trim());
  if ("text" in r) return r.text.trim().length > 0;
  if ("order" in r) return r.order.length === (item.options?.length ?? 0) && r.order.length > 0;
  return false;
}

type Typing = {
  handlers: { onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void; onBeforeInput: (e: React.FormEvent<HTMLElement>) => void };
  /** every change to a box: what was there, what is there now */
  check: (native: Event, prev: string, next: string) => void;
};
// writing helpers and the browser's spelling fixes stay out of the answer boxes (the same for every candidate)
const NO_HELPERS = {
  spellCheck: false,
  autoComplete: "off",
  autoCorrect: "off",
  "data-gramm": "false",
  "data-gramm_editor": "false",
  "data-enable-grammarly": "false",
  "data-lt-active": "false",
} as const;

function QuestionInput({ item, value, onChange, typing }: { item: Item; value: Resp; onChange: (r: Resp) => void; typing: Typing }) {
  if (item.type === "mcq") {
    const choice = value && "choice" in value ? value.choice : -1;
    return (
      <div className="choices" role="radiogroup">
        {item.options!.map((o, k) => (
          <label key={o.id} className={`choice${choice === o.id ? " on" : ""}`}>
            <input type="radio" name={`q${item.idx}`} checked={choice === o.id} onChange={() => onChange({ choice: o.id })} />
            <span className="choice-letter">{String.fromCharCode(65 + k)}</span>
            <span>{o.text}</span>
          </label>
        ))}
      </div>
    );
  }
  if (item.type === "multi") {
    const set = new Set(value && "choices" in value ? value.choices : []);
    return (
      <div className="choices">
        <div className="dim" style={{ marginBottom: 4 }}>
          Tick all that apply.
        </div>
        {item.options!.map((o) => (
          <label key={o.id} className={`choice${set.has(o.id) ? " on" : ""}`}>
            <input
              type="checkbox"
              checked={set.has(o.id)}
              onChange={() => {
                const n = new Set(set);
                if (n.has(o.id)) n.delete(o.id);
                else n.add(o.id);
                onChange({ choices: Array.from(n) });
              }}
            />
            <span>{o.text}</span>
          </label>
        ))}
      </div>
    );
  }
  if (item.type === "numeric") {
    const values = value && "values" in value ? value.values : [];
    const setV = (i: number, v: string) => {
      const n = item.parts!.map((_, k) => values[k] ?? "");
      n[i] = v;
      onChange({ values: n });
    };
    return (
      <div className="stack" style={{ gap: 12, marginTop: 6 }}>
        {item.parts!.map((p, i) => (
          <div key={i} className="field">
            <span>{p.label}</span>
            {p.kind === "choice" ? (
              <div className="seg" role="group">
                {(p.choices ?? []).map((c) => (
                  <button key={c} type="button" aria-pressed={values[i] === c} onClick={() => setV(i, c)}>
                    {c}
                  </button>
                ))}
              </div>
            ) : (
              <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                {p.unit === "R" && <span className="unit">R</span>}
                <input
                  className="input"
                  style={{ maxWidth: 260 }}
                  value={values[i] ?? ""}
                  onChange={(e) => {
                    typing.check(e.nativeEvent, values[i] ?? "", e.target.value);
                    setV(i, e.target.value);
                  }}
                  {...typing.handlers}
                  {...NO_HELPERS}
                  aria-label={p.label}
                />
                {p.unit && p.unit !== "R" && <span className="unit">{p.unit}</span>}
                <CalcResult raw={values[i] ?? ""} />
              </div>
            )}
          </div>
        ))}
        <div className="dim">Type the answer, or the sum (e.g. 12*3) and it is worked out. Round to 2 decimal places where needed.</div>
      </div>
    );
  }
  if (item.type === "formula") {
    return <FormulaInput item={item} value={value} onChange={onChange} typing={typing} />;
  }
  if (item.type === "rank") {
    return <RankInput key={item.idx} label={`Question ${item.idx + 1} order`} options={item.options ?? []} value={value && "order" in value ? value.order : null} onChange={(order) => onChange({ order })} />;
  }
  const text = value && "text" in value ? value.text : "";
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return (
    <div style={{ marginTop: 8 }}>
      <textarea
        className="textarea answer-text"
        rows={item.type === "long" ? 12 : 6}
        value={text}
        onChange={(e) => {
          typing.check(e.nativeEvent, text, e.target.value);
          onChange({ text: e.target.value });
        }}
        {...typing.handlers}
        {...NO_HELPERS}
        placeholder={item.type === "long" ? "Write your answer here. Be specific: what you would do, in what order, who does what, and what you would record." : "Write your answer here."}
      />
      <div className="row-between dim" style={{ marginTop: 6 }}>
        <span>{item.type === "long" ? "Aim for about 120–250 words. Bullet points are fine." : "Two to four sentences."}</span>
        <span className="tabular">{words} words</span>
      </div>
    </div>
  );
}

/** A sum typed in a number box works like a spreadsheet cell: its result shows beside it, and that is the answer. */
function CalcResult({ raw }: { raw: string }) {
  const { value, working } = readAnswer(raw);
  if (!working || !raw.trim()) return null;
  return (
    <span className={`calc-result${value === null ? " bad" : ""}`} aria-live="polite">
      {value === null ? "?" : `= ${value.toLocaleString("en-US", { maximumFractionDigits: 4 })}`}
    </span>
  );
}

function FormulaInput({ item, value, onChange, typing }: { item: Item; value: Resp; onChange: (r: Resp) => void; typing: Typing }) {
  const values = value && "values" in value ? value.values : [];
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const setV = (i: number, v: string) => {
    const n = item.parts!.map((_, k) => values[k] ?? "");
    n[i] = v;
    onChange({ values: n });
  };
  const insert = (ref: string) => {
    const el = refs.current[active];
    const cur = values[active] ?? "";
    const start = el?.selectionStart ?? cur.length;
    const end = el?.selectionEnd ?? cur.length;
    const base = cur || "=";
    const pos = cur ? start : 1;
    const next = base.slice(0, pos) + ref + base.slice(cur ? end : 1);
    setV(active, next);
    requestAnimationFrame(() => {
      el?.focus();
      const p = pos + ref.length;
      el?.setSelectionRange(p, p);
    });
  };
  const previews = useMemo(() => item.parts!.map((_, i) => livePreview(values[i] ?? "", item.sheet!)), [values, item]);
  return (
    <div className="stack" style={{ gap: 14, marginTop: 8 }}>
      <Sheet data={item.sheet!} onPick={insert} />
      <div className="dim">Click a column letter or cell to insert it.</div>
      {item.parts!.map((p, i) => (
        <div key={i} className="field">
          <span>{p.label}</span>
          <div className="formula-row">
            <input
              ref={(el) => {
                refs.current[i] = el;
              }}
              className="input answer-cell"
              value={values[i] ?? ""}
              onFocus={() => setActive(i)}
              onChange={(e) => {
                typing.check(e.nativeEvent, values[i] ?? "", e.target.value);
                setV(i, e.target.value);
              }}
              {...typing.handlers}
              {...NO_HELPERS}
              placeholder="=FORMULA(...)"
            />
            <div className="result" style={previews[i].error ? { color: "var(--bad-fg)" } : undefined} aria-label="Result">
              {previews[i].text}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function DeviceBlock({ code, onOverride }: { code: string; onOverride: () => void }) {
  return (
    <div className="test-gate">
      <div className="test-gate-card card stack" style={{ textAlign: "center", alignItems: "center" }}>
        <img src="/brand/full-light.png" alt="Puriflow" style={{ height: 52 }} />
        <Laptop size={42} color="var(--brand)" />
        <h1>Please use a computer</h1>
        <p className="muted">
          Use a laptop or desktop with Chrome, Edge or Firefox. Phones and tablets can't be used.
        </p>
        {code && (
          <div className="gate-code">
            <span className="dim">Your access code</span>
            <b>{code}</b>
            <span className="dim">
              On the computer, open <span className="gate-link">{`${window.location.origin}/test/${code}`}</span> or go to {window.location.host}/test and type the code.
            </span>
          </div>
        )}
        {window.matchMedia?.("(pointer: fine)").matches && (
          <button className="btn btn-ghost btn-sm" onClick={onOverride}>
            My browser window is just small — continue
          </button>
        )}
      </div>
    </div>
  );
}

/** The test moved on: this window had gone quiet and another opened it, or HR let it continue on another device. */
function Elsewhere() {
  return (
    <div className="test-gate">
      <div className="test-gate-card card stack" style={{ textAlign: "center", alignItems: "center" }}>
        <Laptop size={46} color="var(--brand)" />
        <h1>This test continues in another window</h1>
      </div>
    </div>
  );
}

/**
 * A window turned away: the test is open in another window, or locked to the device it was started on. Blank, with no
 * questions. It checks back quietly: once the other window has closed (or HR allows this device), it can continue.
 */
function Blocked({ code, kind, onFree }: { code: string; kind: Block; onFree: (l: Lookup) => void }) {
  const [free, setFree] = useState<Lookup | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  useEffect(() => {
    if (free || closed) return;
    const t = window.setInterval(async () => {
      try {
        const l = await api.post<Lookup>("/api/test/lookup", { code, win: winId(), probe: true });
        if (!l.blocked) setFree(l);
      } catch (e) {
        if ((e as ApiError).status === 410) setClosed((e as ApiError).message);
      }
    }, 10_000);
    return () => window.clearInterval(t);
  }, [code, free, closed]);
  return (
    <div className="test-gate">
      <div className="test-gate-card card stack" style={{ textAlign: "center", alignItems: "center" }}>
        {closed ? (
          <>
            <Info size={42} color="var(--brand)" />
            <h1>This test can't be opened</h1>
            <p className="muted" style={{ margin: 0 }}>{closed}</p>
          </>
        ) : free ? (
          <>
            <CheckCircle2 size={44} color="var(--leaf)" />
            <h1>{free.allowed ? "You can continue on this device" : "Continue your test"}</h1>
            <button className="btn btn-primary btn-lg" onClick={() => onFree(free)}>
              Continue
            </button>
          </>
        ) : kind === "window" ? (
          <>
            <AlertTriangle size={44} color="var(--warn-fg)" />
            <h1>This test is open in another window</h1>
            <p className="muted" style={{ margin: 0 }}>
              Close this one and continue there. Opening the test twice is recorded.
            </p>
          </>
        ) : (
          <>
            <AlertTriangle size={44} color="var(--warn-fg)" />
            <h1>This test is locked to another device</h1>
            <p className="muted" style={{ margin: 0 }}>
              Continue on the device you started on. If it stopped working, contact Puriflow.
            </p>
            <div className="gate-code">
              <span className="dim">Your access code</span>
              <b>{code}</b>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Done({ reason }: { reason: string }) {
  return (
    <div className="test-gate">
      <div className="test-gate-card card stack" style={{ textAlign: "center", alignItems: "center" }}>
        <CheckCircle2 size={48} color="var(--leaf)" />
        <h1>Assessment complete</h1>
        <p className="muted">{reason || "Thank you. Your test has been submitted."}</p>
        <p className="muted">Puriflow will be in touch.</p>
        <img src="/brand/full-light.png" alt="Puriflow — Drink Well, Live Well" style={{ height: 46, marginTop: 10 }} />
      </div>
    </div>
  );
}
