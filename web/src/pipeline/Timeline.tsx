// Everything that happened to a candidate, newest first: stages, notes, messages,
// assessments, interviews, documents and references.
import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRightLeft, ClipboardCheck, FileText, MessageSquare, MessagesSquare, PhoneCall, StickyNote, UserCheck, UserPlus, History } from "lucide-react";
import { api, fmtDateTime } from "../api";
import { Empty, Loading, useLoad } from "../ui";

type Item = {
  at: string;
  kind: "stage" | "note" | "message" | "assessment" | "interview" | "document" | "reference" | "created";
  title: string;
  detail?: string | null;
  by?: string | null;
  automatic?: boolean;
  link?: string | null;
  tone?: string;
};

const ICON: Record<Item["kind"], typeof History> = {
  stage: ArrowRightLeft,
  created: UserPlus,
  note: StickyNote,
  message: MessageSquare,
  assessment: ClipboardCheck,
  interview: MessagesSquare,
  document: FileText,
  reference: UserCheck,
};
const TONE: Record<Item["kind"], string> = {
  stage: "info",
  created: "good",
  note: "dim",
  message: "violet",
  assessment: "violet",
  interview: "info",
  document: "dim",
  reference: "good",
};

const FILTERS = [
  { id: "", label: "Everything" },
  { id: "stage", label: "Stages" },
  { id: "talk", label: "Notes & messages" },
  { id: "assessment", label: "Assessments" },
  { id: "interview", label: "Interviews" },
  { id: "reference", label: "References" },
];

export function TimelineCard({ candidateId, version }: { candidateId: number; version?: unknown }) {
  const { data, error } = useLoad(() => api.get<{ items: Item[] }>(`/api/candidates/${candidateId}/timeline`), [candidateId, version]);
  const [filter, setFilter] = useState("");
  const [all, setAll] = useState(false);
  const items = (data?.items ?? []).filter(
    (i) => !filter || i.kind === filter || (filter === "stage" && i.kind === "created") || (filter === "talk" && (i.kind === "note" || i.kind === "message")),
  );
  const shown = all ? items : items.slice(0, 15);
  return (
    <div className="card" id="timeline">
      <div className="card-head" style={{ flexWrap: "wrap" }}>
        <h2>Timeline</h2>
        <select className="select" style={{ width: "auto", minHeight: 32, padding: "4px 10px" }} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Show in the timeline">
          {FILTERS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </div>
      {error ? (
        <div className="callout t-bad" style={{ margin: 16 }}>{error}</div>
      ) : !data ? (
        <Loading />
      ) : !items.length ? (
        <Empty icon={<History size={30} />} title="Nothing here yet" />
      ) : (
        <>
          <ol className="pl-timeline">
            {shown.map((i, n) => {
              const Icon = i.kind === "message" && /call|Meeting/i.test(i.title) ? PhoneCall : ICON[i.kind];
              const tone = i.tone ?? TONE[i.kind];
              return (
                <li key={n} className="pl-tl">
                  <span className={`pl-tl-ic t-${tone}`} aria-hidden="true">
                    <Icon size={14} />
                  </span>
                  <div>
                    <div className="pl-tl-title">{i.link ? <Link to={i.link}>{i.title}</Link> : i.title}</div>
                    {i.detail && <div className="pl-tl-detail">{i.detail}</div>}
                    <div className="dim">
                      {fmtDateTime(i.at)}
                      {i.by ? ` · ${i.by}` : ""}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          {items.length > 15 && (
            <button className="btn btn-ghost btn-sm" style={{ margin: "0 16px 14px" }} onClick={() => setAll((a) => !a)}>
              {all ? "Show fewer" : `Show all ${items.length} events`}
            </button>
          )}
        </>
      )}
    </div>
  );
}
