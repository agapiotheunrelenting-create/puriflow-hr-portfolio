// Public endpoints used by candidates while taking a test. A candidate is identified by a per-attempt token issued
// when they start (or resume) with their access code. One window holds the test at a time, on the device it was
// started on (the owner, 19 Oct 2026): a second window is turned away while the first is open, and the test moves to
// another device only when HR allows it.
import { Router, type Request, type Response } from "express";
import type pg from "pg";
import { z } from "zod";
import { one, q, tx } from "../db.js";
import { normaliseCode, randomToken, sha256 } from "../crypto.js";
import { HttpError, parse } from "../http.js";
import { readCookie } from "../auth.js";
import { config } from "../config.js";
import type { Paper } from "../../../shared/assess.js";
import { drawPaper, candidateView, fromShown, paperFromQuestionIds, toShown } from "../assess/paper.js";
import { finalize, LATE_SAVE_HOURS, loadAnswers, submitReason, type AttemptRow } from "../assess/attempts.js";
import { audit } from "../audit.js";
import { moveStage } from "../pipeline.js";

export const testRouter = Router();

// Guessing codes is what needs slowing down, so only codes that don't exist count; a room of candidates writing on site
// shares one IP address and must not lock each other out.
const WRONG_CODE_LIMIT = 12;
const WRONG_CODE_WINDOW_MS = 10 * 60 * 1000;
const wrongCodes = new Map<string, number[]>();
const recentWrong = (ip: string) => (wrongCodes.get(ip) ?? []).filter((t) => Date.now() - t < WRONG_CODE_WINDOW_MS);
function checkGuessing(req: Request) {
  if (recentWrong(req.ip ?? "?").length >= WRONG_CODE_LIMIT) throw new HttpError(429, "Too many attempts. Wait a few minutes and try again.");
}
function wrongCode(req: Request, message: string): never {
  const ip = req.ip ?? "?";
  wrongCodes.set(ip, [...recentWrong(ip), Date.now()]);
  if (wrongCodes.size > 5000) for (const [k] of wrongCodes) if (!recentWrong(k).length) wrongCodes.delete(k);
  throw new HttpError(404, message);
}
const GRACE_MS = 30_000; // network grace for the last save
const DOUBLE_START_MS = 20_000; // a second "start" this soon, before the first window has used the test, is a double click
/** The window holding the test speaks every 10 seconds (and says so when it closes); quiet this long, it has gone. */
export const ALIVE_MS = 60_000;
/** A second window this soon after one already turned away is the same incident. */
const BLOCK_REPEAT_MS = 60_000;
/** Leaving the test: one warning each time (the page sends one per time away). */
const STRIKES = new Set(["fullscreen_exit", "tab_hidden", "window_blur", "typing_burst"]);
const INFO = new Set(["online", "offline", "focus_return", "fullscreen_enter", "away_blip"]);

// ---------------------------------------------------------------- the device and the window

const DEVICE_COOKIE = "phr_tdev";

/** This browser's id (a cookie kept for the test pages only), as stored: hashed. */
function deviceOf(req: Request, res: Response) {
  let id = readCookie(req, DEVICE_COOKIE);
  if (!id || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
    id = randomToken(16);
    res.cookie(DEVICE_COOKIE, id, { httpOnly: true, sameSite: "lax", secure: config.isProd, path: "/api/test", maxAge: 90 * 24 * 3600_000 });
  }
  return sha256(id).slice(0, 32);
}

type Who = { ip: string | undefined; ua: string; dev: string };
const whoIs = (req: Request, dev: string): Who => ({ ip: req.ip, ua: String(req.headers["user-agent"] ?? "").slice(0, 200), dev: dev.slice(0, 8) });

/** The window holding the test has spoken recently. */
function holderAlive(a: AttemptRow) {
  // tests started before this rule: the last time the page spoke
  const seen = a.token_seen_at ?? (a.token_issued_at ? null : a.last_seen_at);
  return !!seen && Date.now() - new Date(seen).getTime() < ALIVE_MS;
}

