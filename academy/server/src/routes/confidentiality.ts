// The confidentiality undertaking: shown before the first lesson, signed with a typed name and a drawn signature,
// kept as signed, and sent to HR to be filed on the personnel file.
import { Router } from "express";
import { z } from "zod";
import { CONFIDENTIALITY, confidentialityText, signerNameProblem } from "../../../../shared/confidentiality.js";
import { normaliseAcademyNumber } from "../../../../shared/academy.js";
import { HttpError, parse } from "../../../../server/src/http.js";
import { requireLearner } from "../auth.js";
import { audit } from "../audit.js";
import { one, q } from "../db.js";

export const confidentialityRouter = Router();

export async function signedAt(learnerId: number) {
  const r = await one<{ signed_at: string }>("select signed_at from confidentiality_acks where learner_id = $1 and version = $2", [learnerId, CONFIDENTIALITY.version]);
  return r?.signed_at ?? null;
}

/** Academy content only after the current undertaking is signed (the screen asks first; this makes sure). */
export async function requireUndertaking(req: import("express").Request, _res: import("express").Response, next: import("express").NextFunction) {
  if (!req.learner) return next(new HttpError(401, "Please sign in"));
  if (!(await signedAt(req.learner.id))) return next(new HttpError(403, "Please read and sign the confidentiality undertaking first.", { undertaking: true }));
  next();
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

confidentialityRouter.post("/confidentiality", requireLearner, async (req, res) => {
  const b = parse(z.object({ version: z.string().max(40), fullName: z.string().max(200), signature: z.string().max(600_000), agreed: z.literal(true) }), req.body);
  if (b.version !== CONFIDENTIALITY.version) throw new HttpError(409, "The undertaking was updated. Please read the new version and sign again.");
  const nameProblem = signerNameProblem(b.fullName);
  if (nameProblem) throw new HttpError(400, nameProblem);
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(b.signature);
  const png = m ? Buffer.from(m[1]!, "base64") : null;
  if (!png || png.length < 200 || !png.subarray(0, 8).equals(PNG)) throw new HttpError(400, "Please sign in the box with your finger or mouse");
  const l = req.learner!;
  await q(
    `insert into confidentiality_acks (learner_id, version, text, full_name, signature_png, ip, user_agent) values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (learner_id, version) do nothing`,
    [l.id, CONFIDENTIALITY.version, confidentialityText(), b.fullName.trim().replace(/\s+/g, " "), png, req.ip ?? null, String(req.headers["user-agent"] ?? "").slice(0, 300)],
  );
  await audit(req, "learner", l.username, "confidentiality_signed", l.academy_number, { version: CONFIDENTIALITY.version });
  res.json({ ok: true, signedAt: await signedAt(l.id) });
});

/** Signed link (mounted under /link): HR fetches a signed undertaking to file it on the personnel file. */
export const confidentialityLink = Router();

confidentialityLink.get("/confidentiality/:number", async (req, res) => {
  const n = normaliseAcademyNumber(String(req.params.number));
  if (!n) throw new HttpError(400, "Bad Academy number");
  const r = await one<{ version: string; text: string; full_name: string; signature_png: Buffer; signed_at: string; username: string }>(
    `select a.version, a.text, a.full_name, a.signature_png, a.signed_at, l.username
       from confidentiality_acks a join learners l on l.id = a.learner_id
      where l.academy_number = $1 order by a.signed_at desc limit 1`,
    [n],
  );
  if (!r) throw new HttpError(404, "Not signed yet");
  res.json({ version: r.version, text: r.text, fullName: r.full_name, signedAt: r.signed_at, username: r.username, signaturePng: r.signature_png.toString("base64") });
});
