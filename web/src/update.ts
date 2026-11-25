// A release while HR is open: the screens it hasn't opened yet were replaced. Opening one then fails, so the page
// reloads into the new version, keeping the person signed in (shared/web/page-session.ts, reloadForUpdate).
import { isLoadFailure, newVersionOut, reloadForUpdate } from "@shared/web/page-session";

/** The page-session name HR uses (BroadcastChannel and this tab's marks). */
export const APP_NAME = "puriflow-hr";

/** A screen's file failed to load: true when the new version is now loading (so the screen just waits for it). */
export async function reloadIfUpdated(error: unknown): Promise<boolean> {
  if (!isLoadFailure(error) || !(await newVersionOut())) return false;
  return reloadForUpdate(APP_NAME);
}
