// Questions to ask at the interview, to print (the owner, 21 Oct 2026). The candidate works them out on paper: first
// as they had them in the test, then the calculations once more with new numbers. The interviewer's copy has the
// candidate's test answer beside the right answer.
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Printer } from "lucide-react";
import { readAnswer } from "@shared/sheet";
import { api, fmtDate } from "../api";
import { Loading, useLoad } from "../ui";
import { formatResult } from "../components/Sheet";
import "../styles/interview-sheet.css";

type Resp = { choice?: number; choices?: number[]; values?: string[]; text?: string; order?: number[] } | null;
type Part = { label: string; unit?: string };
type Item = {
  idx: number;
  type: string;
  prompt: string;
  marks: number;
  parts: Part[] | null;
  options: { text: string; correct?: boolean; i: number }[] | null;
  sheet: { headers: string[]; rows: (string | number | null)[][]; total: number } | null;
  expected: unknown[] | null;
  references: { reference: string; value: unknown }[] | null;
  rank: { correct: { i: number; text: string }[] } | null;
  modelAnswer: string | null;
  lookFors: string[] | null;
  answer: Resp;
  fresh: { prompt: string; parts: Part[] | null; expected: unknown[] } | null;
};
type Sheet = { id: number; candidate: string; role: string; code: string; submittedAt: string | null; items: Item[] };

const letter = (k: number) => String.fromCharCode(65 + k);
const withUnit = (v: unknown, unit?: string) => {
  if (v === null || v === undefined) return "—";
  if (unit === "R" && typeof v === "number") return `R${v.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`;
  return `${formatResult(v)}${unit ? ` ${unit}` : ""}`;
};

/** What they answered in the test, as text. */
function theirAnswer(it: Item, i?: number): string {
  const r = it.answer;
  if (!r) return "blank";
  if (i !== undefined) {
    const raw = r.values?.[i]?.trim();
    if (!raw) return "blank";
    const { value, working } = readAnswer(raw);
    return working && value !== null ? `${raw} (= ${formatResult(value)})` : raw;
  }
  if (it.type === "mcq") {
    const k = it.options?.findIndex((o) => o.i === r.choice) ?? -1;
    return k >= 0 ? `${letter(k)}. ${it.options![k]!.text}` : "blank";
  }
  if (it.type === "multi") return (it.options ?? []).map((o, k) => (r.choices?.includes(o.i) ? letter(k) : "")).filter(Boolean).join(", ") || "blank";
  if (it.type === "rank") return (r.order ?? []).map((i2) => it.options?.find((o) => o.i === i2)?.text ?? "?").join(" → ") || "blank";
  return r.text?.trim() || "blank";
}

function Lines({ n }: { n: number }) {
  return (
    <div className="is-lines" aria-hidden>
      {Array.from({ length: n }, (_, k) => (
        <div key={k} />
      ))}
    </div>
  );
}

