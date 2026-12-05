// MediPass service worker
//  - Precaches the app shell so the app opens offline.
//  - Pages: network first, cached index.html as fallback.
//  - App code (JS/CSS/manifest): network first, cached copy when offline.
//  - Icons: stale-while-revalidate (fast from cache, refreshed in the background).
//  - /api/* and other sites (weather API): never cached. When offline they get a JSON 503 the app understands.
const CACHE = 'medipass-final-v15';
const SHELL = [
  './', './index.html', './styles.css', './app.js', './banner.js', './cloud.js', './vendor/auth0-spa-js.production.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png', './icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const offlineJson = () => new Response(JSON.stringify({ offline: true, error: 'OFFLINE', message: 'You are offline.' }), {
  status: 503, headers: { 'Content-Type': 'application/json' },
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);

  // Live data (our API and the weather API): network only.
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) {
    e.respondWith(fetch(req).catch(offlineJson));
    return;
  }
  if (req.method !== 'GET') return;

  // Page navigations: network first, fall back to the cached shell.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('./index.html')));
    return;
  }

  // App code (JS/CSS/manifest): network first, so a new deploy never mixes old and new files; cached copy when offline.
  if (/\.(js|css|webmanifest)$/.test(url.pathname)) {
    e.respondWith(fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req)));
    return;
  }

  // Other static files (icons): serve from cache, update the cache in the background.
  e.respondWith(caches.open(CACHE).then(async cache => {
    const hit = await cache.match(req);
    const update = fetch(req).then(res => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    }).catch(() => hit);
    return hit || update;
  }));
});
