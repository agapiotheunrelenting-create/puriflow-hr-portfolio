// AI core (Claude). Every call goes through the server: the API key is read from the
// environment, never sent to the browser, never logged. Feature code lives in ./ai/*
// and calls structured() so model, effort, errors and usage are handled in one place.
// Everything the AI produces is a suggestion for a person to confirm.
import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod/v4";
import type { Cap } from "./auth.js";
import { config } from "./config.js";
import { one, q } from "./db.js";
import { HttpError } from "./http.js";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export const AI_FEATURES = {
  cv: { label: "CV reading & analysis", effort: "medium" },
  marking: { label: "Marking suggestions", effort: "medium" },
  evaluation: { label: "Assessment evaluation report", effort: "medium" },
  generation: { label: "Assessment & question generation", effort: "high" },
  advert: { label: "Job adverts", effort: "medium" },
  duties: { label: "Duties & Responsibilities suggestions", effort: "medium" },
  summary: { label: "Candidate summaries & interview questions", effort: "medium" },
  elara: { label: "Elara assistant", effort: "low" },
  signing: { label: "Finding where to sign on documents", effort: "low" },
  test: { label: "Connection test", effort: "low" },
} as const satisfies Record<string, { label: string; effort: Effort }>;
export type AiFeature = keyof typeof AI_FEATURES;

/** Who may open the AI Features page: people who run the AI, and Finance (read-only) for the cost. Not interviewers. */
export const AI_PAGE_CAPS: readonly Cap[] = ["settings", "assess", "recruit.manage", "pay"];

const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

/** Effort for a feature: AI_EFFORT_<FEATURE> overrides the default (e.g. AI_EFFORT_MARKING=high). */
export function effortFor(feature: AiFeature): Effort {
  const v = (process.env[`AI_EFFORT_${feature.toUpperCase()}`] ?? "").trim().toLowerCase() as Effort;
  return EFFORTS.includes(v) ? v : AI_FEATURES[feature].effort;
}

/**
 * US$ per million tokens (Anthropic list prices), used only for the cost estimate on the AI
 * Features page. Cache writes (5-minute) cost 1.25x the input price; cache reads have their own
 * price per model. Haiku's prices are for prompts up to 100K tokens.
 */
export const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};
const CACHE_WRITE = 1.25;

/** Tokens of a call: input is the uncached part; cache reads and writes are counted apart. */
export type Tokens = { input: number; output: number; cacheRead?: number; cacheWrite?: number };

export const estimateCost = (model: string, t: Tokens) => {
  const p = PRICES[model] ?? PRICES["claude-opus-5-5"];
  return (t.input * p.input + (t.cacheWrite ?? 0) * p.input * CACHE_WRITE + (t.cacheRead ?? 0) * p.cacheRead + t.output * p.output) / 1_000_000;
};

type UsageParts = { input_tokens?: number | null; output_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };

/** Tokens of one response, summed over its attempts (a declined attempt before a server-side fallback is billed too). */
export function usageOf(msg: { usage?: (UsageParts & { iterations?: unknown[] | null }) | null } | null | undefined): Required<Tokens> {
  const u = msg?.usage;
  const parts: UsageParts[] = u?.iterations?.length ? (u.iterations as UsageParts[]) : u ? [u] : [];
  const t = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const p of parts) {
    t.input += p.input_tokens ?? 0;
    t.output += p.output_tokens ?? 0;
    t.cacheRead += p.cache_read_input_tokens ?? 0;
    t.cacheWrite += p.cache_creation_input_tokens ?? 0;
  }
  return t;
}

/** The key looks usable (set and plausibly shaped). Whether it actually works is shown by the last call / connection test. */
export const aiEnabled = () => config.anthropicKey.length > 20;
export const aiModel = () => config.anthropicModel;

/** A short fingerprint of the key in use, so health and the client follow a changed key. Kept in memory only, never logged. */
export const keyFingerprint = () => createHash("sha256").update(config.anthropicKey).digest("hex").slice(0, 16);

