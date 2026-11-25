import { Router } from "express";
import { z } from "zod";
import { trackById } from "../../../../shared/academy.js";
import { parse } from "../../../../server/src/http.js";
import { requireLearner } from "../auth.js";
import { audit } from "../audit.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { trackMap } from "../progress.js";
import { CONFIDENTIALITY } from "../../../../shared/confidentiality.js";
import { THEME_IDS } from "../../../../shared/academy-themes.js";
import { AVATAR_IDS, DEFAULT_AVATAR } from "../../../../shared/academy-avatars.js";
import { requireUndertaking, signedAt } from "./confidentiality.js";

export const meRouter = Router();

const THEME_CHOICES = [...THEME_IDS, "auto"] as const;

meRouter.get("/me", async (req, res) => {
  const l = req.learner;
  if (!l) return void res.json({ learner: null });
  const t = trackById(l.track);
  const c = await one<{ pct: number | null; at: string | null }>("select competence_pct as pct, competence_at as at from learners where id = $1", [l.id]);
  res.json({
    learner: {
      academyNumber: l.academy_number,
      displayName: l.display_name,
      firstName: l.display_name.split(/\s+/)[0],
      username: l.username,
      branch: l.branch,
      avatar: l.avatar && AVATAR_IDS.includes(l.avatar) ? l.avatar : DEFAULT_AVATAR,
      avatarChosen: !!l.avatar,
      theme: l.theme && (THEME_CHOICES as readonly string[]).includes(l.theme) ? l.theme : null,
      onboarding: l.onboarding,
      track: { id: l.track, title: t?.title ?? l.track, short: t?.short ?? "" },
      confidentiality: { version: CONFIDENTIALITY.version, signedAt: await signedAt(l.id) },
      // their latest knowledge check, as HR marked it (null until the first)
      competence: c && c.pct !== null ? { pct: c.pct, at: c.at } : null,
    },
    hrUrl: config.hrUrl || null,
    // the page signs out after this long without activity (the Puriflow Ops rule)
    idleMinutes: config.idleMinutes,
  });
});

meRouter.put("/me/profile", requireLearner, async (req, res) => {
  // the avatar, the theme, or both
  const b = parse(
    z.object({ avatar: z.enum(AVATAR_IDS).optional(), theme: z.enum(THEME_CHOICES).optional() }).refine((v) => v.avatar !== undefined || v.theme !== undefined),
    req.body,
  );
  if (b.avatar !== undefined) await q("update learners set avatar = $2, updated_at = now() where id = $1", [req.learner!.id, b.avatar]);
  if (b.theme !== undefined) await q("update learners set theme = $2, updated_at = now() where id = $1", [req.learner!.id, b.theme]);
  res.json({ ok: true });
});

meRouter.post("/me/onboarding", requireLearner, async (req, res) => {
  const b = parse(z.object({ state: z.enum(["done", "skipped"]) }), req.body);
  // "done" is kept once reached; skipping later (a replay) doesn't undo it
  await q(
    "update learners set onboarding = case when onboarding = 'done' then 'done' else $2 end, onboarded_at = coalesce(onboarded_at, now()), updated_at = now() where id = $1",
    [req.learner!.id, b.state],
  );
  await audit(req, "learner", req.learner!.username, `onboarding_${b.state}`, req.learner!.academy_number);
  res.json({ ok: true });
});

meRouter.get("/learn/track", requireLearner, requireUndertaking, async (req, res) => {
  res.json(await trackMap(req.learner!.id, req.learner!.track));
});
