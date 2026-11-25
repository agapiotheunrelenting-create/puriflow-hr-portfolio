// Integrity guard for the candidate test page. A web page cannot lock a
// computer, so this does three things: makes cheating inconvenient (full
// screen, no copy/paste, no shortcuts), records every attempt to leave the test,
// and reports them to the server, which counts warnings and can auto-submit.
import { useEffect, useRef } from "react";

export type GuardEvent = { kind: string; at: string; detail?: Record<string, unknown> };

export const fsElement = () =>
  document.fullscreenElement ?? (document as unknown as { webkitFullscreenElement?: Element }).webkitFullscreenElement ?? null;

export async function enterFullscreen() {
  const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };
  try {
    if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: "hide" } as FullscreenOptions);
    else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
    return true;
  } catch {
    return false;
  }
}

export async function exitFullscreen() {
  try {
    if (fsElement()) await document.exitFullscreen();
  } catch {
    /* ignore */
  }
}

/** True on phones and touch-only tablets, where the test cannot be held to the same rules. */
export function unsuitableDevice() {
  const fine = window.matchMedia?.("(pointer: fine)").matches;
  const small = Math.min(window.screen.width, window.screen.height) < 600 || window.innerWidth < 900;
  return !fine || small;
}

const BLOCKED_KEYS = new Set(["c", "v", "x", "a", "p", "s", "u", "f", "g", "j", "o", "n", "t", "w", "r"]);

