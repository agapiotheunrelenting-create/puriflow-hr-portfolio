// Puriflow Academy service worker: installable, fast starts, and the app shell without signal.
// /api (learning data) is never cached here; lessons get their own offline store when they arrive.
const VERSION = "pa-v4";
const SHELL = `${VERSION}-shell`;
const STATIC = `${VERSION}-static`;
const PRECACHE = ["/", "/offline.html", "/manifest.webmanifest", "/brand/academy-emblem.png", "/icons/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

const isStatic = (p) => p.startsWith("/assets/") || p.startsWith("/icons/") || /\.(png|svg|webp|ico|woff2?)$/.test(p);

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  // the owner's one-time review link is a server redirect: never answered from here
  if (url.pathname.startsWith("/api") || url.pathname.startsWith("/link") || url.pathname === "/health" || url.pathname.startsWith("/review/enter")) return;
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
  // pages: the network first (current app), then the cached shell, then the offline page
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then((res) => {
          // only a real page is kept as the offline shell (not an error page or a redirect)
          if (res.ok && res.type === "basic" && !res.redirected) {
            const copy = res.clone();
            caches.open(SHELL).then((c) => c.put("/", copy));
          }
          return res;
        })
        .catch(() => caches.match("/").then((hit) => hit || caches.match("/offline.html"))),
    );
  }
});
