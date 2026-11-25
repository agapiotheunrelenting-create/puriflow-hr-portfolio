// The signed link Puriflow HR uses to manage learners and read their progress. No cookies: every request must carry a
// valid HMAC signature (shared/server/academy-link.ts). The raw body is verified before it is read as JSON.
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { normaliseAcademyNumber, trackById, type LearnerUpsert } from "../../../../shared/academy.js";
import { linkProblem } from "../../../../shared/server/academy-link.js";
import { HttpError, parse } from "../../../../server/src/http.js";
import { endAllSessions } from "../auth.js";
import { audit } from "../audit.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { progressSummaries } from "../progress.js";
import { elaraLink } from "./elara.js";
import { confidentialityLink } from "./confidentiality.js";
import { provingLink } from "./proving.js";
import { knowledgeLink } from "./knowledge.js";
import { competenceLink } from "./competence.js";
import { claimsWithReadiness, syncRewards, type ClaimRow } from "../rewards.js";
import { moduleById } from "../../../../shared/academy-curriculum.js";
import type { LessonChangeNotes } from "../../../../shared/academy.js";

export const linkRouter = Router();

const seenNonce = async (nonce: string) => {
  const r = await q("insert into link_nonces (nonce) values ($1) on conflict do nothing", [nonce]);
  return r.rowCount === 0;
};

export const pruneNonces = () => q("delete from link_nonces where seen_at < now() - interval '15 minutes'");

linkRouter.use(express.raw({ type: () => true, limit: "4mb" }), async (req: Request, _res: Response, next: NextFunction) => {
  const body = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
  const problem = await linkProblem(config.linkSecret, req.method, req.originalUrl, req.headers, body, seenNonce);
  if (problem) {
    console.warn(`Academy link refused: ${problem}`);
    return next(new HttpError(problem.startsWith("The link isn't set up") ? 503 : 401, problem));
  }
  try {
    req.body = body ? JSON.parse(body) : {};
  } catch {
    return next(new HttpError(400, "The request couldn't be read"));
  }
  next();
});

const numberParam = (req: Request) => {
  const n = normaliseAcademyNumber(String(req.params.number));
  if (!n) throw new HttpError(400, "Bad Academy number");
  return n;
};

const actorOf = (req: Request) => String((req.body as { actor?: unknown })?.actor ?? "").slice(0, 120) || "HR";

linkRouter.use(elaraLink);
linkRouter.use(confidentialityLink);
linkRouter.use(provingLink);
linkRouter.use(knowledgeLink);
linkRouter.use(competenceLink);

linkRouter.get("/ping", (_req, res) => {
  res.json({ ok: true, app: "puriflow-academy" });
});

const upsertSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  track: z.string().refine((t) => !!trackById(t), "Unknown track"),
  branch: z.string().trim().max(80).nullable(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  status: z.enum(["active", "left"]),
  claimExpiresAt: z.string().datetime({ offset: true }).nullable(),
  actor: z.string().max(120).optional(),
});

/** Create or update a learner from HR. A learner who has left loses access at once. */
linkRouter.put("/learners/:number", async (req, res) => {
  const number = numberParam(req);
  const b: LearnerUpsert = parse(upsertSchema, req.body);
  const before = await one<{ id: number; track: string; status: string; username: string | null }>("select id, track, status, username from learners where academy_number = $1", [number]);
  if (!before) {
    await q(
      "insert into learners (academy_number, display_name, track, branch, start_date, status, claim_expires_at) values ($1,$2,$3,$4,$5,$6,$7)",
      [number, b.displayName, b.track, b.branch, b.startDate, b.status, b.claimExpiresAt],
    );
    await audit(req, "manager_via_hr", actorOf(req), "invited", number, { track: b.track });
  } else {
    await q(
      `update learners set display_name = $2, track = $3, branch = $4, start_date = $5, status = $6,
              claim_expires_at = case when username is null and $7::timestamptz is not null then $7::timestamptz else claim_expires_at end,
              updated_at = now()
        where id = $1`,
      [before.id, b.displayName, b.track, b.branch, b.startDate, b.status, b.claimExpiresAt],
    );
    if (b.status === "left" && before.status !== "left") {
      await endAllSessions(before.id);
      await audit(req, "manager_via_hr", actorOf(req), "access_ended", number);
    }
    if (b.status === "active" && before.status === "left") await audit(req, "manager_via_hr", actorOf(req), "access_restored", number);
    if (b.track !== before.track) await audit(req, "manager_via_hr", actorOf(req), "track_changed", number, { from: before.track, to: b.track });
  }
  res.json({ ok: true });
});

