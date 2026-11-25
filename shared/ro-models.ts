// The 3D systems a case-game decision can show ("```quiz" with "model:"), and their parts. An option names the part it
// stands for, "{tank-valve} Tank shut-off valve", so tapping that part in 3D picks that option. The parts and their
// names follow FND 103·1 (the stages) and TEC 201·3 (the fittings); the layout is drawn in
// academy/web/src/arcade/three/ and is checked by Puriflow's technicians (a technician and Inesu) against a real install.

export type ModelPart = { id: string; label: string };
export type InspectModel = { id: string; title: string; parts: ModelPart[] };

export const INSPECT_MODELS: Record<string, InspectModel> = {
  "under-sink-ro-5": {
    id: "under-sink-ro-5",
    title: "A 5-stage under-sink RO system",
    parts: [
      { id: "feed-valve", label: "Feed water shut-off valve" },
      { id: "feed-adapter", label: "Feed water adapter" },
      { id: "pp", label: "PP sediment filter" },
      { id: "gac", label: "GAC granular carbon" },
      { id: "cto", label: "CTO carbon block" },
      { id: "membrane", label: "RO membrane" },
      { id: "flow-restrictor", label: "Flow restrictor" },
      { id: "drain-saddle", label: "Drain saddle" },
      { id: "check-valve", label: "Check valve" },
      { id: "tank", label: "Pressure storage tank" },
      { id: "tank-valve", label: "Tank shut-off valve" },
      { id: "t33", label: "Post-carbon (GAC-T33)" },
      { id: "faucet", label: "RO faucet" },
    ],
  },
};

export const inspectModel = (id: string | null | undefined) => (id ? (INSPECT_MODELS[id] ?? null) : null);

/** "{tank-valve} Tank shut-off valve" → { part: "tank-valve", label: "Tank shut-off valve" }; a plain option → part null. */
export function partOption(text: string): { part: string | null; label: string } {
  const m = /^\{([a-z0-9-]+)\}\s+(.+)$/.exec(text.trim());
  return m ? { part: m[1]!, label: m[2]! } : { part: null, label: text };
}

/** What a decision shows in 3D: a part that drips (a leak), or a housing gone brown (a full sediment filter). */
export type InspectScene = { leak: string | null; dirty: string | null };
