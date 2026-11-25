// Team chat (the owner, 14 Oct 2026, as in Puriflow Ops' api/src/routes/chat.ts): three conversations and each
// login's private notes.
//   · Everyone — every login;
//   · Hiring — the logins that work with candidates (recruit, assess or interview);
//   · Management — the Senior Manager and the Directors.
// "Ask the team about this candidate" starts a message about one candidate; only Hiring and Management carry them,
// since everyone there may open a candidate. "Live" is the screen asking for anything newer every few seconds
// (GET /chat/since). A message can be taken back by whoever wrote it, or by the owner: it reads "message removed".
import { Router } from "express";
import { z } from "zod";
import { capsFor, requireUser, type SessionUser } from "../auth.js";
import { one, q } from "../db.js";
import { HttpError, idParam, parse } from "../http.js";
import { audit } from "../audit.js";

export const chatRouter = Router();

export type ChannelId = "everyone" | "hiring" | "management";
const CHANNELS: { id: ChannelId; name: string; may: (u: SessionUser) => boolean }[] = [
  { id: "everyone", name: "Everyone", may: () => true },
  { id: "hiring", name: "Hiring", may: (u) => capsFor(u.role).some((c) => c === "recruit" || c === "assess" || c === "interview") },
  { id: "management", name: "Management", may: (u) => u.role === "senior_manager" || u.role === "director" },
];
/** Conversations that may be about a candidate: everyone in them may open one. */
const CANDIDATE_CHANNELS: ChannelId[] = ["hiring", "management"];

export const channelsFor = (u: SessionUser) => CHANNELS.filter((c) => c.may(u));
const mayUse = (u: SessionUser, channel: string) => channelsFor(u).some((c) => c.id === channel);

const MAX_BODY = 2000;
const MAX_NOTE = 4000;
/** A South African ID number (13 digits, spaces allowed): kept out of the chat and notes, which aren't encrypted. */
const ID_NUMBER = /(?<!\d)\d{6}\s?\d{4}\s?\d{3}(?!\d)/;
const ID_REFUSAL = "Leave ID numbers out. They belong in the employee's file, where they're encrypted.";

const COLUMNS = `m.id, m.channel, m.user_id, m.body, m.candidate_id, m.removed_at, m.created_at,
  u.name as author_name, u.role as author_role,
  c.first_name as c_first, c.last_name as c_last`;
const FROM = `chat_messages m join users u on u.id = m.user_id left join candidates c on c.id = m.candidate_id`;

type Row = {
  id: string;
  channel: ChannelId;
  user_id: number;
  body: string;
  candidate_id: number | null;
  removed_at: Date | null;
  created_at: Date;
  author_name: string;
  author_role: string;
  c_first: string | null;
  c_last: string | null;
};

const toMessage = (r: Row, me: SessionUser) => ({
  id: Number(r.id),
  channel: r.channel,
  at: r.created_at,
  author: { id: r.user_id, name: r.author_name, role: r.author_role },
  mine: r.user_id === me.id,
  removed: !!r.removed_at,
  body: r.removed_at ? "" : r.body,
  candidate:
    r.removed_at || r.candidate_id == null
      ? null
      : { id: r.candidate_id, name: r.c_first ? `${r.c_first} ${r.c_last ?? ""}`.trim() : "A candidate no longer on file", gone: !r.c_first },
});

async function unreadFor(u: SessionUser, channels: string[]): Promise<Record<string, number>> {
  const { rows } = await q<{ channel: string; n: number }>(
    `select m.channel, count(*)::int as n
       from chat_messages m left join chat_reads r on r.user_id = $1 and r.channel = m.channel
      where m.channel = any($2) and m.user_id <> $1 and m.removed_at is null and m.id > coalesce(r.read_up_to, 0)
      group by m.channel`,
    [u.id, channels],
  );
  const out: Record<string, number> = Object.fromEntries(channels.map((c) => [c, 0]));
  for (const r of rows) out[r.channel] = r.n;
  return out;
}

async function markRead(userId: number, channel: string, upTo: number) {
  await q(
    `insert into chat_reads (user_id, channel, read_up_to, updated_at) values ($1, $2, $3, now())
     on conflict (user_id, channel) do update set read_up_to = greatest(chat_reads.read_up_to, excluded.read_up_to), updated_at = now()`,
    [userId, channel, upTo],
  );
}

