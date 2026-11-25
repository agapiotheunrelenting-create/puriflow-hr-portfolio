// The opening, as the owner described it (11 Oct 2026): pick your avatar (playful; the owner's sets, 15 Oct), pick your look (13 Oct), through
// the tunnel, then a drop falls, ripples, and rises as Elara, her crystal growing with her voice (19 Oct 2026), to welcome you, offers to show you around (tap her or the button; if you wait she says "Ready when
// you are"), then an animated tour of the Academy, section by section; when she's done the ripples open onto the
// Academy. Each line waits for the one before it to end. Skip any time; replay from Me. With reduced motion there's
// no drop, tunnel or ripple. The owner watches the whole of it from the lesson review (19 Oct 2026): a preview starts at
// the avatar pick as a new learner would, and saves nothing.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Gamepad2, GraduationCap, LifeBuoy, Repeat, ShieldCheck, Timer, Trophy, Volume2, VolumeX } from "lucide-react";
import { MILESTONE_THEMES, SECTIONS, trackById } from "@shared/academy";
import { MODULES } from "@shared/academy-curriculum";
import { GAMES } from "@shared/arcade-games";
import { api } from "../api";
import { applyTheme, readTheme, saveTheme, useSession, type ThemeChoice } from "../session";
import { themeById } from "@shared/academy-themes";
import { shownTheme, ThemeGrid } from "./Themes";
import { Avatar, AvatarPicker, SECTION_ICONS } from "../ui";
import { AVATAR_SETS, avatarById } from "@shared/academy-avatars";
import { Caption, lineText, preloadVoice, reducedMotion, unlockVoice, useElaraVoice, type LineId } from "../elara";
import { ElaraCrystal, warmCrystal } from "@shared/web/elara/Crystal";

type Stage = "avatar" | "theme" | "tunnel" | "hello" | "tour";
/** the drop lands and Elara rises from its ripple; then she speaks */
const LANDS = 1400;
const TUNNEL = 1100;
/** The tour (owner, 18 Oct 2026): what the Academy is, your path, how a milestone works, then the rest. A step can
 *  have more than one line; she says them in turn. */
const TOUR: { lines: LineId[]; chapter: string; title: string }[] = [
  { lines: ["about"], chapter: "Welcome", title: "Puriflow Academy" },
  { lines: ["path"], chapter: "Your path", title: "Start to finish" },
  { lines: ["foundations"], chapter: "Your path", title: "Foundations" },
  { lines: ["milestones"], chapter: "Your path", title: "Four milestones" },
  { lines: ["learn", "prove"], chapter: "How it works", title: "Four parts" },
  { lines: ["safe"], chapter: "How it works", title: "Safe to practise" },
  { lines: ["meters"], chapter: "Good to know", title: "Your numbers" },
  { lines: ["arcade"], chapter: "Good to know", title: "Puriflow Arcade" },
  { lines: ["daily"], chapter: "Good to know", title: "Daily 3" },
  { lines: ["help"], chapter: "Good to know", title: "Help" },
];
const ALL_LINES: LineId[] = ["hello", "offer", "start", ...TOUR.flatMap((t) => t.lines), "done", "nudge1", "nudge2"];
/** Each part in plain words, beside its name. */
const PART_MEANS: Record<string, string> = {
  compass: "Why it matters",
  "admin-log": "The steps, and where to record them",
  "crisis-room": "When it goes wrong",
  "proving-ground": "Do it for real",
};
const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

function Bubbles() {
  return (
    <div className="bubbles" aria-hidden="true">
      {Array.from({ length: 7 }, (_, i) => (
        <span key={i} style={{ left: `${(i * 37) % 100}%`, animationDelay: `${(i * 1.7) % 9}s`, animationDuration: `${9 + (i % 5) * 2}s`, width: 6 + (i % 4) * 5, height: 6 + (i % 4) * 5 }} />
      ))}
    </div>
  );
}

