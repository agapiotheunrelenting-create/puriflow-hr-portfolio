// AI Features: status, connection test, usage and cost, switches.
// The API key itself never leaves the server: the page sees "set" / "not set" and, for
// people who manage settings, only its last 4 characters.
// Who sees the page: people who run the AI (settings, assessments, managing recruitment), and
// Finance read-only for the cost. Interviewers don't.
import { Router } from "express";
import { z } from "zod";
import * as z4 from "zod/v4";
import { AI_FEATURES, AI_PAGE_CAPS, aiEnabled, aiModel, aiSettings, currentHealth, effortFor, estimateCost, NOT_FAILURES, structured, type AiFeature } from "../ai.js";
import { config } from "../config.js";
import { q } from "../db.js";
import { HttpError, parse, rateLimiter } from "../http.js";
import { can, requireCap } from "../auth.js";
import { audit } from "../audit.js";

export const aiRouter = Router();

const viewers = requireCap(...AI_PAGE_CAPS);

/** What the page may show about the key: never the key, at most its last 4 characters. */
export function keyStatus(key: string, showHint: boolean) {
  const k = key.trim();
  if (!k) return { set: false, looksValid: false, hint: null as string | null };
  return { set: true, looksValid: k.length > 20, hint: showHint && k.length > 20 ? `…${k.slice(-4)}` : null };
}

aiRouter.get("/status", viewers, async (req, res) => {
  const features = (Object.keys(AI_FEATURES) as AiFeature[]).map((id) => ({
    id,
    label: AI_FEATURES[id].label,
    effort: effortFor(id),
    defaultEffort: AI_FEATURES[id].effort,
    envVar: `AI_EFFORT_${id.toUpperCase()}`,
  }));
  // Only what is known about the key in use now: a successful call with it, and a service or
  // set-up failure since then (a declined answer or a person pressing Stop is not one).
  const health = currentHealth();
  const lastOkAt = health.lastOkAt;
  const lastError = health.lastError ? { at: health.lastError.at, message: health.lastError.message, feature: health.lastError.feature } : null;
  res.json({
    enabled: aiEnabled(),
    key: keyStatus(config.anthropicKey, can(req.user, "settings")),
    model: aiModel(),
    modelFromEnv: !!(process.env.ANTHROPIC_MODEL ?? "").trim(),
    features,
    lastOkAt,
    lastError,
    settings: await aiSettings(),
    canEdit: can(req.user, "settings"),
    canTest: can(req.user, "settings") || can(req.user, "assess") || can(req.user, "recruit.manage"),
    voice: { keySet: !!config.elevenLabsKey, enabled: aiEnabled() && !!config.elevenLabsKey, listen: !!config.groqKey },
  });
});

const testLimiter = rateLimiter(10, 60 * 60 * 1000);

aiRouter.post("/test", requireCap("settings", "assess", "recruit.manage"), async (req, res) => {
  if (!aiEnabled()) throw new HttpError(503, "AI features are off: ANTHROPIC_API_KEY isn't set (or is incomplete) in Render. Follow the setup guide below.");
  if (!testLimiter(String(req.user!.id))) throw new HttpError(429, "That's a lot of tests in an hour. Please wait a little and try again.");
  const started = Date.now();
  const out = await structured(
    "test",
    z4.object({ ok: z4.boolean(), reply: z4.string() }),
    "This is a connection test from an HR system. Answer with ok set to true and reply set to the single word: connected.",
    [{ type: "text", text: "Connection test." }],
    { effort: "low", maxTokens: 4000, userId: req.user!.id },
  );
  await audit(req, "ai.test", "settings", "ai", { ok: out.ok });
  res.json({ ok: true, model: aiModel(), ms: Date.now() - started, reply: out.reply.slice(0, 40) });
});

aiRouter.put("/settings", requireCap("settings"), async (req, res) => {
  const b = parse(z.object({ autoMarkOnSubmit: z.boolean().optional(), autoReadCvOnApply: z.boolean().optional(), elaraVoice: z.boolean().optional() }), req.body);
  const next = { ...(await aiSettings()), ...b };
  await q("insert into settings (key, value) values ('ai', $1) on conflict (key) do update set value = $1, updated_at = now()", [JSON.stringify(next)]);
  await audit(req, "settings.ai", "settings", "ai", b);
  res.json({ settings: next });
});

/**
 * Usage per feature over the last N days (default 30), with an estimated cost, plus recent errors.
 * A declined answer, a person pressing Stop or a file that can't be read is counted as a call but
 * not as a failure. Who made a failed call is shown only to people who manage settings.
 */
aiRouter.get("/usage", viewers, async (req, res) => {
  const days = Math.min(365, Math.max(1, Number(req.query.days ?? 30) || 30));
  const { rows } = await q<{ feature: string; model: string | null; calls: number; failures: number; input: string; output: string; cache_read: string; cache_write: string }>(
    `select feature, model, count(*)::int as calls,
            count(*) filter (where not ok and coalesce(failure_kind, '') <> all($2::text[]))::int as failures,
            coalesce(sum(input_tokens),0)::bigint as input, coalesce(sum(output_tokens),0)::bigint as output,
            coalesce(sum(cache_read_tokens),0)::bigint as cache_read, coalesce(sum(cache_write_tokens),0)::bigint as cache_write
       from ai_usage where at > now() - make_interval(days => $1) group by feature, model`,
    [days, NOT_FAILURES],
  );
  const byFeature = new Map<string, { feature: string; label: string; calls: number; failures: number; input: number; output: number; cost: number }>();
  for (const r of rows) {
    const label = AI_FEATURES[r.feature as AiFeature]?.label ?? r.feature;
    const f = byFeature.get(r.feature) ?? { feature: r.feature, label, calls: 0, failures: 0, input: 0, output: 0, cost: 0 };
    const t = { input: Number(r.input), output: Number(r.output), cacheRead: Number(r.cache_read), cacheWrite: Number(r.cache_write) };
    f.calls += r.calls;
    f.failures += r.failures;
    // tokens in: everything sent, whether it was read from the cache or not
    f.input += t.input + t.cacheRead + t.cacheWrite;
    f.output += t.output;
    f.cost += estimateCost(r.model ?? aiModel(), t);
    byFeature.set(r.feature, f);
  }
  const features = [...byFeature.values()].sort((a, b) => b.cost - a.cost || b.calls - a.calls);
  const totals = features.reduce((t, f) => ({ calls: t.calls + f.calls, failures: t.failures + f.failures, input: t.input + f.input, output: t.output + f.output, cost: t.cost + f.cost }), {
    calls: 0,
    failures: 0,
    input: 0,
    output: 0,
    cost: 0,
  });
  const { rows: errors } = await q(
    `select a.at, a.feature, a.error, u.name as user_name from ai_usage a left join users u on u.id = a.user_id
      where not a.ok and coalesce(a.failure_kind, '') <> all($2::text[]) and a.at > now() - make_interval(days => $1) order by a.at desc limit 10`,
    [days, NOT_FAILURES],
  );
  const names = can(req.user, "settings");
  res.json({
    days,
    features: features.map((f) => ({ ...f, cost: Math.round(f.cost * 10000) / 10000 })),
    totals: { ...totals, cost: Math.round(totals.cost * 10000) / 10000 },
    errors: errors.map((e) => ({ ...e, user_name: names ? e.user_name : null, label: AI_FEATURES[e.feature as AiFeature]?.label ?? e.feature })),
    showsWho: names,
  });
});
