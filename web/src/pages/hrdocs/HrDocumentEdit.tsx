// One editor for every HR form (spec §8, §11, §12, §20–24, §26, §41): the fields come from shared/hrforms.ts; drafts
// are kept on the server while typing, finalising freezes the document with its signatures, corrections are a revision.
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { startContractPack } from "../../team/contractPack";
import { ArrowDown, ArrowLeft, ArrowUp, FileSignature, ListPlus, Plus, Sparkles, Trash2, UserX } from "lucide-react";
import { RATING_LABELS, addMonths, dutyAreas, hrForm, rewordForm, type DutySection, type FormDef, type FormField, type Person, type Rating } from "@shared/hrforms";
import { api, fmtDate } from "../../api";
import { useAuth } from "../../auth";
import { Field, Loading, useAppConfig, useLoad, useToast } from "../../ui";
import "../../styles/hrdocs.css";
import { BeforeAfterButton, DocViewer, DocumentActions, DraftStatus, LongTextField, SignatoryPicker, hrDocFileUrl, previewUnsaved, useHrDocument, useServerDraft, type HrDocDetail } from "../../docs";
import { saToday } from "@shared/sa-time";
import { PickOrType, useStaffSuggestions, type StaffSuggestions } from "../../components/StaffSuggestions";

type Data = Record<string, unknown>;
type Context = {
  employee: { id: number; name: string; job_title: string; department: string; branch: string; manager: string; contract_type: string; start_date: string; probation_last_day?: string };
  me: string;
  roles: { slug: string; title: string }[];
  suggestedRole: string | null;
  currentDuties: DutySection[];
  currentDutiesFrom: { id: number; title: string; finalisedAt: string } | null;
  lastReview: { id: number; periodTo: string | null; nextReview: string | null; finalisedAt: string } | null;
  warnings: { id: number; kind: string; title: string; status: string; finalised_at: string | null }[];
};

const today = () => saToday();

/** A new form's starting values: today's dates, what the employee file already says, and the current duties for a review. */
/**
 * Values another screen opens a new form with (`f.<key>=` in the address, e.g. End Probation Early's termination form):
 * only the form's own fields, an answer outside a list's choices going under "Other".
 */
function givenValues(def: FormDef, sp: URLSearchParams): Data {
  const d: Data = {};
  for (const f of def.fields) {
    const v = sp.get(`f.${f.key}`);
    if (v === null || !["text", "long", "date", "select"].includes(f.type)) continue;
    if (f.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) continue;
    if (f.type === "select" && !f.options.includes(v)) {
      if (!f.other) continue;
      d[f.key] = "Other";
      d[`${f.key}Other`] = v.slice(0, 200);
    } else d[f.key] = v.slice(0, 2000);
  }
  return d;
}

function initialData(def: FormDef, ctx: Context): Data {
  const d: Data = {};
  for (const f of def.fields) {
    if (f.type === "text" && f.prefill) d[f.key] = f.prefill === "me" ? ctx.me : (ctx.employee[f.prefill] ?? "");
    if (f.type === "date") d[f.key] = f.prefill ? ctx.employee[f.prefill] || "" : f.defaultToday ? today() : f.defaultMonths ? addMonths(today(), f.defaultMonths) : "";
    if (f.type === "select" && f.branches && ctx.employee.branch) {
      const match = f.options.find((o) => o.toLowerCase().startsWith(ctx.employee.branch.toLowerCase().slice(0, 6)));
      d[f.key] = match ?? "Other";
      if (!match) d[`${f.key}Other`] = ctx.employee.branch;
    }
    if (f.type === "ratings") d[f.key] = dutyAreas(ctx.currentDuties).map((area): Rating => ({ area, rating: null, comment: "" }));
    if (f.type === "duties") d[f.key] = [];
    if (f.type === "people") d[f.key] = [];
  }
  if (def.kind === "performance_review") d.periodFrom = ctx.lastReview?.periodTo ?? ctx.employee.start_date ?? "";
  if (def.kind === "probation_review") d.periodTo = ctx.employee.probation_last_day ?? "";
  return d;
}

