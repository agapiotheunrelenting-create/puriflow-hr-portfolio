// A candidate's background (ID number, experience, current employer, qualification): the second step of adding one,
// which can be skipped and filled in later, and the Details card on their page, with Edit (the owner, 14 Oct 2026).
// The ID number is a protected detail: anyone allowed to hold it can type it in; seeing it needs the password.
import { useState } from "react";
import { Pencil } from "lucide-react";
import { api, fmtDate } from "../api";
import { Badge, Field, Modal, useToast } from "../ui";
import { UnlockButton, useProtected } from "../components/Protected";
import { IdHint } from "../components/IdHint";

export const SOURCES = ["LinkedIn", "Gumtree", "Referral", "Walk-in", "Website", "Other"];

export type Background = { idNumber: string; yearsExperience: string; currentEmployer: string; qualification: string };
export const emptyBackground: Background = { idNumber: "", yearsExperience: "", currentEmployer: "", qualification: "" };

/** The fields as the server takes them: only what was filled in (or changed, when `before` is given). */
export function backgroundBody(b: Background, before?: Background) {
  const changed = (k: keyof Background) => (before ? b[k].trim() !== before[k].trim() : !!b[k].trim());
  const details: Record<string, string> = {};
  for (const k of ["yearsExperience", "currentEmployer", "qualification"] as const) if (changed(k)) details[k] = b[k].trim();
  return {
    ...(Object.keys(details).length ? { details } : {}),
    ...(changed("idNumber") ? { idNumber: b.idNumber.trim() } : {}),
  };
}

/**
 * The ID number field: typed in while locked too, since typing shows nothing (the owner, 15 Oct 2026). A recorded
 * one stays hidden until unlocked; typing a new one replaces it.
 */
function IdField({ value, onChange, recorded }: { value: string; onChange: (v: string) => void; recorded: boolean }) {
  const { mayUnlock, unlocked } = useProtected();
  if (!mayUnlock) return null;
  return (
    <Field label="ID or passport number">
      <input
        className="input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        maxLength={40}
        placeholder={recorded && !unlocked && !value ? "Recorded · type to replace" : undefined}
      />
      <IdHint value={value} />
    </Field>
  );
}

export function BackgroundFields({ b, set, idRecorded = false }: { b: Background; set: (b: Background) => void; idRecorded?: boolean }) {
  const field = (k: keyof Background) => (e: React.ChangeEvent<HTMLInputElement>) => set({ ...b, [k]: e.target.value });
  return (
    <div className="grid grid-2">
      <IdField value={b.idNumber} onChange={(v) => set({ ...b, idNumber: v })} recorded={idRecorded} />
      <Field label="Years of experience">
        <input className="input" inputMode="numeric" value={b.yearsExperience} onChange={field("yearsExperience")} maxLength={4} />
      </Field>
      <Field label="Current employer">
        <input className="input" value={b.currentEmployer} onChange={field("currentEmployer")} maxLength={200} />
      </Field>
      <Field label="Highest qualification">
        <input className="input" value={b.qualification} onChange={field("qualification")} maxLength={200} placeholder="e.g. Matric, N4 Electrical" />
      </Field>
    </div>
  );
}

type Candidate = {
  id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  source: string | null;
  details: Record<string, string> & { belowMinimum?: { said: string; minimum: number } };
  id_number: string | null;
  consent_at: string | null;
  keep_on_file: boolean;
  created_at: string;
  role_id: number | null;
  vacancy_id: number | null;
};

const masked = (v: string | null) => !!v && /^•+$/.test(v);

