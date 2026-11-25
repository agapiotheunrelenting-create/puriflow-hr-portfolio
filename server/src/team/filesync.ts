// The employee file drives the documents made from it (the owner, 12 Nov 2026: "the app doesn't update all the previous
// contracts … it should identify her details were updated, or she has new details, update all the existing details,
// so I don't have to constantly look back and forth"). When the file is saved:
//   - a draft contract takes every detail the file has, in the same save, with the change in the contract's history;
//   - a letter not yet sent for signing gets a corrected version (the earlier one stays on file);
//   - a contract or letter already sent or signed is never changed: Send for signing says what differs, with a
//     one-click correction.
import type { Request } from "express";
import { can, mayUnlock } from "../auth.js";
import { seal, unseal } from "../crypto.js";
import { q } from "../db.js";
import { audit } from "../audit.js";
import { FILE_SYNC_PLACEHOLDERS, placeholderLabel, type ViewerCaps } from "../../../shared/team.js";
import { employeeContractValues, fileLetter, loadTemplate, renderTemplate, type Runner } from "./letters.js";
import { recordEvent } from "./contracts.js";

/** What the person saving may put into a document (by role; seeing it still needs the unlock). */
const capsFor = (req: Request): ViewerCaps => ({ sensitive: mayUnlock(req.user), pay: can(req.user, "pay") });

