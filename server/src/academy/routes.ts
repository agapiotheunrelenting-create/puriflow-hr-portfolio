// Puriflow Academy, from HR's side (owner, 11 Oct 2026): the link to the Academy, inviting employees (a random
// Academy number they sign up with once), PIN reset codes, and each employee's progress. Every call to the Academy is
// signed (shared/server/academy-link.ts); nothing here shares a database with it.
import { Router, type Request } from "express";
import { z } from "zod";
import { trackById, trackForJobTitle, trackForLogin, trackForRole, TRACKS, type LearnerProgress, type LearnerUpsert, type LessonChangeNotes } from "../../../shared/academy.js";
import { hashResetCode, linkFetch, MIN_SECRET_LENGTH, newAcademyNumber, newResetCode, signReviewToken } from "../../../shared/server/academy-link.js";
import { ELARA_LINES, LINE_IDS, spokenChars, type LineId } from "../../../shared/elara-lines.js";
import { can, requireCap, ROLE_LABELS, type Role } from "../auth.js";
import { synthesize, usedThisMonth } from "../elara/voice.js";
import { saveDocument } from "../documents.js";
import { loadLetterhead } from "../docs/letterhead.js";
import { renderPdf } from "../docs/pdf.js";
import { CONFIDENTIALITY } from "../../../shared/confidentiality.js";
import { audit } from "../audit.js";
import { config } from "../config.js";
import { one, q } from "../db.js";
import { HttpError, idParam, parse } from "../http.js";
import { sendCompetence } from "../knowledge/academy.js";

export const academyRouter = Router();

const CLAIM_DAYS = 14;
const RESET_HOURS = 24;

export const academyConfigured = () => !!config.academyUrl && config.academyLinkSecret.length >= MIN_SECRET_LENGTH;

/** What's missing, as the step to take (shown after "The Academy isn't connected yet."). */
function setupProblem() {
  if (!config.academyUrl && !config.academyLinkSecret)
    return `In Render, add ACADEMY_URL to Puriflow HR, and the same ACADEMY_LINK_SECRET (at least ${MIN_SECRET_LENGTH} characters) to both apps.`;
  if (!config.academyUrl) return "In Render, add ACADEMY_URL (the Academy's address) to Puriflow HR.";
  if (config.academyLinkSecret.length < MIN_SECRET_LENGTH) return `In Render, set ACADEMY_LINK_SECRET to the same value on both apps, at least ${MIN_SECRET_LENGTH} characters.`;
  return null;
}
/** The same, as a whole sentence for places that show it on its own. */
function notConnected() {
  const p = setupProblem();
  return p ? `The Academy isn't connected yet. ${p}` : null;
}

const call = <T>(method: string, path: string, payload?: unknown) => {
  const p = notConnected();
  if (p) throw new HttpError(503, p);
  return linkFetch<T>(config.academyUrl, config.academyLinkSecret, method, path, payload);
};
/** The same signed call, for other parts of HR that read from the Academy (knowledge checks). */
export const academyCall = call;

type Emp = { id: number; first_name: string; last_name: string; job_title: string | null; branch: string | null; start_date: string | null; status: string };

async function employee(id: number) {
  const e = await one<Emp>("select id, first_name, last_name, job_title, branch, start_date, status from employees where id = $1 and not is_demo", [id]);
  if (!e) throw new HttpError(404, "Employee not found");
  return e;
}

/** The track an employee starts on: their HR job role if the title is exactly one, else a match on the title. */
async function suggestedTrack(jobTitle: string | null) {
  if (!jobTitle) return null;
  const r = await one<{ slug: string }>("select slug from job_roles where lower(title) = lower($1) or lower(slug) = lower($1) limit 1", [jobTitle.trim()]);
  return trackForRole(r?.slug) ?? trackForJobTitle(jobTitle);
}

