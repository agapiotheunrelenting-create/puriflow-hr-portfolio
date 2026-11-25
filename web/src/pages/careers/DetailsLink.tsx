// The employee details link (the owner, 22 Nov 2026): their details (the accountants' Employee Particulars questions),
// their documents and their signature, on one page, sent once. Required questions and documents must be there before
// Send works; what's left is listed. What they type is kept in this tab while they work (not after they close it).
import { BirthCalendar } from "../../components/BirthCalendar";
import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Upload, X } from "lucide-react";
import { DETAIL_QUESTIONS, DETAIL_SECTIONS, MAX_AGE, MIN_AGE, SA_BANKS, cleanAnswers, detailsProblems, fromSaId, type DetailAnswers, type DetailQuestion } from "@shared/employeedetails";
import { COMMON_COUNTRIES, COUNTRIES, countryOf } from "@shared/countries";
import { useParams } from "react-router-dom";
import { api, fmtDate } from "../../api";
import { Loading, useLoad } from "../../ui";
import { smallerPhoto } from "../../photos";
import { CareersFrame } from "../Careers";

type Wanted = { key: string; label: string; max: number; received: number; required?: boolean };
export type DetailsRequest = { firstName: string; expiresAt: string | null; filesLeft: number; wanted: Wanted[]; details: true; detailsDone: boolean; prefill: DetailAnswers };

const MAX_FILE = 10 * 1024 * 1024;
const wordToo = (key: string) => key === "cv" || key === "qualifications";

/** A signature drawn with a finger or mouse: a PNG cropped to the ink, or null. */
function SignBox({ onChange }: { onChange: (png: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = c.clientWidth * dpr;
    c.height = c.clientHeight * dpr;
    const ctx = c.getContext("2d")!;
    ctx.scale(dpr, dpr);
    Object.assign(ctx, { lineWidth: 2.4, lineCap: "round", lineJoin: "round", strokeStyle: "#0f1f3d" });
    let drawing = false;
    const at = (e: PointerEvent) => {
      const r = c.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top] as const;
    };
    const down = (e: PointerEvent) => {
      drawing = true;
      c.setPointerCapture(e.pointerId);
      const [x, y] = at(e);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 0.1, y + 0.1);
      ctx.stroke();
    };
    const move = (e: PointerEvent) => {
      if (!drawing) return;
      const [x, y] = at(e);
      ctx.lineTo(x, y);
      ctx.stroke();
    };
    const up = () => {
      if (!drawing) return;
      drawing = false;
      onChange(cropped(c));
    };
    c.addEventListener("pointerdown", down);
    c.addEventListener("pointermove", move);
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    return () => {
      c.removeEventListener("pointerdown", down);
      c.removeEventListener("pointermove", move);
      c.removeEventListener("pointerup", up);
      c.removeEventListener("pointercancel", up);
    };
  }, []);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <canvas ref={ref} className="sig-pad" aria-label="Sign here" data-testid="details-sign" />
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        style={{ alignSelf: "flex-start" }}
        onClick={() => {
          const c = ref.current!;
          c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
          onChange(null);
        }}
      >
        Clear
      </button>
    </div>
  );
}

function cropped(canvas: HTMLCanvasElement): string | null {
  const ctx = canvas.getContext("2d")!;
  const { width: w, height: h } = canvas;
  const px = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (px[(y * w + x) * 4 + 3] > 20) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0 || x1 - x0 < 8) return null;
  const out = document.createElement("canvas");
  out.width = x1 - x0 + 12;
  out.height = y1 - y0 + 12;
  out.getContext("2d")!.drawImage(canvas, x0 - 6, y0 - 6, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * The date of birth from a calendar to click (the owner, 24 Nov 2026), not the phone's own (22 Nov 2026: it showed
 * 11/22/2026, today, read the American way): only the years of someone 15 to 80, reading "15 June 1985" on every device.
 */
