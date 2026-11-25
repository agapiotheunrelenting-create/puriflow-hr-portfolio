// A candidate asked for their details and documents through one Puriflow Forms link (the owner, 16 Nov 2026: "I want
// to send links to candidates. They open Puriflow Forms and then it asks them to submit the ID, the bank letter … I
// need like an ID, emergency contact"; asked, they chose one Forms link, and the details kept protected on the
// candidate's file and moved to the employee file on hire). The link is made in HR's browser (web/src/forms/inbox.ts);
// this records it, and files what comes back to the inbox on the candidate, where the AI reads it.
import { Router } from "express";
import { z } from "zod";
import { db, one, q } from "../db.js";
import { refuseIfEmployee } from "./signing.js";
import { seal, unseal } from "../crypto.js";
import { HttpError, idParam, parse } from "../http.js";
import { requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { saveDocument, upload } from "../documents.js";
import { queueOnUpload } from "../ai/cvqueue.js";
import { CANDIDATE_ASK_DETAILS, CANDIDATE_ASK_DOCUMENTS } from "../../../shared/candidate-ask.js";

export const candidateRequestsRouter = Router();

/** Who it's for, and the links sent before (newest first). */
candidateRequestsRouter.get("/candidates/:id/details-request", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const c = await one<{ first_name: string; last_name: string; phone: string | null; email: string | null; anonymised_at: string | null }>(
    "select first_name, last_name, phone, email, anonymised_at from candidates where id = $1",
    [id],
  );
  if (!c || c.anonymised_at) throw new HttpError(404, "Candidate not found");
  const { rows } = await q<{ id: number; asked: { documents?: string[]; details?: string[] }; sent_at: string; filed_at: string | null; link_enc: string | null; sent_by_name: string | null; expires_at: string | null; returned_at: string | null }>(
    `select r.id, r.asked, r.sent_at, r.filed_at, r.link_enc, u.name as sent_by_name, r.expires_at, r.returned_at
       from candidate_requests r left join users u on u.id = r.sent_by where r.candidate_id = $1 order by r.sent_at desc limit 20`,
    [id],
  );
  res.json({
    candidate: { firstName: c.first_name, lastName: c.last_name, phone: c.phone, email: c.email },
    sent: rows.map(({ link_enc, ...r }) => ({ ...r, link: unseal<string>(link_enc) })),
  });
});

const keys = <T extends readonly { key: string }[]>(list: T) => list.map((x) => x.key) as [string, ...string[]];

/** A link made in HR's browser: recorded so what comes back is filed on this candidate. */
candidateRequestsRouter.post("/candidates/:id/details-request", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const b = parse(
    z.object({
      rid: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
      linkId: z.string().max(80),
      link: z.string().url().max(2000),
      expiresAt: z.string().datetime({ offset: true }).optional(),
      documents: z.array(z.enum(keys(CANDIDATE_ASK_DOCUMENTS))).max(CANDIDATE_ASK_DOCUMENTS.length),
      details: z.array(z.enum(keys(CANDIDATE_ASK_DETAILS))).max(CANDIDATE_ASK_DETAILS.length),
    }),
    req.body,
  );
  if (!b.documents.length && !b.details.length) throw new HttpError(400, "Choose what to ask for.");
  const c = await one<{ anonymised_at: string | null }>("select anonymised_at from candidates where id = $1", [id]);
  if (!c || c.anonymised_at) throw new HttpError(404, "Candidate not found");
  // once hired, documents are asked for from the employee file
  await refuseIfEmployee(id);
  const r = (await one<{ id: number }>(
    "insert into candidate_requests (candidate_id, rid, link_id, link_enc, asked, sent_by, expires_at) values ($1, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now() + interval '7 days')) returning id",
    [id, b.rid, b.linkId, seal(b.link), JSON.stringify({ documents: b.documents, details: b.details }), req.user!.id, b.expiresAt ?? null],
  ))!;
  await audit(req, "candidate.details_requested", "candidate", id, { documents: b.documents, details: b.details });
  res.json({ id: r.id });
});

