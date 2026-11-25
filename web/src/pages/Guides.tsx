// The written guides (the owner's spec of 17 Oct 2026, §9–10): every area of Puriflow HR to read, in more detail than
// Elara's spoken tutorials, for people who'd rather not listen. Plain reading pages: one heading level, normal-sized
// text, numbered steps and the buttons' names in bold (not the Driver App's big headings and coloured bands).
import { Fragment, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowRight, Headphones } from "lucide-react";
import { GUIDES, guideById, guideFor, sectionsFor, type Guide, type GuideBlock } from "@shared/hr-guides";
import { slug } from "@shared/lesson-format";
import { useAuth } from "../auth";
import { useTutor } from "../components/elara/Tutor";
import { NoAccess, PageHead } from "../ui";
import "../styles/guides.css";

/** **bold** marks a button or field's name; nothing else is formatted. */
function Words({ s }: { s: string }) {
  const parts = s.split(/\*\*([^*]+)\*\*/g);
  return (
    <>
      {parts.map((part, i) => (i % 2 ? <b key={i}>{part}</b> : <Fragment key={i}>{part}</Fragment>))}
    </>
  );
}

function Block({ b }: { b: GuideBlock }): ReactNode {
  switch (b.t) {
    case "p":
      return (
        <p>
          <Words s={b.text} />
        </p>
      );
    case "steps":
      return (
        <ol className="guide-steps">
          {b.items.map((x, i) => (
            <li key={i}>
              <Words s={x} />
            </li>
          ))}
        </ol>
      );
    case "list":
      return (
        <ul className="guide-list">
          {b.items.map((x, i) => (
            <li key={i}>
              <Words s={x} />
            </li>
          ))}
        </ul>
      );
    case "buttons":
      return (
        <dl className="guide-buttons">
          {b.items.map(([name, does]) => (
            <Fragment key={name}>
              <dt>{name}</dt>
              <dd>
                <Words s={does} />
              </dd>
            </Fragment>
          ))}
        </dl>
      );
    case "note":
      return (
        <p className={`guide-note ${b.kind}`}>
          <span className="guide-note-kind">{b.kind === "tip" ? "Tip" : "Careful"}</span> <Words s={b.text} />
        </p>
      );
  }
}

const AREAS: Guide["area"][] = ["Start here", "Recruitment", "Assessments", "Team", "Settings & Elara"];

export function GuideIndex() {
  const { can } = useAuth();
  const mine = GUIDES.filter((g) => guideFor(g, can));
  return (
    <div className="content guide-page">
      <PageHead title="Guides" />
      <div className="guide-areas">
        {AREAS.filter((a) => mine.some((g) => g.area === a)).map((area) => (
          <section key={area}>
            <h2>{area}</h2>
            <ul className="guide-index">
              {mine
                .filter((g) => g.area === area)
                .map((g) => (
                  <li key={g.id}>
                    <Link to={`/help/${g.id}`}>{g.title}</Link>
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

export function GuidePage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const tutor = useTutor();
  const g = guideById(id);
  if (!g || !guideFor(g, can)) return <NoAccess />;
  const sections = sectionsFor(g, can);
  const screen = g.route === "/" ? "the Dashboard" : g.title;
  return (
    <article className="content guide-page" data-testid="guide">
      <PageHead title={g.title} />
      {sections.length > 2 && (
        <nav className="guide-toc" aria-label="On this page">
          {sections.map((s) => (
            <a key={s.heading} href={`#${slug(s.heading)}`}>
              {s.heading}
            </a>
          ))}
        </nav>
      )}
      {sections.map((s) => (
        <section key={s.heading} id={slug(s.heading)} className="guide-section">
          <h2>{s.heading}</h2>
          {s.blocks.map((b, i) => (
            <Block key={i} b={b} />
          ))}
        </section>
      ))}
      <div className="guide-foot">
        <Link className="btn" to={g.route}>
          Open {screen} <ArrowRight size={15} />
        </Link>
        <button type="button" className="btn btn-ghost" onClick={() => tutor.start(g.id)} data-testid="guide-listen">
          <Headphones size={15} /> Listen instead
        </button>
        <Link className="btn btn-ghost" to="/help">
          All guides
        </Link>
      </div>
    </article>
  );
}