/** An invitation that was never used can be withdrawn (e.g. replaced by a new number). */
linkRouter.delete("/learners/:number", async (req, res) => {
  const number = numberParam(req);
  const r = await q("delete from learners where academy_number = $1 and username is null", [number]);
  if (!r.rowCount) throw new HttpError(409, "Only an Academy number that hasn't been used to sign up can be withdrawn");
  await audit(req, "manager_via_hr", actorOf(req), "invitation_withdrawn", number);
  res.json({ ok: true });
});

/** A manager issued a one-time PIN reset code in HR: store its hash, unlock, and sign out every device. */
linkRouter.post("/learners/:number/reset", async (req, res) => {
  const number = numberParam(req);
  const b = parse(z.object({ resetHash: z.string().regex(/^[a-f0-9]{64}$/), expiresAt: z.string().datetime({ offset: true }), actor: z.string().max(120).optional() }), req.body);
  const l = await one<{ id: number }>(
    "update learners set reset_hash = $2, reset_expires_at = $3, failed_attempts = 0, locked_until = null, updated_at = now() where academy_number = $1 and username is not null and status = 'active' returning id",
    [number, b.resetHash, b.expiresAt],
  );
  if (!l) throw new HttpError(409, "This person hasn't signed up yet (or has left), so there's no PIN to reset");
  await endAllSessions(l.id);
  await audit(req, "manager_via_hr", actorOf(req), "pin_reset_issued", number);
  res.json({ ok: true });
});

linkRouter.get("/progress", async (req, res) => {
  const raw = typeof req.query.numbers === "string" ? req.query.numbers : "";
  const numbers = raw ? raw.split(",").map((s) => normaliseAcademyNumber(s)).filter((s): s is string => !!s) : undefined;
  res.json({ learners: await progressSummaries(numbers) });
});

/** For HR's Academy page: how many lessons wait for the owner, and how many are live. */
linkRouter.get("/lessons/summary", async (_req, res) => {
  const r = await one<{ waiting: number; live: number; changes: number; total: number }>(
    `select count(*) filter (where v.state in ('draft', 'in_review')) as waiting,
            (select count(*) from lesson_versions p where p.state = 'published') as live,
            count(*) filter (where v.state in ('draft', 'in_review') and exists (
              select 1 from content_reviews r where r.lesson_version_id = v.id and r.decision = 'changes' and r.content_hash = v.content_hash)) as changes,
            count(*) as total
       from lesson_versions v
      where v.version = (select max(version) from lesson_versions x where x.lesson_id = v.lesson_id)`,
  );
  res.json({ waiting: r?.waiting ?? 0, live: r?.live ?? 0, changesRequested: r?.changes ?? 0, total: r?.total ?? 0 });
});

/** The owner's change notes still open (on a lesson's current version, not yet rewritten or approved), for HR's "Copy
 *  change notes" (owner, 18 Oct 2026), so they can be handed on in one go. */
linkRouter.get("/lessons/changes", async (_req, res) => {
  const { rows } = await q<{ lesson_id: string; version: number; title: string; module: string | null; sort: number; reviewer: string; at: Date; notes: string | null }>(
    `select v.lesson_id, v.version, v.title, v.module, v.sort, r.reviewer, r.at, r.notes
       from lesson_versions v
       join content_reviews r on r.lesson_version_id = v.id and r.decision = 'changes' and r.content_hash = v.content_hash
      where v.state in ('draft', 'in_review') and v.version = (select max(version) from lesson_versions x where x.lesson_id = v.lesson_id)
      order by v.milestone, v.sort, v.lesson_id, r.at`,
  );
  const lessons = new Map<string, LessonChangeNotes>();
  for (const r of rows) {
    let l = lessons.get(r.lesson_id);
    if (!l) {
      const mod = r.module ? moduleById(r.module) : null;
      l = { lessonId: r.lesson_id, version: r.version, title: r.title, label: mod ? `${mod.code}·${r.sort % 100}` : r.lesson_id, notes: [] };
      lessons.set(r.lesson_id, l);
    }
    l.notes.push({ by: r.reviewer, at: new Date(r.at).toISOString(), text: r.notes ?? "" });
  }
  res.json({ lessons: [...lessons.values()] });
});

