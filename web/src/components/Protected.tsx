// Protected details (ID numbers, tax and bank details, addresses, ID and other protected
// documents) need a fresh password check: the person's own password unlocks them on this
// session for a few minutes. The encryption key itself never leaves the server.
//
// - <ProtectedStatus/> sits in the sidebar: the shield, "Unlock" / "Lock now", and the dialog.
// - <UnlockButton/> goes next to a masked value.
// - api.ts asks for the dialog ("phr:unlock") when the server says a request needs unlocking.
// - After unlocking or locking, "phr:protected" makes pages (useLoad) fetch again.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Lock, Shield, ShieldCheck } from "lucide-react";
import { api } from "../api";
import { useAuth } from "../auth";
import { Field, Modal, PasswordInput, useToast } from "../ui";
import "../styles/protected.css";

const UNLOCK_EVENT = "phr:unlock";
const PROTECTED_EVENT = "phr:protected";

/** Open the unlock dialog (from anywhere). */
export const requestUnlock = () => window.dispatchEvent(new Event(UNLOCK_EVENT));
const changed = () => window.dispatchEvent(new Event(PROTECTED_EVENT));

/** Whether this person may unlock protected details, whether they're unlocked now, and for how long. */
export function useProtected() {
  const { me } = useAuth();
  const until = me?.protected?.unlockedUntil ? new Date(me.protected.unlockedUntil).getTime() : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, [until]);
  const unlocked = until > now;
  return {
    mayUnlock: !!me?.protected?.mayUnlock,
    unlocked,
    until,
    minutesLeft: unlocked ? Math.max(1, Math.ceil((until - now) / 60_000)) : 0,
    minutes: me?.protected?.minutes ?? 15,
  };
}

/**
 * A protected field that can't be shown right now: for someone who may unlock, the unlock itself (it said "Only
 * Directors / HR can fill this" to the Senior Manager, who can); for anyone else, who can fill it.
 */
export function LockedField({ filled, kind = "sensitive" }: { filled?: boolean; kind?: "sensitive" | "pay" }) {
  const { mayUnlock } = useProtected();
  if (kind === "sensitive" && mayUnlock)
    return (
      <button type="button" className="input ct-locked-input ct-unlock" onClick={requestUnlock}>
        <Lock size={13} aria-hidden="true" /> {filled ? "Filled in · unlock to see it" : "Unlock to fill this"}
      </button>
    );
  const who = kind === "pay" ? "people who see pay" : "Directors / HR";
  return (
    <div className="input ct-locked-input">
      <Lock size={13} aria-hidden="true" /> {filled ? `Filled in · only ${who} can see it` : `Only ${who} can fill this`}
    </div>
  );
}

/** A small "Show" button beside a masked value, for people who may unlock it. */
export function UnlockButton({ label = "Show" }: { label?: string }) {
  const { mayUnlock, unlocked } = useProtected();
  if (!mayUnlock || unlocked) return null;
  return (
    <button type="button" className="btn btn-sm btn-soft unlock-btn" onClick={requestUnlock} title="Enter your password to show protected details">
      <Lock size={13} aria-hidden="true" /> {label}
    </button>
  );
}

export function UnlockDialog({ onClose }: { onClose: () => void }) {
  const { refresh } = useAuth();
  const { minutes } = useProtected();
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!password) return setError("Enter your password.");
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ minutes: number }>("/api/auth/unlock", { password });
      await refresh();
      changed();
      toast(`Protected details unlocked for ${r.minutes} minutes`);
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setPassword("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Show protected details"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => submit()} disabled={busy}>
            {busy ? "Checking…" : "Unlock"}
          </button>
        </>
      }
    >
      <form className="stack" onSubmit={submit}>
        <p style={{ margin: 0 }}>
          Enter your password to show ID numbers, tax and bank details for {minutes} minutes. Every view is recorded.
        </p>
        <Field label="Your password">
          <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
      </form>
    </Modal>
  );
}

/** The sidebar indicator: locked or unlocked (minutes left), with the action, and the unlock dialog. */
export function ProtectedStatus() {
  const { refresh } = useAuth();
  const toast = useToast();
  const { mayUnlock, unlocked, until, minutesLeft } = useProtected();
  const [open, setOpen] = useState(false);

  // the dialog opens whenever something needs unlocking (a masked value's button, a locked reply);
  // a locked reply also means this screen may still think it's unlocked (e.g. "Lock everyone now")
  useEffect(() => {
    const ask = () => {
      setOpen(true);
      refresh().catch(() => {});
    };
    window.addEventListener(UNLOCK_EVENT, ask);
    return () => window.removeEventListener(UNLOCK_EVENT, ask);
  }, [refresh]);

  // the unlock ran out: hide the details again everywhere
  const expired = useRef(0);
  useEffect(() => {
    if (until && !unlocked && expired.current !== until) {
      expired.current = until;
      refresh().then(changed);
    }
  }, [until, unlocked, refresh]);

  const lockNow = async () => {
    try {
      await api.post("/api/auth/lock");
      await refresh();
      changed();
      toast("Protected details locked");
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  if (!mayUnlock) return null;
  const Icon = unlocked ? ShieldCheck : Shield;
  const text = unlocked ? `Unlocked · ${minutesLeft} min` : "Protected details locked";
  const state = unlocked ? `Unlocked · ${minutesLeft} min` : "Locked";
  return (
    <>
      <div className="side-protect" data-unlocked={unlocked}>
        <button
          type="button"
          className="side-protect-icon"
          onClick={unlocked ? lockNow : requestUnlock}
          title={unlocked ? `${text}. Lock now` : `${text}. Unlock`}
          aria-label={unlocked ? `${text}. Lock now` : `${text}. Unlock`}
        >
          <Icon size={17} aria-hidden="true" />
        </button>
        <span className="side-protect-txt" aria-live="polite">
          <span className="sr-only">{text}</span>
          <span aria-hidden="true">
            <small>Protected details</small>
            {state}
          </span>
        </span>
        <button type="button" className="side-protect-btn" onClick={unlocked ? lockNow : requestUnlock}>
          {unlocked ? "Lock now" : "Unlock"}
        </button>
      </div>
      {/* drawn on the page itself, not inside the menu, so it shows above a form that asked for it */}
      {open && createPortal(<UnlockDialog onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}
