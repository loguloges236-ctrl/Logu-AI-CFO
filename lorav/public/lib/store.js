// Lorav data layer: keys, login, encrypted sync. Business data is decrypted only on this device.
import * as Z from './zk.js';
import { KINDS, ROLES, canReadKind, clsOf, keyName } from './roles.js';
import { fy } from './biz.js';

const te = new TextEncoder();
export const S = { me: null, keys: {}, priv: null, db: null, since: 0, online: true, outbox: [], pendingApproval: new Set() };
export const emptyDb = () => Object.fromEntries(Object.keys(KINDS).map((k) => [k, []]));

export async function api(path, opt = {}) {
  const r = await fetch('/api' + path, { method: opt.method || 'GET', headers: { 'Content-Type': 'application/json', 'X-Lorav': '1' }, body: opt.body ? JSON.stringify(opt.body) : undefined, credentials: 'same-origin' });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || 'Error ' + r.status); e.status = r.status; throw e; }
  return data;
}
export const newId = () => Z.b64u(Z.rand(12));

// ---------- keys ----------
const privKey = async (uk) => Z.aesKey(await Z.hkdf(uk, 'lorav/priv'));
// everything a person needs to log in from any phone with only their password
export async function makeAuthBundle(password) {
  const uk = Z.rand(32); const salt = Z.b64u(Z.rand(16));
  const s = await Z.splitSecret(await Z.passwordSecret(password, salt, Z.PW_ITER));
  const kp = await Z.makeInboxKeys();
  return { uk, bundle: { salt, iter: Z.PW_ITER, auth: s.auth, pw_wrapped: await Z.sealBytes(s.wrap, uk), pub_jwk: kp.pubJwk, priv_enc: await Z.sealJson(await privKey(uk), kp.privJwk) } };
}
// the admin's phone hands the business keys to an approved person, sealed to that person's public key
export async function makeGrant(pubJwk, roles) {
  const g = { ops: Z.b64u(S.keys.opsRaw) }; if (roles.some((r) => ROLES[r]?.fin)) g.fin = Z.b64u(S.keys.finRaw);
  return Z.eciesSeal(pubJwk, g);
}
async function useGrant(privJwk, grant) {
  const g = await Z.eciesOpen(privJwk, grant);
  S.keys = { opsRaw: Z.unb64u(g.ops), ops: await Z.aesKey(Z.unb64u(g.ops)) };
  if (g.fin) { S.keys.finRaw = Z.unb64u(g.fin); S.keys.fin = await Z.aesKey(S.keys.finRaw); }
}

// ---------- Face ID (admin) ----------
const PRF = 'lorav-prf-v1';
let prfSalt = null; const salt = async () => (prfSalt ||= new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(PRF))));
export const passkeySupported = () => !!(window.PublicKeyCredential && navigator.credentials);
export async function createPasskey(label) {
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: 'Lorav CFO', id: location.hostname }, user: { id: Z.rand(16), name: 'Admin', displayName: 'Lorav Admin' }, challenge: Z.rand(32),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    extensions: { prf: { eval: { first: await salt() } } }, timeout: 120000,
  } });
  let out = cred.getClientExtensionResults()?.prf?.results?.first;
  if (!out) out = (await getPasskey([Z.b64u(cred.rawId)])).secret;
  if (!out) throw new Error('இந்த phone-ல Face ID key support இல்லை — password மட்டும் use பண்ணுங்க');
  return { cred_id: Z.b64u(cred.rawId), secret: new Uint8Array(out), label };
}
async function getPasskey(credIds) {
  const a = await navigator.credentials.get({ publicKey: { challenge: Z.rand(32), rpId: location.hostname, userVerification: 'required', timeout: 120000, allowCredentials: credIds.map((id) => ({ type: 'public-key', id: Z.unb64u(id) })), extensions: { prf: { eval: { first: await salt() } } } } });
  const out = a.getClientExtensionResults()?.prf?.results?.first; if (!out) throw new Error('Face ID key கிடைக்கல — password-ல login பண்ணுங்க');
  return { cred_id: Z.b64u(a.rawId), secret: new Uint8Array(out) };
}

