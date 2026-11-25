// Team chat, as in Puriflow Ops (the owner, 14 Oct 2026): a button in the top bar with how many messages are new;
// pressed, the chat slides in beside whatever is on screen. Three conversations (Everyone, Hiring, Management) and
// My notes, which only the login that wrote them sees. The screen asks for anything newer every 3 seconds while the
// chat is open and every 15 while it isn't (server/src/routes/chat.ts). "Ask the team" on a candidate opens Hiring
// with a message about them. Elara's panel and the chat close each other.
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { MessageCircle, Pencil, Send, StickyNote, Trash2, User, X } from "lucide-react";
import { api, ApiError } from "../api";
import "../styles/chat.css";

type Channel = { id: string; name: string; unread: number; candidates: boolean };
export type ChatMessage = {
  id: number;
  channel: string;
  at: string;
  author: { id: number; name: string; role: string };
  mine: boolean;
  removed: boolean;
  body: string;
  candidate: { id: number; name: string; gone: boolean } | null;
};
type Thread = { list: ChatMessage[]; loaded: boolean; more: boolean };
type Note = { id: number; body: string; created_at: string; updated_at: string };
type Draft = { text: string; candidate: { id: number; name: string } | null };

const NOTES = "notes";
const ROLE: Record<string, string> = {
  senior_manager: "Senior Manager",
  director: "Director",
  hr_manager: "HR Manager",
  finance_manager: "Finance Manager",
  interviewer: "Interviewer",
};

/** Opens the chat from anywhere: on a conversation, optionally about a candidate. */
export const openChat = (detail: { channel?: string; candidate?: { id: number; name: string } } = {}) =>
  window.dispatchEvent(new CustomEvent("hr:chat-open", { detail }));

