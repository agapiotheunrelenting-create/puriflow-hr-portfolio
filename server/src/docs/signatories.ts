// Authorised signatories (master spec §3, §4, §28): the management and HR people who sign HR documents
// for Puriflow, each with a designation, initials, a preferred signature style or an uploaded
// signature picture, and an active flag. Never deleted; every change is kept in record_changes.
import type pg from "pg";
import { z } from "zod";
import { DEFAULT_SIGNATURE_STYLE, SIGNATURE_STYLE_KEYS, initialsOf, signatureStyle } from "../../../shared/docmodel.js";
import { db } from "../db.js";
import { decryptBuffer, encryptBuffer, seal } from "../crypto.js";
import { renderSignaturePng } from "./signatures.js";

type Runner = Pick<pg.PoolClient, "query">;

export type SignatoryRow = {
  id: number;
  user_id: number | null;
  first_name: string;
  last_name: string;
  designation: string;
  initials: string;
  email: string | null;
  phone: string | null;
  signature_style: string;
  signature_mode: "style" | "image";
  signature_image: Buffer | null;
  signature_image_at: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
};

/** What the API shows (never the picture bytes). */
export function presentSignatory(r: SignatoryRow, opts: { full: boolean }) {
  const base = {
    id: r.id,
    first_name: r.first_name,
    last_name: r.last_name,
    name: `${r.first_name} ${r.last_name}`,
    designation: r.designation,
    initials: r.initials,
    active: r.active,
    user_id: r.user_id,
  };
  if (!opts.full) return base;
  return {
    ...base,
    email: r.email,
    phone: r.phone,
    signature_style: r.signature_style,
    signature_mode: r.signature_mode,
    has_image: !!r.signature_image,
    signature_image_at: r.signature_image_at,
    updated_at: r.updated_at,
  };
}

const text = (max: number) => z.string().trim().max(max);
export const signatorySchema = z.object({
  userId: z.number().int().positive().nullable().optional(),
  firstName: text(80).min(1, "Enter the first name"),
  lastName: text(80).min(1, "Enter the surname"),
  designation: text(120).min(2, "Enter the designation, e.g. Director or HR Manager"),
  initials: z
    .string()
    .trim()
    .max(6)
    .regex(/^[\p{L}.\s-]*$/u, "Initials are letters only")
    .optional(),
  email: z.union([z.literal(""), z.string().trim().max(160).email("Enter a valid email address")]).optional(),
  phone: text(40).optional(),
  signatureStyle: z.enum(SIGNATURE_STYLE_KEYS).optional(),
  signatureMode: z.enum(["style", "image"]).optional(),
  active: z.boolean().optional(),
});
export type SignatoryInput = z.infer<typeof signatorySchema>;

/** Fields a signatory may change on their own record (style and picture), without HR rights. */
export const SELF_FIELDS = new Set(["signatureStyle", "signatureMode"]);

const COLUMN: Record<string, string> = {
  userId: "user_id",
  firstName: "first_name",
  lastName: "last_name",
  designation: "designation",
  initials: "initials",
  email: "email",
  phone: "phone",
  signatureStyle: "signature_style",
  signatureMode: "signature_mode",
  active: "active",
};

export const normInitials = (s: string) => s.replace(/[^\p{L}]/gu, "").toUpperCase().slice(0, 4);

export async function getSignatory(id: number, runner: Runner = db()) {
  const r = await runner.query<SignatoryRow>("select * from signatories where id = $1", [id]);
  return r.rows[0];
}

export async function listSignatories(opts: { includeInactive?: boolean } = {}, runner: Runner = db()) {
  const r = await runner.query<SignatoryRow>(
    `select * from signatories where ($1 or active) order by active desc, last_name, first_name, id`,
    [!!opts.includeInactive],
  );
  return r.rows;
}

