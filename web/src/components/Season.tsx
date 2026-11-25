// The Christmas look (the owner, 5 Nov 2026): on from 5 November to 26 December, on staff pages. It follows Puriflow
// Ops v204 exactly (the owner: "reference Puriflow Ops … apply the exact same themings, dimensions and widths"): the
// page root carries data-season="christmas" (styles/christmas.css, Ops' colours); the dashboard's Cross banner and
// the menu's garland and snow come from here. Sign-in keeps its usual look, as in Ops.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { christmasOn, seasonYear, CROSS_PICTURE, SEASON_MENU } from "@shared/season";

/** Candidates' pages (the careers site and the assessment) keep their usual look. */
const staffPage = () => !/^\/(test|careers)(\/|$)/.test(location.pathname);
const isOn = () => christmasOn() && staffPage();

/** Puts the season on the page root, and takes it off by itself when the season ends (checked every hour). */
export function watchSeason() {
  const apply = () => {
    const root = document.documentElement;
    if (isOn()) root.dataset.season = "christmas";
    else delete root.dataset.season;
  };
  apply();
  window.setInterval(apply, 60 * 60 * 1000);
}

export function useChristmas() {
  const [on, setOn] = useState(isOn);
  useEffect(() => {
    const t = window.setInterval(() => setOn(isOn()), 60 * 60 * 1000);
    return () => window.clearInterval(t);
  }, []);
  return on;
}

const CROSS_ALT =
  "Season's Greetings from Puriflow HR. May the love, hope, and peace of Jesus Christ fill your heart and home this Christmas season.";
/** The Cross banner at the top of the dashboard (the owner, 5 Nov 2026: "the image needs to go all the way … fill the whole
    space"): the picture fills the banner edge to edge at its own shape, so it is never cut, stretched or squashed and no
    backdrop shows beside it. The Hide button sits under it, never on it. */
export function SeasonBanner() {
  const on = useChristmas();
  const key = `hr:xmas-hidden:${seasonYear()}`;
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  if (!on || hidden) return null;
  const hide = () => {
    setHidden(true);
    try {
      localStorage.setItem(key, "1");
    } catch {
      /* private window: hidden for this visit */
    }
  };
  return (
    <section className="xmas-greeting" aria-label="Season's Greetings">
      <div className="xmas-frame">
        <img
          className="xmas-in"
          src="/xmas/cross-hr-2.webp"
          srcSet="/xmas/cross-hr-2-small.webp 1000w, /xmas/cross-hr-2.webp 2000w"
          sizes="(max-width: 760px) 100vw, 1100px"
          width={CROSS_PICTURE.w}
          height={CROSS_PICTURE.h}
          alt={CROSS_ALT}
          draggable={false}
        />
      </div>
      <div className="xmas-controls">
        <button type="button" className="xmas-ctl" onClick={hide} aria-label="Hide until next Christmas" title="Hide">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

/** The menu's garland, flush with its top edge, at exactly half its pixels (Ops' SeasonMenuTop). */
export function SeasonMenuTop() {
  return (
    <div className="xmas-menu-top" aria-hidden="true">
      <img src="/xmas/menu-top.webp" alt="" width={SEASON_MENU.topW} height={SEASON_MENU.topH} draggable={false} />
    </div>
  );
}

/** The menu's entries with the pack's snow at the foot of the list (Ops' SeasonMenuFrame). The snow shows only when
    the whole of it fits below the last entry: a long list leaves it out rather than showing a tree cut off by the
    scroll or lying under an entry. */
export function SeasonMenuFrame({ on, children }: { on: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(true);
  useEffect(() => {
    if (!on) return;
    const frame = box.current;
    const entries = list.current;
    const scroller = frame?.parentElement;
    if (!frame || !entries || !scroller) return;
    const check = () => {
      const cs = getComputedStyle(scroller);
      const inner = scroller.clientHeight - parseFloat(cs.paddingTop || "0") - parseFloat(cs.paddingBottom || "0");
      setRoom(entries.offsetHeight + SEASON_MENU.footGap + SEASON_MENU.footH - 10 <= inner + 0.5);
    };
    check();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
    ro?.observe(scroller);
    ro?.observe(entries);
    window.addEventListener("resize", check);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", check);
    };
  }, [on]);
  if (!on) return <>{children}</>;
  return (
    <div ref={box} className="xmas-menu-frame">
      <div ref={list} className="xmas-menu-entries">
        {children}
      </div>
      {room && (
        <div className="xmas-menu-foot" aria-hidden="true">
          <img src="/xmas/menu-foot.webp" alt="" draggable={false} />
        </div>
      )}
    </div>
  );
}
