// A signature drawn on screen (finger, pen or mouse) or typed in a cursive style (the owner, 22 Nov 2026: "why can't I
// add or type a signature in cursive"), for a box HR fills in before sending, or the signed-in person's own saved
// signature. Nobody else's saved signature is offered: a signatory signs from their own login (docs/SignatoryPicker).
import { useEffect, useRef, useState } from "react";
import { SIGNATURE_STYLES, DEFAULT_SIGNATURE_STYLE, type SignatureStyleKey } from "@shared/docmodel";
import { Modal } from "../ui";
import { useSignatories } from "../docs/hooks";

/** The typed name in a style, as the server draws it into documents (docs/signatures.ts). */
const previewUrl = (name: string, style: SignatureStyleKey) => `/api/docs/signature-preview?style=${style}&name=${encodeURIComponent(name)}`;

async function asDataUrl(url: string) {
  const r = await fetch(url, { credentials: "same-origin" });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? "Couldn't make the signature");
  const blob = await r.blob();
  return new Promise<string>((ok) => {
    const fr = new FileReader();
    fr.onload = () => ok(String(fr.result));
    fr.readAsDataURL(blob);
  });
}

/** A PNG data URL cropped to the ink, or null when nothing was drawn. */
function inked(canvas: HTMLCanvasElement): string | null {
  const ctx = canvas.getContext("2d")!;
  const { width: w, height: h } = canvas;
  const px = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (px[(y * w + x) * 4 + 3] > 20) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  const pad = 6;
  const out = document.createElement("canvas");
  out.width = x1 - x0 + pad * 2;
  out.height = y1 - y0 + pad * 2;
  out.getContext("2d")!.drawImage(canvas, x0 - pad, y0 - pad, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

export function SignaturePad({
  title,
  onDone,
  onClose,
  name: startName = "",
  own = true,
}: {
  title: string;
  onDone: (png: string) => void;
  onClose: () => void;
  name?: string;
  /** signing as yourself: your saved signature is offered (never for an employee or a witness signing here) */
  own?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [empty, setEmpty] = useState(true);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"draw" | "type">("draw");
  const [name, setName] = useState(startName);
  // the previews follow the name once typing pauses
  const [shown, setShown] = useState(startName.trim());
  useEffect(() => {
    const t = window.setTimeout(() => setShown(name.trim()), 350);
    return () => window.clearTimeout(t);
  }, [name]);
  const [style, setStyle] = useState<SignatureStyleKey>(DEFAULT_SIGNATURE_STYLE);
  const [error, setError] = useState<string | null>(null);
  const { data } = useSignatories();
  const mine = data?.me ? data.signatories.find((s) => s.id === data.me) : null;

  useEffect(() => {
    const c = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = c.clientWidth * dpr;
    c.height = c.clientHeight * dpr;
    const ctx = c.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#0f1f3d";
    let drawing = false;
    const at = (e: PointerEvent) => {
      const r = c.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top] as const;
    };
    const down = (e: PointerEvent) => {
      drawing = true;
      c.setPointerCapture(e.pointerId);
      const [x, y] = at(e);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 0.1, y + 0.1);
      ctx.stroke();
      setEmpty(false);
    };
    const move = (e: PointerEvent) => {
      if (!drawing) return;
      const [x, y] = at(e);
      ctx.lineTo(x, y);
      ctx.stroke();
    };
    const up = () => (drawing = false);
    c.addEventListener("pointerdown", down);
    c.addEventListener("pointermove", move);
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    return () => {
      c.removeEventListener("pointerdown", down);
      c.removeEventListener("pointermove", move);
      c.removeEventListener("pointerup", up);
      c.removeEventListener("pointercancel", up);
    };
  }, []);

  const useTyped = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await asDataUrl(previewUrl(name.trim(), style)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const clear = () => {
    const c = ref.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    setEmpty(true);
  };
  const useMine = async () => {
    if (!mine) return;
    setBusy(true);
    try {
      const blob = await (await fetch(`/api/docs/signatories/${mine.id}/signature.png`, { credentials: "same-origin" })).blob();
      const url = await new Promise<string>((ok) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result));
        r.readAsDataURL(blob);
      });
      onDone(url);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          {mine && own && (
            <button className="btn" onClick={() => void useMine()} disabled={busy} data-testid="sig-mine">
              Use my saved signature
            </button>
          )}
          <span className="spacer" />
          {mode === "draw" && (
            <button className="btn btn-ghost" onClick={clear} disabled={empty}>
              Clear
            </button>
          )}
          <button
            className="btn btn-primary"
            disabled={busy || (mode === "draw" ? empty : !name.trim())}
            onClick={() => {
              if (mode === "type") return void useTyped();
              const png = inked(ref.current!);
              if (png) onDone(png);
            }}
            data-testid="sig-use"
          >
            Use this signature
          </button>
        </>
      }
    >
      <div className="seg sig-mode" role="group" aria-label="How to sign">
        <button type="button" aria-pressed={mode === "draw"} onClick={() => setMode("draw")} data-testid="sig-draw">
          Draw
        </button>
        <button type="button" aria-pressed={mode === "type"} onClick={() => setMode("type")} data-testid="sig-type">
          Type
        </button>
      </div>
      {/* the canvas stays mounted (its drawing is kept when switching back) */}
      <canvas ref={ref} className="sig-pad" aria-label="Sign here" data-testid="sig-pad" hidden={mode !== "draw"} />
      {mode === "type" && (
        <div className="sig-typed">
          <input className="input" value={name} maxLength={80} placeholder="Full name" aria-label="Name to sign" onChange={(e) => setName(e.target.value)} autoFocus data-testid="sig-name" />
          {shown && (
            <div className="sig-styles" role="radiogroup" aria-label="Signature style">
              {SIGNATURE_STYLES.map((s) => (
                <button key={s.key} type="button" role="radio" aria-checked={style === s.key} className={`sig-style${style === s.key ? " on" : ""}`} onClick={() => setStyle(s.key)} title={s.label} data-testid={`sig-style-${s.key}`}>
                  <img src={previewUrl(shown, s.key)} alt={`${shown} in ${s.label}`} />
                </button>
              ))}
            </div>
          )}
          {error && <div className="callout t-bad">{error}</div>}
        </div>
      )}
    </Modal>
  );
}
