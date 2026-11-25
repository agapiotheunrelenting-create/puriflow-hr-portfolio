// Search (owner, 18 Oct 2026): from any screen, find a lesson by what it teaches (the server searches the lesson text,
// never quiz answers), a course by its name, or something to read. A lesson opens at the heading that matched; one
// that isn't open yet says when it opens.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { BookOpen, ChevronRight, ExternalLink, Lock, Search as SearchIcon, X } from "lucide-react";
import { moduleById } from "@shared/academy-curriculum";
import { markWords, textMatches, type SearchHit } from "@shared/academy-search";
import { RESOURCES } from "@shared/academy-resources";
import { api, keyOf, type SectionView, type TrackMap } from "../api";
import { Alert, Spinner } from "../ui";
import { useTrack } from "./Home";

type Place = { title: string; minutes: number; course: string; where: string; open: boolean; done: boolean; opens: string | null };

/** Every lesson on the learner's path: where it sits, and when a closed one opens. */
function places(map: TrackMap): Map<string, Place> {
  const out = new Map<string, Place>();
  const add = (s: SectionView, where: string, opens: string | null) => {
    for (const m of s.modules)
      for (const l of m.lessons)
        out.set(l.id, { title: l.title, minutes: l.minutes, course: `${m.code} ${m.title}`, where, open: s.state === "open" || s.state === "done", done: l.state === "completed", opens });
  };
  add(map.foundations, "Foundations", null);
  for (const m of map.milestones)
    m.sections.forEach((s, i) => {
      const allShut = m.sections.every((x) => x.state === "locked" || x.state === "coming");
      const opens = s.state !== "locked" ? null : allShut ? (m.n === 1 ? "Opens after the Foundations" : `Opens after milestone ${m.n - 1}`) : `Opens after ${m.sections[i - 1]?.label ?? "the part before"}`;
      add(s, `Milestone ${m.n} · ${s.label}`, opens);
    });
  return out;
}

