import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, FileSignature, CalendarPlus, Lock, Pencil, Trash2, Plus, LogOut, FilePlus2, History, BriefcaseBusiness, Send, Calculator, Link2, FileCheck2 } from "lucide-react";
import { SendForSigning } from "../components/SendForSigning";
import { CONTRACT_TYPES, LEAVE_LABELS, MASK, contractTypeLabel, contractTypeWording, natureOfEmployment, noticeWeeks, probationEnd, type Balance, type LeaveType } from "@shared/team";
import { recommendationLabel, recommendationTone, stageLabel } from "@shared/stages";
import { api, fmtDate, fmtDateTime, fmtRand } from "../api";
import { Badge, Empty, Field, Loading, Modal, ScoreRing, useLoad, useToast, type Tone } from "../ui";
import { DocumentsCard, FILE_CHANGED } from "../components/Documents";
import { LeaveModal } from "../components/LeaveModal";
import { HrDocsInProgress, PERSONNEL_FILE, PERSONNEL_UPLOADS } from "./employee/PersonnelFile";
import { UnlockButton, requestUnlock, useProtected } from "../components/Protected";
import { IdHint } from "../components/IdHint";
import { OffboardingCard, OnboardingCard, ProbationLine, ProRataLine, useEmployeePeople, type OpenTarget } from "./employee/People";
import { checkSaId } from "@shared/said";
import { PickOrType, useStaffSuggestions } from "../components/StaffSuggestions";
import { daysToStart, inProbation, startsIn, tenure, type Employee } from "./Employees";
import { ChangeLine, ContractStatusBadge, EmployeeContracts, NewContractModal, type ContractFile } from "./Contracts";
import "../styles/contracts.css";
import { useUnsavedChanges } from "../unsaved";
import { useAuth } from "../auth";
import { EndProbationModal } from "./employee/EndProbation";
import { DetailsLinkModal } from "../components/DetailsLinks";
import { PayrollFromFileModal } from "../components/PayrollFromFile";
import { startContractPack } from "../team/contractPack";
import { DuplicatesBar } from "../components/Duplicates";
import { saToday } from "@shared/sa-time";
import { addMonths } from "@shared/hrforms";
import { parseAmount } from "@shared/words";

type Recruitment = {
  candidate: { id: number; first_name: string; last_name: string; stage: string; source: string | null; applied_at: string | null; created_at: string; anonymised_at: string | null; vacancy_id: number | null; vacancy_title: string | null; role_title: string | null };
  assessment: { id: number; submitted_at: string | null; overall: number | null; recommendation: string | null; decision: string | null; outcome: "passed" | "unsuccessful" | null; review_status: string; role_title: string } | null;
  interviews: { id: number; kind: string; status: string; date: string | null; interviewers: string | null; total: number | null; decision: string | null; template_title: string }[];
  hiredAt: string | null;
  canOpen: boolean;
};

type Detail = {
  employee: Employee;
  leave: { id: number; type: LeaveType; start_date: string; end_date: string; days: number; status: string; note: string | null }[];
  balances: { annual: Balance; sick: Balance; family: Balance } | null;
  notes: { id: number; kind: string; title: string; body: string | null; valid_until: string | null; author: string | null; created_at: string }[];
  recruitment: Recruitment | null;
  contracts: { id: number; title: string; status: string; version: number; effective_date: string | null; updated_at: string }[];
  /** contracts in the personnel file that aren't a contract record yet (uploaded, or kept from the offer) */
  contractFiles?: ContractFile[];
};

type Tab = "details" | "contracts" | "documents" | "leave" | "notes" | "history";

const NOTE_KINDS: Record<string, { label: string; tone: Tone }> = {
  note: { label: "Note", tone: "dim" },
  commendation: { label: "Commendation", tone: "good" },
  performance: { label: "Performance discussion", tone: "info" },
  verbal_warning: { label: "Verbal warning", tone: "warn" },
  written_warning: { label: "Written warning", tone: "warn" },
  final_warning: { label: "Final written warning", tone: "bad" },
  incident: { label: "Incident", tone: "violet" },
};

