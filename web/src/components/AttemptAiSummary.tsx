// Compact AI evaluation card for one submitted assessment (recommendation, top strengths/concerns, review state).
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Sparkles, Loader2 } from "lucide-react";
import { api, fmtDate } from "../api";
import { useAuth } from "../auth";
import { Loading, ScoreRing, useLoad } from "../ui";
import { RecBadge, ReviewBadge } from "./reviewBits";
import "../styles/review.css";
import { countOf } from "@shared/words";

type Point = { point: string; evidence: string };
type Summary = {
  id: number;
  status: string;
  mode: string;
  role: string;
  submittedAt: string | null;
  overall: number | null;
  pendingManual: number;
  recommendation: string | null;
  reviewStatus: string;
  outcome: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  violations: number;
  ai: { recommendation: string; summary: string; strengths: Point[]; concerns: Point[]; concernsAreWeaknesses: boolean } | null;
  aiError: string | null;
  aiEnabled: boolean;
};

export function AttemptAiSummary({ attemptId, title = "Assessment", note }: { attemptId: number; title?: string; note?: ReactNode }) {
  const { can } = useAuth();
  const { data, error } = useLoad(() => api.get<Summary>(`/api/attempts/${attemptId}/summary`), [attemptId]);
  if (error)
    return (
      <div className="card card-pad">
        <div className="label">{title}</div>
        <p className="muted" style={{ margin: "8px 0 0" }}>
          Couldn't load the results: {error}
        </p>
      </div>
    );
  if (!data)
    return (
      <div className="card card-pad">
        <Loading />
      </div>
    );
  const s = data;
  const submitted = s.status === "submitted";
  return (
    <div className="card card-pad ai-sum">
      <div className="row-between">
        <div className="label">{title}</div>
        {submitted && <ReviewBadge status={s.reviewStatus} outcome={s.outcome} />}
      </div>
      <div className="ai-sum-top">
        <ScoreRing value={s.overall} label={`Assessment score ${s.overall ?? "not final"}`} />
        <div className="stack" style={{ gap: 6 }}>
          <div className="rv-recs">
            {/* the score's band, labelled as such: beside HR's "Passed" a bare "Needs further review" read as a contradiction */}
            {submitted && <span className="dim">Score band</span>}
            {submitted ? <RecBadge id={s.recommendation} /> : <span className="muted">{s.status === "in_progress" ? "Writing now" : "Not submitted yet"}</span>}
            {s.ai && <RecBadge id={s.ai.recommendation} ai />}
          </div>
          <div className="dim">
            {s.role} · {s.mode === "remote" ? "remote" : "at office"}
            {s.submittedAt ? ` · ${fmtDate(s.submittedAt)}` : ""}
            {s.violations ? ` · ${countOf(s.violations, "warning")}` : ""}
            {s.reviewStatus === "confirmed" && s.confirmedBy ? ` · confirmed by ${s.confirmedBy}` : ""}
          </div>
          {note}
        </div>
      </div>

      {s.ai ? (
        <>
          {s.ai.strengths.length > 0 && (
            <div>
              <div className="ai-sum-h">Strengths</div>
              <ul>
                {s.ai.strengths.map((p, i) => (
                  <li key={i}>
                    {p.point} <span className="rv-evidence">{p.evidence}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {s.ai.concerns.length > 0 && (
            <div>
              <div className="ai-sum-h">{s.ai.concernsAreWeaknesses ? "Weaknesses" : "Concerns"}</div>
              <ul>
                {s.ai.concerns.map((p, i) => (
                  <li key={i}>
                    {p.point} <span className="rv-evidence">{p.evidence}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="rv-ai-tag">
            <Sparkles size={12} /> AI suggestion — HR confirms the result
          </div>
        </>
      ) : submitted && s.reviewStatus === "ai_pending" && s.aiEnabled ? (
        <div className="dim row" style={{ gap: 6 }}>
          <Loader2 size={14} className="rv-spin" /> AI marking queued.
        </div>
      ) : submitted && s.aiError ? (
        <div className="dim">AI review failed: {s.aiError}</div>
      ) : submitted && !s.aiEnabled ? (
        <div className="dim">AI review is off: mark it by hand.</div>
      ) : null}

      {submitted && s.pendingManual > 0 && <div className="dim">{countOf(s.pendingManual, "written answer")} still to mark.</div>}
      {((submitted || s.status === "in_progress") && can("assess")) || (submitted && can("interview")) ? (
        <div className="row" style={{ gap: 6 }}>
          {can("assess") && (
            <Link to={`/tests/${s.id}`} className="btn btn-sm btn-soft">
              {submitted && s.reviewStatus !== "confirmed" ? "Review and confirm" : "Open full results"}
            </Link>
          )}
          {submitted && (
            <Link to={`/tests/${s.id}/interview-sheet`} className="btn btn-sm">
              Questions for the interview
            </Link>
          )}
        </div>
      ) : null}
    </div>
  );
}
