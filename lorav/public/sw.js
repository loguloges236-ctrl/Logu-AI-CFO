// Lorav service worker: offline app shell + push notifications (business data is never cached here)
const CACHE = 'lorav-v1';
const SHELL = ['/', '/index.html', '/app.js', '/style.css', '/manifest.webmanifest', '/icon-192.png', '/apple-touch-icon.png', '/lib/zk.js', '/lib/store.js', '/lib/biz.js', '/lib/roles.js', '/lib/chat.js', '/vendor/qrcode.mjs'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request).then((r) => r || caches.match('/index.html'))));
});
self.addEventListener('push', (e) => {
  e.waitUntil((async () => { let d = {}; try { d = e.data.json(); } catch { d = { title: 'Lorav', body: e.data ? e.data.text() : '' }; }
    await self.registration.showNotification(d.title || 'Lorav', { body: d.body || '', icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/#home' } }); })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close(); const url = e.notification.data?.url || '/#home';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) => { for (const c of cs) { c.navigate(url); return c.focus(); } return self.clients.openWindow(url); }));
});
