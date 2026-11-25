import fs from "node:fs";
import express from "express";
import helmet from "helmet";
import compression from "compression";
import { config } from "./config.js";
import { keepRunningOnStrayErrors, stopGently } from "./lifecycle.js";
import { connect, q } from "./db.js";
import { repoPath } from "./paths.js";
import { errorHandler, HttpError, parseQueryString, withoutNul } from "./http.js";
import { bootstrapAdmin, requireCap, requireUser, sessionMiddleware } from "./auth.js";
import { authRouter, usersRouter } from "./routes/auth.js";
import { testRouter } from "./routes/test.js";
import { assessRouter } from "./routes/assess.js";
import { candidatesRouter } from "./routes/candidates.js";
import { attemptsRouter } from "./routes/attempts.js";
import { emailRouter } from "./routes/email.js";
import { messagesRouter } from "./routes/messages.js";
import { questionsRouter } from "./routes/questions.js";
import { emailEnabled, emailStartupNote } from "./email.js";
import { dashboardRouter } from "./routes/dashboard.js";
import { pipelineRouter } from "./routes/pipeline.js";
import { searchRouter } from "./routes/search.js";
import { chatRouter } from "./routes/chat.js";
import { templatesRouter } from "./routes/templates.js";
import { aiRouter } from "./routes/ai.js";
import { contractsRouter } from "./routes/contracts.js";
import { signingRouter } from "./routes/signing.js";
import { companyFormsRouter } from "./routes/companyforms.js";
import { candidateRequestsRouter } from "./routes/candidaterequests.js";
import { elaraRouter } from "./elara/routes.js";
import { aiReviewSweep } from "./assess/review.js";
import { cvReadSweep } from "./ai/cvqueue.js";
import { interviewsRouter } from "./routes/interviews.js";
import { careersRouter, recruitRouter, retentionSweep } from "./routes/recruit.js";
import { docRequestsRouter, uploadLinkRouter } from "./routes/docrequests.js";
import { detailsIntakeRouter, detailsPublicRouter } from "./routes/detailsintake.js";
import { interviewerLinksRouter, interviewerPublicRouter } from "./routes/interviewerlinks.js";
import { hiringRouter } from "./routes/hiring.js";
import { peopleRouter } from "./routes/people.js";
import { probationEndRouter } from "./routes/probationend.js";
import { documentsRouter, sealLegacyReadings } from "./documents.js";
import { versionsRouter } from "./docs/versionroutes.js";
import { sameOriginOnly } from "./csrf.js";
import { docsRouter } from "./docs/routes.js";
import { hrFormsRouter } from "./hrforms/routes.js";
import { registerHrForms } from "./hrforms/kinds.js";
import { knowledgeRouter } from "./knowledge/routes.js";
import { deviceGate, pruneDevices, touchDevice } from "./devices.js";
import { APP_MARK, publicBase, startAddressCheck } from "./address.js";
import { deviceAccessRouter, devicesRouter } from "./routes/devices.js";
import { passkeysRouter } from "./routes/passkeys.js";
import { academyRouter, academySweep, inviteStarters } from "./academy/routes.js";
import { seedTemplates, seedDraftTemplates, teamRouter } from "./routes/team.js";
import { seed } from "./content/seed.js";
import { sweep } from "./assess/attempts.js";
import { upgradeLegacyResults } from "./assess/legacy.js";
import { auditList } from "./routes/auditlog.js";
import { aiEnabled } from "./ai.js";
import { activateDueContracts, todaySA } from "./team/contracts.js";
import { leaveAfterNotice } from "./team/sweeps.js";
import { reconcileStages, recomputeOldResults, remarkOldResults, withStartupLock } from "./upgrade.js";

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
        imgSrc: ["'self'", "data:", "blob:"],
        // Puriflow Forms' inbox (links to sign, signed copies back); blob: for a signed copy opened in the viewer
        connectSrc: ["'self'", "blob:", config.formsInboxUrl],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        workerSrc: ["'self'", "blob:"],
        mediaSrc: ["'self'", "blob:"],
      },
    },
    crossOriginEmbedderPolicy: false,
  }),
);
app.use(compression());
// Not for search engines, any of it.
app.use((_req, res, next) => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  next();
});
app.get("/robots.txt", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=86400");
  // every answer says noindex (above); crawlers may read it, because a page they are told not to fetch can still be
  // listed from a link elsewhere
  res.type("text/plain").send("User-agent: *\nAllow: /\n");
});
// Only registered devices (devices.ts): any other sees "Sorry, you don't have access." on a staff page, before the app
// and its API. Candidates' tests and the careers pages are never locked.
app.use(deviceGate);
// changes only from this app's own pages (checked before any body is read)
app.use("/api", sameOriginOnly);
// Postgres text can't hold a NUL character: it never gets past the door (a body or a query string)
app.set("query parser", parseQueryString);
app.use(express.json({ limit: "2mb", reviver: withoutNul }));
app.use(sessionMiddleware);
// who uses each registered device, and the session tied to it (devices.ts)
app.use((req, res, next) => {
  touchDevice(req, res).then(() => next(), next);
});

