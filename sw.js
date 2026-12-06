/**
 * Service Worker für "Kaffeekasse Schicht 4"
 * Schneller Offline-Zugriff auf statische Frontend-Dateien und sauberes Update-Verhalten.
 */

const CACHE_NAME = 'kaffeekasse-schicht-4-v8';

const NETWORK_FIRST_CRITICAL_PATHS = ['/app.js', '/config.js'];

const STATIC_ASSETS = [
  './',
  './index.html',
  './style.css',
  './config.js',
  './app.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './src/format.js',
];

// Installation: Statische Dateien cachen und sofort aktivieren
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
  );
});

// Aktivierung: Veraltete Caches sofort bereinigen und Tabs übernehmen
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Fetch-Strategie: Network-First für sofortige Updates bei Online-Verbindung,
// zuverlässiger Fallback auf Cache bei Offline-Nutzung in der Schicht.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Externe Google Apps Script Synchronisation niemals abfangen oder cachen
  if (
    url.hostname.includes('script.google.com') ||
    url.hostname.includes('script.googleusercontent.com')
  ) {
    return;
  }

  // Nur Same-Origin Ressourcen verarbeiten
  if (url.origin !== self.location.origin) return;

  // Explizite Network-First-Strategie (mit HTTP-Cache-Bypass) für app.js & config.js
  const isCriticalScript = NETWORK_FIRST_CRITICAL_PATHS.some((suffix) =>
    url.pathname.endsWith(suffix)
  );

  const networkRequest = isCriticalScript
    ? new Request(request, { cache: 'no-store' })
    : request;

  event.respondWith(
    fetch(networkRequest)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.ok) {
          const clone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return networkResponse;
      })
      .catch(() =>
        caches.match(request).then((cachedResponse) => {
          if (cachedResponse) return cachedResponse;
          if (request.mode === 'navigate') return caches.match('./index.html');
          return Response.error();
        })
      )
  );
});

// Sofortiges Überspringen der Wartezeit bei Update-Benachrichtigung
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
