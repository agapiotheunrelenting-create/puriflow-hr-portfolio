// Employment contracts: creating a prefilled draft, the event log with encrypted field-level
// changes, and presenting values and changes with ID/bank/pay hidden from people without access.
import {
  CONTRACT_FIELDS,
  MASK,
  allowedFor,
  contractStatusInfo,
  contractTitleFor,
  maskChanges,
  placeholderLabel,
  placeholderRestriction,
  supersedeOnActivate,
  type ContractLite,
  type FieldChange,
  type ViewerCaps,
} from "../../../shared/team.js";
import { seal, unseal } from "../crypto.js";
import { q, tx } from "../db.js";
import { HttpError } from "../http.js";
import { employeeContractValues, loadTemplate, type Runner } from "./letters.js";
import { initialsOf } from "../../../shared/docmodel.js";

/** Template fields filled from the chosen representative and the employee's name (not typed by HR). */
export const REPRESENTATIVE_FIELDS = ["Representative name", "Representative designation", "Employer initials", "Employee initials"] as const;
/** Filled when the Word file is made: the signature picture or a line to sign by hand. */
export const SIGNATURE_FIELD = "Representative signature";
export const AUTO_FIELDS: readonly string[] = [...REPRESENTATIVE_FIELDS, SIGNATURE_FIELD];

/** The representative's name, designation and initials, and the employee's initials, for the template. */
export async function representativeValues(runner: Runner, representativeId: number | null, employeeId: number) {
  const s = representativeId
    ? (await runner.query<{ first_name: string; last_name: string; designation: string; initials: string }>("select first_name, last_name, designation, initials from signatories where id = $1", [representativeId])).rows[0]
    : undefined;
  const e = (await runner.query<{ first_name: string; last_name: string }>("select first_name, last_name from employees where id = $1", [employeeId])).rows[0];
  return {
    "Representative name": s ? `${s.first_name} ${s.last_name}` : "",
    "Representative designation": s?.designation ?? "",
    "Employer initials": s?.initials ?? "",
    "Employee initials": e ? initialsOf(e.first_name, e.last_name) : "",
  } as Record<(typeof REPRESENTATIVE_FIELDS)[number], string>;
}

export type ContractRow = {
  id: number;
  employee_id: number;
  template_key: string | null;
  title: string;
  status: string;
  version: number;
  values_enc: string | null;
  document_id: number | null;
  signed_document_id: number | null;
  effective_date: string | null;
  notes: string | null;
  supersedes: number | null;
  representative_id?: number | null;
  document_frozen?: boolean;
  employer_signed?: boolean;
  created_by: number | null;
  created_at: Date;
  updated_at: Date;
  generated_at: Date | null;
};

/** A change as stored in contract_events.changes: old and new are sealed, since values can hold ID numbers and pay. */
type StoredChange = { field: string; meta?: boolean; old: string | null; new: string | null };
/** A change before storing. `meta` marks the contract's own fields (title, effective date, notes) rather than template values. */
export type ContractChange = FieldChange & { meta?: boolean };

export const changeRestriction = (c: { field: string; meta?: boolean }) => (c.meta ? null : placeholderRestriction(c.field));
export const changeLabel = (c: { field: string; meta?: boolean }) => (c.meta ? (CONTRACT_FIELDS[c.field] ?? c.field) : placeholderLabel(c.field));

export async function recordEvent(
  runner: Runner,
  o: { contractId: number; by: number | null; action: string; from?: string | null; to?: string | null; changes?: ContractChange[]; note?: string | null },
) {
  const stored: StoredChange[] | null = o.changes?.length ? o.changes.map((c) => ({ field: c.field, ...(c.meta ? { meta: true } : {}), old: seal(c.old), new: seal(c.new) })) : null;
  await runner.query("insert into contract_events (contract_id, by_user, action, from_status, to_status, changes, note) values ($1,$2,$3,$4,$5,$6,$7)", [
    o.contractId,
    o.by,
    o.action,
    o.from ?? null,
    o.to ?? null,
    stored ? JSON.stringify(stored) : null,
    o.note ?? null,
  ]);
}

