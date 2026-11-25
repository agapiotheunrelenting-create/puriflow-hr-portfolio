// One Word template: the document as it reads, its versions, and (for Settings) a draft to change it in. A paragraph is
// changed where it is; its layout and the formatting of the words that stay are kept. Finalising makes the draft the
// version every new document is made from.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Download, Eye, Lock, PenLine, Plus, Trash2, Upload } from "lucide-react";
import { api, fmtDateTime } from "../../api";
import { Field, Modal, useLoad, useToast } from "../../ui";
import { useAuth } from "../../auth";
import { BeforeAfterButton, DocViewer } from "../../docs";
import { useUnsavedChanges } from "../../unsaved";
import { VersionChips, type VersionInfo } from "./Templates";
import "../../styles/contracts.css";
import "../../styles/templates.css";

type Para = { i: number; text: string; style: "heading" | "text" | "item"; center: boolean; cell: { t: number; r: number; c: number } | null; locked: boolean; keep: boolean };
type Detail = {
  key: string;
  kind: "contract" | "letter";
  versions: VersionInfo[];
  shown: VersionInfo & { paragraphs: Para[]; placeholders: { key: string; label: string }[] };
  canEdit: boolean;
};
type Person = { id: number; first_name: string; last_name: string; status?: string };

/** Text with its [fill-ins] shown as chips. */
function WithFillIns({ text }: { text: string }) {
  const parts = text.split(/(\[[^\][]+\])/g);
  return (
    <>
      {parts.map((p, i) => (/^\[[^\][]+\]$/.test(p) ? <span key={i} className="tpl-fill">{p.slice(1, -1)}</span> : <Fragment key={i}>{p}</Fragment>))}
    </>
  );
}

