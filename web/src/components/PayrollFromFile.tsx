// The accountants' Employee Particulars made from what is already on the file (the owner, 24 Nov 2026: copies filled
// in on Puriflow Forms were lost to a fault; "the AI will have to fill in the other rows on the payroll particulars
// form"). Each row says where it came from; the rows the file doesn't give can be added, and race, marital status and
// disability only as the person gave them (never guessed).
import { useState } from "react";
import { ExternalLink, FileCheck2, Loader2 } from "lucide-react";
import { DETAIL_QUESTIONS } from "@shared/employeedetails";
import { api } from "../api";
import { birthText } from "./BirthCalendar";
import { Field, Loading, Modal, useLoad, useToast } from "../ui";

type FromFile = { answers: Record<string, string>; from: Record<string, string>; missing: { key: string; label: string; options: string[] | null; selfDeclared: boolean }[] };

export function PayrollFromFileModal({ employeeId, name, onClose, onDone }: { employeeId: number; name: string; onClose: () => void; onDone?: () => void }) {
  const toast = useToast();
  const { data, error } = useLoad(() => api.get<FromFile>(`/api/employees/${employeeId}/particulars-from-file`), [employeeId]);
  const [added, setAdded] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<number | null>(null);
  const make = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ documentId: number }>(`/api/employees/${employeeId}/particulars-from-file`, { answers: Object.fromEntries(Object.entries(added).filter(([, v]) => v.trim())) });
      setMade(r.documentId);
      toast("Payroll form filed under Payroll");
      onDone?.();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const rows = data ? DETAIL_QUESTIONS.filter((x) => data.answers[x.key]) : [];
  return (
    <Modal
      title={`Payroll form · ${name}`}
      onClose={onClose}
      wide
      footer={
        made ? (
          <>
            <a className="btn" href={`/api/documents/${made}/pdf`} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={16} /> Open it
            </a>
            <button className="btn btn-primary" onClick={onClose}>
              Done
            </button>
          </>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={!data || busy} onClick={() => void make()} data-testid="pff-make">
              {busy ? <Loader2 size={16} className="spin" /> : <FileCheck2 size={16} />} Make the form
            </button>
          </>
        )
      }
    >
      {error ? (
        <div className="callout t-bad">{error}</div>
      ) : !data ? (
        <Loading />
      ) : (
        <div className="stack">
          <div className="pff-rows" data-testid="pff-rows">
            {rows.map((x) => (
              <div key={x.key} className="row-between pff-row">
                <span className="dim">{x.label.replace(/ \(.*\)$/, "")}</span>
                <span>
                  <b>{x.kind === "date" ? birthText(data.answers[x.key]!) || data.answers[x.key] : data.answers[x.key]}</b> <span className="dim small">· {data.from[x.key]}</span>
                </span>
              </div>
            ))}
          </div>
          {data.missing.length > 0 && (
            <div className="stack">
              <b>Not on file</b>
              {data.missing.some((m) => m.selfDeclared) && <span className="dim small">Race, marital status and disability: only as the person told you. Leave blank otherwise.</span>}
              <div className="grid grid-2">
                {data.missing.map((m) => (
                  <Field key={m.key} label={m.label}>
                    {m.options ? (
                      <select className="select" value={added[m.key] ?? ""} onChange={(e) => setAdded({ ...added, [m.key]: e.target.value })} data-testid={`pff-${m.key}`}>
                        <option value="">Leave blank</option>
                        {m.options.map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input className="input" value={added[m.key] ?? ""} onChange={(e) => setAdded({ ...added, [m.key]: e.target.value })} data-testid={`pff-${m.key}`} />
                    )}
                  </Field>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
