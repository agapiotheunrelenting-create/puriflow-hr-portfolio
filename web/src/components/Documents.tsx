import { Link } from "react-router-dom";
import { countsAs } from "@shared/onfile";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FileText, FileDown, Upload, Download, Trash2, Sparkles, Lock, Eye, Loader2, AlertTriangle, RotateCcw, Clock, BadgeCheck, Send, CalendarClock, PenLine } from "lucide-react";
import { SendForSigning } from "./SendForSigning";
import { MoreMenu } from "./MoreMenu";
import { AddToFile, type BankFound } from "./AddToFile";
import { saToday } from "@shared/sa-time";
import { api, downloadFile, fmtDate, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { Badge, Modal, useLoad, useToast, type Tone } from "../ui";
import { UnlockButton, requestUnlock, useProtected } from "./Protected";
import "../styles/ai.css";
import { smallerPhoto } from "../photos";
import { DocViewer, viewable } from "../docs";
import { AI_PAGE_CAPS } from "../aiAccess";

type ExtractStatus = "pending" | "reading" | "done" | "failed" | "off" | null;
type Doc = {
  id: number;
  category: string;
  filename: string;
  mime: string;
  size: number;
  sensitive: boolean;
  uploaded_at: string;
  has_extract: boolean;
  uploaded_by: string | null;
  locked?: boolean;
  extract_status: ExtractStatus;
  extract_error: string | null;
  extracted_at: string | null;
  in_contract?: boolean;
  in_hr_document?: boolean;
  /** The file of a replaced, cancelled or voided version: it may be deleted. */
  old_version?: boolean;
  /** an earlier version or a second copy of a contract or HR document: under "Earlier versions" (22 Nov 2026) */
  earlier?: boolean;
  /** Why it stays on file (a current contract or document, a knowledge check's result); null when it may be deleted. */
  keep_reason?: string | null;
  /** The record an employee's file came from (edited there), and whether it can go out for signing now. */
  source?: { kind: "contract" | "hrdoc" | "letter"; id: number; can_send: boolean } | null;
  verified_at?: string | null;
  /** a details form with an ID number in it (shared/onfile.ts countsAs) */
  id_inside?: boolean | null;
  verified_by?: string | null;
  /** An ID document the AI has read: its number against the one on the record. */
  id_match?: "same" | "different" | null;
  /** the name the AI read on an ID document, against the name on file */
  name_match?: "same" | "different" | null;
  /** a licence, PrDP or work permit: when it runs out (the reminders use it) */
  expires_on?: string | null;
};
type Extract = {
  documentType: string;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  idNumber: string | null;
  dateOfBirth: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  currentEmployer: string | null;
  currentTitle: string | null;
  yearsExperience: number | null;
  highestQualification: string | null;
  qualifications: { name: string; institution: string | null; year: string | null }[];
  employmentHistory: { employer: string; title: string | null; from: string | null; to: string | null; summary: string | null }[];
  skills: string[];
  driversLicence: string | null;
  summary: string;
  issues: string[];
  /** from a bank confirmation letter, for people who see protected details */
  bank?: BankFound | null;
  /** from a tax document or the payroll form, for people who see protected details */
  taxNumber?: string | null;
  /** from the payroll form: the first next of kin */
  nextOfKin?: { name: string | null; cell: string | null; relationship?: string | null } | null;
};
/** The CV analysis as stored on a CV document (the full view is in CandidateAi). */
type CvExtract = {
  kind: "cv";
  summary: string;
  contact: { email: string | null; phone: string | null; location: string | null };
  employment: { employer: string; title: string | null; from: string | null; to: string | null; current: boolean }[];
  totalYears: number | null;
  qualifications: { name: string; institution: string | null; year: string | null }[];
  driversLicence: string | null;
  management: { hasManaged: boolean | null; years: number | null; teamSize: number | null };
  suitability: { rating: "strong" | "possible" | "weak" | null; rationale: string };
  missingInformation: string[];
  gaps: { from: string; to: string | null; months: number }[];
  vacancyTitle: string | null;
};
type Reading = { kind: "cv"; x: CvExtract } | { kind: "document"; x: Extract };

export const CATEGORY_LABELS: Record<string, string> = {
  cv: "CV",
  id: "ID / passport",
  certificate: "Certificate",
  licence: "Driver's licence",
  prdp: "Professional driving permit (PrDP)",
  bank: "Bank confirmation",
  final_pay: "Final pay calculation",
  tax: "Tax number / IRP5",
  address: "Proof of address",
  payslip: "Payslip",
  contract: "Contract",
  letter: "Letter",
  undertaking: "Confidentiality undertaking",
  warning: "Written warning",
  final_warning: "Final written warning",
  disciplinary: "Disciplinary document",
  grievance: "Grievance",
  termination: "Termination",
  duties: "Duties & Responsibilities",
  review: "Performance review",
  knowledge: "Knowledge check",
  appointment: "Letter of appointment / employment",
  verification: "Employment verification letter",
  qualification: "Qualification",
  sponsorship: "Sponsorship letter",
  work_permit: "Work permit",
  supporting: "Supporting document",
  medical: "Medical certificate",
  payroll: "Payroll form (employee particulars)",
  particulars: "Personal details & documents",
  other: "Other",
};
const SENSITIVE = new Set(["id", "certificate", "qualification", "work_permit", "licence", "prdp", "bank", "tax", "address", "payslip", "medical", "final_pay"]);

export const SUITABILITY: Record<string, { label: string; tone: Tone }> = {
  strong: { label: "Strong match", tone: "good" },
  possible: { label: "Possible match", tone: "info" },
  weak: { label: "Weak match", tone: "warn" },
};

/** CV analysis → the fields the candidate page knows how to apply. */
function cvToFields(x: CvExtract): Partial<Extract> {
  const current = x.employment.find((e) => e.current);
  const q = x.qualifications[0];
  return {
    email: x.contact.email,
    phone: x.contact.phone,
    currentEmployer: current?.employer ?? null,
    yearsExperience: x.totalYears,
    highestQualification: q ? [q.name, q.institution].filter(Boolean).join(", ") : null,
    summary: x.summary,
  };
}

function AiState({ d, ai, canRead, busy, onRead, onView }: { d: Doc; ai: boolean; canRead: boolean; busy: boolean; onRead: () => void; onView: () => void }) {
  const st: ExtractStatus = d.extract_status ?? (d.has_extract ? "done" : null);
  if (d.locked || !st) return null;
  if (st === "pending" || st === "reading" || busy)
    return (
      <span className="doc-ai t-text-info">
        {st === "pending" && !busy ? <Clock size={13} /> : <Loader2 size={13} className="spin" />}
        {st === "pending" && !busy ? (ai ? "Waiting for the AI to read it" : "Waiting: AI is off") : "AI is reading this…"}
      </span>
    );
  if (st === "done")
    return (
      <button className="btn btn-ghost btn-sm" style={{ minHeight: 24, padding: "0 6px", marginLeft: -6 }} onClick={onView}>
        <Sparkles size={13} color="var(--leaf)" /> Read by AI{d.extracted_at ? ` · ${fmtDateTime(d.extracted_at)}` : ""} · view
      </button>
    );
  if (st === "failed")
    return (
      <span className="stack" style={{ gap: 2 }}>
        <span className="row" style={{ gap: 8 }}>
          <span className="doc-ai t-text-bad">
            <AlertTriangle size={13} /> The AI couldn't read this
          </span>
          {ai && canRead && (
            <button className="btn btn-sm" style={{ minHeight: 24 }} onClick={onRead}>
              <RotateCcw size={13} /> Retry
            </button>
          )}
        </span>
        {d.extract_error && <span className="doc-ai-error">{d.extract_error}</span>}
      </span>
    );
  // off: arrived while AI or automatic reading was off
  return (
    <span className="row" style={{ gap: 8 }}>
      <span className="doc-ai t-text-dim" title={d.extract_error ?? undefined}>
        Not read by AI{d.extract_error ? `: ${d.extract_error.replace(/\.$/, "")}` : ""}
      </span>
      {ai && canRead && (
        <button className="btn btn-sm" style={{ minHeight: 24 }} onClick={onRead}>
          <Sparkles size={13} /> Read now
        </button>
      )}
    </span>
  );
}

/** A group of the personnel file: the kinds of document it holds, and the ones every employee should have. */
export type FileSection = { label: string; categories: string[]; core?: { category: string; label: string }[] };

const addDaysIso = (d: string, n: number) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n)).toISOString().slice(0, 10);

