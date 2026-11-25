// The Puriflow Ops sign-in rule, for Puriflow HR and the Academy (the owner, 12 Oct 2026: "If they restart the browser,
// they get kicked out. Please enforce that rule as well."). As in Ops:
//  · the sign-in lives in the page's memory: a refresh, a new tab, closing the browser or reopening the installed app
//    means signing in again;
//  · a stretch with no clicks, keys, scrolling or touches signs you out, on every open tab of the app at once;
//  · signing out ends the session on the server, not only on the screen.
// The servers hold the same line on their own (a cookie that ends with the browser, a session refused once nobody has
// used it for the idle time, and none longer than 12 hours), so this page is not the only guard.
// Browser-only: kept out of the servers' builds (see their tsconfig "exclude").

type Msg = { t: "ask" } | { t: "here" } | { t: "in"; id: string } | { t: "out"; why: string } | { t: "idle"; id: string; minutes: number };

/** Minutes without activity before signing out, unless the server says otherwise. */
export const IDLE_MINUTES = 30;
/** "30 minutes", "1 hour", "2 hours". */
export const minutesText = (m: number) => (m >= 60 && m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : `${m} minutes`);
export const idleText = (minutes: number) => `You were signed out after ${minutesText(minutes)} without activity.`;
/** The minutes in a sign-out notice made by idleText, or null for any other notice. */
export const idleNoticeMinutes = (text: string) => {
  const m = /^You were signed out after (\d+) (minutes|hours?) without activity\.$/.exec(text);
  return m ? Number(m[1]) * (m[2] === "minutes" ? 1 : 60) : null;
};
export const ENDED_TEXT = "Your session has ended. Please sign in again.";

const ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;
/** While someone is active but nothing is being saved (reading a long lesson), the server is told this often. */
const PING_EVERY_MS = 4 * 60_000;
const CHECK_EVERY_MS = 20_000;

export class PageSession {
  private ch: BroadcastChannel | null = null;
  private who: string | null = null;
  private answer: (() => void) | null = null;
  private last = Date.now();
  private written = 0;
  private pinged = 0;
  private unwatch: (() => void) | null = null;
  private minutes = IDLE_MINUTES;
  /** This page was signed out from elsewhere: another tab signed out, or someone else signed in on this browser. */
  onEnded: (why: string) => void = () => {};

  constructor(private readonly name: string) {
    try {
      this.ch = new BroadcastChannel(name);
      this.ch.onmessage = (e: MessageEvent) => this.heard(e.data as Msg);
    } catch {
      this.ch = null; // no BroadcastChannel: every page counts as the only one
    }
  }

  private get key() {
    return `${this.name}:active-at`;
  }

  private heard(m: Msg) {
    if (!m || typeof m !== "object") return;
    if (m.t === "ask") {
      if (this.who) this.ch?.postMessage({ t: "here" } satisfies Msg);
      return;
    }
    if (m.t === "here") {
      this.answer?.();
      return;
    }
    if (!this.who) return;
    // the same person changed their sign-out time in another tab: this tab keeps the same time
    if (m.t === "idle") {
      if (m.id === this.who && m.minutes > 0) this.minutes = m.minutes;
      return;
    }
    // the cookie is the browser's, not the tab's: after someone else signs in, this tab would act as them
    if (m.t === "in" && m.id !== this.who) this.ended("Someone else signed in on this browser, so you were signed out here.");
    else if (m.t === "out") this.ended(m.why);
  }

  private ended(why: string) {
    this.stop();
    this.onEnded(why);
  }