/** Why this browser can't open a running test now: another device (until HR allows it), or a second window. */
export function blockFor(a: AttemptRow, dev: string): "window" | "device" | null {
  if (a.status !== "in_progress") return null;
  if (a.device_hash && a.device_hash !== dev) return a.device_allowed_until && new Date(a.device_allowed_until).getTime() > Date.now() ? null : "device";
  return holderAlive(a) ? "window" : null;
}

/** One more second window, or one more other device, turned away: the first of each is a note, each after that a warning. */
async function countBlocked(c: pg.PoolClient, id: number, kind: "second_window" | "other_device") {
  const before = (
    await c.query<{ n: number }>(
      `select count(*)::int as n from attempt_events
        where attempt_id = $1 and kind = $2 and not (detail ? 'pending') and coalesce(detail->>'counted', 'true') <> 'false'`,
      [id, kind],
    )
  ).rows[0]!.n;
  const strike = before >= 1;
  const r = (
    await c.query<{ violation_count: number }>(
      `update attempts set blocked_count = blocked_count + 1, violation_count = violation_count + $2,
              last_strike_kind = case when $2 > 0 then $3 else last_strike_kind end
        where id = $1 returning violation_count`,
      [id, strike ? 1 : 0, kind],
    )
  ).rows[0]!;
  return { strike, violations: r.violation_count };
}

/** Record a window turned away (the row is locked). Each window and each other device is recorded once. */
async function turnAway(c: pg.PoolClient, a: AttemptRow, block: "window" | "device", who: Who, win: string) {
  const kind = block === "window" ? "second_window" : "other_device";
  const seen = await c.query(
    `select 1 from attempt_events
      where attempt_id = $1 and kind = $2
        and (detail->>'w' = $3 or ($2 = 'other_device' and detail->>'dev' = $4) or ($2 = 'second_window' and at > now() - make_interval(secs => $5)))
      limit 1`,
    [a.id, kind, win, who.dev, BLOCK_REPEAT_MS / 1000],
  );
  if (seen.rowCount) return { violations: a.violation_count };
  if (block === "window") {
    // counted once the first window shows it is still open: a browser that crashed a moment ago isn't a second window
    await c.query("insert into attempt_events (attempt_id, kind, severity, detail) values ($1,'second_window','info',$2)", [a.id, JSON.stringify({ ...who, w: win, pending: true })]);
    await c.query("update attempts set block_pending_at = coalesce(block_pending_at, now()) where id = $1", [a.id]);
    return { violations: a.violation_count };
  }
  const n = await countBlocked(c, a.id, kind);
  await c.query("insert into attempt_events (attempt_id, kind, severity, detail) values ($1,$2,$3,$4)", [
    a.id,
    kind,
    n.strike ? "major" : "minor",
    JSON.stringify({ ...who, w: win, ...(n.strike ? {} : { first: true }) }),
  ]);
  return { violations: n.violations };
}

/** The first window spoke after a second one was turned away: it really was open, so the second one counts now. */
async function confirmPending(id: number) {
  return tx(async (c) => {
    const a = (await c.query<AttemptRow>("select * from attempts where id = $1 for update", [id])).rows[0];
    if (!a?.block_pending_at || a.status !== "in_progress") return null;
    const pend = (await c.query<{ id: number }>("select id from attempt_events where attempt_id = $1 and kind = 'second_window' and detail ? 'pending' order by at", [id])).rows;
    let violations = a.violation_count;
    for (const e of pend) {
      const n = await countBlocked(c, id, "second_window");
      violations = n.violations;
      await c.query("update attempt_events set severity = $2, detail = (detail - 'pending') || $3::jsonb where id = $1", [
        e.id,
        n.strike ? "major" : "minor",
        JSON.stringify(n.strike ? {} : { first: true }),
      ]);
    }
    await c.query("update attempts set block_pending_at = null where id = $1", [id]);
    return { violations, max: a.blueprint.maxViolations };
  });
}

type CodeRow = AttemptRow & {
  template_id: number | null;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  details: Record<string, unknown>;
  role_title: string;
  role_slug: string;
};

async function attemptByCode(rawCode: string) {
  const code = normaliseCode(rawCode);
  const a = await one<CodeRow>(
    `select a.*, c.first_name, c.last_name, c.email, c.phone, c.details, r.title as role_title, r.slug as role_slug
       from attempts a join candidates c on c.id = a.candidate_id join job_roles r on r.id = a.role_id
      where a.code = $1`,
    [code],
  );
  return a;
}

