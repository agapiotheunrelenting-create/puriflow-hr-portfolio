// One contract per employee (the owner, 22 Nov 2026: "An employee can't have more than one contract … if I create
// version 1 then there should be an option to update version 1 or create a new version"). Wherever a contract is
// changed or a new one asked for, the choice is the same: Update vN (the same number) or New version (vN+1).
import { useState } from "react";
import { FilePlus2, PenLine } from "lucide-react";
import { api } from "../api";
import { Field, Modal, useLoad, useToast } from "../ui";
import { cancelLink, type Session } from "../forms/inbox";
import { useFormsSession } from "./FormsConnect";

export type ContractNow = { id: number; title: string; version: number; status: string; templateKey: string | null };
type Tpl = { key: string; title: string; kind: string };

/** Update vN; a version sent and not signed is withdrawn, and its links stopped in Forms from this browser. */
export async function updateContract(id: number, session: Session | null): Promise<{ id: number; existed: boolean; unstopped: number }> {
  const r = await api.post<{ id: number; existed: boolean; stopLinks: string[] }>(`/api/contracts/${id}/update`);
  let unstopped = 0;
  for (const l of r.stopLinks) {
    if (!session) unstopped++;
    else await cancelLink(session, l).catch(() => unstopped++);
  }
  return { id: r.id, existed: r.existed, unstopped };
}

/** One short line that prevents a mistake: what happens to the version as it is now. */
const updateNote = (status: string) =>
  status === "sent" ? "The link already sent stops; the corrected copy goes in its place." : status === "signed" || status === "active" ? "This one stays in force until the corrected copy is signed." : "";

export function ContractChoiceModal({
  current,
  nextVersion,
  name,
  onClose,
  onDone,
}: {
  current: ContractNow;
  nextVersion: number;
  /** the employee, for the title */
  name?: string;
  onClose: () => void;
  onDone: (id: number) => void;
}) {
  const toast = useToast();
  const session = useFormsSession().value;
  const { data: tpls } = useLoad(() => api.get<{ templates: Tpl[] }>("/api/templates"), []);
  const contracts = (tpls?.templates ?? []).filter((t) => t.kind === "contract");
  const draft = current.status === "draft";
  const [how, setHow] = useState<"update" | "new">("update");
  const [tpl, setTpl] = useState(current.templateKey ?? "");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      if (draft || how === "update") {
        if (draft) return onDone(current.id);
        const r = await updateContract(current.id, session);
        toast(
          r.existed
            ? "Opened the update already started"
            : r.unstopped
              ? `Update of v${current.version} started. The link already sent couldn't be stopped here: connect Puriflow Forms on the Inbox to stop it.`
              : `Update of v${current.version} started`,
          r.unstopped > 0,
        );
        return onDone(r.id);
      }
      const r = await api.post<{ id: number; existed: boolean }>(`/api/contracts/${current.id}/new-version`, tpl && tpl !== current.templateKey ? { templateKey: tpl } : {});
      toast(r.existed ? "Opened the new version already started" : `v${nextVersion} started`);
      onDone(r.id);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={name ? `${name}'s contract` : `${current.title} v${current.version}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => void go()} disabled={busy} data-testid="contract-choice-go">
            {busy ? "Opening…" : draft ? `Open v${current.version}` : how === "update" ? `Update v${current.version}` : `Make v${nextVersion}`}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 10 }}>
        {name && (
          <div>
            <b>{current.title}</b> <span className="dim">v{current.version}</span>
          </div>
        )}
        {draft ? (
          <div className="dim">A draft: change it and send it.</div>
        ) : (
          <fieldset className="ct-choice" style={{ border: 0, padding: 0, margin: 0 }}>
            <label className={`ct-choice-opt${how === "update" ? " on" : ""}`} data-testid="choice-update">
              <input type="radio" name="contract-how" checked={how === "update"} onChange={() => setHow("update")} />
              <span>
                <b>
                  <PenLine size={14} /> Update v{current.version}
                </b>
                {updateNote(current.status) && <span className="dim">{updateNote(current.status)}</span>}
              </span>
            </label>
            <label className={`ct-choice-opt${how === "new" ? " on" : ""}`} data-testid="choice-new">
              <input type="radio" name="contract-how" checked={how === "new"} onChange={() => setHow("new")} />
              <span>
                <b>
                  <FilePlus2 size={14} /> New version (v{nextVersion})
                </b>
              </span>
            </label>
            {how === "new" && contracts.length > 1 && (
              <Field label="Start from">
                <select className="select" value={tpl} onChange={(e) => setTpl(e.target.value)}>
                  {!current.templateKey && <option value="">A copy of v{current.version}</option>}
                  {contracts.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.key === current.templateKey ? `${t.title} (a copy of v${current.version})` : t.title}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </fieldset>
        )}
      </div>
    </Modal>
  );
}
