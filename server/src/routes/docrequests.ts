// Asking a candidate for the documents missing from their application (the owner, 5 Nov 2026). From the candidate's
// documents checklist HR makes a link (it works for 7 days; making a new one stops the old one); the candidate opens
// it on the careers site, without signing in, and uploads what was asked for. Only the link's hash is kept. The files
// land on the candidate like any other upload: the ID and qualifications are protected, the CV is read by the AI.
import crypto from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import { db, one, q, tx } from "../db.js";
import type { Runner } from "../team/letters.js";
import { HttpError, idParam, parse, rateLimiter } from "../http.js";
import { requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { publicBase } from "../address.js";
import { ALLOWED_MIME, saveDocument, sniffMime } from "../documents.js";
import { queueOnUpload } from "../ai/cvqueue.js";
import { fmtLongDate } from "../../../shared/team.js";
import { DETAIL_DOCUMENTS, cleanAnswers, detailsName, detailsProblems, type DetailAnswers } from "../../../shared/employeedetails.js";
import { sealedReading } from "../documents.js";
import { unseal } from "../crypto.js";
import { loadLetterhead } from "../docs/letterhead.js";
import { renderPdf } from "../docs/pdf.js";
import { longDate } from "../../../shared/docmodel.js";
import { fillEmployeeParticulars } from "../team/payrollform.js";

/**
 * What can be asked for: the field the upload page sends, the document category it is filed as, its wording, and who
 * it is asked of (an employee too since 11 Nov 2026: "an option for them to attach any other documents I may request").
 */
export const WANTED = {
  cv: { category: "cv", max: 1, ask: "your CV", label: "CV", of: ["candidate", "employee"] },
  id: { category: "id", max: 1, ask: "a copy of your ID or passport", label: "ID or passport", of: ["candidate", "employee"] },
  qualifications: { category: "qualification", max: 5, ask: "your degrees or certificates", label: "Degrees or certificates", of: ["candidate", "employee"] },
  bank: { category: "bank", max: 1, ask: "a bank confirmation letter", label: "Bank confirmation letter", of: ["employee"] },
  address: { category: "address", max: 1, ask: "a proof of address (not older than 3 months)", label: "Proof of address", of: ["employee"] },
  tax: { category: "tax", max: 1, ask: "your SARS tax number (a letter from SARS or an IRP5)", label: "SARS tax number (letter or IRP5)", of: ["employee"] },
  licence: { category: "licence", max: 1, ask: "a copy of your driver's licence", label: "Driver's licence", of: ["employee"] },
  work_permit: { category: "work_permit", max: 1, ask: "your work permit", label: "Work permit", of: ["employee"] },
} as const;
export type WantedKey = keyof typeof WANTED;
export const WANTED_KEYS = Object.keys(WANTED) as [WantedKey, ...WantedKey[]];
/** What an employee can be asked for (the kinds a personnel file keeps). */
export const EMPLOYEE_WANTED = WANTED_KEYS.filter((k) => (WANTED[k].of as readonly string[]).includes("employee"));
const LINK_DAYS = 7;
/** Files one link takes in all, so a leaked link can't be used to fill the file. */
export const LINK_FILES = 12;

const hash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
/** The "- …" lines for the message. */
export const missingLines = (wanted: WantedKey[]) => wanted.map((k) => `- ${WANTED[k].ask}`).join("\n");

// ---------------------------------------------------------------- HR

export const docRequestsRouter = Router();

/** The link that is live for a candidate, if any (never the link itself: only its hash is kept). */
docRequestsRouter.get("/candidates/:id/document-request", requireCap("recruit"), async (req, res) => {
  const id = idParam(req);
  const r = await one<{ wanted: WantedKey[]; made_at: string; expires_at: string; files: number; last_upload_at: string | null; by_name: string | null }>(
    `select d.wanted, d.made_at, d.expires_at, d.files, d.last_upload_at, u.name as by_name
       from document_requests d left join users u on u.id = d.made_by
      where d.candidate_id = $1 and d.revoked_at is null and d.expires_at > now() order by d.made_at desc limit 1`,
    [id],
  );
  res.json({ request: r ?? null });
});

docRequestsRouter.post("/candidates/:id/document-request", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const b = parse(z.object({ wanted: z.array(z.enum(["cv", "id", "qualifications"])).min(1, "Choose what to ask for").max(3) }), req.body);
  const wanted = WANTED_KEYS.filter((k) => (b.wanted as string[]).includes(k));
  const c = await one<{ anonymised_at: string | null }>("select anonymised_at from candidates where id = $1", [id]);
  if (!c || c.anonymised_at) throw new HttpError(404, "Candidate not found");
  const token = crypto.randomBytes(24).toString("base64url");
  // one live link per candidate: a new one stops the one sent before
  await q("update document_requests set revoked_at = now() where candidate_id = $1 and revoked_at is null", [id]);
  const r = await one<{ expires_at: Date }>(
    `insert into document_requests (candidate_id, token_hash, wanted, made_by, expires_at)
     values ($1, $2, $3, $4, now() + make_interval(days => ${LINK_DAYS})) returning expires_at`,
    [id, hash(token), wanted, req.user!.id],
  );
  await audit(req, "candidate.documents_requested", "candidate", id, { wanted });
  res.json({
    // the public address, or (when none is set) the one this request came in on: never a bare path
    link: `${publicBase() || `${req.protocol}://${req.get("host")}`}/careers/upload/${token}`,
    expiresAt: r!.expires_at,
    expires: fmtLongDate(r!.expires_at),
    missing: missingLines(wanted),
    wanted,
  });
});

