// Signed-out screens: welcome, sign in, sign up with the Academy number, and choosing a new PIN with a reset code.
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, KeyRound, LogIn, Sparkles, UserPlus } from "lucide-react";
import { normaliseAcademyNumber, pinProblem, usernameProblem } from "@shared/academy";
import { api, errorText } from "../api";
import { takeReturnTo, useSession } from "../session";
import { Alert, Field, Mark, PinChecks, PinField } from "../ui";
import { InstallApp } from "../install";

function GateLayout({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <div className="gate">
      <header className="gate-hero">
        <Mark size={56} light />
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </header>
      <div className="gate-body fade-in">{children}</div>
    </div>
  );
}

/** Why the app signed out (if it did), and the rule, so nobody is surprised by it. */
function SignedOutNote() {
  const { notice } = useSession();
  return notice ? <Alert kind="info">{notice}</Alert> : null;
}

const BackHome = () => (
  <Link to="/" className="back-link" style={{ textDecoration: "none" }}>
    <ArrowLeft size={18} /> Back
  </Link>
);

export function Welcome() {
  return (
    <GateLayout title="Puriflow Academy" subtitle="Learn the job. Prove it. Have fun doing it.">
      <div className="gate-card">
        <SignedOutNote />
        <Link to="/sign-in" className="btn block">
          <LogIn size={19} /> Sign in
        </Link>
        <Link to="/sign-up" className="btn ghost block">
          <UserPlus size={19} /> I'm new: sign up
        </Link>
        <p className="small dim" style={{ textAlign: "center" }}>
          New here? You need your assigned Academy number.
        </p>
      </div>
      <p className="small" style={{ textAlign: "center", marginTop: 14 }}>
        <Link to="/forgot">Forgot your PIN?</Link>
      </p>
      <div style={{ marginTop: 14 }}>
        <InstallApp />
      </div>
    </GateLayout>
  );
}

export function SignIn() {
  const { refresh } = useSession();
  const nav = useNavigate();
  const [username, setUsername] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api.post("/api/auth/login", { username, pin });
      await refresh();
      nav(takeReturnTo() ?? "/", { replace: true });
    } catch (err) {
      setError(errorText(err));
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <GateLayout title="Welcome back">
      <form className="gate-card" onSubmit={submit} noValidate>
        <BackHome />
        <SignedOutNote />
        <Field label="Username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={24} autoFocus />
        <PinField label="PIN" value={pin} onChange={setPin} />
        {error && <Alert>{error}</Alert>}
        <button className="btn block" disabled={busy || !username.trim() || !pin}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <p className="small" style={{ textAlign: "center" }}>
          <Link to="/forgot">Forgot your PIN?</Link>
        </p>
      </form>
    </GateLayout>
  );
}

