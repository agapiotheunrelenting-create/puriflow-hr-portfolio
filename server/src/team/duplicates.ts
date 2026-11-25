// Duplicates in a personnel file (the owner, 22 Nov 2026: "most of these are duplicates that need to be deleted"): what
// can go without losing anything, each with why. Never anything sent for signing, signed, in force, or that something
// still uses (a contract, a payslip, a form, a signing link); HR sees the list and removes them in one go.
import crypto from "node:crypto";
import { q, tx } from "../db.js";
import { decryptBuffer } from "../crypto.js";
import { recordEvent } from "./contracts.js";
import { letterGroup } from "../../../shared/probation.js";

/** id: the document; a second draft with no document yet is listed by its contract (a negative id: -contract id). */
export type Duplicate = { id: number; filename: string; category: string; uploadedAt: string; reason: string; contractId?: number };

/** Every document of this employee something still points at (only what a letter or draft rule below releases goes). */
async function usedIds(employeeId: number): Promise<Set<number>> {
  const { rows } = await q<{ id: number | null }>(
    `select document_id as id from employment_contracts where employee_id = $1
     union select signed_document_id from employment_contracts where employee_id = $1
     union select docx_document_id from hr_documents where employee_id = $1
     union select pdf_document_id from hr_documents where employee_id = $1
     union select document_id from knowledge_checks where employee_id = $1
     union select signed_document_id from signing_items where employee_id = $1
     union select ref_id from signing_items where employee_id = $1 and kind = 'file'
     union select document_id from payslips where employee_id = $1
     union select payslip_document_id from probation_endings where employee_id = $1
     union select details_document_id from document_requests where employee_id = $1
     union select document_id from candidate_requests where employee_id = $1
     union select undertaking_doc_id from academy_learners where employee_id = $1
     union select document_id from generated_letters where owner_type = 'employee' and owner_id = $1`,
    [employeeId],
  );
  return new Set(rows.map((r) => r.id).filter((x): x is number => x != null));
}

