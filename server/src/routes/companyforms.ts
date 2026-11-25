// Company forms HR sends employees to fill in (the owner, 11 Nov 2026: the accountants' payroll form, "so they can fill
// it in as well"; asked, they chose to keep it in Settings as a sendable form). A form is a fillable PDF: it's offered
// in every Send for signing (ticked for new employees when `for_new`), filled in on Puriflow Forms, and what comes back
// is filed under its kind (payroll), protected, and read by the AI for HR to add to the file.
import { Router } from "express";
import { z } from "zod";
import { one, q } from "../db.js";
import { decryptBuffer } from "../crypto.js";
import { HttpError, idParam, parse } from "../http.js";
import { requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { CATEGORIES, saveDocument, sniffMime, upload } from "../documents.js";

export const companyFormsRouter = Router();

type FormRow = { id: number; title: string; document_id: number | null; category: string; for_new: boolean; active: boolean; updated_at: string };

/** The forms there are (switched-off ones too, for Settings). */
companyFormsRouter.get("/company-forms", requireCap("team"), async (_req, res) => {
  const { rows } = await q<FormRow & { filename: string | null; size: number | null }>(
    `select f.id, f.title, f.document_id, f.category, f.for_new, f.active, f.updated_at, d.filename, d.size
       from company_forms f left join documents d on d.id = f.document_id order by f.active desc, f.title`,
  );
  res.json({ forms: rows.map((r) => ({ ...r, categoryLabel: CATEGORIES[r.category]?.label ?? r.category })) });
});

const meta = z.object({
  title: z.string().trim().min(2, "Give the form a name").max(120),
  category: z.string().refine((c) => c in CATEGORIES, "Choose what it's filed as").optional(),
  forNew: z.enum(["0", "1"]).optional(),
});

/** A fillable PDF only: what Puriflow Forms opens as questions. */
async function fillablePdf(file: Express.Multer.File | undefined) {
  if (!file) throw new HttpError(400, "Choose the PDF form.");
  if (sniffMime(file.buffer) !== "application/pdf") throw new HttpError(400, "A form to fill in must be a PDF.");
  return file;
}

companyFormsRouter.post("/company-forms", requireCap("team.edit"), upload.single("file"), async (req, res) => {
  const b = parse(meta, req.body);
  const file = await fillablePdf(req.file);
  const r = (await one<{ id: number }>("insert into company_forms (title, category, for_new, created_by) values ($1, $2, $3, $4) returning id", [
    b.title,
    b.category ?? "payroll",
    b.forNew !== "0",
    req.user!.id,
  ]))!;
  const docId = await saveDocument({ ownerType: "template", ownerId: r.id, category: "other", filename: file.originalname, mime: "application/pdf", data: file.buffer, userId: req.user!.id });
  await q("update company_forms set document_id = $2 where id = $1", [r.id, docId]);
  await audit(req, "company_form.added", "company_form", r.id, { title: b.title });
  res.json({ id: r.id });
});

/** Rename it, change what it's filed as, whether it's ticked for new employees, or switch it off (forms are kept). */
companyFormsRouter.put("/company-forms/:id", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const b = parse(
    z.object({
      title: z.string().trim().min(2).max(120).optional(),
      category: z.string().refine((c) => c in CATEGORIES).optional(),
      forNew: z.boolean().optional(),
      active: z.boolean().optional(),
    }),
    req.body,
  );
  const r = await one<{ id: number }>(
    `update company_forms set title = coalesce($2, title), category = coalesce($3, category), for_new = coalesce($4, for_new),
            active = coalesce($5, active), updated_at = now() where id = $1 returning id`,
    [id, b.title ?? null, b.category ?? null, b.forNew ?? null, b.active ?? null],
  );
  if (!r) throw new HttpError(404, "Form not found");
  await audit(req, "company_form.changed", "company_form", id, { fields: Object.keys(b) });
  res.json({ ok: true });
});

/** A new version of the PDF (the accountants changed theirs): the old one goes, the boxes HR placed may need checking. */
companyFormsRouter.post("/company-forms/:id/file", requireCap("team.edit"), upload.single("file"), async (req, res) => {
  const id = idParam(req);
  const f = await one<FormRow>("select * from company_forms where id = $1", [id]);
  if (!f) throw new HttpError(404, "Form not found");
  const file = await fillablePdf(req.file);
  const docId = await saveDocument({ ownerType: "template", ownerId: id, category: "other", filename: file.originalname, mime: "application/pdf", data: file.buffer, userId: req.user!.id });
  await q("update company_forms set document_id = $2, updated_at = now() where id = $1", [id, docId]);
  if (f.document_id) await q("delete from documents where id = $1 and owner_type = 'template'", [f.document_id]);
  await audit(req, "company_form.replaced", "company_form", id, { filename: file.originalname });
  res.json({ ok: true });
});

/** The form's PDF, as it goes out to be filled in. */
companyFormsRouter.get("/company-forms/:id/pdf", requireCap("team"), async (req, res) => {
  const d = await one<{ data: Buffer; filename: string }>(
    "select d.data, d.filename from company_forms f join documents d on d.id = f.document_id where f.id = $1",
    [idParam(req)],
  );
  if (!d) throw new HttpError(404, "This form has no PDF. Upload it in Settings.");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `${req.query.download === "1" ? "attachment" : "inline"}; filename="${d.filename.replace(/[^\w.\- ]/g, "_")}"`);
  res.setHeader("Cache-Control", "no-store");
  res.end(decryptBuffer(d.data));
});
