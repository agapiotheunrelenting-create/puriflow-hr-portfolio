import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { BookOpen, Gamepad2, Home as HomeIcon, Library, RefreshCw, Search as SearchIcon, ShieldCheck, UserRound } from "lucide-react";
import { newVersionOut, reloadForUpdate } from "@shared/web/page-session";
import { APP_NAME, SessionProvider, useSession } from "./session";
import { Avatar, Mark, Spinner } from "./ui";
import { ForgotPin, SignIn, SignUp, Welcome } from "./pages/Gate";
import { Onboarding } from "./pages/Onboarding";
import { unlockVoice } from "./elara";
import { Undertaking } from "./pages/Undertaking";
import { Home } from "./pages/Home";
import { Learn } from "./pages/Learn";
import { Arcade } from "./pages/Arcade";
import { Me } from "./pages/Me";
import { Resources } from "./pages/Resources";
import { Search } from "./pages/Search";
import { Themes } from "./pages/Themes";
import { Section } from "./pages/Section";
import { Lesson } from "./pages/Lesson";
import { Daily } from "./pages/Daily";
import { PipeGame, PipeStages } from "./pages/PipeMaster";
import { CasePlay, CaseStages } from "./pages/CaseGame";
import { QuizPlay } from "./pages/QuizArena";
import { NinjaPlay } from "./pages/WaterNinja";
import { ReviewApp } from "./review/Review";
import { SeasonMenuFoot, SeasonMenuTop, useChristmas } from "./season";

const NAV = [
  { to: "/", label: "Home", icon: HomeIcon, end: true },
  { to: "/learn", label: "Learn", icon: BookOpen },
  { to: "/arcade", label: "Arcade", icon: Gamepad2 },
  { to: "/resources", label: "Resources", icon: Library },
  { to: "/me", label: "Me", icon: UserRound },
];

const TITLES: Record<string, string> = { "/": "Home", "/learn": "Learn", "/arcade": "Puriflow Arcade", "/arcade/pipe-master": "Puriflow Arcade", "/daily": "Daily 3", "/resources": "Resources", "/me": "Me", "/me/theme": "Theme", "/search": "Search" };
/**
 * Reload (as in Puriflow HR, owner 18 Oct 2026): the latest release, without signing out. A browser refresh still
 * signs out; this is the app's own reload (shared/web/page-session.ts). A dot shows when a new release is out.
 */
function ReloadButton() {
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    let alive = true;
    const look = () => void newVersionOut().then((out) => alive && setFresh(out));
    const timer = setInterval(look, 5 * 60_000);
    const onVisible = () => !document.hidden && look();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const label = fresh ? "Reload: a new version is ready" : "Reload";
  return (
    <button type="button" className={`icon-btn reload-btn${fresh ? " fresh" : ""}`} onClick={() => reloadForUpdate(APP_NAME, true)} aria-label={label} title={label}>
      <RefreshCw size={19} aria-hidden="true" />
      {fresh && <span className="reload-dot" aria-hidden="true" />}
    </button>
  );
}

const titleFor = (path: string) => TITLES[path] ?? (path.startsWith("/learn/") ? "Learn" : path.startsWith("/arcade/") ? "Puriflow Arcade" : "Academy");

