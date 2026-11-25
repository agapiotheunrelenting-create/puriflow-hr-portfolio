// "Ask for what's missing" on a candidate's documents (the owner, 5 Nov 2026): choose what to ask for, and a link is
// made where they upload it (7 days; a new link stops the old one). The message with the link opens next, to send on
// WhatsApp or by email like any other.
import { useState } from "react";
import { api, fmtDate } from "../api";
import { Modal, useLoad } from "../ui";
import type { AskKind } from "../components/Documents";
import type { DocRequest } from "./Comms";

const KINDS: { key: AskKind; label: string }[] = [
  { key: "cv", label: "CV" },
  { key: "id", label: "ID or passport" },
  { key: "qualifications", label: "Degrees or certificates" },
];

type Live = { wanted: AskKind[]; made_at: string; expires_at: string; files: number; last_upload_at: string | null; by_name: string | null } | null;

export function AskDocumentsModal({ candidateId, missing, onClose, onReady }: { candidateId: number; missing: AskKind[]; onClose: () => void; onReady: (r: NonNullable<DocRequest>) => void }) {
  const [want, setWant] = useState<AskKind[]>(missing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { data } = useLoad(() => api.get<{ request: Live }>(`/api/candidates/${candidateId}/document-request`), [candidateId]);
  const live = data?.request ?? null;
  const make = async () => {
    setError(null);
    setBusy(true);
    try {
      const r = await api.post<{ link: string; expires: string; missing: string }>(`/api/candidates/${candidateId}/document-request`, { wanted: want });
      onReady({ link: r.link, expires: r.expires, missing: r.missing });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Ask for documents"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy || !want.length} onClick={make} data-testid="make-upload-link">
            {busy ? "Making the link…" : "Make the link and write the message"}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 10 }}>
        {KINDS.map((k) => (
          <label key={k.key} className="check">
            <input type="checkbox" checked={want.includes(k.key)} onChange={(e) => setWant((w) => (e.target.checked ? [...w, k.key] : w.filter((x) => x !== k.key)))} />
            <span>{k.label}</span>
          </label>
        ))}
        {live && (
          <div className="callout t-info">
            A link sent {fmtDate(live.made_at)} still works until {fmtDate(live.expires_at)}
            {live.files ? ` (${live.files} file${live.files === 1 ? "" : "s"} received)` : ""}. A new link stops it.
          </div>
        )}
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}
