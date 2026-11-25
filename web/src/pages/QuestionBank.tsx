import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { Search, Library, AlertOctagon, Eye, Plus, Copy, SlidersHorizontal, X, AlertTriangle, ArrowUp, ArrowDown, Trash2, Globe2 } from "lucide-react";
import { COMPETENCIES } from "@shared/stages";
import { DEFAULT_MARKS, QTYPE_LABELS, SECTION_TITLES, typeAllowedIn, type QType, type Section } from "@shared/assess";
import { api } from "../api";
import { useAuth } from "../auth";
import { Badge, Empty, Field, Loading, Modal, PageHead, useLoad, useToast } from "../ui";
import { Sheet, formatResult } from "../components/Sheet";
import { RankCompare, type RankReview } from "../components/RankView";
import "../styles/engine.css";

type Row = {
  id: number;
  key: string;
  roles: string[];
  section: Section;
  type: QType;
  topic: string;
  difficulty: number;
  status: string;
  origin: string;
  prompt: string;
  bluff: boolean;
  has_knockout: boolean;
  competency: string | null;
  scope: "general" | "role";
  stage: string;
  marks: number | null;
};

export type BankRole = {
  id: number;
  slug: string;
  title: string;
  department: string | null;
  active: boolean;
  question_count: number;
  own_count: number;
  general_count: number;
  by_section: Partial<Record<Section, number>>;
  shortfall: { section: Section; title: string; need: number; have: number }[];
};

const TYPES = Object.keys(QTYPE_LABELS) as QType[];
const SECTIONS: Section[] = ["quick", "calc", "scenario"];
const STAGE_LABEL: Record<string, string> = { screening: "Screening", assessment: "Assessment", interview: "Interview" };
const FILTERS = ["audience", "role", "section", "type", "department", "competency", "difficulty", "scope", "stage", "status", "q"] as const;
const MORE = ["department", "competency", "difficulty", "scope", "stage"] as const;
const level = (d: number) => "●".repeat(d) + "○".repeat(Math.max(0, 3 - d));
const PAGE = 25;

/** "{{pay}}" in a calculation question as a readable token: the number is drawn for each candidate. */
export function PromptText({ text }: { text: string }) {
  const parts = text.split(/(\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\})/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/.exec(p);
        if (!m) return p;
        const name = m[1].replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
        return (
          <span key={i} className="qvar" title="A number that changes for every candidate">
            {name}
          </span>
        );
      })}
    </>
  );
}