/** The conversations this login reads, what's new in each, and the newest message id there is. */
chatRouter.get("/chat/channels", requireUser, async (req, res) => {
  const u = req.user!;
  const list = channelsFor(u);
  const ids = list.map((c) => c.id);
  const unread = await unreadFor(u, ids);
  const top = await one<{ id: string | null }>("select max(id)::text as id from chat_messages where channel = any($1)", [ids]);
  res.setHeader("Cache-Control", "no-store");
  res.json({
    channels: list.map((c) => ({ id: c.id, name: c.name, unread: unread[c.id] ?? 0, candidates: CANDIDATE_CHANNELS.includes(c.id) })),
    latest: Number(top?.id ?? 0),
    owner: !!u.is_owner,
  });
});

/** A conversation's messages, oldest first: the newest page, or the page before a message. */
chatRouter.get("/chat/messages", requireUser, async (req, res) => {
  const u = req.user!;
  const p = parse(
    z.object({ channel: z.string().max(20), before: z.coerce.number().int().positive().optional() }),
    req.query,
  );
  if (!mayUse(u, p.channel)) throw new HttpError(403, "That conversation isn't yours to read.");
  const limit = 50;
  const { rows } = await q<Row>(
    `select ${COLUMNS} from ${FROM} where m.channel = $1 and ($2::bigint is null or m.id < $2) order by m.id desc limit ${limit}`,
    [p.channel, p.before ?? null],
  );
  res.setHeader("Cache-Control", "no-store");
  res.json({ messages: rows.reverse().map((r) => toMessage(r, u)), more: rows.length === limit });
});

/** Everything newer than what the screen has, in every conversation this login reads. */
chatRouter.get("/chat/since", requireUser, async (req, res) => {
  const u = req.user!;
  const { after } = parse(z.object({ after: z.coerce.number().int().min(0) }), req.query);
  const ids = channelsFor(u).map((c) => c.id);
  const { rows } = await q<Row>(`select ${COLUMNS} from ${FROM} where m.channel = any($1) and m.id > $2 order by m.id limit 200`, [ids, after]);
  // a message taken back since the screen read it comes again, marked removed
  const { rows: gone } = await q<Row>(
    `select ${COLUMNS} from ${FROM} where m.channel = any($1) and m.id <= $2 and m.removed_at > now() - interval '10 minutes'`,
    [ids, after],
  );
  res.setHeader("Cache-Control", "no-store");
  res.json({ messages: [...gone, ...rows].map((r) => toMessage(r, u)), unread: await unreadFor(u, ids) });
});

// Twenty a minute a person: a stuck Enter key is one message, not a flood.
const recent = new Map<number, number[]>();

chatRouter.post("/chat/messages", requireUser, async (req, res) => {
  const u = req.user!;
  const b = parse(
    z.object({
      channel: z.string().max(20),
      body: z.string().max(MAX_BODY + 1000),
      candidateId: z.number().int().positive().optional().nullable(),
    }),
    req.body,
  );
  const body = b.body.replace(/\r\n?/g, "\n").trim();
  if (!body) throw new HttpError(400, "Type a message first.");
  if (body.length > MAX_BODY) throw new HttpError(400, `Keep a message under ${MAX_BODY} characters.`);
  if (!mayUse(u, b.channel)) throw new HttpError(403, "That conversation isn't yours to write in.");
  if (ID_NUMBER.test(body)) throw new HttpError(400, ID_REFUSAL);
  if (b.candidateId != null) {
    if (!CANDIDATE_CHANNELS.includes(b.channel as ChannelId)) throw new HttpError(400, "Candidates are discussed in Hiring or Management.");
    const c = await one("select id from candidates where id = $1", [b.candidateId]);
    if (!c) throw new HttpError(404, "That candidate isn't on file any more.");
  }
  const now = Date.now();
  const mine = (recent.get(u.id) ?? []).filter((t) => now - t < 60_000);
  if (mine.length >= 20) throw new HttpError(429, "That's a lot of messages in a minute. Give it a moment.");
  recent.set(u.id, [...mine, now]);

  const ins = await one<{ id: string }>(
    "insert into chat_messages (channel, user_id, body, candidate_id) values ($1, $2, $3, $4) returning id",
    [b.channel, u.id, body, b.candidateId ?? null],
  );
  // writing is reading: one's own message is never new to oneself
  await markRead(u.id, b.channel, Number(ins!.id));
  const r = await one<Row>(`select ${COLUMNS} from ${FROM} where m.id = $1`, [ins!.id]);
  res.status(201).json({ message: toMessage(r!, u) });
});

