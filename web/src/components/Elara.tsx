// Elara, the HR assistant: a floating button and a chat panel. Rendered once by Shell, so a
// conversation (and an answer still being written) carries on while people move between pages.
//
// Everything goes through our own server (/api/elara/*): the browser never talks to Anthropic
// or ElevenLabs. Answers stream in over server-sent events; voice comes back as an MP3 that is
// played from a blob: URL (the CSP allows media from blob:).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { ArrowUp, ArrowUpRight, BookOpen, Check, CircleCheck, Copy, GraduationCap, History, Loader2, MessageSquarePlus, Mic, Pencil, Play, RotateCcw, Send, Square, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { clipPath, stepsFor, TUTORIALS, tutorialFor } from "@shared/elara-tutorials";
import { afterOpening, openingWhenReady, spokenParts } from "@shared/elara-speech";
import { useAuth } from "../auth";
import { copyText, useAppConfig, useToast } from "../ui";
import { Markdown } from "./Markdown";
import { AI_PAGE_CAPS } from "../aiAccess";
import { useMic } from "./elara/mic";
import { MicBar } from "./elara/MicBar";
import { HUSH_EVENT, useTutor } from "./elara/Tutor";
import { ElaraCrystal, warmCrystal, type CrystalMode } from "@shared/web/elara/Crystal";
import { primeAudio } from "@shared/web/elara/voice-level";
import "../styles/elara.css";

const QUESTION_MAX = 2000;
const VOICE_PREF = "phr-elara-voice";
const PHONE = "(max-width: 760px)";

type Status = { enabled: boolean; voiceEnabled: boolean; voiceReason: string | null; dailyLeft: number | null; dailyLimit: number | null; listen?: boolean };
type Done = { conversationId: number; answer: string; tools: string[]; dailyLeft: number | null; clip?: string };
type Msg = {
  key: string;
  role: "user" | "assistant";
  text: string;
  /** Plain labels of the look-ups made ("Looking up candidates"). */
  tools: string[];
  state: "streaming" | "done" | "error" | "stopped";
  error?: string;
  /** The question an answer belongs to, so a failed one can be asked again. */
  question?: string;
};

let seq = 0;
const nextKey = () => `m${Date.now().toString(36)}${(seq++).toString(36)}`;

const readVoicePref = () => {
  try {
    return localStorage.getItem(VOICE_PREF) === "1";
  } catch {
    return false;
  }
};
const saveVoicePref = (on: boolean) => {
  try {
    localStorage.setItem(VOICE_PREF, on ? "1" : "0");
  } catch {
    /* private mode */
  }
};
const isPhone = () => typeof window !== "undefined" && window.matchMedia?.(PHONE).matches;

class Problem extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/** Reads an error reply from our API in the words the server chose. */
async function problemFrom(res: Response): Promise<Problem> {
  const j = (await res.json().catch(() => null)) as { error?: string } | null;
  if (res.status === 401) window.dispatchEvent(new Event("phr:unauthorised"));
  const fallback =
    res.status === 502 || res.status === 503 ? "Elara isn't available just now. Try again in a moment." : `Elara couldn't answer that (${res.status}). Try again.`;
  return new Problem(j?.error ?? fallback, res.status);
}

/** Words to be said, checked and counted by the server: the link the audio streams from as ElevenLabs makes it. */
async function voiceUrl(text: string): Promise<string> {
  const res = await fetch("/api/elara/voice/prepare", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw await problemFrom(res);
  return ((await res.json()) as { url: string }).url;
}

/** A later part of a reading, made in full while the part before is said (a blob: link; null if it couldn't be made). */
async function madePart(text: string): Promise<string | null> {
  try {
    const r = await fetch(await voiceUrl(text), { credentials: "same-origin" });
    if (!r.ok) return null;
    return URL.createObjectURL(await r.blob());
  } catch {
    return null;
  }
}

/**
 * Reading aloud (the owner, 15 Oct 2026: she stopped half way): the whole answer, in parts (shared/elara-speech.ts),
 * one after another through one player, so a phone that allowed the first part allows the rest. The next part is made
 * while she says this one, so there's no gap, and a part that can't be made or played is skipped, not the end.
 */
type Reading = { key: string; parts: string[]; at: number; more: boolean; idle: boolean; next: Promise<string | null> | null };

/** Server-sent events from a fetch body: calls onEvent for each complete `event:`/`data:` pair. */
async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: string, data: unknown) => void) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const flush = (chunk: string) => {
    let event = "message";
    const data: string[] = [];
    for (const line of chunk.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (!data.length) return;
    try {
      onEvent(event, JSON.parse(data.join("\n")));
    } catch {
      /* a malformed line is skipped, not fatal */
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      flush(buf.slice(0, i));
      buf = buf.slice(i + 2);
    }
  }
  if (buf.trim()) flush(buf);
}

/**
 * While an answer is being written, bold that has opened on the last line but not closed yet
 * is closed for now (or a bare "**" at the very end dropped), so "**Assessment" never shows
 * its asterisks for a moment.
 */
function closeBold(text: string) {
  const start = text.lastIndexOf("\n") + 1;
  const line = text.slice(start);
  if ((line.match(/\*\*/g) ?? []).length % 2 === 0) return text;
  const open = line.lastIndexOf("**");
  return line.slice(open + 2).trim() ? `${text}**` : text.slice(0, start + open) + line.slice(open + 2);
}

/**
 * An answer ready for the shared Markdown renderer, which has no links: in-app links
 * ([Thandi Mokoena](/candidates/12)) become bold names plus buttons under the answer, and
 * anything else (a web address) is shown as plain words. While the answer is still being
 * written, a link that has only half arrived is held back so it doesn't flash as raw text.
 */
