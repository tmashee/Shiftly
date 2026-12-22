const CACHE = 'shiftly-v10';
const ASSETS = ['./', './index.html', './styles.css', './app.js', './shifts.js', './features.js', './manifest.json', './icon.svg'];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS))));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request))));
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
