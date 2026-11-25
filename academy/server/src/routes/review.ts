// The owner's lesson review. Puriflow HR (signed in, allowed to approve lessons) opens a one-time signed link; the
// Academy turns it into a review session of its own. The owner reads each lesson exactly as learners will, then
// approves it (which publishes it) or leaves notes for changes. Every decision is kept, with the exact content seen.
import crypto from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { readReviewToken } from "../../../../shared/server/academy-link.js";
import { trackById } from "../../../../shared/academy.js";
import { moduleById, MODULES } from "../../../../shared/academy-curriculum.js";
import { HttpError, parse } from "../../../../server/src/http.js";
import { serverIdleMinutes, sha256 } from "../auth.js";
import { audit } from "../audit.js";
import { config } from "../config.js";
import { one, q, tx } from "../db.js";
import { sectionKey } from "./learn.js";

const COOKIE = "pa_rev";
const HOURS = 12;

export type Reviewer = { name: string; email: string; hr_user: string };

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      reviewer?: Reviewer;
    }
  }
}

function cookie(req: Request) {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return decodeURIComponent(v.join("="));
  }
  return null;
}

async function reviewerFrom(req: Request, _res: Response, next: NextFunction) {
  const t = cookie(req);
  if (t) {
    // refused once unused for the idle time, as learners' and HR's sessions are (the Puriflow Ops rule)
    const r = await one<Reviewer & { stale: boolean }>(
      `select name, email, hr_user, last_seen_at < now() - interval '1 minute' as stale
         from reviewer_sessions
        where token_hash = $1 and expires_at > now() and last_seen_at > now() - make_interval(mins => $2)`,
      [sha256(t), serverIdleMinutes()],
    );
    if (r) {
      const { stale, ...reviewer } = r;
      req.reviewer = reviewer;
      if (stale) q("update reviewer_sessions set last_seen_at = now() where token_hash = $1", [sha256(t)]).catch(() => {});
    }
  }
  next();
}

function requireReviewer(req: Request, _res: Response, next: NextFunction) {
  if (!req.reviewer) return next(new HttpError(401, "Open the lesson review from Puriflow HR (Puriflow Academy → Review lessons)."));
  next();
}

/** GET /review/enter?t=… — the one-time link from HR. */
export const reviewEntry = Router();
reviewEntry.get("/review/enter", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  const claims = readReviewToken(config.linkSecret, String(req.query.t ?? ""));
  const refuse = (msg: string) =>
    res
      .status(403)
      .type("html")
      .send(
        `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lesson review</title><body style="font-family:system-ui;padding:24px;max-width:560px;margin:auto;color:#13253a"><h1 style="font-size:20px">Lesson review</h1><p>${msg.replace(/[<>&]/g, "")}</p></body>`,
      );
  if (typeof claims === "string") return void refuse(claims);
  const used = await q("insert into link_nonces (nonce) values ($1) on conflict do nothing", [`review:${claims.nonce}`]);
  if (!used.rowCount) return void refuse("This review link has already been used. Open the review again from Puriflow HR.");
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + HOURS * 3600_000);
  await q("insert into reviewer_sessions (token_hash, hr_user, name, email, expires_at) values ($1, $2, $3, $4, $5)", [sha256(token), claims.u, claims.n.slice(0, 120), claims.e.slice(0, 200), expires]);
  await q("delete from reviewer_sessions where expires_at < now()");
  await audit(req, "owner", claims.e, "review_session_opened", null, { hrUser: claims.u });
  // no expiry on the cookie: it ends with the browser; the page takes the session once (POST /review/claim)
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: config.isProd, path: "/" });
  res.redirect(303, "/review");
});

export const reviewRouter = Router();
reviewRouter.use(reviewerFrom);

reviewRouter.get("/review/me", (req, res) => {
  res.json({ reviewer: req.reviewer ? { name: req.reviewer.name, email: req.reviewer.email } : null });
});

/**
 * The page HR's link opened takes the review session, once. Like a sign-in in Puriflow Ops, it then lives in that
 * page's memory: a refresh, a new tab or a reopened browser finds it already taken (`carried`), and the page ends it.
 */
reviewRouter.post("/review/claim", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const t = cookie(req);
  if (!t || !req.reviewer) return void res.json({ reviewer: null, carried: false });
  const took = await one<{ name: string; email: string }>(
    "update reviewer_sessions set claimed_at = now(), last_seen_at = now() where token_hash = $1 and claimed_at is null returning name, email",
    [sha256(t)],
  );
  if (!took) return void res.json({ reviewer: null, carried: true });
  res.json({ reviewer: { name: took.name, email: took.email }, idleMinutes: config.idleMinutes });
});

reviewRouter.post("/review/logout", async (req, res) => {
  const t = cookie(req);
  if (t) await q("delete from reviewer_sessions where token_hash = $1", [sha256(t)]);
  res.clearCookie(COOKIE, { path: "/" });
  res.json({ ok: true });
});

type VRow = {
  id: number;
  lesson_id: string;
  version: number;
  state: string;
  module: string | null;
  title: string;
  summary: string;
  minutes: number;
  milestone: number;
  section: string;
  tracks: string[];
  sort: number;
  content_hash: string;
  created_at: string;
  approved_by: string | null;
  published_at: string | null;
};

const audience = (tracks: string[]) => (tracks.includes("all") ? ["Everyone"] : tracks.map((t) => trackById(t)?.title ?? t));