function prepare(text: string, streaming: boolean) {
  let t = streaming ? closeBold(text.replace(/\[[^\]\n]*(\]\([^)\n]*)?$/, "")) : text;
  const links: { label: string; href: string }[] = [];
  t = t.replace(/(\*\*)?\[([^\]\n]+)\]\(([^)\s]+)\)(\*\*)?/g, (_m, open: string | undefined, label: string, href: string, close: string | undefined) => {
    // Only plain paths inside the app: never another site, "//host" or a "/\\host" trick.
    const inApp = /^\/(?![/\\])[\w\-./?=&%#]*$/.test(href);
    if (inApp && !links.some((l) => l.href === href)) links.push({ label, href });
    if (!inApp) return `${open ?? ""}${label}${close ?? ""}`;
    // In-app links stay as links (rendered by Markdown); bold markers around them are dropped.
    return `[${label}](${href})`;
  });
  return { text: t, links };
}

/** Plain text for the clipboard: the words, without link targets or bold markers. */
const plain = (text: string) =>
  text
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
    .replace(/\*\*/g, "")
    .trim();

/** Four starting questions that fit what this person's role can see. */
function suggestionsFor(can: (cap: string) => boolean) {
  const s: string[] = [];
  const recruits = can("recruit") || can("assess") || can("interview");
  if (recruits) s.push("What needs my attention today?");
  if (can("assess")) s.push("Which assessments are waiting for review?");
  if (can("interview")) s.push("Which interviews are coming up this week?");
  if (can("recruit")) s.push("How many applicants does each open vacancy have?");
  if (can("team")) s.push("Who is on leave this week?");
  if (can("team")) s.push("Which employees don't have a signed contract yet?");
  if (can("assess")) s.push("How do I send an assessment?");
  else if (can("interview")) s.push("How do I schedule an interview?");
  else if (can("team")) s.push("How do I make an employment letter?");
  s.push("Give me a quick summary of where things stand.");
  return s.slice(0, 4);
}