const upsertFor = (e: Emp, track: string, claimExpiresAt: string | null, actor: string): LearnerUpsert & { actor: string } => ({
  displayName: `${e.first_name} ${e.last_name}`.trim(),
  track,
  branch: e.branch || null,
  startDate: e.start_date ? String(e.start_date).slice(0, 10) : null,
  status: e.status === "left" ? "left" : "active",
  claimExpiresAt,
  actor,
});

const actorName = (req: Request | null) => req?.user?.name ?? "HR";

// A learner is an employee (invited from the Academy page) or an HR login (from Settings → Logins, the owner, 14 Oct
// 2026: managers needn't have an employee file to learn).
type Who = { kind: "employee" | "login"; id: number };
const col = (w: Who) => (w.kind === "employee" ? "employee_id" : "user_id");
type Person = { name: string; jobTitle: string | null; left: boolean; upsert: (track: string, claimExpiresAt: string | null, actor: string) => LearnerUpsert & { actor: string } };

type Login = { id: number; name: string; role: Role; active: boolean; is_owner: boolean };
async function login(id: number) {
  const u = await one<Login>("select id, name, role, active, is_owner from users where id = $1", [id]);
  if (!u) throw new HttpError(404, "Login not found");
  return u;
}
const upsertForLogin = (u: Login, track: string, claimExpiresAt: string | null, actor: string): LearnerUpsert & { actor: string } => ({
  displayName: u.name.trim(),
  track,
  branch: null,
  startDate: null,
  status: u.active ? "active" : "left",
  claimExpiresAt,
  actor,
});

async function person(w: Who): Promise<Person> {
  if (w.kind === "employee") {
    const e = await employee(w.id);
    return { name: `${e.first_name} ${e.last_name}`.trim(), jobTitle: e.job_title, left: e.status === "left", upsert: (t, x, a) => upsertFor(e, t, x, a) };
  }
  const u = await login(w.id);
  return { name: u.name, jobTitle: ROLE_LABELS[u.role], left: !u.active, upsert: (t, x, a) => upsertForLogin(u, t, x, a) };
}

/**
 * Tell the Academy the employee's current name, track, branch and status (after an edit, or when they leave).
 * Never throws: a failure is kept on the row and retried by the sweep.
 */
export async function syncAcademyLearner(employeeId: number, req: Request | null = null) {
  await syncLearner({ kind: "employee", id: employeeId }, req);
}
/** The same for an HR login (renamed, switched off or on). */
export async function syncAcademyLogin(userId: number, req: Request | null = null) {
  await syncLearner({ kind: "login", id: userId }, req);
}
async function syncLearner(w: Who, req: Request | null) {
  const row = await one<{ academy_number: string; track: string }>(`select academy_number, track from academy_learners where ${col(w)} = $1`, [w.id]);
  if (!row || !academyConfigured()) return;
  try {
    const p = await person(w);
    await call("PUT", `/link/learners/${row.academy_number}`, p.upsert(row.track, null, actorName(req)));
    await q(`update academy_learners set synced_at = now(), sync_error = null where ${col(w)} = $1`, [w.id]);
  } catch (err) {
    await q(`update academy_learners set sync_error = $2 where ${col(w)} = $1`, [w.id, String((err as Error).message).slice(0, 300)]);
  }
}

/** Retry the learners whose last update didn't reach the Academy, and send employee changes made since. */
/**
 * On their start date, the Academy invite (the owner, 23 Nov 2026: "Academy invite on start date", automatic): everyone
 * who started in the last month, isn't invited yet, and whose job title matches a track. The number shows on their
 * file to give them; anyone without a matching track stays on the onboarding checklist for HR to choose.
 */
export async function inviteStarters(today: string) {
  if (!academyConfigured()) return [];
  const { rows } = await q<{ id: number; job_title: string | null }>(
    `select e.id, e.job_title from employees e
      where e.status in ('active', 'notice') and not e.is_demo and e.start_date is not null
        and e.start_date <= $1::date and e.start_date > $1::date - interval '30 days'
        and not exists (select 1 from academy_learners a where a.employee_id = e.id)`,
    [today],
  );
  const done: number[] = [];
  for (const r of rows) {
    if (!(await suggestedTrack(r.job_title))) continue;
    try {
      await invite(null, { kind: "employee", id: r.id }, undefined);
      done.push(r.id);
    } catch (e) {
      console.warn("Academy invite not made", r.id, (e as Error).message);
    }
  }
  if (done.length) console.log(`Academy: ${done.length} starter${done.length === 1 ? "" : "s"} invited on their start date`);
  return done;
}

