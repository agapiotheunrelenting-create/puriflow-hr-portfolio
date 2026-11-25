import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, IdCard, UserPlus, Search, Link2 } from "lucide-react";
import { DetailsLinksModal } from "../components/DetailsLinks";
import { api, fmtDate } from "../api";
import { useAuth } from "../auth";
import { CONTRACT_TYPES, onProbation, probationEnd } from "@shared/team";
import { Badge, Empty, Field, Modal, PageHead, useLoad, useToast } from "../ui";
import { DETAIL_QUESTIONS, emergencyContactOf } from "@shared/employeedetails";
import { useProtected } from "../components/Protected";
import { IdHint } from "../components/IdHint";
import { BirthCalendar } from "../components/BirthCalendar";
import { checkSaId } from "@shared/said";
import { PickOrType, useStaffSuggestions } from "../components/StaffSuggestions";
import { saToday } from "@shared/sa-time";

export type Employee = {
  id: number;
  candidate_id: number | null;
  employee_no: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  date_of_birth: string | null;
  emergency_contact: string | null;
  address: string | null;
  id_number: string | null;
  tax_number: string | null;
  bank: string | null;
  salary: number | null;
  job_title: string | null;
  department: string | null;
  branch: string | null;
  manager: string | null;
  employment_type: string;
  contract_type?: string | null;
  contract_type_other?: string | null;
  start_date: string | null;
  probation_months: number;
  days_per_week?: number | null;
  probation_end_date?: string | null;
  contract_end_date?: string | null;
  working_hours: string | null;
  weekly_hours: string | null;
  pay_day: string;
  commission: string;
  duties: string[];
  status: "active" | "notice" | "left";
  end_date: string | null;
  end_reason: string | null;
  notes: string | null;
  updated_at?: string;
  can: { sensitive: boolean; pay: boolean; edit: boolean };
};

export function tenure(start?: string | null, end?: string | null) {
  if (!start) return "—";
  const ms = (end ? new Date(end) : new Date()).getTime() - new Date(start).getTime();
  const months = Math.max(0, Math.floor(ms / (864e5 * 30.44)));
  const y = Math.floor(months / 12);
  const m = months % 12;
  return y ? `${y} yr${y > 1 ? "s" : ""}${m ? ` ${m} mo` : ""}` : m ? `${m} mo` : "under a month";
}

/** Days until a start date that is still ahead (an anticipated start), else null. */
export function daysToStart(start?: string | null) {
  if (!start) return null;
  // whole days from today in South Africa
  const d = Math.round((Date.parse(`${start.slice(0, 10)}T00:00:00Z`) - Date.parse(`${saToday()}T00:00:00Z`)) / 864e5);
  return d > 0 ? d : null;
}
export const startsIn = (n: number) => (n === 1 ? "tomorrow" : `in ${n} days`);

export const inProbation = (e: Pick<Employee, "start_date" | "probation_months" | "probation_end_date" | "status">) => onProbation(e, saToday());