async function attemptByToken(req: Request) {
  const token = String(req.headers["x-test-token"] ?? "");
  if (!token) throw new HttpError(401, "Your test session has ended. Re-enter your access code to continue.");
  const a = await one<AttemptRow & { first_name: string; last_name: string; role_title: string }>(
    `select a.*, c.first_name, c.last_name, r.title as role_title
       from attempts a join candidates c on c.id = a.candidate_id join job_roles r on r.id = a.role_id
      where a.access_token_hash = $1`,
    [sha256(token)],
  );
  if (!a) throw new HttpError(401, "This test continues in another window.");
  return a;
}

type Live = { cur?: number; away?: boolean; fs?: boolean };

/** The window holding the test: it has spoken (so it is open), with where the candidate is when it says. */
async function holder(req: Request, res: Response, live?: Live) {
  const a = await attemptByToken(req);
  if (a.status !== "in_progress") return a;
  const dev = deviceOf(req, res);
  await q(
    `update attempts set token_seen_at = now(), last_seen_at = now(), device_hash = coalesce(device_hash, $2)${live ? ", live = $3" : ""} where id = $1`,
    live ? [a.id, dev, JSON.stringify({ ...live, at: new Date().toISOString() })] : [a.id, dev],
  );
  if (!a.block_pending_at) return a;
  const r = await confirmPending(a.id);
  if (r && r.violations >= r.max) await finalize(a.id, "violations");
  return attemptByToken(req);
}

function statusMessage(status: string) {
  switch (status) {
    case "submitted":
      return "This assessment has already been submitted, so it can't be opened again. Thank you. Puriflow will be in touch about the next step.";
    case "expired":
      return "This code has expired. If you would still like to write the assessment, please contact Puriflow and they can send you a new code.";
    case "cancelled":
      return "This code has been cancelled. Please contact Puriflow if you think this is a mistake.";
    default:
      return null;
  }
}

const isExpired = (a: { status: string; expires_at: string | null }) => a.status === "issued" && !!a.expires_at && new Date(a.expires_at) < new Date();

/** The paper for an attempt: an approved template's questions when it was issued from one, otherwise drawn for the role. */
async function paperFor(a: CodeRow): Promise<Paper> {
  if (a.template_id) {
    const t = await one<{ question_ids: number[] }>("select question_ids from assessment_templates where id = $1", [a.template_id]);
    if (t?.question_ids?.length) return paperFromQuestionIds(t.question_ids, a.blueprint, a.seed, a.duration_min);
  }
  return drawPaper(a.role_slug, a.blueprint, a.seed);
}

/** Sections as the candidate will get them (a template sets its own counts). */
async function sectionsFor(a: CodeRow) {
  if (a.paper) return a.paper.sections;
  // a template sets its own counts and times (the same paper the candidate will get)
  if (a.template_id) {
    const p = await paperFor(a);
    if (p.items.length) return p.sections;
  }
  return a.blueprint.sections.filter((s) => s.count > 0);
}

