// Settings › Forms to send (the owner, 11 Nov 2026: the accountants' payroll form, "so they can fill it in as well";
// asked, they chose to keep it here as a sendable form). Each form is a fillable PDF offered in every Send for signing,
// ticked for new employees when set; what comes back is filed under its kind and read by the AI for the file.
import { useRef, useState } from "react";
import { Eye, FileText, Plus, RefreshCw, Power } from "lucide-react";
import { api } from "../api";
import { Badge, Empty, Field, Loading, Modal, useLoad, useToast } from "../ui";
import { DocViewer } from "../docs";
import { MoreMenu } from "../components/MoreMenu";

type Form = { id: number; title: string; category: string; categoryLabel: string; for_new: boolean; active: boolean; filename: string | null; size: number | null; updated_at: string };
type Categories = Record<string, { label: string; sensitive: boolean; hrOnly?: boolean }>;

/** What a form that comes back is filed as: the kinds a filled-in form is. */
const FILED_AS = ["payroll", "tax", "bank", "address", "undertaking", "supporting", "other"];

function FormModal({ form, categories, onClose, onDone }: { form?: Form; categories: Categories; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [title, setTitle] = useState(form?.title ?? "Employee particulars (payroll)");
  const [category, setCategory] = useState(form?.category ?? "payroll");
  const [forNew, setForNew] = useState(form?.for_new ?? true);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    if (title.trim().length < 2) return setError("Give the form a name.");
    if (!form && !file) return setError("Choose the PDF form.");
    setBusy(true);
    try {
      if (form) {
        await api.put(`/api/company-forms/${form.id}`, { title: title.trim(), category, forNew });
        if (file) {
          const fd = new FormData();
          fd.append("file", file);
          await api.post(`/api/company-forms/${form.id}/file`, fd);
        }
      } else {
        const fd = new FormData();
        fd.append("title", title.trim());
        fd.append("category", category);
        fd.append("forNew", forNew ? "1" : "0");
        fd.append("file", file!);
        await api.post("/api/company-forms", fd);
      }
      toast(form ? "Form saved" : "Form added");
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={form ? "Change the form" : "Add a form"}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => void save()} disabled={busy} data-testid="form-save">
            {busy ? "Saving…" : form ? "Save" : "Add the form"}
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Name">
          <input className="input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} data-testid="form-title" />
        </Field>
        <Field label={form ? "A new version of the PDF" : "The PDF form"} hint={form ? "optional" : "a fillable PDF"}>
          <input type="file" accept="application/pdf,.pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="form-file" />
        </Field>
        <Field label="Filed as when it comes back">
          <select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
            {FILED_AS.filter((c) => categories[c]).map((c) => (
              <option key={c} value={c}>
                {categories[c]!.label}
              </option>
            ))}
          </select>
        </Field>
        <label className="check">
          <input type="checkbox" checked={forNew} onChange={(e) => setForNew(e.target.checked)} /> Ticked for new employees in Send for signing
        </label>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}

export function FormsSettings() {
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.get<{ forms: Form[] }>("/api/company-forms"), []);
  const { data: cats } = useLoad(() => api.get<{ categories: Categories }>("/api/documents/categories"), []);
  const [editing, setEditing] = useState<Form | "new" | null>(null);
  const [viewing, setViewing] = useState<Form | null>(null);
  const busy = useRef(false);
  const toggle = async (f: Form) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await api.put(`/api/company-forms/${f.id}`, { active: !f.active });
      toast(f.active ? "Switched off: it isn't offered any more" : "Switched on");
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      busy.current = false;
    }
  };
  if (error) return <div className="callout t-bad">{error}</div>;
  if (!data || !cats) return <Loading />;
  return (
    <div className="card" data-testid="forms-settings">
      <div className="card-head">
        <h3>Forms to send</h3>
        <button className="btn btn-sm btn-primary" onClick={() => setEditing("new")} data-testid="form-add">
          <Plus size={14} /> Add a form
        </button>
      </div>
      {!data.forms.length ? (
        <Empty icon={<FileText size={30} />} title="No forms yet" />
      ) : (
        data.forms.map((f) => (
          <div key={f.id} className="doc-row" style={{ opacity: f.active ? 1 : 0.6 }}>
            <FileText size={18} className="muted" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="doc-name">{f.title}</div>
              <div className="dim">
                Filed as {f.categoryLabel} {f.for_new && f.active && <Badge tone="info">for new employees</Badge>} {!f.active && <Badge tone="dim">switched off</Badge>}
              </div>
            </div>
            <div className="doc-actions">
              {f.filename && (
                <button className="icon-btn" title="View" aria-label={`View ${f.title}`} onClick={() => setViewing(f)}>
                  <Eye size={16} />
                </button>
              )}
              <MoreMenu
                label={`More for ${f.title}`}
                items={[
                  { label: "Change, or a new version of the PDF", icon: <RefreshCw size={16} />, onSelect: () => setEditing(f) },
                  { label: f.active ? "Switch off" : "Switch on", icon: <Power size={16} />, onSelect: () => void toggle(f) },
                ]}
              />
            </div>
          </div>
        ))
      )}
      {editing && (
        <FormModal
          form={editing === "new" ? undefined : editing}
          categories={cats.categories}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
      {viewing && <DocViewer title={viewing.title} pdf={`/api/company-forms/${viewing.id}/pdf`} downloads={[{ label: "Download", href: `/api/company-forms/${viewing.id}/pdf?download=1` }]} onClose={() => setViewing(null)} />}
    </div>
  );
}
