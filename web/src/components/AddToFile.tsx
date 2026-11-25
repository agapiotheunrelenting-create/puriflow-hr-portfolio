// What the AI read from an employee's ID, bank letter or tax document, added to their file once HR has checked it (the
// owner, 10 Nov 2026, asked: "AI reads it, I confirm"). An empty field is ticked to be filled; a value already on file
// that differs is shown beside what was read and is only replaced when ticked; a reading that looks wrong (an ID number
// that fails its check digit, an account in someone else's name) is shown with the reason and left unticked.
import { useState } from "react";
import { Check, Lock } from "lucide-react";
import { norm, rowsFor, type FileKey, type FileRow, type FoundForFile } from "@shared/onfile";
import { api } from "../api";
import { Badge, useLoad, useToast } from "../ui";
import { requestUnlock, useProtected } from "./Protected";
import type { Employee } from "../pages/Employees";

export type { BankFound } from "@shared/onfile";

export function AddToFile({ employeeId, documentId, category, found, onDone }: { employeeId: number; documentId?: number; category: string; found: FoundForFile; onDone: () => void }) {
  const toast = useToast();
  const { mayUnlock } = useProtected();
  const { data } = useLoad(() => api.get<{ employee: Employee }>(`/api/employees/${employeeId}`), [employeeId]);
  const [tick, setTick] = useState<Partial<Record<FileKey, boolean>>>({});
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const e = data.employee;
  if (!e.can.edit) return null;
  // the same fields as the found ones, but locked: nothing to compare with until protected details are unlocked
  if (!e.can.sensitive)
    return mayUnlock && rowsFor(category, found, { id_number: null, date_of_birth: null, bank: null, tax_number: null, last_name: e.last_name }).length ? (
      <div className="add-to-file">
        <button type="button" className="btn" onClick={requestUnlock} data-testid="atf-unlock">
          <Lock size={15} /> Unlock to add these to {e.first_name}'s file
        </button>
      </div>
    ) : null;
  const rows = rowsFor(category, found, e);
  if (!rows.length) return null;
  const same = (r: FileRow) => !!r.onFile && norm(r.onFile) === norm(r.found);
  const chosen = (r: FileRow) => !same(r) && (tick[r.key] ?? (!r.onFile && !r.warn));
  const picked = rows.filter(chosen);
  const add = async () => {
    setBusy(true);
    try {
      // the History says these came from the document
      const body: Record<string, unknown> = { expectedUpdatedAt: e.updated_at ?? null, ...(documentId ? { source: `document:${documentId}` } : {}) };
      for (const r of picked) body[r.key] = r.found;
      await api.put(`/api/employees/${e.id}`, body);
      toast(`Added to ${e.first_name}'s file`);
      onDone();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="add-to-file" data-testid="add-to-file">
      <div className="label">Add to {e.first_name}'s file</div>
      {rows.map((r) => (
        <label key={r.key} className={`atf-row${r.warn ? " is-warn" : ""}`}>
          <input type="checkbox" disabled={same(r) || busy} checked={same(r) || chosen(r)} onChange={(ev) => setTick({ ...tick, [r.key]: ev.target.checked })} data-testid={`atf-${r.key}`} />
          <span>
            <b>{r.label}</b> {r.found}
            {same(r) ? (
              <>
                {" "}
                <Badge tone="good">
                  <Check size={12} /> On file
                </Badge>
              </>
            ) : r.onFile ? (
              <span className="atf-onfile">On file now: {r.onFile}</span>
            ) : null}
            {r.warn && <span className="atf-warn">{r.warn}</span>}
          </span>
        </label>
      ))}
      {rows.some((r) => !same(r)) && (
        <div>
          <button type="button" className="btn btn-primary" onClick={() => void add()} disabled={busy || !picked.length} data-testid="atf-add">
            {busy ? "Adding…" : `Add to ${e.first_name}'s file`}
          </button>
        </div>
      )}
    </div>
  );
}