export async function findDuplicates(employeeId: number): Promise<Duplicate[]> {
  const out = new Map<number, Duplicate>();
  const docs = (
    await q<{ id: number; filename: string; category: string; uploaded_at: Date; size: number }>(
      "select id, filename, category, uploaded_at, size from documents where owner_type = 'employee' and owner_id = $1 order by uploaded_at desc, id desc",
      [employeeId],
    )
  ).rows;
  const byId = new Map(docs.map((d) => [d.id, d]));
  const add = (id: number, reason: string, contractId?: number) => {
    const d = byId.get(id);
    if (d && !out.has(id)) out.set(id, { id, filename: d.filename, category: d.category, uploadedAt: d.uploaded_at.toISOString(), reason, ...(contractId ? { contractId } : {}) });
  };

  // 1. letters: an earlier version never sent, and the same letter made more than once and never sent (the newest kept)
  const letters = (
    await q<{ id: number; family_id: number; version: number; template_key: string; title: string; document_id: number; sent: boolean; reason: string | null }>(
      `select g.id, g.family_id, g.version, g.template_key, g.title, g.document_id, g.reason,
              exists (select 1 from signing_items s where s.kind = 'letter' and s.ref_id = g.id) as sent
         from generated_letters g where g.owner_type = 'employee' and g.owner_id = $1 order by g.id desc`,
      [employeeId],
    )
  ).rows;
  const latest = new Map<number, number>();
  for (const l of letters) latest.set(l.family_id, Math.max(latest.get(l.family_id) ?? 0, l.version));
  // the newest of each letter (sent or not) is kept; an older one never sent goes (every probation agreement is one)
  const keptUnsent = new Set<string>();
  for (const l of letters) {
    if (l.sent) {
      if (l.version === latest.get(l.family_id)) keptUnsent.add(letterGroup(l.template_key));
      continue;
    }
    if (l.version < (latest.get(l.family_id) ?? 0)) {
      // a copy made automatically when the file changed (before 22 Nov 2026 these piled up); a correction HR made on
      // purpose stays in the letter's history to compare
      const next = letters.find((x) => x.family_id === l.family_id && x.version === l.version + 1);
      if (!next || /^Updated from the employee file/.test(next.reason ?? "")) add(l.document_id, `An earlier version of ${l.title}, never sent`);
    } else if (keptUnsent.has(letterGroup(l.template_key))) add(l.document_id, `${l.title} made again, never sent: the newest is kept`);
    else keptUnsent.add(letterGroup(l.template_key));
  }

  // 2. draft contracts: more than one draft of the same contract (the newest kept; the others are cancelled)
  const drafts = (
    await q<{ id: number; template_key: string | null; title: string; document_id: number | null; created_at: Date }>(
      "select id, template_key, title, document_id, created_at from employment_contracts where employee_id = $1 and status = 'draft' order by id desc",
      [employeeId],
    )
  ).rows;
  const seenDraft = new Set<string>();
  for (const c of drafts) {
    const k = c.template_key ?? c.title;
    if (!seenDraft.has(k)) {
      seenDraft.add(k);
      continue;
    }
    if (c.document_id) add(c.document_id, `A second draft of ${c.title}: the newest draft is kept`, c.id);
    else out.set(-c.id, { id: -c.id, filename: c.title, category: "contract", uploadedAt: c.created_at.toISOString(), reason: `A second draft of ${c.title}: the newest draft is kept`, contractId: c.id });
  }

  // 3. identical copies of the same kind: the copy nothing uses (the newest kept when none is used)
  const used = await usedIds(employeeId);
  const groups = new Map<string, number[]>();
  for (const d of docs) {
    const row = await q<{ data: Buffer }>("select data from documents where id = $1", [d.id]);
    const data = row.rows[0]?.data;
    if (!data) continue;
    let hash: string;
    try {
      hash = crypto.createHash("sha256").update(decryptBuffer(data)).digest("hex");
    } catch {
      continue;
    }
    const k = `${d.category}:${hash}`;
    groups.set(k, [...(groups.get(k) ?? []), d.id]);
  }
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    const keep = ids.find((id) => used.has(id) && !out.has(id)) ?? ids.find((id) => !out.has(id)) ?? ids[0]!;
    const kept = byId.get(keep)!;
    for (const id of ids) if (id !== keep && !used.has(id)) add(id, `The same file as "${kept.filename}"`);
  }

  // 4b. earlier versions of the contract (the owner, 22 Nov 2026: "too many versions here … I need to delete those
  // duplicates"): a replaced or withdrawn version's file, when it was never signed; a signed one's Word copy (its signed
  // copy stays, the record of what was agreed)
  const old = (
    await q<{ id: number; title: string; version: number; status: string; document_id: number | null; signed_document_id: number | null }>(
      "select id, title, version, status, document_id, signed_document_id from employment_contracts where employee_id = $1 and status in ('superseded','cancelled') order by version, id",
      [employeeId],
    )
  ).rows;
  for (const c of old) {
    if (!c.document_id || c.document_id === c.signed_document_id) continue;
    add(c.document_id, c.signed_document_id ? `The Word copy of ${c.title} v${c.version}, replaced: its signed copy stays` : `${c.title} v${c.version}, ${c.status === "cancelled" ? "withdrawn" : "replaced"} and never signed`);
  }

  // 4. a contract's working copy left behind when it was made again, that no contract uses
  for (const d of docs) {
    if (d.category !== "contract" || used.has(d.id) || out.has(d.id)) continue;
    if (/ v\d+ - .+\.docx$/i.test(d.filename)) add(d.id, "An old working copy of a contract that no contract uses");
  }
  return [...out.values()];
}

/** Remove the ones chosen, only if they're still duplicates now. Returns how many went. */
export async function removeDuplicates(employeeId: number, ids: number[], userId: number): Promise<number> {
  const now = new Map((await findDuplicates(employeeId)).map((d) => [d.id, d]));
  const go = ids.filter((id) => now.has(id));
  if (!go.length) return 0;
  await tx(async (cl) => {
    // an earlier version's file may go, as on the file's own Delete (documents.ts deleteDocument)
    await cl.query("select set_config('puriflow.delete_old_file', 'on', true)");
    for (const id of go) {
      const d = now.get(id)!;
      // a second draft: cancelled (its history kept), its working copy removed
      if (d.contractId) {
        await cl.query("update employment_contracts set status = 'cancelled', document_id = null, updated_at = now() where id = $1 and status = 'draft'", [d.contractId]);
        await recordEvent(cl, { contractId: d.contractId, by: userId, action: "status", from: "draft", to: "cancelled", note: "A second draft of the same contract: removed as a duplicate" });
      }
      if (id > 0) await cl.query("delete from documents where id = $1 and owner_type = 'employee' and owner_id = $2", [id, employeeId]);
    }
  });
  return go.length;
}
