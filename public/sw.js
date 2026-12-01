// Service worker: alleen de vaste bestanden (logo, pictogrammen, Leaflet) uit de cache.
// De pagina zelf en de API gaan ALTIJD langs het netwerk, zodat een nieuwe versie nooit
// achter een oude service worker blijft hangen.
const CACHE = 'woningradar-v1';
const VAST = [
  '/favicon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/assets/werdens-media-logo.png',
  '/vendor/leaflet/leaflet.css',
  '/vendor/leaflet/leaflet.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(VAST)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((namen) => Promise.all(namen.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname === '/' || url.pathname.endsWith('.html')) return;
  if (!VAST.includes(url.pathname)) return;
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
      const kopie = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, kopie));
      return r;
    }))
  );
});