export async function academySweep() {
  if (!academyConfigured()) return;
  const { rows } = await q<{ employee_id: number }>(
    `select a.employee_id from academy_learners a join employees e on e.id = a.employee_id
      where a.sync_error is not null or a.synced_at is null or e.updated_at > a.synced_at limit 50`,
  );
  for (const r of rows) await syncAcademyLearner(r.employee_id);
  const logins = await q<{ user_id: number }>("select user_id from academy_learners where user_id is not null and (sync_error is not null or synced_at is null) limit 50");
  for (const r of logins.rows) await syncAcademyLogin(r.user_id);
  // signed confidentiality undertakings onto the personnel file
  if (await one("select 1 from academy_learners where undertaking_version is distinct from $1 limit 1", [CONFIDENTIALITY.version])) {
    try {
      await fileUndertakings((await call<{ learners: LearnerProgress[] }>("GET", "/link/progress")).learners);
    } catch (e) {
      console.error("Academy progress for filing failed", (e as Error).message);
    }
  }
}

type RosterRow = Emp & {
  academy_number: string | null;
  track: string | null;
  track_by_hand: boolean | null;
  invited_at: string | null;
  invited_by_name: string | null;
  claim_expires_at: string | null;
  state: string | null;
  synced_at: string | null;
  sync_error: string | null;
  undertaking_filed_at: string | null;
  undertaking_doc_id: number | null;
};

academyRouter.get("/academy", requireCap("academy"), async (_req, res) => {
  // fresh progress from the Academy; if it can't be reached the roster still shows what HR knows
  let progress: LearnerProgress[] = [];
  let reachError: string | null = setupProblem();
  if (!reachError && (await one("select 1 from academy_learners limit 1"))) {
    try {
      progress = (await call<{ learners: LearnerProgress[] }>("GET", "/link/progress")).learners;
      // and catch up any Competence a failed send missed
      void sendCompetence();
      for (const p of progress) await q("update academy_learners set state = $2 where academy_number = $1 and state is distinct from $2", [p.academyNumber, p.state]);
      await fileUndertakings(progress);
    } catch (e) {
      reachError = `Couldn't reach the Academy just now (${(e as Error).message}). Showing what HR last knew.`;
    }
  }
  // read after filing, so the page shows what was just filed
  const { rows } = await q<RosterRow>(
    `select e.id, e.first_name, e.last_name, e.job_title, e.branch, e.start_date, e.status,
            a.academy_number, a.track, a.track_by_hand, a.invited_at, u.name as invited_by_name, a.claim_expires_at, a.state, a.synced_at, a.sync_error,
            a.undertaking_filed_at, a.undertaking_doc_id
       from employees e left join academy_learners a on a.employee_id = e.id left join users u on u.id = a.invited_by
      where not e.is_demo and (e.status <> 'left' or a.employee_id is not null)
      order by e.first_name, e.last_name`,
  );
  const byNumber = new Map(progress.map((p) => [p.academyNumber, p]));
  const employees = await Promise.all(
    rows.map(async (r) => {
      const p = r.academy_number ? byNumber.get(r.academy_number) : undefined;
      return {
        employeeId: r.id as number | null,
        userId: null as number | null,
        name: `${r.first_name} ${r.last_name}`.trim(),
        jobTitle: r.job_title,
        branch: r.branch,
        employeeStatus: r.status,
        academyNumber: r.academy_number,
        track: r.track ?? (await suggestedTrack(r.job_title)),
        trackSuggested: !r.track,
        invitedAt: r.invited_at,
        invitedBy: r.invited_by_name,
        claimExpiresAt: r.claim_expires_at,
        state: p?.state ?? r.state ?? null,
        progress: p ?? null,
        syncError: r.sync_error,
        undertakingFiledAt: r.undertaking_filed_at,
      };
    }),
  );
  // HR logins with an Academy number (Settings → Logins)
  const { rows: logins } = await q<RosterRow & { role: Role; active: boolean; name: string }>(
    `select u.id, u.name, u.role, u.active, a.academy_number, a.track, a.track_by_hand, a.invited_at, i.name as invited_by_name, a.claim_expires_at,
            a.state, a.synced_at, a.sync_error, a.undertaking_filed_at
       from academy_learners a join users u on u.id = a.user_id left join users i on i.id = a.invited_by
      order by u.name`,
  );
  const fromLogins = logins.map((r) => {
    const p = r.academy_number ? byNumber.get(r.academy_number) : undefined;
    return {
      employeeId: null as number | null,
      userId: r.id as number | null,
      name: r.name,
      jobTitle: ROLE_LABELS[r.role],
      branch: null,
      employeeStatus: r.active ? "active" : "left",
      academyNumber: r.academy_number,
      track: r.track,
      trackSuggested: false,
      invitedAt: r.invited_at,
      invitedBy: r.invited_by_name,
      claimExpiresAt: r.claim_expires_at,
      state: p?.state ?? r.state ?? null,
      progress: p ?? null,
      syncError: r.sync_error,
      undertakingFiledAt: null,
    };
  });
  const learners = [...employees, ...fromLogins].sort((a, b) => a.name.localeCompare(b.name));
  res.json({ configured: academyConfigured(), problem: reachError, academyUrl: config.academyUrl || null, tracks: TRACKS.map((t) => ({ id: t.id, title: t.title })), learners });
});

