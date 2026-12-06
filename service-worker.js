const CACHE_NAME = "kirim-doa-public-v3";

// Only public static assets, templates, and Amalan Harian are cached.
// NEVER cache Secret Keys, private user records, decrypted doa, pending-doa.json, or doa.db.enc.
const PUBLIC_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./pages/home.html",
  "./pages/submit-doa.html",
  "./pages/read-doa.html",
  "./pages/amalan.html",
  "./assets/css/style.css",
  "./assets/js/config.js",
  "./assets/js/templates.js",
  "./assets/js/doa.js",
  "./assets/js/app.js",
  "./assets/images/kaabah-hero.svg",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png"
];

const NEVER_CACHE_PATTERNS = [
  /doa\.db(\.enc)?/i,
  /pending-doa\.json/i,
  /\/api\//i,
  /secret/i,
  /unlock/i,
  /submit-result/i,
  /api\.github\.com/i,
  /raw\.githubusercontent\.com/i
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PUBLIC_ASSETS))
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
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }

  const url = request.url;
  if (NEVER_CACHE_PATTERNS.some((pattern) => pattern.test(url))) {
    return;
  }

  const requestUrl = new URL(url);
  if (requestUrl.origin !== self.location.origin) {
    // Do not persist third-party CDN responses in our private cache; network-first fallback.
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === "basic") {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached || caches.match("./index.html"));

      return cached || networkFetch;
    })
  );
});