let client: { fp: string; api: Anthropic } | null = null;
export function anthropic() {
  if (!aiEnabled()) throw new HttpError(503, "AI features are off. An administrator needs to add ANTHROPIC_API_KEY in Render (see AI Features).");
  const fp = keyFingerprint();
  if (client?.fp !== fp) client = { fp, api: new Anthropic({ apiKey: config.anthropicKey, timeout: 120_000, maxRetries: 2 }) };
  return client.api;
}

// ---------------------------------------------------------------- why a call failed, and the key's health

/** Failures that mean the AI service or its set-up has a problem (the key, the account, the network). */
export const SERVICE_FAILURES = ["auth", "permission", "model", "billing", "rate", "network", "timeout", "api"];
/** Of those, the passing ones that are worth trying again by themselves after a short wait. */
export const PASSING_FAILURES = ["rate", "network", "timeout", "api"];
/** Logged, but not failures of the AI: it declined, a person stopped it, or the file itself can't be read. */
export const NOT_FAILURES = ["refused", "cancelled", "document"];

/** An AI problem in words HR can act on, with the kind of failure for the log and the health card. */
export class AiCallError extends HttpError {
  constructor(
    status: number,
    message: string,
    public kind: string,
  ) {
    super(status, message);
    // a set-up problem (key, model access, credit) is fixed only by the Senior Manager or a Director: anyone else is
    // told whom to ask, not to change settings in Render they can't reach
    if (SETUP_KINDS.has(kind)) this.forStaff = "The AI isn't available right now. Ask the Senior Manager or a Director to check AI features.";
  }
}
const SETUP_KINDS = new Set(["auth", "permission", "model", "billing"]);

/**
 * The key's health for the AI Features status card, for the key in use now: "the key works" only
 * after a call with this key succeeded, and "the last call failed" only for a service or set-up
 * problem since then. Kept in memory, so a restart (a new or fixed key) starts afresh.
 */
export const aiHealth: { lastOkAt: string | null; lastError: { at: string; message: string; kind: string; feature: string | null } | null } = {
  lastOkAt: null,
  lastError: null,
};
let healthKey = "";
export function currentHealth() {
  const fp = keyFingerprint();
  if (fp !== healthKey) {
    healthKey = fp;
    aiHealth.lastOkAt = null;
    aiHealth.lastError = null;
  }
  return aiHealth;
}

/** A call with the current key succeeded: the key works, and an earlier failure is over. */
export function noteAiOk() {
  const h = currentHealth();
  h.lastOkAt = new Date().toISOString();
  h.lastError = null;
}

/** A failed call: remembered for the status card only when the service or its set-up is at fault. */
function noteAiFailure(kind: string, message: string, feature: AiFeature | null) {
  if (SERVICE_FAILURES.includes(kind)) currentHealth().lastError = { at: new Date().toISOString(), message, kind, feature: feature ? AI_FEATURES[feature].label : null };
}

export const aiFailure = (status: number, kind: string, message: string) => new AiCallError(status, message, kind);

/** The kind of failure behind an error (for ai_usage.failure_kind). */
export const failureKind = (e: unknown) => (e instanceof AiCallError ? e.kind : e instanceof HttpError ? `http_${e.status}` : "unknown");

