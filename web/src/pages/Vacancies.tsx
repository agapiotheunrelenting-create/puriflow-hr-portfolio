import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Megaphone, Plus, ArrowLeft, Copy, Sparkles, Wand2, ExternalLink, Users, Link2, CheckCircle2, History, Loader2, Eye, RotateCcw, ShieldCheck, Lock, Send } from "lucide-react";
import { api, fmtDate, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { AiOffNotice, Badge, Empty, Field, Loading, Modal, PageHead, copyText, useLoad, useToast, type Tone } from "../ui";
import { useRoles } from "../components/IssueTest";
import { SampleBadge } from "../pipeline/bits";
import { useUnsavedChanges } from "../unsaved";
import { genericPhrases } from "@shared/adverts";
import "../styles/ai.css";
import { FilterPills } from "../components/ShowMore";
import { RegretsModal, useRegretsOwed } from "../pipeline/Regrets";

type Channel = "linkedin" | "gumtree" | "whatsapp";
type Advert = {
  title?: string;
  linkedin?: string;
  gumtree?: string;
  whatsapp?: string;
  origin?: "ai" | "template";
  generatedAt?: string;
  generatedBy?: string | null;
  editedAt?: string;
  editedBy?: string | null;
};
type AdvertVersion = Advert & { approvedAt?: string | null; replacedAt: string };
type Vacancy = {
  id: number;
  role_id: number | null;
  role_title: string | null;
  role_department?: string | null;
  role_duties?: string[] | null;
  title: string;
  slug: string;
  location: string | null;
  employment_type: string | null;
  seniority: string | null;
  department: string | null;
  salary: string | null;
  closing_date: string | null;
  summary: string | null;
  duties: string | null;
  requirements: string | null;
  benefits: string | null;
  screening: string[];
  screening_suggested?: string[];
  /** Advertised as essential; applicants with less are flagged for HR, not rejected. */
  min_experience_years?: number | null;
  /** Applicants may also email their CV here (they're then added by hand). */
  apply_email?: string | null;
  adverts: Advert;
  advert_history?: AdvertVersion[];
  advert_state: "none" | "draft" | "approved" | "outdated";
  /** The details changed after the advert was written: which, until it's updated or kept. */
  advert_stale_fields?: string[];
  /** Sample data: never on the public careers page. */
  is_demo?: boolean;
  advert_approved_at: string | null;
  advert_approved_by_name?: string | null;
  status: "draft" | "open" | "closed";
  applicants?: number;
  new_applicants?: number;
  by_source?: Record<string, number> | null;
  updated_at: string;
};
type Detail = { vacancy: Vacancy; applyUrl: string; aiEnabled: boolean; seniorityOptions: Record<string, string> };

const statusTone: Record<string, Tone> = { draft: "dim", open: "good", closed: "warn" };
const statusLabel: Record<string, string> = { draft: "Draft", open: "Open", closed: "Closed" };
const ADVERT_STATE: Record<string, { label: string; tone: Tone }> = {
  none: { label: "No advert", tone: "dim" },
  draft: { label: "Not approved", tone: "warn" },
  approved: { label: "Approved", tone: "good" },
  outdated: { label: "Needs updating", tone: "bad" },
};
const CHANNELS: { id: Channel; label: string }[] = [
  { id: "linkedin", label: "LinkedIn" },
  { id: "gumtree", label: "Gumtree" },
  { id: "whatsapp", label: "WhatsApp" },
];
const SENIORITY_FALLBACK: Record<string, string> = { entry: "Entry level", experienced: "Experienced", supervisor: "Supervisor / team leader", manager: "Manager", senior: "Senior manager" };
const MAX_SCREENING = 5;
/** The columns the vacancy form saves, as the form showed them when editing began (the server's overwrite check). */
const VACANCY_COLS = ["role_id", "title", "location", "employment_type", "seniority", "department", "salary", "closing_date", "summary", "duties", "requirements", "benefits", "screening", "min_experience_years", "apply_email", "status"] as const;
const wasOf = (v: Partial<Vacancy> | null) => (v ? Object.fromEntries(VACANCY_COLS.map((k) => [k, (v as Record<string, unknown>)[k] ?? null])) : undefined);

export function Vacancies() {
  const nav = useNavigate();
  const { can } = useAuth();
  const { data, error } = useLoad(() => api.get<{ vacancies: Vacancy[] }>("/api/vacancies"), []);
  const manage = can("recruit.manage");
  // closed vacancies stay out of the way until asked for (the owner, 15 Oct 2026)
  const [view, setView] = useState<"active" | "closed" | "all">("active");
  const all = data?.vacancies ?? [];
  const closedCount = all.filter((v) => v.status === "closed").length;
  const list = all.filter((v) => view === "all" || (view === "closed" ? v.status === "closed" : v.status !== "closed"));
  return (
    <div className="content">
      <PageHead
        title="Vacancies & adverts"
        actions={
          manage && (
            <button className="btn btn-primary" onClick={() => nav("/vacancies/new")}>
              <Plus size={16} /> New vacancy
            </button>
          )
        }
      />
      <div className="card">
        {closedCount > 0 && (
          <div className="list-tools" style={{ paddingTop: 12 }}>
            <FilterPills
              label="Show"
              value={view}
              onChange={setView}
              options={[
                { id: "active", label: "Open and drafts", count: all.length - closedCount },
                { id: "closed", label: "Closed", count: closedCount },
                { id: "all", label: "All", count: all.length },
              ]}
            />
          </div>
        )}
        {error ? (
          <div className="card-body"><div className="callout t-bad">{error}</div></div>
        ) : !data ? (
          <Loading />
        ) : !data.vacancies.length ? (
          <Empty icon={<Megaphone size={34} />} title="No vacancies yet" />
        ) : !list.length ? (
          <Empty icon={<Megaphone size={34} />} title={view === "closed" ? "No closed vacancies" : "No open vacancies"} />
        ) : (
          <table className="tbl stackable">
            <thead>
              <tr>
                <th>Vacancy</th>
                <th>Status</th>
                <th>Advert</th>
                <th>Closes</th>
                <th className="num">Applicants</th>
                <th>Where they came from</th>
              </tr>
            </thead>
            <tbody>
              {list.map((v) => (
                <tr key={v.id} className="clickable" onClick={() => nav(`/vacancies/${v.id}`)}>
                  <td className="primary" data-label="Vacancy">
                    <Link to={`/vacancies/${v.id}`} onClick={(e) => e.stopPropagation()} style={{ color: "inherit", textDecoration: "none" }}>
                      <b>{v.title}</b>
                    </Link>{" "}
                    {v.is_demo && <SampleBadge />}
                    <div className="dim">{[v.location, v.seniority ? SENIORITY_FALLBACK[v.seniority] : null].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td data-label="Status">
                    <Badge tone={statusTone[v.status]}>{statusLabel[v.status]}</Badge>
                  </td>
                  <td data-label="Advert">
                    <Badge tone={ADVERT_STATE[v.advert_state]?.tone ?? "dim"}>{ADVERT_STATE[v.advert_state]?.label ?? "—"}</Badge>
                  </td>
                  <td data-label="Closes">{v.closing_date ? fmtDate(v.closing_date) : "—"}</td>
                  <td data-label="Applicants" className="num tabular">
                    {v.applicants ?? 0}
                    {!!v.new_applicants && (
                      <div>
                        <Badge tone="info">{v.new_applicants} new</Badge>
                      </div>
                    )}
                  </td>
                  <td data-label="Sources" className="dim">
                    {v.by_source ? Object.entries(v.by_source).map(([k, n]) => `${k} ${n}`).join(" · ") : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

const EMPTY: Partial<Vacancy> = {
  title: "",
  location: "Fourways, Johannesburg",
  employment_type: "Permanent, full-time",
  seniority: null,
  department: "",
  salary: "",
  closing_date: "",
  summary: "",
  duties: "",
  requirements: "",
  benefits: "",
  screening: [],
  min_experience_years: null,
  apply_email: "hello@example.com",
  status: "draft",
};

export function VacancyEdit() {
  const { id } = useParams();
  const isNew = id === "new";
  const nav = useNavigate();
  const toast = useToast();
  const roles = useRoles();
  const { can } = useAuth();
  const manage = can("recruit.manage");
  const { data, error, reload } = useLoad(() => (isNew ? Promise.resolve(null) : api.get<Detail>(`/api/vacancies/${id}`)), [id]);
  const [form, setForm] = useState<Partial<Vacancy> | null>(null);
  // the vacancy as it was when editing began: the save says so, and a change someone made meanwhile is never overwritten
  const [base, setBase] = useState<Partial<Vacancy> | null>(null);
  const [busy, setBusy] = useState(false);
  const [advertDirty, setAdvertDirty] = useState(false);
  const dirty = form !== null;
  const guard = useUnsavedChanges(manage && (dirty || advertDirty), dirty ? "the vacancy details" : "the advert changes");
  // turned down and not told yet (the owner, 5 Nov 2026)
  const regrets = useRegretsOwed(isNew || !manage ? null : Number(id));
  const [showRegrets, setShowRegrets] = useState(false);
  const owed = regrets.data?.people.length ?? 0;
  if (error)
    return (
      <div className="content">
        <Link to="/vacancies" className="btn btn-ghost btn-sm" style={{ marginBottom: 10 }}>
          <ArrowLeft size={15} /> Vacancies
        </Link>
        <div className="callout t-bad">{error}</div>
      </div>
    );
  if (isNew && !manage)
    return (
      <div className="content">
        <div className="callout t-warn">Only HR can create vacancies.</div>
      </div>
    );
  const v = form ?? (isNew ? EMPTY : (data?.vacancy ?? null));
  if (!v) return <Loading />;
  const set = (k: keyof Vacancy, val: unknown) => {
    if (!form) setBase(v);
    setForm({ ...v, [k]: val });
  };
  const undo = () => {
    setForm(null);
    setBase(null);
  };
  const seniorityOptions = data?.seniorityOptions ?? SENIORITY_FALLBACK;

  const save = async (status?: Vacancy["status"]) => {
    if (!v.title?.trim()) return toast("Give the vacancy a title.", true);
    setBusy(true);
    const body = {
      roleId: v.role_id ?? null,
      title: v.title,
      location: v.location ?? "",
      employmentType: v.employment_type ?? "",
      seniority: v.seniority || null,
      department: v.department ?? "",
      salary: v.salary ?? "",
      closingDate: v.closing_date || null,
      summary: v.summary ?? "",
      duties: v.duties ?? "",
      requirements: v.requirements ?? "",
      benefits: v.benefits ?? "",
      screening: (v.screening ?? []).map((s) => s.trim()).filter((s) => s.length >= 3),
      minExperienceYears: v.min_experience_years || null,
      applyEmail: v.apply_email?.trim() ?? "",
      status: status ?? v.status,
      ...(isNew ? {} : { was: wasOf(base ?? data?.vacancy ?? null) }),
    };
    try {
      if (isNew) {
        const r = await api.post<{ id: number }>("/api/vacancies", body);
        toast("Vacancy saved. Next: create the advert.");
        setForm(null);
        guard.release();
        nav(`/vacancies/${r.id}`, { replace: true });
      } else {
        const r = await api.put<{ advertOutdated?: string[] }>(`/api/vacancies/${id}`, body);
        toast(
          r.advertOutdated?.length
            ? "Saved. The advert still has the old details: update it under Advert."
            : status === "open"
              ? "Vacancy is open: the apply link works now"
              : status === "closed"
                ? "Vacancy closed"
                : "Saved",
        );
        undo();
        reload();
      }
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="content">
      {guard.dialog}
      {showRegrets && !isNew && <RegretsModal vacancyId={Number(id)} onClose={() => setShowRegrets(false)} onChanged={regrets.reload} />}
      <Link to="/vacancies" className="btn btn-ghost btn-sm" style={{ marginBottom: 10 }}>
        <ArrowLeft size={15} /> Vacancies
      </Link>
      <PageHead
        title={isNew ? "New vacancy" : v.title || "Vacancy"}
        sub={
          !isNew && data ? (
            <span className="row" style={{ gap: 8 }}>
              <Badge tone={statusTone[data.vacancy.status]}>{statusLabel[data.vacancy.status]}</Badge>
              {data.vacancy.is_demo && <Badge tone="dim">Sample · not public</Badge>}
              <Badge tone={ADVERT_STATE[data.vacancy.advert_state].tone}>Advert: {ADVERT_STATE[data.vacancy.advert_state].label.toLowerCase()}</Badge>
              {data.vacancy.is_demo && <SampleBadge />}
              {dirty && <span className="dim">Unsaved changes</span>}
            </span>
          ) : (
            "Fill in what you know: the advert is built from these details."
          )
        }
        actions={
          manage && (
            <>
              {owed > 0 && (
                <button className="btn" onClick={() => setShowRegrets(true)} data-testid="regrets-owed">
                  <Send size={15} /> Regrets owed ({owed})
                </button>
              )}
              {!isNew && data?.vacancy.status !== "open" && (
                <button className="btn btn-primary" disabled={busy} onClick={() => save("open")}>
                  Open vacancy
                </button>
              )}
              {!isNew && data?.vacancy.status === "open" && (
                <button className="btn" disabled={busy} onClick={() => save("closed")}>
                  Close vacancy
                </button>
              )}
              <button className={`btn${isNew || dirty ? " btn-primary" : ""}`} disabled={busy || (!isNew && !dirty)} onClick={() => save()}>
                {busy ? "Saving…" : "Save"}
              </button>
            </>
          )
        }
      />
      {!manage && (
        <div className="callout t-info" style={{ marginBottom: 16 }}>
          <Lock size={14} style={{ verticalAlign: -2 }} /> View only. HR can change it.
        </div>
      )}
      <div className="grid grid-side">
        <fieldset disabled={!manage} className="card card-pad stack" style={{ margin: 0, minWidth: 0 }}>
          <legend className="sr-only">Vacancy details</legend>
          <div className="grid grid-2">
            <Field label="Job title">
              <input className="input" value={v.title ?? ""} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Operations Manager" />
            </Field>
            <Field label="Linked role">
              <select className="select" value={v.role_id ?? ""} onChange={(e) => set("role_id", e.target.value ? Number(e.target.value) : null)}>
                <option value="">None</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Level">
              <select className="select" value={v.seniority ?? ""} onChange={(e) => set("seniority", e.target.value || null)}>
                <option value="">Not set</option>
                {Object.entries(seniorityOptions).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Department" hint={data?.vacancy.role_department && !v.department ? `role: ${data.vacancy.role_department}` : "optional"}>
              <input className="input" value={v.department ?? ""} onChange={(e) => set("department", e.target.value)} placeholder={data?.vacancy.role_department ?? "e.g. Operations"} />
            </Field>
            <Field label="Location">
              <input className="input" value={v.location ?? ""} onChange={(e) => set("location", e.target.value)} />
            </Field>
            <Field label="Type">
              <input className="input" value={v.employment_type ?? ""} onChange={(e) => set("employment_type", e.target.value)} />
            </Field>
            <Field label="Salary" hint="optional">
              <input className="input" value={v.salary ?? ""} onChange={(e) => set("salary", e.target.value)} placeholder="e.g. R18,000 – R22,000 per month" />
            </Field>
            <Field label="Closing date">
              <input className="input" type="date" value={v.closing_date?.slice(0, 10) ?? ""} onChange={(e) => set("closing_date", e.target.value)} />
            </Field>
          </div>
          <Field label="About the role" hint="2–3 sentences">
            <textarea className="textarea" rows={3} value={v.summary ?? ""} onChange={(e) => set("summary", e.target.value)} />
          </Field>
          <div className="grid grid-2">
            <Field label="Main duties" hint="one per line">
              <textarea className="textarea" rows={7} value={v.duties ?? ""} onChange={(e) => set("duties", e.target.value)} />
            </Field>
            <Field label="Requirements" hint="one per line">
              <textarea className="textarea" rows={7} value={v.requirements ?? ""} onChange={(e) => set("requirements", e.target.value)} />
            </Field>
          </div>
          <Field label="What we offer" hint="optional, one per line">
            <textarea className="textarea" rows={3} value={v.benefits ?? ""} onChange={(e) => set("benefits", e.target.value)} />
          </Field>
          <div className="grid grid-2">
            <Field label="Minimum experience (years)" hint="optional">
              <input
                className="input"
                type="number"
                min={1}
                max={40}
                inputMode="numeric"
                value={v.min_experience_years ?? ""}
                onChange={(e) => set("min_experience_years", e.target.value ? Math.max(1, Math.min(40, Math.round(Number(e.target.value)))) : null)}
                placeholder="e.g. 3"
              />
            </Field>
            <Field label="Applications by email too" hint="optional">
              <input className="input" type="email" value={v.apply_email ?? ""} onChange={(e) => set("apply_email", e.target.value)} placeholder="hello@example.com" />
            </Field>
          </div>
          <Field label="Questions applicants must answer" hint={`up to ${MAX_SCREENING}, one per line`}>
            <textarea
              className="textarea"
              rows={4}
              value={(v.screening ?? []).join("\n")}
              onChange={(e) => set("screening", e.target.value.split("\n").slice(0, MAX_SCREENING))}
              placeholder={"How many years have you managed staff in a retail or production environment?\nDo you have a valid Code 08 driver's licence?"}
            />
          </Field>
          {!isNew && data && manage && (data.vacancy.screening_suggested ?? []).length > 0 && (
            <ScreeningSuggestions
              vacancyId={data.vacancy.id}
              suggestions={data.vacancy.screening_suggested ?? []}
              current={v.screening ?? []}
              onDone={(accepted, saved) => {
                if (form) {
                  const merged = [...(form.screening ?? [])];
                  for (const q of accepted) if (merged.length < MAX_SCREENING && !merged.some((x) => x.trim().toLowerCase() === q.toLowerCase())) merged.push(q);
                  setForm({ ...form, screening: merged });
                  // the server already holds the accepted questions: that's the starting point now
                  setBase((b) => (b ? { ...b, screening: saved } : b));
                }
                reload();
              }}
            />
          )}
          {manage && (isNew || dirty) && (
            // the Save at the top is out of sight at the end of this long form, especially on a phone
            <div className="save-bar" role="region" aria-label="Save the vacancy">
              <span className="save-bar-text">{isNew ? "Not saved yet" : "You have unsaved changes"}</span>
              <div className="row" style={{ gap: 8 }}>
                {!isNew && (
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={undo}>
                    Undo changes
                  </button>
                )}
                <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => save()}>
                  {busy ? "Saving…" : "Save"}
                </button>
              </div>
            </div>
          )}
        </fieldset>
        {!isNew && data ? (
          <AdvertPanel detail={data} manage={manage} unsavedDetails={dirty} onChange={reload} onDraftChange={setAdvertDirty} />
        ) : (
          <div className="card card-pad muted">Save the vacancy to create the advert.</div>
        )}
      </div>
    </div>
  );
}

function ScreeningSuggestions({ vacancyId, suggestions, current, onDone }: { vacancyId: number; suggestions: string[]; current: string[]; onDone: (accepted: string[], saved: string[]) => void }) {
  const toast = useToast();
  const [items, setItems] = useState(suggestions.map((q) => ({ q, on: false })));
  const [busy, setBusy] = useState(false);
  const room = Math.max(0, MAX_SCREENING - current.filter((s) => s.trim()).length);
  const chosen = items.filter((i) => i.on && i.q.trim().length >= 3);
  const send = async (accept: string[]) => {
    setBusy(true);
    try {
      const r = await api.post<{ screening: string[] }>(`/api/vacancies/${vacancyId}/screening/suggestions`, { accept });
      toast(accept.length ? `${accept.length} question${accept.length === 1 ? "" : "s"} added to the application form` : "Suggestions dismissed");
      onDone(accept, r.screening);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="callout t-info screening-suggest stack" style={{ gap: 8 }}>
      <div>
        <b>Suggested screening questions</b>
        {room === 0 ? "The form is full: remove one first." : `You can add ${room} more.`}
      </div>
      {items.map((it, i) => (
        <label key={i} className="check">
          <input
            type="checkbox"
            checked={it.on}
            disabled={!it.on && chosen.length >= room}
            onChange={(e) => setItems(items.map((x, k) => (k === i ? { ...x, on: e.target.checked } : x)))}
          />
          <span style={{ flex: 1 }}>
            <input className="input" value={it.q} aria-label={`Suggested question ${i + 1}`} onChange={(e) => setItems(items.map((x, k) => (k === i ? { ...x, q: e.target.value } : x)))} />
          </span>
        </label>
      ))}
      <div className="row">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !chosen.length} onClick={() => send(chosen.map((c) => c.q.trim()))}>
          Add {chosen.length || ""} to the form
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => send([])}>
          Dismiss all
        </button>
      </div>
    </div>
  );
}

type Confirm = { kind: "generate"; useAi: boolean } | { kind: "restore"; index: number } | null;

function AdvertPanel({
  detail,
  manage,
  unsavedDetails,
  onChange,
  onDraftChange,
}: {
  detail: Detail;
  manage: boolean;
  unsavedDetails: boolean;
  onChange: () => void;
  onDraftChange: (dirty: boolean) => void;
}) {
  const { vacancy, applyUrl, aiEnabled } = detail;
  const toast = useToast();
  const [tab, setTab] = useState<Channel>("linkedin");
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<Partial<Record<Channel, string>>>({});
  // the three texts when editing began: the save says so, and an advert rewritten meanwhile is never overwritten
  const [startedFrom, setStartedFrom] = useState<Record<Channel, string> | null>(null);
  const clearDraft = () => {
    setDraft({});
    setStartedFrom(null);
  };
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [preview, setPreview] = useState<AdvertVersion | null>(null);
  const ads = vacancy.adverts ?? {};
  const text = draft[tab] ?? ads[tab] ?? "";
  const has = vacancy.advert_state !== "none";
  // the details changed after it was written (the owner, 25 Oct 2026: LinkedIn and Gumtree still got the first one)
  const stale = has ? (vacancy.advert_stale_fields ?? []) : [];
  const approved = has && !!vacancy.advert_approved_at && !stale.length;
  const dirty = (Object.keys(draft) as Channel[]).some((k) => (draft[k] ?? "") !== (ads[k] ?? ""));
  useEffect(() => onDraftChange(dirty), [dirty, onDraftChange]);
  const canPost = approved && !dirty && !stale.length;
  const history = vacancy.advert_history ?? [];
  const step = !has || stale.length ? 1 : !approved ? (dirty ? 2 : 3) : 4;

  const generate = async (useAi: boolean) => {
    setConfirm(null);
    setBusy(useAi ? "ai" : "template");
    try {
      const r = await api.post<{ screeningSuggested: string[] }>(`/api/vacancies/${vacancy.id}/generate`, { useAi, replace: has });
      clearDraft();
      onChange();
      toast(
        useAi
          ? `The AI wrote a draft. Check every line, then approve it.${r.screeningSuggested.length ? " It also suggested screening questions." : ""}`
          : "Advert built from the vacancy details. Check it, then approve it.",
      );
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const keep = async () => {
    setBusy("keep");
    try {
      await api.post(`/api/vacancies/${vacancy.id}/adverts/keep`);
      onChange();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const saveEdits = async () => {
    setBusy("save");
    try {
      const r = await api.put<{ approvalRemoved: boolean }>(`/api/vacancies/${vacancy.id}/adverts`, {
        linkedin: draft.linkedin ?? ads.linkedin ?? "",
        gumtree: draft.gumtree ?? ads.gumtree ?? "",
        whatsapp: draft.whatsapp ?? ads.whatsapp ?? "",
        was: startedFrom ?? { linkedin: ads.linkedin ?? "", gumtree: ads.gumtree ?? "", whatsapp: ads.whatsapp ?? "" },
      });
      clearDraft();
      onChange();
      toast(r.approvalRemoved ? "Changes saved. The advert needs approval again before posting." : "Changes saved");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const approve = async () => {
    setBusy("approve");
    try {
      await api.post(`/api/vacancies/${vacancy.id}/adverts/approve`);
      onChange();
      toast("Advert approved. You can post it now.");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const restore = async (index: number) => {
    setConfirm(null);
    setBusy("restore");
    try {
      await api.post(`/api/vacancies/${vacancy.id}/adverts/restore`, { index });
      clearDraft();
      onChange();
      toast("Earlier version restored as a draft. Approve it before posting.");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  const postLinks: Record<Channel, string> = {
    linkedin: "https://www.linkedin.com/feed/?shareActive=true",
    gumtree: "https://www.gumtree.co.za/post.html",
    whatsapp: `https://wa.me/?text=${encodeURIComponent(ads.whatsapp ?? "")}`,
  };
  const label = CHANNELS.find((c) => c.id === tab)!.label;
  const generic = genericPhrases(text);

  return (
    <div className="stack">
      <div className="card card-pad stack" style={{ gap: 10 }}>
        <div className="row-between">
          <h3>Apply link</h3>
          {vacancy.status !== "open" && <Badge tone="warn">Works once opened</Badge>}
        </div>
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <input className="input" readOnly value={applyUrl} aria-label="Apply link" />
          <button className="btn btn-sm" onClick={() => copyText(applyUrl).then(() => toast("Link copied"))} aria-label="Copy link">
            <Copy size={14} />
          </button>
          <a className="btn btn-sm" href={applyUrl} target="_blank" rel="noreferrer" aria-label="Open the apply page">
            <ExternalLink size={14} />
          </a>
        </div>
        <Link className="btn btn-soft btn-sm" to={`/candidates?vacancy=${vacancy.id}`} style={{ alignSelf: "flex-start" }}>
          <Users size={14} /> View applicants ({vacancy.applicants ?? 0})
        </Link>
      </div>

      <div className="card">
        <div className="card-head">
          <h3>Advert</h3>
          <Badge tone={ADVERT_STATE[vacancy.advert_state].tone}>{ADVERT_STATE[vacancy.advert_state].label}</Badge>
        </div>
        <div className="card-body stack" style={{ gap: 12 }}>
          <div className="advert-steps" aria-label="Advert steps">
            {["Generate", "Review and edit", "Approve", "Post"].map((s, i) => (
              <span key={s} className={i + 1 < step ? "done" : i + 1 === step ? "on" : ""}>
                {i > 0 && <span aria-hidden="true">→ </span>}
                {i + 1 < step && <CheckCircle2 size={12} style={{ verticalAlign: -1 }} />} {s}
              </span>
            ))}
          </div>

          {!has ? (
            <>
              <p className="muted" style={{ margin: 0 }}>
                No advert yet.
              </p>
              {manage && (
                <div className="row">
                  {aiEnabled && (
                    <button className="btn btn-primary" disabled={!!busy || unsavedDetails} onClick={() => generate(true)}>
                      {busy === "ai" ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />} {busy === "ai" ? "Writing…" : "Write with AI"}
                    </button>
                  )}
                  <button className={`btn${aiEnabled ? "" : " btn-primary"}`} disabled={!!busy || unsavedDetails} onClick={() => generate(false)}>
                    {busy === "template" ? <Loader2 size={15} className="spin" /> : <Wand2 size={15} />} Build from the details (no AI)
                  </button>
                </div>
              )}
              {manage && unsavedDetails && <div className="dim">Save the details first.</div>}
              {manage && !aiEnabled && <AiOffNotice what="AI-written adverts" />}
            </>
          ) : (
            <>
              {stale.length > 0 && (
                <div className="callout t-warn stack" style={{ gap: 8 }} data-testid="advert-outdated">
                  <div>
                    <b>This advert has the old details.</b> Changed since it was written: {stale.join(", ").toLowerCase()}.
                  </div>
                  {manage && (
                    <div className="row" style={{ gap: 8 }}>
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={!!busy || unsavedDetails}
                        onClick={() => (dirty ? setConfirm({ kind: "generate", useAi: ads.origin === "ai" && aiEnabled }) : generate(ads.origin === "ai" && aiEnabled))}
                        data-testid="advert-update"
                      >
                        {busy === "ai" || busy === "template" ? <Loader2 size={14} className="spin" /> : ads.origin === "ai" && aiEnabled ? <Sparkles size={14} /> : <Wand2 size={14} />}{" "}
                        {busy === "ai" ? "Writing…" : "Update the advert"}
                      </button>
                      <button className="btn btn-sm" disabled={!!busy} onClick={() => void keep()} data-testid="advert-keep">
                        Keep it as it is
                      </button>
                    </div>
                  )}
                </div>
              )}
              <div className="dim">
                {ads.origin === "ai" ? (
                  <>
                    <Sparkles size={12} style={{ verticalAlign: -1 }} /> Written by AI{ads.generatedAt ? ` on ${fmtDateTime(ads.generatedAt)}` : ""}
                    {ads.generatedBy ? ` for ${ads.generatedBy}` : ""}. Check every line: the AI can get details wrong.
                  </>
                ) : (
                  <>
                    <Wand2 size={12} style={{ verticalAlign: -1 }} /> Built from the vacancy details (no AI){ads.generatedAt ? ` on ${fmtDateTime(ads.generatedAt)}` : ""}.
                  </>
                )}
                {ads.editedAt ? ` Edited by ${ads.editedBy ?? "HR"} on ${fmtDateTime(ads.editedAt)}.` : ""}
              </div>
              <div className="seg" role="group" aria-label="Platform">
                {CHANNELS.map((c) => (
                  <button key={c.id} aria-pressed={tab === c.id} onClick={() => setTab(c.id)}>
                    {c.label}
                    {draft[c.id] !== undefined && draft[c.id] !== (ads[c.id] ?? "") ? " •" : ""}
                  </button>
                ))}
              </div>
              <textarea
                className="textarea"
                rows={14}
                value={text}
                readOnly={!manage}
                aria-label={`${label} advert text`}
                onChange={(e) => {
                  if (!startedFrom) setStartedFrom({ linkedin: ads.linkedin ?? "", gumtree: ads.gumtree ?? "", whatsapp: ads.whatsapp ?? "" });
                  setDraft({ ...draft, [tab]: e.target.value });
                }}
              />
              {tab === "whatsapp" && (
                <div className="dim" style={text.length > 600 ? { color: "var(--bad-fg)" } : undefined}>
                  {text.length} characters (keep it under 600 for a status)
                </div>
              )}
              {generic.length > 0 && (
                <div className="callout t-warn">
                  Generic words: {generic.map((g) => `“${g}”`).join(", ")}. Say what the job involves instead.
                </div>
              )}

              {manage && dirty && (
                <>
                  {approved && <div className="callout t-warn">Saving removes the approval.</div>}
                  <div className="row">
                    <button className="btn btn-primary btn-sm" disabled={!!busy} onClick={saveEdits}>
                      {busy === "save" ? "Saving…" : "Save changes"}
                    </button>
                    <button className="btn btn-ghost btn-sm" disabled={!!busy} onClick={clearDraft}>
                      Discard changes
                    </button>
                  </div>
                </>
              )}

              {stale.length > 0 ? null : approved ? (
                <div className="callout t-good">
                  <b>
                    <ShieldCheck size={14} style={{ verticalAlign: -2 }} /> Approved for posting
                  </b>
                  {vacancy.advert_approved_by_name ? `By ${vacancy.advert_approved_by_name}` : "Approved"}
                  {vacancy.advert_approved_at ? ` on ${fmtDateTime(vacancy.advert_approved_at)}` : ""}.
                </div>
              ) : (
                manage && (
                  <div className="row">
                    <button className="btn btn-primary" disabled={!!busy || dirty} onClick={approve} title={dirty ? "Save or discard your changes first" : undefined}>
                      {busy === "approve" ? <Loader2 size={15} className="spin" /> : <CheckCircle2 size={15} />} Approve advert
                    </button>
                    <span className="dim">{dirty ? "Save or discard your changes first." : "Check all three versions, then approve."}</span>
                  </div>
                )
              )}

              <div className="stack" style={{ gap: 6 }}>
                <div className="row">
                  <button className="btn btn-soft btn-sm" disabled={!canPost} onClick={() => copyText(text).then(() => toast("Copied: paste it into the post"))}>
                    <Copy size={14} /> Copy
                  </button>
                  {canPost ? (
                    <a className="btn btn-sm" href={postLinks[tab]} target="_blank" rel="noreferrer">
                      <ExternalLink size={14} /> Open {label}
                    </a>
                  ) : (
                    <button className="btn btn-sm" disabled>
                      <ExternalLink size={14} /> Open {label}
                    </button>
                  )}
                </div>
                {!canPost && <div className="dim">{stale.length ? "Update the advert first." : "Approve before posting."}</div>}
              </div>

              {manage && (
                <div className="row" style={{ borderTop: "1px solid var(--line-soft)", paddingTop: 12 }}>
                  <span className="dim" style={{ flexBasis: "100%" }}>Start again (this version is kept):</span>
                  {aiEnabled && (
                    <button className="btn btn-sm" disabled={!!busy || unsavedDetails} onClick={() => setConfirm({ kind: "generate", useAi: true })}>
                      {busy === "ai" ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {busy === "ai" ? "Writing…" : "Write again with AI"}
                    </button>
                  )}
                  <button className="btn btn-sm" disabled={!!busy || unsavedDetails} onClick={() => setConfirm({ kind: "generate", useAi: false })}>
                    <Wand2 size={14} /> Rebuild from details
                  </button>
                  {!aiEnabled && <span className="dim">AI is off. <Link to="/ai">AI features</Link></span>}
                </div>
              )}
            </>
          )}

          {history.length > 0 && (
            <details>
              <summary className="muted" style={{ cursor: "pointer" }}>
                <History size={13} style={{ verticalAlign: -2 }} /> Earlier versions ({history.length})
              </summary>
              <div className="advert-history" style={{ marginTop: 8 }}>
                {history.map((h, i) => (
                  <div key={i} className="row-between">
                    <div>
                      <div>
                        {h.origin === "ai" ? "AI draft" : "Built from details"}
                        {h.approvedAt ? (
                          <>
                            {" "}
                            <Badge tone="good">was approved</Badge>
                          </>
                        ) : null}
                      </div>
                      <div className="dim">Replaced {fmtDateTime(h.replacedAt)}</div>
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      <button className="btn btn-sm btn-ghost" onClick={() => setPreview(h)}>
                        <Eye size={14} /> View
                      </button>
                      {manage && (
                        <button className="btn btn-sm" disabled={!!busy} onClick={() => setConfirm({ kind: "restore", index: i })}>
                          <RotateCcw size={14} /> Restore
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      </div>

      {confirm?.kind === "generate" && (
        <Modal
          title="Replace the current advert?"
          onClose={() => setConfirm(null)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={() => generate(confirm.useAi)}>
                {confirm.useAi ? "Write a new AI draft" : "Rebuild from details"}
              </button>
            </>
          }
        >
          <p>
            {confirm.useAi ? "The AI will write a new draft" : "A new advert will be built from the vacancy details"}. The current version is kept under “Earlier versions”, and the new one must be approved before posting.
          </p>
          {dirty && <div className="callout t-warn">Your unsaved changes to the current advert will be lost.</div>}
        </Modal>
      )}
      {confirm?.kind === "restore" && (
        <Modal
          title="Restore this earlier version?"
          onClose={() => setConfirm(null)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={() => restore(confirm.index)}>
                Restore as draft
              </button>
            </>
          }
        >
          <p>The current advert goes into the history and this version becomes the draft. It must be approved before posting.</p>
        </Modal>
      )}
      {preview && (
        <Modal wide title={`Earlier version · replaced ${fmtDateTime(preview.replacedAt)}`} onClose={() => setPreview(null)}>
          <div className="stack">
            {CHANNELS.map((c) => (
              <div key={c.id}>
                <div className="label" style={{ marginBottom: 6 }}>{c.label}</div>
                <div className="advert-preview">{preview[c.id] || "—"}</div>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}
