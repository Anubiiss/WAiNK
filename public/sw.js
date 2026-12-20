const CACHE_NAME = 'waink-shell-v1';
const ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/assets/carrera-gt.jpg',
  '/assets/revuelto.jpg',
  '/assets/gt3-rs.jpg',
  '/assets/skyline-r34.jpg',
  '/assets/bmw-m4.jpg',
  '/assets/toyota-gr86.jpg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || event.request.url.includes('/api/')) return;
  event.respondWith(
    caches.match(event.request).then((cached) => {
      return (
        cached ||
        fetch(event.request).then((res) => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          return res;
        }).catch(() => cached)
      );
    })
  );
});