/** What Settings → Logins needs to give a login an Academy number. */
academyRouter.get("/academy/setup", requireCap("users.manage"), (_req, res) => {
  res.json({ configured: academyConfigured(), problem: setupProblem(), academyUrl: config.academyUrl || null, tracks: TRACKS.map((t) => ({ id: t.id, title: t.title })) });
});

/** Check the link both ways: the address answers and the signature is accepted. */
academyRouter.post("/academy/check", requireCap("academy"), async (_req, res) => {
  await call("GET", "/link/ping");
  res.json({ ok: true });
});

const trackSchema = z.string().refine((t) => !!trackById(t), "Choose a track");

/**
 * Invite someone: a new random Academy number, valid for sign-up for 14 days. Inviting again before they've signed up
 * replaces the old number (which stops working).
 */
async function invite(req: Request | null, w: Who, trackAsked: string | undefined) {
  const p = await person(w);
  const first = p.name.split(/\s+/)[0] || p.name;
  if (p.left) throw new HttpError(409, w.kind === "employee" ? `${first} has left, so can't be invited` : `${first}'s login is switched off`);
  const existing = await one<{ academy_number: string; track: string; track_by_hand: boolean; state: string | null }>(
    `select academy_number, track, track_by_hand, state from academy_learners where ${col(w)} = $1`,
    [w.id],
  );
  if (existing && ["active", "locked"].includes(existing.state ?? "")) throw new HttpError(409, `${first} has already signed up. Use Reset PIN if they can't get in.`);
  const track =
    trackAsked ?? existing?.track ?? (w.kind === "employee" ? await suggestedTrack(p.jobTitle) : trackForLogin((await login(w.id)).role));
  if (!track) throw new HttpError(400, `Choose a track for ${first}${w.kind === "employee" ? ": their job title doesn't match one." : "."}`);
  const number = newAcademyNumber();
  const expires = new Date(Date.now() + CLAIM_DAYS * 864e5).toISOString();
  await call("PUT", `/link/learners/${number}`, p.upsert(track, expires, actorName(req)));
  if (existing) {
    // the old number must stop working; if the Academy says it was already used, keep the old one instead
    try {
      await call("DELETE", `/link/learners/${existing.academy_number}`, { actor: actorName(req) });
    } catch (err) {
      await call("DELETE", `/link/learners/${number}`, { actor: actorName(req) }).catch(() => {});
      throw new HttpError(409, `The earlier number couldn't be withdrawn (${(err as Error).message}).`);
    }
    await q(
      `update academy_learners set academy_number = $2, track = $3, track_by_hand = track_by_hand or $4, invited_at = now(), invited_by = $5,
              claim_expires_at = $6, state = 'invited', synced_at = now(), sync_error = null, previous_numbers = previous_numbers || academy_number
        where ${col(w)} = $1`,
      [w.id, number, track, !!trackAsked, req?.user?.id ?? null, expires],
    );
  } else {
    await q(
      `insert into academy_learners (${col(w)}, academy_number, track, track_by_hand, invited_by, claim_expires_at, state, synced_at) values ($1,$2,$3,$4,$5,$6,'invited',now())`,
      [w.id, number, track, !!trackAsked, req?.user?.id ?? null, expires],
    );
  }
  if (req) await audit(req, existing ? "academy.reinvited" : "academy.invited", w.kind === "employee" ? "employee" : "user", w.id, { academyNumber: number, track });
  else
    await q("insert into audit_log (actor, action, entity, entity_id, detail) values ('system', 'academy.invited', 'employee', $1, $2)", [
      String(w.id),
      JSON.stringify({ academyNumber: number, track, automatic: "their start date" }),
    ]);
  return { academyNumber: number, claimExpiresAt: expires, track };
}