/** What each tour step shows above Elara's words. `sub` is which of the step's lines she's on. */
function Scene({ step, sub, trackId }: { step: number; sub: number; trackId: string }) {
  const line = TOUR[step]!.lines[0];
  const node = (icon: ReactNode) => (
    <div className="scene-node">
      <span className="pulse p1" />
      <span className="pulse p2" />
      {icon}
    </div>
  );
  const delay = (i: number, first = 0.2, gap = 0.15) => ({ animationDelay: `${first + i * gap}s` });
  if (line === "about")
    return (
      <div className="scene">
        {node(<GraduationCap size={46} />)}
        <div className="scene-chips">
          {["Step by step", "Short lessons", "Your own pace"].map((c, i) => (
            <span key={c} className="pop" style={delay(i, 0.3, 0.3)}>
              {c}
            </span>
          ))}
        </div>
      </div>
    );
  if (line === "path")
    return (
      <div className="scene">
        <div className="route">
          <i className="flow" />
          <span className="route-node fnd pop" style={delay(0)}>
            Foundations
          </span>
          {[1, 2, 3, 4].map((n) => (
            <span key={n} className="route-node pop" style={delay(n, 0.5, 0.3)}>
              {n}
            </span>
          ))}
          <span className="route-node goal pop" style={delay(5, 0.5, 0.3)}>
            <Trophy size={18} />
          </span>
        </div>
      </div>
    );
  if (line === "foundations") {
    const mine = MODULES.filter((m) => m.milestone === 0 && (m.tracks.includes("all") || m.tracks.includes(trackId))).sort((a, b) => a.sort - b.sort);
    return (
      <div className="tour-list">
        {mine.map((m, i) => (
          <div key={m.id} className="tour-row pop" style={delay(i, 0.3, 0.35)}>
            <span className="tag">{m.code}</span>
            <b>{m.title}</b>
          </div>
        ))}
      </div>
    );
  }
  if (line === "milestones") {
    const focus = trackById(trackId)?.focus;
    return (
      <div className="tour-list">
        {MILESTONE_THEMES.map((theme, i) => (
          <div key={theme} className="tour-row pop" style={delay(i, 0.4, 0.6)}>
            <span className="num">{i + 1}</span>
            <span className="grow">
              <b>{theme}</b>
              {focus?.[i] && <small>{focus[i]}</small>}
            </span>
          </div>
        ))}
      </div>
    );
  }
  if (line === "learn")
    return (
      <div className="parts">
        {SECTIONS.map((s, i) => {
          const Icon = SECTION_ICONS[s.key];
          const on = sub === 0 ? i < 2 : i >= 2;
          return (
            <div key={s.key} className={`part pop ${on ? "on" : ""}`} style={delay(i, 0.2, 0.25)}>
              <Icon size={24} />
              <b>{s.label}</b>
              <small>{PART_MEANS[s.key]}</small>
            </div>
          );
        })}
      </div>
    );
  if (line === "daily")
    return (
      <div className="scene">
        <div className="row" style={{ gap: 18 }}>
          {node(<Timer size={40} />)}
          {node(<Repeat size={40} />)}
        </div>
        <div className="scene-chips">
          <span className="pop">3 questions a day</span>
          <span className="pop" style={{ animationDelay: "0.3s" }}>
            From lessons you've done
          </span>
        </div>
      </div>
    );
  if (line === "safe")
    return (
      <div className="scene">
        {node(<ShieldCheck size={46} />)}
        <span className="practice pop" style={{ animationDelay: "0.4s" }}>
          <ShieldCheck size={14} /> Practice space
        </span>
      </div>
    );
  if (line === "meters")
    return (
      <div className="scene">
        <div className="meters-demo">
          {[
            ["Lessons passed", 62],
            ["Competence", 78],
            ["Water XP", 45],
          ].map(([l, v], i) => (
            <div key={l} className="mdemo">
              <span>{l}</span>
              <i>
                <b style={{ width: `${v}%`, animationDelay: `${0.2 + i * 0.4}s` }} />
              </i>
            </div>
          ))}
        </div>
      </div>
    );
  if (line === "arcade")
    return (
      <div className="scene">
        {node(<Gamepad2 size={46} />)}
        <div className="scene-chips">
          {GAMES.filter((g) => g.engine !== "soon").map((g) => g.title).map((c, i) => (
            <span key={c} className="pop" style={delay(i, 0.25)}>
              {c}
            </span>
          ))}
        </div>
      </div>
    );
  return <div className="scene">{node(<LifeBuoy size={46} />)}</div>;
}

/** A preview of the welcome as a new learner on `track` sees it, greeted as `name`. */
export type WelcomePreview = { name: string; track: string };

