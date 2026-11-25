import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ENDED_TEXT, PageSession, takeUpdateReload } from "@shared/web/page-session";
import { THEME_IDS, type ThemeId } from "@shared/academy-themes";
import { api, type Me } from "./api";

type Session = {
  me: Me | null;
  loading: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  hrUrl: string | null;
  /** Why this page was last signed out, for the welcome and sign-in screens ("" when there's nothing to say). */
  notice: string;
};

const Ctx = createContext<Session>({ me: null, loading: true, refresh: async () => {}, signOut: async () => {}, hrUrl: null, notice: "" });

// One per page. The sign-in lives in this page's memory, as in Puriflow Ops (see shared/web/page-session.ts).
export const APP_NAME = "puriflow-academy";
const tabs = new PageSession(APP_NAME);
/** This page is the app's own Reload into a new version (read once, as the page opens): the learner stays signed in. */
export const reloadedForUpdate = takeUpdateReload(APP_NAME);

// Where the page was opened (a refresh mid-lesson), so signing in again goes back there rather than to Home.
const SIGNED_IN_PLACES = /^\/(learn|lesson|arcade|me)(\/|$)/;
let returnTo: string | null =
  typeof location !== "undefined" && SIGNED_IN_PLACES.test(location.pathname) ? location.pathname + location.search : null;
/** The place to go after signing in, once. */
export function takeReturnTo() {
  const to = returnTo;
  returnTo = null;
  return to;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [hrUrl, setHrUrl] = useState<string | null>(null);
  const [idleMinutes, setIdleMinutes] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const signedIn = useRef(false);
  signedIn.current = !!me;

  // after signing in, signing up or a new PIN on this page
  const refresh = useCallback(async () => {
    try {
      const r = await api.get<{ learner: Me | null; hrUrl: string | null; idleMinutes?: number }>("/api/me");
      setMe(r.learner);
      setHrUrl(r.hrUrl);
      // the learner's own look; one chosen on this device before it was kept with the learner is saved now
      if (r.learner?.theme) applyTheme(r.learner.theme);
      else if (r.learner && readTheme() !== "auto") void api.put("/api/me/profile", { theme: readTheme() }).catch(() => {});
      setIdleMinutes(r.idleMinutes);
      if (r.learner) setNotice("");
    } catch {
      // offline: keep whoever was signed in on this page
    } finally {
      setLoading(false);
    }
  }, []);

  /** Signed out on this page only (the server has already ended the session, or it now belongs to someone else). */
  const endHere = useCallback((why: string) => {
    tabs.stop();
    setMe(null);
    setNotice(why);
  }, []);

  const signOut = useCallback(async () => {
    await api.post("/api/auth/logout").catch(() => {});
    tabs.signedOut("You signed out in another tab.");
    setNotice("");
    setMe(null);
  }, []);

  useEffect(() => {
    // Opening the app (a refresh, a new tab, reopening the browser or the installed app) never picks up an earlier
    // sign-in. A session the browser carried over is ended on the server too, unless another open tab is using it.
    // The one exception is the app's own Reload into a new version, which carries on as the learner was.
    let alive = true;
    void (async () => {
      if (reloadedForUpdate) return void (await refresh());
      if (!(await tabs.otherTabSignedIn())) await api.post("/api/auth/logout").catch(() => {});
      if (alive) setLoading(false);
    })();
    const out = () => {
      if (signedIn.current) endHere(ENDED_TEXT);
    };
    window.addEventListener("pa:signed-out", out);
    return () => {
      alive = false;
      window.removeEventListener("pa:signed-out", out);
    };
  }, [endHere]);

  // Signed in: the other tabs are told, and the inactivity clock runs (taps, keys, scrolling while reading).
  const myId = me?.academyNumber ?? null;
  useEffect(() => {
    if (myId === null) return;
    tabs.onEnded = endHere;
    tabs.start(myId, {
      idleMinutes,
      onIdle: (why) => {
        void api.post("/api/auth/logout").catch(() => {});
        tabs.signedOut(why);
        endHere(why);
      },
      // reading a long lesson saves nothing: keep the server's clock in step, and notice if it has ended
      ping: () => {
        api.get<{ learner: Me | null }>("/api/me").then((r) => !r.learner && endHere(ENDED_TEXT), () => {});
      },
    });
    return () => tabs.stop();
  }, [myId, idleMinutes, endHere]);

  return <Ctx.Provider value={{ me, loading, refresh, signOut, hrUrl, notice }}>{children}</Ctx.Provider>;
}

export const useSession = () => useContext(Ctx);

// ---- theme: one of the six looks, or "auto" (Clear Water by day, Midnight Tide at night, as the phone is set) ----
// Kept with the learner (it follows them to any phone) and on this device, so the sign-in screen opens in it too.
export type ThemeChoice = ThemeId | "auto";
const KEY = "pa:theme";
// the looks before 13 Oct 2026
const OLD: Record<string, ThemeId> = { light: "clear", dark: "midnight", deep: "tech" };
export const isThemeChoice = (v: unknown): v is ThemeChoice => v === "auto" || (THEME_IDS as readonly unknown[]).includes(v);

export function readTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    const t = v && (OLD[v] ?? v);
    return isThemeChoice(t) ? t : "auto";
  } catch {
    return "auto";
  }
}

export function applyTheme(t: ThemeChoice) {
  const root = document.documentElement;
  if (t === "auto") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", t);
  // the phone's own bar (Android, installed app) takes the page colour
  const bar = document.querySelector('meta[name="theme-color"]');
  const bg = getComputedStyle(root).getPropertyValue("--bar").trim();
  if (bar && bg) bar.setAttribute("content", bg);
  try {
    if (t === "auto") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, t);
  } catch {
    /* private browsing: the choice lasts this visit */
  }
}

/** Saves the learner's look (and shows it straight away). */
export async function saveTheme(t: ThemeChoice) {
  applyTheme(t);
  await api.put("/api/me/profile", { theme: t });
}
