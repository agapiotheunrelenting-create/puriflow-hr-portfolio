// The page someone was on, so signing in again after an inactivity sign-out (or a closed browser, or the installed
// app reopened) takes them back to it (the owner, 25 Oct 2026). Kept per login on this browser; signing out yourself
// forgets it.

/** Beside the app's other keys on this browser (APP_NAME in update.ts). */
const KEY = "puriflow-hr:last-page";
/** As long as a session can last: older than this, start from the dashboard. */
const KEEP_MS = 12 * 3600_000;

type Saved = { id: number; path: string; at: number };

export function rememberPage(id: number, path: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ id, path, at: Date.now() } satisfies Saved));
  } catch {
    /* private browsing: nothing to come back to */
  }
}

export function forgetPage() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing kept */
  }
}

/** Where this login was last, if it was recently and somewhere other than the dashboard. */
export function pageToReturnTo(id: number, now = Date.now()): string | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    if (!s || s.id !== id || typeof s.path !== "string" || !s.path.startsWith("/") || s.path.startsWith("//")) return null;
    if (now - s.at > KEEP_MS) return null;
    return isStart(s.path) ? null : s.path;
  } catch {
    return null;
  }
}

/** The dashboard as the app opens it (the installed app adds ?source=pwa). */
export const isStart = (path: string) => /^\/(\?source=pwa)?(#.*)?$/.test(path);
