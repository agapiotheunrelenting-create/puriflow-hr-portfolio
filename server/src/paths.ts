import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Works both from source (server/src) and from the build (dist/server/src).
const here = path.dirname(fileURLToPath(import.meta.url));

function findRoot(start: string) {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, "package.json")) && fs.existsSync(path.join(dir, "content"))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}

export const repoRoot = findRoot(here);
export const repoPath = (...p: string[]) => path.join(repoRoot, ...p);
