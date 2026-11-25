// Water Ninja (game 3, package 16 G03): each wave names a rule, and the tokens float in; slice every one that fits and
// leave the rest. A stage file is a case-game file whose options start with the token's picture: "{cartridge-pp} PP
// sediment filter :: why". The pictures are drawn in academy/web/src/arcade/parts.tsx.
export const NINJA_ICONS = [
  "bottle-20", "bottle-small", "dispenser-top", "dispenser-bottom", "dispenser-counter",
  "swatch-black", "swatch-white", "swatch-gold", "swatch-silver", "swatch-blue", "swatch-marble",
  "cartridge-pp", "cartridge-cto", "cartridge-gac", "membrane", "inline", "remineraliser", "alkaline", "nano-silver",
  "uv", "mineral-pot", "pump", "tank", "faucet", "tap", "feed-valve", "drain", "plug", "housing-10", "housing-bb20",
  "vessel", "brine-tank", "dosing", "gauge", "valve", "ozone", "check", "grit", "drop", "microbe", "calendar", "meter", "pack",
  "cap", "container", "union", "elbow", "tee", "tape", "restrictor", "check-valve", "tubing",
] as const;
export type NinjaIcon = (typeof NINJA_ICONS)[number];

/** "{cartridge-pp} PP sediment filter" → its picture and its label; null when it doesn't start with a known picture. */
export function ninjaToken(text: string): { icon: NinjaIcon; label: string } | null {
  const m = /^\{([a-z0-9-]+)\}\s+(.+)$/.exec(text.trim());
  if (!m || !(NINJA_ICONS as readonly string[]).includes(m[1]!)) return null;
  return { icon: m[1] as NinjaIcon, label: m[2]! };
}
