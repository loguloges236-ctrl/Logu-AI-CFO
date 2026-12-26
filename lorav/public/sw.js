// Lorav service worker: offline app shell + push notifications (business data is never cached here)
const CACHE = 'lorav-v28';
const SHELL = ['/', '/index.html', '/app.js', '/style.css', '/manifest.webmanifest', '/lorav-icon-192.png', '/lorav-icon-180.png', '/logo.png', '/favicon.png', '/lib/zk.js', '/lib/store.js', '/lib/biz.js', '/lib/roles.js', '/lib/chat.js', '/lib/pdfin.js', '/lib/statement.js', '/vendor/qrcode.mjs'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request).then((r) => r || caches.match('/index.html'))));
});
// alerts are sealed on a phone to the admin's public key; only this admin phone (non-extractable key in IndexedDB) can open them
function npriv() { return new Promise((res) => { const r = indexedDB.open('lorav', 1); r.onupgradeneeded = () => { r.result.createObjectStore('rows'); r.result.createObjectStore('kv'); }; r.onerror = () => res(null); r.onsuccess = () => { try { const g = r.result.transaction('kv').objectStore('kv').get('npriv'); g.onsuccess = () => res(g.result || null); g.onerror = () => res(null); } catch { res(null); } }; }); }
const ub = (s) => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
async function openEcies(blob) {
  const key = await npriv(); if (!key) return null; const { e, d } = JSON.parse(blob); const epkRaw = ub(e); const S = crypto.subtle;
  const epk = await S.importKey('raw', epkRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await S.deriveBits({ name: 'ECDH', public: epk }, key, 256));
  const ikm = new Uint8Array(shared.length + epkRaw.length); ikm.set(shared); ikm.set(epkRaw, shared.length);
  const hk = await S.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const kb = await S.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode('logu-cfo/inbox') }, hk, 256);
  const aes = await S.importKey('raw', kb, 'AES-GCM', false, ['decrypt']); const raw = ub(d.slice(3));
  return JSON.parse(new TextDecoder().decode(await S.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, aes, raw.slice(12))));
}
self.addEventListener('push', (e) => {
  e.waitUntil((async () => { let d = {}; try { d = e.data.json(); } catch { d = { title: 'Lorav', body: e.data ? e.data.text() : '' }; }
    if (d.ecies) { try { const n = await openEcies(d.ecies); if (n) d = { ...d, ...n }; } catch { /* keep generic text */ } }
    await self.registration.showNotification(d.title || 'Lorav', { body: d.body || '', icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/#home' } }); })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close(); const url = e.notification.data?.url || '/#home';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) => { for (const c of cs) { c.navigate(url); return c.focus(); } return self.clients.openWindow(url); }));
});
