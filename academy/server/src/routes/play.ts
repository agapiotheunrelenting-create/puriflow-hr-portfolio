// Daily 3, Water XP and the Arcade. Arcade results are checked here, never trusted from the phone: the moves are
// replayed through the same Pipe Master rules, and XP is awarded once per stage (package 03 §4–5). Nothing here
// touches Puriflow Ops, the Driver App or any customer record.
import { Router } from "express";
import { z } from "zod";
import { judge, replay, starsFor, TIER_NAMES, type Kind, type Move } from "../../../../shared/pipe-master.js";
import { PIPE_STAGES, pipeStage } from "../../../../shared/pipe-master-stages.js";
import { markQuiz, type QuizItem } from "../../../../shared/lesson-format.js";
import { GAMES, gameById, isStageGame, tierOf } from "../../../../shared/arcade-games.js";
import { QUIZ_ARENA, quizStars } from "../../../../shared/quiz-arena.js";
import { caseForPlayer, judgeCaseStep } from "../../../../shared/case-game.js";
import { levelOf, nextReward, REWARDS, rewardById } from "../../../../shared/rewards.js";
import { claimsWithReadiness, syncRewards, type ClaimRow } from "../rewards.js";
import { caseGames, caseStage } from "../games.js";
import { HttpError, parse } from "../../../../server/src/http.js";
import { answerPace, tapPace } from "../pace.js";
import { requireLearner } from "../auth.js";
import { audit } from "../audit.js";
import { one, q, tx } from "../db.js";
import { answerDaily, dailyView } from "../daily.js";
import { award, XP, xpTotal } from "../xp.js";
import { requireUndertaking } from "./confidentiality.js";

export const playRouter = Router();
const learner = [requireLearner, requireUndertaking];
const answering = [...learner, answerPace()];
const tapping = [...learner, tapPace()];

// ---- Water XP -------------------------------------------------------------------------------------------------------

playRouter.get("/xp", ...learner, async (req, res) => {
  const l = req.learner!;
  const recent = (
    await q<{ kind: string; ref: string; amount: number; at: string; title: string | null }>(
      `select e.kind, e.ref, e.amount, e.at,
              (select v.title from lesson_versions v where v.lesson_id = e.ref order by v.version desc limit 1) as title
         from xp_events e where e.learner_id = $1 order by e.at desc, e.id desc limit 20`,
      [l.id],
    )
  ).rows.map((r) => ({
    amount: r.amount,
    at: r.at,
    label:
      r.kind === "lesson"
        ? (r.title ?? "A lesson")
        : r.kind === "daily"
          ? "Daily 3"
          : r.kind === "streak"
            ? "7 days of Daily 3 in a row"
            : r.kind === "arcade"
              ? arcadeLabel(r.ref)
              : "Correction",
  }));
  res.json({ total: await xpTotal(l.id), recent });
});

// Water XP rewards: the level, the next reward and how far off it is, and each reward earned with its state.
playRouter.get("/rewards", ...learner, async (req, res) => {
  const l = req.learner!;
  await syncRewards(l.id);
  const total = await xpTotal(l.id);
  const rows = (await q<ClaimRow>("select * from reward_claims where learner_id = $1 order by earned_at, reward, n", [l.id])).rows;
  const claims = await claimsWithReadiness(rows);
  const next = nextReward(total);
  res.json({
    total,
    level: levelOf(total).name,
    next: { ...next, titles: next.rewards.map((id) => rewardById(id)!.title) },
    rewards: REWARDS.map((r) => ({ id: r.id, title: r.title, every: r.every, capMonths: r.capMonths })),
    claims: claims
      .slice()
      .reverse()
      .map((c) => ({ id: Number(c.id), reward: c.reward, title: c.title, n: c.n, earnedAt: c.earned_at, state: c.state, readyFrom: c.readyFrom, queued: c.queued, givenAt: c.given_at })),
  });
});

