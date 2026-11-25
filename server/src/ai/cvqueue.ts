// Background CV reading for new applications (with a visible status per document).
// Applications only mark the CV "pending"; cvReadSweep() (every 30 s, and straight after
// an application) reads up to 3, one after the other, so the work survives restarts. Every
// outcome is stored on the document (done / failed with a readable reason) and failures in
// ai_usage. Each document is claimed in one statement, so two app instances (a deploy
// overlapping the old one) never read the same CV twice, and a finished CV is never read
// again by the queue. Passing trouble at the AI service is retried by itself (up to 3 tries
// in all); when AI comes on with a key, CVs that arrived while it was off, or failed because
// of the service or the key, are queued again, once.
import { aiEnabled, aiModel, aiSettings, failureKind, keyFingerprint, logUsage, PASSING_FAILURES, SERVICE_FAILURES } from "../ai.js";
import { one, q, tx } from "../db.js";
import { decryptBuffer, seal } from "../crypto.js";
import { HttpError } from "../http.js";
import { analyseCv, mergeCvIntoCandidate, ROLE_SETTING, type CvAnalysis, type CvVacancy } from "./cv.js";
import { roleChecksText } from "./cvroles.js";
import { DocReadError, pdfEncrypted, readDocument, type DocExtract } from "./documents.js";
import { SENIORITY } from "./adverts.js";

/** Manual "Read again" presses per document per day (each one is a paid AI call). */
export const MANUAL_READS_PER_DAY = 5;
const STALE = "interval '10 minutes'";
/** Automatic tries a document gets: the first reading and up to two more. */
export const MAX_TRIES = 3;
/** Minutes before the queue tries again after passing trouble: 2 after the first try, 6 after the second. */
export const retryMinutes = (attempts: number) => 2 * 3 ** Math.max(0, attempts - 1);

// ---------------------------------------------------------------- the vacancy a CV is read against

export async function vacancyContext(candidateId: number): Promise<{ vacancy: CvVacancy | null; vacancyId: number | null }> {
  const r = await one<{
    vacancy_id: number | null;
    title: string | null;
    seniority: string | null;
    department: string | null;
    summary: string | null;
    duties: string | null;
    requirements: string | null;
    min_experience_years: number | null;
    role_slug: string | null;
    role_title: string | null;
    role_department: string | null;
    role_duties: string[] | null;
  }>(
    `select c.vacancy_id, v.title, v.seniority, v.department, v.summary, v.duties, v.requirements, v.min_experience_years,
            r.slug as role_slug, r.title as role_title, r.department as role_department, r.duties as role_duties
       from candidates c left join vacancies v on v.id = c.vacancy_id left join job_roles r on r.id = coalesce(v.role_id, c.role_id)
      where c.id = $1`,
    [candidateId],
  );
  if (!r) return { vacancy: null, vacancyId: null };
  if (r.title)
    return {
      vacancyId: r.vacancy_id,
      vacancy: {
        title: r.title,
        seniority: r.seniority ? (SENIORITY[r.seniority] ?? r.seniority) : null,
        department: r.department || r.role_department,
        summary: r.summary,
        duties: r.duties,
        // the advertised minimum is a requirement like any other, so the CV comparison checks it
        requirements: [r.requirements, r.min_experience_years ? `Minimum ${r.min_experience_years} years' relevant experience (stated in the advert as essential)` : null]
          .filter(Boolean)
          .join("\n") || null,
        roleDuties: r.role_duties ?? [],
        setting: r.role_slug ? (ROLE_SETTING[r.role_slug] ?? null) : null,
        checks: roleChecksText(r.role_slug),
      },
    };
  if (r.role_title)
    return {
      vacancyId: null,
      vacancy: {
        title: r.role_title,
        department: r.role_department,
        roleDuties: r.role_duties ?? [],
        setting: r.role_slug ? (ROLE_SETTING[r.role_slug] ?? null) : null,
        checks: roleChecksText(r.role_slug),
      },
    };
  return { vacancy: null, vacancyId: null };
}

async function saveCvToCandidate(candidateId: number, documentId: number, cv: CvAnalysis, vacancyId: number | null) {
  await tx(async (c) => {
    const row = (await c.query("select email, details, ai_profile, anonymised_at from candidates where id = $1 for update", [candidateId])).rows[0];
    if (!row || row.anonymised_at) return;
    const m = mergeCvIntoCandidate(row, cv, { documentId, vacancyId, model: aiModel(), at: new Date().toISOString() });
    if (!m) return;
    await c.query("update candidates set ai_profile = $2, details = details || $3::jsonb, email = coalesce(email, $4) where id = $1", [
      candidateId,
      JSON.stringify(m.profile),
      JSON.stringify(m.details),
      m.email,
    ]);
  });
  // the CV's questions open the scorecard of an interview booked and not scored yet (22 Nov 2026)
  const { refreshCandidateQuestions } = await import("../routes/interviews.js");
  await refreshCandidateQuestions(candidateId, null).catch((e) => console.warn("Candidate questions not put in the scorecard", (e as Error).message));
}