// Step 1: check the code and show who it belongs to. A running test that can't be opened here (another window has it,
// or it was started on another device) says so, with no personal details. The window turned away checks back with
// `probe` while it waits; that is never recorded again.
testRouter.post("/lookup", async (req, res) => {
  checkGuessing(req);
  const { code, win, probe } = parse(
    z.object({ code: z.string().min(4).max(20), win: z.string().max(40).optional(), probe: z.boolean().optional() }),
    req.body,
  );
  const a = await attemptByCode(code);
  if (!a) wrongCode(req, "That access code was not found. Check it and try again.");
  if (isExpired(a)) {
    await q("update attempts set status = 'expired' where id = $1 and status = 'issued'", [a.id]);
    a.status = "expired";
  }
  const msg = statusMessage(a.status);
  if (msg) throw new HttpError(410, msg);
  const dev = deviceOf(req, res);
  const base = {
    status: a.status,
    mode: a.mode,
    role: a.role_title,
    durationMin: a.duration_min,
    sections: (await sectionsFor(a)).map((s) => ({ title: s.title, count: s.count, suggestedMin: s.suggestedMin })),
    maxViolations: a.blueprint.maxViolations,
  };
  if (blockFor(a, dev)) {
    let block: "window" | "device" | null = blockFor(a, dev);
    if (!probe) {
      const who = whoIs(req, dev);
      const r = await tx(async (c) => {
        const cur = (await c.query<AttemptRow>("select * from attempts where id = $1 for update", [a.id])).rows[0]!;
        block = blockFor(cur, dev);
        return block ? turnAway(c, cur, block, who, win || sha256(`${who.ip}|${who.ua}`).slice(0, 12)) : null;
      });
      if (r && r.violations >= a.blueprint.maxViolations && (await finalize(a.id, "violations"))) throw new HttpError(410, statusMessage("submitted")!);
    }
    if (block) return res.json({ ...base, blocked: block });
  }
  const allowed = a.status === "in_progress" && !!a.device_hash && a.device_hash !== dev;
  res.json({
    ...base,
    blocked: null,
    ...(allowed ? { allowed: true } : {}),
    candidate: {
      firstName: a.first_name,
      lastName: a.last_name,
      email: a.email ?? "",
      phone: a.phone ?? "",
      details: lookupDetails(a.details),
    },
  });
});

/** Only what the details step fills in: never HR's own fields (the AI's CV summary and the like). */
export function lookupDetails(details: Record<string, unknown> | null | undefined) {
  const d = details ?? {};
  const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
  return { yearsExperience: text(d.yearsExperience), currentEmployer: text(d.currentEmployer), qualification: text(d.qualification) };
}

const detailsSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().max(160).optional().default(""),
  phone: z.string().trim().min(6).max(40),
  // no ID number on the test page (the owner, 15 Oct 2026): HR records it, if needed, on the candidate
  yearsExperience: z.string().trim().max(10).optional().default(""),
  currentEmployer: z.string().trim().max(160).optional().default(""),
  qualification: z.string().trim().max(200).optional().default(""),
});

