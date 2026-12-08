// Service worker: caches the app shell so the PWA opens fast and installs on phones.
// API calls always go to the network.
const CACHE = 'ai-companion-v5';
const SHELL = ['/', '/index.html', '/styles.css', '/app.js', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Only our own app files: never API calls, the Google sign-in callback (one-time code in the URL) or
  // other origins.
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return;
  // Network first (so updates show immediately), cache as offline fallback.
  e.respondWith(
    fetch(e.request)
      // Cache under the path without the query: shared text (/?text=…) must not be kept in Cache Storage.
      .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(url.origin + url.pathname, copy)); } return res; }) // never cache an error page over a good copy
      .catch(() => caches.match(url.origin + url.pathname).then((r) => r || caches.match('/index.html')))
  );
});