  /** On opening the page: is another tab of this app signed in? No answer within the wait means no. */
  otherTabSignedIn(waitMs = 300): Promise<boolean> {
    const ch = this.ch;
    if (!ch) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.answer = null;
        resolve(false);
      }, waitMs);
      this.answer = () => {
        clearTimeout(timer);
        this.answer = null;
        resolve(true);
      };
      ch.postMessage({ t: "ask" } satisfies Msg);
    });
  }

  /** Signed in on this page: tell the other tabs, and start the inactivity clock. */
  start(id: string, opts: { idleMinutes?: number; onIdle: (why: string) => void; ping: () => void }) {
    this.stop();
    this.who = id;
    this.ch?.postMessage({ t: "in", id } satisfies Msg);
    this.touch(true);
    this.pinged = Date.now();
    this.minutes = opts.idleMinutes && opts.idleMinutes > 0 ? opts.idleMinutes : IDLE_MINUTES;
    // the newest page has the person's newest choice; the others follow it
    this.ch?.postMessage({ t: "idle", id, minutes: this.minutes } satisfies Msg);
    const bump = () => this.touch();
    const check = () => {
      const idle = Date.now() - this.lastActive();
      if (idle >= this.minutes * 60_000) {
        const minutes = this.minutes;
        this.stop();
        opts.onIdle(idleText(minutes));
        return;
      }
      if (idle < PING_EVERY_MS && Date.now() - this.pinged >= PING_EVERY_MS) {
        this.pinged = Date.now();
        opts.ping();
      }
    };
    // a laptop woken from sleep: timers were paused, so look the moment the page is seen again
    const seen = () => {
      if (!document.hidden) check();
    };
    for (const e of ACTIVITY) window.addEventListener(e, bump, { passive: true, capture: true });
    document.addEventListener("visibilitychange", seen);
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    this.unwatch = () => {
      for (const e of ACTIVITY) window.removeEventListener(e, bump, { capture: true });
      document.removeEventListener("visibilitychange", seen);
      window.clearInterval(timer);
    };
  }

  /** Signed out on this page. With a reason, the other tabs are signed out too (the session they share has ended). */
  signedOut(why?: string) {
    const was = this.who;
    this.stop();
    if (was && why) this.ch?.postMessage({ t: "out", why } satisfies Msg);
  }

  stop() {
    this.who = null;
    this.unwatch?.();
    this.unwatch = null;
  }

  // Activity is shared by the app's tabs (a timestamp, nothing else), so working in one tab keeps the others in.
  private touch(now = false) {
    const t = Date.now();
    this.last = t;
    if (!now && t - this.written < 10_000) return;
    this.written = t;
    try {
      localStorage.setItem(this.key, String(t));
    } catch {
      /* private browsing: this tab's own clock still counts */
    }
  }

  private lastActive() {
    let shared = 0;
    try {
      shared = Number(localStorage.getItem(this.key)) || 0;
    } catch {
      shared = 0;
    }
    return Math.max(this.last, shared);
  }
}

// A release while a page is open: the page's own files have been replaced, so the next screen it opens can't load.
// Reloading picks up the new version. That reload is the app's, not the person's, so it keeps them signed in: a mark
// left in this tab only, used once and only within 30 seconds. A second one within a minute isn't made by itself, so a
// page that keeps failing can't keep reloading.
const updateKey = (name: string) => `${name}:update-reload`;
const UPDATE_GRACE_MS = 30_000;
const UPDATE_AGAIN_MS = 60_000;

/** Reloads for a new version (false when it can't, or when it just did and `asked` is false). */
export function reloadForUpdate(name: string, asked = false): boolean {
  try {
    const last = Number(sessionStorage.getItem(`${updateKey(name)}:last`)) || 0;
    if (!asked && Date.now() - last < UPDATE_AGAIN_MS) return false;
    sessionStorage.setItem(updateKey(name), String(Date.now()));
    sessionStorage.setItem(`${updateKey(name)}:last`, String(Date.now()));
  } catch {
    return false;
  }
  location.reload();
  return true;
}

/** On opening the page: was this the app's own reload for a new version? (Used up by asking.) */
export function takeUpdateReload(name: string): boolean {
  try {
    const at = Number(sessionStorage.getItem(updateKey(name))) || 0;
    sessionStorage.removeItem(updateKey(name));
    return at > 0 && Date.now() - at < UPDATE_GRACE_MS;
  } catch {
    return false;
  }
}

/** A screen's file failed to load (Chrome, Firefox, Safari and Vite word it differently). */
export const isLoadFailure = (e: unknown) =>
  /dynamically imported module|Importing a module script failed|Unable to preload CSS|module script|Loading (CSS )?chunk/i.test(String((e as Error)?.message ?? e));

/** Has a new version been released since this page loaded? Compares the page's own app file with the server's. */
export async function newVersionOut(): Promise<boolean> {
  const entry = (html: string) => /<script[^>]*type="module"[^>]*src="([^"]+)"/.exec(html)?.[1] ?? null;
  const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src") ?? null;
  try {
    const r = await fetch("/", { cache: "no-store", credentials: "same-origin" });
    if (!r.ok) return false;
    const theirs = entry(await r.text());
    return !!mine && !!theirs && mine !== theirs;
  } catch {
    return false;
  }
}