/** Three short steps: the Academy number (we greet them by name), a username, a PIN. */
export function SignUp() {
  const { refresh } = useSession();
  const nav = useNavigate();
  const [step, setStep] = useState(1);
  const [raw, setRaw] = useState("");
  const [found, setFound] = useState<{ academyNumber: string; firstName: string; track: string } | null>(null);
  const [username, setUsername] = useState("");
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function checkNumber(e: FormEvent) {
    e.preventDefault();
    setError("");
    const n = normaliseAcademyNumber(raw);
    if (!n) return setError("An Academy number looks like PA-7K3M9QX2: PA and 8 letters or numbers.");
    setBusy(true);
    try {
      setFound(await api.post("/api/auth/check-number", { academyNumber: n }));
      setStep(2);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function chooseUsername(e: FormEvent) {
    e.preventDefault();
    const p = usernameProblem(username);
    if (p) return setError(p);
    setError("");
    setStep(3);
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    const p = pinProblem(pin, username);
    if (p) return setError(p);
    if (pin !== confirm) return setError("The two PINs don't match.");
    setError("");
    setBusy(true);
    try {
      await api.post("/api/auth/signup", { academyNumber: found!.academyNumber, username: username.trim(), pin });
      await refresh();
      nav("/", { replace: true });
    } catch (err) {
      const msg = errorText(err);
      setError(msg);
      if (/username/i.test(msg)) setStep(2);
    } finally {
      setBusy(false);
    }
  }

  const back = () => {
    setError("");
    setStep((s) => Math.max(1, s - 1));
  };

  return (
    <GateLayout title="Join the Academy" subtitle={`Step ${step} of 3`}>
      <div className="gate-card">
        {step === 1 ? <BackHome /> : (
          <button type="button" className="back-link" onClick={back}>
            <ArrowLeft size={18} /> Back
          </button>
        )}
        <div className="steps" aria-hidden="true">
          {[1, 2, 3].map((s) => (
            <span key={s} className={s <= step ? "on" : ""} />
          ))}
        </div>

        {step === 1 && (
          <form className="stack" onSubmit={checkNumber} noValidate>
            <h2>Your Academy number</h2>
            <Field label="Academy number" className="code" placeholder="PA-XXXXXXXX" value={raw} onChange={(e) => setRaw(e.target.value.toUpperCase())} autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={14} autoFocus inputMode="text" />
            {error && <Alert>{error}</Alert>}
            <button className="btn block" disabled={busy || raw.replace(/[^A-Za-z0-9]/g, "").length < 8}>
              {busy ? "Checking…" : "Continue"}
            </button>
          </form>
        )}

        {step === 2 && found && (
          <form className="stack" onSubmit={chooseUsername} noValidate>
            <div className="hello">
              <Sparkles size={22} color="var(--leaf)" />
              <div>
                <b>Hi {found.firstName}!</b>
                <div className="small mid">You're on the {found.track} track.</div>
              </div>
            </div>
            <h2>Choose a username</h2>
            <Field label="Username" hint="Letters, numbers, dots or dashes." value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={24} autoFocus />
            {error && <Alert>{error}</Alert>}
            <button className="btn block" disabled={!username.trim()}>
              Continue
            </button>
          </form>
        )}

        {step === 3 && (
          <form className="stack" onSubmit={create} noValidate>
            <h2>Choose your PIN</h2>
            <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
            <PinField label="PIN" value={pin} onChange={setPin} autoComplete="new-password" autoFocus />
            <PinField label="Type it again" value={confirm} onChange={setConfirm} autoComplete="new-password" />
            <PinChecks pin={pin} confirm={confirm} username={username} />
            {error && <Alert>{error}</Alert>}
            <button className="btn block" disabled={busy || !pin || pin !== confirm || !!pinProblem(pin, username)}>
              {busy ? "Creating your account…" : "Create my account"}
            </button>
          </form>
        )}
      </div>
    </GateLayout>
  );
}

export function ForgotPin() {
  const { refresh } = useSession();
  const nav = useNavigate();
  const [username, setUsername] = useState("");
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const p = pinProblem(pin, username);
    if (p) return setError(p);
    if (pin !== confirm) return setError("The two PINs don't match.");
    setError("");
    setBusy(true);
    try {
      await api.post("/api/auth/reset", { username, code, pin });
      await refresh();
      nav(takeReturnTo() ?? "/", { replace: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <GateLayout title="Forgot your PIN?">
      <form className="gate-card" onSubmit={submit} noValidate>
        <BackHome />
        <Alert kind="info">
          Ask your manager for a <b>reset code</b>. They make one in Puriflow HR. It works once, for 24 hours.
        </Alert>
        <Field label="Username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={24} />
        <Field label="Reset code" className="code" placeholder="XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={9} />
        <PinField label="New PIN" value={pin} onChange={setPin} autoComplete="new-password" />
        <PinField label="Type it again" value={confirm} onChange={setConfirm} autoComplete="new-password" />
        <PinChecks pin={pin} confirm={confirm} username={username} />
        {error && <Alert>{error}</Alert>}
        <button className="btn block" disabled={busy || !username.trim() || code.replace(/[^A-Z0-9]/g, "").length < 8 || !pin || pin !== confirm}>
          <KeyRound size={18} /> {busy ? "Saving…" : "Save my new PIN"}
        </button>
      </form>
    </GateLayout>
  );
}