export function HrDocumentEdit() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const isNew = id === "new";
  const hr = useHrDocument<Data>(isNew ? null : Number(id));
  const kind = isNew ? sp.get("kind") : (hr.doc?.document.kind ?? null);
  const employeeId = isNew ? Number(sp.get("employee")) || null : (hr.doc?.document.employeeId ?? null);
  const ctx = useLoad(() => (employeeId ? api.get<Context>(`/api/hr-forms/context/${employeeId}`) : Promise.resolve(null)), [employeeId]);
  // a new form shows the labels in force; a saved one carries its own
  const labels = useLoad(() => (isNew && kind && hrForm(kind) ? api.get<{ labels: Record<string, string> }>(`/api/form-wording/${kind}/labels`).catch(() => ({ labels: {} })) : Promise.resolve({ labels: {} })), [isNew, kind]);
  const base = kind ? hrForm(kind) : undefined;
  const wording = hr.doc?.wording ?? labels.data?.labels;
  const wordingKey = JSON.stringify(wording ?? {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const def = useMemo(() => base && rewordForm(base, wording), [base, wordingKey]);

  if (hr.error) return <Page><div className="callout t-bad">{hr.error}</div></Page>;
  if (isNew && (!kind || !def || !employeeId))
    return (
      <Page>
        <div className="callout t-warn">
          Choose the form and the employee first: <Link to="/hr-documents?new=1">New document</Link>.
        </div>
      </Page>
    );
  if (!isNew && !hr.doc) return <Loading />;
  if (isNew && !labels.data) return labels.pending;
  if (!def) return <Page><div className="callout t-warn">This document type isn't one of the HR forms.</div></Page>;
  if (!ctx.data) return ctx.pending;
  return <Editor key={hr.doc?.document.id ?? "new"} def={def} ctx={ctx.data} hr={hr} isNew={isNew} />;
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="content stack">
      <Link to="/hr-documents" className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }}>
        <ArrowLeft size={15} /> Warnings & forms
      </Link>
      {children}
    </div>
  );
}

