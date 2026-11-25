// Elara's crystal in 3D: the owner's Elara Crystal Intelligence model (Elara_3D_Kit, 17 Oct 2026), drawn with three.js
// and moved by crystal-motion.ts. Loaded only when a crystal is on screen, so the rest of HR never downloads three.js.
//
// One renderer for every crystal on the page (the "stage"): the model, its environment light and its shaders are made
// once, and each crystal draws into its own small canvas from it. Opening and closing Elara is then instant, and a
// page with her in two places holds one WebGL context, not two. The stage is kept for a minute after the last crystal
// goes, then given back. Every crystal shares one animation loop, and stops drawing while it's off screen.
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { blendWeights, follow, frameAt, gainedLevel, newVoiceGain, restWeights, settled, syntheticLevel, type CrystalMode, type Frame } from "./crystal-motion";
import { analyserFor, isSounding, rmsOf } from "./voice-level";

export const MODEL_URL = "/brand/elara/Elara_Crystal_Intelligence.glb";

let modelBytes: Promise<ArrayBuffer> | null = null;
const loadModel = () =>
  (modelBytes ??= fetch(MODEL_URL, { credentials: "same-origin" })
    .then((r) => {
      if (!r.ok) throw new Error(`The crystal model didn't load (${r.status}).`);
      return r.arrayBuffer();
    })
    .catch((e: unknown) => {
      modelBytes = null; // try again next time
      throw e;
    }));

// ------------------------------------------------------------ one loop for every crystal on the page

type Tick = (t: number, dt: number) => void;
const ticks = new Set<Tick>();
let raf = 0;
let last = 0;
function loop(now: number) {
  // a tab coming back from the background shouldn't jump a whole minute ahead
  const dt = Math.min(0.25, Math.max(0, (now - last) / 1000));
  last = now;
  for (const f of ticks) f(now / 1000, dt);
  raf = ticks.size ? requestAnimationFrame(loop) : 0;
}
function addTick(f: Tick) {
  ticks.add(f);
  if (!raf) {
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }
  return () => void ticks.delete(f);
}

// ------------------------------------------------------------ the scene

/** The look, tuned by eye against the approved icon at 32–256 px on light and dark backgrounds. */
const BASE_LOOK = {
  exposure: 0.55,
  ambient: 0.32,
  key: 22,
  fill: 5,
  envMap: 0.55,
  shellTint: 0.62,
  core: 1.6,
  centre: 1.25,
  glow: 0.28,
  glowSize: 1.12,
  rim: 0.7,
  halo: 0.9,
  inner: 0.6,
  facetGlow: 1.25,
  orbit: 7,
  /** "neutral" keeps the sapphire's colour; "aces" greys it. */
  tone: "neutral" as "neutral" | "aces" | "agx",
  /** The luminous core's colour at its edge (white where it faces you), and how quickly it turns. */
  coreEdge: [0.14, 0.34, 1.0] as [number, number, number],
  corePow: 2.4,
  /** How far the shell and facets lean towards royal sapphire, 0…1. */
  sapphire: 0.4,
  rimOpacity: 0.55,
  haloOpacity: 0.4,
};
type Look = typeof BASE_LOOK;
/** With the debug flag on, window.__crystalLook can override any of these while tuning. */
const lookNow = (): Look => (DEBUG ? { ...BASE_LOOK, ...((window as unknown as { __crystalLook?: Partial<Look> }).__crystalLook ?? {}) } : BASE_LOOK);
let LOOK: Look = BASE_LOOK;

const DEBUG = (() => {
  try {
    return localStorage.getItem("elara-crystal-debug") === "1";
  } catch {
    return false;
  }
})();