export function useGuard(active: boolean, report: (e: GuardEvent) => void, onFullscreenChange: (on: boolean) => void) {
  const reportRef = useRef(report);
  reportRef.current = report;
  const fsRef = useRef(onFullscreenChange);
  fsRef.current = onFullscreenChange;

  useEffect(() => {
    if (!active) return;
    const now = () => new Date().toISOString();
    const send = (kind: string, detail?: Record<string, unknown>) => reportRef.current({ kind, at: now(), detail });

    let hiddenAt = 0;
    let blurTimer: number | undefined;
    let blurredAt = 0;
    let offlineAt = 0;

    // Hidden for less than a second (a full-screen switch, a system flicker) is noted, not held against anyone.
    let hiddenTimer: number | undefined;
    let hiddenSent = false;
    const onVis = () => {
      if (document.visibilityState === "hidden") {
        window.clearTimeout(blurTimer);
        window.clearTimeout(hiddenTimer);
        hiddenAt = Date.now();
        hiddenSent = false;
        hiddenTimer = window.setTimeout(() => {
          if (document.visibilityState !== "hidden") return;
          hiddenSent = true;
          send("tab_hidden");
        }, 1000);
      } else if (hiddenAt) {
        window.clearTimeout(hiddenTimer);
        const ms = Date.now() - hiddenAt;
        if (hiddenSent || ms >= 1000) {
          if (!hiddenSent) send("tab_hidden");
          send("focus_return", { seconds: Math.round(ms / 1000) });
        } else send("away_blip", { ms });
        hiddenAt = 0;
      }
    };
    const onBlur = () => {
      blurredAt = Date.now();
      window.clearTimeout(blurTimer);
      // Another window or app took focus (and the tab did not simply hide).
      blurTimer = window.setTimeout(() => {
        if (document.visibilityState === "visible" && !document.hasFocus()) send("window_blur");
      }, 1500);
    };
    const onFocus = () => {
      window.clearTimeout(blurTimer);
      if (blurredAt && Date.now() - blurredAt > 1500) send("focus_return", { seconds: Math.round((Date.now() - blurredAt) / 1000) });
      blurredAt = 0;
    };
    const onFs = () => {
      const on = !!fsElement();
      fsRef.current(on);
      if (!on) send("fullscreen_exit");
      else send("fullscreen_enter");
    };
    const block = (kind: string) => (e: Event) => {
      e.preventDefault();
      send(kind);
    };
    const onCopy = block("copy_blocked");
    const onCut = block("copy_blocked");
    const onPaste = block("paste_blocked");
    const onDrop = block("drop_blocked");
    const onContext = (e: Event) => e.preventDefault();
    const onDragStart = (e: Event) => e.preventDefault();
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === "F12" || (mod && e.shiftKey && ["i", "j", "c", "k"].includes(k)) || (e.metaKey && e.altKey && ["i", "j", "c"].includes(k))) {
        e.preventDefault();
        send("devtools_shortcut");
        return;
      }
      if (mod && BLOCKED_KEYS.has(k)) {
        // allow undo/redo/select-all inside a text box only for Ctrl+A
        const inText = (e.target as HTMLElement)?.closest?.("textarea, input");
        if (k === "a" && inText) return;
        e.preventDefault();
        if (["c", "v", "x"].includes(k)) send(k === "v" ? "paste_blocked" : "copy_blocked");
      }
      if (e.key === "F5" || (mod && k === "r")) e.preventDefault();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "PrintScreen") send("screenshot_key");
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    const onOffline = () => {
      offlineAt = Date.now();
      send("offline");
    };
    const onOnline = () => {
      send("online", { offlineSeconds: offlineAt ? Math.round((Date.now() - offlineAt) / 1000) : 0 });
      offlineAt = 0;
    };
    let resizeTimer: number | undefined;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (fsElement()) return;
        if (window.innerWidth < window.screen.availWidth * 0.75) send("window_small", { w: window.innerWidth, screen: window.screen.availWidth });
      }, 800);
    };

    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("fullscreenchange", onFs);
    document.addEventListener("webkitfullscreenchange", onFs);
    document.addEventListener("copy", onCopy, true);
    document.addEventListener("cut", onCut, true);
    document.addEventListener("paste", onPaste, true);
    document.addEventListener("drop", onDrop, true);
    document.addEventListener("contextmenu", onContext, true);
    document.addEventListener("dragstart", onDragStart, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    window.addEventListener("resize", onResize);

    // facts worth recording once
    const scr = window.screen as Screen & { isExtended?: boolean };
    if (scr.isExtended) send("second_screen");

    // browser extensions that add themselves to the page (writing helpers, AI sidebars): each recorded once
    const found = new Set<string>();
    let extTimer: number | undefined;
    const checkExtensions = () => {
      for (const name of extensionsOnPage()) {
        if (found.has(name)) continue;
        found.add(name);
        send("extension_found", { name });
      }
    };
    const watch = new MutationObserver(() => {
      window.clearTimeout(extTimer);
      extTimer = window.setTimeout(checkExtensions, 400);
    });
    watch.observe(document.documentElement, { childList: true, attributes: true, attributeFilter: EXTENSION_ATTRS });
    if (document.body) watch.observe(document.body, { childList: true, attributes: true, attributeFilter: EXTENSION_ATTRS });
    checkExtensions();

    return () => {
      watch.disconnect();
      window.clearTimeout(extTimer);
      window.clearTimeout(hiddenTimer);
      window.clearTimeout(blurTimer);
      window.clearTimeout(resizeTimer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("fullscreenchange", onFs);
      document.removeEventListener("webkitfullscreenchange", onFs);
      document.removeEventListener("copy", onCopy, true);
      document.removeEventListener("cut", onCut, true);
      document.removeEventListener("paste", onPaste, true);
      document.removeEventListener("drop", onDrop, true);
      document.removeEventListener("contextmenu", onContext, true);
      document.removeEventListener("dragstart", onDragStart, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("resize", onResize);
    };
  }, [active]);
}

/** Marks writing helpers leave on the page itself. */
const EXTENSION_ATTRS = ["data-gr-ext-installed", "data-new-gr-c-s-check-loaded", "data-lt-installed"];
const OWN = new Set(["HEAD", "BODY", "SCRIPT", "STYLE", "LINK", "META", "NOSCRIPT", "TEMPLATE", "TITLE"]);