// Step 2: confirm details, accept the rules and start (or resume) the clock.
testRouter.post("/begin", async (req, res) => {
  checkGuessing(req);
  const body = parse(
    z.object({
      code: z.string().min(4).max(20),
      details: detailsSchema,
      consent: z.literal(true),
      client: z.record(z.string(), z.unknown()).optional(),
      win: z.string().max(40).optional(),
    }),
    req.body,
  );
  const a = await attemptByCode(body.code);
  if (!a) wrongCode(req, "That access code was not found.");
  if (isExpired(a)) {
    await q("update attempts set status = 'expired' where id = $1 and status = 'issued'", [a.id]);
    throw new HttpError(410, statusMessage("expired")!);
  }
  const msg = statusMessage(a.status);
  if (msg) throw new HttpError(410, msg);
  if (a.status === "in_progress" && a.deadline_at && Date.now() > new Date(a.deadline_at).getTime() + GRACE_MS) {
    await finalize(a.id, "time");
    throw new HttpError(410, "The time for this test has run out and it has been submitted.");
  }

  const token = randomToken();
  let paper = a.paper;
  if (!paper) paper = await paperFor(a);
  if (!paper.items.length) throw new HttpError(503, "This test is not ready yet. Please tell the person who gave you the code.");

  const d = body.details;
  const dev = deviceOf(req, res);
  const who = whoIs(req, dev);
  const win = body.win || sha256(`${who.ip}|${who.ua}`).slice(0, 12);
  const client = JSON.stringify({ ...(body.client ?? {}), ip: req.ip });
  type Outcome =
    | { kind: "closed"; status: string }
    | { kind: "blocked"; block: "window" | "device"; violations: number }
    | { kind: "started" }
    | { kind: "resumed"; violations: number; how: "double" | "moved" | "reopened" };
  // The row lock makes two "start" clicks (or two browsers) take turns: the second one finds the test running.
  const outcome = await tx(async (c): Promise<Outcome> => {
    const cur = (await c.query<AttemptRow>("select * from attempts where id = $1 for update", [a.id])).rows[0];
    if (!cur || (cur.status !== "issued" && cur.status !== "in_progress")) return { kind: "closed", status: cur?.status ?? "cancelled" };
    if (isExpired(cur)) {
      await c.query("update attempts set status = 'expired' where id = $1", [a.id]);
      return { kind: "closed", status: "expired" };
    }
    // a window turned away changes nothing, the candidate's details included
    const block = blockFor(cur, dev);
    if (block) return { kind: "blocked", block, violations: (await turnAway(c, cur, block, who, win)).violations };
    await c.query(
      `update candidates set first_name = $2, last_name = $3, email = nullif($4,''), phone = $5,
              details = details || $6::jsonb,
              consent_at = coalesce(consent_at, now()), updated_at = now()
        where id = $1`,
      [
        a.candidate_id,
        d.firstName,
        d.lastName,
        d.email,
        d.phone,
        JSON.stringify({ yearsExperience: d.yearsExperience, currentEmployer: d.currentEmployer, qualification: d.qualification }),
      ],
    );
    if (cur.status === "issued") {
      await c.query(
        `update attempts set status = 'in_progress', started_at = now(), sent_at = coalesce(sent_at, now()),
                deadline_at = now() + make_interval(mins => duration_min),
                paper = $2, access_token_hash = $3, last_seen_at = now(), client_info = $4,
                device_hash = $5, token_issued_at = now(), token_seen_at = null
          where id = $1`,
        [a.id, JSON.stringify(paper), sha256(token), client, dev],
      );
      await c.query("insert into attempt_events (attempt_id, kind, severity, detail) values ($1,'started','info',$2)", [a.id, JSON.stringify(who)]);
      await moveStage(a.candidate_id, "assessment_in_progress", { automatic: true, client: c, note: `Assessment #${a.id} started` });
      return { kind: "started" };
    }
    // Here the window that had the test has gone quiet (closed, crashed, offline), or HR let the test move device.
    const moved = !!cur.device_hash && cur.device_hash !== dev;
    const issued = cur.token_issued_at ?? cur.started_at;
    const double = !moved && !cur.token_seen_at && !!issued && Date.now() - new Date(issued).getTime() < DOUBLE_START_MS;
    await c.query(
      `update attempts set access_token_hash = $2, token_issued_at = now(), token_seen_at = null, last_seen_at = now(), client_info = $3,
              device_hash = $4, device_allowed_until = case when $5 then null else device_allowed_until end, block_pending_at = null
        where id = $1`,
      [a.id, sha256(token), client, dev, moved],
    );
    // a window turned away while the first one was in fact gone was never a second window
    await c.query(
      `update attempt_events set detail = (detail - 'pending') || '{"counted": false}'::jsonb
        where attempt_id = $1 and kind = 'second_window' and detail ? 'pending'`,
      [a.id],
    );
    if (moved) {
      await c.query("insert into attempt_events (attempt_id, kind, severity, detail) values ($1,'device_moved','info',$2)", [a.id, JSON.stringify(who)]);
      return { kind: "resumed", violations: cur.violation_count, how: "moved" };
    }
    if (double) {
      // a double click or a retried request: recorded, but not held against the candidate
      await c.query("insert into attempt_events (attempt_id, kind, severity, detail) values ($1,'double_start','info',$2)", [a.id, JSON.stringify(who)]);
      return { kind: "resumed", violations: cur.violation_count, how: "double" };
    }
    await c.query("insert into attempt_events (attempt_id, kind, severity, detail) values ($1,'resumed','major',$2)", [a.id, JSON.stringify(who)]);
    const v = await c.query<{ violation_count: number }>(
      "update attempts set violation_count = violation_count + 1, last_strike_kind = 'resumed' where id = $1 returning violation_count",
      [a.id],
    );
    return { kind: "resumed", violations: v.rows[0]!.violation_count, how: "reopened" };
  });

  if (outcome.kind === "closed") throw new HttpError(410, statusMessage(outcome.status) ?? "This test is not available.");
  if (outcome.kind === "blocked") {
    if (outcome.violations >= a.blueprint.maxViolations && (await finalize(a.id, "violations")))
      throw new HttpError(410, `This test was left or opened again ${outcome.violations} times, which is the limit, so it has been submitted automatically.`);
    return res.json({ blocked: outcome.block });
  }
  if (outcome.kind === "resumed" && outcome.violations >= a.blueprint.maxViolations) {
    // re-opening counts as leaving the test; at the limit the test is handed in, like any other warning
    await finalize(a.id, "violations");
    await audit(req, "test.resumed", "attempt", a.id, { autoSubmitted: true }, `candidate:${a.candidate_id}`);
    throw new HttpError(
      410,
      `This test was re-opened or left ${outcome.violations} times, which is the limit, so it has been submitted automatically. Please contact Puriflow if you need help.`,
    );
  }
  const resumed = outcome.kind === "resumed";
  await audit(
    req,
    resumed ? "test.resumed" : "test.started",
    "attempt",
    a.id,
    resumed && outcome.how !== "reopened" ? { [outcome.how === "double" ? "doubleStart" : "movedDevice"]: true } : undefined,
    `candidate:${a.candidate_id}`,
  );
  res.json({ token, resumed });
});

