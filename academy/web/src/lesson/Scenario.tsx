// The two thinking exercises (the owner's spec of 17 Oct 2026, §5–6). "What would you do?": the learner chooses
// first, then every choice shows why, and the right way through. "Put in order": the learner numbers the tasks; any
// order that keeps the rules works (real work often allows more than one), and ours is shown with the reasons.
// Practice only: nothing here is marked or saved.
import { useState } from "react";
import { Check, RotateCcw, X } from "lucide-react";
import { brokenRules, DEBRIEF_PARTS, type Block, type DecideOption } from "@shared/lesson-format";
import { Text } from "./Blocks";

const GRADE: Record<DecideOption["grade"], string> = { best: "Best", fair: "Also reasonable", poor: "Not this one" };
const VERDICT: Record<DecideOption["grade"], string> = {
  best: "That's the best response.",
  fair: "That can work. The best response is marked.",
  poor: "Not this one. The best response is marked.",
};

function Situation({ title, lines, q }: { title: string; lines: string[]; q: string }) {
  return (
    <>
      <p className="lb-scen-title">
        <Text s={title} />
      </p>
      {lines.map((l, i) => (
        <p key={i} className="lb-scen-text">
          <Text s={l} />
        </p>
      ))}
      <p className="lb-q">
        <Text s={q} />
      </p>
    </>
  );
}

export function DecideBlock({ b }: { b: Extract<Block, { t: "decide" }> }) {
  const [picked, setPicked] = useState<number | null>(null);
  const done = picked !== null;
  return (
    <section className="lb-scen" aria-label="What would you do?">
      <span className="lb-tag">What would you do?</span>
      <Situation title={b.title} lines={b.situation} q={b.q} />
      <div className="opts">
        {b.options.map((o, i) => {
          const on = picked === i;
          return (
            <button key={i} className={`opt ${on ? "on" : ""} ${done ? o.grade : ""}`} aria-pressed={on} disabled={done && !on} onClick={() => !done && setPicked(i)}>
              <span className="mark">{done && on ? o.grade === "poor" ? <X size={14} /> : <Check size={14} /> : null}</span>
              <span className="grow">
                <Text s={o.text} />
                {done && (
                  <span className="why">
                    <b className={`lb-grade ${o.grade}`}>{GRADE[o.grade]}.</b> <Text s={o.why} />
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      {done && (
        <>
          <p className={`lb-verdict ${b.options[picked].grade === "poor" ? "bad" : "good"}`}>{VERDICT[b.options[picked].grade]}</p>
          <div className="lb-debrief">
            <p className="lb-debrief-head">The right way through</p>
            <dl>
              {b.debrief.map((d, i) => (
                <div key={i}>
                  <dt>{DEBRIEF_PARTS[d.part]}</dt>
                  <dd>
                    <Text s={d.text} />
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </>
      )}
    </section>
  );
}

export function OrderBlock({ b }: { b: Extract<Block, { t: "order" }> }) {
  const [order, setOrder] = useState<number[]>([]);
  const [checked, setChecked] = useState(false);
  const full = order.length === b.items.length;
  const broken = checked ? brokenRules(b, order) : [];
  const same = checked && order.every((x, i) => x === b.best[i]);
  const tap = (i: number) => {
    if (checked) return;
    setOrder((o) => (o.includes(i) ? o.filter((x) => x !== i) : [...o, i]));
  };
  return (
    <section className="lb-scen" aria-label="Put in order">
      <span className="lb-tag">Put in order</span>
      <Situation title={b.title} lines={b.situation} q={b.q} />
      {!checked && <p className="tiny dim">Tap them in your order; tap one again to take it out.</p>}
      <div className="opts">
        {b.items.map((it, i) => {
          const at = order.indexOf(i);
          return (
            <button key={i} className={`opt ${at >= 0 ? "on" : ""}`} aria-pressed={at >= 0} aria-label={at >= 0 ? `${it.text}: number ${at + 1}` : it.text} onClick={() => tap(i)} disabled={checked}>
              <span className="mark num">{at >= 0 ? at + 1 : null}</span>
              <span className="grow">
                <Text s={it.text} />
              </span>
            </button>
          );
        })}
      </div>
      {!checked ? (
        <div className="row" style={{ gap: 8 }}>
          <button className="btn sm" disabled={!full} onClick={() => setChecked(true)}>
            Check my order
          </button>
          {order.length > 0 && (
            <button className="btn ghost sm" onClick={() => setOrder([])}>
              Start again
            </button>
          )}
        </div>
      ) : (
        <>
          <p className={`lb-verdict ${broken.length ? "bad" : "good"}`}>
            {broken.length ? "Not quite: see what has to come first." : same ? "That's the order we'd choose too." : "Your order works. Here's ours, and why."}
          </p>
          {broken.length > 0 && (
            <ul className="lb-broken">
              {broken.map((r) => (
                <li key={r}>
                  <b>
                    <Text s={b.items[b.rules[r]!.first]!.text} />
                  </b>{" "}
                  comes before <Text s={b.items[b.rules[r]!.then]!.text} />: <Text s={b.rules[r]!.why} />
                </li>
              ))}
            </ul>
          )}
          <div className="lb-debrief">
            <p className="lb-debrief-head">Our order</p>
            <ol className="lb-our-order">
              {b.best.map((i) => (
                <li key={i}>
                  <b>
                    <Text s={b.items[i]!.text} />
                  </b>
                  <span>
                    <Text s={b.items[i]!.why} />
                  </span>
                </li>
              ))}
            </ol>
          </div>
          <button
            className="btn ghost sm"
            onClick={() => {
              setOrder([]);
              setChecked(false);
            }}
          >
            <RotateCcw size={15} /> Try again
          </button>
        </>
      )}
    </section>
  );
}
