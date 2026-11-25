// Settings › Messages: the wording of every message HR sends (shared/messages.ts holds the defaults and which details
// each can fill in). Everyone signed in reads the changed wording, since every screen that prepares a message uses it;
// HR changes it and puts the default back.
import { Router } from "express";
import { z } from "zod";
import { MESSAGES, MESSAGE_LIMITS, messageDef, textProblems, type SavedText } from "../../../shared/messages.js";
import { one, q } from "../db.js";
import { HttpError, parse } from "../http.js";
import { requireCap, requireUser } from "../auth.js";
import { audit } from "../audit.js";
import { assertFresh, sinceField } from "../fresh.js";

export const messagesRouter = Router();

type Row = { id: string; subject: string | null; body: string; updated_at: string; by_name: string | null };

/** The changed wording of one message, or null for the default (for Elara's drafts). */
export async function savedText(id: string): Promise<SavedText | null> {
  return (await one<SavedText>("select subject, body from message_texts where id = $1", [id])) ?? null;
}

/** Which automatic messages are on (all are, until HR turns one off in Settings › Messages). */
export async function autoMessages(): Promise<Record<string, boolean>> {
  const r = await one<{ value: Record<string, boolean> }>("select value from settings where key = 'message_auto'");
  return Object.fromEntries(MESSAGES.filter((m) => m.auto).map((m) => [m.id, r?.value?.[m.id] !== false]));
}

messagesRouter.get("/messages", requireUser, async (_req, res) => {
  const { rows } = await q<Row>(
    "select m.id, m.subject, m.body, m.updated_at, u.name as by_name from message_texts m left join users u on u.id = m.updated_by order by m.id",
  );
  res.json({ messages: rows.filter((r) => messageDef(r.id)), auto: await autoMessages() });
});

messagesRouter.put("/messages/:id/auto", requireCap("recruit.manage"), async (req, res) => {
  const def = known(String(req.params.id));
  if (!def.auto) throw new HttpError(400, "This message is never sent by itself.");
  const b = parse(z.object({ on: z.boolean() }), req.body);
  await q(
    `insert into settings (key, value) values ('message_auto', jsonb_build_object($1::text, $2::boolean))
     on conflict (key) do update set value = settings.value || jsonb_build_object($1::text, $2::boolean), updated_at = now()`,
    [def.id, b.on],
  );
  await audit(req, b.on ? "message.auto_on" : "message.auto_off", "message", def.id, { label: def.label });
  res.json({ ok: true, auto: await autoMessages() });
});

const known = (id: string) => {
  const def = messageDef(id);
  if (!def) throw new HttpError(404, "That message wasn't found.");
  return def;
};

messagesRouter.put("/messages/:id", requireCap("recruit.manage"), async (req, res) => {
  const def = known(String(req.params.id));
  const b = parse(
    z.object({
      subject: z.string().max(MESSAGE_LIMITS.subject, `Keep the subject under ${MESSAGE_LIMITS.subject} characters.`).nullable().optional(),
      body: z.string().max(MESSAGE_LIMITS.body, `Keep the message under ${MESSAGE_LIMITS.body} characters.`),
      // when the editor loaded it: a change saved since by someone else isn't overwritten
      since: sinceField,
    }),
    req.body,
  );
  const text: SavedText = { subject: def.subject === undefined ? null : (b.subject ?? "").trim(), body: b.body.replace(/\r\n/g, "\n").trim() };
  const problems = textProblems(def, text);
  if (problems.length) throw new HttpError(400, problems.join(" "));
  const now = await one<{ updated_at: string }>("select updated_at from message_texts where id = $1", [def.id]);
  assertFresh(now?.updated_at ?? null, b.since, "Someone changed this message after you opened it.");
  const r = await one<{ updated_at: string }>(
    `insert into message_texts (id, subject, body, updated_by) values ($1, $2, $3, $4)
     on conflict (id) do update set subject = excluded.subject, body = excluded.body, updated_by = excluded.updated_by, updated_at = now()
     returning updated_at`,
    [def.id, text.subject, text.body, req.user!.id],
  );
  await audit(req, "message.edited", "message", def.id, { label: def.label });
  res.json({ ok: true, updatedAt: r!.updated_at });
});

messagesRouter.delete("/messages/:id", requireCap("recruit.manage"), async (req, res) => {
  const def = known(String(req.params.id));
  const r = await q("delete from message_texts where id = $1", [def.id]);
  if (r.rowCount) await audit(req, "message.reset", "message", def.id, { label: def.label });
  res.json({ ok: true });
});
