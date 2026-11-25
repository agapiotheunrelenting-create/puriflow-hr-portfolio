import { useEffect, useState, type FormEvent } from "react";
import { InstallApp } from "../components/InstallApp";
import { api } from "../api";
import { useAuth } from "../auth";
import { ShieldCheck, ClipboardCheck, Users } from "lucide-react";
import { Field, PasswordInput, useToast } from "../ui";
import { idleNoticeMinutes, minutesText } from "@shared/web/page-session";
import type { Me } from "../auth";

const SIGN_OUT_CHOICES = [15, 30, 60, 120];

export function Login() {
  const { refresh, notice } = useAuth();
  const toast = useToast();
  // signed out for inactivity: the time can be changed here, and is saved as they sign in (the owner, 25 Oct 2026)
  const idleWas = idleNoticeMinutes(notice);
  const [idleNext, setIdleNext] = useState<number | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false);
  const [setup, setSetup] = useState<{ hasUsers: boolean; adminEmailHint: string | null; adminPasswordSet: boolean } | null>(null);
  useEffect(() => {
    api.get<typeof setup>("/api/auth/setup-status").then(setSetup).catch(() => {});
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post("/api/auth/login", { email, password });
      if (idleNext && idleNext !== idleWas) await keepSignedInFor(idleNext).catch(() => {});
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** The chosen time, or the longest the company allows if that is shorter. */
  const keepSignedInFor = async (want: number) => {
    const r = await api.get<{ user: Me | null }>("/api/auth/me");
    const max = r.user?.signOut?.max ?? want;
    const minutes = Math.max(...SIGN_OUT_CHOICES.filter((m) => m <= Math.min(want, max)));
    if (r.user?.signOut?.mine === minutes) return;
    await api.put("/api/auth/idle", { minutes });
    if (minutes < want) toast(`The longest allowed is ${minutesText(max)}, so you'll be signed out after ${minutesText(minutes)}.`);
  };

  return (
    <div className="auth-page">
      <div className="auth-art">
        <div className="ripple" />
        <div className="auth-lockup">
          <img src="/brand/hr-mark-white.png" alt="" />
          <div>
            <b>Puriflow HR</b>
            <span>People &amp; hiring</span>
          </div>
        </div>
        <div>
          <h2>Recruitment, assessments and people — all in one place.</h2>
          <div className="stack" style={{ marginTop: 18, gap: 12, color: "#cfe0ec" }}>
            <div className="row"><ClipboardCheck size={18} color="#8ccb4f" /> Role-specific, timed assessments</div>
            <div className="row"><Users size={18} color="#8ccb4f" /> Structured interviews with consistent scoring</div>
            <div className="row"><ShieldCheck size={18} color="#8ccb4f" /> Personal information protected in line with POPIA</div>
          </div>
        </div>
        <div style={{ fontSize: 12, color: "#7f99ad" }}>Demo Water Company (Pty) Ltd t/a Puriflow · Internal use only</div>
      </div>
      <div className="auth-form">
        <form className="auth-card stack" onSubmit={submit}>
          <div className="auth-logo">
            <img src="/brand/hr-tile.png" alt="Puriflow HR" />
          </div>
          <div>
            <h1>Sign in</h1>
            <p className="muted" style={{ marginTop: 6 }}>Use the email and password assigned to you.</p>
          </div>
          <Field label="Email">
            <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
          <Field label="Password">
            <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </Field>
          {setup && !setup.hasUsers && (
            <div className="callout t-info">
              <b>First-time setup</b>
              In Render, open <b>puriflow-hr → Environment</b> and add <code>ADMIN_PASSWORD</code> (10+ characters)
              {setup.adminEmailHint ? <> for <b>{setup.adminEmailHint}</b></> : <> and <code>ADMIN_EMAIL</code></>}, deploy, then sign in.
            </div>
          )}
          {notice && !error && (
            <div className="callout t-info" role="status">
              {notice}
              {idleWas && (
                <label className="row" style={{ gap: 8, marginTop: 8, flexWrap: "nowrap" }}>
                  <span>Sign out after</span>
                  <select
                    className="select"
                    style={{ width: "auto" }}
                    value={idleNext ?? idleWas}
                    onChange={(e) => setIdleNext(Number(e.target.value))}
                    data-testid="login-idle"
                  >
                    {[...new Set([...SIGN_OUT_CHOICES, idleWas])].sort((a, b) => a - b).map((m) => (
                      <option key={m} value={m}>
                        {minutesText(m)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
          {error && <div className="callout t-bad">{error}</div>}
          <button className="btn btn-primary btn-lg btn-block" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          {forgot ? (
            <div className="callout t-info" role="status">
              Ask a Senior Manager for a one-time password. Sign in with it, then choose your own.
            </div>
          ) : (
            <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: "center" }} onClick={() => setForgot(true)}>
              Forgot your password?
            </button>
          )}
          <InstallApp center />
          <p className="dim" style={{ textAlign: "center" }}>
            Taking a test? Go to <a href="/test">{location.host}/test</a>
          </p>
        </form>
      </div>
    </div>
  );
}

export function ChangePassword({ forced }: { forced?: boolean }) {
  const { refresh, me, logout } = useAuth();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) return setError("The new passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      await api.post("/api/auth/password", { current, next });
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-form" style={{ minHeight: "100dvh" }}>
      <form className="auth-card card card-pad stack" onSubmit={submit}>
        <div>
          <h1>{forced ? `Welcome, ${me?.name.split(" ")[0]}` : "Change password"}</h1>
          <p className="muted" style={{ marginTop: 6 }}>
            At least 10 characters, with letters and a number.
          </p>
        </div>
        <Field label={forced ? "One-time password" : "Current password"}>
          <PasswordInput autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        </Field>
        <Field label="New password">
          <PasswordInput autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={10} />
        </Field>
        <Field label="Repeat new password">
          <PasswordInput autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
        <button className="btn btn-primary btn-lg" disabled={busy}>
          {busy ? "Saving…" : "Save password"}
        </button>
        {forced && (
          <button type="button" className="btn btn-ghost" onClick={logout}>
            Log out
          </button>
        )}
      </form>
    </div>
  );
}
