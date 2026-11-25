// Server-side form drafts (master spec §8, §26): whatever someone has typed into an HR form is saved
// on the server as they type, per person and per form (kind + key), sealed. Leaving the page, closing
// the browser or switching devices loses nothing; reopening the form restores it. Drafts untouched for
// 180 days are removed (they can hold personal information).
import { DRAFT_KEY_RE, DRAFT_KIND_RE } from "../../../shared/docmodel.js";
import { q } from "../db.js";
import { seal, unseal } from "../crypto.js";
import { HttpError } from "../http.js";

export const MAX_DRAFT_BYTES = 400_000;
export const DRAFT_KEEP_DAYS = 180;

export function checkKindKey(kind: string, key: string) {
  if (!DRAFT_KIND_RE.test(kind)) throw new HttpError(400, "Bad draft kind");
  if (!DRAFT_KEY_RE.test(key)) throw new HttpError(400, "Bad draft key");
}

export async function listDrafts(userId: number) {
  const { rows } = await q<{ kind: string; key: string; title: string | null; updated_at: string; revision: number }>(
    "select kind, key, title, updated_at, revision from form_drafts where user_id = $1 order by updated_at desc limit 200",
    [userId],
  );
  return rows;
}

export async function getDraft(userId: number, kind: string, key: string) {
  checkKindKey(kind, key);
  const { rows } = await q<{ data_enc: string; title: string | null; updated_at: string; revision: number }>(
    "select data_enc, title, updated_at, revision from form_drafts where user_id = $1 and kind = $2 and key = $3",
    [userId, kind, key],
  );
  const r = rows[0];
  if (!r) return null;
  return { data: unseal(r.data_enc), title: r.title, updatedAt: r.updated_at, revision: r.revision };
}

/**
 * Save a draft. With `baseRevision`, nothing is saved and `conflict` is returned when the stored draft
 * has moved on (saved from another tab or device), unless `force` is set.
 */
export async function putDraft(userId: number, kind: string, key: string, input: { data: unknown; title?: string | null; baseRevision?: number | null; force?: boolean }) {
  checkKindKey(kind, key);
  const json = JSON.stringify(input.data ?? null);
  if (Buffer.byteLength(json) > MAX_DRAFT_BYTES) throw new HttpError(413, "This draft is too long to save. Shorten the longest sections.");
  const sealed = seal(input.data ?? null) ?? seal({});
  const title = input.title?.trim().slice(0, 200) || null;
  const base = input.baseRevision != null && !input.force ? input.baseRevision : null;
  // one statement: the save only lands when the stored draft is still the one this window started from
  const { rows } = await q<{ updated_at: string; revision: number }>(
    `insert into form_drafts (user_id, kind, key, title, data_enc) values ($1, $2, $3, $4, $5)
     on conflict (user_id, kind, key) do update set data_enc = excluded.data_enc, title = coalesce(excluded.title, form_drafts.title),
       revision = form_drafts.revision + 1, updated_at = now()
     where $6::int is null or form_drafts.revision = $6::int
     returning updated_at, revision`,
    [userId, kind, key, title, sealed, base],
  );
  if (!rows[0]) {
    const cur = await q<{ revision: number }>("select revision from form_drafts where user_id = $1 and kind = $2 and key = $3", [userId, kind, key]);
    return { conflict: true as const, revision: cur.rows[0]?.revision ?? 0 };
  }
  // old drafts go (personal information should not sit forever in half-filled forms)
  if (Math.random() < 0.05) await q(`delete from form_drafts where updated_at < now() - interval '${DRAFT_KEEP_DAYS} days'`).catch(() => {});
  return { conflict: false as const, updatedAt: rows[0]!.updated_at, revision: rows[0]!.revision };
}

export async function deleteDraft(userId: number, kind: string, key: string) {
  checkKindKey(kind, key);
  const r = await q("delete from form_drafts where user_id = $1 and kind = $2 and key = $3", [userId, kind, key]);
  return (r.rowCount ?? 0) > 0;
}
