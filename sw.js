const CACHE = "painel-elma-v92";
const CORE = ["./", "./index.html", "./manifest.webmanifest",
  "./assets/js/painel-elma-data.js?v=20270101topo",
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
  // Some também qualquer outra notificação da mesma conversa
  // (ex.: aguardando + nova mensagem); as das outras ficam.
  let conv = "";
  try { conv = new URL(destino, self.location.href).searchParams.get("conv") || ""; } catch (err) {}
  if (conv && self.registration.getNotifications) {
    e.waitUntil(self.registration.getNotifications().then((lista) => {
      lista.forEach((n) => {
        let c = "";
        try { c = new URL((n.data && n.data.url) || "", self.location.href).searchParams.get("conv") || ""; } catch (err) {}
        if (n.tag === "msg-" + conv || n.tag === "aguardando-" + conv || c === conv) n.close();
      });
    }).catch(() => {}));
  }
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (lista) => {
    for (const c of lista) {
      if ("focus" in c) {
        await c.focus();
        /* Sem navigate: recarregar voltava pra tela de carregamento.
           O painel aberto abre a conversa pela mensagem. */
        c.postMessage({ tipo: "abrir-conversa", url: destino });
        return;
      }
    }
    return clients.openWindow(destino);
  }));
});

// Push de servidor (app fechado): mostra com horário no título e
// timestamp; toque abre a conversa (notificationclick acima).
// Mesma tag do aviso local: um substitui o outro, sem duplicar.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) {}
  const titulo = d.titulo || "ELMA · nova mensagem";
  e.waitUntil(self.registration.showNotification(titulo, {
    body: d.corpo || "",
    icon: "assets/icons/icon-192.png",
    badge: "assets/icons/icon-192.png",
    tag: d.tag || "elma-push",
    renotify: false,
    vibrate: [80, 60, 80],
    timestamp: d.timestamp || Date.now(),
    data: { url: d.url || "./" },
  }));
});
self.addEventListener("pushsubscriptionchange", (e) => {
  // O navegador trocou a subscription: o painel re-registra ao abrir.
  e.waitUntil(Promise.resolve());
});
