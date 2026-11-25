// Pipe Master's board, drawn in SVG from the rules' own port geometry (spec §8: shapes come from code, never from
// artwork). Each square is 100 units; a piece is drawn facing its rot-0 way and turned as a whole, so what you see
// is exactly what connects. Labels are drawn upright on top. The look (G01 design, 13 Oct 2026): glass tubes with
// rounded bends and green flanges on a navy stone wall; the water runs through the tubes it reaches; filters sit in
// clear housings showing their cartridge.
import type { KeyboardEvent } from "react";
import { isSink, NAMES, ports, type Board, type Kind, type Piece } from "@shared/pipe-master";

const SHORT: Partial<Record<Kind, string>> = { sediment: "PP", carbon: "CTO", gac: "GAC", post: "POST", tank: "TANK", membrane: "RO", source: "IN" };

const EDGE: Record<number, string> = { 0: "50 0", 1: "100 50", 2: "50 100", 3: "0 50" };

/** The tube's centre line: straight through, a rounded bend round the shared corner, or a stub from the middle. */
export function tubeD(ps: readonly number[]): string {
  const s = [...ps].sort((a, b) => a - b);
  if (s.length === 1) return `M50 50 L${EDGE[s[0]!]}`;
  if (s.length === 2) {
    const [a, b] = s as [number, number];
    if (b - a === 2) return `M${EDGE[a]} L${EDGE[b]}`;
    const [from, to] = b - a === 1 ? [a, b] : [b, a];
    return `M${EDGE[from]} A50 50 0 0 0 ${EDGE[to]}`;
  }
  const out: string[] = [];
  const used = new Set<number>();
  for (const d of s) if (!used.has(d) && s.includes((d + 2) % 4)) out.push(`M${EDGE[d]} L${EDGE[(d + 2) % 4]}`), used.add(d), used.add((d + 2) % 4);
  for (const d of s) if (!used.has(d)) out.push(`M50 50 L${EDGE[d]}`);
  return out.join(" ");
}

/** A glass tube: rim, the dark inside seen through it, and the two light edges that make it read as glass. */
function Tube({ p }: { p: Piece }) {
  const d = tubeD(ports(p));
  return (
    <g className="tube">
      <path d={d} className="t-rim" />
      <path d={d} className="t-body" />
      <path d={d} className="t-glint" />
      <path d={d} className="t-core" />
    </g>
  );
}

/** The water inside a tube it has reached, moving towards the outlets. */
function Water({ p }: { p: Piece }) {
  const d = tubeD(ports(p));
  return (
    <>
      <path d={d} className="w-fill" />
      <path d={d} className="w-run" />
    </>
  );
}

const FLANGE: Record<number, { x: number; y: number; w: number; h: number }> = {
  0: { x: 30, y: 2, w: 40, h: 8 },
  1: { x: 90, y: 30, w: 8, h: 40 },
  2: { x: 30, y: 90, w: 40, h: 8 },
  3: { x: 2, y: 30, w: 8, h: 40 },
};

/** A collar where the tube meets the next square; two neighbours' collars make the joint. */
function Flanges({ p }: { p: Piece }) {
  return (
    <g className="flange">
      {ports(p).map((d) => {
        const f = FLANGE[d]!;
        return <rect key={d} x={f.x} y={f.y} width={f.w} height={f.h} rx="3" />;
      })}
    </g>
  );
}

const CARTRIDGE: Partial<Record<Kind, string>> = { sediment: "cart-pp", carbon: "cart-cto", gac: "cart-gac", post: "cart-post" };