export function QuestionBank() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const f = Object.fromEntries(FILTERS.map((k) => [k, params.get(k) ?? ""])) as Record<(typeof FILTERS)[number], string>;
  const status = f.status || "active";
  const [search, setSearch] = useState(f.q);
  const [more, setMore] = useState(() => MORE.some((k) => !!params.get(k)));
  const [open, setOpen] = useState<number | null>(null);
  const [create, setCreate] = useState<Record<string, unknown> | null>(null);
  const roles = useLoad(() => api.get<{ roles: BankRole[] }>("/api/roles"), []);
  const setF = (k: string, v: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (v) n.set(k, v);
        else n.delete(k);
        // a new filter starts from the first page
        if (k !== "page") n.delete("page");
        return n;
      },
      { replace: k !== "page" },
    );
  const listTop = useRef<HTMLDivElement>(null);
  // search as you type, without a request per key press
  useEffect(() => {
    const t = window.setTimeout(() => search !== f.q && setF("q", search.trim()), 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  const query = new URLSearchParams({ ...f, status }).toString();
  const { data, reload, pending } = useLoad(() => api.get<{ questions: Row[]; limited: boolean }>(`/api/questions?${query}`), [query]);
  // 25 at a time: the bank has hundreds of questions, too many for one page on a phone
  const pages = Math.max(1, Math.ceil((data?.questions.length ?? 0) / PAGE));
  const page = Math.min(pages, Math.max(1, Number(params.get("page")) || 1));
  const shown = (data?.questions ?? []).slice((page - 1) * PAGE, page * PAGE);
  const goPage = (n: number) => {
    setF("page", n > 1 ? String(n) : "");
    listTop.current?.scrollIntoView({ block: "start" });
  };
  const employees = f.audience === "employee";
  const active = FILTERS.filter((k) => k !== "status" && k !== "audience" && f[k]).length + (status !== "active" ? 1 : 0);
  const roleTitle = useMemo(() => new Map((roles.data?.roles ?? []).map((r) => [r.slug, r.title])), [roles.data]);
  const departments = useMemo(() => [...new Set((roles.data?.roles ?? []).map((r) => r.department?.trim()).filter((d): d is string => !!d))].sort(), [roles.data]);
  const clear = () => {
    setSearch("");
    setParams(new URLSearchParams(), { replace: true });
  };
  const reloadAll = () => {
    reload();
    roles.reload();
  };

  return (
    <div className="content">
      <PageHead
        title="Question bank"
        actions={
          can("assess.bank") && (
            <button className="btn btn-primary" onClick={() => setCreate(employees ? { audience: "employee", scope: "general", focus: "industry", sourceType: "manual", stage: "assessment" } : {})}>
              <Plus size={16} /> New question
            </button>
          )
        }
      />

      <div className="row" style={{ marginBottom: 14 }}>
        <div className="seg" role="group" aria-label="Bank">
          <button aria-pressed={!employees} onClick={() => setParams(new URLSearchParams(), { replace: true })}>
            Recruitment
          </button>
          <button aria-pressed={employees} onClick={() => setParams(new URLSearchParams({ audience: "employee", status: "all" }), { replace: true })}>
            Employee knowledge
          </button>
        </div>
      </div>
      {employees ? null : !roles.data ? (
        roles.error ? <div className="callout t-bad" style={{ marginBottom: 16 }}>{roles.error}</div> : null
      ) : (
        <RoleCards roles={roles.data.roles} active={f.role} onPick={(slug) => setF("role", f.role === slug ? "" : slug)} />
      )}

      <div className="card">
        <div className="qb-filters">
          <div className="search">
            <Search size={16} />
            <input className="input" placeholder="Search question text" aria-label="Search questions" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <select className="select" aria-label="Role" value={f.role} onChange={(e) => setF("role", e.target.value)}>
            <option value="">All roles</option>
            {(roles.data?.roles ?? []).map((r) => (
              <option key={r.slug} value={r.slug}>
                {r.title}
              </option>
            ))}
          </select>
          <select className="select" aria-label="Section" value={f.section} onChange={(e) => setF("section", e.target.value)}>
            <option value="">All sections</option>
            {SECTIONS.map((s) => (
              <option key={s} value={s}>
                {SECTION_TITLES[s]}
              </option>
            ))}
          </select>
          <select className="select" aria-label="Question type" value={f.type} onChange={(e) => setF("type", e.target.value)}>
            <option value="">All types</option>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {QTYPE_LABELS[t]}
              </option>
            ))}
          </select>
          <select className="select" aria-label="Status" value={status} onChange={(e) => setF("status", e.target.value === "active" ? "" : e.target.value)}>
            <option value="active">In use</option>
            <option value="draft">Drafts</option>
            <option value="retired">Retired</option>
            <option value="all">Any status</option>
          </select>
          <button type="button" className={`btn btn-sm${more ? " btn-soft" : ""}`} aria-expanded={more} onClick={() => setMore(!more)}>
            <SlidersHorizontal size={14} /> More filters
          </button>
          {active > 0 && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={clear}>
              <X size={14} /> Clear {active} filter{active === 1 ? "" : "s"}
            </button>
          )}
          {more && (
            <div className="qb-more">
              {departments.length > 0 && (
                <select className="select" aria-label="Department" value={f.department} onChange={(e) => setF("department", e.target.value)}>
                  <option value="">All departments</option>
                  {departments.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              )}
              <select className="select" aria-label="Competency" value={f.competency} onChange={(e) => setF("competency", e.target.value)}>
                <option value="">All competencies</option>
                {COMPETENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
                <option value="none">Not set</option>
              </select>
              <select className="select" aria-label="Difficulty" value={f.difficulty} onChange={(e) => setF("difficulty", e.target.value)}>
                <option value="">Any difficulty</option>
                <option value="1">1 · core</option>
                <option value="2">2 · experienced</option>
                <option value="3">3 · senior</option>
              </select>
              <select className="select" aria-label="Used for" value={f.scope} onChange={(e) => setF("scope", e.target.value)}>
                <option value="">General and role-specific</option>
                <option value="general">General (every role)</option>
                <option value="role">Role-specific</option>
              </select>
              <select className="select" aria-label="Stage" value={f.stage} onChange={(e) => setF("stage", e.target.value)}>
                <option value="">Any stage</option>
                <option value="assessment">Assessment</option>
                <option value="screening">Screening</option>
                <option value="interview">Interview</option>
              </select>
            </div>
          )}
        </div>
        {f.role && (
          <div className="dim" style={{ padding: "8px 16px 0" }}>
            {roleTitle.get(f.role) ?? f.role} + general questions
          </div>
        )}
        {!data ? (
          pending
        ) : !data.questions.length ? (
          <Empty icon={<Library size={34} />} title={active ? "No questions match these filters" : "The bank is empty"}>
            {active ? (
              <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={clear}>
                Clear filters
              </button>
            ) : (
              null
            )}
          </Empty>
        ) : (
          <>
            <div className="dim" style={{ padding: "10px 16px 0", scrollMarginTop: 80 }} ref={listTop}>
              {data.questions.length > PAGE ? `${(page - 1) * PAGE + 1}–${Math.min(page * PAGE, data.questions.length)} of ` : ""}
              {data.questions.length}
              {data.limited ? "+" : ""} question{data.questions.length === 1 ? "" : "s"}
              {data.limited ? " (first 1,000; narrow the filters to see the rest)" : ""}
            </div>
            <div className="table-wrap">
              <table className="tbl stackable">
                <thead>
                  <tr>
                    <th>Question</th>
                    <th>Competency</th>
                    <th>Section</th>
                    <th>Level</th>
                    <th>
                      <span className="sr-only">Open</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr
                      key={r.id}
                      className="clickable"
                      tabIndex={0}
                      onClick={() => setOpen(r.id)}
                      onKeyDown={(e: KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen(r.id))}
                    >
                      <td className="primary" data-label="Question" style={{ maxWidth: 560 }}>
                        <div style={{ minWidth: 0 }}>
                        <div className="qb-clamp">
                          <PromptText text={r.prompt} />
                        </div>
                        <div className="qb-tags">
                          <span className="dim">
                            {QTYPE_LABELS[r.type] ?? r.type} · {r.topic}
                          </span>
                          {r.scope === "general" && (
                            <Badge tone="info">
                              <Globe2 size={11} /> general
                            </Badge>
                          )}
                          {r.stage !== "assessment" && <Badge tone="dim">{STAGE_LABEL[r.stage] ?? r.stage} only</Badge>}
                          {r.status !== "active" && <Badge tone={r.status === "retired" ? "dim" : "warn"}>{r.status === "retired" ? "retired" : "draft"}</Badge>}
                          {r.has_knockout && (
                            <Badge tone="bad">
                              <AlertOctagon size={11} /> knock-out
                            </Badge>
                          )}
                          {r.bluff && <Badge tone="violet">bluff check</Badge>}
                          {r.origin !== "seed" && <Badge tone="info">{r.origin === "edited" ? "edited" : r.origin === "academy" ? "Academy" : r.origin}</Badge>}
                        </div>
                        </div>
                      </td>
                      <td data-label="Competency">{r.competency ?? <span className="dim">Not set</span>}</td>
                      <td data-label="Section">{SECTION_TITLES[r.section]}</td>
                      <td data-label="Level">
                        <span className="level" aria-label={`Difficulty ${r.difficulty} of 3`}>
                          {level(r.difficulty)}
                        </span>
                      </td>
                      <td className="num">
                        <Eye size={16} className="muted" aria-hidden />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <nav className="pager" aria-label="Pages of questions">
                <span className="dim">
                  Page {page} of {pages}
                </span>
                <div className="row">
                  <button className="btn btn-sm" disabled={page <= 1} onClick={() => goPage(page - 1)}>
                    Previous
                  </button>
                  <button className="btn btn-sm" disabled={page >= pages} onClick={() => goPage(page + 1)}>
                    Next
                  </button>
                </div>
              </nav>
            )}
          </>
        )}
      </div>
      {open && (
        <QuestionModal
          id={open}
          roleTitle={roleTitle}
          onClose={() => setOpen(null)}
          onSaved={reloadAll}
          onDuplicate={(body) => {
            setOpen(null);
            setCreate(body);
          }}
          canEdit={can("assess.bank")}
        />
      )}
      {create && (
        <QuestionEditor
          initialBody={Object.keys(create).length ? create : undefined}
          defaultRole={f.role}
          onClose={() => setCreate(null)}
          onSaved={() => {
            setCreate(null);
            reloadAll();
          }}
        />
      )}
    </div>
  );
}