/** Documents that run out (the owner, 5 Nov 2026): their expiry date drives the reminders. */
const EXPIRES = new Set(["licence", "prdp", "work_permit"]);

/** Documents HR checks against the original and ticks as verified (the owner, 5 Nov 2026). */
// a details form too: ticked once HR has checked the ID attached to it, it counts as the ID (shared/onfile.ts countsAs)
const VERIFIABLE = new Set(["id", "qualification", "certificate", "licence", "prdp", "work_permit", "bank", "tax", "address", "particulars"]);

/** A candidate's application documents (the owner, 5 Nov 2026): the CV and the ID are needed, degrees and certificates if they have them. */
export const APPLICATION_FILE: FileSection[] = [
  { label: "CV", categories: ["cv"], core: [{ category: "cv", label: "CV" }] },
  { label: "ID or passport", categories: ["id"], core: [{ category: "id", label: "ID" }] },
  { label: "Degrees & certificates", categories: ["qualification", "certificate"] },
  // their details form with the documents they attached (Puriflow Forms, 16 Nov 2026)
  { label: "Details & documents", categories: ["particulars"] },
  { label: "Other", categories: ["licence", "sponsorship", "other"] },
];
/** What the upload link can ask for, from what's missing. */
export type AskKind = "cv" | "id" | "qualifications";

