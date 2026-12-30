// Booth Rent Tracker service worker: cache-first so the book opens with no signal.
const CACHE = "booth-rent-tracker-v1";
const FILES = ["./", "index.html", "build.html", "manifest.webmanifest", "icon-512.png", "og.png", "sample.json",
  "engine.js", "engine_v0_first_version.js", "test.js", "draft1_FIRST_BUILD_NOT_THE_TOOL.html"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(r => {
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
  }).catch(() => e.request.mode === "navigate" ? caches.match("index.html") : Response.error())));
});
