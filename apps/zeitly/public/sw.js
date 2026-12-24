/* Fairhours service worker: static files from the cache, pages network-first with the last copy for offline use. API calls are never cached. */
const STATIC = 'fairhours-static-v2';
const PAGES = 'fairhours-pages-v2';
const START = '/app';
self.addEventListener('install', (event) => {
  event.waitUntil(Promise.all([caches.open(STATIC).then((c) => c.addAll(['/manifest.webmanifest', '/icons/icon.svg']).catch(() => undefined)), keepPage(START)]).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== STATIC && k !== PAGES).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
/* Redirects (for example to the login) are not a copy of the page and stay out of the cache. */
function storePage(req, res) {
  if (res.ok && !res.redirected && res.type === 'basic') {
    const copy = res.clone();
    return caches.open(PAGES).then((c) => c.put(req, copy));
  }
  return Promise.resolve();
}
function keepPage(path) {
  return caches.match(path).then((hit) => hit || fetch(path, { credentials: 'same-origin' }).then((res) => storePage(path, res))).catch(() => undefined);
}
self.addEventListener('message', (event) => {
  if (event.data === 'keep-start-page') event.waitUntil(keepPage(START));
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  /* Another person may follow on this device: stored pages end with the login they were made for. */
  if (req.method === 'POST' && (url.pathname === '/api/auth/verify' || url.pathname === '/api/auth/logout')) {
    event.waitUntil(caches.delete(PAGES));
    return;
  }
  if (req.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(STATIC).then((c) => c.put(req, copy)); } return res; })));
    return;
  }
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).then((res) => { storePage(req, res); return res; }).catch(() => caches.match(req).then((hit) => hit || caches.match(START)).then((hit) => hit || Response.error())));
  }
});
