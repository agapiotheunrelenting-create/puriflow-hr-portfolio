// Reference checks: add referees, then record what each one said against the standard questions.
import { useState } from "react";
import { FileText, Mail, Phone, UserCheck, UserPlus } from "lucide-react";
import { RECOMMEND_LABEL, REFERENCE_QUESTIONS, REFERENCE_STATUS_LABEL } from "@shared/candidate-messages";
import { api, fmtDate } from "../api";
import { Badge, Empty, Field, Modal, useLoad, useToast, type Tone } from "../ui";

export type ReferenceRow = {
  id: number;
  referee_name: string;
  referee_company: string | null;
  relationship: string | null;
  phone: string | null;
  email: string | null;
  status: "pending" | "completed" | "unreachable" | "declined";
  answers: Record<string, string>;
  rating: number | null;
  recommend: "yes" | "reservations" | "no" | null;
  notes: string | null;
  checked_at: string | null;
  checked_by_name: string | null;
};

const statusTone: Record<string, Tone> = { pending: "warn", completed: "good", unreachable: "dim", declined: "dim" };
const recommendTone: Record<string, Tone> = { yes: "good", reservations: "warn", no: "bad" };

type CvReferee = { name: string; company: string | null; relationship: string | null; phone: string | null; email: string | null };

