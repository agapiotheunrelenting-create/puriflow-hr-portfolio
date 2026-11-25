// Aqua Quiz Arena: a round of quick-fire questions, drawn on the server from the lessons the player has passed. Each
// question is answered once and marked straight away with its reason; the round is scored from the server's record.
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Check, Flame, RotateCcw, X } from "lucide-react";
import { api, errorText, type QuizAnswer, type QuizFinish, type QuizLoaded } from "../api";
import { Text } from "../lesson/Blocks";
import { Alert, Spinner } from "../ui";
import { HowToButton, HowToCard, useHowTo } from "../arcade/HowToPlay";
import { BackLink } from "../next";
import { Stars } from "./PipeMaster";
import { reason } from "./CaseGame";

const BACK = "/arcade/quiz-arena";

export function QuizPlay() {
  const { n = "1" } = useParams();
  const nav = useNavigate();
  const [data, setData] = useState<QuizLoaded | null>(null);
  const how = useHowTo("quiz-arena");
  const [error, setError] = useState("");
  const [i, setI] = useState(0);
  const [picked, setPicked] = useState<number[]>([]);
  const [result, setResult] = useState<(QuizAnswer & { picked: number[] }) | null>(null);
  const [marks, setMarks] = useState<boolean[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<QuizFinish | null>(null);

  const load = () => {
    setData(null);
    setError("");
    setI(0);
    setPicked([]);
    setResult(null);
    setMarks([]);
    setDone(null);
    api
      .get<QuizLoaded>(`/api/arcade/quiz-arena/${n}`)
      .then(setData)
      .catch((e) => setError(errorText(e)));
  };
  useEffect(load, [n]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error && !data)
    return (
      <div className="reader pm case">
        <main className="pm-main">
          <Alert>{error}</Alert>
          <BackLink to={BACK}>All stages</BackLink>
        </main>
      </div>
    );
  if (!data) return <Spinner />;
  const cur = data.questions[i]!;
  const last = i === data.questions.length - 1;
  // right answers in a row, up to now
  let streak = 0;
  for (let k = marks.length - 1; k >= 0 && marks[k]; k--) streak++;

  async function check() {
    setBusy(true);
    setError("");
    try {
      const r = await api.post<QuizAnswer>(`/api/arcade/quiz-arena/${n}/answer`, { round: data!.round, i, answer: picked });
      setResult({ ...r, picked });
      setMarks((m) => [...m, r.correct]);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function onward() {
    if (!last) {
      setI(i + 1);
      setPicked([]);
      setResult(null);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    setBusy(true);
    try {
      setDone(await api.post<QuizFinish>(`/api/arcade/quiz-arena/${n}/finish`, { round: data!.round }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const s = data.stage;
  return (
    <div className="reader pm case">
      <header className="read-bar">
        <Link to={BACK} className="read-back" aria-label="All stages">
          <ArrowLeft size={20} />
          <span className="hide-sm">All stages</span>
        </Link>
        <div className="read-where grow">
          <span className="tiny dim">
            Aqua Quiz Arena · Stage {s.n} · {s.tier}
          </span>
          <span className="tiny">{s.title}</span>
        </div>
        {!how.open && <HowToButton onClick={how.show} />}
        {done?.ok ? <Stars n={done.best} /> : !done && streak >= 2 ? (
          <span className="chip amber quiz-streak" aria-label={`${streak} right in a row`}>
            <Flame size={14} /> {streak}
          </span>
        ) : data.state === "cleared" && !done ? <Stars n={data.stars} /> : null}
      </header>

      <main className="pm-main">
        {how.open && <HowToCard game={"quiz-arena"} onClose={how.close} />}
        {!done && (
          <>
            <div className="case-steps quiz-steps" role="img" aria-label={`Question ${i + 1} of ${data.questions.length}`}>
              {data.questions.map((_, k) => (
                <span key={k} className={k < marks.length ? (marks[k] ? "done" : "miss") : k === i ? "on" : ""} />
              ))}
            </div>

            <div className="quiz-card case-step fade-in" key={i}>
              <span className="chip dim quiz-from">{cur.lesson}</span>
              <p className="lb-q big">
                <Text s={cur.q} />
              </p>
              {cur.multi && <p className="tiny dim">Choose all that apply.</p>}
              <div className="opts" role={cur.multi ? "group" : "radiogroup"}>
                {cur.options.map((o, k) => {
                  const on = picked.includes(k);
                  const tone = result ? (result.answer.includes(k) ? "good" : result.picked.includes(k) && !result.correct ? "bad" : "") : "";
                  return (
                    <button
                      key={k}
                      className={`opt ${on ? "on" : ""} ${tone}`}
                      role={cur.multi ? "checkbox" : "radio"}
                      aria-checked={on}
                      disabled={!!result}
                      onClick={() => setPicked((p) => (cur.multi ? (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]) : [k]))}
                    >
                      <span className={`mark ${cur.multi ? "sq" : ""}`}>{on ? <Check size={14} /> : null}</span>
                      <span className="grow">
                        <Text s={o} />
                      </span>
                    </button>
                  );
                })}
              </div>

              {result && (
                <div className={`case-feedback ${result.correct ? "ok" : "no"}`} role="status">
                  <p className="case-verdict">
                    {result.correct ? <Check size={18} /> : <X size={18} />} {result.correct ? "Right" : "Not quite"}
                  </p>
                  {result.correct ? (
                    result.why
                      .map(reason)
                      .filter(Boolean)
                      .map((w, k) => (
                        <p key={k} className="small">
                          <Text s={w} />
                        </p>
                      ))
                  ) : (
                    <>
                      {result.chosen
                        .filter((c) => !c.right)
                        .map((c, k) => (
                          <p key={k} className="small">
                            <b>{c.text}:</b> <Text s={c.why} />
                          </p>
                        ))}
                      <p className="small case-right">
                        <b>The right answer:</b> {result.answer.map((k) => cur.options[k]).join("; ")}. <Text s={reason(result.why[0])} />
                      </p>
                    </>
                  )}
                </div>
              )}

              {error && <p className="small" style={{ color: "var(--bad)" }}>{error}</p>}

              {!result ? (
                <button className="btn block" disabled={!picked.length || busy} onClick={check}>
                  {busy ? "Checking…" : "Check"} <ArrowRight size={18} />
                </button>
              ) : (
                <button className="btn block" disabled={busy} onClick={onward}>
                  {last ? (busy ? "Finishing…" : "See your score") : "Next"} <ArrowRight size={18} />
                </button>
              )}
            </div>
          </>
        )}

        {done && (
          <div className={`quiz-card result fade-in pm-done ${done.ok ? "pass" : "fail"}`}>
            {done.ok && <Stars n={done.stars} size={30} />}
            <p className="quiz-score">
              {done.right}
              <span> / {done.of}</span>
            </p>
            <h2>{done.ok ? `Stage ${s.n} cleared` : "Not cleared yet"}</h2>
            {done.ok && done.xp > 0 && <p className="xp-pop">+{done.xp} Water XP</p>}
            {!done.ok && <p className="mid">{Math.ceil(done.of * 0.75)} right clears it.</p>}
            {done.revise.length > 0 && (
              <div className="quiz-revise">
                <span className="eyebrow">Go back over</span>
                {done.revise.map((l) => (
                  <Link key={l.id} to={`/lesson/${l.id}`} className="quiz-revise-link">
                    <span className="grow">{l.title}</span>
                    <ArrowRight size={16} />
                  </Link>
                ))}
              </div>
            )}
            {done.ok && done.next ? (
              <button className="btn block" onClick={() => nav(`${BACK}/${done.next}`)}>
                Next stage <ArrowRight size={18} />
              </button>
            ) : (
              <button className="btn block" onClick={load}>
                <RotateCcw size={17} /> {done.ok ? "Play again" : "Try a new round"}
              </button>
            )}
            <BackLink to={BACK}>All stages</BackLink>
          </div>
        )}
      </main>
    </div>
  );
}
