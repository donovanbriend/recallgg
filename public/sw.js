// recall.gg — service worker : l'appli s'ouvre même sans réseau (dernier calendrier connu).
const SHELL = "recall-shell-v15";
const DATA = "recall-data-v1";
const IMG = "recall-img-v2";
const SHELL_FILES = ["/", "/manifest.webmanifest", "/icons/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  const keep = [SHELL, DATA, IMG];
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => !keep.includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Réseau d'abord, cache en secours.
async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    return (await cache.match(req)) || (req.mode === "navigate" ? cache.match("/") : Response.error());
  }
}
// Logos et polices : cache d'abord, ils ne changent pas.
async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/live") || url.pathname.endsWith(".ics")) return; // toujours frais, jamais en cache
  if (url.pathname === "/img" || url.pathname.startsWith("/fonts/")) return e.respondWith(cacheFirst(e.request, IMG));
  if (url.pathname.startsWith("/api/")) return e.respondWith(networkFirst(e.request, DATA));
  e.respondWith(networkFirst(e.request, SHELL));
});

// Alertes des équipes suivies.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data.json(); } catch { d = { title: "recall.gg", body: e.data?.text() || "" }; }
  // Pastille de l'icône : le serveur envoie le nombre de matchs en direct des équipes suivies.
  const badge = "setAppBadge" in self.navigator && typeof d.badge === "number"
    ? (d.badge ? self.navigator.setAppBadge(d.badge) : self.navigator.clearAppBadge()).catch(() => {}) : null;
  e.waitUntil(Promise.all([badge, self.registration.showNotification(d.title || "recall.gg", {
    body: d.body || "", tag: d.tag, icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", data: { url: d.url || "/" },
  })]));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url || "/";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const win = list.find((c) => new URL(c.url).origin === location.origin);
    return win ? win.focus().then((w) => w.navigate?.(url)) : self.clients.openWindow(url);
  }));
});
