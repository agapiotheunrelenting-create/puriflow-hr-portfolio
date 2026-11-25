// The changed wording of HR's messages (Settings › Messages), loaded once after sign-in and kept here, so every screen
// that prepares a message (Send a message, the assessment invitation, the Academy) uses it. Saving or resetting one
// loads them again.
import { useEffect, useState } from "react";
import { fillMessage, type MessageValues, type SavedText } from "@shared/messages";
import { api } from "./api";

export type SavedRow = { id: string; subject: string | null; body: string; updated_at: string; by_name: string | null };

const EVENT = "phr:messages";
let saved: Record<string, SavedRow> = {};
let loading: Promise<void> | null = null;

/** Loads the changed wording (again, after a change). Failing leaves the defaults in use. */
export function loadSavedTexts(force = false) {
  if (loading && !force) return loading;
  loading = api
    .get<{ messages: SavedRow[] }>("/api/messages")
    .then((r) => {
      saved = Object.fromEntries(r.messages.map((m) => [m.id, m]));
      window.dispatchEvent(new Event(EVENT));
    })
    .catch(() => {
      loading = null;
    });
  return loading;
}

/** The changed wording of one message right now, or null for the default. */
export const savedText = (id: string): SavedText | null => saved[id] ?? null;

/** A message filled in, in the wording HR saved. */
export const fillSaved = (id: string, values: MessageValues) => fillMessage(id, values, savedText(id));

/** Every changed wording; the component shows again when it loads or changes. */
export function useSavedTexts() {
  const [all, setAll] = useState(saved);
  useEffect(() => {
    const on = () => setAll(saved);
    window.addEventListener(EVENT, on);
    void loadSavedTexts();
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return all;
}
