import { useEffect, useState } from "react";
import { CloudOff, Check, Loader2, AlertTriangle } from "lucide-react";
import { sinceText, type ServerDraft } from "./useServerDraft";
import "./docs.css";

/** "Saved · 2 min ago" (and saving, offline, conflict) for a server draft, with Discard. */
export function DraftStatus<T>({ draft, onDiscard }: { draft: ServerDraft<T>; onDiscard?: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  const { status, savedAt } = draft;
  if (status === "off") return null;
  return (
    <div className="draft-status" role="status" aria-live="polite">
      {status === "loading" && <span className="dim">Checking for a saved draft…</span>}
      {status === "idle" && <span className="dim">Saves as you type</span>}
      {status === "dirty" && <span className="dim">Unsaved changes…</span>}
      {status === "saving" && (
        <span className="dim">
          <Loader2 size={13} className="docs-spin" /> Saving…
        </span>
      )}
      {status === "saved" && (
        <span className="draft-ok">
          <Check size={13} /> Saved · {sinceText(savedAt, now)}
        </span>
      )}
      {status === "offline" && (
        <span className="draft-warn">
          <CloudOff size={13} /> Not saved yet: no connection. Trying again…
        </span>
      )}
      {status === "error" && (
        <span className="draft-warn">
          <AlertTriangle size={13} /> {draft.error ?? "Couldn't save the draft"}
        </span>
      )}
      {status === "conflict" && (
        <span className="draft-warn">
          <AlertTriangle size={13} /> Changed in another window.{" "}
          <button type="button" className="docs-link" onClick={() => void draft.reload()}>
            Load that copy
          </button>{" "}
          or{" "}
          <button type="button" className="docs-link" onClick={() => void draft.overwrite()}>
            keep mine
          </button>
        </span>
      )}
      {draft.restored && (
        <span className="draft-restored">
          Restored your draft from {sinceText(draft.restored.at, now)}.{" "}
          <button type="button" className="docs-link" onClick={draft.dismissRestored}>
            OK
          </button>
          {onDiscard && (
            <>
              {" · "}
              <button type="button" className="docs-link" onClick={onDiscard}>
                Discard it
              </button>
            </>
          )}
        </span>
      )}
    </div>
  );
}
