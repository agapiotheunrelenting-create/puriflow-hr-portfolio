import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { watchInstall } from "@shared/web/install";
import { App } from "./App";
import { applyTheme, readTheme } from "./session";
import "./styles.css";
import "./themes.css";
import "./christmas.css";
import { watchSeason } from "./season";

applyTheme(readTheme());
// the Christmas look, 5 Nov to 26 Dec (shared/season.ts), over whichever look the learner chose
watchSeason();
// "match my phone": the bar colour follows the phone switching between light and dark
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => readTheme() === "auto" && applyTheme("auto"));
// before the app renders, so the browser's install prompt is kept for the Install button
watchInstall();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Installable, fast to start, and the app shell works without signal (learning data is never cached here).
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
