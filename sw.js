const VERSION = 'selascan-v7';
const CORE = ['./', 'index.html', 'styles.css', 'app.js', 'broma.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];
const BIG = 'selascan-opencv-4.10'; // OpenCV (10 MB) en su propio cache: no se vuelve a bajar con cada version

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION && k !== BIG).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.endsWith('version.json')) return; // siempre a la red
  if (u.pathname.endsWith('vendor/opencv.js')) {
    e.respondWith(caches.open(BIG).then(async c => (await c.match(e.request)) || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; })));
    return;
  }
  // codigo de la app (html/js/css): primero la red, asi cada version llega al tiro; sin red, lo cacheado
  if (e.request.mode === 'navigate' || /\.(js|css|html|webmanifest)$/.test(u.pathname) || u.pathname.endsWith('/')) {
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
      if (r.ok) { const c = r.clone(); caches.open(VERSION).then(k => k.put(e.request, c)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true })));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});

