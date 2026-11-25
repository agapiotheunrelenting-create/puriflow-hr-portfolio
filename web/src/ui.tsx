import { Link } from "react-router-dom";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X, Inbox, Eye, EyeOff, AlertTriangle, Lock, RotateCw } from "lucide-react";
import { ApiError } from "./api";
import { parseAmount } from "@shared/words";

// ---------------------------------------------------------------- theme

export type Theme = "system" | "light" | "dark";
export function applyTheme(t: Theme) {
  const root = document.documentElement;
  if (t === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", t);
  try {
    localStorage.setItem("phr-theme", t);
  } catch {
    /* private mode */
  }
}
export function storedTheme(): Theme {
  try {
    const t = localStorage.getItem("phr-theme");
    if (t === "light" || t === "dark" || t === "system") return t;
  } catch {
    /* ignore */
  }
  return "system";
}

// ---------------------------------------------------------------- toasts

type Toast = { id: number; text: string; err?: boolean };
const ToastCtx = createContext<(text: string, err?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, err = false) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, text, err }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), err ? 6000 : 3200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-wrap" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast${t.err ? " err" : ""}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------------------------------------------------------------- modal

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
  full,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** nearly the whole screen (a document to read); the body scrolls on its own */
  full?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // who opened it, read at the first render (a field with autoFocus takes focus before effects run)
  const opener = useRef<HTMLElement | null>(null);
  if (opener.current === null) opener.current = (document.activeElement as HTMLElement | null) ?? document.body;
  // Focus the first field once on open; a parent re-render with a new onClose must not steal focus back.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const back = opener.current;
    const onTop = () => {
      const open = document.querySelectorAll(".modal");
      return open[open.length - 1] === ref.current;
    };
    const onKey = (e: KeyboardEvent) => {
      // Esc closes only the dialog on top (the password box over a form leaves the form open)
      if (e.key === "Escape" && onTop()) return closeRef.current();
      // Tab stays inside the dialog instead of wandering to the page behind it
      if (e.key !== "Tab" || !onTop() || !ref.current) return;
      const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!items.length) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const inside = ref.current.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    const first = ref.current?.querySelector<HTMLElement>("input, select, textarea, button.btn-primary");
    first?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      // back to the button that opened it, so a keyboard user carries on where they were
      if (back && back !== document.body && document.contains(back) && !ref.current?.contains(back)) back.focus({ preventScroll: true });
    };
  }, []);
  // On the page itself, not inside whatever opened it: a card that clips or stacks its content can't trap the dialog.
  return createPortal(
    // Clicking outside never closes a modal (it would lose what was typed); only X, Cancel, Save or Esc do.
    <div className="modal-shade">
      <div className={`modal${wide ? " wide" : ""}${full ? " full" : ""}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref}>
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- bits

export type Tone = "good" | "warn" | "bad" | "info" | "dim" | "violet";
export const Badge = ({ tone = "dim", children }: { tone?: Tone; children: ReactNode }) => (
  <span className={`badge t-${tone}`}>{children}</span>
);

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>
        {label} {hint && <span className="hint">· {hint}</span>}
      </span>
      {children}
    </label>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon ?? <Inbox size={34} />}
      <h3>{title}</h3>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}

/**
 * What a page shows while its data isn't there: "Loading…", or (once the request has failed) why,
 * with a way to try again. Pass the error from useLoad so a failed request never looks like it's still loading.
 */
// To the dashboard without reloading the page (a reload signs you out, as in Puriflow Ops); the router hears popstate.
function goHome() {
  history.pushState(null, "", "/");
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function Loading({ label = "Loading…", error, status, onRetry }: { label?: string; error?: string | null; status?: number; onRetry?: () => void }) {
  if (status === 403) return <NoAccess />;
  if (error)
    return (
      <div className="empty" role="alert">
        <AlertTriangle size={30} />
        <h3>{status === 404 ? "Not found" : "Couldn't load this"}</h3>
        <div className="muted">{error}</div>
        {onRetry && status !== 404 && (
          <button className="btn btn-sm" style={{ marginTop: 12 }} onClick={onRetry}>
            <RotateCw size={14} /> Try again
          </button>
        )}
        {status === 404 && (
          <button className="btn btn-sm" style={{ marginTop: 12 }} onClick={() => (history.length > 1 ? history.back() : goHome())}>
            Go back
          </button>
        )}
      </div>
    );
  return <div className="empty muted">{label}</div>;
}

/** Shown instead of a page (or a part of one) the person's role can't open. */
export function NoAccess({ what = "this page" }: { what?: string }) {
  return (
    <div className="empty" role="alert">
      <Lock size={30} />
      <h3>You don't have access to {what}</h3>
      <div className="muted">Ask the Senior Manager for access.</div>
    </div>
  );
}

export function PageHead({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

/**
 * Small async-state helper for pages: data, error (with its HTTP status), reload.
 * `pending` is what to show while data is null: "Loading…", or the error with a Try again button,
 * so `if (!data) return pending` never leaves a page stuck on "Loading…" after a failed request.
 */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState(0);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    setStatus(0);
    fn()
      .then((d) => live && setData(d))
      .catch((e) => {
        if (!live) return;
        setError(e?.message ?? String(e));
        setStatus(e instanceof ApiError ? e.status : 0);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  // protected details were unlocked or locked again: fetch again so they show (or are masked)
  useEffect(() => {
    const again = () => setTick((t) => t + 1);
    window.addEventListener("phr:protected", again);
    return () => window.removeEventListener("phr:protected", again);
  }, []);
  const reload = () => setTick((t) => t + 1);
  const pending = <Loading error={error} status={status} onRetry={reload} />;
  return { data, error, errorStatus: status, reload, setData, pending };
}

export const decisionTone = (d?: string | null): Tone =>
  !d
    ? "dim"
    : /Strong|Recommended|Hire/.test(d)
      ? "good"
      : /Consider|Second/.test(d)
        ? "info"
        : /Decline|Not suitable/.test(d)
          ? "bad"
          : "warn";

export const statusTone = (s: string): Tone =>
  ({ issued: "info", in_progress: "violet", submitted: "good", expired: "dim", cancelled: "dim" })[s] as Tone ?? "dim";

export const STATUS_LABEL: Record<string, string> = {
  issued: "Code sent",
  in_progress: "In progress",
  submitted: "Submitted",
  expired: "Expired",
  cancelled: "Cancelled",
};

/** Circular score indicator. */
export function ScoreRing({ value, size = 72, label }: { value: number | null; size?: number; label?: string }) {
  const r = 30;
  const c = 2 * Math.PI * r;
  const v = value == null ? 0 : Math.max(0, Math.min(100, value));
  const colour = value == null ? "var(--line)" : v >= 75 ? "var(--leaf)" : v >= 60 ? "var(--brand)" : "var(--bad-fg)";
  return (
    <svg className="score-ring" width={size} height={size} viewBox="0 0 72 72" role="img" aria-label={label ?? `${value ?? "—"}%`}>
      <circle cx="36" cy="36" r={r} fill="none" stroke="var(--line-soft)" strokeWidth="7" />
      <circle
        cx="36"
        cy="36"
        r={r}
        fill="none"
        stroke={colour}
        strokeWidth="7"
        strokeLinecap="round"
        strokeDasharray={`${(v / 100) * c} ${c}`}
        transform="rotate(-90 36 36)"
      />
      <text x="36" y="40" textAnchor="middle" fontSize="15" fontWeight="700" fill="var(--ink)" fontFamily="Inter, sans-serif">
        {value == null ? "—" : Math.round(v)}
      </text>
    </svg>
  );
}

export function copyText(text: string) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const ta = document.createElement("textarea");
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
  return Promise.resolve();
}

/** Copies text that is still being fetched. Safari only lets a page copy straight from the tap, so the clipboard is
 *  claimed at once and filled when the text arrives. */
export function copyLater(text: Promise<string>) {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write)
    return navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
  return text.then(copyText);
}

// ---------------------------------------------------------------- app config (AI on/off etc.)

export type AppConfig = { aiEnabled: boolean; voiceEnabled: boolean; publicUrl: string; emailEnabled?: boolean };
let configCache: Promise<AppConfig> | null = null;
/** Server config shared by every page; fetched once per page load. */
export function useAppConfig(): AppConfig | null {
  const [c, setC] = useState<AppConfig | null>(null);
  useEffect(() => {
    configCache ??= fetch("/api/config", { credentials: "include" }).then((r) => r.json() as Promise<AppConfig>);
    configCache.then(setC).catch(() => setC({ aiEnabled: false, voiceEnabled: false, publicUrl: "" }));
  }, []);
  return c;
}

/** The standard "AI is off" state: shown wherever an AI action would be, so people know why and where to fix it. */
export function AiOffNotice({ what = "AI suggestions", canOpen = true }: { what?: string; canOpen?: boolean }) {
  return (
    <div className="callout t-info">
      <b>{what} are off.</b> {canOpen && <Link to="/ai">AI features</Link>}
    </div>
  );
}

// ---------------------------------------------------------------- password field with show / hide

/** A password input with an eye button to show what was typed (for checking a long password before submitting). */
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [show, setShow] = useState(false);
  return (
    <div className="pw-wrap">
      <input {...props} type={show ? "text" : "password"} className={`input ${props.className ?? ""}`.trim()} autoCapitalize="none" spellCheck={false} />
      <button
        type="button"
        className="pw-toggle"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? "Hide password" : "Show password"}
        aria-pressed={show}
        title={show ? "Hide password" : "Show password"}
      >
        {show ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </div>
  );
}

/**
 * A typed amount (rands, days, a rate): keeps what is being typed ("1 234," on the way to "1 234,56"), reports the
 * number as it goes, and follows a value set from outside (e.g. "Use the calculated UIF").
 */
export function AmountInput({ value, onValue, ...rest }: { value: number | null | undefined; onValue: (n: number | null) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [text, setText] = useState(value == null ? "" : String(value));
  useEffect(() => {
    if (parseAmount(text) !== (value ?? null)) setText(value == null ? "" : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      className="input"
      inputMode="decimal"
      autoComplete="off"
      {...rest}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onValue(parseAmount(e.target.value));
      }}
    />
  );
}
