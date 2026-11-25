// One part of the path (Foundations, or a milestone's Compass / Ad-Min Log / Crisis Room / Proving Ground):
// its courses, each with numbered lessons, and where the learner is in each.
import { Link, useParams } from "react-router-dom";
import { CheckCircle2, ChevronRight, CircleDot, Clock, Hourglass, Lock } from "lucide-react";
import { sectionFromKey, type LessonCard } from "../api";
import { Alert, SECTION_ICONS, Spinner } from "../ui";
import { BackLink } from "../next";
import { UpNextCard, upNext, useTrack } from "./Home";

function LessonRow({ l, code, open, next, proving }: { l: LessonCard; code: string; open: boolean; next: boolean; proving: boolean }) {
  const body = (
    <>
      <span className={`lesson-no ${l.state}`}>{l.state === "completed" ? <CheckCircle2 size={18} /> : l.n}</span>
      <span className="grow">
        <b className="lesson-title">{l.title}</b>
        <span className="tiny dim row" style={{ gap: 10 }}>
          <span className="row" style={{ gap: 4 }}>
            <Clock size={13} /> {l.minutes} min
          </span>
          {l.state === "completed" && (
            <span style={{ color: "var(--leaf)", fontWeight: 650 }}>
              {proving ? "Signed off" : "Passed"}
              {l.score !== null ? ` · ${l.score}%` : ""}
            </span>
          )}
          {l.state === "waiting" && (
            <span className="row" style={{ gap: 4, color: "var(--amber)", fontWeight: 650 }}>
              <Hourglass size={12} /> Waiting for sign-off
            </span>
          )}
          {l.state === "started" && (
            <span className="row" style={{ gap: 4, color: "var(--brand)", fontWeight: 650 }}>
              <CircleDot size={12} /> In progress
            </span>
          )}
          {next && l.state === "new" && <span style={{ color: "var(--brand)", fontWeight: 650 }}>Up next</span>}
        </span>
      </span>
      {open ? <ChevronRight size={20} color="var(--text-dim)" /> : <Lock size={16} color="var(--text-dim)" />}
    </>
  );
  return open ? (
    <Link to={`/lesson/${l.id}`} className={`lesson-row${next ? " up-next" : ""}`} aria-label={`${code} lesson ${l.n}: ${l.title}`}>
      {body}
    </Link>
  ) : (
    <div className="lesson-row locked">{body}</div>
  );
}

export function Section() {
  const { key = "" } = useParams();
  const { map, error } = useTrack();
  if (error) return <Alert>{error}</Alert>;
  if (!map) return <Spinner />;
  const found = sectionFromKey(map, key);
  if (!found) return <Alert>That part of the path doesn't exist.</Alert>;
  const { section, where, theme, focus } = found;
  const Icon = SECTION_ICONS[section.key as keyof typeof SECTION_ICONS];
  const open = section.state === "open" || section.state === "done";
  const total = section.lessons.length;
  const passed = section.lessons.filter((l) => l.state === "completed").length;
  const provingPart = section.key === "proving-ground";
  // the button: this part's next lesson while it's open; once it's passed (or while it's locked), the path's next one
  const todo = section.lessons.filter((l) => l.state !== "waiting");
  const here = section.state === "open" ? (todo.find((l) => l.state === "started") ?? todo.find((l) => l.state !== "completed")) : undefined;
  const up = here ? { lesson: here, section, module: section.modules.find((m) => m.id === here.module) } : section.state === "coming" ? null : upNext(map);

  return (
    <div className="stack-lg fade-in">
      <BackLink to="/learn">Your programme</BackLink>
      <header className="section-hero">
        <span className="sec-ic">
          <Icon size={22} />
        </span>
        <div className="stack" style={{ gap: 4 }}>
          <span className="eyebrow">{section.key === "foundations" ? "Core curriculum · everyone" : where}</span>
          <h1>{section.key === "foundations" ? "Foundations" : `${section.label}: ${section.blurb}`}</h1>
          {theme ? <p className="mid">{focus || theme}</p> : null}
          {total > 0 && (
            <div className="bar-line" aria-label={`${passed} of ${total} ${provingPart ? "signed off" : "lessons passed"}`}>
              <div className="track">
                <i style={{ width: `${Math.round((100 * passed) / total)}%` }} />
              </div>
              <span className="tiny dim">
                {passed} of {total} {provingPart ? "signed off" : "lessons passed"}
              </span>
            </div>
          )}
        </div>
      </header>

      {section.state === "locked" && (
        <Alert kind="info">
          <Lock size={16} /> Opens once the earlier parts are passed.
        </Alert>
      )}
      {up && <UpNextCard up={up} chip={section.state === "done" ? "Passed · up next" : undefined} />}
      {section.state === "coming" && (
        <div className="card flat row">
          <Hourglass color="var(--text-dim)" />
          <p className="small mid">Coming soon.</p>
        </div>
      )}

      {section.modules.map((m) => {
        const done = m.lessons.filter((l) => l.state === "completed").length;
        return (
          <section key={m.id} className="course" aria-labelledby={`c-${m.id}`}>
            <header className="course-head">
              <span className="course-code">{m.code}</span>
              <div className="grow">
                <h2 id={`c-${m.id}`}>{m.title}</h2>
                <p className="small dim">{m.blurb}</p>
              </div>
              <span className={`chip ${done === m.lessons.length ? "leaf" : "dim"}`}>
                {done}/{m.lessons.length}
              </span>
            </header>
            <div className="lesson-list">
              {m.lessons.map((l) => (
                <LessonRow key={l.id} l={l} code={m.code} open={open} next={l.id === here?.id} proving={section.key === "proving-ground"} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
