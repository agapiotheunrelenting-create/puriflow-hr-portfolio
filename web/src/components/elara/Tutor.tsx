// Elara's tutorials (master spec §32–35). A tutorial opens each step's screen, lights up the thing it's about (the rest
// of the page dims), and Elara says the step (the owner's recording, or her voice, made the first time a line is
// played) while the visualiser moves with her voice. When she has finished a step it moves on by itself, like a video;
// the bar under the title shows where they are and goes back to any step. After any step the person can ask her a
// question, typed or aloud, then carry on from the same place. Where they are is saved, so a tutorial can be finished
// another day, and at the end she says so and how to hear any of it again (the owner, 14 Oct 2026).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, BookOpen, Check, Loader2, MessageCircleQuestion, Mic, Pause, Play, RotateCcw, Send, Volume2, VolumeX, X } from "lucide-react";
import { ELARA_PROMPTS, clipPath, promptClipKey, spokenStep, stepsFor, tutorialById, tutorialClipKey, type Tutorial } from "@shared/elara-tutorials";
import { smallTalkKind } from "@shared/elara-smalltalk";
import { spokenOpening } from "@shared/elara-speech";
import { useAuth } from "../../auth";
import { Markdown } from "../Markdown";
import { useMic } from "./mic";
import { MicBar } from "./MicBar";
import { ElaraCrystal, type CrystalMode } from "@shared/web/elara/Crystal";
import { primeAudio } from "@shared/web/elara/voice-level";

type Progress = Record<string, { step: number; completed: boolean }>;
type TutorState = { progress: Progress; playable: Set<string>; linesVoice: boolean; listen: boolean; voiceEnabled: boolean };
type TutorApi = { start: (id: string) => void; activeId: string | null; state: TutorState | null; reload: () => Promise<void> };

const Ctx = createContext<TutorApi>({ start: () => {}, activeId: null, state: null, reload: async () => {} });
export const useTutor = () => useContext(Ctx);

const SOUND_PREF = "phr-elara-tutor-sound";
const readSound = () => {
  try {
    return localStorage.getItem(SOUND_PREF) !== "0";
  } catch {
    return true;
  }
};
// "I'm listening." now and then, not every time the microphone is pressed
const LISTENING_EVERY_MS = 10 * 60_000;
let saidListeningAt = 0;
/** The pause after she finishes a step, before the next one. */
const BETWEEN_MS = 900;
const DONE_LINE = ELARA_PROMPTS.find((p) => p.id === "done")!.say;

const canPlayLine = (state: TutorState | null, sound: boolean, key: string) => sound && !!state && (state.playable.has(key) || state.linesVoice);
/** Sent when the tutorial's sound is turned off, so Elara's panel stops talking too. */
export const HUSH_EVENT = "phr:elara-hush";
/** Without her voice, a step stays long enough to read. */
const readingMs = (say: string) => Math.max(4500, spokenStep(say).split(/\s+/).length * 400 + 1500);

// One player for every line of a tutorial. Phones only let sound start from a tap, and then only on the element that
// was tapped into life, so the tap that starts a tutorial starts its first line here, and every later line (moving on
// by itself) plays through the same element.
let shared: HTMLAudioElement | null = null;
const player = () => (shared ??= new Audio());
function startLine(key: string) {
  const a = player();
  a.dataset.key = key;
  a.src = clipPath(key);
  void a.play().catch(() => {});
}

