// The case games' stages, loaded from content/academy/games/<game>/*.md at start (like the lessons). A stage file that
// doesn't parse, makes a claim or names a price is left out and reported; it never reaches a phone.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gameById, isStageGame, tierOf } from "../../../shared/arcade-games.js";
import { ninjaToken } from "../../../shared/water-ninja.js";
import { caseProblems, parseCaseStage, type CaseStage } from "../../../shared/case-game.js";
import type { Tier } from "../../../shared/pipe-master.js";
import { repoPath } from "../../../server/src/paths.js";

export const GAMES_DIR = repoPath("content/academy/games");
export type LoadedStage = CaseStage & { version: number; tier: Tier };

export function loadCaseGames(dir = GAMES_DIR) {
  const games = new Map<string, LoadedStage[]>();
  const problems: string[] = [];
  if (!fs.existsSync(dir)) return { games, problems };
  for (const sub of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!sub.isDirectory()) continue;
    const info = gameById(sub.name);
    if (!info || !isStageGame(info.engine)) {
      problems.push(`${sub.name}/: not a case game or Water Ninja in shared/arcade-games.ts`);
      continue;
    }
    const stages: LoadedStage[] = [];
    for (const f of fs.readdirSync(path.join(dir, sub.name)).filter((x) => x.endsWith(".md")).sort()) {
      const rel = `${sub.name}/${f}`;
      try {
        const text = fs.readFileSync(path.join(dir, rel), "utf8");
        const st = parseCaseStage(rel, text);
        if (st.game !== sub.name) throw new Error(`${rel}: game "${st.game}" belongs in ${st.game}/`);
        const bad = caseProblems(st);
        if (info.engine === "ninja")
          st.steps.forEach((w, i) => {
            if (w.kind !== "choice") bad.push(`wave ${i + 1}: Water Ninja waves are \`\`\`quiz blocks`);
            if (w.options.length < 3) bad.push(`wave ${i + 1}: at least 3 tokens`);
            for (const o of w.options) if (!ninjaToken(o.text)) bad.push(`wave ${i + 1}: "${o.text}" needs a known picture first, like {cartridge-pp}`);
          });
        if (bad.length) throw new Error(`${rel}: ${bad.join("; ")}`);
        const version = parseInt(crypto.createHash("sha256").update(text).digest("hex").slice(0, 7), 16);
        stages.push({ ...st, version, tier: tierOf(st.n) });
      } catch (e) {
        problems.push((e as Error).message);
      }
    }
    stages.sort((a, b) => a.n - b.n);
    // stages open in order, so they must run 1, 2, 3… with none missing
    const upTo = stages.findIndex((s, i) => s.n !== i + 1);
    if (upTo >= 0) {
      problems.push(`${sub.name}/: stage ${upTo + 1} is missing or repeated; stages from there are left out`);
      stages.length = upTo;
    }
    if (stages.length) games.set(sub.name, stages);
  }
  return { games, problems };
}

let cache: Map<string, LoadedStage[]> | null = null;
export function caseGames() {
  if (!cache) {
    const { games, problems } = loadCaseGames();
    for (const p of problems) console.error(`Case game: ${p}`);
    cache = games;
  }
  return cache;
}
export const caseStage = (game: string, n: number) => caseGames().get(game)?.find((s) => s.n === n) ?? null;