/** Merged by id, oldest first: a message seen twice (the poll and the send) is one message. */
function merge(list: ChatMessage[], incoming: ChatMessage[]) {
  const by = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) by.set(m.id, { ...(by.get(m.id) ?? {}), ...m });
  return [...by.values()].sort((a, b) => a.id - b.id);
}
const TZ = "Africa/Johannesburg";
const dayOf = (at: string | Date) => new Date(at).toLocaleDateString("en-CA", { timeZone: TZ });
function dayLabel(at: string, now = new Date()) {
  const d = dayOf(at);
  if (d === dayOf(now)) return "Today";
  if (d === dayOf(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return new Date(at).toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short", timeZone: TZ });
}
const timeOf = (at: string) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
const say = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong. Try again.");

export type TeamChat = ReturnType<typeof useTeamChat>;

export function useTeamChat() {
  const [open, setOpen] = useState(false);
  const [owner, setOwner] = useState(false);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [active, setActive] = useState("everyone");
  const [threads, setThreads] = useState<Record<string, Thread>>({});
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [draft, setDraft] = useState<Draft>({ text: "", candidate: null });
  const [error, setError] = useState("");
  const [pop, setPop] = useState<ChatMessage | null>(null);
  // The newest message id this screen has been told about. Only the poll moves it: a message sent or a page read
  // here mustn't skip one somebody else wrote in between.
  const latest = useRef(0);
  const ready = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;
  const activeRef = useRef(active);
  activeRef.current = active;
  const kick = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      clearTimeout(timer);
      try {
        if (!ready.current) {
          const out = await api.get<{ channels: Channel[]; latest: number; owner: boolean }>("/api/chat/channels");
          if (!alive) return;
          setChannels(out.channels);
          setOwner(out.owner);
          setUnread(Object.fromEntries(out.channels.map((c) => [c.id, c.unread])));
          latest.current = Math.max(latest.current, out.latest);
          ready.current = true;
        } else {
          const out = await api.get<{ messages: ChatMessage[]; unread: Record<string, number> }>(`/api/chat/since?after=${latest.current}`);
          if (!alive) return;
          const before = latest.current;
          const msgs = out.messages;
          if (msgs.length) {
            latest.current = Math.max(before, ...msgs.map((m) => m.id));
            setThreads((t) => {
              const next = { ...t };
              for (const m of msgs) if (next[m.channel]?.loaded) next[m.channel] = { ...next[m.channel], list: merge(next[m.channel].list, [m]) };
              return next;
            });
          }
          let un = out.unread;
          const looking = openRef.current && !document.hidden && activeRef.current !== NOTES;
          if (looking && (un[activeRef.current] ?? 0) > 0) {
            un = { ...un, [activeRef.current]: 0 };
            void api.post("/api/chat/read", { channel: activeRef.current, upTo: latest.current }).catch(() => undefined);
          }
          setUnread(un);
          const fresh = msgs.filter((m) => m.id > before && !m.mine && !m.removed && !(looking && m.channel === activeRef.current));
          if (fresh.length && !openRef.current) setPop(fresh[fresh.length - 1]);
        }
        setError("");
      } catch (e) {
        if (alive) setError(e instanceof ApiError && e.status === 0 ? "No connection. Messages arrive when it's back." : "");
      } finally {
        running = false;
      }
      if (!alive) return;
      timer = setTimeout(tick, openRef.current && !document.hidden ? 3000 : 15000);
    };
    kick.current = () => {
      clearTimeout(timer);
      void tick();
    };
    void tick();
    const onVisible = () => !document.hidden && kick.current();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearTimeout(timer);
      kick.current = () => {};
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const loadThread = useCallback(async (channel: string, before?: number) => {
    try {
      const out = await api.get<{ messages: ChatMessage[]; more: boolean }>(
        `/api/chat/messages?channel=${encodeURIComponent(channel)}${before ? `&before=${before}` : ""}`,
      );
      setThreads((t) => {
        const cur = t[channel] ?? { list: [], loaded: false, more: false };
        return { ...t, [channel]: { list: merge(cur.list, out.messages), loaded: true, more: before ? out.more : cur.loaded ? cur.more : out.more } };
      });
      setError("");
    } catch (e) {
      setError(say(e));
    }
  }, []);

  // open on a conversation: its messages read (once), and marked read
  const thread = threads[active];
  useEffect(() => {
    if (!open || active === NOTES) return;
    if (!thread?.loaded) {
      void loadThread(active);
      return;
    }
    const top = Math.max(0, ...thread.list.map((m) => m.id));
    if ((unread[active] ?? 0) > 0 && top) {
      setUnread((u) => ({ ...u, [active]: 0 }));
      void api.post("/api/chat/read", { channel: active, upTo: Math.max(top, latest.current) }).catch(() => undefined);
    }
  }, [open, active, thread?.loaded, thread?.list.length, loadThread]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    kick.current();
    setPop(null);
    window.dispatchEvent(new Event("hr:chat-opened"));
  }, [open]);

  // "Ask the team" opens it from a page; Elara opening closes it
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ channel?: string; candidate?: { id: number; name: string } }>).detail ?? {};
      if (d.channel) setActive(d.channel);
      if (d.candidate) setDraft((x) => ({ ...x, candidate: d.candidate! }));
      setOpen(true);
    };
    const onElara = () => setOpen(false);
    window.addEventListener("hr:chat-open", onOpen);
    window.addEventListener("hr:elara-opened", onElara);
    return () => {
      window.removeEventListener("hr:chat-open", onOpen);
      window.removeEventListener("hr:elara-opened", onElara);
    };
  }, []);

  const current = channels.find((c) => c.id === active);
  const send = useCallback(async () => {
    const text = draft.text.trim();
    if (!text) return false;
    const about = draft.candidate && current?.candidates ? draft.candidate.id : null;
    if (draft.candidate && !current?.candidates) {
      setError("Candidates are discussed in Hiring or Management.");
      return false;
    }
    try {
      const out = await api.post<{ message: ChatMessage }>("/api/chat/messages", { channel: active, body: text, candidateId: about });
      setThreads((t) => {
        const cur = t[active] ?? { list: [], loaded: true, more: false };
        return { ...t, [active]: { ...cur, loaded: true, list: merge(cur.list, [out.message]) } };
      });
      setDraft({ text: "", candidate: null });
      setError("");
      return true;
    } catch (e) {
      setError(say(e));
      return false;
    }
  }, [draft, active, current]);

  const remove = useCallback(async (m: ChatMessage) => {
    try {
      await api.del(`/api/chat/messages/${m.id}`);
      setThreads((t) => {
        const cur = t[m.channel];
        return cur ? { ...t, [m.channel]: { ...cur, list: cur.list.map((x) => (x.id === m.id ? { ...x, removed: true, body: "", candidate: null } : x)) } } : t;
      });
    } catch (e) {
      setError(say(e));
    }
  }, []);

  const total = Object.values(unread).reduce((s, n) => s + (n || 0), 0);
  return {
    open,
    setOpen,
    owner,
    channels,
    active,
    setActive,
    current,
    thread: thread ?? { list: [], loaded: false, more: false },
    unread,
    total,
    draft,
    setDraft,
    send,
    remove,
    loadOlder: () => loadThread(active, thread?.list[0]?.id),
    error,
    setError,
    pop,
    setPop,
  };
}