function BirthDate({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return <BirthCalendar value={value} onChange={onChange} label={label} minAge={MIN_AGE} maxAge={MAX_AGE} />;
}

/** The bank from the list (its universal branch code is filled in), or another typed in. */
function BankPick({ value, onChange, label, wrong }: { value: string; onChange: (v: string) => void; label: string; wrong: boolean }) {
  const listed = SA_BANKS.some((b) => b.name === value);
  const [other, setOther] = useState(!!value && !listed);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <select
        className="select"
        aria-label={label}
        aria-invalid={wrong || undefined}
        value={other ? "other" : value}
        onChange={(e) => {
          if (e.target.value === "other") {
            setOther(true);
            onChange("");
          } else {
            setOther(false);
            onChange(e.target.value);
          }
        }}
      >
        <option value="">Choose your bank</option>
        {SA_BANKS.map((b) => (
          <option key={b.name} value={b.name}>
            {b.name}
          </option>
        ))}
        <option value="other">Another bank</option>
      </select>
      {other && <input className="input" value={value} onChange={(e) => onChange(e.target.value)} placeholder="Bank name" aria-label="Bank name" maxLength={80} autoCapitalize="words" />}
    </div>
  );
}

function Question({ q, value, onChange, onDone, problem }: { q: DetailQuestion; value: string; onChange: (v: string) => void; onDone: () => void; problem?: string }) {
  const wrong = !!problem;
  const label = (
    <span>
      {q.label}
      {q.required ? <span className="req"> *</span> : null}
      {q.hint ? <span className="hint"> · {q.hint}</span> : null}
    </span>
  );
  // the problem under the question, in a few words (the label is already above it)
  // the question's own name is already above it
  const named = [`${q.label}: `, `${q.label.replace(/ \(.*\)$/, "")}: `].find((n) => problem?.startsWith(n));
  const short = problem ? (named ? problem.slice(named.length) : problem) : "";
  const said = problem ? <span className="details-err" role="alert">{short.charAt(0).toUpperCase() + short.slice(1)}</span> : null;
  if (q.kind === "choice")
    return (
      <div className="field" data-q={q.key}>
        {label}
        <div className="details-choice" role="radiogroup" aria-label={q.label}>
          {q.options!.map((o) => (
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={value === o}
              className={`chip-btn${value === o ? " on" : ""}`}
              onClick={() => {
                onChange(value === o ? "" : o);
                onDone();
              }}
            >
              {o}
            </button>
          ))}
        </div>
        {said}
      </div>
    );
  if (q.kind === "date" || q.kind === "country" || q.kind === "bank")
    return (
      <div className="field" data-q={q.key} onBlur={onDone}>
        {label}
        {q.kind === "date" ? (
          <BirthDate value={value} onChange={onChange} label={q.label} />
        ) : q.kind === "bank" ? (
          <BankPick value={value} onChange={onChange} label={q.label} wrong={wrong} />
        ) : (
          <select className="select" value={value} aria-label={q.label} aria-invalid={wrong || undefined} onChange={(e) => onChange(e.target.value)}>
            <option value="">Choose the country</option>
            <optgroup label="Most often">
              {COMMON_COUNTRIES.map((c) => (
                <option key={`c-${c}`} value={c}>
                  {c}
                </option>
              ))}
            </optgroup>
            <optgroup label="All countries">
              {COUNTRIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </optgroup>
          </select>
        )}
        {said}
      </div>
    );
  const common = {
    className: q.kind === "long" ? "textarea" : "input",
    value,
    "aria-invalid": wrong || undefined,
    "aria-label": q.label,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    onBlur: onDone,
  };
  return (
    <label className="field" data-q={q.key}>
      {label}
      {q.kind === "long" ? (
        <textarea {...common} rows={2} maxLength={300} />
      ) : (
        <input
          {...common}
          type={q.kind === "tel" ? "tel" : q.kind === "email" ? "email" : "text"}
          inputMode={q.kind === "digits" ? "numeric" : undefined}
          maxLength={q.max ?? (q.kind === "tel" ? 20 : 120)}
          autoCapitalize={q.kind === "name" ? "words" : q.key === "passport" || q.key === "workPermit" ? "characters" : undefined}
          autoComplete={q.key === "email" ? "email" : q.key === "cell" ? "tel" : "off"}
        />
      )}
      {said}
    </label>
  );
}

export function DetailsLinkForm({ token, data, onSent, postUrl }: { token: string; data: DetailsRequest; onSent: () => void; postUrl?: string }) {
  const keep = `phr-details-${token.slice(0, 12)}`;
  const [answers, setAnswers] = useState<DetailAnswers>(() => {
    let kept: DetailAnswers = {};
    try {
      kept = JSON.parse(sessionStorage.getItem(keep) ?? "{}");
    } catch {
      /* nothing kept */
    }
    const a = { ...data.prefill, ...kept };
    // the file's way of writing a country ("RSA") as the list has it
    if (a.country) a.country = countryOf(a.country) ?? a.country;
    return a;
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(keep, JSON.stringify(answers));
    } catch {
      /* private browsing: nothing kept */
    }
  }, [answers]);
  const [picked, setPicked] = useState<Record<string, File[]>>({});
  const [consent, setConsent] = useState(false);
  const [signature, setSignature] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tried, setTried] = useState(false);

  const problems = useMemo(() => detailsProblems(cleanAnswers(answers)), [answers]);
  // each question's problem shows once it has been answered or left, and every one after Send
  const [touched, setTouched] = useState<Set<string>>(() => new Set(Object.keys(data.prefill ?? {})));
  const answer = (key: string, v: string) =>
    setAnswers((a) => {
      const n = { ...a, [key]: v };
      // a valid SA ID number fills what it says: the date of birth, gender and (a citizen) the country
      if (key === "idNumber") {
        const id = fromSaId(v.replace(/[\s-]/g, ""));
        if (id) {
          if (!n.dateOfBirth) n.dateOfBirth = id.dateOfBirth;
          if (!n.gender) n.gender = id.gender;
          if (!n.country && id.country) n.country = id.country;
        }
      }
      // the bank's universal branch code, unless another code was typed
      if (key === "bankName") {
        const bank = SA_BANKS.find((b) => b.name === v);
        if (bank && (!n.branchCode || SA_BANKS.some((b) => b.branch === n.branchCode))) n.branchCode = bank.branch;
      }
      return n;
    });
  const docsLeft = data.wanted.filter((w) => w.required && !w.received && !(picked[w.key] ?? []).length);
  const todo = [
    ...problems.map((p) => ({ key: p.key, text: p.problem })),
    ...docsLeft.map((w) => ({ key: `doc-${w.key}`, text: `${w.label}: add it` })),
    ...(consent ? [] : [{ key: "consent", text: "Tick to confirm and consent" }]),
    ...(signature ? [] : [{ key: "sign", text: "Sign in the box" }]),
  ];
  const problemOf = (key: string) => (tried || touched.has(key) ? problems.find((p) => p.key === key)?.problem : undefined);
  const go = (key: string) => document.querySelector(`[data-q="${key}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });

  const send = async () => {
    setTried(true);
    setErr(null);
    if (todo.length) return go(todo[0]!.key);
    const fd = new FormData();
    fd.append("answers", JSON.stringify(cleanAnswers(answers)));
    fd.append("consent", "yes");
    fd.append("signature", signature!);
    for (const w of data.wanted)
      for (const f of picked[w.key] ?? []) {
        const small = await smallerPhoto(f);
        if (small.size > MAX_FILE) return setErr(`"${f.name}" is larger than 10 MB. Please save a smaller PDF or photo.`);
        fd.append(w.key, small);
      }
    setBusy(true);
    try {
      await api.post(postUrl ?? `/api/careers/upload/${token}/details`, fd);
      try {
        sessionStorage.removeItem(keep);
      } catch {
        /* nothing kept */
      }
      onSent();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <CareersFrame>
      <div className="card card-pad stack details-link" style={{ maxWidth: 640, margin: "0 auto" }}>
        <h1 style={{ margin: 0 }}>Your details for Puriflow</h1>
        {data.firstName && data.expiresAt && (
          <p className="muted" style={{ margin: 0 }}>
            Dear {data.firstName}. This link works until {fmtDate(data.expiresAt)}.
          </p>
        )}
        {DETAIL_SECTIONS.map((section) => (
          <section key={section} className="stack" style={{ gap: 10 }}>
            <h2 className="details-h">{section}</h2>
            <div className="details-grid">
              {DETAIL_QUESTIONS.filter((q) => q.section === section).map((q) => (
                <Question
                  key={q.key}
                  q={q}
                  value={answers[q.key] ?? ""}
                  problem={problemOf(q.key)}
                  onChange={(v) => answer(q.key, v)}
                  onDone={() => setTouched((t) => (t.has(q.key) ? t : new Set(t).add(q.key)))}
                />
              ))}
            </div>
          </section>
        ))}

        <section className="stack" style={{ gap: 10 }}>
          <h2 className="details-h">Your documents</h2>
          {data.wanted.map((w) => {
            const mine = picked[w.key] ?? [];
            return (
              <div key={w.key} className="stack" style={{ gap: 6 }} data-q={`doc-${w.key}`}>
                <label className={`upload-box${tried && w.required && !w.received && !mine.length ? " is-missing" : ""}`} data-testid={`upload-${w.key}`}>
                  <Upload size={20} />
                  <span>
                    {w.label}
                    {w.required ? <span className="req"> *</span> : null}{" "}
                    <span className="dim">
                      ({wordToo(w.key) ? "PDF, Word or photo" : "PDF or photo"}
                      {w.max > 1 ? `, up to ${w.max}` : ""}){w.received > 0 ? " · already received" : ""}
                    </span>
                  </span>
                  <input
                    type="file"
                    multiple={w.max > 1}
                    accept={wordToo(w.key) ? ".pdf,.doc,.docx,image/*" : ".pdf,image/*"}
                    onChange={(e) => {
                      const files = [...(e.target.files ?? [])];
                      setPicked((p) => ({ ...p, [w.key]: [...(w.max > 1 ? (p[w.key] ?? []) : []), ...files].slice(0, w.max) }));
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
        </section>

        <section className="stack" style={{ gap: 10 }}>
          <h2 className="details-h">Sign</h2>
          <label className="check-row" data-q="consent">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} data-testid="details-consent" /> I confirm these details are true and correct, and I consent to Puriflow and its accountants using them for my employment and payroll (POPIA).
          </label>
          <div data-q="sign">
            <SignBox onChange={setSignature} />
          </div>
        </section>

        {tried && todo.length > 0 && (
          <div className="callout t-warn" data-testid="details-todo">
            <b>Still to do:</b>
            <ul className="details-todo">
              {todo.slice(0, 8).map((t) => (
                <li key={t.key + t.text}>
                  <button type="button" className="link" onClick={() => go(t.key)}>
                    {t.text}
                  </button>
                </li>
              ))}
              {todo.length > 8 && <li>and {todo.length - 8} more</li>}
            </ul>
          </div>
        )}
        {err && <div className="callout t-bad">{err}</div>}
        <button className="btn btn-primary btn-lg" disabled={busy} onClick={() => void send()} data-testid="details-send">
          {busy ? "Sending…" : "Send everything"}
        </button>
      </div>
    </CareersFrame>
  );
}

export function DetailsSent() {
  return (
    <CareersFrame>
      <div className="card card-pad stack" style={{ maxWidth: 560, margin: "0 auto" }} data-testid="details-sent">
        <h1 style={{ margin: 0 }}>
          <CheckCircle2 size={22} style={{ verticalAlign: -3, color: "var(--good-fg)" }} /> Thank you
        </h1>
        <p style={{ margin: 0 }}>Your details and documents are with Puriflow HR.</p>
      </div>
    </CareersFrame>
  );
}

/** The general details link (22 Nov 2026): anyone Puriflow sends it to, on file or not yet. */
export function CareerDetails() {
  const { token } = useParams();
  const [sent, setSent] = useState(false);
  const { data, error } = useLoad(() => api.get<{ wanted: Wanted[] }>(`/api/careers/details/${token}`), [token]);
  if (error)
    return (
      <CareersFrame>
        <div className="card card-pad" style={{ maxWidth: 560, margin: "0 auto" }}>
          {error}
        </div>
      </CareersFrame>
    );
  if (!data)
    return (
      <CareersFrame>
        <Loading />
      </CareersFrame>
    );
  if (sent) return <DetailsSent />;
  return (
    <DetailsLinkForm
      token={token!}
      postUrl={`/api/careers/details/${token}`}
      data={{ firstName: "", expiresAt: null, filesLeft: 12, wanted: data.wanted, details: true, detailsDone: false, prefill: {} }}
      onSent={() => setSent(true)}
    />
  );
}