const same = (k: string, a?: string, b?: string) => {
  const n = (s?: string) => {
    const t = (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
    if (k !== "Amount" || !t) return t;
    const v = Number(t.replace(/[^\d.]/g, ""));
    return isNaN(v) ? t : v.toFixed(2);
  };
  return n(a) === n(b);
};

/**
 * The file's value for each detail a document shows that it now has differently (none where the file is blank).
 * `only`: just these details (those a save changed), so a detail HR typed differently in a document stays as it is.
 */
export function fromFile(doc: Record<string, string>, file: Record<string, string>, shown: string[] | null, only?: string[] | null) {
  const out: Record<string, string> = {};
  for (const k of only ? FILE_SYNC_PLACEHOLDERS.filter((x) => only.includes(x)) : FILE_SYNC_PLACEHOLDERS) {
    if (shown ? !shown.includes(k) : !(k in doc)) continue;
    const v = file[k];
    if (v?.trim() && !same(k, doc[k], v)) out[k] = v;
  }
  return out;
}

/** The values the file gives an employee's documents, for the person saving. */
export const fileValuesFor = (req: Request, employeeId: number, runner?: Runner) => employeeContractValues(employeeId, capsFor(req), runner);

/** What a save changed in what the file gives its documents (placeholder names), from the values before and after. */
export const changedDetails = (before: Record<string, string>, after: Record<string, string>) => FILE_SYNC_PLACEHOLDERS.filter((k) => !same(k, before[k], after[k]));

/**
 * Draft contracts follow the file, inside the save that changed it. Returns the contracts brought up to date.
 * `only`: the details this save changed (none given: everything the file has, as when Send for signing opens); `skip`:
 * the contract the change came from (HR is editing it: its own values stay, and its differences are offered to the file).
 */
export async function syncDraftContracts(cl: Runner, req: Request, employeeId: number, opts: { only?: string[] | null; skip?: number | null } = {}) {
  if (opts.only && !opts.only.length) return [];
  const drafts = (
    await cl.query<{ id: number; values_enc: string | null; placeholders: string[] | null }>(
      `select c.id, c.values_enc, t.placeholders from employment_contracts c left join doc_templates t on t.key = c.template_key
        where c.employee_id = $1 and c.status = 'draft' and c.template_key is not null and c.id <> $2 for update of c`,
      [employeeId, opts.skip ?? 0],
    )
  ).rows;
  if (!drafts.length) return [];
  const fresh = await employeeContractValues(employeeId, capsFor(req), cl);
  if (!fresh) return [];
  const done: number[] = [];
  for (const d of drafts) {
    const vals = unseal<Record<string, string>>(d.values_enc) ?? {};
    const upd = fromFile(vals, fresh.values, d.placeholders?.length ? d.placeholders : null, opts.only);
    const keys = Object.keys(upd);
    if (!keys.length) continue;
    await cl.query("update employment_contracts set values_enc = $2, updated_at = now() where id = $1", [d.id, seal({ ...vals, ...upd })]);
    await recordEvent(cl, {
      contractId: d.id,
      by: req.user?.id ?? null,
      action: "edited",
      changes: keys.map((k) => ({ field: k, old: vals[k] ?? "", new: upd[k]! })),
      note: "Updated from the employee file",
    });
    done.push(d.id);
  }
  return done;
}

/**
 * Letters not yet sent for signing get a corrected version from the file (after the save, outside its transaction: a
 * Word document is made). Returns the letters corrected, by title. A failure is logged and never fails the save.
 */
type LetterRow = { id: number; family_id: number; owner_id: number; template_key: string; title: string; values_enc: string | null; first_name: string; last_name: string };

/**
 * A letter's next version with the file's details where they differ (HR's "Correct it", or by itself for a letter not
 * yet sent). Null when it already matches the file. Throws when it can't be made.
 */
export async function correctLetter(req: Request, l: LetterRow, file: Record<string, string>, only?: string[] | null): Promise<{ letterId: number; title: string; labels: string[] } | null> {
  const t = await loadTemplate(l.template_key);
  if (!t) return null;
  const vals = unseal<Record<string, string>>(l.values_enc);
  if (!vals) return null;
  const upd = fromFile(vals, file, t.placeholders?.length ? t.placeholders : null, only);
  const keys = Object.keys(upd);
  if (!keys.length) return null;
  const values = { ...vals, ...upd };
  const labels = [...new Set(keys.map(placeholderLabel))];
  // the unsent letter it replaces goes (team/letters.ts dropUnsentEarlier): same name
  const name = `${t.title} - ${l.first_name} ${l.last_name}`;
  const r = await fileLetter({
    ownerType: "employee",
    ownerId: l.owner_id,
    templateKey: t.key,
    title: t.title,
    filename: `${name}.docx`,
    values,
    data: renderTemplate(t.data, values),
    userId: req.user!.id,
    corrects: { familyId: l.family_id, id: l.id, reason: `Updated from the employee file: ${labels.join(", ")}` },
    replaceUnsent: true,
  });
  await audit(req, "letter.generated", "employee", l.owner_id, { template: t.key, saved: true, corrects: l.id, fromFile: labels });
  return { letterId: r.letterId, title: t.title, labels };
}

/** The latest version of each of an employee's letters (only those not sent for signing, unless `sentToo`). */
export async function latestLetters(employeeId: number, opts: { sentToo?: boolean; id?: number } = {}) {
  return (
    await q<LetterRow>(
      // the newest version of each letter first, then (unless sentToo) only those not sent for signing: an older version
      // is never the one corrected
      `select l.* from (
         select distinct on (g.family_id) g.id, g.family_id, g.owner_id, g.template_key, g.title, g.values_enc, e.first_name, e.last_name
           from generated_letters g join employees e on e.id = g.owner_id
          where g.owner_type = 'employee' and g.owner_id = $1
          order by g.family_id, g.version desc, g.id desc) l
        ${opts.sentToo ? "" : "where not exists (select 1 from signing_items s where s.kind = 'letter' and s.ref_id = l.id)"}`,
      [employeeId],
    )
  ).rows.filter((l) => !opts.id || l.id === opts.id);
}

/** `only`: the details a save changed (none given: everything the file has, as when Send for signing opens). */
export async function syncLetters(req: Request, employeeId: number, only?: string[] | null): Promise<string[]> {
  if (only && !only.length) return [];
  // sent for signing (waiting or signed): never changed by itself
  const latest = await latestLetters(employeeId);
  if (!latest.length) return [];
  const fresh = await employeeContractValues(employeeId, capsFor(req));
  if (!fresh) return [];
  const done: string[] = [];
  for (const l of latest) {
    try {
      const r = await correctLetter(req, l, fresh.values, only);
      if (r) done.push(r.title);
    } catch (e) {
      console.warn(`[filesync] letter ${l.id} not corrected:`, (e as Error).message);
    }
  }
  return done;
}