/** An employee's live link, if any. */
docRequestsRouter.get("/employees/:id/document-request", requireCap("team"), async (req, res) => {
  const r = await one<{ wanted: WantedKey[]; made_at: string; expires_at: string; files: number; last_upload_at: string | null }>(
    "select wanted, made_at, expires_at, files, last_upload_at from document_requests where employee_id = $1 and revoked_at is null and expires_at > now() order by made_at desc limit 1",
    [idParam(req)],
  );
  // what's already in the personnel file is offered unticked
  const have = await received("employee", idParam(req));
  res.json({ request: r ?? null, offered: EMPLOYEE_WANTED.map((k) => ({ key: k, label: WANTED[k].label, onFile: (have[WANTED[k].category] ?? 0) > 0 })) });
});

/**
 * A link for an employee to send the documents HR asks for, replacing any live one. Made inside the caller's
 * transaction when it goes with documents to sign (routes/signing.ts), so the employee's earlier link is only replaced
 * when the new one is really sent.
 */
export async function employeeUploadRequest(runner: Runner, req: Request, id: number, asked: string[]) {
  const wanted = EMPLOYEE_WANTED.filter((k) => asked.includes(k));
  if (!wanted.length) throw new HttpError(400, "Choose what to ask for");
  const e = (await runner.query<{ status: string }>("select status from employees where id = $1", [id])).rows[0];
  if (!e || e.status === "left") throw new HttpError(404, "Employee not found");
  const token = crypto.randomBytes(24).toString("base64url");
  await runner.query("update document_requests set revoked_at = now() where employee_id = $1 and revoked_at is null", [id]);
  const r = (
    await runner.query<{ expires_at: Date }>(
      `insert into document_requests (employee_id, token_hash, wanted, made_by, expires_at)
       values ($1, $2, $3, $4, now() + make_interval(days => ${LINK_DAYS})) returning expires_at`,
      [id, hash(token), wanted, req.user!.id],
    )
  ).rows[0]!;
  return {
    link: `${publicBase() || `${req.protocol}://${req.get("host")}`}/careers/upload/${token}`,
    expiresAt: r.expires_at,
    expires: fmtLongDate(r.expires_at),
    missing: missingLines(wanted),
    wanted,
  };
}

