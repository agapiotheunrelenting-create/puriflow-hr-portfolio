// The lesson reading layout, shared by learners and the owner's review: a slim bar with the way back, reading
// progress and contents; the lesson's title, aims and length; the content; its sources. Phone first: one column,
// contents in a sheet. On a wide screen the contents sit beside the text and follow you down the page.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, BookOpen, Clock, ExternalLink, FileText, ListTree, Target, Type, X } from "lucide-react";
import { outline, type Block, type Media, type Source } from "@shared/lesson-format";
import { resourceById, type Resource } from "@shared/academy-resources";
import { ResourceItem } from "../pages/Resources";
import { Blocks } from "./Blocks";

export type ReaderLesson = {
  id: string;
  title: string;
  summary: string;
  minutes: number;
  objectives: string[];
  sources: Source[];
  blocks: Block[];
  /** a photo at the top of the lesson */
  cover?: Media | null;
  /** Resources ids for "Read more" */
  read?: string[];
  module: { id: string; code: string; title: string } | null;
  where: string;
  n?: number;
  of?: number;
  quizCount: number;
};

const SIZES = [16, 17, 18.5, 20.5];
const SIZE_KEY = "pa:text-size";

function readSize() {
  try {
    const v = Number(localStorage.getItem(SIZE_KEY));
    return Number.isInteger(v) && v >= 0 && v < SIZES.length ? v : 1;
  } catch {
    return 1;
  }
}

const SOURCE_LABEL: Record<Source["kind"], string> = { OWN: "Puriflow document", PKG: "Academy package", LIVE: "Checked in the app", REF: "Reference" };

function useActiveHeading(ids: string[]) {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    if (!ids.length || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (vis[0]) setActive(vis[0].target.id);
      },
      { rootMargin: "-72px 0px -65% 0px" },
    );
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) obs.observe(el);
    });
    return () => obs.disconnect();
  }, [ids.join("|")]);
  return active;
}

function useScrollProgress() {
  const [p, setP] = useState(0);
  useEffect(() => {
    let raf = 0;
    const on = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const h = document.documentElement.scrollHeight - window.innerHeight;
        setP(h > 0 ? Math.min(1, Math.max(0, window.scrollY / h)) : 1);
      });
    };
    on();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      cancelAnimationFrame(raf);
    };
  }, []);
  return p;
}

export const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

