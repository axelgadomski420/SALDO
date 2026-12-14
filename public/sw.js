// Service worker SALDO (zwykły JS, bez importów).
//
// ZASADA BEZPIECZEŃSTWA: odpowiedzi /api/* (dane finansowe) NIGDY nie trafiają
// do cache — strategia api-network-only z wczesnym return przed jakąkolwiek
// obsługą cache. HTML nawigacji też nie jest cache'owany; offline pokazuje
// wyłącznie stronę /offline. Do cache trafiają tylko: powłoka (offline,
// manifest, ikony) oraz haszowane assety /_next/static/*.
//
// CACHE_NAME musi być zsynchronizowany z PWA_CACHE_VERSION
// w src/domain/pwa.ts ("saldo-shell-v1") — przy zmianie powłoki podnieś
// wersję w obu miejscach.
const CACHE_NAME = "saldo-shell-v1";
const API_PREFIX = "/api/";
const SHELL_URLS = [
  "/offline",
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/api/pwa/icon/192",
  "/api/pwa/icon/512",
];

function offlineJson() {
  return new Response(JSON.stringify({ error: "offline" }), {
    status: 503,
    headers: { "Content-Type": "application/json" },
  });
}

// Odpowiedź wolno zapisać w cache tylko przy statusie 200 i bez dyrektyw
// Cache-Control no-store / private (lustro isCacheableResponse z domeny).
function isCacheable(response) {
  if (!response || response.status !== 200) return false;
  const cacheControl = response.headers.get("cache-control");
  if (!cacheControl) return true;
  const directives = cacheControl
    .toLowerCase()
    .split(",")
    .map((part) => part.trim().split("=")[0]);
  return !directives.includes("no-store") && !directives.includes("private");
}

self.addEventListener("install", (event) => {
  // Precache powłoki; pojedynczy błąd nie może zablokować instalacji.
  // Bez skipWaiting — aktywacja dopiero na wiadomość SKIP_WAITING ze strony,
  // żeby nie podmieniać workera w środku sesji użytkownika.
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(SHELL_URLS.map((url) => cache.add(url))),
    ),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("saldo-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Tylko GET same-origin; reszta idzie prosto do sieci (network-only).
  if (url.origin !== self.location.origin || event.request.method !== "GET") {
    return;
  }

  // api-network-only: /api/* ZAWSZE z sieci, nigdy z/do cache.
  // Wczesny return przed jakąkolwiek obsługą cache — patrz nagłówek pliku.
  if (url.pathname.startsWith(API_PREFIX)) {
    event.respondWith(fetch(event.request).catch(() => offlineJson()));
    return;
  }

  // Manifest: network-first, fallback do kopii z cache powłoki.
  if (url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (isCacheable(response)) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() =>
          caches
            .match(event.request)
            .then((cached) => cached || offlineJson()),
        ),
    );
    return;
  }

  // Haszowane assety i ikony: cache-first ze stale-while-revalidate.
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(event.request).then((cached) => {
          const network = fetch(event.request)
            .then((response) => {
              if (isCacheable(response)) {
                cache.put(event.request, response.clone());
              }
              return response;
            })
            .catch(() => cached || new Response("", { status: 504 }));
          return cached || network;
        }),
      ),
    );
    return;
  }

  // Nawigacje: network-first; przy błędzie sieci strona /offline z cache.
  // HTML odpowiedzi celowo NIE jest zapisywany do cache (może zawierać
  // dane finansowe zalogowanego użytkownika).
  const lastSegment = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
  if (event.request.mode === "navigate" || !lastSegment.includes(".")) {
    event.respondWith(
      fetch(event.request).catch(() =>
        caches.match("/offline").then((cached) => cached || offlineJson()),
      ),
    );
    return;
  }

  // Reszta (pliki z rozszerzeniem spoza powłoki): network-only, bez respondWith.
});

self.addEventListener("push", (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { body: event.data.text() };
    }
  }
  const title = payload.title || "SALDO";
  const options = {
    body: payload.body || "",
    icon: "/api/pwa/icon/192",
    data: { url: payload.url || "/" },
  };
  if (payload.tag) options.tag = payload.tag;
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if (new URL(client.url).origin === self.location.origin && "focus" in client) {
            if ("navigate" in client) client.navigate(targetUrl);
            return client.focus();
          }
        }
        return self.clients.openWindow(targetUrl);
      }),
  );
});

self.addEventListener("sync", (event) => {
  // Kolejka mutacji offline żyje w IndexedDB strony (service worker nie ma
  // do niej własnego stanu) — budzimy klientów, żeby wysłały kolejkę.
  if (event.tag === "saldo-offline-queue") {
    event.waitUntil(
      self.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then((clients) => {
          for (const client of clients) {
            client.postMessage({ type: "saldo-sync-queue" });
          }
        }),
    );
  }
});