async function changeTrack(req: Request, w: Who, track: string) {
  const r = await one<{ track: string }>(`select track from academy_learners where ${col(w)} = $1`, [w.id]);
  if (!r) throw new HttpError(404, "Invite them to the Academy first");
  await q(`update academy_learners set track = $2, track_by_hand = true, synced_at = null where ${col(w)} = $1`, [w.id, track]);
  await syncLearner(w, req);
  const after = await one<{ sync_error: string | null }>(`select sync_error from academy_learners where ${col(w)} = $1`, [w.id]);
  await audit(req, "academy.track_changed", w.kind === "employee" ? "employee" : "user", w.id, { from: r.track, to: track });
  return { ok: true, syncError: after?.sync_error ?? null };
}

/** A one-time code (24 hours) they use to choose a new PIN. Shown once here; the Academy keeps only its hash. */
async function resetPin(req: Request, w: Who) {
  const r = await one<{ academy_number: string }>(`select academy_number from academy_learners where ${col(w)} = $1`, [w.id]);
  if (!r) throw new HttpError(404, w.kind === "employee" ? "This employee hasn't been invited to the Academy" : "This login has no Academy number yet");
  const code = newResetCode();
  const expiresAt = new Date(Date.now() + RESET_HOURS * 3600_000).toISOString();
  await call("POST", `/link/learners/${r.academy_number}/reset`, { resetHash: hashResetCode(code), expiresAt, actor: actorName(req) });
  await audit(req, "academy.pin_reset", w.kind === "employee" ? "employee" : "user", w.id, { academyNumber: r.academy_number });
  return { code, expiresAt };
}

const trackBody = z.object({ track: trackSchema.optional() });

academyRouter.post("/academy/:employeeId/invite", requireCap("academy"), async (req, res) => {
  const { track } = parse(trackBody, req.body ?? {});
  res.json(await invite(req, { kind: "employee", id: idParam(req, "employeeId") }, track));
});
academyRouter.put("/academy/:employeeId/track", requireCap("academy"), async (req, res) => {
  const { track } = parse(z.object({ track: trackSchema }), req.body);
  res.json(await changeTrack(req, { kind: "employee", id: idParam(req, "employeeId") }, track));
});
academyRouter.post("/academy/:employeeId/reset", requireCap("academy"), async (req, res) => {
  res.json(await resetPin(req, { kind: "employee", id: idParam(req, "employeeId") }));
});

