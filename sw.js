const CACHE = "painel-elma-v31";
const CORE = ["./", "./index.html", "./manifest.webmanifest",
  "./assets/js/painel-elma-data.js?v=20261231s",
  "./assets/icons/icon.svg"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(CORE.map((u) => new Request(u, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) =>
    Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
  ).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: "no-store" }).then((r) => {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const destino = (e.notification.data && e.notification.data.url) || "./";
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (lista) => {
    for (const c of lista) {
      if ("focus" in c) {
        await c.focus();
        if ("navigate" in c) { try { await c.navigate(destino); return; } catch (err) {} }
        c.postMessage({ tipo: "abrir-conversa", url: destino });
        return;
      }
    }
    return clients.openWindow(destino);
  }));
});