/** One question as the candidate gets it on paper: no answers. */
function OnPaper({ n, it, prompt, parts }: { n: number; it: Item; prompt: string; parts: Part[] | null }) {
  return (
    <div className="is-q">
      <div className="is-q-head">
        <b>{n}.</b> <span className="pre">{prompt}</span>
      </div>
      {it.type === "formula" && it.sheet && (
        <table className="is-table">
          <thead>
            <tr>
              <th />
              {it.sheet.headers.map((h, c) => (
                <th key={c}>
                  {letter(c)} · {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {it.sheet.rows.map((row, r) => (
              <tr key={r}>
                <td>{r + 2}</td>
                {row.map((v, c) => (
                  <td key={c}>{v ?? ""}</td>
                ))}
              </tr>
            ))}
            {it.sheet.total > it.sheet.rows.length && (
              <tr>
                <td colSpan={it.sheet.headers.length + 1} className="dim">
                  … {it.sheet.total} rows in all
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {(it.type === "mcq" || it.type === "multi" || it.type === "rank") && (
        <ol className="is-options" type="A">
          {it.options?.map((o) => (
            <li key={o.i}>{o.text}</li>
          ))}
        </ol>
      )}
      {parts?.map((p, i) => (
        <div key={i} className="is-part">
          <span>{p.label}</span>
          <span className="is-blank" />
          {p.unit && p.unit !== "R" ? <span>{p.unit}</span> : null}
        </div>
      ))}
      {(it.type === "numeric" || it.type === "formula") && <Lines n={3} />}
      {(it.type === "short" || it.type === "long") && <Lines n={it.type === "long" ? 8 : 4} />}
      {it.type === "rank" && <Lines n={2} />}
    </div>
  );
}

export function InterviewSheet() {
  const { id } = useParams();
  const { data, error, reload } = useLoad(() => api.get<Sheet>(`/api/attempts/${id}/interview-sheet`), [id]);
  if (!data) return <Loading error={error} onRetry={reload} />;
  const fresh = data.items.filter((it) => it.fresh);
  const head = (title: string) => (
    <div className="is-head">
      <h1>{title}</h1>
      <div>
        {data.candidate} · {data.role}
        {data.submittedAt ? ` · test of ${fmtDate(data.submittedAt)}` : ""}
      </div>
    </div>
  );
  return (
    <div className="content is">
      <div className="row-between no-print" style={{ marginBottom: 14 }}>
        <Link to={`/tests/${data.id}`} className="btn btn-ghost btn-sm">
          <ArrowLeft size={15} /> Result
        </Link>
        <button className="btn btn-primary" onClick={() => window.print()} disabled={!data.items.length}>
          <Printer size={16} /> Print
        </button>
      </div>
      {!data.items.length ? (
        <div className="empty muted">No questions chosen.</div>
      ) : (
        <>
          <section className="is-page">
            {head("Interview questions")}
            {data.items.map((it, k) => (
              <OnPaper key={it.idx} n={k + 1} it={it} prompt={it.prompt} parts={it.parts} />
            ))}
          </section>

          {fresh.length > 0 && (
            <section className="is-page">
              {head("The same questions, new numbers")}
              {fresh.map((it, k) => (
                <OnPaper key={it.idx} n={k + 1} it={it} prompt={it.fresh!.prompt} parts={it.fresh!.parts} />
              ))}
            </section>
          )}

          <section className="is-page">
            {head("Interviewer's copy")}
            {data.items.map((it, k) => (
              <div key={it.idx} className="is-q">
                <div className="is-q-head">
                  <b>{k + 1}.</b> <span className="dim">Question {it.idx + 1} in the test</span>
                  <div className="is-clamp">{it.prompt}</div>
                </div>
                <table className="is-table is-answers">
                  <thead>
                    <tr>
                      <th />
                      <th>Their test answer</th>
                      <th>Right answer</th>
                    </tr>
                  </thead>
                  <tbody>
                    {it.type === "numeric" &&
                      it.parts?.map((p, i) => (
                        <tr key={i}>
                          <td>{p.label}</td>
                          <td>{theirAnswer(it, i)}</td>
                          <td>{withUnit(it.expected?.[i], p.unit)}</td>
                        </tr>
                      ))}
                    {it.type === "formula" &&
                      it.parts?.map((p, i) => (
                        <tr key={i}>
                          <td>{p.label}</td>
                          <td>
                            <code>{it.answer?.values?.[i]?.trim() || "blank"}</code>
                          </td>
                          <td>
                            <code>{it.references?.[i]?.reference}</code> = {formatResult(it.references?.[i]?.value)}
                          </td>
                        </tr>
                      ))}
                    {(it.type === "mcq" || it.type === "multi") && (
                      <tr>
                        <td />
                        <td>{theirAnswer(it)}</td>
                        <td>
                          {(it.options ?? [])
                            .map((o, j) => (o.correct ? `${letter(j)}. ${o.text}` : ""))
                            .filter(Boolean)
                            .join("; ")}
                        </td>
                      </tr>
                    )}
                    {it.type === "rank" && (
                      <tr>
                        <td />
                        <td>{theirAnswer(it)}</td>
                        <td>{it.rank?.correct.map((c) => c.text).join(" → ")}</td>
                      </tr>
                    )}
                    {(it.type === "short" || it.type === "long") && (
                      <tr>
                        <td />
                        <td className="pre">{theirAnswer(it)}</td>
                        <td>
                          {it.modelAnswer && <div className="pre">{it.modelAnswer}</div>}
                          {!!it.lookFors?.length && (
                            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                              {it.lookFors.map((l, j) => (
                                <li key={j}>{l}</li>
                              ))}
                            </ul>
                          )}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                {it.fresh && (
                  <table className="is-table is-answers">
                    <thead>
                      <tr>
                        <th />
                        <th colSpan={2}>New numbers: right answer</th>
                      </tr>
                    </thead>
                    <tbody>
                      {it.fresh.parts?.map((p, i) => (
                        <tr key={i}>
                          <td>{p.label}</td>
                          <td colSpan={2}>{withUnit(it.fresh!.expected?.[i], p.unit)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
