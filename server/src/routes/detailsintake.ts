// The general details link (the owner, 22 Nov 2026: "a general link like how it works in render where I can send to
// employees that are not on file so they can fill in the details needed"). One link HR shares with anyone (a new one
// stops the old); the same page as an employee's own link: the accountants' Employee Particulars questions, their
// documents and a signature, sent at once. What comes back waits under Employees until HR adds them as a new employee,
// files it on someone already on file (offered when the ID number matches), or deletes it. Kept protected meanwhile,
// and deleted unfiled after 60 days (POPIA: no longer than needed).
import crypto from "node:crypto";
import { fillEmptyFromDetails } from "./team.js";
import { Router } from "express";
import { z } from "zod";
import { one, q, tx } from "../db.js";
import { decryptBuffer, encryptBuffer, seal, unseal } from "../crypto.js";
import { can, requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { HttpError, idParam, parse, rateLimiter } from "../http.js";
import { publicBase } from "../address.js";
import { DETAIL_DOCUMENTS, detailsName, type DetailAnswers } from "../../../shared/employeedetails.js";
import { DETAIL_WANTED, WANTED, detailsFiles, fileDetailsOn, missingDocuments, readDetailsSubmission, type WantedKey } from "./docrequests.js";
import { fillEmployeeParticulars } from "../team/payrollform.js";
import { loadLetterhead } from "../docs/letterhead.js";

const KEEP_DAYS = 60;
const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
type LinkSetting = { hash: string; sealed: string; madeAt: string };

async function linkSetting(): Promise<LinkSetting | null> {
  return (await one<{ value: LinkSetting }>("select value from settings where key = 'details_link'"))?.value ?? null;
}
const linkUrl = (base: string, token: string) => `${base}/careers/details/${token}`;
const baseOf = (req: import("express").Request) => publicBase() || `${req.protocol}://${req.get("host")}`;
const message = (link: string) =>
  `Good day,\n\nPlease fill in your details for Puriflow's payroll and upload your ID, bank confirmation letter, CV and qualifications here:\n${link}\n\nIt takes about 10 minutes.\n\nPuriflow HR`;

/** Unfiled ones older than they need to be kept: gone (with their files). */
const sweep = () => q(`delete from details_intake where filed_at is null and signed_at < now() - interval '${KEEP_DAYS} days'`).catch(() => {});

// ---------------------------------------------------------------- HR

export const detailsIntakeRouter = Router();

detailsIntakeRouter.get("/details-intake/link", requireCap("team.edit"), async (req, res) => {
  const s = await linkSetting();
  const token = s ? unseal<string>(s.sealed) : null;
  const link = token ? linkUrl(baseOf(req), token) : null;
  res.json({ link, madeAt: s?.madeAt ?? null, message: link ? message(link) : null });
});

/** A new general link (the one before stops working). */
detailsIntakeRouter.post("/details-intake/link", requireCap("team.edit"), async (req, res) => {
  const token = crypto.randomBytes(18).toString("base64url");
  const value: LinkSetting = { hash: hash(token), sealed: seal(token)!, madeAt: new Date().toISOString() };
  await q("insert into settings (key, value) values ('details_link', $1) on conflict (key) do update set value = excluded.value, updated_at = now()", [JSON.stringify(value)]);
  await audit(req, "details_link.made", "settings", "details_link");
  const link = linkUrl(baseOf(req), token);
  res.json({ link, madeAt: value.madeAt, message: message(link) });
});

/** The ID number on an employee's file matching the one sent: who it may be. */
async function matchFor(a: DetailAnswers) {
  const id = (a.idNumber || a.passport || "").replace(/\s+/g, "").toUpperCase();
  if (!id) return null;
  const { rows } = await q<{ id: number; first_name: string; last_name: string; id_number_enc: string | null }>("select id, first_name, last_name, id_number_enc from employees where id_number_enc is not null and status <> 'left'");
  const hit = rows.find((e) => (unseal<string>(e.id_number_enc) ?? "").replace(/\s+/g, "").toUpperCase() === id);
  return hit ? { id: hit.id, name: `${hit.first_name} ${hit.last_name}` } : null;
}

detailsIntakeRouter.get("/details-intake", requireCap("team.edit"), async (_req, res) => {
  await sweep();
  const { rows } = await q<{ id: number; name: string; cell: string | null; signed_at: Date; answers_enc: string; files: number }>(
    `select i.id, i.name, i.cell, i.signed_at, i.answers_enc, (select count(*)::int from details_intake_files f where f.intake_id = i.id) as files
       from details_intake i where i.filed_at is null order by i.signed_at desc`,
  );
  const out = [];
  for (const r of rows) out.push({ id: r.id, name: r.name, cell: r.cell, signedAt: r.signed_at, files: r.files, match: await matchFor(unseal<DetailAnswers>(r.answers_enc) ?? {}) });
  res.json({ waiting: out });
});

/** One sent in: what they answered (protected details only for those who may see them) and their files. */
detailsIntakeRouter.get("/details-intake/:id", requireCap("team.edit"), async (req, res) => {
  const r = await one<{ id: number; name: string; answers_enc: string; signed_at: Date }>("select id, name, answers_enc, signed_at from details_intake where id = $1 and filed_at is null", [idParam(req)]);
  if (!r) throw new HttpError(404, "Already filed or deleted");
  const a = unseal<DetailAnswers>(r.answers_enc) ?? {};
  const SENSITIVE = ["idNumber", "passport", "workPermit", "taxNumber", "physical", "postal", "bankName", "accountType", "branchCode", "accountNumber", "dateOfBirth"];
  const shown = can(req.user, "sensitive") ? a : Object.fromEntries(Object.entries(a).map(([k, v]) => [k, SENSITIVE.includes(k) ? "••••" : v]));
  const files = (await q<{ id: number; kind: string; filename: string; size: number }>("select id, kind, filename, size from details_intake_files where intake_id = $1 order by id", [r.id])).rows;
  res.json({ id: r.id, name: r.name, signedAt: r.signed_at, answers: shown, locked: !can(req.user, "sensitive"), files: files.map((f) => ({ ...f, label: WANTED[f.kind as WantedKey]?.label ?? f.kind })), match: await matchFor(a) });
});

/** A file they sent (protected: the same as any ID or bank letter on file). */
detailsIntakeRouter.get("/details-intake/:id/files/:fileId", requireCap("team.edit"), async (req, res) => {
  if (!can(req.user, "sensitive")) throw new HttpError(403, "Protected details are locked. Enter your password to unlock them.", { locked: true });
  const f = await one<{ filename: string; mime: string; data: Buffer }>("select filename, mime, data from details_intake_files where id = $1 and intake_id = $2", [idParam(req, "fileId"), idParam(req)]);
  if (!f) throw new HttpError(404, "File not found");
  res.setHeader("Content-Type", f.mime);
  res.setHeader("Content-Disposition", `inline; filename="${f.filename.replace(/[^\w.\- ]/g, "")}"`);
  res.end(decryptBuffer(f.data));
});

/** Put it on an employee's file (a new one HR has just added, or someone already on file). */
detailsIntakeRouter.post("/details-intake/:id/file", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const { employeeId } = parse(z.object({ employeeId: z.number().int().positive() }), req.body);
  const e = await one<{ status: string }>("select status from employees where id = $1", [employeeId]);
  if (!e || e.status === "left") throw new HttpError(404, "Employee not found");
  // claimed first, so two people can't file it twice
  const claim = await one<{ answers_enc: string; signature_enc: string | null; signed_at: Date }>(
    "update details_intake set filed_at = now(), filed_by = $2, filed_employee_id = $3 where id = $1 and filed_at is null returning answers_enc, signature_enc, signed_at",
    [id, req.user!.id, employeeId],
  );
  if (!claim) throw new HttpError(409, "Already filed or deleted.");
  try {
    const files = (await q<{ kind: WantedKey; filename: string; mime: string; data: Buffer }>("select kind, filename, mime, data from details_intake_files where intake_id = $1 order by id", [id])).rows;
    const sig = unseal<string>(claim.signature_enc);
    const formId = await fileDetailsOn(
      employeeId,
      {
        answers: unseal<DetailAnswers>(claim.answers_enc) ?? {},
        sigPng: sig ? Buffer.from(sig, "base64") : null,
        signedAt: claim.signed_at,
        sent: files.map((f) => ({ k: f.kind, filename: f.filename, mime: f.mime, data: decryptBuffer(f.data) })),
      },
      req.user!.id,
    );
    // on the file now: the copies kept here go
    await tx(async (cl) => {
      await cl.query("delete from details_intake_files where intake_id = $1", [id]);
      await cl.query("update details_intake set payroll_document_id = $2, answers_enc = $3, signature_enc = null where id = $1", [id, formId, seal({})]);
    });
    await audit(req, "details_intake.filed", "employee", employeeId, { intake: id, files: files.length });
    // what they sent fills the file's empty details by itself
    await fillEmptyFromDetails(employeeId, req).catch((err) => console.warn("Details not added to the file", (err as Error).message));
    res.json({ ok: true, payrollDocumentId: formId });
  } catch (err) {
    await q("update details_intake set filed_at = null, filed_by = null, filed_employee_id = null where id = $1", [id]).catch(() => {});
    throw err;
  }
});

