// Offline shell for the installable app. API and WebSocket traffic (another origin) is never cached.
const CACHE = "listas-v3";
const PAGES = ["/", "/list/", "/auth/callback/"];
const FILES = ["/manifest.webmanifest", "/icon-192.png"];
/** Build assets a page's HTML references: every chunk its route needs. */
const ASSET = /\/_next\/static\/[\w./-]+/g;

/**
 * Every page plus the build assets each one references, so a page never opened on this device
 * (say, a list created offline on a fresh install) still loads offline. Pages are stored only
 * once all their assets are, and chunks no page uses anymore (an older deploy) are dropped.
 */
async function refresh() {
  const cache = await caches.open(CACHE);
  const pages = await Promise.all(
    PAGES.map(async (path) => {
      const res = await fetch(path, { cache: "no-cache" });
      if (!res.ok) throw new Error(`${path}: ${res.status}`);
      return { path, res, html: await res.clone().text() };
    }),
  );
  const keep = new Set(pages.flatMap((p) => p.html.match(ASSET) ?? []));
  await Promise.all([...keep].map(async (path) => (await cache.match(path)) ?? cache.add(path)));
  await Promise.all(pages.map((p) => cache.put(p.path, p.res)));
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/_next/static/chunks/") && !keep.has(path)) await cache.delete(req);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(FILES))
      .then(refresh)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** A deploy doesn't change this file, so the pages are refreshed once per worker start instead. */
let refreshed = false;

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;

  // Pages: network first so deploys show up immediately; cached copy when offline.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && !refreshed) {
            refreshed = true;
            event.waitUntil(refresh().catch(() => (refreshed = false)));
          }
          return res;
        })
        .catch(() => caches.match(url.pathname).then((r) => r ?? caches.match("/"))),
    );
    return;
  }

  // Router payloads carry the list token in the URL and change per visit: never stored. Offline,
  // the router falls back to loading the page, which comes from the cache above.
  if (url.searchParams.has("_rsc")) return;

  // Hashed build assets never change; everything else is refreshed in the background.
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached && url.pathname.startsWith("/_next/static/")) return cached;
      const network = fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      });
      if (!cached) return network;
      network.catch(() => {}); // offline: the cached copy is the answer
      return cached;
    }),
  );
});

// Web Push from the API (api/src/push.rs): { title, body, url, tag }. Browsers require every push
// to show a notification, so there is no silent path. One tag per list: a burst of adds replaces
// the previous notification instead of piling up.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data?.json() ?? {};
  } catch {
    data = { body: event.data?.text() };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Listas", {
      body: data.body,
      tag: data.tag,
      renotify: Boolean(data.tag),
      icon: "/icon-192.png",
      lang: "pt-BR",
      data: { url: data.url || "/" },
    }),
  );
});

// Focuses a window already on that list, else reuses any open window, else opens one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? "/", location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const exact = windows.find((w) => w.url === url);
      if (exact) return exact.focus();
      for (const w of windows) {
        try {
          await w.focus();
          return await w.navigate(url);
        } catch {
          // Not controlled by this worker (navigate throws); try the next one or open a window.
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});