function Body({ p }: { p: Piece }) {
  const k = p.kind;
  const blocked = p.fault === "blocked" && !p.replaced;
  if (k === "sediment" || k === "carbon" || k === "gac" || k === "post")
    return (
      <g transform={`rotate(${p.rot * 90} 50 50)`}>
        <rect x="16" y="24" width="68" height="52" rx="18" className="housing" />
        <rect x="24" y="32" width="52" height="36" rx="10" className={`cart ${blocked ? "cart-dirty" : CARTRIDGE[k]}`} />
        {k === "sediment" && !blocked && <path d="M32 40 h36 M32 46 h36 M32 52 h36 M32 58 h36" className="cart-lines" />}
        {k === "gac" && <path d="M33 40 h.1 M43 44 h.1 M53 39 h.1 M63 45 h.1 M37 52 h.1 M48 56 h.1 M58 52 h.1 M66 59 h.1 M34 61 h.1 M45 63 h.1" className="cart-grains" />}
        {blocked && <path d="M30 38 h6 M44 64 h5 M62 36 h6 M30 62 h4" stroke="#4d3d29" strokeWidth="4" strokeLinecap="round" />}
        <rect x="16" y="24" width="68" height="52" rx="18" className="housing-glint" />
        <path d="M97 50 l-11 -9 v18 z" className="flow-arrow" />
      </g>
    );
  if (k === "tank")
    return (
      <g>
        <circle cx="50" cy="50" r="31" className="tank-body" />
        <path d="M31 38 a22 22 0 0 1 22 -15" className="tank-glint" />
        <circle cx="50" cy="50" r="31" className="tank-rim" />
      </g>
    );
  if (k === "membrane")
    return (
      <g transform={`rotate(${p.rot * 90} 50 50)`}>
        <rect x="10" y="30" width="80" height="40" rx="14" className="mem-shell" />
        <rect x="10" y="30" width="12" height="40" rx="6" className="mem-cap" />
        <rect x="78" y="30" width="12" height="40" rx="6" className="mem-cap" />
        <path d="M24 37 h52" className="mem-glint" />
        <path d="M99 50 l-10 -8 v16 z" className="flow-arrow" />
        <circle cx="50" cy="80" r="7" className="reject-dot" />
      </g>
    );
  if (k === "valve") {
    const open = !!p.open;
    return (
      <g transform={`rotate(${p.rot * 90} 50 50)`}>
        <circle cx="50" cy="50" r="17" className={open ? "valve-open" : "valve-shut"} />
        <rect x={open ? 46 : 28} y={open ? 28 : 46} width={open ? 8 : 44} height={open ? 44 : 8} rx="4" fill="#fff" />
      </g>
    );
  }
  if (k === "gauge")
    return (
      <g>
        <circle cx="50" cy="50" r="22" fill="#fff" stroke="#36414d" strokeWidth="4" />
      </g>
    );
  if (k === "source")
    return (
      <g>
        <rect x="16" y="16" width="68" height="68" rx="16" className="src-body" />
        <g className="src-wheel">
          <circle cx="50" cy="40" r="11" />
          <path d="M50 29 v22 M39 40 h22" />
        </g>
      </g>
    );
  if (k === "bucket") return <path d="M30 32 h40 l-6 38 h-28 z" className="sink-body test" />;
  if (k === "outlet")
    return (
      <g>
        <rect x="30" y="30" width="40" height="40" rx="10" className="sink-body outlet" />
        <circle cx="50" cy="50" r="7" fill="#fff" />
      </g>
    );
  if (k === "tap")
    return (
      <g>
        <circle cx="50" cy="50" r="27" className="sink-body tap" />
        <path d="M50 33 C50 33 39 46 39 54 a11 11 0 0 0 22 0 C61 46 50 33 50 33 z" className="drop" />
      </g>
    );
  if (k === "drain")
    return (
      <g>
        <circle cx="50" cy="50" r="24" className="sink-body drain" />
        <path d="M38 44 h24 M36 50 h28 M38 56 h24" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      </g>
    );
  if (k === "rock")
    return (
      <g>
        <rect x="6" y="6" width="88" height="88" rx="14" className="rock" />
        <path d="M20 46 L46 20 M20 74 L74 20 M34 86 L86 34 M60 86 L86 60" className="rock-lines" />
      </g>
    );
  return null;
}

function Label({ p, reading }: { p: Piece; reading?: string }) {
  const k = p.kind;
  if (k === "gauge")
    return (
      <text x="50" y="57" className={`lbl gauge ${reading === "Low" ? "low" : ""}`}>
        {reading === "Low" ? "LOW" : "OK"}
      </text>
    );
  if (k === "tap" || k === "bucket" || k === "outlet" || k === "drain") {
    const t = p.label ?? (k === "tap" ? "TAP" : k === "drain" ? "DRAIN" : "TEST");
    // on the side away from the pipe
    const up = ports(p)[0] === 2;
    return (
      <text x="50" y={up ? 19 : 95} className="lbl sink">
        {t.toUpperCase()}
      </text>
    );
  }
  const s = SHORT[k];
  const light = (k === "sediment" && !(p.fault === "blocked" && !p.replaced)) || k === "post" || k === "membrane" || k === "tank";
  return s ? (
    <text x="50" y={k === "source" ? 74 : k === "membrane" && p.rot % 2 === 1 ? 40 : 56} className={`lbl ${light ? "dark" : ""} ${s.length > 3 ? "long" : ""}`}>
      {s}
    </text>
  ) : null;
}

export type Mark = { cell: number; kind: "fail" | "hint" };

