// The printed wording of one HR form (labels, fixed notices, signing lines). Changed in a draft, previewed on a sample
// form and compared with the wording in use, then finalised: forms finalised after that print it; earlier ones keep theirs.
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Eye, Lock, PenLine, RotateCcw, Save } from "lucide-react";
import { api } from "../../api";
import { Field, Modal, useLoad, useToast } from "../../ui";
import { BeforeAfterButton, DocViewer } from "../../docs";
import { useUnsavedChanges } from "../../unsaved";
import { VersionChips } from "./Templates";
import { Confirm } from "./TemplateEdit";
import "../../styles/templates.css";

type Item = { key: string; group: "Labels" | "Fixed wording" | "Signing lines"; what: string; default: string; long: boolean; text: string };
type Ver = { version: number; status: "draft" | "final" | "superseded"; note: string | null; updated_at: string; finalised_at: string | null; finalised_by: string | null; updated_by: string | null };
type Detail = { kind: string; label: string; items: Item[]; versions: Ver[]; shown: { version: number; status: string } | null; canEdit: boolean };
type Person = { id: number; first_name: string; last_name: string };

const GROUPS = ["Fixed wording", "Labels", "Signing lines"] as const;

export function WordingEdit() {
  const { kind = "" } = useParams();
  const toast = useToast();
  const { data, error, reload, pending } = useLoad(() => api.get<Detail>(`/api/form-wording/${kind}`), [kind]);
  const [text, setText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<null | "finalise" | "discard" | "preview">(null);
  const [view, setView] = useState<string | null>(null);
  useEffect(() => setText(Object.fromEntries((data?.items ?? []).map((i) => [i.key, i.text]))), [data]);
  const isDraft = data?.shown?.status === "draft";
  const dirty = !!data && isDraft && data.items.some((i) => (text[i.key] ?? i.text) !== i.text);
  const guard = useUnsavedChanges(dirty, "the wording you changed");

  if (error) return <div className="content"><div className="callout t-bad">{error}</div></div>;
  if (!data) return pending;
  const draft = data.versions.find((v) => v.status === "draft") ?? null;
  const final = data.versions.find((v) => v.status === "final") ?? null;
  const mayEdit = data.canEdit && isDraft;

  const run = async (what: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(what);
    try {
      await fn();
      if (done) toast(done);
      return true;
    } catch (e) {
      toast((e as Error).message, true);
      return false;
    } finally {
      setBusy(null);
    }
  };
  const save = () => run("save", () => api.put(`/api/form-wording/${kind}/draft`, { items: text, base: draft?.updated_at }), "Saved").then((ok) => ok && reload());

  return (
    <div className="content stack">
      <Link to="/templates" className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }}>
        <ArrowLeft size={15} /> Document templates
      </Link>
      <div className="row-between" style={{ alignItems: "flex-start", gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ fontSize: 24 }}>{data.label}</h1>
          <VersionChips final={final && { version: final.version, at: final.finalised_at }} draft={draft} builtIn />
        </div>
        <div className="row tpl-actions">
          {(draft || final) && <BeforeAfterButton type="wording" id={kind} />}
          {mayEdit && (
            <button className="btn" onClick={() => (dirty ? toast("Save your changes first.", true) : setAsk("preview"))}>
              <Eye size={15} /> Preview
            </button>
          )}
          {data.canEdit && !draft && (
            <button className="btn btn-primary" disabled={!!busy} onClick={() => void run("draft", () => api.post(`/api/form-wording/${kind}/draft`)).then((ok) => ok && reload())}>
              <PenLine size={15} /> {busy === "draft" ? "Opening…" : "Edit"}
            </button>
          )}
          {mayEdit && (
            <>
              <button className="btn" disabled={!dirty || !!busy} onClick={() => void save()}>
                <Save size={15} /> {busy === "save" ? "Saving…" : "Save"}
              </button>
              <button className="btn btn-danger" onClick={() => setAsk("discard")}>
                Discard draft
              </button>
              <button className="btn btn-primary" disabled={dirty || !!busy} title={dirty ? "Save your changes first" : undefined} onClick={() => setAsk("finalise")}>
                <Lock size={15} /> Finalise
              </button>
            </>
          )}
        </div>
      </div>

      {GROUPS.map((g) => {
        const items = data.items.filter((i) => i.group === g);
        if (!items.length) return null;
        return (
          <div className="card" key={g}>
            <div className="card-head">
              <h3>{g}</h3>
            </div>
            {!mayEdit && g === "Labels" ? (
              <div className="card-body tpl-labels">
                {items.map((i) => (
                  <div key={i.key} className={`tpl-word-text${i.text !== i.default ? " changed" : ""}`}>
                    {i.text}
                    {i.text !== i.default && <span className="was">built-in: {i.default}</span>}
                  </div>
                ))}
              </div>
            ) : (
            <div className="card-body stack">
              {items.map((i) => {
                const v = text[i.key] ?? i.text;
                const changed = v !== i.default;
                return (
                  <div key={i.key} className="tpl-word">
                    <div className="tpl-word-head">
                      <span className="label">{i.group === "Labels" ? i.default : i.what}</span>
                      {mayEdit && changed && (
                        <button className="docs-link" onClick={() => setText({ ...text, [i.key]: i.default })}>
                          <RotateCcw size={12} /> Built-in wording
                        </button>
                      )}
                    </div>
                    {mayEdit ? (
                      i.long ? (
                        <textarea className="textarea" rows={Math.min(8, Math.max(3, Math.ceil(v.length / 90)))} value={v} onChange={(e) => setText({ ...text, [i.key]: e.target.value })} aria-label={i.what} />
                      ) : (
                        <input className="input" value={v} maxLength={200} onChange={(e) => setText({ ...text, [i.key]: e.target.value })} aria-label={i.what} />
                      )
                    ) : (
                      <div className={`tpl-word-text${changed ? " changed" : ""}`}>{v}</div>
                    )}
                  </div>
                );
              })}
            </div>
            )}
          </div>
        );
      })}

      {ask === "preview" && (
        <PreviewFor
          onClose={() => setAsk(null)}
          onPick={(employee) => {
            setAsk(null);
            setView(`/api/form-wording/${kind}/draft/pdf${employee ? `?employee=${employee}` : ""}`);
          }}
        />
      )}
      {view && <DocViewer title={`${data.label} · draft wording`} pdf={view} onClose={() => setView(null)} />}
      {ask === "discard" && (
        <Confirm
          title="Discard this draft?"
          yes="Discard"
          danger
          onClose={() => setAsk(null)}
          onYes={async () => {
            await api.del(`/api/form-wording/${kind}/draft`);
            setAsk(null);
            reload();
          }}
        />
      )}
      {ask === "finalise" && (
        <FinaliseWording
          kind={kind}
          onClose={() => setAsk(null)}
          onDone={() => {
            setAsk(null);
            toast("Finalised. Forms finalised from now on use this wording.");
            reload();
          }}
        />
      )}
      {guard.dialog}
    </div>
  );
}