/** "pipe-master:3" → "Pipe Master · Three stages, one train" */
function arcadeLabel(ref: string) {
  const [game, n] = [ref.split(":")[0]!, Number(ref.split(":")[1])];
  const title = game === "pipe-master" ? pipeStage(n)?.title : game === "quiz-arena" ? QUIZ_ARENA[n - 1]?.title : caseStage(game, n)?.title;
  return `${gameById(game)?.title ?? "Arcade"} · ${title ?? "a stage"}`;
}

// ---- Daily 3 --------------------------------------------------------------------------------------------------------

playRouter.get("/daily", ...learner, async (req, res) => {
  const l = req.learner!;
  res.json(await dailyView(l.id, l.track));
});

playRouter.post("/daily/answer", ...answering, async (req, res) => {
  const b = parse(z.object({ n: z.number().int().min(0).max(2), answer: z.array(z.number().int().min(0).max(20)).min(1).max(20) }), req.body);
  const l = req.learner!;
  const r = await answerDaily(l.id, l.track, b.n, b.answer);
  if (!r) throw new HttpError(409, "Today's questions have changed. Please reload.");
  if (r.xp) await audit(req, "learner", l.username, "daily3_done", l.academy_number, { xp: r.xp, streak: r.streak });
  res.json(r);
});

// ---- The Arcade -----------------------------------------------------------------------------------------------------

type StageState = {
  n: number;
  title: string;
  tier: string;
  state: "open" | "cleared" | "locked";
  stars: number;
  xp: number;
  /** what opens it: the stage before, or a lesson to pass */
  /** soon: its lessons are in this programme but not approved yet; otherwise a null lesson means another team's */
  need: { stage: number } | { lesson: { id: string; title: string } | null; soon?: boolean } | null;
};

type StageDef = { n: number; title: string; tier: keyof typeof XP.arcade; lessons: string[] };

/** Each stage's state for this learner: open in order, and only once its lessons are passed. */
async function stageStates(learnerId: number, track: string, game: string, defs: StageDef[]): Promise<StageState[]> {
  const cleared = new Map(
    (await q<{ stage: number; stars: number }>("select stage, stars from arcade_progress where learner_id = $1 and game = $2", [learnerId, game])).rows.map((r) => [r.stage, r.stars]),
  );
  const passed = new Set((await q<{ lesson_id: string }>("select lesson_id from lesson_progress where learner_id = $1 and state = 'completed'", [learnerId])).rows.map((r) => r.lesson_id));
  const published = new Map(
    (
      await q<{ lesson_id: string; title: string }>(
        "select lesson_id, title from lesson_versions where state = 'published' and (tracks @> array['all'] or tracks @> array[$1::text])",
        [track],
      )
    ).rows.map((r) => [r.lesson_id, r.title]),
  );
  // lessons in this programme still waiting for the owner's approval (so the stage is "coming", not another team's)
  const pending = new Set(
    (
      await q<{ lesson_id: string }>(
        "select distinct lesson_id from lesson_versions where state in ('draft', 'in_review', 'approved') and (tracks @> array['all'] or tracks @> array[$1::text])",
        [track],
      )
    ).rows.map((r) => r.lesson_id),
  );
  // a stage from lessons outside this programme stays shut, and the next one waits on the stage before it instead
  let prev = 0;
  return defs.map((s) => {
    const base = { n: s.n, title: s.title, tier: TIER_NAMES[s.tier], stars: cleared.get(s.n) ?? 0, xp: XP.arcade[s.tier] };
    if (cleared.has(s.n)) return (prev = s.n), { ...base, state: "cleared", need: null };
    if (s.lessons.some((id) => !published.has(id)))
      return { ...base, state: "locked", need: { lesson: null, soon: s.lessons.every((id) => published.has(id) || pending.has(id)) } };
    const after = prev;
    prev = s.n;
    if (after && !cleared.has(after)) return { ...base, state: "locked", need: { stage: after } };
    const missing = s.lessons.find((id) => !passed.has(id));
    if (missing) return { ...base, state: "locked", need: { lesson: { id: missing, title: published.get(missing)! } } };
    return { ...base, state: "open", need: null };
  });
}

