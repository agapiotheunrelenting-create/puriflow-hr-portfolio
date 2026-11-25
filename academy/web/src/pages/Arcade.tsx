import { Link } from "react-router-dom";
import { ArrowRight, Lock, Waves } from "lucide-react";
import { GameIcon } from "../arcade/icons";
import { Alert, Spinner } from "../ui";
import { NextCard } from "../next";
import { Stars } from "./PipeMaster";
import { useArcade } from "./CaseGame";
import type { ArcadeGame } from "../api";

const pathOf = (g: ArcadeGame) => `/arcade/${g.id}`;

export function Arcade() {
  const { games, error } = useArcade();
  if (error) return <Alert>{error}</Alert>;
  if (!games) return <Spinner />;
  // another team's game: every stage rests on lessons outside this programme
  const otherTeam = (g: ArcadeGame) => g.stages.every((s) => s.state === "locked" && s.need && "lesson" in s.need && !s.need.lesson && !s.need.soon);
  const playable = games.filter((g) => g.engine !== "soon" && g.stages.length && !otherTeam(g));
  const others = games.filter((g) => g.engine !== "soon" && g.stages.length && otherTeam(g));
  const coming = games.filter((g) => g.engine === "soon");
  // the next stage to play, in the order the games are numbered
  const nextGame = playable.find((g) => g.stages.some((s) => s.state === "open"));
  const next = nextGame?.stages.find((s) => s.state === "open");
  return (
    <div className="stack-lg fade-in">
      <section className="hero-card">
        <Waves size={40} />
        <h1>Puriflow Arcade</h1>
      </section>

      {nextGame && next ? (
        <NextCard chip={`${nextGame.title} · Stage ${next.n}`} title={next.title} meta={`${next.tier} · +${next.xp} Water XP`} to={`${pathOf(nextGame)}/${next.n}`} action="Play" />
      ) : null}

      <div className="stack">
        {playable.map((g) => {
          const cleared = g.stages.filter((s) => s.state === "cleared");
          const stars = cleared.reduce((t, s) => t + s.stars, 0);
          // the first stage that's for this learner (another team's stages are skipped)
          const mine = (s: ArcadeGame["stages"][number]) => !(s.state === "locked" && s.need && "lesson" in s.need && !s.need.lesson && !s.need.soon);
          const first = g.stages.find(mine) ?? g.stages[0]!;
          const closed = first.state === "locked" && first.need && "lesson" in first.need;
          return (
            <Link key={g.id} to={pathOf(g)} className="card tap pm-game-card" style={{ textDecoration: "none" }}>
              <div className="row">
                <span className="game-ic">
                  <GameIcon id={g.id} />
                </span>
                <div className="grow">
                  <b style={{ display: "block" }}>{g.title}</b>
                  <span className="small dim">
                    {closed && first.need && "lesson" in first.need
                      ? first.need.lesson
                        ? `Opens after “${first.need.lesson.title}”`
                        : first.need.soon
                          ? "Coming soon"
                          : "For another team"
                      : `${cleared.length} of ${g.stages.filter(mine).length} stages`}
                  </span>
                </div>
                {stars > 0 && <Stars n={Math.min(3, Math.round(stars / Math.max(1, cleared.length)))} size={13} />}
                <ArrowRight size={18} color="var(--text-dim)" />
              </div>
            </Link>
          );
        })}
      </div>

      {others.length > 0 && (
        <div className="stack">
          <h2 className="small dim" style={{ fontWeight: 700 }}>
            Other teams
          </h2>
          {others.map((g) => (
            <div className="card flat" key={g.id} style={{ padding: 14 }}>
              <div className="row">
                <span className="game-ic dim-ic">
                  <GameIcon id={g.id} />
                </span>
                <div className="grow">
                  <b style={{ display: "block" }}>{g.title}</b>
                  <span className="small dim">{g.line}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {coming.length > 0 && (
        <div className="stack">
          <h2 className="small dim" style={{ fontWeight: 700 }}>
            Coming next
          </h2>
          {coming.map((g) => (
            <div className="card flat" key={g.id} style={{ padding: 14 }}>
              <div className="row">
                <div className="milestone-no" style={{ fontSize: 14 }}>
                  {g.no}
                </div>
                <div className="grow">
                  <b style={{ display: "block" }}>{g.title}</b>
                  <span className="small dim">{g.line}</span>
                </div>
                <Lock size={16} color="var(--text-dim)" aria-label="Not open yet" />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
