import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Check, Download, Eye, FileDown, FilePlus2, FileText, Lock, PenLine, ScrollText, Search, Send, Upload, Users } from "lucide-react";
import { SendForSigning } from "../components/SendForSigning";
import { ContractChoiceModal, type ContractNow } from "../components/ContractChoice";
import {
  CONTRACT_ACTIONS,
  CONTRACT_STATUSES,
  MASK,
  contractStatusInfo,
  isCurrentContract,
  placeholderLabel,
  placeholderRestriction,
  type ContractStatus,
} from "@shared/team";
import { ApiError, api, downloadFile, fmtDate, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { Badge, Empty, Field, Loading, Modal, PageHead, useLoad, useToast } from "../ui";
import "../styles/contracts.css";
import { useUnsavedChanges } from "../unsaved";
import { BeforeAfterButton, DocViewer, SignatoryPicker, viewable } from "../docs";
import { LockedField, useProtected } from "../components/Protected";
import { saToday } from "@shared/sa-time";

// ---------------------------------------------------------------- shared bits

export function ContractStatusBadge({ status }: { status: string }) {
  const s = contractStatusInfo(status);
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/** One change, old → new. Hidden values show a lock instead of the value. */
export function ChangeLine({ label, old, now, hidden }: { label: string; old: string | null; now: string | null; hidden?: boolean }) {
  const show = (v: string | null, cls: string) =>
    v === null ? (
      <span className="ct-blank">blank</span>
    ) : hidden && v === MASK ? (
      <span className="ct-lock">
        <Lock size={12} /> restricted
      </span>
    ) : (
      <span className={cls}>{v}</span>
    );
  return (
    <div className="ct-change">
      <span className="lbl">{label}:</span>
      {show(old, "ct-old")}
      <span className="arrow" aria-label="changed to">
        →
      </span>
      {show(now, "ct-new")}
    </div>
  );
}

/** A changed value as people read it: the contract's own dates in the usual date format. */
function shownValue(ch: { field: string; meta?: boolean }, v: string | null) {
  return ch.meta && ch.field === "effective_date" && v && v !== MASK ? fmtDate(v) : v;
}

type Tpl = { id: number; key: string; title: string; description: string; placeholders: string[]; kind: "contract" | "letter" };
type EmpOpt = { id: number; first_name: string; last_name: string; employee_no: string; status: string };

const STEPS: ContractStatus[] = ["draft", "sent", "signed", "active"];

function Steps({ status }: { status: string }) {
  const idx = STEPS.indexOf(status as ContractStatus);
  const off = idx < 0;
  return (
    <ol className={`ct-steps${off ? " off" : ""}`} aria-label="Contract progress">
      {STEPS.map((s, i) => {
        const state = off ? (status === "superseded" ? "done" : "") : i < idx ? "done" : i === idx ? "now" : "";
        return (
          <li key={s} className={state} aria-current={state === "now" ? "step" : undefined}>
            <span className="dot">{state === "done" ? <Check size={13} strokeWidth={3} /> : i + 1}</span>
            {contractStatusInfo(s).label}
          </li>
        );
      })}
    </ol>
  );
}

/** The next step in plain words, for each status. */
const NEXT: Record<string, string> = {
  draft: "Check the details and save. Then mark it as sent, or as signed if it was signed on the spot. The Word document is filed when it leaves draft.",
  sent: "Waiting for the signature. When it comes back signed, mark it as signed and upload the signed copy.",
  signed: "Make it active from the date it comes into force. Any contract in force now is then marked superseded.",
  active: "This is the contract in force. To change anything, choose Edit: a new draft version is made and this one stays as it is.",
  superseded: "A newer version replaced this one. It is kept as a record of what applied before.",
  cancelled: "Cancelled. It never came into force and is kept only as a record.",
  ended: "If they're back at work, set the employee file back to Active: it returns to what it was.",
};

// ---------------------------------------------------------------- register

type ListRow = {
  id: number;
  employee_id: number;
  template_key: string | null;
  title: string;
  status: string;
  version: number;
  effective_date: string | null;
  document_id: number | null;
  signed_document_id: number | null;
  updated_at: string;
  first_name: string;
  last_name: string;
  employee_no: string;
  employee_status: string;
  employee_end_date: string | null;
  job_title: string | null;
  has_newer: boolean;
};
type View = "current" | "upcoming" | "completed" | "former" | "all";
type ListData = { contracts: ListRow[]; counts: Record<string, number>; views: Record<View, number>; view: View; missing: { id: number; first_name: string; last_name: string; employee_no: string }[] };
/** The register's views (the owner, 21 Nov 2026): current employees first; people who have left in their own archive. */
const VIEWS: { id: View; label: string }[] = [
  { id: "current", label: "Current" },
  { id: "upcoming", label: "Upcoming" },
  { id: "completed", label: "Completed" },
  { id: "former", label: "Former employees" },
  { id: "all", label: "All" },
];

export function Contracts() {
  const nav = useNavigate();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const view = (params.get("view") as View | null) ?? "current";
  const employee = params.get("employee") ?? "";
  const template = params.get("template") ?? "";
  const [q, setQ] = useState(params.get("q") ?? "");
  const [query, setQuery] = useState(q);
  const [add, setAdd] = useState<number | "new" | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data, error } = useLoad(
    () =>
      api.get<ListData>(
        `/api/contracts?view=${view}&status=${encodeURIComponent(status)}&employee=${encodeURIComponent(employee)}&template=${encodeURIComponent(template)}&q=${encodeURIComponent(query)}`,
      ),
    [view, status, employee, template, query],
  );
  const { data: tpls } = useLoad(() => api.get<{ templates: Tpl[] }>("/api/templates"), []);
  const { data: emps } = useLoad(() => api.get<{ employees: EmpOpt[] }>("/api/employees?status=all"), []);
  const setFilter = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  const counts = data?.counts ?? {};
  const total = Object.values(counts).reduce((s, n) => s + n, 0);
  const open = (counts.draft ?? 0) + (counts.sent ?? 0) + (counts.signed ?? 0);
  const filtered = !!(status || employee || template || query);

  return (
    <div className="content">
      <PageHead
        title="Contracts"
        sub="Each employee's contract, every version, and the signed copy."
        actions={
          can("team.edit") && (
            <button className="btn btn-primary" onClick={() => setAdd("new")}>
              <FilePlus2 size={16} /> New contract
            </button>
          )
        }
      />

      {!!data?.missing.length && can("team.edit") && (
        <div className="callout t-warn" style={{ marginBottom: 16 }}>
          <b>
            {data.missing.length === 1 ? "1 current employee has" : `${data.missing.length} current employees have`} no contract in force or being prepared
          </b>
          <div className="ct-missing">
            {data.missing.slice(0, 12).map((m) => (
              <button key={m.id} className="btn btn-sm" onClick={() => setAdd(m.id)} title={`Create a contract for ${m.first_name} ${m.last_name}`}>
                <FilePlus2 size={13} /> {m.first_name} {m.last_name}
              </button>
            ))}
            {data.missing.length > 12 && <span className="dim">and {data.missing.length - 12} more</span>}
          </div>
        </div>
      )}

      <div className="card">
        <div className="seg ct-views" role="tablist" aria-label="Which contracts" data-testid="ct-views">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              role="tab"
              aria-selected={view === v.id}
              aria-pressed={view === v.id}
              onClick={() => {
                const n = new URLSearchParams(params);
                if (v.id === "current") n.delete("view");
                else n.set("view", v.id);
                // a status chosen in another view may not exist here
                n.delete("status");
                setParams(n, { replace: true });
              }}
            >
              {v.label}
              {data?.views ? ` (${data.views[v.id]})` : ""}
            </button>
          ))}
        </div>
        <div className="ct-filters">
          <div className="search">
            <Search size={16} />
            <input className="input" placeholder="Search employee or contract" aria-label="Search employee or contract" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="select" aria-label="Status" value={status} onChange={(e) => setFilter("status", e.target.value)}>
            <option value="">Any status ({total})</option>
            <option value="open">In progress: draft, sent, signed ({open})</option>
            {CONTRACT_STATUSES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} ({counts[s.id] ?? 0})
              </option>
            ))}
          </select>
          <select className="select" aria-label="Employee" value={employee} onChange={(e) => setFilter("employee", e.target.value)}>
            <option value="">All employees</option>
            {emps?.employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.first_name} {e.last_name}
                {e.status === "left" ? " (former)" : ""}
              </option>
            ))}
          </select>
          <select className="select" aria-label="Template" value={template} onChange={(e) => setFilter("template", e.target.value)}>
            <option value="">All templates</option>
            {tpls?.templates.map((t) => (
              <option key={t.key} value={t.key}>
                {t.title}
              </option>
            ))}
            <option value="none">No template (uploaded)</option>
          </select>
        </div>
        {error ? (
          <div className="card-body">
            <div className="callout t-bad">{error}</div>
          </div>
        ) : !data ? (
          <Loading />
        ) : !data.contracts.length ? (
          filtered ? (
            <Empty icon={<ScrollText size={34} />} title="No contracts match" />
          ) : view !== "current" ? (
            <Empty icon={<ScrollText size={34} />} title={view === "former" ? "No former employees' contracts" : "None here"} />
          ) : (
            <Empty icon={<ScrollText size={34} />} title="No contracts yet">
              For current staff, choose <b>New contract</b>.
            </Empty>
          )
        ) : (
          <table className="tbl stackable">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Contract</th>
                <th>Status</th>
                <th>In force from</th>
                <th>Last change</th>
              </tr>
            </thead>
            <tbody>
              {data.contracts.map((c) => (
                <tr key={c.id} className="clickable" onClick={() => nav(`/contracts/${c.id}`)}>
                  <td className="primary" data-label="Employee">
                    <Link to={`/contracts/${c.id}`} onClick={(e) => e.stopPropagation()} style={{ color: "inherit", textDecoration: "none" }}>
                      <b>
                        {c.first_name} {c.last_name}
                      </b>
                    </Link>
                    <div className="dim">
                      {c.employee_no}
                      {c.employee_status === "left" ? ` · left${c.employee_end_date ? ` ${fmtDate(c.employee_end_date)}` : ""}` : c.job_title ? ` · ${c.job_title}` : ""}
                    </div>
                  </td>
                  <td data-label="Contract">
                    {c.title} <span className="dim">v{c.version}</span>
                    {c.has_newer && c.status !== "superseded" && <div className="dim">newer version started</div>}
                  </td>
                  <td data-label="Status">
                    <ContractStatusBadge status={c.status} />
                  </td>
                  <td data-label="In force from">{c.effective_date ? fmtDate(c.effective_date) : <span className="dim">—</span>}</td>
                  <td data-label="Last change">{fmtDate(c.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {add !== null && (
        <NewContractModal employeeId={typeof add === "number" ? add : undefined} onClose={() => setAdd(null)} onCreated={(id) => nav(`/contracts/${id}`)} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- new contract

/** Start a contract for an employee: from a Word template (prefilled from their file), or to hold an existing signed contract. */
export function NewContractModal({ employeeId, onClose, onCreated }: { employeeId?: number; onClose: () => void; onCreated: (id: number) => void }) {
  const toast = useToast();
  const { data: tpls } = useLoad(() => api.get<{ templates: Tpl[] }>("/api/templates"), []);
  const { data: emps } = useLoad(() => api.get<{ employees: EmpOpt[] }>("/api/employees?status=all"), []);
  const [emp, setEmp] = useState<number | "">(employeeId ?? "");
  const [key, setKey] = useState<string>("");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rep, setRep] = useState<number | null>(null);
  // the employee already has a contract: Update it or make its next version, never a second contract (22 Nov 2026)
  const { data: now } = useLoad(
    () => (emp ? api.get<{ current: ContractNow | null; nextVersion?: number }>(`/api/employees/${emp}/contract-now`) : Promise.resolve({ current: null })),
    [emp],
  );
  const [refused, setRefused] = useState<ContractNow | null>(null);
  const templates = (tpls?.templates ?? []).filter((t) => t.kind === "contract");
  const others = (tpls?.templates ?? []).filter((t) => t.kind !== "contract");
  useEffect(() => {
    if (!key && tpls) setKey(templates[0]?.key ?? "none");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tpls]);
  const upload = key === "none";
  const submit = async () => {
    setError(null);
    if (!emp) return setError("Choose the employee.");
    if (upload && !title.trim()) return setError("Give the contract a title, for example “Contract of Employment (2024)”.");
    setBusy(true);
    try {
      const r = await api.post<{ id: number; existed?: boolean }>("/api/contracts", {
        employeeId: emp,
        templateKey: upload ? null : key,
        title: upload ? title.trim() : undefined,
        representativeId: upload ? null : rep,
      });
      if (upload && file) {
        const fd = new FormData();
        fd.append("status", "signed");
        fd.append("note", "Existing signed contract uploaded");
        fd.append("file", file);
        try {
          await api.post(`/api/contracts/${r.id}/status`, fd);
        } catch (e) {
          toast(`The contract was created, but the signed copy wasn't saved: ${(e as Error).message}`, true);
        }
      }
      toast(upload ? "Contract recorded" : r.existed ? "Opened the draft already there" : "Draft created from the employee file");
      onCreated(r.id);
    } catch (e) {
      const cur = e instanceof ApiError ? (e.data?.current as ContractNow | undefined) : undefined;
      if (cur) setRefused(cur);
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const empName = emps?.employees.find((e) => e.id === emp);
  const current = refused ?? now?.current ?? null;
  if (current)
    return (
      <ContractChoiceModal
        current={current}
        nextVersion={now?.nextVersion ?? current.version + 1}
        name={empName ? `${empName.first_name} ${empName.last_name}` : undefined}
        onClose={employeeId ? onClose : () => (setEmp(""), setRefused(null))}
        onDone={onCreated}
      />
    );
  return (
    <Modal
      title="New contract"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !tpls}>
            {busy ? "Creating…" : upload ? "Record contract" : "Create draft"}
          </button>
        </>
      }
    >
      <div className="stack">
        {employeeId ? (
          <div>
            <div className="label">Employee</div>
            <b>{empName ? `${empName.first_name} ${empName.last_name}` : "…"}</b>
          </div>
        ) : (
          <Field label="Employee">
            <select className="select" value={emp} onChange={(e) => setEmp(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Choose…</option>
              {emps?.employees
                .filter((e) => e.status !== "left")
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.first_name} {e.last_name} · {e.employee_no}
                  </option>
                ))}
            </select>
          </Field>
        )}
        <Field label="Start from">
          <select className="select" value={key} onChange={(e) => setKey(e.target.value)}>
            {templates.map((t) => (
              <option key={t.key} value={t.key}>
                {t.title} (Word template)
              </option>
            ))}
            {others.length > 0 && (
              <optgroup label="Letters">
                {others.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.title}
                  </option>
                ))}
              </optgroup>
            )}
            <option value="none">An existing contract: upload the signed copy</option>
          </select>
        </Field>
        {!upload && (
          <SignatoryPicker label="Signs for Puriflow" hint="can be changed in the draft" value={rep} onChange={(id) => setRep(id)} />
        )}
        {upload ? (
          <>
            <Field label="Title">
              <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Contract of Employment (signed 2023)" />
            </Field>
            <Field label="Signed copy" hint="PDF, Word or photo, up to 10 MB">
              <input className="input" type="file" accept=".pdf,.doc,.docx,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </Field>
          </>
        ) : (
          <div className="callout t-info">Filled in from the employee file. You can change anything before sending.</div>
        )}
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- one contract

type Change = { field: string; label: string; old: string | null; new: string | null; hidden: boolean; meta?: boolean };
type DocInfo = { id: number; filename: string; mime: string; sensitive: boolean; uploaded_at: string; locked: boolean } | null;
type Detail = {
  contract: {
    id: number;
    employee_id: number;
    template_key: string | null;
    title: string;
    status: string;
    version: number;
    effective_date: string | null;
    notes: string | null;
    supersedes: number | null;
    created_at: string;
    updated_at: string;
    generated_at: string | null;
    representative_id?: number | null;
    employer_signed?: boolean;
  };
  employee: { id: number; first_name: string; last_name: string; employee_no: string; job_title: string | null; status: string; start_date: string | null };
  template: { key: string; title: string } | null;
  placeholders: string[];
  /** the signatory who signs for Puriflow; `mine` when that is the person signed in */
  representative: { id: number; name: string; designation: string; initials: string; active: boolean; mine: boolean } | null;
  /** fields filled from the representative and the employee's name, not typed */
  autoFields: string[];
  values: Record<string, string>;
  restricted: { sensitive: boolean; pay: boolean };
  documents: { generated: DocInfo; signed: DocInfo };
  staleDocument: boolean;
  fileDiffers: string[];
  /** the employee file's fields the contract can fill or correct (Update the file from the contract) */
  fileCanTake?: string[];
  versions: { id: number; status: string; version: number; title: string; effective_date: string | null; updated_at: string }[];
  latestId: number;
  next: ContractStatus[];
  events: { id: number; at: string; action: string; from_status: string | null; to_status: string | null; note: string | null; by_name: string | null; changes: Change[] | null }[];
  can: { edit: boolean; document: boolean; sensitive: boolean; pay: boolean };
};

const isDuty = (p: string) => /^Duty \d+$/.test(p);

/**
 * One duty per line, into the Duty 1…n fields. Keeps its own text, so a new line can be started at the end (it was
 * dropped straight away when the box was rebuilt from the fields, and no duty could be added: the owner, 1 Nov 2026).
 */
function DutiesField({ lines, onChange }: { lines: string[]; onChange: (lines: string[]) => void }) {
  const joined = lines.join("\n").replace(/\n+$/, "");
  const [text, setText] = useState(joined);
  // changed from outside (Undo changes, a reload): show that
  useEffect(() => {
    if (text.replace(/\n+$/, "") !== joined) setText(joined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined]);
  return (
    <textarea
      className="textarea"
      rows={7}
      value={text}
      onChange={(ev) => {
        const ls = ev.target.value.split("\n").slice(0, lines.length);
        setText(ls.join("\n"));
        onChange(ls);
      }}
    />
  );
}

type Form = { title: string; effectiveDate: string; notes: string; values: Record<string, string>; representativeId: number | null };
/** Same details (a value that is missing and one that is blank are the same). */
function sameForm(a: Form, b: Form) {
  if (a.title !== b.title || a.effectiveDate !== b.effectiveDate || a.notes !== b.notes || a.representativeId !== b.representativeId) return false;
  for (const k of new Set([...Object.keys(a.values), ...Object.keys(b.values)])) if ((a.values[k] ?? "") !== (b.values[k] ?? "")) return false;
  return true;
}

export function ContractDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { me: user } = useAuth();
  const { data, error, reload } = useLoad(() => api.get<Detail>(`/api/contracts/${id}`), [id]);
  // unlocked meanwhile: load again for the protected details, keeping whatever was typed (see the form below)
  const { unlocked } = useProtected();
  const wasUnlocked = useRef(unlocked);
  const keepEdits = useRef(false);
  useEffect(() => {
    const now = unlocked && !wasUnlocked.current;
    wasUnlocked.current = unlocked;
    if (now) {
      keepEdits.current = true;
      reload();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unlocked]);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [move, setMove] = useState<ContractStatus | null>(null);
  const [viewing, setViewing] = useState<"contract" | "signed" | null>(null);
  const [versionAsk, setVersionAsk] = useState(false);
  const [signedUpload, setSignedUpload] = useState(false);
  // sent to sign online with the rest of the new-employee pack (the owner, 10 Nov 2026: "the bulk send of documents for
  // signing i don't see that option anymore especially before sending a contract")
  const [toSign, setToSign] = useState(false);

  const original = useMemo<Form | null>(
    () =>
      data
        ? { title: data.contract.title, effectiveDate: data.contract.effective_date?.slice(0, 10) ?? "", notes: data.contract.notes ?? "", values: data.values, representativeId: data.contract.representative_id ?? null }
        : null,
    [data],
  );
  const lastOriginal = useRef<Form | null>(null);
  useEffect(() => {
    const before = lastOriginal.current;
    lastOriginal.current = original;
    setForm((f) => {
      if (!keepEdits.current || !f || !original) return original;
      keepEdits.current = false;
      const values = { ...f.values };
      // protected details now shown as they are on file, except ones typed before unlocking (the unlock had run out)
      for (const [k, v] of Object.entries(original.values)) if (placeholderRestriction(k) && (f.values[k] ?? "") === (before?.values[k] ?? "")) values[k] = v;
      return { ...f, values };
    });
  }, [original]);
  const dirty = !!form && !!original && !sameForm(form, original);

  // leaving with unsaved changes (a link, the menu, back, reload or closing the tab) asks first
  const guard = useUnsavedChanges(dirty, "the changes to this contract");

  if (error)
    return (
      <div className="content">
        <BackLink />
        <div className="callout t-bad">{error}</div>
      </div>
    );
  if (!data || !form) return <Loading />;
  const c = data.contract;
  const e = data.employee;
  const editable = c.status === "draft" && data.can.edit;
  const latest = data.latestId !== c.id ? data.versions.find((v) => v.id === data.latestId) : null;
  const restrictedField = (p: string) => {
    const r = placeholderRestriction(p);
    return (r === "sensitive" && data.restricted.sensitive) || (r === "pay" && data.restricted.pay);
  };

  const save = async () => {
    setBusy("save");
    try {
      const values: Record<string, string> = {};
      for (const [k, v] of Object.entries(form.values)) if (!restrictedField(k) && v !== (original!.values[k] ?? "")) values[k] = v;
      const r = await api.put<{ changed: number; addedToFile?: string[]; refusedByFile?: string[] }>(`/api/contracts/${c.id}`, {
        title: form.title.trim() || c.title,
        effectiveDate: form.effectiveDate || null,
        notes: form.notes,
        values,
        ...(form.representativeId !== (original!.representativeId ?? null) ? { representativeId: form.representativeId } : {}),
        expectedUpdatedAt: c.updated_at,
      });
      // what the contract says that the employee file didn't have yet went on the file too
      toast(
        [
          r.changed ? `Saved. ${r.changed} change${r.changed === 1 ? "" : "s"} recorded in the history.` : "Nothing had changed.",
          r.addedToFile?.length ? `Added to ${e.first_name}'s file: ${r.addedToFile.join(", ")}.` : "",
          r.refusedByFile?.length ? `Not added to the file: ${r.refusedByFile.join("; ")}` : "",
        ]
          .filter(Boolean)
          .join(" "),
        !!r.refusedByFile?.length,
      );
      reload();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  // the contract's details onto the employee file, where the file lacks them or has them differently
  const toFile = async () => {
    setBusy("to-file");
    try {
      const r = await api.post<{ addedToFile: string[]; refusedByFile: string[] }>(`/api/contracts/${c.id}/to-file`);
      toast(
        [r.addedToFile.length ? `${e.first_name}'s file updated: ${r.addedToFile.join(", ")}.` : "The file already has these.", r.refusedByFile.length ? `Not changed: ${r.refusedByFile.join("; ")}` : ""].filter(Boolean).join(" "),
        !!r.refusedByFile.length,
      );
      reload();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  const makeDocument = async () => {
    setBusy("doc");
    try {
      const r = await api.post<{ documentId: number; existed: boolean }>(`/api/contracts/${c.id}/document`);
      window.location.assign(`/api/documents/${r.documentId}/download`);
      toast(r.existed ? "Downloading the filed copy" : "Word document created and saved to the employee's documents");
      reload();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  const auto = new Set(data.autoFields ?? []);
  const fields = data.placeholders.filter((p) => !isDuty(p) && !auto.has(p));
  const duties = data.placeholders.filter(isDuty);
  const setValue = (k: string, v: string) => setForm({ ...form, values: { ...form.values, [k]: v } });
  const blankCount = data.template ? fields.filter((p) => !form.values[p]?.trim()).length : 0;
  const doc = data.documents.generated;
  const signed = data.documents.signed;
  // a signed copy on file is replaced only by a Director or the Senior Manager, with a reason
  const mayReplaceSigned = user?.role === "senior_manager" || user?.role === "director";
  // signed before the employee left: the signed copy can still be filed
  const wasSigned =
    c.status === "signed" ||
    c.status === "active" ||
    (c.status === "ended" && data.events.some((ev) => ev.action === "status" && ev.to_status === "ended" && (ev.from_status === "signed" || ev.from_status === "active")));

  return (
    <div className="content">
      {guard.dialog}
      <BackLink />
      <div className="page-head">
        <div>
          <h1>
            {c.title} <span className="dim" style={{ fontWeight: 600 }}>v{c.version}</span>
          </h1>
          <div className="sub row" style={{ gap: 10 }}>
            <Link to={`/team/${e.id}`}>
              {e.first_name} {e.last_name}
            </Link>
            <span>
              {e.employee_no}
              {e.job_title ? ` · ${e.job_title}` : ""}
            </span>
            <ContractStatusBadge status={c.status} />
          </div>
        </div>
        {data.can.edit && (
          <div className="ct-actions">
            {c.status === "draft" && (
              <button className="btn btn-primary" onClick={save} disabled={!dirty || busy === "save"}>
                {busy === "save" ? "Saving…" : "Save changes"}
              </button>
            )}
            {(c.status === "sent" || c.status === "signed" || c.status === "active") && data.latestId === c.id && (
              <button className="btn" onClick={() => setVersionAsk(true)}>
                <PenLine size={16} /> Edit
              </button>
            )}
            {(c.status === "draft" || c.status === "sent") && c.template_key && data.latestId === c.id && (
              <button className="btn btn-primary" onClick={() => setToSign(true)} disabled={dirty} title={dirty ? "Save or undo your changes first" : undefined} data-testid="contract-send">
                <Send size={16} /> Send for signing
              </button>
            )}
            {data.next
              .filter((s) => s !== "cancelled")
              .map((s) => (
                <button key={s} className={s === "active" ? "btn btn-primary" : "btn"} onClick={() => setMove(s)} disabled={dirty} title={dirty ? "Save or undo your changes first" : undefined}>
                  {CONTRACT_ACTIONS[s]}
                </button>
              ))}
            {data.next.includes("cancelled") && (
              <button className="btn btn-ghost btn-danger" onClick={() => setMove("cancelled")} disabled={dirty}>
                Cancel contract
              </button>
            )}
          </div>
        )}
      </div>

      <div className="card card-pad stack" style={{ marginBottom: 16 }}>
        <Steps status={c.status} />
        <div className={`callout ${c.status === "cancelled" || c.status === "ended" ? "t-dim" : c.status === "active" ? "t-good" : "t-info"}`}>
          <b>{contractStatusInfo(c.status).hint}</b>
          {NEXT[c.status]}
          {latest && (
            <div style={{ marginTop: 6 }}>
              <Link to={`/contracts/${latest.id}`}>
                Open the latest version (v{latest.version}, {contractStatusInfo(latest.status).label.toLowerCase()})
              </Link>
            </div>
          )}
        </div>
        {(!!data.fileDiffers?.length || !!data.fileCanTake?.length) && (
          <div className="callout t-warn" data-testid="file-differs">
            <b>Not the same as {e.first_name}'s file: {[...new Set([...(data.fileDiffers ?? []), ...(data.fileCanTake ?? [])])].join(", ")}</b>
            {data.can.edit ? (
              <>
                {" "}
                If this contract is right, update the file; if the file is right, choose Edit to start a corrected version.
                {!!data.fileCanTake?.length && (
                  <div style={{ marginTop: 8 }}>
                    <button className="btn btn-sm" onClick={() => void toFile()} disabled={busy === "to-file"} data-testid="contract-to-file">
                      {busy === "to-file" ? "Updating…" : `Update ${e.first_name}'s file from the contract`}
                    </button>
                  </div>
                )}
              </>
            ) : (
              "Ask HR to bring them in line."
            )}
          </div>
        )}
        {dirty && <div className="ct-dirty">You have unsaved changes.</div>}
      </div>

      <div className="grid grid-side ct-grid">
        <div className="stack">
          <div className="card">
            <div className="card-head">
              <div>
                <h3>Contract details</h3>
                <div className="dim">{data.template ? `From the template “${data.template.title}”` : "Recorded from an existing contract"}</div>
              </div>
              {(c.supersedes || data.events.some((ev) => ev.action === "edited")) && <BeforeAfterButton type="contract" id={c.id} className="btn btn-sm" />}
            </div>
            <div className="card-body stack">
              {editable ? (
                <>
                  <div className="grid grid-2">
                    <Field label="Title">
                      <input className="input" value={form.title} onChange={(ev) => setForm({ ...form, title: ev.target.value })} />
                    </Field>
                    <Field label="In force from" hint="effective date">
                      <input className="input" type="date" value={form.effectiveDate} onChange={(ev) => setForm({ ...form, effectiveDate: ev.target.value })} />
                    </Field>
                  </div>
                  {auto.size > 0 && (
                    <div className="stack" style={{ gap: 8 }}>
                      <SignatoryPicker
                        label="Signs for Puriflow"
                        hint="the authorised representative"
                        value={form.representativeId}
                        onChange={(id) => setForm({ ...form, representativeId: id })}
                      />
                      <SigningNote representative={data.representative} chosen={form.representativeId} />
                    </div>
                  )}
                  {data.template && blankCount > 0 && (
                    <div className="callout t-warn">
                      <b>{blankCount} blank</b>They print as [placeholders].
                    </div>
                  )}
                  <div className="grid grid-2">
                    {fields.map((p) => (
                      <Field key={p} label={placeholderLabel(p)}>
                        {restrictedField(p) ? (
                          <LockedField filled={!!data.values[p]} kind={placeholderRestriction(p) === "pay" ? "pay" : "sensitive"} />
                        ) : (
                          <input className="input" value={form.values[p] ?? ""} onChange={(ev) => setValue(p, ev.target.value)} aria-invalid={!form.values[p]?.trim() ? "true" : undefined} />
                        )}
                      </Field>
                    ))}
                  </div>
                  {duties.length > 0 && (
                    <Field label="Key duties (job description)" hint={`one per line, up to ${duties.length}`}>
                      <DutiesField
                        lines={duties.map((d) => form.values[d] ?? "")}
                        onChange={(ls) => {
                          const n = { ...form.values };
                          duties.forEach((d, i) => (n[d] = ls[i] ?? ""));
                          setForm({ ...form, values: n });
                        }}
                      />
                    </Field>
                  )}
                  <Field label="Notes" hint="for HR, not printed">
                    <textarea className="textarea" rows={3} value={form.notes} onChange={(ev) => setForm({ ...form, notes: ev.target.value })} />
                  </Field>
                  <div className="row">
                    <button className="btn btn-primary" onClick={save} disabled={!dirty || busy === "save"}>
                      {busy === "save" ? "Saving…" : "Save changes"}
                    </button>
                    {dirty && (
                      <button className="btn" onClick={() => setForm(original)}>
                        Undo changes
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <dl className="ct-values">
                  <dt>In force from</dt>
                  <dd>{c.effective_date ? fmtDate(c.effective_date) : "—"}</dd>
                  {auto.size > 0 && (
                    <>
                      <dt>Signs for Puriflow</dt>
                      <dd>
                        {data.representative ? `${data.representative.name}, ${data.representative.designation}` : "—"}
                        {c.status !== "draft" && (
                          <div className="dim">{c.employer_signed ? "Signature applied when it was sent" : "To be signed by hand"}</div>
                        )}
                      </dd>
                    </>
                  )}
                  {fields.map((p) => (
                    <ValueRow key={p} label={placeholderLabel(p)} value={data.values[p]} />
                  ))}
                  {duties.some((d) => data.values[d]) && (
                    <>
                      <dt>Key duties</dt>
                      <dd>
                        <ol style={{ margin: 0, paddingLeft: 18 }}>
                          {duties
                            .filter((d) => data.values[d])
                            .map((d) => (
                              <li key={d}>{data.values[d]}</li>
                            ))}
                        </ol>
                      </dd>
                    </>
                  )}
                  {c.notes && (
                    <>
                      <dt>Notes</dt>
                      <dd className="pre">{c.notes}</dd>
                    </>
                  )}
                </dl>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h3>History</h3>
            </div>
            <div className="card-body">
              <Timeline events={data.events} />
            </div>
          </div>
        </div>

        <div className="stack ct-sticky">
          <div className="card">
            <div className="card-head">
              <h3>Documents</h3>
            </div>
            <div className="card-body stack" style={{ gap: 12 }}>
              <DocLine label="Word document" doc={doc} empty={data.template ? "Not created yet" : "No template"} />
              {data.staleDocument && <div className="callout t-warn">The draft was changed after this document was made. Create it again before you print it.</div>}
              {data.template && data.can.edit && (c.status === "draft" || !doc) && (
                <button className="btn" onClick={makeDocument} disabled={busy === "doc" || dirty || !data.can.document} title={dirty ? "Save your changes first" : !data.can.document ? "Contains details you don't have access to" : undefined}>
                  <FileText size={16} /> {busy === "doc" ? "Creating…" : doc ? "Create again and download" : "Create Word document"}
                </button>
              )}
              {data.template && (
                <button
                  className="btn"
                  onClick={() => setViewing("contract")}
                  disabled={!data.can.document}
                  title={!data.can.document ? "Contains details you don't have access to" : c.status === "draft" ? "A draft, marked DRAFT" : "The document that was sent"}
                >
                  <Eye size={16} /> View{c.status === "draft" ? " draft" : ""}
                </button>
              )}
              {data.template && data.can.document && (
                <button
                  className="btn"
                  onClick={() => {
                    setBusy("pdf");
                    downloadFile(`/api/contracts/${c.id}/pdf`, `${c.title}.pdf`)
                      .catch((err) => toast((err as Error).message, true))
                      .finally(() => setBusy(null));
                  }}
                  disabled={dirty || busy === "pdf"}
                  title={dirty ? "Save your changes first" : undefined}
                >
                  <FileDown size={16} /> {busy === "pdf" ? "Making the PDF…" : "Download PDF"}
                </button>
              )}
              <DocLine label="Signed copy" doc={signed} empty={wasSigned ? "Not uploaded yet" : "After signing"} warn={wasSigned && !signed} onView={signed && !signed.locked && viewable(signed) ? () => setViewing("signed") : undefined} />
              {data.can.edit && wasSigned && (!signed || mayReplaceSigned) && (
                <button className="btn" onClick={() => setSignedUpload(true)}>
                  <Upload size={16} /> {signed ? "Replace signed copy" : "Upload signed copy"}
                </button>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h3>Versions</h3>
            </div>
            <ul className="ct-versions">
              {data.versions
                .slice()
                .reverse()
                .map((v) => (
                  <li key={v.id} className={v.id === c.id ? "here" : undefined}>
                    <span className="v">v{v.version}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      {v.id === c.id ? <b>This version</b> : <Link to={`/contracts/${v.id}`}>{v.title}</Link>}
                      <div className="dim">{v.effective_date ? `In force from ${fmtDate(v.effective_date)}` : `Changed ${fmtDate(v.updated_at)}`}</div>
                    </div>
                    <ContractStatusBadge status={v.status} />
                  </li>
                ))}
            </ul>
          </div>
        </div>
      </div>

      {move && <StatusModal detail={data} to={move} onClose={() => setMove(null)} onDone={() => { setMove(null); reload(); }} />}
      {viewing && (
        <DocViewer
          title={viewing === "contract" ? `${c.title} v${c.version}${c.status === "draft" ? " (draft)" : ""}` : `${c.title} v${c.version} · signed copy`}
          {...(viewing === "contract" ? { pdf: `/api/contracts/${c.id}/pdf?inline=1` } : signed ? viewable(signed) : {})}
          downloads={
            viewing === "contract"
              ? [...(doc && !doc.locked ? [{ label: "Download Word", href: `/api/documents/${doc.id}/download` }] : []), { label: "Download PDF", href: `/api/contracts/${c.id}/pdf` }]
              : signed
                ? [{ label: "Download", href: `/api/documents/${signed.id}/download` }]
                : []
          }
          onClose={() => setViewing(null)}
        />
      )}
      {signedUpload && <SignedCopyModal contractId={c.id} replacing={!!signed} onClose={() => setSignedUpload(false)} onDone={() => { setSignedUpload(false); reload(); }} />}
      {toSign && <SendForSigning employeeId={e.id} preselect={`contract:${c.id}`} onClose={() => { setToSign(false); reload(); }} />}
      {versionAsk && (
        <ContractChoiceModal
          current={{ id: c.id, title: c.title, version: c.version, status: c.status, templateKey: c.template_key }}
          nextVersion={Math.max(...data.versions.map((v) => v.version)) + 1}
          onClose={() => setVersionAsk(false)}
          onDone={(id) => {
            setVersionAsk(false);
            nav(`/contracts/${id}`);
          }}
        />
      )}
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/contracts" className="btn btn-ghost btn-sm" style={{ marginBottom: 10 }}>
      <ArrowLeft size={15} /> Contracts
    </Link>
  );
}

function ValueRow({ label, value }: { label: string; value?: string }) {
  return (
    <>
      <dt>{label}</dt>
      {value === MASK ? (
        <dd>
          <span className="ct-lock">
            <Lock size={13} /> Restricted
          </span>
        </dd>
      ) : value ? (
        <dd>{value}</dd>
      ) : (
        <dd className="blank">Blank</dd>
      )}
    </>
  );
}

function DocLine({ label, doc, empty, warn, onView }: { label: string; doc: DocInfo; empty: string; warn?: boolean; onView?: () => void }) {
  return (
    <div className="row-between" style={{ flexWrap: "nowrap" }}>
      <div style={{ minWidth: 0 }}>
        <div className="label">{label}</div>
        {doc ? (
          <div className="doc-name" title={doc.filename}>
            {doc.locked ? "Protected document" : doc.filename}
          </div>
        ) : (
          <div className={warn ? "" : "dim"} style={warn ? { color: "var(--warn-fg)", fontWeight: 600 } : undefined}>
            {empty}
          </div>
        )}
      </div>
      {doc &&
        (doc.locked ? (
          <span className="ct-lock" title="Only Directors and HR Managers can open it">
            <Lock size={15} />
          </span>
        ) : (
          <span className="row" style={{ gap: 2, flexWrap: "nowrap" }}>
            {onView && (
              <button className="icon-btn" onClick={onView} title={`View ${doc.filename}`} aria-label={`View ${label.toLowerCase()}`}>
                <Eye size={16} />
              </button>
            )}
            <a className="icon-btn" href={`/api/documents/${doc.id}/download`} title={`Download ${doc.filename}`} aria-label={`Download ${label.toLowerCase()}`}>
              <Download size={16} />
            </a>
          </span>
        ))}
    </div>
  );
}

const ACTION_TEXT: Record<string, string> = {
  created: "Created",
  edited: "Changed",
  generated: "Word document created",
  new_version: "New version started",
  signed_copy: "Signed copy added",
  activation_scheduled: "Set to become active on its effective date",
};

function Timeline({ events }: { events: Detail["events"] }) {
  if (!events.length) return <div className="muted">Nothing recorded yet.</div>;
  return (
    <ol className="ct-timeline">
      {events
        .slice()
        .reverse()
        .map((ev) => (
          <li key={ev.id}>
            <div className="what">
              {ev.action === "status" && ev.to_status ? (
                <span className="row" style={{ gap: 6, display: "inline-flex" }}>
                  {ev.from_status ? contractStatusInfo(ev.from_status).label : "New"} → <ContractStatusBadge status={ev.to_status} />
                </span>
              ) : ev.action === "edited" ? (
                `Changed ${ev.changes?.length ?? 0} detail${ev.changes?.length === 1 ? "" : "s"}`
              ) : ev.action === "created" ? (
                "Created as a draft"
              ) : (
                (ACTION_TEXT[ev.action] ?? ev.action)
              )}
            </div>
            <div className="when">
              {fmtDateTime(ev.at)} · {ev.by_name ?? "System"}
            </div>
            {ev.note && <div style={{ fontSize: 13, marginTop: 2 }}>{ev.note}</div>}
            {!!ev.changes?.length && (
              <div className="changes">
                {ev.changes.map((ch, i) => (
                  <ChangeLine key={i} label={ch.label} old={shownValue(ch, ch.old)} now={shownValue(ch, ch.new)} hidden={ch.hidden} />
                ))}
              </div>
            )}
          </li>
        ))}
    </ol>
  );
}


function StatusModal({ detail, to, onClose, onDone }: { detail: Detail; to: ContractStatus; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const c = detail.contract;
  const name = `${detail.employee.first_name} ${detail.employee.last_name}`;
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [date, setDate] = useState(c.effective_date?.slice(0, 10) || saToday());
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const submit = async () => {
    if (to === "active" && !date) return toast("Choose the date it comes into force.", true);
    setBusy(true);
    try {
      let r: { warning: string | null; superseded: number[]; scheduled?: string | null };
      if (file) {
        const fd = new FormData();
        fd.append("status", to);
        if (note) fd.append("note", note);
        fd.append("file", file);
        r = await api.post(`/api/contracts/${c.id}/status`, fd);
      } else {
        r = await api.post(`/api/contracts/${c.id}/status`, { status: to, note: note || undefined, effectiveDate: to === "active" ? date : undefined });
      }
      toast(
        r.scheduled
          ? `Signed. It becomes active on ${fmtDate(r.scheduled)}; the contract in force now stays in force until then.`
          : to === "active"
          ? r.superseded.length
            ? `Active. ${r.superseded.length} earlier contract${r.superseded.length === 1 ? " was" : "s were"} marked superseded.`
            : "Active"
          : `Marked ${contractStatusInfo(to).label.toLowerCase()}`,
      );
      if (r.warning) toast(r.warning, true);
      onDone();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const danger = to === "cancelled";
  const intro: Record<string, ReactNode> = {
    sent: (
      <>
        Record that the contract was given to {name}. The Word document is created and filed now, exactly as sent. After this the contract can't be changed, only replaced by a new version.
      </>
    ),
    signed: <>Record that {name} and Puriflow have signed. Upload the signed copy so there is proof of what was agreed.</>,
    active: (
      <>
        Make this the contract in force for {name}. Any contract active for {name} now is marked <b>superseded</b> and kept in the history. With a date
        after today, it stays signed until that date and becomes active then.
      </>
    ),
    cancelled: <>Cancel this contract? It stays in the history marked cancelled and can't be sent, signed or made active again.</>,
  };
  return (
    <Modal
      title={danger ? "Cancel contract" : CONTRACT_ACTIONS[to]}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {danger ? "Keep it" : "Cancel"}
          </button>
          <button className={danger ? "btn btn-danger" : "btn btn-primary"} onClick={submit} disabled={busy}>
            {busy ? "Saving…" : danger ? "Cancel contract" : CONTRACT_ACTIONS[to]}
          </button>
        </>
      }
    >
      <div className="stack">
        <p style={{ margin: 0 }}>{intro[to]}</p>
        {to === "signed" && (
          <>
            <Field label="Signed copy" hint="PDF, Word or photo, up to 10 MB">
              <input ref={fileRef} className="input" type="file" accept=".pdf,.doc,.docx,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </Field>
            {!file && <div className="callout t-warn">No signed copy chosen. You can upload it later.</div>}
          </>
        )}
        {to === "active" && (
          <>
            <Field label="In force from">
              <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <div className="dim">Update the employee file too if salary, title or hours changed.</div>
          </>
        )}
        <Field label={danger ? "Reason" : "Note"} hint="optional">
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder={danger ? "e.g. Made for the wrong position" : ""} />
        </Field>
      </div>
    </Modal>
  );
}

function SignedCopyModal({ contractId, replacing, onClose, onDone }: { contractId: number; replacing: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!file) return toast("Choose the signed copy first.", true);
    if (replacing && reason.trim().length < 5) return toast("Say why the signed copy on file is being replaced.", true);
    if (file.size > 10 * 1024 * 1024) return toast("That file is larger than 10 MB.", true);
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (replacing) fd.append("reason", reason.trim());
      await api.post(`/api/contracts/${contractId}/signed-copy`, fd);
      toast("Signed copy saved and protected");
      onDone();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={replacing ? "Replace signed copy" : "Upload signed copy"}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !file || (replacing && reason.trim().length < 5)}>
            {busy ? "Uploading…" : "Upload"}
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Signed copy" hint="PDF, Word or photo, up to 10 MB">
          <input className="input" type="file" accept=".pdf,.doc,.docx,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        {replacing && (
          <Field label="Why is it being replaced?">
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. the first upload was another employee's contract" />
          </Field>
        )}
      </div>
    </Modal>
  );
}

/** Contracts of one employee, for the employee file. */
/** A contract in the personnel file that isn't a contract record yet (uploaded, or kept from the offer stage). */
export type ContractFile = { id: number; filename: string; uploaded_at: string; sensitive: boolean; locked: boolean };

export function EmployeeContracts({
  employeeId,
  contracts,
  files = [],
  canEdit,
}: {
  employeeId: number;
  contracts: { id: number; title: string; status: string; version: number; effective_date: string | null; updated_at: string }[];
  files?: ContractFile[];
  canEdit: boolean;
}) {
  const nav = useNavigate();
  const toast = useToast();
  const [add, setAdd] = useState(false);
  const [viewing, setViewing] = useState<ContractFile | null>(null);
  const [recording, setRecording] = useState<number | null>(null);
  // the owner, 12 Nov 2026: "the contract of employment is there, but under contract, it shows nothing" — it's in the
  // personnel file; recorded from there as the signed contract, it becomes one to put in force
  const record = async (f: ContractFile) => {
    setRecording(f.id);
    try {
      const r = await api.post<{ id: number }>("/api/contracts/from-file", { documentId: f.id });
      toast("Recorded as the signed contract");
      nav(`/contracts/${r.id}`);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setRecording(null);
    }
  };
  const active = contracts.find((c) => c.status === "active");
  const ended = contracts.filter((c) => c.status === "ended").sort((a, b) => b.version - a.version)[0];
  // one contract (the owner, 22 Nov 2026): the one on record and any update being prepared; replaced and cancelled
  // versions are its history, out of sight until asked for
  const earlier = contracts.filter((c) => c.status === "superseded" || c.status === "cancelled");
  const shown = contracts.filter((c) => !earlier.includes(c));
  const [history, setHistory] = useState(false);
  const has = contracts.some((c) => isCurrentContract(c.status));
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h3>Employment contracts</h3>
          <div className="dim">
            {active
              ? `In force: ${active.title} v${active.version}${active.effective_date ? ` from ${fmtDate(active.effective_date)}` : ""}`
              : ended
                ? `Ended: ${ended.title} v${ended.version}`
                : "No contract in force yet."}
          </div>
        </div>
        {canEdit && (
          <button className="btn btn-sm btn-primary" onClick={() => setAdd(true)} data-testid="contract-new-or-update">
            {has ? (
              <>
                <PenLine size={14} /> Update contract
              </>
            ) : (
              <>
                <FilePlus2 size={14} /> New contract
              </>
            )}
          </button>
        )}
      </div>
      {files.length > 0 && (
        <div className="contract-files" data-testid="contract-files">
          <div className="label">In the personnel file</div>
          {files.map((f) => (
            <div key={f.id} className="doc-row">
              <FileText size={18} className="muted" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="doc-name">{f.filename}</div>
                <div className="dim">Not recorded as the contract yet · {fmtDate(f.uploaded_at)}</div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button className="btn btn-sm" onClick={() => setViewing(f)} disabled={f.locked} title={f.locked ? "Unlock protected details to open it" : undefined}>
                  {f.locked ? <Lock size={14} /> : <Eye size={14} />} View
                </button>
                {canEdit && (
                  <button className="btn btn-sm btn-primary" onClick={() => void record(f)} disabled={recording === f.id || f.locked} data-testid="record-contract">
                    <Check size={14} /> {recording === f.id ? "Recording…" : "Record as the signed contract"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {!contracts.length ? (
        files.length ? null : <Empty icon={<Users size={30} />} title="No contracts yet" />
      ) : !shown.length && !history ? null : (
        <table className="tbl stackable">
          <thead>
            <tr>
              <th>Contract</th>
              <th>Status</th>
              <th>In force from</th>
              <th>Last change</th>
            </tr>
          </thead>
          <tbody>
            {[...shown, ...(history ? earlier : [])].map((c) => (
              <tr key={c.id} className={`clickable${earlier.includes(c) ? " row-old" : ""}`} onClick={() => nav(`/contracts/${c.id}`)}>
                <td className="primary" data-label="Contract">
                  <Link to={`/contracts/${c.id}`} onClick={(e) => e.stopPropagation()} style={{ color: "inherit", textDecoration: "none" }}>
                    {c.title} <span className="dim">v{c.version}</span>
                  </Link>
                </td>
                <td data-label="Status">
                  <ContractStatusBadge status={c.status} />
                </td>
                <td data-label="In force from">{c.effective_date ? fmtDate(c.effective_date) : "—"}</td>
                <td data-label="Last change">{fmtDate(c.updated_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {earlier.length > 0 && (
        <div className="card-body" style={{ paddingTop: 8 }}>
          <button className="btn btn-sm btn-ghost" onClick={() => setHistory((h) => !h)} data-testid="contract-history">
            {history ? "Hide earlier versions" : `Earlier versions · ${earlier.length}`}
          </button>
        </div>
      )}
      {add && <NewContractModal employeeId={employeeId} onClose={() => setAdd(false)} onCreated={(id) => nav(`/contracts/${id}`)} />}
      {viewing && <DocViewer title={viewing.filename} pdf={`/api/documents/${viewing.id}/pdf`} downloads={[{ label: "Download", href: `/api/documents/${viewing.id}/download` }]} onClose={() => setViewing(null)} />}
    </div>
  );
}

/** Who applies the employer signature: only the representative, when they send the contract themselves. */
function SigningNote({ representative, chosen }: { representative: Detail["representative"]; chosen: number | null }) {
  if (!chosen) return <div className="dim">No representative: signed by hand.</div>;
  if (representative && representative.id === chosen)
    return (
      <div className="dim">
        {representative.mine
          ? "Your signature is added when you send this contract."
          : `${representative.name}'s signature is added only when they send it.`}
      </div>
    );
  return null;
}