/** The words they typed (and their other forms), marked where they appear. */
function Marked({ text, words }: { text: string; words: string[] }) {
  const re = useMemo(() => {
    const parts = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((a, b) => b.length - a.length);
    return parts.length ? new RegExp(`\\b(${parts.join("|")})\\w*`, "gi") : null;
  }, [words.join("|")]);
  if (!re) return <>{text}</>;
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    out.push(<mark key={m.index}>{m[0]}</mark>);
    last = m.index! + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

/** The results for what they typed: lessons (from the server), then courses and reading (searched here). */
export function SearchResults({ q, map }: { q: string; map: TrackMap }) {
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [error, setError] = useState("");
  const query = q.trim();
  useEffect(() => {
    setError("");
    if (!query) return setHits([]);
    let live = true;
    const t = window.setTimeout(() => {
      api
        .get<{ hits: SearchHit[] }>(`/api/search?q=${encodeURIComponent(query)}`)
        .then((r) => live && setHits(r.hits))
        .catch((e) => live && setError((e as Error).message));
    }, 220);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [query]);

  const where = useMemo(() => places(map), [map]);
  const words = useMemo(() => markWords(query), [query]);
  const courses = useMemo(() => {
    if (!query) return [];
    const list: { id: string; code: string; title: string; where: string; to: string | null; opens: string | null }[] = [];
    const add = (s: SectionView, label: string, to: string, opens: string | null) => {
      for (const m of s.modules) {
        const def = moduleById(m.id);
        if (textMatches(`${m.code} ${m.title} ${def?.blurb ?? ""}`, query))
          list.push({ id: m.id, code: m.code, title: m.title, where: label, to: s.state === "open" || s.state === "done" ? to : null, opens });
      }
    };
    add(map.foundations, "Foundations", "/learn/foundations", null);
    for (const m of map.milestones) for (const s of m.sections) add(s, `Milestone ${m.n} · ${s.label}`, `/learn/${keyOf(m.n, s.key)}`, s.state === "locked" ? "Not open yet" : null);
    return list.slice(0, 6);
  }, [map, query]);
  const reading = useMemo(() => (query ? RESOURCES.filter((r) => textMatches(`${r.title} ${r.source} ${r.note ?? ""}`, query)).slice(0, 5) : []), [query]);

  if (!query) return null;
  if (error) return <Alert>{error}</Alert>;
  if (!hits) return <Spinner />;
  // what they can open now first, then what's still ahead (each best match first)
  const found = hits.flatMap((h) => {
    const p = where.get(h.lessonId);
    return p ? [{ h, p }] : [];
  });
  const lessons = [...found.filter((x) => x.p.open), ...found.filter((x) => !x.p.open)];
  if (!lessons.length && !courses.length && !reading.length)
    return (
      <section className="card flat" aria-live="polite">
        <p className="small dim">Nothing matches "{query}".</p>
      </section>
    );

  return (
    <div className="stack search-results" aria-live="polite">
      {lessons.length > 0 && (
        <section className="card flat">
          <h3 className="results-head">Lessons</h3>
          <div className="lesson-list">
            {lessons.map(({ h, p }) => {
              const body = (
                <span className="grow">
                  <b className="lesson-title">
                    <Marked text={p.title} words={words} />
                  </b>
                  <span className="tiny dim">
                    {p.course} · {p.where}
                    {h.heading ? ` · ${h.heading}` : ""}
                  </span>
                  {h.snippet && (
                    <span className="hit-snippet">
                      <Marked text={h.snippet} words={words} />
                    </span>
                  )}
                  {p.opens && <span className="tiny dim">{p.opens}</span>}
                </span>
              );
              return p.open ? (
                <Link key={h.lessonId} to={`/lesson/${h.lessonId}${h.anchor ? `#${h.anchor}` : ""}`} className="lesson-row">
                  {body}
                  <ChevronRight size={20} color="var(--text-dim)" />
                </Link>
              ) : (
                <div key={h.lessonId} className="lesson-row locked">
                  {body}
                  <Lock size={16} color="var(--text-dim)" />
                </div>
              );
            })}
          </div>
        </section>
      )}
      {courses.length > 0 && (
        <section className="card flat">
          <h3 className="results-head">Courses</h3>
          <div className="lesson-list">
            {courses.map((c) => {
              const body = (
                <span className="grow">
                  <b className="lesson-title">
                    <span className="course-code">{c.code}</span> <Marked text={c.title} words={words} />
                  </b>
                  <span className="tiny dim">
                    {c.where}
                    {c.opens ? ` · ${c.opens}` : ""}
                  </span>
                </span>
              );
              return c.to ? (
                <Link key={`${c.id}-${c.where}`} to={c.to} className="lesson-row">
                  <BookOpen size={18} color="var(--brand)" />
                  {body}
                  <ChevronRight size={20} color="var(--text-dim)" />
                </Link>
              ) : (
                <div key={`${c.id}-${c.where}`} className="lesson-row locked">
                  <BookOpen size={18} color="var(--text-dim)" />
                  {body}
                  <Lock size={16} color="var(--text-dim)" />
                </div>
              );
            })}
          </div>
        </section>
      )}
      {reading.length > 0 && (
        <section className="card flat">
          <h3 className="results-head">Read more</h3>
          <div className="lesson-list">
            {reading.map((r) => (
              <a key={r.id} href={r.url} target="_blank" rel="noreferrer" className="lesson-row">
                <span className="grow">
                  <b className="lesson-title">
                    <Marked text={r.title} words={words} />
                  </b>
                  <span className="tiny dim">{r.source}</span>
                </span>
                <ExternalLink size={16} color="var(--text-dim)" />
              </a>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/** The search box: what they type stays in the address, so Back returns to the same results. */
export function SearchBox({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  return (
    <div className="search">
      <SearchIcon size={18} aria-hidden="true" />
      <input ref={ref} className="input" type="search" enterKeyHint="search" placeholder="Search lessons and courses" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Search lessons and courses" />
      {value && (
        <button className="icon-btn" onClick={() => onChange("")} aria-label="Clear">
          <X size={18} />
        </button>
      )}
    </div>
  );
}

export function Search() {
  const { map, error } = useTrack();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const set = (v: string) => setParams(v ? { q: v } : {}, { replace: true });
  if (error) return <Alert>{error}</Alert>;
  if (!map) return <Spinner />;
  return (
    <div className="stack-lg fade-in">
      <SearchBox value={q} onChange={set} autoFocus />
      <SearchResults q={q} map={map} />
    </div>
  );
}
