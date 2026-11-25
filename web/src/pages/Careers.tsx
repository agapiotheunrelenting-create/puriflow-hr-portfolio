import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { MapPin, Briefcase, CalendarClock, Upload, CheckCircle2, ArrowLeft, Layers, X } from "lucide-react";
import { api, fmtDate } from "../api";
import { Field, Loading, useLoad } from "../ui";
import { smallerPhoto } from "../photos";
import { KEEP_ON_FILE_MONTHS } from "@shared/popia";
import { DetailsLinkForm, DetailsSent, type DetailsRequest } from "./careers/DetailsLink";

type Pub = {
  title: string;
  slug: string;
  location: string | null;
  employment_type: string | null;
  seniority?: string | null;
  department?: string | null;
  salary: string | null;
  closing_date: string | null;
  summary: string | null;
  duties?: string | null;
  requirements?: string | null;
  benefits?: string | null;
  screening?: string[];
  min_experience_years?: number | null;
  closed?: boolean;
};

/** The careers form's files (the server's limits): a CV and an ID, and up to five degrees or certificates. */
const MAX_FILE = 10 * 1024 * 1024;
const MAX_QUALS = 5;

const lines = (s?: string | null) =>
  (s ?? "")
    .split("\n")
    .map((l) => l.replace(/^[-•*\s]+/, "").trim())
    .filter(Boolean);

export function CareersFrame({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", "light");
    document.title = "Careers at Puriflow";
  }, []);
  return (
    <div className="careers">
      <header className="careers-head">
        <div className="careers-inner row-between">
          <Link to="/careers">
            <img src="/brand/full-dark.png" alt="Puriflow — Drink Well, Live Well" style={{ height: 50 }} />
          </Link>
          <span className="careers-tag">Careers</span>
        </div>
      </header>
      <main className="careers-inner" style={{ padding: "28px 16px 60px" }}>
        {children}
      </main>
      <footer className="careers-foot">
        Demo Water Company (Pty) Ltd t/a Puriflow · 1 Example Street, Johannesburg · 010 000 0000
      </footer>
    </div>
  );
}

export function CareersList() {
  const { data, pending } = useLoad(() => api.get<{ vacancies: Pub[] }>("/api/careers"), []);
  return (
    <CareersFrame>
      <h1 style={{ fontSize: 28 }}>Work with us</h1>
      <p className="muted" style={{ maxWidth: 640, marginTop: 8 }}>
        Puriflow purifies, refills and delivers premium drinking water across Fourways and Ferndale/Bryanston. We look for people who take standards, customers and water
        safety seriously.
      </p>
      <div className="stack" style={{ marginTop: 22 }}>
        {!data ? (
          pending
        ) : !data.vacancies.length ? (
          <div className="card card-pad muted">There are no open positions right now. Please check again soon.</div>
        ) : (
          data.vacancies.map((v) => (
            <Link key={v.slug} to={`/careers/${v.slug}`} className="card card-pad careers-card">
              <h2>{v.title}</h2>
              <div className="row dim" style={{ marginTop: 6, gap: 14 }}>
                {v.location && (
                  <span className="row" style={{ gap: 5 }}>
                    <MapPin size={14} /> {v.location}
                  </span>
                )}
                {v.employment_type && (
                  <span className="row" style={{ gap: 5 }}>
                    <Briefcase size={14} /> {v.employment_type}
                  </span>
                )}
                {(v.seniority || v.department) && (
                  <span className="row" style={{ gap: 5 }}>
                    <Layers size={14} /> {[v.seniority, v.department].filter(Boolean).join(" · ")}
                  </span>
                )}
                {v.closing_date && (
                  <span className="row" style={{ gap: 5 }}>
                    <CalendarClock size={14} /> Closes {fmtDate(v.closing_date)}
                  </span>
                )}
              </div>
              {v.summary && <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>{v.summary}</p>}
            </Link>
          ))
        )}
      </div>
    </CareersFrame>
  );
}