/** A link for an employee to send the documents HR asks for, on its own. */
docRequestsRouter.post("/employees/:id/document-request", requireCap("team.edit"), async (req, res) => {
  const id = idParam(req);
  const b = parse(z.object({ wanted: z.array(z.enum(EMPLOYEE_WANTED as [WantedKey, ...WantedKey[]])).min(1, "Choose what to ask for").max(EMPLOYEE_WANTED.length) }), req.body);
  const out = await employeeUploadRequest(db(), req, id, b.wanted);
  await audit(req, "employee.documents_requested", "employee", id, { wanted: out.wanted });
  res.json(out);
});

// ---------------------------------------------------------------- the details link (22 Nov 2026)

/** The documents the details link asks for. */
export const DETAIL_WANTED = DETAIL_DOCUMENTS.map((d) => d.key) as WantedKey[];

/** What HR sends with the link (WhatsApp, email or a copy). */
const detailsMessage = (firstName: string, link: string, expires: string) =>
  `Good day ${firstName},\n\nPlease fill in your details for Puriflow's payroll and upload your ID, bank confirmation letter, CV and qualifications here:\n${link}\n\nIt takes about 10 minutes and works until ${expires}.\n\nPuriflow HR`;

/**
 * The details link made with a send for signing (the owner, 24 Nov 2026: the payroll form went out as a PDF and came
 * back without the date of birth, ID and tax numbers): their details, which fill the accountants' form box by box, and
 * the documents asked for, in one link. Replaces any live link of theirs, in the send's transaction.
 */
export async function employeeDetailsRequest(runner: Runner, req: Request, id: number, asked: string[]) {
  const e = (await runner.query<{ status: string }>("select status from employees where id = $1", [id])).rows[0];
  if (!e || e.status === "left") throw new HttpError(404, "Employee not found");
  const wanted = [...new Set([...DETAIL_WANTED, ...EMPLOYEE_WANTED.filter((k) => asked.includes(k))])];
  const token = crypto.randomBytes(24).toString("base64url");
  await runner.query("update document_requests set revoked_at = now() where employee_id = $1 and revoked_at is null", [id]);
  const r = (
    await runner.query<{ expires_at: Date }>(
      `insert into document_requests (employee_id, token_hash, wanted, made_by, expires_at, details)
       values ($1, $2, $3, $4, now() + make_interval(days => ${LINK_DAYS}), true) returning expires_at`,
      [id, hash(token), wanted, req.user!.id],
    )
  ).rows[0]!;
  return {
    link: `${publicBase() || `${req.protocol}://${req.get("host")}`}/careers/upload/${token}`,
    expiresAt: r.expires_at,
    expires: fmtLongDate(r.expires_at),
    missing: missingLines(wanted),
    wanted,
    details: true as const,
  };
}

/** A details link for an employee, replacing any live link of theirs. */
async function makeDetailsLink(req: Request, id: number) {
  const e = await one<{ first_name: string; status: string; phone: string | null; email: string | null }>("select first_name, status, phone, email from employees where id = $1", [id]);
  if (!e || e.status === "left") throw new HttpError(404, "Employee not found");
  const token = crypto.randomBytes(24).toString("base64url");
  const r = await tx(async (cl) => {
    await cl.query("update document_requests set revoked_at = now() where employee_id = $1 and revoked_at is null", [id]);
    return (
      await cl.query<{ expires_at: Date }>(
        `insert into document_requests (employee_id, token_hash, wanted, made_by, expires_at, details)
         values ($1, $2, $3, $4, now() + make_interval(days => ${LINK_DAYS}), true) returning expires_at`,
        [id, hash(token), DETAIL_WANTED, req.user!.id],
      )
    ).rows[0]!;
  });
  const link = `${publicBase() || `${req.protocol}://${req.get("host")}`}/careers/upload/${token}`;
  const expires = fmtLongDate(r.expires_at);
  await audit(req, "employee.details_link", "employee", id);
  return { employeeId: id, firstName: e.first_name, phone: e.phone, email: e.email, link, expiresAt: r.expires_at, expires, message: detailsMessage(e.first_name, link, expires) };
}

