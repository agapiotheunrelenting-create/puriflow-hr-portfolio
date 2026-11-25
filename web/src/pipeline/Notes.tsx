// Append-only candidate notes, and the "possible duplicate" warning.
import { useState } from "react";
import { Link } from "react-router-dom";
import { Copy as CopyIcon, StickyNote } from "lucide-react";
import { api, fmtDate, fmtDateTime } from "../api";
import { useLoad, useToast } from "../ui";
import { StageBadge } from "./bits";

export type NoteRow = { id: number; body: string; at: string; by_name: string | null };

export function NotesCard({ candidateId, notes, legacy, onAdded }: { candidateId: number; notes: NoteRow[]; legacy?: string | null; onAdded: () => void }) {
  const toast = useToast();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const add = async () => {
    if (!body.trim()) return;
    setBusy(true);
    try {
      await api.post(`/api/candidates/${candidateId}/notes`, { body });
      setBody("");
      toast("Note added");
      onAdded();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const shown = showAll ? notes : notes.slice(0, 5);
  return (
    <div className="card">
      <div className="card-head">
        <h3>Notes</h3>
        <span className="dim">{notes.length ? `${notes.length} note${notes.length === 1 ? "" : "s"}` : ""}</span>
      </div>
      <div className="card-body" style={{ paddingBottom: notes.length ? 6 : 16 }}>
        <label className="sr-only" htmlFor={`note-${candidateId}`}>
          New note
        </label>
        <textarea
          id={`note-${candidateId}`}
          className="textarea"
          rows={3}
          style={{ minHeight: 80 }}
          value={body}
          maxLength={5000}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) add();
          }}
          placeholder="Add a note for the team…"
        />
        <div className="row-between" style={{ marginTop: 8 }}>
          <span className="dim">Notes are dated and can't be edited later.</span>
          <button className="btn btn-primary btn-sm" onClick={add} disabled={busy || !body.trim()}>
            {busy ? "Adding…" : "Add note"}
          </button>
        </div>
      </div>
      {notes.length > 0 && (
        <div className="pl-list">
          {shown.map((n) => (
            <div key={n.id} className="pl-item">
              <div className="pl-item-main">
                <div className="pl-note-body">{n.body}</div>
                <div className="dim" style={{ marginTop: 4 }}>
                  {n.by_name ?? "Someone"} · {fmtDateTime(n.at)}
                </div>
              </div>
            </div>
          ))}
          {notes.length > 5 && (
            <button className="btn btn-ghost btn-sm" style={{ margin: "4px 12px 10px" }} onClick={() => setShowAll((s) => !s)}>
              {showAll ? "Show fewer" : `Show all ${notes.length} notes`}
            </button>
          )}
        </div>
      )}
      {legacy && (
        <div className="card-body" style={{ borderTop: "1px solid var(--line-soft)" }}>
          <div className="label" style={{ marginBottom: 4 }}>
            <StickyNote size={12} style={{ verticalAlign: -1 }} /> From the application
          </div>
          <div className="pl-note-body muted">{legacy}</div>
        </div>
      )}
    </div>
  );
}

type Dupe = { id: number; name: string; stage: string; archived: boolean; created_at: string; position: string | null; matchedOn: string[] };

/** Warn (never merge) when another candidate has the same phone, email or ID number. */
export function DuplicateBanner({ candidateId, version }: { candidateId: number; version?: unknown }) {
  const { data } = useLoad(() => api.get<{ duplicates: Dupe[] }>(`/api/candidates/${candidateId}/duplicates`).catch(() => ({ duplicates: [] as Dupe[] })), [candidateId, version]);
  const list = data?.duplicates ?? [];
  if (!list.length) return null;
  // one heading that says what matches, then one short line each (on a phone it filled half the screen)
  const same = [...new Set(list.map((d) => d.matchedOn.join(" and ")))];
  return (
    <div className="callout t-warn" role="status" style={{ marginBottom: 14 }}>
      <b>
        <CopyIcon size={14} style={{ verticalAlign: -2, marginRight: 4 }} />
        {same.length === 1 ? `Same ${same[0]} as ${list.length > 1 ? "other candidates" : "another candidate"}` : "Possible duplicates"}: check it's not the same person
      </b>
      {list.map((d) => (
        <div key={d.id} className="row" style={{ gap: 6, marginTop: 4, flexWrap: "wrap" }}>
          <Link to={`/candidates/${d.id}`}>{d.name}</Link>
          <StageBadge stage={d.stage} />
          <span className="dim">
            {same.length > 1 ? `same ${d.matchedOn.join(" and ")} · ` : ""}
            {d.position ? `${d.position} · ` : ""}added {fmtDate(d.created_at)}
            {d.archived ? " · archived" : ""}
          </span>
        </div>
      ))}
    </div>
  );
}
