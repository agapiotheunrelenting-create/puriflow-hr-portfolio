import express from "express";
import { config } from "./config.js";
import { connect } from "./db.js";
import { createApp } from "./app.js";
import { pruneNonces } from "./routes/link.js";
import { importLessons } from "./content.js";
import { backfillLessonXp } from "./xp.js";
import { keepRunningOnStrayErrors, stopGently } from "./lifecycle.js";

function setupPage(reason: string) {
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Puriflow Academy — setup</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f3f8fb;color:#13253a;margin:0;display:grid;place-items:center;min-height:100vh;padding:16px}
.c{background:#fff;border:1px solid #d7e3ea;border-radius:14px;max-width:620px;padding:24px 26px}h1{margin:0 0 6px;font-size:21px}ol{padding-left:20px;line-height:1.7}
code{background:#eef4f8;padding:2px 6px;border-radius:5px}.r{background:#fff3cd;border:1px solid #e6cb80;color:#8a6100;padding:10px 12px;border-radius:9px;margin:14px 0}</style></head>
<body><div class="c"><h1>Puriflow Academy is almost ready</h1><p>The app is running, but it isn't connected to its database yet.</p><div class="r">${esc(reason)}</div>
<ol><li>In Render, open the Postgres database → <b>Connect</b> → copy the <b>Internal Database URL</b>.</li>
<li>Open the web service <b>puriflow-academy</b> → <b>Environment</b>: add <code>DATABASE_URL</code> with that URL, and <code>ACADEMY_DB_NAME</code> = <code>puriflow_academy</code>.</li>
<li>Save, rebuild and deploy. After about 3 minutes, refresh this page.</li></ol></div></body></html>`;
}

async function main() {
  if (config.isProd && !process.env.DATABASE_URL) {
    const setup = express();
    setup.get("/health", (_req, res) => res.json({ ok: true, setup: true }));
    setup.use((_req, res) => res.status(503).type("html").setHeader("Cache-Control", "no-store").send(setupPage("DATABASE_URL has not been added yet.")));
    setup.listen(config.port, () => console.log(`Puriflow Academy in setup mode on :${config.port}`));
    return;
  }
  await connect();
  // lesson files → drafts for the owner's review (never published from here)
  await importLessons().catch((e) => console.error("Lesson import failed:", (e as Error).message));
  await backfillLessonXp().catch((e) => console.error("Water XP backfill failed:", (e as Error).message));
  if (!config.linkSecret) console.warn("ACADEMY_LINK_SECRET is not set: Puriflow HR can't invite learners until it is.");
  setInterval(() => pruneNonces().catch(() => {}), 10 * 60_000);
  const server = createApp().listen(config.port, () => console.log(`Puriflow Academy listening on :${config.port}`));
  stopGently(server, "academy");
}

keepRunningOnStrayErrors("academy");
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