/** The details link live for an employee (never the link itself: only its hash is kept), and the last one sent back. */
docRequestsRouter.get("/employees/:id/details-link", requireCap("team"), async (req, res) => {
  const id = idParam(req);
  const live = await one<{ made_at: string; expires_at: string; details_at: string | null }>(
    "select made_at, expires_at, details_at from document_requests where employee_id = $1 and details and details_at is null and revoked_at is null and expires_at > now() order by made_at desc limit 1",
    [id],
  );
  const sent = await one<{ details_at: string; details_document_id: number | null }>(
    "select details_at, details_document_id from document_requests where employee_id = $1 and details_at is not null order by details_at desc limit 1",
    [id],
  );
  res.json({ live: live ?? null, sent: sent ?? null });
});

docRequestsRouter.post("/employees/:id/details-link", requireCap("team.edit"), async (req, res) => {
  res.json(await makeDetailsLink(req, idParam(req)));
});

/** Links for several employees at once (the Employees page). */
docRequestsRouter.post("/employees/details-links", requireCap("team.edit"), async (req, res) => {
  const { ids } = parse(z.object({ ids: z.array(z.number().int().positive()).min(1, "Choose who to send it to").max(100) }), req.body);
  const links = [];
  for (const id of [...new Set(ids)]) links.push(await makeDetailsLink(req, id));
  res.json({ links });
});

// ---------------------------------------------------------------- the candidate (public, under /api/careers/upload)

export const uploadLinkRouter = Router();

/** A live link, for a candidate or (since 11 Nov 2026) an employee: whose files it adds to. */
type Live = { id: number; owner_type: "candidate" | "employee"; owner_id: number; wanted: WantedKey[]; files: number; expires_at: string; first_name: string; position: string | null; details: boolean; details_at: string | null };

async function liveRequest(token: string): Promise<Live> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new HttpError(404, "This link doesn't work. Please ask Puriflow for a new one.");
  const r = await one<Live & { revoked_at: string | null; expired: boolean; gone: boolean }>(
    `select d.id, case when d.employee_id is not null then 'employee' else 'candidate' end as owner_type, coalesce(d.employee_id, d.candidate_id) as owner_id,
            d.wanted, d.files, d.expires_at, d.revoked_at, d.expires_at <= now() as expired, d.details, d.details_at,
            coalesce(e.first_name, c.first_name) as first_name, coalesce(e.job_title, v.title, r.title) as position,
            (c.id is not null and c.anonymised_at is not null) or (e.id is not null and e.status = 'left') as gone
       from document_requests d
       left join candidates c on c.id = d.candidate_id left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = c.role_id
       left join employees e on e.id = d.employee_id
      where d.token_hash = $1`,
    [hash(token)],
  );
  if (!r || r.gone) throw new HttpError(404, "This link doesn't work. Please ask Puriflow for a new one.");
  if (r.revoked_at) throw new HttpError(410, "This link has been replaced by a newer one. Please use the latest link Puriflow sent you.");
  if (r.expired) throw new HttpError(410, "This link has expired. Please ask Puriflow for a new one.");
  return r;
}

async function received(ownerType: "candidate" | "employee", ownerId: number) {
  const { rows } = await q<{ category: string; n: number }>(
    "select category, count(*)::int as n from documents where owner_type = $1 and owner_id = $2 group by category",
    [ownerType, ownerId],
  );
  return Object.fromEntries(rows.map((r) => [r.category, r.n])) as Record<string, number>;
}

uploadLinkRouter.get("/:token", async (req, res) => {
  const r = await liveRequest(String(req.params.token));
  const have = await received(r.owner_type, r.owner_id);
  res.json({
    firstName: r.first_name,
    // "for the … position" is for an applicant; an employee already has the job
    position: r.owner_type === "candidate" ? r.position : null,
    expiresAt: r.expires_at,
    filesLeft: Math.max(0, LINK_FILES - r.files),
    wanted: r.wanted.map((k) => ({ key: k, label: WANTED[k].label, max: WANTED[k].max, received: have[WANTED[k].category] ?? 0, required: r.details && DETAIL_DOCUMENTS.some((d) => d.key === k && d.required) })),
    // the details link: their details, the documents and a signature, sent once; their name and contact from the file to start with
    ...(r.details ? { details: true, detailsDone: !!r.details_at, prefill: await prefillFor(r.owner_id) } : {}),
  });
});

