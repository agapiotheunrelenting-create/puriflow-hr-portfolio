// Only registered devices in a real browser (the owner, 4 November 2026; Ops, HR and Expansion alike), against HR's
// built server (BASE) and its database (DATABASE_URL, to sign the owner in without a first-use password change):
//   · the owner: Settings → Devices: This device; Add a device → the code once; the lock On;
//   · a stranger: "Sorry, you don't have access." only; four taps nothing, the fifth the box; a wrong code in words;
//     the owner's code opens HR's sign-in; a candidate's careers page opens with no code at all;
//   · Remove → the stranger's computer sees the line again; a phone: fits, five taps show the box.
//   BASE=http://127.0.0.1:3290 OWNER_EMAIL=... OWNER_PASSWORD=... node server/test/ui/devices-walk.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");
const BASE = process.env.BASE ?? "http://127.0.0.1:3290";
const OUT = new URL("./shots/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const RUN = Date.now().toString(36).slice(-5);
const checks = [];
const problems = [];
const check = (ok, what, got) => { checks.push(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : ` — got ${JSON.stringify(got)}`}`); if (!ok) problems.push(what); };
/* A reload signs HR out (as in Ops): move inside the app instead; its router hears popstate. */
const go = async (p, path) => { await p.evaluate((u) => { history.pushState({}, "", u); dispatchEvent(new PopStateEvent("popstate")); }, path); await p.waitForTimeout(1200); };
const text = async (p) => (await p.locator("body").innerText()).replace(/\s+/g, " ").trim();
const browser = await chromium.launch({ executablePath: process.env.PF_CHROME || undefined });
let page;
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push(`owner: ${e.message}`));
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.locator('input[type="email"]').fill(process.env.OWNER_EMAIL);
  await page.locator('input[type="password"]').first().fill(process.env.OWNER_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForTimeout(2500);
  await go(page, "/settings?tab=devices");
  await page.getByTestId("devices-settings").waitFor({ timeout: 15000 });
  check(await page.getByTestId("devices-lock-off").getAttribute("aria-checked") === "true", "Settings → Devices: the lock Off as it ships");
  check((await page.getByTestId("devices-row").filter({ hasText: "This device" }).count()) === 1, "this computer listed as This device");
  await page.getByTestId("devices-add").click();
  await page.getByTestId("devices-name").fill(`Front desk ${RUN}`);
  await page.getByTestId("devices-make").click();
  await page.getByTestId("devices-made").waitFor();
  const code = (await page.getByTestId("devices-code").innerText()).trim();
  check(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(code), "the code, once", code);
  await page.screenshot({ path: `${OUT}/devices-code.png` });
  await page.getByTestId("devices-done").click();
  await page.getByTestId("devices-lock-on").click();
  await page.waitForTimeout(900);
  check(await page.getByTestId("devices-lock-on").getAttribute("aria-checked") === "true", "the owner turns the lock On");

  const sctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const s = await sctx.newPage();
  s.on("pageerror", (e) => problems.push(`stranger: ${e.message}`));
  await s.goto(`${BASE}/`, { waitUntil: "networkidle" });
  check(await text(s) === "Sorry, you don't have access.", "a stranger: the line and nothing else", await text(s));
  check(await s.title() === "No access", "…the tab says No access");
  await s.screenshot({ path: `${OUT}/devices-no-access.png` });
  for (let i = 0; i < 4; i++) await s.getByTestId("no-access").click();
  check(!(await s.getByTestId("device-code").isVisible()), "four taps: nothing");
  await s.getByTestId("no-access").click();
  check(await s.getByTestId("device-code").isVisible(), "the fifth: the code box");
  await s.getByTestId("device-code").fill("ABCD-EFGH");
  await s.getByTestId("device-open").click();
  await s.waitForTimeout(800);
  check((await s.getByTestId("device-error").innerText()).trim() === "That code doesn't work.", "a wrong code: said in words");
  const cand = await sctx.newPage();
  await cand.goto(`${BASE}/careers`, { waitUntil: "networkidle" });
  check((await cand.title()) !== "No access" && (await text(cand)) !== "Sorry, you don't have access." && /Work with us/.test(await text(cand)), "a candidate's careers page opens with no code", (await text(cand)).slice(0, 80));
  await cand.close();
  await s.getByTestId("device-code").fill(code.toLowerCase());
  await Promise.all([s.waitForNavigation({ waitUntil: "networkidle" }).catch(() => null), s.getByTestId("device-open").click()]);
  await s.waitForTimeout(1500);
  check(await s.locator('input[type="email"]').isVisible().catch(() => false), "the owner's code: HR's sign-in", (await text(s)).slice(0, 80));
  await s.screenshot({ path: `${OUT}/devices-after-code.png` });

  await go(page, "/");
  await go(page, "/settings?tab=devices");
  await page.getByTestId("devices-settings").waitFor();
  const fd = page.getByTestId("devices-row").filter({ hasText: `Front desk ${RUN}` });
  check((await fd.count()) === 1 && /Code from/.test(await fd.innerText()), "the owner's list: the computer, \"Code from\"", await fd.innerText().catch(() => ""));
  await fd.getByTestId("devices-remove").click();
  await fd.getByTestId("devices-remove-yes").click();
  await page.waitForTimeout(900);
  check((await page.getByTestId("devices-row").filter({ hasText: `Front desk ${RUN}` }).count()) === 0, "Remove: off the list");
  await s.reload({ waitUntil: "networkidle" });
  check(await text(s) === "Sorry, you don't have access.", "…the stranger's computer sees the line again", await text(s));
  await sctx.close();

  const phone = await browser.newContext({ ...devices["iPhone 13"] });
  const pp = await phone.newPage();
  await pp.goto(`${BASE}/`, { waitUntil: "networkidle" });
  check(await text(pp) === "Sorry, you don't have access.", "a phone: the line");
  check(await pp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "…nothing sideways");
  for (let i = 0; i < 5; i++) await pp.getByTestId("no-access").tap();
  check(await pp.getByTestId("device-code").isVisible(), "…five taps: the box");
  await pp.screenshot({ path: `${OUT}/devices-phone.png` });
  await phone.close();
} catch (e) {
  problems.push(`the walk stopped: ${e instanceof Error ? e.stack : e}`);
} finally {
  if (page) await page.evaluate(() => fetch("/api/devices/lock", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on: false }) })).catch(() => null);
  await browser.close();
}
console.log(checks.join("\n"));
if (problems.length) { console.log(`FAIL devices-walk: ${problems.length} problem(s)\n  ${problems.join("\n  ")}`); process.exit(1); }
console.log(`ok   devices-walk: ${checks.length} checks`);
