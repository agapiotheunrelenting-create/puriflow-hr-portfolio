// The 3D view for a case-game decision that names a model: turn it, pinch to zoom, and tap a part. Tapping a part
// that's one of the answers picks it, exactly like tapping its button below (the buttons stay, so the decision can
// always be answered without 3D). The server judges the answer as it judges any choice. Loaded only when such a
// decision opens, so the rest of the Academy never downloads three.js.
import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RotateCcw, Waves } from "lucide-react";
import { inspectModel, partOption, type InspectScene } from "@shared/ro-models";
import { UnderSinkRO } from "./UnderSinkRO";

const TARGET: [number, number, number] = [3, 45, -6];
const HOME: [number, number, number] = [78, 92, 168];

function Controls({ reset }: { reset: number }) {
  const { camera, gl, invalidate } = useThree();
  const ref = useRef<OrbitControls | null>(null);
  useEffect(() => {
    const c = new OrbitControls(camera, gl.domElement);
    c.target.set(...TARGET);
    c.enableDamping = true;
    c.enablePan = false;
    c.minDistance = 70;
    c.maxDistance = 280;
    c.maxPolarAngle = Math.PI * 0.49;
    const onChange = () => invalidate();
    c.addEventListener("change", onChange);
    c.update();
    ref.current = c;
    let raf = 0;
    // damping needs a few frames after a drag
    const tick = () => {
      if (c.update()) invalidate();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      c.removeEventListener("change", onChange);
      c.dispose();
    };
  }, [camera, gl, invalidate]);
  useEffect(() => {
    if (!reset || !ref.current) return;
    camera.position.set(...HOME);
    ref.current.target.set(...TARGET);
    ref.current.update();
    invalidate();
  }, [reset, camera, invalidate]);
  return null;
}

type Props = {
  model: string;
  scene: InspectScene | null;
  options: string[];
  picked: number[];
  answer: number[] | null;
  disabled: boolean;
  onPick: (index: number) => void;
};

export default function Inspect3D({ model, scene, options, picked, answer, disabled, onPick }: Props) {
  const m = inspectModel(model);
  const [flowing, setFlowing] = useState(false);
  const [reset, setReset] = useState(0);
  const [named, setNamed] = useState<string | null>(null);
  const motion = useMemo(() => !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches, []);
  const parts = options.map((o) => partOption(o).part);
  if (!m) return null;
  const selected = picked.length ? parts[picked[0]!] ?? null : null;
  const right = answer?.length ? parts[answer[0]!] ?? null : null;
  const animating = motion && (flowing || !!scene?.leak);

  const tap = (id: string) => {
    setNamed(id);
    const i = parts.indexOf(id);
    if (i >= 0 && !disabled) onPick(i);
  };
  const label = named ? m.parts.find((p) => p.id === named)?.label : null;

  return (
    <div className="inspect3d">
      <div className="inspect3d-view">
        <div className="inspect3d-canvas" role="img" aria-label={`${m.title}. Turn it and tap a part, or use the answers below.`}>
        <Canvas
          frameloop={animating ? "always" : "demand"}
          dpr={[1, 1.5]}
          camera={{ position: HOME, fov: 34, near: 1, far: 1000 }}
          gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}
        >
          <hemisphereLight args={["#ffffff", "#b8c7d3", 1.1]} />
          <directionalLight position={[-60, 120, 80]} intensity={1.6} />
          <directionalLight position={[80, 40, 40]} intensity={0.5} />
          <Controls reset={reset} />
          <UnderSinkRO scene={scene} flowing={flowing} motion={motion} selected={selected} right={right} onPart={tap} />
        </Canvas>
        </div>
        <div className="inspect3d-tools">
          <button className={`btn quiet sm ${flowing ? "on" : ""}`} aria-pressed={flowing} onClick={() => setFlowing((f) => !f)}>
            <Waves size={16} /> Water
          </button>
          <button className="btn quiet sm" aria-label="Reset the view" onClick={() => setReset((r) => r + 1)}>
            <RotateCcw size={16} />
          </button>
        </div>
      </div>
      <p className="inspect3d-name" aria-live="polite">
        {label ?? " "}
      </p>
      {flowing && (
        <p className="inspect3d-key small">
          <span className="k feed" /> Feed <span className="k product" /> Purified <span className="k reject" /> Reject
        </p>
      )}
    </div>
  );
}