/** What the file already says about them that isn't protected: their names and how to reach them. */
async function prefillFor(employeeId: number): Promise<DetailAnswers> {
  const e = await one<{ first_name: string; last_name: string; phone: string | null; email: string | null }>("select first_name, last_name, phone, email from employees where id = $1", [employeeId]);
  return e ? cleanAnswers({ surname: e.last_name, fullNames: e.first_name, cell: e.phone ?? "", email: e.email ?? "" }) : {};
}

const uploadLimiter = rateLimiter(10, 60 * 60 * 1000);
export function uploadLimit(req: Request, _res: Response, next: NextFunction) {
  if (!uploadLimiter(req.ip ?? "?")) return next(new HttpError(429, "Too many uploads from this connection. Please try again later."));
  next();
}
const linkUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: LINK_FILES } }).fields(
  WANTED_KEYS.map((k) => ({ name: k, maxCount: WANTED[k].max })),
);
function linkFiles(req: Request, res: Response, next: NextFunction) {
  linkUpload(req, res, (err: unknown) => {
    if (!err) return next();
    const code = (err as { code?: string }).code;
    if (code === "LIMIT_FILE_SIZE") return next(new HttpError(400, "Each file must be 10 MB or smaller. Please choose a smaller file."));
    if (code === "LIMIT_FILE_COUNT" || code === "LIMIT_UNEXPECTED_FILE") return next(new HttpError(400, "Please attach only the documents this link asks for (one of each, up to 5 degrees or certificates)."));
    next(err);
  });
}

uploadLinkRouter.post("/:token", uploadLimit, linkFiles, async (req, res) => {
  const r = await liveRequest(String(req.params.token));
  const files = (req.files ?? {}) as Partial<Record<WantedKey, Express.Multer.File[]>>;
  const sent = WANTED_KEYS.flatMap((k) => (files[k] ?? []).map((f) => ({ k, f })));
  if (!sent.length) throw new HttpError(400, "Choose a file to upload.");
  const extra = sent.find((s) => !r.wanted.includes(s.k));
  if (extra) throw new HttpError(400, `This link doesn't ask for ${WANTED[extra.k].ask}.`);
  if (r.files + sent.length > LINK_FILES) throw new HttpError(400, "This link has taken all the files it can. Please ask Puriflow for a new one.");
  // by what each file is, not what it says it is, and before anything is saved
  const bad = sent.find(({ f }) => {
    const sniffed = sniffMime(f.buffer);
    return !ALLOWED_MIME.has(f.mimetype) || !sniffed || !ALLOWED_MIME.has(sniffed);
  });
  if (bad) throw new HttpError(400, `"${bad.f.originalname.slice(0, 80)}" isn't a PDF, Word document or photo. Please choose another file.`);
  const ids: { id: number; category: string }[] = [];
  for (const { k, f } of sent)
    ids.push({ id: await saveDocument({ ownerType: r.owner_type, ownerId: r.owner_id, category: WANTED[k].category, filename: f.originalname, mime: f.mimetype, data: f.buffer }), category: WANTED[k].category });
  await q("update document_requests set files = files + $2, last_upload_at = now() where id = $1", [r.id, sent.length]);
  if (r.owner_type === "employee") {
    // an employee's ID, bank letter or tax document is read by the AI for HR to add to the file (ai/cvqueue.ts)
    await audit(req, "employee.documents_uploaded", "employee", r.owner_id, { files: sent.length, kinds: [...new Set(sent.map((s) => s.k))] }, `employee-link:${r.owner_id}`);
    for (const d of ids) await queueOnUpload(d.id, { ownerType: "employee", category: d.category }).catch((e) => console.warn("Reading queue failed", (e as Error).message));
    const have = await received("employee", r.owner_id);
    return void res.json({ ok: true, wanted: r.wanted.map((k) => ({ key: k, label: WANTED[k].label, max: WANTED[k].max, received: have[WANTED[k].category] ?? 0 })) });
  }
  const candidateId = r.owner_id;
  await q("update candidates set updated_at = now() where id = $1", [candidateId]);
  const what = WANTED_KEYS.map((k) => ({ k, n: sent.filter((s) => s.k === k).length }))
    .filter((x) => x.n)
    .map((x) => (x.n > 1 ? `${x.n} × ${WANTED[x.k].label}` : WANTED[x.k].label))
    .join(", ");
  await q("insert into candidate_notes (candidate_id, body, by_user) values ($1, $2, null)", [candidateId, `Uploaded through the documents link: ${what}.`]);
  await audit(req, "candidate.documents_uploaded", "candidate", candidateId, { files: sent.length, kinds: [...new Set(sent.map((s) => s.k))] }, `applicant:${candidateId}`);
  for (const d of ids.filter((d) => d.category === "cv"))
    await queueOnUpload(d.id, { ownerType: "candidate", category: "cv" }).catch((e) => console.warn("CV queue failed", (e as Error).message));
  const have = await received("candidate", candidateId);
  res.json({ ok: true, wanted: r.wanted.map((k) => ({ key: k, label: WANTED[k].label, max: WANTED[k].max, received: have[WANTED[k].category] ?? 0 })) });
});

