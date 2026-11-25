// Installing the app on a phone, tablet or computer (Puriflow HR and the Academy).
// Chrome, Edge and Android offer an install prompt: it is caught as soon as the page loads and kept for the app's own
// Install button. Safari on iPhone and iPad offers none, so the button explains Share → Add to Home Screen instead.
// Browser-only: kept out of the servers' builds (see their tsconfig "exclude").

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

let deferred: InstallPrompt | null = null;
let installedNow = false;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((f) => f());

/** Call once, before the app renders, so the browser's prompt is not missed. */
export function watchInstall() {
  if (typeof window === "undefined") return;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // the app's own button offers it, where people look for it
    deferred = e as InstallPrompt;
    tell();
  });
  window.addEventListener("appinstalled", () => {
    installedNow = true;
    deferred = null;
    tell();
  });
}

const standalone = () =>
  typeof window !== "undefined" &&
  (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

const appleMobile = () =>
  typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

export type InstallState = {
  /** Running as the installed app already: nothing to offer. */
  installed: boolean;
  /** The browser's own install prompt is ready behind the button. */
  canPrompt: boolean;
  /** iPhone or iPad: installed from Safari's Share menu. */
  ios: boolean;
};

export function installState(): InstallState {
  return { installed: installedNow || standalone(), canPrompt: !!deferred, ios: appleMobile() };
}

export function onInstallChange(f: () => void) {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

/** Shows the browser's install prompt; true when the person installs. */
export async function promptInstall(): Promise<boolean> {
  const d = deferred;
  if (!d) return false;
  deferred = null;
  await d.prompt();
  const choice = await d.userChoice.catch(() => ({ outcome: "dismissed" as const }));
  tell();
  return choice.outcome === "accepted";
}

/** Where there is no prompt to show: one line. */
export const installHint = (ios: boolean) => (ios ? "Tap Share, then Add to Home Screen." : "Open the browser menu, then Install.");