// Full state: questions, saved answers and the clock.
testRouter.get("/state", async (req, res) => {
  const a = await holder(req, res);
  if (a.status !== "in_progress" || !a.paper) throw new HttpError(410, statusMessage(a.status) ?? "This test is not active.");
  const answers = await loadAnswers(a.id);
  const paper = a.paper;
  res.json({
    paper: candidateView(paper),
    // saved answers in the candidate's numbering (positions in the shown order)
    answers: Object.fromEntries(
      Array.from(answers.entries())
        .filter(([k]) => paper.items[k])
        .map(([k, v]) => [k, { response: toShown(paper.items[k], v.response), flagged: v.flagged }]),
    ),
    role: a.role_title,
    candidate: `${a.first_name} ${a.last_name}`.trim(),
    code: a.code,
    durationMin: a.duration_min,
    deadline: a.deadline_at,
    now: new Date().toISOString(),
    violations: a.violation_count,
    maxViolations: a.blueprint.maxViolations,
  });
});

const answerSchema = z.object({
  qidx: z.number().int().min(0).max(500),
  response: z.union([
    z.object({ choice: z.number().int().min(0).max(20) }),
    z.object({ choices: z.array(z.number().int().min(0).max(20)).max(20) }),
    z.object({ values: z.array(z.string().max(500)).max(10) }),
    z.object({ text: z.string().max(12000) }),
    z.object({ order: z.array(z.number().int().min(0).max(20)).max(20) }),
    z.null(),
  ]),
  /** true: option numbers are positions in the order shown (current page). Pages loaded before that change send original indexes. */
  shown: z.boolean().optional(),
  flagged: z.boolean().optional(),
  keystrokes: z.number().int().min(0).max(1e6).optional(),
  pastedChars: z.number().int().min(0).max(1e6).optional(),
  timeSpentMs: z.number().int().min(0).max(1e8).optional(),
  /** the longest stretch on this question without a key pressed (thinking, or working it out somewhere else) */
  maxIdleMs: z.number().int().min(0).max(1e8).optional(),
  /** when the answer was given (server time, as the page reckons it), and whether it waited offline past the end */
  madeAt: z.string().max(40).optional(),
  late: z.boolean().optional(),
  /** answered soon after coming back from another window: how long away, how soon after */
  afterAway: z.object({ awaySeconds: z.number().int().min(0).max(1e6), after: z.number().int().min(0).max(600), episode: z.number().int().min(0).max(1e6) }).optional(),
});

/** An answer kept on the device while it was offline at the end: given before time ran out, and back within the hours allowed. */
export function lateSaveAllowed(deadline: Date, now: Date, madeAt?: string, late?: boolean) {
  if (!late || !madeAt || isNaN(Date.parse(madeAt))) return false;
  return Date.parse(madeAt) <= deadline.getTime() + 5_000 && now.getTime() <= deadline.getTime() + LATE_SAVE_HOURS * 3600_000;
}