// ---------------------------------------------------------------- the details link sent back (once)

const SIGNATURE = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/;
const detailsUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: LINK_FILES, fieldSize: 400 * 1024 } }).fields(
  WANTED_KEYS.map((k) => ({ name: k, maxCount: WANTED[k].max })),
);
export function detailsFiles(req: Request, res: Response, next: NextFunction) {
  detailsUpload(req, res, (err: unknown) => {
    if (!err) return next();
    const code = (err as { code?: string }).code;
    if (code === "LIMIT_FILE_SIZE") return next(new HttpError(400, "Each file must be 10 MB or smaller. Please choose a smaller file."));
    if (code === "LIMIT_FILE_COUNT" || code === "LIMIT_UNEXPECTED_FILE") return next(new HttpError(400, "Please attach only the documents asked for (one of each, up to 5 degrees or certificates)."));
    next(err);
  });
}

/** A details submission as sent: the answers, the signature and the files, each checked (the documents' presence aside). */
export type DetailsSubmission = { answers: DetailAnswers; sigPng: Buffer; sent: { k: WantedKey; filename: string; mime: string; data: Buffer }[] };

/**
 * Read and check what the details page sent (the link's own or the general one): every required answer, consent, a
 * signature, and only the documents asked for, each really a PDF, Word document or photo. Throws what to correct.
 */
export function readDetailsSubmission(req: Request, wanted: readonly WantedKey[], filesBefore = 0): DetailsSubmission {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(String(req.body?.answers ?? "{}"));
  } catch {
    throw new HttpError(400, "Something went wrong with the form. Please reload the page and try again.");
  }
  const answers = cleanAnswers(raw);
  const problems = detailsProblems(answers);
  if (problems.length) throw new HttpError(400, problems[0]!.problem, { problems });
  if (req.body?.consent !== "yes") throw new HttpError(400, "Tick the box to confirm your details and consent.");
  const sig = SIGNATURE.exec(String(req.body?.signature ?? ""));
  const sigPng = sig ? Buffer.from(sig[1]!, "base64") : null;
  if (!sigPng || sigPng.length < 100 || sniffMime(sigPng) !== "image/png") throw new HttpError(400, "Sign in the box before sending.");
  const files = (req.files ?? {}) as Partial<Record<WantedKey, Express.Multer.File[]>>;
  const sent = WANTED_KEYS.flatMap((k) => (files[k] ?? []).map((f) => ({ k, f })));
  const extra = sent.find((x) => !wanted.includes(x.k));
  if (extra) throw new HttpError(400, `This link doesn't ask for ${WANTED[extra.k].ask}.`);
  if (filesBefore + sent.length > LINK_FILES) throw new HttpError(400, "This link has taken all the files it can. Please ask Puriflow for a new one.");
  const bad = sent.find(({ f }) => {
    const sniffed = sniffMime(f.buffer);
    return !ALLOWED_MIME.has(f.mimetype) || !sniffed || !ALLOWED_MIME.has(sniffed);
  });
  if (bad) throw new HttpError(400, `"${bad.f.originalname.slice(0, 80)}" isn't a PDF, Word document or photo. Please choose another file.`);
  return { answers, sigPng, sent: sent.map(({ k, f }) => ({ k, filename: f.originalname, mime: f.mimetype, data: f.buffer })) };
}