export function Reader({
  lesson,
  back,
  badge,
  resumeId,
  onActive,
  children,
}: {
  lesson: ReaderLesson;
  back: { to: string; label: string };
  badge?: ReactNode;
  /** A heading to offer "continue from" (where the learner was last time). */
  resumeId?: string | null;
  onActive?: (id: string) => void;
  children?: ReactNode;
}) {
  const toc = useMemo(() => outline(lesson.blocks).filter((h) => h.level === 2), [lesson.blocks]);
  const ids = useMemo(() => toc.map((t) => t.id), [toc]);
  const active = useActiveHeading(ids);
  const progress = useScrollProgress();
  const [size, setSize] = useState(readSize);
  const [sheet, setSheet] = useState(false);
  // opened from a search result at a heading: go straight there (and don't offer "continue from" as well)
  const [target] = useState(() => (typeof window !== "undefined" ? decodeURIComponent(window.location.hash.slice(1)) : ""));
  const [resume, setResume] = useState(target ? null : (resumeId ?? null));
  const firstActive = useRef(true);
  useEffect(() => {
    if (!target) return;
    const t = window.setTimeout(() => jump(target), 250);
    return () => window.clearTimeout(t);
  }, [target]);

  useEffect(() => {
    try {
      localStorage.setItem(SIZE_KEY, String(size));
    } catch {
      /* private mode */
    }
  }, [size]);
  useEffect(() => {
    if (!active) return;
    if (firstActive.current) {
      firstActive.current = false;
      return;
    }
    onActive?.(active);
  }, [active]);

  const resumeTitle = resume ? toc.find((t) => t.id === resume)?.text : null;
  const sources = lesson.sources;
  const more = (lesson.read ?? []).map(resourceById).filter((r): r is Resource => !!r);

  const contents = (
    <nav className="toc" aria-label="On this page">
      <p className="toc-title">On this page</p>
      <ol>
        {toc.map((t) => (
          <li key={t.id}>
            <a
              href={`#${t.id}`}
              className={active === t.id ? "on" : ""}
              aria-current={active === t.id ? "location" : undefined}
              onClick={(e) => {
                e.preventDefault();
                setSheet(false);
                jump(t.id);
              }}
            >
              {t.text}
            </a>
          </li>
        ))}
        {lesson.quizCount > 0 && (
          <li>
            <a
              href="#check-your-understanding"
              onClick={(e) => {
                e.preventDefault();
                setSheet(false);
                jump("check-your-understanding");
              }}
            >
              Check your understanding
            </a>
          </li>
        )}
      </ol>
    </nav>
  );

  return (
    <div className="reader" style={{ ["--read" as string]: `${SIZES[size]}px` }}>
      <header className="read-bar">
        <Link to={back.to} className="read-back" aria-label={back.label}>
          <ArrowLeft size={20} />
          <span className="hide-sm">{back.label}</span>
        </Link>
        <div className="read-where grow">
          <span className="tiny dim">{lesson.module ? `${lesson.module.code} · ${lesson.module.title}` : lesson.where}</span>
          {lesson.n && lesson.of ? (
            <span className="tiny">
              Lesson {lesson.n} of {lesson.of}
            </span>
          ) : null}
        </div>
        <button className="icon-btn" onClick={() => setSize((s) => (s + 1) % SIZES.length)} aria-label={`Text size ${size + 1} of ${SIZES.length}`} title="Text size">
          <Type size={19} />
        </button>
        <button className="icon-btn toc-btn" onClick={() => setSheet(true)} aria-label="Contents" title="Contents">
          <ListTree size={20} />
        </button>
        <div className="read-progress" aria-hidden="true">
          <i style={{ transform: `scaleX(${progress})` }} />
        </div>
      </header>

      <div className="read-layout">
        <article className="read-main">
          <header className="read-hero">
            {lesson.cover && <img className="read-cover" src={lesson.cover.src} alt={lesson.cover.alt} decoding="async" />}
            <div className="row wrap" style={{ gap: 6 }}>
              <span className="chip">{lesson.where}</span>
              {badge}
            </div>
            <h1>{lesson.title}</h1>
            <p className="read-summary">{lesson.summary}</p>
            <div className="read-meta">
              <span>
                <Clock size={15} /> {lesson.minutes} min read
              </span>
              <span>
                <BookOpen size={15} /> {toc.length} sections
              </span>
              {lesson.quizCount > 0 && (
                <span>
                  <Target size={15} /> {lesson.quizCount} questions at the end
                </span>
              )}
            </div>
          </header>

          {resume && resumeTitle && (
            <div className="resume">
              <span className="grow small">
                Continue from <b>{resumeTitle}</b>?
              </span>
              <button
                className="btn sm"
                onClick={() => {
                  jump(resume);
                  setResume(null);
                }}
              >
                Continue
              </button>
              <button className="icon-btn" onClick={() => setResume(null)} aria-label="Start from the top">
                <X size={18} />
              </button>
            </div>
          )}

          <section className="aims" aria-label="What you'll learn">
            <h2>By the end of this lesson you can</h2>
            <ul>
              {lesson.objectives.map((o, i) => (
                <li key={i}>{o}</li>
              ))}
            </ul>
          </section>

          <div className="lesson-body">
            <Blocks blocks={lesson.blocks} />
          </div>

          {children}

          {more.length > 0 && (
            <section className="read-more stack" aria-labelledby="read-more">
              <h2 id="read-more">Read more</h2>
              {more.map((r) => (
                <ResourceItem key={r.id} r={r} />
              ))}
            </section>
          )}

          {sources.length > 0 && (
            <details className="sources">
              <summary>
                <FileText size={17} /> Sources ({sources.length})
              </summary>
              <ul>
                {sources.map((s, i) => (
                  <li key={i}>
                    <span className="chip dim">{SOURCE_LABEL[s.kind]}</span>
                    <span>
                      {s.url ? (
                        <a href={s.url} target="_blank" rel="noopener noreferrer">
                          {s.text} <ExternalLink size={13} style={{ verticalAlign: -2 }} />
                        </a>
                      ) : (
                        s.text
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </article>
        <aside className="read-aside">{contents}</aside>
      </div>

      {sheet && (
        <div className="sheet-back" onClick={(e) => e.target === e.currentTarget && setSheet(false)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="Contents">
            <div className="spread">
              <h2>Contents</h2>
              <button className="btn quiet" onClick={() => setSheet(false)} aria-label="Close">
                <X size={20} />
              </button>
            </div>
            {contents}
          </div>
        </div>
      )}
    </div>
  );
}