// ---------------------------------------------------------------- reading one document

export type ReadResult = { kind: "cv"; extracted: CvAnalysis } | { kind: "document"; extracted: DocExtract };

type Claimed = { id: number; owner_type: string; owner_id: number; category: string; filename: string; mime: string; data: Buffer; extract_attempts: number };

const CLAIM = `extract_status = 'reading', extract_started_at = now(), extract_attempts = extract_attempts + 1,
               extract_error = null, extract_error_kind = null, extract_retry_at = null`;
const CLAIMED = "id, owner_type, owner_id, category, filename, mime, data, extract_attempts";

/** What the queue may take: waiting, cut off by a restart, or due for another try after passing trouble. */
const QUEUED = `(extract_status = 'pending'
   or (extract_status = 'reading' and extract_started_at < now() - ${STALE})
   or (extract_status = 'failed' and extract_retry_at <= now() and extract_attempts < ${MAX_TRIES}))`;

/** The oldest queued document, claimed in one statement (another instance skips it). */
async function claimNext() {
  return one<Claimed>(
    `update documents set ${CLAIM}
      where id = (select id from documents where ${QUEUED} order by uploaded_at limit 1 for update skip locked) and ${QUEUED}
      returning ${CLAIMED}`,
  );
}

/**
 * Read a stored document with AI now and save what was found. A candidate's CV gets the
 * vacancy-aware analysis (saved on the candidate as well); anything else gets the general
 * reading. Throws the friendly error, which is also stored on the document. For HR's Retry /
 * Read again: anything not being read right now can be read.
 */
export async function readStoredDocument(docId: number, opts: { userId?: number | null; label?: string } = {}): Promise<ReadResult> {
  const d = await one<Claimed>(
    `update documents set ${CLAIM}
      where id = $1 and (extract_status is distinct from 'reading' or extract_started_at < now() - ${STALE})
      returning ${CLAIMED}`,
    [docId],
  );
  if (!d) {
    if (await one("select 1 from documents where id = $1", [docId])) throw new HttpError(409, "This document is being read right now. Check back in a minute.");
    throw new HttpError(404, "Document not found");
  }
  return readClaimed(d, opts);
}

async function readClaimed(d: Claimed, opts: { userId?: number | null; label?: string }): Promise<ReadResult> {
  let buf: Buffer | null = null;
  try {
    buf = decryptBuffer(d.data);
    if (d.owner_type === "candidate" && d.category === "cv") {
      const ctx = await vacancyContext(d.owner_id);
      const cv = await analyseCv({ data: buf, mime: d.mime }, ctx.vacancy, { userId: opts.userId });
      await q("update documents set extracted = $2, extract_status = 'done', extracted_at = now(), extract_error = null where id = $1", [
        d.id,
        JSON.stringify({ kind: "cv", ...cv }),
      ]);
      await saveCvToCandidate(d.owner_id, d.id, cv, ctx.vacancyId);
      return { kind: "cv", extracted: cv };
    }
    const x = await readDocument(buf, d.mime, opts.label ?? `${d.category} (${d.filename})`, { userId: opts.userId, category: d.category });
    // an ID number or date of birth (ID documents only), bank details and a tax number are stored encrypted, never as
    // plain JSON
    const identity = x.idNumber || x.dateOfBirth ? seal({ idNumber: x.idNumber, dateOfBirth: x.dateOfBirth }) : null;
    const finance = x.bank || x.taxNumber || x.nextOfKin ? seal({ bank: x.bank, taxNumber: x.taxNumber, nextOfKin: x.nextOfKin }) : null;
    const stored = { kind: "document", ...x, idNumber: null, dateOfBirth: null, bank: null, taxNumber: null, nextOfKin: null, sealedIdentity: identity, sealedFinance: finance };
    await q("update documents set extracted = $2, extract_status = 'done', extracted_at = now(), extract_error = null where id = $1", [d.id, JSON.stringify(stored)]);
    return { kind: "document", extracted: x };
  } catch (e) {
    let err = e instanceof HttpError ? e : new HttpError(500, "Something went wrong reading this document. Please try again.");
    // refused by the AI: a PDF locked by whoever made it is the usual reason, so say so
    if (failureKind(e) === "request" && d.mime === "application/pdf" && buf && pdfEncrypted(buf))
      err = new HttpError(err.status, "This PDF is password-protected, so the AI can't open it. Save it without a password (or print it to PDF), then upload it again.");
    const kind = e instanceof DocReadError ? "document" : failureKind(e);
    // a CV that hit passing trouble at the AI service: the queue tries again by itself after a short wait
    const isCv = d.owner_type === "candidate" && d.category === "cv";
    const retryIn = isCv && PASSING_FAILURES.includes(kind) && d.extract_attempts < MAX_TRIES ? retryMinutes(d.extract_attempts) : null;
    await q(
      `update documents set extract_status = 'failed', extract_error = $2, extract_error_kind = $3,
              extract_retry_at = case when $4::int is null then null else now() + make_interval(mins => $4::int) end
        where id = $1`,
      [d.id, err.message, kind, retryIn],
    ).catch(() => {});
    // AI calls are already in ai_usage (structured() logs them); record the rest here
    if (e instanceof DocReadError || !(e instanceof HttpError)) {
      if (!(e instanceof HttpError)) console.error("document read failed", d.id, (e as Error).message);
      await logUsage({ feature: "cv", ok: false, error: err.message, kind, userId: opts.userId ?? null });
    }
    throw err;
  }
}