/** Extensions present on the test page: known writing helpers by name, anything else added around the test by its tag. */
export function extensionsOnPage(doc: Document = document): string[] {
  const html = doc.documentElement;
  const body = doc.body;
  const out: string[] = [];
  const has = (sel: string) => !!doc.querySelector(sel);
  if (
    html.hasAttribute("data-gr-ext-installed") ||
    body?.hasAttribute("data-gr-ext-installed") ||
    body?.hasAttribute("data-new-gr-c-s-check-loaded") ||
    has("grammarly-desktop-integration, grammarly-extension, grammarly-popups, grammarly-mirror")
  )
    out.push("Grammarly");
  if (html.hasAttribute("data-lt-installed") || has("lt-toolbar, lt-highlighter, lt-div, lt-mirror")) out.push("LanguageTool");
  const around = [...Array.from(html.children), ...Array.from(body?.children ?? [])];
  for (const el of around) {
    if (OWN.has(el.tagName) || el.id === "root" || el.classList.contains("modal-shade") || el.hasAttribute("data-phr")) continue;
    const tag = el.tagName.toLowerCase();
    if (/^(grammarly|lt-)/.test(tag)) continue;
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/)[0] : "";
    out.push(`${tag}${el.id ? `#${el.id}` : ""}${cls ? `.${cls}` : ""}`.slice(0, 60));
  }
  return Array.from(new Set(out));
}

export const EVENT_LABELS: Record<string, string> = {
  tab_hidden: "Switched tab or minimised the browser",
  window_blur: "Clicked into another window or app",
  fullscreen_exit: "Left full-screen mode",
  fullscreen_enter: "Returned to full screen",
  focus_return: "Came back to the test",
  copy_blocked: "Tried to copy",
  paste_blocked: "Tried to paste",
  drop_blocked: "Tried to drag text in",
  devtools_shortcut: "Tried to open developer tools",
  screenshot_key: "Pressed Print Screen",
  second_screen: "A second screen is connected",
  window_small: "Shrank the browser window",
  typing_burst: "Text appeared faster than typing (possible paste)",
  resumed: "Re-opened the test after its window closed",
  double_start: "Start was pressed twice within seconds (no warning given)",
  second_window: "Tried to open the test in a second window",
  other_device: "Tried to open the test on another device",
  device_allowed: "Allowed to continue on another device",
  device_moved: "Continued on another device (allowed)",
  away_blip: "Away for under a second (not counted)",
  extension_found: "A browser extension was on the test page",
  text_injected: "Text appeared in an answer without being typed",
  answered_after_away: "Answered soon after coming back",
  late_save: "Answers kept offline were saved after the connection came back",
  notice: "Notice sent",
  time_added: "Time given back",
  offline: "Lost internet connection",
  online: "Internet connection restored",
  started: "Started the test",
  submitted: "Submitted",
};

/** How many characters a change put in: what is new between the parts that stayed the same. */
export function insertedLength(prev: string, next: string) {
  const max = Math.min(prev.length, next.length);
  let a = 0;
  while (a < max && prev[a] === next[a]) a++;
  let b = 0;
  while (b < max - a && prev[prev.length - 1 - b] === next[next.length - 1 - b]) b++;
  return Math.max(0, next.length - a - b);
}

/**
 * What a change to an answer box was: typed ("ok"), a burst no keyboard makes ("burst", a warning), or text put there
 * by software ("injected": the test ends and HR checks it). Undo and redo bring back the candidate's own words, and
 * a held-down key repeats one character at a time, so neither counts.
 */
export function judgeInput(o: { inserted: number; trusted: boolean; inputType?: string; recent: { at: number; n: number }[]; now: number; repeat?: boolean }) {
  if (o.inserted <= 0 || o.inputType === "historyUndo" || o.inputType === "historyRedo") return "ok" as const;
  if (!o.trusted && o.inserted >= 20) return "injected" as const; // written by a script, not the keyboard
  if (o.inserted >= 100) return "injected" as const; // a paragraph at once
  if (!o.repeat && o.recent.filter((r) => o.now - r.at <= 2000).reduce((n, r) => n + r.n, 0) + o.inserted >= 70) return "injected" as const; // faster than anyone types
  if (o.inserted > 25) return "burst" as const;
  return "ok" as const;
}