// ---------- setup / login / access request ----------
export async function setupAdmin({ name, login, password, setupCode, business, usePasskey }) {
  const { uk, bundle } = await makeAuthBundle(password);
  const opsRaw = Z.rand(32); const finRaw = Z.rand(32);
  S.keys = { opsRaw, finRaw, ops: await Z.aesKey(opsRaw), fin: await Z.aesKey(finRaw) };
  const grant = await Z.eciesSeal(bundle.pub_jwk, { ops: Z.b64u(opsRaw), fin: Z.b64u(finRaw) });
  const body = { name, login, setup_code: setupCode, business, auth_bundle: bundle, grant };
  if (usePasskey) { const pk = await createPasskey('iPhone Face ID'); const s = await Z.splitSecret(pk.secret); body.passkey = { cred_id: pk.cred_id, auth: s.auth, wrapped: await Z.sealBytes(s.wrap, uk) }; }
  const r = await api('/auth/setup', { method: 'POST', body });
  S.me = r.me; S.db = emptyDb(); S.since = 0;
  S.priv = await Z.openJson(await privKey(uk), bundle.priv_enc); await saveNotifyKey(S.priv).catch(() => {});
}
async function finishLogin(r, uk) {
  const priv = await Z.openJson(await privKey(uk), r.priv_enc);
  await useGrant(priv, r.grant); S.priv = priv; S.me = r.me;
  if (r.me.roles.includes('admin')) await saveNotifyKey(priv).catch(() => {});
  await loadAll();
}
export async function loginPassword(login, password) {
  const st = await api('/auth/salt', { method: 'POST', body: { login } });
  const s = await Z.splitSecret(await Z.passwordSecret(password, st.salt, st.iter));
  const r = await api('/auth/login', { method: 'POST', body: { method: 'password', login, auth: s.auth } });
  await finishLogin(r, await Z.openBytes(s.wrap, r.wrapped));
}
export async function loginPasskey(credIds) {
  const pk = await getPasskey(credIds); const s = await Z.splitSecret(pk.secret);
  const r = await api('/auth/login', { method: 'POST', body: { method: 'passkey', cred_id: pk.cred_id, auth: s.auth } });
  await finishLogin(r, await Z.openBytes(s.wrap, r.wrapped));
}
export async function requestAccess({ name, login, password }) {
  const { bundle } = await makeAuthBundle(password);
  return api('/auth/request', { method: 'POST', body: { name, login, auth_bundle: bundle } });
}
export async function changePassword(oldPw, newPw) {
  const st = await api('/auth/salt', { method: 'POST', body: { login: S.me.login } });
  const old = await Z.splitSecret(await Z.passwordSecret(oldPw, st.salt, st.iter));
  const r = await api('/auth/login', { method: 'POST', body: { method: 'password', login: S.me.login, auth: old.auth } });
  const uk = await Z.openBytes(old.wrap, r.wrapped);
  const nsalt = Z.b64u(Z.rand(16)); const n = await Z.splitSecret(await Z.passwordSecret(newPw, nsalt, Z.PW_ITER));
  await api('/auth/password', { method: 'POST', body: { old_auth: old.auth, salt: nsalt, iter: Z.PW_ITER, auth: n.auth, pw_wrapped: await Z.sealBytes(n.wrap, uk) } });
}
export async function addFaceId(password) {
  const st = await api('/auth/salt', { method: 'POST', body: { login: S.me.login } });
  const s = await Z.splitSecret(await Z.passwordSecret(password, st.salt, st.iter));
  const r = await api('/auth/login', { method: 'POST', body: { method: 'password', login: S.me.login, auth: s.auth } });
  const uk = await Z.openBytes(s.wrap, r.wrapped); const pk = await createPasskey('Face ID'); const p = await Z.splitSecret(pk.secret);
  await api('/auth/passkeys', { method: 'POST', body: { cred_id: pk.cred_id, auth: p.auth, wrapped: await Z.sealBytes(p.wrap, uk), label: 'Face ID' } });
}
export async function logout() { try { await api('/auth/logout', { method: 'POST' }); } catch { /* offline */ } lock(); await idbClear(); await clearFiles(); }
export function lock() { S.me = null; S.keys = {}; S.priv = null; S.db = null; S.since = 0; }