/** The latest version of every lesson, with what's live and the last review. */
reviewRouter.get("/review/lessons", requireReviewer, async (_req, res) => {
  const rows = (
    await q<VRow & { live: number | null; review: { decision: string; notes: string | null; at: string; reviewer: string; content_hash: string | null } | null }>(
      `select v.id, v.lesson_id, v.version, v.state, v.module, v.title, v.summary, v.minutes, v.milestone, v.section, v.tracks, v.sort,
              v.content_hash, v.created_at, v.approved_by, v.published_at,
              (select p.version from lesson_versions p where p.lesson_id = v.lesson_id and p.state = 'published') as live,
              (select json_build_object('decision', r.decision, 'notes', r.notes, 'at', r.at, 'reviewer', r.reviewer, 'content_hash', r.content_hash)
                 from content_reviews r join lesson_versions rv on rv.id = r.lesson_version_id
                where rv.lesson_id = v.lesson_id order by r.at desc limit 1) as review
         from lesson_versions v
        where v.version = (select max(version) from lesson_versions x where x.lesson_id = v.lesson_id)
        order by v.milestone, v.sort`,
    )
  ).rows;
  const modules = MODULES.map((m) => ({ id: m.id, code: m.code, title: m.title, blurb: m.blurb, milestone: m.milestone, section: m.section, audience: audience(m.tracks) }));
  res.json({
    modules,
    lessons: rows.map((r) => ({
      id: r.lesson_id,
      version: r.version,
      state: r.state,
      module: r.module,
      title: r.title,
      summary: r.summary,
      minutes: r.minutes,
      audience: audience(r.tracks),
      liveVersion: r.live,
      updatedAt: r.created_at,
      review: r.review ? { ...r.review, current: r.review.content_hash === r.content_hash } : null,
    })),
  });
});

reviewRouter.get("/review/lesson/:id", requireReviewer, async (req, res) => {
  const v = await one<VRow & { objectives: string[]; sources: unknown; body: unknown }>(
    `select * from lesson_versions where lesson_id = $1 order by version desc limit 1`,
    [String(req.params.id)],
  );
  if (!v) throw new HttpError(404, "No such lesson");
  const reviews = (
    await q(
      `select r.decision, r.notes, r.at, r.reviewer, r.content_hash = $2 as current, rv.version
         from content_reviews r join lesson_versions rv on rv.id = r.lesson_version_id
        where rv.lesson_id = $1 order by r.at desc limit 20`,
      [v.lesson_id, v.content_hash],
    )
  ).rows;
  const live = await one<{ version: number; published_at: string; approved_by: string }>("select version, published_at, approved_by from lesson_versions where lesson_id = $1 and state = 'published'", [v.lesson_id]);
  const mod = v.module ? moduleById(v.module) : null;
  // the lesson's neighbours in the review list, for "next lesson"
  const order = (await q<{ lesson_id: string }>("select lesson_id from lesson_versions v where version = (select max(version) from lesson_versions x where x.lesson_id = v.lesson_id) order by milestone, sort")).rows.map((r) => r.lesson_id);
  const i = order.indexOf(v.lesson_id);
  res.json({
    lesson: {
      id: v.lesson_id,
      version: v.version,
      state: v.state,
      hash: v.content_hash,
      title: v.title,
      summary: v.summary,
      minutes: v.minutes,
      objectives: v.objectives,
      sources: v.sources,
      ...(v.body as object),
      module: mod ? { id: mod.id, code: mod.code, title: mod.title } : null,
      sectionKey: sectionKey(v.milestone, v.section),
      where: v.milestone === 0 ? "Foundations" : `Milestone ${v.milestone}`,
      audience: audience(v.tracks),
      prev: i > 0 ? order[i - 1] : null,
      next: i >= 0 && i < order.length - 1 ? order[i + 1] : null,
    },
    live,
    reviews,
  });
});

reviewRouter.post("/review/lesson/:id/decision", requireReviewer, async (req, res) => {
  const b = parse(
    z.object({ version: z.number().int(), hash: z.string().regex(/^[a-f0-9]{64}$/), decision: z.enum(["approve", "changes"]), notes: z.string().max(4000).optional() }),
    req.body,
  );
  const r = req.reviewer!;
  const lessonId = String(req.params.id);
  if (b.decision === "changes" && !b.notes?.trim()) throw new HttpError(400, "Please say what should change.");
  const result = await tx(async (c) => {
    const v = (await c.query("select id, version, state, content_hash from lesson_versions where lesson_id = $1 order by version desc limit 1 for update", [lessonId])).rows[0];
    if (!v) throw new HttpError(404, "No such lesson");
    if (v.version !== b.version || v.content_hash !== b.hash) throw new HttpError(409, "This lesson changed while you were reading it. Please reload it.");
    await c.query("insert into content_reviews (lesson_version_id, reviewer, reviewer_email, area, decision, notes, content_hash) values ($1, $2, $3, 'owner', $4, $5, $6)", [
      v.id,
      r.name,
      r.email,
      b.decision === "approve" ? "approved" : "changes",
      b.notes?.trim() || null,
      v.content_hash,
    ]);
    if (b.decision === "changes") return { state: v.state };
    if (v.state !== "draft" && v.state !== "in_review") throw new HttpError(409, "This version is already approved.");
    if (v.state === "draft") await c.query("update lesson_versions set state = 'in_review' where id = $1", [v.id]);
    await c.query("update lesson_versions set state = 'approved', approved_by = $2, approved_at = now(), change_kind = 'minor' where id = $1", [v.id, `${r.name} <${r.email}>`]);
    await c.query("update lesson_versions set state = 'retired', retired_at = now() where lesson_id = $1 and state = 'published'", [lessonId]);
    await c.query("update lesson_versions set state = 'published', published_at = now() where id = $1", [v.id]);
    return { state: "published" };
  });
  await audit(req, "owner", r.email, b.decision === "approve" ? "lesson_approved_published" : "lesson_changes_requested", lessonId, { version: b.version, notes: b.notes?.trim() || undefined });
  res.json(result);
});
