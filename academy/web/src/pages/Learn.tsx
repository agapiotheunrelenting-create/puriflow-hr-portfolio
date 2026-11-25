// The learner's programme: the core curriculum (Foundations) first, then four milestones, each in four parts.
// Every course and lesson is reachable in two taps, and a search finds a lesson by what it teaches.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Check, ChevronRight, Clock, Hourglass, Lock } from "lucide-react";
import { keyOf, type SectionView, type TrackMap } from "../api";
import { Alert, SECTION_ICONS, Spinner } from "../ui";
import { UpNextCard, upNext, useTrack } from "./Home";
import { reducedMotion } from "../elara";
import { SearchBox, SearchResults } from "./Search";

const STATE_TEXT: Record<SectionView["state"], string> = { coming: "Being written", locked: "Locked", open: "Open", done: "Passed" };

function SectionTile({ s, to }: { s: SectionView; to: string }) {
  const Icon = SECTION_ICONS[s.key as keyof typeof SECTION_ICONS];
  const clickable = s.state === "open" || s.state === "done";
  const passed = s.lessons.filter((l) => l.state === "completed").length;
  const body = (
    <>
      <span className="ic">
        <Icon size={19} />
      </span>
      <b>{s.label}</b>
      <span className="st">
        {s.state === "done" ? <Check size={13} /> : s.state === "locked" ? <Lock size={13} /> : s.state === "coming" ? <Hourglass size={13} /> : null}
        {s.lessons.length > 0 && s.state === "open" ? `${passed} of ${s.lessons.length} lessons` : STATE_TEXT[s.state]}
      </span>
    </>
  );
  return clickable ? (
    <Link className={`sec ${s.state}`} to={to}>
      {body}
    </Link>
  ) : (
    <div className={`sec ${s.state}`} aria-label={`${s.label}: ${STATE_TEXT[s.state]}`}>
      {body}
    </div>
  );
}

type Hit = { id: string; title: string; minutes: number; where: string; course: string; open: boolean; done: boolean };

function allLessons(map: TrackMap): Hit[] {
  const parts = [
    { s: map.foundations, where: "Foundations" },
    ...map.milestones.flatMap((m) => m.sections.map((s) => ({ s, where: `Milestone ${m.n} · ${s.label}` }))),
  ];
  return parts.flatMap(({ s, where }) =>
    s.modules.flatMap((m) =>
      m.lessons.map((l) => ({ id: l.id, title: l.title, minutes: l.minutes, where, course: `${m.code} ${m.title}`, open: s.state === "open" || s.state === "done", done: l.state === "completed" })),
    ),
  );
}

/** Light that plays over a milestone's banner (Technology look) when you arrive at it: the owner's brief, 18 Oct 2026
 *  (milestones 1 and 2), carried the same way to 3 and 4. */
function MilestoneFx({ n }: { n: number }) {
  if (n === 1)
    return (
      <span className="ms-fx fx-spark" aria-hidden="true">
        <i className="glow" />
        <i className="ripple" />
      </span>
    );
  if (n === 2)
    return (
      <span className="ms-fx fx-gateway" aria-hidden="true">
        <svg viewBox="0 0 1536 510" preserveAspectRatio="none">
          <ellipse className="glint" cx="1129" cy="194" rx="226" ry="163" pathLength="100" />
        </svg>
        <i className="sun" />
      </span>
    );
  if (n === 3)
    return (
      <span className="ms-fx fx-flow" aria-hidden="true">
        <i className="pulse-run" />
      </span>
    );
  if (n === 4)
    return (
      <span className="ms-fx fx-summit" aria-hidden="true">
        <i className="sun" />
      </span>
    );
  return null;
}

export function Learn() {
  const { map, error } = useTrack();
  const [query, setQuery] = useState("");
  // a milestone tapped on Home: scroll to it, and let its banner light up once
  const { hash, key } = useLocation();
  const [arrived, setArrived] = useState<number | null>(null);
  // once per arrival: the map can load twice (what was cached, then fresh) and mustn't scroll or light up again
  const handled = useRef("");
  useEffect(() => {
    const n = /^#m([1-4])$/.exec(hash)?.[1];
    if (!map || !n || handled.current === key) return;
    handled.current = key;
    document.getElementById(`m${n}`)?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
    setArrived(Number(n));
    window.setTimeout(() => setArrived(null), 2200);
  }, [map, hash, key]);
  const lessons = useMemo(() => (map ? allLessons(map) : []), [map]);

  if (error) return <Alert>{error}</Alert>;
  if (!map) return <Spinner />;
  const f = map.foundations;
  const passed = lessons.filter((l) => l.done).length;
  const up = upNext(map);

  return (
    <div className="stack-lg fade-in">
      <header className="stack" style={{ gap: 4 }}>
        <span className="eyebrow">Your programme</span>
        <h1>{map.track.title}</h1>
        <p className="mid">{map.track.short}</p>
        {lessons.length > 0 && (
          <p className="small dim">
            {passed} of {lessons.length} lessons passed
          </p>
        )}
      </header>

      {lessons.length > 0 && <SearchBox value={query} onChange={setQuery} />}

      {query.trim() ? (
        <SearchResults q={query} map={map} />
      ) : (
        <>
          {up && <UpNextCard up={up} />}
          <section className="milestone">
            <div className="milestone-head">
              <div className="milestone-no" style={{ background: "var(--leaf-soft)", color: "var(--leaf)" }}>
                0
              </div>
              <div>
                <h2 style={{ fontSize: 18 }}>Foundations: the core curriculum</h2>
              </div>
            </div>
            {f.modules.length ? (
              <Link to="/learn/foundations" className="card flat tap core">
                {f.modules.map((m) => {
                  const done = m.lessons.filter((l) => l.state === "completed").length;
                  return (
                    <div key={m.id} className="core-row">
                      <span className="course-code">{m.code}</span>
                      <span className="grow">
                        <b>{m.title}</b>
                        <span className="tiny dim row" style={{ gap: 4 }}>
                          <Clock size={12} /> {m.lessons.reduce((a, l) => a + l.minutes, 0)} min · {m.lessons.length} lesson{m.lessons.length === 1 ? "" : "s"}
                        </span>
                      </span>
                      <span className={`chip ${done === m.lessons.length ? "leaf" : "dim"}`}>
                        {done}/{m.lessons.length}
                      </span>
                    </div>
                  );
                })}
                <span className="core-cta">
                  {f.state === "done" ? "Review the Foundations" : "Open the Foundations"} <ChevronRight size={18} />
                </span>
              </Link>
            ) : (
              <div className="sections" style={{ gridTemplateColumns: "1fr" }}>
                <SectionTile s={f} to="/learn/foundations" />
              </div>
            )}
          </section>

          {map.milestones.map((m) => (
            <section className="milestone" key={m.n} id={`m${m.n}`} style={{ scrollMarginTop: 80 }}>
              <div className="path-line" aria-hidden="true" />
              <div className={`milestone-head ${arrived === m.n ? "arrive" : ""}`} data-n={m.n}>
                <MilestoneFx n={m.n} />
                <div className="milestone-no">{m.n}</div>
                <div>
                  <h2 style={{ fontSize: 18 }}>
                    Milestone {m.n}: {m.theme}
                  </h2>
                  <p className="small dim">{m.focus}</p>
                </div>
              </div>
              <div className="sections">
                {m.sections.map((s) => (
                  <SectionTile key={s.key} s={s} to={`/learn/${keyOf(m.n, s.key)}`} />
                ))}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