chatRouter.post("/chat/read", requireUser, async (req, res) => {
  const u = req.user!;
  const b = parse(z.object({ channel: z.string().max(20), upTo: z.number().int().min(0) }), req.body);
  if (!mayUse(u, b.channel)) throw new HttpError(403, "That conversation isn't yours to read.");
  await markRead(u.id, b.channel, b.upTo);
  res.json({ unread: await unreadFor(u, channelsFor(u).map((c) => c.id)) });
});

/** Taken back: one's own, or any by the owner. */
chatRouter.delete("/chat/messages/:id", requireUser, async (req, res) => {
  const u = req.user!;
  const id = idParam(req);
  const m = await one<{ user_id: number; channel: string; removed_at: Date | null }>(
    "select user_id, channel, removed_at from chat_messages where id = $1",
    [id],
  );
  if (!m || !mayUse(u, m.channel)) throw new HttpError(404, "Message not found");
  if (m.user_id !== u.id && !u.is_owner) throw new HttpError(403, "Only the person who wrote it, or the owner, can take a message back.");
  if (!m.removed_at) {
    await q("update chat_messages set removed_at = now(), removed_by = $2 where id = $1", [id, u.id]);
    if (m.user_id !== u.id) await audit(req, "chat.remove", "chat_message", id, { channel: m.channel, author: m.user_id });
  }
  res.json({ ok: true });
});

// ---------------------------------------------------------------- notes: each login's own

const noteBody = z.object({ body: z.string().max(MAX_NOTE + 1000) });
const cleanNote = (raw: string) => {
  const body = raw.replace(/\r\n?/g, "\n").trim();
  if (!body) throw new HttpError(400, "Write the note first.");
  if (body.length > MAX_NOTE) throw new HttpError(400, `Keep a note under ${MAX_NOTE} characters.`);
  if (ID_NUMBER.test(body)) throw new HttpError(400, ID_REFUSAL);
  return body;
};

chatRouter.get("/chat/notes", requireUser, async (req, res) => {
  const { rows } = await q(
    "select id, body, created_at, updated_at from chat_notes where user_id = $1 order by updated_at desc limit 200",
    [req.user!.id],
  );
  res.setHeader("Cache-Control", "no-store");
  res.json({ notes: rows });
});

chatRouter.post("/chat/notes", requireUser, async (req, res) => {
  const body = cleanNote(parse(noteBody, req.body).body);
  const n = await q<{ n: number }>("select count(*)::int as n from chat_notes where user_id = $1", [req.user!.id]);
  if ((n.rows[0]?.n ?? 0) >= 200) throw new HttpError(400, "That's 200 notes. Delete some you no longer need first.");
  const note = await one(
    "insert into chat_notes (user_id, body) values ($1, $2) returning id, body, created_at, updated_at",
    [req.user!.id, body],
  );
  res.status(201).json({ note });
});

chatRouter.patch("/chat/notes/:id", requireUser, async (req, res) => {
  const body = cleanNote(parse(noteBody, req.body).body);
  const note = await one(
    "update chat_notes set body = $3, updated_at = now() where id = $1 and user_id = $2 returning id, body, created_at, updated_at",
    [idParam(req), req.user!.id, body],
  );
  if (!note) throw new HttpError(404, "Note not found");
  res.json({ note });
});

chatRouter.delete("/chat/notes/:id", requireUser, async (req, res) => {
  const r = await q("delete from chat_notes where id = $1 and user_id = $2", [idParam(req), req.user!.id]);
  if (!r.rowCount) throw new HttpError(404, "Note not found");
  res.json({ ok: true });
});