// ---- Water XP rewards: HR lists the claims and a manager approves, declines or marks one given -------------------

linkRouter.get("/rewards", async (_req, res) => {
  const learners = (await q<{ learner_id: number }>("select distinct learner_id from xp_events")).rows;
  for (const l of learners) await syncRewards(l.learner_id);
  const rows = (
    await q<ClaimRow & { academy_number: string; display_name: string; branch: string | null; track: string; xp: string }>(
      `select c.*, l.academy_number, l.display_name, l.branch, l.track,
              (select coalesce(sum(amount), 0) from xp_events e where e.learner_id = c.learner_id) as xp
         from reward_claims c join learners l on l.id = c.learner_id
        where c.state in ('earned', 'approved') or c.decided_at > now() - interval '60 days' or c.given_at > now() - interval '60 days'
        order by c.earned_at`,
    )
  ).rows;
  const claims = await claimsWithReadiness(rows);
  res.json({
    claims: claims.map((c) => ({
      id: Number(c.id),
      reward: c.reward,
      title: c.title,
      n: c.n,
      xpAt: c.xp_at,
      earnedAt: c.earned_at,
      state: c.state,
      ready: c.ready,
      queued: c.queued,
      readyFrom: c.readyFrom,
      decidedBy: c.decided_by,
      decidedAt: c.decided_at,
      note: c.note,
      givenAt: c.given_at,
      learner: { academyNumber: c.academy_number, name: c.display_name, branch: c.branch, track: c.track, xp: Number(c.xp) },
    })),
  });
});

linkRouter.post("/rewards/:id", async (req, res) => {
  const b = parse(z.object({ action: z.enum(["approve", "decline", "given"]), actor: z.string().min(1).max(120), note: z.string().max(300).optional() }), req.body);
  const id = Number(req.params.id);
  const row = await one<ClaimRow>("select * from reward_claims where id = $1", [id]);
  if (!row) throw new HttpError(404, "There's no such reward.");
  if (b.action === "given") {
    if (row.state !== "approved") throw new HttpError(409, "Only an approved reward can be marked given.");
    await q("update reward_claims set state = 'given', given_by = $2, given_at = now() where id = $1", [id, b.actor]);
  } else {
    if (row.state !== "earned") throw new HttpError(409, "This reward has already been decided.");
    if (b.action === "approve") {
      const me = (await claimsWithReadiness((await q<ClaimRow>("select * from reward_claims where learner_id = $1 and reward = $2 and state = 'earned'", [row.learner_id, row.reward])).rows)).find((x) => Number(x.id) === id);
      if (me?.queued) throw new HttpError(409, "An earlier one of this reward is still waiting: decide that one first.");
      if (me?.readyFrom) throw new HttpError(409, `The limit for this reward means it can be approved from ${me.readyFrom.slice(0, 10)}.`);
    }
    if (b.action === "decline" && !b.note) throw new HttpError(400, "Say why it's declined.");
    await q("update reward_claims set state = $2, decided_by = $3, decided_at = now(), note = $4 where id = $1", [id, b.action === "approve" ? "approved" : "declined", b.actor, b.note ?? null]);
  }
  const l = await one<{ academy_number: string }>("select academy_number from learners where id = $1", [row.learner_id]);
  await audit(req, "manager_via_hr", b.actor, `reward_${b.action === "given" ? "given" : b.action + "d"}`, l?.academy_number ?? null, { reward: row.reward, n: row.n, note: b.note ?? null });
  res.json({ ok: true });
});
