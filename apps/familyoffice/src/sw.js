// Offline-Fassung: zuerst Netz, sonst die zuletzt geladene Version. Speichert nur die App selbst, keine Eingaben.
const NAME = 'fohnw-__HASH__';
const DATEIEN = ['./', 'style.css?v=__HASH__', 'app.js?v=__HASH__', 'atkinson-next.woff2', 'icon.svg', 'manifest.webmanifest'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(NAME).then((c) => c.addAll(DATEIEN)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n.startsWith('fohnw-') && n !== NAME).map((n) => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || /\/(health|version\.json)$/.test(u.pathname)) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request, { ignoreSearch: e.request.mode === 'navigate' })));
});
