// The case games (RO Matchmaker, and the others on the same engine): the stage list, and a stage. A stage is a brief
// and its evidence, then decisions; each answer comes back with its reason, from the server, which keeps the first
// answers and decides the stars. A wrong critical decision means playing the stage again.
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Check, Lock, RotateCcw, X } from "lucide-react";
import { api, errorText, type ArcadeGame, type ArcadeStage, type ArcadeView, type CaseAnswer, type CaseFinish, type CaseLoaded } from "../api";
import { Blocks, Text } from "../lesson/Blocks";
import { Alert, Spinner } from "../ui";
import { BackLink, NextCard } from "../next";
import { Stars } from "./PipeMaster";
import { GameIcon } from "../arcade/icons";
import { HowToButton, HowToCard, useHowTo } from "../arcade/HowToPlay";
import { FillBoard, NumberInput, numberOf, OrderInput } from "../arcade/StepInputs";
import { GameBoard } from "../arcade/boards";
import { canShow3D } from "../arcade/three/support";
import { partOption } from "@shared/ro-models";

// the 3D view downloads only when a decision with a model opens
const Inspect3D = lazy(() => import("../arcade/three/Inspect3D"));

const TIER_ORDER = ["Easy", "Medium", "Hard", "Expert", "Themba's Expectations"];

export function useArcade() {
  const [games, setGames] = useState<ArcadeGame[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api
      .get<ArcadeView>("/api/arcade")
      .then((v) => setGames(v.games))
      .catch((e) => setError(errorText(e)));
  }, []);
  return { games, error };
}

/** A reason without its leading "Right:", for where the verdict already says so. */
export const reason = (w = "") => w.replace(/^Right\s*[.:,!]?\s*/, "").replace(/^./, (c) => c.toUpperCase());

export function lockLine(s: ArcadeStage) {
  if (!s.need) return null;
  if ("stage" in s.need) return `Clear stage ${s.need.stage} first`;
  return s.need.lesson ? `Pass “${s.need.lesson.title}” first` : s.need.soon ? "Coming soon" : "For another team";
}