/** A soft white-blue light around the core, in place of bloom (HR has no post-processing). */
function glowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, "rgba(255,255,255,0.95)");
  r.addColorStop(0.28, "rgba(214,240,255,0.7)");
  r.addColorStop(0.55, "rgba(120,190,255,0.22)");
  r.addColorStop(1, "rgba(40,110,230,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const SAPPHIRE = new THREE.Color(0x1f5fd6);

type Parts = {
  orb: THREE.Group;
  core: THREE.Group;
  coreMats: THREE.MeshStandardMaterial[];
  rim: THREE.MeshStandardMaterial | null;
  halo: THREE.MeshStandardMaterial | null;
  facets: THREE.MeshStandardMaterial[];
  glow: THREE.Sprite;
  /** The core's edge colour, read by its shader: deepened while she listens. */
  edge: THREE.Color;
};

const LISTEN_EDGE = new THREE.Color(0.05, 0.2, 1.0);

/** The model as it comes, with the fixes the kit asks for: crisp facets, glass layers that don't flicker or fight. */
function buildParts(root: THREE.Object3D): Parts {
  const orb = new THREE.Group();
  const core = new THREE.Group();
  const facets: THREE.MeshStandardMaterial[] = [];
  const coreMats: THREE.MeshStandardMaterial[] = [];
  let rim: THREE.MeshStandardMaterial | null = null;
  let halo: THREE.MeshStandardMaterial | null = null;
  const edge = new THREE.Color(...LOOK.coreEdge);
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  for (const mesh of meshes) {
    const mat = mesh.material as THREE.MeshStandardMaterial;
    const name = mesh.name;
    if (name.startsWith("Elara_Luminous_Core") || name.startsWith("Elara_Core_Centre")) {
      // her light, not lit by anything: only its own glow shows, luminous whatever the exposure
      mat.toneMapped = false;
      mat.color.setScalar(0);
      mat.roughness = 1;
      mat.metalness = 0;
      mat.envMapIntensity = 0;
      mat.emissiveIntensity = 1;
      mesh.renderOrder = 0;
      if (name.startsWith("Elara_Luminous_Core")) {
        // white where it faces you, deepening to blue at its edge: the icon's luminous centre, without bloom
        mat.onBeforeCompile = (shader) => {
          shader.uniforms.coreEdge = { value: edge };
          shader.uniforms.corePow = { value: LOOK.corePow };
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nuniform vec3 coreEdge;\nuniform float corePow;")
            .replace(
              "#include <emissivemap_fragment>",
              "#include <emissivemap_fragment>\n{ float facing = clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0); totalEmissiveRadiance *= mix(coreEdge, vec3(1.0), pow(facing, corePow)); }",
            );
        };
        mat.customProgramCacheKey = () => "elara-core";
      }
      coreMats.push(mat);
      core.add(mesh);
      continue;
    }
    // the model has no normals: flat shading works them out per facet, which is exactly the cut-crystal look
    mat.flatShading = true;
    // a touch towards the icon's royal sapphire (the file's panels lean cyan)
    mat.color.lerp(SAPPHIRE, LOOK.sapphire);
    mat.envMapIntensity = LOOK.envMap;
    if (mat.transparent) mat.depthWrite = false;
    if (name.startsWith("Elara_Facets_")) {
      // the panels lie on the shell itself: pull them forward so they don't flicker against it
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = -1;
      mat.polygonOffsetUnits = -2;
      mat.emissive.copy(mat.color).lerp(new THREE.Color(0x9fdcff), 0.55);
      mat.emissiveIntensity = 0;
      mesh.renderOrder = 3 + facets.length;
      facets.push(mat);
    } else if (name.startsWith("Elara_Inner_Crystal_Rim")) {
      mesh.renderOrder = 9;
      mat.opacity = LOOK.rimOpacity;
      rim = mat;
    } else if (name.startsWith("Elara_Halo_Ring")) {
      mesh.renderOrder = 1;
      mat.opacity = LOOK.haloOpacity;
      halo = mat;
    } else {
      mesh.renderOrder = 2; // the outer shell, a deeper sapphire than the file's colour once lit
      mat.color.multiplyScalar(LOOK.shellTint);
    }
    mat.needsUpdate = true;
    orb.add(mesh);
  }
  // facets in the order the kit names them, so the thinking light goes round in sequence
  facets.sort((a, b) => a.name.localeCompare(b.name));
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, depthWrite: false, depthTest: false, toneMapped: false }));
  glow.scale.setScalar(LOOK.glowSize);
  glow.position.set(0, 0, 0.9);
  glow.renderOrder = 20;
  core.add(glow);
  orb.add(core);
  return { orb, core, coreMats, rim, halo, facets, glow, edge };
}

