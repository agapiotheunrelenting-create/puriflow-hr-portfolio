import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Search, LayoutList, MoveRight, KanbanSquare } from "lucide-react";
import { PHASES, STAGES, stageInfo, stageLabel, type PhaseId } from "@shared/stages";
import { moveKind, needsReason } from "@shared/next-action";
import { api } from "../api";
import { useAuth } from "../auth";
import { Empty, PageHead, useLoad, useToast } from "../ui";
import { CvFit, DaysInStage, NextActionLine, SampleBadge, ScoreBadge, StageBadge, fmtWhen, positionOf, type CandidateRow } from "../pipeline/bits";
import { StageMoveModal, moveCandidate, type MoveTarget } from "../pipeline/StageMove";
import { HireModal } from "../components/HireCandidate";

type Vac = { id: number; title: string; status: string; is_demo: boolean; candidates: number };

/** Closed and hired columns grow forever; show the most recent ones and link to the full list. */
const COLUMN_CAP: Partial<Record<PhaseId, number>> = { hired: 25, closed: 25 };

export function Pipeline() {
  const { can } = useAuth();
  const toast = useToast();
  const canMove = can("recruit.manage") || can("assess");
  const [params, setParams] = useSearchParams();
  const vacancy = params.get("vacancy") ?? "";
  const [search, setSearch] = useState("");
  const { data, reload, setData, pending } = useLoad(() => api.get<{ candidates: CandidateRow[]; vacancies: Vac[] }>(`/api/pipeline?vacancy=${vacancy}`), [vacancy]);
  const [dragId, setDragId] = useState<number | null>(null);
  const [over, setOver] = useState<PhaseId | null>(null);
  const [moving, setMoving] = useState<{ c: MoveTarget; phase?: PhaseId } | null>(null);
  const [hiring, setHiring] = useState<CandidateRow | null>(null);
  const [inView, setInView] = useState<PhaseId[]>(["applied"]);
  const boardRef = useRef<HTMLDivElement>(null);
  // touch screens can't drag cards between columns; they use Move
  const touch = useMemo(() => typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches, []);

  // which columns are on screen, so the phase bar shows where you are and what's off to the side
  const measure = useCallback(() => {
    const el = boardRef.current;
    if (!el) return;
    const left = el.scrollLeft;
    const right = left + el.clientWidth;
    const seen = [...el.querySelectorAll<HTMLElement>(".pl-col")]
      // the board is position: relative, so offsetLeft is measured from its own left edge
      .filter((c) => c.offsetLeft + c.offsetWidth * 0.4 >= left && c.offsetLeft + c.offsetWidth * 0.6 <= right)
      .map((c) => c.dataset.phase as PhaseId);
    setInView((prev) => (seen.length && seen.join() !== prev.join() ? seen : prev));
  }, []);
  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure, data]);

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (data?.candidates ?? []).filter(
      (r) => !s || `${r.first_name} ${r.last_name} ${r.email ?? ""} ${r.phone ?? ""} ${positionOf(r) ?? ""}`.toLowerCase().includes(s),
    );
  }, [data, search]);

  const byPhase = useMemo(() => {
    const m = new Map<PhaseId, CandidateRow[]>(PHASES.map((p) => [p.id, []]));
    for (const r of rows) m.get((stageInfo(r.stage)?.phase ?? "applied") as PhaseId)!.push(r);
    // within a column: held-up first, then longest in stage; closed/hired: most recent first
    for (const [phase, list] of m)
      list.sort((a, b) =>
        phase === "closed" || phase === "hired"
          ? new Date(b.stage_changed_at).getTime() - new Date(a.stage_changed_at).getTime()
          : Number(b.next.urgent) - Number(a.next.urgent) || b.days_in_stage - a.days_in_stage,
      );
    return m;
  }, [rows]);

  const name = (r: CandidateRow) => `${r.first_name} ${r.last_name}`;

  const applyMove = (id: number, stage: string) => {
    // update the card straight away, then refresh from the server
    setData((d) => (d ? { ...d, candidates: d.candidates.map((c) => (c.id === id ? { ...c, stage, days_in_stage: 0, overdue: false } : c)) } : d));
    reload();
  };

  const dropOn = async (phase: PhaseId) => {
    setOver(null);
    const r = data?.candidates.find((c) => c.id === dragId);
    setDragId(null);
    if (!r) return;
    if (phase === "hired") return dropOnHired(r);
    const stages = STAGES.filter((s) => s.phase === phase);
    const current = stageInfo(r.stage)?.phase;
    if (stages.length === 1) {
      const to = stages[0].id;
      if (to === r.stage) return;
      const kind = moveKind(r.stage, to);
      if (kind === "forward" && !needsReason(to)) {
        try {
          const { stage: landed, also } = await moveCandidate(r.id, to);
          toast(`${name(r)} moved to ${stageLabel(landed)}${also}`);
          applyMove(r.id, landed);
        } catch (e) {
          toast((e as Error).message, true);
        }
        return;
      }
    }
    if (current === phase && stages.length === 1) return;
    setMoving({ c: { id: r.id, name: name(r), stage: r.stage }, phase });
  };

  // Hiring creates the employee file and a draft contract, so a drop on Hired opens the hire dialog instead of moving the card.
  const dropOnHired = async (r: CandidateRow) => {
    if (r.stage === "hired") return;
    if (r.stage === "offer_accepted") {
      if (can("team.edit")) setHiring(r);
      else toast(`Someone with access to Team hires ${name(r)}: that creates the employee file and moves them to Hired.`, true);
      return;
    }
    // anyone else: only allowed back at Hired when they already have an employee file; otherwise the server explains
    try {
      const { stage: landed } = await moveCandidate(r.id, "hired");
      toast(`${name(r)} moved to ${stageLabel(landed)}`);
      applyMove(r.id, landed);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  const jumpTo = (phase: PhaseId) => {
    const board = boardRef.current;
    const col = board?.querySelector<HTMLElement>(`[data-phase="${phase}"]`);
    if (board && col) board.scrollTo({ left: col.offsetLeft - 2, behavior: "smooth" });
  };

  const vacancies = data?.vacancies ?? [];
  const total = rows.length;

  return (
    <div className="content">
      <PageHead
        title="Recruitment pipeline"
        sub={!canMove ? undefined : touch ? "Tap Move to change a stage." : "Drag a card to change its stage."}
        actions={
          <Link className="btn" to={vacancy ? `/candidates?vacancy=${vacancy}` : "/candidates"}>
            <LayoutList size={16} /> List view
          </Link>
        }
      />
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="pl-toolbar">
          <label className="sr-only" htmlFor="pl-vacancy">
            Vacancy
          </label>
          <select id="pl-vacancy" className="select" value={vacancy} onChange={(e) => setParams(e.target.value ? { vacancy: e.target.value } : {})}>
            <option value="">All vacancies</option>
            {vacancies.map((v) => (
              <option key={v.id} value={v.id}>
                {v.title}
                {v.status !== "open" ? ` (${v.status})` : ""} · {v.candidates}
              </option>
            ))}
          </select>
          <div className="search">
            <Search size={16} />
            <input className="input" placeholder="Find a candidate" aria-label="Find a candidate" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <span className="dim">{data ? `${total} candidate${total === 1 ? "" : "s"}` : ""}</span>
        </div>
      </div>

      {!data ? (
        pending
      ) : !data.candidates.length ? (
        <div className="card">
          <Empty icon={<KanbanSquare size={34} />} title={vacancy ? "No candidates for this vacancy yet" : "No candidates yet"}>
            <Link to="/candidates">Go to candidates</Link>
          </Empty>
        </div>
      ) : (
        <>
          <nav className="pl-jump" aria-label="Jump to a stage group">
            {PHASES.map((p) => (
              <button
                key={p.id}
                className={inView.includes(p.id) ? "in-view" : undefined}
                aria-current={inView[0] === p.id}
                onClick={() => jumpTo(p.id)}
                title={inView.includes(p.id) ? `${p.label} is on screen` : `Scroll to ${p.label}`}
              >
                {p.label} · {byPhase.get(p.id)?.length ?? 0}
              </button>
            ))}
          </nav>
          <div className="pl-board" ref={boardRef} onScroll={measure}>
            {PHASES.map((p) => {
              const all = byPhase.get(p.id) ?? [];
              const cap = COLUMN_CAP[p.id];
              const items = cap ? all.slice(0, cap) : all;
              return (
                <section
                  key={p.id}
                  data-phase={p.id}
                  className={`pl-col${over === p.id ? " drop" : ""}`}
                  aria-label={`${p.label}: ${all.length} candidate${all.length === 1 ? "" : "s"}`}
                  onDragOver={(e) => {
                    if (!canMove || dragId == null) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (over !== p.id) setOver(p.id);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    dropOn(p.id);
                  }}
                >
                  <div className="pl-col-head">
                    <h2>{p.label}</h2>
                    <span className="pl-count">{all.length}</span>
                  </div>
                  <div className="pl-cards">
                    {!items.length && <div className="pl-col-empty">{canMove ? "Nobody here. Drop a card to move it." : "Nobody here."}</div>}
                    {items.map((r) => (
                      <Card
                        key={r.id}
                        r={r}
                        canMove={canMove}
                        dragging={dragId === r.id}
                        onDragStart={() => setDragId(r.id)}
                        onDragEnd={() => {
                          setDragId(null);
                          setOver(null);
                        }}
                        onMove={() => setMoving({ c: { id: r.id, name: name(r), stage: r.stage } })}
                      />
                    ))}
                    {cap && all.length > cap && (
                      <Link className="pl-more" to={`/candidates?phase=${p.id}${vacancy ? `&vacancy=${vacancy}` : ""}`}>
                        {all.length - cap} more in the list view
                      </Link>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </>
      )}

      {hiring && <HireModal candidate={hiring} onClose={() => setHiring(null)} onHired={() => applyMove(hiring.id, "hired")} />}

      {moving && (
        <StageMoveModal
          candidate={moving.c}
          phase={moving.phase}
          onClose={() => setMoving(null)}
          onMoved={(stage) => {
            applyMove(moving.c.id, stage);
            setMoving(null);
          }}
        />
      )}
    </div>
  );
}

function Card({
  r,
  canMove,
  dragging,
  onDragStart,
  onDragEnd,
  onMove,
}: {
  r: CandidateRow;
  canMove: boolean;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMove: () => void;
}) {
  const pos = positionOf(r);
  const iv = r.last_interview;
  return (
    <article
      className={`pl-card${dragging ? " dragging" : ""}${r.overdue ? " overdue" : ""}`}
      draggable={canMove}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", String(r.id));
        e.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      aria-label={`${r.first_name} ${r.last_name}, ${stageLabel(r.stage)}`}
    >
      <div className="row-between" style={{ gap: 6, alignItems: "flex-start" }}>
        <Link className="pl-card-name" to={`/candidates/${r.id}`} draggable={false}>
          {r.first_name} {r.last_name}
        </Link>
        {r.is_demo && <SampleBadge />}
      </div>
      {pos && <div className="dim">{pos}</div>}
      <div className="pl-meta">
        <StageBadge stage={r.stage} />
        <DaysInStage days={r.days_in_stage} overdue={r.overdue} />
      </div>
      <CvFit cv={r.cv} compact />
      {r.last_result && (
        <div className="pl-meta">
          <span className="dim">Assessment</span> <ScoreBadge result={r.last_result} />
        </div>
      )}
      {iv?.status === "scheduled" && iv.scheduledAt && r.next.text !== "Hold the interview" && (
        <div className="dim">Interview {fmtWhen(iv.scheduledAt)}</div>
      )}
      <div className="pl-card-foot">
        <NextActionLine next={r.next} compact />
        {canMove && (
          <button className="btn btn-sm btn-ghost" onClick={onMove} aria-label={`Move ${r.first_name} ${r.last_name} to another stage`} title="Move to another stage">
            <MoveRight size={14} /> Move
          </button>
        )}
      </div>
    </article>
  );
}