export function EmployeeDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.get<Detail>(`/api/employees/${id}`), [id]);
  // a reminder's link can open the file at a tab (?tab=documents)
  const [sp] = useSearchParams();
  const asked = sp.get("tab");
  const [tab, setTab] = useState<Tab>(asked && ["details", "contracts", "documents", "leave", "notes", "history"].includes(asked) ? (asked as Tab) : "details");
  const people = useEmployeePeople(Number(id));
  // the onboarding checklist and the details follow what changes on the page (the owner, 10 Nov 2026: "the details page
  // does not update in time"): a file uploaded, deleted or read into the details, the details saved, a tab opened
  useEffect(() => {
    const onFile = (ev: Event) => {
      const d = (ev as CustomEvent<{ ownerType: string; ownerId: number }>).detail;
      if (d?.ownerType !== "employee" || d.ownerId !== Number(id)) return;
      reload();
      people.reload();
    };
    window.addEventListener(FILE_CHANGED, onFile);
    return () => window.removeEventListener(FILE_CHANGED, onFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const openTab = (t: Tab) => {
    setTab(t);
    people.reload();
  };
  // a checklist step's Open: its tab, then the field to fill in or the kind of document (n: each press lands again)
  const [focus, setFocus] = useState<(OpenTarget & { n: number }) | null>(null);
  const openAt = (t: OpenTarget) => {
    openTab(t.tab);
    setFocus({ ...t, n: Date.now() });
  };
  // recording leave (true) or changing a record of it
  const [leave, setLeave] = useState<boolean | LeaveRow>(false);
  const [closing, setClosing] = useState(false);
  const [note, setNote] = useState(false);
  const [end, setEnd] = useState(false);
  const [endProbation, setEndProbation] = useState(false);
  const [detailsLink, setDetailsLink] = useState(false);
  // the payroll form made from the file (the owner, 24 Nov 2026)
  const [payrollForm, setPayrollForm] = useState(false);
  const { can } = useAuth();
  const [newContract, setNewContract] = useState(false);
  const [toSign, setToSign] = useState(false);
  // "End employment" from a reminder or a finalised outcome (?end=1&date=…): End probation early while on probation,
  // else the exit dialog with the date filled in; once
  const endAsked = sp.get("end") === "1";
  const endOpened = useRef(false);
  // Send for signing from a link (?sign=1: the contract pack ready), or the contract pack from a reminder (?pack=1)
  const signAsked = sp.get("sign") === "1";
  const packAsked = sp.get("pack") === "1";
  useEffect(() => {
    if (!data || endOpened.current) return;
    if (signAsked) {
      endOpened.current = true;
      setToSign(true);
    } else if (packAsked) {
      endOpened.current = true;
      void startContractPack(data.employee.id, nav, toast);
    }
  }, [signAsked, packAsked, data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!endAsked || endOpened.current || !data) return;
    endOpened.current = true;
    const emp = data.employee;
    if (!emp.can.edit || emp.status === "left") return;
    if (can("pay") && inProbation(emp)) setEndProbation(true);
    else setEnd(true);
  }, [endAsked, data]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error)
    return (
      <div className="content">
        <Link to="/team" className="btn btn-ghost btn-sm" style={{ marginBottom: 10 }}>
          <ArrowLeft size={15} /> Employees
        </Link>
        <div className="callout t-bad">{error}</div>
      </div>
    );
  if (!data) return <Loading />;
  const e = data.employee;
  const markLeft = async () => {
    setClosing(true);
    try {
      await api.post(`/api/employees/${e.id}/end`, { status: "left", endDate: e.end_date?.slice(0, 10) ?? null, reason: e.end_reason ?? undefined });
      toast("Marked as left");
      reload();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setClosing(false);
    }
  };
  const del = async (url: string, what: string) => {
    if (!confirm(`Delete this ${what}?`)) return;
    try {
      await api.del(url);
      toast("Deleted");
      reload();
    } catch (err) {
      toast((err as Error).message, true);
    }
  };

  return (
    <div className="content">
      <Link to="/team" className="btn btn-ghost btn-sm" style={{ marginBottom: 10 }}>
        <ArrowLeft size={15} /> Employees
      </Link>
      <div className="page-head">
        <div>
          <h1>
            {e.first_name} {e.last_name}
          </h1>
          <div className="sub row" style={{ gap: 10 }}>
            <span>
              {e.job_title ?? "No job title"} · {e.branch ?? "—"} · {e.employee_no}
            </span>
            {e.status === "left" ? (
              <Badge tone="dim">Left {fmtDate(e.end_date)}</Badge>
            ) : e.status === "notice" ? (
              <Badge tone="warn">Serving notice until {fmtDate(e.end_date)}</Badge>
            ) : daysToStart(e.start_date) ? (
              <Badge tone="violet">
                Anticipated start · {fmtDate(e.start_date)} ({startsIn(daysToStart(e.start_date)!)})
              </Badge>
            ) : inProbation(e) ? (
              <Badge tone="info">On probation</Badge>
            ) : e.start_date ? (
              <Badge tone="good">Active · {tenure(e.start_date)}</Badge>
            ) : (
              <Badge tone="warn">Start date not set</Badge>
            )}
          </div>
        </div>
        <div className="row">
          {e.can.edit && (
            <button className="btn" onClick={() => setNewContract(true)}>
              <FilePlus2 size={16} /> New contract
            </button>
          )}
          <button className="btn" onClick={() => nav(`/letters?employee=${e.id}`)}>
            <FileSignature size={16} /> Letter
          </button>
          {e.can.edit && e.status !== "left" && (
            <button className="btn" onClick={() => setDetailsLink(true)} data-testid="details-link">
              <Link2 size={16} /> Details link
            </button>
          )}
          {e.can.edit && e.status !== "left" && (
            <button className="btn" onClick={() => setPayrollForm(true)} data-testid="payroll-from-file">
              <FileCheck2 size={16} /> Payroll form
            </button>
          )}
          {e.can.edit && e.status !== "left" && (
            <button className="btn" onClick={() => setToSign(true)}>
              <Send size={16} /> Send for signing
            </button>
          )}
          {e.can.edit && (
            <button className="btn" onClick={() => setLeave(true)}>
              <CalendarPlus size={16} /> Record leave
            </button>
          )}
          {e.can.edit && can("pay") && e.status !== "left" && inProbation(e) && (
            <button className="btn" onClick={() => setEndProbation(true)} data-testid="end-probation">
              <Calculator size={16} /> End probation early
            </button>
          )}
          {e.can.edit && (
            <button className="btn btn-ghost" onClick={() => setEnd(true)}>
              <LogOut size={16} /> {e.status === "active" ? "Resignation / exit" : "Change status"}
            </button>
          )}
        </div>
      </div>

      {/* the last day of notice has passed: the one thing left to do is close the file */}
      {e.can.edit && e.status === "notice" && e.end_date && e.end_date.slice(0, 10) < saToday() && (
        <div className="callout t-warn row-between" style={{ marginBottom: 16, gap: 10, flexWrap: "wrap" }}>
          <span>
            <b>Their last day was {fmtDate(e.end_date)}.</b>
          </span>
          <button className="btn btn-sm btn-primary" onClick={() => void markLeft()} disabled={closing}>
            {closing ? "Saving…" : "Mark as left"}
          </button>
        </div>
      )}

      {e.status !== "left" && <ProbationLine id={e.id} p={people.data?.probation} canEdit={e.can.edit} />}
      {e.status !== "left" && <ProRataLine rows={people.data?.proRata} />}

      {data.balances && e.status !== "left" && (
        <div className="grid grid-3 stats" style={{ marginBottom: 16 }}>
          {(["annual", "sick", "family"] as const).map((k) => {
            const b = data.balances![k];
            return (
              <div key={k} className="card card-pad">
                <div className="label">{k === "family" ? "Family responsibility" : `${LEAVE_LABELS[k]} leave`}</div>
                <div className="row" style={{ alignItems: "baseline", gap: 6, marginTop: 6 }}>
                  <span style={{ fontSize: 26, fontWeight: 700, color: b.balance < 0 ? "var(--bad-fg)" : "var(--ink)" }} className="tabular">
                    {b.balance}
                  </span>
                  <span className="muted">of {b.entitled} days left</span>
                </div>
                <div className="dim">
                  {fmtDate(b.from)} – {fmtDate(b.to)}
                  {b.note ? ` · ${b.note}` : ""}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="tabs" role="tablist">
        {(
          [
            ["details", "Details"],
            ["contracts", `Contracts (${data.contracts.length + (data.contractFiles?.length ?? 0)})`],
            ["documents", "Personnel file"],
            ["leave", `Leave (${data.leave.length})`],
            ["notes", `Notes & warnings (${data.notes.length})`],
            ["history", "History"],
          ] as const
        ).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => openTab(k)}>
            {l}
          </button>
        ))}
      </div>

      {tab === "details" && (
        <div className="stack">
          <OffboardingCard id={e.id} o={people.data?.offboarding ?? null} canEdit={e.can.edit} onChanged={people.reload} />
          {e.status !== "left" && (
            <OnboardingCard id={e.id} o={people.data?.onboarding ?? null} canEdit={e.can.edit} onOpen={openAt} onChanged={people.reload} onDetailsLink={() => setDetailsLink(true)} />
          )}
          <ContractSummary contracts={data.contracts} files={data.contractFiles ?? []} canEdit={e.can.edit} onNew={() => setNewContract(true)} onOpen={() => setTab("contracts")} />
          <DetailsForm e={e} focus={focus?.tab === "details" && focus.field ? { field: focus.field, n: focus.n } : null} onSaved={(n, followed) => { reload(); people.reload(); toast(!n ? "Nothing had changed" : followed.length ? `Saved. Brought up to date: ${followed.join(", ")}.` : `Saved. ${n} change${n === 1 ? "" : "s"} added to the history.`); }} />
          {data.recruitment && <RecruitmentCard r={data.recruitment} />}
        </div>
      )}
      {tab === "contracts" && <EmployeeContracts employeeId={e.id} contracts={data.contracts} files={data.contractFiles ?? []} canEdit={e.can.edit} />}
      {tab === "history" && <EmployeeHistory employeeId={e.id} />}
      {tab === "documents" && e.can.edit && <DuplicatesBar employeeId={e.id} />}
      {tab === "documents" && (
        <DocumentsCard
          ownerType="employee"
          ownerId={e.id}
          canEdit={e.can.edit}
          categories={PERSONNEL_UPLOADS}
          checklist={PERSONNEL_FILE}
          openAt={focus?.tab === "documents" && focus.category ? { category: focus.category, n: focus.n } : null}
          title="Personnel file"
          extra={<HrDocsInProgress employeeId={e.id} canEdit={e.can.edit} />}
        />
      )}
      {tab === "leave" && (
        <div className="card">
          <div className="card-head">
            <h3>Leave taken</h3>
            {e.can.edit && (
              <button className="btn btn-sm btn-primary" onClick={() => setLeave(true)}>
                <Plus size={14} /> Record leave
              </button>
            )}
          </div>
          {!data.leave.length ? (
            <div className="card-body muted">No leave recorded.</div>
          ) : (
            <table className="tbl stackable">
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Dates</th>
                  <th className="num">Days</th>
                  <th>Note</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.leave.map((l) => (
                  <tr key={l.id}>
                    <td className="primary" data-label="Type">
                      {LEAVE_LABELS[l.type]}
                    </td>
                    <td data-label="Dates">
                      {fmtDate(l.start_date)}
                      {l.end_date !== l.start_date ? ` – ${fmtDate(l.end_date)}` : ""}
                    </td>
                    <td data-label="Days" className="num tabular">
                      {Number(l.days)}
                    </td>
                    <td data-label="Note" className="dim">
                      {l.note}
                    </td>
                    <td className="num">
                      {e.can.edit && (
                        <span className="row" style={{ gap: 2, justifyContent: "flex-end", flexWrap: "nowrap" }}>
                          <button className="icon-btn" aria-label="Change this leave" title="Change" onClick={() => setLeave(l)}>
                            <Pencil size={15} />
                          </button>
                          <button className="icon-btn" aria-label="Delete leave record" onClick={() => del(`/api/leave/${l.id}`, "leave record")}>
                            <Trash2 size={15} />
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      {tab === "notes" && (
        <div className="card">
          <div className="card-head">
            <div>
              <h3>Notes, performance & discipline</h3>
            </div>
            {e.can.edit && (
              <button className="btn btn-sm btn-primary" onClick={() => setNote(true)}>
                <Plus size={14} /> Add
              </button>
            )}
          </div>
          {!data.notes.length ? (
            <div className="card-body muted">Nothing recorded.</div>
          ) : (
            data.notes.map((n) => {
              const expired = n.valid_until && new Date(n.valid_until) < new Date();
              return (
                <div key={n.id} className="doc-row" style={{ alignItems: "flex-start" }}>
                  <div style={{ flex: 1 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <Badge tone={expired ? "dim" : NOTE_KINDS[n.kind]?.tone}>{NOTE_KINDS[n.kind]?.label}</Badge>
                      <b>{n.title}</b>
                    </div>
                    {n.body && <div className="pre" style={{ marginTop: 6 }}>{n.body}</div>}
                    <div className="dim" style={{ marginTop: 4 }}>
                      {fmtDate(n.created_at)} · {n.author ?? "—"}
                      {n.valid_until ? ` · ${expired ? "expired" : "valid until"} ${fmtDate(n.valid_until)}` : ""}
                    </div>
                  </div>
                  {e.can.edit && (
                    <button className="icon-btn" aria-label="Delete record" onClick={() => del(`/api/notes/${n.id}`, "record")}>
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {leave && (
        <LeaveModal
          employeeId={e.id}
          balances={data.balances}
          daysPerWeek={e.days_per_week}
          record={leave === true ? undefined : leave}
          onClose={() => setLeave(false)}
          onDone={() => {
            toast(leave === true ? "Leave recorded" : "Leave changed");
            setLeave(false);
            reload();
          }}
        />
      )}
      {note && <NoteModal employeeId={e.id} onClose={() => setNote(false)} onDone={() => { setNote(false); reload(); toast("Added to the record"); }} />}
      {payrollForm && <PayrollFromFileModal employeeId={e.id} name={`${e.first_name} ${e.last_name}`} onClose={() => setPayrollForm(false)} onDone={() => { reload(); people.reload(); }} />}
      {detailsLink && <DetailsLinkModal employeeId={e.id} name={`${e.first_name} ${e.last_name}`} onClose={() => setDetailsLink(false)} />}
      {endProbation && (
        <EndProbationModal
          employeeId={e.id}
          onClose={() => setEndProbation(false)}
          onDone={() => {
            setEndProbation(false);
            reload();
            people.reload();
          }}
        />
      )}
      {end && (
        <EndModal
          e={e}
          initial={endAsked ? { status: "left", endDate: sp.get("date") ?? "", reason: sp.get("why") === "probation" ? "Probation not confirmed" : "Dismissed — misconduct" } : undefined}
          onClose={() => setEnd(false)}
          onDone={() => {
            setEnd(false);
            reload();
            toast("Employment status saved");
          }}
        />
      )}
      {newContract && <NewContractModal employeeId={e.id} onClose={() => setNewContract(false)} onCreated={(cid) => nav(`/contracts/${cid}`)} />}
      {toSign && <SendForSigning employeeId={e.id} again={signAsked && sp.get("again") === "1"} onClose={() => setToSign(false)} />}
    </div>
  );
}

function Sensitive({ value }: { value: string | null }) {
  if (value === MASK)
    return (
      <span className="dim row" style={{ gap: 5 }}>
        <Lock size={13} /> Restricted
        <UnlockButton />
      </span>
    );
  return <>{value || "—"}</>;
}

/** The protected details as the form starts them (only while they can be seen). */
const protectedStart = (e: Employee): Record<string, string> => ({
  dateOfBirth: e.date_of_birth?.slice(0, 10) ?? "",
  emergencyContact: e.emergency_contact ?? "",
  address: e.address ?? "",
  idNumber: e.id_number ?? "",
  taxNumber: e.tax_number ?? "",
  bank: e.bank ?? "",
});

/** Fields kept protected: Open on one of these asks for the password first. */
const PROTECTED_FIELDS = new Set(["idNumber", "taxNumber", "bank", "address", "dateOfBirth", "emergencyContact"]);

function DetailsForm({ e, onSaved, focus }: { e: Employee; onSaved: (changed: number, followed: string[]) => void; focus?: { field: string; n: number } | null }) {
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState<Record<string, string>>({});
  const [initial, setInitial] = useState<Record<string, string>>({});
  const lists = useStaffSuggestions();
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const guard = useUnsavedChanges(edit && JSON.stringify(f) !== JSON.stringify(initial), "the changes to this employee file");
  const { mayUnlock } = useProtected();
  // unlocked while editing (the owner, 10 Nov 2026: "cant edit her or add her ID bank details"): the protected details
  // join the form as they are on file, and what has been typed already stays
  useEffect(() => {
    if (!edit || !e.can.sensitive || "idNumber" in f) return;
    const shown = protectedStart(e);
    setF((x) => ({ ...x, ...shown }));
    setInitial((x) => ({ ...x, ...shown }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit, e]);
  // a checklist step's Open (SARS tax number, bank details, emergency contact): the form opens on that field, after the
  // password when it's a protected one
  const waiting = useRef<string | null>(null);
  const landOn = (field: string) => {
    if (!edit) startEdit();
    window.setTimeout(() => {
      const el = document.querySelector<HTMLInputElement>(`[data-field="${field}"]`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      el?.focus({ preventScroll: true });
    }, 120);
  };
  useEffect(() => {
    if (!focus) return;
    if (PROTECTED_FIELDS.has(focus.field) && !e.can.sensitive) {
      if (!mayUnlock) return void toast("Only Directors and HR Managers can add ID, tax, bank and contact details.", true);
      waiting.current = focus.field;
      requestUnlock();
      return;
    }
    landOn(focus.field);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.n]);
  useEffect(() => {
    if (!e.can.sensitive || !waiting.current) return;
    const f = waiting.current;
    waiting.current = null;
    landOn(f);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [e.can.sensitive]);
  const startEdit = () => {
    const start: Record<string, string> = {
      firstName: e.first_name,
      lastName: e.last_name,
      email: e.email ?? "",
      phone: e.phone ?? "",
      // protected details are only in the form while they can be seen (unlocked)
      ...(e.can.sensitive ? protectedStart(e) : {}),
      ...(e.can.pay ? { salary: e.salary != null ? String(e.salary) : "" } : {}),
      jobTitle: e.job_title ?? "",
      department: e.department ?? "",
      branch: e.branch ?? "",
      manager: e.manager ?? "",
      employmentType: natureOfEmployment(e),
      contractType: e.contract_type ?? "",
      contractTypeOther: e.contract_type_other ?? "",
      startDate: e.start_date?.slice(0, 10) ?? "",
      probationMonths: String(e.probation_months),
      probationEndDate: e.probation_end_date?.slice(0, 10) ?? "",
      contractEndDate: e.contract_end_date?.slice(0, 10) ?? "",
      daysPerWeek: String(e.days_per_week ?? 5),
      workingHours: e.working_hours ?? "",
      weeklyHours: e.weekly_hours ?? "",
      payDay: e.pay_day ?? "",
      commission: e.commission ?? "",
      duties: (e.duties ?? []).join("\n"),
      notes: e.notes ?? "",
    };
    setF(start);
    setInitial(start);
    setEdit(true);
  };
  const save = async () => {
    const body: Record<string, unknown> = { ...f };
    body.duties = f.duties.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 10);
    body.probationMonths = Number(f.probationMonths) || 0;
    body.daysPerWeek = Number(f.daysPerWeek) || null;
    if ("salary" in f) body.salary = f.salary.trim() === "" ? null : parseAmount(f.salary);
    body.startDate = f.startDate || null;
    body.contractType = f.contractType || null;
    body.probationEndDate = f.contractType === "probationary" ? f.probationEndDate || null : null;
    body.contractEndDate = f.contractType === "fixed_term" || f.contractType === "temporary" ? f.contractEndDate || null : null;
    if ("dateOfBirth" in f) body.dateOfBirth = f.dateOfBirth || null;
    // the server refuses the save if someone else changed the file in the meantime
    body.expectedUpdatedAt = e.updated_at ?? null;
    setBusy(true);
    try {
      const r = await api.put<{ changed: string[]; contractsUpdated?: number; lettersCorrected?: string[] }>(`/api/employees/${e.id}`, body);
      setEdit(false);
      // the documents that followed the file (draft contracts, letters not yet sent): said, so nothing needs checking
      const followed = [r.contractsUpdated ? `the draft contract${r.contractsUpdated === 1 ? "" : "s"}` : "", ...[...new Set(r.lettersCorrected ?? [])].map((t) => `the ${t}`)].filter(Boolean);
      onSaved(r.changed?.length ?? 0, followed);
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  /** Contract fields change the document wording too, unless HR has written their own wording. */
  const setContract = (patch: Record<string, string>) => {
    const next = { ...f, ...patch };
    if (patch.startDate !== undefined || patch.probationMonths !== undefined || patch.contractType !== undefined) {
      const auto = probationEnd(next.startDate, Number(next.probationMonths));
      const prevAuto = probationEnd(f.startDate, Number(f.probationMonths));
      if (auto && (!f.probationEndDate || f.probationEndDate === prevAuto)) next.probationEndDate = auto;
    }
    const wording = (x: Record<string, string>) =>
      contractTypeWording({
        contract_type: x.contractType,
        contract_type_other: x.contractTypeOther,
        start_date: x.startDate || null,
        probation_months: Number(x.probationMonths) || 0,
        probation_end_date: x.probationEndDate || null,
        contract_end_date: x.contractEndDate || null,
      });
    const old = wording(f);
    if (!f.employmentType || f.employmentType === old || f.employmentType === "Permanent — indefinite duration") next.employmentType = wording(next) || f.employmentType;
    setF(next);
  };
  const inp = (k: string, label: string, type = "text", hint?: string) => (
    <Field label={label} hint={hint}>
      <input className="input" type={type} value={f[k] ?? ""} onChange={(ev) => setF({ ...f, [k]: ev.target.value })} data-field={k} />
    </Field>
  );
  // job title, department and manager: chosen from what's in use, or a new one typed
  const pick = (k: "jobTitle" | "department" | "manager", label: string, options: string[], hint?: string) => (
    <Field label={label} hint={hint}>
      <PickOrType label={`New ${label.toLowerCase()}`} value={f[k] ?? ""} options={options} onChange={(v) => setF({ ...f, [k]: v })} />
    </Field>
  );

  if (edit)
    return (
      <div className="card card-pad stack">
        {guard.dialog}
        <h3>Personal</h3>
        <div className="grid grid-3">
          {inp("firstName", "First name")}
          {inp("lastName", "Surname")}
          {inp("phone", "Cell number")}
          {inp("email", "Email")}
        </div>
        {!e.can.sensitive && mayUnlock && (
          <>
            <h3>Protected details</h3>
            <div>
              <button type="button" className="btn" onClick={requestUnlock} data-testid="unlock-protected">
                <Lock size={15} /> Unlock to add or change ID, tax, bank and address
              </button>
            </div>
          </>
        )}
        {e.can.sensitive && (
          <>
            <h3>Protected details</h3>
            <div className="grid grid-2">
              {inp("dateOfBirth", "Date of birth", "date")}
              {inp("emergencyContact", "Emergency contact", "text", "name & number")}
              <Field label="ID / passport number">
                <input
                  className="input"
                  value={f.idNumber ?? ""}
                  onChange={(ev) => {
                    const sa = checkSaId(ev.target.value);
                    setF({ ...f, idNumber: ev.target.value, ...(sa.kind === "sa" && sa.ok && !f.dateOfBirth ? { dateOfBirth: sa.dob } : {}) });
                  }}
                  autoComplete="off"
                  maxLength={40}
                />
                <IdHint value={f.idNumber ?? ""} dob={f.dateOfBirth === MASK ? null : f.dateOfBirth} />
              </Field>
              {inp("taxNumber", "SARS tax number")}
              {inp("address", "Residential address")}
              {inp("bank", "Bank details", "text", "bank, account number, branch code")}
            </div>
          </>
        )}
        <h3>Job</h3>
        <div className="grid grid-3">
          {pick("jobTitle", "Job title", lists.titles)}
          {pick("department", "Department", lists.departments)}
          {inp("branch", "Branch / place of work")}
          {pick("manager", "Reports to", lists.managers, "name and title")}
          <Field label="Contract type">
            <select className="select" value={f.contractType} onChange={(ev) => setContract({ contractType: ev.target.value })}>
              <option value="">Choose…</option>
              {CONTRACT_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </Field>
          {f.contractType === "other" && (
            <Field label="Other: specify">
              <input className="input" value={f.contractTypeOther} onChange={(ev) => setContract({ contractTypeOther: ev.target.value })} />
            </Field>
          )}
          <Field label="Start date">
            <input className="input" type="date" value={f.startDate} onChange={(ev) => setContract({ startDate: ev.target.value })} />
          </Field>
          {f.contractType === "probationary" && (
            <Field label="Probation ends" hint={probationEnd(f.startDate, Number(f.probationMonths)) ? "from the start date" : undefined}>
              <input className="input" type="date" value={f.probationEndDate} onChange={(ev) => setContract({ probationEndDate: ev.target.value })} />
            </Field>
          )}
          {(f.contractType === "fixed_term" || f.contractType === "temporary") && (
            <Field label="Contract ends">
              <input className="input" type="date" value={f.contractEndDate} onChange={(ev) => setContract({ contractEndDate: ev.target.value })} />
            </Field>
          )}
          <Field label="Probation (months)">
            <input className="input" type="number" min={0} max={12} value={f.probationMonths} onChange={(ev) => setContract({ probationMonths: ev.target.value })} />
          </Field>
          {inp("employmentType", "Nature of employment", "text", "wording in documents; filled in from the contract type")}
          <Field label="Days worked a week" hint="sets leave: 15 days a year for 5 days, 18 for 6">
            <select className="select" value={f.daysPerWeek} onChange={(ev) => setF({ ...f, daysPerWeek: ev.target.value })}>
              {[5, 6, 7, 4, 3, 2, 1].map((n) => (
                <option key={n} value={n}>
                  {n === 5 ? "5 (Mon–Fri)" : n === 6 ? "6 (Mon–Sat)" : n}
                </option>
              ))}
            </select>
          </Field>
          {inp("workingHours", "Working days and hours")}
          {inp("weeklyHours", "Ordinary hours per week")}
          {e.can.pay && inp("salary", "Gross monthly salary (R)", "text")}
          {inp("payDay", "Pay day")}
          {inp("commission", "Commission / incentives")}
        </div>
        <Field label="Key duties" hint="one per line, up to 10">
          <textarea className="textarea" rows={6} value={f.duties} onChange={(ev) => setF({ ...f, duties: ev.target.value })} />
        </Field>
        <Field label="Notes">
          <textarea className="textarea" rows={3} value={f.notes} onChange={(ev) => setF({ ...f, notes: ev.target.value })} />
        </Field>
        <div className="row">
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
          <button className="btn" onClick={() => setEdit(false)} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    );

  const row = (k: string, v: React.ReactNode) => (
    <div key={k} style={{ display: "contents" }}>
      <dt className="muted">{k}</dt>
      <dd style={{ margin: 0 }}>{v || "—"}</dd>
    </div>
  );
  return (
    <div className="grid grid-2">
      <div className="card card-pad">
        <div className="row-between" style={{ marginBottom: 12 }}>
          <h3>Personal</h3>
          {e.can.edit && (
            <button className="btn btn-sm" onClick={startEdit}>
              Edit
            </button>
          )}
        </div>
        <dl className="kv">
          {row("Cell", e.phone)}
          {row("Email", e.email)}
          {row("Date of birth", e.date_of_birth === MASK ? <Sensitive value={MASK} /> : e.date_of_birth ? fmtDate(e.date_of_birth) : null)}
          {row("Emergency contact", <Sensitive value={e.emergency_contact} />)}
          {row("ID number", <Sensitive value={e.id_number} />)}
          {row("Tax number", <Sensitive value={e.tax_number} />)}
          {row("Address", <Sensitive value={e.address} />)}
          {row("Bank", <Sensitive value={e.bank} />)}
        </dl>
      </div>
      <div className="card card-pad">
        <div className="row-between" style={{ marginBottom: 12 }}>
          <h3>Job</h3>
          {e.can.edit && (
            <button className="btn btn-sm" onClick={startEdit}>
              Edit
            </button>
          )}
        </div>
        <dl className="kv">
          {row("Job title", e.job_title)}
          {row("Department", e.department)}
          {row("Branch", e.branch)}
          {row("Reports to", e.manager)}
          {row("Contract type", contractTypeLabel(e.contract_type, e.contract_type_other) || null)}
          {row("Nature of employment", natureOfEmployment(e))}
          {e.contract_type === "probationary" && row("Probation ends", (e.probation_end_date || probationEnd(e.start_date, e.probation_months)) ? fmtDate((e.probation_end_date || probationEnd(e.start_date, e.probation_months))!) : null)}
          {(e.contract_type === "fixed_term" || e.contract_type === "temporary") && row("Contract ends", e.contract_end_date ? fmtDate(e.contract_end_date) : null)}
          {row("Start date", e.start_date ? `${fmtDate(e.start_date)} (${tenure(e.start_date, e.end_date)})` : null)}
          {row("Probation", `${e.probation_months} months`)}
          {row("Days worked a week", String(e.days_per_week ?? 5))}
          {row("Hours", [e.working_hours, e.weekly_hours].filter(Boolean).join(" · "))}
          {row("Gross salary", e.can.pay ? (e.salary != null ? `${fmtRand(e.salary)} per month` : null) : <Sensitive value="•••••••" />)}
          {row("Pay day", e.pay_day)}
          {row("Commission", e.commission)}
        </dl>
        {!!e.duties?.length && (
          <>
            <div className="label" style={{ marginTop: 14 }}>
              Key duties
            </div>
            <ol style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              {e.duties.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ol>
          </>
        )}
        {e.end_reason && <div className="callout t-dim" style={{ marginTop: 12 }}>Exit: {e.end_reason}</div>}
      </div>
    </div>
  );
}

type LeaveRow = Detail["leave"][number];

function NoteModal({ employeeId, onClose, onDone }: { employeeId: number; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState("note");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isWarning = kind.endsWith("warning");
  const setKindDefault = (k: string) => {
    setKind(k);
    const months = k === "verbal_warning" ? 3 : k === "written_warning" ? 6 : k === "final_warning" ? 12 : 0;
    setValidUntil(months ? addMonths(saToday(), months) : "");
  };
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.post(`/api/employees/${employeeId}/notes`, { kind, title, body, validUntil: validUntil || null });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Add to record"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Type">
          <select className="select" value={kind} onChange={(e) => setKindDefault(e.target.value)}>
            {Object.entries(NOTE_KINDS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Title">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={isWarning ? "e.g. Late for first route — 3rd time in 4 weeks" : ""} />
        </Field>
        <Field label="Details">
          <textarea className="textarea" rows={5} value={body} onChange={(e) => setBody(e.target.value)} placeholder={isWarning ? "What happened, what was agreed, the employee's response, and what happens if it repeats." : ""} />
        </Field>
        {isWarning && (
          <Field label="Valid until">
            <input className="input" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
          </Field>
        )}
        {isWarning && <div className="callout t-info">LRA Sch. 8: the employee must have heard the concern and had a chance to respond.</div>}
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}

function EndModal({
  e,
  initial,
  onClose,
  onDone,
}: {
  e: Employee;
  /** from a decided end (a dismissal, a probation not confirmed): filled in */
  initial?: { status: "notice" | "left"; endDate: string; reason: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const [status, setStatus] = useState<"notice" | "left" | "active">(initial?.status ?? (e.status === "active" ? "notice" : e.status));
  const [endDate, setEndDate] = useState(initial?.endDate || (e.end_date?.slice(0, 10) ?? ""));
  const [reason, setReason] = useState(initial?.reason ?? e.end_reason ?? "Resigned");
  // worked, or paid in lieu: Pay's "Fill this month" adds the notice pay for the last month
  const [notice, setNotice] = useState<"worked" | "paid">((e as Employee & { end_notice?: string | null }).end_notice === "paid" ? "paid" : "worked");
  const weeks = noticeWeeks(e.start_date, endDate || saToday());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    try {
      await api.post(`/api/employees/${e.id}/end`, { status, endDate: endDate || null, reason, notice: status === "active" ? null : notice });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Employment status"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="seg" role="group" aria-label="Employment status">
          {(
            [
              ["active", "Active"],
              ["notice", "Serving notice"],
              ["left", "Has left"],
            ] as const
          ).map(([k, l]) => (
            <button key={k} aria-pressed={status === k} onClick={() => setStatus(k)}>
              {l}
            </button>
          ))}
        </div>
        {status !== "active" && (
          <>
            <Field label={status === "notice" ? "Last working day" : "Date left"}>
              <input className="input" type="date" value={endDate} onChange={(ev) => setEndDate(ev.target.value)} />
            </Field>
            <Field label="Reason">
              <select className="select" value={reason} onChange={(ev) => setReason(ev.target.value)}>
                <option>Resigned</option>
                <option>Dismissed — misconduct</option>
                <option>Dismissed — poor performance</option>
                <option>Retrenched (operational requirements)</option>
                <option>Fixed-term contract ended</option>
                <option>Probation not confirmed</option>
                <option>Retired</option>
                <option>Deceased</option>
                <option>Other</option>
              </select>
            </Field>
            <Field label={`Notice: ${weeks} week${weeks === 1 ? "" : "s"} (BCEA s37)`}>
              <div className="seg" role="group" aria-label="Notice">
                {(
                  [
                    ["worked", "Worked"],
                    ["paid", "Paid in lieu"],
                  ] as const
                ).map(([k, l]) => (
                  <button key={k} type="button" aria-pressed={notice === k} onClick={() => setNotice(k)} data-testid={`end-notice-${k}`}>
                    {l}
                  </button>
                ))}
              </div>
            </Field>
          </>
        )}
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}

const SUMMARY_LABEL: Record<string, string> = {
  draft: "Contract being prepared:",
  sent: "Contract waiting for signature:",
  signed: "Contract signed:",
  active: "Contract in force:",
  ended: "Contract ended:",
};

/** One line on the Details tab: the contract in force, or the obvious next step. */
function ContractSummary({ contracts, files, canEdit, onNew, onOpen }: { contracts: Detail["contracts"]; files: ContractFile[]; canEdit: boolean; onNew: () => void; onOpen: () => void }) {
  const nav = useNavigate();
  const active = contracts.find((c) => c.status === "active");
  const pending = contracts.find((c) => c.status === "draft" || c.status === "sent" || c.status === "signed");
  // someone who has left: the contract that ended, not "no contract yet"
  const ended = contracts.filter((c) => c.status === "ended").sort((a, b) => b.version - a.version)[0];
  const show = pending ?? active ?? ended;
  return (
    <div className="card card-pad row-between">
      <div className="row" style={{ gap: 10, minWidth: 0 }}>
        <FileSignature size={18} color="var(--brand)" />
        {show ? (
          <span>
            <b>{SUMMARY_LABEL[show.status] ?? "Contract:"}</b> {show.title} v{show.version} <ContractStatusBadge status={show.status} />
            {(show.status === "active" || show.status === "signed") && show.effective_date ? <span className="dim"> from {fmtDate(show.effective_date)}</span> : null}
          </span>
        ) : files.length ? (
          // in the personnel file, not recorded as the contract yet
          <span>
            <b>Contract on file:</b> {files[0]!.filename}
          </span>
        ) : (
          <b>No employment contract yet.</b>
        )}
      </div>
      <div className="row" style={{ gap: 6 }}>
        {show && (
          <button className="btn btn-sm" onClick={() => nav(`/contracts/${show.id}`)}>
            Open contract
          </button>
        )}
        {!show && files.length > 0 && (
          <button className="btn btn-sm" onClick={onOpen}>
            Open
          </button>
        )}
        {!show && !files.length && canEdit && (
          <button className="btn btn-sm btn-primary" onClick={onNew}>
            <FilePlus2 size={14} /> New contract
          </button>
        )}
      </div>
    </div>
  );
}

/** Where this employee came from: candidate, vacancy, assessment result and interview scores. */
function RecruitmentCard({ r }: { r: Recruitment }) {
  const c = r.candidate;
  const a = r.assessment;
  const link = (to: string, text: string) => (r.canOpen ? <Link to={to}>{text}</Link> : <span>{text}</span>);
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h3>Recruitment</h3>
          <div className="dim">
            From recruitment{r.hiredAt ? `, hired ${fmtDate(r.hiredAt)}` : ""}.
          </div>
        </div>
        {r.canOpen && !c.anonymised_at && (
          <Link className="btn btn-sm" to={`/candidates/${c.id}`}>
            <BriefcaseBusiness size={14} /> Candidate record
          </Link>
        )}
      </div>
      <div className="card-body grid grid-3">
        <div>
          <div className="label">Vacancy</div>
          <div style={{ fontWeight: 600, marginTop: 4 }}>{c.vacancy_id && c.vacancy_title ? link(`/vacancies/${c.vacancy_id}`, c.vacancy_title) : (c.role_title ?? "—")}</div>
          <div className="dim" style={{ marginTop: 4 }}>
            Applied {fmtDate(c.applied_at ?? c.created_at)}
            {c.source ? ` · ${c.source}` : ""}
          </div>
          <div className="dim">Stage: {stageLabel(c.stage)}</div>
        </div>
        <div>
          <div className="label">Assessment</div>
          {a ? (
            <div className="ct-recruit" style={{ marginTop: 6 }}>
              <ScoreRing value={a.overall} size={56} label={`Assessment score ${a.overall ?? "not marked"}`} />
              <div className="stack" style={{ gap: 4 }}>
                {a.recommendation && a.recommendation !== "pending" && <Badge tone={recommendationTone(a.recommendation)}>{recommendationLabel(a.recommendation)}</Badge>}
                {a.outcome ? (
                  <Badge tone={a.outcome === "passed" ? "good" : "bad"}>{a.outcome === "passed" ? "Passed (confirmed)" : "Unsuccessful (confirmed)"}</Badge>
                ) : (
                  <span className="dim">Outcome not confirmed</span>
                )}
                <span className="dim">{link(`/tests/${a.id}`, `${a.role_title} · ${fmtDate(a.submitted_at)}`)}</span>
              </div>
            </div>
          ) : (
            <div className="dim" style={{ marginTop: 4 }}>
              No assessment on file.
            </div>
          )}
        </div>
        <div>
          <div className="label">Interviews</div>
          {r.interviews.length ? (
            <ul className="ct-recruit-list" style={{ marginTop: 6 }}>
              {r.interviews.map((i) => (
                <li key={i.id}>
                  <span>
                    {link(`/interviews/${i.id}`, i.template_title)}
                    <span className="dim"> · {fmtDate(i.date)}</span>
                  </span>
                  <span className="tabular">
                    {i.total != null ? <b>{i.total}/100</b> : <span className="dim">{i.status === "completed" ? "no score" : "not finished"}</span>}
                    {i.decision && i.decision !== "Incomplete" ? <span className="dim"> · {i.decision}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="dim" style={{ marginTop: 4 }}>
              No interviews on file.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** from: where a change came from when it wasn't typed on the file ("from the contract", "from a document the AI read") */
type HistoryChange = { id: number; field: string; label: string; old: string | null; new: string | null; hidden: boolean; at: string; by: string | null; from?: string | null };

const DATE_FIELDS = new Set(["start_date", "end_date", "date_of_birth"]);
const STATUS_TEXT: Record<string, string> = { active: "Active", notice: "Serving notice", left: "Has left" };
function historyValue(field: string, v: string | null) {
  if (v === null || v === MASK) return v;
  if (DATE_FIELDS.has(field)) return fmtDate(v);
  if (field === "salary") return fmtRand(Number(v));
  if (field === "status") return STATUS_TEXT[v] ?? v;
  if (field === "duties") {
    try {
      return (JSON.parse(v) as string[]).join("; ");
    } catch {
      return v;
    }
  }
  return v;
}

/** Who changed what on this file, grouped by save. */
function EmployeeHistory({ employeeId }: { employeeId: number }) {
  const { data, error } = useLoad(() => api.get<{ changes: HistoryChange[] }>(`/api/employees/${employeeId}/history`), [employeeId]);
  if (error) return <div className="callout t-bad">{error}</div>;
  if (!data) return <Loading />;
  const groups: { at: string; by: string | null; from: string | null; changes: HistoryChange[] }[] = [];
  for (const ch of data.changes) {
    const g = groups[groups.length - 1];
    if (g && g.at === ch.at && g.by === ch.by && g.from === (ch.from ?? null)) g.changes.push(ch);
    else groups.push({ at: ch.at, by: ch.by, from: ch.from ?? null, changes: [ch] });
  }
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h3>Change history</h3>
        </div>
      </div>
      {!groups.length ? (
        <Empty icon={<History size={30} />} title="No changes yet">
          When someone edits this file, what they changed appears here.
        </Empty>
      ) : (
        <div className="card-body">
          <ol className="ct-timeline">
            {groups.map((g, i) => (
              <li key={i}>
                <div className="what">
                  {g.changes.length} change{g.changes.length === 1 ? "" : "s"}
                </div>
                <div className="when">
                  {fmtDateTime(g.at)} · {g.by ?? "System"}
                  {g.from ? ` · ${g.from}` : ""}
                </div>
                <div className="changes">
                  {g.changes.map((ch) => (
                    <ChangeLine key={ch.id} label={ch.label} old={historyValue(ch.field, ch.old)} now={historyValue(ch.field, ch.new)} hidden={ch.hidden} />
                  ))}
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
