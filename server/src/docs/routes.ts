// /api/docs: signature styles and fonts, authorised signatories, versioned HR documents, previews and
// server-side form drafts. Mounted once in index.ts.
import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { SIGNATURE_STYLES, SIGNATURE_STYLE_KEYS, initialsOf } from "../../../shared/docmodel.js";
import { q } from "../db.js";
import { unseal } from "../crypto.js";
import { HttpError, idParam, parse, rateLimiter, isId } from "../http.js";
import { can, requireCap, requireUser } from "../auth.js";
import { audit } from "../audit.js";
import { upload } from "../documents.js";
import { SERVABLE_FONTS, fontBytes, fontPath } from "./assets.js";
import { cleanSignatureName, renderSignaturePng } from "./signatures.js";
import { cleanSignatureImage, imageInfo } from "./png.js";
import {
  SELF_FIELDS,
  createSignatory,
  getSignatory,
  listSignatories,
  presentSignatory,
  setSignatureImage,
  signaturePngOf,
  signatorySchema,
  updateSignatory,
  type SignatoryRow,
} from "./signatories.js";
import { listDocKinds } from "./kinds.js";
import { createDraft, detail, documentFile, finalise, listForEmployee, previewPdf, revise, updateDraft, voidDocument } from "./hrdocs.js";
import { deleteDraft, getDraft, listDrafts, putDraft } from "./drafts.js";

export const docsRouter = Router();

/** PDFs shown inside the app's own preview frame (the app's default policy forbids framing). */
function sendFile(res: Response, f: { buffer: Buffer; mime: string; filename: string }, inline: boolean) {
  res.setHeader("Content-Type", f.mime);
  res.setHeader("Content-Length", String(f.buffer.length));
  const ascii = f.filename.replace(/[^\w.\- ()]/g, "_");
  res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
  res.setHeader("Cache-Control", "no-store");
  if (inline) {
    res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
  }
  res.end(f.buffer);
}

// ---------------------------------------------------------------- fonts and signature styles

/** The signature fonts, for live previews in the browser (public: they are open-licence fonts). */
docsRouter.get("/fonts/:file", (req, res) => {
  const file = String(req.params.file);
  if (!SERVABLE_FONTS.has(file)) throw new HttpError(404, "Not found");
  let buf: Buffer;
  try {
    buf = fontBytes(fontPath(file));
  } catch {
    throw new HttpError(404, "Not found");
  }
  res.setHeader("Content-Type", "font/ttf");
  res.setHeader("Cache-Control", "public, max-age=604800");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.end(buf);
});

docsRouter.get("/signature-styles", requireCap("team"), (_req, res) => {
  res.json({ styles: SIGNATURE_STYLES.map(({ key, label, description, file }) => ({ key, label, description, font: `/api/docs/fonts/${file}` })) });
});

const previewLimit = rateLimiter(240, 60_000);
/** A typed name in a style, exactly as it would be printed. */
docsRouter.get("/signature-preview", requireCap("team"), (req, res) => {
  if (!previewLimit(String(req.user!.id))) throw new HttpError(429, "Too many previews. Wait a minute.");
  const style = z.enum(SIGNATURE_STYLE_KEYS).safeParse(req.query.style);
  const name = cleanSignatureName(String(req.query.name ?? ""));
  if (!style.success) throw new HttpError(400, "Unknown signature style");
  if (!name) throw new HttpError(400, "Enter a name");
  const png = renderSignaturePng(name, style.data);
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "private, max-age=600");
  res.end(png);
});

// ---------------------------------------------------------------- signatories

const isSelf = (req: Request, s: SignatoryRow) => !!s.user_id && s.user_id === req.user?.id;
// Linking a login to a signatory is what lets that login sign with the signature, so only the Senior Manager does it.
const LINK_ONLY = "Only the Senior Manager can link a login to a signatory: the login it is linked to is the only one that can sign with it.";
/** A linked signature belongs to that person: only they change its style or picture (HR sets it up before it is linked). */
function assertMaySetSignature(req: Request, s: SignatoryRow) {
  if (s.user_id && !isSelf(req, s)) throw new HttpError(403, `Only ${s.first_name} ${s.last_name} can change their own signature, from their own login.`);
  if (!s.user_id && !can(req.user, "team.edit")) throw new HttpError(403, "Only HR can change this signature");
}
async function signatoryOr404(req: Request) {
  const s = await getSignatory(idParam(req));
  if (!s) throw new HttpError(404, "Signatory not found");
  return s;
}