export function Onboarding({ onClose, replay = false, preview }: { onClose: () => void; replay?: boolean; preview?: WelcomePreview }) {
  const { me: learner, refresh } = useSession();
  const me = preview ? null : learner;
  const voice = useElaraVoice();
  const [stage, setStage] = useState<Stage>(replay && !preview ? "hello" : "avatar");
  // a first-timer starts on the first set, not on the old default droplet
  const [avatar, setAvatar] = useState(me?.avatarChosen ? me.avatar : AVATAR_SETS[0]!.avatars[0]!.id);
  const [line, setLine] = useState<LineId>("hello");
  const [step, setStep] = useState(0);
  const [look, setLook] = useState<ThemeChoice>(preview ? "auto" : readTheme());
  const [drop] = useState(!reducedMotion());
  const [landed, setLanded] = useState(!drop);
  const [leaving, setLeaving] = useState(false);
  // which of the step's lines she's on, and whether she has said them all (then Next glows)
  const [sub, setSub] = useState(0);
  const [heard, setHeard] = useState(false);
  const idle = useRef<number[]>([]);
  // each run of lines has a number; a newer run (a tap, a new step, leaving) ends the older one
  const run = useRef(0);
  // "Brilliant…" before the first step, when they've just said yes
  const greet = useRef(false);
  const vars = { name: preview?.name ?? me?.firstName ?? "" };
  const text = lineText(line, vars);

  const speak = (id: LineId) => {
    setLine(id);
    return voice.say(id, lineText(id, vars));
  };
  const clearIdle = () => {
    idle.current.forEach((t) => window.clearTimeout(t));
    idle.current = [];
  };

  // her recordings and her crystal, fetched while they pick an avatar and a look
  useEffect(() => {
    warmCrystal();
    if (voice.sound) preloadVoice(ALL_LINES);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Elara greets, then offers the tour, each line after the last has finished; if nobody answers she gently
  // checks in (twice at most)
  useEffect(() => {
    if (stage !== "hello") return;
    const mine = ++run.current;
    idle.current.push(
      window.setTimeout(
        async () => {
          setLanded(true);
          if ((await speak("hello")) === "stopped" || mine !== run.current) return;
          await sleep(350);
          if (mine !== run.current || (await speak("offer")) === "stopped" || mine !== run.current) return;
          idle.current.push(window.setTimeout(() => mine === run.current && void speak("nudge1"), 12000));
          idle.current.push(window.setTimeout(() => mine === run.current && void speak("nudge2"), 30000));
        },
        reducedMotion() ? 0 : LANDS,
      ),
    );
    return () => {
      run.current++;
      clearIdle();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  // each step: her lines in turn, then Next glows
  useEffect(() => {
    if (stage !== "tour") return;
    const mine = ++run.current;
    const own = TOUR[step]!.lines;
    const ids: LineId[] = greet.current ? ["start", ...own] : own;
    greet.current = false;
    setSub(0);
    setHeard(false);
    void (async () => {
      for (const [i, id] of ids.entries()) {
        setSub(Math.max(0, i - (ids.length - own.length)));
        if ((await speak(id)) === "stopped" || mine !== run.current) return;
      }
      setHeard(true);
    })();
    return () => {
      run.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, step]);

  /** Saved straight away, then closed after `after` ms. Her goodbye carries on as the Academy opens. */
  async function finish(state: "done" | "skipped", after = 0) {
    clearIdle();
    run.current++;
    if (state === "done") voice.release();
    else voice.stop();
    if (preview) return void window.setTimeout(onClose, after);
    await api.post("/api/me/onboarding", { state }).catch(() => {});
    window.setTimeout(() => void refresh().then(onClose), after);
  }

  async function chooseAvatar() {
    if (!preview) await api.put("/api/me/profile", { avatar }).catch(() => {});
    setStage("theme");
  }

  function chooseLook() {
    unlockVoice();
    if (!preview) void saveTheme(look).catch(() => {});
    if (reducedMotion()) return setStage("hello");
    setStage("tunnel");
    window.setTimeout(() => setStage("hello"), TUNNEL);
  }

  // the tunnel's picture, fetched while they choose
  useEffect(() => {
    if (stage === "theme") for (const t of ["tech", "nature"]) new Image().src = `/themes/${t}/tunnel.webp`;
  }, [stage]);

  function startTour() {
    unlockVoice();
    clearIdle();
    greet.current = true;
    setStep(0);
    setStage("tour");
  }

  // her crystal grows with her voice while a line plays, and settles in the pauses and when she's done
  const face = voice.speaking ? "speaking" : "idle";
  const last = step === TOUR.length - 1;
  const pct = ((step + 1) / TOUR.length) * 100;

  return (
    <div
      className={`intro ${leaving ? "revealing" : ""}`}
      data-look={stage === "hello" || stage === "tour" ? shownTheme(look) : undefined}
      role="dialog"
      aria-modal="true"
      aria-label="Welcome to Puriflow Academy"
    >
      <Bubbles />
      <div className="intro-top">
        <button className="intro-quiet" onClick={() => voice.setSound(!voice.sound)} aria-label={voice.sound ? "Turn Elara's voice off" : "Turn Elara's voice on"}>
          {voice.sound ? <Volume2 size={18} /> : <VolumeX size={18} />}
        </button>
        <button className="intro-quiet" onClick={() => finish("skipped")}>
          Skip intro
        </button>
      </div>

      {stage === "avatar" && (
        <div className="intro-body fade-in">
          <div className="intro-center">
            <div className="avatar-hero" key={avatar}>
              <Avatar avatar={avatar} size={112} />
            </div>
            <h1>First things first: pick your avatar</h1>
            <p className="intro-sub">
              You can change it later.
            </p>
          </div>
          <AvatarPicker value={avatar} onPick={setAvatar} dark />
          <div className="intro-actions">
            <button className="btn light block" onClick={chooseAvatar}>
              That's me, {avatarById(avatar)?.name ?? "me"}!
            </button>
          </div>
        </div>
      )}

      {stage === "theme" && (
        <div className="intro-body intro-wide fade-in">
          <div className="intro-center" style={{ alignContent: "start" }}>
            <h1>Now choose your look</h1>
            <ThemeGrid
              value={look}
              words={false}
              onPick={(t) => {
                setLook(t);
                if (!preview) applyTheme(t);
              }}
            />
            {look !== "auto" && <p className="intro-sub look-about">{themeById(look)?.about}</p>}
          </div>
          <div className="intro-actions">
            <button className="btn light block" onClick={chooseLook}>
              {look === "auto" ? "Next" : `That's my look`} <ArrowRight size={18} />
            </button>
          </div>
        </div>
      )}

      {stage === "tunnel" && <div className={`tunnel ${["tech", "nature"].includes(shownTheme(look)) ? shownTheme(look) : ""}`} aria-hidden="true" />}

      {stage === "hello" && (
        <div className={`intro-body fade-in ${drop ? "hello-drop" : ""}`}>
          <div className="intro-center">
            <div className={`orb-wrap ${drop ? "drop-in" : ""}`}>
              {drop && (
                <>
                  <span className="drop-fall" aria-hidden="true">
                    <svg viewBox="0 0 20 28" width="22" height="31">
                      <path d="M10 0C10 0 0 13 0 18a10 10 0 0 0 20 0C20 13 10 0 10 0z" />
                    </svg>
                  </span>
                  <span className="splash" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                    <b />
                    <b />
                    <b />
                    <b />
                  </span>
                </>
              )}
              <button type="button" className="orb-btn" onClick={startTour} aria-label="Yes, show me around">
                <ElaraCrystal size={176} mode={face} analyser={voice.analyser} />
              </button>
            </div>
            <div className="caption-slot">{landed && <Caption text={text} className="big" />}</div>
          </div>
          <div className="intro-actions">
            <button className="btn light block" onClick={startTour}>
              Yes, show me around <ArrowRight size={18} />
            </button>
            <button className="btn intro-ghost block" onClick={() => finish("skipped")}>
              Not now, I'll explore myself
            </button>
          </div>
        </div>
      )}

      {leaving && (
        <span className="reveal-rings" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}

      {stage === "tour" && (
        <div className="intro-body tour-stage fade-in">
          <div className="water-pipe" aria-hidden="true">
            <i style={{ width: `${pct}%` }} />
            {TOUR.map((s, i) => (
              <span key={s.title} className={i <= step ? "lit" : ""} style={{ left: `${((i + 1) / TOUR.length) * 100}%` }} />
            ))}
          </div>
          <p className="tour-count">
            {TOUR[step]!.chapter} · {TOUR[step]!.title}
          </p>
          <div className="tour-scene" key={step}>
            <Scene step={step} sub={sub} trackId={preview?.track ?? me?.track.id ?? ""} />
          </div>
          <div className="elara-says">
            <ElaraCrystal size={58} mode={face} analyser={voice.analyser} />
            <Caption text={text} />
          </div>
          <div className="intro-actions row">
            {step > 0 && (
              <button className="btn intro-ghost" onClick={() => setStep(step - 1)} aria-label="Back">
                <ArrowLeft size={18} />
              </button>
            )}
            {last ? (
              <button
                className={`btn light grow ${heard ? "next-ready" : ""}`}
                onClick={() => {
                  void speak("done");
                  setLeaving(!reducedMotion());
                  void finish("done", 1800);
                }}
              >
                Let's dive in
              </button>
            ) : (
              <button className={`btn light grow ${heard ? "next-ready" : ""}`} onClick={() => setStep(step + 1)}>
                Next <ArrowRight size={18} />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