/** The Details card on a candidate's page: what's known about them; Edit opens the edit window. */
export function CandidateDetailsCard({ c, canEdit, onEdit }: { c: Candidate; canEdit: boolean; onEdit: () => void }) {
  return (
    <div className="card card-pad" data-testid="candidate-details">
      <div className="row-between" style={{ marginBottom: 12 }}>
        <h3>Details</h3>
        {canEdit && (
          <button className="btn btn-sm btn-ghost" onClick={onEdit} data-testid="edit-candidate">
            <Pencil size={14} /> Edit
          </button>
        )}
      </div>
      <dl className="kv">
        <dt className="muted">Address</dt>
        <dd style={{ margin: 0, whiteSpace: "pre-line" }} data-testid="candidate-address">
          {c.address || "—"}
        </dd>
        <dt className="muted">ID number</dt>
        <dd style={{ margin: 0 }}>
          {c.id_number ?? "—"}
          {masked(c.id_number) && <UnlockButton />}
        </dd>
        <dt className="muted">Experience</dt>
        <dd style={{ margin: 0 }}>
          {c.details?.yearsExperience ? `${c.details.yearsExperience} years` : "—"}
          {c.details?.belowMinimum && (
            <div>
              <Badge tone="warn">Below the {c.details.belowMinimum.minimum}-year minimum</Badge>
            </div>
          )}
        </dd>
        <dt className="muted">Current employer</dt>
        <dd style={{ margin: 0 }}>{c.details?.currentEmployer || "—"}</dd>
        <dt className="muted">Qualification</dt>
        <dd style={{ margin: 0 }}>{c.details?.qualification || "—"}</dd>
        <dt className="muted">Source</dt>
        <dd style={{ margin: 0 }}>{c.source ?? "—"}</dd>
        <dt className="muted">POPIA consent</dt>
        <dd style={{ margin: 0 }}>
          {c.consent_at ? fmtDate(c.consent_at) : "Not yet"}
          {c.keep_on_file ? " · keep on file" : ""}
        </dd>
        <dt className="muted">Added</dt>
        <dd style={{ margin: 0 }}>{fmtDate(c.created_at)}</dd>
      </dl>
    </div>
  );
}

type RoleOpt = { id: number; slug: string; title: string };
type VacancyOpt = { id: number; title: string; status: string; role_id: number | null };
type OpenInterview = { id: number; status: string; template_role?: string | null; scored?: number };
type TestCode = { id: number; status: string; role_title: string };

/**
 * Edit a candidate: name, cell and email, the position (vacancy and role) and their background, in one window opened
 * from the top of their page (the owner, 15 Oct 2026). A new role can take the booked interview to that role's
 * scorecard, and can cancel an unused test code for the old role.
 */
