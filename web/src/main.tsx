import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { watchInstall } from "@shared/web/install";
import { App } from "./App";
import { watchSeason } from "./components/Season";
import "./styles.css";
import "./styles/christmas.css";

// before the app renders, so the browser's install prompt is kept for the Install button
watchInstall();
// the Christmas look, 5 Nov to 26 Dec (shared/season.ts)
watchSeason();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Installable app; the test page stays out of the service worker's way.
if ("serviceWorker" in navigator && !location.pathname.startsWith("/test") && location.hostname !== "localhost") {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {}));
}
