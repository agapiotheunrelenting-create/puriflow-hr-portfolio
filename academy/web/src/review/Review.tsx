// The owner's lesson review (opened from Puriflow HR with a one-time link). Every lesson is read exactly as learners
// will see it, with the answer key underneath; approving publishes it, "request changes" keeps it back with notes.
import { useEffect, useMemo, useState } from "react";
import { Link, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { ArrowRight, Check, CheckCircle2, CircleDot, Clock, LogOut, MessageSquareWarning, PenLine, Play, ShieldAlert, Users } from "lucide-react";
import type { Block, QuizItem, Source } from "@shared/lesson-format";
import { PageSession } from "@shared/web/page-session";
import { api, errorText } from "../api";
import { Alert, Mark, Spinner } from "../ui";
import { Reader } from "../lesson/Reader";
import { Text } from "../lesson/Blocks";
import { Onboarding } from "../pages/Onboarding";
import { TRACKS } from "@shared/academy";

type Reviewer = { name: string; email: string };
type ModuleInfo = { id: string; code: string; title: string; blurb: string; milestone: number; section: string; audience: string[] };
type Row = {
  id: string;
  version: number;
  state: "draft" | "in_review" | "approved" | "published" | "retired";
  module: string | null;
  title: string;
  summary: string;
  minutes: number;
  audience: string[];
  liveVersion: number | null;
  updatedAt: string;
  review: { decision: "approved" | "changes"; notes: string | null; at: string; reviewer: string; current: boolean } | null;
};
type Full = {
  lesson: {
    id: string;
    version: number;
    state: Row["state"];
    hash: string;
    title: string;
    summary: string;
    minutes: number;
    objectives: string[];
    sources: Source[];
    blocks: Block[];
    quiz: QuizItem[];
    module: { id: string; code: string; title: string } | null;
    where: string;
    audience: string[];
    prev: string | null;
    next: string | null;
  };
  live: { version: number; published_at: string; approved_by: string } | null;
  reviews: { decision: string; notes: string | null; at: string; reviewer: string; current: boolean; version: number }[];
};

const SECTION_LABEL: Record<string, string> = { foundations: "Foundations", compass: "Compass", "admin-log": "Ad-Min Log", "crisis-room": "Crisis Room", "proving-ground": "Proving Ground" };
const fmt = (s: string) => new Date(s).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function status(r: Pick<Row, "state" | "liveVersion" | "version" | "review">) {
  if (r.state === "published") return { text: "Live", tone: "leaf", icon: CheckCircle2 };
  if (r.review?.decision === "changes" && r.review.current) return { text: "Changes requested", tone: "amber", icon: MessageSquareWarning };
  if (r.liveVersion) return { text: `Update waiting (v${r.liveVersion} is live)`, tone: "", icon: CircleDot };
  return { text: "Waiting for you", tone: "", icon: CircleDot };
}

function Bar({ reviewer, onOut }: { reviewer: Reviewer; onOut: () => void }) {
  return (
    <header className="topbar review-bar">
      <Mark size={30} />
      <span className="title grow">Lesson review</span>
      <span className="small dim hide-sm">{reviewer.name}</span>
      <button className="btn quiet" onClick={onOut} aria-label="Sign out of the review">
        <LogOut size={18} />
      </button>
    </header>
  );
}

/** The whole welcome, as a new learner on the chosen programme sees it, from the avatar pick (owner, 19 Oct 2026).
 *  Nothing is saved. */
function WelcomePreview({ reviewer }: { reviewer: Reviewer }) {
  const [track, setTrack] = useState("operations-manager");
  const [open, setOpen] = useState(false);
  return (
    <section className="card welcome-preview">
      <b className="grow">The welcome</b>
      <select value={track} onChange={(e) => setTrack(e.target.value)} aria-label="As a learner on">
        {TRACKS.map((t) => (
          <option key={t.id} value={t.id}>
            {t.title}
          </option>
        ))}
      </select>
      <button className="btn" onClick={() => setOpen(true)}>
        <Play size={16} aria-hidden="true" /> Watch
      </button>
      {open && <Onboarding preview={{ name: reviewer.name.split(/\s+/)[0] ?? "", track }} onClose={() => setOpen(false)} />}
    </section>
  );
}

function List({ reviewer }: { reviewer: Reviewer }) {
  const [data, setData] = useState<{ modules: ModuleInfo[]; lessons: Row[] } | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"waiting" | "live" | "all">("waiting");
  useEffect(() => {
    api.get<{ modules: ModuleInfo[]; lessons: Row[] }>("/api/review/lessons").then(setData, (e) => setError(errorText(e)));
  }, []);
  const groups = useMemo(() => {
    if (!data) return [];
    const keep = (r: Row) => (filter === "all" ? true : filter === "live" ? r.state === "published" : r.state === "draft" || r.state === "in_review");
    return data.modules.map((m) => ({ m, rows: data.lessons.filter((l) => l.module === m.id && keep(l)) })).filter((g) => g.rows.length);
  }, [data, filter]);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Spinner />;
  const waiting = data.lessons.filter((l) => l.state === "draft" || l.state === "in_review").length;
  const live = data.lessons.filter((l) => l.state === "published").length;
  const changes = data.lessons.filter((l) => l.review?.decision === "changes" && l.review.current && l.state !== "published").length;
  return (
    <div className="stack-lg fade-in">
      <section className="hero-card">
        <h1>Hello, {reviewer.name.split(/\s+/)[0]}</h1>
        <div className="meters" style={{ position: "relative", zIndex: 1 }}>
          <div className="meter">
            <b>{waiting}</b>
            <span>Waiting for you</span>
          </div>
          <div className="meter">
            <b>{changes}</b>
            <span>With your notes</span>
          </div>
          <div className="meter">
            <b>{live}</b>
            <span>Live</span>
          </div>
        </div>
      </section>
      <WelcomePreview reviewer={reviewer} />
      <div className="seg" role="group" aria-label="Show">
        {(["waiting", "live", "all"] as const).map((f) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === "waiting" ? `Waiting (${waiting})` : f === "live" ? `Live (${live})` : "All"}
          </button>
        ))}
      </div>
      {!groups.length && <p className="dim">{filter === "waiting" ? "Nothing waiting." : "Nothing here yet."}</p>}
      {groups.map(({ m, rows }) => (
        <section key={m.id} className="course">
          <header className="course-head">
            <span className="course-code">{m.code}</span>
            <div className="grow">
              <h2>{m.title}</h2>
              <p className="tiny dim">
                {m.milestone ? `Milestone ${m.milestone} · ` : ""}
                {SECTION_LABEL[m.section]} · <Users size={12} style={{ verticalAlign: -2 }} /> {m.audience.join(", ")}
              </p>
            </div>
          </header>
          <div className="lesson-list">
            {rows.map((r) => {
              const st = status(r);
              return (
                <Link key={r.id} to={`/review/${r.id}`} className="lesson-row">
                  <span className="grow">
                    <b className="lesson-title">{r.title}</b>
                    <span className="tiny dim row wrap" style={{ gap: 8 }}>
                      <span className={`chip ${st.tone}`} style={{ padding: "2px 8px", fontSize: 12 }}>
                        <st.icon size={12} /> {st.text}
                      </span>
                      <span className="row" style={{ gap: 3 }}>
                        <Clock size={12} /> {r.minutes} min
                      </span>
                    </span>
                  </span>
                  <ArrowRight size={18} color="var(--text-dim)" />
                </Link>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function AnswerKey({ quiz }: { quiz: QuizItem[] }) {
  if (!quiz.length) return null;
  return (
    <section className="quiz" id="check-your-understanding">
      <div className="quiz-card">
        <h2>Answer key: the questions at the end</h2>
        <ol className="key-list">
          {quiz.map((q, i) => (
            <li key={i}>
              <p className="small" style={{ fontWeight: 650 }}>
                <Text s={q.q} />{" "}
                {q.critical && (
                  <span className="chip amber" style={{ padding: "1px 8px", fontSize: 12 }}>
                    <ShieldAlert size={12} /> Must get right
                  </span>
                )}
              </p>
              <ul>
                {q.options.map((o, j) => (
                  <li key={j} className={o.correct ? "right" : ""}>
                    <span className="mark">{o.correct ? <Check size={13} /> : null}</span>
                    <span>
                      <Text s={o.text} />
                      <span className="why">
                        <Text s={o.why} />
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function LessonReview() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const [data, setData] = useState<Full | null>(null);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  useEffect(() => {
    setData(null);
    setDone("");
    setAsking(false);
    setNotes("");
    api.get<Full>(`/api/review/lesson/${id}`).then(setData, (e) => setError(errorText(e)));
    window.scrollTo(0, 0);
  }, [id]);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Spinner />;
  const l = data.lesson;
  const st = status({ state: l.state, liveVersion: data.live?.version ?? null, version: l.version, review: data.reviews[0] ? { ...data.reviews[0], decision: data.reviews[0].decision as "approved" | "changes" } : null });

  async function decide(decision: "approve" | "changes") {
    setBusy(true);
    setError("");
    try {
      await api.post(`/api/review/lesson/${l.id}/decision`, { version: l.version, hash: l.hash, decision, notes: notes.trim() || undefined });
      setDone(decision === "approve" ? "Approved and published. Learners on this track can open it now." : "Your notes are saved. The lesson stays unpublished until it's changed and you approve it.");
      const fresh = await api.get<Full>(`/api/review/lesson/${l.id}`);
      setData(fresh);
      setAsking(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const waiting = l.state === "draft" || l.state === "in_review";
  return (
    <Reader
      lesson={{ ...l, quizCount: l.quiz.length }}
      back={{ to: "/review", label: "All lessons" }}
      badge={
        <span className={`chip ${st.tone}`}>
          <st.icon size={14} /> {st.text}
        </span>
      }
    >
      <p className="small dim audience">
        <Users size={14} style={{ verticalAlign: -2 }} /> Who sees this: <b>{l.audience.join(", ")}</b> · version {l.version}
        {data.live ? ` · v${data.live.version} live since ${fmt(data.live.published_at)}` : ""}
      </p>
      <AnswerKey quiz={l.quiz} />
      <section className="decision" aria-label="Your decision">
        {done && <Alert kind="good">{done}</Alert>}
        {error && <Alert>{error}</Alert>}
        {waiting ? (
          asking ? (
            <div className="stack">
              <label className="field">
                <span style={{ fontWeight: 650 }}>What should change?</span>
                <textarea className="input" rows={5} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. In 'The 3 km rule', the distance is measured by road from the branch…" />
              </label>
              <div className="row wrap">
                <button className="btn" disabled={busy || !notes.trim()} onClick={() => decide("changes")}>
                  <PenLine size={17} /> Send my notes
                </button>
                <button className="btn quiet" onClick={() => setAsking(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="row wrap">
              <button className="btn" disabled={busy} onClick={() => decide("approve")}>
                <CheckCircle2 size={18} /> {busy ? "Publishing…" : "Approve and publish"}
              </button>
              <button className="btn ghost" disabled={busy} onClick={() => setAsking(true)}>
                <PenLine size={17} /> Request changes
              </button>
            </div>
          )
        ) : (
          <p className="small mid">This version is live.</p>
        )}
        {l.next && (
          <button className="btn ghost block" onClick={() => nav(`/review/${l.next}`)}>
            Next lesson <ArrowRight size={18} />
          </button>
        )}
        {data.reviews.length > 0 && (
          <div className="stack" style={{ gap: 8 }}>
            <h3>History</h3>
            {data.reviews.map((r, i) => (
              <div key={i} className="small history">
                <b>{r.decision === "approved" ? "Approved" : "Changes requested"}</b> by {r.reviewer}, {fmt(r.at)} (v{r.version}
                {r.current ? "" : ", earlier wording"})
                {r.notes && <p className="mid">“{r.notes}”</p>}
              </div>
            ))}
          </div>
        )}
      </section>
    </Reader>
  );
}

// The review follows the Puriflow Ops sign-in rule too: the page HR's link opened takes the review session once and
// keeps it in memory, so a refresh, a new tab, a closed browser or 30 minutes without activity closes the review.
const reviewTabs = new PageSession("puriflow-academy-review");
type Opened = { reviewer: Reviewer | null; idleMinutes?: number; notice: string };
let opening: Promise<Opened> | null = null;
/** Once per page load (React may run the effect twice; the session can only be taken once). */
function openReview(): Promise<Opened> {
  opening ??= (async () => {
    try {
      const r = await api.post<{ reviewer: Reviewer | null; carried?: boolean; idleMinutes?: number }>("/api/review/claim");
      if (r.reviewer) return { reviewer: r.reviewer, idleMinutes: r.idleMinutes, notice: "" };
      if (!r.carried) return { reviewer: null, notice: "" };
      if (await reviewTabs.otherTabSignedIn()) return { reviewer: null, notice: "The review is open in another tab. Carry on there, or close that tab and open the review again from Puriflow HR." };
      await api.post("/api/review/logout").catch(() => {});
      return { reviewer: null, notice: "The review closed when the page was refreshed or the browser was closed." };
    } catch (e) {
      return { reviewer: null, notice: errorText(e) };
    }
  })();
  return opening;
}

export function ReviewApp() {
  const [reviewer, setReviewer] = useState<Reviewer | null | undefined>(undefined);
  const [idleMinutes, setIdleMinutes] = useState<number | undefined>(undefined);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let alive = true;
    void openReview().then((o) => {
      if (!alive) return;
      setIdleMinutes(o.idleMinutes);
      setNotice(o.notice);
      setReviewer(o.reviewer);
    });
    return () => {
      alive = false;
    };
  }, []);

  const email = reviewer?.email ?? null;
  useEffect(() => {
    if (!email) return;
    const end = (why: string) => {
      reviewTabs.stop();
      setReviewer(null);
      setNotice(why);
    };
    const ended = () => end("The review session has ended.");
    reviewTabs.onEnded = end;
    reviewTabs.start(email, {
      idleMinutes,
      onIdle: (why) => {
        void api.post("/api/review/logout").catch(() => {});
        reviewTabs.signedOut(why);
        end(why);
      },
      ping: () => {
        api.get<{ reviewer: Reviewer | null }>("/api/review/me").then((r) => !r.reviewer && ended(), () => {});
      },
    });
    // a request refused for want of a session (it ended on the server)
    window.addEventListener("pa:signed-out", ended);
    return () => {
      reviewTabs.stop();
      window.removeEventListener("pa:signed-out", ended);
    };
  }, [email, idleMinutes]);

  async function signOut() {
    await api.post("/api/review/logout").catch(() => {});
    reviewTabs.signedOut("You signed out of the review in another tab.");
    setReviewer(null);
    setNotice("You've signed out of the review.");
  }

  if (reviewer === undefined) return <Spinner />;
  if (!reviewer)
    return (
      <div className="gate">
        <div className="gate-hero">
          <Mark size={56} light />
          <h1>Lesson review</h1>
          <p>For the owner, from Puriflow HR.</p>
        </div>
        <div className="gate-body">
          <div className="gate-card">
            {notice && <Alert kind="info">{notice}</Alert>}
            <p>
              Open the review from <b>Puriflow HR → Puriflow Academy → Review lessons</b>.
            </p>
          </div>
        </div>
      </div>
    );
  return (
    <Routes>
      <Route path="/review/:id" element={<LessonReview />} />
      <Route
        path="*"
        element={
          <div className="app-plain">
            <Bar reviewer={reviewer} onOut={signOut} />
            <main className="page">
              <List reviewer={reviewer} />
            </main>
          </div>
        }
      />
    </Routes>
  );
}
