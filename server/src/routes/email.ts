// Sending email from the careers mailbox: to a candidate (from the message window, after HR has seen it), and a
// test message for whoever sets it up. Every email sent is logged on the candidate like any other message.
import { Router } from "express";
import { z } from "zod";
import { can, requireCap, requireUser } from "../auth.js";
import { one, q } from "../db.js";
import { HttpError, idParam, parse, rateLimiter } from "../http.js";
import { audit } from "../audit.js";
import { emailEnabled, emailSettings, missingEmailSettings, securityLabel, sendEmail, testEmail } from "../email.js";
import { markSent } from "../assess/attempts.js";

export const emailRouter = Router();

/** Whether email is on, and what is missing (names only). The From address helps HR recognise the mailbox; Settings
 *  also sees the server and port (never the user name or password). */
emailRouter.get("/email/status", requireUser, (req, res) => {
  const s = emailSettings();
  const admin = can(req.user, "settings");
  res.json({
    enabled: emailEnabled(),
    missing: admin ? missingEmailSettings() : [],
    from: emailEnabled() ? s.from : null,
    server: admin && s.host ? { host: s.host, port: s.port, security: securityLabel(s.secure) } : null,
  });
});

// one test at a time per person (a double click sends one), and not too many in a row
const testing = new Set<number>();
const testLimiter = rateLimiter(10, 10 * 60_000);

/** The test email (Settings → Email): to the address typed, or the person's own. Every step's result comes back. */
emailRouter.post("/email/test", requireCap("settings"), async (req, res) => {
  const b = parse(z.object({ to: z.string().trim().max(254).optional() }), req.body ?? {});
  const uid = req.user!.id;
  const to = b.to || req.user!.email || (await one<{ email: string }>("select email from users where id = $1", [uid]))?.email || "";
  if (!to) throw new HttpError(400, "Type the address to send the test to.");
  if (testing.has(uid)) throw new HttpError(409, "A test email is already on its way. Wait for the result.");
  if (!testLimiter(`u${uid}`)) throw new HttpError(429, "That's ten tests in ten minutes. Wait a few minutes, then try again.");
  testing.add(uid);
  try {
    const r = await testEmail(to);
    await audit(req, "email.test", "user", uid, { ok: r.ok, to: r.to, failed: r.checks.find((c) => c.state === "failed")?.id ?? null });
    res.json(r);
  } finally {
    testing.delete(uid);
  }
});

emailRouter.post("/candidates/:id/email", requireCap("recruit.manage", "assess"), async (req, res) => {
  const id = idParam(req);
  const b = parse(
    z.object({
      subject: z.string().trim().min(1, "Add a subject").max(300),
      body: z.string().trim().min(1, "Write the message first").max(10000),
      template: z.string().max(60).nullable().optional(),
      // the assessment this email sends, so the code counts as sent
      attemptId: z.number().int().positive().optional(),
    }),
    req.body,
  );
  const c = await one<{ email: string | null; anonymised_at: string | null }>("select email, anonymised_at from candidates where id = $1", [id]);
  if (!c || c.anonymised_at) throw new HttpError(404, "Candidate not found");
  if (!c.email) throw new HttpError(400, "There's no email address for this candidate. Add one with Edit.");
  if (b.attemptId && !(await one("select 1 from attempts where id = $1 and candidate_id = $2", [b.attemptId, id]))) throw new HttpError(404, "Assessment not found");
  try {
    await sendEmail({ to: c.email, subject: b.subject, text: b.body });
  } catch (e) {
    await audit(req, "candidate.email_failed", "candidate", id, { template: b.template ?? null });
    throw new HttpError(502, (e as Error).message);
  }
  const m = await one<{ id: number; at: string }>(
    "insert into candidate_messages (candidate_id, channel, template, subject, body, by_user) values ($1,'email',$2,$3,$4,$5) returning id, at",
    [id, b.template ?? null, b.subject, b.body, req.user!.id],
  );
  await q("update candidates set updated_at = now() where id = $1", [id]);
  if (b.attemptId) await markSent(b.attemptId, req.user!.id, "email");
  await audit(req, "candidate.email_sent", "candidate", id, { template: b.template ?? null, attemptId: b.attemptId ?? null });
  res.json({ ok: true, id: m!.id, at: m!.at, to: c.email });
});