testRouter.put("/answer", async (req, res) => {
  const a = await holder(req, res);
  if (a.status !== "in_progress") throw new HttpError(410, "This test has been submitted.");
  const b = parse(answerSchema, req.body);
  if (a.deadline_at && Date.now() > new Date(a.deadline_at).getTime() + GRACE_MS) {
    if (!lateSaveAllowed(new Date(a.deadline_at), new Date(), b.madeAt, b.late)) {
      await finalize(a.id, "time");
      throw new HttpError(410, "Time is up. Your test has been submitted.");
    }
    await q(
      `insert into attempt_events (attempt_id, kind, severity, detail, client_id) values ($1,'late_save','info',$2,'late_save')
       on conflict (attempt_id, client_id) where client_id is not null do nothing`,
      [a.id, JSON.stringify({ afterMinutes: Math.round((Date.now() - new Date(a.deadline_at).getTime()) / 60000) })],
    );
  }
  if (!a.paper || b.qidx >= a.paper.items.length) throw new HttpError(400, "Unknown question");
  const response = b.shown ? fromShown(a.paper.items[b.qidx], b.response) : b.response;
  if (response === undefined) throw new HttpError(400, "That answer doesn't fit this question. Please answer it again.");
  await q(
    `insert into answers (attempt_id, qidx, response, flagged, keystrokes, pasted_chars, time_spent_ms, max_idle_ms, updated_at)
     values ($1,$2,$3,coalesce($4,false),coalesce($5,0),coalesce($6,0),coalesce($7,0),coalesce($8,0),now())
     on conflict (attempt_id, qidx) do update set
       response = excluded.response,
       flagged = coalesce($4, answers.flagged),
       keystrokes = greatest(answers.keystrokes, excluded.keystrokes),
       pasted_chars = greatest(answers.pasted_chars, excluded.pasted_chars),
       time_spent_ms = greatest(answers.time_spent_ms, excluded.time_spent_ms),
       max_idle_ms = greatest(answers.max_idle_ms, excluded.max_idle_ms),
       updated_at = now()`,
    [a.id, b.qidx, JSON.stringify(response), b.flagged ?? null, b.keystrokes ?? null, b.pastedChars ?? null, b.timeSpentMs ?? null, b.maxIdleMs ?? null],
  );
  if (b.afterAway)
    await q(
      `insert into attempt_events (attempt_id, kind, severity, detail, client_id) values ($1,'answered_after_away','minor',$2,$3)
       on conflict (attempt_id, client_id) where client_id is not null do nothing`,
      [a.id, JSON.stringify({ q: b.qidx + 1, awaySeconds: b.afterAway.awaySeconds, after: b.afterAway.after }), `aa-${b.qidx}-${b.afterAway.episode}`],
    );
  res.json({ ok: true, now: new Date().toISOString() });
});

testRouter.post("/events", async (req, res) => {
  const a = await holder(req, res);
  // a window left open after the test was handed in: nothing more is recorded against it
  if (a.status !== "in_progress") throw new HttpError(410, statusMessage(a.status) ?? "This test is not active.");
  const { events } = parse(
    z.object({
      events: z
        .array(
          z.object({
            id: z.string().max(40).optional(),
            kind: z.string().max(40),
            at: z.string().max(40).optional(),
            detail: z.record(z.string(), z.unknown()).optional(),
          }),
        )
        .max(50),
    }),
    req.body,
  );
  let strikes = 0;
  let lastStrike: string | null = null;
  let injected: Record<string, unknown> | null = null;
  for (const e of events) {
    const severity = e.kind === "text_injected" || STRIKES.has(e.kind) ? "major" : INFO.has(e.kind) ? "info" : "minor";
    const at = e.at && !isNaN(Date.parse(e.at)) && Math.abs(Date.parse(e.at) - Date.now()) < 6 * 3600_000 ? new Date(e.at) : new Date();
    // an event sent again (the reply to the first try was lost) is stored and counted once
    const r = await q(
      `insert into attempt_events (attempt_id, at, kind, severity, detail, client_id) values ($1,$2,$3,$4,$5,$6)
       on conflict (attempt_id, client_id) where client_id is not null do nothing returning id`,
      [a.id, at, e.kind, severity, e.detail ? JSON.stringify(e.detail).slice(0, 2000) : null, e.id ?? null],
    );
    if (!r.rowCount) continue;
    if (STRIKES.has(e.kind)) {
      strikes++;
      lastStrike = e.kind;
    }
    if (e.kind === "text_injected") injected = e.detail ?? {};
  }
  let count = a.violation_count;
  if (strikes) {
    const r = await one<{ violation_count: number }>(
      "update attempts set violation_count = violation_count + $2, last_strike_kind = $3 where id = $1 returning violation_count",
      [a.id, strikes, lastStrike],
    );
    count = r?.violation_count ?? count;
  }
  if (injected) {
    // text went into an answer without being typed: the test ends here, and HR checks before deciding anything
    const n = (k: string) => (typeof injected![k] === "number" ? Math.round(injected![k] as number) : 0);
    await q("update attempts set integrity_check = $2 where id = $1 and integrity_check is null", [
      a.id,
      JSON.stringify({ kind: "text_injected", q: n("q"), chars: n("chars"), how: String(injected.how ?? "").slice(0, 40), at: new Date().toISOString() }),
    ]);
    await finalize(a.id, "flagged");
    return res.json({ violations: count, maxViolations: a.blueprint.maxViolations, submitted: true, reason: "flagged" });
  }
  let submitted = false;
  if (count >= a.blueprint.maxViolations) submitted = await finalize(a.id, "violations");
  res.json({ violations: count, maxViolations: a.blueprint.maxViolations, submitted, ...(submitted ? { reason: "violations" } : {}) });
});

