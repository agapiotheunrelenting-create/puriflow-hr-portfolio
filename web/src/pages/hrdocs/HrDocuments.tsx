// HR documents across all employees (spec §11, §12, §20–24): what is being drafted, what was finalised, whose
// performance review is due, and the start of every new form.
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { CalendarClock, FilePlus2, FileText } from "lucide-react";
import { HR_FORMS, hrForm } from "@shared/hrforms";
import { api, fmtDate } from "../../api";
import { useAuth } from "../../auth";
import { Badge, Empty, Field, Modal, PageHead, useLoad, type Tone } from "../../ui";
import "../../styles/hrdocs.css";
import { saToday } from "@shared/sa-time";

type Row = { id: number; kind: string; title: string; status: string; version: number; employee_id: number; first_name: string; last_name: string; employee_no: string | null; updated_at: string; finalised_at: string | null; created_by: string | null };
type Due = { id: number; name: string; job_title: string | null; lastReviewed: string | null; due: string | null; overdue: boolean };
type Emp = { id: number; first_name: string; last_name: string; job_title: string | null; status: string };

export const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "warn" },
  final: { label: "Final", tone: "good" },
  superseded: { label: "Replaced", tone: "dim" },
  void: { label: "Void", tone: "bad" },
};
const GROUPS = [...new Set(HR_FORMS.map((f) => f.group))];

export function HrDocuments() {
  const { can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const kind = sp.get("kind") ?? "";
  const status = sp.get("status") ?? "";
  const [find, setFind] = useState("");
  const set = (k: string, v: string) => setSp((p) => (v ? p.set(k, v) : p.delete(k), p), { replace: true });
  const list = useLoad(() => api.get<{ documents: Row[] }>(`/api/hr-forms/documents?kind=${encodeURIComponent(kind)}&status=${encodeURIComponent(status)}`), [kind, status]);
  const due = useLoad(() => api.get<{ people: Due[] }>("/api/hr-forms/reviews-due"), []);
  const canCreate = can("team.edit");

  const rows = useMemo(() => {
    const t = find.trim().toLowerCase();
    return (list.data?.documents ?? []).filter((r) => hrForm(r.kind) && (!t || `${r.first_name} ${r.last_name} ${r.title} ${r.employee_no ?? ""}`.toLowerCase().includes(t)));
  }, [list.data, find]);
  const soon = saToday(new Date(Date.now() + 14 * 86400000));
  const dueSoon = (due.data?.people ?? []).filter((p) => p.due && p.due <= soon);

  return (
    <div className="content stack">
      <PageHead
        title="Warnings & forms"
        sub="Warnings, hearings, reviews and other formal forms. Locked once signed."
        actions={
          canCreate && (
            <button className="btn btn-primary" onClick={() => set("new", "1")}>
              <FilePlus2 size={16} /> New document
            </button>
          )
        }
      />

      {!!dueSoon.length && (
        <div className="card">
          <div className="card-head">
            <h3>
              <CalendarClock size={16} style={{ verticalAlign: -3 }} /> Performance reviews due
            </h3>
            <span className="dim">about every two months</span>
          </div>
          {dueSoon.slice(0, 8).map((p) => (
            <div key={p.id} className="doc-row">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="doc-name">
                  <Link to={`/team/${p.id}`}>{p.name}</Link>
                </div>
                <div className="dim">
                  {p.job_title || "No job title"} · {p.lastReviewed ? `last reviewed ${fmtDate(p.lastReviewed)}` : "not reviewed yet"}
                </div>
              </div>
              <Badge tone={p.overdue ? "bad" : "warn"}>{p.overdue ? `overdue since ${fmtDate(p.due)}` : `due ${fmtDate(p.due)}`}</Badge>
              {canCreate && (
                <Link className="btn btn-sm" to={`/hr-documents/new?kind=performance_review&employee=${p.id}`}>
                  Start review
                </Link>
              )}
            </div>
          ))}
          {dueSoon.length > 8 && <div className="card-body dim">and {dueSoon.length - 8} more</div>}
        </div>
      )}

      <div className="card">
        <div className="card-head" style={{ flexWrap: "wrap", gap: 8 }}>
          <input className="input" style={{ flex: "1 1 200px", minWidth: 0 }} placeholder="Find an employee or document" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find" />
          <select className="select" style={{ flex: "0 1 230px" }} value={kind} onChange={(e) => set("kind", e.target.value)} aria-label="Form">
            <option value="">All forms</option>
            {HR_FORMS.map((f) => (
              <option key={f.kind} value={f.kind}>
                {f.label}
              </option>
            ))}
          </select>
          <select className="select" style={{ flex: "0 1 150px" }} value={status} onChange={(e) => set("status", e.target.value)} aria-label="Status">
            <option value="">Any status</option>
            {Object.entries(STATUS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </div>
        {!list.data ? (
          list.pending
        ) : !rows.length ? (
          <Empty icon={<FileText size={30} />} title={find || kind || status ? "Nothing matches" : "No warnings or forms yet"} />
        ) : (
          <table className="tbl stackable">
            <thead>
              <tr>
                <th>Document</th>
                <th>Employee</th>
                <th>Status</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td data-label="Document">
                    <Link to={`/hr-documents/${r.id}`}>{r.title}</Link>
                    {r.version > 1 && <span className="dim"> · v{r.version}</span>}
                  </td>
                  <td data-label="Employee">
                    <Link to={`/team/${r.employee_id}`}>
                      {r.first_name} {r.last_name}
                    </Link>
                  </td>
                  <td data-label="Status">
                    <Badge tone={STATUS[r.status]?.tone ?? "dim"}>{STATUS[r.status]?.label ?? r.status}</Badge>
                  </td>
                  <td data-label="Updated" className="dim">
                    {fmtDate(r.finalised_at ?? r.updated_at)}
                    {r.created_by ? ` · ${r.created_by}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {sp.get("new") && canCreate && <NewDocument employeeId={Number(sp.get("employee")) || null} onClose={() => setSp((p) => (p.delete("new"), p.delete("employee"), p), { replace: true })} />}
    </div>
  );
}

/** Pick the employee and the form, then open the editor (prefilled from the employee's file). */
function NewDocument({ employeeId, onClose }: { employeeId: number | null; onClose: () => void }) {
  const nav = useNavigate();
  const { data } = useLoad(() => api.get<{ employees: Emp[] }>("/api/employees"), []);
  const [emp, setEmp] = useState(employeeId ? String(employeeId) : "");
  const employees = (data?.employees ?? []).filter((e) => e.status !== "left" || String(e.id) === emp);
  return (
    <Modal title="New HR document" onClose={onClose} wide>
      <div className="stack">
        <Field label="Employee">
          <select className="select" value={emp} onChange={(e) => setEmp(e.target.value)}>
            <option value="">{data ? "Choose the employee" : "Loading…"}</option>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.first_name} {e.last_name}
                {e.job_title ? ` — ${e.job_title}` : ""}
              </option>
            ))}
          </select>
        </Field>
        {GROUPS.map((g) => (
          <div key={g} className="stack" style={{ gap: 6 }}>
            <div className="label">{g}</div>
            <div className="form-pick">
              {HR_FORMS.filter((f) => f.group === g).map((f) => (
                <button key={f.kind} className="form-pick-item" disabled={!emp} title={emp ? undefined : "Choose the employee first"} onClick={() => nav(`/hr-documents/new?kind=${f.kind}&employee=${emp}`)}>
                  <span className="code">{f.code}</span>
                  <span>
                    <b>{f.label}</b>
                    <div className="dim">{f.blurb}</div>
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}
