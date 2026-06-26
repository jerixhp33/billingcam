/**
 * service-worker.js
 * ----------------------------------------------------------------------
 * Minimal PWA service worker.
 *
 * Caches the app shell (HTML/CSS/JS) for instant repeat loads and basic
 * offline resilience. Deliberately does NOT cache API responses — billing
 * data must always be fresh from Supabase, never served stale from cache.
 * Uses a stale-while-revalidate-ish strategy for the shell: serve from
 * cache instantly, then update the cache in the background for next time.
 * ----------------------------------------------------------------------
 */

const CACHE_NAME = 'billing-pos-shell-v1';

const SHELL_ASSETS = [
  '/',
  '/static/css/style.css',
  '/static/js/api.js',
  '/static/js/cart.js',
  '/static/js/scanner.js',
  '/static/js/print.js',
  '/static/js/app.js',
  '/static/sounds/scan.mp3',
  '/static/sounds/success.mp3',
  '/manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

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

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Never cache API calls — billing data must always be live.
  if (request.url.includes('/api/')) {
    return;
  }

  // Only handle same-origin GET requests for the app shell.
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) {
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(request).then((cachedResponse) => {
        const networkFetch = fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(request, networkResponse.clone());
            }
            return networkResponse;
          })
          .catch(() => cachedResponse);

        return cachedResponse || networkFetch;
      })
    )
  );
});