/** A details form back incomplete: not filed; the browser stops its link and sends a new one with the note. */
candidateRequestsRouter.post("/candidate-requests/:id/return", requireCap("recruit.manage"), async (req, res) => {
  const id = idParam(req);
  const { note } = parse(z.object({ note: z.string().trim().min(3, "Say what to correct.").max(500) }), req.body);
  const r = await one<{ candidate_id: number; employee_id: number | null; link_id: string | null; asked: { documents?: string[]; details?: string[] } }>(
    "update candidate_requests set returned_at = now(), return_note = $2 where id = $1 and filed_at is null returning candidate_id, employee_id, link_id, asked",
    [id, note],
  );
  if (!r) throw new HttpError(409, "It's already on their file.");
  await audit(req, "candidate.details_sent_back", "candidate", r.candidate_id, { request: id, note });
  res.json({ ok: true, linkId: r.link_id, candidateId: r.candidate_id, employeeId: r.employee_id, asked: r.asked });
});

/**
 * What came back to the inbox: filed protected and read by the AI, on the candidate, or on the employee when they were
 * hired before it came back (the owner's review, 16 Nov 2026: it stayed on the candidate file and the employee never
 * got the details). Claimed first, so it's filed once even when two people file it at the same moment.
 */
candidateRequestsRouter.post("/candidate-requests/:id/file", requireCap("recruit.manage"), upload.single("file"), async (req, res) => {
  const id = idParam(req);
  const r = await one<{ candidate_id: number; employee_id: number | null; filed_at: string | null; first_name: string; last_name: string }>(
    "select r.candidate_id, r.employee_id, r.filed_at, c.first_name, c.last_name from candidate_requests r join candidates c on c.id = r.candidate_id where r.id = $1",
    [id],
  );
  if (!r) throw new HttpError(404, "Request not found");
  if (r.filed_at) throw new HttpError(409, "This one is already on their file.");
  if (!req.file) throw new HttpError(400, "No file came with it.");
  const claimed = await db().query("update candidate_requests set filed_at = now(), filed_by = $2 where id = $1 and filed_at is null", [id, req.user!.id]);
  if (!claimed.rowCount) throw new HttpError(409, "This one is already on their file.");
  const owner = r.employee_id ? { type: "employee" as const, id: r.employee_id } : { type: "candidate" as const, id: r.candidate_id };
  let docId: number;
  try {
    docId = await saveDocument({
      ownerType: owner.type,
      ownerId: owner.id,
      category: "particulars",
      filename: `Personal details and documents - ${r.first_name} ${r.last_name}.pdf`,
      mime: "application/pdf",
      data: req.file.buffer,
      userId: req.user!.id,
    });
  } catch (err) {
    await db().query("update candidate_requests set filed_at = null, filed_by = null where id = $1", [id]).catch(() => {});
    throw err;
  }
  if (owner.type === "employee") await q("update documents set from_candidate = $2 where id = $1", [docId, r.candidate_id]);
  await q("update candidate_requests set document_id = $2 where id = $1", [id, docId]);
  await q("insert into candidate_notes (candidate_id, body, by_user) values ($1, $2, $3)", [
    r.candidate_id,
    owner.type === "employee" ? "Personal details and documents received through Puriflow Forms; filed on their employee file." : "Personal details and documents received through Puriflow Forms.",
    req.user!.id,
  ]);
  await queueOnUpload(docId, { ownerType: owner.type, category: "particulars" }).catch((e) => console.warn("Reading queue failed", (e as Error).message));
  await audit(req, "candidate.details_filed", owner.type, owner.id, { documentId: docId, candidate: r.candidate_id });
  res.json({ ok: true, documentId: docId, candidateId: r.candidate_id, employeeId: r.employee_id });
});
