// Pipe Master (Aqua Arcade game 01): the rules, with no drawing in them. The phone runs them to show the water; the
// Academy server runs them again on the submitted board before a stage counts as cleared (package 03 §4, Pipe Master
// spec §3). Every piece has ports on its sides (N, E, S, W) that turn with it; water only passes where two ports meet.
// The water is simplified on purpose: no pressures, volumes or real sizing (spec §3.2).

export type Dir = 0 | 1 | 2 | 3; // N E S W
export const DX = [0, 1, 0, -1] as const;
export const DY = [-1, 0, 1, 0] as const;
const opp = (d: number) => ((d + 2) % 4) as Dir;
const turn = (d: number, rot: number) => ((d + rot) % 4) as Dir;

export const FILTERS = ["sediment", "carbon", "gac", "post"] as const;
export type Filter = (typeof FILTERS)[number];
export type Stage = Filter | "membrane" | "tank";
export type SinkKind = "bucket" | "outlet" | "tap" | "drain";
export type PipeKind = "straight" | "elbow" | "tee" | "valve" | "gauge";
export type Kind = "source" | SinkKind | PipeKind | Stage | "rock";

export type Piece = {
  kind: Kind;
  /** quarter turns clockwise from the drawn position (0–3) */
  rot: number;
  /** a sink's name in the stage's needs, e.g. "tap" */
  id?: string;
  /** a sink's name on the board when there is more than one of a kind, e.g. "Tap 2" */
  label?: string;
  /** valves */
  open?: boolean;
  /** what's wrong with it at the start: a cracked pipe leaks, a blocked filter starves everything after it */
  fault?: "cracked" | "blocked";
  /** the player fitted a new one in its place */
  replaced?: boolean;
};

/** Ports at rot 0. Directional pieces list the way in first. */
const PORTS: Record<Kind, readonly Dir[]> = {
  source: [1],
  bucket: [3],
  outlet: [3],
  tap: [3],
  drain: [3],
  straight: [0, 2],
  valve: [0, 2],
  gauge: [0, 2],
  elbow: [0, 1],
  tee: [1, 2, 3],
  sediment: [3, 1],
  carbon: [3, 1],
  gac: [3, 1],
  post: [3, 1],
  tank: [3, 1],
  membrane: [3, 1, 2], // feed in W, product out E, reject out S
  rock: [],
};

export const ports = (p: Piece): Dir[] => PORTS[p.kind].map((d) => turn(d, p.rot));
export const isSink = (k: Kind): k is SinkKind => k === "bucket" || k === "outlet" || k === "tap" || k === "drain";
export const isStage = (k: Kind): k is Stage => (FILTERS as readonly string[]).includes(k) || k === "membrane" || k === "tank";
const isPipe = (k: Kind) => k === "straight" || k === "elbow" || k === "tee" || k === "valve" || k === "gauge";

export const NAMES: Record<Kind, string> = {
  source: "Water in",
  bucket: "Test bucket",
  outlet: "Test outlet",
  tap: "Drinking tap",
  drain: "Drain",
  straight: "Straight pipe",
  elbow: "Bend",
  tee: "T-piece",
  valve: "Valve",
  gauge: "Pressure gauge",
  sediment: "PP sediment filter",
  carbon: "CTO carbon block",
  gac: "GAC granular carbon",
  post: "Post-carbon",
  tank: "Storage tank",
  membrane: "RO membrane",
  rock: "Wall",
};

/** What a sink must get. "any" takes untreated test water; a chain is the exact treatment, in order. */
export type Need = { any: true } | { chain: Stage[] } | { reject: true } | { dry: true };

export type Board = { cols: number; rows: number; cells: (Piece | null)[] };
export const at = (b: Board, x: number, y: number) => (x < 0 || y < 0 || x >= b.cols || y >= b.rows ? undefined : b.cells[y * b.cols + x]);

