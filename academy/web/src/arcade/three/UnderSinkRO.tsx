// A 5-stage under-sink RO system, drawn from simple shapes in centimetres, laid out like Puriflow's S.M.A.R.T unit
// (owner's photographs): three 10" housings under a bracket (PP on the right, then GAC, then CTO, as the labels number them), the membrane housing
// across the bracket and the GAC-T33 post-carbon above it; the tank beside them; the faucet on the counter; the feed
// adapter and shut-off valve on the cold-water pipe; the drain saddle on the drain pipe.
// The water follows FND 103·1 and TEC 201·3: feed → PP → GAC → CTO → membrane; product water → check valve → tee → tank,
// and tank → tee → post-carbon → faucet; reject water → flow restrictor → drain saddle.
// The layout is a teaching model, to be checked by a technician and Inesu against a real installation.
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import type { InspectScene } from "@shared/ro-models";

type V = [number, number, number];

export const RO_COLOURS = {
  housing: "#f2f5f7",
  bracket: "#e6ecf0",
  tube: "#e9eff3",
  pipe: "#9aa7b1",
  valve: "#1f9e9a",
  chrome: "#c9d2d9",
  dirty: "#a07a4f",
  feedWater: "#6f8697",
  product: "#5cb4e6",
  reject: "#b07800",
  pick: "#1d6fa5",
  right: "#3d8a3a",
} as const;

// where the water runs, for the tubes and for "follow the water"
const PATHS: Record<string, { pts: V[]; water: keyof typeof RO_COLOURS }> = {
  feed: { pts: [[30, 58, -15], [29, 50, -7], [25, 40, 0], [22.7, 35, 0]], water: "feedWater" },
  ppGac: { pts: [[9.3, 35, 0], [8, 35, 3], [6.7, 35, 0]], water: "feedWater" },
  gacCto: { pts: [[-6.7, 35, 0], [-8, 35, 3], [-9.3, 35, 0]], water: "feedWater" },
  ctoMem: { pts: [[-22.7, 35, 0], [-24.5, 39, 2], [-22, 43.5, 1], [-19.5, 43.5, 0]], water: "feedWater" },
  reject: { pts: [[-19.5, 45.5, 1.8], [-23, 47, -2], [-25, 49, -5]], water: "reject" },
  rejectOut: { pts: [[-28.5, 53, -11], [-30, 55, -14], [-32, 56, -17.2]], water: "reject" },
  product: { pts: [[16.2, 43.5, 0], [18.5, 43.5, 0]], water: "product" },
  toTee: { pts: [[23.5, 43.5, 0], [27, 44.5, 0], [30, 47, -1]], water: "product" },
  teeTank: { pts: [[30, 47, -1], [36, 46, -2], [40, 42.5, -2], [42, 40.5, -2]], water: "product" },
  teeT33: { pts: [[30, 47, -1], [28, 50, -0.5], [20, 51, 0], [13.5, 51, 0]], water: "product" },
  t33Faucet: { pts: [[-13.5, 51, 0], [-16, 55, -3], [-11, 61, -11], [-8, 64, -14]], water: "product" },
};
// the order the water flows in, for the moving drops
const FLOW = ["feed", "ppGac", "gacCto", "ctoMem", "reject", "rejectOut", "product", "toTee", "teeTank", "teeT33", "t33Faucet"];

const curveOf = (pts: V[]) => new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));

function Tube({ pts, colour }: { pts: V[]; colour: string }) {
  const geo = useMemo(() => new THREE.TubeGeometry(curveOf(pts), 32, 0.34, 8, false), [pts]);
  return (
    <mesh geometry={geo}>
      <meshStandardMaterial color={colour} roughness={0.55} />
    </mesh>
  );
}

/** A straight cylinder from a to b (fittings that sit in a line). */
function Segment({ a, b, r, colour }: { a: V; b: V; r: number; colour: string }) {
  const { pos, quat, len } = useMemo(() => {
    const va = new THREE.Vector3(...a);
    const vb = new THREE.Vector3(...b);
    const dir = vb.clone().sub(va);
    return {
      pos: va.clone().add(vb).multiplyScalar(0.5),
      quat: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize()),
      len: dir.length(),
    };
  }, [a, b]);
  return (
    <mesh position={pos} quaternion={quat}>
      <cylinderGeometry args={[r, r, len, 20]} />
      <meshStandardMaterial color={colour} roughness={0.45} />
    </mesh>
  );
}

type PartProps = { id: string; selected: string | null; right: string | null; onPart: (id: string) => void; children: ReactNode };

/** A tappable part: its meshes take the highlight when it's picked (blue) or shown as the answer (green). */
function Part({ id, selected, right, onPart, children }: PartProps) {
  const ref = useRef<THREE.Group>(null);
  const tint = right === id ? RO_COLOURS.right : selected === id ? RO_COLOURS.pick : null;
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    ref.current?.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!m || !("emissive" in m)) return;
      m.emissive.set(tint ?? "#000000");
      m.emissiveIntensity = tint ? 0.55 : 0;
    });
    invalidate();
  }, [tint, invalidate]);
  return (
    <group
      ref={ref}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation();
        onPart(id);
      }}
    >
      {children}
    </group>
  );
}