// ------------------------------------------------------------ the stage: one renderer, shared

type Stage = {
  renderer: THREE.WebGLRenderer;
  /** Never in the page: each crystal copies its picture from here. */
  canvas: HTMLCanvasElement;
  env: THREE.Texture;
  pmrem: THREE.PMREMGenerator;
  /** The parsed model; each crystal gets a copy with its own materials (the shapes are shared). */
  model: THREE.Object3D;
  /** The drawing buffer's side in pixels; it only grows. */
  side: number;
  users: number;
  onLost: Set<() => void>;
};
let stage: Promise<Stage> | null = null;
let current: Stage | null = null;
let letGo = 0;
const KEEP_MS = 60_000;

async function makeStage(): Promise<Stage> {
  LOOK = lookNow();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: "low-power" });
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = LOOK.tone === "aces" ? THREE.ACESFilmicToneMapping : LOOK.tone === "agx" ? THREE.AgXToneMapping : THREE.NeutralToneMapping;
  renderer.toneMappingExposure = LOOK.exposure;
  const T = performance.now();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  if (DEBUG) console.info(`crystal stage: environment ${Math.round(performance.now() - T)} ms`);
  let gltf;
  try {
    gltf = await new GLTFLoader().parseAsync((await loadModel()).slice(0), "");
  } catch (e) {
    env.dispose();
    pmrem.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    throw e;
  }
  // the core's pearls are smooth; the file has no normals
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && /^Elara_(Luminous_Core|Core_Centre)/.test(m.name)) m.geometry.computeVertexNormals();
  });
  const s: Stage = { renderer, canvas, env, pmrem, model: gltf.scene, side: 128, users: 0, onLost: new Set() };
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    for (const f of [...s.onLost]) f();
    dropStage(s);
  });
  current = s;
  return s;
}

function acquireStage(): Promise<Stage> {
  window.clearTimeout(letGo);
  stage ??= makeStage().catch((e: unknown) => {
    stage = null;
    throw e;
  });
  return stage.then((s) => {
    s.users++;
    return s;
  });
}

function releaseStage(s: Stage) {
  s.users = Math.max(0, s.users - 1);
  if (!s.users) letGo = window.setTimeout(() => dropStage(s), KEEP_MS);
}

function dropStage(s: Stage) {
  if (current !== s) return;
  current = null;
  stage = null;
  s.model.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  });
  s.env.dispose();
  s.pmrem.dispose();
  s.renderer.dispose();
  s.renderer.forceContextLoss();
}

/** A crystal's own copy of the model: the shapes shared, the materials its own (each crystal lights differently). */
function copyModel(model: THREE.Object3D) {
  const root = model.clone(true);
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) m.material = (m.material as THREE.Material).clone();
  });
  return root;
}

type Props = {
  mode: CrystalMode;
  audio: HTMLMediaElement | null;
  analyser: { readonly current: AnalyserNode | null } | null;
  size: number;
  reduced: boolean;
  onReady: () => void;
  onFail: () => void;
};

