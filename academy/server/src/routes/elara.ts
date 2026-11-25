// Elara's recorded lines: HR records them once in her voice and sends them here over the signed link; learners'
// phones fetch the list (/elara/manifest.json) and the clips. A clip whose words no longer match the line is ignored.
import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { ELARA_LINES, LINE_IDS, type LineId } from "../../../../shared/elara-lines.js";
import { HttpError, parse } from "../../../../server/src/http.js";
import { audit } from "../audit.js";
import { one, q } from "../db.js";

const isLine = (id: string): id is LineId => (LINE_IDS as string[]).includes(id);
const version = (spoken: string) => crypto.createHash("sha256").update(spoken).digest("hex").slice(0, 10);

/** Public: which lines have a current recording. */
export const elaraPublic = Router();

elaraPublic.get("/elara/manifest.json", async (_req, res) => {
  const { rows } = await q<{ line_id: string; spoken: string }>("select line_id, spoken from elara_clips");
  const lines: Record<string, string> = {};
  for (const r of rows) if (isLine(r.line_id) && ELARA_LINES[r.line_id].spoken === r.spoken) lines[r.line_id] = `clip/${r.line_id}.mp3?v=${version(r.spoken)}`;
  res.setHeader("Cache-Control", "no-cache");
  res.json({ lines });
});

elaraPublic.get("/elara/clip/:id.mp3", async (req, res) => {
  const id = String(req.params.id);
  if (!isLine(id)) throw new HttpError(404, "Not found");
  const c = await one<{ audio: Buffer; mime: string; spoken: string }>("select audio, mime, spoken from elara_clips where line_id = $1", [id]);
  if (!c || c.spoken !== ELARA_LINES[id].spoken) throw new HttpError(404, "Not recorded yet");
  res.setHeader("Content-Type", c.mime);
  // the URL carries the version, so a re-recording gets a new address
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.send(c.audio);
});

/** Signed link (mounted under /link): HR lists and stores recordings. */
export const elaraLink = Router();

elaraLink.get("/elara", async (_req, res) => {
  const { rows } = await q<{ line_id: string; spoken: string; recorded_at: string; recorded_by: string | null }>("select line_id, spoken, recorded_at, recorded_by from elara_clips");
  const byId = new Map(rows.map((r) => [r.line_id, r]));
  res.json({
    lines: LINE_IDS.map((id) => {
      const r = byId.get(id);
      return { id, spoken: ELARA_LINES[id].spoken, recorded: !!r, current: !!r && r.spoken === ELARA_LINES[id].spoken, recordedAt: r?.recorded_at ?? null, recordedBy: r?.recorded_by ?? null };
    }),
  });
});

elaraLink.put("/elara/:id", async (req, res) => {
  const id = String(req.params.id);
  if (!isLine(id)) throw new HttpError(404, "No such line");
  const b = parse(z.object({ spoken: z.string().max(1000), audioBase64: z.string().max(2_800_000), mime: z.literal("audio/mpeg"), actor: z.string().max(120).optional() }), req.body);
  if (b.spoken !== ELARA_LINES[id].spoken) throw new HttpError(409, "That recording is of different words from the current line");
  const audio = Buffer.from(b.audioBase64, "base64");
  // an MP3 starts with an ID3 tag or a frame sync
  if (audio.length < 1000 || !(audio.subarray(0, 3).toString() === "ID3" || (audio[0] === 0xff && (audio[1]! & 0xe0) === 0xe0))) throw new HttpError(400, "That isn't an MP3 recording");
  await q(
    `insert into elara_clips (line_id, spoken, audio, mime, recorded_by) values ($1,$2,$3,$4,$5)
     on conflict (line_id) do update set spoken = excluded.spoken, audio = excluded.audio, mime = excluded.mime, recorded_by = excluded.recorded_by, recorded_at = now()`,
    [id, b.spoken, audio, b.mime, b.actor ?? "HR"],
  );
  await audit(req, "manager_via_hr", b.actor ?? "HR", "elara_line_recorded", id, { bytes: audio.length });
  res.json({ ok: true });
});
