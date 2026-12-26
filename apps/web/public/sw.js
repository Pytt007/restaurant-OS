/**
 * Restaurant OS — Service Worker PWA minimal (Lot 0)
 * GARDE-FOU CRITIQUE (V4.2 Frontière de confiance) :
 * - Ne met JAMAIS en cache /api/*, /r/*, /app/*, /admin/*, ni les requêtes non-GET.
 * - Purge tout cache à la réception du message { type: "ROS_CLEAR_CACHE" } (déconnexion).
 */

const STATIC_CACHE = "ros-static-lot0-v4";
const NEVER_CACHE_PREFIXES = [
  "/api/",
  "/r/",
  "/reservations/",
  "/invitations/",
  "/reinitialiser-mot-de-passe",
  "/verifier-email",
  "/widget/",
  "/app/",
  "/admin/",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(["/icon.svg"])),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== STATIC_CACHE).map((key) => caches.delete(key)),
      ),
    ),
  );
  self.clients.claim();
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "ROS_CLEAR_CACHE") {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key)))),
    );
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Network-only absolu pour toute donnée API, lien privé ou espace authentifié
  if (NEVER_CACHE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    return;
  }

  if (url.pathname === "/icon.svg") {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request)),
    );
  }
});