// ---------------------------------------------------------------- queue

/**
 * A document has just been stored: a candidate's CV is queued for reading when AI is on and
 * "read CVs automatically" is switched on; otherwise it's marked "off" so HR can read it later.
 */
/**
 * A candidate's CV just stored: queue it for reading, or say why it wasn't. read is HR's own choice when adding the
 * candidate (the owner, 24 Oct 2026); without it the AI settings decide. A CV HR chose not to read is never queued
 * by itself later: Read CV reads it.
 */
/** An employee's ID, bank letter or tax document is read as it's uploaded, for HR to add what it finds to the file. */
export const READ_FOR_FILE = new Set(["id", "bank", "tax", "payroll", "particulars"]);

export async function queueOnUpload(docId: number, doc: { ownerType: string; category: string }, opts: { read?: boolean } = {}) {
  // the owner, 10 Nov 2026 (asked): "AI reads it, I confirm" — read now; nothing goes on the file until HR adds it
  // a candidate's details form too: read on their file, and its reading moves with it when they're hired
  if ((doc.ownerType === "employee" && READ_FOR_FILE.has(doc.category)) || (doc.ownerType === "candidate" && doc.category === "particulars")) {
    if (!aiEnabled() || opts.read === false) return null;
    await q("update documents set extract_status = 'pending', extract_error = null, extract_error_kind = null where id = $1", [docId]);
    kickSweep();
    return "pending";
  }
  if (doc.ownerType !== "candidate" || doc.category !== "cv") return null;
  const on = aiEnabled();
  const auto = on && (opts.read ?? (await aiSettings()).autoReadCvOnApply);
  const status = auto ? "pending" : "off";
  const reason = auto ? null : opts.read === false ? "Not read: you chose not to read it with AI." : !on ? "AI was off when this CV arrived." : "Automatic CV reading is switched off (AI features).";
  const kind = auto ? null : opts.read === false ? "not_chosen" : !on ? "ai_off" : "switched_off";
  await q("update documents set extract_status = $2, extract_error = $3, extract_error_kind = $4 where id = $1", [docId, status, reason, kind]);
  if (auto) kickSweep();
  return status;
}

/** HR presses Retry / Read again: count today's presses for this document. */
export async function manualReadsToday(docId: number) {
  const r = await one<{ n: number }>(
    "select count(*)::int as n from audit_log where action = 'document.ai_read' and detail->>'documentId' = $1 and at > now() - interval '1 day'",
    [String(docId)],
  );
  return r?.n ?? 0;
}

let running = false;
/** The key (fingerprint) AI last came on with in this process, so CVs are queued again once per key. */
let requeuedFor = "";

/**
 * AI has come on with this key (after being off, or with a new or fixed key): queue again the
 * CVs that arrived while AI was off (if automatic reading is on) and those that failed because
 * of the AI service or its key, while they have tries left. Returns how many were queued.
 */
export async function requeueAfterAiBack() {
  const auto = (await aiSettings()).autoReadCvOnApply;
  const r = await q(
    `update documents set extract_status = 'pending', extract_error = null, extract_error_kind = null, extract_retry_at = null
      where owner_type = 'candidate' and category = 'cv'
        and ((extract_status = 'off' and extract_error_kind = 'ai_off' and $1)
             or (extract_status = 'failed' and extract_error_kind = any($2::text[]) and extract_attempts < $3))`,
    [auto, SERVICE_FAILURES, MAX_TRIES],
  );
  return r.rowCount ?? 0;
}

/** Read up to 3 queued CVs (oldest first). Called every 30 s by the server and after each application. */
export async function cvReadSweep() {
  if (running || !aiEnabled()) return;
  running = true;
  try {
    const key = keyFingerprint();
    if (requeuedFor !== key) {
      const n = await requeueAfterAiBack();
      requeuedFor = key;
      if (n) console.log(`AI is on: ${n} CV${n === 1 ? "" : "s"} queued to be read`);
    }
    // a read that was cut off by a restart is tried again, but not forever
    await q(
      `update documents set extract_status = 'failed', extract_error = 'Reading was interrupted. Press Retry to read it again.', extract_error_kind = 'interrupted'
        where extract_status = 'reading' and extract_started_at < now() - ${STALE} and extract_attempts >= ${MAX_TRIES}`,
    );
    for (let i = 0; i < 3; i++) {
      const d = await claimNext();
      if (!d) break;
      try {
        await readClaimed(d, {});
      } catch {
        // the reason is on the document (shown with a Retry button) and in ai_usage
      }
    }
  } finally {
    running = false;
  }
}

export function kickSweep() {
  setImmediate(() => cvReadSweep().catch((e) => console.error("CV sweep failed", (e as Error).message)));
}
