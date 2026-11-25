// Employee knowledge checks (spec §18): who is due, the checks so far, and one check from draft paper to result.
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowDown, ArrowLeft, ArrowUp, Ban, BookOpenCheck, FileText, Plus, Printer, RefreshCw, Trash2 } from "lucide-react";
import { KNOWLEDGE_STATUS, memoAnswer, type Breakdown, type KnowledgeItem, type KnowledgeResult } from "@shared/knowledge";
import { api, fmtDate } from "../../api";
import { useAuth } from "../../auth";
import { Badge, Empty, Field, Loading, Modal, PageHead, useLoad, useToast } from "../../ui";
import "../../styles/hrdocs.css";
import { saToday } from "@shared/sa-time";
import { addMonths } from "@shared/hrforms";

type CheckRow = { id: number; employee_id: number; first_name: string; last_name: string; job_title: string | null; title: string; status: string; score: number | null; max_score: number | null; created_at: string; marked_at: string | null; next_due: string | null; questions: number };
type Due = { id: number; name: string; job_title: string | null; lastMarked: string | null; due: string | null; overdue: boolean; open: { id: number; status: string } | null };
type Pool = {
  role: string | null;
  roles: { slug: string; title: string }[];
  approved: number;
  roleSpecific: number;
  awaitingApproval: number;
  defaultCount: number;
  academy: { track: string | null; trackTitle: string | null; questions: number; taught: number; problem: string | null };
};
type Detail = {
  check: { id: number; employee_id: number; role_slug: string | null; role_title: string | null; title: string; status: string; items: KnowledgeItem[]; results: KnowledgeResult[] | null; score: number | null; max_score: number | null; next_due: string | null; document_id: number | null; void_reason: string | null; created_at: string; issued_at: string | null; marked_at: string | null; created_by_name: string | null; marked_by_name: string | null; updated_at: string };
  employee: { id: number; name: string; job_title: string | null; employee_no: string | null };
  breakdown: { competency: Breakdown; topic: Breakdown } | null;
  thresholds: { gapBelow: number; strongFrom: number };
};

const pct = (a: number | null, b: number | null) => (a == null || !b ? null : Math.round((a / b) * 100));