export async function logUsage(row: {
  feature: AiFeature;
  model?: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  ok: boolean;
  error?: string | null;
  kind?: string | null;
  userId?: number | null;
}) {
  if (!row.ok) noteAiFailure(row.kind ?? "unknown", row.error ?? "", row.feature);
  try {
    await q(
      `insert into ai_usage (feature, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, ok, error, failure_kind, user_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        row.feature,
        row.model ?? config.anthropicModel,
        row.input ?? 0,
        row.output ?? 0,
        row.cacheRead ?? 0,
        row.cacheWrite ?? 0,
        row.ok,
        row.error ?? null,
        row.ok ? null : (row.kind ?? "unknown"),
        row.userId ?? null,
      ],
    );
  } catch (e) {
    console.warn("ai_usage insert failed", (e as Error).message);
  }
}

/** Why Anthropic refused a request, in words HR can act on: almost always the file it was given. */
export function refusedBecause(m: string): string {
  if (/password|encrypt/i.test(m)) return "This PDF is password-protected, so the AI can't open it. Save it without a password (or print it to PDF), then upload it again.";
  if (/image/i.test(m) && /exceed|too large|maximum|dimension/i.test(m)) return "This photo is too large for the AI to read. Upload it again, or upload the CV as a PDF.";
  if (/page/i.test(m) && /exceed|maximum|limit|too many/i.test(m)) return "This PDF has more pages than the AI can read (100 at most).";
  if (/pdf|document/i.test(m)) return "The AI couldn't open this PDF. It may be damaged or protected: save it again as a PDF (or print it to PDF), then upload it again.";
  return "The AI refused this request. The reason is in the server log (Render → Logs, search for “request refused”).";
}

/** Turn any SDK error into a message HR can act on. Never includes the key or request content. */
export function aiError(e: unknown): HttpError {
  if (e instanceof HttpError) return e;
  const fail = aiFailure;
  if (e instanceof Anthropic.AuthenticationError) return fail(502, "auth", "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in Render (no spaces, the whole key).");
  if (e instanceof Anthropic.PermissionDeniedError) return fail(502, "permission", "This Anthropic key isn't allowed to use the model. Check the key's workspace and model access in the Anthropic Console.");
  if (e instanceof Anthropic.NotFoundError) return fail(502, "model", `The AI model "${config.anthropicModel}" wasn't found. Check ANTHROPIC_MODEL in Render, or remove it to use the default.`);
  if (e instanceof Anthropic.RateLimitError) return fail(429, "rate", "The AI is busy or the monthly spend limit was reached. Try again in a minute, or check limits in the Anthropic Console.");
  if (e instanceof Anthropic.APIUserAbortError) return fail(499, "cancelled", "Stopped.");
  if (e instanceof Anthropic.APIConnectionTimeoutError) return fail(504, "timeout", "The AI took too long to answer. Please try again.");
  if (e instanceof Anthropic.APIConnectionError) return fail(502, "network", "Couldn't reach the AI service. Please try again shortly.");
  if (e instanceof Anthropic.BadRequestError) {
    const m = String((e as Error).message ?? "");
    if (/credit|billing|balance/i.test(m)) return fail(402, "billing", "The Anthropic account is out of credit. Add credit under Billing in the Anthropic Console.");
    // Anthropic's reason, for the log (it names the problem, never the file's content or the key)
    console.warn("[ai] request refused:", m.slice(0, 400));
    return fail(502, "request", refusedBecause(m));
  }
  if (e instanceof Anthropic.APIError) return fail(502, "api", `The AI service returned an error (${e.status ?? "no status"}). Please try again.`);
  // Logged for the developer: the SDK's message, never the request content or the key.
  console.error("AI call failed:", String((e as Error)?.message ?? e).slice(0, 500));
  if (e instanceof Anthropic.AnthropicError && /parse structured output/i.test(String((e as Error).message)))
    return fail(502, "format", "The AI's answer wasn't in the expected format. Please try again.");
  return fail(500, "unknown", "Something went wrong talking to the AI. Please try again.");
}

// ---------------------------------------------------------------- one structured call

export type CallOpts = {
  effort?: Effort;
  maxTokens?: number;
  userId?: number | null;
  ref?: string;
  /** false: ask for the answer as plain JSON and check it here, for an answer form too large for Anthropic to enforce */
  strict?: boolean;
};

/**
 * How long a call may take. Calls are streamed, so the SDK's timeout only covers the wait for the
 * answer to start (and only a request that never started is sent again); the whole answer has its
 * own limit, longer for the features that write a lot, which are also retried at most once.
 */
export const callLimits = {
  startMs: 60_000,
  totalMs: 5 * 60_000,
  long: { generation: 15 * 60_000, evaluation: 10 * 60_000, cv: 8 * 60_000 } as Partial<Record<AiFeature, number>>,
};

/**
 * Answer forms Anthropic wouldn't compile ("the compiled grammar is too large", too many fields that may be null):
 * from then on that feature asks for plain JSON instead, checked here (the owner, 15 Oct 2026: every CV was refused).
 */
const looseFeatures = new Set<AiFeature>();
const formTooLarge = (e: unknown) =>
  e instanceof Anthropic.BadRequestError && /grammar|too complex|union types|optional param|too many (?:strict|parameters)/i.test(String((e as Error).message ?? ""));

/** The JSON in an answer written as text: the first object, with any ```json fence around it ignored. */
export function jsonIn(text: string): unknown {
  const t = text.replace(/```(?:json)?/gi, "");
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("no JSON object in the answer");
  return JSON.parse(t.slice(a, b + 1));
}

const firstIssue = (e: z.ZodError) => {
  const i = e.issues[0];
  return i ? `${i.path.join(".") || "the answer"}: ${i.message}` : "it didn't match the form";
};

/** For tests: answer with this instead of Anthropic (null puts Anthropic back). */
let fakeApi: Pick<Anthropic, "beta"> | null = null;
export const _useAiForTests = (api: Pick<Anthropic, "beta"> | null) => {
  fakeApi = api;
};

/** One structured call: JSON out (validated by zod), server-side model fallback on, streamed, usage recorded. */
export async function structured<T extends z.ZodType>(
  feature: AiFeature,
  schema: T,
  system: string,
  content: Anthropic.Beta.Messages.BetaContentBlockParam[],
  opts: CallOpts = {},
): Promise<z.infer<T>> {
  const model = config.anthropicModel;
  const long = callLimits.long[feature];
  const api = fakeApi ?? anthropic(); // throws "AI is off" before anything is sent or logged
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), long ?? callLimits.totalMs);
  // the latest state of the answer, so a call that fails part-way still logs the tokens it was billed for
  let seen: Anthropic.Beta.Messages.BetaMessage | undefined;
  const billed: Required<Tokens>[] = [];
  let outcome: { ok: true; value: z.infer<T> } | { ok: false; err: HttpError } | undefined;

  const send = async (strict: boolean, messages: Anthropic.Beta.Messages.BetaMessageParam[]) => {
    seen = undefined;
    const stream = api.beta.messages.stream(
      {
        model,
        max_tokens: opts.maxTokens ?? 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: strict ? system : `${system}\n\n${jsonOnly(schema)}`,
        output_config: strict ? { effort: opts.effort ?? effortFor(feature), format: betaZodOutputFormat(schema) } : { effort: opts.effort ?? effortFor(feature) },
        messages,
      },
      { signal: limit.signal, timeout: callLimits.startMs, maxRetries: long ? 1 : 2 },
    );
    stream.on("streamEvent", (_e, snapshot) => (seen = snapshot));
    try {
      const res = await stream.finalMessage();
      seen = res;
      return res;
    } finally {
      if (seen) billed.push(usageOf(seen));
    }
  };

  /** What went wrong with an answer that came back, or null when it's usable. */
  const unusable = (res: Anthropic.Beta.Messages.BetaMessage): HttpError | null => {
    if (res.stop_reason === "refusal") return aiFailure(422, "refused", "The AI declined this request. Please do this step yourself.");
    if (res.stop_reason === "max_tokens") return aiFailure(502, "cut_short", "The AI's answer was cut short. Please try again.");
    return null;
  };

  try {
    let strict = opts.strict !== false && !looseFeatures.has(feature);
    const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [{ role: "user", content }];
    if (strict) {
      try {
        const res = await send(true, messages);
        const bad = unusable(res);
        if (bad) outcome = { ok: false, err: bad };
        else if (!res.parsed_output) outcome = { ok: false, err: aiFailure(502, "format", "The AI's answer could not be read. Please try again.") };
        else outcome = { ok: true, value: res.parsed_output as z.infer<T> };
      } catch (e) {
        if (!formTooLarge(e)) throw e;
        // refused before anything was written, so nothing was billed: ask again for plain JSON
        console.warn(`[ai] ${feature}: the answer form is too large for Anthropic to enforce; asking for JSON instead`);
        looseFeatures.add(feature);
        strict = false;
      }
    }
    if (!strict) {
      // plain JSON, checked here; one more try with the reason when it doesn't fit
      for (let round = 0; round < 2 && !outcome; round++) {
        const res = await send(false, messages);
        const bad = unusable(res);
        if (bad) {
          outcome = { ok: false, err: bad };
          break;
        }
        const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
        let problem: string;
        try {
          const parsed = schema.safeParse(jsonIn(text));
          if (parsed.success) {
            outcome = { ok: true, value: parsed.data };
            break;
          }
          problem = firstIssue(parsed.error);
        } catch (e) {
          problem = (e as Error).message;
        }
        if (round === 1) outcome = { ok: false, err: aiFailure(502, "format", "The AI's answer could not be read. Please try again.") };
        else {
          messages.push({ role: "assistant", content: text || "{}" });
          messages.push({ role: "user", content: `That answer didn't fit the form (${problem}). Send the whole corrected JSON object only.` });
        }
      }
    }
  } catch (e) {
    if (limit.signal.aborted) outcome = { ok: false, err: aiFailure(504, "slow", "The AI took too long over this one. Please try again, or try a smaller request.") };
    else if (seen?.stop_reason === "max_tokens") outcome = { ok: false, err: aiFailure(502, "cut_short", "The AI's answer was cut short. Please try again.") };
    else outcome = { ok: false, err: aiError(e) };
  } finally {
    clearTimeout(timer);
  }
  const result = outcome ?? { ok: false as const, err: aiFailure(502, "format", "The AI's answer could not be read. Please try again.") };
  const kind = result.ok ? null : failureKind(result.err);
  const tokens = billed.reduce(
    (t, u) => ({ input: t.input + u.input, output: t.output + u.output, cacheRead: t.cacheRead + u.cacheRead, cacheWrite: t.cacheWrite + u.cacheWrite }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  );
  await logUsage({
    feature,
    model: seen?.model ?? model,
    ...tokens,
    ok: result.ok,
    error: result.ok ? null : result.err.message,
    kind,
    userId: opts.userId,
  });
  // Anthropic answered (even if it declined or the answer was unusable), so the key works.
  if (billed.length && !SERVICE_FAILURES.includes(kind ?? "")) noteAiOk();
  if (!result.ok) throw result.err;
  return result.value;
}

/** The instruction for an answer as plain JSON: the form, as a JSON Schema. */
function jsonOnly(schema: z.ZodType): string {
  const form = JSON.stringify(z.toJSONSchema(schema, { unrepresentable: "any" }));
  return `Answer with one JSON object and nothing else (no explanation, no code fence). It must match this JSON Schema exactly, with every property present:\n${form}`;
}

/** Switches HR controls in Settings → AI Features (stored in settings.ai). */
export type AiSettings = { autoMarkOnSubmit: boolean; autoReadCvOnApply: boolean; elaraVoice: boolean };
export async function aiSettings(): Promise<AiSettings> {
  const r = await one<{ value: Partial<AiSettings> }>("select value from settings where key = 'ai'");
  return { autoMarkOnSubmit: true, autoReadCvOnApply: true, elaraVoice: true, ...(r?.value ?? {}) };
}
