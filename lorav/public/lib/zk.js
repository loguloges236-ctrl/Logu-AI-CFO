// Zero-knowledge crypto helpers (WebCrypto only) — shared by the iPhone app and the Worker.
const te = new TextEncoder(); const td = new TextDecoder();
const S = globalThis.crypto.subtle;

export const b64u = (buf) => { const a = new Uint8Array(buf); let s = ''; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
export const unb64u = (s) => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
export const concat = (...arrs) => { const n = arrs.reduce((s, a) => s + a.length, 0); const o = new Uint8Array(n); let i = 0; for (const a of arrs) { o.set(a, i); i += a.length; } return o; };
export const rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
export const sha256b64 = async (s) => b64u(await S.digest('SHA-256', typeof s === 'string' ? te.encode(s) : s));

export async function hkdf(ikm, info, len = 32) {
  const k = await S.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await S.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode(info) }, k, len * 8));
}
export const aesKey = (bytes, extractable = false) => S.importKey('raw', bytes, 'AES-GCM', extractable, ['encrypt', 'decrypt']);

export async function sealBytes(key, bytes) { const iv = rand(12); const ct = new Uint8Array(await S.encrypt({ name: 'AES-GCM', iv }, key, bytes)); return 'v1.' + b64u(concat(iv, ct)); }
export async function openBytes(key, str) { if (!String(str).startsWith('v1.')) throw new Error('bad blob'); const raw = unb64u(str.slice(3)); return new Uint8Array(await S.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12))); }
export const sealJson = async (key, obj) => sealBytes(key, te.encode(JSON.stringify(obj)));
export const openJson = async (key, str) => JSON.parse(td.decode(await openBytes(key, str)));

// Each unlock secret (passkey PRF output or password-derived bytes) splits into:
//  auth  -> sent to server to prove identity (server keeps only its hash)
//  wrap  -> AES key that wraps the master key (never leaves the device)
export async function splitSecret(secret) {
  return { auth: b64u(await hkdf(secret, 'logu-cfo/auth')), wrap: await aesKey(await hkdf(secret, 'logu-cfo/wrap')) };
}
export async function passwordSecret(pw, saltB64, iter) {
  const k = await S.importKey('raw', te.encode(pw.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await S.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64u(saltB64), iterations: iter }, k, 256));
}
// Keys derived from the 32-byte master key
export async function masterKeys(mk) {
  return {
    vault: await aesKey(await hkdf(mk, 'logu-cfo/vault')),
    inboxWrap: await aesKey(await hkdf(mk, 'logu-cfo/inbox-wrap')),
    notifyRaw: await hkdf(mk, 'logu-cfo/notify'),
  };
}

// ---- inbox: anyone with the PUBLIC key can seal; only the private key holder can open ----
export async function makeInboxKeys() {
  const kp = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return { pubJwk: await S.exportKey('jwk', kp.publicKey), privJwk: await S.exportKey('jwk', kp.privateKey) };
}
async function eciesKey(shared, epkRaw) { return aesKey(await hkdf(concat(shared, epkRaw), 'logu-cfo/inbox')); }
export async function eciesSeal(pubJwk, obj) {
  const pub = await S.importKey('jwk', pubJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const eph = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const epkRaw = new Uint8Array(await S.exportKey('raw', eph.publicKey));
  const shared = new Uint8Array(await S.deriveBits({ name: 'ECDH', public: pub }, eph.privateKey, 256));
  return JSON.stringify({ e: b64u(epkRaw), d: await sealJson(await eciesKey(shared, epkRaw), obj) });
}
export async function eciesOpen(privJwk, blob) {
  const { e, d } = JSON.parse(blob); const epkRaw = unb64u(e);
  const priv = await S.importKey('jwk', privJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const epk = await S.importKey('raw', epkRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await S.deriveBits({ name: 'ECDH', public: epk }, priv, 256));
  return openJson(await eciesKey(shared, epkRaw), d);
}

export const PRF_SALT_TEXT = 'logu-cfo-prf-v1';
export const PW_ITER = 600000;
