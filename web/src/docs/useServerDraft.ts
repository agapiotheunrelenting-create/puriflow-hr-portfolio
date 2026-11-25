// Autosave a form on the server while it is being filled in (master spec §8, §26). Navigating away,
// closing the tab or opening the form on another device loses nothing: the draft is restored when
// the same form (kind + key) is opened again, until it is discarded or the document is saved.
import { useCallback, useEffect, useRef, useState } from "react";
import { DRAFT_KEY_RE, DRAFT_KIND_RE } from "@shared/docmodel";
import { ApiError, api } from "../api";
import { SA_TZ } from "@shared/sa-time";

export type DraftStatus = "off" | "loading" | "idle" | "dirty" | "saving" | "saved" | "offline" | "error" | "conflict";

type Stored<T> = { data: T; updatedAt: string; revision: number; title: string | null };

export type ServerDraft<T> = {
  value: T;
  /** Change the form; it is saved on the server a moment after typing stops. */
  setValue: (next: T | ((prev: T) => T)) => void;
  status: DraftStatus;
  /** when the server last saved it */
  savedAt: string | null;
  /** set when an earlier draft was found and put back in the form */
  restored: { at: string } | null;
  error: string | null;
  /** save now (e.g. before leaving on purpose) */
  saveNow: () => Promise<void>;
  /** throw the draft away and go back to the initial values */
  discard: () => Promise<void>;
  /** after a conflict: load the newer copy from the server */
  reload: () => Promise<void>;
  /** after a conflict: keep this window's copy */
  overwrite: () => Promise<void>;
  dismissRestored: () => void;
};

/**
 * Server-side draft for a form. `key` names this particular form (e.g. `new:employee:12` or `doc:45`);
 * pass null until it is known (nothing is saved meanwhile). `initial` is used when there is no draft.
 */
