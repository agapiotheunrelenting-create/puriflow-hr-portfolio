// End Probation Early (the owner, 22 Nov 2026): the last working day, the days as actually worked, and the pay they
// come to, worked out as HR types (shared/probationpay.ts, the same calculation the server saves). Confirming files the
// pay and payslip, records that they left, and opens the termination form filled in.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, Mail, Plus, Trash2 } from "lucide-react";
import { defaultAttendance, probationPay, type AttendanceDay, type MinimumWage, type NoticeChoice, type TaxThreshold } from "@shared/probationpay";
import { saToday } from "@shared/sa-time";
import { ApiError, api, downloadFile, fmtDate, fmtRand } from "../../api";
import { Field, Loading, Modal, useLoad, useToast } from "../../ui";
import "../../styles/endprobation.css";

type Facts = {
  name: string;
  position: string | null;
  salary: number | null;
  start: string | null;
  review: string | null;
  reviewFrom: "agreement" | "file" | "start week" | null;
  weeklyHours: number;
  daysPerWeek: number;
  age: number | null;
  minimumWages: MinimumWage[];
  taxThresholds: TaxThreshold[];
  uifRate: number;
  uifCeiling: number;
  holidays: Record<string, string>;
  /** on the day-to-day probation agreement: the days worked only, by default */
  dayToDay: boolean;
  /** leave already recorded, by day */
  leave: Record<string, string>;
};
type Line = { label: string; amount: number };
type Values = {
  lastDay: string;
  attendance: AttendanceDay[];
  notice: NoticeChoice;
  noticeReason?: string;
  leavePay: boolean;
  ordinarilySundays?: boolean;
  otherEarnings: Line[];
  otherDeductions: Line[];
  paye: number | null;
  category: string;
  reason: string;
};
type Loaded = { facts: Facts; refusal: string | null; categories: string[]; payPeriods: string[]; draft: { values: Values | null; updatedAt: string } | null };
type Done = { period: string; payslipDocumentId: number | null; payslipProblem: string | null; calculationDocumentId: number; termination: Record<string, string> };

const NOTICE: [NoticeChoice, string][] = [
  ["dayToDay", "Days worked only"],
  ["paid", "Paid in lieu"],
  ["worked", "Worked"],
  ["summary", "Summary dismissal"],
];
const minDate = (a: string, b: string | null) => (b && b < a ? b : a);
const short = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export function EndProbationModal({ employeeId, onClose, onDone }: { employeeId: number; onClose: () => void; onDone: () => void }) {
  const load = useLoad(() => api.get<Loaded>(`/api/employees/${employeeId}/probation-ending`), [employeeId]);
  if (!load.data)
    return (
      <Modal title="End probation early" onClose={onClose}>
        {load.error ? <div className="callout t-bad">{load.error}</div> : <Loading />}
      </Modal>
    );
  return <Wizard employeeId={employeeId} loaded={load.data} onClose={onClose} onDone={onDone} />;
}

