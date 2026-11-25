// The Christmas look in the Academy (the owner, 5 Nov 2026: "apply the Christmas theme to Puriflow Academy"), on the
// same dates as HR: 5 November to 26 December (shared/season.ts). It follows Puriflow Ops v204 exactly, as HR does (the
// owner: "reference Puriflow Ops … apply the exact same themings, dimensions and widths"), on top of whichever look the
// learner chose; the page root carries data-season="christmas" (christmas.css). Sign-in and sign-up keep their usual
// look, as in Ops; lessons and games keep theirs.
import { useEffect, useState, type RefObject } from "react";
import { X } from "lucide-react";
import { christmasOn, seasonYear, CROSS_PICTURE, SEASON_MENU } from "@shared/season";

/** Puts the season on the page root, and takes it off by itself when the season ends (checked every hour). */
export function watchSeason() {
  const apply = () => {
    const root = document.documentElement;
    if (christmasOn()) root.dataset.season = "christmas";
    else delete root.dataset.season;
  };
  apply();
  window.setInterval(apply, 60 * 60 * 1000);
}

export function useChristmas() {
  const [on, setOn] = useState(christmasOn);
  useEffect(() => {
    const t = window.setInterval(() => setOn(christmasOn()), 60 * 60 * 1000);
    return () => window.clearInterval(t);
  }, []);
  return on;
}

const CROSS_ALT =
  "Season's Greetings from Puriflow Academy. May the love, hope, and peace of Jesus Christ fill your heart and home this Christmas season.";
/** The Cross banner at the top of Home (the owner, 5 Nov 2026: "the image needs to go all the way … fill the whole
    space"): the picture fills the banner edge to edge at its own shape, so it is never cut, stretched or squashed and no
    backdrop shows beside it. The Hide button sits under it, never on it. */
export function SeasonCard() {
  const on = useChristmas();
  const key = `academy:xmas-hidden:${seasonYear()}`;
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
          src="/xmas/cross-academy-2.webp"
          srcSet="/xmas/cross-academy-2-small.webp 1000w, /xmas/cross-academy-2.webp 2000w"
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

/** The pack's snow at the foot of the menu (Ops' SeasonMenuFrame): only when the whole of it fits below the last
    entry, so it never lies under an entry or is cut off. `menu` is the sidebar it sits in. */
export function SeasonMenuFoot({ menu }: { menu: RefObject<HTMLElement | null> }) {
  const [room, setRoom] = useState(true);
  useEffect(() => {
    const nav = menu.current;
    if (!nav) return;
    const check = () => {
      const links = nav.querySelectorAll("a");
      const last = links[links.length - 1] as HTMLElement | undefined;
      if (!last) return;
      setRoom(last.offsetTop + last.offsetHeight + SEASON_MENU.footGap + SEASON_MENU.footH <= nav.clientHeight + 0.5);
    };
    check();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
    ro?.observe(nav);
    window.addEventListener("resize", check);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", check);
    };
  }, [menu]);
  if (!room) return null;
  return (
    <div className="xmas-menu-foot" aria-hidden="true">
      <img src="/xmas/menu-foot.webp" alt="" draggable={false} />
    </div>
  );
}