docsRouter.get("/signatories", requireCap("team"), async (req, res) => {
  const manage = can(req.user, "team.edit");
  const rows = await listSignatories({ includeInactive: manage && req.query.all === "1" });
  res.json({
    signatories: rows.map((r) => presentSignatory(r, { full: manage || isSelf(req, r) })),
    canManage: manage,
    canLink: can(req.user, "users.manage"),
    me: rows.find((r) => isSelf(req, r))?.id ?? null,
  });
});

/** Logins that can be linked to a signatory (name and email only). */
docsRouter.get("/signatories/users", requireCap("team.edit"), async (_req, res) => {
  const { rows } = await q("select u.id, u.name, u.email, u.role, s.id as signatory_id from users u left join signatories s on s.user_id = u.id where u.active order by u.name");
  res.json({ users: rows });
});

/** The current login's own signatory record, so anyone can choose their own style. */
docsRouter.get("/signatories/me", requireUser, async (req, res) => {
  const { rows } = await q<SignatoryRow>("select * from signatories where user_id = $1", [req.user!.id]);
  res.json({ signatory: rows[0] ? presentSignatory(rows[0], { full: true }) : null });
});

docsRouter.post("/signatories", requireCap("team.edit"), async (req, res) => {
  const b = parse(signatorySchema, req.body);
  if (b.userId && !can(req.user, "users.manage")) throw new HttpError(403, LINK_ONLY);
  if (b.userId) {
    const taken = await q("select 1 from signatories where user_id = $1", [b.userId]);
    if (taken.rowCount) throw new HttpError(409, "That login already has a signatory record.");
  }
  const s = await createSignatory(b, req.user!.id);
  await audit(req, "signatory.created", "signatory", s.id, { name: `${s.first_name} ${s.last_name}`, designation: s.designation });
  res.json({ signatory: presentSignatory(s, { full: true }) });
});

docsRouter.patch("/signatories/:id", requireUser, async (req, res) => {
  const s = await signatoryOr404(req);
  const b = parse(signatorySchema.partial(), req.body);
  const manage = can(req.user, "team.edit");
  if (!manage) {
    if (!isSelf(req, s)) throw new HttpError(403, "Only HR can change signatories");
    const other = Object.keys(b).filter((k) => !SELF_FIELDS.has(k) && (b as Record<string, unknown>)[k] !== undefined);
    if (other.length) throw new HttpError(403, "You can change your own signature style and picture; HR changes the other details.");
  }
  if (b.userId !== undefined && (b.userId ?? null) !== s.user_id && !can(req.user, "users.manage")) throw new HttpError(403, LINK_ONLY);
  if ((b.signatureStyle !== undefined && b.signatureStyle !== s.signature_style) || (b.signatureMode !== undefined && b.signatureMode !== s.signature_mode))
    assertMaySetSignature(req, s);
  if (b.userId) {
    const taken = await q("select 1 from signatories where user_id = $1 and id <> $2", [b.userId, s.id]);
    if (taken.rowCount) throw new HttpError(409, "That login already has a signatory record.");
  }
  let updated: SignatoryRow | null;
  try {
    updated = await updateSignatory(s.id, b, req.user!.id);
  } catch (e) {
    if ((e as Error).message === "NO_IMAGE") throw new HttpError(400, "Upload a signature picture first.");
    throw e;
  }
  await audit(req, b.active === false ? "signatory.deactivated" : b.active === true && !s.active ? "signatory.activated" : "signatory.updated", "signatory", s.id, {
    fields: Object.keys(b),
  });
  res.json({ signatory: presentSignatory(updated!, { full: true }) });
});

docsRouter.delete("/signatories/:id", requireCap("team.edit"), () => {
  throw new HttpError(405, "Signatories are never deleted, so documents they signed stay traceable. Mark the signatory inactive instead.");
});

/** The signature as it would be printed now (uploaded picture or the name in the chosen style). */
docsRouter.get("/signatories/:id/signature.png", requireUser, async (req, res) => {
  const s = await signatoryOr404(req);
  if (!can(req.user, "team.edit") && !isSelf(req, s)) throw new HttpError(403, "You don't have access to this signature");
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "no-store");
  res.end(signaturePngOf(s));
});