// Staff and candidate APIs never get cached by the browser or a proxy.
app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

// Android app (PWABuilder / Trusted Web Activity): paste the assetlinks.json PWABuilder gives you into
// the ANDROID_ASSETLINKS_JSON environment variable so the installed app opens without a browser bar.
app.get("/.well-known/assetlinks.json", (_req, res) => {
  const raw = (process.env.ANDROID_ASSETLINKS_JSON ?? "").trim();
  try {
    res.type("application/json").send(raw ? JSON.stringify(JSON.parse(raw)) : "[]");
  } catch {
    res.status(500).type("application/json").send("[]");
  }
});

app.get("/health", async (_req, res) => {
  // how the server knows its own address reaches it (address.ts)
  res.setHeader("X-Puriflow-App", APP_MARK);
  await q("select 1");
  res.json({ ok: true });
});

app.use("/api/auth", authRouter);
app.use("/api/device", deviceAccessRouter);
app.use("/api/devices", devicesRouter);
app.use("/api/users", usersRouter);
app.use("/api/passkeys", passkeysRouter);
app.use("/api/test", testRouter);
app.use("/api/interviews", interviewsRouter);
app.use("/api/careers/upload", uploadLinkRouter);
app.use("/api/careers/details", detailsPublicRouter);
app.use("/api/careers/interview", interviewerPublicRouter);
app.use("/api/careers", careersRouter);
app.use("/api/documents", requireUser, documentsRouter);
registerHrForms();
app.use("/api/docs", docsRouter);
app.use("/api", hrFormsRouter);
app.use("/api", knowledgeRouter);
app.use("/api", academyRouter);
app.use("/api", recruitRouter);
app.use("/api", teamRouter);
app.use("/api", probationEndRouter);
app.use("/api", assessRouter);
app.use("/api", candidatesRouter);
app.use("/api", attemptsRouter);
app.use("/api", dashboardRouter);
app.use("/api", searchRouter);
app.use("/api", chatRouter);
app.use("/api", pipelineRouter);
app.use("/api", templatesRouter);
app.use("/api", contractsRouter);
app.use("/api", signingRouter);
app.use("/api", companyFormsRouter);
app.use("/api", candidateRequestsRouter);
app.use("/api", versionsRouter);
app.use("/api", emailRouter);
app.use("/api", messagesRouter);
app.use("/api", docRequestsRouter);
app.use("/api", detailsIntakeRouter);
app.use("/api", interviewerLinksRouter);
app.use("/api", hiringRouter);
app.use("/api", peopleRouter);
app.use("/api", questionsRouter);
app.use("/api/ai", requireUser, aiRouter);
app.use("/api/elara", requireUser, elaraRouter);