export function KnowledgeChecks() {
  const { can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const employee = Number(sp.get("employee")) || 0;
  const list = useLoad(() => api.get<{ checks: CheckRow[] }>(`/api/knowledge${employee ? `?employee=${employee}` : ""}`), [employee]);
  const due = useLoad(() => api.get<{ people: Due[] }>("/api/knowledge/due"), []);
  const [newFor, setNewFor] = useState<number | "pick" | null>(null);
  const canEdit = can("team.edit");
  const soon = saToday(new Date(Date.now() + 14 * 86400000));
  const dueSoon = (due.data?.people ?? []).filter((p) => p.due && p.due <= soon);
  const name = employee ? list.data?.checks[0] && `${list.data.checks[0].first_name} ${list.data.checks[0].last_name}` : null;

  return (
    <div className="content stack">
      <PageHead
        title="Knowledge checks"
        sub="Short papers every two months to check what staff know."
        actions={
          canEdit && (
            <button className="btn btn-primary" onClick={() => setNewFor(employee || "pick")}>
              <Plus size={16} /> New knowledge check
            </button>
          )
        }
      />
      {employee > 0 && (
        <div className="row">
          <span className="dim">{name ?? "One employee"}</span>
          <button className="btn btn-sm btn-ghost" onClick={() => setSp({}, { replace: true })}>
            Show everyone
          </button>
        </div>
      )}

      {!employee && !!dueSoon.length && (
        <div className="card">
          <div className="card-head">
            <h3>Due in the next two weeks</h3>
            <span className="dim">{dueSoon.length} employee{dueSoon.length === 1 ? "" : "s"}</span>
          </div>
          {dueSoon.slice(0, 8).map((p) => (
            <div key={p.id} className="doc-row">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="doc-name">
                  <Link to={`/team/${p.id}`}>{p.name}</Link>
                </div>
                <div className="dim">
                  {p.job_title || "No job title"} · {p.lastMarked ? `last checked ${fmtDate(p.lastMarked)}` : "no check yet"}
                </div>
              </div>
              <Badge tone={p.overdue ? "bad" : "warn"}>{p.overdue ? `overdue since ${fmtDate(p.due)}` : `due ${fmtDate(p.due)}`}</Badge>
              {p.open ? (
                <Link className="btn btn-sm" to={`/knowledge/${p.open.id}`}>
                  Open {KNOWLEDGE_STATUS[p.open.status]?.label.toLowerCase()}
                </Link>
              ) : (
                canEdit && (
                  <button className="btn btn-sm" onClick={() => setNewFor(p.id)}>
                    Start
                  </button>
                )
              )}
            </div>
          ))}
        </div>
      )}

      <div className="card">
        {!list.data ? (
          list.pending
        ) : !list.data.checks.length ? (
          <Empty icon={<BookOpenCheck size={30} />} title="No knowledge checks yet" />
        ) : (
          <table className="tbl stackable">
            <thead>
              <tr>
                <th>Check</th>
                <th>Employee</th>
                <th>Status</th>
                <th className="num">Score</th>
                <th>Next due</th>
              </tr>
            </thead>
            <tbody>
              {list.data.checks.map((c) => (
                <tr key={c.id}>
                  <td data-label="Check">
                    <Link to={`/knowledge/${c.id}`}>{c.title}</Link>
                    <span className="dim"> · {c.questions} questions</span>
                  </td>
                  <td data-label="Employee">
                    <Link to={`/team/${c.employee_id}`}>
                      {c.first_name} {c.last_name}
                    </Link>
                  </td>
                  <td data-label="Status">
                    <Badge tone={KNOWLEDGE_STATUS[c.status]?.tone ?? "dim"}>{KNOWLEDGE_STATUS[c.status]?.label ?? c.status}</Badge>
                  </td>
                  <td data-label="Score" className="num">
                    {c.status === "marked" ? `${c.score} / ${c.max_score} (${pct(c.score, c.max_score)}%)` : "—"}
                  </td>
                  <td data-label="Next due">{c.status === "marked" && c.next_due ? fmtDate(c.next_due) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {newFor && <NewCheck employeeId={newFor === "pick" ? null : newFor} onClose={() => setNewFor(null)} />}
    </div>
  );
}

function NewCheck({ employeeId, onClose }: { employeeId: number | null; onClose: () => void }) {
  const nav = useNavigate();
  const toast = useToast();
  const emps = useLoad(() => api.get<{ employees: { id: number; first_name: string; last_name: string; job_title: string | null; status: string }[] }>("/api/employees"), []);
  const [emp, setEmp] = useState(employeeId ? String(employeeId) : "");
  const [role, setRole] = useState<string | null | undefined>(undefined);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  // ?role= (empty) asks for general questions only; leaving it out uses the employee's own role
  const pool = useLoad(() => (emp ? api.get<Pool>(`/api/knowledge/pool/${emp}${role === undefined ? "" : `?role=${encodeURIComponent(role ?? "")}`}`) : Promise.resolve(null)), [emp, role]);
  const p = pool.data;
  const n = count || Math.min(p?.defaultCount ?? 15, p?.approved ?? 0);
  const go = async () => {
    setBusy(true);
    try {
      const d = await api.post<Detail>("/api/knowledge", { employeeId: Number(emp), role: role === undefined ? undefined : role, count: n });
      nav(`/knowledge/${d.check.id}`);
    } catch (e) {
      toast((e as Error).message, true);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="New knowledge check"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!emp || !p?.approved || busy} onClick={go}>
            {busy ? "Drawing…" : "Draw the paper"}
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Employee">
          <select className="select" value={emp} onChange={(e) => (setEmp(e.target.value), setRole(undefined), setCount(0))}>
            <option value="">{emps.data ? "Choose the employee" : "Loading…"}</option>
            {(emps.data?.employees ?? [])
              .filter((e) => e.status !== "left")
              .map((e) => (
                <option key={e.id} value={e.id}>
                  {e.first_name} {e.last_name}
                  {e.job_title ? ` — ${e.job_title}` : ""}
                </option>
              ))}
          </select>
        </Field>
        {emp && p && (
          <>
            <Field label="Role questions" hint="plus the general questions">
              <select className="select" value={p.role ?? ""} onChange={(e) => setRole(e.target.value || null)}>
                <option value="">General questions only</option>
                {p.roles.map((r) => (
                  <option key={r.slug} value={r.slug}>
                    {r.title}
                  </option>
                ))}
              </select>
            </Field>
            {p.approved ? (
              <Field label="Number of questions" hint={`${p.approved} available${p.academy.taught ? ` · ${p.academy.taught} from Academy lessons they've completed` : ""}`}>
                <input className="input" type="number" min={3} max={Math.min(40, p.approved)} value={n} onChange={(e) => setCount(Math.max(3, Math.min(40, Number(e.target.value) || 3)))} />
              </Field>
            ) : (
              <div className="callout t-warn">
                No approved questions yet{p.awaitingApproval ? ` (${p.awaitingApproval} awaiting approval)` : ""}.{" "}
                <Link to="/questions?audience=employee&status=all">Open Question bank › Employee knowledge</Link>
              </div>
            )}
          </>
        )}
        {emp && p?.academy.problem && <div className="callout t-warn">{p.academy.problem}</div>}
        {emp && !p && pool.pending}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- one check

export function KnowledgeCheck() {
  const { id } = useParams();
  const { data, error, setData } = useLoad(() => api.get<Detail>(`/api/knowledge/${id}`), [id]);
  if (error) return <div className="content"><div className="callout t-bad">{error}</div></div>;
  if (!data) return <Loading />;
  return <CheckView key={`${data.check.id}:${data.check.status}`} d={data} onChange={setData} />;
}

function CheckView({ d, onChange }: { d: Detail; onChange: (d: Detail) => void }) {
  const toast = useToast();
  const nav = useNavigate();
  const { can, me } = useAuth();
  const c = d.check;
  const canEdit = can("team.edit");
  const draft = c.status === "draft" && canEdit;
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const run = async (fn: () => Promise<Detail | void>, ok?: string) => {
    setBusy(true);
    try {
      const r = await fn();
      if (r) onChange(r);
      if (ok) toast(ok);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  // expectedUpdatedAt: each save answers with the check as saved, so only someone else's newer change is refused
  const saveItems = (items: KnowledgeItem[]) => run(() => api.patch<Detail>(`/api/knowledge/${c.id}`, { items, expectedUpdatedAt: c.updated_at }));
  const total = c.items.reduce((s, i) => s + i.marks, 0);
  const pdf = (what: string) => `/api/knowledge/${c.id}/${what}.pdf`;
  const mayVoid = c.status !== "void" && canEdit && (c.status !== "marked" || ["director", "senior_manager"].includes(me?.role ?? ""));

  return (
    <div className="content stack">
      <Link to="/knowledge" className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }}>
        <ArrowLeft size={15} /> Knowledge checks
      </Link>
      <PageHead
        title={c.title}
        sub={
          <>
            <Link to={`/team/${d.employee.id}`}>{d.employee.name}</Link>
            {d.employee.job_title ? ` · ${d.employee.job_title}` : ""} · {c.items.length} questions, {total} marks{c.role_title ? ` · ${c.role_title} questions` : ""}
          </>
        }
        actions={<Badge tone={KNOWLEDGE_STATUS[c.status]?.tone ?? "dim"}>{KNOWLEDGE_STATUS[c.status]?.label ?? c.status}</Badge>}
      />
      {c.status === "void" && <div className="callout t-bad">Void: {c.void_reason}</div>}

      <div className="card card-pad stack" style={{ gap: 10 }}>
        <div className="row">
          {c.status !== "marked" && (
            <>
              <a className="btn" href={pdf("paper")} target="_blank" rel="noreferrer">
                <Printer size={15} /> {c.status === "draft" ? "Preview paper" : "Print paper"}
              </a>
              {canEdit && (
                <a className="btn" href={pdf("memo")} target="_blank" rel="noreferrer">
                  <FileText size={15} /> Marking memo
                </a>
              )}
            </>
          )}
          {c.status === "marked" && (
            <a className="btn" href={pdf("result")} target="_blank" rel="noreferrer">
              <FileText size={15} /> Result (PDF)
            </a>
          )}
          <span className="spacer" style={{ flex: 1 }} />
          {draft && (
            <>
              <button className="btn" disabled={busy} onClick={() => run(() => api.post<Detail>(`/api/knowledge/${c.id}/draw`, {}), "Added a question")}>
                <Plus size={15} /> Add a question
              </button>
              <button
                className="btn btn-danger"
                disabled={busy}
                onClick={() => run(async () => { await api.del(`/api/knowledge/${c.id}`); nav("/knowledge"); }, "Draft deleted")}
              >
                <Trash2 size={15} /> Delete draft
              </button>
              <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.post<Detail>(`/api/knowledge/${c.id}/issue`), "Issued: print the paper and give it to the employee")}>
                Issue the paper
              </button>
            </>
          )}
          {mayVoid && c.status !== "draft" && (
            <button className="btn btn-ghost" onClick={() => setVoiding(true)}>
              <Ban size={15} /> Void
            </button>
          )}
        </div>
        <div className="dim">
          {c.status === "draft" && "Check every question, then issue. Issued papers can't change."}
          {c.status === "issued" && `Issued ${fmtDate(c.issued_at)}.`}
          {c.status === "marked" && `Marked ${fmtDate(c.marked_at)}${c.marked_by_name ? ` by ${c.marked_by_name}` : ""}.`}
        </div>
      </div>

      {c.status === "marked" && d.breakdown && <Result d={d} />}
      {c.status === "issued" && canEdit ? <Marking d={d} onDone={onChange} /> : <Items d={d} editable={draft} busy={busy} onSave={saveItems} onSwap={(i) => run(() => api.post<Detail>(`/api/knowledge/${c.id}/draw`, { replace: i }), "Swapped")} />}

      {voiding && (
        <VoidModal
          marked={c.status === "marked"}
          onClose={() => setVoiding(false)}
          onVoid={(reason) => run(() => api.post<Detail>(`/api/knowledge/${c.id}/void`, { reason }), "Voided").then(() => setVoiding(false))}
        />
      )}
    </div>
  );
}

function Items({ d, editable, busy, onSave, onSwap }: { d: Detail; editable: boolean; busy: boolean; onSave: (items: KnowledgeItem[]) => void; onSwap: (i: number) => void }) {
  const items = d.check.items;
  const [editing, setEditing] = useState<number | null>(null);
  const move = (i: number, by: number) => {
    const next = [...items];
    const [x] = next.splice(i, 1);
    next.splice(i + by, 0, x!);
    onSave(next);
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      {items.map((it, i) => (
        <div key={`${it.questionId}`} className="card card-pad stack" style={{ gap: 6 }}>
          <div className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
            <b style={{ minWidth: 24 }}>{i + 1}.</b>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div>{it.prompt}</div>
              <div className="dim" style={{ fontSize: 12.5 }}>
                {it.topic}
                {it.competency ? ` · ${it.competency}` : ""} · {it.marks} mark{it.marks === 1 ? "" : "s"}
                {it.sourceRef ? ` · ${it.sourceRef}` : ""}
              </div>
            </div>
          </div>
          {!!it.options.length && (
            <ul style={{ margin: "0 0 0 24px", paddingLeft: 0, listStyle: "none" }}>
              {it.options.map((o, k) => (
                <li key={k} style={{ color: o.correct && it.type !== "rank" ? "var(--good-fg)" : undefined }}>
                  {it.type === "rank" ? `${k + 1}. ` : `${"ABCDEFGH"[k]}. `}
                  {o.text}
                  {o.correct && it.type !== "rank" ? " ✓" : ""}
                </li>
              ))}
            </ul>
          )}
          {!it.options.length && <div className="dim" style={{ marginLeft: 24 }}>Memo: {memoAnswer(it)}</div>}
          {editable && (
            <div className="row" style={{ gap: 4, justifyContent: "flex-end" }}>
              <button className="icon-btn" aria-label="Move up" disabled={busy || i === 0} onClick={() => move(i, -1)}>
                <ArrowUp size={15} />
              </button>
              <button className="icon-btn" aria-label="Move down" disabled={busy || i === items.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown size={15} />
              </button>
              <button className="btn btn-sm" disabled={busy} onClick={() => setEditing(i)}>
                Reword
              </button>
              <button className="btn btn-sm" disabled={busy} onClick={() => onSwap(i)} title="Replace with another approved question">
                <RefreshCw size={14} /> Swap
              </button>
              <button className="icon-btn" aria-label="Take out" disabled={busy || items.length < 2} onClick={() => onSave(items.filter((_, j) => j !== i))}>
                <Trash2 size={15} />
              </button>
            </div>
          )}
        </div>
      ))}
      {editing != null && (
        <Reword
          item={items[editing]!}
          onClose={() => setEditing(null)}
          onSave={(it) => {
            onSave(items.map((x, j) => (j === editing ? it : x)));
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

/** Reword a question for this paper only (the bank keeps its version). */
function Reword({ item, onClose, onSave }: { item: KnowledgeItem; onClose: () => void; onSave: (it: KnowledgeItem) => void }) {
  const [it, setIt] = useState(item);
  return (
    <Modal
      title="Reword for this paper"
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => onSave(it)}>
            Use this wording
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="dim">This paper only.</div>
        <Field label="Question">
          <textarea className="textarea" rows={3} value={it.prompt} onChange={(e) => setIt({ ...it, prompt: e.target.value })} />
        </Field>
        {it.options.map((o, k) => (
          <div key={k} className="row" style={{ flexWrap: "nowrap" }}>
            {it.type !== "rank" && (
              <input
                type={it.type === "mcq" ? "radio" : "checkbox"}
                aria-label="Correct"
                checked={o.correct}
                onChange={(e) => setIt({ ...it, options: it.options.map((x, j) => (j === k ? { ...x, correct: e.target.checked } : it.type === "mcq" ? { ...x, correct: false } : x)) })}
              />
            )}
            <input className="input" value={o.text} aria-label={`Option ${k + 1}`} onChange={(e) => setIt({ ...it, options: it.options.map((x, j) => (j === k ? { ...x, text: e.target.value } : x)) })} />
          </div>
        ))}
        {!it.options.length && (
          <Field label="Model answer (memo)">
            <textarea className="textarea" rows={3} value={it.modelAnswer ?? ""} onChange={(e) => setIt({ ...it, modelAnswer: e.target.value })} />
          </Field>
        )}
        <Field label="Marks">
          <input className="input" type="number" min={0.5} max={50} step={0.5} value={it.marks} onChange={(e) => setIt({ ...it, marks: Number(e.target.value) || 1 })} />
        </Field>
      </div>
    </Modal>
  );
}

/** Record the marks per question from the marked paper. */
function Marking({ d, onDone }: { d: Detail; onDone: (d: Detail) => void }) {
  const toast = useToast();
  const items = d.check.items;
  const [res, setRes] = useState<{ awarded: string; note: string }[]>(() => items.map(() => ({ awarded: "", note: "" })));
  const [next, setNext] = useState(() => addMonths(saToday(), 2));
  const [busy, setBusy] = useState(false);
  const set = (i: number, v: Partial<{ awarded: string; note: string }>) => setRes((r) => r.map((x, j) => (j === i ? { ...x, ...v } : x)));
  const score = useMemo(() => res.reduce((s, r) => s + (Number(r.awarded) || 0), 0), [res]);
  const total = items.reduce((s, i) => s + i.marks, 0);
  const missing = res.filter((r) => r.awarded === "").length;
  const save = async () => {
    setBusy(true);
    try {
      onDone(await api.post<Detail>(`/api/knowledge/${d.check.id}/results`, { results: res.map((r) => ({ awarded: Number(r.awarded), note: r.note })), nextDue: next || null }));
      toast("Marked: the result is on the personnel file");
    } catch (e) {
      toast((e as Error).message, true);
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <div className="card-head">
        <h3>Record the marks</h3>
        <span className="dim">
          {score} of {total}
        </span>
      </div>
      {items.map((it, i) => {
        const auto = it.type === "mcq" || it.type === "multi";
        return (
          <div key={i} className="doc-row" style={{ alignItems: "flex-start" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div>
                <b>{i + 1}.</b> {it.prompt}
              </div>
              <div className="dim" style={{ fontSize: 12.5 }}>Memo: {memoAnswer(it)}</div>
              <input className="input" style={{ marginTop: 6 }} placeholder="Note (optional)" value={res[i]!.note} onChange={(e) => set(i, { note: e.target.value })} aria-label={`Note for question ${i + 1}`} />
            </div>
            <div className="stack" style={{ gap: 4, width: 150, flex: "none" }}>
              {auto ? (
                <div className="seg" role="group" aria-label={`Question ${i + 1}`}>
                  <button aria-pressed={res[i]!.awarded === String(it.marks)} onClick={() => set(i, { awarded: String(it.marks) })}>
                    Right
                  </button>
                  <button aria-pressed={res[i]!.awarded === "0"} onClick={() => set(i, { awarded: "0" })}>
                    Wrong
                  </button>
                </div>
              ) : (
                <input className="input" type="number" min={0} max={it.marks} step={0.5} placeholder={`out of ${it.marks}`} aria-label={`Marks for question ${i + 1}`} value={res[i]!.awarded} onChange={(e) => set(i, { awarded: e.target.value })} />
              )}
            </div>
          </div>
        );
      })}
      <div className="card-body stack" style={{ borderTop: "1px solid var(--line-soft)" }}>
        <Field label="Next knowledge check">
          <input className="input" type="date" value={next} onChange={(e) => setNext(e.target.value)} style={{ maxWidth: 220 }} />
        </Field>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          {missing > 0 && <span className="dim">{missing} question{missing === 1 ? "" : "s"} still to mark</span>}
          <button className="btn btn-primary" disabled={busy || missing > 0} onClick={save}>
            {busy ? "Saving…" : `Save the result (${score} / ${total})`}
          </button>
        </div>
      </div>
    </div>
  );
}

function Result({ d }: { d: Detail }) {
  const c = d.check;
  const b = d.breakdown!;
  const { gapBelow, strongFrom } = d.thresholds;
  const gaps = b.competency.filter((x) => x.pct < gapBelow);
  const strong = b.competency.filter((x) => x.pct >= strongFrom);
  return (
    <div className="grid grid-2">
      <div className="card card-pad stack">
        <div className="label">Score</div>
        <div style={{ fontSize: 30, fontWeight: 700 }}>
          {c.score} <span className="dim" style={{ fontSize: 16 }}>of {c.max_score} · {pct(c.score, c.max_score)}%</span>
        </div>
        {c.next_due && <div className="dim">Next knowledge check {fmtDate(c.next_due)}</div>}
        {!!gaps.length && <div className="callout t-warn">Refresher training suggested: {gaps.map((g) => g.group).join(", ")}.</div>}
        {!!strong.length && <div className="callout t-good">Strong: {strong.map((g) => g.group).join(", ")}.</div>}
      </div>
      <div className="card card-pad stack" style={{ gap: 8 }}>
        <div className="label">By competency</div>
        {b.competency.map((g) => (
          <div key={g.group}>
            <div className="row-between" style={{ fontSize: 13.5 }}>
              <span>{g.group}</span>
              <span className="dim">
                {g.awarded} / {g.max} · {g.pct}%
              </span>
            </div>
            <div style={{ height: 6, borderRadius: 3, background: "var(--surface-2)", overflow: "hidden" }}>
              <div style={{ width: `${g.pct}%`, height: "100%", background: g.pct < gapBelow ? "var(--warn-fg)" : g.pct >= strongFrom ? "var(--good-fg)" : "var(--brand)" }} />
            </div>
          </div>
        ))}
      </div>
      <div className="card" style={{ gridColumn: "1 / -1" }}>
        <table className="tbl stackable">
          <thead>
            <tr>
              <th>#</th>
              <th>Question</th>
              <th className="num">Marks</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {c.items.map((it, i) => (
              <tr key={i}>
                <td data-label="#">{i + 1}</td>
                <td data-label="Question">{it.prompt}</td>
                <td data-label="Marks" className="num">
                  {c.results?.[i]?.awarded ?? 0} / {it.marks}
                </td>
                <td data-label="Note">{c.results?.[i]?.note || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function VoidModal({ marked, onClose, onVoid }: { marked: boolean; onClose: () => void; onVoid: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <Modal
      title="Void this knowledge check"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-danger" disabled={reason.trim().length < 5} onClick={() => onVoid(reason.trim())}>
            Void
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="dim">Kept on record, marked void.</div>
        <Field label="Reason">
          <textarea className="textarea" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
