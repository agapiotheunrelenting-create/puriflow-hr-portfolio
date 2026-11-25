// Pipe Master: the stage list, and the game. The phone runs the rules to show the water; a clear is sent as the list
// of moves and the Academy server replays it before anything counts (no XP from a tampered board).
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Check, Droplets, Hand, Lightbulb, Lock, Power, RefreshCw, RotateCw, Star, Undo2, Wrench } from "lucide-react";
import { allowed, applyMove, judge, NAMES, startBoard, type Flow, type Kind, type Move, type PipeStage, type Play } from "@shared/pipe-master";
import { api, errorText, type ArcadeStage, type ArcadeView } from "../api";
import { Text } from "../lesson/Blocks";
import { Alert, Spinner } from "../ui";
import { BackLink, NextCard } from "../next";
import { PieceIcon, PipeBoard, type Mark } from "../arcade/PipeBoard";
import { HowToButton, HowToCard, useHowTo } from "../arcade/HowToPlay";

const TIER_ORDER = ["Easy", "Medium", "Hard", "Expert", "Themba's Expectations"];

/** A short tap on phones that can (Android); nothing elsewhere. */
const buzz = () => {
  try {
    navigator.vibrate?.(12);
  } catch {
    /* not supported */
  }
};

export function Stars({ n, of = 3, size = 15 }: { n: number; of?: number; size?: number }) {
  return (
    <span className="stars" role="img" aria-label={`${n} of ${of} stars`}>
      {Array.from({ length: of }, (_, i) => (
        <Star key={i} size={size} className={i < n ? "on" : ""} />
      ))}
    </span>
  );
}

export function usePipeStages() {
  const [stages, setStages] = useState<ArcadeStage[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api
      .get<ArcadeView>("/api/arcade")
      .then((v) => setStages(v.games.find((g) => g.id === "pipe-master")?.stages ?? []))
      .catch((e) => setError(errorText(e)));
  }, []);
  return { stages, error };
}

export const nextStage = (stages: ArcadeStage[]) => stages.find((s) => s.state === "open") ?? null;

function lockLine(s: ArcadeStage) {
  if (!s.need) return null;
  if ("stage" in s.need) return `Clear stage ${s.need.stage} first`;
  return s.need.lesson ? `Pass “${s.need.lesson.title}” first` : s.need.soon ? "Coming soon" : "For another team";
}