detailsIntakeRouter.delete("/details-intake/:id", requireCap("team.edit"), async (req, res) => {
  const r = await q("delete from details_intake where id = $1 and filed_at is null", [idParam(req)]);
  if (!r.rowCount) throw new HttpError(404, "Already filed or deleted");
  await audit(req, "details_intake.deleted", "details_intake", idParam(req));
  res.json({ ok: true });
});

// ---------------------------------------------------------------- the person (public, under /api/careers/details)

export const detailsPublicRouter = Router();

// a whole store on one Wi-Fi may send through it in an hour: higher than a personal link's limit, still a limit
const sendLimiter = rateLimiter(40, 60 * 60 * 1000);
function sendLimit(req: import("express").Request, _res: import("express").Response, next: import("express").NextFunction) {
  if (!sendLimiter(req.ip ?? "?")) return next(new HttpError(429, "Too many sent from this connection. Please try again later."));
  next();
}

async function liveLink(token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw new HttpError(404, "This link doesn't work. Please ask Puriflow for the latest one.");
  const s = await linkSetting();
  if (!s || s.hash !== hash(token)) throw new HttpError(404, "This link doesn't work. Please ask Puriflow for the latest one.");
}

detailsPublicRouter.get("/:token", async (req, res) => {
  await liveLink(String(req.params.token));
  res.json({
    general: true,
    wanted: DETAIL_WANTED.map((k) => ({ key: k, label: WANTED[k].label, max: WANTED[k].max, received: 0, required: DETAIL_DOCUMENTS.some((d) => d.key === k && d.required) })),
  });
});

