/* UniTrack Service Worker (Relative paths for GitHub Pages) */
const CACHE_NAME = "unitrack-v11";

const APP_SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./unitrack-alerts.css",
  "./unitrack-alerts.js",
  "./degree-plan.js",
  "./app.js",
  "./config.js",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png"
];

// External hosts we should never intercept/cache (Firebase SDK manages its own persistence)
const BYPASS_HOSTS = [
  "firestore.googleapis.com",
  "identitytoolkit.googleapis.com",
  "securetoken.googleapis.com",
  "firebaseinstallations.googleapis.com",
  "www.googleapis.com",
  "firebase.googleapis.com"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }

  // Only handle http/https
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  // Let Firebase auth/firestore traffic go directly to the network
  if (BYPASS_HOSTS.some((h) => url.hostname.includes(h))) return;

  const isSameOrigin = url.origin === self.location.origin;

  // Network-first for HTML & config.js so updates deploy cleanly on GitHub Pages
  if (
    req.mode === "navigate" ||
    (isSameOrigin && (url.pathname.endsWith("index.html") || url.pathname.endsWith("config.js") || url.pathname.endsWith("/")))
  ) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() =>
          caches.match(req).then((cached) => cached || caches.match("./index.html"))
        )
    );
    return;
  }

  // Stale-while-revalidate for same-origin static assets & Google Fonts
  if (
    isSameOrigin ||
    url.hostname.includes("fonts.googleapis.com") ||
    url.hostname.includes("fonts.gstatic.com") ||
    url.hostname.includes("www.gstatic.com")
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const networkFetch = fetch(req)
          .then((res) => {
            if (res && (res.ok || res.type === "opaque")) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, copy));
            }
            return res;
          })
          .catch(() => cached);
        return cached || networkFetch;
      })
    );
  }
});
