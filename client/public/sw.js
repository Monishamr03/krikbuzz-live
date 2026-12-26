// Krikbuzz Live Service Worker (Phase 10C: Wicket Push Alerts + Phase 10D: Offline App Shell).
const CACHE_PREFIX = "krikbuzz-shell-";
const CACHE_VERSION = "__KRIKBUZZ_CACHE_VERSION__";
const SHELL_CACHE = `${CACHE_PREFIX}${CACHE_VERSION}`;
const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  /*__KRIKBUZZ_PRECACHE_ASSETS__*/
];
const MAX_CACHED_ENTRIES = 128;

function isPrivateOrDynamicRequest(url, request) {
  if (request.method !== "GET") return true;
  if (url.origin !== self.location.origin) return true;
  // Never cache API responses, auth, predictions, chat, AI, or WebSocket upgrades.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws")) return true;
  return false;
}

async function trimCache(cacheName) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length <= MAX_CACHED_ENTRIES) return;
  const excess = keys.slice(0, keys.length - MAX_CACHED_ENTRIES);
  await Promise.all(excess.map((key) => cache.delete(key)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll([...new Set(SHELL_ASSETS)]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(CACHE_PREFIX) && name !== SHELL_CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (isPrivateOrDynamicRequest(url, request)) return;

  // Navigation requests: network-first when online, fallback to cached shell offline.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        if (self.navigator && self.navigator.onLine === false) {
          return (await caches.match("/index.html")) || (await caches.match("/")) || Response.error();
        }
        try {
          const response = await fetch(request);
          if (response.ok) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put("/index.html", copy)).catch(() => {});
          }
          return response;
        } catch {
          return (await caches.match("/index.html")) || (await caches.match("/")) || Response.error();
        }
      })(),
    );
    return;
  }

  // Static app assets (JS/CSS/images/fonts/icons): cache-first from precached shell,
  // avoiding unnecessary failed background requests while offline.
  event.respondWith(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const cached = await cache.match(request, { ignoreSearch: false });
      if (cached) return cached;
      if (self.navigator && self.navigator.onLine === false) return Response.error();
      try {
        const response = await fetch(request);
        if (response.ok && response.type === "basic") {
          cache.put(request, response.clone()).then(() => trimCache(SHELL_CACHE)).catch(() => {});
        }
        return response;
      } catch {
        return Response.error();
      }
    }),
  );
});

// Phase 10C: Wicket Push Notification Handlers (preserved intact)
self.addEventListener("push", (event) => {
  let payload = {
    id: "krikbuzz-wicket",
    title: "WICKET! Krikbuzz Live",
    body: "A wicket just fell. Tap to view the live match centre.",
    url: "/#match",
  };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        payload = {
          id: typeof parsed.id === "string" ? parsed.id : payload.id,
          title: typeof parsed.title === "string" ? parsed.title : payload.title,
          body: typeof parsed.body === "string" ? parsed.body : payload.body,
          url: typeof parsed.url === "string" && parsed.url.startsWith("/") ? parsed.url : "/#match",
        };
      }
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.id,
      renotify: false,
      data: { url: payload.url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl =
    event.notification.data && typeof event.notification.data.url === "string"
      ? event.notification.data.url
      : "/#match";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          client.navigate?.(targetUrl);
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return undefined;
    }),
  );
});
