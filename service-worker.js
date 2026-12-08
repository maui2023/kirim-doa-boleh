const CACHE_NAME = "kirim-doa-public-v11";

// Only public static assets, templates, and Amalan Harian are cached.
// NEVER cache Secret Keys, private user records, decrypted doa, or /api/* responses.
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
  /\/api\//i,
  /doa\.db(\.enc)?/i,
  /pending-doa\.json/i,
  /secret/i,
  /unlock/i
];

// Browsers reject navigation responses from a Service Worker if response.redirected is true (ERR_FAILED).
function stripRedirectFlag(response) {
  if (!response || !response.redirected) {
    return response;
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers)
  });
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.all(
        PUBLIC_ASSETS.map(async (assetUrl) => {
          try {
            const resp = await fetch(assetUrl, { cache: "no-cache" });
            if (resp && resp.ok && resp.type === "basic") {
              const cleanResp = stripRedirectFlag(resp.clone());
              await cache.put(assetUrl, cleanResp);
            }
          } catch {
            // Skip individual asset errors during install so SW still activates cleanly.
          }
        })
      );
    })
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
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const clean = stripRedirectFlag(response);
          if (clean && clean.ok && clean.type === "basic") {
            const copy = clean.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return clean;
        })
        .catch(async () => {
          const cached = (await caches.match(request)) || (await caches.match("./index.html"));
          return cached ? stripRedirectFlag(cached) : Response.error();
        })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          const clean = stripRedirectFlag(response);
          if (clean && clean.ok && clean.type === "basic") {
            const copy = clean.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return clean;
        })
        .catch(() => (cached ? stripRedirectFlag(cached) : Response.error()));

      return cached ? stripRedirectFlag(cached) : networkFetch;
    })
  );
});