const heartbeatSchema = z
  .object({
    cur: z.number().int().min(0).max(500).optional(),
    away: z.boolean().optional(),
    fs: z.boolean().optional(),
    /** answers still waiting to be sent: the test isn't closed under them */
    pending: z.number().int().min(0).max(1000).optional(),
    /** notices from HR the page has shown */
    ack: z.array(z.number().int().positive()).max(20).optional(),
  })
  .default({});

testRouter.post("/heartbeat", async (req, res) => {
  const b = parse(heartbeatSchema, req.body ?? {});
  const a = await holder(req, res, { cur: b.cur, away: b.away, fs: b.fs });
  if (a.status === "in_progress" && a.deadline_at) {
    const over = Date.now() - new Date(a.deadline_at).getTime();
    if (over > GRACE_MS && (!b.pending || over > LATE_SAVE_HOURS * 3600_000)) await finalize(a.id, "time");
  }
  if (b.ack?.length) await q("update attempt_messages set delivered_at = coalesce(delivered_at, now()) where attempt_id = $1 and id = any($2::int[])", [a.id, b.ack]);
  const f = (await one<AttemptRow & { watched: boolean }>("select *, coalesce(watched_until > now(), false) as watched from attempts where id = $1", [a.id]))!;
  const messages =
    f.status === "in_progress"
      ? (await q<{ id: number; text: string }>("select id, text from attempt_messages where attempt_id = $1 and delivered_at is null order by id limit 5", [a.id])).rows
      : [];
  res.json({
    now: new Date().toISOString(),
    deadline: f.deadline_at,
    status: f.status,
    reason: f.submit_reason,
    violations: f.violation_count,
    maxViolations: f.blueprint.maxViolations,
    strike: f.last_strike_kind,
    fast: f.watched,
    messages,
  });
});

testRouter.post("/submit", async (req, res) => {
  const a = await holder(req, res);
  // the page hands the test in by itself when the clock runs out: recorded as a time-out, not as the candidate's choice
  const { reason } = parse(z.object({ reason: z.enum(["candidate", "time"]).optional() }), req.body ?? {});
  if (a.status === "in_progress") await finalize(a.id, submitReason(new Date(), a.deadline_at, reason));
  res.json({ ok: true });
});

// The window holding the test is closing (or reloading): another window on this device may open it straight away.
// (Marked as seen long ago, not as never used: re-opening after this is a re-open, not a double click.)
testRouter.post("/release", async (req, res) => {
  const { token } = parse(z.object({ token: z.string().min(10).max(200) }), req.body ?? {});
  await q("update attempts set token_seen_at = 'epoch'::timestamptz where access_token_hash = $1 and status = 'in_progress'", [sha256(token)]);
  res.json({ ok: true });
});
