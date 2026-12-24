// The service worker: makes the page open without a network, and nothing more.
// Page and data: network first, so a visitor who is online always sees the
// newest data, with the last copy as the fallback. Hashed script chunks never
// change, so they come from the cache. The map tiles are not cached here:
// they are read in byte ranges from one large file.
const VERSION = "__BUILD__";
const CACHE = `permits-nearby-${VERSION}`;
const SHELL = ["./", "styles.css", "app.js", "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("permits-nearby-") && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.includes("/tiles/") || request.headers.has("range")) return;
  const immutable = /\/chunks\/[^/]+-[A-Z0-9]{8}\.js$/.test(url.pathname) || url.pathname.includes("/fonts/");
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      if (immutable) {
        const hit = await cache.match(request);
        if (hit) return hit;
      }
      try {
        const response = await fetch(request);
        if (response.ok && response.status === 200) cache.put(request, response.clone());
        return response;
      } catch (error) {
        const hit = await cache.match(request, { ignoreSearch: request.mode === "navigate" });
        if (hit) return hit;
        throw error;
      }
    }),
  );
});
