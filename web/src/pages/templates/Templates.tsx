// Templates for employee documents: the Word templates of contracts and letters, and the printed wording of the HR
// forms. Each is changed in a draft and finalised; documents are made from the final version only.
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { FilePlus2, FileSignature, FileText, FileWarning } from "lucide-react";
import { api, fmtDate } from "../../api";
import { Badge, Field, Modal, PageHead, useLoad, useToast } from "../../ui";
import "../../styles/templates.css";

export type VersionInfo = {
  version: number;
  status: "draft" | "final" | "superseded";
  title: string;
  description: string;
  placeholders: number;
  note: string | null;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
  finalisedAt: string | null;
  finalisedBy: string | null;
};
type WordRow = { key: string; kind: "contract" | "letter"; title: string; final: VersionInfo | null; draft: VersionInfo | null };
type FormRow = { kind: string; label: string; group: string; final: { version: number; finalised_at: string | null } | null; draft: { version: number; updated_at: string } | null };
type List = { templates: WordRow[]; forms: FormRow[]; canEdit: boolean };

/** "Final v3 · 12 Oct 2026" and "Draft v4", as chips. */
export function VersionChips({ final, draft, builtIn }: { final: { version: number; at: string | null } | null; draft: { version: number } | null; builtIn?: boolean }) {
  return (
    <span className="tpl-chips">
      {final ? (
        <Badge tone="good">
          Final v{final.version}
          {final.at ? ` · ${fmtDate(final.at)}` : ""}
        </Badge>
      ) : builtIn ? (
        <Badge tone="dim">Built-in</Badge>
      ) : (
        <Badge tone="dim">Not in use yet</Badge>
      )}
      {draft && <Badge tone="info">Draft v{draft.version}</Badge>}
    </span>
  );
}

export function TemplatesList() {
  const { data, pending } = useLoad(() => api.get<List>("/api/doc-templates"), []);
  const [adding, setAdding] = useState(false);
  if (!data) return pending;
  const word = (kind: "contract" | "letter") => data.templates.filter((t) => t.kind === kind);
  return (
    <div className="stack">
      {(["contract", "letter"] as const).map((kind) => (
        <div className="card" key={kind}>
          <div className="card-head">
            <h3>{kind === "contract" ? "Contracts" : "Letters"}</h3>
            {kind === "letter" && data.canEdit && (
              <button className="btn btn-sm" onClick={() => setAdding(true)}>
                <FilePlus2 size={14} /> Add a template
              </button>
            )}
          </div>
          {word(kind).map((t) => (
            <Link key={t.key} to={`/templates/word/${t.key}`} className="tpl-row">
              {kind === "contract" ? <FileText size={18} className="muted" /> : <FileSignature size={18} className="muted" />}
              <span className="tpl-row-title">{t.title}</span>
              <VersionChips final={t.final && { version: t.final.version, at: t.final.finalisedAt }} draft={t.draft} />
            </Link>
          ))}
        </div>
      ))}
      <div className="card">
        <div className="card-head">
          <h3>Warnings & forms</h3>
        </div>
        {data.forms.map((f) => (
          <Link key={f.kind} to={`/templates/form/${f.kind}`} className="tpl-row">
            <FileWarning size={18} className="muted" />
            <span className="tpl-row-title">{f.label}</span>
            <VersionChips final={f.final && { version: f.final.version, at: f.final.finalised_at }} draft={f.draft} builtIn />
          </Link>
        ))}
      </div>
      {adding && <AddTemplate onClose={() => setAdding(false)} />}
    </div>
  );
}

function AddTemplate({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const nav = useNavigate();
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!file || !title.trim()) return toast("Give it a name and choose a Word file.", true);
    const fd = new FormData();
    fd.append("title", title.trim());
    fd.append("file", file);
    setBusy(true);
    try {
      const r = await api.post<{ key: string }>("/api/templates", fd);
      nav(`/templates/word/${r.key}`);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Add a template"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={add} disabled={busy}>
            {busy ? "Uploading…" : "Upload as a draft"}
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Name">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Promotion Letter" />
        </Field>
        <Field label="Word file (.docx)" hint="fill-ins in square brackets, e.g. [Employee full name]">
          <input type="file" accept=".docx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
      </div>
    </Modal>
  );
}

export function Templates() {
  return (
    <div className="content">
      <PageHead title="Document templates" />
      <TemplatesList />
    </div>
  );
}