// HR logins, from Settings → Logins: whoever manages logins; the owner's own login, the owner alone
async function loginWho(req: Request): Promise<Who> {
  const id = idParam(req, "userId");
  const u = await login(id);
  if (u.is_owner && !req.user!.is_owner) throw new HttpError(403, "Only the owner can do this for the owner's login.");
  return { kind: "login", id };
}
academyRouter.post("/academy/logins/:userId/invite", requireCap("users.manage"), async (req, res) => {
  const { track } = parse(trackBody, req.body ?? {});
  res.json(await invite(req, await loginWho(req), track));
});
academyRouter.put("/academy/logins/:userId/track", requireCap("users.manage"), async (req, res) => {
  const { track } = parse(z.object({ track: trackSchema }), req.body);
  res.json(await changeTrack(req, await loginWho(req), track));
});
academyRouter.post("/academy/logins/:userId/reset", requireCap("users.manage"), async (req, res) => {
  res.json(await resetPin(req, await loginWho(req)));
});

// ---- Elara's voice in the Academy: her lines recorded once, in her HR voice ----------------------------------------

type LineState = { id: LineId; spoken: string; recorded: boolean; current: boolean; recordedAt: string | null };

function recordProblem() {
  if (!config.elevenLabsKey) return "Elara's voice needs ELEVENLABS_API_KEY in Render (the same key HR uses for her).";
  return notConnected();
}

academyRouter.get("/academy/elara", requireCap("academy"), async (_req, res) => {
  const problem = recordProblem();
  let lines: LineState[] | null = null;
  let reach: string | null = null;
  if (!setupProblem()) {
    try {
      lines = (await call<{ lines: LineState[] }>("GET", "/link/elara")).lines;
    } catch (e) {
      reach = (e as Error).message;
    }
  }
  const missing = lines ? lines.filter((l) => !l.current).map((l) => l.id) : LINE_IDS;
  res.json({ problem: problem ?? reach, total: LINE_IDS.length, current: lines ? lines.filter((l) => l.current).length : 0, charsNeeded: spokenChars(missing), lines });
});

/** Record every line that isn't recorded (or whose words changed) and send it to the Academy. Counted like any of her speech. */
academyRouter.post("/academy/elara/record", requireCap("academy"), async (req, res) => {
  const problem = recordProblem();
  if (problem) throw new HttpError(503, problem);
  const lines = (await call<{ lines: LineState[] }>("GET", "/link/elara")).lines;
  const todo = lines.filter((l) => !l.current).map((l) => l.id);
  if (!todo.length) return void res.json({ recorded: 0, total: LINE_IDS.length });
  const chars = spokenChars(todo);
  const cap = config.elaraVoiceMonthlyChars;
  if (cap && (await usedThisMonth()) + chars > cap)
    throw new HttpError(429, `Recording needs about ${chars} characters, which would go over this month's voice allowance (ELARA_VOICE_MONTHLY_CHARS).`);
  let recorded = 0;
  for (const id of todo) {
    const spoken = ELARA_LINES[id].spoken;
    const audio = await synthesize(spoken);
    await q("insert into elara_voice_usage (user_id, chars) values ($1, $2)", [req.user!.id, spoken.length]);
    await call("PUT", `/link/elara/${id}`, { spoken, audioBase64: audio.toString("base64"), mime: "audio/mpeg", actor: actorName(req) });
    recorded++;
  }
  await audit(req, "academy.elara_recorded", "academy", null, { lines: todo, chars });
  res.json({ recorded, total: LINE_IDS.length });
});

// ---- the confidentiality undertaking, filed on the personnel file once signed in the Academy --------------------

type Undertaking = { version: string; text: string; fullName: string; signedAt: string; username: string; signaturePng: string };

const fmtSigned = (iso: string) =>
  new Date(iso).toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** The signed undertaking as a PDF on the letterhead: the words exactly as signed, the typed name and the signature. */
