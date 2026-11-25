// The confidentiality undertaking, signed before the first lesson: read it, confirm, type your name, sign with a
// finger (or mouse). Nothing else in the Academy opens until it is signed.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Eraser, LogOut, ShieldCheck } from "lucide-react";
import { CONFIDENTIALITY, signerNameProblem } from "@shared/confidentiality";
import { api, errorText } from "../api";
import { useSession } from "../session";
import { Alert, Field } from "../ui";

/** A signature box: smooth strokes, sharp on any screen, exported as a transparent PNG. */
function SignaturePad({ onChange }: { onChange: (png: string | null) => void }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const ink = useRef(0);
  const [empty, setEmpty] = useState(true);

  useEffect(() => {
    const c = canvas.current!;
    const fit = () => {
      const r = c.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      if (c.width === Math.round(r.width * dpr)) return;
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      const g = c.getContext("2d")!;
      g.scale(dpr, dpr);
      g.lineCap = "round";
      g.lineJoin = "round";
      g.strokeStyle = "#0d2137";
      g.lineWidth = 2.4;
      ink.current = 0;
      setEmpty(true);
      onChange(null);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    return () => ro.disconnect();
  }, [onChange]);

  const at = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const down = (e: React.PointerEvent) => {
    canvas.current!.setPointerCapture(e.pointerId);
    drawing.current = true;
    last.current = at(e);
  };
  const move = (e: React.PointerEvent) => {
    if (!drawing.current || !last.current) return;
    const p = at(e);
    const g = canvas.current!.getContext("2d")!;
    const mid = { x: (last.current.x + p.x) / 2, y: (last.current.y + p.y) / 2 };
    g.beginPath();
    g.moveTo(last.current.x, last.current.y);
    g.quadraticCurveTo(last.current.x, last.current.y, mid.x, mid.y);
    g.lineTo(p.x, p.y);
    g.stroke();
    ink.current += Math.hypot(p.x - last.current.x, p.y - last.current.y);
    last.current = p;
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    last.current = null;
    // a real signature, not a tap: at least a short line's worth of ink
    const ok = ink.current > 60;
    setEmpty(!ok);
    onChange(ok ? canvas.current!.toDataURL("image/png") : null);
  };
  const clear = () => {
    const c = canvas.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    ink.current = 0;
    setEmpty(true);
    onChange(null);
  };

  return (
    <div className="sigpad">
      <canvas ref={canvas} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up} aria-label="Signature box: sign with your finger or mouse" role="img" />
      {empty && <span className="sigpad-hint">Sign here</span>}
      <button type="button" className="btn quiet sigpad-clear" onClick={clear}>
        <Eraser size={16} /> Clear
      </button>
    </div>
  );
}

export function Undertaking() {
  const { me, refresh, signOut } = useSession();
  const [agreed, setAgreed] = useState(false);
  const [name, setName] = useState(me?.displayName ?? "");
  const [signature, setSignature] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const p = signerNameProblem(name);
    if (p) return setError(p);
    if (!signature) return setError("Please sign in the box with your finger or mouse.");
    setBusy(true);
    setError("");
    try {
      await api.post("/api/confidentiality", { version: CONFIDENTIALITY.version, fullName: name, signature, agreed: true });
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="undertaking">
      <form className="undertaking-card fade-in" onSubmit={submit} noValidate>
        <div className="row" style={{ gap: 12 }}>
          <span className="undertaking-ic">
            <ShieldCheck size={24} />
          </span>
          <div>
            <h1 style={{ fontSize: 22 }}>{CONFIDENTIALITY.title}</h1>
            <p className="small dim">Puriflow Academy · version {CONFIDENTIALITY.version}</p>
          </div>
        </div>
        <p className="mid">{CONFIDENTIALITY.intro}</p>
        <ol className="undertaking-points">
          {CONFIDENTIALITY.points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ol>
        <label className="undertaking-confirm">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>{CONFIDENTIALITY.confirm}</span>
        </label>
        <Field label="Your full name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={120} />
        <div className="field">
          <label>Your signature</label>
          <SignaturePad onChange={setSignature} />
        </div>
        {error && <Alert>{error}</Alert>}
        <button className="btn block" disabled={busy || !agreed || !signature || !!signerNameProblem(name)}>
          {busy ? "Saving…" : "I confirm: sign and continue"}
        </button>
        <p className="tiny dim" style={{ textAlign: "center" }}>
          A signed copy is filed on your personnel file. Date: {new Date().toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric" })}.
        </p>
        <button type="button" className="btn quiet" onClick={signOut}>
          <LogOut size={16} /> Not now, sign me out
        </button>
      </form>
    </div>
  );
}