function Editor({ def, ctx, hr, isNew }: { def: FormDef; ctx: Context; hr: ReturnType<typeof useHrDocument<Data>>; isNew: boolean }) {
  const nav = useNavigate();
  const toast = useToast();
  const { can, me } = useAuth();
  const [sp] = useSearchParams();
  const doc = hr.doc;
  const lists = useStaffSuggestions();
  const status = isNew ? "new" : doc!.document.status;
  const editable = (isNew || status === "draft") && (isNew || !!doc?.can.edit);
  const initial = useMemo(() => (isNew ? { ...initialData(def, ctx), ...givenValues(def, sp) } : { ...initialData(def, ctx), ...(doc!.document.data ?? {}) }), [isNew, def, ctx, doc, sp]);
  // what is typed survives leaving the page: kept on the server per person and form (spec §26)
  const draft = useServerDraft<Data>(def.kind, editable ? (isNew ? `new:employee:${ctx.employee.id}` : `doc:${doc!.document.id}`) : null, initial, {
    title: `${def.label} — ${ctx.employee.name}`,
  });
  const data = editable ? draft.value : initial;
  const set = (k: string, v: unknown) => draft.setValue((p) => ({ ...p, [k]: v }));
  const [preview, setPreview] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  // corrected at least once: in a draft, or a newer version of a final one
  const corrected = !!doc && (doc.versions.length > 1 || doc.events.some((e) => e.action === "edited"));

  const saveDraft = async () => {
    if (isNew) {
      const d = await hr.create(def.kind, ctx.employee.id, data);
      await draft.discard();
      nav(`/hr-documents/${d.document.id}`, { replace: true });
    } else {
      await hr.save(data);
      await draft.discard();
    }
  };
  const finalise = async () => {
    setProblems([]);
    try {
      if (isNew) {
        const d = await hr.create(def.kind, ctx.employee.id, data);
        await draft.discard();
        nav(`/hr-documents/${d.document.id}`, { replace: true });
        toast("Saved as a draft. Check it and finalise from here.");
        return;
      }
      await hr.save(data);
      await hr.finalise();
      await draft.discard();
    } catch (e) {
      const msg = (e as Error).message;
      setProblems(msg.split(/;\s*/).filter(Boolean));
      throw e;
    }
  };

  return (
    <Page>
      <div className="row-between" style={{ alignItems: "flex-start" }}>
        <div>
          <h1 style={{ fontSize: 24 }}>{isNew ? def.label : doc!.document.title}</h1>
          <div className="dim">
            <Link to={`/team/${ctx.employee.id}`}>{ctx.employee.name}</Link> · {ctx.employee.job_title || "no position"}
            {doc ? ` · version ${doc.document.version}` : ""}
            {doc?.document.revisionReason ? ` · revised: ${doc.document.revisionReason}` : ""}
          </div>
        </div>
      </div>

      <DocumentActions
        status={status}
        version={doc?.document.version}
        canEdit={isNew ? can("team.edit") : !!doc?.can.edit || !!doc?.can.revise}
        busy={hr.busy as never}
        draftStatus={editable ? <DraftStatus draft={draft} onDiscard={() => void draft.discard()} /> : undefined}
        onSaveDraft={editable ? saveDraft : undefined}
        onPreview={editable ? async () => setPreview((await previewUnsaved(def.kind, ctx.employee.id, data)).url) : undefined}
        onView={doc && !editable ? () => setViewing(true) : undefined}
        extra={corrected ? <BeforeAfterButton type="form" id={doc!.document.id} /> : undefined}
        onFinalise={!isNew && doc?.can.finalise ? finalise : isNew ? finalise : undefined}
        finaliseBlocked={doc?.can.finaliseBlocked ?? null}
        canVoid={!!doc?.can.void}
        onRevise={doc?.can.revise ? (reason) => hr.revise(reason).then((d: HrDocDetail<Data>) => nav(`/hr-documents/${d.document.id}`)) : undefined}
        onVoid={doc?.can.void ? (reason) => hr.voidDoc(reason) : undefined}
        // an older version's files may have been deleted from the personnel file: only those still there
        downloads={
          doc && doc.document.status !== "draft" && (doc.document.files?.docx || doc.document.files?.pdf)
            ? { ...(doc.document.files.docx ? { docx: hrDocFileUrl(doc.document.id, "docx") } : {}), ...(doc.document.files.pdf ? { pdf: hrDocFileUrl(doc.document.id, "pdf") } : {}) }
            : undefined
        }
        finaliseNote={<>The Word and PDF files go on {ctx.employee.name}'s personnel file.</>}
      />
      {problems.length > 0 && (
        <div className="callout t-bad">
          <b>Before finalising:</b>
          <ul style={{ margin: "6px 0 0 18px" }}>
            {problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-side">
        <div className="card card-pad stack">
          <div className="grid grid-2">
            {def.fields.map((f) => (
              <FieldView key={f.key} f={f} data={data} set={set} editable={editable} ctx={ctx} lists={lists} />
            ))}
          </div>
        </div>
        <SidePanel def={def} ctx={ctx} data={data} set={set} editable={editable} doc={doc} meName={me?.name ?? ""} />
      </div>
      {preview && (
        <DocViewer
          pdf={preview}
          title={`Preview — ${def.label}`}
          downloads={[{ label: "Download PDF", href: `${preview}${preview.includes("?") ? "&" : "?"}download=1` }]}
          onClose={() => setPreview(null)}
        />
      )}
      {viewing && doc && (
        <DocViewer
          title={`${doc.document.title} · v${doc.document.version}`}
          pdf={hrDocFileUrl(doc.document.id, "pdf", true)}
          downloads={doc.document.status === "draft" ? [] : [
            ...(doc.document.files?.docx ? [{ label: "Download Word", href: hrDocFileUrl(doc.document.id, "docx") }] : []),
            ...(doc.document.files?.pdf ? [{ label: "Download PDF", href: hrDocFileUrl(doc.document.id, "pdf") }] : []),
          ]}
          onClose={() => setViewing(false)}
        />
      )}
    </Page>
  );
}

function FieldView({ f, data, set, editable, ctx, lists }: { f: FormField; data: Data; set: (k: string, v: unknown) => void; editable: boolean; ctx: Context; lists: StaffSuggestions }) {
  const v = data[f.key];
  const wide = !f.half && f.type !== "text" && f.type !== "date" && f.type !== "select";
  const style = wide || f.type === "long" || f.type === "duties" || f.type === "ratings" || f.type === "notice" || f.type === "people" || f.type === "signatory" ? { gridColumn: "1 / -1" } : undefined;
  const label = f.required ? `${f.label} *` : f.label;
  switch (f.type) {
    case "text": {
      // a position or a manager: chosen from those in use, or a new one typed
      const options = f.prefill === "job_title" ? lists.titles : f.prefill === "manager" ? lists.managers : null;
      if (options && editable)
        return (
          <Field label={label} hint={f.hint}>
            <PickOrType label={`New ${f.label.toLowerCase()}`} value={String(v ?? "")} options={options} maxLength={f.max ?? 300} onChange={(x) => set(f.key, x)} />
          </Field>
        );
      return (
        <Field label={label} hint={f.hint}>
          <input
            className="input"
            value={String(v ?? "")}
            maxLength={f.max ?? 300}
            disabled={!editable}
            onChange={(e) => set(f.key, e.target.value)}
          />
        </Field>
      );
    }
    case "date":
      return (
        <Field label={label} hint={f.hint}>
          <input className="input" type="date" value={String(v ?? "")} disabled={!editable} onChange={(e) => set(f.key, e.target.value)} />
        </Field>
      );
    case "select":
      return (
        <div className="stack" style={{ gap: 6 }}>
          <Field label={label} hint={f.hint}>
            <select className="select" value={String(v ?? "")} disabled={!editable} onChange={(e) => set(f.key, e.target.value)}>
              <option value="">Choose…</option>
              {f.options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
              {f.other && <option value="Other">Other — specify</option>}
            </select>
          </Field>
          {v === "Other" && (
            <input className="input" aria-label={`${f.label}: other`} placeholder="Specify" value={String(data[`${f.key}Other`] ?? "")} disabled={!editable} onChange={(e) => set(`${f.key}Other`, e.target.value)} />
          )}
        </div>
      );
    case "long":
      return (
        <div style={style}>
          <LongTextField label={label} hint={f.hint} value={String(v ?? "")} onChange={(t) => set(f.key, t)} maxLength={f.max ?? 20000} disabled={!editable} minRows={3} />
        </div>
      );
    case "signatory":
      return (
        <div style={style}>
          <SignatoryPicker label={f.label} hint={f.hint} value={(v as number | null) ?? null} onChange={(id) => set(f.key, id)} disabled={!editable} required={f.required} />
        </div>
      );
    case "notice":
      return (
        <div style={style}>
          <div className="label">{f.label}</div>
          <div className="callout t-info">{f.text}</div>
        </div>
      );
    case "people":
      return (
        <div style={style}>
          <PeopleField label={label} value={(v as Person[]) ?? []} onChange={(p) => set(f.key, p)} editable={editable} />
        </div>
      );
    case "duties":
      return (
        <div style={style}>
          <DutiesEditor label={label} value={(v as DutySection[]) ?? []} onChange={(s) => set(f.key, s)} editable={editable} />
        </div>
      );
    case "ratings":
      return (
        <div style={style}>
          <RatingsEditor label={label} value={(v as Rating[]) ?? []} onChange={(r) => set(f.key, r)} editable={editable} current={ctx.currentDuties} />
        </div>
      );
  }
}

/** Duties in titled sections: add, edit, remove and reorder; paste several lines to add them at once. */
function DutiesEditor({ label, value, onChange, editable }: { label: string; value: DutySection[]; onChange: (s: DutySection[]) => void; editable: boolean }) {
  const duties = value.length ? value : [{ title: "", items: [""] }];
  const update = (i: number, s: DutySection) => onChange(duties.map((x, j) => (j === i ? s : x)));
  const move = (i: number, d: number) => {
    const out = [...duties];
    const [x] = out.splice(i, 1);
    out.splice(Math.max(0, Math.min(out.length, i + d)), 0, x!);
    onChange(out);
  };
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="label">{label}</div>
      {duties.map((s, i) => {
        const text = s.items.join("\n");
        return (
          <div key={i} className="card card-pad stack" style={{ gap: 6 }}>
            <div className="row-between" style={{ flexWrap: "nowrap" }}>
              <b>Duty {i + 1}</b>
              {editable && (
                <div className="row" style={{ gap: 2, flexWrap: "nowrap" }}>
                  <button type="button" className="icon-btn" aria-label="Move duty up" disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp size={14} />
                  </button>
                  <button type="button" className="icon-btn" aria-label="Move duty down" disabled={i === duties.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown size={14} />
                  </button>
                  <button type="button" className="icon-btn" aria-label="Remove duty" onClick={() => onChange(duties.filter((_, j) => j !== i))}>
                    <Trash2 size={14} />
                  </button>
                </div>
              )}
            </div>
            <input
              className="input"
              aria-label={`Duty ${i + 1} title`}
              placeholder="Duty title, e.g. Cash Management and Deposit Control"
              value={s.title}
              disabled={!editable}
              style={{ fontWeight: 600 }}
              onChange={(e) => update(i, { ...s, title: e.target.value })}
              onPaste={(e) => {
                // a pasted list becomes one duty per line
                const lines = e.clipboardData.getData("text").split(/\r?\n/).map((l) => l.replace(/^[\s•*\-–\d.)]+/, "").trim()).filter(Boolean);
                if (lines.length < 2 || s.title.trim() || text.trim()) return;
                e.preventDefault();
                onChange([...duties.slice(0, i), ...lines.map((l) => ({ title: l, items: [] })), ...duties.slice(i + 1)]);
              }}
            />
            <textarea
              className="textarea area-text"
              aria-label={`Duty ${i + 1}: what it involves`}
              placeholder="What it involves (optional)"
              rows={Math.min(6, Math.max(1, Math.ceil(text.length / 90)))}
              value={text}
              disabled={!editable}
              onChange={(e) => update(i, { ...s, items: e.target.value ? e.target.value.split("\n") : [] })}
            />
          </div>
        );
      })}
      {editable && (
        <button type="button" className="btn btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => onChange([...duties, { title: "", items: [] }])}>
          <ListPlus size={14} /> Add a duty
        </button>
      )}
      {editable && <div className="dim">Paste a list to add one duty per line.</div>}
    </div>
  );
}

/** A rating and comment per responsibility from the current Duties & Responsibilities (spec §23). */
function RatingsEditor({ label, value, onChange, editable, current }: { label: string; value: Rating[]; onChange: (r: Rating[]) => void; editable: boolean; current: DutySection[] }) {
  const update = (i: number, r: Rating) => onChange(value.map((x, j) => (j === i ? r : x)));
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row-between">
        <div className="label">{label}</div>
        {editable && current.length > 0 && (
          <button type="button" className="btn btn-sm" onClick={() => onChange(dutyAreas(current).map((area) => value.find((r) => r.area === area) ?? { area, rating: null, comment: "" }))}>
            Use the current duties
          </button>
        )}
      </div>
      {!value.length && <div className="dim">No Duties & Responsibilities on file yet.</div>}
      {value.map((r, i) => (
        <div key={i} className="card card-pad stack" style={{ gap: 6 }}>
          <div className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
            <textarea className="textarea area-text" rows={1} value={r.area} aria-label={`Area ${i + 1}`} disabled={!editable} onChange={(e) => update(i, { ...r, area: e.target.value })} />
            {editable && (
              <button type="button" className="icon-btn" aria-label="Don't review this area" onClick={() => onChange(value.filter((_, j) => j !== i))}>
                <Trash2 size={14} />
              </button>
            )}
          </div>
          <div className="grid grid-2">
            <select className="select" aria-label="Rating" value={r.rating ?? ""} disabled={!editable} onChange={(e) => update(i, { ...r, rating: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Rating…</option>
              {RATING_LABELS.map((l, n) => (
                <option key={l} value={n + 1}>
                  {l}
                </option>
              ))}
            </select>
            <input className="input" aria-label="Comment" placeholder="Comment" value={r.comment} disabled={!editable} onChange={(e) => update(i, { ...r, comment: e.target.value })} />
          </div>
        </div>
      ))}
      {editable && (
        <button type="button" className="btn btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => onChange([...value, { area: "", rating: null, comment: "" }])}>
          <Plus size={14} /> Add an area
        </button>
      )}
    </div>
  );
}

/** Employees picked from the list, plus anyone else typed in (spec §22 "People involved"). */
function PeopleField({ label, value, onChange, editable }: { label: string; value: Person[]; onChange: (p: Person[]) => void; editable: boolean }) {
  const { data } = useLoad(() => api.get<{ employees: { id: number; first_name: string; last_name: string; status: string }[] }>("/api/employees?status=all"), []);
  const [other, setOther] = useState("");
  const add = (p: Person) => !value.some((x) => (p.employeeId ? x.employeeId === p.employeeId : x.name.toLowerCase() === p.name.toLowerCase())) && onChange([...value, p]);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="label">{label}</div>
      <div className="row" style={{ gap: 6 }}>
        {value.map((p, i) => (
          <span key={i} className="chip">
            {p.name}
            {editable && (
              <button type="button" className="chip-x" aria-label={`Remove ${p.name}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
                ×
              </button>
            )}
          </span>
        ))}
        {!value.length && <span className="dim">Nobody added yet.</span>}
      </div>
      {editable && (
        <div className="grid grid-2">
          <select
            className="select"
            aria-label="Add an employee"
            value=""
            onChange={(e) => {
              const emp = data?.employees.find((x) => x.id === Number(e.target.value));
              if (emp) add({ employeeId: emp.id, name: `${emp.first_name} ${emp.last_name}` });
            }}
          >
            <option value="">Add an employee…</option>
            {data?.employees
              .filter((x) => x.status !== "left")
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.first_name} {x.last_name}
                </option>
              ))}
          </select>
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <input className="input" placeholder="Someone else (name)" value={other} onChange={(e) => setOther(e.target.value)} />
            <button
              type="button"
              className="btn"
              disabled={!other.trim()}
              onClick={() => {
                add({ employeeId: null, name: other.trim() });
                setOther("");
              }}
            >
              Add
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SidePanel({ def, ctx, data, set, editable, doc, meName }: { def: FormDef; ctx: Context; data: Data; set: (k: string, v: unknown) => void; editable: boolean; doc: HrDocDetail<Data> | null; meName: string }) {
  const nav = useNavigate();
  const toast = useToast();
  const cfg = useAppConfig();
  const [role, setRole] = useState(ctx.suggestedRole ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<{ sections: DutySection[]; notes: string[] } | null>(null);
  const discipline = def.group === "Discipline";
  const sections = (data.sections as DutySection[] | undefined) ?? [];

  const fromTemplate = async () => {
    if (!role) return toast("Choose the role first.", true);
    setBusy("template");
    try {
      const t = await api.get<{ sections: DutySection[]; status: string }>(`/api/hr-forms/duties-template/${role}`);
      set("sections", t.sections);
      toast(t.status === "draft" ? "Filled from the role's template. It's a starting point: edit it to fit this person." : "Filled from the role's template");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const suggest = async () => {
    setBusy("ai");
    try {
      setSuggestion(await api.post<{ sections: DutySection[]; notes: string[] }>("/api/hr-forms/duties-suggest", { position: String(data.position ?? ""), department: String(data.department ?? ""), sections }));
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  // a last day still ahead is notice, not "left": leaving ends the contract and Academy access at once
  const lastDay = data.terminationDate ? String(data.terminationDate) : null;
  const stillWorking = !!lastDay && lastDay > saToday();
  const updateEmployee = async () => {
    setBusy("employee");
    try {
      await api.post(`/api/employees/${ctx.employee.id}/end`, { status: stillWorking ? "notice" : "left", endDate: lastDay, reason: String(data.category ?? "").slice(0, 300) });
      toast(stillWorking ? `Serving notice until ${fmtDate(lastDay)}` : "Marked as left");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="stack">
      {def.kind === "duties_responsibilities" && editable && (
        <div className="card card-pad stack" style={{ gap: 8 }}>
          <h3>Start from the role</h3>
          <Field label="Role template">
            <select className="select" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="">Choose…</option>
              {ctx.roles.map((r) => (
                <option key={r.slug} value={r.slug}>
                  {r.title}
                </option>
              ))}
            </select>
          </Field>
          <button type="button" className="btn" disabled={!!busy} onClick={fromTemplate}>
            {busy === "template" ? "Filling…" : sections.some((s) => s.title.trim() || s.items.some((i) => i.trim())) ? "Replace with the template" : "Fill from the template"}
          </button>
          {cfg?.aiEnabled && (
            <button type="button" className="btn btn-soft" disabled={!!busy || !sections.length} onClick={suggest}>
              <Sparkles size={15} /> {busy === "ai" ? "Thinking…" : "Suggest improvements"}
            </button>
          )}
          {suggestion && (
            <div className="callout t-info stack" style={{ gap: 6 }}>
              <b>Suggested wording</b>
              <ol style={{ margin: "0 0 0 18px", display: "grid", gap: 6 }}>
                {suggestion.sections.map((s, i) => (
                  <li key={i}>
                    <b>{s.title}</b>
                    {s.items.length > 0 && <div>{s.items.join(" ")}</div>}
                  </li>
                ))}
              </ol>
              {suggestion.notes.length > 0 && <div className="dim">{suggestion.notes.join(" ")}</div>}
              <div className="row">
                <button type="button" className="btn btn-sm btn-primary" onClick={() => (set("sections", suggestion.sections), setSuggestion(null))}>
                  Use these (you can still edit)
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setSuggestion(null)}>
                  Keep mine
                </button>
              </div>
            </div>
          )}
          {ctx.currentDutiesFrom && <div className="dim">The current final version is “{ctx.currentDutiesFrom.title}” ({fmtDate(ctx.currentDutiesFrom.finalisedAt)}).</div>}
        </div>
      )}
      {def.kind === "performance_review" && (
        <div className="card card-pad stack" style={{ gap: 6 }}>
          <h3>Review cycle</h3>
          {ctx.lastReview ? (
            <div>
              Last review finalised {fmtDate(ctx.lastReview.finalisedAt)}
              {ctx.lastReview.nextReview ? `; next was due ${fmtDate(ctx.lastReview.nextReview)}` : ""}.
            </div>
          ) : (
            <div>No earlier review on file.</div>
          )}
          {!ctx.currentDuties.length && <div className="callout t-warn">Finalise their Duties & Responsibilities first.</div>}
        </div>
      )}
      {discipline && (
        <div className="card card-pad stack" style={{ gap: 6 }}>
          <h3>Earlier warnings and disciplinary documents</h3>
          {ctx.warnings.length ? (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {ctx.warnings.map((w) => (
                <li key={w.id}>
                  <Link to={`/hr-documents/${w.id}`}>{w.title}</Link> <span className="dim">{w.finalised_at ? fmtDate(w.finalised_at) : ""}{w.status === "superseded" ? " · replaced by a newer version" : ""}</span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="dim">None on file.</div>
          )}
          <div className="dim">LRA Sch. 8: the employee must have heard the concern and had a chance to respond.</div>
        </div>
      )}
      {def.kind === "termination" && doc?.document.status === "final" && (
        <div className="card card-pad stack" style={{ gap: 6 }}>
          <h3>The employee file</h3>
          <button type="button" className="btn" disabled={!!busy} onClick={updateEmployee}>
            <UserX size={15} />{" "}
            {busy === "employee"
              ? "Updating…"
              : stillWorking
                ? `Mark as serving notice, last day ${fmtDate(lastDay)}`
                : `Mark as left${lastDay ? ` on ${fmtDate(lastDay)}` : ""}`}
          </button>
        </div>
      )}
      {/* decided that employment ends: one step to record it (the owner, 23 Nov 2026) */}
      {doc?.document.status === "final" &&
        ((def.kind === "probation_review" && data.outcome === "Not confirmed: employment ends") || (def.kind === "disciplinary_outcome" && data.outcome === "Dismissal")) && (
          <div className="card card-pad row-between" style={{ gap: 10 }} data-testid="end-employment">
            <b>{ctx.employee.name} is still on file as working.</b>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                nav(`/team/${ctx.employee.id}?end=1&why=${def.kind === "probation_review" ? "probation" : "dismissal"}${typeof data.dismissalDate === "string" && data.dismissalDate ? `&date=${data.dismissalDate}` : ""}`)
              }
            >
              <UserX size={15} /> End employment
            </button>
          </div>
        )}
      {/* confirmed: the contract pack (the owner, 23 Nov 2026: "Details now, contract later") */}
      {doc?.document.status === "final" && def.kind === "probation_review" && data.outcome === "Confirmed in the position" && (
        <div className="card card-pad row-between" style={{ gap: 10 }} data-testid="contract-pack">
          <b>Probation confirmed.</b>
          <button type="button" className="btn btn-primary" onClick={() => void startContractPack(ctx.employee.id, nav, toast)}>
            <FileSignature size={15} /> Send the contract pack
          </button>
        </div>
      )}
      {doc && doc.versions.length > 1 && (
        <div className="card card-pad stack" style={{ gap: 4 }}>
          <h3>Versions</h3>
          {doc.versions.map((v) => (
            <div key={v.id}>
              {v.id === doc.document.id ? <b>v{v.version} (this one)</b> : <Link to={`/hr-documents/${v.id}`}>v{v.version}</Link>} <span className="dim">· {v.status}</span>
            </div>
          ))}
        </div>
      )}
      <div className="dim" style={{ padding: "0 4px" }}>
        Only the chosen signatory can finalise.
      </div>
    </div>
  );
}