export async function undertakingPdf(u: Undertaking, academyNumber: string) {
  const parts = u.text.split("\n\n");
  const [, intro, ...rest] = parts;
  const confirm = rest.pop() ?? "";
  return renderPdf({
    letterhead: await loadLetterhead(),
    title: "Confidentiality Undertaking",
    subtitle: "Puriflow Academy",
    reference: `Academy ${academyNumber} · version ${u.version}`,
    date: new Date(u.signedAt).toLocaleDateString("en-ZA", { timeZone: "Africa/Johannesburg", day: "numeric", month: "long", year: "numeric" }),
    blocks: [
      { type: "fields", rows: [
        { label: "Employee", value: u.fullName },
        { label: "Academy username", value: u.username },
        { label: "Signed", value: `${fmtSigned(u.signedAt)}, in Puriflow Academy` },
      ] },
      ...(intro ? [{ type: "paragraph" as const, text: intro }] : []),
      { type: "list", ordered: true, items: rest.map((x) => x.replace(/^\d+\.\s*/, "")) },
      { type: "paragraph", text: confirm, bold: true },
      { type: "signatures", signers: [{ role: "Employee", name: u.fullName, date: fmtSigned(u.signedAt), image: u.signaturePng }] },
      { type: "note", text: "Signed electronically by the employee in Puriflow Academy, from their own signed-in account, after confirming the statement above. The words, typed name, signature and time are kept unchanged in the Academy." },
    ],
    footer: { label: "Confidentiality Undertaking" },
    meta: { subject: "Puriflow Academy confidentiality undertaking" },
  });
}

/** File every signed undertaking (current version) that isn't on the personnel file yet. Never throws. */
export async function fileUndertakings(progress: LearnerProgress[]) {
  for (const p of progress) {
    if (!p.confidentialitySignedAt) continue;
    const row = await one<{ employee_id: number | null; undertaking_version: string | null }>("select employee_id, undertaking_version from academy_learners where academy_number = $1", [p.academyNumber]);
    if (!row || row.undertaking_version === CONFIDENTIALITY.version) continue;
    // an HR login has no personnel file: the signed undertaking stays in the Academy
    if (row.employee_id == null) {
      await q("update academy_learners set undertaking_version = $2 where academy_number = $1", [p.academyNumber, CONFIDENTIALITY.version]);
      continue;
    }
    try {
      const u = await call<Undertaking>("GET", `/link/confidentiality/${p.academyNumber}`);
      if (u.version !== CONFIDENTIALITY.version && row.undertaking_version === u.version) continue;
      const pdf = await undertakingPdf(u, p.academyNumber);
      const docId = await saveDocument({
        ownerType: "employee",
        ownerId: row.employee_id,
        category: "undertaking",
        filename: `Confidentiality undertaking (Academy) ${u.fullName} ${u.signedAt.slice(0, 10)}.pdf`,
        mime: "application/pdf",
        data: pdf,
        userId: null,
      });
      await q("update academy_learners set undertaking_version = $2, undertaking_doc_id = $3, undertaking_filed_at = now() where employee_id = $1", [row.employee_id, u.version, docId]);
      await audit(null, "academy.undertaking_filed", "employee", row.employee_id, { version: u.version, documentId: docId }, "Puriflow Academy");
    } catch (e) {
      console.error("filing the Academy undertaking failed", p.academyNumber, (e as Error).message);
    }
  }
}

// ---- Lessons: the owner's review ----------------------------------------------------------------------------------

type LessonSummary = { waiting: number; live: number; changesRequested: number; total: number };

academyRouter.get("/academy/lessons", requireCap("academy"), async (req, res) => {
  let summary: LessonSummary | null = null;
  let error: string | null = notConnected();
  if (!error) {
    try {
      summary = await call<LessonSummary>("GET", "/link/lessons/summary");
    } catch (e) {
      error = `The Academy didn't answer: ${(e as Error).message}`;
    }
  }
  res.json({ summary, error, canApprove: can(req.user, "academy.approve") });
});

/** The owner's open change notes, to copy and hand on in one go. */
academyRouter.get("/academy/lessons/changes", requireCap("academy.approve"), async (_req, res) => {
  const p = notConnected();
  if (p) throw new HttpError(503, p);
  res.json(await call<{ lessons: LessonChangeNotes[] }>("GET", "/link/lessons/changes"));
});

