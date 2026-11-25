// Water Ninja: each wave names a rule and the tokens float in; slice every one that fits and leave the rest. Every tap
// is judged on the server; a wrong slice costs that wave, like a wrong first answer in the case games. A clean wave
// moves straight on; a wave with a miss stops to show why.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Check, Flame, RotateCcw, Timer, X } from "lucide-react";
import { api, errorText, type CaseFinish, type CaseLoaded } from "../api";
import { Blocks, Text } from "../lesson/Blocks";
import { Alert, Spinner } from "../ui";
import { HowToButton, HowToCard, useHowTo } from "../arcade/HowToPlay";
import { BackLink } from "../next";
import { Stars } from "./PipeMaster";
import { reason } from "./CaseGame";
import { PartIcon } from "../arcade/parts";
import { ninjaToken } from "../../../../shared/water-ninja";

const GAME = "water-ninja";
const BACK = `/arcade/${GAME}`;
type Tap = { state: "pending" | "right" | "wrong"; why?: string };
type TapResult = { right: boolean; why: string; left: number; done: boolean };

const shuffle = (n: number) => {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
};
const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const bestKey = (n: string) => `pa:ninja:best:${n}`;
function readBest(n: string) {
  try {
    return Number(localStorage.getItem(bestKey(n))) || null;
  } catch {
    return null;
  }
}