export function PipeStages() {
  const { stages, error } = usePipeStages();
  const [open, setOpen] = useState<number | null>(null);
  const how = useHowTo("pipe-master");
  if (error) return <Alert>{error}</Alert>;
  if (!stages) return <Spinner />;
  const cleared = stages.filter((s) => s.state === "cleared").length;
  const next = nextStage(stages);
  const lessonGate = stages.find((s) => s.state === "locked" && s.need && "lesson" in s.need && s.need.lesson && stages[s.n - 2]?.state === "cleared");
  return (
    <div className="stack-lg fade-in">
      <BackLink to="/arcade">Arcade</BackLink>
      <section className="hero-card">
        <div className="spread">
          <div className="stack" style={{ gap: 4 }}>
            <h1>Pipe Master</h1>
            <p className="sub">
              {cleared} of {stages.length} stages
              {!how.open && (
                <>
                  {" · "}
                  <button className="howto-link" onClick={how.show}>
                    How to play
                  </button>
                </>
              )}
            </p>
          </div>
          <Droplets size={40} />
        </div>
      </section>
      {how.open && <HowToCard game="pipe-master" onClose={how.close} />}
      {next ? (
        <NextCard chip={`Stage ${next.n} · ${next.tier}`} title={next.title} meta={`+${next.xp} Water XP`} to={`/arcade/pipe-master/${next.n}`} action="Play" />
      ) : lessonGate?.need && "lesson" in lessonGate.need && lessonGate.need.lesson ? (
        <NextCard chip={`Stage ${lessonGate.n} opens after a lesson`} title={lessonGate.need.lesson.title} to={`/lesson/${lessonGate.need.lesson.id}`} action="Open the lesson" />
      ) : null}
      {TIER_ORDER.map((tier) => {
        const list = stages.filter((s) => s.tier === tier);
        if (!list.length) return null;
        return (
          <section key={tier} className="stack" aria-label={tier}>
            <h2 className="small dim" style={{ fontWeight: 700 }}>
              {tier}
            </h2>
            <div className="pm-tiles">
              {list.map((s) =>
                s.state === "locked" ? (
                  <button key={s.n} className="pm-tile locked" onClick={() => setOpen(open === s.n ? null : s.n)} aria-expanded={open === s.n}>
                    <span className="no">{s.n}</span>
                    <span className="grow t">{s.title}</span>
                    <Lock size={15} aria-label="Locked" />
                    {open === s.n && <span className="why tiny">{lockLine(s)}</span>}
                  </button>
                ) : (
                  <Link key={s.n} to={`/arcade/pipe-master/${s.n}`} className={`pm-tile ${s.state}`}>
                    <span className="no">{s.n}</span>
                    <span className="grow t">{s.title}</span>
                    {s.state === "cleared" ? <Stars n={s.stars} /> : <span className="chip">Play</span>}
                  </Link>
                ),
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// ---- the game -----------------------------------------------------------------------------------------------------

type Loaded = {
  stage: PipeStage;
  state: "open" | "cleared";
  stars: number;
  xp: number;
  check: { q: string; multi: boolean; options: string[] } | null;
  next: number | null;
};
type Cleared = { ok: true; stars: number; best: number; xp: number; firstClear: boolean; learnt: string; next: number | null; nextLesson: { id: string; title: string } | null };

export function PipeGame() {
  const { n = "1" } = useParams();
  const nav = useNavigate();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setData(null);
    setError("");
    api
      .get<Loaded>(`/api/arcade/pipe-master/${n}`)
      .then(setData)
      .catch((e) => setError(errorText(e)));
  }, [n]);

  if (error)
    return (
      <div className="reader-msg stack">
        <Alert>{error}</Alert>
        <Link to="/arcade/pipe-master" className="btn block">
          All stages
        </Link>
      </div>
    );
  if (!data) return <Spinner />;
  return <Game key={`${n}:${data.stage.version}`} data={data} onNext={(k) => nav(`/arcade/pipe-master/${k}`)} />;
}

function Game({ data, onNext }: { data: Loaded; onNext: (n: number) => void }) {
  const s = data.stage;
  const start = useMemo(() => startBoard(s), [s]);
  const how = useHowTo("pipe-master");
  const [history, setHistory] = useState<{ play: Play; moves: Move[] }>({ play: start, moves: [] });
  const [cursor, setCursor] = useState<number | null>(null);
  const [armed, setArmed] = useState<Kind | null>(null);
  const [result, setResult] = useState<Flow | null>(null);
  const [failedTests, setFailedTests] = useState(0);
  const [hints, setHints] = useState(0);
  const [seen, setSeen] = useState<Set<number>>(new Set());
  const [phase, setPhase] = useState<"play" | "check" | "done">("play");
  const [checkPick, setCheckPick] = useState<number[]>([]);
  const [checkWhy, setCheckWhy] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<Cleared | null>(null);
  const [stack, setStack] = useState<{ play: Play; moves: Move[] }[]>([]);

  const play = history.play;
  const live = useMemo(() => judge(s, play), [s, play]);
  const can = cursor !== null ? allowed(s, play, cursor) : null;
  const sel = cursor !== null ? play.board.cells[cursor] : null;

  const doMove = useCallback(
    (m: Move) => {
      const next = applyMove(s, history.play, m);
      if (!next) return false;
      setStack((st) => [...st, history]);
      setHistory({ play: next, moves: [...history.moves, m] });
      setResult(null);
      setError("");
      return true;
    },
    [s, history],
  );

  function undo() {
    const prev = stack[stack.length - 1];
    if (!prev) return;
    setStack(stack.slice(0, -1));
    setHistory(prev);
    setResult(null);
  }

  function reset() {
    setStack([]);
    setHistory({ play: start, moves: [] });
    setResult(null);
    setArmed(null);
    setCursor(null);
  }

  function tapCell(i: number) {
    if (busy) return;
    setCursor(i);
    setSeen((x) => new Set(x).add(i));
    const c = allowed(s, history.play, i);
    if (armed && c.place) {
      if (doMove({ t: "place", cell: i, kind: armed })) {
        buzz();
        if ((history.play.tray[armed] ?? 0) <= 1) setArmed(null);
      }
      return;
    }
    if (c.turn) doMove({ t: "turn", cell: i }) && buzz();
    else if (c.toggle) doMove({ t: "toggle", cell: i }) && buzz();
  }

  function test() {
    const r = judge(s, history.play);
    setResult(r);
    setSeen((x) => {
      const out = new Set(x);
      for (const [cell] of r.wet) if (history.play.board.cells[cell]?.fault === "cracked") out.add(cell);
      return out;
    });
    if (!r.ok) {
      setFailedTests((k) => k + 1);
      return;
    }
    // let the water run before moving on
    setBusy(true);
    const wait = matchMedia("(prefers-reduced-motion: reduce)").matches ? 300 : 1800;
    setTimeout(() => {
      setBusy(false);
      if (data.check) setPhase("check");
      else void submit();
    }, wait);
  }

  async function submit(check?: number[]) {
    setBusy(true);
    setError("");
    try {
      const r = await api.post<Cleared | { ok: false; check: { chosen: { why: string }[] } }>(`/api/arcade/pipe-master/${s.n}/clear`, {
        version: s.version,
        moves: history.moves,
        tests: failedTests,
        hints,
        ...(check ? { check } : {}),
      });
      if (!r.ok) {
        setCheckWhy(r.check.chosen.map((c) => c.why).join(" "));
        setCheckPick([]);
        return;
      }
      setDone(r);
      setPhase("done");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function onKey(e: KeyboardEvent<SVGSVGElement>) {
    const { cols, rows } = s;
    const cur = cursor ?? 0;
    const go = (to: number) => {
      e.preventDefault();
      setCursor(to);
      setSeen((x) => new Set(x).add(to));
    };
    if (e.key === "ArrowRight") return go(cur % cols < cols - 1 ? cur + 1 : cur);
    if (e.key === "ArrowLeft") return go(cur % cols > 0 ? cur - 1 : cur);
    if (e.key === "ArrowDown") return go(cur + cols < cols * rows ? cur + cols : cur);
    if (e.key === "ArrowUp") return go(cur - cols >= 0 ? cur - cols : cur);
    if (e.key === "Enter" || e.key === " ") return (e.preventDefault(), tapCell(cur));
    const k = e.key.toLowerCase();
    if (k === "r" && cursor !== null) doMove({ t: "turn", cell: cursor });
    else if (k === "v" && cursor !== null) doMove({ t: "toggle", cell: cursor });
    else if ((e.key === "Delete" || e.key === "Backspace") && cursor !== null) doMove({ t: "lift", cell: cursor });
    else if (k === "u") undo();
    else if (k === "t") test();
    else if (k === "h") setHints((h) => Math.min(h + 1, 3));
    else if (e.key === "Escape") (setArmed(null), setCursor(null));
  }

  const marks: Mark[] = result ? result.fails.map((f) => ({ cell: f.cell, kind: "fail" as const })) : [];
  const cracked = new Set([...seen].filter((c) => play.board.cells[c]?.fault === "cracked"));
  const describe = (i: number) => {
    const p = play.board.cells[i];
    if (!p) return allowed(s, play, i).place ? "Empty square" : "Empty";
    const bits = [p.label ?? NAMES[p.kind]];
    if (p.kind === "valve") bits.push(p.open ? "open" : "shut");
    if (p.kind === "gauge") bits.push(live.gauges.get(i) === "Low" ? "reading low" : "reading normal");
    if (seen.has(i) && p.fault === "cracked" && !p.replaced) bits.push("cracked");
    if (seen.has(i) && p.fault === "blocked" && !p.replaced) bits.push("housing discoloured");
    if (p.replaced) bits.push("new");
    return bits.join(", ");
  };
  const trayKinds = Object.keys(s.tray) as Kind[];

  return (
    <div className="reader pm">
      <header className="read-bar">
        <Link to="/arcade/pipe-master" className="read-back" aria-label="All stages">
          <ArrowLeft size={20} />
          <span className="hide-sm">All stages</span>
        </Link>
        <div className="read-where grow">
          <span className="tiny dim">
            Stage {s.n} · {data.stage.tier === "themba" ? "Themba's Expectations" : data.stage.tier[0]!.toUpperCase() + data.stage.tier.slice(1)}
          </span>
          <span className="tiny">{s.title}</span>
        </div>
        {!how.open && <HowToButton onClick={how.show} />}
        {(done || data.state === "cleared") && <Stars n={done ? done.best : data.stars} />}
      </header>

      <main className="pm-main">
        {how.open && <HowToCard game={"pipe-master"} onClose={how.close} />}
        {phase === "play" && (
          <>
            <p className="pm-brief">{s.brief}</p>
            <PipeBoard
              board={{ ...play.board, cells: play.board.cells.map((p, i) => (p?.fault === "blocked" && !seen.has(i) ? { ...p, fault: undefined } : p)) }}
              wet={result ? result.wet : null}
              cracked={cracked}
              gauges={live.gauges}
              marks={marks}
              cursor={cursor}
              onCell={tapCell}
              onKey={onKey}
              describe={describe}
            />

            <div className="pm-info" aria-live="polite">
              {result ? (
                result.ok ? (
                  <p className="pm-ok">
                    <Check size={16} /> The water runs right.
                  </p>
                ) : (
                  <ul className="pm-fails">
                    {[...new Set(result.fails.map((f) => f.text))].slice(0, 3).map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                )
              ) : sel ? (
                <p className="small">{describe(cursor!)}</p>
              ) : null}
              {hints > 0 && (
                <p className="pm-hint">
                  <Lightbulb size={15} /> {s.hints[hints - 1]}
                </p>
              )}
              {error && <p className="small" style={{ color: "var(--bad)" }}>{error}</p>}
            </div>

            {trayKinds.length > 0 && (
              <div className="pm-tray" role="toolbar" aria-label="Tray">
                {trayKinds.map((k) => {
                  const left = play.tray[k] ?? 0;
                  return (
                    <button key={k} className={`pm-piece ${armed === k ? "on" : ""}`} disabled={!left} aria-pressed={armed === k} onClick={() => setArmed(armed === k ? null : k)} title={NAMES[k]}>
                      <PieceIcon kind={k} />
                      <span className="tiny">{NAMES[k]}</span>
                      <b className="count">{left}</b>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="pm-actions">
              {can?.turn && (
                <button className="btn ghost sm" onClick={() => doMove({ t: "turn", cell: cursor! })}>
                  <RotateCw size={16} /> Turn
                </button>
              )}
              {can?.toggle && (
                <button className="btn ghost sm" onClick={() => doMove({ t: "toggle", cell: cursor! })}>
                  <Power size={16} /> {sel?.open ? "Close" : "Open"}
                </button>
              )}
              {can?.lift && (
                <button className="btn ghost sm" onClick={() => doMove({ t: "lift", cell: cursor! })}>
                  <Hand size={16} /> Lift
                </button>
              )}
              {can?.swap && (
                <button className="btn ghost sm" onClick={() => doMove({ t: "swap", cell: cursor! })}>
                  <Wrench size={16} /> Replace
                </button>
              )}
              <span className="grow" />
              <button className="icon-btn" onClick={undo} disabled={!stack.length} aria-label="Undo" title="Undo (U)">
                <Undo2 size={19} />
              </button>
              <button className="icon-btn" onClick={reset} disabled={!history.moves.length} aria-label="Start again" title="Start again">
                <RefreshCw size={19} />
              </button>
              <button className="icon-btn" onClick={() => setHints((h) => Math.min(h + 1, 3))} disabled={hints >= 3} aria-label="Hint" title="Hint (H)">
                <Lightbulb size={19} />
              </button>
            </div>
            <button className="btn block pm-test" onClick={test} disabled={busy}>
              <Droplets size={18} /> Test Flow
            </button>
            <p className="tiny dim pm-note">Simplified for training, not an installation guide.</p>
          </>
        )}

        {(phase === "check" || phase === "done") && result?.ok && (
          <PipeBoard still board={play.board} wet={result.wet} cracked={cracked} gauges={live.gauges} marks={[]} cursor={null} onCell={() => {}} onKey={() => {}} describe={() => ""} />
        )}

        {phase === "check" && data.check && (
          <div className="quiz-card fade-in">
            <p className="pm-ok">
              <Check size={16} /> The water runs right. One question to finish.
            </p>
            <p className="lb-q big">
              <Text s={data.check.q} />
            </p>
            <div className="opts" role={data.check.multi ? "group" : "radiogroup"}>
              {data.check.options.map((o, k) => {
                const on = checkPick.includes(k);
                return (
                  <button
                    key={k}
                    className={`opt ${on ? "on" : ""}`}
                    role={data.check!.multi ? "checkbox" : "radio"}
                    aria-checked={on}
                    onClick={() => setCheckPick((p) => (data.check!.multi ? (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]) : [k]))}
                  >
                    <span className={`mark ${data.check!.multi ? "sq" : ""}`}>{on ? <Check size={14} /> : null}</span>
                    <span className="grow">
                      <Text s={o} />
                    </span>
                  </button>
                );
              })}
            </div>
            {checkWhy && (
              <p className="small" style={{ color: "var(--bad)" }}>
                Not quite: <Text s={checkWhy} /> Try again.
              </p>
            )}
            {error && <p className="small" style={{ color: "var(--bad)" }}>{error}</p>}
            <button className="btn block" disabled={!checkPick.length || busy} onClick={() => submit(checkPick)}>
              {busy ? "Checking…" : "Finish the stage"} <ArrowRight size={18} />
            </button>
          </div>
        )}

        {phase === "done" && done && (
          <div className="quiz-card result pass fade-in pm-done">
            <Stars n={done.stars} size={30} />
            <h2>Stage {s.n} cleared</h2>
            {done.xp > 0 && <p className="xp-pop">+{done.xp} Water XP</p>}
            <p className="mid">{done.learnt}</p>
            {done.next ? (
              <>
                <button className="btn block" onClick={() => onNext(done.next!)}>
                  Next stage <ArrowRight size={18} />
                </button>
                <BackLink to="/arcade/pipe-master">All stages</BackLink>
              </>
            ) : done.nextLesson ? (
              <>
                <p className="small mid">
                  Stage {s.n + 1} opens after <b>{done.nextLesson.title}</b>.
                </p>
                <Link to={`/lesson/${done.nextLesson.id}`} className="btn block">
                  Open the lesson <ArrowRight size={18} />
                </Link>
                <BackLink to="/arcade/pipe-master">All stages</BackLink>
              </>
            ) : (
              <Link to="/arcade/pipe-master" className="btn block">
                All stages
              </Link>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
