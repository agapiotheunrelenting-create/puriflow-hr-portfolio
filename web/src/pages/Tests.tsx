import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ClipboardCheck, Send, AlertTriangle, Search, Link2, XCircle, EyeOff, Eye } from "lucide-react";
import { api, fmtDateTime } from "../api";
import { Badge, Empty, PageHead, STATUS_LABEL, copyText, statusTone, useLoad, useToast } from "../ui";
import { IssueTestModal, testLink, usePublicUrl } from "../components/IssueTest";
import { RecBadge, ReviewBadge } from "../components/reviewBits";
import "../styles/review.css";
import { ShowMoreButton, useShowMore } from "../components/ShowMore";

type Row = {
  id: number;
  code: string;
  mode: string;
  status: string;
  expires_at: string;
  started_at: string | null;
  submitted_at: string | null;
  recommendation: string | null;
  ai_recommendation: string | null;
  ai_error: string | null;
  overall: number | null;
  pending: number | null;
  violation_count: number;
  review_status: string;
  outcome: string | null;
  retake_of: number | null;
  candidate_id: number;
  first_name: string;
  last_name: string;
  role_title: string;
  template_title: string | null;
  sent_at: string | null;
  hidden_at: string | null;
};
type Counts = { awaiting: number; ai_failed: number; confirmed: number; in_progress: number; issued: number; hidden: number };

const FILTERS: { id: string; label: string; query: string; count?: keyof Counts; empty: string }[] = [
  { id: "awaiting", label: "Awaiting confirmation", query: "review=awaiting", count: "awaiting", empty: "No results waiting." },
  { id: "ai_failed", label: "AI failed", query: "review=ai_failed", count: "ai_failed", empty: "No failed AI reviews." },
  { id: "confirmed", label: "Confirmed", query: "review=confirmed", count: "confirmed", empty: "No confirmed results yet." },
  { id: "in_progress", label: "In progress", query: "status=in_progress", count: "in_progress", empty: "Nobody is writing an assessment right now." },
  { id: "issued", label: "Unused codes", query: "status=issued", count: "issued", empty: "No unused codes." },
  { id: "expired", label: "Expired or cancelled", query: "status=expired", empty: "No expired or cancelled codes." },
  { id: "all", label: "All", query: "", empty: "No assessments yet." },
  { id: "hidden", label: "Hidden", query: "status=hidden", count: "hidden", empty: "Nothing hidden." },
];