const pipeStages = (learnerId: number, track: string) => stageStates(learnerId, track, "pipe-master", PIPE_STAGES.map((s) => ({ n: s.n, title: s.title, tier: s.tier, lessons: s.lessons })));
const caseStages = (learnerId: number, track: string, game: string) =>
  stageStates(learnerId, track, game, (caseGames().get(game) ?? []).map((s) => ({ n: s.n, title: s.title, tier: s.tier, lessons: s.lessons })));

playRouter.get("/arcade", ...learner, async (req, res) => {
  const l = req.learner!;
  const games = [];
  for (const g of GAMES) {
    const engine = isStageGame(g.engine) && !caseGames().has(g.id) ? "soon" : g.engine;
    const stages =
      engine === "pipe" ? await pipeStages(l.id, l.track) : isStageGame(engine) ? await caseStages(l.id, l.track, g.id) : engine === "quiz" ? await quizStages(l.id, l.track) : [];
    games.push({ ...g, engine, stages });
  }
  res.json({ games });
});

/** The stage's knowledge check: the lesson's own marked question, from its published version. */
async function checkFor(n: number): Promise<QuizItem | null> {
  const s = pipeStage(n);
  if (!s?.check) return null;
  const v = await one<{ quiz: QuizItem[] }>("select body->'quiz' as quiz from lesson_versions where lesson_id = $1 and state = 'published'", [s.check.lesson]);
  return v?.quiz?.find((x) => x.q === s.check!.q) ?? null;
}

async function openStage(learnerId: number, track: string, n: number) {
  const s = pipeStage(n);
  if (!s) throw new HttpError(404, "There's no such stage.");
  const st = (await pipeStages(learnerId, track)).find((x) => x.n === n)!;
  if (st.state === "locked") throw new HttpError(403, "This stage isn't open yet.");
  return { s, st };
}

playRouter.get("/arcade/pipe-master/:n", ...learner, async (req, res) => {
  const l = req.learner!;
  const { s, st } = await openStage(l.id, l.track, Number(req.params.n));
  const check = await checkFor(s.n);
  res.json({
    stage: s,
    state: st.state,
    stars: st.stars,
    xp: st.xp,
    check: check ? { q: check.q, multi: check.multi, options: check.options.map((o) => o.text) } : null,
    next: s.n < PIPE_STAGES.length ? s.n + 1 : null,
  });
});

const KINDS = ["straight", "elbow", "tee", "valve", "gauge", "sediment", "carbon", "gac", "post", "tank", "membrane"] as const satisfies readonly Kind[];
const cellNo = z.number().int().min(0).max(400);
const moveSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("turn"), cell: cellNo }),
  z.object({ t: z.literal("toggle"), cell: cellNo }),
  z.object({ t: z.literal("lift"), cell: cellNo }),
  z.object({ t: z.literal("swap"), cell: cellNo }),
  z.object({ t: z.literal("place"), cell: cellNo, kind: z.enum(KINDS) }),
]);

