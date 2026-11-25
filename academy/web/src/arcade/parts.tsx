// Water Ninja's token pictures: simple line drawings of our parts and products, one per id in shared/water-ninja.ts.
// Lines take the token's colour; ".pa" fills take the theme's water tint, ".pb" a darker carbon tone.
import { useState, type ReactNode } from "react";
import { TOKEN_SPRITES } from "./sprites";
import type { NinjaIcon } from "../../../../shared/water-ninja";

const cyl = (x: number, y: number, w: number, h: number, cls = "pa") => <rect x={x} y={y} width={w} height={h} rx={w / 3.2} className={cls} />;
const inlineBody = (extra?: ReactNode) => (
  <>
    <path d="M4 24h6M38 24h6" />
    <rect x="10" y="17" width="28" height="14" rx="6" className="pa" />
    {extra}
  </>
);
const swatch = (fill: string, extra?: ReactNode) => (
  <>
    <circle cx="24" cy="24" r="16" style={{ fill }} />
    {extra}
  </>
);

const P: Record<NinjaIcon, ReactNode> = {
  "bottle-20": (
    <>
      <path d="M20 4h8v6h-8z" />
      <path d="M20 10c-6 2-10 5-10 10v20a4 4 0 0 0 4 4h20a4 4 0 0 0 4-4V20c0-5-4-8-10-10" className="pa" />
      <path d="M11 26h26M11 34h26" />
    </>
  ),
  "bottle-small": (
    <>
      <path d="M21 4h6v5h-6z" />
      <path d="M21 9c-3 2-5 4-5 8v24a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V17c0-4-2-6-5-8" className="pa" />
      <path d="M16 24h16v8H16" />
    </>
  ),
  "dispenser-top": (
    <>
      <path d="M18 3h12a3 3 0 0 1 3 3v9l-5 4h-8l-5-4V6a3 3 0 0 1 3-3z" className="pa" />
      <rect x="12" y="19" width="24" height="26" rx="2" />
      <path d="M18 26v3M30 26v3M16 36h16" />
    </>
  ),
  "dispenser-bottom": (
    <>
      <rect x="12" y="4" width="24" height="41" rx="2" />
      <path d="M18 10v3M30 10v3M12 20h24" />
      <path d="M19 25h10v4c2 1 3 3 3 5v6H16v-6c0-2 1-4 3-5z" className="pa" />
    </>
  ),
  "dispenser-counter": (
    <>
      <path d="M19 6h10a2 2 0 0 1 2 2v8l-4 3h-6l-4-3V8a2 2 0 0 1 2-2z" className="pa" />
      <rect x="13" y="19" width="22" height="20" rx="2" />
      <path d="M19 25v3M29 25v3M6 43h36" />
    </>
  ),
  "swatch-black": swatch("#1d232b"),
  "swatch-white": swatch("#f7f8fa"),
  "swatch-gold": swatch("#c9a227"),
  "swatch-silver": swatch("#b9c0c8"),
  "swatch-blue": swatch("#2f6fd6"),
  "swatch-marble": swatch("#eef0f2", <path d="M12 18c6 2 8 8 14 8s8 6 10 10M18 34c2-4 6-5 9-9" style={{ strokeWidth: 1.4, opacity: 0.6 }} />),
  "cartridge-pp": (
    <>
      {cyl(16, 6, 16, 36, "pw")}
      <path d="M16 12h16M16 36h16" />
      <path d="M20 18v2M26 21v2M21 26v2M27 28v2M22 32v1" style={{ strokeWidth: 1.5 }} />
    </>
  ),
  "cartridge-cto": (
    <>
      {cyl(16, 6, 16, 36, "pb")}
      <path d="M16 12h16M16 36h16" />
    </>
  ),
  "cartridge-gac": (
    <>
      {cyl(16, 6, 16, 36, "pa")}
      <path d="M16 12h16M16 36h16" />
      <circle cx="21" cy="19" r="1.4" className="dot" />
      <circle cx="27" cy="22" r="1.4" className="dot" />
      <circle cx="22" cy="27" r="1.4" className="dot" />
      <circle cx="27" cy="30" r="1.4" className="dot" />
      <circle cx="22" cy="32" r="1.4" className="dot" />
    </>
  ),
  membrane: (
    <>
      <rect x="6" y="16" width="30" height="16" rx="3" className="pa" />
      <ellipse cx="36" cy="24" rx="6" ry="8" />
      <path d="M36 24c1.5 0 2.5-1 2.5-2.5S37 19 35.5 19.5 33 22 33.5 24.5 37 28 39 26.5" style={{ strokeWidth: 1.4 }} />
      <path d="M12 16v16M18 16v16" style={{ opacity: 0.5 }} />
    </>
  ),
  inline: inlineBody(<path d="M16 24h16" />),
  remineraliser: inlineBody(
    <>
      <circle cx="17" cy="24" r="2" className="dot" />
      <circle cx="24" cy="22" r="2" className="dot" />
      <circle cx="31" cy="25" r="2" className="dot" />
    </>,
  ),
  alkaline: inlineBody(<path d="M24 19v10M19 24h10" />),
  "nano-silver": inlineBody(<path d="M18 24h4M20 22v4M27 21l1 2 2 1-2 1-1 2-1-2-2-1 2-1z" style={{ strokeWidth: 1.5 }} />),
  uv: (
    <>
      <rect x="8" y="19" width="32" height="10" rx="5" className="pa" />
      <path d="M14 12l2 4M24 10v5M34 12l-2 4M14 36l2-4M24 38v-5M34 36l-2-4" />
    </>
  ),
  "mineral-pot": (
    <>
      <path d="M12 14h24l-3 28H15z" className="pa" />
      <path d="M10 14h28" />
      <circle cx="19" cy="34" r="3" className="dot" />
      <circle cx="27" cy="35" r="2.5" className="dot" />
      <circle cx="23" cy="28" r="2.5" className="dot" />
    </>
  ),
  pump: (
    <>
      <rect x="6" y="18" width="22" height="16" rx="3" className="pa" />
      <path d="M10 18v16M14 18v16" style={{ opacity: 0.5 }} />
      <circle cx="35" cy="26" r="7" />
      <path d="M35 19v-6h7M42 26h4M8 38h24" />
    </>
  ),
  tank: (
    <>
      <rect x="13" y="10" width="22" height="32" rx="11" className="pa" />
      <path d="M24 4v6M20 4h8M13 26h22" />
    </>
  ),
  faucet: (
    <>
      <path d="M14 44V20a10 10 0 0 1 20 0v4" />
      <path d="M30 24h8" />
      <path d="M10 44h12" />
      <path d="M34 30c0 2-1.5 3.5-1.5 4.5a1.5 1.5 0 0 0 3 0c0-1-1.5-2.5-1.5-4.5z" className="pa" />
    </>
  ),
  // a plain tap, for the house's water; "faucet" is the RO faucet
  tap: (
    <>
      <path d="M6 15v14M6 22h22a8 8 0 0 1 8 8v3" />
      <path d="M17 22v-8M11 14h12" />
      <path d="M36 37c0 2-1.5 3.5-1.5 4.5a1.5 1.5 0 0 0 3 0c0-1-1.5-2.5-1.5-4.5z" className="pa" />
    </>
  ),
  "feed-valve": (
    <>
      <path d="M4 28h40M24 28v14" />
      <rect x="18" y="22" width="12" height="12" rx="2" className="pa" />
      <path d="M24 22v-8M16 14h16" />
    </>
  ),
  drain: (
    <>
      <path d="M10 6v18a8 8 0 0 0 8 8h4a8 8 0 0 1 8 8v4" />
      <path d="M18 6v14a4 4 0 0 0 4 4" style={{ opacity: 0.4 }} />
      <path d="M36 14c0 3-2 5-2 6.5a2 2 0 0 0 4 0c0-1.5-2-3.5-2-6.5z" className="pa" />
    </>
  ),
  plug: (
    <>
      <path d="M18 6v8M30 6v8" />
      <path d="M13 14h22v8a11 11 0 0 1-22 0z" className="pa" />
      <path d="M24 33v11" />
    </>
  ),
  "housing-10": (
    <>
      <rect x="12" y="6" width="24" height="7" rx="2" />
      <rect x="15" y="13" width="18" height="29" rx="5" className="pc" />
      <rect x="20" y="16" width="8" height="22" rx="3" className="pw" />
    </>
  ),
  "housing-bb20": (
    <>
      <rect x="10" y="4" width="28" height="8" rx="2" />
      <rect x="13" y="12" width="22" height="32" rx="6" className="pblue" />
      <path d="M4 8h6M38 8h6" />
    </>
  ),
  vessel: (
    <>
      <rect x="18" y="4" width="12" height="7" rx="2" />
      <rect x="14" y="11" width="20" height="33" rx="10" className="pblue" />
      <path d="M16 30h16" style={{ opacity: 0.5 }} />
    </>
  ),
  "brine-tank": (
    <>
      <rect x="11" y="10" width="26" height="34" rx="3" className="pa" />
      <path d="M9 10h30" />
      <path d="M15 34l4-4 4 4 4-4 4 4 2-2" style={{ strokeWidth: 1.5 }} />
    </>
  ),
  dosing: (
    <>
      <rect x="12" y="18" width="24" height="26" rx="3" className="pa" />
      <rect x="16" y="8" width="16" height="10" rx="2" />
      <circle cx="24" cy="13" r="2.5" />
      <path d="M32 12h8v14" />
    </>
  ),
  gauge: (
    <>
      <circle cx="24" cy="22" r="15" className="pa" />
      <path d="M24 22l7-7" />
      <path d="M14 22h2M32 22h2M24 12v2" />
      <path d="M24 37v7" />
    </>
  ),
  valve: (
    <>
      <path d="M4 30h40" />
      <rect x="16" y="24" width="16" height="12" rx="3" className="pa" />
      <path d="M24 24v-8M24 16l14-4" />
    </>
  ),
  ozone: (
    <>
      <rect x="8" y="10" width="32" height="28" rx="4" className="pa" />
      <text x="24" y="29" textAnchor="middle" fontSize="13" fontWeight="800" stroke="none" fill="currentColor">
        O₃
      </text>
    </>
  ),
  check: (
    <>
      <rect x="10" y="8" width="28" height="36" rx="3" className="pa" />
      <path d="M18 5h12v6H18z" />
      <path d="M17 28l5 5 9-11" />
    </>
  ),
  grit: (
    <>
      <path d="M10 30l5-4 5 3-1 6-6 1z" className="pb" />
      <path d="M24 20l6-2 4 4-3 5-6-1z" className="pa" />
      <path d="M28 34l5-2 4 3-2 5-5 0z" className="pb" />
      <circle cx="18" cy="16" r="2" className="dot" />
      <circle cx="38" cy="14" r="1.5" className="dot" />
    </>
  ),
  drop: <path d="M24 6c0 8-12 16-12 25a12 12 0 0 0 24 0c0-9-12-17-12-25z" className="pa" />,
  microbe: (
    <>
      <ellipse cx="24" cy="24" rx="13" ry="9" className="pa" />
      <path d="M11 24H6M37 24h5M17 15l-3-5M31 15l3-5M17 33l-3 5M31 33l3 5" />
      <circle cx="20" cy="22" r="1.6" className="dot" />
      <circle cx="28" cy="26" r="1.6" className="dot" />
    </>
  ),
  calendar: (
    <>
      <rect x="8" y="10" width="32" height="32" rx="3" className="pa" />
      <path d="M8 18h32M16 6v8M32 6v8" />
      <path d="M15 26h4M22 26h4M29 26h4M15 33h4M22 33h4" style={{ strokeWidth: 2.5 }} />
    </>
  ),
  meter: (
    <>
      <rect x="15" y="4" width="18" height="30" rx="4" className="pa" />
      <rect x="19" y="9" width="10" height="7" rx="1" />
      <path d="M21 34v10M27 34v10" />
    </>
  ),
  pack: (
    <>
      <path d="M8 16l16-8 16 8v18l-16 8-16-8z" className="pa" />
      <path d="M8 16l16 8 16-8M24 24v18" />
    </>
  ),
  cap: (
    <>
      <rect x="12" y="16" width="24" height="16" rx="3" className="pa" />
      <path d="M15 16v16M19 16v16M23 16v16M27 16v16M31 16v16" style={{ strokeWidth: 1.2, opacity: 0.6 }} />
      <path d="M10 32h28" />
    </>
  ),
  container: (
    <>
      <path d="M17 6h14v6H17z" />
      <rect x="9" y="12" width="30" height="32" rx="5" className="pa" />
      <path d="M14 20h20" />
      <path d="M33 4h5v8" />
    </>
  ),
  union: (
    <>
      <path d="M4 24h10M34 24h10" />
      <rect x="14" y="17" width="20" height="14" rx="4" className="pa" />
      <path d="M20 17v14M28 17v14" style={{ opacity: 0.5 }} />
    </>
  ),
  elbow: (
    <>
      <path d="M8 34h10M30 8v10" />
      <path d="M18 27h6a6 6 0 0 0 6-6v-3h6v3a12 12 0 0 1-12 12h-6z" className="pa" />
    </>
  ),
  tee: (
    <>
      <path d="M4 22h8M36 22h8M24 30v14" />
      <path d="M12 16h24v12H30v2h-12v-2h-6z" className="pa" />
    </>
  ),
  tape: (
    <>
      <circle cx="24" cy="24" r="16" className="pa" />
      <circle cx="24" cy="24" r="7" />
      <path d="M38 30l6 10" />
    </>
  ),
  restrictor: (
    <>
      <path d="M4 24h10M34 24h10" />
      <rect x="14" y="19" width="20" height="10" rx="5" className="pa" />
      <path d="M20 24h8" style={{ strokeWidth: 3 }} />
    </>
  ),
  tubing: (
    <>
      <path d="M6 30c8 0 8-12 18-12s10 12 18 12" style={{ strokeWidth: 7, opacity: 0.25 }} />
      <path d="M6 30c8 0 8-12 18-12s10 12 18 12" />
      <circle cx="6" cy="30" r="2.5" className="dot" />
      <circle cx="42" cy="30" r="2.5" className="dot" />
    </>
  ),
  "check-valve": (
    <>
      <path d="M4 24h8M36 24h8" />
      <rect x="12" y="16" width="24" height="16" rx="5" className="pa" />
      <path d="M19 24h10M25 20l4 4-4 4" />
    </>
  ),
};

export function PartIcon({ id, size = 44 }: { id: NinjaIcon; size?: number }) {
  const sp = TOKEN_SPRITES[id];
  const [broken, setBroken] = useState(false);
  if (sp && !broken)
    return (
      <img
        className="part-img"
        src={sp.small}
        srcSet={`${sp.small} 256w, ${sp.src} 512w`}
        sizes={`${Math.round(size * 1.35)}px`}
        width={Math.round(size * 1.35)}
        height={Math.round(size * 1.35)}
        alt=""
        draggable={false}
        onError={() => setBroken(true)}
      />
    );
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} className="part-ic" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {P[id]}
    </svg>
  );
}