const imageLimit = rateLimiter(20, 60 * 60_000);
docsRouter.post("/signatories/:id/signature-image", requireUser, upload.single("file"), async (req, res) => {
  const s = await signatoryOr404(req);
  assertMaySetSignature(req, s);
  if (!imageLimit(String(req.user!.id))) throw new HttpError(429, "Too many uploads. Try again later.");
  if (!req.file) throw new HttpError(400, "Choose a picture of the signature (PNG or JPG).");
  if (req.file.size > 5 * 1024 * 1024) throw new HttpError(413, "Use a picture under 5 MB.");
  const info = imageInfo(req.file.buffer);
  if (!info) throw new HttpError(400, "Upload the signature as a PNG or JPG picture.");
  if (info.width * info.height > 24_000_000) throw new HttpError(400, "That picture is too large. Crop it to the signature or use a smaller photo.");
  const cleaned = cleanSignatureImage(req.file.buffer);
  if (!cleaned) throw new HttpError(400, "No signature was found in that picture. Sign in dark ink on white paper and take the photo straight on.");
  const updated = await setSignatureImage(s.id, cleaned.png, req.user!.id);
  await audit(req, "signatory.signature_uploaded", "signatory", s.id, { width: cleaned.width, height: cleaned.height });
  res.json({ signatory: presentSignatory(updated!, { full: true }) });
});

/** Stop using the uploaded picture (back to the typed style). Documents already final keep their copy. */
docsRouter.delete("/signatories/:id/signature-image", requireUser, async (req, res) => {
  const s = await signatoryOr404(req);
  assertMaySetSignature(req, s);
  const updated = await setSignatureImage(s.id, null, req.user!.id);
  await audit(req, "signatory.signature_removed", "signatory", s.id);
  res.json({ signatory: presentSignatory(updated!, { full: true }) });
});

docsRouter.get("/signatories/:id/history", requireCap("team.edit"), async (req, res) => {
  const s = await signatoryOr404(req);
  const { rows } = await q<{ field: string; old_enc: string | null; new_enc: string | null; at: string; by: string | null }>(
    "select r.field, r.old_enc, r.new_enc, r.at, u.name as by from record_changes r left join users u on u.id = r.by_user where r.entity = 'signatory' and r.entity_id = $1 order by r.at desc, r.id desc limit 300",
    [s.id],
  );
  res.json({ changes: rows.map((r) => ({ field: r.field, old: unseal(r.old_enc), new: unseal(r.new_enc), at: r.at, by: r.by })) });
});

docsRouter.get("/initials", requireUser, (req, res) => {
  res.json({ initials: initialsOf(String(req.query.first ?? ""), String(req.query.last ?? "")) });
});

// ---------------------------------------------------------------- HR documents

docsRouter.get("/kinds", requireCap("team"), (_req, res) => {
  res.json({ kinds: listDocKinds().map((k) => ({ kind: k.kind, label: k.label, internal: !!k.internal, category: k.category })) });
});

docsRouter.get("/hr-documents", requireCap("team"), async (req, res) => {
  const employeeId = Number(req.query.employeeId);
  if (!isId(employeeId)) throw new HttpError(400, "Choose the employee");
  const kind = typeof req.query.kind === "string" && req.query.kind ? req.query.kind : null;
  res.json({ documents: await listForEmployee(req, employeeId, kind) });
});

docsRouter.post("/hr-documents", requireCap("team"), async (req, res) => {
  const b = parse(z.object({ kind: z.string().max(60), employeeId: z.number().int().positive(), data: z.unknown() }), req.body);
  const id = await createDraft(req, b);
  res.json(await detail(req, id));
});

docsRouter.get("/hr-documents/:id", requireCap("team"), async (req, res) => {
  res.json(await detail(req, idParam(req)));
});

docsRouter.patch("/hr-documents/:id", requireCap("team"), async (req, res) => {
  const b = parse(z.object({ data: z.unknown(), baseUpdatedAt: z.string().max(60).nullable().optional() }).strict(), req.body);
  const id = idParam(req);
  await updateDraft(req, id, b);
  res.json(await detail(req, id));
});

docsRouter.post("/hr-documents/:id/finalise", requireCap("team"), async (req, res) => {
  const id = idParam(req);
  await finalise(req, id);
  res.json(await detail(req, id));
});