export type FailCode =
  | "OPEN_END_LEAK"
  | "CRACKED"
  | "BACKWARDS"
  | "BLOCKED_FILTER"
  | "GOOD_PART_REPLACED"
  | "VALVE_CLOSED"
  | "NOT_REACHED"
  | "MUST_STAY_DRY"
  | "UNTREATED"
  | "MISSING_STAGE"
  | "EXTRA_STAGE"
  | "WRONG_ORDER"
  | "REJECT_TO_PRODUCT"
  | "WRONG_TARGET";

export type Fail = { code: FailCode; cell: number; text: string };

type Water = { reject: boolean; chain: Stage[] };
export type Flow = { ok: boolean; fails: Fail[]; /** cell → step the water reached it at (for drawing) */ wet: Map<number, number>; gauges: Map<number, "Normal" | "Low"> };

const label = (k: Stage) => NAMES[k];

function chainProblem(want: Stage[], got: Stage[]): { code: FailCode; text: string } | null {
  if (want.length === got.length && want.every((s, i) => s === got[i])) return null;
  if (!got.length) return { code: "UNTREATED", text: "Untreated water reaches it." };
  const missing = want.find((s) => !got.includes(s));
  if (missing) return { code: "MISSING_STAGE", text: `The ${label(missing)} is missing from the line.` };
  const extra = got.find((s, i) => !want.includes(s) || got.indexOf(s) !== i);
  if (extra) return { code: "EXTRA_STAGE", text: extra === "post" ? "Post-carbon goes after the membrane." : `An extra ${label(extra)} is in the line.` };
  const i = got.findIndex((s, k) => s !== want[k]);
  return { code: "WRONG_ORDER", text: `The order is wrong: the ${label(want[i]!)} comes before the ${label(got[i]!)}.` };
}