/** The required documents (the ID and bank letter) missing from what was sent and what's already on file. */
export const missingDocuments = (sent: { k: WantedKey }[], have: Record<string, number> = {}) =>
  DETAIL_DOCUMENTS.filter((d) => d.required && !sent.some((x) => x.k === d.key) && !(have[WANTED[d.key].category] ?? 0));

/**
 * Put a details submission on an employee's file: the documents, and the accountants' form filled in from the answers
 * (the office part from their file) with the signed declaration, protected, its reading the answers exactly (HR adds
 * them to the file from the employee page). Returns the form's document id.
 */
export async function fileDetailsOn(employeeId: number, s: { answers: DetailAnswers; sigPng: Buffer | null; signedAt: Date; sent: DetailsSubmission["sent"] }, userId: number | null) {
  const e = (await one<{ first_name: string; last_name: string; start_date: string | null; job_title: string | null; duties: string[] | null; salary_enc: string | null }>(
    "select first_name, last_name, start_date::text, job_title, duties, salary_enc from employees where id = $1",
    [employeeId],
  ))!;
  const answers = s.answers;
  const lh = await loadLetterhead();
  const pdf = await fillEmployeeParticulars(
    answers,
    {
      employer: `${lh.legalName}${lh.tradingName ? ` t/a ${lh.tradingName}` : ""}`,
      startDate: e.start_date,
      occupation: e.job_title,
      jobDescription: (e.duties ?? []).filter(Boolean).slice(0, 4).join("; ").slice(0, 400) || null,
      // the form asks for it; the filed form is protected (payroll)
      salary: e.salary_enc ? unseal<number>(e.salary_enc) : null,
    },
    { signature: s.sigPng, signedAt: s.signedAt, consent: true },
  );
  const ids: { id: number; category: string }[] = [];
  for (const f of s.sent)
    ids.push({ id: await saveDocument({ ownerType: "employee", ownerId: employeeId, category: WANTED[f.k].category, filename: f.filename, mime: f.mime, data: f.data, userId }), category: WANTED[f.k].category });
  const name = detailsName(answers) || `${e.first_name} ${e.last_name}`;
  const formId = await saveDocument({ ownerType: "employee", ownerId: employeeId, category: "payroll", filename: `Employee Particulars - ${name}.pdf`, mime: "application/pdf", data: pdf, userId });
  // what they typed is the form's reading, exactly (no AI needed): HR adds it to the file from the employee page
  const reading = sealedReading(
    {
      kind: "document",
      fullName: name,
      firstName: (answers.fullNames ?? "").split(/\s+/)[0] || null,
      lastName: answers.surname ?? null,
      email: answers.email ?? null,
      phone: answers.cell ?? null,
      address: answers.physical ?? null,
      currentEmployer: null,
      currentTitle: null,
      yearsExperience: null,
      highestQualification: null,
      qualifications: [],
      employmentHistory: [],
      skills: [],
      driversLicence: null,
      summary: "Sent by the employee through the details link.",
      issues: [],
      idNumber: answers.idNumber || answers.passport || null,
      dateOfBirth: answers.dateOfBirth ?? null,
      bank: { bankName: answers.bankName ?? null, accountHolder: name, accountNumber: answers.accountNumber ?? null, accountType: answers.accountType ?? null, branchCode: answers.branchCode ?? null },
      taxNumber: answers.taxNumber ?? null,
      nextOfKin: { name: answers.kin1Name ?? null, cell: answers.kin1Cell ?? null, relationship: answers.kin1Relation ?? null },
    },
    "payroll",
  );
  await q("update documents set extracted = $2, extract_status = 'done', extracted_at = now(), extract_error = null where id = $1", [formId, JSON.stringify(reading)]);
  // their bank details as they typed them, as a document under Bank (the owner, 24 Nov 2026), with or without a letter
  if (answers.bankName && answers.accountNumber) {
    const withLetter = s.sent.some((f) => f.k === "bank");
    const saDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(d);
    const bankPdf = await renderPdf({
      letterhead: lh,
      title: "Banking details",
      subtitle: name,
      date: longDate(saDay(new Date())),
      blocks: [
        {
          type: "fields",
          rows: [
            { label: "Account holder", value: name },
            { label: "Bank", value: answers.bankName },
            { label: "Account type", value: answers.accountType || "—" },
            { label: "Branch code", value: answers.branchCode || "—" },
            { label: "Account number", value: answers.accountNumber },
          ],
        },
        { type: "paragraph", text: `Given by ${name} through Puriflow's details link and signed as correct on ${longDate(saDay(s.signedAt))}.`, small: true },
        ...(withLetter ? [] : [{ type: "note" as const, text: "No bank confirmation letter came with these details." }]),
      ],
      footer: { label: `Confidential · Banking details · ${name}`, initials: null },
      meta: { author: lh.tradingName ?? lh.legalName, subject: `Banking details for ${name}`, keywords: ["bank", "payroll"] },
    });
    await saveDocument({ ownerType: "employee", ownerId: employeeId, category: "bank", filename: `Banking details - ${name}.pdf`, mime: "application/pdf", data: bankPdf, userId });
  }
  // the ID, bank letter and the rest are read by the AI as any upload is (ai/cvqueue.ts)
  for (const d of ids) await queueOnUpload(d.id, { ownerType: "employee", category: d.category }).catch((err) => console.warn("Reading queue failed", (err as Error).message));
  return formId;
}