export function TemplateEdit() {
  const { key = "" } = useParams();
  const toast = useToast();
  const { can } = useAuth();
  const [version, setVersion] = useState<number | null>(null);
  const { data, error, reload, pending } = useLoad(() => api.get<Detail>(`/api/doc-templates/${key}${version ? `?version=${version}` : ""}`), [key, version]);
  const [paras, setParas] = useState<Para[] | null>(null);
  const [base, setBase] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ i: number; text: string; adding?: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<null | "finalise" | "discard" | "upload" | "preview">(null);
  const [view, setView] = useState<string | null>(null);
  useEffect(() => {
    setParas(data?.shown.paragraphs ?? null);
    setBase(data?.shown.updatedAt ?? null);
    setEditing(null);
  }, [data]);
  const guard = useUnsavedChanges(!!editing && (editing.adding ? !!editing.text.trim() : editing.text !== paras?.[editing.i]?.text), "the paragraph you're changing");

  if (error) return <div className="content"><div className="callout t-bad">{error}</div></div>;
  if (!data || !paras) return pending;
  const draft = data.versions.find((v) => v.status === "draft") ?? null;
  const final = data.versions.find((v) => v.status === "final") ?? null;
  const isDraft = data.shown.status === "draft";
  const mayEdit = data.canEdit && isDraft;

  const send = async (edit: Record<string, unknown>) => {
    setBusy("save");
    try {
      const r = await api.patch<{ updatedAt: string; paragraphs: Para[] }>(`/api/doc-templates/${key}/draft`, { base, edit });
      setParas(r.paragraphs);
      setBase(r.updatedAt);
      setEditing(null);
      return true;
    } catch (e) {
      toast((e as Error).message, true);
      return false;
    } finally {
      setBusy(null);
    }
  };
  const startDraft = async () => {
    setBusy("draft");
    try {
      await api.post(`/api/doc-templates/${key}/draft`);
      setVersion(null);
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  // paragraphs in reading order; a table's cells are grouped into rows
  const blocks: ReactNode[] = [];
  for (let k = 0; k < paras.length; k++) {
    const p = paras[k]!;
    if (!p.cell) {
      blocks.push(<Paragraph key={p.i} p={p} mayEdit={mayEdit} editing={editing} setEditing={setEditing} send={send} busy={busy === "save"} />);
      continue;
    }
    const t = p.cell.t;
    const rows = new Map<number, Map<number, Para[]>>();
    let j = k;
    for (; j < paras.length && paras[j]!.cell?.t === t; j++) {
      const c = paras[j]!.cell!;
      const row = rows.get(c.r) ?? new Map<number, Para[]>();
      row.set(c.c, [...(row.get(c.c) ?? []), paras[j]!]);
      rows.set(c.r, row);
    }
    blocks.push(
      <table key={`t${p.i}`} className="tpl-table">
        <tbody>
          {[...rows.entries()].map(([r, cells]) => (
            <tr key={r}>
              {[...cells.entries()].map(([c, ps]) => (
                <td key={c}>
                  {ps.map((x) => (
                    <Paragraph key={x.i} p={x} mayEdit={mayEdit} editing={editing} setEditing={setEditing} send={send} busy={busy === "save"} />
                  ))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>,
    );
    k = j - 1;
  }

  return (
    <div className="content stack">
      <Link to="/templates" className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }}>
        <ArrowLeft size={15} /> Document templates
      </Link>
      <div className="row-between" style={{ alignItems: "flex-start", gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ fontSize: 24, overflowWrap: "anywhere" }}>{data.shown.title}</h1>
          <VersionChips final={final && { version: final.version, at: final.finalisedAt }} draft={draft} />
        </div>
        <div className="row tpl-actions">
          {(draft || data.versions.length > 1) && <BeforeAfterButton type="template" id={key} />}
          <button className="btn" onClick={() => setAsk("preview")}>
            <Eye size={15} /> Preview
          </button>
          {data.canEdit && !draft && (
            <button className="btn btn-primary" onClick={startDraft} disabled={!!busy}>
              <PenLine size={15} /> {busy === "draft" ? "Opening…" : "Edit"}
            </button>
          )}
          {mayEdit && (
            <>
              <button className="btn" onClick={() => setAsk("upload")}>
                <Upload size={15} /> Upload Word file
              </button>
              <button className="btn btn-danger" onClick={() => setAsk("discard")}>
                Discard draft
              </button>
              <button className="btn btn-primary" onClick={() => setAsk("finalise")} disabled={!!editing}>
                <Lock size={15} /> Finalise
              </button>
            </>
          )}
          {draft && !isDraft && (
            <button className="btn" onClick={() => setVersion(null)}>
              Open the draft
            </button>
          )}
        </div>
      </div>
      {!isDraft && data.shown.status === "superseded" && <div className="callout t-warn">An earlier version. Documents are made from v{final?.version}.</div>}

      <div className="grid grid-side tpl-grid">
        <div className={`card tpl-paper${mayEdit ? " editing" : ""}`}>{blocks}</div>
        <div className="stack tpl-side">
          <div className="card">
            <div className="card-head">
              <h3>Fill-ins</h3>
            </div>
            <div className="card-body tpl-fills">
              {data.shown.placeholders.length ? data.shown.placeholders.map((p) => <span key={p.key} className="tpl-fill" title={p.key}>{p.label}</span>) : <span className="muted">None</span>}
            </div>
          </div>
          <div className="card">
            <div className="card-head">
              <h3>Versions</h3>
            </div>
            <ul className="ct-versions">
              {data.versions.map((v) => (
                <li key={v.version} className={v.version === data.shown.version ? "here" : undefined}>
                  <span className="v">v{v.version}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    {v.version === data.shown.version ? <b>{v.status === "draft" ? "Draft" : v.status === "final" ? "In use" : "Replaced"}</b> : (
                      <button className="docs-link" onClick={() => setVersion(v.status === "draft" ? null : v.version)}>
                        {v.status === "draft" ? "Draft" : v.status === "final" ? "In use" : "Replaced"}
                      </button>
                    )}
                    <div className="dim">
                      {fmtDateTime(v.finalisedAt ?? v.updatedAt)}
                      {(v.finalisedBy ?? v.updatedBy) ? ` · ${v.finalisedBy ?? v.updatedBy}` : ""}
                      {v.note ? ` · ${v.note}` : ""}
                    </div>
                  </div>
                  <a className="icon-btn" href={`/api/doc-templates/${key}/versions/${v.version}/file`} title="Download Word" aria-label={`Download version ${v.version}`}>
                    <Download size={15} />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {ask === "preview" && (
        <PreviewPick
          withCandidates={can("recruit") && data.kind === "letter"}
          onClose={() => setAsk(null)}
          onPick={(q) => {
            setAsk(null);
            setView(`/api/doc-templates/${key}/versions/${isDraft ? "draft" : data.shown.version}/pdf${q}`);
          }}
        />
      )}
      {view && (
        <DocViewer
          title={`${data.shown.title} · v${data.shown.version}${isDraft ? " (draft)" : ""}`}
          pdf={view}
          downloads={[{ label: "Download Word", href: `/api/doc-templates/${key}/versions/${data.shown.version}/file` }]}
          onClose={() => setView(null)}
        />
      )}
      {ask === "upload" && <UploadDraft templateKey={key} title={data.shown.title} onClose={() => setAsk(null)} onDone={() => { setAsk(null); reload(); }} />}
      {ask === "discard" && (
        <Confirm
          title="Discard this draft?"
          yes="Discard"
          danger
          onClose={() => setAsk(null)}
          onYes={async () => {
            await api.del(`/api/doc-templates/${key}/draft`);
            setAsk(null);
            reload();
          }}
        />
      )}
      {ask === "finalise" && <FinaliseDraft templateKey={key} onClose={() => setAsk(null)} onDone={() => { setAsk(null); toast("Finalised. New documents use this version."); reload(); }} />}
      {guard.dialog}
    </div>
  );
}

function Paragraph({
  p,
  mayEdit,
  editing,
  setEditing,
  send,
  busy,
}: {
  p: Para;
  mayEdit: boolean;
  editing: { i: number; text: string; adding?: boolean } | null;
  setEditing: (e: { i: number; text: string; adding?: boolean } | null) => void;
  send: (edit: Record<string, unknown>) => Promise<boolean>;
  busy: boolean;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const here = editing?.i === p.i;
  useEffect(() => {
    if (!here || !box.current) return;
    box.current.focus();
    box.current.style.height = "auto";
    box.current.style.height = `${box.current.scrollHeight + 2}px`;
  }, [here, editing?.adding]);
  const cls = `tpl-p s-${p.style}${p.center ? " center" : ""}${p.locked ? " locked" : ""}${!p.text.trim() ? " empty" : ""}`;
  if (here) {
    return (
      <div className="tpl-edit">
        {editing.adding && (
          <div className={cls}>
            <WithFillIns text={p.text} />
          </div>
        )}
        <textarea
          ref={box}
          className="textarea"
          value={editing.text}
          aria-label={editing.adding ? "New paragraph" : "Paragraph"}
          onChange={(e) => {
            setEditing({ ...editing, text: e.target.value });
            e.target.style.height = "auto";
            e.target.style.height = `${e.target.scrollHeight + 2}px`;
          }}
        />
        <div className="row tpl-edit-actions">
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void send(editing.adding ? { op: "insert", index: p.i, text: editing.text } : { op: "set", index: p.i, text: editing.text })}>
            {busy ? "Saving…" : "Save"}
          </button>
          <button className="btn btn-sm" onClick={() => setEditing(null)}>
            Cancel
          </button>
          {!editing.adding && (
            <>
              <button className="btn btn-sm" onClick={() => setEditing({ i: p.i, text: "", adding: true })}>
                <Plus size={14} /> Paragraph below
              </button>
              {!p.keep && (
                <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => void send({ op: "remove", index: p.i })}>
                  <Trash2 size={14} /> Remove
                </button>
              )}
            </>
          )}
        </div>
      </div>
    );
  }
  if (!p.text.trim() && !mayEdit) return <div className="tpl-gap" />;
  if (!mayEdit || p.locked)
    return (
      <div className={cls} title={p.locked && mayEdit ? "Has a picture or a field: change it in Word" : undefined}>
        <WithFillIns text={p.text} />
      </div>
    );
  return (
    <button className={cls} onClick={() => setEditing({ i: p.i, text: p.text })}>
      {p.text.trim() ? <WithFillIns text={p.text} /> : <span className="tpl-blank">+</span>}
    </button>
  );
}

function PreviewPick({ withCandidates, onClose, onPick }: { withCandidates: boolean; onClose: () => void; onPick: (q: string) => void }) {
  const emps = useLoad(() => api.get<{ employees: Person[] }>("/api/employees"), []);
  const cands = useLoad(() => (withCandidates ? api.get<{ candidates: Person[] }>("/api/candidates") : Promise.resolve({ candidates: [] as Person[] })), [withCandidates]);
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
          <button className="btn btn-primary" onClick={() => onPick(who ? `?${who}` : "")}>
            <Eye size={15} /> Show
          </button>
        </>
      }
    >
      <Field label="Filled in for">
        <select className="select" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">Nobody: show the fill-ins</option>
          {(emps.data?.employees ?? []).map((e) => (
            <option key={`e${e.id}`} value={`employee=${e.id}`}>
              {e.first_name} {e.last_name}
            </option>
          ))}
          {(cands.data?.candidates ?? []).map((c) => (
            <option key={`c${c.id}`} value={`candidate=${c.id}`}>
              {c.first_name} {c.last_name} (candidate)
            </option>
          ))}
        </select>
      </Field>
    </Modal>
  );
}

function UploadDraft({ templateKey, title, onClose, onDone }: { templateKey: string; title: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const up = async () => {
    if (!file) return toast("Choose a Word file.", true);
    const fd = new FormData();
    fd.append("title", title);
    fd.append("file", file);
    setBusy(true);
    try {
      await api.post(`/api/doc-templates/${templateKey}/draft/file`, fd);
      onDone();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Upload a Word file"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={up} disabled={busy}>
            {busy ? "Uploading…" : "Replace the draft"}
          </button>
        </>
      }
    >
      <Field label="Word file (.docx)" hint="replaces what the draft holds; the version in use stays until you finalise">
        <input type="file" accept=".docx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </Field>
    </Modal>
  );
}

function FinaliseDraft({ templateKey, onClose, onDone }: { templateKey: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api.post(`/api/doc-templates/${templateKey}/draft/finalise`, { note: note.trim() || undefined });
      onDone();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Finalise this template?"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={go} disabled={busy}>
            <Lock size={15} /> {busy ? "Finalising…" : "Finalise"}
          </button>
        </>
      }
    >
      <div className="stack">
        <p style={{ margin: 0 }}>Documents made from now on use this version. Documents made before keep their wording.</p>
        <Field label="What changed">
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
        </Field>
      </div>
    </Modal>
  );
}

export function Confirm({ title, yes, danger, onClose, onYes }: { title: string; yes: string; danger?: boolean; onClose: () => void; onYes: () => Promise<void> }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className={`btn ${danger ? "btn-danger" : "btn-primary"}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onYes();
              } catch (e) {
                toast((e as Error).message, true);
              } finally {
                setBusy(false);
              }
            }}
          >
            {yes}
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>The version in use stays as it is.</p>
    </Modal>
  );
}

