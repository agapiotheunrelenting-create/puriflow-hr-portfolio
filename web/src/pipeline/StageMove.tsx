// Move a candidate to another stage: the exact stage, a reason when they are closed off,
// and a clear warning when the move goes backwards or reopens a closed candidate.
import { useState } from "react";
import { PHASES, STAGES, stageLabel, type PhaseId } from "@shared/stages";
import { moveKind, needsReason, reasonRequired } from "@shared/next-action";
import { api } from "../api";
import { Field, Modal, useToast } from "../ui";
import { StageBadge } from "./bits";

export type MoveTarget = { id: number; name: string; stage: string };

type Cancelled = { interviews: number; tests: number };

/** What closing someone off also cancelled, to add to the toast ("; their interview was cancelled"). */
export function cancelledNote(c?: Cancelled | null) {
  const parts: string[] = [];
  if (c?.interviews) parts.push(c.interviews === 1 ? "their booked interview was cancelled" : `${c.interviews} booked interviews were cancelled`);
  if (c?.tests) parts.push(c.tests === 1 ? "their unused test code no longer works" : `${c.tests} unused test codes no longer work`);
  return parts.length ? `; ${parts.join(" and ")}` : "";
}

/** PATCH the stage; returns the stage the candidate ended up in, and what closing them off cancelled. */
export async function moveCandidate(id: number, stage: string, note?: string) {
  const r = await api.patch<{ ok: boolean; stage: string | null; cancelled?: Cancelled }>(`/api/candidates/${id}`, { stage, ...(note?.trim() ? { stageNote: note.trim() } : {}) });
  return { stage: r.stage ?? stage, also: cancelledNote(r.cancelled) };
}

export function StageMoveModal({
  candidate,
  phase,
  initial,
  title,
  onClose,
  onMoved,
}: {
  candidate: MoveTarget;
  /** Only offer the stages of this phase (after dropping a card on a column). */
  phase?: PhaseId;
  /** Stage to preselect. */
  initial?: string;
  title?: string;
  onClose: () => void;
  onMoved: (stage: string) => void;
}) {
  const toast = useToast();
  const options = phase ? STAGES.filter((s) => s.phase === phase) : STAGES;
  const firstChoice = initial ?? (phase ? options.find((s) => s.id !== candidate.stage)?.id : undefined) ?? "";
  const [to, setTo] = useState<string>(firstChoice);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kind = to ? moveKind(candidate.stage, to) : "same";
  // a reason is asked when closing someone off; for a rejection it may be left out (the owner, 17 Nov 2026)
  const reason = to ? needsReason(to) : false;
  const mustGive = to ? reasonRequired(to) : false;

  const submit = async () => {
    setError(null);
    if (!to || kind === "same") return setError("Choose a different stage.");
    if (mustGive && note.trim().length < 3) return setError("Give a short reason. It is kept in the candidate's history.");
    setBusy(true);
    try {
      const { stage: landed, also } = await moveCandidate(candidate.id, to, note);
      toast(`${candidate.name} moved to ${stageLabel(landed)}${also}`);
      onMoved(landed);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const pool = to === "talent_pool";
  const label = pool ? "Keep in talent pool" : kind === "backward" ? "Move back" : kind === "reopen" ? "Reopen" : kind === "close" ? "Close and move" : "Move";

  return (
    <Modal
      title={title ?? `Move ${candidate.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className={`btn ${kind === "close" && !pool ? "btn-danger" : "btn-primary"}`} onClick={submit} disabled={busy || !to || kind === "same"}>
            {busy ? "Moving…" : label}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="row" style={{ gap: 8 }}>
          <span className="muted">Now:</span> <StageBadge stage={candidate.stage} />
        </div>
        {phase ? (
          <fieldset className="pl-stage-list" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="label" style={{ marginBottom: 8 }}>
              Move to
            </legend>
            {options.map((s) => (
              <label key={s.id} className={`pl-stage-opt${to === s.id ? " on" : ""}`}>
                <input type="radio" name="stage" value={s.id} checked={to === s.id} disabled={s.id === candidate.stage} onChange={() => setTo(s.id)} />
                <span>{s.label}</span>
                <span className="spacer" />
                {s.id === candidate.stage && <span className="dim">current</span>}
              </label>
            ))}
          </fieldset>
        ) : (
          <Field label="Move to">
            <select className="select" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose a stage…</option>
              {PHASES.map((p) => (
                <optgroup key={p.id} label={p.label}>
                  {STAGES.filter((s) => s.phase === p.id).map((s) => (
                    <option key={s.id} value={s.id} disabled={s.id === candidate.stage}>
                      {s.label}
                      {s.id === candidate.stage ? " (current)" : ""}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
        )}
        {kind === "backward" && (
          <div className="callout t-warn" role="note">
            <b>This moves {candidate.name} back.</b>
            From {stageLabel(candidate.stage)} to {stageLabel(to)}.
          </div>
        )}
        {kind === "reopen" && (
          <div className="callout t-info" role="note">
            <b>This reopens a closed candidate.</b>
            They come back into the active pipeline at {stageLabel(to)}.
          </div>
        )}
        {pool && <div className="callout t-info">Kept on file for future vacancies.</div>}
        <Field label={reason ? "Reason" : "Note"} hint={mustGive ? "required" : "optional"}>
          <textarea
            className="textarea"
            rows={3}
            style={{ minHeight: 76 }}
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            placeholder={reason ? "e.g. Accepted another offer" : "Anything the team should know about this move"}
          />
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}