/**
 * Their details, documents and signature, all at once (the owner, 22 Nov 2026: "they can send everything to me at
 * once"). Nothing is saved unless all of it is right: every required answer, the ID and bank letter (now or already
 * on file), their consent and signature. Then the documents go on their file, the accountants' form is filled in and
 * filed with them (protected), and their answers wait on the employee page for HR to add to the file.
 */
uploadLinkRouter.post("/:token/details", uploadLimit, detailsFiles, async (req, res) => {
  const r = await liveRequest(String(req.params.token));
  if (!r.details || r.owner_type !== "employee") throw new HttpError(404, "This link doesn't work. Please ask Puriflow for a new one.");
  if (r.details_at) throw new HttpError(409, "Your details have already been sent. Thank you.");
  const sub = readDetailsSubmission(req, r.wanted, r.files);
  // the ID and bank letter: sent now, or already on their file
  const missing = missingDocuments(sub.sent, await received("employee", r.owner_id));
  if (missing.length) throw new HttpError(400, `Add ${missing.map((d) => WANTED[d.key].ask).join(" and ")}.`);

  // claimed first, so a second tap (or two phones) can't send it twice
  const claim = await q("update document_requests set details_at = now() where id = $1 and details_at is null", [r.id]);
  if (!claim.rowCount) throw new HttpError(409, "Your details have already been sent. Thank you.");
  try {
    const formId = await fileDetailsOn(r.owner_id, { ...sub, signedAt: new Date() }, null);
    await q("update document_requests set files = files + $2, last_upload_at = now(), details_document_id = $3 where id = $1", [r.id, sub.sent.length, formId]);
    await audit(req, "employee.details_sent", "employee", r.owner_id, { files: sub.sent.length, kinds: [...new Set(sub.sent.map((x) => x.k))] }, `employee-link:${r.owner_id}`);
    // what they sent fills the file's empty details by itself (as the app: nobody is signed in on their link)
    const { fillEmptyFromDetails } = await import("./team.js");
    await fillEmptyFromDetails(r.owner_id, null).catch((err) => console.warn("Details not added to the file", (err as Error).message));
    res.json({ ok: true });
  } catch (err) {
    // nothing kept as sent: they can try again
    await q("update document_requests set details_at = null where id = $1", [r.id]).catch(() => {});
    throw err;
  }
});