detailsPublicRouter.post("/:token", sendLimit, detailsFiles, async (req, res) => {
  await liveLink(String(req.params.token));
  const sub = readDetailsSubmission(req, DETAIL_WANTED);
  const missing = missingDocuments(sub.sent);
  if (missing.length) throw new HttpError(400, `Add ${missing.map((d) => WANTED[d.key].ask).join(" and ")}.`);
  // the form is filled now too, so a wrong answer shows here, not when HR files it
  await fillEmployeeParticulars(sub.answers, { employer: (await loadLetterhead()).legalName, startDate: null, occupation: null, jobDescription: null }, { signature: sub.sigPng, signedAt: new Date(), consent: true });
  const id = await tx(async (cl) => {
    const r = await cl.query<{ id: number }>("insert into details_intake (name, cell, answers_enc, signature_enc) values ($1, $2, $3, $4) returning id", [
      detailsName(sub.answers).slice(0, 160) || "Someone",
      (sub.answers.cell ?? "").slice(0, 40) || null,
      seal(sub.answers),
      seal(sub.sigPng.toString("base64")),
    ]);
    const intake = r.rows[0]!.id;
    for (const f of sub.sent)
      await cl.query("insert into details_intake_files (intake_id, kind, filename, mime, size, data) values ($1, $2, $3, $4, $5, $6)", [intake, f.k, f.filename.slice(0, 200), f.mime, f.data.length, encryptBuffer(f.data)]);
    return intake;
  });
  await audit(req, "details_intake.sent", "details_intake", id, { files: sub.sent.length }, "details-link");
  void sweep();
  res.json({ ok: true });
});
