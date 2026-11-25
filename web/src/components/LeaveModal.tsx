// Record or change leave: working days count the person's working week (Mon–Fri, or Mon–Sat for six days) without
// South African public holidays (BCEA). From the Leave page it starts with choosing the employee.
import { useState } from "react";
import { LEAVE_LABELS, holidaysBetween, workingDays, type Balance, type LeaveType } from "@shared/team";
import { api } from "../api";
import { Field, Modal } from "../ui";
import { parseAmount } from "@shared/words";

type Balances = { annual: Balance; sick: Balance; family: Balance } | null;
export type LeaveRecord = { id: number; type: LeaveType; start_date: string; end_date: string; days: number; status: string; note: string | null };

export function LeaveModal({
  employeeId,
  balances,
  daysPerWeek,
  employees,
  record,
  onClose,
  onDone,
}: {
  employeeId?: number;
  balances?: Balances;
  daysPerWeek?: number | null;
  /** from the Leave page: who it's for is chosen first */
  employees?: { id: number; name: string; balances: Balances; daysPerWeek?: number | null }[];
  record?: LeaveRecord;
  onClose: () => void;
  onDone: () => void;
}) {
  const [who, setWho] = useState<number | null>(employeeId ?? null);
  const [type, setType] = useState<LeaveType>(record?.type ?? "annual");
  const [from, setFrom] = useState(record?.start_date.slice(0, 10) ?? "");
  const [to, setTo] = useState(record?.end_date.slice(0, 10) ?? "");
  const [days, setDays] = useState<string>(record ? String(Number(record.days)) : "");
  const [note, setNote] = useState(record?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shownBalances = employees ? (employees.find((e) => e.id === who)?.balances ?? null) : (balances ?? null);
  const week = employees ? employees.find((e) => e.id === who)?.daysPerWeek : daysPerWeek;
  const end = to || from;
  const auto = from && end >= from ? workingDays(from, end, week) : 0;
  const holidays = from && end >= from ? holidaysBetween(from, end, week) : [];
  const counted = type === "annual" || type === "sick" || type === "family" ? shownBalances?.[type] : null;
  // changing a record: its own days are already taken off the balance
  const bal = counted && record && record.type === type ? { ...counted, balance: counted.balance + Number(record.days) } : counted;
  const typedDays = days.trim() ? parseAmount(days) : null;
  const taking = typedDays ?? (auto || 1);
  const submit = async () => {
    if (!who) return setError("Choose the employee.");
    if (!from) return setError("Choose the first day.");
    if (days.trim() && typedDays == null) return setError("Type the working days as a number, e.g. 2 or 1,5.");
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = { type, startDate: from, endDate: end, days: taking, note };
      if (record)
        await api.put(`/api/leave/${record.id}`, {
          ...body,
          // as this window showed it: a change someone made meanwhile is never overwritten
          was: { type: record.type, start_date: record.start_date, end_date: record.end_date, days: record.days, note: record.note ?? null },
        });
      else await api.post(`/api/employees/${who}/leave`, body);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={record ? "Change leave" : "Record leave"}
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
        {employees && (
          <Field label="Employee">
            <select className="select" value={who ?? ""} onChange={(e) => setWho(Number(e.target.value) || null)} autoFocus>
              <option value="">Choose the employee</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Type">
          <select className="select" value={type} onChange={(e) => setType(e.target.value as LeaveType)}>
            {Object.entries(LEAVE_LABELS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-3">
          <Field label="From">
            <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <input className="input" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Working days" hint={auto ? `${auto} counted` : undefined}>
            <input className="input" inputMode="decimal" value={days} placeholder={auto ? String(auto) : "1"} onChange={(e) => setDays(e.target.value)} />
          </Field>
        </div>
        {holidays.length > 0 && <div className="dim">Not counted: {holidays.map((h) => h.name).join(", ")}.</div>}
        {bal && (
          <div className={`callout ${bal.balance - taking < 0 ? "t-warn" : "t-info"}`}>
            Balance now {bal.balance} days; after this {bal.balance - taking} days.
            {type === "sick" && " A certificate can be required for more than 2 days in a row, or a third absence within 8 weeks."}
          </div>
        )}
        <Field label="Note" hint="optional">
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}
