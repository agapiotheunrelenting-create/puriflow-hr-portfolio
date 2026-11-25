// "Hire" on a candidate: creates the employee file from the candidate and the vacancy, moves
// the candidate to Hired and prepares a draft contract, then offers the obvious next step.
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FileSignature, IdCard, Link2 } from "lucide-react";
import { api } from "../api";
import { DetailsLinkModal } from "./DetailsLinks";
import { useAuth } from "../auth";
import { Field, Modal, useToast } from "../ui";
import { parseAmount } from "@shared/words";

type HireResult = { id: number; contractId: number | null; employeeNo?: string; existed: boolean; salaryToConfirm?: string | null; detailsLocked?: boolean; vacancy?: { id: number; title: string; open: boolean; others: number } | null };

/** The hire dialog: from the candidate page, or when a card is dropped on the Hired column of the board. */
export function HireModal({
  candidate,
  onClose,
  onHired,
}: {
  candidate: { id: number; first_name: string; last_name: string; vacancy_title?: string | null };
  onClose: () => void;
  onHired?: (r: HireResult) => void;
}) {
  const nav = useNavigate();
  const toast = useToast();
  const { can } = useAuth();
  const [startDate, setStartDate] = useState("");
  const [branch, setBranch] = useState("");
  const [salary, setSalary] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<HireResult | null>(null);
  const [vacancyClosed, setVacancyClosed] = useState(false);
  // from their newest offer (the Letter of Appointment or the Day-to-Day Probation Agreement): never asked again
  const [position, setPosition] = useState<string | null>(null);
  const [probationEndDate, setProbationEndDate] = useState<string | null>(null);
  const [fromOffer, setFromOffer] = useState<string | null>(null);
  useEffect(() => {
    api
      .get<{ from: { title: string } | null; startDate: string | null; salary: number | null; position: string | null; probationEndDate: string | null }>(`/api/candidates/${candidate.id}/hire-defaults`)
      .then((d) => {
        if (!d.from) return;
        setFromOffer(d.from.title);
        if (d.startDate) setStartDate((s) => s || d.startDate!);
        if (d.salary) setSalary((s) => s || String(d.salary));
        setPosition(d.position);
        setProbationEndDate(d.probationEndDate);
      })
      .catch(() => {});
  }, [candidate.id]);
  const [detailsLink, setDetailsLink] = useState(false);
  const closeVacancy = async (id: number) => {
    try {
      await api.post(`/api/vacancies/${id}/close`, {});
      setVacancyClosed(true);
      toast("Vacancy closed");
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const name = `${candidate.first_name} ${candidate.last_name}`;

  const submit = async () => {
    setError(null);
    const amount = salary.trim() ? (parseAmount(salary) ?? undefined) : undefined;
    if (salary.trim() && amount === undefined) return setError("Enter the salary as a number, for example 9500 or 9 500,00.");
    setBusy(true);
    try {
      const r = await api.post<HireResult>(`/api/candidates/${candidate.id}/hire`, {
        startDate: startDate || undefined,
        branch: branch || undefined,
        salary: amount,
        position: position || undefined,
        probationEndDate: probationEndDate || undefined,
      });
      setDone(r);
      onHired?.(r);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (done && detailsLink) return <DetailsLinkModal employeeId={done.id} name={name} onClose={() => setDetailsLink(false)} />;
  if (done)
    return (
      <Modal
        title={done.existed ? "Already on the team" : `${candidate.first_name} is hired`}
        onClose={onClose}
        footer={
          <>
            <button className="btn" onClick={() => nav(`/team/${done.id}`)}>
              <IdCard size={16} /> Open employee file
            </button>
            {done.contractId && (
              <button className="btn" onClick={() => nav(`/contracts/${done.contractId}`)}>
                <FileSignature size={16} /> Review contract
              </button>
            )}
            {/* the new-employee pack now: their details, documents and payroll form in one link; the contract once the
                probation is confirmed (the owner, 23 Nov 2026) */}
            {!done.existed && (
              <button className="btn btn-primary" onClick={() => setDetailsLink(true)} data-testid="hire-details-link">
                <Link2 size={16} /> Send details link
              </button>
            )}
          </>
        }
      >
        <div className="stack">
          {done.existed ? (
            <p style={{ margin: 0 }}>{name} already has an employee file. Nothing was changed.</p>
          ) : (
            <p style={{ margin: 0 }}>
              Employee file {done.employeeNo} created, with a draft contract to check.
            </p>
          )}
          {done.vacancy?.open && !vacancyClosed && (can("recruit.manage") ? (
            <div className="callout t-warn row-between" style={{ gap: 10 }}>
              <span>
                {done.vacancy.title} is still open on the careers page
                {done.vacancy.others ? ` (${done.vacancy.others} other applicant${done.vacancy.others === 1 ? "" : "s"} still in the running)` : ""}.
              </span>
              <button className="btn btn-sm" onClick={() => void closeVacancy(done.vacancy!.id)}>
                Close the vacancy
              </button>
            </div>
          ) : null)}
          {done.detailsLocked && (
            <div className="callout t-warn" data-testid="hire-details-locked">
              <b>Details not copied</b>
              Protected details were locked, so the ID, bank and emergency details from their form weren't added. Unlock, then use Add to file on their employee file.
            </div>
          )}
          {done.salaryToConfirm && (
            <div className="callout t-warn">
              <b>Salary to confirm</b>
              The advert said “{done.salaryToConfirm}”. Enter the agreed salary.
            </div>
          )}
        </div>
      </Modal>
    );

  return (
    <Modal
      title={`Hire ${name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? "Creating…" : "Create employee file"}
          </button>
        </>
      }
    >
      <div className="stack">
        <p style={{ margin: 0 }}>
          Creates {candidate.first_name}'s employee file and a draft contract, and moves them to <b>Hired</b>.
        </p>
        <div className="grid grid-2">
          <Field label="Start date" hint={fromOffer && startDate ? `from the ${fromOffer}` : "if known"}>
            <input className="input" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </Field>
          <Field label="Branch">
            <select className="select" value={branch} onChange={(e) => setBranch(e.target.value)}>
              <option value="">From the vacancy</option>
              <option>Fourways</option>
              <option>Ferndale/Bryanston</option>
              <option>Both stores</option>
            </select>
          </Field>
          {can("pay") && (
            <Field label="Agreed monthly salary (R)" hint="blank: from the vacancy">
              <input className="input" inputMode="decimal" value={salary} onChange={(e) => setSalary(e.target.value)} placeholder="e.g. 9500" />
            </Field>
          )}
        </div>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}
