// The bar across the top of every screen, as in Puriflow Ops (the owner, 14 Oct 2026): the menu button where the
// sidebar folds away, "Find a candidate or employee", Ask Elara, and room for the team chat.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { IdCard, Menu, PanelLeftOpen, RefreshCw, Search, User, X } from "lucide-react";
import { stageLabel } from "@shared/stages";
import { newVersionOut, reloadForUpdate } from "@shared/web/page-session";
import { APP_NAME } from "../update";
import { api } from "../api";
import { useAuth } from "../auth";
import { ElaraCrystal } from "@shared/web/elara/Crystal";

type Hit = { kind: "candidate" | "employee"; id: number; name: string; sub: string; to: string; sample: boolean };
type Results = {
  candidates: { id: number; first_name: string; last_name: string; stage: string; archived: boolean; is_demo: boolean; position: string | null }[];
  employees: { id: number; first_name: string; last_name: string; employee_no: string | null; job_title: string | null; status: string; is_demo: boolean }[];
};

/** Opens Elara's panel from anywhere (she listens for it). */
export const askElara = () => window.dispatchEvent(new Event("hr:ask-elara"));

export function AppBar({ onMenu, extra }: { onMenu: () => void; extra?: ReactNode }) {
  const { can } = useAuth();
  const findsCandidates = can("recruit") || can("assess") || can("interview");
  const findsEmployees = can("team");
  const narrow = useNarrow();
  const placeholder = narrow ? "Search" : findsCandidates && findsEmployees ? "Find a candidate or employee" : findsEmployees ? "Find an employee" : "Find a candidate";
  return (
    <div className="topbar appbar no-print">
      <button className="icon-btn burger" onClick={onMenu} aria-label="Open menu">
        <Menu size={20} />
      </button>
      <button className="icon-btn rail-toggle" onClick={onMenu} aria-label="Expand menu">
        <PanelLeftOpen size={20} />
      </button>
      <div className="bar-brand">
        <img src="/icons/icon-96.png" alt="" />
        <span>Puriflow HR</span>
      </div>
      {(findsCandidates || findsEmployees) && <Finder placeholder={placeholder} />}
      <div className="appbar-actions">
        <ReloadButton />
        <button className="btn appbar-elara" onClick={askElara} data-testid="ask-elara" title="Ask Elara">
          <ElaraCrystal size={26} still />
          <span className="appbar-elara-label">Ask Elara</span>
        </button>
        {extra}
      </div>
    </div>
  );
}

/**
 * Reload (the owner, 14 Oct 2026): the latest release and everyone's latest changes, without signing out. A browser
 * refresh still signs out, as in Puriflow Ops; this is the app's own reload (shared/web/page-session.ts). A dot shows
 * when a new release is out.
 */
function ReloadButton() {
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    let alive = true;
    const look = () => void newVersionOut().then((out) => alive && setFresh(out));
    const timer = setInterval(look, 5 * 60_000);
    const onVisible = () => !document.hidden && look();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const label = fresh ? "Reload: a new version is ready" : "Reload";
  return (
    <button type="button" className={`icon-btn reload-btn${fresh ? " fresh" : ""}`} onClick={() => reloadForUpdate(APP_NAME, true)} aria-label={label} title={label} data-testid="reload">
      <RefreshCw size={18} aria-hidden="true" />
      {fresh && <span className="reload-dot" aria-hidden="true" />}
    </button>
  );
}

/** A phone-width screen, followed as it turns or resizes. */
function useNarrow() {
  const query = "(max-width: 760px)";
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}

function Finder({ placeholder }: { placeholder: string }) {
  const nav = useNavigate();
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    const t = term.trim();
    if (t.length < 2) {
      setHits(null);
      return;
    }
    const n = ++seq.current;
    const timer = setTimeout(() => {
      api
        .get<Results>(`/api/search?q=${encodeURIComponent(t)}`)
        .then((r) => {
          if (n !== seq.current) return;
          setHits([
            ...r.candidates.map((c) => ({
              kind: "candidate" as const,
              id: c.id,
              name: `${c.first_name} ${c.last_name}`,
              sub: [c.position, c.archived ? "Archived" : stageLabel(c.stage)].filter(Boolean).join(" · "),
              to: `/candidates/${c.id}`,
              sample: c.is_demo,
            })),
            ...r.employees.map((e) => ({
              kind: "employee" as const,
              id: e.id,
              name: `${e.first_name} ${e.last_name}`,
              sub: [e.job_title, e.employee_no, e.status === "left" ? "Left" : e.status === "notice" ? "On notice" : null].filter(Boolean).join(" · "),
              to: `/team/${e.id}`,
              sample: e.is_demo,
            })),
          ]);
          setActive(0);
          setOpen(true);
        })
        .catch(() => n === seq.current && setHits([]));
    }, 180);
    return () => clearTimeout(timer);
  }, [term]);

  // a click anywhere else closes the list
  useEffect(() => {
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, []);

  const go = (h: Hit) => {
    nav(h.to);
    setTerm("");
    setHits(null);
    setOpen(false);
    input.current?.blur();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!hits?.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (a + 1) % hits.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a - 1 + hits.length) % hits.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(hits[active]);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  const showList = open && hits !== null && term.trim().length >= 2;
  return (
    <div className="finder" ref={box}>
      <Search size={16} className="finder-ic" aria-hidden="true" />
      <input
        ref={input}
        className="input"
        type="search"
        placeholder={placeholder}
        aria-label={placeholder}
        value={term}
        onChange={(e) => setTerm(e.target.value)}
        onFocus={() => hits && setOpen(true)}
        onKeyDown={onKey}
        role="combobox"
        aria-expanded={showList}
        aria-controls="finder-list"
        aria-autocomplete="list"
        aria-activedescendant={showList && hits?.length ? `finder-hit-${active}` : undefined}
        data-testid="finder"
      />
      {term && (
        <button className="finder-clear" onClick={() => (setTerm(""), input.current?.focus())} aria-label="Clear">
          <X size={14} />
        </button>
      )}
      {showList && (
        <div className="finder-list" id="finder-list" role="listbox">
          {!hits!.length ? (
            <div className="finder-none">No one found</div>
          ) : (
            hits!.map((h, i) => (
              <button
                key={`${h.kind}-${h.id}`}
                id={`finder-hit-${i}`}
                role="option"
                aria-selected={i === active}
                className="finder-hit"
                onMouseEnter={() => setActive(i)}
                onClick={() => go(h)}
              >
                {h.kind === "candidate" ? <User size={16} aria-hidden="true" /> : <IdCard size={16} aria-hidden="true" />}
                <span className="finder-text">
                  <b>{h.name}</b>
                  <span>{h.kind === "candidate" ? "Candidate" : "Employee"}{h.sub ? ` · ${h.sub}` : ""}{h.sample ? " · Sample" : ""}</span>
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
