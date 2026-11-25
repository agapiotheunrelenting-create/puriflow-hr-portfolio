import "../styles/engine.css";

/** What the server sends for an ordering question (reviewItem().rank). */
export type RankReview = {
  correct: { i: number; text: string; why?: string }[];
  shown: number[];
  candidate: { i: number; text: string; position: number; correctPosition: number }[] | null;
};

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/**
 * Staff view of an ordering question: the right order next to the candidate's (green = right place, amber = moved).
 * With answered={false} (question bank) it shows the right order only.
 */
export function RankCompare({ rank, answered = true }: { rank: RankReview; answered?: boolean }) {
  return (
    <div className={`rank-compare${answered ? "" : " single"}`}>
      <div>
        <div className="label">Right order</div>
        <ol>
          {rank.correct.map((c, k) => (
            <li key={c.i}>
              <span className="rank-num">{k + 1}</span>
              <span>
                {c.text}
                {c.why && <span className="why">{c.why}</span>}
              </span>
            </li>
          ))}
        </ol>
      </div>
      {answered && (
        <div>
          <div className="label">Candidate's order</div>
          {rank.candidate ? (
            <ol>
              {rank.candidate.map((c) => {
                const ok = c.position === c.correctPosition;
                return (
                  <li key={c.i} className={ok ? "ok" : "off"}>
                    <span className="rank-num">{c.position}</span>
                    <span>
                      {c.text}
                      <span className="why">{ok ? "Right place" : `Belongs ${ordinal(c.correctPosition)}`}</span>
                    </span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <div className="dim" style={{ marginTop: 6 }}>
              No order given. Scores 0.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