export function Employees() {
  const nav = useNavigate();
  const { can } = useAuth();
  const [sp] = useSearchParams();
  const [status, setStatus] = useState(sp.get("show") === "starting" ? "starting" : "current");
  const [q, setQ] = useState("");
  const [add, setAdd] = useState(false);
  const [links, setLinks] = useState(false);
  const { data, pending } = useLoad(() => api.get<{ employees: Employee[] }>(`/api/employees?status=${status === "starting" ? "current" : status}`), [status]);
  const rows = (data?.employees ?? [])
    .filter((e) => status !== "starting" || daysToStart(e.start_date) != null)
    .filter((e) => !q || `${e.first_name} ${e.last_name} ${e.job_title ?? ""} ${e.employee_no}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="content">
      <PageHead
        title="Employees"
        sub="Everyone on the payroll: their details, contract, documents and history."
        actions={
          can("team.edit") && (
            <>
              <button className="btn" onClick={() => setLinks(true)} disabled={!data} data-testid="details-links">
                <Link2 size={16} /> Details links
              </button>
              <button className="btn btn-primary" onClick={() => setAdd(true)}>
                <UserPlus size={16} /> Add employee
              </button>
            </>
          )
        }
      />
      {can("team.edit") && <DetailsSentIn employees={(data?.employees ?? []).filter((e) => e.status !== "left")} />}
      <div className="card">
        <div className="card-head" style={{ flexWrap: "wrap", gap: 10 }}>
          <div className="search" style={{ flex: "1 1 240px", maxWidth: 340 }}>
            <Search size={16} />
            <input className="input" placeholder="Search name or job title" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="seg" role="group" aria-label="Show" style={{ flexShrink: 0 }}>
            {[
              ["current", "Current"],
              ["starting", "Starting soon"],
              ["left", "Former"],
              ["all", "All"],
            ].map(([k, l]) => (
              <button key={k} aria-pressed={status === k} onClick={() => setStatus(k)}>
                {l}
              </button>
            ))}
          </div>
        </div>
        {!data ? (
          pending
        ) : !rows.length ? (
          q.trim() ? (
            <Empty icon={<IdCard size={34} />} title="No one matches">
              <button className="btn btn-sm" onClick={() => setQ("")}>
                Clear search
              </button>
            </Empty>
          ) : (
            <Empty icon={<IdCard size={34} />} title={status === "left" ? "No former employees" : status === "starting" ? "Nobody is due to start" : "No employees yet"} />
          )
        ) : (
          <table className="tbl stackable">
            <thead>
              <tr>
                <th>Name</th>
                <th>Job</th>
                <th>Branch</th>
                <th>Started</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="clickable" onClick={() => nav(`/team/${e.id}`)}>
                  <td className="primary" data-label="Name">
                    <Link to={`/team/${e.id}`} onClick={(ev) => ev.stopPropagation()} style={{ color: "inherit", textDecoration: "none" }}>
                      <b>
                        {e.first_name} {e.last_name}
                      </b>
                    </Link>
                    <div className="dim">{e.employee_no}</div>
                  </td>
                  <td data-label="Job">
                    {e.job_title ?? "—"}
                    {e.department && <div className="dim">{e.department}</div>}
                  </td>
                  <td data-label="Branch">{e.branch ?? "—"}</td>
                  <td data-label="Started">
                    {fmtDate(e.start_date)}
                    {e.start_date && <div className="dim">{daysToStart(e.start_date) ? `anticipated · ${startsIn(daysToStart(e.start_date)!)}` : tenure(e.start_date, e.end_date)}</div>}
                  </td>
                  <td data-label="Status">
                    {e.status === "left" ? (
                      <Badge tone="dim">Left {fmtDate(e.end_date)}</Badge>
                    ) : e.status === "notice" ? (
                      <Badge tone="warn">{e.end_date && e.end_date.slice(0, 10) < saToday() ? "Last day passed" : "Serving notice"}</Badge>
                    ) : daysToStart(e.start_date) ? (
                      <Badge tone="violet">Starts {startsIn(daysToStart(e.start_date)!)}</Badge>
                    ) : inProbation(e) ? (
                      <Badge tone="info">On probation</Badge>
                    ) : (
                      <Badge tone="good">Active</Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {links && (
        <DetailsLinksModal
          people={(data?.employees ?? []).filter((e) => e.status !== "left").map((e) => ({ id: e.id, name: `${e.first_name} ${e.last_name}` }))}
          onClose={() => setLinks(false)}
        />
      )}
      {add && <AddEmployee onClose={() => setAdd(false)} onDone={(id) => nav(`/team/${id}`)} />}
    </div>
  );
}

type Prefill = { firstName?: string; lastName?: string; phone?: string; email?: string; idNumber?: string; dateOfBirth?: string; address?: string; emergencyContact?: string };

function AddEmployee({ onClose, onDone, prefill }: { onClose: () => void; onDone: (id: number) => void; prefill?: Prefill }) {
  // two steps: who they are and where they work, then more about their job and themselves, which can be left for
  // later and filled in with Edit on their file (the owner, 14 Oct 2026)
  const [step, setStep] = useState<1 | 2>(1);
  const [f, setF] = useState({ firstName: prefill?.firstName ?? "", lastName: prefill?.lastName ?? "", phone: prefill?.phone ?? "", email: prefill?.email ?? "", jobTitle: "", branch: "Fourways", startDate: "" });
  // six days and the company's usual hours to start with (the owner, 24 Nov 2026: "Monday to Saturday from 9 to 6 …
  // Saturday … 9 to 5"; Settings › Company can change them)
  const [more, setMore] = useState({ department: "", manager: "", contractType: "", contractTypeOther: "", probationEndDate: "", contractEndDate: "", daysPerWeek: "6", workingHours: "", notes: "" });
  // protected details: typed in while locked too (only seeing them needs the password); from what they sent, when they did
  const [mine, setMine] = useState({ idNumber: prefill?.idNumber ?? "", dateOfBirth: prefill?.dateOfBirth ?? "", address: prefill?.address ?? "", emergencyContact: prefill?.emergencyContact ?? "" });
  const { mayUnlock } = useProtected();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const lists = useStaffSuggestions();
  useEffect(() => {
    if (lists.defaultHours) setMore((m) => (m.workingHours ? m : { ...m, workingHours: lists.defaultHours! }));
  }, [lists.defaultHours]);
  const setM = (k: keyof typeof more) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setMore({ ...more, [k]: e.target.value });
  const setP = (k: keyof typeof mine) => (e: React.ChangeEvent<HTMLInputElement>) => setMine({ ...mine, [k]: e.target.value });
  const next = () => {
    setError(null);
    if (!f.firstName.trim() || !f.lastName.trim()) return setError("First and last name are required.");
    setStep(2);
  };
  const submit = async (withMore: boolean) => {
    setError(null);
    if (withMore && more.contractType === "other" && !more.contractTypeOther.trim()) return setError("Say what kind of contract it is.");
    const filled = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v.trim()));
    // only the end date that goes with the contract type chosen (a type changed after typing one leaves it out)
    const { probationEndDate, contractEndDate, daysPerWeek, ...rest } = more;
    const ends = {
      probationEndDate: more.contractType === "probationary" ? probationEndDate || probationEnd(f.startDate, 2) || null : null,
      contractEndDate: more.contractType === "fixed_term" || more.contractType === "temporary" ? contractEndDate || null : null,
    };
    setBusy(true);
    try {
      const r = await api.post<{ id: number }>("/api/employees", {
        ...f,
        startDate: f.startDate || null,
        ...(withMore ? { ...filled(rest), ...ends, daysPerWeek: Number(daysPerWeek) || null, contractType: more.contractType || null, ...(mayUnlock ? filled(mine) : {}) } : {}),
      });
      onDone(r.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={step === 1 ? "Add employee" : "More about them"}
      onClose={onClose}
      footer={
        step === 1 ? (
          <>
            <span className="dim modal-step">1 of 2</span>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={next} data-testid="add-employee-next">
              Next <ArrowRight size={15} />
            </button>
          </>
        ) : (
          <>
            <span className="dim modal-step">2 of 2</span>
            <button className="btn" onClick={() => setStep(1)} disabled={busy}>
              <ArrowLeft size={15} /> Back
            </button>
            <button className="btn" onClick={() => void submit(false)} disabled={busy} data-testid="add-employee-later">
              Add later
            </button>
            <button className="btn btn-primary" onClick={() => void submit(true)} disabled={busy} data-testid="add-employee-save">
              {busy ? "Creating…" : "Create file"}
            </button>
          </>
        )
      }
    >
      {step === 1 ? (
        <div className="grid grid-2">
          <Field label="First name">
            <input className="input" value={f.firstName} onChange={set("firstName")} autoFocus />
          </Field>
          <Field label="Surname">
            <input className="input" value={f.lastName} onChange={set("lastName")} />
          </Field>
          <Field label="Cell number">
            <input className="input" inputMode="tel" value={f.phone} onChange={set("phone")} />
          </Field>
          <Field label="Email">
            <input className="input" type="email" value={f.email} onChange={set("email")} />
          </Field>
          <Field label="Job title">
            <PickOrType label="New job title" value={f.jobTitle} options={lists.titles} onChange={(v) => setF({ ...f, jobTitle: v })} />
          </Field>
          <Field label="Branch">
            <select className="select" value={f.branch} onChange={set("branch")}>
              <option>Fourways</option>
              <option>Ferndale/Bryanston</option>
              <option>Both stores</option>
            </select>
          </Field>
          <Field label="Start date">
            <input className="input" type="date" value={f.startDate} onChange={set("startDate")} />
          </Field>
        </div>
      ) : (
        <div className="stack" style={{ gap: 14 }}>
          <div className="grid grid-2">
            <Field label="Department">
              <PickOrType label="New department" value={more.department} options={lists.departments} onChange={(v) => setMore({ ...more, department: v })} />
            </Field>
            <Field label="Reports to">
              <PickOrType label="Reports to (name and title)" value={more.manager} options={lists.managers} onChange={(v) => setMore({ ...more, manager: v })} />
            </Field>
            <Field label="Contract type">
              <select className="select" value={more.contractType} onChange={setM("contractType")}>
                <option value="">Choose…</option>
                {CONTRACT_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </Field>
            {more.contractType === "other" && (
              <Field label="Other: specify">
                <input className="input" value={more.contractTypeOther} onChange={setM("contractTypeOther")} />
              </Field>
            )}
            {more.contractType === "probationary" && (
              <Field label="Probation ends">
                <input className="input" type="date" value={more.probationEndDate || probationEnd(f.startDate, 2) || ""} min={f.startDate || undefined} onChange={setM("probationEndDate")} />
              </Field>
            )}
            {(more.contractType === "fixed_term" || more.contractType === "temporary") && (
              <Field label="Contract ends">
                <input className="input" type="date" value={more.contractEndDate} min={f.startDate || undefined} onChange={setM("contractEndDate")} />
              </Field>
            )}
            <Field label="Days worked a week">
              <select className="select" value={more.daysPerWeek} onChange={setM("daysPerWeek")}>
                {[5, 6, 7, 4, 3, 2, 1].map((n) => (
                  <option key={n} value={n}>
                    {n === 5 ? "5 (Mon–Fri)" : n === 6 ? "6 (Mon–Sat)" : n}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Working hours">
              <input className="input" value={more.workingHours} onChange={setM("workingHours")} placeholder="e.g. Mon–Fri 08:00–17:00" />
            </Field>
          </div>
          {mayUnlock && (
            <div className="grid grid-2">
              <Field label="ID or passport number">
                <input
                  className="input"
                  value={mine.idNumber}
                  onChange={(e) => {
                    const sa = checkSaId(e.target.value);
                    setMine({ ...mine, idNumber: e.target.value, ...(sa.kind === "sa" && sa.ok && !mine.dateOfBirth ? { dateOfBirth: sa.dob } : {}) });
                  }}
                  autoComplete="off"
                  maxLength={40}
                />
                <IdHint value={mine.idNumber} dob={mine.dateOfBirth} />
              </Field>
              <Field label="Date of birth">
                <BirthCalendar value={mine.dateOfBirth} onChange={(v) => setMine({ ...mine, dateOfBirth: v })} label="Date of birth" />
              </Field>
              <Field label="Home address">
                <input className="input" value={mine.address} onChange={setP("address")} />
              </Field>
              <Field label="Emergency contact">
                <input className="input" value={mine.emergencyContact} onChange={setP("emergencyContact")} placeholder="Name and number" />
              </Field>
            </div>
          )}
          <Field label="Notes" hint="optional">
            <textarea className="textarea" rows={2} value={more.notes} onChange={setM("notes")} />
          </Field>
        </div>
      )}
      {error && <div className="callout t-bad" style={{ marginTop: 12 }}>{error}</div>}
    </Modal>
  );
}

// ---------------------------------------------------------------- details sent in through the general link (22 Nov 2026)

/**
 * Add employee filled in from what they sent (the owner, 24 Nov 2026: "all the details will automatically fill"): name,
 * contact, ID or passport number, date of birth, address and emergency contact. A detail hidden while protected details
 * are locked is left out here; filing what they sent fills it on the file by itself.
 */
function prefillFrom(a: Record<string, string>): Prefill {
  const known = (v?: string) => (v && !v.includes("•") ? v : "");
  const kin = emergencyContactOf(a);
  return {
    firstName: a.fullNames ?? "",
    lastName: a.surname ?? "",
    phone: known(a.cell),
    email: known(a.email),
    idNumber: known(a.idNumber || a.passport),
    dateOfBirth: known(a.dateOfBirth),
    address: known(a.physical),
    emergencyContact: kin.includes("•") ? "" : kin,
  };
}

type Waiting = { id: number; name: string; cell: string | null; signedAt: string; files: number; match: { id: number; name: string } | null };
type Sent = { id: number; name: string; signedAt: string; answers: Record<string, string>; locked: boolean; files: { id: number; kind: string; filename: string; label: string }[]; match: { id: number; name: string } | null };

/** What came back through the general details link: add them as a new employee, file it on someone on file, or delete it. */
function DetailsSentIn({ employees }: { employees: Employee[] }) {
  const nav = useNavigate();
  const toast = useToast();
  const { data, reload } = useLoad(() => api.get<{ waiting: Waiting[] }>("/api/details-intake"), []);
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState<Sent | null>(null);
  const waiting = data?.waiting ?? [];
  const file = async (intakeId: number, employeeId: number, name: string) => {
    try {
      await api.post(`/api/details-intake/${intakeId}/file`, { employeeId });
      toast(`On ${name}'s file`);
      setOpen(null);
      reload();
      nav(`/team/${employeeId}?tab=documents`);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  if (!waiting.length && !adding) return null;
  return (
    <>
      {waiting.length > 0 && (
        <div className="card card-pad stack" style={{ marginBottom: 16, gap: 8 }} data-testid="details-waiting">
          <h3 style={{ margin: 0 }}>Details sent in ({waiting.length})</h3>
          {waiting.map((w) => (
            <div key={w.id} className="row-between details-waiting-row" style={{ gap: 10, flexWrap: "wrap" }}>
              <span>
                <b>{w.name}</b>
                <span className="dim">
                  {" "}
                  · {w.cell ?? "no cell"} · {fmtDate(w.signedAt)} · {w.files} document{w.files === 1 ? "" : "s"}
                  {w.match ? ` · same ID number as ${w.match.name}` : ""}
                </span>
              </span>
              <button className="btn btn-sm btn-primary" onClick={() => setOpen(w.id)} data-testid="details-open">
                Open
              </button>
            </div>
          ))}
        </div>
      )}
      {open !== null && (
        <SentInModal
          id={open}
          employees={employees}
          onClose={() => setOpen(null)}
          onFile={(employeeId, name) => void file(open, employeeId, name)}
          onAdd={(s) => {
            setOpen(null);
            setAdding(s);
          }}
          onDeleted={() => {
            setOpen(null);
            reload();
          }}
        />
      )}
      {adding && (
        <AddEmployee
          prefill={prefillFrom(adding.answers)}
          onClose={() => setAdding(null)}
          onDone={(employeeId) => {
            const s = adding;
            setAdding(null);
            void file(s.id, employeeId, s.answers.fullNames ?? s.name);
          }}
        />
      )}
    </>
  );
}

function SentInModal({ id, employees, onClose, onFile, onAdd, onDeleted }: { id: number; employees: Employee[]; onClose: () => void; onFile: (employeeId: number, name: string) => void; onAdd: (s: Sent) => void; onDeleted: () => void }) {
  const toast = useToast();
  const { data, error } = useLoad(() => api.get<Sent>(`/api/details-intake/${id}`), [id]);
  const [other, setOther] = useState("");
  const remove = async () => {
    if (!confirm("Delete what they sent? It can't be brought back.")) return;
    try {
      await api.del(`/api/details-intake/${id}`);
      toast("Deleted");
      onDeleted();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  return (
    <Modal
      title={data ? data.name : "Details sent in"}
      onClose={onClose}
      wide
      footer={
        data && (
          <>
            <button className="btn btn-ghost btn-danger" onClick={() => void remove()} style={{ marginRight: "auto" }} data-testid="details-delete">
              Delete
            </button>
            {data.match && (
              <button className="btn" onClick={() => onFile(data.match!.id, data.match!.name)} data-testid="details-file-match">
                File on {data.match.name}
              </button>
            )}
            <button className="btn btn-primary" onClick={() => onAdd(data)} data-testid="details-add-new">
              Add as new employee
            </button>
          </>
        )
      }
    >
      {error && <div className="callout t-bad">{error}</div>}
      {data && (
        <div className="stack">
          {data.locked && <div className="callout t-info">Unlock protected details to see the ID, bank and address details and the documents.</div>}
          <div className="details-answers">
            {DETAIL_QUESTIONS.filter((q) => data.answers[q.key]).map((q) => (
              <div key={q.key}>
                <span className="dim">{q.label}</span>
                <b>{data.answers[q.key]}</b>
              </div>
            ))}
          </div>
          <div className="stack" style={{ gap: 4 }}>
            {data.files.map((f) =>
              data.locked ? (
                <span key={f.id} className="dim">
                  {f.label}: {f.filename}
                </span>
              ) : (
                <a key={f.id} href={`/api/details-intake/${id}/files/${f.id}`} target="_blank" rel="noopener noreferrer">
                  {f.label}: {f.filename}
                </a>
              ),
            )}
          </div>
          <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
            <Field label="Or file it on someone on file">
              <select className="select" value={other} onChange={(e) => setOther(e.target.value)} data-testid="details-file-other">
                <option value="">Choose…</option>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.first_name} {e.last_name}
                  </option>
                ))}
              </select>
            </Field>
            <button className="btn" disabled={!other} onClick={() => onFile(Number(other), employees.find((e) => e.id === Number(other))?.first_name ?? "their")}>
              File it
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
