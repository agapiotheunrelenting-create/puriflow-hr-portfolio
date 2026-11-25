import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Check, Flame, Hourglass, Lock, PenLine, Repeat } from "lucide-react";
import { api, errorText, type DailyView, type LessonCard, type ModuleView, type SectionView, type TrackMap, type XpView } from "../api";
import { useSession } from "../session";
import { Alert, greeting, SECTION_ICONS, Spinner } from "../ui";
import { NextCard } from "../next";
import { moduleById } from "@shared/academy-curriculum";
import { SeasonCard } from "../season";

let cached: TrackMap | null = null;

/** The path from the server, kept for the next screen (a passed lesson calls this so nothing shows the old state). */
export async function loadTrack(): Promise<TrackMap> {
  const m = await api.get<TrackMap>("/api/learn/track");
  cached = m;
  return m;
}

/** The learner's path, shared by Home and Learn (kept between screens so moving between tabs is instant). */
export function useTrack() {
  const [map, setMap] = useState<TrackMap | null>(cached);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    loadTrack()
      .then((m) => live && setMap(m))
      .catch((e) => live && !cached && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, []);
  return { map, error };
}

export const allSections = (m: TrackMap) => [
  { ...m.foundations, where: "Foundations" },
  ...m.milestones.flatMap((x) => x.sections.map((s) => ({ ...s, where: `Milestone ${x.n} · ${s.label}` }))),
];

/** The one lesson to do next: the first open part's lesson in progress, else its first one not passed. */
export function upNext(m: TrackMap, skip?: string) {
  for (const section of allSections(m)) {
    if (section.state !== "open") continue;
    const left = section.lessons.filter((l) => l.id !== skip);
    // a task waiting for a manager's sign-off isn't the next step: the learner can't do anything more on it
    const todo = left.filter((l) => l.state !== "waiting");
    const lesson = todo.find((l) => l.state === "started") ?? todo.find((l) => l.state !== "completed");
    if (lesson) return { lesson, section, module: section.modules.find((x) => x.id === lesson.module) };
  }
  return null;
}

/** Water XP and today's Daily 3, for Home. */
function usePlay() {
  const [xp, setXp] = useState<number | null>(null);
  const [daily, setDaily] = useState<DailyView | null>(null);
  useEffect(() => {
    api.get<XpView>("/api/xp").then((v) => setXp(v.total)).catch(() => {});
    api.get<DailyView>("/api/daily").then(setDaily).catch(() => {});
  }, []);
  return { xp, daily };
}

export function Home() {
  const { me } = useSession();
  const { map, error } = useTrack();
  const { xp, daily } = usePlay();
  if (error) return <Alert>{error}</Alert>;
  if (!map || !me) return <Spinner />;
  // the meter rises with each lesson passed (package 01: "rises with verified lesson progress"), not only per part
  const lessons = allSections(map).flatMap((s) => s.lessons);
  const passed = lessons.filter((l) => l.state === "completed").length;
  const pct = lessons.length ? Math.round((passed / lessons.length) * 100) : 0;
  const up = upNext(map);
  const anyLessons = allSections(map).some((s) => s.lessons.length);

  return (
    <div className="stack-lg fade-in">
      <SeasonCard />
      <section className="hero-card">
        <div className="spread" style={{ alignItems: "flex-start" }}>
          <div className="stack" style={{ gap: 6 }}>
            <h1>
              {greeting()}, {me.firstName}
            </h1>
            <p className="sub">{map.track.title} track</p>
          </div>
          <div className="ring" style={{ ["--p" as string]: pct }} role="img" aria-label={`${pct}% of your lessons passed`}>
            <div>{pct}%</div>
          </div>
        </div>
      </section>

      {up ? (
        <UpNextCard up={up} />
      ) : anyLessons ? (
        <NextCard title="You're up to date" to="/learn" action="See your programme" />
      ) : (
        <div className="card">
          <div className="row" style={{ alignItems: "flex-start" }}>
            <PenLine color="var(--brand)" style={{ flex: "none", marginTop: 2 }} />
            <div className="stack" style={{ gap: 4 }}>
              <h3>Your first lessons are on the way</h3>
            </div>
          </div>
        </div>
      )}

      <div className="meters">
        <div className="meter">
          <b>
            {passed}/{lessons.length}
          </b>
          <span>Lessons passed</span>
        </div>
        <div className="meter">
          <b>{me?.competence ? `${me.competence.pct}%` : "—"}</b>
          <span>Competence</span>
        </div>
        <div className="meter">
          <b>{xp ?? "—"}</b>
          <span>Water XP</span>
        </div>
      </div>

      <DailyCard daily={daily} />

      <div className="section-title">
        <h2>Your milestones</h2>
        <Link to="/learn" className="small">
          See all
        </Link>
      </div>
      <div className="stack">
        {map.milestones.map((m) => (
          <MilestoneLine key={m.n} n={m.n} theme={m.theme} sections={m.sections} />
        ))}
      </div>
    </div>
  );
}

