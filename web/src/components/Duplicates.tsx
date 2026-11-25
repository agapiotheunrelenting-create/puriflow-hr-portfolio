// Duplicates in a personnel file (the owner, 22 Nov 2026: "most of these are duplicates that need to be deleted"): the
// server lists what can go without losing anything (never anything sent, signed or still used), with why; HR removes
// them in one go.
import { useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { api, fmtDate } from "../api";
import { Modal, useLoad, useToast } from "../ui";
import { CATEGORY_LABELS, FILE_CHANGED } from "./Documents";

type Dup = { id: number; filename: string; category: string; uploadedAt: string; reason: string };

export function DuplicatesBar({ employeeId }: { employeeId: number }) {
  const toast = useToast();
  const { data, reload } = useLoad(() => api.get<{ duplicates: Dup[] }>(`/api/employees/${employeeId}/duplicates`), [employeeId]);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  // anything filed or removed elsewhere on the page: counted again
  useEffect(() => {
    const on = () => reload();
    window.addEventListener(FILE_CHANGED, on);
    return () => window.removeEventListener(FILE_CHANGED, on);
  }, [reload]);
  const dups = data?.duplicates ?? [];
  if (!dups.length) return null;
  const remove = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ removed: number }>(`/api/employees/${employeeId}/duplicates/remove`, { ids: [...chosen] });
      toast(`Removed ${r.removed} duplicate${r.removed === 1 ? "" : "s"}`);
      setOpen(false);
      window.dispatchEvent(new CustomEvent(FILE_CHANGED, { detail: { ownerType: "employee", ownerId: employeeId } }));
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="callout t-warn row-between" style={{ marginBottom: 12, gap: 10, flexWrap: "wrap" }} data-testid="dups-bar">
        <span>
          <b>
            {dups.length} duplicate{dups.length === 1 ? "" : "s"}
          </b>{" "}
          in this file
        </span>
        <button
          className="btn btn-sm btn-primary"
          onClick={() => {
            setChosen(new Set(dups.map((d) => d.id)));
            setOpen(true);
          }}
          data-testid="dups-review"
        >
          <Copy size={14} /> Review and remove
        </button>
      </div>
      {open && (
        <Modal
          title="Duplicates"
          onClose={() => setOpen(false)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button className="btn btn-danger" onClick={() => void remove()} disabled={busy || !chosen.size} data-testid="dups-remove">
                {busy ? "Removing…" : `Remove ${chosen.size}`}
              </button>
            </>
          }
        >
          <div className="stack" style={{ gap: 6 }}>
            <div className="dim">Removed for good. Anything sent, signed or in use stays.</div>
            {dups.map((d) => (
              <label key={d.id} className="check-row dup-row">
                <input
                  type="checkbox"
                  checked={chosen.has(d.id)}
                  onChange={() =>
                    setChosen((s) => {
                      const n = new Set(s);
                      if (n.has(d.id)) n.delete(d.id);
                      else n.add(d.id);
                      return n;
                    })
                  }
                />
                <span>
                  <b>{d.filename}</b>
                  <span className="dim">
                    {" "}
                    · {CATEGORY_LABELS[d.category] ?? d.category} · {fmtDate(d.uploadedAt)}
                  </span>
                  <br />
                  <span className="dim">{d.reason}</span>
                </span>
              </label>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
