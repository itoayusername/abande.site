// Bump VERSION on every release: that is what makes phones download the new files.
const VERSION = 'v1.2.0';
const CACHE = 'taptalk-' + VERSION;
const ASSETS = ['./', 'index.html', 'styles.css', 'app.js', 'qr.js', 'jsqr.js', 'manifest.json', 'icon-192.png', 'icon-512.png'];

// All-or-nothing download, so a dropped connection never leaves a half-updated app.
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(a => new Request(a, { cache: 'reload' })))));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (/^(walkie|taptalk)-/.test(key) && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', e => { if (e.data === 'activate') self.skipWaiting(); });

// Cache first: the app starts instantly with no network. ?signal=&room= is ignored for matching.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(e.request, { ignoreSearch: true });
    return hit || fetch(e.request);
  })());
});