export function NinjaPlay() {
  const { n = "1" } = useParams();
  const nav = useNavigate();
  const [data, setData] = useState<CaseLoaded | null>(null);
  const how = useHowTo("water-ninja");
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"intro" | "play" | "review" | "done">("intro");
  const [w, setW] = useState(0);
  const [taps, setTaps] = useState<Record<number, Tap>>({});
  const [left, setLeft] = useState(0);
  const [missed, setMissed] = useState<boolean[]>([]);
  const [toast, setToast] = useState<{ text: string; why: string } | null>(null);
  const [combo, setCombo] = useState(0);
  const [clean, setClean] = useState(false);
  const [started, setStarted] = useState(0);
  const [now, setNow] = useState(0);
  const [time, setTime] = useState<{ ms: number; best: number | null; record: boolean } | null>(null);
  const [done, setDone] = useState<CaseFinish | null>(null);
  const closed = useRef(false); // the wave is done: no more taps on it
  const waveMiss = useRef(false);
  const reviewRef = useRef<HTMLDivElement | null>(null);

  const load = () => {
    setData(null);
    setError("");
    setPhase("intro");
    setW(0);
    setTaps({});
    setMissed([]);
    setToast(null);
    setCombo(0);
    setDone(null);
    setTime(null);
    closed.current = false;
    waveMiss.current = false;
    api
      .get<CaseLoaded>(`/api/arcade/case/${GAME}/${n}`)
      .then((d) => {
        setData(d);
        setLeft(d.stage.steps[0]?.pick ?? 0);
      })
      .catch((e) => setError(errorText(e)));
  };
  useEffect(load, [n]); // eslint-disable-line react-hooks/exhaustive-deps

  // the stopwatch, while a stage is being played
  useEffect(() => {
    if (phase !== "play" && phase !== "review") return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    if (phase === "review") reviewRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [phase]);

  const wave = data?.stage.steps[w];
  const order = useMemo(() => (wave ? shuffle(wave.options.length) : []), [data, w]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error && !data)
    return (
      <div className="reader pm case ninja">
        <main className="pm-main">
          <Alert>{error}</Alert>
          <BackLink to={BACK}>All stages</BackLink>
        </main>
      </div>
    );
  if (!data || !wave) return <Spinner />;
  const s = data.stage;
  const last = w === s.steps.length - 1;

  async function finish() {
    try {
      const r = await api.post<CaseFinish>(`/api/arcade/case/${GAME}/${n}/finish`, { attempt: data!.attempt, version: data!.version });
      const ms = Date.now() - started;
      const best = readBest(n);
      const record = r.ok && (!best || ms < best);
      if (record)
        try {
          localStorage.setItem(bestKey(n), String(ms));
        } catch {
          /* a private window: the time just isn't kept */
        }
      setTime({ ms, best, record });
      setDone(r);
      setPhase("done");
    } catch (e) {
      setError(errorText(e));
    }
  }

  function next() {
    closed.current = false;
    waveMiss.current = false;
    setToast(null);
    setClean(false);
    if (last) return void finish();
    setW(w + 1);
    setTaps({});
    setLeft(s.steps[w + 1]!.pick);
    setPhase("play");
  }

  async function tap(i: number) {
    if (phase !== "play" || taps[i] || closed.current) return;
    setTaps((t) => ({ ...t, [i]: { state: "pending" } }));
    try {
      const r = await api.post<TapResult>(`/api/arcade/case/${GAME}/${n}/tap`, { attempt: data!.attempt, version: data!.version, step: w, option: i });
      setTaps((t) => ({ ...t, [i]: { state: r.right ? "right" : "wrong", why: r.why } }));
      setLeft((l) => Math.min(l, r.left));
      if (r.right) {
        setCombo((c) => c + 1);
      } else {
        waveMiss.current = true;
        setCombo(0);
        setMissed((m) => Object.assign([...m], { [w]: true }));
        setToast({ text: ninjaToken(wave!.options[i]!)?.label ?? "", why: r.why });
      }
      if (r.done) {
        closed.current = true;
        if (!waveMiss.current) {
          setClean(true);
          setTimeout(next, 900);
        } else setTimeout(() => setPhase("review"), 700);
      }
    } catch (e) {
      setTaps((t) => {
        const c = { ...t };
        delete c[i];
        return c;
      });
      setError(errorText(e));
    }
  }

  return (
    <div className="reader pm case ninja">
      <header className="read-bar">
        <Link to={BACK} className="read-back" aria-label="All stages">
          <ArrowLeft size={20} />
          <span className="hide-sm">All stages</span>
        </Link>
        <div className="read-where grow">
          <span className="tiny dim">
            Water Ninja · Stage {s.n} · {data.tier}
          </span>
          <span className="tiny">{s.title}</span>
        </div>
        {!how.open && <HowToButton onClick={how.show} />}
        {phase === "play" || phase === "review" ? (
          <>
            {combo >= 3 && (
              <span className="chip amber quiz-streak" aria-label={`${combo} in a row`}>
                <Flame size={14} /> {combo}
              </span>
            )}
            <span className="chip dim ninja-clock">
              <Timer size={13} /> {clock(Math.max(0, now - started))}
            </span>
          </>
        ) : done?.ok ? (
          <Stars n={done.best} />
        ) : data.state === "cleared" ? (
          <Stars n={data.stars} />
        ) : null}
      </header>

      <main className="pm-main">
        {how.open && <HowToCard game={"water-ninja"} onClose={how.close} />}
        {phase === "intro" && (
          <div className="quiz-card ninja-intro fade-in">
            <div className="ninja-intro-art" aria-hidden="true">
              {(["cartridge-pp", "bottle-20", "membrane"] as const).map((id, k) => (
                <span key={id} className="ninja-bubble" style={{ animationDelay: `${k * 0.4}s` }}>
                  <PartIcon id={id} size={38} />
                </span>
              ))}
            </div>
            <h2>{s.title}</h2>
            <Blocks blocks={s.brief} />
            <button
              className="btn block"
              onClick={() => {
                setStarted(Date.now());
                setNow(Date.now());
                setPhase("play");
              }}
            >
              Start <ArrowRight size={18} />
            </button>
          </div>
        )}

        {(phase === "play" || phase === "review") && (
          <>
            <div className="case-steps quiz-steps" role="img" aria-label={`Wave ${w + 1} of ${s.steps.length}`}>
              {s.steps.map((_, k) => (
                <span key={k} className={k < w ? (missed[k] ? "miss" : "done") : k === w ? "on" : ""} />
              ))}
            </div>

            <div className="ninja-rule" key={`r${w}`}>
              <p className="lb-q big">
                <Text s={wave.q} />
              </p>
              <div className="chip-row">
                <span className={`chip ${left ? "" : "leaf"}`} aria-live="polite">
                  {left ? `${left} to find` : "All found"}
                </span>
                {wave.critical && <span className="chip amber">Key wave</span>}
              </div>
            </div>

            <div className={`ninja-field ${clean ? "clean" : ""}`} key={`f${w}`}>
              {order.map((i, k) => {
                const t = ninjaToken(wave.options[i]!);
                if (!t) return null;
                const st = taps[i]?.state;
                return (
                  <button
                    key={i}
                    className={`ninja-token ${st ?? ""}`}
                    style={{ animationDelay: `${k * 70}ms`, ["--bob" as string]: `${2.4 + ((k * 37) % 10) / 10}s` }}
                    onClick={() => tap(i)}
                    disabled={phase !== "play" || !!st}
                    aria-label={t.label}
                    aria-pressed={!!st}
                  >
                    <span className="ninja-bubble">
                      <PartIcon id={t.icon} />
                      {st === "right" && (
                        <>
                          <span className="ninja-slash" aria-hidden="true" />
                          <span className="ninja-splash" aria-hidden="true">
                            {Array.from({ length: 6 }, (_, d) => (
                              <i key={d} style={{ ["--a" as string]: `${d * 60}deg` }} />
                            ))}
                          </span>
                          <span className="ninja-badge ok">
                            <Check size={13} />
                          </span>
                        </>
                      )}
                      {st === "wrong" && (
                        <span className="ninja-badge no">
                          <X size={13} />
                        </span>
                      )}
                    </span>
                    <span className="ninja-label">{t.label}</span>
                  </button>
                );
              })}
              {clean && (
                <span className="ninja-clean" aria-live="polite">
                  Clean!
                </span>
              )}
            </div>

            {toast && phase === "play" && (
              <div className="case-feedback no ninja-toast fade-in" role="status">
                <p className="small">
                  <b>{toast.text}:</b> <Text s={toast.why} />
                </p>
              </div>
            )}

            {phase === "review" && (
              <div className="quiz-card fade-in ninja-review" role="status" ref={reviewRef}>
                <ul className="ninja-whys">
                  {wave.options.map((o, i) => {
                    const t = ninjaToken(o);
                    const st = taps[i]?.state;
                    if (!t || !st) return null;
                    return (
                      <li key={i} className={st}>
                        {st === "right" ? <Check size={15} /> : <X size={15} />}
                        <span>
                          <b>{t.label}:</b> <Text s={st === "right" ? reason(taps[i]!.why) || "Right." : taps[i]!.why!} />
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <button className="btn block" onClick={next}>
                  {last ? "Finish the stage" : "Next wave"} <ArrowRight size={18} />
                </button>
              </div>
            )}
            {error && <p className="small" style={{ color: "var(--bad)" }}>{error}</p>}
          </>
        )}

        {phase === "done" && done?.ok && (
          <div className="quiz-card result pass fade-in pm-done">
            <Stars n={done.stars} size={30} />
            <h2>Stage {s.n} cleared</h2>
            {done.xp > 0 && <p className="xp-pop">+{done.xp} Water XP</p>}
            {time && (
              <p className="chip dim">
                <Timer size={13} /> {clock(time.ms)}
                {time.record && time.best ? " · new best" : time.best ? ` · best ${clock(time.best)}` : ""}
              </p>
            )}
            <p className="mid">{done.learnt}</p>
            {done.next ? (
              <>
                <button className="btn block" onClick={() => nav(`${BACK}/${done.next}`)}>
                  Next stage <ArrowRight size={18} />
                </button>
                <button className="btn ghost block" onClick={load}>
                  <RotateCcw size={17} /> Play again
                </button>
              </>
            ) : done.nextLesson ? (
              <>
                <p className="small mid">
                  Stage {s.n + 1} opens after <b>{done.nextLesson.title}</b>.
                </p>
                <Link to={`/lesson/${done.nextLesson.id}`} className="btn block">
                  Open the lesson <ArrowRight size={18} />
                </Link>
              </>
            ) : (
              <button className="btn block" onClick={load}>
                <RotateCcw size={17} /> Play again
              </button>
            )}
            <BackLink to={BACK}>All stages</BackLink>
          </div>
        )}

        {phase === "done" && done && !done.ok && (
          <div className="quiz-card result fail fade-in pm-done">
            <h2>Not cleared yet</h2>
            <p className="mid">A key wave had a wrong slice:</p>
            <ul className="case-missed">
              {done.critical.map((q) => (
                <li key={q}>
                  <Text s={q} />
                </li>
              ))}
            </ul>
            <p className="mid">{done.learnt}</p>
            <button className="btn block" onClick={load}>
              <RotateCcw size={17} /> Play it again
            </button>
            <BackLink to={BACK}>All stages</BackLink>
          </div>
        )}
      </main>
    </div>
  );
}
