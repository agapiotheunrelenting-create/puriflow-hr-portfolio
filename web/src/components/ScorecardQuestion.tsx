// One question of an interview scorecard, scored the panel's way: the note for the interviewer, what to read aloud and
// ask, probes, look-fors ticked U (unprompted) or P (after a probe), the answer key, red flags, a knock-out, the 1–5 score
// with the one the ticks suggest, and notes. Used by the panel's scorecard (InterviewRun) and by an interviewer sent the
// link (careers/InterviewerLink, 22 Nov 2026: "let them see the full scorecard with look-fors too").
import type { ReactNode } from "react";
import { AlertOctagon, Star } from "lucide-react";
import { suggestScore, type InterviewQuestion, type QuestionScore } from "@shared/interview";
import { Badge } from "../ui";

export function ScorecardQuestionCard({
  q,
  s,
  scale,
  onChange,
  extra,
  readOnly = false,
}: {
  q: InterviewQuestion;
  s?: QuestionScore;
  scale: { score: number; meaning: string }[];
  onChange: (p: Partial<QuestionScore>) => void;
  /** shown under the probes: the panel's AI follow-ups (InterviewRun) */
  extra?: ReactNode;
  /** an interviewer's scores once sent: shown, not changed */
  readOnly?: boolean;
}) {
  const sug = suggestScore(q, s);
  const ticks = s?.ticks ?? {};
  const setTick = (i: number, v: "U" | "P") => {
    const n = { ...ticks };
    if (n[i] === v) delete n[i];
    else n[i] = v;
    onChange({ ticks: n });
  };
  const toggle = (key: "redFlags" | "keyRows", i: number) => {
    const arr = s?.[key] ?? [];
    onChange({ [key]: arr.includes(i) ? arr.filter((x) => x !== i) : [...arr, i] });
  };
  return (
    <div className="q-card" style={{ borderColor: s?.knockout ? "var(--bad-bd)" : undefined }}>
      <div className="q-head">
        <div className="q-num" style={{ width: "auto", padding: "0 8px" }}>
          {q.code}
        </div>
        <h3 style={{ flex: 1 }}>{q.title}</h3>
        {q.star && (
          <Badge tone="warn">
            <Star size={12} /> priority
          </Badge>
        )}
        {q.knockout && (
          <Badge tone="bad">
            <AlertOctagon size={12} /> knock-out
          </Badge>
        )}
        {s?.score ? <Badge tone="info">Scored {s.score}</Badge> : null}
      </div>
      <fieldset className="q-body stack" style={{ gap: 12, border: 0, margin: 0, minWidth: 0 }} disabled={readOnly}>
        {q.interviewerNote && <div className="callout t-warn"><b>Interviewer only</b>{q.interviewerNote}</div>}
        {q.readAloud && (
          <div className="readaloud">
            <div className="label" style={{ marginBottom: 4 }}>Read aloud</div>
            <div className="pre">{q.readAloud}</div>
          </div>
        )}
        <div>
          <div className="label" style={{ marginBottom: 4 }}>Ask</div>
          <div className="ask pre">{q.ask}</div>
        </div>
        {!!q.followUps?.length && (
          <div>
            <div className="label">Follow-ups</div>
            <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
              {q.followUps.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
          </div>
        )}
        {!!q.probes?.length && (
          <details>
            <summary className="label" style={{ cursor: "pointer" }}>
              Probe only if not already covered
            </summary>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              {q.probes.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          </details>
        )}
        {extra}

        {q.lookFors.length > 0 && (
          <div>
            <div className="label" style={{ marginBottom: 6 }}>
              Strong answer raises — U = unprompted (full), P = after a probe (half)
            </div>
            {q.lookFors.map((l, i) => (
              <div key={i} className="lookfor">
                <div className="up-toggle" role="group" aria-label="Raised">
                  {l.mode !== "P" && (
                    <button className="u" aria-pressed={ticks[i] === "U"} onClick={() => setTick(i, "U")}>
                      U
                    </button>
                  )}
                  {l.mode !== "U" && (
                    <button className="p" aria-pressed={ticks[i] === "P"} onClick={() => setTick(i, "P")}>
                      P
                    </button>
                  )}
                </div>
                <span style={{ paddingTop: 6 }}>{l.text}</span>
              </div>
            ))}
          </div>
        )}

        {q.answerKey && (
          <div>
            <div className="label" style={{ marginBottom: 6 }}>
              Answer key — tick each problem the candidate found {q.answerKey.points ? `(${q.answerKey.points} points)` : ""}
            </div>
            {q.answerKey.rows.map((r, i) => (
              <label key={i} className="lookfor check">
                <input type="checkbox" checked={(s?.keyRows ?? []).includes(i)} onChange={() => toggle("keyRows", i)} />
                <span>
                  <b>{r.problem}</b>
                  <div className="muted">{r.strongAnswer}</div>
                </span>
              </label>
            ))}
            {q.answerKey.working && <div className="callout t-dim pre">{q.answerKey.working}</div>}
            {q.answerKey.scoring && <div className="dim pre" style={{ marginTop: 6 }}>{q.answerKey.scoring}</div>}
          </div>
        )}

        {q.redFlags.length > 0 && (
          <div>
            <div className="label" style={{ marginBottom: 6 }}>
              Red flags
            </div>
            {q.redFlags.map((r, i) => (
              <label key={i} className="lookfor check" style={{ background: (s?.redFlags ?? []).includes(i) ? "var(--bad-bg)" : undefined }}>
                <input type="checkbox" checked={(s?.redFlags ?? []).includes(i)} onChange={() => toggle("redFlags", i)} />
                <span>{r}</span>
              </label>
            ))}
          </div>
        )}

        {q.knockout && (
          // red only once ticked: an untouched question isn't a knock-out
          <label className={`check callout ${s?.knockout ? "t-bad" : "t-dim"}`}>
            <input type="checkbox" checked={!!s?.knockout} onChange={(e) => onChange({ knockout: e.target.checked })} />
            <span>
              <b>{s?.knockout ? "Knock-out triggered" : "Knock-out"}</b> {q.knockout}
            </span>
          </label>
        )}
        {q.scoringNote && <div className="dim pre">{q.scoringNote}</div>}

        <div className="row" style={{ alignItems: "flex-end", gap: 18 }}>
          <div>
            <div className="label" style={{ marginBottom: 6 }}>
              Score {sug ? <span className="dim">· suggested {sug}</span> : null}
            </div>
            <div className="score-pick" role="group" aria-label="Score 1 to 5">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  aria-pressed={s?.score === n}
                  className={sug === n && s?.score !== n ? "suggested" : ""}
                  title={scale.find((x) => x.score === n)?.meaning}
                  onClick={() => onChange({ score: s?.score === n ? undefined : n })}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
          <label className="field" style={{ flex: 1, minWidth: 220 }}>
            <span>Notes</span>
            <input className="input" value={s?.notes ?? ""} onChange={(e) => onChange({ notes: e.target.value })} placeholder="What they actually said…" />
          </label>
        </div>
        {s?.score && <div className="dim">{scale.find((x) => x.score === s.score)?.meaning}</div>}
      </fieldset>
    </div>
  );
}
