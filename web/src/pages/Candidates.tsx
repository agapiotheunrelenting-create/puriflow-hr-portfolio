import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Search, UserPlus, Users, KanbanSquare, Lock, Paperclip, X, UserX, MoveRight, MailX, ClipboardList } from "lucide-react";
import { reasonRequired } from "@shared/next-action";
import { PHASES, STAGES, stageInfo, stageLabel } from "@shared/stages";
import { api, fmtDate } from "../api";
import { useAuth } from "../auth";
import { Empty, Field, Modal, PageHead, useAppConfig, useLoad, useToast } from "../ui";
import { requestUnlock, useProtected } from "../components/Protected";
import { smallerPhoto } from "../photos";
import { BackgroundFields, SOURCES, backgroundBody, emptyBackground, type Background } from "../pipeline/CandidateDetails";
import { useRoles } from "../components/IssueTest";
import { CvFit, DaysInStage, NextActionLine, SampleBadge, ScoreBadge, StageBadge, positionOf, type CandidateRow } from "../pipeline/bits";
import { RegretsModal } from "../pipeline/Regrets";
import { BulkTestModal } from "../components/BulkTest";

/**
 * The list as it was last shown (filter, search, vacancy), so going back from a candidate, or after rejecting them,
 * lands on the same list (the owner, 17 Nov 2026: "I should still be under that same filter").
 */
const LIST_KEY = "phr-candidates-list";
export function candidatesListUrl() {
  try {
    const v = sessionStorage.getItem(LIST_KEY);
    return v && v.startsWith("/candidates") ? v : "/candidates";
  } catch {
    return "/candidates";
  }
}

/** Named filters the dashboard tiles link to (?filter=...). */
const FILTERS: Record<string, { label: string; test: (r: CandidateRow) => boolean }> = {
  action: { label: "Needs action now", test: (r) => !r.next.waiting && !["hired", "rejected", "withdrawn", "talent_pool"].includes(r.stage) },
  overdue: { label: "Held up (longer than usual in stage)", test: (r) => r.overdue },
  active: { label: "All active", test: (r) => !["hired", "rejected", "withdrawn", "talent_pool"].includes(r.stage) },
  strongcv: { label: "Strong CV match", test: (r) => r.cv?.rating === "strong" },
  // what the AI found a poor fit, to reject together (the owner, 17 Nov 2026)
  weakcv: { label: "Weak CV match", test: (r) => r.cv?.rating === "weak" && !["hired", "rejected", "withdrawn"].includes(r.stage) },
};

