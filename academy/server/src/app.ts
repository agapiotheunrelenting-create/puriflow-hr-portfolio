import fs from "node:fs";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import compression from "compression";
import { crossSiteProblem } from "../../../shared/server/csrf-check.js";
import { errorHandler, HttpError } from "../../../server/src/http.js";
import { repoPath } from "../../../server/src/paths.js";
import { config } from "./config.js";
import { q } from "./db.js";
import { sessionMiddleware } from "./auth.js";
import { authRouter } from "./routes/auth.js";
import { meRouter } from "./routes/me.js";
import { linkRouter } from "./routes/link.js";
import { elaraPublic } from "./routes/elara.js";
import { confidentialityRouter } from "./routes/confidentiality.js";
import { learnRouter } from "./routes/learn.js";
import { searchRouter } from "./routes/search.js";
import { playRouter } from "./routes/play.js";
import { reviewEntry, reviewRouter } from "./routes/review.js";

const publicHost = (() => {
  try {
    return config.publicUrl ? new URL(config.publicUrl).host.toLowerCase() : "";
  } catch {
    return "";
  }
})();

function sameOriginOnly(req: Request, _res: Response, next: NextFunction) {
  const hosts = [String(req.headers.host ?? "").toLowerCase(), String(req.get("x-forwarded-host") ?? "").toLowerCase(), publicHost].filter(Boolean);
  const problem = crossSiteProblem(req.method, req.headers, hosts);
  if (problem) return next(new HttpError(403, `This request was refused (${problem}). Please use the Puriflow Academy app itself.`));
  next();
}

export function createApp() {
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
          connectSrc: ["'self'"],
          mediaSrc: ["'self'", "blob:"],
          workerSrc: ["'self'"],
          frameAncestors: ["'none'"],
          objectSrc: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(compression());

  app.get("/health", async (_req, res) => {
    await q("select 1");
    res.json({ ok: true });
  });

  // HR's signed server-to-server link: its own body handling and no cookies
  app.use("/link", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/link", linkRouter);

  app.use("/api", sameOriginOnly);
  app.use(express.json({ limit: "256kb" }));
  app.use(sessionMiddleware);
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/api/auth", authRouter);
  app.use("/api", meRouter);
  app.use("/api", confidentialityRouter);
  app.use("/api", learnRouter);
  app.use("/api", searchRouter);
  app.use("/api", playRouter);
  app.use("/api", reviewRouter);
  app.use("/api", (_req, _res, next) => next(new HttpError(404, "Not found")));
  // Elara's recordings (before the static files, which have no manifest of their own)
  app.use(elaraPublic);
  // the owner's one-time review link from HR
  app.use(reviewEntry);

  // the built web app (single page): every other path serves index.html
  const webDir = repoPath("dist/academy-web");
  if (fs.existsSync(webDir)) {
    app.use(
      express.static(webDir, {
        index: false,
        setHeaders: (res, file) => {
          if (/[\\/]assets[\\/]/.test(file)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          else res.setHeader("Cache-Control", "no-cache");
          if (file.endsWith(".webmanifest")) res.setHeader("Content-Type", "application/manifest+json");
          if (file.endsWith("sw.js")) res.setHeader("Service-Worker-Allowed", "/");
        },
      }),
    );
    // a build file that isn't there is a 404, not the app's page (so the service worker never keeps the wrong file)
    app.get(/^\/assets\//, (_req, res) => {
      res.status(404).setHeader("Cache-Control", "no-store");
      res.type("text/plain").send("Not found");
    });
    app.get("/{*path}", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(repoPath("dist/academy-web/index.html"));
    });
  }
  app.use(errorHandler);
  return app;
}