export function CaseStages() {
  const { game: id = "" } = useParams();
  const { games, error } = useArcade();
  const [open, setOpen] = useState<number | null>(null);
  const how = useHowTo(id);
  if (error) return <Alert>{error}</Alert>;
  if (!games) return <Spinner />;
  const g = games.find((x) => x.id === id && (x.engine === "case" || x.engine === "ninja" || x.engine === "quiz"));
  if (!g) return <Alert>There's no such game.</Alert>;
  const stages = g.stages;
  const cleared = stages.filter((s) => s.state === "cleared").length;
  const forMe = stages.filter((s) => !(s.state === "locked" && s.need && "lesson" in s.need && !s.need.lesson && !s.need.soon)).length;
  const next = stages.find((s) => s.state === "open");
  const gate = stages.find((s) => s.state === "locked" && s.need && "lesson" in s.need && s.need.lesson);
  return (
    <div className="stack-lg fade-in">
      <BackLink to="/arcade">Arcade</BackLink>
      <section className="hero-card">
        <div className="spread">
          <div className="stack" style={{ gap: 4 }}>
            <h1>{g.title}</h1>
            <p className="sub">
              {cleared} of {forMe} stages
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
          <GameIcon id={g.id} size={40} />
        </div>
      </section>
      {how.open && <HowToCard game={g.id} onClose={how.close} />}
      {next ? (
        <NextCard chip={`Stage ${next.n} · ${next.tier}`} title={next.title} meta={`+${next.xp} Water XP`} to={`/arcade/${g.id}/${next.n}`} action="Play" />
      ) : gate?.need && "lesson" in gate.need && gate.need.lesson ? (
        <NextCard chip={`Stage ${gate.n} opens after a lesson`} title={gate.need.lesson.title} to={`/lesson/${gate.need.lesson.id}`} action="Open the lesson" />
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
                  <Link key={s.n} to={`/arcade/${g.id}/${s.n}`} className={`pm-tile ${s.state}`}>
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

// ---- a stage --------------------------------------------------------------------------------------------------------

type StepResult = CaseAnswer & { picked: number[] };

export function CasePlay() {
  const { game = "", n = "1" } = useParams();
  const nav = useNavigate();
  const [data, setData] = useState<CaseLoaded | null>(null);
  const how = useHowTo(game);
  const [error, setError] = useState("");
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<number[]>([]);
  const [numText, setNumText] = useState("");
  const [arrangement, setArrangement] = useState<number[]>([]);
  const [moves, setMoves] = useState<[number, number][]>([]);
  const [vessel, setVessel] = useState(0);
  const [result, setResult] = useState<StepResult | null>(null);
  const [firstMiss, setFirstMiss] = useState<boolean[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<CaseFinish | null>(null);
  const qRef = useRef<HTMLDivElement | null>(null);

  /** a decision's inputs, empty */
  const fresh = (x: CaseLoaded["stage"]["steps"][number] | null) => {
    setPicked([]);
    setNumText("");
    setArrangement(x ? x.items.map((_, i) => i) : []);
    setMoves([]);
    setVessel(0);
    setResult(null);
  };

  const load = () => {
    setData(null);
    setError("");
    setStep(0);
    fresh(null);
    setFirstMiss([]);
    setDone(null);
    api
      .get<CaseLoaded>(`/api/arcade/case/${game}/${n}`)
      .then((d) => {
        setData(d);
        const at = d.resume?.step ?? 0;
        setStep(at);
        fresh(d.stage.steps[at] ?? null);
        const missed: boolean[] = [];
        d.resume?.missed.forEach((x, i) => (x === null ? null : (missed[i] = x)));
        setFirstMiss(missed);
      })
      .catch((e) => setError(errorText(e)));
  };
  useEffect(load, [game, n]); // eslint-disable-line react-hooks/exhaustive-deps

  // a new decision scrolls into view (the brief stays above it)
  useEffect(() => {
    if (step > 0) qRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [step]);

  if (error && !data)
    return (
      <div className="reader pm case">
        <main className="pm-main">
          <Alert>{error}</Alert>
          <BackLink to={`/arcade/${game}`}>All stages</BackLink>
        </main>
      </div>
    );
  if (!data) return <Spinner />;
  const s = data.stage;
  const cur = s.steps[step]!;
  // an option that names a 3D part shows its name only
  const shown = (t: string) => (cur.model ? partOption(t).label : t);
  const last = step === s.steps.length - 1;

  const answer =
    cur.kind === "choice" ? picked : cur.kind === "number" ? (numberOf(numText) === null ? [] : [numberOf(numText)!]) : cur.kind === "order" ? arrangement : moves.flat();

  async function check() {
    if (!answer.length) return;
    setBusy(true);
    setError("");
    try {
      const r = await api.post<CaseAnswer>(`/api/arcade/case/${game}/${n}/answer`, { attempt: data!.attempt, version: data!.version, step, answer });
      setResult({ ...r, picked });
      setFirstMiss((m) => (m[step] === undefined ? Object.assign([...m], { [step]: !r.correct }) : m));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function onward() {
    if (!last) {
      setStep(step + 1);
      fresh(s.steps[step + 1]!);
      return;
    }
    setBusy(true);
    try {
      setDone(await api.post<CaseFinish>(`/api/arcade/case/${game}/${n}/finish`, { attempt: data!.attempt, version: data!.version }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  // only a right answer moves on; after a second miss the right one is shown, to choose
  const solved = !!result?.correct;
  const tierLabel = data.tier;

  return (
    <div className="reader pm case">
      <header className="read-bar">
        <Link to={`/arcade/${game}`} className="read-back" aria-label="All stages">
          <ArrowLeft size={20} />
          <span className="hide-sm">All stages</span>
        </Link>
        <div className="read-where grow">
          <span className="tiny dim">
            {data.game.title} · Stage {s.n} · {tierLabel}
          </span>
          <span className="tiny">{s.title}</span>
        </div>
        {!how.open && <HowToButton onClick={how.show} />}
        {done?.ok ? <Stars n={done.best} /> : data.state === "cleared" ? <Stars n={data.stars} /> : null}
      </header>

      <main className="pm-main">
        {how.open && <HowToCard game={game} onClose={how.close} />}
        {!done && (
          <>
            <GameBoard game={game} solved={step + (result?.correct ? 1 : 0)} total={s.steps.length} roles={s.steps.map((x) => x.role)} />
            <section className="case-brief" aria-label="The brief">
              <Blocks blocks={s.brief} />
            </section>

            <div className="case-steps" aria-hidden="true">
              {s.steps.map((_, i) => (
                <span key={i} className={i < step ? (firstMiss[i] ? "miss" : "done") : i === step ? "on" : ""} />
              ))}
            </div>

            <div className="quiz-card case-step" ref={qRef}>
              {cur.before.length > 0 && (
                <div className="case-new">
                  <span className="eyebrow">New information</span>
                  <Blocks blocks={cur.before} />
                </div>
              )}
              {(cur.role || cur.critical) && (
                <div className="chip-row">
                  {cur.role && <span className="chip role-chip">{cur.role}</span>}
                  {/* a wrong first answer here means playing the stage again: say so before they answer */}
                  {cur.critical && <span className="chip amber">Key decision</span>}
                </div>
              )}
              <p className="lb-q big">
                <Text s={cur.q} />
              </p>
              {cur.kind === "choice" && cur.model && canShow3D() && (
                <Suspense fallback={<div className="inspect3d-view loading" />}>
                  <Inspect3D
                    model={cur.model}
                    scene={cur.scene}
                    options={cur.options}
                    picked={picked}
                    answer={result?.answer ?? null}
                    disabled={!!result}
                    onPick={(i) => setPicked((p) => (cur.multi ? (p.includes(i) ? p.filter((x) => x !== i) : [...p, i]) : [i]))}
                  />
                </Suspense>
              )}
              {cur.kind === "choice" && (
                <>
                  {cur.multi && <p className="tiny dim">Choose all that apply.</p>}
                  <div className="opts" role={cur.multi ? "group" : "radiogroup"}>
                    {cur.options.map((o, i) => {
                      const on = picked.includes(i);
                      const isRight = result?.answer?.includes(i);
                      const wasChosen = result?.picked.includes(i);
                      const tone = result ? (isRight ? "good" : wasChosen && !result.correct ? "bad" : "") : "";
                      return (
                        <button
                          key={i}
                          className={`opt ${on ? "on" : ""} ${tone}`}
                          role={cur.multi ? "checkbox" : "radio"}
                          aria-checked={on}
                          disabled={!!result}
                          onClick={() => setPicked((p) => (cur.multi ? (p.includes(i) ? p.filter((x) => x !== i) : [...p, i]) : [i]))}
                        >
                          <span className={`mark ${cur.multi ? "sq" : ""}`}>{on ? <Check size={14} /> : null}</span>
                          <span className="grow">
                            <Text s={shown(o)} />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
              {cur.kind === "number" && <NumberInput value={numText} unit={cur.unit} onChange={setNumText} disabled={!!result} onEnter={() => !result && !busy && check()} />}
              {cur.kind === "order" && <OrderInput items={cur.items} arrangement={arrangement} onChange={setArrangement} placed={result?.placed ?? null} disabled={!!result} />}
              {cur.kind === "fill" && cur.fill && <FillBoard fill={cur.fill} moves={moves} onChange={setMoves} selected={vessel} onSelect={setVessel} disabled={!!result} />}

              {result && (
                <div className={`case-feedback ${result.correct ? "ok" : "no"}`} role="status">
                  <p className="case-verdict">
                    {result.correct ? <Check size={18} /> : <X size={18} />} {result.correct ? "Right" : "Not quite"}
                  </p>
                  {cur.kind === "choice" &&
                    result.chosen.map((c, i) => (
                      <p key={i} className="small">
                        <b>{shown(c.text)}:</b> <Text s={c.why} />
                      </p>
                    ))}
                  {cur.kind === "fill" && result.chosen[0] && <p className="small">{result.chosen[0].text}</p>}
                  {cur.kind !== "choice" && !result.correct && result.chosen[0]?.why && (
                    <p className="small">
                      <Text s={result.chosen[0].why} />
                    </p>
                  )}
                  {result.correct && cur.kind !== "choice" && result.why?.[0] && (
                    <p className="small">
                      <Text s={reason(result.why[0])} />
                    </p>
                  )}
                  {!result.correct && result.answer && (
                    <div className="small case-right">
                      {cur.kind === "choice" && (
                        <>
                          <b>The right answer:</b> {result.answer.map((i) => shown(cur.options[i]!)).join("; ")}. <Text s={reason(result.why?.[0])} />
                        </>
                      )}
                      {cur.kind === "number" && (
                        <>
                          <b>The right answer:</b> {result.answer[0]} {cur.unit}. <Text s={reason(result.why?.[0])} />
                        </>
                      )}
                      {cur.kind === "order" && (
                        <>
                          <b>The right order:</b>
                          <ol className="case-right-order">
                            {result.answer.map((k) => (
                              <li key={k}>{cur.items[k]}</li>
                            ))}
                          </ol>
                          <Text s={reason(result.why?.[0])} />
                        </>
                      )}
                      {cur.kind === "fill" && <Text s={reason(result.why?.[0])} />}
                    </div>
                  )}
                </div>
              )}

              {error && <p className="small" style={{ color: "var(--bad)" }}>{error}</p>}

              {!result ? (
                <button className="btn block" disabled={!answer.length || busy} onClick={check}>
                  {busy ? "Checking…" : "Check"} <ArrowRight size={18} />
                </button>
              ) : solved ? (
                <button className="btn block" disabled={busy} onClick={onward}>
                  {last ? (busy ? "Finishing…" : "Finish the stage") : "Next"} <ArrowRight size={18} />
                </button>
              ) : (
                <button
                  className="btn block"
                  onClick={() => {
                    // a choice or a figure starts again; an order or a fill stays as it was, to adjust
                    setResult(null);
                    setPicked([]);
                    setNumText("");
                  }}
                >
                  <RotateCcw size={17} /> Try again
                </button>
              )}
            </div>
          </>
        )}

        {done?.ok && (
          <div className="quiz-card result pass fade-in pm-done">
            <Stars n={done.stars} size={30} />
            <h2>Stage {s.n} cleared</h2>
            {done.xp > 0 && <p className="xp-pop">+{done.xp} Water XP</p>}
            <p className="mid">{done.learnt}</p>
            {done.next ? (
              <>
                <button className="btn block" onClick={() => nav(`/arcade/${game}/${done.next}`)}>
                  Next stage <ArrowRight size={18} />
                </button>
                <BackLink to={`/arcade/${game}`}>All stages</BackLink>
              </>
            ) : done.nextLesson ? (
              <>
                <p className="small mid">
                  Stage {s.n + 1} opens after <b>{done.nextLesson.title}</b>.
                </p>
                <Link to={`/lesson/${done.nextLesson.id}`} className="btn block">
                  Open the lesson <ArrowRight size={18} />
                </Link>
                <BackLink to={`/arcade/${game}`}>All stages</BackLink>
              </>
            ) : (
              <Link to={`/arcade/${game}`} className="btn block">
                All stages
              </Link>
            )}
          </div>
        )}

        {done && !done.ok && (
          <div className="quiz-card result fade-in pm-done">
            <h2>Not cleared yet</h2>
            <p className="mid">A key decision was missed first time:</p>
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
            <BackLink to={`/arcade/${game}`}>All stages</BackLink>
          </div>
        )}
      </main>
    </div>
  );
}