/** Unseal stored changes and hide what this viewer may not see. */
export function presentChanges(stored: StoredChange[] | null | undefined, caps: ViewerCaps) {
  const plain = (stored ?? []).map((c) => ({ field: c.field, meta: !!c.meta, old: unseal<string>(c.old), new: unseal<string>(c.new) }));
  return maskChanges(plain, changeRestriction, caps).map((c) => ({ ...c, label: changeLabel(c) }));
}

/** Change list (with labels and masking) between two sets of contract values and fields. */
export function compareContracts(
  a: { values: Record<string, string>; title: string; effective_date: string | null; notes: string | null },
  b: { values: Record<string, string>; title: string; effective_date: string | null; notes: string | null },
  caps: ViewerCaps,
  order: string[] = [],
) {
  const meta = diffFields(a, b);
  const keys = [...new Set([...order, ...Object.keys(a.values), ...Object.keys(b.values)])];
  const vals: ContractChange[] = [];
  for (const k of keys) {
    const o = a.values[k] || null;
    const n = b.values[k] || null;
    if (o !== n) vals.push({ field: k, old: o, new: n });
  }
  const all = [...meta, ...vals];
  return maskChanges(all, changeRestriction, caps).map((c) => ({ ...c, label: changeLabel(c) }));
}

export function diffFields(a: { title: string; effective_date: string | null; notes: string | null }, b: { title: string; effective_date: string | null; notes: string | null }): ContractChange[] {
  const out: ContractChange[] = [];
  for (const f of ["title", "effective_date", "notes"] as const) {
    const o = a[f] || null;
    const n = b[f] || null;
    if (o !== n) out.push({ field: f, meta: true, old: o, new: n });
  }
  return out;
}

export const contractValues = (c: Pick<ContractRow, "values_enc">) => unseal<Record<string, string>>(c.values_enc) ?? {};

/** Values as this viewer sees them: restricted ones are masked (or blank when empty). */
export function maskValues(values: Record<string, string>, caps: ViewerCaps) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) out[k] = allowedFor(placeholderRestriction(k), caps) ? v : v ? MASK : "";
  return out;
}

/**
 * Create a draft contract prefilled from the employee file (and the vacancy they were hired from).
 * Values the creator may not see are left blank rather than copied, so they can't leak through
 * the document. Returns the new contract id.
 */
/** A template whose title follows the contract type (the Contract of Employment) is named for this employee's type. */
const titleFor = (tpl: { title: string; placeholders: string[] } | undefined, e: { contract_type?: string | null }) =>
  tpl ? (tpl.placeholders.includes("Contract title") ? contractTitleFor(e.contract_type) : tpl.title) : null;

export async function createContract(
  runner: Runner,
  o: {
    employeeId: number;
    templateKey: string | null;
    title?: string;
    effectiveDate?: string | null;
    notes?: string | null;
    by: number;
    caps: ViewerCaps;
    note: string;
    representativeId?: number | null;
  },
) {
  const tpl = o.templateKey ? await loadTemplate(o.templateKey, runner) : undefined;
  if (o.templateKey && !tpl && !o.title) throw new HttpError(400, "That template no longer exists. Choose another one.");
  const pre = await employeeContractValues(o.employeeId, o.caps, runner);
  if (!pre) throw new HttpError(404, "Employee not found");
  const values: Record<string, string> = {};
  if (tpl) {
    const rep = await representativeValues(runner, o.representativeId ?? null, o.employeeId);
    for (const p of tpl.placeholders) if (p !== SIGNATURE_FIELD) values[p] = (rep as Record<string, string>)[p] ?? pre.values[p] ?? "";
  }
  const hasActive = (await runner.query("select 1 from employment_contracts where employee_id = $1 and status = 'active'", [o.employeeId])).rowCount;
  const effective = o.effectiveDate ?? (hasActive ? null : pre.employee.start_date);
  const r = await runner.query<{ id: number }>(
    `insert into employment_contracts (employee_id, template_key, title, status, version, values_enc, effective_date, notes, created_by, representative_id)
     values ($1,$2,$3,'draft',1,$4,$5,$6,$7,$8) returning id`,
    [o.employeeId, tpl?.key ?? null, (o.title || titleFor(tpl, pre.employee) || "Contract of Employment").slice(0, 160), seal(values), effective || null, o.notes || null, o.by, o.representativeId ?? null],
  );
  const id = r.rows[0].id;
  await recordEvent(runner, { contractId: id, by: o.by, action: "created", to: "draft", note: o.note });
  return id;
}

