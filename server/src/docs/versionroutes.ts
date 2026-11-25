// /api: before & after (compare), Word templates in versions (/doc-templates), the HR forms' wording in versions
// (/form-wording), and PDFs to look at in the app before opening or downloading (/letters/:id/pdf).
import { Router, type Response } from "express";
import { z } from "zod";
import { hrForm } from "../../../shared/hrforms.js";
import { one } from "../db.js";
import { decryptBuffer } from "../crypto.js";
import { HttpError, idParam, parse, queryId, rateLimiter } from "../http.js";
import { can, protectedRefusal, requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { upload } from "../documents.js";
import { capsOf, allowedValues, candidateSource, employeeContractValues, hasSensitiveValues, loadCandidateOffer, loadCompany, DOCX_MIME } from "../team/letters.js";
import { letterValues } from "../../../shared/team.js";
import { compare, COMPARE_TYPES } from "./compare.js";
import { discardDraft, editDraft, finaliseDraft, listTemplates, loadTemplateVersionData, startDraft, templateDetail, uploadDraft, versionPdf, type DraftEdit } from "./templates.js";
import { changedLabels, discardWordingDraft, draftWording, finaliseWording, listWording, saveWordingDraft, startWordingDraft, wordingDetail } from "./wording.js";
import { previewPdf } from "./hrdocs.js";
import { wordToPdf } from "./wordpdf.js";
import { PDF_MIME } from "./pdf.js";

export const versionsRouter = Router();

/** A PDF to show in the app (it may be framed by the app itself) or to download. */
export function sendPdf(res: Response, buffer: Buffer, filename: string, download = false) {
  res.setHeader("Content-Type", PDF_MIME);
  res.setHeader("Content-Length", String(buffer.length));
  const ascii = filename.replace(/[^\w.\- ()]/g, "_");
  res.setHeader("Content-Disposition", `${download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.end(buffer);
}

const pdfRate = rateLimiter(120, 60_000);
const pdfAllowed = (userId: number) => {
  if (!pdfRate(String(userId))) throw new HttpError(429, "Too many previews. Wait a minute.");
};

// ---------------------------------------------------------------- before & after

versionsRouter.get("/compare/:type/:id", requireCap("team"), async (req, res) => {
  const type = String(req.params.type);
  if (!COMPARE_TYPES.includes(type)) throw new HttpError(404, "Not found");
  const id = String(req.params.id);
  if (!/^[a-z0-9_-]{1,80}$/i.test(id)) throw new HttpError(404, "Not found");
  const pick = { before: typeof req.query.before === "string" ? req.query.before : undefined, after: typeof req.query.after === "string" ? req.query.after : undefined };
  res.json(await compare(req, type, id, pick));
});

// ---------------------------------------------------------------- Word templates

const which = (v: string) => (v === "draft" || v === "final" ? v : /^\d{1,5}$/.test(v) ? Number(v) : null);
const keyParam = (k: unknown) => {
  const key = String(k ?? "");
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(key)) throw new HttpError(404, "Template not found");
  return key;
};

versionsRouter.get("/doc-templates", requireCap("team"), async (req, res) => {
  res.json({ templates: await listTemplates(), forms: await listWording(), canEdit: can(req.user, "settings") });
});

versionsRouter.get("/doc-templates/:key", requireCap("team"), async (req, res) => {
  const v = typeof req.query.version === "string" ? Number(req.query.version) || null : null;
  res.json({ ...(await templateDetail(keyParam(req.params.key), v)), canEdit: can(req.user, "settings") });
});

versionsRouter.post("/doc-templates/:key/draft", requireCap("settings"), async (req, res) => {
  res.json(await startDraft(req, keyParam(req.params.key)));
});

const editSchema = z.object({
  base: z.string().max(60).nullable().optional(),
  edit: z.discriminatedUnion("op", [
    z.object({ op: z.literal("set"), index: z.number().int().min(0).max(5000), text: z.string().max(20000) }),
    z.object({ op: z.literal("insert"), index: z.number().int().min(0).max(5000), text: z.string().max(20000) }),
    z.object({ op: z.literal("remove"), index: z.number().int().min(0).max(5000) }),
    z.object({ op: z.literal("details"), title: z.string().trim().min(2).max(120).optional(), description: z.string().max(300).optional(), note: z.string().max(300).optional() }),
  ]),
});

versionsRouter.patch("/doc-templates/:key/draft", requireCap("settings"), async (req, res) => {
  const b = parse(editSchema, req.body);
  res.json(await editDraft(req, keyParam(req.params.key), b.edit as DraftEdit, b.base));
});

/** A new Word file for the draft (or a new template), from the editor. */
versionsRouter.post("/doc-templates/:key/draft/file", requireCap("settings"), upload.single("file"), async (req, res) => {
  if (!req.file || !/\.docx$/i.test(req.file.originalname)) throw new HttpError(400, "Upload a Word (.docx) file.");
  const key = keyParam(req.params.key);
  const cur = await templateDetail(key).catch(() => null);
  const title = String(req.body?.title ?? "").trim() || cur?.shown.title || key;
  res.json(await uploadDraft(req, { key, title, file: req.file.buffer }));
});

versionsRouter.post("/doc-templates/:key/draft/finalise", requireCap("settings"), async (req, res) => {
  const b = parse(z.object({ note: z.string().trim().max(300).optional() }), req.body ?? {});
  res.json(await finaliseDraft(req, keyParam(req.params.key), b.note));
});

versionsRouter.delete("/doc-templates/:key/draft", requireCap("settings"), async (req, res) => {
  await discardDraft(req, keyParam(req.params.key));
  res.json({ ok: true });
});

versionsRouter.get("/doc-templates/:key/versions/:v/file", requireCap("team"), async (req, res) => {
  const key = keyParam(req.params.key);
  const w = which(String(req.params.v));
  if (w === null) throw new HttpError(404, "Not found");
  const data = await loadTemplateVersionData(key, w);
  res.setHeader("Content-Type", DOCX_MIME);
  res.setHeader("Content-Disposition", `attachment; filename="${key} v${String(req.params.v)}.docx"`);
  res.setHeader("Cache-Control", "no-store");
  res.end(data);
});

/** A version as a PDF: as written, or filled in with an employee's or candidate's details (?employee= / ?candidate=). */
versionsRouter.get("/doc-templates/:key/versions/:v/pdf", requireCap("team"), async (req, res) => {
  pdfAllowed(req.user!.id);
  const key = keyParam(req.params.key);
  const w = which(String(req.params.v));
  if (w === null) throw new HttpError(404, "Not found");
  const caps = capsOf(req);
  const employee = queryId(req, "employee");
  const candidate = queryId(req, "candidate");
  let values: Record<string, string> | null = null;
  if (employee) {
    const r = await employeeContractValues(employee, caps);
    if (!r) throw new HttpError(404, "Employee not found");
    values = r.values;
  } else if (candidate) {
    if (!can(req.user, "recruit")) throw new HttpError(403, "You don't have access to candidates");
    const c = await loadCandidateOffer(candidate);
    if (!c) throw new HttpError(404, "Candidate not found");
    values = letterValues(candidateSource(c, caps), await loadCompany());
  }
  if (values) {
    values = allowedValues(values, caps);
    if (caps.sensitive && hasSensitiveValues(values)) await audit(req, "template.previewed_sensitive", employee ? "employee" : "candidate", employee || candidate, { template: key });
  }
  const pdf = await versionPdf(key, w, values);
  sendPdf(res, pdf.buffer, pdf.filename, req.query.download === "1");
});

// ---------------------------------------------------------------- the HR forms' wording

const kindParam = (k: unknown) => {
  const kind = String(k ?? "");
  if (!hrForm(kind)) throw new HttpError(404, "That form isn't there.");
  return kind;
};

versionsRouter.get("/form-wording/:kind", requireCap("team"), async (req, res) => {
  const v = typeof req.query.version === "string" ? Number(req.query.version) || null : null;
  res.json({ ...(await wordingDetail(kindParam(req.params.kind), v)), canEdit: can(req.user, "settings") });
});

/** The labels the form editor shows, where they were reworded. */
versionsRouter.get("/form-wording/:kind/labels", requireCap("team"), async (req, res) => {
  res.json({ labels: await changedLabels(kindParam(req.params.kind)) });
});

versionsRouter.post("/form-wording/:kind/draft", requireCap("settings"), async (req, res) => {
  res.json(await startWordingDraft(req, kindParam(req.params.kind)));
});

versionsRouter.put("/form-wording/:kind/draft", requireCap("settings"), async (req, res) => {
  const b = parse(z.object({ items: z.record(z.string().max(80), z.string().max(4000)), base: z.string().max(60).nullable().optional() }), req.body);
  res.json(await saveWordingDraft(req, kindParam(req.params.kind), b.items, b.base));
});

versionsRouter.post("/form-wording/:kind/draft/finalise", requireCap("settings"), async (req, res) => {
  const b = parse(z.object({ note: z.string().trim().max(300).optional() }), req.body ?? {});
  res.json(await finaliseWording(req, kindParam(req.params.kind), b.note));
});

versionsRouter.delete("/form-wording/:kind/draft", requireCap("settings"), async (req, res) => {
  await discardWordingDraft(req, kindParam(req.params.kind));
  res.json({ ok: true });
});

/** The draft wording on a sample form for an employee (?employee=), with every field filled in so all of it shows. */
versionsRouter.get("/form-wording/:kind/draft/pdf", requireCap("team"), async (req, res) => {
  pdfAllowed(req.user!.id);
  const kind = kindParam(req.params.kind);
  const def = hrForm(kind)!;
  const wording = await draftWording(kind);
  const sample: Record<string, unknown> = {};
  for (const f of def.fields) {
    if (f.type === "text" || f.type === "long") sample[f.key] = `(${f.label})`;
    if (f.type === "date") sample[f.key] = new Date().toISOString().slice(0, 10);
    if (f.type === "select") sample[f.key] = f.options[0];
    if (f.type === "duties") sample[f.key] = [{ title: "(Duty)", items: ["(What it involves)"] }];
    if (f.type === "ratings") sample[f.key] = [{ area: "(Responsibility)", rating: 3, comment: "(Comment)" }];
  }
  if (def.witness) sample.witnessName = "(Witness)";
  if (kind === "disciplinary_outcome") sample.dismissalDate = "";
  const employee = queryId(req, "employee");
  const p = await previewPdf(req, { kind, employeeId: employee || null, data: sample, sample: !employee }, wording);
  sendPdf(res, p.buffer, `${def.label} wording (draft).pdf`);
});

// ---------------------------------------------------------------- letters as PDF (to look at before opening the Word file)

versionsRouter.get("/letters/:id/pdf", requireCap("team"), async (req, res) => {
  pdfAllowed(req.user!.id);
  const g = await one<{ id: number; owner_type: string; owner_id: number; title: string; document_id: number; version: number }>(
    "select id, owner_type, owner_id, title, document_id, version from generated_letters where id = $1",
    [idParam(req)],
  );
  if (!g) throw new HttpError(404, "Letter not found");
  if (g.owner_type === "candidate" && !can(req.user, "recruit")) throw new HttpError(403, "You don't have access to candidates");
  const d = await one<{ data: Buffer; sensitive: boolean; filename: string }>("select data, sensitive, filename from documents where id = $1", [g.document_id]);
  if (!d) throw new HttpError(404, "The Word file of this letter is missing.");
  if (d.sensitive && !can(req.user, "sensitive")) throw protectedRefusal(req.user, "This letter contains ID or bank details.");
  await audit(req, d.sensitive ? "document.viewed_sensitive" : "document.viewed", g.owner_type, g.owner_id, { documentId: g.document_id, asPdf: true });
  // the copy the employee signs online: boxes where they sign, date and give missing details (docs/wordpdf.ts)
  const signFor =
    req.query.sign === "1"
      ? ((await one<{ name: string }>(`select first_name || ' ' || last_name as name from ${g.owner_type === "candidate" ? "candidates" : "employees"} where id = $1`, [g.owner_id]))?.name ?? "")
      : undefined;
  const pdf = await wordToPdf(decryptBuffer(d.data), { title: g.title, subject: g.title, sign: signFor !== undefined ? { name: signFor } : null });
  sendPdf(res, pdf, d.filename.replace(/\.docx$/i, ".pdf"), req.query.download === "1");
});