playRouter.post("/arcade/pipe-master/:n/clear", ...answering, async (req, res) => {
  const b = parse(
    z.object({
      version: z.number().int(),
      moves: z.array(moveSchema).max(600),
      tests: z.number().int().min(0).max(10000),
      hints: z.number().int().min(0).max(3),
      check: z.array(z.number().int().min(0).max(20)).max(20).optional(),
    }),
    req.body,
  );
  const l = req.learner!;
  const { s } = await openStage(l.id, l.track, Number(req.params.n));
  if (b.version !== s.version) throw new HttpError(409, "This stage has just been updated. Please reload it.");
  const played = replay(s, b.moves as Move[]);
  if (!played || !judge(s, played).ok) throw new HttpError(400, "That board doesn't run yet. Press Test Flow to see why.");
  const check = await checkFor(s.n);
  if (check) {
    if (!b.check?.length) throw new HttpError(400, "Answer the question to finish the stage.");
    const r = markQuiz([check], [b.check]).results[0]!;
    if (!r.correct) return void res.json({ ok: false, check: { correct: false, chosen: r.chosen } });
  }
  const stars = starsFor(b.tests, b.hints);
  const out = await tx(async (c) => {
    const before = (await c.query<{ stars: number }>("select stars from arcade_progress where learner_id = $1 and game = 'pipe-master' and stage = $2 for update", [l.id, s.n])).rows[0];
    await c.query(
      `insert into arcade_progress (learner_id, game, stage, stage_version, stars) values ($1, 'pipe-master', $2, $3, $4)
       on conflict (learner_id, game, stage) do update
         set stars = greatest(arcade_progress.stars, excluded.stars), stage_version = excluded.stage_version,
             plays = arcade_progress.plays + 1, last_cleared_at = now()`,
      [l.id, s.n, s.version, stars],
    );
    const xp = await award(c, l.id, "arcade", `pipe-master:${s.n}`, XP.arcade[s.tier], `arcade:pipe-master:${s.n}:${l.id}`);
    return { first: !before, best: Math.max(before?.stars ?? 0, stars), xp };
  });
  if (out.first) await audit(req, "learner", l.username, "arcade_stage_cleared", l.academy_number, { game: "pipe-master", stage: s.n, version: s.version, stars });
  // the next stage, if it's open now; or the lesson that opens it
  const nx = (await pipeStages(l.id, l.track)).find((x) => x.n === s.n + 1);
  res.json({
    ok: true,
    stars,
    best: out.best,
    xp: out.xp,
    firstClear: out.first,
    learnt: s.learnt,
    next: nx && nx.state !== "locked" ? nx.n : null,
    nextLesson: nx?.state === "locked" && nx.need && "lesson" in nx.need ? nx.need.lesson : null,
  });
});


// ---- The case games: a brief, its evidence, and decisions, each answered with its reason --------------------------
// The server keeps each play's first answers; stars and XP come from those. A wrong critical decision means the stage
// isn't cleared (play it again); any other miss costs a star.

async function openCase(learnerId: number, track: string, game: string, n: number) {
  const s = caseStage(game, n);
  if (!s) throw new HttpError(404, "There's no such stage.");
  const st = (await caseStages(learnerId, track, game)).find((x) => x.n === n)!;
  if (st.state === "locked") throw new HttpError(403, "This stage isn't open yet.");
  return { s, st };
}

playRouter.get("/arcade/case/:game/:n", ...learner, async (req, res) => {
  const l = req.learner!;
  const game = String(req.params.game);
  const { s, st } = await openCase(l.id, l.track, game, Number(req.params.n));
  // a case stage left part-way in the last day picks up where it stopped, with its misses kept, so reloading never
  // wipes a miss (Water Ninja's timed waves start again)
  const open =
    gameById(game)?.engine === "case"
      ? await one<{ id: string; solved: number[]; firsts: Record<string, boolean> }>(
          `select id, solved, firsts from case_attempts
            where learner_id = $1 and game = $2 and stage = $3 and stage_version = $4 and finished_at is null
              and started_at > now() - interval '24 hours'
            order by id desc limit 1`,
          [l.id, game, s.n, s.version],
        )
      : null;
  const a = open ?? (await one<{ id: string }>("insert into case_attempts (learner_id, game, stage, stage_version) values ($1, $2, $3, $4) returning id", [l.id, game, s.n, s.version]));
  const resume = open
    ? { step: Math.min(open.solved.length, s.steps.length - 1), missed: s.steps.map((_, i) => (String(i) in open.firsts ? !open.firsts[String(i)] : null)) }
    : null;
  res.json({
    resume,
    game: { id: game, title: gameById(game)!.title },
    stage: caseForPlayer(s, Number(a!.id)),
    tier: st.tier,
    version: s.version,
    attempt: Number(a!.id),
    state: st.state,
    stars: st.stars,
    xp: st.xp,
    of: caseGames().get(game)!.length,
  });
});

type Attempt = { id: string; stage_version: number; firsts: Record<string, boolean>; tries: Record<string, number>; solved: number[]; finished_at: string | null };
async function attemptFor(learnerId: number, game: string, n: number, id: number, version: number) {
  const a = await one<Attempt>("select id, stage_version, firsts, tries, solved, finished_at from case_attempts where id = $1 and learner_id = $2 and game = $3 and stage = $4", [id, learnerId, game, n]);
  if (!a || a.finished_at) throw new HttpError(409, "This play has ended. Start the stage again.");
  if (a.stage_version !== version) throw new HttpError(409, "This stage has just been updated. Please reload it.");
  return a;
}