export function EditCandidateModal({
  c,
  roles,
  vacancies,
  interviews,
  codes,
  canCancelCodes,
  onClose,
  onSaved,
}: {
  c: Candidate;
  roles: RoleOpt[];
  vacancies: VacancyOpt[];
  interviews: OpenInterview[];
  codes: TestCode[];
  canCancelCodes: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [init] = useState(() => ({
    firstName: c.first_name,
    lastName: c.last_name,
    phone: c.phone ?? "",
    email: c.email ?? "",
    address: c.address ?? "",
    source: c.source ?? "",
    vacancyId: (c.vacancy_id ?? "") as number | "",
    roleId: (c.role_id ?? "") as number | "",
    bg: {
      idNumber: masked(c.id_number) ? "" : (c.id_number ?? ""),
      yearsExperience: c.details?.yearsExperience ?? "",
      currentEmployer: c.details?.currentEmployer ?? "",
      qualification: c.details?.qualification ?? "",
    } as Background,
  }));
  const [f, setF] = useState(init);
  const [switchCard, setSwitchCard] = useState(true);
  const [cancelCodes, setCancelCodes] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const newRole = roles.find((r) => r.id === f.roleId);
  const roleChanged = f.roleId !== init.roleId;
  // a booked or started interview whose scorecard is for another role, and unused codes for another role's test
  const otherCards = roleChanged && newRole ? interviews.filter((i) => (i.status === "scheduled" || i.status === "in_progress") && i.template_role !== newRole.slug) : [];
  const scored = otherCards.reduce((n, i) => n + (i.scored ?? 0), 0);
  const oldCodes = roleChanged && newRole && canCancelCodes ? codes.filter((a) => a.status === "issued" && a.role_title !== newRole.title) : [];

  const chooseVacancy = (v: string) => {
    const vac = vacancies.find((x) => String(x.id) === v);
    setF((x) => ({ ...x, vacancyId: v ? Number(v) : "", roleId: vac?.role_id ?? x.roleId }));
  };
  const set = (k: "firstName" | "lastName" | "phone" | "email" | "address" | "source") => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((x) => ({ ...x, [k]: e.target.value }));

  const save = async () => {
    setError(null);
    if (!f.firstName.trim() || !f.lastName.trim()) return setError("First and last name are required.");
    if (!f.phone.trim() && !f.email.trim()) return setError("Keep a cell number or email so you can reach them.");
    if (f.bg.yearsExperience.trim() && !/^\d{1,2}(\.\d)?$/.test(f.bg.yearsExperience.trim())) return setError("Years of experience is a number, like 3.");
    // a hidden ID starts as an empty box: it's sent (replaced) only when a new one is typed, so it can't be wiped by accident
    const body: Record<string, unknown> = { ...backgroundBody(f.bg, init.bg) };
    for (const k of ["firstName", "lastName", "phone", "email", "address", "source"] as const) if (f[k].trim() !== init[k].trim()) body[k] = f[k].trim();
    if (f.vacancyId !== init.vacancyId) body.vacancyId = f.vacancyId || null;
    if (roleChanged) body.roleId = f.roleId || null;
    if (otherCards.length && switchCard) body.switchScorecard = true;
    if (!Object.keys(body).length) return onClose();
    // what this window showed for each field it changes: a change someone made meanwhile is never overwritten
    const was: Record<string, string> = {};
    for (const [k, col] of [["firstName", "first_name"], ["lastName", "last_name"], ["phone", "phone"], ["email", "email"], ["address", "address"], ["source", "source"]] as const)
      if (k in body) was[col] = init[k];
    for (const k of Object.keys((body.details as Record<string, string> | undefined) ?? {})) was[`details.${k}`] = init.bg[k as keyof Background];
    if (Object.keys(was).length) body.was = was;
    setBusy(true);
    try {
      const r = await api.patch<{ scorecards?: { switched: number; missing: boolean } }>(`/api/candidates/${c.id}`, body);
      let codesGone = 0;
      if (cancelCodes) for (const a of oldCodes) await api.post(`/api/attempts/${a.id}/cancel`, {}).then(() => codesGone++, () => {});
      const notes = [
        r.scorecards?.switched ? `the interview now uses the ${newRole!.title} scorecard` : "",
        r.scorecards?.missing ? `there's no ${newRole!.title} scorecard yet, so the interview keeps its old one` : "",
        codesGone ? `the ${oldCodes[0]!.role_title} test code no longer works` : "",
      ].filter(Boolean);
      toast(`Saved${notes.length ? `: ${notes.join("; ")}` : ""}`);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Edit ${c.first_name} ${c.last_name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="grid grid-2">
          <Field label="First name">
            <input className="input" value={f.firstName} onChange={set("firstName")} autoComplete="off" />
          </Field>
          <Field label="Last name">
            <input className="input" value={f.lastName} onChange={set("lastName")} autoComplete="off" />
          </Field>
          <Field label="Cell number">
            <input className="input" inputMode="tel" value={f.phone} onChange={set("phone")} />
          </Field>
          <Field label="Email">
            <input className="input" type="email" value={f.email} onChange={set("email")} />
          </Field>
          <div style={{ gridColumn: "1 / -1" }}>
            <Field label="Address">
              <input className="input" value={f.address} onChange={set("address")} maxLength={300} autoComplete="off" data-testid="edit-address" />
            </Field>
          </div>
          <Field label="Vacancy">
            <select className="select" value={f.vacancyId} onChange={(e) => chooseVacancy(e.target.value)} data-testid="edit-vacancy">
              <option value="">No vacancy</option>
              {vacancies.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.title}
                  {v.status !== "open" ? ` (${v.status})` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Role">
            <select className="select" value={f.roleId} onChange={(e) => setF((x) => ({ ...x, roleId: e.target.value ? Number(e.target.value) : "" }))} data-testid="edit-role">
              <option value="">Not set</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {otherCards.length > 0 && (
          <label className="callout t-warn row" style={{ gap: 10, alignItems: "flex-start", flexWrap: "nowrap", cursor: "pointer" }}>
            <input type="checkbox" checked={switchCard} onChange={(e) => setSwitchCard(e.target.checked)} style={{ marginTop: 3 }} data-testid="switch-scorecard" />
            <span>
              Switch the booked interview to the {newRole!.title} scorecard
              {scored ? ` (the ${scored} question${scored === 1 ? "" : "s"} already scored are cleared)` : ""}
            </span>
          </label>
        )}
        {oldCodes.length > 0 && (
          <label className="callout t-warn row" style={{ gap: 10, alignItems: "flex-start", flexWrap: "nowrap", cursor: "pointer" }}>
            <input type="checkbox" checked={cancelCodes} onChange={(e) => setCancelCodes(e.target.checked)} style={{ marginTop: 3 }} />
            <span>Cancel the unused {oldCodes[0]!.role_title} test code</span>
          </label>
        )}
        <div className="grid grid-2">
          <Field label="Where they came from">
            <select className="select" value={f.source} onChange={set("source")}>
              <option value="">—</option>
              {[...new Set([...SOURCES, ...(f.source && !SOURCES.includes(f.source) ? [f.source] : [])])].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </Field>
        </div>
        <BackgroundFields b={f.bg} set={(bg) => setF((x) => ({ ...x, bg }))} idRecorded={!!c.id_number} />
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}
