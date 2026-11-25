// Settings → Signatories (master spec §3, §4, §28): the authorised management and HR representatives
// who sign HR documents, their designation, initials and signature (one of six styles or an uploaded
// picture). HR manages the list; a person linked to a signatory can choose their own style and picture.
import { useEffect, useMemo, useRef, useState } from "react";
import { UserPlus, Pencil, Upload, Trash2, History, FileText } from "lucide-react";
import { DEFAULT_SIGNATURE_STYLE, initialsOf, signatureStyle, type SignatureStyleKey } from "@shared/docmodel";
import { api, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { Badge, Empty, Field, Loading, Modal, useToast } from "../ui";
import { invalidateSignatories, previewUnsaved, signatureUrl, useSignatories, type Signatory } from "./hooks";
import { SignatureStylePicker } from "./SignatureStylePicker";
import { SignatoryPicker } from "./SignatoryPicker";
import { LongTextField } from "./LongTextField";
import { DocumentActions } from "./DocumentActions";
import { DocumentPreview } from "./DocumentPreview";
import { DraftStatus } from "./DraftStatus";
import { useServerDraft } from "./useServerDraft";
import "./docs.css";

export function SignatoriesSettings() {
  const { can } = useAuth();
  const manage = can("team.edit");
  const [showAll, setShowAll] = useState(false);
  const { data, error } = useSignatories({ all: manage && showAll });
  const [edit, setEdit] = useState<Signatory | "new" | null>(null);
  if (error) return <div className="callout t-bad">{error}</div>;
  if (!data) return <Loading />;
  const mine = data.signatories.find((s) => s.id === data.me) ?? null;
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head">
          <h2>Authorised signatories</h2>
          {manage && (
            <button className="btn btn-primary" onClick={() => setEdit("new")}>
              <UserPlus size={16} /> Add signatory
            </button>
          )}
        </div>
        {manage && (
          <div className="card-body" style={{ paddingBottom: 0 }}>
            <label className="check">
              <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show inactive signatories too
            </label>
          </div>
        )}
        {data.signatories.length === 0 ? (
          <Empty title="No signatories yet" />
        ) : (
          <table className="tbl stackable">
            <thead>
              <tr>
                <th>Name</th>
                <th>Designation</th>
                <th>Initials</th>
                <th>Signature</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.signatories.map((s) => {
                const full = manage || s.id === data.me;
                return (
                  <tr key={s.id}>
                    <td className="primary" data-label="Name">
                      <b>{s.name}</b>
                      {s.email && <div className="dim">{s.email}</div>}
                    </td>
                    <td data-label="Designation">{s.designation}</td>
                    <td data-label="Initials">
                      <span className="initials-box">{s.initials}</span>
                    </td>
                    <td data-label="Signature">
                      {full ? (
                        <div className="sig-paper sig-paper-img sig-thumb">
                          <img src={signatureUrl(s)} alt={`Signature of ${s.name}`} loading="lazy" />
                        </div>
                      ) : (
                        <span className="dim">—</span>
                      )}
                      {full && s.signature_mode && (
                        <div className="dim">{s.signature_mode === "image" ? "Uploaded picture" : signatureStyle(s.signature_style).label}</div>
                      )}
                    </td>
                    <td data-label="Status">{s.active ? <Badge tone="good">Active</Badge> : <Badge tone="dim">Inactive</Badge>}</td>
                    <td className="num">
                      {(manage || s.id === data.me) && (
                        <button className="btn btn-sm" onClick={() => setEdit(s)}>
                          <Pencil size={14} /> {manage ? "Edit" : "My signature"}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {!manage && mine && (
        <div className="callout t-info">
          Set your signature under <b>My signature</b>.
        </div>
      )}
      {manage && <SampleLetter />}
      {edit && <SignatoryEditor signatory={edit === "new" ? null : edit} manage={manage} canLink={!!data.canLink} mine={edit !== "new" && edit.id === data.me} onClose={() => setEdit(null)} />}
    </div>
  );
}

type LoginRow = { id: number; name: string; email: string; role: string; signatory_id: number | null };

function SignatoryEditor({ signatory, manage, canLink, mine, onClose }: { signatory: Signatory | null; manage: boolean; canLink: boolean; mine: boolean; onClose: () => void }) {
  const toast = useToast();
  const [current, setCurrent] = useState<Signatory | null>(signatory);
  // a linked signature belongs to that person: only they change its style or picture, from their own login
  const othersSignature = !!signatory?.user_id && !mine;
  const [f, setF] = useState({
    firstName: signatory?.first_name ?? "",
    lastName: signatory?.last_name ?? "",
    designation: signatory?.designation ?? "",
    initials: signatory?.initials ?? "",
    email: signatory?.email ?? "",
    phone: signatory?.phone ?? "",
    userId: signatory?.user_id ?? null,
    style: (signatory?.signature_style as SignatureStyleKey | undefined) ?? DEFAULT_SIGNATURE_STYLE,
    mode: signatory?.signature_mode ?? "style",
    active: signatory?.active ?? true,
  });
  // initials follow the name until someone types their own
  const [initialsTouched, setInitialsTouched] = useState(!!signatory && signatory.initials !== initialsOf(signatory.first_name, signatory.last_name));
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [logins, setLogins] = useState<LoginRow[] | null>(null);
  const [history, setHistory] = useState<{ field: string; old: string | null; new: string | null; at: string; by: string | null }[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (manage) api.get<{ users: LoginRow[] }>("/api/docs/signatories/users").then((r) => setLogins(r.users), () => setLogins([]));
  }, [manage]);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) =>
    setF((p) => {
      const n = { ...p, [k]: v };
      if ((k === "firstName" || k === "lastName") && !initialsTouched) n.initials = initialsOf(n.firstName, n.lastName);
      return n;
    });
  const name = `${f.firstName} ${f.lastName}`.trim();
  const suggested = initialsOf(f.firstName, f.lastName);

  // what the server prints for a typed style (shown next to the live font previews)
  const [printed, setPrinted] = useState<string | null>(null);
  useEffect(() => {
    if (!name) return setPrinted(null);
    const t = window.setTimeout(() => setPrinted(`/api/docs/signature-preview?style=${f.style}&name=${encodeURIComponent(name)}`), 500);
    return () => window.clearTimeout(t);
  }, [name, f.style]);

  const save = async () => {
    setErr(null);
    setBusy(true);
    try {
      let s: Signatory;
      if (!manage && current) {
        // a new picture switches to it when it is uploaded below
        s = (await api.patch<{ signatory: Signatory }>(`/api/docs/signatories/${current.id}`, { signatureStyle: f.style, ...(current.has_image && !file ? { signatureMode: f.mode } : {}) })).signatory;
      } else {
        const body = {
          firstName: f.firstName,
          lastName: f.lastName,
          designation: f.designation,
          initials: f.initials || suggested,
          email: f.email,
          phone: f.phone,
          ...(canLink ? { userId: f.userId } : {}),
          ...(othersSignature ? {} : { signatureStyle: f.style }),
          active: f.active,
        };
        s = current
          ? (await api.patch<{ signatory: Signatory }>(`/api/docs/signatories/${current.id}`, { ...body, ...(current.has_image && !file && !othersSignature ? { signatureMode: f.mode } : {}) })).signatory
          : (await api.post<{ signatory: Signatory }>("/api/docs/signatories", body)).signatory;
      }
      if (file) {
        const fd = new FormData();
        fd.append("file", file);
        s = (await api.post<{ signatory: Signatory }>(`/api/docs/signatories/${s.id}/signature-image`, fd)).signatory;
        setFile(null);
      }
      setCurrent(s);
      invalidateSignatories();
      toast(current ? "Signatory saved" : "Signatory added");
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removePicture = async () => {
    if (!current) return;
    setBusy(true);
    try {
      const s = (await api.del<{ signatory: Signatory }>(`/api/docs/signatories/${current.id}/signature-image`)).signatory;
      setCurrent(s);
      setF((p) => ({ ...p, mode: "style" }));
      invalidateSignatories();
      toast("Picture removed: the typed style is used from now on");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const loadHistory = async () => {
    if (!current) return;
    try {
      setHistory((await api.get<{ changes: NonNullable<typeof history> }>(`/api/docs/signatories/${current.id}/history`)).changes);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const freeLogins = useMemo(() => (logins ?? []).filter((u) => !u.signatory_id || u.signatory_id === current?.id), [logins, current]);

  return (
    <Modal
      wide
      title={current ? (manage ? `Edit ${current.name}` : "My signature") : "Add a signatory"}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="stack">
        {manage && (
          <>
            <div className="grid grid-2">
              <Field label="First name *">
                <input className="input" value={f.firstName} onChange={(e) => set("firstName", e.target.value)} autoComplete="off" />
              </Field>
              <Field label="Surname *">
                <input className="input" value={f.lastName} onChange={(e) => set("lastName", e.target.value)} autoComplete="off" />
              </Field>
              <Field label="Designation *">
                <input className="input" value={f.designation} onChange={(e) => set("designation", e.target.value)} placeholder="e.g. Director, HR Manager" />
              </Field>
              <Field label="Initials" hint={initialsTouched && suggested && f.initials !== suggested ? `suggested: ${suggested}` : undefined}>
                <input
                  className="input"
                  value={f.initials}
                  maxLength={6}
                  onChange={(e) => {
                    setInitialsTouched(true);
                    set("initials", e.target.value.toUpperCase());
                  }}
                />
              </Field>
              <Field label="Email">
                <input className="input" type="email" value={f.email} onChange={(e) => set("email", e.target.value)} />
              </Field>
              <Field label="Phone">
                <input className="input" value={f.phone} onChange={(e) => set("phone", e.target.value)} />
              </Field>
              <Field label="Their login" hint={canLink ? undefined : "set by the Senior Manager"}>
                <select
                  className="select"
                  disabled={!canLink}
                  value={f.userId ?? ""}
                  onChange={(e) => {
                    const id = Number(e.target.value) || null;
                    const u = freeLogins.find((x) => x.id === id);
                    setF((p) => {
                      const n = { ...p, userId: id };
                      if (u && !p.firstName && !p.lastName) {
                        const [first, ...rest] = u.name.split(" ");
                        n.firstName = first ?? "";
                        n.lastName = rest.join(" ");
                        if (!initialsTouched) n.initials = initialsOf(n.firstName, n.lastName);
                      }
                      if (u && !p.email) n.email = u.email;
                      return n;
                    });
                  }}
                >
                  <option value="">Not linked</option>
                  {freeLogins.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
                </select>
              </Field>
              <label className="check" style={{ alignSelf: "end" }}>
                <input type="checkbox" checked={f.active} onChange={(e) => set("active", e.target.checked)} />
                <span>
                  Active
                </span>
              </label>
            </div>
          </>
        )}

        {othersSignature && (
          <div>
            <div className="label" style={{ marginBottom: 6 }}>
              Signature
            </div>
            <div className="callout t-info">
              Only {current?.name ?? "this person"} can change their signature.
            </div>
          </div>
        )}
        <div hidden={othersSignature}>
          <div className="label" style={{ marginBottom: 6 }}>
            Signature
          </div>
          {(current?.has_image || file) && (
            <div className="seg" role="group" style={{ marginBottom: 10 }}>
              <button type="button" aria-pressed={f.mode === "style" && !file} onClick={() => (setFile(null), setF((p) => ({ ...p, mode: "style" })))}>
                Typed name in a style
              </button>
              <button type="button" aria-pressed={f.mode === "image" || !!file} onClick={() => setF((p) => ({ ...p, mode: "image" }))}>
                Uploaded picture
              </button>
            </div>
          )}
          {f.mode === "image" && current?.has_image && !file ? (
            <div className="stack">
              <div className="sig-paper sig-paper-img sig-large">
                <img src={signatureUrl(current)} alt="Uploaded signature" />
              </div>
              <div className="row">
                <button type="button" className="btn btn-sm" onClick={() => fileRef.current?.click()}>
                  <Upload size={14} /> Replace picture
                </button>
                <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void removePicture()}>
                  <Trash2 size={14} /> Remove picture
                </button>
              </div>
            </div>
          ) : (
            <>
              <SignatureStylePicker name={name || current?.name || ""} value={f.style} onChange={(k) => setF((p) => ({ ...p, style: k }))} />
              {printed && (
                <div className="sig-printed">
                  <span className="dim">As printed on documents:</span>
                  <div className="sig-paper sig-paper-img">
                    <img src={printed} alt="Signature as printed" />
                  </div>
                </div>
              )}
            </>
          )}
          <div className="row" style={{ marginTop: 10 }}>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg"
              style={{ display: "none" }}
              onChange={(e) => {
                const fl = e.target.files?.[0] ?? null;
                setFile(fl);
                if (fl) setF((p) => ({ ...p, mode: "image" }));
                e.target.value = "";
              }}
            />
            {!current?.has_image && !file && (
              <button type="button" className="btn btn-sm" onClick={() => fileRef.current?.click()}>
                <Upload size={14} /> Upload a picture of the signature instead
              </button>
            )}
            {file && (
              <span className="dim">
                {file.name} uploads when you save.{" "}
                <button type="button" className="docs-link" onClick={() => setFile(null)}>
                  Don't use it
                </button>
              </span>
            )}
          </div>
          <div className="dim" style={{ marginTop: 6 }}>
            Dark ink on white paper, photographed straight on (PNG or JPG, under 5 MB).
          </div>
        </div>

        {err && (
          <div className="callout t-bad" role="alert">
            {err}
          </div>
        )}

        {manage && current && (
          <div>
            {history === null ? (
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void loadHistory()}>
                <History size={14} /> Show change history
              </button>
            ) : (
              <div className="sig-history">
                <div className="label">Change history</div>
                {history.length === 0 && <div className="dim">No changes recorded.</div>}
                {history.map((h, i) => (
                  <div key={i} className="dim">
                    {fmtDateTime(h.at)} · {h.by ?? "system"} · {h.field.replace(/_/g, " ")}: {h.old ?? "—"} → {h.new ?? "—"}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

type SampleData = { signatoryId: number | null; subject: string; body: string };
const SAMPLE: SampleData = {
  signatoryId: null,
  subject: "Checking the letterhead and signature",
  body: "This sample letter shows how Puriflow HR documents are laid out: the letterhead, the reference line, the employee details, your text, the signature of the chosen signatory and the initials in the footer of every page.\n\nPaste a long paragraph here to see how it wraps.",
};

/** A sample letter through the whole document pipeline, without filing anything on an employee. */
function SampleLetter() {
  const toast = useToast();
  const draft = useServerDraft<SampleData>("letter_test", "settings-sample", SAMPLE, { title: "Sample letter (Settings)" });
  const [preview, setPreview] = useState<{ url: string; title: string } | null>(null);
  const [open, setOpen] = useState(false);
  const d = draft.value;
  const showPreview = async () => {
    try {
      setPreview(await previewUnsaved("letter_test", null, { subject: d.subject, body: d.body, signatoryId: d.signatoryId, points: [], rows: [] }));
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h3>
            <FileText size={16} style={{ verticalAlign: -3, marginRight: 6 }} />
            Try it on a sample letter
          </h3>
        </div>
        <button className="btn btn-sm" onClick={() => setOpen((o) => !o)}>
          {open ? "Hide" : "Open"}
        </button>
      </div>
      {open && (
        <div className="card-body stack">
          <SignatoryPicker value={d.signatoryId} onChange={(id) => draft.setValue((p) => ({ ...p, signatoryId: id }))} />
          <Field label="Subject">
            <input className="input" value={d.subject} onChange={(e) => draft.setValue((p) => ({ ...p, subject: e.target.value }))} />
          </Field>
          <LongTextField label="Letter" value={d.body} onChange={(v) => draft.setValue((p) => ({ ...p, body: v }))} help="Blank lines start new paragraphs." />
          <DocumentActions status="new" draftStatus={<DraftStatus draft={draft} onDiscard={() => void draft.discard()} />} onSaveDraft={draft.saveNow} onPreview={showPreview} />
        </div>
      )}
      {preview && <DocumentPreview url={preview.url} title={preview.title} onClose={() => setPreview(null)} />}
    </div>
  );
}

