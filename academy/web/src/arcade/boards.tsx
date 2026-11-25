// Each case game's board: a small picture above the stage that moves on as decisions are solved. The bottles ride the
// line in Water Factory, the van drives the route in Delivery Dash, clues are pinned in Stock Detective, water reaches
// further through the system in Fix the Flow, and each handoff is ticked in Mission Control. Games without one show none.
import { Check } from "lucide-react";

type Props = { game: string; solved: number; total: number; roles: (string | null)[] };

export function GameBoard(p: Props) {
  if (p.game === "water-factory") return <Factory {...p} />;
  if (p.game === "delivery-dash") return <Route {...p} />;
  if (p.game === "stock-detective") return <CaseFile {...p} />;
  if (p.game === "fix-the-flow") return <Schematic {...p} />;
  if (p.game === "mission-control") return <Handoffs {...p} />;
  return null;
}

const share = (solved: number, total: number) => (total ? Math.min(1, solved / total) : 0);

function Factory({ solved, total }: Props) {
  const STATIONS = ["Order", "Label", "Fill", "Pack", "Count", "Store"];
  const at = share(solved, total) * (STATIONS.length - 1);
  return (
    <div className="board factory" aria-hidden="true">
      <svg viewBox="0 0 320 84" preserveAspectRatio="xMidYMid meet">
        <rect x="8" y="50" width="304" height="10" rx="5" className="bd-belt" />
        {Array.from({ length: 15 }, (_, i) => (
          <circle key={i} cx={16 + i * 21} cy="55" r="3" className="bd-roller" />
        ))}
        {STATIONS.map((s, i) => {
          const x = 20 + i * 56;
          const reached = i <= at + 0.001;
          return (
            <g key={s}>
              <rect x={x - 16} y="10" width="32" height="22" rx="5" className={reached ? "bd-station on" : "bd-station"} />
              <text x={x} y="25" textAnchor="middle" className="bd-text">
                {s}
              </text>
              <path d={`M${x} 32v12`} className="bd-line" />
            </g>
          );
        })}
        <g className="bd-bottles" style={{ transform: `translateX(${at * 56}px)` }}>
          {[0, 1, 2].map((k) => (
            <path key={k} d={`M${12 + k * 9} 48v-9l2-3v-3h3v3l2 3v9z`} className="bd-bottle" />
          ))}
        </g>
      </svg>
    </div>
  );
}

function Route({ solved, total }: Props) {
  const stops = Math.max(3, Math.min(6, total));
  const xs = Array.from({ length: stops }, (_, i) => 30 + (i * 260) / (stops - 1));
  const ys = xs.map((_, i) => (i % 2 ? 26 : 58));
  const at = share(solved, total) * (stops - 1);
  const i0 = Math.floor(at);
  const f = at - i0;
  const vx = xs[i0]! + ((xs[Math.min(stops - 1, i0 + 1)]! - xs[i0]!) * f || 0);
  const vy = ys[i0]! + ((ys[Math.min(stops - 1, i0 + 1)]! - ys[i0]!) * f || 0);
  const d = xs.map((x, i) => `${i ? "L" : "M"}${x} ${ys[i]}`).join(" ");
  return (
    <div className="board route" aria-hidden="true">
      <svg viewBox="0 0 320 84">
        <path d={d} className="bd-road" />
        <path d={d} className="bd-road-dash" />
        {xs.map((x, i) => (
          <g key={i}>
            <circle cx={x} cy={ys[i]} r="9" className={i <= at + 0.001 ? "bd-stop on" : "bd-stop"} />
            <text x={x} y={ys[i]! + 4} textAnchor="middle" className="bd-text strong">
              {i === 0 ? "B" : i}
            </text>
          </g>
        ))}
        <g className="bd-van" style={{ transform: `translate(${vx - 14}px, ${vy - 26}px)` }}>
          <rect x="0" y="4" width="20" height="11" rx="2" />
          <path d="M20 7h5l3 4v4h-8z" />
          <circle cx="6" cy="16" r="2.6" className="bd-wheel" />
          <circle cx="22" cy="16" r="2.6" className="bd-wheel" />
        </g>
      </svg>
    </div>
  );
}

