/* Fairhours service worker: static files from the cache, pages network-first with the last copy for offline use. API calls are never cached. */
const STATIC = 'fairhours-static-v2';
const PAGES = 'fairhours-pages-v2';
const START = '/app';
const SLIPS = '/app/arbeitsscheine'; // signed at the customer's, often without a connection
let logins = 0;
const stored = new Set(); // windows that show a stored page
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
/* Only this version's store counts: activate deletes the older ones. The page comes with its scripts and styles, else it could not start offline. */
async function keepPage(path, renew) {
  const login = logins;
  try {
    if (!renew && await caches.open(PAGES).then((c) => c.match(path))) return;
    const res = await fetch(path, { credentials: 'same-origin' });
    if (!res.ok || res.redirected) return;
    const html = await res.clone().text();
    const files = [...new Set((html.match(/static\/(?:chunks|css)\/[^"'\\\s<>&?]+\.(?:js|css)/g) || []).map((f) => `/_next/${f}`))];
    const store = await caches.open(STATIC);
    await Promise.all(files.map(async (f) => (await store.match(f)) || store.add(f).catch(() => undefined)));
    if (login === logins) await storePage(path, res);
  } catch {
    /* no connection: the next page view tries again */
  }
}
/* The proxy answers in place of the app (its 404 is plain text), or the clock page fails: people still have to be able to clock. */
function serverAway(res, url) {
  return res.status > 500 || (res.status === 500 && [START, '/'].includes(url.pathname)) || (res.status === 404 && (res.headers.get('content-type') || '').startsWith('text/plain'));
}
self.addEventListener('message', (event) => {
  if (event.data === 'keep-start-page') event.waitUntil(keepPage(START));
  /* With the projects and hours of now. */
  if (event.data === 'keep-slips-page') event.waitUntil(keepPage(SLIPS, true));
  /* Something on it was answered and must not come back without a connection. */
  if (event.data === 'renew-start-page') event.waitUntil(keepPage(START, true));
  if (event.data === 'signed-out') {
    logins += 1;
    event.waitUntil(caches.delete(PAGES));
  }
  /* A page cannot see that it is a stored one. */
  if (event.data === 'stored-page?') event.ports[0]?.postMessage(stored.delete(event.source?.id));
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  /* Another person may follow on this device: stored pages end with the login they were made for. */
  if (req.method === 'POST' && ['/api/auth/verify', '/api/signup/verify', '/api/tablet/pair'].includes(url.pathname)) {
    logins += 1; // a page that is still being fetched belongs to the login before
    event.waitUntil(caches.delete(PAGES));
    return;
  }
  /* The same for signing out and for a change of the company or the language, but only when it worked: without a connection the pages are still needed. */
  if ((req.method === 'POST' && ['/api/auth/logout', '/api/auth/switch'].includes(url.pathname)) || (req.method === 'PATCH' && url.pathname === '/api/me')) {
    event.respondWith(fetch(req).then(async (res) => {
      if (res.ok || res.type === 'opaqueredirect') {
        logins += 1;
        await caches.delete(PAGES);
        if (url.pathname === '/api/me') event.waitUntil(keepPage(START)); // the connection may be gone before the next page
      }
      return res;
    }));
    return;
  }
  /* The shared tablet needs the server for everything; an old copy would bring an old time and old names. */
  if (req.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/stempeluhr')) return;
  if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(STATIC).then((c) => c.put(req, copy)); } return res; })));
    return;
  }
  if (req.mode === 'navigate') {
    const copy = async () => {
      const hit = await caches.match(req);
      if (hit && event.resultingClientId) stored.add(event.resultingClientId);
      return hit || ((await caches.match(START)) ? Response.redirect(START) : undefined);
    };
    event.respondWith(fetch(req).then(
      (res) => { if (!serverAway(res, url)) { if (url.pathname !== '/login') storePage(req, res); return res; } return copy().then((hit) => hit || res); },
      () => copy().then((hit) => hit || Response.error()),
    ));
  }
});