export function ChatButton({ chat }: { chat: TeamChat }) {
  return (
    <button
      type="button"
      className={`icon-btn chat-btn${chat.open ? " on" : ""}`}
      onClick={() => chat.setOpen(!chat.open)}
      aria-label={chat.total ? `Team chat, ${chat.total} new` : "Team chat"}
      aria-expanded={chat.open}
      title="Team chat"
      data-testid="chat-button"
    >
      <MessageCircle size={19} aria-hidden="true" />
      {chat.total > 0 && (
        <span className="chat-count" data-testid="chat-unread">
          {chat.total > 99 ? "99+" : chat.total}
        </span>
      )}
    </button>
  );
}

/** A colleague wrote while the chat was closed: a small card, then gone. */
function ChatPop({ chat }: { chat: TeamChat }) {
  const { pop, setPop, setActive, setOpen } = chat;
  useEffect(() => {
    if (!pop) return;
    const t = setTimeout(() => setPop(null), 7000);
    return () => clearTimeout(t);
  }, [pop, setPop]);
  if (!pop) return null;
  const where = chat.channels.find((c) => c.id === pop.channel)?.name;
  return (
    <div className="chat-pop no-print" role="status" data-testid="chat-pop">
      <MessageCircle size={16} aria-hidden="true" className="chat-pop-ic" />
      <button
        type="button"
        className="chat-pop-main"
        onClick={() => {
          setActive(pop.channel);
          setOpen(true);
        }}
      >
        <b>
          {pop.author.name}
          {where ? <span> · {where}</span> : null}
        </b>
        <span className="chat-pop-text">{pop.body}</span>
        <span className="chat-pop-reply">Reply</span>
      </button>
      <button type="button" className="icon-btn chat-pop-x" aria-label="Close" onClick={() => setPop(null)}>
        <X size={14} />
      </button>
    </div>
  );
}