export function CareerApply() {
  const { slug } = useParams();
  const [params] = useSearchParams();
  const { data, error } = useLoad(() => api.get<{ vacancy: Pub }>(`/api/careers/${slug}`), [slug]);
  const [f, setF] = useState({ firstName: "", lastName: "", phone: "", email: "", yearsExperience: "", currentEmployer: "", message: "" });
  const [answers, setAnswers] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [idDoc, setIdDoc] = useState<File | null>(null);
  const [quals, setQuals] = useState<File[]>([]);
  const [consent, setConsent] = useState(false);
  const [keep, setKeep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (error) return <CareersFrame><div className="card card-pad">{error} <Link to="/careers">See open positions</Link></div></CareersFrame>;
  if (!data) return <CareersFrame><Loading /></CareersFrame>;
  const v = data.vacancy;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!file) return setErr("Please attach your CV.");
    if (!idDoc) return setErr("Please attach a copy of your ID or passport.");
    const cv = await smallerPhoto(file);
    const id = await smallerPhoto(idDoc);
    const certs = await Promise.all(quals.map(smallerPhoto));
    const tooBig = [cv, id, ...certs].find((x) => x.size > MAX_FILE);
    if (tooBig) return setErr(`"${tooBig.name}" is larger than 10 MB. Please save a smaller PDF or photo.`);
    setBusy(true);
    const fd = new FormData();
    Object.entries(f).forEach(([k, val]) => fd.append(k, val));
    fd.append("answers", JSON.stringify(answers));
    fd.append("src", params.get("src") ?? "");
    fd.append("consent", String(consent));
    fd.append("keepOnFile", String(keep));
    fd.append("website", "");
    fd.append("cv", cv);
    fd.append("id", id);
    for (const c of certs) fd.append("qualifications", c);
    try {
      await api.post(`/api/careers/${slug}/apply`, fd);
      setDone(true);
      window.scrollTo({ top: 0 });
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (done)
    return (
      <CareersFrame>
        <div className="card card-pad stack" style={{ alignItems: "center", textAlign: "center", maxWidth: 560, margin: "0 auto" }}>
          <CheckCircle2 size={46} color="var(--leaf)" />
          <h1>Application received</h1>
          <p className="muted">
            Thank you, {f.firstName}. We've received your application for <b>{v.title}</b>. If you're shortlisted, we'll call you on {f.phone}.
          </p>
        </div>
      </CareersFrame>
    );

  return (
    <CareersFrame>
      <Link to="/careers" className="btn btn-ghost btn-sm" style={{ marginBottom: 10 }}>
        <ArrowLeft size={15} /> All positions
      </Link>
      <div className="grid grid-side">
        <div className="card card-pad">
          <h1 style={{ fontSize: 26 }}>{v.title}</h1>
          <div className="row dim" style={{ marginTop: 8, gap: 14 }}>
            {v.location && <span className="row" style={{ gap: 5 }}><MapPin size={14} /> {v.location}</span>}
            {v.employment_type && <span className="row" style={{ gap: 5 }}><Briefcase size={14} /> {v.employment_type}</span>}
            {(v.seniority || v.department) && <span className="row" style={{ gap: 5 }}><Layers size={14} /> {[v.seniority, v.department].filter(Boolean).join(" · ")}</span>}
            {v.salary && <span>{v.salary}</span>}
            {v.closing_date && <span className="row" style={{ gap: 5 }}><CalendarClock size={14} /> Closes {fmtDate(v.closing_date)}</span>}
          </div>
          {!!v.min_experience_years && (
            <div className="callout t-warn" style={{ marginTop: 16 }}>
              <b>{v.min_experience_years}+ years' relevant experience is essential</b> for this position.
            </div>
          )}
          {v.summary && <p style={{ marginTop: 16 }}>{v.summary}</p>}
          {lines(v.duties).length > 0 && (
            <>
              <h3 style={{ marginTop: 18 }}>What you'll do</h3>
              <ul>{lines(v.duties).map((d, i) => <li key={i}>{d}</li>)}</ul>
            </>
          )}
          {lines(v.requirements).length > 0 && (
            <>
              <h3 style={{ marginTop: 14 }}>What you need</h3>
              <ul>{lines(v.requirements).map((d, i) => <li key={i}>{d}</li>)}</ul>
            </>
          )}
          {lines(v.benefits).length > 0 && (
            <>
              <h3 style={{ marginTop: 14 }}>What we offer</h3>
              <ul>{lines(v.benefits).map((d, i) => <li key={i}>{d}</li>)}</ul>
            </>
          )}
          <div className="callout t-info" style={{ marginTop: 16 }}>
            Shortlisted applicants write a short assessment before the interview.
            {(v.screening ?? []).length > 0 && " Answer every question on the form."}
          </div>
        </div>

        {v.closed ? (
          <div className="card card-pad">
            <h2>Applications have closed</h2>
            <p className="muted">Thank you for your interest. <Link to="/careers">See other positions</Link>.</p>
          </div>
        ) : (
          <form className="card card-pad stack" onSubmit={submit}>
            <h2>Apply</h2>
            <div className="grid grid-2">
              <Field label="First name"><input className="input" value={f.firstName} onChange={set("firstName")} required /></Field>
              <Field label="Surname"><input className="input" value={f.lastName} onChange={set("lastName")} required /></Field>
            </div>
            <Field label="Cell number"><input className="input" inputMode="tel" value={f.phone} onChange={set("phone")} required /></Field>
            <Field label="Email"><input className="input" type="email" value={f.email} onChange={set("email")} /></Field>
            <div className="grid grid-2">
              <Field label={v.min_experience_years ? "Years of relevant experience" : "Years of experience"}>
                <input className="input" inputMode="decimal" value={f.yearsExperience} onChange={set("yearsExperience")} required={!!v.min_experience_years} />
              </Field>
              <Field label="Current / last employer"><input className="input" value={f.currentEmployer} onChange={set("currentEmployer")} /></Field>
            </div>
            {(v.screening ?? []).map((q, i) => (
              <Field key={i} label={q}>
                <textarea className="textarea" rows={2} value={answers[i] ?? ""} onChange={(e) => { const n = [...answers]; n[i] = e.target.value; setAnswers(n); }} required />
              </Field>
            ))}
            <label className="upload-box">
              <Upload size={20} />
              <span>{file ? <>CV · <b>{file.name}</b></> : <>Attach your CV <span className="dim">(PDF, Word or photo, max 10 MB)</span></>}</span>
              <input type="file" accept=".pdf,.doc,.docx,image/*" onChange={(e) => (setFile(e.target.files?.[0] ?? null), setErr(null))} hidden />
            </label>
            <label className="upload-box">
              <Upload size={20} />
              <span>{idDoc ? <>ID · <b>{idDoc.name}</b></> : <>Attach a copy of your ID or passport <span className="dim">(PDF or photo)</span></>}</span>
              <input type="file" accept=".pdf,image/*" onChange={(e) => (setIdDoc(e.target.files?.[0] ?? null), setErr(null))} hidden />
            </label>
            <div className="stack" style={{ gap: 6 }}>
              {quals.length < MAX_QUALS && (
                <label className="upload-box">
                  <Upload size={20} />
                  <span>
                    {quals.length ? "Add another degree or certificate" : "Degrees and certificates"} <span className="dim">(optional, up to {MAX_QUALS})</span>
                  </span>
                  <input
                    type="file"
                    multiple
                    accept=".pdf,.doc,.docx,image/*"
                    onChange={(e) => {
                      const picked = [...(e.target.files ?? [])];
                      setQuals((cur) => [...cur, ...picked].slice(0, MAX_QUALS));
                      e.target.value = "";
                    }}
                    hidden
                  />
                </label>
              )}
              {quals.map((q, i) => (
                <div key={`${q.name}-${i}`} className="row-between upload-picked">
                  <span>{q.name}</span>
                  <button type="button" className="icon-btn" aria-label={`Remove ${q.name}`} onClick={() => setQuals((cur) => cur.filter((_, j) => j !== i))}>
                    <X size={16} />
                  </button>
                </div>
              ))}
            </div>
            <Field label="Anything else we should know?" hint="optional">
              <textarea className="textarea" rows={3} value={f.message} onChange={set("message")} />
            </Field>
            <input type="text" name="website" tabIndex={-1} autoComplete="off" style={{ position: "absolute", left: -9999 }} aria-hidden="true" />
            <label className="check">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required />
              <span>
                I consent to Puriflow processing my personal information, including my ID and qualifications, for this recruitment process, in line with POPIA. If I'm not successful my information will be deleted. An AI service (Anthropic,
                which processes data in the United States) may help the hiring team read my CV and assessment answers; people make every decision.
              </span>
            </label>
            <label className="check">
              <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
              <span>Keep my CV and documents on file for other suitable positions for {KEEP_ON_FILE_MONTHS} months.</span>
            </label>
            {err && <div className="callout t-bad">{err}</div>}
            <button className="btn btn-primary btn-lg" disabled={busy || !consent}>
              {busy ? "Sending…" : "Submit application"}
            </button>
          </form>
        )}
      </div>
    </CareersFrame>
  );
}

