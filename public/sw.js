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

// ---- meldingen op de telefoon (web-push) ----
self.addEventListener('push', (e) => {
  let gegevens = { titel: 'WoningRadar', lichaam: 'Er is iets nieuws in je zoekgebied.', url: '/' };
  try {
    if (e.data) gegevens = Object.assign(gegevens, e.data.json());
  } catch (_) {
    if (e.data) gegevens.lichaam = e.data.text();
  }
  e.waitUntil(self.registration.showNotification(gegevens.titel, {
    body: gegevens.lichaam,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: gegevens.tag || 'woningradar',
    data: { url: gegevens.url || '/' }
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const doel = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((vensters) => {
      for (const v of vensters) {
        if (v.url.indexOf(self.location.origin) === 0 && 'focus' in v) return v.focus();
      }
      return clients.openWindow(doel);
    })
  );
});