export default function Crystal3D({ mode, audio, analyser, size, reduced, onReady, onFail }: Props) {
  const boxRef = useRef<HTMLSpanElement>(null);
  // what each frame reads: kept in refs so a new prop never restarts the scene
  const live = useRef({ mode, audio, analyser, reduced, size, dirty: true });
  live.current.mode = mode;
  live.current.audio = audio;
  live.current.analyser = analyser;
  live.current.reduced = reduced;
  live.current.dirty = true;
  const sizeRef = useRef<(s: number) => void>(() => {});
  const ready = useRef(onReady);
  ready.current = onReady;
  const fail = useRef(onFail);
  fail.current = onFail;

  useEffect(() => {
    live.current.size = size;
    sizeRef.current(size);
  }, [size]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    // her picture, copied from the shared stage each frame
    const view = document.createElement("canvas");
    view.className = "elara-crystal-3d";
    view.setAttribute("aria-hidden", "true");
    box.appendChild(view);
    const g2d = view.getContext("2d");
    if (!g2d) {
      view.remove();
      fail.current();
      return;
    }
    // sharp on a phone's screen, without drawing more pixels than a small badge needs
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let px = 1;
    const fit = (s: number) => {
      px = Math.max(1, Math.round(s * dpr));
      view.width = view.height = px;
      live.current.dirty = true;
    };
    sizeRef.current = fit;
    fit(live.current.size);

    let disposed = false;
    let st: Stage | null = null;
    let scene: THREE.Scene | null = null;
    let parts: Parts | null = null;
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 20);
    camera.position.set(0, 0, 3.5);
    camera.lookAt(0, 0, 0);
    const key = new THREE.PointLight(0xffffff, LOOK.key, 0, 2);
    const inner = new THREE.PointLight(0xcfeaff, LOOK.inner, 0, 2);
    const orbit = new THREE.PointLight(0x9fd8ff, 0, 0, 2);

    let weights = restWeights(live.current.mode);
    let level = 0;
    // her loudness scale, set afresh for each line
    let gain = newVoiceGain();
    let shown = false;
    let visible = true;
    let idleWait = 0;
    let slow = 0;
    let lastSync = "";

    const io = new IntersectionObserver((e) => {
      visible = e.some((x) => x.isIntersecting);
      if (visible) live.current.dirty = true;
    });
    io.observe(view);

    const apply = (f: Frame, p: Parts) => {
      p.orb.scale.setScalar(f.orb);
      p.orb.position.y = f.bob;
      p.core.scale.setScalar(f.core);
      p.edge.setRGB(...LOOK.coreEdge).lerp(LISTEN_EDGE, f.blue);
      p.coreMats.forEach((m) => (m.emissiveIntensity = (m.name.startsWith("Elara_Core_Centre") ? LOOK.centre : LOOK.core) * f.coreLight));
      (p.glow.material as THREE.SpriteMaterial).opacity = Math.min(0.85, LOOK.glow * f.coreLight);
      inner.intensity = LOOK.inner * f.coreLight;
      if (p.halo) p.halo.emissiveIntensity = LOOK.halo * f.halo;
      if (p.rim) p.rim.emissiveIntensity = LOOK.rim * f.rim;
      p.facets.forEach((m, i) => (m.emissiveIntensity = LOOK.facetGlow * (f.facets[i] ?? 0)));
      key.position.set(f.key[0], f.key[1], 2.8);
      orbit.position.set(f.orbit[0], f.orbit[1], 0.25);
      orbit.intensity = LOOK.orbit * f.orbit[2];
    };

    const draw = (stage: Stage, sc: THREE.Scene) => {
      const r = stage.renderer;
      if (stage.side < px) {
        stage.side = Math.min(1024, 2 ** Math.ceil(Math.log2(px)));
        r.setSize(stage.side, stage.side, false);
      }
      // the bottom-left corner of the stage (WebGL counts from the bottom), then copied into this crystal's canvas
      r.setViewport(0, 0, px, px);
      r.setScissor(0, 0, px, px);
      r.setScissorTest(true);
      r.render(sc, camera);
      g2d.clearRect(0, 0, px, px);
      g2d.drawImage(stage.canvas, 0, stage.side - px, px, px, 0, 0, px, px);
    };

    const tick: Tick = (t, dt) => {
      const p = parts;
      if (!p || !st || !scene || !visible) return;
      const s = live.current;
      weights = blendWeights(weights, s.mode, dt);
      let target = 0;
      let sync = "none";
      if (s.mode === "speaking") {
        // her voice from the element playing it (HR), or from the analyser it already runs through (the Academy,
        // which only says she's speaking while a line plays)
        let playing = false;
        let an: AnalyserNode | null = null;
        if (s.audio) {
          playing = isSounding(s.audio);
          if (playing) an = analyserFor(s.audio);
        } else if (s.analyser) {
          playing = true;
          an = s.analyser.current;
        }
        if (playing && an && an.context.state === "running") {
          target = gainedLevel(gain, rmsOf(an), dt);
          sync = "audio";
        } else if (playing) {
          target = syntheticLevel(t);
          sync = "synthetic";
        }
      }
      if (sync !== "audio") gain = newVoiceGain();
      level = follow(level, target, dt);
      if (shown && !s.dirty && settled(weights, s.mode, level, s.reduced)) return;
      // at rest she only bobs and breathes: 30 frames a second is plenty
      if (s.mode === "idle" && level < 0.005 && weights.idle > 0.995 && shown && !s.dirty) {
        idleWait += dt;
        if (idleWait < 1 / 30) return;
        idleWait = 0;
      }
      s.dirty = false;
      const f = frameAt(t, weights, level, s.reduced);
      apply(f, p);
      const T = performance.now();
      draw(st, scene);
      if (DEBUG && !shown) console.info(`crystal: first frame ${Math.round(performance.now() - T)} ms`);
      if (!shown) {
        shown = true;
        ready.current();
      }
      // a struggling device draws fewer pixels rather than stutter
      slow = dt > 1 / 36 ? slow + dt : Math.max(0, slow - dt);
      if (slow > 1.5 && dpr > 1) {
        dpr = Math.max(1, dpr * 0.75);
        fit(s.size);
        slow = 0;
      }
      if (DEBUG) {
        view.dataset.orb = f.orb.toFixed(4);
        view.dataset.level = level.toFixed(3);
        if (sync !== lastSync) view.dataset.sync = lastSync = sync;
      }
    };
    const stopTick = addTick(tick);
    const lost = () => {
      if (!disposed) fail.current();
    };

    acquireStage()
      .then((s) => {
        if (disposed) return releaseStage(s);
        st = s;
        s.onLost.add(lost);
        key.intensity = LOOK.key;
        const sc = new THREE.Scene();
        sc.environment = s.env;
        sc.add(new THREE.HemisphereLight(0xd8ecff, 0x0a1a3a, LOOK.ambient));
        key.position.set(1.6, 1.8, 2.8);
        const fill = new THREE.PointLight(0x6fb8ff, LOOK.fill, 0, 2);
        fill.position.set(-2.2, -0.8, 2);
        inner.position.set(0, 0, 0.5);
        sc.add(key, fill, inner, orbit);
        parts = buildParts(copyModel(s.model));
        sc.add(parts.orb);
        scene = sc;
        live.current.dirty = true;
      })
      .catch(() => !disposed && fail.current());

    return () => {
      disposed = true;
      stopTick();
      io.disconnect();
      sizeRef.current = () => {};
      // this crystal's own materials go; the shapes, the shaders and the context stay on the stage for the next one
      scene?.traverse((o) => {
        const m = o as THREE.Mesh;
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
        for (const mat of mats) {
          (mat as THREE.SpriteMaterial).map?.dispose();
          mat.dispose();
        }
      });
      if (st) {
        st.onLost.delete(lost);
        releaseStage(st);
      }
      view.remove();
    };
  }, []);

  return <span ref={boxRef} className="elara-crystal-box" />;
}