export function TutorProvider({ children }: { children: ReactNode }) {
  const { can } = useAuth();
  const [state, setState] = useState<TutorState | null>(null);
  const [run, setRun] = useState<{ t: Tutorial; step: number } | null>(null);

  const reload = useCallback(async () => {
    try {
      const [t, s] = await Promise.all([
        fetch("/api/elara/tutorials", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)),
        fetch("/api/elara/status", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)),
      ]);
      setState({
        progress: t?.progress ?? {},
        playable: new Set<string>(t?.playable ?? []),
        linesVoice: !!t?.linesVoice,
        listen: !!s?.listen,
        voiceEnabled: !!s?.voiceEnabled,
      });
    } catch {
      /* the list shows without progress */
    }
  }, []);

  const start = useCallback(
    (id: string) => {
      const t = tutorialById(id);
      if (!t) return;
      primeAudio();
      const order = stepsFor(t, can);
      const p = state?.progress[id];
      // carry on where they left off, unless it was finished
      const resumeAt = p && !p.completed ? order.find((i) => i >= p.step) : undefined;
      const step = resumeAt ?? order[0] ?? 0;
      const key = tutorialClipKey(t.id, step);
      if (canPlayLine(state, readSound(), key)) startLine(key);
      setRun({ t, step });
      if (!state) void reload();
    },
    [state, reload, can],
  );

  const api = useMemo(() => ({ start, activeId: run?.t.id ?? null, state, reload }), [start, run, state, reload]);
  return (
    <Ctx.Provider value={api}>
      {children}
      {run && (
        <TutorCard
          key={run.t.id}
          t={run.t}
          step={run.step}
          setStep={(step) => setRun((r) => (r ? { ...r, step } : r))}
          state={state}
          onClose={() => {
            shared?.pause();
            setRun(null);
            void reload();
          }}
        />
      )}
    </Ctx.Provider>
  );
}

const save = (id: string, step: number, completed = false) =>
  fetch(`/api/elara/tutorials/${encodeURIComponent(id)}`, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ step, completed }),
  }).catch(() => {});

const onScreen = (r: DOMRect) => r.width > 0 && r.height > 0 && r.right > 0 && r.left < window.innerWidth;

/** The first button, link, menu entry, tab or heading on screen whose text starts with `text`. */
function findSpot(text: string): HTMLElement | null {
  const want = text.toLowerCase();
  const nodes = document.querySelectorAll<HTMLElement>("#main button, #main a, #main [role=tab], #main h1, #main h2, #main h3, nav a, nav button, .side-protect");
  for (const n of nodes) {
    if (n.closest(".elara-tutor, .elara-panel")) continue;
    const t = (n.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!t.startsWith(want)) continue;
    if (onScreen(n.getBoundingClientRect())) return n;
  }
  return null;
}

/** Where a section's step points when its menu entry isn't on screen (a phone): its tabs, or the page's heading. */
function sectionSpot(): HTMLElement | null {
  for (const sel of [".section-tabs", "#main h1"]) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el && onScreen(el.getBoundingClientRect())) return el;
  }
  return null;
}