function PreviewFor({ onClose, onPick }: { onClose: () => void; onPick: (employee: number | null) => void }) {
  const emps = useLoad(() => api.get<{ employees: Person[] }>("/api/employees"), []);
  const [who, setWho] = useState("");
  return (
    <Modal
      title="Preview"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => onPick(Number(who) || null)}>
            <Eye size={15} /> Show
          </button>
        </>
      }
    >
      <Field label="For">
        <select className="select" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">A sample employee</option>
          {(emps.data?.employees ?? []).map((e) => (
            <option key={e.id} value={e.id}>
              {e.first_name} {e.last_name}
            </option>
          ))}
        </select>
      </Field>
    </Modal>
  );
}

function FinaliseWording({ kind, onClose, onDone }: { kind: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title="Finalise this wording?"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api.post(`/api/form-wording/${kind}/draft/finalise`, { note: note.trim() || undefined });
                onDone();
              } catch (e) {
                toast((e as Error).message, true);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Lock size={15} /> {busy ? "Finalising…" : "Finalise"}
          </button>
        </>
      }
    >
      <div className="stack">
        <p style={{ margin: 0 }}>Forms finalised from now on print this wording. Forms finalised before keep theirs.</p>
        <Field label="What changed">
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
        </Field>
      </div>
    </Modal>
  );
}
