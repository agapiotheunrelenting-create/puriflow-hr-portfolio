import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { FileSignature, Download, FileDown, Save, History, ScrollText, Eye, PenLine, X, Link2, Loader2, Send } from "lucide-react";
import { SIGNING_FILE_CHECK, daysInHours, fmtAmount, fmtLongDate, isDatePlaceholder, longDateToIso, parseSalary, placeholderLabel, placeholderRestriction } from "@shared/team";
import { RETIRED_TEMPLATES, dailyRate, probationReview, probationWeeksOf } from "@shared/probation";
import { ACTIVE_STAGES } from "@shared/stages";
import { api, downloadFile, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { Badge, Field, Loading, PageHead, useLoad, useToast } from "../ui";
import { BeforeAfterButton, DocViewer } from "../docs";
import { LockedField, useProtected } from "../components/Protected";
import { SendForSigning } from "../components/SendForSigning";
import { Grow, ProbationDuties } from "../components/ProbationDuties";
import { readReserve, reserve, unreserve, type Reserved } from "../signing/reserve";
import type { Employee } from "./Employees";
import "../styles/contracts.css";

type Tpl = { id: number; key: string; title: string; description: string; placeholders: string[]; kind: "contract" | "letter" };
type Cand = { id: number; first_name: string; last_name: string; stage: string; vacancy_title: string | null; role_title: string | null };
type Values = { values: Record<string, string>; restricted: { sensitive: boolean; pay: boolean }; hints: Record<string, string> };
type Recent = {
  id: number;
  family_id: number;
  version: number;
  versions: number;
  latest: number;
  reason: string | null;
  template_key: string;
  title: string;
  created_at: string;
  document_id: number | null;
  created_by: string | null;
};

// candidates an offer letter is usually for: listed first
const OFFER_STAGES = new Set(["selected", "final_review", "offer_pending", "offer_sent", "offer_accepted", "hired"]);
// every candidate still in the process can be sent a letter (the owner, 16 Nov 2026: a trial week for a candidate
// who was only shortlisted); rejected and withdrawn ones aren't listed, nor hired ones (they're employees now)
const OPEN_STAGES = new Set<string>([...ACTIVE_STAGES, ...OFFER_STAGES].filter((s) => s !== "hired"));
const EMPTY: Values = { values: {}, restricted: { sensitive: false, pay: false }, hints: {} };
// details long enough to need their full text in view
const LONG = ["Assessment criteria"];

export function Letters() {
  const [params, setParams] = useSearchParams();
  const toast = useToast();
  const { can } = useAuth();
  const canCandidates = can("recruit");
  const { data: tpls, error: tplError } = useLoad(() => api.get<{ templates: Tpl[] }>("/api/templates"), []);
  const { data: emps, pending: empsPending } = useLoad(() => api.get<{ employees: Employee[] }>("/api/employees?status=all"), []);
  const { data: signerList } = useLoad(() => api.get<{ signatories: { id: number; name: string; designation: string; active: boolean }[] }>("/api/docs/signatories").catch(() => ({ signatories: [] })), []);
  const signers = (signerList?.signatories ?? []).filter((x) => x.active);
  const { data: cands } = useLoad(() => (canCandidates ? api.get<{ candidates: Cand[] }>("/api/candidates") : Promise.resolve({ candidates: [] as Cand[] })), [canCandidates]);

  const empId = Number(params.get("employee")) || 0;
  const candId = canCandidates ? Number(params.get("candidate")) || 0 : 0;
  const [mode, setMode] = useState<"employee" | "candidate" | "hand">(candId ? "candidate" : empId ? "employee" : "hand");
  const [key, setKey] = useState(params.get("template") ?? "");
  const [form, setForm] = useState<Values>(EMPTY);
  const [loadingValues, setLoadingValues] = useState(true);
  const [save, setSave] = useState(true);
  const [busy, setBusy] = useState(false);
  const [recentTick, setRecentTick] = useState(0);
  // a correction of a letter already filed: saved as its next version, next to it
  const [correcting, setCorrecting] = useState<Recent | null>(null);
  const [reason, setReason] = useState("");
  const [viewing, setViewing] = useState<Recent | null>(null);
  const seq = useRef(0);
  // the letter just saved, open to send for signing (the owner, 16 Nov 2026: "I enter the blank columns, get the link,
  // send, done")
  const [signing, setSigning] = useState<{ letterId: number | null; subject: { type: "employee" | "candidate"; id: number } } | null>(null);
  // saved to go with the others (the owner, 22 Nov 2026: "save … keep it on reserve … send them all together")
  const [ready, setReady] = useState<Reserved[]>([]);
  // the document HR chose stays chosen when they pick the person
  const keyChosen = useRef(!!params.get("template"));

  const subject = mode === "employee" && empId ? { type: "employee" as const, id: empId } : mode === "candidate" && candId ? { type: "candidate" as const, id: candId } : null;

  // Whenever the person changes, start from a clean form: nothing from the previous person
  // (ID number, bank, salary…) may stay behind. Late answers for an earlier choice are ignored.
  useEffect(() => {
    const n = ++seq.current;
    setForm(EMPTY);
    setCorrecting(null);
    setLoadingValues(true);
    const url = subject ? (subject.type === "employee" ? `/api/employees/${subject.id}/letter-values` : `/api/candidates/${subject.id}/letter-values`) : "/api/letters/blank-values";
    api
      .get<Values>(url)
      .then((r) => n === seq.current && setForm({ values: r.values, restricted: r.restricted, hints: r.hints ?? {} }))
      .catch((e) => n === seq.current && toast((e as Error).message, true))
      .finally(() => n === seq.current && setLoadingValues(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject?.type, subject?.id]);

  const who = subject ? `${subject.type}:${subject.id}` : null;
  const loadReady = () => {
    if (!who || !can("team.edit")) return setReady([]);
    const asked = who;
    readReserve(asked)
      .then((list) => asked === whoRef.current && setReady(list))
      .catch(() => {});
  };
  const whoRef = useRef(who);
  whoRef.current = who;
  useEffect(loadReady, [who]); // eslint-disable-line react-hooks/exhaustive-deps

  // unlocked meanwhile: the protected details come in, and whatever was typed stays
  const { unlocked } = useProtected();
  const wasUnlocked = useRef(unlocked);
  useEffect(() => {
    const now = unlocked && !wasUnlocked.current;
    wasUnlocked.current = unlocked;
    if (!now || !subject) return;
    const n = seq.current;
    const url = subject.type === "employee" ? `/api/employees/${subject.id}/letter-values` : `/api/candidates/${subject.id}/letter-values`;
    api
      .get<Values>(url)
      .then((r) => {
        if (n !== seq.current) return;
        setForm((f) => {
          const values = { ...f.values };
          for (const [k, v] of Object.entries(r.values)) if (placeholderRestriction(k)) values[k] = v;
          return { ...f, values, restricted: r.restricted };
        });
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unlocked]);

  const { data: recent, pending: recentPending } = useLoad(
    () => (subject ? api.get<{ letters: Recent[] }>(`/api/letters/recent?${subject.type}=${subject.id}`) : Promise.resolve({ letters: [] as Recent[] })),
    [subject?.type, subject?.id, recentTick],
  );
  // opened from the personnel file's Edit (?correct=<letter>): that letter, ready to correct as its next version, once
  const correctId = Number(params.get("correct")) || 0;
  const correctedOnce = useRef(false);
  // from Send for signing (&refresh=1): the details that differ from the file are taken from the file
  const refresh = params.get("refresh") === "1";
  useEffect(() => {
    if (!correctId || correctedOnce.current || !recent || (refresh && loadingValues)) return;
    const r = recent.letters.find((x) => x.id === correctId);
    if (!r) return;
    correctedOnce.current = true;
    void reuse(r, true, refresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [correctId, recent, loadingValues]);

  // An employee's contract is made under Contracts, where it is versioned and its signed copy filed (the owner, 14 Oct
  // 2026); a candidate gets letters only, the contract is made once they're hired (the owner, 16 Nov 2026)
  const offered = useMemo(() => (tpls?.templates ?? []).filter((t) => mode === "hand" || t.kind !== "contract"), [tpls, mode]);

  // a candidate usually gets the letter of appointment (the offer)
  useEffect(() => {
    if (!offered.length) return;
    if (!key || !offered.some((t) => t.key === key)) {
      const offer = offered.find((t) => t.key === "letter-of-appointment");
      const current = offered.filter((t) => !RETIRED_TEMPLATES.includes(t.key));
      setKey(mode === "candidate" && offer ? offer.key : (current.find((t) => t.kind === "letter") ?? current[0] ?? offered[0]).key);
    }
  }, [offered, key, mode]);

  const choose = (m: typeof mode, id?: number) => {
    setMode(m);
    const n = new URLSearchParams(params);
    n.delete("employee");
    n.delete("candidate");
    if (m !== "hand" && id) n.set(m, String(id));
    setParams(n, { replace: true });
    if (m === "candidate" && !keyChosen.current) {
      const offer = tpls?.templates.find((t) => t.key === "letter-of-appointment");
      if (offer) setKey(offer.key);
    }
  };

  const tpl = offered.find((t) => t.key === key);
  // the day-to-day probation: its position, period and duties have their own editor (ProbationDuties)
  const probation = !!tpl?.placeholders.includes("Duties");
  const OWN = ["Duties", "Position", "Probation period"];
  const fields = useMemo(() => (tpl?.placeholders ?? []).filter((p) => !/^Duty \d+$/.test(p) && !(probation && OWN.includes(p))), [tpl, probation]); // eslint-disable-line react-hooks/exhaustive-deps
  const hasDuties = tpl?.placeholders.some((p) => /^Duty \d+$/.test(p));
  const locked = (p: string) => {
    const r = placeholderRestriction(p);
    return (r === "sensitive" && form.restricted.sensitive) || (r === "pay" && form.restricted.pay);
  };
  const values = form.values;
  const setValues = (v: Record<string, string>) => setForm({ ...form, values: v });
  // the probation's weeks (one unless HR chose two): the review and payment dates are the end of them
  const weeks = probationWeeksOf(values["Probation period"]);
  const reviewFor = (startIso: string | null, w: number = weeks) => (startIso ? probationReview(startIso, w) : null);
  /** the review and payment dates moved with the start or the weeks, unless HR has set them themselves */
  const movedDates = (next: Record<string, string>, before: string) => {
    for (const k of ["Review date", "Payment date"]) if (fields.includes(k) && (!values[k]?.trim() || values[k] === before)) next[k] = next.__review ?? "";
    delete next.__review;
    return next;
  };
  const autoReview = () => {
    const s = values["Start date"] ? longDateToIso(values["Start date"]) : null;
    const r = reviewFor(s);
    return r ? fmtLongDate(r) : "";
  };
  // the daily rate follows the salary while HR hasn't typed their own
  const rateFrom = (v: Record<string, string>) => {
    const week = daysInHours(v["Working days and hours"]) ?? 6;
    const r = dailyRate(parseSalary(v["Monthly salary"] ?? "").amount, week);
    return r ? fmtAmount(r) : "";
  };
  const setValue = (p: string, v: string) => {
    const next = { ...values, [p]: v };
    if (fields.includes("Daily rate") && (p === "Monthly salary" || p === "Working days and hours") && (values["Daily rate"] ?? "") === rateFrom(values)) next["Daily rate"] = rateFrom(next);
    setValues(next);
  };
  /**
   * A date picked on the calendar. A new start date moves the one-week review (and its payment date) to the end of the
   * week they start in, as in the owner's own agreement, unless HR has set those dates themselves.
   */
  const setDate = (p: string, iso: string) => {
    const next: Record<string, string> = { ...values, [p]: iso ? fmtLongDate(iso) : "" };
    if (p !== "Start date") return setValues(next);
    const review = reviewFor(iso || null);
    setValues(movedDates({ ...next, __review: review ? fmtLongDate(review) : "" }, autoReview()));
  };
  /** one or two weeks: the review and payment dates move to the end of them */
  const setWeeks = (w: number, changed: Record<string, string>) => {
    const s = values["Start date"] ? longDateToIso(values["Start date"]) : null;
    const review = reviewFor(s, w);
    setValues(movedDates({ ...values, ...changed, __review: review ? fmtLongDate(review) : "" }, autoReview()));
  };
  const startIso = values["Start date"] ? longDateToIso(values["Start date"]) : null;
  const reviewIso = values["Review date"] ? longDateToIso(values["Review date"]) : null;
  const datesWrong = !!startIso && !!reviewIso && reviewIso < startIso;
  // who signs for Puriflow: the company's authorised signatory is filled in; another can be chosen (Settings › Signatories)
  const SIGNER_NAME = ["Representative name", "Authorised representative"];
  const SIGNER_TITLE = ["Representative designation", "Title"];
  const signerFields = fields.filter((p) => SIGNER_NAME.includes(p) || SIGNER_TITLE.includes(p));
  const currentSigner = signers.find((x) => SIGNER_NAME.some((k) => values[k] === x.name))?.id ?? "";
  const chooseSigner = (id: number) => {
    const x = signers.find((y) => y.id === id);
    if (!x) return;
    const next = { ...values };
    for (const k of SIGNER_NAME) if (fields.includes(k)) next[k] = x.name;
    for (const k of SIGNER_TITLE) if (fields.includes(k)) next[k] = x.designation;
    setValues(next);
  };
  const missing = [...fields, ...(probation ? ["Position", "Duties"] : [])].filter((p) => !locked(p) && !values[p]?.trim());
  const candOptions = (cands?.candidates ?? [])
    .filter((c) => OPEN_STAGES.has(c.stage) || c.id === candId)
    .sort((a, b) => Number(OFFER_STAGES.has(b.stage)) - Number(OFFER_STAGES.has(a.stage)) || `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`));
  const person =
    subject?.type === "employee"
      ? emps?.employees.find((e) => e.id === subject.id)
      : subject?.type === "candidate"
        ? cands?.candidates.find((c) => c.id === subject.id)
        : undefined;
  const personName = person ? `${person.first_name} ${person.last_name}` : "";
  const canSave = !!subject && can("team.edit");

  /**
   * download: the Word file (saved too when ticked); send: saved and opened in Send for signing with the others;
   * keep: saved and kept ready to send with the others.
   */
  const generate = async (how: "download" | "send" | "keep" = "download") => {
    const send = how !== "download";
    setBusy(true);
    try {
      const res = await fetch("/api/letters/generate", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateKey: key,
          employeeId: subject?.type === "employee" ? subject.id : undefined,
          candidateId: subject?.type === "candidate" ? subject.id : undefined,
          values,
          saveToFile: canSave && (send || save || !!correcting),
          ...(correcting ? { corrects: correcting.id, reason: reason.trim() || undefined } : {}),
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Could not create the document");
      const filed = res.headers.get("x-filed-document");
      if (send) {
        const letterId = Number(res.headers.get("x-letter-id"));
        if (!letterId || !subject) throw new Error("The letter wasn't saved. Try again.");
        setRecentTick((t) => t + 1);
        setCorrecting(null);
        setReason("");
        // kept ready to send either way: closing Send for signing without sending doesn't lose it
        const kept = await reserve(`${subject.type}:${subject.id}`, { key: `letter:${letterId}`, title: tpl?.title ?? "Letter" }).catch(() => null);
        if (kept) setReady(kept);
        if (how === "keep") toast(kept ? "Saved · ready to send with the others" : "Saved");
        else setSigning({ letterId, subject });
        return;
      }
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "letter.docx";
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      URL.revokeObjectURL(a.href);
      toast(correcting ? `Saved as version ${correcting.latest + 1}. The earlier one stays on file.` : filed ? `Downloaded and saved to ${personName ? `${personName}'s` : "their"} documents` : "Downloaded");
      if (filed) setRecentTick((t) => t + 1);
      if (correcting) {
        setCorrecting(null);
        setReason("");
      }
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const reuse = async (r: Recent, correct = false, fromFile = false) => {
    try {
      const v = await api.get<{ templateKey: string; values: Record<string, string>; restricted: Values["restricted"] }>(`/api/letters/${r.id}/values`);
      setKey(v.templateKey);
      const merged = { ...values, ...v.values };
      // the person and the job as the file has them now (what made it differ); everything else as it was
      if (fromFile) for (const k of SIGNING_FILE_CHECK) if (values[k]?.trim()) merged[k] = values[k]!;
      if (fromFile) setReason("Details brought in line with the employee file");
      setForm({ values: merged, restricted: v.restricted, hints: form.hints });
      setCorrecting(correct ? r : null);
      if (!correct) toast(`Details from ${fmtDateTime(r.created_at)} loaded`);
      else window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  if (tplError) return <div className="content"><div className="callout t-bad">{tplError}</div></div>;
  if (!tpls) return <Loading />;
  if (!emps) return <div className="content">{empsPending}</div>;
  return (
    <div className="content">
      <PageHead
        title="Letters"
        sub={
          <>
            Fill in one of your Word letters for an employee or candidate. Templates are in <Link to="/templates">Document templates</Link>.
          </>
        }
      />
      <div className="grid grid-side ct-grid">
        <div className="stack">
          <div className="card card-pad stack">
            <div className="grid grid-2">
              <Field label="Document">
                <select
                  className="select"
                  value={key}
                  onChange={(e) => {
                    keyChosen.current = true;
                    setKey(e.target.value);
                  }}
                  disabled={!!correcting}
                >
                  {offered
                    .filter((t) => !RETIRED_TEMPLATES.includes(t.key) || t.key === key)
                    .map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.title}
                      </option>
                    ))}
                </select>
              </Field>
              <div className="field">
                <span id="letters-for">For</span>
                <div className="seg" role="group" aria-labelledby="letters-for" style={{ alignSelf: "flex-start" }}>
                  <button aria-pressed={mode === "employee"} onClick={() => choose("employee", empId || undefined)}>
                    Employee
                  </button>
                  {canCandidates && (
                    <button aria-pressed={mode === "candidate"} onClick={() => choose("candidate", candId || undefined)}>
                      Candidate
                    </button>
                  )}
                  <button aria-pressed={mode === "hand"} onClick={() => choose("hand")}>
                    Fill in by hand
                  </button>
                </div>
              </div>
            </div>
            {mode === "employee" && (
              <Field label="Employee">
                <select className="select" value={empId || ""} onChange={(e) => choose("employee", Number(e.target.value) || undefined)}>
                  <option value="">Choose an employee…</option>
                  {emps.employees.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.first_name} {e.last_name}
                      {e.status === "left" ? " (former)" : ""}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {mode === "candidate" && (
              <Field label="Candidate">
                <select className="select" value={candId || ""} onChange={(e) => choose("candidate", Number(e.target.value) || undefined)}>
                  <option value="">Choose a candidate…</option>
                  {candOptions.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.first_name} {c.last_name} · {c.vacancy_title ?? c.role_title ?? "no vacancy"}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {tpl?.description && <div className="dim">{tpl.description}</div>}
          </div>
          <div className="card card-pad">
            <div className="row-between" style={{ marginBottom: 12, gap: 10, flexWrap: "wrap" }}>
              <h3>Details in the document</h3>
              {signerFields.length > 0 && signers.length > 0 && (
                <label className="row" style={{ gap: 8 }}>
                  <span className="dim">Signed for Puriflow by</span>
                  <select className="select" style={{ width: "auto" }} value={currentSigner} onChange={(e) => chooseSigner(Number(e.target.value))} data-testid="letter-signer">
                    {!currentSigner && <option value="">Choose…</option>}
                    {signers.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                        {x.designation ? `, ${x.designation}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {loadingValues ? (
              <Loading label={subject ? "Filling in from the file…" : "Loading…"} />
            ) : (
              <>
                {probation && (
                  <div style={{ marginBottom: 14 }}>
                    <ProbationDuties
                      values={values}
                      canEdit={can("team.edit") || mode === "hand"}
                      onChange={(changed) => {
                        if ("Probation period" in changed) return; // with its dates, by onWeeks
                        setValues({ ...values, ...changed });
                      }}
                      onWeeks={(w) => setWeeks(w, { "Probation period": w === 2 ? "two (2) weeks" : "one (1) week" })}
                    />
                  </div>
                )}
                <div className="grid grid-2">
                  {fields.map((p) => (
                    <Field key={p} label={placeholderLabel(p)} hint={form.hints[p]}>
                      {locked(p) ? (
                        <LockedField kind={placeholderRestriction(p) === "pay" ? "pay" : "sensitive"} />
                      ) : isDatePlaceholder(p) && (!values[p]?.trim() || longDateToIso(values[p]!)) ? (
                        // a date from the calendar (the owner, 21 Nov 2026), written in the document as "17 November 2026"
                        <input
                          className="input"
                          type="date"
                          value={values[p] ? (longDateToIso(values[p]!) ?? "") : ""}
                          onChange={(e) => setDate(p, e.target.value)}
                          aria-invalid={!values[p]?.trim() ? "true" : undefined}
                          data-testid={`date-${p}`}
                        />
                      ) : (
                        LONG.includes(p) ? (
                          <Grow className="textarea pd-long" value={values[p] ?? ""} onChange={(v) => setValue(p, v)} label={placeholderLabel(p)} testId={`value-${p}`} />
                        ) : (
                          <input className="input" value={values[p] ?? ""} onChange={(e) => setValue(p, e.target.value)} aria-invalid={!values[p]?.trim() ? "true" : undefined} data-testid={`value-${p}`} />
                        )
                      )}
                    </Field>
                  ))}
                </div>
                {datesWrong && (
                  <div className="callout t-warn" style={{ marginTop: 12 }} data-testid="dates-wrong">
                    The review date is before the start date.
                  </div>
                )}
                {hasDuties && (
                  <div style={{ marginTop: 14 }}>
                    <Field label="Key duties (Annexure A)" hint="one per line, up to 10">
                      <textarea
                        className="textarea"
                        rows={7}
                        value={Array.from({ length: 10 }, (_, i) => values[`Duty ${i + 1}`] ?? "")
                          .join("\n")
                          .replace(/\n+$/, "")}
                        onChange={(e) => {
                          const ls = e.target.value.split("\n").slice(0, 10);
                          const n = { ...values };
                          for (let i = 0; i < 10; i++) n[`Duty ${i + 1}`] = ls[i] ?? "";
                          setValues(n);
                        }}
                      />
                    </Field>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        <div className="stack ct-sticky">
          <div className="card card-pad stack">
            <div className="row">
              <FileSignature size={20} color="var(--brand)" />
              <h3>{tpl?.title}</h3>
            </div>
            {personName && <div className="dim">For {personName}</div>}
            {correcting && (
              <div className="callout t-info stack" style={{ gap: 8 }}>
                <div className="row-between" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
                  <b>
                    Correcting v{correcting.version} of {fmtDateTime(correcting.created_at)}
                  </b>
                  <button className="icon-btn" aria-label="Stop correcting" onClick={() => setCorrecting(null)}>
                    <X size={16} />
                  </button>
                </div>
                <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="What's corrected" aria-label="What's corrected" />
              </div>
            )}
            {missing.length > 0 ? (
              <div className="callout t-warn">
                <b>{missing.length} blank</b>
                {missing.slice(0, 6).map(placeholderLabel).join(", ")}
                {missing.length > 6 ? "…" : ""}
              </div>
            ) : (
              <div className="callout t-good">Everything is filled in.</div>
            )}
            {canSave && !correcting && (
              <label className="check">
                <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
                <span>
                  <Save size={13} style={{ verticalAlign: -2 }} /> Also save a copy, with the details used, to {subject?.type === "candidate" ? "the candidate's" : "the employee's"} documents
                </span>
              </label>
            )}
            {mode !== "hand" && can("team.edit") && (
              <button className="btn btn-primary btn-lg" onClick={() => void generate("send")} disabled={busy || !key || loadingValues || !subject} data-testid="letter-send">
                {busy ? <Loader2 size={18} className="spin" /> : <Link2 size={18} />} {correcting ? "Save the correction and send for signing" : "Send for signing"}
              </button>
            )}
            {mode !== "hand" && can("team.edit") && (
              <button className="btn btn-lg" onClick={() => void generate("keep")} disabled={busy || !key || loadingValues || !subject} data-testid="letter-keep">
                <Save size={18} /> {correcting ? "Save the correction" : "Save"}
              </button>
            )}
            <button className={`btn btn-lg${mode === "hand" || !can("team.edit") ? " btn-primary" : ""}`} onClick={() => void generate()} disabled={busy || !key || loadingValues || (mode !== "hand" && !subject)}>
              <Download size={18} /> {busy ? "Creating…" : "Download Word document"}
            </button>
            {mode !== "hand" && !subject && <div className="dim">Choose {mode === "candidate" ? "a candidate" : "an employee"} first, or fill in by hand.</div>}
            {mode === "hand" && can("team.edit") && <div className="dim">To send it for signing, choose the employee or candidate.</div>}
          </div>
          {subject && ready.length > 0 && (
            <div className="card" data-testid="letters-ready">
              <div className="card-head">
                <h3>
                  <Send size={15} style={{ verticalAlign: -2 }} /> Ready to send · {ready.length}
                </h3>
              </div>
              {ready.map((r) => (
                <div key={r.key} className="doc-row">
                  <ScrollText size={16} className="muted" />
                  <div className="doc-name" style={{ flex: 1, minWidth: 0 }}>
                    {r.title}
                  </div>
                  <button
                    className="icon-btn"
                    aria-label={`Don't send ${r.title}`}
                    title="Take off the list"
                    onClick={() =>
                      void unreserve(`${subject.type}:${subject.id}`, r.key)
                        .then(setReady)
                        .catch((err) => toast((err as Error).message, true))
                    }
                  >
                    <X size={15} />
                  </button>
                </div>
              ))}
              <div className="card-body">
                <button className="btn btn-primary" style={{ width: "100%" }} onClick={() => setSigning({ letterId: null, subject })} data-testid="letters-send-ready">
                  <Link2 size={16} /> {ready.length === 1 ? "Send for signing" : `Send all ${ready.length} for signing`}
                </button>
              </div>
            </div>
          )}
          {subject && (
            <div className="card">
              <div className="card-head">
                <h3>
                  <History size={15} style={{ verticalAlign: -2 }} /> Made before
                </h3>
              </div>
              {!recent ? (
                recentPending
              ) : !recent.letters.length ? (
                <div className="card-body muted">Nothing saved for {personName || "this person"} yet.</div>
              ) : (
                recent.letters.map((r) => {
                  const replaced = r.version < r.latest;
                  const usable = offered.some((t) => t.key === r.template_key);
                  return (
                    <div key={r.id} className={`doc-row${replaced ? " doc-row-old" : ""}`}>
                      <ScrollText size={16} className="muted" />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="doc-name">
                          {r.title} {r.versions > 1 && <Badge tone={replaced ? "dim" : "info"}>v{r.version}</Badge>}
                        </div>
                        <div className="dim">
                          {fmtDateTime(r.created_at)}
                          {r.created_by ? ` · ${r.created_by}` : ""}
                          {replaced ? ` · replaced by v${r.latest}` : r.reason ? ` · ${r.reason}` : ""}
                        </div>
                        {!replaced && (
                          <div className="row" style={{ gap: 6, marginTop: 6 }}>
                            {usable && can("team.edit") && (
                              <button className="btn btn-sm" onClick={() => reuse(r, true)}>
                                <PenLine size={14} /> Correct
                              </button>
                            )}
                            {usable && (
                              <button className="btn btn-sm" onClick={() => reuse(r)}>
                                Use details
                              </button>
                            )}
                            {r.versions > 1 && <BeforeAfterButton type="letter" id={r.id} className="btn btn-sm" />}
                          </div>
                        )}
                      </div>
                      {r.document_id && (
                        <button className="icon-btn" onClick={() => setViewing(r)} aria-label={`View ${r.title}`} title="View">
                          <Eye size={15} />
                        </button>
                      )}
                      {r.document_id && (
                        <a className="icon-btn" href={`/api/documents/${r.document_id}/download`} aria-label={`Download ${r.title} (Word)`} title="Download Word">
                          <Download size={15} />
                        </a>
                      )}
                      {r.document_id && (
                        <button
                          className="icon-btn"
                          onClick={() => downloadFile(`/api/letters/${r.id}/pdf?download=1`, `${r.title}.pdf`).catch((err) => toast((err as Error).message, true))}
                          aria-label={`Download ${r.title} as PDF`}
                          title="Download PDF"
                        >
                          <FileDown size={15} />
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
      {signing && (
        <SendForSigning
          {...(signing.subject.type === "candidate" ? { candidateId: signing.subject.id } : { employeeId: signing.subject.id })}
          preselect={signing.letterId ? `letter:${signing.letterId}` : undefined}
          onClose={() => {
            setSigning(null);
            // sent: the list is cleared
            loadReady();
          }}
        />
      )}
      {viewing && (
        <DocViewer
          title={`${viewing.title}${viewing.versions > 1 ? ` · v${viewing.version}` : ""}`}
          pdf={`/api/letters/${viewing.id}/pdf`}
          downloads={viewing.document_id ? [{ label: "Download Word", href: `/api/documents/${viewing.document_id}/download` }, { label: "Download PDF", href: `/api/letters/${viewing.id}/pdf?download=1` }] : []}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}