/** An employee's ID, bank letter or tax document is read as it's uploaded (server: ai/cvqueue.ts READ_FOR_FILE). */
const READ_FOR_FILE = new Set(["id", "bank", "tax", "payroll", "particulars"]);

/** Sent when a personnel file changes (upload, delete, a reading, a tick), for the rest of the employee page. */
export const FILE_CHANGED = "hr:file-changed";

/** Where an employee's file is edited: its contract, its HR document, or the letter (opened to correct it). */
const editLink = (src: NonNullable<Doc["source"]>, employeeId: number) =>
  src.kind === "contract" ? `/contracts/${src.id}` : src.kind === "hrdoc" ? `/hr-documents/${src.id}` : `/letters?employee=${employeeId}&correct=${src.id}`;

export function DocumentsCard({
  ownerType,
  ownerId,
  categories,
  onApply,
  canEdit = true,
  checklist,
  extra,
  title = "Documents",
  onAsk,
  openAt,
}: {
  ownerType: "candidate" | "employee";
  ownerId: number;
  categories: string[];
  onApply?: (fields: Partial<Extract>) => void;
  canEdit?: boolean;
  /** the personnel file's sections: counts per section, and a click shows that section and uploads into it */
  checklist?: FileSection[];
  /** shown under the checklist (e.g. the HR documents still being drafted) */
  extra?: ReactNode;
  title?: string;
  /** Ask the candidate for what's missing (an upload link): called with what isn't on file yet. */
  onAsk?: (missing: AskKind[]) => void;
  /** opened from the onboarding checklist (Copy of ID, the undertaking): that kind's section, ready to upload into */
  openAt?: { category: string; n: number } | null;
}) {
  const toast = useToast();
  const { can } = useAuth();
  const { data, error, reload } = useLoad(
    () => api.get<{ documents: Doc[]; aiEnabled: boolean; canChange: boolean; readsPerDay: number }>(`/api/documents?ownerType=${ownerType}&ownerId=${ownerId}`),
    [ownerId],
  );
  // after any change to the file, the rest of the employee page (the onboarding checklist, the details) catches up
  const changed = () => {
    reload();
    window.dispatchEvent(new CustomEvent(FILE_CHANGED, { detail: { ownerType, ownerId } }));
  };
  // Send for signing from the file itself (the owner, 10 Nov 2026: "Im trying to edit these and send as a link for her
  // to sign but i dont see an option"), with that document ticked
  const [sending, setSending] = useState<string | null>(null);
  const [cat, setCat] = useState(categories[0]);
  // Upload opens the list of document types; choosing one opens the file picker (the owner, 15 Oct 2026: choosing a
  // type in a dropdown seemed to do nothing). A protected type asks for the password first, then for the file.
  const [menu, setMenu] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const { mayUnlock } = useProtected();
  const [section, setSection] = useState<FileSection | null>(null);
  // one contract, one copy (the owner, 22 Nov 2026): earlier versions out of sight until asked for
  const [showEarlier, setShowEarlier] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!openAt) return;
    const s = checklist?.find((x) => x.categories.includes(openAt.category));
    if (s) setSection(s);
    if (categories.includes(openAt.category)) setCat(openAt.category);
    window.setTimeout(() => cardRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }), 80);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAt?.n]);
  const [busy, setBusy] = useState<number | "up" | null>(null);
  const [reading, setReading] = useState<{ doc: Doc; r: Reading } | null>(null);
  const [confirmDel, setConfirmDel] = useState<Doc | null>(null);
  const [viewing, setViewing] = useState<Doc | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // what this person may file: protected types too when their role can unlock them
  const choices = categories.filter((c) => !SENSITIVE.has(c) || can("sensitive") || mayUnlock);
  const locked = (c: string) => SENSITIVE.has(c) && !can("sensitive");
  const pick = (c: string) => {
    setMenu(false);
    setCat(c);
    if (locked(c)) {
      setPending(c);
      requestUnlock();
      return;
    }
    setPending(null);
    fileRef.current?.click();
  };
  // unlocked after choosing a protected type: one more press opens the file picker (browsers need a press for it)
  const ready = pending && !locked(pending) ? pending : null;
  // the menu closes when anything else is pressed, or Esc
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (e: MouseEvent) => !menuRef.current?.contains(e.target as Node) && setMenu(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [menu]);
  const ai = !!data?.aiEnabled;
  const canChange = !!data?.canChange;

  // While the AI is reading something in the background, check back every few seconds.
  const polls = useRef(0);
  const waiting = !!data?.documents.some((d) => d.extract_status === "pending" || d.extract_status === "reading");
  useEffect(() => {
    if (!waiting || !ai || polls.current > 60) return;
    const t = setTimeout(() => {
      polls.current++;
      reload();
    }, 5000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, waiting, ai]);
  // an ID, bank letter or tax document just uploaded: once read, what it found opens to be added to the file
  const [watching, setWatching] = useState<number | null>(null);
  useEffect(() => {
    if (!watching || !data) return;
    const d = data.documents.find((x) => x.id === watching);
    if (!d || d.extract_status === "pending" || d.extract_status === "reading") return;
    setWatching(null);
    if (d.extract_status === "done") void view(d);
    else if (d.extract_status === "failed" && d.extract_error) toast(d.extract_error, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, watching]);

  const uploadFile = async (chosen: File) => {
    const file = await smallerPhoto(chosen);
    if (file.size > 10 * 1024 * 1024) return toast("That file is larger than 10 MB.", true);
    const fd = new FormData();
    fd.append("ownerType", ownerType);
    fd.append("ownerId", String(ownerId));
    fd.append("category", cat);
    fd.append("file", file);
    setBusy("up");
    try {
      setPending(null);
      const r = await api.post<{ id: number; extractStatus: ExtractStatus }>("/api/documents", fd);
      const forFile = ownerType === "employee" && READ_FOR_FILE.has(cat) && r.extractStatus === "pending";
      if (forFile) setWatching(r.id);
      toast(forFile ? "Uploaded. The AI is reading it…" : r.extractStatus === "pending" ? "Uploaded and encrypted. The AI will read the CV in a moment." : "Uploaded and encrypted");
      polls.current = 0;
      changed();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const read = async (d: Doc) => {
    setBusy(d.id);
    try {
      const r = await api.post<{ kind: "cv"; extracted: CvExtract } | { kind: "document"; extracted: Extract }>(`/api/documents/${d.id}/read`);
      setReading({ doc: d, r: r.kind === "cv" ? { kind: "cv", x: r.extracted } : { kind: "document", x: r.extracted } });
      toast("The AI has read the document. Check the details before using them.");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
      changed();
    }
  };
  const view = async (d: Doc) => {
    try {
      const r = await api.get<{ kind: "cv"; extracted: CvExtract } | { kind: "document"; extracted: Extract | null }>(`/api/documents/${d.id}/extracted`);
      if (!r.extracted) return toast("Nothing has been read from this document yet.", true);
      setReading({ doc: d, r: r.kind === "cv" ? { kind: "cv", x: r.extracted } : { kind: "document", x: r.extracted } });
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const verify = async (d: Doc) => {
    setBusy(d.id);
    try {
      await api.post(`/api/documents/${d.id}/verify`, { verified: !d.verified_at });
      toast(d.verified_at ? "Verified tick taken off" : "Marked as verified");
      changed();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  // what an application still lacks: the CV, the ID, and degrees or certificates
  const has = (cats: string[]) => !!data?.documents.some((d) => cats.some((c) => countsAs(d, c)));
  const earlierCount = data?.documents.filter((d) => d.earlier).length ?? 0;
  const listed = (data?.documents ?? []).filter((d) => showEarlier || !d.earlier);
  const missing: AskKind[] = data ? [...(has(["cv"]) ? [] : ["cv" as const]), ...(has(["id"]) ? [] : ["id" as const]), ...(has(["qualification", "certificate"]) ? [] : ["qualifications" as const])] : [];
  const [dating, setDating] = useState<{ id: number; value: string } | null>(null);
  const saveExpiry = async () => {
    if (!dating) return;
    setBusy(dating.id);
    try {
      await api.post(`/api/documents/${dating.id}/expiry`, { expiresOn: dating.value });
      toast(dating.value ? "Expiry date saved" : "Expiry date cleared");
      setDating(null);
      changed();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const remove = async (d: Doc) => {
    setBusy(d.id);
    try {
      await api.del(`/api/documents/${d.id}`);
      toast(`Deleted ${d.filename}`);
      setConfirmDel(null);
      changed();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="card" ref={cardRef}>
      <div className="card-head ai-head">
        <h3>{title}</h3>
        {canEdit && canChange && (
          <div className="upload-pick" ref={menuRef}>
            {ready ? (
              <button className="btn btn-sm btn-primary" onClick={() => pick(ready)} data-testid="doc-upload-ready">
                <Upload size={14} /> Choose the {CATEGORY_LABELS[ready]?.toLowerCase()} file
              </button>
            ) : (
              <button className="btn btn-sm btn-primary" onClick={() => setMenu((v) => !v)} disabled={busy === "up"} aria-haspopup="menu" aria-expanded={menu} data-testid="doc-upload">
                {busy === "up" ? <Loader2 size={14} className="spin" /> : <Upload size={14} />} {busy === "up" ? "Uploading…" : "Upload"}
              </button>
            )}
            {menu && (
              <div className="upload-menu" role="menu" aria-label="What are you uploading?">
                {(section ? choices.filter((c) => section.categories.includes(c)) : choices).map((c) => (
                  <button key={c} type="button" role="menuitem" onClick={() => pick(c)}>
                    <span>{CATEGORY_LABELS[c]}</span>
                    {locked(c) && <Lock size={13} aria-label="Needs unlocking" />}
                  </button>
                ))}
              </div>
            )}
            <input ref={fileRef} type="file" hidden accept=".pdf,.doc,.docx,image/*" onChange={(e) => e.target.files?.[0] && uploadFile(e.target.files[0])} />
          </div>
        )}
      </div>
      {checklist && data && (
        <div className="file-check" role="group" aria-label="Personnel file">
          {checklist.map((s) => {
            const n = listed.filter((d) => s.categories.includes(d.category)).length;
            const missing = (s.core ?? []).filter((c) => !data.documents.some((d) => countsAs(d, c.category))).map((c) => c.label);
            const on = section?.label === s.label;
            const inIt = listed.filter((d) => s.categories.includes(d.category));
            const allVerified = inIt.length > 0 && inIt.every((d) => !VERIFIABLE.has(d.category) || d.verified_at) && inIt.some((d) => VERIFIABLE.has(d.category));
            return (
              <button
                key={s.label}
                className={`file-check-item${n ? " has" : ""}${missing.length ? " missing" : ""}${on ? " on" : ""}`}
                aria-pressed={on}
                onClick={() => setSection(on ? null : s)}
              >
                <span>
                  {s.label}
                  {missing.length > 0 && <small>No {missing.join(", ")}</small>}
                </span>
                <b>
                  {n || "—"}
                  {allVerified && <BadgeCheck size={13} aria-label="verified" style={{ marginLeft: 4, verticalAlign: -2 }} />}
                </b>
              </button>
            );
          })}
          {onAsk && canEdit && canChange && missing.length > 0 && (
            <button className="btn btn-sm file-check-ask" onClick={() => onAsk(missing)} data-testid="ask-missing">
              <Send size={14} /> Ask for what's missing
            </button>
          )}
        </div>
      )}
      {extra}
      {error ? (
        <div className="card-body"><div className="callout t-bad">{error}</div></div>
      ) : !data ? (
        <div className="card-body muted">Loading…</div>
      ) : section && !listed.some((d) => section.categories.includes(d.category)) ? (
        <div className="card-body muted">Nothing filed yet.</div>
      ) : !listed.length ? (
        <div className="card-body muted">No documents yet.</div>
      ) : (
        <div>
          {listed.filter((d) => !section || section.categories.includes(d.category)).map((d) => (
            <div key={d.id} className="doc-row">
              {d.locked ? <Lock size={18} className="muted" /> : <FileText size={18} className="muted" />}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="doc-name">
                  {d.filename}
                  {d.locked && d.sensitive && <UnlockButton />}
                </div>
                <div className="dim">
                  {CATEGORY_LABELS[d.category] ?? d.category} · {fmtDate(d.uploaded_at)} · {Math.max(1, Math.round(d.size / 1024))} KB {d.sensitive && <Badge tone="violet">protected</Badge>}{" "}
                  {d.in_contract && <Badge tone="info">in a contract</Badge>}{" "}
                  {(d.old_version || d.earlier) && <Badge tone="dim">{d.old_version ? "older version" : "earlier copy"}</Badge>}{" "}
                  {d.verified_at && (
                    <span title={`Checked against the original${d.verified_by ? ` by ${d.verified_by}` : ""}, ${fmtDate(d.verified_at)}`}>
                      <Badge tone="good">verified</Badge>
                    </span>
                  )}{" "}
                  {d.id_match === "same" && <Badge tone="good">ID number matches</Badge>}
                  {d.id_match === "different" && <Badge tone="warn">ID number differs from the one on file</Badge>}
                  {d.name_match === "different" && <Badge tone="warn">Name on the ID differs from the file</Badge>}
                  {EXPIRES.has(d.category) && d.expires_on && (
                    <Badge tone={d.expires_on.slice(0, 10) < saToday() ? "bad" : d.expires_on.slice(0, 10) <= addDaysIso(saToday(), 60) ? "warn" : "dim"}>
                      {d.expires_on.slice(0, 10) < saToday() ? "expired" : "expires"} {fmtDate(d.expires_on)}
                    </Badge>
                  )}
                </div>
                {dating?.id === d.id && (
                  <div className="row" style={{ gap: 6, marginTop: 6 }}>
                    <input className="input" type="date" style={{ maxWidth: 180 }} value={dating.value} onChange={(e) => setDating({ id: d.id, value: e.target.value })} aria-label="Expiry date" />
                    <button className="btn btn-sm btn-primary" disabled={busy === d.id} onClick={() => void saveExpiry()} data-testid="expiry-save">
                      Save
                    </button>
                    <button className="btn btn-sm btn-ghost" onClick={() => setDating(null)}>
                      Cancel
                    </button>
                  </div>
                )}
                {EXPIRES.has(d.category) && !d.expires_on && !d.locked && canEdit && canChange && dating?.id !== d.id && (
                  <button className="btn btn-ghost btn-sm" style={{ minHeight: 24, padding: "0 6px", marginLeft: -6 }} onClick={() => setDating({ id: d.id, value: "" })} data-testid="expiry-add">
                    <CalendarClock size={13} /> Add the expiry date
                  </button>
                )}
                <AiState d={d} ai={ai} canRead={canChange} busy={busy === d.id} onRead={() => read(d)} onView={() => view(d)} />
              </div>
              {!d.locked && (
                <div className="doc-actions">
                  {viewable(d) && (
                    <button className="icon-btn" onClick={() => setViewing(d)} title="View" aria-label={`View ${d.filename}`}>
                      <Eye size={16} />
                    </button>
                  )}
                  {/* the rest behind ⋯ (the owner, 10 Nov 2026: "too many icons, use the dots instead as collapsible") */}
                  <MoreMenu
                    label={`More for ${d.filename}`}
                    testId="doc-more"
                    items={[
                      { label: "Download", icon: <Download size={16} />, href: `/api/documents/${d.id}/download` },
                      {
                        label: "Download as PDF",
                        icon: <FileDown size={16} />,
                        hidden: !/\.docx$/i.test(d.filename),
                        onSelect: () => downloadFile(`/api/documents/${d.id}/pdf?download=1`, d.filename.replace(/\.docx$/i, ".pdf")).catch((err) => toast((err as Error).message, true)),
                      },
                      { label: "Edit", icon: <PenLine size={16} />, hidden: !(canEdit && canChange && d.source), to: d.source ? editLink(d.source, ownerId) : undefined, testId: "doc-edit" },
                      {
                        label: "Send for signing",
                        icon: <Send size={16} />,
                        hidden: !(canEdit && canChange && d.source?.can_send),
                        onSelect: () => setSending(`${d.source!.kind}:${d.source!.id}`),
                        testId: "doc-send",
                      },
                      { label: "Read with AI", icon: <Sparkles size={16} />, hidden: !(ai && canChange && !d.extract_status && !d.has_extract), disabled: busy === d.id, onSelect: () => read(d) },
                      {
                        label: "Change the expiry date",
                        icon: <CalendarClock size={16} />,
                        hidden: !(canEdit && canChange && EXPIRES.has(d.category) && d.expires_on),
                        onSelect: () => setDating({ id: d.id, value: d.expires_on!.slice(0, 10) }),
                      },
                      {
                        label: d.verified_at ? "Take the verified tick off" : "Mark as verified",
                        icon: <BadgeCheck size={16} />,
                        hidden: !(canEdit && canChange && VERIFIABLE.has(d.category)),
                        disabled: busy === d.id,
                        onSelect: () => verify(d),
                        testId: "doc-verify",
                      },
                      {
                        label: "Delete",
                        icon: <Trash2 size={16} />,
                        hidden: !(canEdit && canChange),
                        danger: !d.keep_reason,
                        // a file that stays says why
                        dim: !!d.keep_reason,
                        disabled: busy === d.id,
                        onSelect: () => (d.keep_reason ? toast(d.keep_reason, true) : setConfirmDel(d)),
                        testId: "doc-delete",
                      },
                    ]}
                  />
                </div>
              )}
            </div>
          ))}
          {earlierCount > 0 && (
            <div className="card-body" style={{ paddingTop: 8, paddingBottom: 8 }}>
              <button className="btn btn-sm btn-ghost" onClick={() => setShowEarlier((v) => !v)} data-testid="docs-earlier">
                {showEarlier ? "Hide earlier versions" : `Earlier versions · ${earlierCount}`}
              </button>
            </div>
          )}
          {!ai && data.documents.some((d) => d.category === "cv" && !d.locked) && (
            <div className="ai-foot">
              <span>
                AI reading is off, so CVs aren't summarised{AI_PAGE_CAPS.some((c) => can(c)) ? <>: <Link to="/ai">see AI features</Link></> : "."}
              </span>
            </div>
          )}
        </div>
      )}
      {reading && (
        <ExtractModal
          doc={reading.doc}
          r={reading.r}
          addTo={ownerType === "employee" && canEdit && canChange && READ_FOR_FILE.has(reading.doc.category) ? ownerId : undefined}
          onAdded={() => {
            setReading(null);
            changed();
          }}
          onClose={() => setReading(null)}
          onApply={onApply}
          canReread={ai && canChange}
          readsPerDay={data?.readsPerDay ?? 5}
          busy={busy === reading.doc.id}
          onReread={() => read(reading.doc)}
        />
      )}
      {viewing && (
        <DocViewer
          title={viewing.filename}
          {...viewable(viewing)}
          downloads={[{ label: /\.pdf$/i.test(viewing.filename) || viewing.mime === "application/pdf" ? "Download" : `Download ${/\.docx$/i.test(viewing.filename) ? "Word" : "file"}`, href: `/api/documents/${viewing.id}/download` }]}
          onClose={() => setViewing(null)}
        />
      )}
      {sending && ownerType === "employee" && <SendForSigning employeeId={ownerId} preselect={sending} onClose={() => (setSending(null), changed())} />}
      {confirmDel && (
        <Modal
          title="Delete this document?"
          onClose={() => setConfirmDel(null)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setConfirmDel(null)}>
                Keep it
              </button>
              <button className="btn btn-danger" disabled={busy === confirmDel.id} onClick={() => remove(confirmDel)}>
                <Trash2 size={15} /> {busy === confirmDel.id ? "Deleting…" : "Delete"}
              </button>
            </>
          }
        >
          <p>
            <b>{confirmDel.filename}</b>
            {confirmDel.old_version ? ", an older version," : ""} will be removed permanently{confirmDel.extract_status === "done" ? ", with what the AI read from it" : ""}. This can't be undone.
          </p>
        </Modal>
      )}
    </div>
  );
}

function ExtractModal({
  doc,
  r,
  onClose,
  onApply,
  onReread,
  canReread,
  readsPerDay,
  busy,
  addTo,
  onAdded,
}: {
  doc: Doc;
  r: Reading;
  /** an employee's ID, bank letter or tax document: what it found can be added to their file */
  addTo?: number;
  onAdded?: () => void;
  onClose: () => void;
  onApply?: (f: Partial<Extract>) => void;
  onReread: () => void;
  canReread: boolean;
  readsPerDay: number;
  busy: boolean;
}) {
  const fields = r.kind === "cv" ? cvToFields(r.x) : r.x;
  return (
    <Modal
      wide
      title={`What the AI read: ${doc.filename}`}
      onClose={onClose}
      footer={
        <>
          {canReread && (
            <button className="btn btn-ghost" onClick={onReread} disabled={busy} title={`Up to ${readsPerDay} times a day per document`}>
              {busy ? <Loader2 size={15} className="spin" /> : <RotateCcw size={15} />} {busy ? "Reading…" : "Read again"}
            </button>
          )}
          <span className="spacer" />
          {onApply && (
            <button
              className="btn btn-primary"
              onClick={() => {
                onApply(fields);
                onClose();
              }}
            >
              Use these details
            </button>
          )}
        </>
      }
    >
      {r.kind === "cv" ? <CvBrief x={r.x} /> : <DocBrief x={r.x} />}
      {r.kind === "document" && addTo && <AddToFile employeeId={addTo} documentId={doc.id} category={doc.category} found={r.x} onDone={() => onAdded?.()} />}
    </Modal>
  );
}

function Facts({ rows }: { rows: [string, string | null | undefined][] }) {
  const shown = rows.filter(([, v]) => v);
  if (!shown.length) return null;
  return (
    <dl className="ai-facts">
      {shown.map(([k, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function CvBrief({ x }: { x: CvExtract }) {
  const current = x.employment.find((e) => e.current);
  const s = x.suitability.rating ? SUITABILITY[x.suitability.rating] : null;
  return (
    <div className="stack">
      <div className="callout t-info">{x.summary}</div>
      {x.vacancyTitle && (
        <div>
          <div className="row" style={{ gap: 8, marginBottom: 4 }}>
            <span className="label">Fit for {x.vacancyTitle}</span>
            {s && <Badge tone={s.tone}>{s.label}</Badge>}
          </div>
          <div className="muted">{x.suitability.rationale}</div>
        </div>
      )}
      <Facts
        rows={[
          ["Email", x.contact.email],
          ["Phone", x.contact.phone],
          ["Area", x.contact.location],
          ["Current job", current ? [current.title, current.employer].filter(Boolean).join(", ") : null],
          ["Experience", x.totalYears != null ? `About ${x.totalYears} years` : null],
          ["Management", x.management.hasManaged ? [x.management.years != null ? `${x.management.years} years` : null, x.management.teamSize ? `team of ${x.management.teamSize}` : null].filter(Boolean).join(", ") || "Yes" : x.management.hasManaged === false ? "None shown" : null],
          ["Driver's licence", x.driversLicence],
          ["Qualification", x.qualifications[0] ? [x.qualifications[0].name, x.qualifications[0].institution].filter(Boolean).join(", ") : null],
        ]}
      />
      {x.gaps.length > 0 && (
        <div className="callout t-warn">
          <b>Gaps between jobs to ask about</b>
          {x.gaps.map((g, i) => (
            <div key={i}>
              {g.from} to {g.to ?? "now"} ({g.months} months)
            </div>
          ))}
        </div>
      )}
      <div className="dim">AI can make mistakes: check against the CV.</div>
    </div>
  );
}

function DocBrief({ x }: { x: Extract }) {
  return (
    <div className="stack">
      {x.summary && <div className="callout t-info">{x.summary}</div>}
      <Facts
        rows={[
          ["Name", x.fullName],
          ["ID number", x.idNumber],
          ["Date of birth", x.dateOfBirth],
          ["Bank", x.bank?.bankName],
          ["Account holder", x.bank?.accountHolder],
          ["Account number", x.bank?.accountNumber],
          ["Account type", x.bank?.accountType],
          ["Branch code", x.bank?.branchCode],
          ["SARS tax number", x.taxNumber],
          ["Next of kin", [x.nextOfKin?.name, x.nextOfKin?.relationship ? `(${x.nextOfKin.relationship})` : "", x.nextOfKin?.cell].filter(Boolean).join(" ") || null],
          ["Phone", x.phone],
          ["Email", x.email],
          ["Address", x.address],
          ["Current employer", x.currentEmployer],
          ["Current title", x.currentTitle],
          ["Years of experience", x.yearsExperience != null ? String(x.yearsExperience) : null],
          ["Highest qualification", x.highestQualification],
          ["Driver's licence", x.driversLicence],
        ]}
      />
      {(x.employmentHistory ?? []).length > 0 && (
        <div>
          <div className="label" style={{ marginBottom: 6 }}>
            Work history
          </div>
          {x.employmentHistory.map((e, i) => (
            <div key={i} className="lookfor" style={{ display: "block" }}>
              <b>{e.title ?? "—"}</b>, {e.employer} <span className="dim">{[e.from, e.to].filter(Boolean).join(" – ")}</span>
              {e.summary && <div className="dim">{e.summary}</div>}
            </div>
          ))}
        </div>
      )}
      {(x.qualifications ?? []).length > 0 && (
        <div>
          <div className="label">Qualifications</div>
          <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
            {x.qualifications.map((q, i) => (
              <li key={i}>
                {q.name}
                {q.institution ? `, ${q.institution}` : ""}
                {q.year ? ` (${q.year})` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(x.issues ?? []).length > 0 && (
        <div className="callout t-warn">
          <b>Check these</b>
          {x.issues.map((i, k) => (
            <div key={k}>• {i}</div>
          ))}
        </div>
      )}
      <div className="dim">AI can make mistakes: check against the document.</div>
    </div>
  );
}
