import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ENDED_TEXT, PageSession, takeUpdateReload } from "@shared/web/page-session";
import { api } from "./api";
import { forgetPage } from "./lastPage";
import { applyTheme, storedTheme, type Theme } from "./ui";
import { APP_NAME } from "./update";

export type Me = {
  id: number;
  email: string;
  name: string;
  role: string;
  roleLabel: string;
  /** The owner's own login (changes how protected details are kept). */
  owner?: boolean;
  theme: Theme;
  must_change_password: boolean;
  /** Without "sensitive" while protected details are locked. */
  caps: string[];
  /** Protected details (ID, tax, bank, address): may this person unlock them, and until when they are unlocked. */
  protected?: { mayUnlock: boolean; unlockedUntil: string | null; minutes: number | null };
  /** Minutes without a click or a key before this page signs out. */
  idleMinutes?: number;
  /** Their sign-out time: what's used, what they chose (null: the default), the choices and the longest allowed. */
  signOut?: { minutes: number; mine: number | null; choices: number[]; max: number };
};

type AuthState = {
  me: Me | null;
  loading: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  can: (cap: string) => boolean;
  setTheme: (t: Theme) => void;
  theme: Theme;
  /** Why this page was last signed out, for the sign-in screen ("" when there's nothing to say). */
  notice: string;
};

const Ctx = createContext<AuthState>(null as unknown as AuthState);
export const useAuth = () => useContext(Ctx);

// One per page. The sign-in lives in this page's memory, as in Puriflow Ops (see shared/web/page-session.ts).
const tabs = new PageSession(APP_NAME);
/** This page is the app's own reload into a new version (read once, as the page opens). */
const updateReload = takeUpdateReload(APP_NAME);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [theme, setThemeState] = useState<Theme>(storedTheme());
  const signedIn = useRef(false);
  signedIn.current = !!me;

  const refresh = useCallback(async () => {
    try {
      const r = await api.get<{ user: Me | null }>("/api/auth/me");
      setMe(r.user);
      if (r.user) {
        setNotice("");
        setThemeState(r.user.theme);
        applyTheme(r.user.theme);
      }
    } catch {
      setMe(null);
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

  useEffect(() => {
    applyTheme(theme);
    // Opening the page (a refresh, a new tab, a reopened browser) never picks up an earlier sign-in. A session the
    // browser carried over is ended on the server too, unless another open tab of HR is using it. The one exception
    // is the app's own reload into a new version (update.ts), which carries on as the person was.
    let alive = true;
    void (async () => {
      if (updateReload) return void (await refresh());
      if (!(await tabs.otherTabSignedIn())) await api.post("/api/auth/logout").catch(() => {});
      if (alive) setLoading(false);
    })();
    // a request refused for want of a session: the server ended it (deactivated, password changed elsewhere, unused)
    const onUnauth = () => {
      if (signedIn.current) endHere(ENDED_TEXT);
    };
    window.addEventListener("phr:unauthorised", onUnauth);
    return () => {
      alive = false;
      window.removeEventListener("phr:unauthorised", onUnauth);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Signed in: the other tabs are told, and the inactivity clock runs (pointer, keys, scrolling, touches).
  const myId = me?.id ?? null;
  const idleMinutes = me?.idleMinutes;
  useEffect(() => {
    if (myId === null) return;
    tabs.onEnded = endHere;
    tabs.start(String(myId), {
      idleMinutes,
      onIdle: (why) => {
        void api.post("/api/auth/logout").catch(() => {});
        tabs.signedOut(why);
        endHere(why);
      },
      // someone is working without saving anything: keep the server's clock in step, and notice if it has ended
      ping: () => {
        api.get<{ user: Me | null }>("/api/auth/me").then((r) => !r.user && endHere(ENDED_TEXT), () => {});
      },
    });
    return () => tabs.stop();
  }, [myId, idleMinutes, endHere]);

  const logout = async () => {
    // signing out yourself starts the next sign-in from the dashboard
    forgetPage();
    await api.post("/api/auth/logout").catch(() => {});
    tabs.signedOut("You signed out in another tab.");
    setNotice("");
    setMe(null);
  };

  const setTheme = (t: Theme) => {
    setThemeState(t);
    applyTheme(t);
    if (me) api.put("/api/auth/theme", { theme: t }).catch(() => {});
  };

  return (
    <Ctx.Provider value={{ me, loading, refresh, logout, can: (c) => !!me?.caps.includes(c), theme, setTheme, notice }}>{children}</Ctx.Provider>
  );
}