export function Candidates() {
  const nav = useNavigate();
  const { can } = useAuth();
  const canAdd = can("recruit.manage") || can("assess");
  const canMove = can("recruit.manage");
  const [add, setAdd] = useState(false);
  const [params, setParams] = useSearchParams();
  // the search and Archived are in the address too, so the list comes back as it was
  const q = params.get("q") ?? "";
  const archived = params.get("archived") === "1";
  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const setQ = (v: string) => setParam("q", v);
  const setArchived = (on: boolean) => setParam("archived", on ? "1" : "");
  const location = useLocation();
  useEffect(() => {
    try {
      sessionStorage.setItem(LIST_KEY, `/candidates${location.search}`);
    } catch {
      /* private browsing: the plain list then */
    }
  }, [location.search]);
  // ticked for a bulk action; a different list starts with none ticked
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [bulk, setBulk] = useState<"rejected" | "move" | null>(null);
  const [bulkTest, setBulkTest] = useState(false);
  const [regretsFor, setRegretsFor] = useState<{ id: number; title: string; n: number }[]>([]);
  const [regretsOpen, setRegretsOpen] = useState<number | null>(null);
  const vacancy = params.get("vacancy") ?? "";
  const stageParam = params.get("stage") ?? "";
  const stagesParam = params.get("stages") ?? "";
  const phaseParam = params.get("phase") ?? "";
  const filterParam = params.get("filter") ?? "";
  const recent = Number(params.get("recent") ?? 0) || 0;
  const { data, pending, reload } = useLoad(
    () => api.get<{ candidates: CandidateRow[] }>(`/api/candidates?q=${encodeURIComponent(q)}&archived=${archived ? 1 : 0}&vacancy=${vacancy}`),
    [q, archived, vacancy],
  );

  // the stage filter lives in the address, so dashboard links and the back button work
  const filterValue = stageParam
    ? `stage:${stageParam}`
    : phaseParam
      ? `phase:${phaseParam}`
      : stagesParam
        ? "custom"
        : filterParam && FILTERS[filterParam]
          ? `filter:${filterParam}`
          : recent
            ? "recent"
            : "";
  const setFilter = (v: string) => {
    const next = new URLSearchParams();
    if (vacancy) next.set("vacancy", vacancy);
    const [kind, id] = v.split(":");
    if (kind === "stage") next.set("stage", id);
    if (kind === "phase") next.set("phase", id);
    if (kind === "filter") next.set("filter", id);
    if (v === "custom" && stagesParam) next.set("stages", stagesParam);
    if (v === "recent" && recent) next.set("recent", String(recent));
    if (q) next.set("q", q);
    if (archived) next.set("archived", "1");
    setParams(next);
  };
  const clearVacancy = () => {
    const next = new URLSearchParams(params);
    next.delete("vacancy");
    setParams(next);
  };

  const rows = useMemo(() => {
    const list = data?.candidates ?? [];
    const stages = stagesParam ? stagesParam.split(",") : [];
    const since = recent ? Date.now() - recent * 86_400_000 : 0;
    return list.filter(
      (r) =>
        // rejected candidates only show when asked for (Rejected, or All closed)
        (stageParam || phaseParam || stages.length || filterParam || r.stage !== "rejected") &&
        (!stageParam || r.stage === stageParam) &&
        (!phaseParam || stageInfo(r.stage)?.phase === phaseParam) &&
        (!stages.length || stages.includes(r.stage)) &&
        (!filterParam || !FILTERS[filterParam] || FILTERS[filterParam].test(r)) &&
        (!since || new Date(r.applied_at ?? r.created_at).getTime() >= since),
    );
  }, [data, stageParam, phaseParam, stagesParam, filterParam, recent]);

  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const r of data?.candidates ?? []) {
      m[r.stage] = (m[r.stage] ?? 0) + 1;
      const ph = stageInfo(r.stage)?.phase ?? "";
      m[`phase:${ph}`] = (m[`phase:${ph}`] ?? 0) + 1;
    }
    return m;
  }, [data]);

  const filtered = !!(q || filterValue);
  useEffect(() => setPicked(new Set()), [location.search]);
  // only what's shown can be ticked: hired people are moved from their employee file
  const tickable = rows.filter((r) => r.stage !== "hired");
  const chosen = tickable.filter((r) => picked.has(r.id));
  const allPicked = tickable.length > 0 && chosen.length === tickable.length;
  const toggle = (id: number, on: boolean) =>
    setPicked((p) => {
      const n = new Set(p);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  const vacancyTitle = data?.candidates.find((c) => String(c.vacancy_id) === vacancy)?.vacancy_title ?? "This vacancy";

  return (
    <div className="content">
      <PageHead
        title="Candidates"
        actions={
          <>
            <Link className="btn" to={vacancy ? `/pipeline?vacancy=${vacancy}` : "/pipeline"}>
              <KanbanSquare size={16} /> Pipeline board
            </Link>
            {canAdd && (
              <button className="btn btn-primary" onClick={() => setAdd(true)}>
                <UserPlus size={16} /> Add candidate
              </button>
            )}
          </>
        }
      />
      <div className="card">
        <div className="card-head" style={{ flexWrap: "wrap" }}>
          <div className="search" style={{ flex: "1 1 240px", maxWidth: 380 }}>
            <Search size={16} />
            <input className="input" placeholder="Search name, phone or email" aria-label="Search candidates" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="select" style={{ width: "auto", maxWidth: "100%" }} value={filterValue} onChange={(e) => setFilter(e.target.value)} aria-label="Filter by stage">
            <option value="">All but rejected ({(data?.candidates.length ?? 0) - (counts.rejected ?? 0)})</option>
            {Object.entries(FILTERS).map(([id, f]) => (
              <option key={id} value={`filter:${id}`}>
                {f.label}
              </option>
            ))}
            {stagesParam && <option value="custom">{stagesParam.split(",").map(stageLabel).join(" + ")}</option>}
            {recent > 0 && <option value="recent">Applied in the last {recent} days</option>}
            {PHASES.map((p) => (
              <optgroup key={p.id} label={p.label}>
                {STAGES.filter((s) => s.phase === p.id).length > 1 && (
                  <option value={`phase:${p.id}`}>
                    All {p.label.toLowerCase()} ({counts[`phase:${p.id}`] ?? 0})
                  </option>
                )}
                {STAGES.filter((s) => s.phase === p.id).map((s) => (
                  <option key={s.id} value={`stage:${s.id}`}>
                    {s.label} ({counts[s.id] ?? 0})
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <label className="check" style={{ alignItems: "center" }}>
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Archived
          </label>
          {vacancy && (
            <button className="btn btn-sm btn-soft" onClick={clearVacancy} aria-label={`Clear the vacancy filter: ${vacancyTitle}`}>
              {vacancyTitle} ×
            </button>
          )}
        </div>
        {regretsFor.length > 0 && (
          <div className="callout t-info row-between" style={{ margin: "12px 16px 0", gap: 10, flexWrap: "wrap" }} data-testid="bulk-regrets">
            <span>
              <b>Regrets to send</b>
            </span>
            <span className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              {regretsFor.map((v) => (
                <button key={v.id} className="btn btn-sm" onClick={() => setRegretsOpen(v.id)}>
                  <MailX size={14} /> {v.title} ({v.n})
                </button>
              ))}
              <button className="icon-btn" aria-label="Close" onClick={() => setRegretsFor([])}>
                <X size={16} />
              </button>
            </span>
          </div>
        )}
        {canMove && chosen.length > 0 && (
          <div className="bulk-bar" role="toolbar" aria-label="With the candidates ticked" data-testid="bulk-bar">
            <b>{chosen.length} selected</b>
            {!allPicked && (
              // on a phone the table's header (with its tick box) isn't shown
              <button className="btn btn-sm btn-ghost" onClick={() => setPicked(new Set(tickable.map((r) => r.id)))}>
                Select all {tickable.length}
              </button>
            )}
            <span className="spacer" />
            {can("assess") && (
              <button className="btn btn-sm" onClick={() => setBulkTest(true)} data-testid="bulk-test">
                <ClipboardList size={15} /> Send assessment
              </button>
            )}
            <button className="btn btn-sm" onClick={() => setBulk("move")} data-testid="bulk-move">
              <MoveRight size={15} /> Move to…
            </button>
            <button className="btn btn-sm btn-danger" onClick={() => setBulk("rejected")} data-testid="bulk-reject">
              <UserX size={15} /> Reject
            </button>
            <button className="btn btn-sm btn-ghost" onClick={() => setPicked(new Set())}>
              Clear
            </button>
          </div>
        )}
        {!data ? (
          pending
        ) : !rows.length ? (
          <Empty icon={<Users size={34} />} title={filtered ? "No candidates match" : archived ? "No archived candidates" : "No candidates yet"}>
            {filtered ? (
              <>
                <button className="btn btn-sm btn-ghost" onClick={() => { setQ(""); setFilter(""); }}>
                  Clear filters
                </button>
              </>
            ) : archived ? (
              null
            ) : (
              "Share a vacancy's apply link, add a candidate, or send an assessment: the candidate is created for you."
            )}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="tbl stackable stack-md">
              <thead>
                <tr>
                  {canMove && (
                    <th className="pick-col">
                      <input
                        type="checkbox"
                        aria-label="Select all shown"
                        checked={allPicked}
                        ref={(el) => {
                          if (el) el.indeterminate = chosen.length > 0 && !allPicked;
                        }}
                        onChange={(e) => setPicked(e.target.checked ? new Set(tickable.map((r) => r.id)) : new Set())}
                        data-testid="pick-all"
                      />
                    </th>
                  )}
                  <th>Name</th>
                  <th>Position</th>
                  <th>Stage</th>
                  <th>CV</th>
                  <th>Assessment</th>
                  <th>Next action</th>
                  <th className="hide-tablet">Updated</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className={`clickable${picked.has(r.id) ? " row-picked" : ""}`} onClick={() => nav(`/candidates/${r.id}`)}>
                    {canMove && (
                      <td className="pick-col" onClick={(e) => e.stopPropagation()}>
                        {r.stage !== "hired" && (
                          <input type="checkbox" aria-label={`Select ${r.first_name} ${r.last_name}`} checked={picked.has(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} data-testid="pick" />
                        )}
                      </td>
                    )}
                    <td className="primary" data-label="Name">
                      <Link to={`/candidates/${r.id}`} onClick={(e) => e.stopPropagation()} style={{ color: "inherit", textDecoration: "none" }}>
                        <b>
                          {r.first_name} {r.last_name}
                        </b>
                      </Link>{" "}
                      {r.is_demo && <SampleBadge />}
                      <div className="dim hide-tablet">{r.phone ?? r.email ?? ""}</div>
                    </td>
                    <td data-label="Position">
                      {positionOf(r) ?? <span className="dim">Not set</span>}
                      {r.source && <div className="dim">via {r.source}</div>}
                    </td>
                    <td data-label="Stage">
                      <div className="pl-stage-cell">
                        <StageBadge stage={r.stage} />
                        <DaysInStage days={r.days_in_stage} overdue={r.overdue} />
                      </div>
                    </td>
                    {/* on a phone card, empty details are left out: more people per screen */}
                    <td data-label="CV" style={{ maxWidth: 220 }} className={r.cv?.rating || r.cv?.lacks.length ? undefined : "stack-skip"}>
                      <CvFit cv={r.cv} />
                    </td>
                    <td data-label="Assessment" className={r.last_result ? undefined : "stack-skip"}>
                      {r.last_result ? <ScoreBadge result={r.last_result} /> : <span className="dim">—</span>}
                    </td>
                    <td data-label="Next action" style={{ maxWidth: 280 }}>
                      <NextActionLine next={r.next} />
                    </td>
                    <td data-label="Updated" className="dim nowrap hide-tablet stack-skip">
                      {fmtDate(r.updated_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {bulkTest && (
        <BulkTestModal
          candidateIds={chosen.map((r) => r.id)}
          onClose={() => setBulkTest(false)}
          onDone={() => {
            setPicked(new Set());
            reload();
          }}
        />
      )}
      {bulk && (
        <BulkMove
          people={chosen}
          initial={bulk === "rejected" ? "rejected" : ""}
          onClose={() => setBulk(null)}
          onDone={(moved, stage) => {
            setBulk(null);
            setPicked(new Set());
            reload();
            // a rejection owes a regret: one button per vacancy, to send them now
            if (stage === "rejected") {
              const byVac = new Map<number, { id: number; title: string; n: number }>();
              for (const r of chosen.filter((c) => moved.includes(c.id) && c.vacancy_id))
                byVac.set(r.vacancy_id!, { id: r.vacancy_id!, title: r.vacancy_title ?? "Vacancy", n: (byVac.get(r.vacancy_id!)?.n ?? 0) + 1 });
              setRegretsFor([...byVac.values()]);
            }
          }}
        />
      )}
      {regretsOpen && (
        <RegretsModal
          vacancyId={regretsOpen}
          onClose={() => setRegretsOpen(null)}
          onChanged={() => {
            reload();
          }}
        />
      )}
      {add && <AddCandidateModal vacancyId={vacancy ? Number(vacancy) : undefined} onClose={() => setAdd(false)} onCreated={(id) => nav(`/candidates/${id}`)} />}
    </div>
  );
}

/** Reject or move the candidates ticked, together; a rejection's reason may be left out (the owner, 17 Nov 2026). */
function BulkMove({ people, initial, onClose, onDone }: { people: CandidateRow[]; initial: string; onClose: () => void; onDone: (moved: number[], stage: string) => void }) {
  const toast = useToast();
  const [to, setTo] = useState(initial);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reject = to === "rejected";
  const must = to ? reasonRequired(to) : false;
  const names = people.map((p) => `${p.first_name} ${p.last_name}`.trim());
  const go = async () => {
    setError(null);
    if (!to) return setError("Choose a stage.");
    if (must && note.trim().length < 3) return setError("Give a short reason. It is kept in each candidate's history.");
    setBusy(true);
    try {
      const r = await api.post<{ moved: { id: number }[]; skipped: { id: number; name: string; why: string }[] }>("/api/candidates/bulk-stage", {
        ids: people.map((p) => p.id),
        stage: to,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      const n = r.moved.length;
      toast(
        `${n} ${reject ? "rejected" : `moved to ${stageLabel(to)}`}${r.skipped.length ? ` · ${r.skipped.length} left as they were (${r.skipped.map((x) => `${x.name}: ${x.why}`).slice(0, 3).join("; ")}${r.skipped.length > 3 ? "…" : ""})` : ""}`,
      );
      onDone(
        r.moved.map((m) => m.id),
        to,
      );
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={reject ? `Reject ${people.length} candidate${people.length === 1 ? "" : "s"}` : `Move ${people.length} candidate${people.length === 1 ? "" : "s"}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className={`btn ${reject ? "btn-danger" : "btn-primary"}`} disabled={busy || !to} onClick={() => void go()} data-testid="bulk-go">
            {busy ? "Moving…" : reject ? `Reject ${people.length}` : "Move"}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="dim" data-testid="bulk-names">
          {names.slice(0, 6).join(", ")}
          {names.length > 6 ? ` and ${names.length - 6} more` : ""}
        </div>
        {!initial && (
          <Field label="Move to">
            <select className="select" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose a stage…</option>
              {PHASES.filter((p) => p.id !== "hired").map((p) => (
                <optgroup key={p.id} label={p.label}>
                  {STAGES.filter((s) => s.phase === p.id).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
        )}
        <Field label={reject || must ? "Reason" : "Note"} hint={must ? "required" : "optional"}>
          <textarea className="textarea" rows={3} style={{ minHeight: 76 }} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} data-testid="bulk-note" />
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}

type VacOpt = { id: number; title: string; status: string; role_id: number | null };

export function useVacancyOptions() {
  const { data } = useLoad(() => api.get<{ vacancies: VacOpt[] }>("/api/vacancies").catch(() => ({ vacancies: [] as VacOpt[] })), []);
  return data?.vacancies ?? [];
}

/** The documents HR can file while adding a candidate (the owner, 24 Oct 2026). multiple: more than one file. */
const NEW_DOCS: { category: string; label: string; multiple: boolean; sensitive?: boolean }[] = [
  { category: "cv", label: "CV", multiple: false },
  { category: "licence", label: "Driver's licence", multiple: true, sensitive: true },
  { category: "certificate", label: "Certificates", multiple: true, sensitive: true },
  { category: "qualification", label: "Degree or diploma", multiple: true, sensitive: true },
  { category: "sponsorship", label: "Sponsorship letter", multiple: true },
  { category: "other", label: "Other (transcripts, recommendation letters)", multiple: true },
];

export function AddCandidateModal({ onClose, onCreated, vacancyId }: { onClose: () => void; onCreated: (id: number) => void; vacancyId?: number }) {
  const roles = useRoles();
  const vacancies = useVacancyOptions();
  const config = useAppConfig();
  const toast = useToast();
  const { can } = useAuth();
  const { mayUnlock } = useProtected();
  // who they are and the position; their background; their documents. Background and documents can be left for
  // later (the owner, 14 and 24 Oct 2026)
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [withBg, setWithBg] = useState(true);
  const [files, setFiles] = useState<Record<string, File[]>>({});
  const [readCv, setReadCv] = useState(true);
  const [progress, setProgress] = useState<string | null>(null);
  const [f, setF] = useState({
    firstName: "",
    lastName: "",
    phone: "",
    email: "",
    address: "",
    vacancyId: (vacancyId ?? "") as number | "",
    roleId: "" as number | "",
    stage: "new",
    source: "",
    notes: "",
  });
  const [bg, setBg] = useState<Background>(emptyBackground);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF((x) => ({ ...x, [k]: e.target.value }));
  const chooseVacancy = (v: string) => {
    const vac = vacancies.find((x) => String(x.id) === v);
    // the vacancy's role becomes the position, unless someone picks another
    setF((x) => ({ ...x, vacancyId: v ? Number(v) : "", roleId: vac?.role_id ?? x.roleId }));
  };
  const roleFromVacancy = vacancies.find((v) => v.id === f.vacancyId)?.role_id ?? "";
  const roleValue = f.roleId || roleFromVacancy;
  const next = () => {
    setError(null);
    if (!f.firstName.trim() || !f.lastName.trim()) return setError("First and last name are required.");
    if (!f.phone.trim() && !f.email.trim()) return setError("Add a cell number or email so you can reach them.");
    setStep(2);
  };
  const toDocuments = (keepBackground: boolean) => {
    setError(null);
    if (keepBackground && bg.yearsExperience.trim() && !/^\d{1,2}(\.\d)?$/.test(bg.yearsExperience.trim())) return setError("Years of experience is a number, like 3.");
    setWithBg(keepBackground);
    setStep(3);
  };
  // protected documents (licence, certificates, degrees) need the person's password first, as on the candidate page
  const docs = NEW_DOCS.filter((d) => !d.sensitive || can("sensitive") || mayUnlock);
  const add = (category: string, chosen: FileList | null, multiple: boolean) => {
    const list = Array.from(chosen ?? []);
    if (!list.length) return;
    const big = list.find((x) => x.size > 15 * 1024 * 1024);
    if (big) return setError(`${big.name} is larger than 15 MB.`);
    setError(null);
    setFiles((x) => ({ ...x, [category]: multiple ? [...(x[category] ?? []), ...list] : list.slice(0, 1) }));
  };
  const drop = (category: string, i: number) => setFiles((x) => ({ ...x, [category]: (x[category] ?? []).filter((_, k) => k !== i) }));
  const chosen = NEW_DOCS.flatMap((d) => (files[d.category] ?? []).map((file) => ({ d, file })));
  const submit = async () => {
    setError(null);
    setBusy(true);
    let id: number;
    try {
      const r = await api.post<{ id: number }>("/api/candidates", {
        firstName: f.firstName,
        lastName: f.lastName,
        phone: f.phone,
        email: f.email,
        ...(f.address.trim() ? { address: f.address.trim() } : {}),
        source: f.source,
        notes: f.notes || undefined,
        stage: f.stage,
        vacancyId: f.vacancyId || null,
        roleId: roleValue ? Number(roleValue) : null,
        ...(withBg ? backgroundBody(bg) : {}),
      });
      id = r.id;
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      return;
    }
    // the candidate is saved; a document that won't upload is said, and can be added on their page
    const failed: string[] = [];
    for (const [k, { d, file }] of chosen.entries()) {
      setProgress(`Uploading ${k + 1} of ${chosen.length}…`);
      try {
        const small = await smallerPhoto(file);
        if (small.size > 10 * 1024 * 1024) throw new Error("larger than 10 MB");
        const fd = new FormData();
        fd.append("ownerType", "candidate");
        fd.append("ownerId", String(id));
        fd.append("category", d.category);
        // HR's choice, when there is one to make; with AI off the CV waits for it
        if (d.category === "cv" && config?.aiEnabled) fd.append("read", readCv ? "1" : "0");
        fd.append("file", small);
        await api.post("/api/documents", fd);
      } catch (e) {
        failed.push(`${file.name} (${(e as Error).message})`);
      }
    }
    if (failed.length) toast(`Candidate added. Not uploaded: ${failed.join("; ")}`, true);
    onCreated(id);
  };
  return (
    <Modal
      title={step === 1 ? "Add candidate" : step === 2 ? "Their background" : "Their documents"}
      onClose={onClose}
      footer={
        step === 1 ? (
          <>
            <span className="dim modal-step">1 of 3</span>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={next} data-testid="add-candidate-next">
              Next <ArrowRight size={15} />
            </button>
          </>
        ) : step === 2 ? (
          <>
            <span className="dim modal-step">2 of 3</span>
            <button className="btn" onClick={() => setStep(1)}>
              <ArrowLeft size={15} /> Back
            </button>
            <button className="btn" onClick={() => toDocuments(false)} data-testid="add-candidate-later">
              Add later
            </button>
            <button className="btn btn-primary" onClick={() => toDocuments(true)} data-testid="add-candidate-bg-next">
              Next <ArrowRight size={15} />
            </button>
          </>
        ) : (
          <>
            <span className="dim modal-step">{progress ?? "3 of 3"}</span>
            <button className="btn" onClick={() => setStep(2)} disabled={busy}>
              <ArrowLeft size={15} /> Back
            </button>
            <button className="btn btn-primary" onClick={() => void submit()} disabled={busy} data-testid="add-candidate-save">
              {busy ? "Saving…" : "Add candidate"}
            </button>
          </>
        )
      }
    >
      {step === 1 ? (
        <>
          <div className="grid grid-2">
            <Field label="First name">
              <input className="input" value={f.firstName} onChange={set("firstName")} autoComplete="off" autoFocus />
            </Field>
            <Field label="Last name">
              <input className="input" value={f.lastName} onChange={set("lastName")} autoComplete="off" />
            </Field>
            <Field label="Cell number">
              <input className="input" inputMode="tel" value={f.phone} onChange={set("phone")} placeholder="082 123 4567" />
            </Field>
            <Field label="Email">
              <input className="input" type="email" value={f.email} onChange={set("email")} />
            </Field>
            <div style={{ gridColumn: "1 / -1" }}>
              <Field label="Address">
                <input className="input" value={f.address} onChange={set("address")} maxLength={300} autoComplete="off" data-testid="add-candidate-address" />
              </Field>
            </div>
            <Field label="Vacancy" hint="optional">
              <select className="select" value={f.vacancyId} onChange={(e) => chooseVacancy(e.target.value)}>
                <option value="">No vacancy</option>
                {vacancies.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title}
                    {v.status !== "open" ? ` (${v.status})` : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Position (role)">
              <select className="select" value={roleValue} onChange={set("roleId")}>
                <option value="">Choose…</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Start at stage">
              <select className="select" value={f.stage} onChange={set("stage")}>
                <option value="new">New application</option>
                <option value="review">Under review</option>
                <option value="shortlisted">Shortlisted</option>
              </select>
            </Field>
            <Field label="Where they came from">
              <select className="select" value={f.source} onChange={set("source")}>
                <option value="">—</option>
                {SOURCES.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </Field>
          </div>
        </>
      ) : step === 2 ? (
        <>
          <BackgroundFields b={bg} set={setBg} />
          <div style={{ marginTop: 14 }}>
            <Field label="Notes" hint="optional">
              <textarea className="textarea" rows={3} value={f.notes} onChange={set("notes")} />
            </Field>
          </div>
        </>
      ) : (
        <div className="new-docs" data-testid="add-candidate-docs">
          {docs.map((d) => {
            const list = files[d.category] ?? [];
            const locked = !!d.sensitive && !can("sensitive");
            return (
              <div key={d.category} className="new-doc">
                <div className="new-doc-head">
                  <span>{d.label}</span>
                  {locked ? (
                    <button type="button" className="btn btn-sm btn-soft" onClick={requestUnlock} disabled={busy}>
                      <Lock size={13} aria-hidden="true" /> Unlock to add
                    </button>
                  ) : (
                    <label className="btn btn-sm" aria-disabled={busy || undefined}>
                      <Paperclip size={14} aria-hidden="true" /> {list.length && !d.multiple ? "Replace" : "Choose"}
                      <input
                        type="file"
                        hidden
                        disabled={busy}
                        multiple={d.multiple}
                        accept=".pdf,.doc,.docx,image/*"
                        aria-label={d.label}
                        onChange={(e) => {
                          add(d.category, e.target.files, d.multiple);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  )}
                </div>
                {list.map((file, i) => (
                  <div key={`${file.name}-${i}`} className="new-doc-file">
                    <span>{file.name}</span>
                    <span className="dim">{Math.max(1, Math.round(file.size / 1024))} KB</span>
                    <button type="button" className="btn btn-sm btn-ghost" aria-label={`Remove ${file.name}`} onClick={() => drop(d.category, i)} disabled={busy}>
                      <X size={14} />
                    </button>
                  </div>
                ))}
                {d.category === "cv" && list.length > 0 && config?.aiEnabled && (
                  <label className="check new-doc-read">
                    <input type="checkbox" checked={readCv} onChange={(e) => setReadCv(e.target.checked)} disabled={busy} data-testid="add-candidate-read-cv" />
                    <span>Read the CV with AI</span>
                  </label>
                )}
              </div>
            );
          })}
        </div>
      )}
      {error && <div className="callout t-bad" style={{ marginTop: 12 }}>{error}</div>}
    </Modal>
  );
}
