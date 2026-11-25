// Daily 3: three questions from lessons already passed, one at a time, each marked straight away with the reason.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Check, Flame, PartyPopper, X } from "lucide-react";
import { api, errorText, type DailyAnswer, type DailyView } from "../api";
import { Text } from "../lesson/Blocks";
import { Alert, Spinner } from "../ui";
import { BackLink } from "../next";

const shuffle = (n: number) => {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
};

export function Daily() {
  const [view, setView] = useState<DailyView | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [finish, setFinish] = useState<{ xp: number; streak: number } | null>(null);

  useEffect(() => {
    api
      .get<DailyView>("/api/daily")
      .then(setView)
      .catch((e) => setError(errorText(e)));
  }, []);

  const orders = useMemo(() => (view ? view.items.map((i) => shuffle(i.options.length)) : []), [view?.items.length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <Alert>{error}</Alert>;
  if (!view) return <Spinner />;

  if (view.state === "locked")
    return (
      <div className="stack-lg fade-in">
        <div className="card empty-card">
          <h2>Daily 3 starts after your first lesson</h2>
        </div>
        <Link to="/" className="btn block">
          Back home
        </Link>
      </div>
    );

  // the first question not answered yet, or the last one answered (to show its result)
  const k = view.items.findIndex((i) => !i.result);
  const lastAnswered = [...view.items].reverse().find((i) => i.result);
  const current = k >= 0 ? view.items[k]! : null;
  const justAnswered = lastAnswered && (k < 0 || view.items.indexOf(lastAnswered) === k - 1) ? lastAnswered : null;

  async function answer() {
    if (!current) return;
    setBusy(true);
    setError("");
    try {
      const r = await api.post<DailyAnswer>("/api/daily/answer", { n: current.n, answer: picked });
      setView((v) => v && { ...v, items: v.items.map((i) => (i.n === current.n ? { ...i, result: { correct: r.correct, chosen: r.chosen, answer: r.answer } } : i)), state: r.done ? "done" : v.state, streak: r.streak ?? v.streak });
      if (r.done) setFinish({ xp: r.xp, streak: r.streak ?? 0 });
      setPicked([]);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const done = view.state === "done" || k < 0;
  const right = view.items.filter((i) => i.result?.correct).length;

  return (
    <div className="stack-lg fade-in daily">
      <div className="row">
        <div className="quiz-dots grow" aria-hidden="true">
          {view.items.map((i, n) => (
            <span key={n} className={i.result ? (i.result.correct ? "done" : "miss") : n === k ? "on" : ""} />
          ))}
        </div>
        {view.streak > 0 && (
          <span className="chip amber" aria-label={`${view.streak} days in a row`}>
            <Flame size={15} /> {view.streak}
          </span>
        )}
      </div>

      {justAnswered?.result && <ResultCard item={justAnswered} />}

      {current && !done && (
        <div className="quiz-card">
          <p className="tiny dim">{current.lesson.title}</p>
          <p className="lb-q big">
            <Text s={current.q} />
          </p>
          {current.multi && <p className="tiny dim">Choose all that apply.</p>}
          <div className="opts" role={current.multi ? "group" : "radiogroup"}>
            {orders[k]!.map((orig) => {
              const on = picked.includes(orig);
              return (
                <button
                  key={orig}
                  className={`opt ${on ? "on" : ""}`}
                  role={current.multi ? "checkbox" : "radio"}
                  aria-checked={on}
                  onClick={() => setPicked((p) => (current.multi ? (p.includes(orig) ? p.filter((x) => x !== orig) : [...p, orig]) : [orig]))}
                >
                  <span className={`mark ${current.multi ? "sq" : ""}`}>{on ? <Check size={14} /> : null}</span>
                  <span className="grow">
                    <Text s={current.options[orig]!} />
                  </span>
                </button>
              );
            })}
          </div>
          <button className="btn block" disabled={!picked.length || busy} onClick={answer}>
            {busy ? "Checking…" : "Check"} <ArrowRight size={18} />
          </button>
        </div>
      )}

      {done && (
        <div className="quiz-card result pass">
          <div className="row" style={{ alignItems: "flex-start" }}>
            <span className="result-ic">{right >= 2 ? <PartyPopper size={24} /> : <Check size={24} />}</span>
            <div className="grow stack" style={{ gap: 4 }}>
              <h2>
                {right} of {view.items.length} right
              </h2>
              {finish && finish.xp > 0 && <p className="xp-pop">+{finish.xp} Water XP</p>}
              <p className="small mid">Back tomorrow for three more.</p>
            </div>
          </div>
          <Link to="/" className="btn block">
            Back home
          </Link>
        </div>
      )}
      {!done && <BackLink to="/">Home</BackLink>}
    </div>
  );
}

function ResultCard({ item }: { item: DailyView["items"][number] }) {
  const r = item.result!;
  return (
    <div className={`daily-result ${r.correct ? "ok" : "no"}`} role="status">
      <span className="mark">{r.correct ? <Check size={14} /> : <X size={14} />}</span>
      <div className="grow">
        <p className="small" style={{ fontWeight: 650 }}>
          {r.correct ? "Right" : "Not quite"}: <Text s={item.q} />
        </p>
        {r.chosen.map((c, j) => (
          <p key={j} className="tiny mid">
            <Text s={c.why} />
          </p>
        ))}
        {!r.correct && (
          <p className="tiny" style={{ color: "var(--leaf)" }}>
            Right answer: {r.answer.map((n) => item.options[n]).join("; ")}
          </p>
        )}
      </div>
    </div>
  );
}