docsRouter.post("/hr-documents/:id/revise", requireCap("team"), async (req, res) => {
  const b = parse(z.object({ reason: z.string().max(1000) }), req.body);
  const r = await revise(req, idParam(req), b.reason);
  res.json({ ...(await detail(req, r.id)), existed: r.existed });
});

docsRouter.post("/hr-documents/:id/void", requireCap("team"), async (req, res) => {
  const b = parse(z.object({ reason: z.string().max(1000) }), req.body);
  const id = idParam(req);
  await voidDocument(req, id, b.reason);
  res.json(await detail(req, id));
});

/** Anything else that would change a document's signatures is refused outright. */
for (const path of ["/hr-documents/:id/signatures", "/hr-documents/:id/signatures/:n"]) {
  docsRouter.all(path, requireCap("team"), () => {
    throw new HttpError(405, "Signatures are set by the chosen signatories when a document is finalised and can't be changed or removed afterwards. Use Revise to make a new version.");
  });
}
docsRouter.delete("/hr-documents/:id", requireCap("team"), () => {
  throw new HttpError(405, "HR documents are never deleted. Void the document (with a reason) instead.");
});

docsRouter.get("/hr-documents/:id/file/:format", requireCap("team"), async (req, res) => {
  const format = String(req.params.format);
  if (format !== "pdf" && format !== "docx") throw new HttpError(404, "Not found");
  const f = await documentFile(req, idParam(req), format, { sign: req.query.sign === "1" });
  await audit(req, "hr_document.downloaded", "hr_document", idParam(req), { format });
  sendFile(res, f, req.query.inline === "1" && format === "pdf");
});

// ---------------------------------------------------------------- previews of unsaved forms

type Preview = { userId: number; buffer: Buffer; title: string; expires: number };
const previews = new Map<string, Preview>();
const PREVIEW_TTL = 10 * 60_000;
const previewRate = rateLimiter(60, 60_000);

docsRouter.post("/preview", requireCap("team"), async (req, res) => {
  if (!previewRate(String(req.user!.id))) throw new HttpError(429, "Too many previews. Wait a minute.");
  const b = parse(z.object({ kind: z.string().max(60), employeeId: z.number().int().positive().nullable().optional(), data: z.unknown() }), req.body);
  const p = await previewPdf(req, b);
  const now = Date.now();
  for (const [k, v] of previews) if (v.expires < now || v.userId === req.user!.id) previews.delete(k);
  if (previews.size > 200) previews.delete(previews.keys().next().value!);
  const token = crypto.randomBytes(18).toString("base64url");
  previews.set(token, { userId: req.user!.id, buffer: p.buffer, title: p.title, expires: now + PREVIEW_TTL });
  res.json({ url: `/api/docs/preview/${token}`, title: p.title });
});

docsRouter.get("/preview/:token", requireUser, (req, res) => {
  const p = previews.get(String(req.params.token));
  if (!p || p.expires < Date.now() || p.userId !== req.user!.id) throw new HttpError(404, "This preview has expired. Choose Preview again.");
  sendFile(res, { buffer: p.buffer, mime: "application/pdf", filename: `${p.title} (preview).pdf` }, req.query.download !== "1");
});

// ---------------------------------------------------------------- form drafts (per person)

docsRouter.get("/drafts", requireUser, async (req, res) => {
  res.json({ drafts: await listDrafts(req.user!.id) });
});

docsRouter.get("/drafts/:kind/:key", requireUser, async (req, res) => {
  res.json({ draft: await getDraft(req.user!.id, String(req.params.kind), String(req.params.key)) });
});

docsRouter.put("/drafts/:kind/:key", requireUser, async (req, res) => {
  const b = parse(
    z.object({ data: z.unknown(), title: z.string().max(200).nullable().optional(), baseRevision: z.number().int().min(0).nullable().optional(), force: z.boolean().optional() }),
    req.body,
  );
  const r = await putDraft(req.user!.id, String(req.params.kind), String(req.params.key), b);
  if (r.conflict) {
    res.status(409).json({ error: "This draft was saved from another window or device since you opened it.", revision: r.revision });
    return;
  }
  res.json(r);
});

docsRouter.delete("/drafts/:kind/:key", requireUser, async (req, res) => {
  res.json({ deleted: await deleteDraft(req.user!.id, String(req.params.kind), String(req.params.key)) });
});