function Wizard({ employeeId, loaded, onClose, onDone }: { employeeId: number; loaded: Loaded; onClose: () => void; onDone: () => void }) {
  const f = loaded.facts;
  const toast = useToast();
  const nav = useNavigate();
  const today = saToday();
  const maxDay = minDate(today, f.review);
  // the days as scheduled, less leave already recorded and months already paid through Pay
  const schedule = (lastDay: string) =>
    defaultAttendance(f.start ?? lastDay, lastDay, { daysPerWeek: f.daysPerWeek, holidays: f.holidays, leave: f.leave, paidMonths: loaded.payPeriods.filter((p) => p < lastDay.slice(0, 7)) });
  const fresh = (lastDay: string): Values => ({
    lastDay,
    attendance: schedule(lastDay),
    // the day-to-day agreement: only the days worked (the owner, 23 Nov 2026); otherwise a week's notice in lieu
    notice: f.dayToDay ? "dayToDay" : "paid",
    leavePay: false,
    otherEarnings: [],
    otherDeductions: [],
    paye: null,
    category: "Dismissal — incapacity or poor performance",
    reason: "",
  });
  const [v, setV] = useState<Values>(() => loaded.draft?.values ?? fresh(f.start && f.start > maxDay ? f.start : maxDay));
  const [since, setSince] = useState<string | null>(loaded.draft?.updatedAt ?? null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<"save" | "confirm" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const set = (patch: Partial<Values>) => {
    setV((x) => ({ ...x, ...patch }));
    setDirty(true);
  };
  // a new last day: its days as scheduled, keeping what was already corrected
  const setLastDay = (lastDay: string) => {
    if (!lastDay) return;
    const kept = new Map(v.attendance.map((a) => [a.date, a]));
    set({ lastDay, attendance: schedule(lastDay).map((a) => kept.get(a.date) ?? a) });
  };
  const setDay = (i: number, patch: Partial<AttendanceDay>) => set({ attendance: v.attendance.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  const r = useMemo(
    () =>
      probationPay({
        salary: f.salary ?? 0,
        weeklyHours: f.weeklyHours,
        daysPerWeek: f.daysPerWeek,
        ordinarilySundays: v.ordinarilySundays,
        start: f.start ?? v.lastDay,
        lastDay: v.lastDay,
        attendance: v.attendance,
        minimumWages: f.minimumWages,
        taxThresholds: f.taxThresholds,
        age: f.age,
        notice: v.notice,
        noticeReason: v.noticeReason,
        leavePay: v.leavePay,
        otherEarnings: v.otherEarnings,
        otherDeductions: v.otherDeductions,
        paye: v.paye,
        uifRate: f.uifRate,
        uifCeiling: f.uifCeiling,
        holidays: f.holidays,
      }),
    [v, f],
  );
  const payeNeeded = !/^Nil/.test(r.payeNote);
  const lastDayWrong = !!f.start && v.lastDay < f.start ? "Before the start date." : v.lastDay > maxDay ? (v.lastDay > today ? "Can't be after today." : "After the review date.") : null;
  const otherMonths = loaded.payPeriods.filter((p) => p !== v.lastDay.slice(0, 7));
  const close = () => {
    if (dirty && !done && !confirm("Close without saving? Save draft keeps what you entered.")) return;
    if (done) onDone();
    else onClose();
  };
  // a line left empty isn't sent
  const sent = (): Values => ({ ...v, otherEarnings: v.otherEarnings.filter((l) => l.label.trim() || l.amount), otherDeductions: v.otherDeductions.filter((l) => l.label.trim() || l.amount) });
  const saveDraft = async () => {
    setBusy("save");
    setError(null);
    try {
      const out = await api.put<{ updatedAt: string }>(`/api/employees/${employeeId}/probation-ending`, { values: sent(), expectedUpdatedAt: since });
      setSince(out.updatedAt);
      setDirty(false);
      toast("Draft saved");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const discard = async () => {
    if (!confirm("Discard the saved draft?")) return;
    try {
      await api.del(`/api/employees/${employeeId}/probation-ending`);
      setSince(null);
      setV(fresh(maxDay));
      setDirty(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const confirmEnd = async (replacePay = false) => {
    if (!replacePay && !confirm(`End ${f.name}'s employment on ${fmtDate(v.lastDay)} and pay ${fmtRand(r.net)}? This files the payslip and marks them as left.`)) return;
    setBusy("confirm");
    setError(null);
    try {
      const out = await api.post<Done>(`/api/employees/${employeeId}/probation-ending/confirm`, { values: sent(), replacePay });
      setDone(out);
      setDirty(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && /already entered/.test(e.message) && confirm(e.message)) return void confirmEnd(true);
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const termination = () => {
    if (!done) return;
    const q = new URLSearchParams({ kind: "termination", employee: String(employeeId) });
    for (const [k, val] of Object.entries(done.termination)) q.set(`f.${k}`, val);
    onDone();
    nav(`/hr-documents/new?${q}`);
  };
  if (done)
    return (
      <Modal
        title="Probation ended"
        onClose={close}
        footer={
          <>
            <button className="btn" onClick={close}>
              Close
            </button>
            <button className="btn btn-primary" onClick={termination}>
              Termination form
            </button>
          </>
        }
      >
        <div className="stack">
          <div className="callout t-good">
            <b>{f.name}</b> left on {fmtDate(v.lastDay)}. Net pay {fmtRand(r.net)}.
          </div>
          {done.payslipProblem && <div className="callout t-warn">Payslip not made: {done.payslipProblem}</div>}
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {done.payslipDocumentId && (
              <button className="btn btn-sm" onClick={() => void downloadFile(`/api/documents/${done.payslipDocumentId}/download`, "Payslip.pdf")}>
                Payslip
              </button>
            )}
            <button className="btn btn-sm" onClick={() => void downloadFile(`/api/documents/${done.calculationDocumentId}/download`, "Final pay calculation.pdf")}>
              Calculation
            </button>
            {done.payslipDocumentId && <EmailPayslip period={done.period} employeeId={employeeId} />}
          </div>
        </div>
      </Modal>
    );

  if (loaded.refusal)
    return (
      <Modal title="End probation early" onClose={onClose}>
        <div className="callout t-warn">{loaded.refusal}</div>
      </Modal>
    );

  return (
    <Modal
      title={`End probation early · ${f.name}`}
      onClose={close}
      full
      footer={
        <>
          {since && (
            <button className="btn btn-ghost" onClick={() => void discard()} disabled={!!busy} style={{ marginRight: "auto" }}>
              Discard draft
            </button>
          )}
          <button className="btn" onClick={() => void saveDraft()} disabled={!!busy}>
            {busy === "save" ? "Saving…" : "Save draft"}
          </button>
          <button className="btn btn-danger" onClick={() => void confirmEnd()} disabled={!!busy || !!lastDayWrong || r.problems.length > 0 || !v.reason.trim()} data-testid="ep-confirm">
            {busy === "confirm" ? "Ending…" : "Confirm and end employment"}
          </button>
        </>
      }
    >
      <div className="ep">
        <div className="ep-facts">
          <span>{f.position ?? "No position"}</span>
          <span>{fmtRand(f.salary)} a month</span>
          <span>Started {f.start ? fmtDate(f.start) : "—"}</span>
          <span>Review {f.review ? fmtDate(f.review) : "—"}</span>
          <span>{f.weeklyHours} hours a week</span>
        </div>

        <div className="ep-grid">
          <div className="stack">
            <div className="ep-row">
              <Field label="Last working day">
                <input className="input" type="date" value={v.lastDay} min={f.start ?? undefined} max={maxDay} onChange={(e) => setLastDay(e.target.value)} data-testid="ep-lastday" />
              </Field>
              {lastDayWrong && <span className="ep-err">{lastDayWrong}</span>}
            </div>
            <div className="ep-table">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Worked</th>
                    <th>Start</th>
                    <th>Finish</th>
                    <th title="The meal break was given and taken">Meal break</th>
                    <th className="num">Paid h</th>
                    <th className="num">Pay</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {v.attendance.map((a, i) => {
                    const d = r.days.find((x) => x.date === a.date);
                    return (
                      <tr key={a.date} className={a.worked ? "" : "ep-off"}>
                        <td>
                          {short(a.date)}
                          {f.holidays[a.date] && <div className="dim ep-small">{f.holidays[a.date]}</div>}
                        </td>
                        <td>
                          <input type="checkbox" aria-label={`Worked ${a.date}`} checked={a.worked} onChange={(e) => setDay(i, { worked: e.target.checked })} />
                        </td>
                        <td>
                          <input className="input ep-time" type="time" aria-label={`Start ${a.date}`} value={a.start} disabled={!a.worked} onChange={(e) => setDay(i, { start: e.target.value })} />
                        </td>
                        <td>
                          <input className="input ep-time" type="time" aria-label={`Finish ${a.date}`} value={a.end} disabled={!a.worked} onChange={(e) => setDay(i, { end: e.target.value })} />
                        </td>
                        <td>
                          <span className="ep-break">
                            <input type="checkbox" aria-label={`Break taken ${a.date}`} checked={a.breakTaken} disabled={!a.worked} onChange={(e) => setDay(i, { breakTaken: e.target.checked })} />
                            <input className="input ep-min" type="number" min={0} max={240} step={5} aria-label={`Break minutes ${a.date}`} value={a.breakMinutes} disabled={!a.worked || !a.breakTaken} onChange={(e) => setDay(i, { breakMinutes: Math.max(0, Math.min(240, Math.round(+e.target.value || 0))) })} />
                            <span className="dim">min</span>
                          </span>
                        </td>
                        <td className="num">{d?.problem ? <span className="ep-err" title={d.problem}>!</span> : a.worked ? d?.paidHours : ""}</td>
                        <td className="num">{d?.pay ? fmtRand(d.pay) : ""}</td>
                        <td>
                          <input className="input ep-note" aria-label={`Note ${a.date}`} value={a.note ?? ""} maxLength={200} onChange={(e) => setDay(i, { note: e.target.value })} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="ep-two">
              <Field label="Notice">
                <div className="seg" role="group" aria-label="Notice">
                  {NOTICE.map(([k, l]) => (
                    <button key={k} type="button" aria-pressed={v.notice === k} onClick={() => set({ notice: k })}>
                      {l}
                    </button>
                  ))}
                </div>
              </Field>
              {(v.notice === "worked" || v.notice === "summary") && (
                <Field label={v.notice === "worked" ? "When notice was given" : "Reason for summary dismissal"}>
                  <input className="input" value={v.noticeReason ?? ""} maxLength={500} onChange={(e) => set({ noticeReason: e.target.value })} />
                </Field>
              )}
            </div>
            {v.notice === "summary" && <div className="dim ep-small">Only for serious misconduct, after a fair hearing (LRA Schedule 8).</div>}

            <div className="ep-two">
              <Field label="Termination category">
                <select className="select" value={v.category} onChange={(e) => set({ category: e.target.value })}>
                  {loaded.categories.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field label="Reason">
                <input className="input" value={v.reason} maxLength={1000} onChange={(e) => set({ reason: e.target.value })} data-testid="ep-reason" />
              </Field>
            </div>

            <div className="row" style={{ gap: 16, flexWrap: "wrap" }}>
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={v.leavePay} onChange={(e) => set({ leavePay: e.target.checked })} /> Pay leave (1 hour per 17 worked)
              </label>
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={!!v.ordinarilySundays} onChange={(e) => set({ ordinarilySundays: e.target.checked })} /> Ordinarily works Sundays
              </label>
            </div>

            <Lines title="Other earnings" lines={v.otherEarnings} onChange={(otherEarnings) => set({ otherEarnings })} max={6} />
            <Lines title="Other deductions" lines={v.otherDeductions} onChange={(otherDeductions) => set({ otherDeductions })} max={10} />
          </div>

          <aside className="ep-sum card card-pad" aria-label="Breakdown" data-testid="ep-breakdown">
            <div className="ep-rate">
              <span>Salary's rate</span>
              <b>R {r.contractRate.toFixed(2)}/h</b>
              <span>Minimum wage</span>
              <b>R {(r.days.find((d) => d.worked)?.minimumWage ?? 0).toFixed(2)}/h</b>
              <span>Used</span>
              <b>R {r.lastRate.toFixed(2)}/h</b>
            </div>
            <dl className="ep-lines">
              <dt>Ordinary · {r.ordinaryHours} h</dt>
              <dd>{fmtRand(r.ordinaryPay)}</dd>
              {r.overtimeHours > 0 && (
                <>
                  <dt>Overtime 1.5× · {r.overtimeHours} h</dt>
                  <dd>{fmtRand(r.overtimePay)}</dd>
                </>
              )}
              {r.specialHours > 0 && (
                <>
                  <dt>Sunday / public holiday · {r.specialHours} h</dt>
                  <dd>{fmtRand(r.specialPay)}</dd>
                </>
              )}
              {r.noticePay > 0 && (
                <>
                  <dt>Notice in lieu · {r.noticeHours} h</dt>
                  <dd>{fmtRand(r.noticePay)}</dd>
                </>
              )}
              {r.leavePay > 0 && (
                <>
                  <dt>Leave · {r.leaveHours} h</dt>
                  <dd>{fmtRand(r.leavePay)}</dd>
                </>
              )}
              {r.otherEarnings > 0 && (
                <>
                  <dt>Other earnings</dt>
                  <dd>{fmtRand(r.otherEarnings)}</dd>
                </>
              )}
              <dt className="ep-total">Gross</dt>
              <dd className="ep-total">{fmtRand(r.gross)}</dd>
              <dt>UIF</dt>
              <dd>− {fmtRand(r.uif)}</dd>
              <dt>PAYE</dt>
              <dd>
                {payeNeeded ? (
                  <input
                    className="input ep-paye"
                    type="number"
                    min={0}
                    step="0.01"
                    aria-label="PAYE"
                    value={v.paye ?? ""}
                    onChange={(e) => set({ paye: e.target.value === "" ? null : Math.max(0, +e.target.value) })}
                  />
                ) : (
                  `− ${fmtRand(0)}`
                )}
              </dd>
              {r.otherDeductions > 0 && (
                <>
                  <dt>Other deductions</dt>
                  <dd>− {fmtRand(r.otherDeductions)}</dd>
                </>
              )}
              <dt className="ep-net">Net pay</dt>
              <dd className="ep-net" data-testid="ep-net">
                {fmtRand(r.net)}
              </dd>
            </dl>
            <div className="dim ep-small">
              {r.daysWorked} day{r.daysWorked === 1 ? "" : "s"} · {r.paidHours} paid hours
            </div>
            {!payeNeeded && <div className="dim ep-small">PAYE nil: below the tax threshold.</div>}
            {r.uifExemptMonths.length > 0 && r.uif === 0 && <div className="dim ep-small">No UIF: under 24 hours in the month.</div>}
            {otherMonths.some((m) => v.attendance.some((a) => a.worked && a.date.startsWith(m))) && (
              <div className="callout t-warn ep-small">Pay is already entered for {otherMonths.join(", ")}. Don't pay these days twice.</div>
            )}
            {r.problems.map((p) => (
              <div key={p} className="callout t-bad ep-small">
                {p}
              </div>
            ))}
            {error && <div className="callout t-bad ep-small">{error}</div>}
          </aside>
        </div>
      </div>
    </Modal>
  );
}

function Lines({ title, lines, onChange, max }: { title: string; lines: Line[]; onChange: (l: Line[]) => void; max: number }) {
  return (
    <div className="ep-other">
      <div className="row-between">
        <b className="ep-small">{title}</b>
        {lines.length < max && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange([...lines, { label: "", amount: 0 }])}>
            <Plus size={14} /> Add
          </button>
        )}
      </div>
      {lines.map((l, i) => (
        <div key={i} className="ep-line">
          <input className="input" aria-label={`${title}: what`} placeholder="What" value={l.label} maxLength={60} onChange={(e) => onChange(lines.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
          <input className="input ep-amount" aria-label={`${title}: amount`} type="number" min={0} step="0.01" value={l.amount || ""} onChange={(e) => onChange(lines.map((x, j) => (j === i ? { ...x, amount: Math.max(0, +e.target.value || 0) } : x)))} />
          <button type="button" className="btn btn-ghost btn-sm" aria-label="Remove" onClick={() => onChange(lines.filter((_, j) => j !== i))}>
            <Trash2 size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** The payslip emailed to them, from here (the same as Pay › Issue payslips with email, for this one person). */
function EmailPayslip({ period, employeeId }: { period: string; employeeId: number }) {
  const toast = useToast();
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const send = async () => {
    setState("busy");
    try {
      const r = await api.post<{ emailed: number[]; skipped: { reason: string }[] }>(`/api/pay/${period}/payslips`, { employeeIds: [employeeId], email: true });
      if (r.emailed.length) {
        setState("sent");
        toast("Payslip emailed");
      } else {
        setState("idle");
        toast(r.skipped[0]?.reason ?? "Not emailed", true);
      }
    } catch (e) {
      setState("idle");
      toast((e as Error).message, true);
    }
  };
  return (
    <button className="btn btn-sm btn-primary" onClick={() => void send()} disabled={state !== "idle"} data-testid="ep-email-payslip">
      {state === "busy" ? <Loader2 size={14} className="spin" /> : <Mail size={14} />} {state === "sent" ? "Emailed" : "Email payslip"}
    </button>
  );
}
