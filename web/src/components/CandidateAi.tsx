// AI insights on a candidate: CV analysis against the vacancy, overall summary, suggested interview questions.
import { useEffect, useRef, useState } from "react";
import { Sparkles, Loader2, RotateCcw, CheckCircle2, AlertTriangle, CircleHelp, Copy, FileText, Info, XCircle, MinusCircle, ListPlus, Plus, Check } from "lucide-react";
import { addQuestions } from "./CandidateQuestions";
import { api, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { AI_PAGE_CAPS } from "../aiAccess";
import { AiOffNotice, Badge, copyText, useLoad, useToast, type Tone } from "../ui";
import { SUITABILITY } from "./Documents";
import { CV_FLAG, cvCheck, cvFlags, type CvFlag, type CvFlagKind } from "@shared/cvcheck";
import "../styles/ai.css";
import { countOf } from "@shared/words";

type Evidence = { point: string; evidence: string | null };
type Status = "proven" | "transferable" | "gap" | "not_evidenced";
type Requirement = {
  requirement: string;
  essential?: boolean;
  basis?: "stated" | "role" | "implied";
  met: "yes" | "partly" | "no" | "unclear";
  /** Missing on a CV read before 24 Oct 2026. */
  status?: Status;
  finding?: string;
  /** A "Not on the CV" or gap row's finding as an interview question (25 Oct 2026). */
  question?: string;
  evidence: string | null;
};
type Question = { question: string; why: string; requirement?: string | null };
type Scenario = { scenario: string; tests: string; lookFor: string[] };
type Cv = {
  summary: string;
  /** duties are missing on a CV read before 24 Oct 2026. */
  employment: { employer: string; title: string | null; from: string | null; to: string | null; current: boolean; summary: string | null; duties?: string[]; peopleManaged: number | null }[];
  totalYears: number | null;
  totalYearsBasis: "dates" | "stated" | null;
  undatedJobs: number;
  management: { hasManaged: boolean | null; years: number | null; teamSize: number | null; evidence: string | null };
  relevantExperience: { summary: string; years: number | null };
  qualifications: { name: string; institution: string | null; year: string | null }[];
  certifications: string[];
  skills: string[];
  software: string[];
  driversLicence: string | null;
  otherLicences: string[];
  suitability: {
    rating: "strong" | "possible" | "weak" | null;
    rationale: string;
    /** essential and basis are missing on a CV read before 15 Oct 2026. */
    requirements: Requirement[];
  };
  /** Missing on a CV read before 15 Oct 2026. */
  careerAreas?: { area: string; years: number | null; evidence: string | null }[];
  strengths: (Evidence & { why?: string })[];
  concerns: Evidence[];
  /** Missing on a CV read before 24 Oct 2026. */
  scenarios?: Scenario[];
  missingInformation: string[];
  gaps: { from: string; to: string | null; months: number; uncertain: boolean }[];
  /** Missing on a CV read before 14 Oct 2026: worked out from the requirements and gaps. */
  flags?: CvFlag[];
  vacancyTitle: string | null;
};
/** Every list and part a reading has, empty where an older or partial reading lacks it. */
function wholeCv(cv: Partial<Cv>): Cv {
  const list = <T,>(v: T[] | null | undefined) => (Array.isArray(v) ? v : []);
  return {
    ...(cv as Cv),
    summary: cv.summary ?? "",
    employment: list(cv.employment),
    undatedJobs: cv.undatedJobs ?? 0,
    management: cv.management ?? { hasManaged: null, years: null, teamSize: null, evidence: null },
    relevantExperience: cv.relevantExperience ?? { summary: "", years: null },
    qualifications: list(cv.qualifications),
    certifications: list(cv.certifications),
    skills: list(cv.skills),
    software: list(cv.software),
    otherLicences: list(cv.otherLicences),
    suitability: { rating: cv.suitability?.rating ?? null, rationale: cv.suitability?.rationale ?? "", requirements: list(cv.suitability?.requirements) },
    strengths: list(cv.strengths),
    concerns: list(cv.concerns),
    missingInformation: list(cv.missingInformation),
    gaps: list(cv.gaps),
    totalYears: cv.totalYears ?? null,
    totalYearsBasis: cv.totalYearsBasis ?? null,
    driversLicence: cv.driversLicence ?? null,
    vacancyTitle: cv.vacancyTitle ?? null,
  };
}

type Summary = {
  overview: string;
  strengths: { point: string; source: string }[];
  concerns: { point: string; source: string }[];
  basis: string[];
};
type Profile = {
  cv?: Cv | null;
  documentId?: number | null;
  vacancyId?: number | null;
  generatedAt?: string | null;
  summary?: Summary | null;
  summaryAt?: string | null;
  summaryCvAt?: string | null;
  interviewQuestions?: Question[];
};
type CvDoc = { id: number; filename: string; extract_status: string | null; extract_error: string | null; extracted_at: string | null; uploaded_at: string };
type Data = {
  aiEnabled: boolean;
  canRun: boolean;
  profile: Profile | null;
  aiFilled: string[];
  cvDocuments: CvDoc[];
  vacancy: { id: number; title: string } | null;
  readsPerDay: number;
};

const SOURCE: Record<string, string> = { cv: "CV", screening: "Screening", assessment: "Assessment", interview: "Interview", references: "References" };
const FILLED: Record<string, string> = {
  email: "email",
  "details.currentEmployer": "current employer",
  "details.yearsExperience": "years of experience",
  "details.qualification": "qualification",
  "details.cvSummary": "CV summary",
};
const MET: Record<string, { icon: typeof CheckCircle2; tone: string; label: string }> = {
  yes: { icon: CheckCircle2, tone: "var(--good-fg)", label: "Shown" },
  partly: { icon: MinusCircle, tone: "var(--info-fg)", label: "Partly shown" },
  no: { icon: XCircle, tone: "var(--bad-fg)", label: "Not shown" },
  unclear: { icon: CircleHelp, tone: "var(--text-dim)", label: "Unclear" },
};
const fmtMonth = (s: string | null) => {
  if (!s) return "now";
  const [y, m] = s.split("-");
  return m ? new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("en-ZA", { month: "short", year: "numeric" }) : y;
};

export function CandidateAi({ candidateId, vacancyId }: { candidateId: number; vacancyId: number | null }) {
  const auth = useAuth();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.get<Data>(`/api/candidates/${candidateId}/ai`), [candidateId]);
  const [busy, setBusy] = useState<"cv" | "summary" | null>(null);

  const latest = data?.cvDocuments[0] ?? null;
  const reading = latest && (latest.extract_status === "pending" || latest.extract_status === "reading");
  const polls = useRef(0);
  useEffect(() => {
    if (!reading || !data?.aiEnabled || polls.current > 60) return;
    const t = setTimeout(() => {
      polls.current++;
      reload();
    }, 5000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, reading]);

  const run = async (what: "cv" | "summary") => {
    setBusy(what);
    try {
      await api.post(`/api/candidates/${candidateId}/ai/${what}`);
      toast(what === "cv" ? "The AI has read the CV again" : "Summary written. Check it before relying on it.");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
      polls.current = 0;
      reload();
    }
  };

  if (error)
    return (
      <div className="card card-pad">
        <h3 style={{ marginBottom: 8 }}>AI insights</h3>
        <div className="callout t-bad">{error}</div>
      </div>
    );
  if (!data)
    return (
      <div className="card card-pad muted" aria-busy="true">
        AI insights: loading…
      </div>
    );

  const p = data.profile ?? {};
  // a reading from before a part was added (or a partial one) gets that part empty, so the page always opens
  const cv = p.cv ? wholeCv(p.cv) : null;
  const ai = data.aiEnabled;
  const can = data.canRun && ai;
  const cvDoc = data.cvDocuments.find((d) => d.id === p.documentId) ?? null;
  const otherVacancy = !!cv && vacancyId != null && p.vacancyId != null && p.vacancyId !== vacancyId;
  const staleSummary = !!p.summary && !!p.generatedAt && p.summaryCvAt !== p.generatedAt;
  const questions = p.interviewQuestions ?? [];
  const scenarios = (!otherVacancy && cv?.scenarios) || [];
  const filled = data.aiFilled.map((k) => FILLED[k]).filter(Boolean);
  const fit = cv?.suitability?.rating && !otherVacancy ? SUITABILITY[cv.suitability.rating] : null;

  return (
    <div className="card">
      <div className="card-head ai-head">
        <h3 className="row" style={{ gap: 8 }}>
          <Sparkles size={17} color="var(--leaf)" /> AI insights
          {fit && <Badge tone={fit.tone}>{fit.label}</Badge>}
        </h3>
        {can && (
          <div className="row" style={{ gap: 6 }}>
            {latest && (
              <button className="btn btn-sm" disabled={!!busy || !!reading} onClick={() => run("cv")} title={`Read the latest CV again (up to ${data.readsPerDay} times a day)`}>
                {busy === "cv" ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />} {busy === "cv" ? "Reading…" : cv ? "Re-read CV" : "Read CV"}
              </button>
            )}
            <button className="btn btn-sm btn-primary" disabled={!!busy} onClick={() => run("summary")}>
              {busy === "summary" ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {busy === "summary" ? "Writing…" : p.summary ? "Refresh summary" : "Write summary"}
            </button>
          </div>
        )}
      </div>

      {!ai && (
        <div className="ai-section">
          <AiOffNotice what="AI insights" canOpen={AI_PAGE_CAPS.some((c) => auth.can(c))} />
        </div>
      )}

      {reading && (
        <div className="ai-section row" style={{ gap: 8 }} role="status">
          <Loader2 size={16} className="spin" />
          <span>
            {ai ? `The AI is reading ${latest!.filename}${data.vacancy ? ` against ${data.vacancy.title}` : ""}. This usually takes under a minute.` : "The CV is waiting for AI to be switched on."}
          </span>
        </div>
      )}
      {latest?.extract_status === "failed" && ai && (
        <div className="ai-section">
          <div className="callout t-bad">
            <b>The AI couldn't read {latest.filename}</b>
            {latest.extract_error ?? "Please try again."}
            {can && (
              <div style={{ marginTop: 8 }}>
                <button className="btn btn-sm" disabled={!!busy} onClick={() => run("cv")}>
                  {busy === "cv" ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />} Retry
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {!cv && !reading && (latest?.extract_status !== "failed" || !ai) && (
        <div className="ai-section muted">
          {!data.cvDocuments.length
            ? "No CV yet."
            : latest?.extract_status === "off" && ai
              ? `${latest.filename} hasn't been read by the AI yet.${can ? " Press Read CV to read it now." : ""}`
              : latest?.extract_status === "done"
                ? // read before the upgrade: only the summary was kept (shown with the candidate's details)
                  `${latest.filename} was read before the AI insights were added, so only its summary is kept. It hasn't been compared with ${data.vacancy ? data.vacancy.title : "a vacancy"} yet.${can ? " Press Read CV to compare it." : ""}`
                : "The CV hasn't been analysed yet."}
        </div>
      )}

      {p.summary && <SummaryBlock s={p.summary} at={p.summaryAt ?? null} stale={staleSummary} />}

      {cv && (
        <>
          {otherVacancy && (
            <div className="ai-section">
              <div className="callout t-warn">Read for a different vacancy.{can ? " Re-read it to compare." : ""}</div>
            </div>
          )}
          <FitBlock cv={cv} />
          <FlagsBlock cv={cv} readFor={p.vacancyId ?? null} linkedTo={vacancyId ?? null} />
          {checked(cv) ? (
            <EvidenceTabs cv={cv} candidateId={candidateId} canRun={can && !otherVacancy} onProfile={reload} />
          ) : (cv.strengths.length > 0 || cv.concerns.length > 0) && (
            <div className="ai-section">
              <details>
                <summary className="muted" style={{ cursor: "pointer" }}>
                  Strengths and things to check, with quotes
                </summary>
                <div className="grid grid-2" style={{ marginTop: 10 }}>
                  <EvidenceList title="Strengths" items={cv.strengths} icon={<CheckCircle2 size={16} color="var(--good-fg)" />} />
                  <EvidenceList title="To check" items={cv.concerns} icon={<AlertTriangle size={16} color="var(--warn-fg)" />} />
                </div>
              </details>
            </div>
          )}
        </>
      )}

      {(questions.length > 0 || scenarios.length > 0) && <InterviewBlock questions={questions} scenarios={scenarios} candidateId={candidateId} />}

      {cv && <FactsBlock cv={cv} />}

      {(cv || p.summary) && (
        <div className="ai-foot">
          <Info size={13} />
          <span>
            Suggestions only: check them against the CV and your own judgement.
            {cv && p.generatedAt ? ` CV read ${fmtDateTime(p.generatedAt)}${cvDoc ? ` from ${cvDoc.filename}` : ""}.` : ""}
            {filled.length ? ` Filled in from the CV by the AI: ${filled.join(", ")}.` : ""}
          </span>
        </div>
      )}
    </div>
  );
}

function SummaryBlock({ s, at, stale }: { s: Summary; at: string | null; stale: boolean }) {
  return (
    <div className="ai-section stack" style={{ gap: 10 }}>
      <div className="row-between">
        <span className="label">Summary</span>
        <span className="dim">{s.basis.length ? `Based on: ${s.basis.join(", ")}` : ""}{at ? ` · ${fmtDateTime(at)}` : ""}</span>
      </div>
      {stale && <div className="callout t-warn">The CV changed since this summary. Refresh it.</div>}
      <p style={{ margin: 0 }}>{s.overview}</p>
      {(s.strengths.length > 0 || s.concerns.length > 0) && (
        <div className="grid grid-2">
          <SourcedList title="Strengths" items={s.strengths} icon={<CheckCircle2 size={16} color="var(--good-fg)" />} />
          <SourcedList title="Concerns" items={s.concerns} icon={<AlertTriangle size={16} color="var(--warn-fg)" />} />
        </div>
      )}
    </div>
  );
}

function SourcedList({ title, items, icon }: { title: string; items: { point: string; source: string }[]; icon: React.ReactNode }) {
  return (
    <div>
      <div className="label" style={{ marginBottom: 6 }}>{title}</div>
      {!items.length ? (
        <div className="dim">None noted.</div>
      ) : (
        <ul className="ai-list">
          {items.map((x, i) => (
            <li key={i}>
              {icon}
              <span>
                {x.point} <Badge tone="dim">{SOURCE[x.source] ?? x.source}</Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EvidenceList({ title, items, icon }: { title: string; items: Evidence[]; icon: React.ReactNode }) {
  return (
    <div>
      <div className="label" style={{ marginBottom: 6 }}>{title} (from the CV)</div>
      {!items.length ? (
        <div className="dim">None noted.</div>
      ) : (
        <ul className="ai-list">
          {items.map((x, i) => (
            <li key={i}>
              {icon}
              <span>
                {x.point}
                {x.evidence && <blockquote className="ai-evidence">“{x.evidence}”</blockquote>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const FLAG_ICON: Record<CvFlagKind, { icon: typeof CheckCircle2; color: string }> = {
  strong: { icon: CheckCircle2, color: "var(--good-fg)" },
  lacks: { icon: XCircle, color: "var(--warn-fg)" },
  ask: { icon: CircleHelp, color: "var(--info-fg)" },
};

/** What HR scans first: strong in, lacks and ask about, a few words each; the quote is on the chip's tooltip. */
function FlagsBlock({ cv, readFor, linkedTo }: { cv: Cv; readFor: number | null; linkedTo: number | null }) {
  const check = cvCheck(cv, readFor, linkedTo);
  if (!check) return null;
  const quotes = new Map(cvFlags(cv).map((f) => [`${f.kind}:${f.topic}`, f.evidence ?? null]));
  const kinds = (["strong", "lacks", "ask"] as const).filter((k) => check[k].length);
  if (!kinds.length) return null;
  return (
    <div className="ai-section cv-flags" data-testid="cv-flags">
      {kinds.map((k) => {
        const { icon: Icon, color } = FLAG_ICON[k];
        return (
          <div key={k} className={`cv-flag-col cv-${k}`}>
            <div className="label">
              <Icon size={14} color={color} aria-hidden="true" /> {CV_FLAG[k].label}
            </div>
            <ul className="cv-flag-list">
              {check[k].map((t) => {
                const q = quotes.get(`${k}:${t}`);
                return (
                  <li key={t} className="cv-flag" title={q ? `“${q}”` : undefined}>
                    {t}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

function FitBlock({ cv }: { cv: Cv }) {
  const s = cv.suitability?.rating ? SUITABILITY[cv.suitability.rating] : null;
  // on a CV read since 24 Oct 2026 the rows are in the tabs below
  const reqs = checked(cv) ? [] : reqsOf(cv);
  return (
    <div className="ai-section stack" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 8 }}>
        <span className="label">{cv.vacancyTitle ? `Fit for ${cv.vacancyTitle}` : "Fit for the role"}</span>
        {s ? <Badge tone={s.tone as Tone}>{s.label}</Badge> : <Badge tone="dim">Not compared</Badge>}
      </div>
      <div>{cv.suitability?.rationale}</div>
      {reqs.length > 0 && (
        <details>
          <summary className="muted" style={{ cursor: "pointer" }}>
            Requirements checked ({reqs.filter((r) => r.met === "yes").length} of {reqs.length} shown on the CV)
          </summary>
          <div style={{ marginTop: 8 }}>
            {reqs.map((r, i) => {
              const m = MET[r.met] ?? MET.unclear;
              const Icon = m.icon;
              return (
                <div key={i} className="ai-req">
                  <Icon size={16} color={m.tone} aria-label={m.label} />
                  <div>
                    {r.requirement} <span className="dim">· {m.label}{r.essential ? " · essential" : ""}{r.basis === "implied" ? " · from the role" : ""}</span>
                    {r.evidence && <blockquote className="ai-evidence">“{r.evidence}”</blockquote>}
                  </div>
                </div>
              );
            })}
          </div>
        </details>
      )}
    </div>
  );
}

/** A CV read since 24 Oct 2026: each need is proven, transferable, a gap or not on the CV. */
/**
 * The requirements the reading checked. A reading made before they were listed (or a partial one) has none: the page
 * shows what it has instead of failing to open (found 17 Nov 2026: "Cannot read properties of undefined").
 */
const reqsOf = (cv: Cv) => cv.suitability?.requirements ?? [];
const checked = (cv: Cv) => reqsOf(cv).some((r) => r.status);

const STATUS: Record<Status, { label: string; icon: typeof CheckCircle2; tone: string }> = {
  proven: { label: "Proven", icon: CheckCircle2, tone: "var(--good-fg)" },
  transferable: { label: "Transferable", icon: MinusCircle, tone: "var(--info-fg)" },
  gap: { label: "Gaps", icon: XCircle, tone: "var(--bad-fg)" },
  not_evidenced: { label: "Not on the CV", icon: CircleHelp, tone: "var(--text-dim)" },
};
type EvidenceTab = Status | "verify";
const TABS: EvidenceTab[] = ["proven", "transferable", "gap", "not_evidenced", "verify"];

/** The needs of the role by what the CV shows, essential ones first; other strengths with the proven, other doubts under To verify. */
function EvidenceTabs({ cv, candidateId, canRun, onProfile }: { cv: Cv; candidateId: number; canRun: boolean; onProfile: () => void }) {
  const toast = useToast();
  const { can } = useAuth();
  const mayAdd = can("interview");
  const [writing, setWriting] = useState(false);
  const [added, setAdded] = useState<Set<string>>(() => new Set());
  const rows = (s: Status) => reqsOf(cv).filter((r) => r.status === s).sort((a, b) => Number(!!b.essential) - Number(!!a.essential));
  const count = (t: EvidenceTab) => (t === "verify" ? cv.concerns.length : rows(t).length + (t === "proven" ? cv.strengths.length : 0));
  const tabs = TABS.filter((t) => count(t) > 0);
  const [pick, setPick] = useState<EvidenceTab | null>(null);
  const tab = pick && tabs.includes(pick) ? pick : tabs[0];
  if (!tab) return null;
  // "Not on the CV" and gaps: each finding as it is, with its question to ask (the owner, 25 Oct 2026)
  const asks = tab === "gap" || tab === "not_evidenced";
  const shown = asks ? rows(tab) : [];
  const unasked = shown.filter((r) => r.finding && !r.question).length;
  const qs = shown.map((r) => r.question).filter((x): x is string => !!x);
  const write = async () => {
    setWriting(true);
    try {
      await api.post(`/api/candidates/${candidateId}/ai/cv-questions`);
      onProfile();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setWriting(false);
    }
  };
  const add = (texts: string[]) =>
    addQuestions(candidateId, texts, "cv").then(
      (r) => (setAdded((s) => new Set([...s, ...texts])), toast(r.added ? `Added to their questions to ask (${r.added})` : "Already on their questions to ask")),
      (e) => toast((e as Error).message, true),
    );
  return (
    <div className="ai-section stack" style={{ gap: 10 }} data-testid="cv-evidence">
      <div className="cv-tabs">
        <div className="seg" role="group" aria-label="What the CV shows">
          {tabs.map((t) => (
            <button key={t} type="button" aria-pressed={t === tab} onClick={() => setPick(t)}>
              {t === "verify" ? "To verify" : STATUS[t].label} {count(t)}
            </button>
          ))}
        </div>
      </div>
      {asks && ((canRun && unasked > 0) || (mayAdd && qs.length > 0)) && (
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          {canRun && unasked > 0 && (
            <button className="btn btn-sm btn-primary" disabled={writing} onClick={() => void write()} data-testid="cv-gap-write">
              {writing ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {writing ? "Writing…" : "Turn into questions"}
            </button>
          )}
          {mayAdd && qs.length > 0 && (
            <button className="btn btn-sm" disabled={qs.every((x) => added.has(x))} onClick={() => void add(qs)} data-testid="cv-gap-add-all">
              <ListPlus size={14} /> {qs.every((x) => added.has(x)) ? "Added" : `Add all to questions to ask (${qs.length})`}
            </button>
          )}
        </div>
      )}
      <div>
        {tab === "verify"
          ? cv.concerns.map((c, i) => (
              <div key={i} className="ai-req">
                <AlertTriangle size={16} color="var(--warn-fg)" aria-hidden="true" />
                <div>
                  {c.point}
                  {c.evidence && <blockquote className="ai-evidence">“{c.evidence}”</blockquote>}
                </div>
              </div>
            ))
          : (
            <>
              {rows(tab).map((r, i) => {
                const { icon: Icon, tone } = STATUS[tab];
                return (
                  <div key={i} className="ai-req">
                    <Icon size={16} color={tone} aria-hidden="true" />
                    <div>
                      <b>{r.requirement}</b>
                      {(r.essential || r.basis === "stated") && <span className="dim"> · {[r.essential && "essential", r.basis === "stated" && "in the advert"].filter(Boolean).join(" · ")}</span>}
                      {r.finding && <div>{r.finding}</div>}
                      {asks && r.question && (
                        <div className="ai-gapq" data-testid="cv-gap-question">
                          <span>{r.question}</span>
                          {mayAdd && (
                            <button
                              type="button"
                              className="icon-btn"
                              disabled={added.has(r.question)}
                              aria-label={added.has(r.question) ? "Added to their questions" : "Add to their questions to ask"}
                              title={added.has(r.question) ? "Added" : "Add to their questions to ask"}
                              onClick={() => void add([r.question!])}
                            >
                              {added.has(r.question) ? <Check size={15} /> : <Plus size={15} />}
                            </button>
                          )}
                        </div>
                      )}
                      {r.evidence && <blockquote className="ai-evidence">“{r.evidence}”</blockquote>}
                    </div>
                  </div>
                );
              })}
              {tab === "proven" &&
                cv.strengths.map((x, i) => (
                  <div key={`s${i}`} className="ai-req">
                    <CheckCircle2 size={16} color="var(--good-fg)" aria-hidden="true" />
                    <div>
                      {x.point}
                      {x.why ? ` ${x.why}` : ""}
                      {x.evidence && <blockquote className="ai-evidence">“{x.evidence}”</blockquote>}
                    </div>
                  </div>
                ))}
            </>
          )}
      </div>
    </div>
  );
}

/** Questions for the interview and, from a CV read since 24 Oct 2026, scenarios that test what the CV can't show. */
function InterviewBlock({ questions, scenarios, candidateId }: { questions: Question[]; scenarios: Scenario[]; candidateId: number }) {
  const toast = useToast();
  const { can } = useAuth();
  const [added, setAdded] = useState(false);
  const addAll = () =>
    addQuestions(
      candidateId,
      questions.map((q) => q.question),
      "cv",
    ).then(
      (r) => (setAdded(true), toast(r.added ? `Added to their questions to ask (${r.added})` : "Already on their questions to ask")),
      (e) => toast((e as Error).message, true),
    );
  const [pick, setPick] = useState<"questions" | "scenarios">("questions");
  const tab = pick === "scenarios" && scenarios.length ? "scenarios" : questions.length ? "questions" : "scenarios";
  const copy = () =>
    copyText(
      tab === "questions"
        ? questions.map((q, i) => `${i + 1}. ${q.question}`).join("\n")
        : scenarios.map((x, i) => `${i + 1}. ${x.scenario}\n${x.lookFor.map((l) => `   - ${l}`).join("\n")}`).join("\n\n"),
    ).then(() => toast(tab === "questions" ? "Questions copied" : "Scenarios copied"));
  return (
    <div className="ai-section">
      <div className="row-between" style={{ marginBottom: 8, gap: 8 }}>
        {questions.length > 0 && scenarios.length > 0 ? (
          <div className="seg" role="group" aria-label="For the interview">
            <button type="button" aria-pressed={tab === "questions"} onClick={() => setPick("questions")}>
              Questions {questions.length}
            </button>
            <button type="button" aria-pressed={tab === "scenarios"} onClick={() => setPick("scenarios")}>
              Scenarios {scenarios.length}
            </button>
          </div>
        ) : (
          <span className="label">{tab === "questions" ? "Questions to ask in the interview" : "Scenarios for the interview"}</span>
        )}
        <div className="row" style={{ gap: 4 }}>
          {tab === "questions" && can("interview") && (
            <button className="btn btn-sm" onClick={() => void addAll()} disabled={added} data-testid="add-cv-questions">
              <ListPlus size={14} /> {added ? "Added" : "Add to questions to ask"}
            </button>
          )}
          <button className="btn btn-sm btn-ghost" onClick={copy}>
            <Copy size={14} /> Copy
          </button>
        </div>
      </div>
      {tab === "questions" ? (
        <ol className="ai-qs">
          {questions.map((q, i) => (
            <li key={i}>
              {q.question}
              <span className="why">
                {q.why}
                {q.requirement ? ` · ${q.requirement}` : ""}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <ol className="ai-qs">
          {scenarios.map((x, i) => (
            <li key={i}>
              {x.scenario}
              {x.tests && <span className="why">{x.tests}</span>}
              {x.lookFor.length > 0 && (
                <ul className="cv-duties">
                  {x.lookFor.map((l, j) => (
                    <li key={j}>{l}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function FactsBlock({ cv }: { cv: Cv }) {
  const current = cv.employment.find((e) => e.current);
  const m = cv.management;
  const rows: [string, React.ReactNode][] = [];
  if (current) rows.push(["Current job", [current.title, current.employer].filter(Boolean).join(", ")]);
  if (cv.totalYears != null)
    rows.push(["Experience", `About ${cv.totalYears} years ${cv.totalYearsBasis === "dates" ? "(from the dates on the CV)" : "(as stated on the CV)"}`]);
  if (m.hasManaged != null)
    rows.push([
      "Managed people",
      m.hasManaged ? ["Yes", m.years != null ? `${m.years} years` : null, m.teamSize ? `team of up to ${m.teamSize}` : null].filter(Boolean).join(", ") : "Not shown on the CV",
    ]);
  if (cv.careerAreas?.length)
    rows.push(["Career", cv.careerAreas.map((a) => (a.years ? `${a.area} (${a.years} ${a.years === 1 ? "year" : "years"})` : a.area)).join(" · ")]);
  if (cv.relevantExperience.summary) rows.push(["Relevant experience", cv.relevantExperience.summary]);
  if (cv.qualifications.length)
    rows.push(["Qualifications", cv.qualifications.map((q) => [q.name, q.institution].filter(Boolean).join(", ") + (q.year ? ` (${q.year})` : "")).join("; ")]);
  if (cv.certifications.length) rows.push(["Certificates", cv.certifications.join(", ")]);
  rows.push(["Driver's licence", cv.driversLicence ?? "Not mentioned"]);
  if (cv.otherLicences.length) rows.push(["Other licences", cv.otherLicences.join(", ")]);
  return (
    <>
      <div className="ai-section">
        <span className="label">From the CV</span>
        <dl className="ai-facts">
          {rows.map(([k, v]) => (
            <div key={k} style={{ display: "contents" }}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      {(cv.gaps.length > 0 || cv.missingInformation.length > 0) && (
        <div className="ai-section grid grid-2">
          <div>
            <div className="label" style={{ marginBottom: 6 }}>Gaps between jobs</div>
            {!cv.gaps.length ? (
              <div className="dim">None found in the dates.</div>
            ) : (
              <ul className="ai-list">
                {cv.gaps.map((g, i) => (
                  <li key={i}>
                    <CircleHelp size={16} color="var(--text-dim)" />
                    <span>
                      {fmtMonth(g.from)} to {fmtMonth(g.to)} ({g.months} months){g.uncertain ? <span className="dim"> · some jobs have no dates</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <div className="label" style={{ marginBottom: 6 }}>Missing details</div>
            {!cv.missingInformation.length ? (
              <div className="dim">Nothing important missing.</div>
            ) : (
              <ul className="ai-list">
                {cv.missingInformation.map((x, i) => (
                  <li key={i}>
                    <CircleHelp size={16} color="var(--text-dim)" />
                    <span>{x}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {(cv.skills.length > 0 || cv.software.length > 0 || cv.employment.length > 0) && (
        <div className="ai-section">
          <details>
            <summary className="muted" style={{ cursor: "pointer" }}>
              Work history, skills and systems
            </summary>
            <div className="stack" style={{ gap: 12, marginTop: 10 }}>
              {cv.employment.length > 0 && (
                <ul className="ai-list">
                  {cv.employment.map((e, i) => (
                    <li key={i}>
                      <FileText size={16} color="var(--text-dim)" />
                      <span>
                        <b>{e.title ?? "Role not stated"}</b>, {e.employer}{" "}
                        <span className="dim">
                          {e.from ? fmtMonth(e.from) : "?"} to {e.current ? "now" : e.to ? fmtMonth(e.to) : "?"}
                          {e.peopleManaged ? ` · managed ${e.peopleManaged}` : ""}
                        </span>
                        {e.summary && <div className="dim">{e.summary}</div>}
                        {!!e.duties?.length && (
                          <ul className="cv-duties">
                            {e.duties.map((d, j) => (
                              <li key={j}>{d}</li>
                            ))}
                          </ul>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {cv.undatedJobs > 0 && <div className="dim">{countOf(cv.undatedJobs, "job")} on the CV {cv.undatedJobs === 1 ? "has" : "have"} no clear dates.</div>}
              {cv.skills.length > 0 && (
                <div>
                  <div className="label" style={{ marginBottom: 6 }}>Skills</div>
                  <div className="ai-chips">{cv.skills.map((s) => <span key={s} className="ai-chip">{s}</span>)}</div>
                </div>
              )}
              {cv.software.length > 0 && (
                <div>
                  <div className="label" style={{ marginBottom: 6 }}>Software and systems</div>
                  <div className="ai-chips">{cv.software.map((s) => <span key={s} className="ai-chip">{s}</span>)}</div>
                </div>
              )}
            </div>
          </details>
        </div>
      )}
    </>
  );
}
