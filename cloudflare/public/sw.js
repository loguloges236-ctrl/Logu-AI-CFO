// Logu CFO service worker: offline app shell + push notifications
const CACHE = 'logu-cfo-v16';
const SHELL = ['/', '/index.html', '/app.js', '/style.css', '/manifest.webmanifest', '/icon-192.png', '/apple-touch-icon.png', '/lib/calc.js', '/lib/text.js', '/lib/zk.js', '/lib/store.js', '/lib/compute.js', '/lib/statement.js', '/lib/receipt.js', '/lib/ocrprep.js'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return; // never cache financial data
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request).then((r) => r || caches.match('/index.html'))));
});

// Encrypted notes: decrypted here with the device-only key (server never sees the text)
function notifyKey() {
  return new Promise((res) => { const r = indexedDB.open('logu-cfo', 1); r.onupgradeneeded = () => r.result.createObjectStore('keys'); r.onerror = () => res(null);
    r.onsuccess = () => { try { const g = r.result.transaction('keys').objectStore('keys').get('notify'); g.onsuccess = () => res(g.result || null); g.onerror = () => res(null); } catch { res(null); } }; });
}
async function openNote(blob) {
  const key = await notifyKey(); if (!key || !String(blob).startsWith('v1.')) return null;
  let s = blob.slice(3).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
  const raw = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12));
  return JSON.parse(new TextDecoder().decode(pt));
}
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let d = {}; try { d = e.data.json(); } catch { d = { title: 'Logu CFO', body: e.data ? e.data.text() : '' }; }
    if (d.enc) { try { const n = await openNote(d.enc); if (n) d = { ...d, ...n }; } catch { /* keep generic text */ } }
    await self.registration.showNotification(d.title || 'Logu CFO', { body: d.body || '', icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/#home' } });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/#home';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) => { for (const c of cs) { c.navigate(url); return c.focus(); } return self.clients.openWindow(url); }));
});