/** What the link asks for: an applicant's CV, ID and certificates, or an employee's documents for the personnel file. */
type Wanted = { key: string; label: string; max: number; received: number };
/** A CV and certificates may be Word documents; the rest are a scan or a photo. */
const wordToo = (key: string) => key === "cv" || key === "qualifications";
type UploadRequest = { firstName: string; position: string | null; expiresAt: string; filesLeft: number; wanted: Wanted[]; details?: boolean };

/** The page a candidate's documents link opens (the owner, 5 Nov 2026): upload what Puriflow asked for, nothing else. */
export function CareerUpload() {
  const { token } = useParams();
  const { data, error, reload } = useLoad(() => api.get<UploadRequest>(`/api/careers/upload/${token}`), [token]);
  const [picked, setPicked] = useState<Record<string, File[]>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [sent, setSent] = useState(false);
  if (error) return <CareersFrame><div className="card card-pad" style={{ maxWidth: 560, margin: "0 auto" }}>{error}</div></CareersFrame>;
  if (!data) return <CareersFrame><Loading /></CareersFrame>;
  // the details link: details, documents and signature on one page, sent once (22 Nov 2026)
  if ("details" in data && data.details) return sent || (data as unknown as DetailsRequest).detailsDone ? <DetailsSent /> : <DetailsLinkForm token={token!} data={data as unknown as DetailsRequest} onSent={() => setSent(true)} />;
  const count = Object.values(picked).reduce((n, l) => n + l.length, 0);
  const add = (w: Wanted, files: File[]) => {
    setErr(null);
    setDone(false);
    setPicked((p) => ({ ...p, [w.key]: [...(w.max > 1 ? (p[w.key] ?? []) : []), ...files].slice(0, w.max) }));
  };
  const send = async () => {
    setErr(null);
    const fd = new FormData();
    const all: File[] = [];
    for (const w of data.wanted)
      for (const f of picked[w.key] ?? []) {
        const small = await smallerPhoto(f);
        if (small.size > MAX_FILE) return setErr(`"${f.name}" is larger than 10 MB. Please save a smaller PDF or photo.`);
        fd.append(w.key, small);
        all.push(small);
      }
    if (!all.length) return setErr("Choose a file to upload.");
    setBusy(true);
    try {
      await api.post(`/api/careers/upload/${token}`, fd);
      setPicked({});
      setDone(true);
      reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <CareersFrame>
      <div className="card card-pad stack" style={{ maxWidth: 560, margin: "0 auto" }}>
        <h1 style={{ margin: 0 }}>Your documents</h1>
        <p className="muted" style={{ margin: 0 }}>
          Dear {data.firstName}{data.position ? <>, for the <b>{data.position}</b> position</> : null}. This link is valid until {fmtDate(data.expiresAt)}.
        </p>
        {done && (
          <div className="callout t-good" role="status">
            <CheckCircle2 size={16} style={{ verticalAlign: -3 }} /> Thank you, we've received them.
          </div>
        )}
        {data.wanted.map((w) => {
          const mine = picked[w.key] ?? [];
          return (
            <div key={w.key} className="stack" style={{ gap: 6 }}>
              <label className="upload-box" data-testid={`upload-${w.key}`}>
                <Upload size={20} />
                <span>
                  {w.label}{" "}
                  <span className="dim">
                    ({wordToo(w.key) ? "PDF, Word or photo" : "PDF or photo"}
                    {w.max > 1 ? `, up to ${w.max}` : ""}){w.received > 0 ? ` · ${w.received} received` : ""}
                  </span>
                </span>
                <input
                  type="file"
                  multiple={w.max > 1}
                  accept={wordToo(w.key) ? ".pdf,.doc,.docx,image/*" : ".pdf,image/*"}
                  onChange={(e) => {
                    add(w, [...(e.target.files ?? [])]);
                    e.target.value = "";
                  }}
                  hidden
                />
              </label>
              {mine.map((f, i) => (
                <div key={`${f.name}-${i}`} className="row-between upload-picked">
                  <span>{f.name}</span>
                  <button type="button" className="icon-btn" aria-label={`Remove ${f.name}`} onClick={() => setPicked((p) => ({ ...p, [w.key]: mine.filter((_, j) => j !== i) }))}>
                    <X size={16} />
                  </button>
                </div>
              ))}
            </div>
          );
        })}
        {err && <div className="callout t-bad">{err}</div>}
        <button className="btn btn-primary btn-lg" disabled={busy || !count || count > data.filesLeft} onClick={send} data-testid="upload-send">
          {busy ? "Sending…" : count ? `Send ${count} file${count === 1 ? "" : "s"}` : "Send"}
        </button>
      </div>
    </CareersFrame>
  );
}