/** Run the water from every source and judge the board against what each sink needs. */
export function runFlow(b: Board, needs: Record<string, Need>): Flow {
  const fails: Fail[] = [];
  const wet = new Map<number, number>();
  const gauges = new Map<number, "Normal" | "Low">();
  const arrivals = new Map<number, Water[]>();
  const seen = new Set<string>();
  const failed = new Set<string>();
  const fail = (code: FailCode, cell: number, text: string) => {
    const k = `${code}:${cell}`;
    if (!failed.has(k)) {
      failed.add(k);
      fails.push({ code, cell, text });
    }
  };
  let stoppedAtValve = -1;
  type Drop = { x: number; y: number; from: Dir; w: Water; starved: boolean; step: number };
  const queue: Drop[] = [];

  const send = (x: number, y: number, d: Dir, w: Water, starved: boolean, step: number) => {
    const nx = x + DX[d];
    const ny = y + DY[d];
    const n = at(b, nx, ny);
    if (!n || !ports(n).includes(opp(d))) {
      fail("OPEN_END_LEAK", y * b.cols + x, "Water escapes here: nothing is connected to this end.");
      return;
    }
    queue.push({ x: nx, y: ny, from: opp(d), w, starved, step: step + 1 });
  };

  b.cells.forEach((p, i) => {
    if (p?.kind !== "source") return;
    const x = i % b.cols;
    const y = Math.floor(i / b.cols);
    wet.set(i, 0);
    for (const d of ports(p)) send(x, y, d, { reject: false, chain: [] }, false, 0);
  });

  while (queue.length) {
    const { x, y, from, w, starved, step } = queue.shift()!;
    const i = y * b.cols + x;
    const p = b.cells[i]!;
    const key = `${i}:${from}:${w.reject}:${w.chain.join(">")}:${starved}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!wet.has(i)) wet.set(i, step);
    const ps = ports(p);

    if (isSink(p.kind)) {
      arrivals.set(i, [...(arrivals.get(i) ?? []), w]);
      if (starved) fail("BLOCKED_FILTER", i, "The flow here is weak: something before it is blocked.");
      continue;
    }
    if (p.kind === "source") continue;
    if (p.kind === "valve" && !p.open) {
      stoppedAtValve = i;
      continue;
    }
    if (p.kind === "gauge") gauges.set(i, starved ? "Low" : gauges.get(i) === "Low" ? "Low" : "Normal");
    if (p.fault === "cracked" && !p.replaced) fail("CRACKED", i, "This pipe is cracked and leaking. Replace it.");

    if (isPipe(p.kind)) {
      for (const d of ps) if (d !== from) send(x, y, d, w, starved, step);
      continue;
    }
    // filters, the tank and the membrane only work one way round
    if (from !== ps[0]) {
      fail("BACKWARDS", i, `The ${NAMES[p.kind]} is fitted the wrong way round: water goes in at the arrow's tail.`);
      continue;
    }
    const k = p.kind as Stage;
    const blocked = (p.fault === "blocked" && !p.replaced) || starved;
    if (k === "membrane") {
      send(x, y, ps[1]!, { reject: w.reject, chain: [...w.chain, k] }, blocked, step);
      send(x, y, ps[2]!, { reject: true, chain: w.chain }, blocked, step);
    } else send(x, y, ps[1]!, { reject: w.reject, chain: [...w.chain, k] }, blocked, step);
  }

  b.cells.forEach((p, i) => {
    if (p?.replaced && !p.fault) fail("GOOD_PART_REPLACED", i, `This ${NAMES[p.kind]} was fine: replacing good parts costs the customer.`);
  });

  // judge every sink
  b.cells.forEach((p, i) => {
    if (!p || !isSink(p.kind)) return;
    const need = needs[p.id ?? ""] ?? { any: true };
    const got = arrivals.get(i) ?? [];
    const name = p.label ?? NAMES[p.kind];
    if ("dry" in need) {
      if (got.length) fail("MUST_STAY_DRY", i, p.label ? `${p.label} must stay shut.` : p.kind === "tap" ? "Untreated water must never reach a drinking tap." : `No water may reach this ${name.toLowerCase()}.`);
      return;
    }
    if (!got.length) {
      fail("NOT_REACHED", i, `No water reaches ${p.label ?? `the ${name.toLowerCase()}`}.`);
      return;
    }
    for (const w of got) {
      if ("reject" in need) {
        if (!w.reject) fail("WRONG_TARGET", i, w.chain.includes("membrane") ? "Purified water is going down the drain." : "Only the membrane's reject water goes to the drain.");
        continue;
      }
      if (w.reject) {
        fail("REJECT_TO_PRODUCT", i, `Reject water reaches ${p.label ?? `the ${name.toLowerCase()}`}. It goes to the drain only.`);
        continue;
      }
      if ("chain" in need) {
        const c = chainProblem(need.chain, w.chain);
        if (c) fail(c.code, i, c.text);
      }
    }
  });

  if (stoppedAtValve >= 0 && fails.some((f) => f.code === "NOT_REACHED"))
    fail("VALVE_CLOSED", stoppedAtValve, "Water stops at a closed valve.");

  return { ok: fails.length === 0, fails, wet, gauges };
}

// ---- Stages -------------------------------------------------------------------------------------------------------

export type Tier = "easy" | "medium" | "hard" | "expert" | "themba";
export const TIER_NAMES: Record<Tier, string> = { easy: "Easy", medium: "Medium", hard: "Hard", expert: "Expert", themba: "Themba's Expectations" };

/** A piece as the stage sets it out. Fixed unless it says what the player may do with it. */
export type Placed = Piece & {
  x: number;
  y: number;
  /** the player may turn it */
  turn?: boolean;
  /** the player may lift it off and put it somewhere else */
  move?: boolean;
  /** the player may open and close it (valves) */
  toggle?: boolean;
  /** the player may fit a new one from the tray in its place */
  swap?: boolean;
};

export type PipeStage = {
  n: number;
  version: number;
  tier: Tier;
  title: string;
  /** the mission, one or two short lines */
  brief: string;
  cols: number;
  rows: number;
  pieces: Placed[];
  tray: Partial<Record<Kind, number>>;
  needs: Record<string, Need>;
  /** lessons that must be passed before the stage opens (it teaches from them) */
  lessons: string[];
  /** a question from one of those lessons' marked questions, asked once the water runs right */
  check?: { lesson: string; q: string };
  /** three hints, from a nudge to the exact spot */
  hints: [string, string, string];
  /** what the stage taught, shown once it's cleared */
  learnt: string;
};