function TutorCard({ t, step, setStep, state, onClose }: { t: Tutorial; step: number; setStep: (n: number) => void; state: TutorState | null; onClose: () => void }) {
  const nav = useNavigate();
  const loc = useLocation();
  const { can } = useAuth();
  const order = useMemo(() => {
    const o = stepsFor(t, can);
    return o.length ? o : t.steps.map((_, i) => i);
  }, [t, can]);
  const pos = Math.max(0, order.indexOf(step));
  const s = t.steps[step]!;
  const last = pos === order.length - 1;
  const [finished, setFinished] = useState(false);
  const [sound, setSound] = useState(readSound);
  // the sound as it is now: a step or an answer that is still being prepared checks it before she speaks, so turning
  // the sound off part-way through keeps her quiet (the owner, 24 Oct 2026)
  const soundRef = useRef(sound);
  soundRef.current = sound;
  // moving on by itself; paused while they ask something, or when they press pause
  const [auto, setAuto] = useState(true);
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [spot, setSpot] = useState<DOMRect | null>(null);
  const [asking, setAsking] = useState(false);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<{ q: string; a: string } | null>(null);
  const [thinking, setThinking] = useState(false);
  const [note, setNote] = useState("");
  const conv = useRef<number | null>(null);
  const token = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  // the step's own clock when there's no voice: for moving on, and for the bar
  const timing = useRef<{ start: number; len: number } | null>(null);
  const fill = useRef<HTMLSpanElement>(null);
  const canSpeak = !!state?.voiceEnabled;
  const stepKey = finished ? promptClipKey("done") : tutorialClipKey(t.id, step);

  const canPlay = useCallback((key: string) => canPlayLine(state, soundRef.current, key), [state]);
  const clearTimer = () => window.clearTimeout(timer.current);

  const stopAudio = useCallback(() => {
    token.current += 1;
    shared?.pause();
    setPlaying(false);
  }, []);

  /**
   * Plays a line; false when it can't be (the words are on the card). `ended` runs when she finishes it, `failed` when
   * it can't be played: `blocked` when the browser wants a tap first.
   */
  const playClip = useCallback(
    (key: string, on: { ended?: () => void; failed?: (blocked: boolean) => void } = {}) => {
      const mine = ++token.current;
      if (!canPlay(key)) {
        shared?.pause();
        setPlaying(false);
        return false;
      }
      const a = player();
      const me = () => mine === token.current;
      let over = false;
      const finish = (fn?: () => void) => {
        if (!me() || over) return;
        over = true;
        setPlaying(false);
        fn?.();
      };
      a.onplay = () => me() && setPlaying(true);
      a.onpause = () => me() && setPlaying(false);
      a.onended = () => finish(on.ended);
      a.onerror = () => finish(() => on.failed?.(false));
      setAudio(a);
      // already started by the tap that opened the tutorial
      if (a.dataset.key === key && !a.paused && !a.ended) {
        setPlaying(true);
        return true;
      }
      a.dataset.key = key;
      a.src = clipPath(key);
      a.play().catch((e: Error) => {
        if (e?.name === "AbortError") return; // another line took its place
        finish(() => on.failed?.(e?.name === "NotAllowedError"));
      });
      return true;
    },
    [canPlay],
  );

  const goRef = useRef<(p: number) => void>(() => {});
  const moveOnIn = (ms: number) => {
    clearTimer();
    timer.current = window.setTimeout(() => goRef.current(pos + 1), ms);
  };

  /** Says this step, then moves on to the next. */
  const sayStep = () => {
    clearTimer();
    timing.current = null;
    const started = Date.now();
    const read = readingMs(s.say);
    const byClock = (ms: number) => {
      timing.current = { start: Date.now(), len: ms };
      moveOnIn(ms);
    };
    const voiced = playClip(tutorialClipKey(t.id, step), {
      ended: () => moveOnIn(BETWEEN_MS),
      failed: (blocked) => {
        // the browser wants a tap: wait for Play rather than racing through the steps in silence
        if (blocked) return setAuto(false);
        byClock(Math.max(1500, read - (Date.now() - started)));
      },
    });
    if (!voiced) byClock(read);
  };

  // each step: its screen, the thing to light up, and Elara saying it
  useEffect(() => {
    if (finished) return;
    const route = s.route ?? t.route;
    if (loc.pathname !== route) nav(route);
    void save(t.id, step);
    setAnswer(null);
    setAsking(false);
    setSpot(null);
    if (auto) sayStep();
    else stopAudio();
    return clearTimer;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.id, step, finished]);

  // follow the lit-up control as the page settles and scrolls
  useEffect(() => {
    if (finished) return;
    let raf = 0;
    let el: HTMLElement | null = null;
    let scrolled = false;
    const t0 = performance.now();
    const tick = () => {
      if (!el || !el.isConnected) {
        el = s.spot ? findSpot(s.spot) : null;
        // a section's own step: its tabs or heading when its menu entry is out of sight
        if (!el && s.route && performance.now() - t0 > 900) el = sectionSpot();
      }
      if (el) {
        if (!scrolled) {
          el.scrollIntoView({ block: "center", behavior: "smooth" });
          scrolled = true;
        }
        setSpot(el.getBoundingClientRect());
      } else if (performance.now() - t0 > 2500) {
        setSpot(null);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    const begin = window.setTimeout(() => (raf = requestAnimationFrame(tick)), 250);
    return () => {
      window.clearTimeout(begin);
      cancelAnimationFrame(raf);
    };
  }, [s.spot, s.route, step, finished]);

  // the bar: how far through this step she is
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const el = fill.current;
      if (el) {
        let f = 0;
        const a = shared;
        if (a && a.dataset.key === stepKey && a.currentTime > 0) {
          const d = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : spokenStep(s.say).length / 14;
          f = a.ended ? 1 : a.currentTime / d;
        } else if (timing.current) f = (Date.now() - timing.current.start) / timing.current.len;
        el.style.width = `${Math.round(Math.min(1, Math.max(0, f)) * 1000) / 10}%`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [stepKey, s.say]);

  useEffect(
    () => () => {
      clearTimer();
      stopAudio();
    },
    [stopAudio],
  );

  /** To a step (by its place in this person's tutorial), and on from there by itself. */
  const go = (p: number) => {
    clearTimer();
    stopAudio();
    timing.current = null;
    if (p >= order.length) {
      setFinished(true);
      setSpot(null);
      setAuto(false);
      void save(t.id, t.steps.length - 1, true);
      playClip(promptClipKey("done"));
      return;
    }
    const target = order[Math.max(0, p)]!;
    setFinished(false);
    setAuto(true);
    if (target === step && !finished) sayStep();
    else setStep(target);
  };
  goRef.current = go;

  /** Tapped: the same, from a tap (so the sound may start). */
  const jump = (p: number) => {
    primeAudio();
    go(p);
  };

  const pause = () => {
    clearTimer();
    setAuto(false);
    shared?.pause();
  };
  const resume = () => {
    primeAudio();
    setAuto(true);
    const a = shared;
    if (a && a.dataset.key === stepKey && a.currentTime > 0 && !a.ended) {
      void a.play().catch(() => sayStep());
      return;
    }
    if (a && a.dataset.key === stepKey && a.ended) return moveOnIn(400);
    sayStep();
  };

  const toggleSound = () => {
    const on = !soundRef.current;
    soundRef.current = on;
    setSound(on);
    try {
      localStorage.setItem(SOUND_PREF, on ? "1" : "0");
    } catch {
      /* private mode */
    }
    if (on) return;
    // she had already finished saying this step: it moves on as planned
    const said = shared?.dataset.key === stepKey && shared.ended;
    stopAudio();
    window.dispatchEvent(new Event(HUSH_EVENT));
    // otherwise the step carries on in writing, and moves on when there's been time to read it
    if (auto && !finished && !asking && !thinking && !said) sayStep();
  };

  const speakAnswer = async (text: string) => {
    const before = token.current;
    const r = await fetch("/api/elara/voice/prepare", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
    if (!r.ok) return;
    const url = ((await r.json()) as { url: string }).url;
    // turned off, or something else said, while it was being prepared
    if (!soundRef.current || token.current !== before) return;
    const mine = ++token.current;
    const a = player();
    a.onplay = () => mine === token.current && setPlaying(true);
    a.onpause = a.onended = a.onerror = () => mine === token.current && setPlaying(false);
    a.dataset.key = "";
    a.src = url;
    setAudio(a);
    a.play().catch(() => setPlaying(false));
  };

  const ask = async (raw: string) => {
    const q = raw.trim();
    if (!q || thinking) return;
    pause();
    stopAudio();
    setNote("");
    setThinking(true);
    setAnswer({ q, a: "" });
    setQuestion("");
    // "Let me check that for you" only for a real question: small talk is answered at once
    const chat = !!smallTalkKind(q);
    if (!chat) playClip(promptClipKey("checking"));
    try {
      const res = await fetch("/api/elara/chat", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: q, conversationId: conv.current, page: window.location.pathname, listening: sound && canSpeak }),
      });
      const j = (await res.json().catch(() => ({}))) as { answer?: string; conversationId?: number; error?: string; clip?: string };
      if (!res.ok) throw new Error(j.error || "Elara couldn't answer that just now. Try again in a moment.");
      conv.current = j.conversationId ?? conv.current;
      setAnswer({ q, a: j.answer ?? "" });
      // her recorded line for small talk; otherwise the answer's opening, streamed as it's made
      if (j.clip && playClip(j.clip)) return;
      if (soundRef.current && canSpeak && j.answer) await speakAnswer(chat ? j.answer : spokenOpening(j.answer));
    } catch (e) {
      setAnswer(null);
      setNote((e as Error).message);
    } finally {
      setThinking(false);
    }
  };

  // asking aloud (mic.ts): what's heard so far shows in the box, and it sends itself after a pause
  const mic = useMic({
    server: !!state?.listen,
    onWords: setQuestion,
    onSend: (text) => void ask(text),
    onHeard: (what) => {
      if (what === "nothing") playClip(promptClipKey("notfound"));
    },
  });
  const micPress = () => {
    if (mic.listening) return mic.sendNow();
    if (mic.active) return;
    primeAudio();
    pause();
    stopAudio();
    setQuestion("");
    setNote("");
    const key = promptClipKey("listening");
    if (!canPlay(key) || Date.now() - saidListeningAt < LISTENING_EVERY_MS) return mic.start();
    // her line is said once the microphone is open, and not taken for the question
    mic.start(
      () =>
        new Promise<number>((resolve) => {
          saidListeningAt = Date.now();
          const t = window.setTimeout(() => resolve(0), 4000);
          const done = () => {
            window.clearTimeout(t);
            resolve(0);
          };
          if (!playClip(key, { ended: done, failed: done })) done();
        }),
    );
  };

  // the microphone closes with the question box
  const cancelMic = mic.cancel;
  useEffect(() => {
    if (!asking && !finished) cancelMic();
  }, [asking, finished, cancelMic]);

  const toggleAsk = () => {
    if (!asking) pause();
    setAsking((v) => !v);
  };

  const running = auto && !finished;
  const face: CrystalMode = playing ? "speaking" : mic.listening || mic.state === "starting" ? "listening" : thinking || mic.hearing ? "thinking" : "idle";
  return (
    <>
      {spot && !asking && !finished && (
        <div className="elara-spot" aria-hidden="true" style={{ left: spot.left - 6, top: spot.top - 6, width: spot.width + 12, height: spot.height + 12 }} />
      )}
      <section className="elara-tutor" role="region" aria-label={`Tutorial: ${t.title}`} data-testid="elara-tutor">
        <div className="elara-tutor-head">
          <span className="elara-tutor-face" data-testid="elara-tutor-face">
            <ElaraCrystal size={40} mode={face} audio={audio} />
          </span>
          <div className="elara-tutor-title">
            <b>{t.title}</b>
            <span>{finished ? "The end" : `${pos + 1} of ${order.length}`}</span>
          </div>
          {canSpeak || state?.linesVoice || state?.playable.size ? (
            <button type="button" className="icon-btn" onClick={toggleSound} aria-pressed={sound} aria-label={sound ? "Sound on" : "Sound off"} title={sound ? "Sound on" : "Sound off"}>
              {sound ? <Volume2 size={17} /> : <VolumeX size={17} />}
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-sm btn-ghost elara-tutor-read"
            onClick={() => {
              onClose();
              nav(`/help/${t.id}`);
            }}
            title="Read this tutorial instead"
            data-testid="elara-tutor-read"
          >
            <BookOpen size={15} /> Read
          </button>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close the tutorial" title="Close">
            <X size={18} />
          </button>
        </div>

        {order.length > 1 && (
          <div className="elara-tutor-bar" role="group" aria-label="Steps" data-testid="elara-tutor-bar">
            {order.map((i, p) => (
              <button
                key={i}
                type="button"
                className={`elara-seg${finished || p < pos ? " done" : ""}${!finished && p === pos ? " now" : ""}`}
                onClick={() => jump(p)}
                aria-label={`Step ${p + 1}: ${t.steps[i]!.title}`}
                aria-current={!finished && p === pos ? "step" : undefined}
                title={t.steps[i]!.title}
              >
                <span ref={!finished && p === pos ? fill : undefined} />
              </button>
            ))}
          </div>
        )}

        <div className="elara-tutor-body" aria-live="polite">
          {finished ? (
            <div className="elara-tutor-say">
              <Markdown text={DONE_LINE} />
            </div>
          ) : (
            <>
              <h3>{s.title}</h3>
              <div className="elara-tutor-say">
                <Markdown text={s.say} />
              </div>
            </>
          )}
          {answer && (
            <div className="elara-tutor-answer">
              <div className="elara-q">{answer.q}</div>
              {answer.a ? (
                <Markdown text={answer.a} />
              ) : (
                <span className="muted">
                  <Loader2 size={14} className="elara-spin" /> Let me check that for you.
                </span>
              )}
            </div>
          )}
          {note && <div className="callout t-warn elara-note">{note}</div>}
        </div>

        {(asking || finished) && <MicBar mic={mic} />}
        {(asking || finished) && (
          <form
            className="elara-tutor-ask"
            onSubmit={(e) => {
              e.preventDefault();
              if (mic.listening) mic.sendNow();
              else if (!mic.active) void ask(question);
            }}
          >
            <input
              className="input"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={mic.active ? "Listening…" : "Ask Elara…"}
              aria-label="Your question"
              maxLength={2000}
              autoFocus={asking}
            />
            {mic.supported && (
              <button
                type="button"
                className={`icon-btn elara-mic${mic.active ? " on" : ""}`}
                onClick={micPress}
                disabled={mic.hearing || mic.state === "starting" || thinking}
                aria-pressed={mic.listening}
                aria-label={mic.listening ? "Send what you said" : "Ask aloud"}
                title={mic.listening ? "Send now" : "Ask aloud"}
                data-testid="elara-tutor-mic"
              >
                {mic.hearing || mic.state === "starting" ? <Loader2 size={17} className="elara-spin" /> : mic.listening ? <Send size={15} /> : <Mic size={17} />}
              </button>
            )}
            <button type="submit" className="icon-btn" disabled={!question.trim() || thinking || mic.active} aria-label="Send">
              <Send size={17} />
            </button>
          </form>
        )}

        <div className="elara-tutor-foot">
          {finished ? (
            <>
              <button type="button" className="btn btn-sm" onClick={() => jump(0)} data-testid="elara-tutor-again">
                <RotateCcw size={15} /> Start again
              </button>
              <button type="button" className="btn btn-sm btn-primary" onClick={onClose}>
                <Check size={15} /> Done
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-sm" onClick={() => jump(pos - 1)} disabled={pos === 0} aria-label="Back" title="Back">
                <ArrowLeft size={15} />
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={running ? pause : resume}
                aria-label={running ? "Pause" : "Play"}
                title={running ? "Pause" : "Play"}
                data-testid="elara-tutor-play"
              >
                {running ? <Pause size={15} /> : <Play size={15} />}
              </button>
              <button type="button" className={`btn btn-sm${asking ? " active" : ""}`} onClick={toggleAsk} aria-expanded={asking}>
                <MessageCircleQuestion size={15} /> Ask
              </button>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => jump(pos + 1)}>
                {last ? "Finish" : "Next"} <ArrowRight size={15} />
              </button>
            </>
          )}
        </div>
      </section>
    </>
  );
}
