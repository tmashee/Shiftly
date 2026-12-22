// Shiftly service worker — v18.
// The v11 worker was cache-first for everything, including index.html,
// with unversioned asset URLs: after the PR #3 merge it served the new
// HTML shell with stale styles/scripts, leaving a broken page. This
// worker is network-first for navigations/HTML, cache-first only for
// versioned (?v=18) assets, activates immediately (skipWaiting +
// clients.claim) and deletes every old cache on activate, so a client
// stuck on the broken shell recovers on its next load.
const CACHE = 'shiftly-v18';
const ASSETS = ['./', './index.html', './styles.css?v=18', './app.js?v=18',
  './shifts.js?v=18', './features.js?v=18', './manifest.json', './icon.svg'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE)
    .then(cache => cache.addAll(ASSETS))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const hadOldCache = keys.some(key => key !== CACHE);
    await Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
    if (hadOldCache) {
      // Upgrade from a previous worker: pages still showing the stale
      // cached shell have no reload logic of their own, so navigate
      // them once onto the fresh HTML + versioned assets. This only
      // runs when an old cache existed, so it cannot loop.
      const clients = await self.clients.matchAll({ type: 'window' });
      // Fire-and-forget: awaiting navigate() here deadlocks, because
      // the navigation fetch waits for this worker to finish activating.
      clients.forEach(client => { client.navigate(client.url).catch(() => {}); });
    }
  })());
});
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // Firebase etc: straight to network
  const isHtml = request.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  if (isHtml) {
    // Network-first: fresh HTML (with its versioned asset URLs) wins;
    // cached shell only as an offline fallback.
    event.respondWith(fetch(request)
      .then(response => {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put('./index.html', copy));
        return response;
      })
      .catch(() => caches.match('./index.html')));
    return;
  }
  // Versioned assets are immutable per version: cache-first, then
  // network (and populate the cache for next time).
  event.respondWith(caches.match(request).then(cached => cached || fetch(request).then(response => {
    if (response.ok) {
      const copy = response.clone();
      caches.open(CACHE).then(cache => cache.put(request, copy));
    }
    return response;
  })));
});
// Web-push (FCM) scaffolding: displays pushes once a sender is configured
// (see README "Notifications"). Handles both notification and data payloads.
self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch (e) { payload = { notification: { title: 'Shiftly', body: event.data ? event.data.text() : '' } }; }
  const n = payload.notification || payload.data || {};
  event.waitUntil(self.registration.showNotification(n.title || 'Shiftly', {
    body: n.body || 'The shared calendar was updated.',
    icon: 'icon.svg', badge: 'icon.svg',
    data: { url: (payload.fcmOptions && payload.fcmOptions.link) || './' }
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const client of list) if ('focus' in client) return client.focus();
    return clients.openWindow(event.notification.data?.url || './');
  }));
});