export function Tests() {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  // ?status= links from the dashboard still work
  const legacy: Record<string, string> = { in_progress: "in_progress", issued: "issued", submitted: "awaiting", expired: "expired" };
  const view = params.get("view") ?? legacy[params.get("status") ?? ""] ?? "awaiting";
  const f = FILTERS.find((x) => x.id === view) ?? FILTERS[0];
  const [issue, setIssue] = useState(false);
  const [find, setFind] = useState("");
  const toast = useToast();
  const publicUrl = usePublicUrl();
  const [busy, setBusy] = useState<number | null>(null);
  // quick actions on a row, so a code can be sent, cancelled or hidden without opening the candidate (the owner, 15 Oct 2026)
  const act = async (id: number, path: string, body: unknown, ok: string) => {
    setBusy(id);
    try {
      await api.post(`/api/attempts/${id}/${path}`, body);
      if (ok) toast(ok);
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const { data, reload, pending } = useLoad(
    () => api.get<{ attempts: Row[]; counts: Counts; aiEnabled: boolean; average30: { score: number | null; n: number } | null }>(`/api/attempts?${f.query}`),
    [f.id],
  );

  const needle = find.trim().toLowerCase();
  const found = (data?.attempts ?? []).filter((a) => !needle || `${a.first_name} ${a.last_name} ${a.code} ${a.role_title} ${a.template_title ?? ""}`.toLowerCase().includes(needle));
  // a long tab starts at the latest twenty, then "Show more"
  const more = useShowMore(found, 20);
  const shown = more.shown;

  return (
    <div className="content">
      <PageHead
        title={
          <>
            Results{" "}
            {data?.average30?.score != null && (
              <Badge tone="good">
                {Math.round(data.average30.score)}% average · 30 days
              </Badge>
            )}
          </>
        }
        actions={
          <button className="btn btn-primary" onClick={() => setIssue(true)}>
            <Send size={16} /> Send an assessment
          </button>
        }
      />
      <div className="tabs" role="tablist" aria-label="Filter assessments">
        {FILTERS.filter((x) => x.id !== "hidden" || f.id === "hidden" || !!data?.counts.hidden).map((x) => (
          <button key={x.id} role="tab" aria-selected={f.id === x.id} onClick={() => setParams(x.id === "awaiting" ? {} : { view: x.id })}>
            {x.label}
            {x.count && data?.counts ? ` (${data.counts[x.count]})` : ""}
          </button>
        ))}
      </div>
      <div className="card">
        {!!data && data.attempts.length > 8 && (
          <div className="card-head">
            <div className="search" style={{ flex: "1 1 240px", maxWidth: 340 }}>
              <Search size={16} />
              <input className="input" placeholder="Find a name, code or position" aria-label="Find an assessment" value={find} onChange={(e) => setFind(e.target.value)} />
            </div>
          </div>
        )}
        {!data ? (
          pending
        ) : !data.attempts.length ? (
          <Empty icon={<ClipboardCheck size={34} />} title={f.empty.replace(/\.$/, "")} />
        ) : !found.length ? (
          <Empty icon={<ClipboardCheck size={34} />} title="No one matches">
            <button className="btn btn-sm" onClick={() => setFind("")}>
              Clear search
            </button>
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="tbl stackable stack-md">
              <thead>
                <tr>
                  <th>Candidate</th>
                  <th>Code</th>
                  <th>Status</th>
                  <th className="num">Score</th>
                  <th>Recommendation</th>
                  <th>Warnings</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shown.map((a) => {
                  // a test that is running opens where it can be watched
                  const open = () =>
                    a.status === "in_progress" ? nav(`/tests/${a.id}/live`) : a.status === "submitted" ? nav(`/tests/${a.id}`) : nav(`/candidates/${a.candidate_id}`);
                  return (
                    <tr
                      key={a.id}
                      className="clickable"
                      tabIndex={0}
                      onClick={open}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") open();
                      }}
                    >
                      <td className="primary" data-label="Candidate">
                        <b>
                          {a.first_name} {a.last_name}
                        </b>
                        <div className="dim">
                          {a.role_title}
                          {a.template_title ? ` · ${a.template_title}` : ""}
                          {a.retake_of ? " · retake" : ""}
                        </div>
                      </td>
                      <td data-label="Code">
                        <span className="kbd">{a.code}</span> <span className="dim">{a.mode === "remote" ? "remote" : "office"}</span>
                      </td>
                      <td data-label="Status">
                        {a.status === "submitted" ? (
                          <ReviewBadge status={a.review_status} outcome={a.outcome} />
                        ) : a.status === "issued" && !a.sent_at ? (
                          <Badge tone="warn">Not sent</Badge>
                        ) : (
                          <Badge tone={statusTone(a.status)}>{STATUS_LABEL[a.status] ?? a.status}</Badge>
                        )}
                        <div className="dim">
                          {a.submitted_at ? fmtDateTime(a.submitted_at) : a.started_at ? `Started ${fmtDateTime(a.started_at)}` : `Expires ${fmtDateTime(a.expires_at)}`}
                        </div>
                      </td>
                      <td data-label="Score" className="num tabular">
                        {a.overall != null ? `${a.overall}%` : "—"}
                      </td>
                      <td data-label="Recommendation">
                        {a.status === "submitted" ? (
                          <div className="stack" style={{ gap: 4, alignItems: "flex-start" }}>
                            <RecBadge id={a.recommendation} />
                            {a.ai_recommendation && <RecBadge id={a.ai_recommendation} ai />}
                            {!!a.pending && <span className="dim">{a.pending} to mark</span>}
                          </div>
                        ) : (
                          <span className="dim">—</span>
                        )}
                      </td>
                      <td data-label="Warnings">
                        {a.violation_count ? (
                          <Badge tone="bad">
                            <AlertTriangle size={12} /> {a.violation_count}
                          </Badge>
                        ) : (
                          <span className="dim">—</span>
                        )}
                      </td>
                      <td className="num" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                        <div className="row" style={{ gap: 4, justifyContent: "flex-end", flexWrap: "nowrap" }}>
                          {a.status === "issued" && (
                            <>
                              <button
                                className="icon-btn"
                                title="Copy the test link"
                                aria-label={`Copy the test link for ${a.first_name}`}
                                onClick={() =>
                                  copyText(testLink(publicUrl, a.code))
                                    .then(() => {
                                      toast("Link copied");
                                      if (!a.sent_at) act(a.id, "sent", { via: "copy_link" }, "");
                                    })
                                    .catch(() => toast("Couldn't copy the link", true))
                                }
                              >
                                <Link2 size={15} />
                              </button>
                              <button
                                className="icon-btn"
                                title="Cancel this code"
                                aria-label={`Cancel the code for ${a.first_name}`}
                                disabled={busy === a.id}
                                onClick={() => confirm(`Cancel ${a.first_name}'s code? It can't be used after this.`) && act(a.id, "cancel", {}, "Code cancelled")}
                              >
                                <XCircle size={15} />
                              </button>
                            </>
                          )}
                          {a.status === "in_progress" && (
                            <button className="icon-btn" title="Watch live" aria-label={`Watch ${a.first_name}'s test live`} onClick={() => nav(`/tests/${a.id}/live`)}>
                              <Eye size={15} />
                            </button>
                          )}
                          {a.status !== "in_progress" && (
                            <button
                              className="icon-btn"
                              title={a.hidden_at ? "Show in the lists again" : "Hide from these lists"}
                              aria-label={a.hidden_at ? `Show ${a.first_name}'s assessment again` : `Hide ${a.first_name}'s assessment`}
                              disabled={busy === a.id}
                              onClick={() => act(a.id, "hide", { hidden: !a.hidden_at }, a.hidden_at ? "Shown again" : "Hidden")}
                            >
                              {a.hidden_at ? <Eye size={15} /> : <EyeOff size={15} />}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <ShowMoreButton hidden={more.hidden} open={more.open} onToggle={more.toggle} />
          </div>
        )}
      </div>
      {data && !data.aiEnabled && f.id === "awaiting" && data.attempts.length > 0 && (
        <p className="dim" style={{ marginTop: 10 }}>
          AI review is off. <Link to="/ai">AI features</Link>
        </p>
      )}
      {issue && (
        <IssueTestModal
          onClose={() => {
            setIssue(false);
            reload();
          }}
        />
      )}
    </div>
  );
}