function Housing({ x, dirty }: { x: number; dirty: boolean }) {
  return (
    <group position={[x, 0, 0]}>
      <mesh position={[0, 17, 0]}>
        <cylinderGeometry args={[5.5, 5.3, 30, 28]} />
        <meshStandardMaterial color={dirty ? RO_COLOURS.dirty : RO_COLOURS.housing} roughness={0.35} />
      </mesh>
      <mesh position={[0, 34.5, 0]}>
        <cylinderGeometry args={[6.2, 6.2, 5, 28]} />
        <meshStandardMaterial color={RO_COLOURS.housing} roughness={0.3} />
      </mesh>
      <Segment a={[-6.2, 35, 0]} b={[-6.9, 35, 0]} r={0.8} colour={RO_COLOURS.housing} />
      <Segment a={[6.2, 35, 0]} b={[6.9, 35, 0]} r={0.8} colour={RO_COLOURS.housing} />
    </group>
  );
}

function Drip({ at, animate }: { at: V; animate: boolean }) {
  const drop = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (!drop.current || !animate) return;
    const t = (clock.getElapsedTime() % 1.4) / 1.4;
    drop.current.position.y = at[1] - t * at[1];
    drop.current.scale.setScalar(t < 0.9 ? 1 : 1 - (t - 0.9) * 10);
  });
  return (
    <group>
      <mesh ref={drop} position={[at[0], at[1] * 0.5, at[2]]}>
        <sphereGeometry args={[0.9, 12, 12]} />
        <meshStandardMaterial color={RO_COLOURS.product} transparent opacity={0.85} roughness={0.1} />
      </mesh>
      <mesh position={[at[0], 0.15, at[2] + 3]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[7, 28]} />
        <meshStandardMaterial color={RO_COLOURS.product} transparent opacity={0.45} roughness={0.05} />
      </mesh>
    </group>
  );
}

/** Drops of water moving along every line, coloured by what they carry. */
function Flow() {
  const curves = useMemo(() => FLOW.map((k) => ({ c: curveOf(PATHS[k]!.pts), colour: RO_COLOURS[PATHS[k]!.water] })), []);
  const refs = useRef<(THREE.Mesh | null)[]>([]);
  const PER = 3;
  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    curves.forEach(({ c }, i) => {
      for (let k = 0; k < PER; k++) {
        const m = refs.current[i * PER + k];
        if (m) m.position.copy(c.getPointAt((t * 0.45 + k / PER + i * 0.13) % 1));
      }
    });
  });
  return (
    <group>
      {curves.flatMap(({ colour }, i) =>
        Array.from({ length: PER }, (_, k) => (
          <mesh key={`${i}-${k}`} ref={(m) => void (refs.current[i * PER + k] = m)}>
            <sphereGeometry args={[0.55, 10, 10]} />
            <meshStandardMaterial color={colour} emissive={colour} emissiveIntensity={0.35} />
          </mesh>
        )),
      )}
    </group>
  );
}

const LEAK_AT: Record<string, V> = {
  pp: [16, 2, 5.4], gac: [0, 2, 5.4], cto: [-16, 2, 5.4], tank: [42, 2, 9], membrane: [-17, 40, 3],
  "check-valve": [21, 42, 1], "tank-valve": [42, 38, 0], t33: [-12, 48.5, 2], "feed-adapter": [30, 56, -17],
  "feed-valve": [30, 56, -14], "drain-saddle": [-32, 54, -16], "flow-restrictor": [-26, 49, -7], faucet: [-8, 62, -14],
};