playRouter.post("/arcade/case/:game/:n/answer", ...answering, async (req, res) => {
  const b = parse(
    z.object({ attempt: z.number().int(), version: z.number().int(), step: z.number().int().min(0).max(30), answer: z.array(z.number().finite()).min(1).max(400) }),
    req.body,
  );
  const l = req.learner!;
  const game = String(req.params.game);
  const { s } = await openCase(l.id, l.track, game, Number(req.params.n));
  if (gameById(game)?.engine === "ninja") throw new HttpError(400, "Tap the tokens one at a time.");
  const a = await attemptFor(l.id, game, s.n, b.attempt, b.version);
  const step = s.steps[b.step];
  if (!step) throw new HttpError(400, "There's no such decision.");
  if (b.step > 0 && !a.solved.includes(b.step - 1)) throw new HttpError(400, "Answer the decision before this one first.");
  const verdict = judgeCaseStep(step, b.answer, Number(a.id), b.step);
  if (!verdict) throw new HttpError(400, "That answer doesn't fit this decision.");
  const { correct } = verdict;
  const key = String(b.step);
  const tries = (a.tries[key] ?? 0) + 1;
  await q(
    `update case_attempts set tries = tries || jsonb_build_object($2::text, $3::int),
            firsts = case when firsts ? $2 then firsts else firsts || jsonb_build_object($2::text, $4::boolean) end,
            solved = case when $4 and not ($5 = any(solved)) then array_append(solved, $5) else solved end
      where id = $1`,
    [a.id, key, tries, correct, b.step],
  );
  // the right answer and its reason, once it's found or after a second miss
  const show = correct || tries >= 2;
  res.json({ correct, chosen: verdict.chosen, placed: verdict.placed, levels: verdict.levels, answer: show ? verdict.answer : null, why: show ? verdict.why : null });
});

playRouter.post("/arcade/case/:game/:n/finish", ...answering, async (req, res) => {
  const b = parse(z.object({ attempt: z.number().int(), version: z.number().int() }), req.body);
  const l = req.learner!;
  const game = String(req.params.game);
  const { s } = await openCase(l.id, l.track, game, Number(req.params.n));
  const a = await attemptFor(l.id, game, s.n, b.attempt, b.version);
  if (s.steps.some((_, i) => !a.solved.includes(i))) throw new HttpError(400, "Every decision needs its right answer first.");
  await q("update case_attempts set finished_at = now() where id = $1", [a.id]);
  const misses = s.steps.filter((_, i) => a.firsts[String(i)] === false);
  if (misses.some((x) => x.critical)) return void res.json({ ok: false, critical: misses.filter((x) => x.critical).map((x) => x.q), learnt: s.learnt });
  const stars = misses.length === 0 ? 3 : misses.length === 1 ? 2 : 1;
  const out = await tx(async (c) => {
    const before = (await c.query<{ stars: number }>("select stars from arcade_progress where learner_id = $1 and game = $2 and stage = $3 for update", [l.id, game, s.n])).rows[0];
    await c.query(
      `insert into arcade_progress (learner_id, game, stage, stage_version, stars) values ($1, $2, $3, $4, $5)
       on conflict (learner_id, game, stage) do update
         set stars = greatest(arcade_progress.stars, excluded.stars), stage_version = excluded.stage_version,
             plays = arcade_progress.plays + 1, last_cleared_at = now()`,
      [l.id, game, s.n, s.version, stars],
    );
    const xp = await award(c, l.id, "arcade", `${game}:${s.n}`, XP.arcade[s.tier], `arcade:${game}:${s.n}:${l.id}`);
    return { first: !before, best: Math.max(before?.stars ?? 0, stars), xp };
  });
  if (out.first) await audit(req, "learner", l.username, "arcade_stage_cleared", l.academy_number, { game, stage: s.n, version: s.version, stars });
  const nx = (await caseStages(l.id, l.track, game)).find((x) => x.n === s.n + 1);
  res.json({
    ok: true,
    stars,
    best: out.best,
    xp: out.xp,
    firstClear: out.first,
    learnt: s.learnt,
    next: nx && nx.state !== "locked" ? nx.n : null,
    nextLesson: nx?.state === "locked" && nx.need && "lesson" in nx.need ? nx.need.lesson : null,
  });
});