/**
 * The next version of a sent, signed or active contract as a draft: the same values (a new number, or the same number
 * when it's an update of that version), or, with another template, that template filled in from the employee file.
 */
export async function createVersion(runner: Runner, from: ContractRow, version: number, by: number, o: { template?: { key: string; caps: ViewerCaps } } = {}) {
  let templateKey = from.template_key;
  let title = from.title;
  let valuesEnc = from.values_enc;
  if (o.template && o.template.key !== from.template_key) {
    const tpl = await loadTemplate(o.template.key, runner);
    if (!tpl) throw new HttpError(400, "That template no longer exists. Choose another one.");
    const pre = await employeeContractValues(from.employee_id, o.template.caps, runner);
    if (!pre) throw new HttpError(404, "Employee not found");
    const rep = await representativeValues(runner, from.representative_id ?? null, from.employee_id);
    const values: Record<string, string> = {};
    for (const p of tpl.placeholders) if (p !== SIGNATURE_FIELD) values[p] = (rep as Record<string, string>)[p] ?? pre.values[p] ?? "";
    templateKey = tpl.key;
    title = (titleFor(tpl, pre.employee) || tpl.title).slice(0, 160);
    valuesEnc = seal(values);
  }
  const same = version === from.version;
  const r = await runner.query<{ id: number }>(
    `insert into employment_contracts (employee_id, template_key, title, status, version, values_enc, effective_date, notes, supersedes, created_by, representative_id)
     values ($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,$10) returning id`,
    // an active contract's date is in the past; a correction of one not yet in force keeps its date
    [from.employee_id, templateKey, title, version, valuesEnc, from.status === "active" ? null : from.effective_date, from.notes, from.id, by, from.representative_id ?? null],
  );
  const id = r.rows[0].id;
  const was = contractStatusInfo(from.status).label.toLowerCase();
  await recordEvent(runner, { contractId: id, by, action: "created", to: "draft", note: same ? `Update of v${from.version} (${was})` : `New version of v${from.version} (${was})` });
  await recordEvent(runner, { contractId: from.id, by, action: "new_version", note: same ? `An update of v${version} started as a draft` : `v${version} started as a draft` });
  return id;
}

/**
 * A contract sent and not signed is taken back to be updated (inside the caller's transaction): cancelled, with its
 * history, and its signing links noted as stopped. Returns the Forms links to stop (HR's browser stops them).
 */
export async function withdrawSent(runner: Runner, c: Pick<ContractRow, "id" | "status">, by: number, note: string): Promise<string[]> {
  if (c.status !== "sent") return [];
  await runner.query("update employment_contracts set status = 'cancelled', updated_at = now() where id = $1 and status = 'sent'", [c.id]);
  await recordEvent(runner, { contractId: c.id, by, action: "status", from: "sent", to: "cancelled", note });
  const links = await runner.query<{ link_id: string | null }>(
    "update signing_items set cancelled_at = now() where kind = 'contract' and ref_id = $1 and filed_at is null and cancelled_at is null returning link_id",
    [c.id],
  );
  return links.rows.map((l) => l.link_id).filter((l): l is string => !!l);
}

/** Today's date in South Africa (YYYY-MM-DD), the day contracts come into force. */
export const todaySA = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(now);

/** A contract whose terms start after today is not made active yet: it stays signed and becomes active on that date. */
export const startsLater = (effective: string | null, now = new Date()) => !!effective && effective > todaySA(now);

/**
 * Make a contract the one in force (inside the caller's transaction). The contract active now, and earlier
 * versions still sent or signed, are marked superseded first, so only one is ever active. Returns those ids.
 */