export function UnderSinkRO({ scene, flowing, motion, selected, right, onPart }: { scene: InspectScene | null; flowing: boolean; motion: boolean; selected: string | null; right: string | null; onPart: (id: string) => void }) {
  const p = (id: string, children: ReactNode) => (
    <Part key={id} id={id} selected={selected} right={right} onPart={onPart}>
      {children}
    </Part>
  );
  const tubeColour = (k: string) => (flowing ? RO_COLOURS[PATHS[k]!.water] : RO_COLOURS.tube);
  return (
    <group position={[-4, 0, 0]}>
      {/* the cabinet: floor, back wall, and the counter's back edge */}
      <mesh position={[4, -0.5, -4]}>
        <boxGeometry args={[112, 1, 46]} />
        <meshStandardMaterial color="#dfe7ec" roughness={0.9} />
      </mesh>
      <mesh position={[4, 37, -27]}>
        <boxGeometry args={[112, 75, 1]} />
        <meshStandardMaterial color="#f7fafc" roughness={0.95} />
      </mesh>
      <mesh position={[4, 73, -20]}>
        <boxGeometry args={[112, 2, 14]} />
        <meshStandardMaterial color="#cfd9e0" roughness={0.6} />
      </mesh>

      {/* the house's pipes */}
      <Segment a={[30, 0, -20]} b={[30, 72, -20]} r={1.1} colour={RO_COLOURS.pipe} />
      <Segment a={[-32, 8, -20]} b={[-32, 72, -20]} r={2.2} colour={RO_COLOURS.pipe} />

      {/* the bracket */}
      <mesh position={[0, 38.2, -1]}>
        <boxGeometry args={[48, 1.2, 9]} />
        <meshStandardMaterial color={RO_COLOURS.bracket} roughness={0.5} />
      </mesh>

      {p("pp", <Housing x={16} dirty={scene?.dirty === "pp"} />)}
      {p("gac", <Housing x={0} dirty={scene?.dirty === "gac"} />)}
      {p("cto", <Housing x={-16} dirty={scene?.dirty === "cto"} />)}

      {p(
        "membrane",
        <group>
          <Segment a={[-16, 43.5, 0]} b={[16.2, 43.5, 0]} r={3.3} colour={RO_COLOURS.housing} />
          <Segment a={[-19.5, 43.5, 0]} b={[-16, 43.5, 0]} r={3.9} colour={RO_COLOURS.housing} />
        </group>,
      )}
      {p(
        "t33",
        <group>
          <Segment a={[-13.5, 51, 0]} b={[13.5, 51, 0]} r={2.6} colour={RO_COLOURS.housing} />
        </group>,
      )}
      {p("check-valve", <Segment a={[18.5, 43.5, 0]} b={[23.5, 43.5, 0]} r={0.9} colour="#d8e1e7" />)}
      <mesh position={[30, 47, -1]}>
        <sphereGeometry args={[1, 12, 12]} />
        <meshStandardMaterial color="#d8e1e7" />
      </mesh>
      {p("flow-restrictor", <Segment a={[-25, 49, -5]} b={[-28.5, 53, -11]} r={0.85} colour="#d8e1e7" />)}

      {p(
        "tank",
        <mesh position={[42, 19.5, -2]}>
          <capsuleGeometry args={[11, 15, 8, 28]} />
          <meshStandardMaterial color={RO_COLOURS.housing} roughness={0.3} metalness={0.1} />
        </mesh>,
      )}
      {p(
        "tank-valve",
        <group>
          <Segment a={[42, 37.5, -2]} b={[42, 40.5, -2]} r={1} colour="#d8e1e7" />
          <mesh position={[42, 40, 0]}>
            <boxGeometry args={[1.2, 1.2, 4]} />
            <meshStandardMaterial color={RO_COLOURS.valve} />
          </mesh>
        </group>,
      )}

      {p(
        "feed-adapter",
        <group>
          <Segment a={[30, 55.5, -20]} b={[30, 60.5, -20]} r={1.7} colour={RO_COLOURS.chrome} />
          <Segment a={[30, 58, -20]} b={[30, 58, -17]} r={0.9} colour={RO_COLOURS.chrome} />
        </group>,
      )}
      {p(
        "feed-valve",
        <group>
          <Segment a={[30, 58, -17]} b={[30, 58, -15]} r={1.1} colour={RO_COLOURS.chrome} />
          <mesh position={[30, 59.8, -16]}>
            <boxGeometry args={[4, 1, 1.2]} />
            <meshStandardMaterial color={RO_COLOURS.valve} />
          </mesh>
        </group>,
      )}
      {p(
        "drain-saddle",
        <group>
          <Segment a={[-32, 54.5, -20]} b={[-32, 57.5, -20]} r={2.9} colour="#2b333a" />
          <Segment a={[-32, 56, -17.6]} b={[-32, 56, -16.6]} r={0.8} colour="#2b333a" />
        </group>,
      )}
      {p(
        "faucet",
        <group>
          <Segment a={[-8, 64, -14]} b={[-8, 74, -14]} r={0.7} colour={RO_COLOURS.chrome} />
          <Segment a={[-8, 74, -14]} b={[-8, 90, -14]} r={1.2} colour={RO_COLOURS.chrome} />
          <mesh position={[-8, 90, -10]} rotation={[0, Math.PI / 2, 0]}>
            <torusGeometry args={[4, 0.7, 10, 24, Math.PI]} />
            <meshStandardMaterial color={RO_COLOURS.chrome} metalness={0.6} roughness={0.25} />
          </mesh>
          <mesh position={[-6, 88, -14]}>
            <boxGeometry args={[3.5, 0.8, 1]} />
            <meshStandardMaterial color={RO_COLOURS.chrome} metalness={0.6} roughness={0.25} />
          </mesh>
        </group>,
      )}

      {Object.keys(PATHS).map((k) => (
        <Tube key={k} pts={PATHS[k]!.pts} colour={tubeColour(k)} />
      ))}
      {flowing && motion && <Flow />}
      {scene?.leak && LEAK_AT[scene.leak] && <Drip at={LEAK_AT[scene.leak]!} animate={motion} />}
    </group>
  );
}