export function ChatPanel({ chat }: { chat: TeamChat }) {
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  const stick = useRef(true);
  const list = chat.thread.list;
  const notes = chat.active === NOTES;

  // kept at the newest message, unless someone has scrolled up to read
  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [list.length, chat.active, chat.open]);
  useEffect(() => {
    if (chat.open && !notes) requestAnimationFrame(() => inputRef.current?.focus());
  }, [chat.open, chat.active, notes]);
  useEffect(() => {
    if (!chat.open) return;
    document.documentElement.classList.add("chat-open");
    return () => document.documentElement.classList.remove("chat-open");
  }, [chat.open]);

  const close = () => {
    chat.setOpen(false);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="chat-button"]')?.focus());
  };
  if (!chat.open) return <ChatPop chat={chat} />;

  const sendNow = async () => {
    if (busy) return;
    setBusy(true);
    stick.current = true;
    await chat.send();
    setBusy(false);
    inputRef.current?.focus();
  };
  let lastDay = "";
  return (
    <aside className="chat-panel no-print" role="dialog" aria-modal="false" aria-label="Team chat" data-testid="chat-panel" onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="chat-head">
        <MessageCircle size={18} aria-hidden="true" className="chat-head-ic" />
        <h2>Team chat</h2>
        <button
          type="button"
          className={`btn btn-sm chat-notes-btn${notes ? " on" : ""}`}
          aria-pressed={notes}
          onClick={() => {
            chat.setError("");
            chat.setActive(notes ? (chat.channels[0]?.id ?? "everyone") : NOTES);
          }}
          data-testid="chat-channel-notes"
        >
          <StickyNote size={14} aria-hidden="true" /> My notes
        </button>
        <button type="button" className="icon-btn" aria-label="Close the chat" onClick={close} data-testid="chat-close">
          <X size={18} />
        </button>
      </div>
      <div className="chat-tabs" role="tablist" aria-label="Conversations">
        {chat.channels.map((c) => {
          const on = c.id === chat.active;
          const n = chat.unread[c.id] ?? 0;
          return (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={on}
              className={`chat-tab${on ? " on" : ""}`}
              onClick={() => {
                stick.current = true;
                chat.setError("");
                chat.setActive(c.id);
              }}
              data-testid={`chat-channel-${c.id}`}
            >
              {c.name}
              {n > 0 && !on && <span className="chat-tab-n">{n}</span>}
            </button>
          );
        })}
      </div>

      {notes ? (
        <Notes />
      ) : (
        <>
          <div
            ref={listRef}
            className="chat-list"
            data-testid="chat-messages"
            onScroll={(e) => {
              const el = e.currentTarget;
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
            }}
          >
            {chat.thread.more && (
              <div className="chat-more">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    stick.current = false;
                    void chat.loadOlder();
                  }}
                >
                  Earlier messages
                </button>
              </div>
            )}
            {!chat.thread.loaded ? (
              <div className="chat-empty">Loading…</div>
            ) : !list.length ? (
              <div className="chat-empty">No messages yet</div>
            ) : (
              list.map((m) => {
                const day = dayOf(m.at);
                const head = day !== lastDay ? ((lastDay = day), dayLabel(m.at)) : null;
                return (
                  <Fragment key={m.id}>
                    {head && <div className="chat-day">{head}</div>}
                    <div className={`chat-msg${m.mine ? " mine" : ""}${m.removed ? " removed" : ""}`} data-testid="chat-message">
                      {!m.mine && (
                        <div className="chat-who">
                          <b>{m.author.name}</b> {ROLE[m.author.role] ?? ""}
                        </div>
                      )}
                      <div className="chat-bubble">
                        {m.removed ? (
                          <em>message removed</em>
                        ) : (
                          <>
                            {m.candidate &&
                              (m.candidate.gone ? (
                                <span className="chat-about gone">
                                  <User size={12} aria-hidden="true" /> {m.candidate.name}
                                </span>
                              ) : (
                                <Link className="chat-about" to={`/candidates/${m.candidate.id}`} data-testid="chat-about">
                                  <User size={12} aria-hidden="true" /> {m.candidate.name}
                                </Link>
                              ))}
                            {m.body}
                          </>
                        )}
                      </div>
                      <div className="chat-meta">
                        <span>{timeOf(m.at)}</span>
                        {!m.removed && (m.mine || chat.owner) && (
                          <button type="button" className="chat-take" onClick={() => void chat.remove(m)} data-testid="chat-remove">
                            {m.mine ? "Take back" : "Remove"}
                          </button>
                        )}
                      </div>
                    </div>
                  </Fragment>
                );
              })
            )}
          </div>
          {chat.error && (
            <div className="chat-error" role="alert">
              {chat.error}
            </div>
          )}
          <div className="chat-foot">
            {chat.draft.candidate && (
              <div className="chat-chip" data-testid="chat-chip">
                <User size={12} aria-hidden="true" /> About {chat.draft.candidate.name}
                <button type="button" aria-label="Not about this candidate" onClick={() => chat.setDraft({ ...chat.draft, candidate: null })}>
                  <X size={12} />
                </button>
              </div>
            )}
            <div className="chat-compose">
              <textarea
                ref={inputRef}
                className="input"
                rows={2}
                maxLength={2000}
                value={chat.draft.text}
                placeholder={`Message ${chat.current?.name ?? ""}`}
                aria-label="Message"
                data-testid="chat-input"
                onChange={(e) => chat.setDraft({ ...chat.draft, text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void sendNow();
                  }
                }}
              />
              <button type="button" className="btn btn-primary" disabled={busy || !chat.draft.text.trim()} onClick={() => void sendNow()} aria-label="Send" data-testid="chat-send">
                <Send size={16} />
              </button>
            </div>
          </div>
        </>
      )}
    </aside>
  );
}