function SignedIn() {
  const { me } = useSession();
  const loc = useLocation();
  const [tour, setTour] = useState(false);
  const xmas = useChristmas();
  const menu = useRef<HTMLElement>(null);
  // the welcome tour opens by itself at a learner's first sign-in; after that it's under Me (the owner watches the
  // whole of it from the lesson review: owner, 19 Oct 2026)
  const opened = useRef(false);
  useEffect(() => {
    if (!me || opened.current) return;
    opened.current = true;
    if (me.onboarding === null) setTour(true);
  }, [me]);
  // a new screen starts at the top; before the screen's own effects, so one that scrolls to a part of itself (a
  // milestone, a lesson heading) isn't undone
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [loc.pathname]);
  if (!me) return null;
  // nothing opens until the confidentiality undertaking is signed (after the welcome tour)
  // (the undertaking sits behind the welcome, so Elara's ripples open onto it)
  if (!me.confidentiality.signedAt)
    return (
      <>
        <Undertaking />
        {tour && <Onboarding replay={me.onboarding !== null} onClose={() => setTour(false)} />}
      </>
    );
  // a lesson and a game get the whole screen: their own bar with the way back, no tabs
  if (loc.pathname.startsWith("/lesson/") || /^\/arcade\/[a-z-]+\/\d+$/.test(loc.pathname))
    return (
      <Routes>
        <Route path="/lesson/:id" element={<Lesson />} />
        <Route path="/arcade/pipe-master/:n" element={<PipeGame />} />
        <Route path="/arcade/quiz-arena/:n" element={<QuizPlay />} />
        <Route path="/arcade/water-ninja/:n" element={<NinjaPlay />} />
        <Route path="/arcade/:game/:n" element={<CasePlay />} />
      </Routes>
    );

  return (
    <div className="app">
      <nav ref={menu} className="sidebar" aria-label="Main">
        {xmas && <SeasonMenuTop />}
        <div className="brand">
          <Mark size={36} />
          <div>
            Puriflow Academy<small>{me.track.title}</small>
          </div>
        </div>
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end}>
            <n.icon size={20} /> {n.label}
          </NavLink>
        ))}
        {xmas && <SeasonMenuFoot menu={menu} />}
      </nav>
      <div>
        <header className="topbar">
          <span className="mobile-only">
            <Mark size={30} />
          </span>
          <span className="title grow">{titleFor(loc.pathname)}</span>
          <span className="practice" title="Nothing you do here changes Puriflow Ops, the Driver App or customer accounts">
            <ShieldCheck size={14} /> Practice space
          </span>
          {loc.pathname !== "/search" && (
            <NavLink to="/search" className="top-search" aria-label="Search">
              <SearchIcon size={20} />
            </NavLink>
          )}
          <ReloadButton />
          <NavLink to="/me" aria-label="Me" style={{ display: "flex" }}>
            <Avatar avatar={me.avatar} size={34} />
          </NavLink>
        </header>
        <main className="page">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/learn" element={<Learn />} />
            <Route path="/learn/:key" element={<Section />} />
            <Route path="/arcade" element={<Arcade />} />
            <Route path="/arcade/pipe-master" element={<PipeStages />} />
            <Route path="/arcade/:game" element={<CaseStages />} />
            <Route path="/daily" element={<Daily />} />
            <Route path="/resources" element={<Resources />} />
            <Route path="/search" element={<Search />} />
            <Route path="/me" element={<Me onReplayTour={() => { unlockVoice(); setTour(true); }} />} />
            <Route path="/me/theme" element={<Themes />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
      <nav className="tabbar" aria-label="Main">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end}>
            <n.icon size={22} />
            {n.label}
          </NavLink>
        ))}
      </nav>
      {tour && <Onboarding replay={me.onboarding !== null} onClose={() => setTour(false)} />}
    </div>
  );
}

function Routed() {
  const { me, loading } = useSession();
  const loc = useLocation();
  // the owner's lesson review has its own sign-in (from HR), separate from learners'
  if (loc.pathname === "/review" || loc.pathname.startsWith("/review/")) return <ReviewApp />;
  if (loading) return <Spinner />;
  if (me) return <SignedIn />;
  return (
    <Routes>
      <Route path="/" element={<Welcome />} />
      <Route path="/sign-in" element={<SignIn />} />
      <Route path="/sign-up" element={<SignUp />} />
      <Route path="/forgot" element={<ForgotPin />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <SessionProvider>
        <Routed />
      </SessionProvider>
    </BrowserRouter>
  );
}