// ---------- local encrypted cache (works offline; only ciphertext is kept on the phone) ----------
function idb() { return new Promise((res, rej) => { const r = indexedDB.open('lorav', 1); r.onupgradeneeded = () => { r.result.createObjectStore('rows'); r.result.createObjectStore('kv'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function idbAll(store) { const db = await idb(); return new Promise((res) => { const out = []; const c = db.transaction(store).objectStore(store).openCursor(); c.onsuccess = () => { const cur = c.result; if (cur) { out.push([cur.key, cur.value]); cur.continue(); } else res(out); }; c.onerror = () => res(out); }); }
async function idbPut(store, pairs) { const db = await idb(); return new Promise((res) => { const tx = db.transaction(store, 'readwrite'); const os = tx.objectStore(store); for (const [k, v] of pairs) v === undefined ? os.delete(k) : os.put(v, k); tx.oncomplete = res; tx.onerror = res; }); }
async function idbClear() { try { const db = await idb(); await new Promise((res) => { const tx = db.transaction(['rows', 'kv'], 'readwrite'); tx.objectStore('rows').clear(); tx.objectStore('kv').clear(); tx.oncomplete = res; tx.onerror = res; }); } catch { /* ignore */ } }

async function decryptRow(row) {
  const key = S.keys[keyName(row.cls)]; if (!key || !row.blob) return null;
  try { return { ...(await Z.openJson(key, row.blob)), id: row.id, _cls: row.cls, _ver: row.ver, _by: row.by, _upd: row.upd }; } catch { return null; }
}
async function applyRows(rows) {
  for (const row of rows) {
    if (!KINDS[row.kind] || !canReadKind(S.me.roles, row.kind, row.cls)) continue;
    const list = S.db[row.kind]; const i = list.findIndex((x) => x.id === row.id);
    if (row.del) { if (i >= 0) list.splice(i, 1); continue; }
    const obj = await decryptRow(row); if (!obj) continue;
    if (i >= 0) list[i] = obj; else list.push(obj);
    if (row.upd > S.since) S.since = row.upd;
  }
  for (const row of rows) if (row.upd > S.since) S.since = row.upd;
}
export async function loadAll() {
  // always start fresh from the server (roles / keys may have changed); the encrypted cache is only for offline use
  S.db = emptyDb(); S.since = 0;
  S.outbox = ((await idbAll('kv')).find(([k]) => k === 'outbox') || [])[1] || [];
  try { await flushOutbox(); const rows = []; let more = true; while (more) { const part = await api('/recs?since=' + (rows.length ? rows[rows.length - 1].upd : 0)); rows.push(...part); more = part.length >= 2000; }
    await idbClearRows(); await idbPut('rows', rows.filter((r) => !r.del).map((r) => [r.id, r])); await applyRows(rows); S.online = true;
  } catch (e) { if (e.status === 401) throw e; S.online = false; const cached = await idbAll('rows'); await applyRows(cached.map(([, v]) => v).sort((a, b) => a.upd - b.upd)); }
}
async function idbClearRows() { const db = await idb(); await new Promise((res) => { const tx = db.transaction('rows', 'readwrite'); tx.objectStore('rows').clear(); tx.oncomplete = res; tx.onerror = res; }); }
export async function sync() {
  try {
    await flushOutbox();
    let more = true;
    while (more) {
      const rows = await api('/recs?since=' + S.since);
      await idbPut('rows', rows.map((r) => [r.id, r.del ? undefined : r]));
      await applyRows(rows); more = rows.length >= 2000;
    }
    S.online = true;
  } catch (e) { if (e.status === 401) throw e; S.online = false; }
  return S.online;
}

// ---------- save / delete (staff changes to money records go to the admin) ----------
export async function save(kind, obj) {
  const cls = clsOf(kind, obj); const key = S.keys[keyName(cls)]; if (!key) throw new Error('இதுக்கு உங்களுக்கு access இல்லை');
  const id = obj.id || newId(); const cur = S.db[kind].find((x) => x.id === id);
  const clean = Object.fromEntries(Object.entries(obj).filter(([k]) => !k.startsWith('_') && k !== 'id'));
  if (!cur) clean.created_by = S.me.name; clean.updated_by = S.me.name;
  const rec = { id, kind, cls, ver: cur ? cur._ver : 0, blob: await Z.sealJson(key, clean) };
  return pushRecs([rec], [{ kind, id, obj: { ...clean, id, _cls: cls, _ver: rec.ver, _by: S.me.id, _local: true } }]);
}
export async function saveMany(kind, objs) {
  const key = S.keys[KINDS[kind].cls]; if (!key) throw new Error('இதுக்கு உங்களுக்கு access இல்லை');
  for (let i = 0; i < objs.length; i += 100) {
    const part = objs.slice(i, i + 100); const recs = []; const locals = [];
    for (const o of part) { const id = o.id || newId(); const clean = Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('_') && k !== 'id')); clean.created_by = S.me.name; const cls = clsOf(kind, o); recs.push({ id, kind, cls, ver: 0, blob: await Z.sealJson(key, clean) }); locals.push({ kind, id, obj: { ...clean, id, _cls: cls, _ver: 0 } }); }
    await pushRecs(recs, locals);
  }
}
// once, on the admin's phone: open the old-book bills / receipts to the accountant (contents unchanged)
export async function shareOldParty() {
  const list = S.db.hist.filter((h) => h._ver && h._cls !== 'party' && clsOf('hist', h) === 'party'); const key = S.keys.fin; if (!list.length || !key) return 0;
  for (let i = 0; i < list.length; i += 100) {
    const recs = []; const locals = [];
    for (const h of list.slice(i, i + 100)) { const clean = Object.fromEntries(Object.entries(h).filter(([k]) => !k.startsWith('_') && k !== 'id')); recs.push({ id: h.id, kind: 'hist', cls: 'party', ver: h._ver, blob: await Z.sealJson(key, clean) }); locals.push({ kind: 'hist', id: h.id, obj: { ...clean, id: h.id, _cls: 'party', _ver: h._ver } }); }
    await pushRecs(recs, locals); if (!S.online) break;
  }
  return list.length;
}
export async function remove(kind, id) {
  const cur = S.db[kind].find((x) => x.id === id); if (!cur) return { ok: true };
  return pushRecs([{ id, kind, ver: cur._ver, del: true }], [{ kind, id, del: true }]);
}
async function pushRecs(recs, locals) {
  let res;
  try { res = (await api('/recs', { method: 'POST', body: { recs } })).results; S.online = true; }
  catch (e) {
    if (e.status) throw e;
    // offline: keep it (encrypted) and send later; show it now
    S.outbox.push(...recs); await idbPut('kv', [['outbox', S.outbox]]); S.online = false;
    for (const l of locals) applyLocal(l); return { offline: true };
  }
  const out = { ok: true, approval: false };
  for (const [i, r] of res.entries()) {
    if (r.error === 'conflict') { await sync(); throw new Error('வேற phone-ல இதே entry மாறியிருக்கு — refresh ஆச்சு, மறுபடி try பண்ணுங்க'); }
    if (r.error) throw new Error(r.error);
    if (r.approval) { out.approval = true; S.pendingApproval.add(r.id); continue; }
    const l = locals[i]; if (l.obj) { l.obj._ver = r.ver; l.obj._upd = r.upd; } applyLocal(l);
  }
  sync().catch(() => {});
  return out;
}
function applyLocal(l) { const list = S.db[l.kind]; const i = list.findIndex((x) => x.id === l.id); if (l.del) { if (i >= 0) list.splice(i, 1); } else if (i >= 0) list[i] = l.obj; else list.push(l.obj); }
async function flushOutbox() {
  if (!S.outbox.length) return;
  const batch = S.outbox.slice(); const res = (await api('/recs', { method: 'POST', body: { recs: batch } })).results;
  S.outbox = S.outbox.slice(batch.length); await idbPut('kv', [['outbox', S.outbox]]);
  const errs = res.filter((r) => r.error); if (errs.length) console.log('outbox errors', errs);
}

// shared bill / receipt numbers (from the server, so two phones never clash)
export async function nextNo(code, prefix) {
  const y = fy(); const { n } = await api('/counter', { method: 'POST', body: { series: `${code}-${y}` } });
  return `${prefix || code}/${y.slice(0, 2)}-${y.slice(2)}/${String(n).padStart(4, '0')}`;
}

// ---------- admin ----------
export const listUsers = () => api('/users');
export async function approveUser(u, roles) { await api('/users/approve', { method: 'POST', body: { id: u.id, roles, grant: await makeGrant(u.request.pub_jwk, roles) } }); }
export const rejectUser = (u) => api('/users/reject', { method: 'POST', body: { id: u.id } });
export async function setRoles(u, roles) { await api('/users/update', { method: 'POST', body: { id: u.id, roles, grant: await makeGrant(u.pub_jwk, roles) } }); }
export const blockUser = (u) => api('/users/update', { method: 'POST', body: { id: u.id, status: 'blocked' } });
export const listApprovals = () => api('/approvals');
export async function openApproval(a) { if (!a.blob) return null; const key = S.keys[keyName(a.cls)]; try { return await Z.openJson(key, a.blob); } catch { return null; } }
export async function decide(id, ok) { await api('/approvals/decide', { method: 'POST', body: { id, ok } }); await sync(); }

// ---------- encrypted notifications to the admin(s) ----------
// the admin's private key is kept on the admin phone as a non-extractable key so the service worker can open alerts
async function saveNotifyKey(privJwk) {
  const k = await crypto.subtle.importKey('jwk', privJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  await idbPut('kv', [['npriv', k]]);
}
let adminKeys = null;
async function sealForAdmins(obj) {
  if (!adminKeys) adminKeys = await api('/admins/keys');
  return Promise.all(adminKeys.map(async (a) => ({ user_id: a.id, blob: await Z.eciesSeal(a.pub_jwk, obj) })));
}
export async function putSummary(at, note) { return api('/notes', { method: 'PUT', body: { at, blobs: await sealForAdmins(note) } }); }
export async function sendAlert(note) { try { return await api('/alert', { method: 'POST', body: { blobs: await sealForAdmins(note) } }); } catch { return null; } }

// ---------- big files (catalog pages): sealed with the business key, fetched only when opened, kept on this phone for offline ----------
function fdb() { return new Promise((res, rej) => { const r = indexedDB.open('lorav-files', 1); r.onupgradeneeded = () => r.result.createObjectStore('f'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function fget(k) { try { const db = await fdb(); return await new Promise((res) => { const g = db.transaction('f').objectStore('f').get(k); g.onsuccess = () => res(g.result); g.onerror = () => res(undefined); }); } catch { return undefined; } }
async function fput(k, v) { try { const db = await fdb(); await new Promise((res) => { const tx = db.transaction('f', 'readwrite'); tx.objectStore('f').put(v, k); tx.oncomplete = res; tx.onerror = res; }); } catch { /* cache only */ } }
export async function clearFiles(keepPrefix = '') { try { const db = await fdb(); await new Promise((res) => { const tx = db.transaction('f', 'readwrite'); const os = tx.objectStore('f'); const c = os.openCursor(); c.onsuccess = () => { const cur = c.result; if (!cur) return; if (!keepPrefix || !String(cur.key).startsWith(keepPrefix)) cur.delete(); cur.continue(); }; tx.oncomplete = res; tx.onerror = res; }); } catch { /* nothing */ } }
export async function putFilePart(id, part, bytes) {
  if (!S.keys.ops) throw new Error('Login பண்ணுங்க'); const blob = await Z.sealBytes(S.keys.ops, bytes);
  if (blob.length > 1900000) throw new Error('Page ரொம்ப பெருசு'); await api('/files', { method: 'POST', body: { id, part, blob } }); await fput(id + ':' + part, blob);
}
export async function getFilePart(id, part) {
  if (!S.keys.ops) throw new Error('Login பண்ணுங்க'); const k = id + ':' + part; let blob = await fget(k);
  if (!blob) { blob = (await api(`/files?id=${encodeURIComponent(id)}&part=${part}`)).blob; await fput(k, blob); }
  return Z.openBytes(S.keys.ops, blob);
}
export async function deleteFile(id) { await api('/files', { method: 'PUT', body: { id, part: 0, del: true } }); }
export async function removeMany(kind, ids) {
  const recs = []; const locals = [];
  for (const id of ids) { const cur = S.db[kind].find((x) => x.id === id); if (!cur) continue; recs.push({ id, kind, ver: cur._ver, del: true }); locals.push({ kind, id, del: true }); }
  const out = { approval: false }; for (let i = 0; i < recs.length; i += 100) { const r = await pushRecs(recs.slice(i, i + 100), locals.slice(i, i + 100)); if (r.approval) out.approval = true; }
  return out;
}
