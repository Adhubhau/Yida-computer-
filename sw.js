// YIDA Computers Service Worker — safe offline storefront shell cache.
// Never caches admin.html, Firebase APIs, or auth endpoints.
const CACHE_NAME = 'yida-store-v4';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/css/store.css?v=16',
  '/data/seed.js?v=16',
  '/js/redirect.js',
  '/js/ecommerce-engine.js?v=16',
  '/js/ai-assistant-engine.js?v=16',
  '/js/firebase-client.js?v=16',
  '/js/store.js?v=16',
  '/js/app.js?v=16',
  '/img/icon-192.png',
  '/img/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {}),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
    ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/admin') ||
    url.pathname.startsWith('/account') ||
    url.pathname.startsWith('/checkout') ||
    url.pathname.startsWith('/api/')
  ) return;

  // Network-first for HTML/JS/CSS so live updates appear immediately, falling back to cache offline
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || (req.mode === 'navigate' ? caches.match('/index.html') : undefined))),
  );
});