/** My notes: only the login that wrote them sees them. */
function Notes() {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ notes: Note[] }>("/api/chat/notes")
      .then((r) => setNotes(r.notes))
      .catch((e) => (setNotes([]), setError(say(e))));
  }, []);

  const add = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const r = await api.post<{ note: Note }>("/api/chat/notes", { body: text });
      setNotes((n) => [r.note, ...(n ?? [])]);
      setText("");
      setError("");
    } catch (e) {
      setError(say(e));
    }
    setBusy(false);
  };
  const save = async () => {
    if (!editing || !editing.text.trim() || busy) return;
    setBusy(true);
    try {
      const r = await api.patch<{ note: Note }>(`/api/chat/notes/${editing.id}`, { body: editing.text });
      setNotes((n) => [r.note, ...(n ?? []).filter((x) => x.id !== r.note.id)]);
      setEditing(null);
      setError("");
    } catch (e) {
      setError(say(e));
    }
    setBusy(false);
  };
  const del = async (id: number) => {
    try {
      await api.del(`/api/chat/notes/${id}`);
      setNotes((n) => (n ?? []).filter((x) => x.id !== id));
      if (editing?.id === id) setEditing(null);
    } catch (e) {
      setError(say(e));
    }
  };

  return (
    <>
      <div className="chat-notes" data-testid="chat-notes">
        <div className="chat-notes-only">Only you can see your notes.</div>
        <div className="chat-compose note">
          <textarea
            className="input"
            rows={3}
            maxLength={4000}
            value={text}
            placeholder="New note"
            aria-label="New note"
            data-testid="note-input"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void add();
            }}
          />
          <button type="button" className="btn btn-primary" disabled={busy || !text.trim()} onClick={() => void add()} data-testid="note-save">
            Save
          </button>
        </div>
        {error && (
          <div className="chat-error" role="alert">
            {error}
          </div>
        )}
        {notes === null ? (
          <div className="chat-empty">Loading…</div>
        ) : !notes.length ? (
          <div className="chat-empty">No notes yet</div>
        ) : (
          notes.map((n) =>
            editing?.id === n.id ? (
              <div className="chat-note editing" key={n.id}>
                <textarea
                  className="input"
                  rows={4}
                  maxLength={4000}
                  value={editing.text}
                  aria-label="Edit note"
                  autoFocus
                  onChange={(e) => setEditing({ id: n.id, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void save();
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setEditing(null);
                    }
                  }}
                />
                <div className="chat-note-actions">
                  <button type="button" className="btn btn-sm" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                  <button type="button" className="btn btn-sm btn-primary" disabled={busy || !editing.text.trim()} onClick={() => void save()}>
                    Save
                  </button>
                </div>
              </div>
            ) : (
              <div className="chat-note" key={n.id} data-testid="note">
                <div className="chat-note-body">{n.body}</div>
                <div className="chat-note-foot">
                  <span>
                    {dayLabel(n.updated_at)} · {timeOf(n.updated_at)}
                  </span>
                  <button type="button" className="icon-btn" aria-label="Edit note" title="Edit" onClick={() => setEditing({ id: n.id, text: n.body })}>
                    <Pencil size={14} />
                  </button>
                  <button type="button" className="icon-btn" aria-label="Delete note" title="Delete" onClick={() => void del(n.id)} data-testid="note-delete">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ),
          )
        )}
      </div>
    </>
  );
}
