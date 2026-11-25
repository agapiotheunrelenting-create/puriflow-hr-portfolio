// A lesson, for a learner: read it, try the quick checks, then pass the questions at the end. A Proving Ground task
// ends instead with asking a manager to sign it off (they watch it done at work, and sign off in HR).
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, CheckCircle2, Lock, Trophy } from "lucide-react";
import { api, ApiError, errorText, type Lesson as LessonT, type LessonProgress, type ProvingView } from "../api";
import { Alert, Spinner } from "../ui";
import { Reader } from "../lesson/Reader";
import { Quiz } from "../lesson/Quiz";
import { AfterLesson } from "../next";
import { loadTrack, upNext } from "./Home";

const posKey = (id: string) => `pa:pos:${id}`;
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string | null) => {
    try {
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
};

export function Lesson() {
  const { id = "" } = useParams();
  const [data, setData] = useState<{ lesson: LessonT; progress: LessonProgress } | null>(null);
  const [error, setError] = useState<{ status: number; text: string } | null>(null);
  const [done, setDone] = useState<{ score: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  // the last lesson of a part: what's next on the path once it's passed (undefined while it's being found)
  const [onward, setOnward] = useState<{ id: string; title: string } | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    setDone(null);
    setOnward(undefined);
    api
      .get<{ lesson: LessonT; progress: LessonProgress }>(`/api/learn/lesson/${id}`)
      .then((d) => {
        if (!live) return;
        setData(d);
        if (d.progress?.state === "completed") setDone({ score: d.progress.score });
        api.post(`/api/learn/lesson/${id}/open`).catch(() => {});
      })
      .catch((e) => live && setError({ status: e instanceof ApiError ? e.status : 0, text: errorText(e) }));
    window.scrollTo(0, 0);
    return () => {
      live = false;
    };
  }, [id]);

  // waiting for a manager's sign-off: look again whenever the learner comes back to the app
  const waiting = data?.lesson.proving?.state === "requested";
  useEffect(() => {
    if (!waiting) return;
    const look = () => {
      if (document.visibilityState !== "visible") return;
      api
        .get<{ lesson: LessonT; progress: LessonProgress }>(`/api/learn/lesson/${id}`)
        .then((d) => {
          setData(d);
          if (d.progress?.state === "completed") setDone({ score: d.progress.score });
        })
        .catch(() => {});
    };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [waiting, id]);

  // passed: the path is fetched again (Home and Learn then show it), and gives the next lesson after this part
  const passed = !!done;
  const lessonId = data?.lesson.id;
  useEffect(() => {
    if (!passed || !lessonId) return;
    let live = true;
    loadTrack().then(
      (m) => {
        const u = upNext(m, lessonId);
        if (live) setOnward(u ? { id: u.lesson.id, title: u.lesson.title } : null);
      },
      () => live && setOnward(null),
    );
    return () => {
      live = false;
    };
  }, [passed, lessonId]);

  if (error)
    return (
      <div className="reader-msg">
        <Link to="/learn" className="back-link">
          <ArrowLeft size={18} /> Learn
        </Link>
        <div className="card stack" style={{ marginTop: 10 }}>
          {error.status === 403 ? <Lock color="var(--text-dim)" /> : null}
          <Alert kind={error.status === 403 ? "info" : "bad"}>{error.text}</Alert>
        </div>
      </div>
    );
  if (!data) return <Spinner />;

  const { lesson, progress } = data;
  const back = { to: `/learn/${lesson.sectionKey}`, label: lesson.module?.title ?? lesson.where };
  const next = lesson.next ?? onward;

  async function complete() {
    setBusy(true);
    try {
      await api.post(`/api/learn/lesson/${lesson.id}/complete`, { version: lesson.version });
      setDone({ score: null });
      store.set(posKey(lesson.id), null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Reader
      lesson={{ ...lesson, quizCount: lesson.quiz.length }}
      back={back}
      badge={
        done ? (
          <span className="chip leaf">
            <CheckCircle2 size={14} /> {lesson.proving ? "Signed off" : "Passed"}
            {done.score !== null ? ` · ${done.score}%` : ""}
          </span>
        ) : null
      }
      resumeId={done ? null : store.get(posKey(lesson.id))}
      onActive={(h) => !done && store.set(posKey(lesson.id), h)}
    >
      {lesson.proving ? (
        <Proving lesson={lesson} view={lesson.proving} next={next} back={back.to} onChange={(proving) => setData({ ...data, lesson: { ...lesson, proving } })} />
      ) : lesson.quiz.length > 0 ? (
        <Quiz
          lessonId={lesson.id}
          version={lesson.version}
          quiz={lesson.quiz}
          passedBefore={progress?.state === "completed" ? (progress.score ?? 100) : null}
          next={next}
          sectionLink={back.to}
          onPassed={(score) => {
            setDone({ score });
            store.set(posKey(lesson.id), null);
          }}
        />
      ) : (
        <section className="quiz" id="check-your-understanding">
          <div className="quiz-card">
            {done ? (
              <>
                <h2>Lesson complete</h2>
                <AfterLesson next={next} back={back.to} />
              </>
            ) : (
              <>
                <h2>Finished reading?</h2>
                <button className="btn block" onClick={complete} disabled={busy}>
                  Mark as complete
                </button>
              </>
            )}
          </div>
        </section>
      )}
      <nav className="lesson-nav" aria-label="Lessons">
        {lesson.prev ? (
          <Link to={`/lesson/${lesson.prev.id}`} className="lesson-nav-item">
            <span className="tiny dim">Previous</span>
            <b>{lesson.prev.title}</b>
          </Link>
        ) : (
          <span />
        )}
        {lesson.next ? (
          <Link to={`/lesson/${lesson.next.id}`} className="lesson-nav-item next">
            <span className="tiny dim">Next</span>
            <b>{lesson.next.title}</b>
          </Link>
        ) : (
          <span />
        )}
      </nav>
    </Reader>
  );
}

const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" });

/** The end of a Proving Ground task: ask for sign-off, wait, then "not yet" (what to work on) or signed off. */
function Proving({
  lesson,
  view,
  next,
  back,
  onChange,
}: {
  lesson: LessonT;
  view: ProvingView;
  next: { id: string; title: string } | null | undefined;
  back: string;
  onChange: (v: ProvingView) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function send(action: "request" | "withdraw") {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ proving: ProvingView }>(`/api/learn/lesson/${lesson.id}/proving`, { version: lesson.version, action });
      onChange(r.proving);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="quiz" id="sign-off" aria-labelledby="sign-off-title">
      <div className={`quiz-card${view.state === "signed_off" ? " result pass" : view.state === "not_yet" ? " result fail" : ""}`}>
        {view.state === "signed_off" ? (
          <>
            <div className="row" style={{ gap: 12 }}>
              <span className="result-ic">
                <Trophy size={24} />
              </span>
              <div>
                <h2 id="sign-off-title">Signed off</h2>
                <span className="small mid">
                  {view.by}, {shortDate(view.at)}
                </span>
              </div>
            </div>
            <AfterLesson next={next} back={back} />
          </>
        ) : view.state === "requested" ? (
          <>
            <h2 id="sign-off-title">Waiting for sign-off</h2>
            <span className="small mid">Asked {shortDate(view.at)}</span>
            <button className="btn quiet block" onClick={() => send("withdraw")} disabled={busy}>
              Take the request back
            </button>
          </>
        ) : view.state === "not_yet" ? (
          <>
            <div>
              <h2 id="sign-off-title">Not yet</h2>
              <span className="small mid">
                {view.by}, {shortDate(view.at)}
              </span>
            </div>
            {view.note && <p className="prove-note">{view.note}</p>}
            {view.missed.length > 0 && (
              <div className="stack" style={{ gap: 6 }}>
                <b>Work on</b>
                <ul className="prove-missed">
                  {view.missed.map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                </ul>
              </div>
            )}
            <button className="btn block" onClick={() => send("request")} disabled={busy}>
              Ask again
            </button>
          </>
        ) : (
          <>
            <h2 id="sign-off-title">Ready?</h2>
            <span className="small mid">Ask when you can do every point.</span>
            <button className="btn block" onClick={() => send("request")} disabled={busy}>
              Ask for sign-off
            </button>
          </>
        )}
        {err && <Alert>{err}</Alert>}
      </div>
    </section>
  );
}