export function useServerDraft<T>(kind: string, key: string | null, initial: T, opts: { title?: string | null; delayMs?: number } = {}): ServerDraft<T> {
  const delay = opts.delayMs ?? 1200;
  const valid = !!key && DRAFT_KIND_RE.test(kind) && DRAFT_KEY_RE.test(key);
  const url = valid ? `/api/docs/drafts/${encodeURIComponent(kind)}/${encodeURIComponent(key!)}` : null;

  // the latest initial values (read when a form opens without a draft, or is discarded)
  const initialRef = useRef(initial);
  initialRef.current = initial;
  const [value, setValueState] = useState<T>(initial);
  const [status, setStatus] = useState<DraftStatus>(url ? "loading" : "off");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [restored, setRestored] = useState<{ at: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const revision = useRef<number | null>(null);
  const pending = useRef<{ data: T } | null>(null);
  const latest = useRef<T>(initial);
  const timer = useRef<number | undefined>(undefined);
  const retry = useRef<number | undefined>(undefined);
  const saving = useRef(false);
  const titleRef = useRef(opts.title ?? null);
  titleRef.current = opts.title ?? null;
  const urlRef = useRef(url);
  urlRef.current = url;
  const loaded = useRef(false);

  const save = useCallback(async (force = false): Promise<void> => {
    const u = urlRef.current;
    if (!u || !pending.current || !loaded.current) return;
    if (saving.current) {
      // one save at a time; the newest value goes when this one returns
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void save(force), 300);
      return;
    }
    const { data } = pending.current;
    pending.current = null;
    saving.current = true;
    setStatus("saving");
    try {
      const r = await api.put<{ updatedAt: string; revision: number }>(u, { data, title: titleRef.current, baseRevision: revision.current, force });
      if (urlRef.current !== u) return;
      revision.current = r.revision;
      setSavedAt(r.updatedAt);
      setError(null);
      setStatus(pending.current ? "dirty" : "saved");
    } catch (e) {
      pending.current ??= { data };
      const err = e as ApiError;
      setError(err.message);
      if (err.status === 409) setStatus("conflict");
      else if (err.status === 0 || err.status >= 500) {
        setStatus("offline");
        window.clearTimeout(retry.current);
        retry.current = window.setTimeout(() => void save(), 10_000);
      } else setStatus("error");
    } finally {
      saving.current = false;
    }
  }, []);

  /** Leaving the page or the form: send what is unsaved even though the page is going away. */
  const flushOnLeave = useCallback((to?: string | null) => {
    const u = to === undefined ? urlRef.current : to;
    if (!u || !pending.current || !loaded.current) return;
    const body = JSON.stringify({ data: pending.current.data, title: titleRef.current, baseRevision: revision.current });
    pending.current = null;
    try {
      void fetch(u, { method: "PUT", credentials: "same-origin", keepalive: body.length < 60_000, headers: { "content-type": "application/json" }, body });
    } catch {
      /* the next visit restores the last autosave */
    }
  }, []);

  // load the draft for this form (again when the key changes)
  useEffect(() => {
    loaded.current = false;
    revision.current = null;
    pending.current = null;
    setRestored(null);
    setSavedAt(null);
    setError(null);
    if (!url) {
      setStatus("off");
      return;
    }
    let live = true;
    setStatus("loading");
    api
      .get<{ draft: Stored<T> | null }>(url)
      .then((r) => {
        if (!live) return;
        loaded.current = true;
        if (pending.current) {
          // typing started before the draft arrived: keep what was typed and save it
          revision.current = r.draft?.revision ?? null;
          void save();
          return;
        }
        if (r.draft) {
          latest.current = r.draft.data;
          setValueState(r.draft.data);
          revision.current = r.draft.revision;
          setSavedAt(r.draft.updatedAt);
          setRestored({ at: r.draft.updatedAt });
          setStatus("saved");
        } else {
          latest.current = initialRef.current;
          setValueState(initialRef.current);
          setStatus("idle");
        }
      })
      .catch((e: ApiError) => {
        if (!live) return;
        // the form still works; saving starts once the server answers
        loaded.current = true;
        setError(e.message);
        setStatus(e.status === 0 ? "offline" : "error");
      });
    return () => {
      live = false;
    };
  }, [url, save]);

  // save on leaving: another page in the app, a closed tab, or the app going to the background
  useEffect(() => {
    const formUrl = url;
    const onLeave = () => flushOnLeave();
    const onHide = () => {
      if (document.visibilityState === "hidden") flushOnLeave();
    };
    window.addEventListener("pagehide", onLeave);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      document.removeEventListener("visibilitychange", onHide);
      window.clearTimeout(timer.current);
      window.clearTimeout(retry.current);
      // this form is closing (or another one is opening): its unsaved typing goes to its own draft
      flushOnLeave(formUrl);
    };
  }, [url, flushOnLeave]);

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      const v = typeof next === "function" ? (next as (p: T) => T)(latest.current) : next;
      latest.current = v;
      setValueState(v);
      if (!urlRef.current) return;
      pending.current = { data: v };
      setStatus((s) => (s === "conflict" ? s : "dirty"));
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void save(), delay);
    },
    [save, delay],
  );

  const saveNow = useCallback(async () => {
    window.clearTimeout(timer.current);
    await save();
  }, [save]);

  const discard = useCallback(async () => {
    window.clearTimeout(timer.current);
    pending.current = null;
    const u = urlRef.current;
    if (u) await api.del(u).catch(() => {});
    revision.current = null;
    latest.current = initialRef.current;
    setValueState(initialRef.current);
    setRestored(null);
    setSavedAt(null);
    setError(null);
    setStatus(u ? "idle" : "off");
  }, []);

  const reload = useCallback(async () => {
    const u = urlRef.current;
    if (!u) return;
    pending.current = null;
    const r = await api.get<{ draft: Stored<T> | null }>(u);
    revision.current = r.draft?.revision ?? null;
    const v = r.draft?.data ?? initialRef.current;
    latest.current = v;
    setValueState(v);
    setSavedAt(r.draft?.updatedAt ?? null);
    setError(null);
    setStatus(r.draft ? "saved" : "idle");
  }, []);

  const overwrite = useCallback(async () => {
    pending.current = { data: latest.current };
    await save(true);
  }, [save]);

  return { value, setValue, status, savedAt, restored, error, saveNow, discard, reload, overwrite, dismissRestored: () => setRestored(null) };
}

/** "just now", "2 min ago", "3 h ago", or the date. */
export function sinceText(iso: string | null, now = Date.now()) {
  if (!iso) return "";
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleString("en-ZA", { timeZone: SA_TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