// ---- Water Ninja: each token tapped is judged on its own; a wave is done when every right token is sliced -----------
// A wrong slice in a wave counts as that wave's miss, for the stars, like a wrong first answer in the case games.

playRouter.post("/arcade/case/:game/:n/tap", ...tapping, async (req, res) => {
  const b = parse(z.object({ attempt: z.number().int(), version: z.number().int(), step: z.number().int().min(0).max(30), option: z.number().int().min(0).max(20) }), req.body);
  const l = req.learner!;
  const game = String(req.params.game);
  if (gameById(game)?.engine !== "ninja") throw new HttpError(400, "This game is answered, not tapped.");
  const { s } = await openCase(l.id, l.track, game, Number(req.params.n));
  const wave = s.steps[b.step];
  const o = wave?.options[b.option];
  if (!wave || !o) throw new HttpError(400, "There's no such token.");
  const out = await tx(async (c) => {
    const a = (
      await c.query<Attempt & { taps: Record<string, number[]> }>(
        "select id, stage_version, firsts, tries, solved, finished_at, taps from case_attempts where id = $1 and learner_id = $2 and game = $3 and stage = $4 for update",
        [b.attempt, l.id, game, s.n],
      )
    ).rows[0];
    if (!a || a.finished_at) throw new HttpError(409, "This play has ended. Start the stage again.");
    if (a.stage_version !== b.version) throw new HttpError(409, "This stage has just been updated. Please reload it.");
    if (b.step > 0 && !a.solved.includes(b.step - 1)) throw new HttpError(400, "Finish the wave before this one first.");
    const key = String(b.step);
    const taps = a.taps[key] ?? [];
    if (!a.solved.includes(b.step) && !taps.includes(b.option)) taps.push(b.option);
    const left = wave.options.filter((x, i) => x.correct && !taps.includes(i)).length;
    const missed = taps.some((i) => !wave.options[i]!.correct);
    const done = left === 0;
    await c.query(
      `update case_attempts set taps = taps || jsonb_build_object($2::text, $3::jsonb),
              firsts = case when firsts ? $2 or not ($4 or $5) then firsts else firsts || jsonb_build_object($2::text, not $4) end,
              solved = case when $5 and not ($6 = any(solved)) then array_append(solved, $6) else solved end
        where id = $1`,
      [a.id, key, JSON.stringify(taps), missed, done, b.step],
    );
    return { left, done };
  });
  res.json({ right: o.correct, why: o.why, ...out });
});

// ---- Aqua Quiz Arena: rounds of the lessons' own marked questions, drawn on the server ------------------------------

async function publishedIn(track: string) {
  return new Map(
    (
      await q<{ lesson_id: string; title: string; version: number; quiz: QuizItem[] }>(
        "select lesson_id, title, version, body->'quiz' as quiz from lesson_versions where state = 'published' and (tracks @> array['all'] or tracks @> array[$1::text])",
        [track],
      )
    ).rows.map((r) => [r.lesson_id, r]),
  );
}