export function ReferencesCard({ candidateId, refs, canEdit, onChange }: { candidateId: number; refs: ReferenceRow[]; canEdit: boolean; onChange: (stage?: string | null) => void }) {
  const [adding, setAdding] = useState(false);
  // the referees their CV gives, not added yet: one look, then added together (the owner, 23 Nov 2026)
  const { data: fromCv, reload: reloadCv } = useLoad(
    () => (canEdit ? api.get<{ referees: CvReferee[] }>(`/api/candidates/${candidateId}/cv-referees`).catch(() => ({ referees: [] })) : Promise.resolve({ referees: [] as CvReferee[] })),
    [candidateId, canEdit, refs.length],
  );
  const [fromCvOpen, setFromCvOpen] = useState(false);
  const [recording, setRecording] = useState<ReferenceRow | null>(null);
  const done = refs.filter((r) => r.status !== "pending").length;
  return (
    <div className="card" id="references">
      <div className="card-head">
        <h2>Reference checks</h2>
        <div className="row" style={{ gap: 8 }}>
          {refs.length > 0 && <span className="dim">{done} of {refs.length} done</span>}
          {canEdit && !!fromCv?.referees.length && (
            <button className="btn btn-sm btn-primary" onClick={() => setFromCvOpen(true)} data-testid="refs-from-cv">
              <FileText size={14} /> Add {fromCv.referees.length} from the CV
            </button>
          )}
          {canEdit && (
            <button className="btn btn-sm" onClick={() => setAdding(true)}>
              <UserPlus size={14} /> Add referee
            </button>
          )}
        </div>
      </div>
      {fromCvOpen && fromCv && (
        <FromCvModal
          candidateId={candidateId}
          referees={fromCv.referees}
          onClose={() => setFromCvOpen(false)}
          onDone={(stage) => {
            setFromCvOpen(false);
            reloadCv();
            onChange(stage);
          }}
        />
      )}
      {!refs.length ? (
        <Empty icon={<UserCheck size={30} />} title="No referees yet" />
      ) : (
        <div className="pl-list">
          {refs.map((r) => (
            <div key={r.id} className="pl-item">
              <div className="pl-item-main">
                <div className="row" style={{ gap: 8 }}>
                  <b>{r.referee_name}</b>
                  <Badge tone={statusTone[r.status]}>{REFERENCE_STATUS_LABEL[r.status]}</Badge>
                  {r.recommend && <Badge tone={recommendTone[r.recommend]}>{RECOMMEND_LABEL[r.recommend]}</Badge>}
                  {r.rating != null && <span className="dim" aria-label={`Rated ${r.rating} out of 5`}>{r.rating}/5</span>}
                </div>
                <div className="dim">{[r.relationship, r.referee_company].filter(Boolean).join(" · ") || "—"}</div>
                <div className="row" style={{ gap: 12, marginTop: 4, fontSize: 13 }}>
                  {r.phone && (
                    <a href={`tel:${r.phone}`} className="row" style={{ gap: 4 }}>
                      <Phone size={13} /> {r.phone}
                    </a>
                  )}
                  {r.email && (
                    <a href={`mailto:${r.email}`} className="row" style={{ gap: 4 }}>
                      <Mail size={13} /> {r.email}
                    </a>
                  )}
                </div>
                {r.status !== "pending" && (r.notes || r.answers?.integrity) && (
                  <div className="muted" style={{ marginTop: 6, fontSize: 13 }}>
                    {r.answers?.integrity && (
                      <div>
                        <b style={{ display: "inline" }}>Integrity:</b> {r.answers.integrity}
                      </div>
                    )}
                    {r.notes && <div className="pl-note-body">{r.notes}</div>}
                  </div>
                )}
                {r.checked_at && (
                  <div className="dim" style={{ marginTop: 4 }}>
                    Recorded {fmtDate(r.checked_at)}
                    {r.checked_by_name ? ` by ${r.checked_by_name}` : ""}
                  </div>
                )}
              </div>
              <div className="pl-item-actions">
                <button className={`btn btn-sm ${r.status === "pending" && canEdit ? "btn-primary" : ""}`} onClick={() => setRecording(r)}>
                  {r.status === "pending" && canEdit ? "Record outcome" : canEdit ? "View or edit" : "View"}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {adding && (
        <AddRefereeModal
          candidateId={candidateId}
          first={!refs.length}
          onClose={() => setAdding(false)}
          onAdded={(stage) => {
            setAdding(false);
            onChange(stage);
          }}
        />
      )}
      {recording && (
        <RecordReferenceModal
          reference={recording}
          readOnly={!canEdit}
          onClose={() => setRecording(null)}
          onSaved={() => {
            setRecording(null);
            onChange();
          }}
        />
      )}
    </div>
  );
}

function AddRefereeModal({ candidateId, first, onClose, onAdded }: { candidateId: number; first: boolean; onClose: () => void; onAdded: (stage: string | null) => void }) {
  const toast = useToast();
  const [f, setF] = useState({ refereeName: "", refereeCompany: "", relationship: "", phone: "", email: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const submit = async () => {
    setError(null);
    if (f.refereeName.trim().length < 2) return setError("Enter the referee's name.");
    if (!f.phone.trim() && !f.email.trim()) return setError("Add a phone number or email for the referee.");
    setBusy(true);
    try {
      const r = await api.post<{ id: number; stage: string | null }>(`/api/candidates/${candidateId}/references`, f);
      toast(r.stage === "reference_check" && first ? "Referee added. Candidate moved to Reference check." : "Referee added");
      onAdded(r.stage);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Add referee"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? "Adding…" : "Add referee"}
          </button>
        </>
      }
    >
      <div className="grid grid-2">
        <Field label="Name">
          <input className="input" value={f.refereeName} onChange={set("refereeName")} autoComplete="off" />
        </Field>
        <Field label="Company">
          <input className="input" value={f.refereeCompany} onChange={set("refereeCompany")} />
        </Field>
        <Field label="Relationship" hint="e.g. direct manager">
          <input className="input" value={f.relationship} onChange={set("relationship")} />
        </Field>
        <Field label="Phone">
          <input className="input" inputMode="tel" value={f.phone} onChange={set("phone")} />
        </Field>
        <Field label="Email" hint="optional">
          <input className="input" type="email" value={f.email} onChange={set("email")} />
        </Field>
      </div>
      {first && <p className="dim" style={{ marginTop: 12, marginBottom: 0 }}>Adding the first referee moves the candidate to Reference check, unless they are already further along.</p>}
      {error && <div className="callout t-bad" style={{ marginTop: 12 }}>{error}</div>}
    </Modal>
  );
}

function RecordReferenceModal({ reference, readOnly, onClose, onSaved }: { reference: ReferenceRow; readOnly: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [status, setStatus] = useState<ReferenceRow["status"]>(reference.status === "pending" ? "completed" : reference.status);
  const [answers, setAnswers] = useState<Record<string, string>>(reference.answers ?? {});
  const [recommend, setRecommend] = useState<ReferenceRow["recommend"]>(reference.recommend);
  const [rating, setRating] = useState<number | null>(reference.rating);
  const [notes, setNotes] = useState(reference.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    if (status === "completed" && !recommend) return setError("Record whether they would re-employ the candidate.");
    setBusy(true);
    try {
      await api.put(`/api/references/${reference.id}`, {
        status,
        answers,
        notes,
        // only a completed reference carries a recommendation and rating
        ...(status === "completed" ? { recommend, rating } : { recommend: null, rating: null }),
        // as this window showed it: a reference someone recorded meanwhile is never overwritten
        was: { status: reference.status, answers: reference.answers, notes: reference.notes, recommend: reference.recommend, rating: reference.rating },
      });
      toast(status === "completed" ? "Reference recorded" : "Saved");
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      wide
      title={`Reference: ${reference.referee_name}`}
      onClose={onClose}
      footer={
        readOnly ? (
          <button className="btn btn-primary" onClick={onClose}>
            Close
          </button>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={save} disabled={busy}>
              {busy ? "Saving…" : "Save reference"}
            </button>
          </>
        )
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="dim">
          {[reference.relationship, reference.referee_company, reference.phone, reference.email].filter(Boolean).join(" · ")}
        </div>
        <div className="field">
          <span>Outcome</span>
          <div className="pl-pills" role="group" aria-label="Outcome">
            {(["completed", "unreachable", "declined", "pending"] as const).map((s) => (
              <button key={s} type="button" aria-pressed={status === s} disabled={readOnly} onClick={() => setStatus(s)}>
                {REFERENCE_STATUS_LABEL[s]}
              </button>
            ))}
          </div>
        </div>
        {status === "completed" && (
          <>
            <div className="grid grid-2">
              {REFERENCE_QUESTIONS.map((qq) => (
                <Field key={qq.key} label={qq.label}>
                  <textarea
                    className="textarea"
                    rows={2}
                    style={{ minHeight: 62 }}
                    readOnly={readOnly}
                    value={answers[qq.key] ?? ""}
                    maxLength={3000}
                    onChange={(e) => setAnswers((a) => ({ ...a, [qq.key]: e.target.value }))}
                  />
                </Field>
              ))}
            </div>
            <div className="field">
              <span>Would they re-employ the candidate?</span>
              <div className="pl-pills" role="group" aria-label="Would re-employ">
                {(["yes", "reservations", "no"] as const).map((r) => (
                  <button key={r} type="button" aria-pressed={recommend === r} disabled={readOnly} onClick={() => setRecommend(r)}>
                    {r === "yes" ? "Yes" : r === "reservations" ? "With reservations" : "No"}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <span>Overall rating</span>
              <div className="pl-pills" role="group" aria-label="Overall rating out of 5">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button key={n} type="button" aria-pressed={rating === n} disabled={readOnly} onClick={() => setRating(rating === n ? null : n)} aria-label={`${n} out of 5`}>
                    {n}
                  </button>
                ))}
              </div>
              <span className="hint">1 = poor, 5 = excellent</span>
            </div>
          </>
        )}
        <Field label="Notes" hint="optional">
          <textarea className="textarea" rows={3} style={{ minHeight: 76 }} readOnly={readOnly} value={notes} maxLength={5000} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}

/** The CV's referees, as read: HR checks them and adds them together (other people's details: only when HR says so). */
function FromCvModal({ candidateId, referees, onClose, onDone }: { candidateId: number; referees: CvReferee[]; onClose: () => void; onDone: (stage?: string | null) => void }) {
  const toast = useToast();
  const [picked, setPicked] = useState<Set<number>>(() => new Set(referees.map((_, i) => i)));
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    let stage: string | null | undefined;
    try {
      for (const [i, r] of referees.entries()) {
        if (!picked.has(i)) continue;
        const out = await api.post<{ id: number; stage: string | null }>(`/api/candidates/${candidateId}/references`, {
          refereeName: r.name,
          refereeCompany: r.company ?? "",
          relationship: r.relationship ?? "",
          phone: r.phone ?? "",
          email: r.email ?? "",
        });
        stage = out.stage ?? stage;
      }
      toast(`Added ${picked.size} referee${picked.size === 1 ? "" : "s"}`);
      onDone(stage);
    } catch (e) {
      toast((e as Error).message, true);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Referees from the CV"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => void add()} disabled={busy || !picked.size} data-testid="refs-from-cv-add">
            {busy ? "Adding…" : `Add ${picked.size}`}
          </button>
        </>
      }
    >
      <div className="stack">
        {referees.map((r, i) => (
          <label key={i} className="check" style={{ alignItems: "flex-start" }}>
            <input type="checkbox" checked={picked.has(i)} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(i); else n.delete(i); return n; })} />
            <span>
              <b>{r.name}</b>
              <span className="dim"> {[r.relationship, r.company].filter(Boolean).join(" · ")}</span>
              <br />
              <span className="dim">{[r.phone, r.email].filter(Boolean).join(" · ")}</span>
            </span>
          </label>
        ))}
      </div>
    </Modal>
  );
}