export function PipeBoard({
  board,
  wet,
  cracked,
  gauges,
  marks,
  cursor,
  onCell,
  onKey,
  describe,
  still = false,
}: {
  board: Board;
  /** the solved board shown above the result: a picture, not played */
  still?: boolean;
  /** cell → when the water got there (only after Test Flow) */
  wet: Map<number, number> | null;
  /** cracks the player has found (tested or inspected) */
  cracked: Set<number>;
  gauges: Map<number, "Normal" | "Low">;
  marks: Mark[];
  cursor: number | null;
  onCell: (cell: number) => void;
  onKey: (e: KeyboardEvent<SVGSVGElement>) => void;
  describe: (cell: number) => string;
}) {
  const { cols, rows } = board;
  return (
    <svg
      className={`pm-board${still ? " still" : ""}`}
      viewBox={`0 0 ${cols * 100} ${rows * 100}`}
      {...(still ? { "aria-hidden": true } : { role: "grid", "aria-label": "The board", tabIndex: 0, onKeyDown: onKey })}
      style={{ aspectRatio: `${cols} / ${rows}`, width: `min(100%, calc(${still ? 34 : 62}vh * ${cols} / ${rows}))` }}
    >
      <defs>
        <pattern id="pm-wall" width="200" height="128" patternUnits="userSpaceOnUse">
          <rect width="200" height="128" className="mortar" />
          <rect x="3" y="3" width="94" height="58" rx="14" className="brick" />
          <rect x="103" y="3" width="94" height="58" rx="14" className="brick" />
          <rect x="-47" y="67" width="94" height="58" rx="14" className="brick" />
          <rect x="53" y="67" width="94" height="58" rx="14" className="brick" />
          <rect x="153" y="67" width="94" height="58" rx="14" className="brick" />
        </pattern>
      </defs>
      <rect width={cols * 100} height={rows * 100} fill="url(#pm-wall)" />
      {Array.from({ length: rows }, (_, r) => (
        <g key={r} role={still ? undefined : "row"}>
          {board.cells.slice(r * cols, (r + 1) * cols).map((p, c) => {
            const i = r * cols + c;
            const x = (i % cols) * 100;
            const y = Math.floor(i / cols) * 100;
            const w = wet?.get(i);
            const mark = marks.find((m) => m.cell === i);
            return (
              <g
                key={i}
                transform={`translate(${x} ${y})`}
                className={`pm-cell ${cursor === i ? "sel" : ""} ${p ? "full" : "empty"} ${p?.kind === "rock" ? "is-rock" : ""}`}
                {...(still ? {} : { onClick: () => onCell(i), role: "gridcell", "aria-label": describe(i), "aria-selected": cursor === i })}
              >
                <rect x="3" y="3" width="94" height="94" rx="12" className="tile" />
                {p && p.kind !== "rock" && <Tube p={p} />}
                {p && w !== undefined && p.kind !== "rock" && (
                  <g style={{ animationDelay: `${Math.min(w, 40) * 70}ms` }} className="water">
                    <Water p={p} />
                  </g>
                )}
                {p && p.kind !== "rock" && <Flanges p={p} />}
                {p && <Body p={p} />}
                {p && w !== undefined && isSink(p.kind) && (
                  <g className="splash" style={{ animationDelay: `${Math.min(w, 40) * 70 + 250}ms` }}>
                    <circle cx="50" cy="50" r="20" />
                    <circle cx="50" cy="50" r="20" style={{ animationDelay: `${Math.min(w, 40) * 70 + 550}ms` }} />
                  </g>
                )}
                {p && <Label p={p} reading={gauges.get(i)} />}
                {p && cracked.has(i) && !p.replaced && <path d="M38 30 l8 12 -6 6 10 14 -4 8" className="crack" />}
                {p?.replaced && <circle cx="86" cy="14" r="8" className="new-dot" />}
                {mark && <circle cx="50" cy="50" r="44" className={`ring ${mark.kind}`} />}
                {mark?.kind === "fail" && (
                  <g transform="translate(78 4)">
                    <circle cx="9" cy="9" r="10" className="bang" />
                    <text x="9" y="15" className="bang-t">
                      !
                    </text>
                  </g>
                )}
                {cursor === i && <rect x="3" y="3" width="94" height="94" rx="12" className="cursor" />}
              </g>
            );
          })}
        </g>
      ))}
    </svg>
  );
}

/** A small picture of a piece for the tray. */
export function PieceIcon({ kind, size = 40 }: { kind: Kind; size?: number }) {
  const p: Piece = { kind, rot: 0, ...(kind === "valve" ? { open: true } : {}) };
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true" className="pm-icon">
      <Tube p={p} />
      <Flanges p={p} />
      <Body p={p} />
      <Label p={p} />
    </svg>
  );
}

export const pieceName = (k: Kind) => NAMES[k];
