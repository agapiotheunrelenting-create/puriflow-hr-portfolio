// Puriflow HR service worker: makes the app installable (PWA / PWABuilder), keeps the app shell
// and images for fast starts, and shows an offline page without a connection.
// HR data (anything under /api) and candidate tests (/test) are never cached on the device.
// Bump when icons or brand images change: they are served cache-first, so a new version is what replaces them.
const VERSION = "phr-v4";
const SHELL = `${VERSION}-shell`;
const STATIC = `${VERSION}-static`;
const PRECACHE = ["/offline.html", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/brand/hr-mark-white.png", "/favicon-32.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (e) => {
  if (e.data === "skip-waiting") self.skipWaiting();
});

const isStatic = (path) => path.startsWith("/assets/") || path.startsWith("/icons/") || path.startsWith("/brand/") || /\.(png|ico|svg|woff2?)$/.test(path);

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api") || url.pathname === "/health" || url.pathname.startsWith("/test")) return;

  // Hashed build files and images: cache first, then network.
  if (isStatic(url.pathname)) {
    e.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            // never a page in place of a file (a server answering a missing file with the app's page)
            if (res.ok && !(res.headers.get("content-type") || "").includes("text/html")) {
              const copy = res.clone();
              caches.open(STATIC).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  // Pages: always the network (so people see current data); the offline page when there is none.
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).catch(() => caches.match("/offline.html")));
  }
});