/** Each round's state. A theme with none of its lessons in this programme is skipped: it never blocks the next. */
async function quizStages(learnerId: number, track: string): Promise<StageState[]> {
  const pub = await publishedIn(track);
  const pending = new Set(
    (
      await q<{ lesson_id: string }>(
        "select distinct lesson_id from lesson_versions where state in ('draft', 'in_review', 'approved') and (tracks @> array['all'] or tracks @> array[$1::text])",
        [track],
      )
    ).rows.map((r) => r.lesson_id),
  );
  const passed = new Set((await q<{ lesson_id: string }>("select lesson_id from lesson_progress where learner_id = $1 and state = 'completed'", [learnerId])).rows.map((r) => r.lesson_id));
  const cleared = new Map((await q<{ stage: number; stars: number }>("select stage, stars from arcade_progress where learner_id = $1 and game = 'quiz-arena'", [learnerId])).rows.map((r) => [r.stage, r.stars]));
  let gate: number | null = null; // the last playable round not cleared yet
  return QUIZ_ARENA.map((st) => {
    const tier = tierOf(st.n);
    const base = { n: st.n, title: st.title, tier: TIER_NAMES[tier], stars: cleared.get(st.n) ?? 0, xp: XP.arcade[tier] };
    const mine = st.n === 12 ? [...pub.keys()] : st.lessons.filter((id) => pub.has(id));
    if (!mine.length) return { ...base, state: "locked" as const, need: { lesson: null, soon: st.n === 12 || st.lessons.some((id) => pending.has(id)) } };
    if (cleared.has(st.n)) return { ...base, state: "cleared" as const, need: null };
    if (gate !== null) return { ...base, state: "locked" as const, need: { stage: gate } };
    gate = st.n;
    // round 12 opens once the rest are done; the others, once their lessons are passed
    const missing = st.n === 12 ? null : mine.find((id) => !passed.has(id));
    if (missing) return { ...base, state: "locked" as const, need: { lesson: { id: missing, title: pub.get(missing)!.title } } };
    return { ...base, state: "open" as const, need: null };
  });
}

const shuffled = <T,>(a: T[]) => {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j]!, b[i]!];
  }
  return b;
};
type RoundItem = { lesson: string; version: number; q: number; order: number[] };

playRouter.get("/arcade/quiz-arena/:n", ...learner, async (req, res) => {
  const l = req.learner!;
  const n = Number(req.params.n);
  const def = QUIZ_ARENA.find((x) => x.n === n);
  if (!def) throw new HttpError(404, "There's no such round.");
  const st = (await quizStages(l.id, l.track)).find((x) => x.n === n)!;
  if (st.state === "locked") throw new HttpError(403, "This round isn't open yet.");
  const pub = await publishedIn(l.track);
  const passed = new Set((await q<{ lesson_id: string }>("select lesson_id from lesson_progress where learner_id = $1 and state = 'completed'", [l.id])).rows.map((r) => r.lesson_id));
  const lessons = (n === 12 ? [...pub.keys()] : def.lessons).filter((id) => pub.has(id) && passed.has(id));
  const pool = lessons.flatMap((id) => (pub.get(id)!.quiz ?? []).map((_, i) => ({ lesson: id, version: pub.get(id)!.version, q: i })));
  if (pool.length < 4) throw new HttpError(409, "There aren't enough questions for this round yet.");
  const items: RoundItem[] = shuffled(pool)
    .slice(0, def.size)
    .map((x) => ({ ...x, order: shuffled(pub.get(x.lesson)!.quiz[x.q]!.options.map((_, i) => i)) }));
  const r = await one<{ id: string }>("insert into quiz_rounds (learner_id, stage, items) values ($1, $2, $3) returning id", [l.id, n, JSON.stringify(items)]);
  res.json({
    round: Number(r!.id),
    stage: { n, title: def.title, tier: st.tier },
    state: st.state,
    stars: st.stars,
    xp: st.xp,
    questions: items.map((x) => {
      const it = pub.get(x.lesson)!.quiz[x.q]!;
      return { lesson: pub.get(x.lesson)!.title, q: it.q, multi: it.multi, options: x.order.map((i) => it.options[i]!.text) };
    }),
  });
});

async function roundFor(learnerId: number, id: number, n: number) {
  const r = await one<{ id: string; items: RoundItem[]; answers: Record<string, boolean>; finished_at: string | null }>(
    "select id, items, answers, finished_at from quiz_rounds where id = $1 and learner_id = $2 and stage = $3",
    [id, learnerId, n],
  );
  if (!r || r.finished_at) throw new HttpError(409, "This round has ended. Start a new one.");
  return r;
}
async function questionOf(x: RoundItem) {
  const v = await one<{ quiz: QuizItem[]; title: string }>("select body->'quiz' as quiz, title from lesson_versions where lesson_id = $1 and version = $2", [x.lesson, x.version]);
  if (!v?.quiz?.[x.q]) throw new HttpError(409, "This question has changed. Start a new round.");
  return { item: v.quiz[x.q]!, title: v.title };
}

