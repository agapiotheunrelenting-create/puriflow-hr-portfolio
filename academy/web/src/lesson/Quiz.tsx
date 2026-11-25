// "Check your understanding": the lesson's marked questions, one at a time, options shuffled for each attempt.
// Marked by the Academy server. A pass needs 80 % and every "must get right" question; right answers are shown only
// after a pass, and a miss points back to the part of the lesson to re-read.
import { useMemo, useState } from "react";
import { ArrowRight, Check, CircleAlert, PartyPopper, RotateCcw, ShieldAlert, X } from "lucide-react";
import { api, errorText, type QuizQuestion, type QuizResult } from "../api";
import { AfterLesson } from "../next";
import { Text } from "./Blocks";
import { jump } from "./Reader";

const shuffle = (n: number) => {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
};

const newIdem = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

export function Quiz({
  lessonId,
  version,
  quiz,
  passedBefore,
  next,
  sectionLink,
  onPassed,
}: {
  lessonId: string;
  version: number;
  quiz: QuizQuestion[];
  passedBefore: number | null;
  /** undefined while the next lesson is being found */
  next: { id: string; title: string } | null | undefined;
  sectionLink: string;
  onPassed: (score: number) => void;
}) {
  const [stage, setStage] = useState<"intro" | "asking" | "result">("intro");
  const [attempt, setAttempt] = useState(0);
  const orders = useMemo(() => quiz.map((q) => shuffle(q.options.length)), [quiz, attempt]);
  const [i, setI] = useState(0);
  const [answers, setAnswers] = useState<number[][]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<(QuizResult & { xp?: number }) | null>(null);

  const q = quiz[i];
  const chosen = answers[i] ?? [];

  function start() {
    setAttempt((a) => a + 1);
    setAnswers([]);
    setI(0);
    setResult(null);
    setError("");
    setStage("asking");
    setTimeout(() => jump("check-your-understanding"), 30);
  }

  function pick(original: number) {
    setAnswers((all) => {
      const copy = [...all];
      const cur = copy[i] ?? [];
      copy[i] = q!.multi ? (cur.includes(original) ? cur.filter((x) => x !== original) : [...cur, original]) : [original];
      return copy;
    });
  }

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const r = await api.post<QuizResult & { xp?: number }>(`/api/learn/lesson/${lessonId}/quiz`, { version, answers: quiz.map((_, k) => answers[k] ?? []), idem: newIdem() });
      setResult(r);
      setStage("result");
      if (r.passed) onPassed(r.score);
      setTimeout(() => jump("check-your-understanding"), 30);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="quiz" id="check-your-understanding" aria-labelledby="quiz-title">
      {stage === "intro" && (
        <div className="quiz-card">
          <h2 id="quiz-title">Check your understanding</h2>
          <p className="mid">
            {quiz.length} question{quiz.length === 1 ? "" : "s"} · 80% to pass
          </p>
          {passedBefore !== null && (
            <p className="small" style={{ color: "var(--leaf)", fontWeight: 650 }}>
              <Check size={15} style={{ verticalAlign: -3 }} /> Passed · {passedBefore}%
            </p>
          )}
          <button className="btn block" onClick={start}>
            {passedBefore !== null ? "Take the check again" : "Start the check"} <ArrowRight size={18} />
          </button>
        </div>
      )}

      {stage === "asking" && q && (
        <div className="quiz-card">
          <div className="spread">
            <h2 id="quiz-title" className="small dim" style={{ fontWeight: 700 }}>
              Question {i + 1} of {quiz.length}
            </h2>
            {q.critical && (
              <span className="chip amber">
                <ShieldAlert size={14} /> Must get right
              </span>
            )}
          </div>
          <div className="quiz-dots" aria-hidden="true">
            {quiz.map((_, k) => (
              <span key={k} className={k < i ? "done" : k === i ? "on" : ""} />
            ))}
          </div>
          <p className="lb-q big">
            <Text s={q.q} />
          </p>
          {q.multi && <p className="tiny dim">Choose all that apply.</p>}
          <div className="opts" role={q.multi ? "group" : "radiogroup"}>
            {orders[i]!.map((orig) => {
              const on = chosen.includes(orig);
              return (
                <button key={orig} className={`opt ${on ? "on" : ""}`} role={q.multi ? "checkbox" : "radio"} aria-checked={on} onClick={() => pick(orig)}>
                  <span className={`mark ${q.multi ? "sq" : ""}`}>{on ? <Check size={14} /> : null}</span>
                  <span className="grow">
                    <Text s={q.options[orig]!} />
                  </span>
                </button>
              );
            })}
          </div>
          {error && (
            <p className="small" style={{ color: "var(--bad)" }}>
              {error}
            </p>
          )}
          <div className="spread">
            <button className="btn quiet" onClick={() => (i ? setI(i - 1) : setStage("intro"))}>
              Back
            </button>
            {i < quiz.length - 1 ? (
              <button className="btn" disabled={!chosen.length} onClick={() => setI(i + 1)}>
                Next <ArrowRight size={18} />
              </button>
            ) : (
              <button className="btn" disabled={!chosen.length || busy} onClick={submit}>
                {busy ? "Marking…" : "Submit answers"}
              </button>
            )}
          </div>
        </div>
      )}

      {stage === "result" && result && (
        <div className={`quiz-card result ${result.passed ? "pass" : "fail"}`}>
          <div className="row" style={{ alignItems: "flex-start" }}>
            <span className="result-ic">{result.passed ? <PartyPopper size={24} /> : <CircleAlert size={24} />}</span>
            <div className="grow">
              <h2 id="quiz-title">{result.passed ? "Lesson passed" : "Not yet"}</h2>
              <p className="mid">
                You scored <b>{result.score}%</b>.{" "}
                {result.passed
                  ? ""
                  : result.results.some((r) => r.critical && !r.correct)
                    ? "A must-get-right question was missed."
                    : "80% needed to pass."}
              </p>
              {result.passed && !!result.xp && <p className="xp-pop">+{result.xp} Water XP</p>}
            </div>
          </div>
          <ol className="result-list">
            {result.results.map((r, k) => (
              <li key={k} className={r.correct ? "ok" : "no"}>
                <span className="mark">{r.correct ? <Check size={14} /> : <X size={14} />}</span>
                <div className="grow">
                  <p className="small" style={{ fontWeight: 650 }}>
                    <Text s={quiz[k]!.q} />
                  </p>
                  {r.chosen.map((c, j) => (
                    <p key={j} className="tiny mid">
                      You chose: <Text s={c.text} /> — <Text s={c.why} />
                    </p>
                  ))}
                  {r.answer && !r.correct && (
                    <p className="tiny" style={{ color: "var(--leaf)" }}>
                      Right answer: {r.answer.map((n) => quiz[k]!.options[n]).join("; ")}
                    </p>
                  )}
                  {!r.correct && r.ref && !result.passed && (
                    <button className="link-btn tiny" onClick={() => jump(r.ref!)}>
                      Re-read this part
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ol>
          {result.passed ? (
            <AfterLesson next={next} back={sectionLink} />
          ) : (
            <div className="after-lesson">
              <button className="btn block" onClick={start}>
                <RotateCcw size={17} /> Try again
              </button>
              <button className="link-btn" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>
                Re-read the lesson
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