export function Elara() {
  const { me, can } = useAuth();
  const cfg = useAppConfig();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  // the Ask Elara button in the top bar opens her from any screen
  useEffect(() => {
    const ask = () => setOpen(true);
    // the team chat and Elara share the right-hand side: one opening closes the other
    const chat = () => setOpen(false);
    window.addEventListener("hr:ask-elara", ask);
    window.addEventListener("hr:chat-opened", chat);
    return () => {
      window.removeEventListener("hr:ask-elara", ask);
      window.removeEventListener("hr:chat-opened", chat);
    };
  }, []);
  useEffect(() => {
    if (open) window.dispatchEvent(new Event("hr:elara-opened"));
  }, [open]);
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [voiceOn, setVoiceOn] = useState(readVoicePref);
  const [playing, setPlaying] = useState<string | null>(null);
  const [voiceBusy, setVoiceBusy] = useState<string | null>(null);
  const [voiceEl, setVoiceEl] = useState<HTMLAudioElement | null>(null);
  const [view, setView] = useState<"chat" | "tutorials" | "chats">("chat");
  // the open chat's heading (every chat is kept and titled, the owner, 25 Oct 2026)
  const [chatTitle, setChatTitle] = useState<string | null>(null);
  const titleRef = useRef<string | null>(null);
  titleRef.current = chatTitle;
  const convRef = useRef<number | null>(null);
  convRef.current = conversationId;
  const tutor = useTutor();
  // A first visit: Elara introduces herself and offers the tour, once (the owner, 14 Oct 2026). Starting it, or "Not
  // now", is saved with the tour's progress, so she doesn't ask again; the tour stays under Tutorials.
  const [hello, setHello] = useState<"wait" | "show" | "gone">("wait");
  useEffect(() => {
    void tutor.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (hello === "wait" && tutor.state) setHello(tutor.state.progress.welcome ? "gone" : "show");
  }, [tutor.state, hello]);
  const notNow = () => {
    setHello("gone");
    void fetch("/api/elara/tutorials/welcome", { method: "PUT", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: 0 }) }).catch(() => {});
  };

  const fabRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrl = useRef<string | null>(null);
  const reading = useRef<Reading | null>(null);
  // the speaker as it is now, and a count of the times she was silenced: an answer still being written checks both
  // before it starts her voice, so turning the speaker off (or closing the panel) mid-answer keeps her quiet
  const voiceOnRef = useRef(voiceOn);
  voiceOnRef.current = voiceOn;
  const hush = useRef(0);

  // ------------------------------------------------------------ status and today's conversation

  const loadStatus = useCallback(async () => {
    setStatusError(null);
    try {
      const res = await fetch("/api/elara/status", { credentials: "same-origin" });
      if (!res.ok) throw await problemFrom(res);
      setStatus((await res.json()) as Status);
    } catch (e) {
      setStatusError((e as Error).message || "Couldn't reach the server. Check your internet connection.");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    loadStatus();
    if (loaded) return;
    setLoaded(true);
    fetch("/api/elara/conversation", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { conversation: { id: number; title: string | null; messages: { id: number; role: "user" | "assistant"; content: string; tools: string[] }[] } | null } | null) => {
        const c = d?.conversation;
        if (!c) return;
        setConversationId(c.id);
        setChatTitle(c.title);
        // Only fill in when nothing was asked in the meantime.
        setMsgs((cur) =>
          cur.length ? cur : c.messages.map((m) => ({ key: `s${m.id}`, role: m.role, text: m.content, tools: m.tools ?? [], state: "done" as const })),
        );
      })
      .catch(() => {
        /* an empty panel is fine */
      });
  }, [open, loaded, loadStatus]);

  // ------------------------------------------------------------ opening, closing, focus

  const close = useCallback(() => {
    setOpen(false);
    // back to the Ask Elara button in the top bar (the round button only shows while she is busy)
    requestAnimationFrame(() => (document.querySelector<HTMLElement>('[data-testid="ask-elara"]') ?? fabRef.current)?.focus());
  }, []);

  useEffect(() => {
    if (!open) return;
    const t = requestAnimationFrame(() => (inputRef.current ?? panelRef.current?.querySelector<HTMLElement>("button"))?.focus());
    // On a phone the panel fills the screen: the page behind it shouldn't scroll.
    document.documentElement.classList.add("elara-open");
    return () => {
      cancelAnimationFrame(t);
      document.documentElement.classList.remove("elara-open");
    };
  }, [open]);

  // Signing out (Shell unmounts) stops an answer in progress and any speech.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      hush.current++;
      reading.current = null;
      audioRef.current?.pause();
      if (audioUrl.current) URL.revokeObjectURL(audioUrl.current);
    },
    [],
  );

  const onPanelKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
      return;
    }
    // On a phone the panel is the whole screen, so Tab stays inside it.
    if (e.key === "Tab" && isPhone() && panelRef.current) {
      const f = [...panelRef.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), textarea:not([disabled]), [tabindex='0']")];
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  // ------------------------------------------------------------ keeping the newest words in view

  const onScroll = () => {
    const el = listRef.current;
    if (el) nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && nearBottom.current) el.scrollTop = el.scrollHeight;
  }, [msgs, open]);

  // ------------------------------------------------------------ voice

  const player = () => (audioRef.current ??= new Audio());

  const stopAudio = useCallback(() => {
    const r = reading.current;
    reading.current = null;
    void r?.next?.then((u) => u && URL.revokeObjectURL(u));
    const a = audioRef.current;
    if (a) {
      a.onended = a.onerror = null;
      a.pause();
      // stops the download too, so ElevenLabs stops making what won't be heard
      a.removeAttribute("src");
      a.load();
    }
    if (audioUrl.current) URL.revokeObjectURL(audioUrl.current);
    audioUrl.current = null;
    setPlaying(null);
    setVoiceEl(null);
  }, []);

  /** Quiet now, and the answer being written doesn't start her voice again; Play on an answer still plays it. */
  const silence = useCallback(() => {
    hush.current++;
    stopAudio();
  }, [stopAudio]);

  useEffect(() => {
    if (!open) silence();
  }, [open, silence]);

  // turning the tutorial's sound off quiets her here too
  useEffect(() => {
    window.addEventListener(HUSH_EVENT, silence);
    return () => window.removeEventListener(HUSH_EVENT, silence);
  }, [silence]);

  /** Plays one part of a reading; the next part is made meanwhile, and played when this one ends. */
  const playPart = useCallback(
    (r: Reading, src: string, onFail: () => void) => {
      const a = player();
      if (audioUrl.current) URL.revokeObjectURL(audioUrl.current);
      audioUrl.current = src.startsWith("blob:") ? src : null;
      a.onended = () => nextPartRef.current(r);
      a.onerror = () => reading.current === r && onFail();
      a.src = src;
      setVoiceEl(a);
      if (!r.next && r.at < r.parts.length) r.next = madePart(r.parts[r.at]);
      return a.play();
    },
    [],
  );

  const nextPart = useCallback(
    (r: Reading) => {
      if (reading.current !== r) return;
      if (r.at >= r.parts.length) {
        // the rest of the answer is still being written: carry on when it comes
        if (r.more) r.idle = true;
        else stopAudio();
        return;
      }
      const text = r.parts[r.at++];
      const made = r.next ?? madePart(text);
      r.next = null;
      void made.then((src) => {
        if (reading.current !== r) return void (src && URL.revokeObjectURL(src));
        if (!src) return nextPart(r);
        playPart(r, src, () => nextPart(r)).catch((e: Error) => {
          if (e?.name !== "AbortError" && reading.current === r) nextPart(r);
        });
      });
    },
    [stopAudio, playPart],
  );
  const nextPartRef = useRef(nextPart);
  nextPartRef.current = nextPart;

  /** The rest of an answer whose opening she's already saying ("" when there's no more). */
  const readOn = useCallback(
    (key: string, text: string) => {
      const r = reading.current;
      if (!r || r.key !== key || !r.more) return;
      r.parts.push(...spokenParts(text));
      r.more = false;
      if (r.idle) {
        r.idle = false;
        nextPart(r);
      } else if (!r.next && r.at > 0 && r.at < r.parts.length) r.next = madePart(r.parts[r.at]);
    },
    [nextPart],
  );

  /**
   * Reads `text` aloud from the start, whole. `more`: the answer is still being written, and readOn() brings the rest.
   * A recorded line (small talk, `clip`) plays at once; anything else is streamed as ElevenLabs makes it, so she starts
   * speaking in about a second (the owner, 14 Oct 2026).
   */
  const speak = useCallback(
    async (key: string, text: string, auto = false, clip?: string, more = false) => {
      stopAudio();
      const r: Reading = { key, parts: clip ? [text] : spokenParts(text), at: 0, more, idle: false, next: null };
      reading.current = r;
      if (!r.parts.length) {
        if (more) {
          r.idle = true;
          setPlaying(key);
        } else stopAudio();
        return;
      }
      setVoiceBusy(key);
      try {
        const src = clip ? clipPath(clip) : await voiceUrl(r.parts[0]);
        // Another answer was played (or Stop pressed) while this one was being prepared.
        if (reading.current !== r) return;
        r.at = 1;
        await playPart(r, src, () => {
          // a recorded line that isn't there (yet): say it in her voice instead
          if (clip) return void speakRef.current(key, text, auto);
          if (r.parts.length > 1 || r.more) return nextPart(r);
          stopAudio();
          toast("That answer couldn't be played just now. Press play to try again.", true);
        });
        setPlaying(key);
      } catch (e) {
        if (reading.current === r) stopAudio();
        const err = e as Error & { name?: string; status?: number };
        if (err.name === "AbortError") return;
        if (err.name === "NotAllowedError") {
          if (!auto) toast("Your browser blocked the sound. Press play to hear the answer.", true);
        } else if (auto) {
          // Don't repeat the same problem after every answer: reading aloud pauses until switched on again.
          setVoiceOn(false);
          toast(`${err.message || "Elara's voice isn't available just now."} Reading aloud is paused.`, true);
        } else toast(err.message || "Elara's voice isn't available just now.", true);
        // A paused voice (no key, out of credits, monthly allowance used) shows on the speaker button.
        if (err instanceof Problem && (err.status === 503 || err.status === 429)) loadStatus();
      } finally {
        setVoiceBusy((v) => (v === key ? null : v));
      }
    },
    [stopAudio, playPart, nextPart, toast, loadStatus],
  );
  const speakRef = useRef(speak);
  speakRef.current = speak;

  const voiceReady = !!status?.voiceEnabled;
  const toggleVoice = () => {
    // while she's talking (or about to), the speaker silences her first: an answer to a spoken question is read aloud
    // with the voice off, and pressing the speaker then must stop her, not switch reading aloud on (the owner, 24 Oct 2026)
    if (!voiceOnRef.current && (playing || voiceBusy || reading.current)) {
      silence();
      toast("Stopped.");
      return;
    }
    if (!voiceReady) {
      toast(status?.voiceReason ?? "Elara's voice is off.", true);
      return;
    }
    const on = !voiceOnRef.current;
    voiceOnRef.current = on;
    setVoiceOn(on);
    saveVoicePref(on);
    if (!on) silence();
    toast(on ? "Elara will read her answers aloud." : "Voice off. Answers stay in writing.");
  };

  // ------------------------------------------------------------ asking

  const patch = (key: string, fn: (m: Msg) => Msg) => setMsgs((ms) => ms.map((m) => (m.key === key ? fn(m) : m)));

  const ask = async (raw: string, replaceKey?: string, aloud = false) => {
    const question = raw.trim();
    if (!question || busy) return;
    if (question.length > QUESTION_MAX) {
      toast(`Keep it under ${QUESTION_MAX.toLocaleString("en-US")} characters.`, true);
      return;
    }
    const aKey = nextKey();
    const answer: Msg = { key: aKey, role: "assistant", text: "", tools: [], state: "streaming", question };
    setMsgs((ms) => {
      // "Try again" replaces the failed answer (and its question) instead of adding another pair.
      const kept = replaceKey ? ms.filter((m, i) => m.key !== replaceKey && !(ms[i + 1]?.key === replaceKey && m.role === "user")) : ms;
      return [...kept, { key: nextKey(), role: "user", text: question, tools: [], state: "done" }, answer];
    });
    if (!replaceKey) setDraft("");
    nearBottom.current = true;
    setBusy(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    // With her voice on, or asked aloud, she reads the answer's opening as soon as it's written, while the rest is
    // still coming (shared/elara-speech.ts); small talk plays its recorded line. Whether she may start is asked again
    // when the words come: the speaker may have been turned off, or the panel closed, in the meantime.
    const listening = voiceReady && (voiceOn || aloud);
    const hushAt = hush.current;
    const mayTalk = () => listening && (voiceOnRef.current || aloud) && hush.current === hushAt;
    // her answer will be read aloud: let the browser measure her voice for the crystal (this is still the click or key
    // that sent the question, which browsers ask for)
    if (listening) primeAudio();
    let sofar = "";
    let spoke = false;
    let opening = "";
    const finish = (d: Done) => {
      setConversationId(d.conversationId);
      // its heading is written just after the first answer: pick it up for the top of the panel
      if (!titleRef.current)
        window.setTimeout(() => {
          fetch(`/api/elara/conversations/${d.conversationId}`, { credentials: "same-origin" })
            .then((r) => (r.ok ? r.json() : null))
            .then((x: { conversation?: { id: number; title: string | null } } | null) => {
              if (x?.conversation?.title && convRef.current === x.conversation.id) setChatTitle(x.conversation.title);
            })
            .catch(() => {});
        }, 2500);
      setStatus((s) => (s ? { ...s, dailyLeft: d.dailyLeft } : s));
      patch(aKey, (m) => ({ ...m, text: d.answer, tools: d.tools?.length ? d.tools : m.tools, state: "done" }));
      if (!spoke && mayTalk()) {
        spoke = true;
        void speak(aKey, d.answer, true, d.clip);
      } else if (spoke) readOn(aKey, afterOpening(d.answer, opening));
    };
    const heard = (text: string) => {
      sofar += text;
      if (spoke || !mayTalk()) return;
      const ready = openingWhenReady(sofar, false, Infinity);
      if (ready) {
        spoke = true;
        opening = ready;
        void speak(aKey, ready, true, undefined, true);
      }
    };
    const fail = (message: string, code: number) => {
      patch(aKey, (m) => ({ ...m, state: "error", error: message }));
      if (code === 503) loadStatus();
      if (code === 429 && /daily limit/i.test(message)) setStatus((s) => (s ? { ...s, dailyLeft: 0 } : s));
    };

    try {
      const body = JSON.stringify({ question, conversationId, page: window.location.pathname, listening });
      const res = await fetch("/api/elara/chat/stream", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body,
        signal: ctrl.signal,
      });
      if (!res.ok) throw await problemFrom(res);
      if (!res.body) {
        // No streaming in this browser: ask for the whole answer in one go.
        const whole = await fetch("/api/elara/chat", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body, signal: ctrl.signal });
        if (!whole.ok) throw await problemFrom(whole);
        finish((await whole.json()) as Done);
        return;
      }
      let ended = false;
      await readEvents(res.body, (event, data) => {
        const d = data as Record<string, unknown>;
        if (event === "delta" && typeof d.text === "string") {
          patch(aKey, (m) => ({ ...m, text: m.text + d.text }));
          heard(d.text as string);
        }
        else if (event === "tool" && typeof d.label === "string") patch(aKey, (m) => (m.tools.includes(d.label as string) ? m : { ...m, tools: [...m.tools, d.label as string] }));
        else if (event === "done") {
          ended = true;
          finish(d as unknown as Done);
        } else if (event === "error") {
          ended = true;
          fail(String(d.message ?? "Elara couldn't answer that just now."), Number(d.status ?? 500));
        }
      });
      if (!ended) fail("The connection dropped before Elara finished. Try again.", 0);
    } catch (e) {
      if (ctrl.signal.aborted) patch(aKey, (m) => ({ ...m, state: "stopped" }));
      else if (e instanceof Problem) fail(e.message, e.status);
      else fail("Can't reach the server. Check your internet connection and try again.", 0);
    } finally {
      // stopped, or the connection dropped: she finishes what she has and stops there
      readOn(aKey, "");
      abortRef.current = null;
      setBusy(false);
      if (!isPhone()) inputRef.current?.focus();
    }
  };

  const stop = () => abortRef.current?.abort();

  const startNew = async () => {
    try {
      const r = await fetch("/api/elara/conversations", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: "{}" });
      if (!r.ok) throw await problemFrom(r);
      const d = (await r.json()) as { conversation: { id: number } };
      stopAudio();
      setConversationId(d.conversation.id);
      setChatTitle(null);
      setMsgs([]);
      setView("chat");
      inputRef.current?.focus();
    } catch (e) {
      toast((e as Error).message || "Couldn't start a new conversation. Try again.", true);
    }
  };

  /** Opens one of their saved chats, to read or carry on. */
  const openChat = async (id: number) => {
    try {
      const r = await fetch(`/api/elara/conversations/${id}`, { credentials: "same-origin" });
      if (!r.ok) throw await problemFrom(r);
      const d = (await r.json()) as { conversation: { id: number; title: string | null; messages: { id: number; role: "user" | "assistant"; content: string; tools: string[] }[] } };
      stopAudio();
      setConversationId(d.conversation.id);
      setChatTitle(d.conversation.title);
      setMsgs(d.conversation.messages.map((m) => ({ key: `s${m.id}`, role: m.role, text: m.content, tools: m.tools ?? [], state: "done" as const })));
      setView("chat");
      requestAnimationFrame(() => {
        if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
      });
    } catch (e) {
      toast((e as Error).message || "Couldn't open that chat. Try again.", true);
    }
  };

  const onInputKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (mic.listening) mic.sendNow();
      else if (!mic.active) ask(draft);
    }
  };

  // The box grows with the question, up to about six lines.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }, [draft, open]);

  // asking aloud (elara/mic.ts): what's heard so far shows in the box; it sends itself after a pause, and is answered aloud
  // asked aloud while she's still answering: it goes as soon as she's done
  const waiting = useRef<string | null>(null);
  const mic = useMic({
    server: !!status?.listen,
    onWords: setDraft,
    onSend: (text) => {
      if (busy) {
        waiting.current = text;
        setDraft(text);
      } else void ask(text, undefined, true);
    },
  });
  useEffect(() => {
    if (busy || !waiting.current) return;
    const text = waiting.current;
    waiting.current = null;
    void ask(text, undefined, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);
  // the microphone works whenever the panel is open (the owner, 25 Oct 2026: it was greyed out while she answered);
  // a question asked aloud while she's still writing waits for her to finish, then goes
  const micPress = () => {
    if (mic.listening) return mic.sendNow();
    if (mic.active) return;
    primeAudio();
    stopAudio();
    setDraft("");
    mic.start();
  };
  const cancelMic = mic.cancel;
  useEffect(() => {
    if (!open) cancelMic();
  }, [open, cancelMic]);

  // her crystal fetched while the browser is idle, so it's 3D the first time she opens
  useEffect(() => {
    if (me) warmCrystal();
  }, [me]);

  if (!me) return null;

  // what her crystal shows: speaking while a reading is under way (it settles in the pauses), listening while the
  // microphone is open, thinking while an answer or her voice is being prepared
  const face: CrystalMode = playing
    ? "speaking"
    : mic.listening || mic.state === "starting"
      ? "listening"
      : busy || voiceBusy || mic.hearing
        ? "thinking"
        : "idle";

  const enabled = status ? status.enabled : (cfg?.aiEnabled ?? true);
  const first = me.name.trim().split(/\s+/)[0] || me.name;
  const limitReached = status?.dailyLeft === 0;
  const over = draft.length > QUESTION_MAX;

  return (
    <>
      {hello === "show" && !open && !tutor.activeId && (
        <div className="elara-first no-print" role="dialog" aria-labelledby="elara-first-title" data-testid="elara-first-hello">
          <ElaraCrystal size={46} className="elara-first-face" />
          <div className="elara-first-body">
            <b id="elara-first-title">Hi {first}, I'm Elara.</b>
            <span>Shall I show you around?</span>
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                autoFocus
                onClick={() => {
                  primeAudio();
                  setHello("gone");
                  tutor.start("welcome");
                }}
              >
                <GraduationCap size={15} /> Show me around
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={notNow}>
                Not now
              </button>
            </div>
          </div>
        </div>
      )}
      {!open && (
        <button
          ref={fabRef}
          type="button"
          className={`elara-fab${enabled ? "" : " off"}${busy ? " busy" : ""}`}
          onClick={() => setOpen(true)}
          aria-label="Ask Elara, the HR assistant"
          aria-expanded={false}
          aria-controls="elara-panel"
          title={enabled ? "Ask Elara" : "Elara is off"}
        >
          {/* the button only shows while she's busy: no crystal (and no WebGL) while it's hidden */}
          {busy && <ElaraCrystal size={46} mode={face} />}
        </button>
      )}

      {open && (
        <div id="elara-panel" className="elara-panel" role="dialog" aria-modal="false" aria-labelledby="elara-title" ref={panelRef} onKeyDown={onPanelKey}>
          <div className="elara-head">
            <span className="elara-face" data-testid="elara-face">
              <ElaraCrystal size={42} mode={face} audio={voiceEl} />
            </span>
            <div className="elara-title">
              <h2 id="elara-title">Elara</h2>
              <span data-testid="elara-chat-title">{view === "chat" && chatTitle ? chatTitle : "Puriflow's HR assistant"}</span>
            </div>
            {enabled && (
              <button
                type="button"
                className={`icon-btn elara-voice${voiceReady && voiceOn ? " on" : ""}${voiceReady ? "" : " unavailable"}`}
                onClick={toggleVoice}
                aria-pressed={voiceReady ? voiceOn : undefined}
                aria-disabled={!voiceReady || undefined}
                aria-label={voiceReady ? (voiceOn ? "Read answers aloud: on" : "Read answers aloud: off") : `Voice unavailable. ${status?.voiceReason ?? ""}`}
                title={voiceReady ? (voiceOn ? "Voice on: answers are read aloud (click to turn off)" : "Voice off (click to have answers read aloud)") : (status?.voiceReason ?? "Voice is off")}
              >
                {voiceReady && voiceOn ? <Volume2 size={18} /> : <VolumeX size={18} />}
              </button>
            )}
            {enabled && (
              <button
                type="button"
                className={`icon-btn${view === "chats" ? " on" : ""}`}
                onClick={() => setView((v) => (v === "chats" ? "chat" : "chats"))}
                aria-pressed={view === "chats"}
                aria-label="Your chats"
                title="Your chats"
                data-testid="elara-chats"
              >
                <History size={18} />
              </button>
            )}
            <button
              type="button"
              className={`icon-btn${view === "tutorials" ? " on" : ""}`}
              onClick={() => {
                setView((v) => (v === "tutorials" ? "chat" : "tutorials"));
                void tutor.reload();
              }}
              aria-pressed={view === "tutorials"}
              aria-label="Tutorials"
              title="Tutorials"
              data-testid="elara-tutorials"
            >
              <GraduationCap size={18} />
            </button>
            {enabled && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => void startNew()}
                disabled={busy || (!msgs.length && view === "chat")}
                aria-label="New chat"
                title="New chat (this one is kept under Your chats)"
                data-testid="elara-new"
              >
                <MessageSquarePlus size={18} />
              </button>
            )}
            <button type="button" className="icon-btn" onClick={close} aria-label="Close Elara" title="Close (Esc)">
              <X size={19} />
            </button>
          </div>

          <div className="elara-body" ref={listRef} onScroll={onScroll} role="log" aria-live="polite" aria-relevant="additions">
            {view === "chats" ? (
              <ChatList current={conversationId} onOpen={(id) => void openChat(id)} onNew={() => void startNew()} onGone={(id) => {
                if (id === conversationId) {
                  setConversationId(null);
                  setChatTitle(null);
                  setMsgs([]);
                }
              }} onRenamed={(id, t) => id === conversationId && setChatTitle(t)} />
            ) : view === "tutorials" ? (
              <TutorialList
                can={can}
                progress={tutor.state?.progress ?? {}}
                onStart={(id) => {
                  primeAudio();
                  close();
                  setView("chat");
                  tutor.start(id);
                }}
                onRead={() => {
                  close();
                  setView("chat");
                }}
              />
            ) : !enabled ? (
              <div className="elara-off">
                <div className="callout t-info">
                  <b>Elara is off</b>{" "}
                  {AI_PAGE_CAPS.some((c) => can(c)) ? (
                    <>
                      An administrator needs to add ANTHROPIC_API_KEY (see <Link to="/ai" onClick={() => isPhone() && close()}>AI features</Link>).
                    </>
                  ) : (
                    <>An administrator needs to add ANTHROPIC_API_KEY: ask the Senior Manager.</>
                  )}
                </div>
              </div>
            ) : (
              <>
                {statusError && (
                  <div className="callout t-warn elara-note">
                    {statusError}{" "}
                    <button type="button" className="btn btn-sm" onClick={loadStatus}>
                      Try again
                    </button>
                  </div>
                )}
                {!msgs.length && (
                  <div className="elara-hello">
                    <p className="elara-greet">Hi {first}, I'm Elara.</p>
                    <p className="elara-tagline">Recruit with clarity. Hire with confidence.</p>
                    {!tutor.state?.progress.welcome?.completed && (
                      <button type="button" className="btn btn-sm elara-tour" onClick={() => { primeAudio(); close(); tutor.start("welcome"); }}>
                        <GraduationCap size={15} /> Take the tour
                      </button>
                    )}
                    <ul className="elara-suggest" aria-label="Suggested questions">
                      {suggestionsFor(can).map((s) => (
                        <li key={s}>
                          <button type="button" className="elara-chip" onClick={() => ask(s)} disabled={busy || limitReached}>
                            {s}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {msgs.map((m) =>
                  m.role === "user" ? (
                    <div key={m.key} className="elara-q">
                      <span className="sr-only">You asked: </span>
                      {m.text}
                    </div>
                  ) : (
                    <Answer
                      key={m.key}
                      m={m}
                      canSpeak={voiceReady}
                      playing={playing === m.key}
                      loadingVoice={voiceBusy === m.key}
                      onPlay={() => speak(m.key, m.text)}
                      onStop={stopAudio}
                      onRetry={() => m.question && ask(m.question, m.key)}
                      onCopy={async () => {
                        try {
                          await copyText(plain(m.text));
                          toast("Copied.");
                        } catch {
                          toast("Couldn't copy. Select the text and copy it instead.", true);
                        }
                      }}
                      onLink={() => isPhone() && close()}
                      busy={busy}
                    />
                  ),
                )}
              </>
            )}
          </div>

          {enabled && view === "chat" && (
            <form
              className="elara-foot"
              onSubmit={(e) => {
                e.preventDefault();
                if (!mic.active) ask(draft);
              }}
            >
              {limitReached ? (
                <div className="callout t-warn elara-note">That's today's questions used up. Back tomorrow.</div>
              ) : (
                <>
                  <MicBar mic={mic} />
                  <div className="elara-input">
                    <label htmlFor="elara-q" className="sr-only">
                      Ask Elara
                    </label>
                    <textarea
                      id="elara-q"
                      ref={inputRef}
                      rows={1}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={onInputKey}
                      placeholder={mic.active ? "Listening…" : isPhone() ? "Ask Elara…" : "Ask about a candidate, vacancy or employee…"}
                      maxLength={QUESTION_MAX + 200}
                      aria-describedby="elara-hint"
                      aria-invalid={over || undefined}
                    />
                    {mic.supported && (
                      <button
                        type="button"
                        className={`elara-mic${mic.active ? " on" : ""}`}
                        onClick={micPress}
                        disabled={mic.hearing || mic.state === "starting"}
                        aria-pressed={mic.listening}
                        aria-label={mic.listening ? "Send what you said" : "Ask aloud"}
                        title={mic.listening ? "Send now" : "Ask aloud"}
                        data-testid="elara-mic"
                      >
                        {mic.hearing || mic.state === "starting" ? <Loader2 size={16} className="elara-spin" /> : mic.listening ? <Send size={15} /> : <Mic size={17} />}
                      </button>
                    )}
                    {busy ? (
                      <button type="button" className="elara-send stop" onClick={stop} aria-label="Stop the answer" title="Stop">
                        <Square size={14} fill="currentColor" />
                      </button>
                    ) : (
                      <button type="submit" className="elara-send" disabled={!draft.trim() || over || mic.active} aria-label="Send" title="Send (Enter)">
                        <ArrowUp size={18} />
                      </button>
                    )}
                  </div>
                  <div className="elara-hint" id="elara-hint">
                    {over ? (
                      <span className="elara-over">
                        {draft.length.toLocaleString("en-US")} of {QUESTION_MAX.toLocaleString("en-US")} characters: shorten your question.
                      </span>
                    ) : (
                      <>
                        {status?.dailyLeft != null && status.dailyLeft <= 20 && (
                          <span>
                            {status.dailyLeft} question{status.dailyLeft === 1 ? "" : "s"} left today
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </>
              )}
            </form>
          )}
        </div>
      )}
    </>
  );
}

function Answer({
  m,
  canSpeak,
  playing,
  loadingVoice,
  onPlay,
  onStop,
  onRetry,
  onCopy,
  onLink,
  busy,
}: {
  m: Msg;
  canSpeak: boolean;
  playing: boolean;
  loadingVoice: boolean;
  onPlay: () => void;
  onStop: () => void;
  onRetry: () => void;
  onCopy: () => void;
  onLink: () => void;
  busy: boolean;
}) {
  const streaming = m.state === "streaming";
  const { text, links } = prepare(m.text, streaming);
  const lookingUp = streaming && !text.trim();
  return (
    <div className="elara-a" aria-busy={streaming || undefined}>
      {m.tools.length > 0 && (
        <ul className="elara-tools" aria-label="Look-ups">
          {m.tools.map((t, i) => {
            const running = streaming && i === m.tools.length - 1 && !text.trim();
            return (
              <li key={t} className={running ? "running" : ""}>
                {running ? <Loader2 size={12} className="elara-spin" aria-hidden="true" /> : <Check size={12} aria-hidden="true" />}
                {running ? `${t}…` : t}
              </li>
            );
          })}
        </ul>
      )}
      {lookingUp && !m.tools.length && (
        <div className="elara-thinking" aria-label="Elara is working on it">
          <i />
          <i />
          <i />
        </div>
      )}
      {text.trim() && (
        <div className="elara-answer">
          <Markdown
            text={text}
            link={(label, href, key) =>
              // only pages of this app: an answer drawn from a CV or a note can't send anyone to another site
              /^\/(?!\/)/.test(href) ? (
                <Link key={key} to={href} onClick={onLink}>
                  {label}
                </Link>
              ) : (
                <span key={key}>{label}</span>
              )
            }
          />
          {streaming && <span className="elara-caret" aria-hidden="true" />}
        </div>
      )}
      {m.state === "stopped" && <div className="dim">{m.text.trim() ? "Stopped before the end." : "Stopped."}</div>}
      {m.state === "error" && (
        <div className="callout t-bad elara-error">
          <span>{m.error}</span>
          {m.question && (
            <button type="button" className="btn btn-sm" onClick={onRetry} disabled={busy}>
              <RotateCcw size={14} /> Try again
            </button>
          )}
        </div>
      )}
      {!streaming && links.length > 0 && (
        <div className="elara-links" aria-label="Open in the app">
          {links.slice(0, 6).map((l) => (
            <Link key={l.href} to={l.href} className="elara-link" onClick={onLink}>
              {l.label}
              <ArrowUpRight size={13} aria-hidden="true" />
            </Link>
          ))}
        </div>
      )}
      {m.state === "done" && m.text.trim() && (
        <div className="elara-actions">
          {canSpeak &&
            (playing ? (
              <button type="button" className="btn btn-sm btn-ghost" onClick={onStop} aria-label="Stop reading aloud">
                <Square size={12} fill="currentColor" /> Stop
              </button>
            ) : (
              <button type="button" className="btn btn-sm btn-ghost" onClick={onPlay} disabled={loadingVoice} aria-label="Read this answer aloud">
                {loadingVoice ? <Loader2 size={14} className="elara-spin" /> : <Play size={14} />} {loadingVoice ? "Getting voice…" : "Play"}
              </button>
            ))}
          <button type="button" className="btn btn-sm btn-ghost" onClick={onCopy} aria-label="Copy this answer">
            <Copy size={14} /> Copy
          </button>
        </div>
      )}
    </div>
  );
}

/** The tutorials this person's role covers, by menu group, with where they got to. Each can be heard, or read as its
 *  written guide (/help). */
type ChatRow = { id: number; title: string; updated_at: string; messages: number };

/** When a chat was last used: the time today, "Yesterday", or the date (South African time). */
function chatWhen(iso: string) {
  const d = new Date(iso);
  const day = (x: Date) => x.toLocaleDateString("en-ZA", { timeZone: "Africa/Johannesburg" });
  const today = new Date();
  if (day(d) === day(today)) return d.toLocaleTimeString("en-ZA", { timeZone: "Africa/Johannesburg", hour: "2-digit", minute: "2-digit" });
  if (day(d) === day(new Date(today.getTime() - 86_400_000))) return "Yesterday";
  return d.toLocaleDateString("en-ZA", { timeZone: "Africa/Johannesburg", day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

/** Every chat they've had with Elara, newest first: open one to read or carry on, rename it, or delete it. */
function ChatList({
  current,
  onOpen,
  onNew,
  onGone,
  onRenamed,
}: {
  current: number | null;
  onOpen: (id: number) => void;
  onNew: () => void;
  onGone: (id: number) => void;
  onRenamed: (id: number, title: string) => void;
}) {
  const toast = useToast();
  const [rows, setRows] = useState<ChatRow[] | null>(null);
  const [find, setFind] = useState("");
  const [editing, setEditing] = useState<{ id: number; title: string } | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const load = useCallback(() => {
    fetch("/api/elara/conversations", { credentials: "same-origin" })
      .then(async (r) => (r.ok ? ((await r.json()) as { conversations: ChatRow[] }) : Promise.reject(await problemFrom(r))))
      .then((d) => setRows(d.conversations))
      .catch((e) => (setRows([]), toast((e as Error).message || "Couldn't load your chats.", true)));
  }, [toast]);
  useEffect(load, [load]);
  const send = async (method: "PATCH" | "DELETE", id: number, body?: unknown) => {
    const r = await fetch(`/api/elara/conversations/${id}`, {
      method,
      credentials: "same-origin",
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) throw await problemFrom(r);
  };
  const rename = async () => {
    if (!editing) return;
    const title = editing.title.trim();
    if (!title) return setEditing(null);
    try {
      await send("PATCH", editing.id, { title });
      setRows((rs) => rs?.map((x) => (x.id === editing.id ? { ...x, title } : x)) ?? rs);
      onRenamed(editing.id, title);
      setEditing(null);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const remove = async (id: number) => {
    try {
      await send("DELETE", id);
      setRows((rs) => rs?.filter((x) => x.id !== id) ?? rs);
      setDeleting(null);
      onGone(id);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const q = find.trim().toLowerCase();
  const shown = (rows ?? []).filter((x) => !q || x.title.toLowerCase().includes(q));
  return (
    <div className="elara-chats" data-testid="elara-chat-list">
      <div className="elara-chats-top">
        <button type="button" className="btn btn-sm btn-primary" onClick={onNew}>
          <MessageSquarePlus size={15} /> New chat
        </button>
        {(rows?.length ?? 0) > 6 && (
          <input className="input" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a chat" aria-label="Find a chat" />
        )}
      </div>
      {rows === null ? (
        <div className="elara-chats-empty">
          <Loader2 size={18} className="spin" />
        </div>
      ) : !shown.length ? (
        <div className="elara-chats-empty muted">{rows.length ? "No chat with that name" : "No chats yet"}</div>
      ) : (
        <ul className="elara-chats-list">
          {shown.map((x) => (
            <li key={x.id} className={x.id === current ? "on" : ""}>
              {editing?.id === x.id ? (
                <form
                  className="elara-chat-edit"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void rename();
                  }}
                >
                  <input className="input" value={editing.title} maxLength={80} autoFocus onChange={(e) => setEditing({ id: x.id, title: e.target.value })} aria-label="Chat name" />
                  <button type="submit" className="icon-btn" aria-label="Save name">
                    <Check size={16} />
                  </button>
                  <button type="button" className="icon-btn" aria-label="Cancel" onClick={() => setEditing(null)}>
                    <X size={16} />
                  </button>
                </form>
              ) : deleting === x.id ? (
                <div className="elara-chat-delete" role="alert">
                  <span>Delete “{x.title}”?</span>
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => void remove(x.id)}>
                    Delete
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setDeleting(null)}>
                    Keep
                  </button>
                </div>
              ) : (
                <>
                  <button type="button" className="elara-chat-open" onClick={() => onOpen(x.id)} aria-current={x.id === current || undefined}>
                    <span className="elara-chat-title">{x.title}</span>
                    <span className="elara-chat-when">{chatWhen(x.updated_at)}</span>
                  </button>
                  <button type="button" className="icon-btn" aria-label={`Rename “${x.title}”`} title="Rename" onClick={() => setEditing({ id: x.id, title: x.title })}>
                    <Pencil size={14} />
                  </button>
                  <button type="button" className="icon-btn" aria-label={`Delete “${x.title}”`} title="Delete" onClick={() => setDeleting(x.id)}>
                    <Trash2 size={14} />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TutorialList({
  can,
  progress,
  onStart,
  onRead,
}: {
  can: (cap: string) => boolean;
  progress: Record<string, { step: number; completed: boolean }>;
  onStart: (id: string) => void;
  onRead: () => void;
}) {
  const mine = TUTORIALS.filter((t) => tutorialFor(t, can));
  const areas = [...new Set(mine.map((t) => t.area))];
  return (
    <div className="elara-tutorials" data-testid="elara-tutorial-list">
      {areas.map((area) => (
        <section key={area}>
          <h3>{area}</h3>
          <ul>
            {mine
              .filter((t) => t.area === area)
              .map((t) => {
                const p = progress[t.id];
                const steps = stepsFor(t, can);
                const at = p ? steps.filter((i) => i <= p.step).length : 0;
                const started = p && !p.completed && p.step > 0;
                return (
                  <li key={t.id}>
                    <button type="button" onClick={() => onStart(t.id)}>
                      <span className="grow">
                        <b>{t.title}</b>
                        <span>{t.blurb}</span>
                      </span>
                      <span className={`elara-tut-state${p?.completed ? " done" : ""}`}>
                        {p?.completed ? <CircleCheck size={17} aria-label="Done" /> : started ? `${Math.max(1, at)}/${steps.length}` : `${steps.length} steps`}
                      </span>
                    </button>
                    <Link className="elara-tut-read" to={`/help/${t.id}`} onClick={onRead} aria-label={`Read: ${t.title}`} data-testid={`elara-read-${t.id}`}>
                      <BookOpen size={15} /> Read
                    </Link>
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
      <Link className="elara-tut-all" to="/help" onClick={onRead}>
        <BookOpen size={15} /> All guides
      </Link>
    </div>
  );
}
