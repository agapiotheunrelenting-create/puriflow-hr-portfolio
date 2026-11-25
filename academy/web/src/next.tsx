// The one next step on a screen (the owner's reference, 12 Oct 2026: Sage's "what's next" panels): what it is, one
// clear button, and a quiet way back underneath.
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ArrowRight } from "lucide-react";

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="back-link">
      <ArrowLeft size={18} /> {children}
    </Link>
  );
}

export function NextCard({
  chip,
  title,
  meta,
  to,
  action,
  back,
}: {
  chip?: string;
  title: string;
  meta?: string;
  to: string;
  action: string;
  back?: { to: string; label: string };
}) {
  return (
    <section className="next-card fade-in" aria-label={chip ?? action}>
      {chip && <span className="chip">{chip}</span>}
      <h3>{title}</h3>
      {meta && <p className="small dim">{meta}</p>}
      <Link to={to} className="btn block">
        {action} <ArrowRight size={18} />
      </Link>
      {back && <BackLink to={back.to}>{back.label}</BackLink>}
    </section>
  );
}

/** The end of a lesson: the next one (`undefined` while it's being found), and the way back to the course. */
export function AfterLesson({ next, back }: { next: { id: string; title: string } | null | undefined; back: string }) {
  return (
    <div className="after-lesson">
      {next === undefined ? (
        <span className="btn block" aria-busy="true" style={{ opacity: 0.6 }}>
          …
        </span>
      ) : next ? (
        <>
          <p className="small mid">
            Up next: <b>{next.title}</b>
          </p>
          <Link to={`/lesson/${next.id}`} className="btn block">
            Next lesson <ArrowRight size={18} />
          </Link>
        </>
      ) : (
        <Link to="/learn" className="btn block">
          See your programme <ArrowRight size={18} />
        </Link>
      )}
      <BackLink to={back}>Back to the course</BackLink>
    </div>
  );
}