export async function activateContract(runner: Runner, c: Pick<ContractRow, "id" | "employee_id" | "title" | "status">, o: { by: number | null; effective: string; note?: string | null }) {
  const all = (
    await runner.query<ContractLite>("select id, employee_id, status, version, supersedes from employment_contracts where employee_id = $1 order by id for update", [c.employee_id])
  ).rows;
  const gone = supersedeOnActivate(all, c.id);
  const me = all.find((x) => x.id === c.id)!;
  for (const sid of gone) {
    const s = all.find((x) => x.id === sid)!;
    await runner.query("update employment_contracts set status = 'superseded', updated_at = now() where id = $1", [sid]);
    await recordEvent(runner, { contractId: sid, by: o.by, action: "status", from: s.status, to: "superseded", note: `Replaced by "${c.title}" v${me.version}` });
  }
  await runner.query("update employment_contracts set status = 'active', effective_date = $2, updated_at = now() where id = $1", [c.id, o.effective]);
  await recordEvent(runner, { contractId: c.id, by: o.by, action: "status", from: c.status, to: "active", note: o.note ?? null });
  return gone;
}

/**
 * Someone has left (inside the caller's transaction): every contract still open (in force, signed and waiting to
 * start, or sent and not yet signed) ends. Each keeps its history. Returns how many changed.
 */
export async function endContracts(runner: Runner, employeeId: number, o: { by: number | null; note: string }) {
  const rows = (
    await runner.query<{ id: number; status: string }>(
      "select id, status from employment_contracts where employee_id = $1 and status in ('active','signed','sent') order by id for update",
      [employeeId],
    )
  ).rows;
  for (const c of rows) {
    await runner.query("update employment_contracts set status = 'ended', updated_at = now() where id = $1", [c.id]);
    await recordEvent(runner, { contractId: c.id, by: o.by, action: "status", from: c.status, to: "ended", note: o.note });
  }
  return rows.length;
}

/**
 * "Has left" was a mistake and they are back (inside the caller's transaction): each ended contract returns to what it
 * was before. One that was in force stays ended if another has come into force since. Returns how many changed.
 */
export async function reinstateContracts(runner: Runner, employeeId: number, o: { by: number | null; note: string }) {
  const rows = (
    await runner.query<{ id: number; was: string | null }>(
      `select c.id,
              (select e.from_status from contract_events e
                where e.contract_id = c.id and e.action = 'status' and e.to_status = 'ended' order by e.at desc, e.id desc limit 1) as was
         from employment_contracts c where c.employee_id = $1 and c.status = 'ended' order by c.id for update`,
      [employeeId],
    )
  ).rows;
  let n = 0;
  for (const c of rows) {
    if (c.was !== "active" && c.was !== "signed" && c.was !== "sent") continue;
    if (c.was === "active" && (await runner.query("select 1 from employment_contracts where employee_id = $1 and status = 'active'", [employeeId])).rowCount)
      continue;
    await runner.query("update employment_contracts set status = $2, updated_at = now() where id = $1", [c.id, c.was]);
    await recordEvent(runner, { contractId: c.id, by: o.by, action: "status", from: "ended", to: c.was, note: o.note });
    n++;
  }
  return n;
}

/** Runs on start and every hour: signed contracts set to become active on a date that has now come are made active. */
export async function activateDueContracts(now = new Date()) {
  const { rows } = await q<{ id: number }>(
    `select c.id from employment_contracts c
      where c.status = 'signed' and c.effective_date <= $1::date
        and exists (select 1 from contract_events ev where ev.contract_id = c.id and ev.action = 'activation_scheduled')`,
    [todaySA(now)],
  );
  const done: { id: number; superseded: number[] }[] = [];
  for (const r of rows) {
    const out = await tx(async (cl) => {
      const c = (await cl.query<ContractRow>("select * from employment_contracts where id = $1 for update", [r.id])).rows[0];
      if (!c || c.status !== "signed" || !c.effective_date || startsLater(c.effective_date, now)) return null;
      return activateContract(cl, c, { by: null, effective: c.effective_date, note: `Came into force on its effective date, ${c.effective_date}` });
    });
    if (out) done.push({ id: r.id, superseded: out });
  }
  return done;
}