/** What is wrong with a position's pool, in a few words (null = fine). */
function roleProblem(r: BankRole): { short: string; long: string } | null {
  if (!r.question_count) return { short: "No questions yet", long: "No questions yet: an assessment can't be drawn until it has some (its own or general ones)" };
  if (r.shortfall.length)
    return {
      short: "Too few for a full assessment",
      long: `Not enough for a full assessment: ${r.shortfall.map((s) => `${s.title.toLowerCase()} ${s.have} of ${s.need}`).join(", ")}`,
    };
  if (!r.own_count) return { short: "General questions only", long: "No questions of its own yet: assessments use the general questions only" };
  return null;
}

const ROLE_LIMIT = 8;

/** Question count per position (its own plus the general ones), with a warning on positions that need questions. */
function RoleCards({ roles, active, onPick }: { roles: BankRole[]; active: string; onPick: (slug: string) => void }) {
  const [all, setAll] = useState(false);
  const needing = roles.filter((r) => roleProblem(r)).length;
  // a short list shows in full; a long one folds after the first few, but always keeps the chosen position in view
  const folds = roles.length > ROLE_LIMIT + 2;
  const shown = all || !folds ? roles : roles.filter((r, i) => i < ROLE_LIMIT || r.slug === active);
  return (
    <section className="qb-roles-wrap" aria-label="Questions per position">
      <div className="qb-roles-head">
        <span className="label">Questions per position</span>
        {needing > 0 && (
          <span className="qb-need">
            <AlertTriangle size={13} aria-hidden /> {needing} of {roles.length} need questions
          </span>
        )}
        <span className="spacer" />
        {folds && (
          <button type="button" className="btn btn-sm btn-ghost" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${roles.length}`}
          </button>
        )}
      </div>
      <div className="qb-roles" role="group" aria-label="Filter the list by position">
        {shown.map((r) => {
          const problem = roleProblem(r);
          return (
            <button
              key={r.id}
              type="button"
              className={`qb-role${problem ? " needs" : ""}`}
              aria-pressed={active === r.slug}
              onClick={() => onPick(r.slug)}
              title={problem ? `${r.title}. ${problem.long}` : r.title}
              aria-label={`${r.title}: ${r.question_count} questions${problem ? `. ${problem.long}` : ""}. ${active === r.slug ? "Showing only this position" : "Show only this position"}`}
            >
              <span className="qb-role-top">
                <span className="qb-role-title">{r.title}</span>
                <span className="val">{r.question_count}</span>
              </span>
              <span className="qb-role-sub">
                {problem ? (
                  <>
                    <AlertTriangle size={12} aria-hidden /> {problem.short}
                  </>
                ) : (
                  `${r.own_count} own · ${r.general_count} general`
                )}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

type Sample = {
  prompt: string;
  type: string;
  marks: number;
  competency?: string;
  options?: { text: string; correct?: boolean; knockout?: boolean; why?: string }[];
  parts?: { label: string; unit?: string }[];
  expected?: unknown[];
  references?: { reference: string; value: unknown }[];
  sheet?: { headers: string[]; rows: (string | number | null)[][] };
  rank?: RankReview;
  modelAnswer?: string;
  lookFors?: string[];
  redFlags?: string[];
  knockoutRule?: string;
  source?: string;
};

type Detail = { question: { id: number; body: Record<string, unknown>; status: string; origin: string; competency: string | null; scope: string; stage: string }; sample: Sample };

function QuestionModal({
  id,
  roleTitle,
  onClose,
  onSaved,
  onDuplicate,
  canEdit,
}: {
  id: number;
  roleTitle: Map<string, string>;
  onClose: () => void;
  onSaved: () => void;
  onDuplicate: (body: Record<string, unknown>) => void;
  canEdit: boolean;
}) {
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.get<Detail>(`/api/questions/${id}`), [id]);
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  if (error)
    return (
      <Modal title="Question" onClose={onClose}>
        <div className="callout t-bad">{error}</div>
      </Modal>
    );
  if (!data)
    return (
      <Modal title="Question" onClose={onClose}>
        <Loading />
      </Modal>
    );
  if (edit)
    return (
      <QuestionEditor
        initial={data.question}
        onClose={() => setEdit(false)}
        onSaved={() => {
          setEdit(false);
          reload();
          onSaved();
        }}
      />
    );
  const s = data.sample;
  const qn = data.question;
  const roles = (qn.body.roles as string[]) ?? [];
  const setStatus = async (status: string) => {
    setBusy(true);
    try {
      await api.patch(`/api/questions/${id}`, { status });
      toast(status === "retired" ? "Question retired. It won't be used in new assessments." : status === "active" ? "Question is back in use" : "Saved as a draft");
      reload();
      onSaved();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      wide
      title={`${QTYPE_LABELS[qn.body.type as QType] ?? "Question"}: ${String(qn.body.topic)}`}
      onClose={onClose}
      footer={
        canEdit &&
        (qn.body.sourceType === "academy" ? (
          <>
            <span className="muted">{String(qn.body.sourceRef ?? "From the Academy")}. Change it in the lesson.</span>
            <span className="spacer" />
            <button className="btn" onClick={() => onDuplicate({ ...qn.body, key: "", lessonId: undefined, critical: undefined, sourceType: "hr_content", sourceRef: String(qn.body.sourceRef ?? "Academy") })} title="Start an HR question from this one">
              <Copy size={15} /> Duplicate
            </button>
          </>
        ) : (
          <>
            {qn.status === "draft" && (
              <button className="btn btn-primary" disabled={busy} onClick={() => setStatus("active")} title="Management approves the question: it can then be drawn">
                Approve
              </button>
            )}
            {qn.status !== "retired" ? (
              <button className="btn btn-danger" disabled={busy} onClick={() => setStatus("retired")}>
                Retire
              </button>
            ) : (
              <button className="btn" disabled={busy} onClick={() => setStatus("active")}>
                Put back in use
              </button>
            )}
            <span className="spacer" />
            <button className="btn" onClick={() => onDuplicate({ ...qn.body, key: "" })} title="Start a new question from this one">
              <Copy size={15} /> Duplicate
            </button>
            {qn.body.audience !== "employee" && (
              <button
                className="btn"
                title="Start an employee knowledge question from this one. Reword it: employees shouldn't see the exact questions candidates get."
                onClick={() => onDuplicate({ ...qn.body, key: "", audience: "employee", stage: "assessment", sourceType: "hr_content", sourceRef: `Recruitment question ${String(qn.body.key)}` })}
              >
                <Copy size={15} /> Copy to employee bank
              </button>
            )}
            <button className="btn btn-primary" onClick={() => setEdit(true)}>
              Edit
            </button>
          </>
        ))
      }
    >
      <div className="stack">
        <div className="qb-tags">
          <Badge tone={qn.status === "active" ? "good" : qn.status === "draft" ? "warn" : "dim"}>{qn.status === "active" ? "In use" : qn.status === "draft" ? "Draft" : "Retired"}</Badge>
          <Badge tone="info">{QTYPE_LABELS[qn.body.type as QType] ?? String(qn.body.type)}</Badge>
          <span className="dim">
            {SECTION_TITLES[qn.body.section as Section]} · level {String(qn.body.difficulty)} · {s.marks} mark{s.marks === 1 ? "" : "s"} · key <code>{String(qn.body.key)}</code>
          </span>
        </div>
        <dl className="kv">
          <dt className="muted">Competency</dt>
          <dd style={{ margin: 0 }}>{qn.competency ?? <span className="dim">Not set (scores under "Unassigned")</span>}</dd>
          <dt className="muted">Used for</dt>
          <dd style={{ margin: 0 }}>{qn.scope === "general" ? "Every role (general question)" : roles.map((r) => roleTitle.get(r) ?? r).join(", ") || "—"}</dd>
          <dt className="muted">Stage</dt>
          <dd style={{ margin: 0 }}>{STAGE_LABEL[qn.stage] ?? qn.stage}{qn.stage !== "assessment" && <span className="dim"> · not drawn into online assessments</span>}</dd>
        </dl>
        <div className="dim">
          As a candidate sees it{s.type === "numeric" || s.type === "formula" ? " (numbers change per candidate)" : ""}.
        </div>
        <div className="pre" style={{ fontSize: 15, color: "var(--ink)" }}>
          {s.prompt}
        </div>
        {s.type !== "rank" &&
          s.options?.map((o, i) => (
            <div key={i} className={`opt${o.correct ? " correct" : ""}${o.knockout ? " knock" : ""}`}>
              <div>
                {o.text} {o.knockout && <Badge tone="bad">knock-out</Badge>}
                {o.why && <div className="dim">{o.why}</div>}
              </div>
            </div>
          ))}
        {s.rank && <RankCompare rank={s.rank} answered={false} />}
        {s.sheet && <Sheet data={s.sheet} maxHeight={200} />}
        {s.parts?.map((p, i) => (
          <div key={i} className="row-between lookfor">
            <span>{p.label}</span>
            <b className="tabular">
              {s.references ? <code>{s.references[i]?.reference}</code> : null} = {formatResult(s.references ? s.references[i]?.value : s.expected?.[i])} {p.unit && p.unit !== "R" ? p.unit : ""}
            </b>
          </div>
        ))}
        {s.modelAnswer && (
          <div>
            <div className="label">Strong answer</div>
            <div className="pre">{s.modelAnswer}</div>
          </div>
        )}
        {!!s.lookFors?.length && (
          <div>
            <div className="label">Look for</div>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {s.lookFors.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          </div>
        )}
        {!!s.redFlags?.length && (
          <div>
            <div className="label">Red flags</div>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {s.redFlags.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          </div>
        )}
        {s.knockoutRule && (
          <div className="callout t-bad">
            <b>Knock-out (flagged for HR)</b>
            {s.knockoutRule}
          </div>
        )}
        {s.source && <div className="dim">Source: {s.source}</div>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- editor

/** Like Field, for a set of controls (a <label> may only hold one). */
function Group({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="field" role="group" aria-label={label}>
      <span>
        {label} {hint && <span className="hint">· {hint}</span>}
      </span>
      {children}
    </div>
  );
}

type Opt = { text: string; correct?: boolean; knockout?: boolean; why?: string };
type Body = Record<string, unknown> & { options?: Opt[]; roles?: string[] };

const CALC_KEYS = ["params", "parts", "sheet"] as const;
const calcJson = (b: Body) => JSON.stringify(Object.fromEntries(CALC_KEYS.filter((k) => b[k] !== undefined).map((k) => [k, b[k]])), null, 2);
const CALC_STARTERS: Record<string, Body> = {
  numeric: { params: { units: { min: 20, max: 60, step: 5, format: "int" } }, parts: [{ label: "a) Total", expr: "units*2", unit: "units" }] },
  formula: {
    sheet: { columns: [{ header: "No", gen: { seq: 1 } }, { header: "Status", gen: { choices: ["On Time", "Late"], weights: [0.8, 0.2] } }], rowCount: 30 },
    parts: [{ label: "a) Formula to count \"On Time\"", reference: '=COUNTIF(B2:B31,"On Time")' }],
  },
};

/** Change type without losing work: options carry over, and only what the new type uses is kept on save.
 *  A calculation's setup lives in the JSON box (see changeType), so it is not touched here. */
function retype(b: Body, type: QType): Body {
  const n: Body = { ...b, type };
  const opts = b.options ?? [];
  if (type === "mcq" || type === "multi") {
    const base: Opt[] = opts.length >= 2 ? opts : [{ text: "" }, { text: "" }, { text: "" }, { text: "" }];
    n.options = base.map((o) => ({ ...o }));
    if (type === "mcq") {
      const first = n.options.findIndex((o) => o.correct);
      n.options = n.options.map((o, i) => ({ ...o, correct: i === (first < 0 ? 0 : first) }));
    } else if (!n.options.some((o) => o.correct)) n.options[0] = { ...n.options[0], correct: true };
  }
  if (type === "rank") {
    const base: Opt[] = opts.length >= 3 ? opts : [...opts, ...Array.from({ length: 3 - opts.length }, () => ({ text: "" }))];
    n.options = base.slice(0, 7).map((o) => ({ text: o.text, why: o.why }));
  }
  if ((type === "short" || type === "long") && n.section === "quick") n.section = "scenario";
  return n;
}

/** Only the fields the chosen type uses. */
function cleanBody(b: Body): Body {
  const t = b.type as QType;
  const n: Body = { ...b };
  if (!["mcq", "multi", "rank"].includes(t)) delete n.options;
  if (t !== "numeric" && t !== "formula") CALC_KEYS.forEach((k) => delete n[k]);
  if (t !== "numeric") delete n.params;
  if (t !== "formula") delete n.sheet;
  if (t !== "short" && t !== "long") ["modelAnswer", "lookFors", "redFlags", "knockoutRule"].forEach((k) => delete n[k]);
  return n;
}

function QuestionEditor({
  initial,
  initialBody,
  defaultRole,
  onClose,
  onSaved,
}: {
  initial?: { id: number; body: Record<string, unknown>; status: string; updated_at?: string };
  initialBody?: Record<string, unknown>;
  defaultRole?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const { data: rolesData, error: rolesError, reload: reloadRoles } = useLoad(() => api.get<{ roles: BankRole[] }>("/api/roles"), []);
  const { data: meta } = useLoad(() => api.get<{ topics: string[] }>("/api/questions-meta").catch(() => ({ topics: [] as string[] })), []);
  const roles = rolesData?.roles ?? [];
  const blank: Body = {
    key: "",
    roles: defaultRole ? [defaultRole] : [],
    section: "quick",
    type: "mcq",
    topic: "",
    difficulty: 2,
    competency: "",
    scope: "role",
    stage: "assessment",
    prompt: "",
    options: [{ text: "", correct: true }, { text: "" }, { text: "" }, { text: "" }],
  };
  const start: Body = { ...blank, ...(initial?.body ?? initialBody ?? {}) } as Body;
  const [body, setBody] = useState<Body>(start);
  const [status, setStatus] = useState(initial?.status ?? "active");
  const [json, setJson] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [calc, setCalc] = useState(calcJson(start));
  // each calculation type keeps its own setup text, so switching type and back loses nothing
  const calcByType = useRef<Record<string, string>>({ [String(start.type)]: calcJson(start) });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: unknown) => setBody((b) => ({ ...b, [k]: v }));
  const type = body.type as QType;
  const section = body.section as Section;
  const options = body.options ?? [];
  const setOpt = (i: number, patch: Partial<Opt>) => set("options", options.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const moveOpt = (i: number, d: number) => {
    const n = options.slice();
    const [x] = n.splice(i, 1);
    n.splice(i + d, 0, x);
    set("options", n);
  };
  const general = body.scope === "general";
  const chosenRoles = body.roles ?? [];
  const changeType = (t: QType) => {
    if (type === "numeric" || type === "formula") calcByType.current[type] = calc;
    setBody((b) => retype(b, t));
    if (t === "numeric" || t === "formula") {
      const kept = calcByType.current[t];
      setCalc(kept && kept.trim() !== "{}" ? kept : JSON.stringify(CALC_STARTERS[t], null, 2));
    }
  };
  const defaultMarks = type === "numeric" || type === "formula" ? "1 per answer box" : String(DEFAULT_MARKS[type] ?? 1);

  const toJson = () => {
    setJsonText(JSON.stringify(cleanBody(withCalc(body) ?? body), null, 2));
    setJson(true);
  };
  /** Back to the form, keeping what was changed in the JSON. */
  const fromJson = () => {
    try {
      const b = JSON.parse(jsonText) as Body;
      if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error();
      setBody(b);
      if (b.type === "numeric" || b.type === "formula") {
        const c = calcJson(b);
        setCalc(c);
        calcByType.current[String(b.type)] = c;
      }
      setError(null);
      setJson(false);
    } catch {
      setError("The JSON is not valid. Check for a missing comma or quote, or fix it before going back to the form.");
    }
  };
  function withCalc(b: Body): Body | null {
    if (b.type !== "numeric" && b.type !== "formula") return b;
    try {
      return { ...b, ...JSON.parse(calc || "{}") };
    } catch {
      return null;
    }
  }

  const save = async () => {
    setError(null);
    let b: Body | null = body;
    if (json) {
      try {
        b = JSON.parse(jsonText);
      } catch {
        return setError("The JSON is not valid. Check for a missing comma or quote.");
      }
    } else {
      b = withCalc(body);
      if (!b) return setError("The answer setup is not valid JSON. Check for a missing comma or quote.");
      if (!String(b.prompt ?? "").trim()) return setError("Type the question.");
      if (!String(b.topic ?? "").trim()) return setError("Give it a topic, e.g. Customer or Stock control.");
      if (!general && !(b.roles ?? []).length) return setError("Tick at least one role, or make it a general question.");
    }
    b = cleanBody(b!);
    setBusy(true);
    try {
      // expectedUpdatedAt: a newer save by someone else is never overwritten
      if (initial) await api.put(`/api/questions/${initial.id}`, { body: b, status, expectedUpdatedAt: initial.updated_at });
      else await api.post(`/api/questions`, { body: b, status });
      toast(initial ? "Question saved" : status === "active" ? "Question added to the bank" : "Question saved as a draft");
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      wide
      title={initial ? "Edit question" : "New question"}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={() => (json ? fromJson() : toJson())} title="Edit the whole question as JSON (see content/SCHEMA.md)">
            {json ? "Back to the form" : "Advanced (JSON)"}
          </button>
          <span className="spacer" />
          <select className="select" style={{ width: "auto" }} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="active">In use</option>
            <option value="draft">Draft</option>
            <option value="retired">Retired</option>
          </select>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      {json ? (
        <div className="stack">
          <div className="callout t-info">Format: content/SCHEMA.md. Saving replaces the form.</div>
          <textarea className="textarea" aria-label="Question JSON" style={{ fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12.5, minHeight: 420 }} value={jsonText} onChange={(e) => setJsonText(e.target.value)} />
        </div>
      ) : (
        <div className="stack">
          <div className="grid grid-3">
            <Field label="Type">
              <select className="select" value={type} onChange={(e) => changeType(e.target.value as QType)}>
                {TYPES.map((t) => (
                  <option key={t} value={t}>
                    {QTYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Section">
              <select className="select" value={section} onChange={(e) => set("section", e.target.value)}>
                {SECTIONS.map((s) => (
                  <option key={s} value={s} disabled={!!typeAllowedIn(s, type)}>
                    {SECTION_TITLES[s]}
                    {typeAllowedIn(s, type) ? " (not for written answers)" : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Difficulty">
              <select className="select" value={Number(body.difficulty)} onChange={(e) => set("difficulty", Number(e.target.value))}>
                <option value={1}>1 · core</option>
                <option value={2}>2 · experienced</option>
                <option value={3}>3 · senior</option>
              </select>
            </Field>
          </div>
          <div className="grid grid-3">
            <Field label="Competency">
              <select className="select" value={String(body.competency ?? "")} onChange={(e) => set("competency", e.target.value)}>
                <option value="">Not set</option>
                {COMPETENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Topic">
              <input className="input" list="qb-topics" value={String(body.topic ?? "")} onChange={(e) => set("topic", e.target.value)} placeholder="e.g. Customer" />
              <datalist id="qb-topics">
                {(meta?.topics ?? []).map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </Field>
            <Field label="Marks" hint={`blank = ${defaultMarks}`}>
              <input
                className="input"
                type="number"
                min={0.5}
                max={50}
                step={0.5}
                inputMode="decimal"
                value={body.marks == null ? "" : String(body.marks)}
                onChange={(e) => set("marks", e.target.value === "" ? undefined : Number(e.target.value))}
                placeholder={defaultMarks}
              />
            </Field>
          </div>
          <div className="grid grid-2">
            <Group label="Used for">
              <div className="seg" role="group" aria-label="Used for">
                <button type="button" aria-pressed={!general} onClick={() => set("scope", "role")}>
                  Chosen roles
                </button>
                <button type="button" aria-pressed={general} onClick={() => set("scope", "general")}>
                  General (every role)
                </button>
              </div>
            </Group>
            <Field label="Stage">
              <select className="select" value={String(body.stage ?? "assessment")} onChange={(e) => set("stage", e.target.value)}>
                <option value="assessment">Assessment (online)</option>
                <option value="screening">Screening</option>
                <option value="interview">Interview</option>
              </select>
            </Field>
          </div>
          <Group label="Roles" hint={general ? "optional" : undefined}>
            <div className="roles-pick" aria-disabled={general}>
              {rolesError ? (
                <span className="dim">
                  Couldn't load the positions: {rolesError}{" "}
                  <button type="button" className="btn btn-sm btn-ghost" onClick={reloadRoles}>
                    Try again
                  </button>
                </span>
              ) : (
                !roles.length && <span className="dim">Loading positions…</span>
              )}
              {roles.map((r) => {
                const on = chosenRoles.includes(r.slug);
                return (
                  <label key={r.slug} className="check">
                    <input type="checkbox" checked={on} onChange={() => set("roles", on ? chosenRoles.filter((x) => x !== r.slug) : [...chosenRoles, r.slug])} />
                    {r.title}
                  </label>
                );
              })}
            </div>
          </Group>
          <Field label="Question">
            <textarea className="textarea" rows={4} value={String(body.prompt ?? "")} onChange={(e) => set("prompt", e.target.value)} placeholder="Describe the situation and what you want the candidate to do." />
          </Field>

          {(type === "mcq" || type === "multi") && (
            <div className="stack" style={{ gap: 8 }}>
              <div className="label">Options: mark the correct answer{type === "multi" ? "s" : ""}; tick KO for a choice that should be flagged (safety or honesty)</div>
              {options.map((o, i) => (
                <div key={i} className="opt-row">
                  <label className="opt-mark" title="Correct">
                    <input
                      type={type === "mcq" ? "radio" : "checkbox"}
                      name="correct"
                      checked={!!o.correct}
                      onChange={() => set("options", options.map((x, k) => (type === "mcq" ? { ...x, correct: k === i } : k === i ? { ...x, correct: !x.correct } : x)))}
                      aria-label={`Option ${i + 1} is correct`}
                    />
                  </label>
                  <input className="input" value={o.text} onChange={(e) => setOpt(i, { text: e.target.value })} placeholder={`Option ${i + 1}`} aria-label={`Option ${i + 1}`} />
                  <label className="check ko" title="Choosing this is flagged as a knock-out for HR to look at">
                    <input type="checkbox" checked={!!o.knockout} onChange={() => setOpt(i, { knockout: !o.knockout })} /> KO
                  </label>
                  <button className="icon-btn" onClick={() => set("options", options.filter((_, k) => k !== i))} aria-label={`Remove option ${i + 1}`} disabled={options.length <= 2}>
                    <Trash2 size={16} />
                  </button>
                  <input className="input opt-why" value={o.why ?? ""} onChange={(e) => setOpt(i, { why: e.target.value })} placeholder="Why (shown to the marker, optional)" aria-label={`Why option ${i + 1}`} />
                </div>
              ))}
              <button className="btn btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => set("options", [...options, { text: "" }])} disabled={options.length >= 8}>
                <Plus size={14} /> Add option
              </button>
            </div>
          )}

          {type === "rank" && (
            <div className="stack" style={{ gap: 8 }}>
              <div className="label">Items in the right order (1 = first or most important). Candidates see them shuffled.</div>
              {options.map((o, i) => (
                <div key={i} className="rank-edit">
                  <span className="rank-num" aria-hidden>
                    {i + 1}
                  </span>
                  <input className="input" value={o.text} onChange={(e) => setOpt(i, { text: e.target.value })} placeholder={`Item ${i + 1}`} aria-label={`Item ${i + 1}`} />
                  <span className="rank-btns">
                    <button type="button" className="icon-btn" onClick={() => moveOpt(i, -1)} disabled={i === 0} aria-label={`Move item ${i + 1} up`}>
                      <ArrowUp size={16} />
                    </button>
                    <button type="button" className="icon-btn" onClick={() => moveOpt(i, 1)} disabled={i === options.length - 1} aria-label={`Move item ${i + 1} down`}>
                      <ArrowDown size={16} />
                    </button>
                    <button type="button" className="icon-btn" onClick={() => set("options", options.filter((_, k) => k !== i))} disabled={options.length <= 3} aria-label={`Remove item ${i + 1}`}>
                      <Trash2 size={16} />
                    </button>
                  </span>
                  <input className="input opt-why" value={o.why ?? ""} onChange={(e) => setOpt(i, { why: e.target.value })} placeholder="Why it goes here (shown to the marker, optional)" aria-label={`Why item ${i + 1} goes here`} />
                </div>
              ))}
              <div className="row">
                <button className="btn btn-sm" onClick={() => set("options", [...options, { text: "" }])} disabled={options.length >= 7}>
                  <Plus size={14} /> Add item
                </button>
                <span className="dim">3 to 7 items.</span>
              </div>
            </div>
          )}

          {(type === "short" || type === "long") && (
            <>
              <Field label="Strong answer (for the marker)">
                <textarea className="textarea" rows={4} value={String(body.modelAnswer ?? "")} onChange={(e) => set("modelAnswer", e.target.value)} />
              </Field>
              <Field label="Look-for points" hint="one per line">
                <textarea className="textarea" rows={4} value={((body.lookFors as string[]) ?? []).join("\n")} onChange={(e) => set("lookFors", e.target.value.split("\n"))} />
              </Field>
              <Field label="Red flags" hint="one per line">
                <textarea className="textarea" rows={3} value={((body.redFlags as string[]) ?? []).join("\n")} onChange={(e) => set("redFlags", e.target.value.split("\n"))} />
              </Field>
              <Field label="Knock-out rule" hint="optional">
                <input className="input" value={String(body.knockoutRule ?? "")} onChange={(e) => set("knockoutRule", e.target.value)} />
              </Field>
            </>
          )}

          {(type === "numeric" || type === "formula") && (
            <Field label="Answer setup (JSON)" hint={type === "numeric" ? "params and parts" : "sheet and parts"}>
              <textarea className="textarea" style={{ fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12.5, minHeight: 200 }} value={calc} onChange={(e) => setCalc(e.target.value)} />
              <span className="dim">
                {type === "numeric" ? "Use {{name}} for each parameter." : "The formula must give the reference result."} Format: content/SCHEMA.md.
              </span>
            </Field>
          )}

          <div className="grid grid-2">
            <label className="check">
              <input type="checkbox" checked={!!body.bluff} onChange={(e) => set("bluff", e.target.checked)} />
              <span>
                Bluff check
                <span className="dim" style={{ display: "block" }}>
                  Contains a deliberate false detail.
                </span>
              </span>
            </label>
            <Field label="Key" hint={initial ? undefined : "optional"}>
              <input className="input" value={String(body.key ?? "")} onChange={(e) => set("key", e.target.value)} placeholder="e.g. gen-judgement-012" />
            </Field>
          </div>
        </div>
      )}
      {error && (
        <div className="callout t-bad" role="alert" style={{ marginTop: 12 }}>
          {error}
        </div>
      )}
    </Modal>
  );
}
