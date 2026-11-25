// Small pieces shared by the board, the candidate list, the candidate page and the dashboard.
import { ArrowRight, Clock } from "lucide-react";
import { recommendationLabel, recommendationTone, stageLabel, stageTone } from "@shared/stages";
import type { NextAction } from "@shared/next-action";
import type { CvCheck } from "@shared/cvcheck";
import { Badge } from "../ui";
import { SUITABILITY } from "../components/Documents";
import "../styles/pipeline.css";
import { saWhen } from "@shared/sa-time";

/** One candidate as the list, board and dashboard receive it (see server/src/pipeline.ts). */
export type CandidateRow = {
  id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  stage: string;
  stage_changed_at: string;
  source: string | null;
  created_at: string;
  updated_at: string;
  role_id: number | null;
  vacancy_id: number | null;
  applied_at: string | null;
  is_demo: boolean;
  keep_on_file: boolean;
  cv_summary: string | null;
  role_title: string | null;
  vacancy_title: string | null;
  last_test: { id: number; status: string; decision: string | null; overall: number | null; recommendation: string | null; reviewStatus: string; outcome: string | null } | null;
  last_result: { id: number; overall: number | null; decision: string | null; recommendation: string | null; outcome: string | null; submittedAt: string } | null;
  last_interview: { id: number; status: string; scheduledAt: string | null; kind: string; location: string | null; total: number | null; decision: string | null } | null;
  refs_total: number;
  refs_pending: number;
  regret_sent?: boolean;
  cv?: CvCheck | null;
  days_in_stage: number;
  overdue: boolean;
  next: NextAction;
};

/** The CV verdict for the vacancy and what the person lacks for it, on lists and cards. */
export function CvFit({ cv, compact = false }: { cv?: CvCheck | null; compact?: boolean }) {
  const fit = cv?.rating ? SUITABILITY[cv.rating] : null;
  const lacks = cv?.lacks.slice(0, compact ? 1 : 2) ?? [];
  if (!fit && !lacks.length) return compact ? null : <span className="dim">—</span>;
  const more = (cv?.lacks.length ?? 0) - lacks.length;
  return (
    <div className="cv-fit">
      {fit && <Badge tone={fit.tone}>{fit.label}</Badge>}
      {lacks.length > 0 && (
        <div className="cv-lacks">
          <b>Lacks</b> {lacks.join(", ")}
          {more > 0 && <span className="dim"> +{more}</span>}
        </div>
      )}
    </div>
  );
}

export const positionOf = (r: { vacancy_title?: string | null; role_title?: string | null }) => r.vacancy_title ?? r.role_title ?? null;

export function StageBadge({ stage }: { stage: string }) {
  return <Badge tone={stageTone(stage)}>{stageLabel(stage)}</Badge>;
}

export function SampleBadge() {
  return (
    <span className="badge t-dim pl-sample" title="Sample data: remove it from the dashboard">
      Sample
    </span>
  );
}

export const daysText = (d: number) => (d <= 0 ? "Today" : d === 1 ? "1 day" : `${d} days`);

export function DaysInStage({ days, overdue }: { days: number; overdue?: boolean }) {
  return (
    <span className={`pl-days${overdue ? " late" : ""}`} title={overdue ? "Longer than usual in this stage" : "Time in this stage"}>
      <Clock size={12} style={{ verticalAlign: -1.5, marginRight: 3 }} aria-hidden="true" />
      {daysText(days)}
      {overdue ? <span className="sr-only"> (held up)</span> : null}
    </span>
  );
}

/** "74% · Recommended" for the latest submitted assessment. */
export function ScoreBadge({ result }: { result: CandidateRow["last_result"] }) {
  if (!result) return null;
  const rec = result.outcome === "passed" ? "Passed" : result.outcome === "unsuccessful" ? "Unsuccessful" : result.recommendation ? recommendationLabel(result.recommendation) : result.decision;
  const tone = result.outcome === "passed" ? "good" : result.outcome === "unsuccessful" ? "bad" : recommendationTone(result.recommendation);
  return (
    <Badge tone={tone}>
      {result.overall != null ? `${Math.round(result.overall)}%` : "Marking"}
      {rec ? ` · ${rec}` : ""}
    </Badge>
  );
}

export const fmtWhen = (s?: string | null) => (s ? saWhen(s) : "");

export function NextActionLine({ next, compact }: { next: NextAction; compact?: boolean }) {
  return (
    <div className={`pl-next${next.urgent ? " urgent" : ""}${next.waiting ? " waiting" : ""}`}>
      <ArrowRight size={13} aria-hidden="true" />
      <span>
        <span className="sr-only">Next: </span>
        {next.text}
        {next.at && !compact ? <span className="dim"> · {fmtWhen(next.at)}</span> : null}
        {next.at && compact ? <> · {fmtWhen(next.at)}</> : null}
      </span>
    </div>
  );
}