function DailyCard({ daily }: { daily: DailyView | null }) {
  if (!daily) return null;
  const answered = daily.items.filter((i) => i.result).length;
  const streak =
    daily.streak > 0 ? (
      <span className="chip amber" aria-label={`${daily.streak} days in a row`}>
        <Flame size={14} /> {daily.streak}
      </span>
    ) : null;
  if (daily.state === "ready")
    return (
      <Link to="/daily" className="card tap daily-card" style={{ textDecoration: "none" }}>
        <div className="row">
          <Repeat color="var(--brand)" />
          <div className="grow">
            <h3>Daily 3</h3>
            <p className="small dim">{answered ? `${answered} of 3 done` : "3 questions · 2 min"}</p>
          </div>
          {streak}
          <span className="btn sm">
            {answered ? "Continue" : "Start"} <ArrowRight size={16} />
          </span>
        </div>
      </Link>
    );
  return (
    <div className="card flat">
      <div className="row">
        {daily.state === "done" ? <Check color="var(--leaf)" /> : <Repeat color="var(--text-dim)" />}
        <div className="grow">
          <h3>Daily 3</h3>
          <p className="small dim">{daily.state === "done" ? "Done for today" : "Starts after your first lesson"}</p>
        </div>
        {streak}
      </div>
    </div>
  );
}

/** The next lesson, with the button that opens it (Home, Learn, a finished part, the Arcade). */
export function UpNextCard({ up, chip }: { up: { lesson: LessonCard; module?: ModuleView }; chip?: string }) {
  const started = up.lesson.state === "started";
  return (
    <NextCard
      chip={chip ?? (started ? "Continue" : "Up next")}
      title={up.lesson.title}
      meta={`${up.module ? `${up.module.code} ${up.module.title} · ` : ""}${up.lesson.minutes} min`}
      to={`/lesson/${up.lesson.id}`}
      action={moduleById(up.lesson.module)?.section === "proving-ground" ? "Open task" : started ? "Continue lesson" : "Start lesson"}
    />
  );
}

function MilestoneLine({ n, theme, sections }: { n: number; theme: string; sections: SectionView[] }) {
  const done = sections.filter((s) => s.state === "done").length;
  const locked = sections.every((s) => s.state === "locked");
  const coming = sections.every((s) => s.state === "coming");
  return (
    <Link to={`/learn#m${n}`} className="card flat tap ms-card" data-n={n} style={{ textDecoration: "none", padding: 14 }}>
      <div className="row">
        <div className="milestone-no">{n}</div>
        <div className="grow">
          <b style={{ display: "block" }}>{theme}</b>
          <span className="small dim row" style={{ gap: 4 }}>
            {coming ? (
              <>
                <Hourglass size={13} /> Being written
              </>
            ) : locked ? (
              <>
                <Lock size={13} /> {n === 1 ? "Opens after the Foundations" : `Opens after milestone ${n - 1}`}
              </>
            ) : (
              `${done} of 4 parts done`
            )}
          </span>
        </div>
        <div className="row" style={{ gap: 4 }} aria-hidden="true">
          {sections.map((s) => {
            const Icon = SECTION_ICONS[s.key as keyof typeof SECTION_ICONS];
            return <Icon key={s.key} size={16} color={s.state === "done" ? "var(--leaf)" : "var(--text-dim)"} />;
          })}
        </div>
      </div>
    </Link>
  );
}
