// Elara's face everywhere she appears, in Puriflow HR and the Academy (owner, 19 Oct 2026: the crystal, never a
// visualiser): the 3D crystal (Crystal3D), with the owner's approved crystal icon underneath.
// The icon shows at once, and stays when WebGL isn't there or the 3D can't load; the 3D fades in over it once its
// first frame is drawn. Decorative unless given a label: the control or heading beside it names Elara.
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import type { CrystalMode } from "./crystal-motion";

export type { CrystalMode };

const Crystal3D = lazy(() => import("./Crystal3D"));

export const CRYSTAL_STILL = "/brand/elara/crystal-256.webp";
const STILL_SET = "/brand/elara/crystal-128.webp 128w, /brand/elara/crystal-256.webp 256w, /brand/elara/crystal-512.webp 512w";

let webgl: boolean | null = null;
/** Whether this browser can draw WebGL at all (asked once). */
function webglLikely() {
  if (webgl !== null) return webgl;
  try {
    const c = document.createElement("canvas");
    const g = (c.getContext("webgl2") ?? c.getContext("webgl")) as WebGLRenderingContext | null;
    webgl = !!g;
    g?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    webgl = false;
  }
  return webgl;
}

/** The next chunks and the model, fetched while the browser is idle, so her first appearance is already 3D. */
export function warmCrystal() {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (conn?.saveData || !webglLikely()) return;
  const go = () => {
    void import("./Crystal3D").then((m) => fetch(m.MODEL_URL, { credentials: "same-origin" }).catch(() => {}));
  };
  const idle = (window as Window & { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (idle) idle(go, { timeout: 8000 });
  else window.setTimeout(go, 3000);
}

function useReducedMotion() {
  const q = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => typeof matchMedia === "function" && matchMedia(q).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const m = matchMedia(q);
    const on = () => setReduced(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** A chunk that won't load (offline after a release) leaves the icon, not a broken corner. */
class Quiet extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

type Props = {
  mode?: CrystalMode;
  /** The element playing her voice: its loudness moves the crystal while she's speaking. */
  audio?: HTMLMediaElement | null;
  /** Or an analyser her voice already runs through (the Academy's), read while she's speaking. */
  analyser?: { readonly current: AnalyserNode | null } | null;
  size?: number;
  className?: string;
  /** Only where nothing beside it names her. */
  label?: string;
  /** The icon alone (the top bar): no 3D, no movement. */
  still?: boolean;
};

export function ElaraCrystal({ mode = "idle", audio = null, analyser = null, size = 40, className, label, still }: Props) {
  const reduced = useReducedMotion();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const three = !still && !failed && webglLikely();
  return (
    <span
      className={`elara-crystal${ready && three ? " is-3d" : ""}${className ? ` ${className}` : ""}`}
      data-mode={mode}
      style={{ width: size, height: size }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <img className="elara-crystal-still" src={CRYSTAL_STILL} srcSet={STILL_SET} sizes={`${size}px`} alt="" draggable={false} />
      {three && (
        <Quiet onError={() => setFailed(true)}>
          <Suspense fallback={null}>
            <Crystal3D mode={mode} audio={audio} analyser={analyser} size={size} reduced={reduced} onReady={() => setReady(true)} onFail={() => setFailed(true)} />
          </Suspense>
        </Quiet>
      )}
    </span>
  );
}