playRouter.post("/arcade/quiz-arena/:n/answer", ...answering, async (req, res) => {
  const b = parse(z.object({ round: z.number().int(), i: z.number().int().min(0).max(20), answer: z.array(z.number().int().min(0).max(20)).min(1).max(20) }), req.body);
  const l = req.learner!;
  const r = await roundFor(l.id, b.round, Number(req.params.n));
  const x = r.items[b.i];
  if (!x) throw new HttpError(400, "There's no such question.");
  if (String(b.i) in r.answers) throw new HttpError(409, "That question is answered.");
  const { item } = await questionOf(x);
  const chosen = [...new Set(b.answer)].filter((i) => i < x.order.length).sort((p, q2) => p - q2);
  const right = x.order.flatMap((orig, shown) => (item.options[orig]!.correct ? [shown] : []));
  const correct = chosen.length === right.length && chosen.every((v, i) => v === right[i]);
  await q("update quiz_rounds set answers = answers || jsonb_build_object($2::text, $3::boolean) where id = $1", [r.id, String(b.i), correct]);
  res.json({
    correct,
    chosen: chosen.map((shown) => {
      const o = item.options[x.order[shown]!]!;
      return { text: o.text, why: o.why, right: o.correct };
    }),
    answer: right,
    why: right.map((shown) => item.options[x.order[shown]!]!.why),
  });
});

playRouter.post("/arcade/quiz-arena/:n/finish", ...answering, async (req, res) => {
  const b = parse(z.object({ round: z.number().int() }), req.body);
  const l = req.learner!;
  const n = Number(req.params.n);
  const r = await roundFor(l.id, b.round, n);
  if (r.items.some((_, i) => !(String(i) in r.answers))) throw new HttpError(400, "Answer every question first.");
  await q("update quiz_rounds set finished_at = now() where id = $1", [r.id]);
  const right = r.items.filter((_, i) => r.answers[String(i)]).length;
  const of = r.items.length;
  // the lessons behind the questions missed, to go back to
  const missed = [...new Set(r.items.filter((_, i) => !r.answers[String(i)]).map((x) => x.lesson))];
  const revise = missed.length
    ? (await q<{ lesson_id: string; title: string }>("select lesson_id, title from lesson_versions where state = 'published' and lesson_id = any($1)", [missed])).rows.map((x) => ({ id: x.lesson_id, title: x.title }))
    : [];
  const stars = quizStars(right, of);
  if (!stars) return void res.json({ ok: false, right, of, revise });
  const tier = tierOf(n);
  const out = await tx(async (c) => {
    const before = (await c.query<{ stars: number }>("select stars from arcade_progress where learner_id = $1 and game = 'quiz-arena' and stage = $2 for update", [l.id, n])).rows[0];
    await c.query(
      `insert into arcade_progress (learner_id, game, stage, stage_version, stars) values ($1, 'quiz-arena', $2, 1, $3)
       on conflict (learner_id, game, stage) do update
         set stars = greatest(arcade_progress.stars, excluded.stars), plays = arcade_progress.plays + 1, last_cleared_at = now()`,
      [l.id, n, stars],
    );
    const xp = await award(c, l.id, "arcade", `quiz-arena:${n}`, XP.arcade[tier], `arcade:quiz-arena:${n}:${l.id}`);
    return { first: !before, best: Math.max(before?.stars ?? 0, stars), xp };
  });
  if (out.first) await audit(req, "learner", l.username, "arcade_stage_cleared", l.academy_number, { game: "quiz-arena", stage: n, stars, right, of });
  const nx = (await quizStages(l.id, l.track)).find((x) => x.n > n && x.state !== "locked");
  res.json({ ok: true, right, of, stars, best: out.best, xp: out.xp, firstClear: out.first, revise, next: nx ? nx.n : null });
});
