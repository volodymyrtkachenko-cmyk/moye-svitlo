const CACHE = 'moye-svitlo-v6';
const FILES = [
  './',
  'index.html',
  'style.css?v=6',
  'app.js?v=6',
  'js/time.js',
  'js/api.js',
  'js/store.js',
  'js/planner.js',
  'js/ring.js',
  'data/schedule.json',
  'data/oblast-cities.json',
  'data/dnipro-addresses.json',
  'manifest.webmanifest',
  'icon.svg',
  'icon-192.png',
  'icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

  // Живі дані ДТЕК з raw.githubusercontent.com не кешуємо назавжди
  if (url.hostname === 'raw.githubusercontent.com') {
    return;
  }

  if (url.origin !== location.origin) return;

  if (url.pathname.includes('/api/')) {
    e.respondWith(
      fetch(e.request).catch(
        () =>
          new Response(JSON.stringify({ error: 'offline', offline: true }), {
            status: 503,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          }),
      ),
    );
    return;
  }

  const key = new Request(url.origin + url.pathname);
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok) {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put(key, copy));
        }
        return r;
      })
      .catch(() => caches.match(key).then((m) => m || caches.match(e.request) || caches.match('index.html'))),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow('./'))),
  );
});