/** A one-time link that opens the Academy's lesson review signed in as this HR user (valid 10 minutes). */
academyRouter.post("/academy/review-link", requireCap("academy.approve"), async (req, res) => {
  const p = notConnected();
  if (p) throw new HttpError(503, p);
  const u = req.user!;
  const token = signReviewToken(config.academyLinkSecret, { u: String(u.id), n: u.name, e: u.email });
  await audit(req, "academy.review_opened", "user", u.id);
  res.json({ url: `${config.academyUrl.replace(/\/$/, "")}/review/enter?t=${encodeURIComponent(token)}` });
});


// ---- Water XP rewards: a manager approves, declines or marks each one given ----------------------------------------

academyRouter.get("/academy/rewards", requireCap("academy"), async (_req, res) => {
  let claims: unknown[] = [];
  let error: string | null = notConnected();
  if (!error) {
    try {
      claims = (await call<{ claims: unknown[] }>("GET", "/link/rewards")).claims;
    } catch (e) {
      error = `The Academy didn't answer: ${(e as Error).message}`;
    }
  }
  res.json({ claims, error });
});

academyRouter.post("/academy/rewards/:id", requireCap("academy"), async (req, res) => {
  const id = idParam(req);
  const b = parse(z.object({ action: z.enum(["approve", "decline", "given"]), note: z.string().trim().max(300).optional() }), req.body);
  if (b.action === "decline" && !b.note) throw new HttpError(400, "Say why it's declined.");
  try {
    await call("POST", `/link/rewards/${id}`, { action: b.action, note: b.note || undefined, actor: actorName(req) });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(409, (e as Error).message);
  }
  await audit(req, `academy.reward_${b.action === "given" ? "given" : b.action + "d"}`, "academy_reward", id, { note: b.note || null });
  res.json({ ok: true });
});

// ---- Proving Ground: a manager watches a real task done at work and signs it off, point by point ------------------

academyRouter.get("/academy/proving", requireCap("academy"), async (_req, res) => {
  let requests: unknown[] = [];
  let error: string | null = notConnected();
  if (!error) {
    try {
      requests = (await call<{ requests: unknown[] }>("GET", "/link/proving")).requests;
    } catch (e) {
      error = `The Academy didn't answer: ${(e as Error).message}`;
    }
  }
  res.json({ requests, error });
});

academyRouter.post("/academy/proving/:id", requireCap("academy"), async (req, res) => {
  const id = idParam(req);
  const b = parse(z.object({ action: z.enum(["sign_off", "not_yet"]), seen: z.array(z.boolean()).max(10), note: z.string().trim().max(500).optional() }), req.body);
  if (b.action === "not_yet" && !b.note) throw new HttpError(400, "Say what to work on.");
  try {
    // never for themselves: the learner's employee record has this HR login's email
    const { request } = await call<{ request: { learner: { academyNumber: string } } }>("GET", `/link/proving/${id}`);
    const self = await one(
      `select 1 from academy_learners a left join employees e on e.id = a.employee_id
        where a.academy_number = $1 and (lower(e.email) = lower($2) or a.user_id = $3)`,
      [request.learner.academyNumber, req.user!.email, req.user!.id],
    );
    if (self) throw new HttpError(403, "Someone else must sign off your own task.");
    await call("POST", `/link/proving/${id}`, { action: b.action, seen: b.seen, note: b.note || undefined, actor: actorName(req) });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    // the Academy's own answer (a missing tick, already decided, no such request) passes through; anything else is a 409
    const status = (e as { status?: number }).status;
    throw new HttpError(status === 400 || status === 404 || status === 409 ? status : 409, (e as Error).message);
  }
  await audit(req, `academy.proving_${b.action === "sign_off" ? "signed_off" : "not_yet"}`, "academy_proving", id, { note: b.note || null });
  res.json({ ok: true });
});