app.get("/api/audit", requireCap("audit.view"), auditList);

app.get("/api/config", (_req, res) => {
  res.json({ aiEnabled: aiEnabled(), voiceEnabled: aiEnabled() && !!config.elevenLabsKey, publicUrl: publicBase(), emailEnabled: emailEnabled() });
});

app.use("/api", (_req, _res, next) => next(new HttpError(404, "Not found")));

// pdf.js's image decoders and standard fonts, for the document viewer (scanned PDFs, PDFs without their fonts)
for (const sub of ["wasm", "standard_fonts", "cmaps"])
  app.use(`/pdfjs/${sub}`, express.static(repoPath(`node_modules/pdfjs-dist/${sub}`), { fallthrough: false, index: false, maxAge: "30d" }));

// The built web app (single-page): every non-API path serves index.html.
const webDir = repoPath("dist/web");
if (fs.existsSync(webDir)) {
  app.use(
    express.static(webDir, {
      index: false,
      setHeaders: (res, file) => {
        if (/\/assets\//.test(file)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        else res.setHeader("Cache-Control", "no-cache");
        if (file.endsWith(".webmanifest")) res.setHeader("Content-Type", "application/manifest+json");
        // the service worker controls the whole app
        if (file.endsWith("sw.js")) res.setHeader("Service-Worker-Allowed", "/");
      },
    }),
  );
  // A build file that isn't there (an open page from before a release asking for its old files) is a 404, not the
  // app's page: the page then knows to load the new version, and the service worker doesn't keep the wrong file.
  app.get(/^\/assets\//, (_req, res) => {
    res.status(404).setHeader("Cache-Control", "no-store");
    res.type("text/plain").send("Not found");
  });
  app.get("/{*path}", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(repoPath("dist/web/index.html"));
  });
}

app.use(errorHandler);

