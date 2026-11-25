// Proving Ground, HR's side of the signed link: the tasks waiting for a manager, and the manager's decision. A sign-off
// needs every point seen; "not yet" needs a note. The decision is judged against the version the learner asked on.
import { Router, type Request } from "express";
import { z } from "zod";
import { moduleById } from "../../../../shared/academy-curriculum.js";
import type { Block } from "../../../../shared/lesson-format.js";
import { HttpError, parse } from "../../../../server/src/http.js";
import { audit } from "../audit.js";
import { one, q, tx } from "../db.js";
import { pointsOf, type ProvingRow } from "../proving.js";
import { XP } from "../xp.js";
import { completeIn } from "./learn.js";

export const provingLink = Router();

type Row = ProvingRow & {
  academy_number: string;
  display_name: string;
  branch: string | null;
  track: string;
  title: string | null;
  module: string | null;
  milestone: number | null;
  body: { blocks: Block[] } | null;
};

const SELECT = `select s.*, l.academy_number, l.display_name, l.branch, l.track, v.title, v.module, v.milestone, v.body
                  from proving_signoffs s
                  join learners l on l.id = s.learner_id
                  left join lesson_versions v on v.lesson_id = s.lesson_id and v.version = s.version`;

const view = (r: Row) => {
  const mod = r.module ? moduleById(r.module) : null;
  return {
    id: Number(r.id),
    state: r.state,
    requestedAt: r.requested_at,
    decidedAt: r.decided_at,
    decidedBy: r.decided_by,
    note: r.note,
    checked: r.checked,
    task: {
      lessonId: r.lesson_id,
      version: r.version,
      title: r.title ?? r.lesson_id,
      where: `${mod ? `${mod.code} · ` : ""}Milestone ${r.milestone ?? "?"}`,
      points: (r.body && pointsOf(r.body)) ?? [],
    },
    learner: { academyNumber: r.academy_number, name: r.display_name, branch: r.branch, track: r.track },
  };
};

provingLink.get("/proving", async (_req, res) => {
  const rows = (await q<Row>(`${SELECT} where s.state = 'requested' or (s.state in ('signed_off', 'not_yet') and s.decided_at > now() - interval '60 days') order by s.requested_at`)).rows;
  res.json({ requests: rows.map(view) });
});

provingLink.get("/proving/:id", async (req, res) => {
  const r = await one<Row>(`${SELECT} where s.id = $1`, [Number(req.params.id)]);
  if (!r) throw new HttpError(404, "There's no such request.");
  res.json({ request: view(r) });
});

provingLink.post("/proving/:id", async (req: Request, res) => {
  const b = parse(
    z.object({ action: z.enum(["sign_off", "not_yet"]), seen: z.array(z.boolean()).max(10), note: z.string().trim().max(500).optional(), actor: z.string().min(1).max(120) }),
    req.body,
  );
  const id = Number(req.params.id);
  const out = await tx(async (c) => {
    const r = (await c.query<Row>(`${SELECT} where s.id = $1 for update of s`, [id])).rows[0];
    if (!r) throw new HttpError(404, "There's no such request.");
    if (r.state !== "requested") throw new HttpError(409, r.state === "withdrawn" ? "The learner took this request back." : "This has already been decided.");
    const points = (r.body && pointsOf(r.body)) ?? [];
    if (!points.length || b.seen.length !== points.length) throw new HttpError(400, "Tick each point you saw.");
    if (b.action === "sign_off" && b.seen.some((x) => !x)) throw new HttpError(400, "Every point must be seen to sign it off.");
    if (b.action === "not_yet" && !b.note) throw new HttpError(400, "Say what to work on.");
    const checked = points.map((point, i) => ({ point, seen: b.seen[i]! }));
    await c.query("update proving_signoffs set state = $2, checked = $3, decided_by = $4, decided_at = now(), note = $5 where id = $1", [
      id,
      b.action === "sign_off" ? "signed_off" : "not_yet",
      JSON.stringify(checked),
      b.actor,
      b.note || null,
    ]);
    let xp = 0;
    if (b.action === "sign_off") {
      const v = (await c.query<{ id: number }>("select id from lesson_versions where lesson_id = $1 and version = $2", [r.lesson_id, r.version])).rows[0]!;
      xp = await completeIn(c, r.learner_id, { id: v.id, lesson_id: r.lesson_id, version: r.version }, null, XP.proving);
    }
    return { r, xp, missed: checked.filter((x) => !x.seen).length };
  });
  await audit(req, "manager_via_hr", b.actor, b.action === "sign_off" ? "proving_signed_off" : "proving_not_yet", out.r.academy_number, {
    lesson: out.r.lesson_id,
    version: out.r.version,
    missed: out.missed,
    note: b.note || null,
  });
  res.json({ ok: true, xp: out.xp });
});