async function recordChanges(runner: Runner, id: number, before: Record<string, unknown> | null, after: Record<string, unknown>, userId: number | null) {
  for (const [k, v] of Object.entries(after)) {
    const old = before ? before[k] : null;
    const a = old == null || old === "" ? null : String(old);
    const b = v == null || v === "" ? null : String(v);
    if (a === b) continue;
    await runner.query("insert into record_changes (entity, entity_id, field, old_enc, new_enc, sensitive, by_user) values ('signatory', $1, $2, $3, $4, false, $5)", [
      id,
      k,
      seal(a),
      seal(b),
      userId,
    ]);
  }
}

export async function createSignatory(input: SignatoryInput, userId: number | null, runner: Runner = db()) {
  const initials = normInitials(input.initials || initialsOf(input.firstName, input.lastName));
  const values = {
    user_id: input.userId ?? null,
    first_name: input.firstName,
    last_name: input.lastName,
    designation: input.designation,
    initials,
    email: input.email || null,
    phone: input.phone || null,
    signature_style: input.signatureStyle ?? DEFAULT_SIGNATURE_STYLE,
    signature_mode: "style" as const,
    active: input.active ?? true,
  };
  const r = await runner.query<SignatoryRow>(
    `insert into signatories (user_id, first_name, last_name, designation, initials, email, phone, signature_style, signature_mode, active, created_by, updated_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) returning *`,
    [values.user_id, values.first_name, values.last_name, values.designation, values.initials, values.email, values.phone, values.signature_style, values.signature_mode, values.active, userId],
  );
  const row = r.rows[0]!;
  await recordChanges(runner, row.id, null, values, userId);
  return row;
}

export async function updateSignatory(id: number, patch: Partial<SignatoryInput>, userId: number | null, runner: Runner = db()) {
  const before = await getSignatory(id, runner);
  if (!before) return null;
  const set: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || !(k in COLUMN)) continue;
    set[COLUMN[k]!] = k === "initials" ? normInitials(String(v)) || initialsOf(patch.firstName ?? before.first_name, patch.lastName ?? before.last_name) : v === "" ? null : v;
  }
  if (set.signature_mode === "image" && !before.signature_image) throw new Error("NO_IMAGE");
  const keys = Object.keys(set);
  if (!keys.length) return before;
  const r = await runner.query<SignatoryRow>(
    `update signatories set ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_by = $${keys.length + 2}, updated_at = now() where id = $1 returning *`,
    [id, ...keys.map((k) => set[k]), userId],
  );
  await recordChanges(runner, id, before as unknown as Record<string, unknown>, set, userId);
  return r.rows[0]!;
}

/** Store (or replace) the uploaded signature picture: already cleaned to a transparent PNG. */
export async function setSignatureImage(id: number, png: Buffer | null, userId: number | null, runner: Runner = db()) {
  const before = await getSignatory(id, runner);
  if (!before) return null;
  const r = png
    ? await runner.query<SignatoryRow>(
        "update signatories set signature_image = $2, signature_image_at = now(), signature_mode = 'image', updated_by = $3, updated_at = now() where id = $1 returning *",
        [id, encryptBuffer(png), userId],
      )
    : await runner.query<SignatoryRow>(
        "update signatories set signature_image = null, signature_image_at = null, signature_mode = 'style', updated_by = $2, updated_at = now() where id = $1 returning *",
        [id, userId],
      );
  await recordChanges(
    runner,
    id,
    { signature_image: before.signature_image ? `picture uploaded ${new Date(before.signature_image_at!).toISOString()}` : null, signature_mode: before.signature_mode },
    { signature_image: png ? "new picture uploaded" : null, signature_mode: png ? "image" : "style" },
    userId,
  );
  return r.rows[0]!;
}

/** The signature as it would be printed now: the uploaded picture, or the name in the chosen style. */
export function signaturePngOf(s: Pick<SignatoryRow, "first_name" | "last_name" | "signature_style" | "signature_mode" | "signature_image">): Buffer {
  if (s.signature_mode === "image" && s.signature_image) return decryptBuffer(s.signature_image);
  return renderSignaturePng(`${s.first_name} ${s.last_name}`, signatureStyle(s.signature_style).key);
}