// Shown instead of the app until the database is connected, so the link always explains what to do next.
function setupPage(reason: string) {
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Puriflow HR — setup</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f4f8fa;color:#13253a;margin:0;display:grid;place-items:center;min-height:100vh;padding:16px}
.c{background:#fff;border:1px solid #d7e3ea;border-radius:14px;max-width:620px;padding:28px 30px;box-shadow:0 4px 14px rgba(13,33,55,.06)}h1{margin:0 0 6px;font-size:22px}
ol{padding-left:20px;line-height:1.7}code{background:#eef4f8;padding:2px 6px;border-radius:5px}.r{background:#fff3cd;border:1px solid #e6cb80;color:#8a6100;padding:10px 12px;border-radius:9px;margin:14px 0}</style></head>
<body><div class="c"><h1>Puriflow HR is almost ready</h1><p>The app is running, but it isn't connected to its database yet.</p><div class="r">${esc(reason)}</div>
<ol><li>In Render, open the database <b>puriflow-db-eu</b> → <b>Connect</b> → copy the <b>Internal Database URL</b>.</li>
<li>Open the web service <b>puriflow-hr</b> → <b>Environment</b> → <b>Add environment variable</b>: key <code>DATABASE_URL</code>, value: paste the URL.</li>
<li>Click <b>Save, rebuild, and deploy</b>. After about 3 minutes, refresh this page.</li></ol>
<p style="color:#4f6377">Your HR data is kept in its own database (<code>puriflow_hr</code>) on that server, separate from the drivers' app.</p></div></body></html>`;
}

function startSetupMode(reason: string) {
  const setup = express();
  setup.get("/health", (_req, res) => res.json({ ok: true, setup: true }));
  setup.use((_req, res) => {
    res.status(503).type("html").setHeader("Cache-Control", "no-store").send(setupPage(reason));
  });
  setup.listen(config.port, () => console.log(`Puriflow HR in setup mode on :${config.port}: ${reason}`));
}

async function main() {
  if (config.isProd && !process.env.DATABASE_URL) return startSetupMode("DATABASE_URL has not been added yet.");
  try {
    await connect();
  } catch (e) {
    const msg = String((e as Error).message || (e as { code?: string }).code || e).replace(/postgres(ql)?:\/\/[^\s]+/g, "[database url]");
    // The host name is not secret and tells at a glance which database the URL points at.
    let host = "unknown";
    try {
      host = new URL(config.databaseUrl).hostname || "missing";
    } catch {
      host = "not a valid URL";
    }
    console.error(`Database connection failed (host ${host}):`, msg);
    if (config.isProd)
      return startSetupMode(
        `Couldn't connect to the database at host "${host}" (${msg}). DATABASE_URL must be the Internal Database URL of puriflow-db-eu; its host starts with dpg-daqlh0uk1f9s73cio0k0-a.`,
      );
    throw e;
  }
  // Under the migration lock: a second instance starting at the same moment waits, then finds everything in place.
  await withStartupLock(async () => {
    await sealLegacyReadings();
    await seed();
    await seedTemplates();
    await seedDraftTemplates();
    await bootstrapAdmin();
    await reconcileStages();
    await recomputeOldResults();
    await upgradeLegacyResults().catch((e) => console.error("Upgrading first-version results failed", e));
    await remarkOldResults().catch((e) => console.error("Re-marking results failed", e));
  });
  // While an update is rolled out the previous version can still be writing for a while: tidy what it writes.
  let reconcileRuns = 0;
  setInterval(() => {
    if (++reconcileRuns <= 30) reconcileStages().catch((e) => console.error("stage check failed", (e as Error).message));
  }, 60_000);
  setInterval(() => sweep().catch((e) => console.error("sweep failed", e)), 60_000);
  // signed contracts whose effective date has come
  setInterval(() => activateDueContracts().catch((e) => console.error("contract activation failed", (e as Error).message)), 3600_000);
  activateDueContracts().catch((e) => console.error("contract activation failed", (e as Error).message));
  // the day comes (the owner, 23 Nov 2026): notice over → has left; a starter's first day → the Academy invite
  const daily = () => {
    leaveAfterNotice().catch((e) => console.error("notice sweep failed", (e as Error).message));
    inviteStarters(todaySA()).catch((e) => console.error("academy invites failed", (e as Error).message));
  };
  setInterval(daily, 3600_000);
  daily();
  // AI work runs in the background so a slow AI never holds up a candidate or a page.
  let aiBusy = false;
  setInterval(async () => {
    if (aiBusy) return;
    aiBusy = true;
    try {
      await aiReviewSweep();
      await cvReadSweep();
    } catch (e) {
      console.error("AI sweep failed", (e as Error).message);
    } finally {
      aiBusy = false;
    }
  }, 30_000);
  // employee changes (name, branch, leaving) that didn't reach Puriflow Academy yet
  setInterval(() => academySweep().catch((e) => console.error("academy sync failed", (e as Error).message)), 10 * 60_000);
  setInterval(() => retentionSweep().catch((e) => console.error("retention failed", e)), 6 * 3600_000);
  // a registered device nobody has used for six months comes off the list (devices.ts)
  const prune = () => pruneDevices().then((n) => n && console.log(`[devices] ${n} unused device(s) taken off the list`)).catch((e) => console.error("device prune failed", e));
  setInterval(prune, 24 * 3600_000);
  prune();
  // whether HR's own address (CUSTOM_DOMAIN_URL) reaches this service yet (address.ts)
  startAddressCheck();
  retentionSweep().catch(() => {});
  sweep().catch(() => {});
  const server = app.listen(config.port, () => {
    console.log(`Puriflow HR listening on :${config.port}`);
    // whether candidate email is set up in Render, and with which server (never the user name or password)
    console.log(emailStartupNote());
  });
  stopGently(server, "hr");
}

keepRunningOnStrayErrors("hr");
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