export type Move =
  | { t: "turn"; cell: number }
  | { t: "toggle"; cell: number }
  | { t: "place"; cell: number; kind: Kind }
  | { t: "lift"; cell: number }
  | { t: "swap"; cell: number };

export type Play = { board: Board; tray: Partial<Record<Kind, number>> };

export function startBoard(s: PipeStage): Play {
  const cells: (Piece | null)[] = Array(s.cols * s.rows).fill(null);
  for (const p of s.pieces) {
    const { x, y, turn: _t, move: _m, toggle: _g, swap: _s, ...piece } = p;
    cells[y * s.cols + x] = { ...piece, rot: piece.rot % 4 };
  }
  return { board: { cols: s.cols, rows: s.rows, cells }, tray: { ...s.tray } };
}

const placedAt = (s: PipeStage, cell: number) => s.pieces.find((p) => p.y * s.cols + p.x === cell);

/** What the player may do to a cell right now. */
export function allowed(s: PipeStage, play: Play, cell: number) {
  const orig = placedAt(s, cell);
  const cur = play.board.cells[cell];
  const free = !orig || orig.move;
  return {
    turn: !!cur && (free || !!orig?.turn),
    toggle: !!cur && cur.kind === "valve" && (free || !!orig?.toggle),
    lift: !!cur && free,
    swap: !!cur && !free && !!orig?.swap && !cur.replaced && (play.tray[cur.kind] ?? 0) > 0,
    place: !cur && orig?.kind !== "rock" && (!orig || !!orig.move),
  };
}

/** Apply one move; returns the new play, or null when the move isn't allowed. */
export function applyMove(s: PipeStage, play: Play, m: Move): Play | null {
  if (m.cell < 0 || m.cell >= s.cols * s.rows) return null;
  const can = allowed(s, play, m.cell);
  const cells = [...play.board.cells];
  const tray = { ...play.tray };
  const cur = cells[m.cell];
  if (m.t === "turn") {
    if (!can.turn || !cur) return null;
    cells[m.cell] = { ...cur, rot: (cur.rot + 1) % 4 };
  } else if (m.t === "toggle") {
    if (!can.toggle || !cur) return null;
    cells[m.cell] = { ...cur, open: !cur.open };
  } else if (m.t === "lift") {
    if (!can.lift || !cur) return null;
    cells[m.cell] = null;
    tray[cur.kind] = (tray[cur.kind] ?? 0) + 1;
  } else if (m.t === "place") {
    if (!can.place || (tray[m.kind] ?? 0) < 1 || m.kind === "rock" || m.kind === "source" || isSink(m.kind)) return null;
    tray[m.kind] = tray[m.kind]! - 1;
    cells[m.cell] = { kind: m.kind, rot: 0, ...(m.kind === "valve" ? { open: true } : {}) };
  } else if (m.t === "swap") {
    if (!can.swap || !cur) return null;
    tray[cur.kind] = tray[cur.kind]! - 1;
    cells[m.cell] = { ...cur, replaced: true };
  } else return null;
  return { board: { ...play.board, cells }, tray };
}

/** Replay a list of moves from the start; null if any move is illegal (the server's check on a submitted game). */
export function replay(s: PipeStage, moves: Move[]): Play | null {
  let play: Play | null = startBoard(s);
  for (const m of moves) {
    play = applyMove(s, play, m);
    if (!play) return null;
  }
  return play;
}

export const judge = (s: PipeStage, play: Play) => runFlow(play.board, s.needs);

/** Stars: cleared, plus one for no failed Test Flow, plus one for no hints. */
export const starsFor = (failedTests: number, hints: number) => 1 + (failedTests === 0 ? 1 : 0) + (hints === 0 ? 1 : 0);
