// The sign-out notice and the page to come back to (the owner, 25 Oct 2026): signed out for inactivity, the sign-in
// page offers the time again; signing in again goes back to the page they were on.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { idleNoticeMinutes, idleText, minutesText, ENDED_TEXT } from "../../shared/web/page-session.js";

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: () => null,
  length: 0,
} as Storage;
const { forgetPage, isStart, pageToReturnTo, rememberPage } = await import("../../web/src/lastPage.js");

beforeEach(() => store.clear());

test("the notice names the time in words people use, and can be read back", () => {
  assert.equal(minutesText(15), "15 minutes");
  assert.equal(minutesText(60), "1 hour");
  assert.equal(minutesText(120), "2 hours");
  for (const m of [15, 30, 60, 120]) assert.equal(idleNoticeMinutes(idleText(m)), m);
  assert.equal(idleText(60), "You were signed out after 1 hour without activity.");
  assert.equal(idleNoticeMinutes(ENDED_TEXT), null);
  assert.equal(idleNoticeMinutes("You signed out in another tab."), null);
});

test("signing in again goes back to the page they were on, for the same login, within the day", () => {
  rememberPage(7, "/candidates/12?tab=documents");
  assert.equal(pageToReturnTo(7), "/candidates/12?tab=documents");
  assert.equal(pageToReturnTo(8), null, "someone else signing in on this browser starts at the dashboard");
  assert.equal(pageToReturnTo(7, Date.now() + 13 * 3600_000), null, "older than a session can last");
  rememberPage(7, "/");
  assert.equal(pageToReturnTo(7), null, "nothing to go back to from the dashboard");
  rememberPage(7, "/?source=pwa");
  assert.equal(pageToReturnTo(7), null);
  rememberPage(7, "/letters");
  forgetPage();
  assert.equal(pageToReturnTo(7), null, "signing out yourself forgets it");
});

test("only the app's own pages, and the dashboard as the app opens it", () => {
  store.set("puriflow-hr:last-page", JSON.stringify({ id: 7, path: "//evil.example/x", at: Date.now() }));
  assert.equal(pageToReturnTo(7), null);
  store.set("puriflow-hr:last-page", JSON.stringify({ id: 7, path: "https://evil.example/x", at: Date.now() }));
  assert.equal(pageToReturnTo(7), null);
  store.set("puriflow-hr:last-page", "not json");
  assert.equal(pageToReturnTo(7), null);
  assert.ok(isStart("/") && isStart("/?source=pwa") && isStart("/#top"));
  assert.ok(!isStart("/team") && !isStart("/?q=1"));
});