function CaseFile({ solved, total }: Props) {
  const cards = Math.max(3, Math.min(6, total));
  const found = Math.round(share(solved, total) * cards);
  const DOCS = ["PO", "Invoice", "Note", "Count", "POS", "Online"];
  return (
    <div className="board casefile" aria-hidden="true">
      {Array.from({ length: cards }, (_, i) => (
        <span key={i} className={`bd-card ${i < found ? "on" : ""}`} style={{ transform: `rotate(${((i * 37) % 9) - 4}deg)` }}>
          <span className="bd-pin" />
          <b>{DOCS[i % DOCS.length]}</b>
          {i < found && <Check size={14} />}
        </span>
      ))}
    </div>
  );
}

function Schematic({ solved, total }: Props) {
  // FND 103·1: feed → PP → GAC → CTO → membrane; product water → tank → post-carbon → tap; reject water → flow
  // restrictor → drain. The water reaches further as decisions are solved; the reject line runs once it reaches the
  // membrane.
  const MAIN = [
    { id: "Feed", x: 14, shape: "end" },
    { id: "PP", x: 52, shape: "housing" },
    { id: "GAC", x: 88, shape: "housing" },
    { id: "CTO", x: 124, shape: "housing" },
    { id: "RO", x: 168, shape: "membrane" },
    { id: "Tank", x: 220, shape: "tank" },
    { id: "T33", x: 264, shape: "inline" },
    { id: "Tap", x: 304, shape: "end" },
  ] as const;
  const reach = share(solved, total) * (MAIN.length - 1);
  const ro = MAIN.findIndex((p) => p.id === "RO");
  const len = MAIN[MAIN.length - 1]!.x - MAIN[0]!.x;
  const wet = MAIN[Math.min(MAIN.length - 1, Math.floor(reach))]!.x - MAIN[0]!.x;
  const rejecting = reach >= ro - 0.001;
  const Y = 38;
  const DRAIN = "M168 47V76H238";
  return (
    <div className="board schematic" aria-hidden="true">
      <svg viewBox="0 0 320 96">
        <path d={`M14 ${Y}H304`} className="bd-pipe" />
        <path d={`M14 ${Y}H304`} className="bd-pipe-water" style={{ strokeDasharray: `${wet} ${len + 20}` }} />
        <path d={DRAIN} className="bd-pipe" />
        <path d={DRAIN} className="bd-pipe-reject" style={{ strokeDasharray: rejecting ? "120 0" : "0 120", opacity: rejecting ? undefined : 0 }} />
        <rect x="197" y="70" width="12" height="12" rx="3" className={rejecting ? "bd-part on" : "bd-part"} />
        <text x="203" y="93" textAnchor="middle" className="bd-text">
          Restrictor
        </text>
        <circle cx="246" cy="76" r="7" className={rejecting ? "bd-part on reject" : "bd-part"} />
        <text x="270" y="80" textAnchor="middle" className="bd-text">
          Drain
        </text>
        {MAIN.map((p, i) => {
          const on = i <= reach + 0.001;
          const cls = on ? "bd-part on" : "bd-part";
          return (
            <g key={p.id}>
              {p.shape === "end" && <circle cx={p.x} cy={Y} r="8" className={cls} />}
              {p.shape === "housing" && <rect x={p.x - 9} y={Y - 16} width="18" height="32" rx="5" className={cls} />}
              {p.shape === "membrane" && <rect x={p.x - 17} y={Y - 9} width="34" height="18" rx="8" className={cls} />}
              {p.shape === "tank" && <rect x={p.x - 12} y={Y - 18} width="24" height="34" rx="11" className={cls} />}
              {p.shape === "inline" && <rect x={p.x - 13} y={Y - 6} width="26" height="12" rx="6" className={cls} />}
              <text x={p.x} y="12" textAnchor="middle" className="bd-text">
                {p.id}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function Handoffs({ solved, roles }: Props) {
  return (
    <ol className="board handoffs" aria-label="Handoffs">
      {roles.map((r, i) => (
        <li key={i} className={i < solved ? "done" : i === solved ? "on" : ""}>
          <span className="bd-dot">{i < solved ? <Check size={12} /> : i + 1}</span>
          <span>{r ?? "Team"}</span>
        </li>
      ))}
    </ol>
  );
}
