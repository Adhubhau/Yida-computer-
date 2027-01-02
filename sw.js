// YIDA Computers Service Worker — safe offline storefront shell cache.
// Never caches admin.html, Supabase APIs, auth endpoints, or 206 partial video responses.
const CACHE_NAME = 'yida-store-v15';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/css/store.css?v=25',
  '/img/yida-expert.webp',
  '/data/seed.js?v=17',
  '/js/redirect.js',
  '/js/ecommerce-engine.js?v=17',
  '/js/ai-assistant-engine.js?v=17',
  '/js/supabase-adapter.js?v=22',
  '/js/store.js?v=18',
  '/js/app.js?v=24',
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
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/video/') ||
    url.pathname === '/js/supabase-config.json'
  ) return;

  // Network-first for HTML/JS/CSS/images (skip 206 partial responses & avoid bloating cache)
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const isStatic = /\.(html|css|js|svg|png|webp|woff2|webmanifest)$/i.test(url.pathname) || url.pathname === '/';
          if (isStatic) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || (req.mode === 'navigate' ? caches.match('/index.html') : undefined))),
  );
});
