// Encrypted data store on the device. Server only ever receives AES-GCM ciphertext.
import * as Z from './zk.js';
import * as C from './calc.js';
import { parseBankSms } from './text.js';

export const TABLES = {
  txns: { chunk: true, fields: { date: 'date', area: ['personal', 'business', 'trading'], kind: ['out', 'in'], amount: 'num', currency: ['INR', 'QAR'], category: 'text', note: 'text', account: 'int' } },
  assets: { fields: { name: 'text!', area: ['personal', 'business', 'trading'], kind: ['savings', 'cash', 'emergency', 'fd', 'liquid_mf', 'equity_mf', 'stocks', 'gold', 'trading_capital', 'other'], value: 'num', currency: ['INR', 'QAR'], last4: 'text', note: 'text' } },
  debts: { fields: { name: 'text!', balance: 'num', rate: 'num', emi: 'num', type: ['emi', 'interest_only'], repay: ['lump', 'part'], due_day: 'int', paid_m: 'text', area: ['personal', 'business', 'trading'], last4: 'text', payee: 'text', note: 'text' } },
  goals: { fields: { name: 'text!', target: 'num', target_date: 'date', saved: 'num', priority: 'int', inflation: 'num' } },
  items: { fields: { name: 'text!', unit: 'text', qty: 'num', cost: 'num', price: 'num', reorder_level: 'num', gst_rate: 'num' } },
  stock_moves: { chunk: true, fields: { item_id: 'int', date: 'date', kind: ['sell', 'buy', 'adjust'], qty: 'num', rate: 'num', party: 'text', note: 'text' } },
  dues: { fields: { party: 'text!', kind: ['receivable', 'payable'], amount: 'num', due_date: 'date', paid: 'int', note: 'text' } },
  trades: { chunk: true, fields: { date: 'date', symbol: 'text', segment: ['fno', 'intraday', 'delivery_st', 'delivery_lt'], setup: 'text', pnl: 'num', charges: 'num', note: 'text' } },
  remittances: { fields: { date: 'date', qar: 'num', inr: 'num', fee_qar: 'num', service: 'text' } },
  india_days: { fields: { from_date: 'date', to_date: 'date', note: 'text' } },
};
const DEFAULTS = { gst_rate: 18, unit: 'pcs', inflation: 6, priority: 3, due_day: 5 };
const todayQ = () => C.todayAt(3);

export const S = { keys: null, inboxPriv: null, data: null, ver: {}, fxRows: [], rateTarget: 0 };
function empty() { const d = { prefs: {}, meta: { next: {} } }; for (const t of Object.keys(TABLES)) d[t] = []; return d; }

export async function api(path, opt = {}) {
  const r = await fetch('/api' + path, { method: opt.method || 'GET', headers: { 'Content-Type': 'application/json', 'X-Logu': '1' }, body: opt.body ? JSON.stringify(opt.body) : undefined, credentials: 'same-origin' });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || 'Error ' + r.status); e.status = r.status; e.data = data; throw e; }
  return data;
}

// ---------- passkey (Face ID) with PRF ----------
let prfSalt = null;
async function salt() { if (!prfSalt) prfSalt = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(Z.PRF_SALT_TEXT))); return prfSalt; }
export const passkeySupported = () => !!(window.PublicKeyCredential && navigator.credentials);
export async function createPasskey(label) {
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: 'Logu AI CFO', id: location.hostname }, user: { id: Z.rand(16), name: 'Boss', displayName: 'Boss — Logu CFO' }, challenge: Z.rand(32),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    extensions: { prf: { eval: { first: await salt() } } }, timeout: 120000,
  } });
  let out = cred.getClientExtensionResults()?.prf?.results?.first;
  if (!out) out = (await getPasskey([Z.b64u(cred.rawId)])).secret;
  if (!out) throw new Error('இந்த device-ல Face ID key (PRF) support இல்லை — iOS 18.4+ வேணும்');
  return { cred_id: Z.b64u(cred.rawId), secret: new Uint8Array(out), label };
}
export async function getPasskey(credIds) {
  const a = await navigator.credentials.get({ publicKey: {
    challenge: Z.rand(32), rpId: location.hostname, userVerification: 'required', timeout: 120000,
    allowCredentials: credIds.map((id) => ({ type: 'public-key', id: Z.unb64u(id) })),
    extensions: { prf: { eval: { first: await salt() } } },
  } });
  const out = a.getClientExtensionResults()?.prf?.results?.first;
  if (!out) throw new Error('Face ID key கிடைக்கல — Password-ல திறங்க');
  return { cred_id: Z.b64u(a.rawId), secret: new Uint8Array(out) };
}

// ---------- setup / unlock ----------
export async function setup({ password, setupCode, usePasskey }) {
  const mk = Z.rand(32); const keys = await Z.masterKeys(mk); const inbox = await Z.makeInboxKeys();
  const pwSalt = Z.b64u(Z.rand(16)); const pw = await Z.splitSecret(await Z.passwordSecret(password, pwSalt, Z.PW_ITER));
  const body = { setup_code: setupCode, pw: { salt: pwSalt, iter: Z.PW_ITER, auth: pw.auth, wrapped: await Z.sealBytes(pw.wrap, mk) }, inbox: { pub_jwk: inbox.pubJwk, wrapped_priv: await Z.sealJson(keys.inboxWrap, inbox.privJwk) } };
  if (usePasskey) { const pk = await createPasskey('iPhone Face ID'); const s = await Z.splitSecret(pk.secret); body.passkey = { cred_id: pk.cred_id, auth: s.auth, wrapped: await Z.sealBytes(s.wrap, mk), label: pk.label }; }
  await api('/auth/setup', { method: 'POST', body });
  await afterUnlock(mk, inbox.privJwk); S.data = empty(); S.ver = {}; S.mk = mk;
  await saveAll();
}
export async function unlockPasskey(credIds) {
  const pk = await getPasskey(credIds); const s = await Z.splitSecret(pk.secret);
  const r = await api('/auth/login', { method: 'POST', body: { method: 'passkey', cred_id: pk.cred_id, auth: s.auth } });
  await finishUnlock(await Z.openBytes(s.wrap, r.wrapped), r.inbox_wrapped_priv);
}
export async function unlockPassword(password, st) {
  const s = await Z.splitSecret(await Z.passwordSecret(password, st.pw_salt, st.pw_iter));
  const r = await api('/auth/login', { method: 'POST', body: { method: 'password', auth: s.auth } });
  await finishUnlock(await Z.openBytes(s.wrap, r.wrapped), r.inbox_wrapped_priv);
}
async function finishUnlock(mk, wrappedPriv) {
  const keys = await Z.masterKeys(mk);
  await afterUnlock(mk, await Z.openJson(keys.inboxWrap, wrappedPriv));
  await loadAll();
}
async function afterUnlock(mk, privJwk) {
  S.mk = mk; S.keys = await Z.masterKeys(mk); S.inboxPriv = privJwk;
  await saveNotifyKey(S.keys.notifyRaw);
}
export async function addPasskeyHere(label) {
  const pk = await createPasskey(label); const s = await Z.splitSecret(pk.secret);
  await api('/auth/passkeys', { method: 'POST', body: { cred_id: pk.cred_id, auth: s.auth, wrapped: await Z.sealBytes(s.wrap, S.mk), label } });
}
export async function changePassword(oldPw, newPw, st) {
  const old = await Z.splitSecret(await Z.passwordSecret(oldPw, st.pw_salt, st.pw_iter));
  const saltB = Z.b64u(Z.rand(16)); const n = await Z.splitSecret(await Z.passwordSecret(newPw, saltB, Z.PW_ITER));
  await api('/auth/password', { method: 'POST', body: { old_auth: old.auth, salt: saltB, iter: Z.PW_ITER, auth: n.auth, wrapped: await Z.sealBytes(n.wrap, S.mk) } });
}
export function lock() { S.mk = null; S.keys = null; S.inboxPriv = null; S.data = null; }

// notification key for the service worker (non-extractable, stays on this device)
function idb() { return new Promise((res, rej) => { const r = indexedDB.open('logu-cfo', 1); r.onupgradeneeded = () => r.result.createObjectStore('keys'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function saveNotifyKey(raw) {
  try { const key = await Z.aesKey(raw); const db = await idb(); await new Promise((res, rej) => { const tx = db.transaction('keys', 'readwrite'); tx.objectStore('keys').put(key, 'notify'); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); } catch (e) { console.log('notify key', e); }
}
export const sealNote = async (obj) => Z.sealJson(await Z.aesKey(S.keys.notifyRaw), obj);

// ---------- vault load/save ----------
const blobName = (t, row) => TABLES[t]?.chunk ? `${t}:${String(row.date || todayQ()).slice(0, 4)}` : t;
export async function loadAll() {
  const rows = await api('/vault'); const d = empty(); S.ver = {};
  for (const r of rows) {
    S.ver[r.name] = r.ver; const val = await Z.openJson(S.keys.vault, r.blob); const [t] = r.name.split(':');
    if (t === 'prefs' || t === 'meta') d[t] = val; else if (Array.isArray(d[t])) d[t].push(...val);
  }
  d.meta.next = d.meta.next || {};
  S.data = d; recalc();
  try { const fx = await api('/fx'); S.fxRows = fx.rows; S.rateTarget = fx.rate_target; } catch { S.fxRows = []; }
}
async function putBlob(name, value) {
  const blob = await Z.sealJson(S.keys.vault, value);
  try { const r = await api('/vault/' + name, { method: 'PUT', body: { ver: S.ver[name] || 0, blob } }); S.ver[name] = r.ver; }
  catch (e) { if (e.status === 409) { await loadAll(); throw new Error('வேற device-ல மாற்றம் நடந்திருக்கு — refresh ஆச்சு, மறுபடி try பண்ணுங்க'); } throw e; }
}
export async function save(names) {
  for (const name of new Set(names)) {
    const [t, y] = name.split(':');
    const value = t === 'prefs' || t === 'meta' ? S.data[t] : y ? S.data[t].filter((r) => String(r.date).slice(0, 4) === y) : S.data[t];
    await putBlob(name, value);
  }
}
async function saveAll() { const names = ['prefs', 'meta']; for (const t of Object.keys(TABLES)) { const ys = new Set(S.data[t].map((r) => blobName(t, r))); if (!ys.size) ys.add(TABLES[t].chunk ? `${t}:${todayQ().slice(0, 4)}` : t); names.push(...ys); } await save(names); }

// ---------- CRUD ----------
function clean(t, body, partial = false) {
  const def = TABLES[t].fields; const out = {};
  for (const [k, type] of Object.entries(def)) {
    let v = body[k];
    if (v === undefined || v === null || v === '') {
      if (partial) continue;
      if (type === 'text!') throw new Error(`${k} வேணும்`);
      if (k in DEFAULTS) v = DEFAULTS[k]; else if (type === 'date') v = todayQ(); else if (Array.isArray(type)) v = type[0]; else if (type === 'num' || type === 'int') v = 0; else v = '';
    }
    if (type === 'num') { v = Number(String(v).replace(/,/g, '')); if (!Number.isFinite(v)) throw new Error(`${k} number-ஆ இருக்கணும்`); }
    else if (type === 'int') { v = Math.trunc(Number(v)); if (!Number.isFinite(v)) throw new Error(`${k} number-ஆ இருக்கணும்`); }
    else if (type === 'date') { v = String(v).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`${k} date தப்பு`); }
    else if (Array.isArray(type)) { if (!type.includes(v)) throw new Error(`${k}: ${type.join('/')}`); }
    else v = String(v).slice(0, 300);
    out[k] = v;
  }
  return out;
}
export const fxNow = () => (S.fxRows.length ? S.fxRows[0].qar_inr : { ...C.DEFAULT_PREFS, ...S.data.prefs }.fx_fallback);
const maxId = (t) => S.data[t].reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
// never reuse an id, even when the meta blob (which keeps the counter) did not get saved last time
const nextId = (t) => { const n = Math.max(S.data.meta.next[t] || 0, maxId(t)) + 1; S.data.meta.next[t] = n; return n; };
// ---------- balances and stock are worked out from the entries, never added up step by step ----------
// an account = the balance the bank / owner last gave (base, after entry base_id) + every entry marked for it after that.
// So a save that half-fails, or the same SMS coming twice, can never take the money off twice.
const sgn = (t) => (t.kind === 'in' ? 1 : -1) * Number(t.amount || 0);
export function setBase(a, value, afterId = maxId('txns')) { a.value = Math.round(Number(value) * 100) / 100; a.base = a.value; a.base_id = afterId; }
export function recalc() {
  let ch = false;
  for (const a of S.data.assets) {
    if (a.base === undefined) { a.base = Number(a.value) || 0; a.base_id = maxId('txns'); ch = true; continue; } // older data: today's value is the starting point
    const v = Math.round((a.base + S.data.txns.filter((t) => t.bal_adj === a.id && t.id > (a.base_id || 0)).reduce((x, t) => x + sgn(t), 0)) * 100) / 100;
    if (v !== a.value) { a.value = v; ch = true; }
  }
  for (const it of S.data.items) {
    if (it.base_qty === undefined) { it.base_qty = Number(it.qty) || 0; it.base_mid = maxId('stock_moves'); ch = true; continue; }
    const q = it.base_qty + S.data.stock_moves.filter((m) => m.item_id === it.id && m.id > (it.base_mid || 0)).reduce((x, m) => x + (m.kind === 'sell' ? -m.qty : m.qty), 0);
    if (q !== it.qty) { it.qty = q; ch = true; }
  }
  return ch;
}
export const movesOf = (a) => S.data.txns.filter((t) => t.bal_adj === a.id && t.id > (a.base_id || 0));
function pushRow(t, row, dirty, extra = {}) { row = { id: nextId(t), ...row, ...extra }; S.data[t].push(row); dirty.push(blobName(t, row), 'meta'); return row; }

// learned "this shop / person = this area" rules (kept inside the encrypted meta blob)
const ruleKey = (note) => String(note || '').toLowerCase().replace(/[^a-z\u0B80-\u0BFF ]/g, ' ').trim().split(/\s+/).filter((w) => w.length > 1 && !['vpa', 'upi', 'to', 'at', 'from', 'by', 'the'].includes(w)).slice(0, 2).join(' ');
export const ruleArea = (note) => { const k = ruleKey(note); return k ? (S.data.meta.rules || {})[k] : undefined; };
function learnArea(note, area) { const k = ruleKey(note); if (!k) return false; S.data.meta.rules = { ...(S.data.meta.rules || {}), [k]: area }; return true; }

export async function add(t, body, opts = {}) {
  const row = clean(t, body); const dirty = [];
  if (t === 'txns') { row.amount_inr = C.toInr(row.amount, row.currency, fxNow()); row.source = opts.source || 'manual'; if (row.source !== 'manual' && !row.account) { const ra = ruleArea(row.note); if (ra) row.area = ra; } }
  if (t === 'goals') row.created = todayQ();
  if (t === 'trades') row.source = 'manual';
  if (t === 'stock_moves') {
    const item = S.data.items.find((i) => i.id === row.item_id); if (!item) throw new Error('Item இல்லை');
    if (row.kind === 'buy' && row.rate > 0) item.cost = row.rate; dirty.push('items'); // qty comes from the moves (recalc)
    if (row.kind !== 'adjust' && row.rate > 0) pushRow('txns', { date: row.date, area: 'business', kind: row.kind === 'sell' ? 'in' : 'out', amount: row.qty * row.rate, currency: 'INR', amount_inr: row.qty * row.rate, category: row.kind === 'sell' ? 'sales' : 'purchase', note: `${item.name} × ${row.qty}${row.party ? ' • ' + row.party : ''}`, source: 'stock' }, dirty);
  }
  const extra = { ...(opts.extra || {}) };
  if (t === 'txns' && row.currency === 'QAR' && !row.account && ['manual', 'chat', 'photo'].includes(row.source)) {
    const a = S.data.assets.find((x) => x.name === 'Bank (QAR)') || S.data.assets.find((x) => x.currency === 'QAR' && ['cash', 'savings'].includes(x.kind));
    if (a) { extra.bal_adj = a.id; dirty.push('assets'); }
  }
  const r = pushRow(t, row, dirty, extra);
  if (t === 'assets') setBase(r, r.value);
  if (t === 'items') { r.base_qty = Number(r.qty) || 0; r.base_mid = maxId('stock_moves'); }
  if (recalc()) dirty.push('assets', 'items');
  if (!opts.noSave) await save(dirty);
  return { row: r, dirty };
}
export async function update(t, id, body) {
  const row = S.data[t].find((r) => r.id === Number(id)); if (!row) throw new Error('இல்லை');
  const before = blobName(t, row); const oldArea = row.area; const extra = [];
  Object.assign(row, clean(t, body, true));
  if (t === 'assets' && body.value !== undefined && body.value !== '') { setBase(row, row.value); row.bal_date = todayQ(); row.bal_ts = Date.now(); } // owner typed the balance: start from it
  if (t === 'items' && body.qty !== undefined && body.qty !== '') { row.base_qty = Number(row.qty) || 0; row.base_mid = maxId('stock_moves'); }
  if (recalc()) extra.push('assets', 'items');
  if (t === 'txns') { row.amount_inr = C.toInr(row.amount, row.currency, fxNow()); if (body.area && body.area !== oldArea && learnArea(row.note, body.area)) extra.push('meta'); }
  await save([before, blobName(t, row), ...extra]);
}
export async function remove(t, id) {
  const i = S.data[t].findIndex((r) => r.id === Number(id)); if (i < 0) return;
  const row = S.data[t][i]; const dirty = [blobName(t, row)];
  if (t === 'stock_moves') dirty.push('items');
  if (t === 'txns' && row.bal_adj) dirty.push('assets');
  if (t === 'items') { const ms = S.data.stock_moves.filter((m) => m.item_id === row.id); for (const m of ms) dirty.push(blobName('stock_moves', m)); S.data.stock_moves = S.data.stock_moves.filter((m) => m.item_id !== row.id); }
  S.data[t].splice(i, 1); recalc(); await save(dirty);
}
export async function setPrefs(p) {
  p = Object.fromEntries(Object.entries(p).filter(([k]) => k in C.DEFAULT_PREFS).map(([k, v]) => [k, typeof C.DEFAULT_PREFS[k] === 'number' ? Number(v) || 0 : String(v)]));
  S.data.prefs = { ...S.data.prefs, ...p }; await save(['prefs']);
  if ('rate_target' in p) { await api('/rate_target', { method: 'PUT', body: { rate_target: p.rate_target } }); S.rateTarget = Number(p.rate_target) || 0; }
}
export async function importCsvRows(rows) {
  const dirty = []; let n = 0;
  for (const o of rows) { try { const amt = Number(String(o.amount).replace(/,/g, '')); const r = await add('txns', { ...o, amount: Math.abs(amt), kind: o.kind || (amt < 0 ? 'out' : 'in'), currency: (o.currency || 'INR').toUpperCase(), area: o.area || 'personal' }, { noSave: true, source: 'import' }); dirty.push(...r.dirty); n++; } catch { /* skip */ } }
  if (dirty.length) await save(dirty); return n;
}

// ---------- EMI SMS → loan balance goes down automatically ----------
export function matchDebt(sms, text) {
  const live = S.data.debts.filter((d) => d.balance > 0);
  if (sms.last4) { const d = live.find((x) => x.last4 && x.last4 === sms.last4); if (d) return d; }
  // money sent to a person/lender: match the bank's payee name with the debt's name or "payee" (bank/UPI name)
  const P = String(sms.party || '').toLowerCase();
  if (P) {
    const words = (x) => String(x || '').toLowerCase().split(/[^a-z0-9\u0B80-\u0BFF]+/).filter((w) => w.length >= 4);
    const hits = live.filter((d) => [...words(d.payee), ...words(d.name)].some((w) => new RegExp('(^|[^a-z])' + w.replace(/[.*+?^${}()|[\]\\]/g, '') + '([^a-z]|$)').test(P)));
    if (hits.length === 1) return hits[0];
  }
  if (!/\b(emi|loan|instal+ment|repayment)\b/i.test(text || '')) return null;
  const amt = C.toInr(sms.amount, sms.currency, fxNow());
  const near = live.filter((d) => d.emi > 0 && Math.abs(d.emi - amt) <= Math.max(1, d.emi * 0.02));
  return near.length === 1 ? near[0] : null; // only when exactly one loan fits
}
export function payDebt(debt, amountInr) {
  const interest = debt.balance * (debt.rate || 0) / 1200;           // this month's interest part of the EMI
  const principal = Math.max(0, amountInr - interest);
  debt.balance = Math.max(0, Math.round((debt.balance - principal) * 100) / 100);
  return principal;
}

// ---------- inbox: SMS + Dhan sealed by server to our public key ----------
const qarBank = () => S.data.assets.find((x) => x.name === 'Bank (QAR)') || S.data.assets.find((x) => x.currency === 'QAR' && ['cash', 'savings'].includes(x.kind));
// one time: Qatar bank SMS entries that never moved the QAR account (after its last balance, or from yesterday on when it has none)
function fixQarSms() {
  if (S.data.meta.qarfix1) return []; S.data.meta.qarfix1 = 1; const dirty = ['meta']; const a = qarBank(); if (!a) return dirty;
  const y = new Date(Date.now() - 86400000).toISOString().slice(0, 10); const from = a.bal_date || y;
  for (const t of S.data.txns) { if (!['mail', 'sms'].includes(t.source) || t.currency !== 'QAR' || t.account || t.bal_adj || !(a.bal_date ? t.date > from : t.date >= from)) continue;
    t.bal_adj = a.id; t.account = a.id; dirty.push('assets', 'txns'); }
  return dirty;
}
// one time: mail entries that came after the account's last bank balance but never moved it (before the fix above)
function fixMailBalances() {
  if (S.data.meta.balfix1) return []; const dirty = ['meta']; S.data.meta.balfix1 = 1;
  for (const t of S.data.txns) { if (!['mail', 'sms'].includes(t.source) || !t.account || t.bal_adj) continue; const a = S.data.assets.find((x) => x.id === t.account);
    if (!a || !a.bal_date || !(t.date > a.bal_date)) continue; t.bal_adj = a.id; dirty.push('assets', 'txns'); }
  return dirty;
}
export async function processInbox() {
  const fx = [...fixMailBalances(), ...fixQarSms()]; if (fx.length) await save([...new Set(fx)]);
  const items = await api('/inbox'); if (!items.length) return 0;
  const dirty = []; const done = []; let n = 0;
  for (const it of items) {
    try {
      const v = await Z.eciesOpen(S.inboxPriv, it.blob);
      if (it.kind === 'sms') {
        // device-side dedupe: the same mail / SMS never becomes two entries, even if it is sent again
        const tkey = 'tx:' + (await Z.sha256b64(String(v.text).replace(/\s+/g, ' ').trim())).slice(0, 22);
        const key = v.id ? 'gm:' + v.id : tkey;
        const known = (k) => S.data.txns.some((t) => t.ext === k || t.ext2 === k) || (S.data.meta.review || []).some((r) => r.key === k || r.key2 === k);
        if (known(key) || known(tkey)) { done.push(it.id); continue; }
        const s = parseBankSms(v.text);
        if (s) {
          let acc = s.last4 ? S.data.assets.find((a) => a.last4 && a.last4 === s.last4) : null;
          if (!acc && s.currency === 'QAR') { // Qatar bank SMS: it is the "Bank (QAR)" account the owner keeps; link its card / a/c digits the first time
            acc = qarBank(); if (acc && s.last4 && !acc.last4) { acc.last4 = s.last4; dirty.push('assets'); }
          }
          if (s.last4 && !acc) { // first mail from a new account: create it automatically (Plan → சொத்து-ல பெயர் மாத்திக்கலாம்)
            acc = pushRow('assets', { name: `Bank ••${s.last4}`, area: 'personal', kind: 'savings', value: s.balance ?? 0, currency: s.currency, last4: s.last4, note: 'auto from bank mail' }, dirty, { bal_date: s.balance !== null ? v.date || '' : '' });
            dirty.push('assets');
          }
          const debt = s.kind === 'out' ? matchDebt(s, v.text) : null;
          // mail without "Avl Bal": move the account by the amount itself (only for mails newer than the last balance the bank gave)
          let balAdj = null;
          const at = Date.parse(it.ts || '') || Date.now(); // when this SMS / mail reached the server
          if (acc && (s.balance === null || s.balance === undefined) && (!acc.bal_date || !v.date || v.date > acc.bal_date || (v.date === acc.bal_date && acc.bal_ts && at > acc.bal_ts))) { balAdj = acc.id; dirty.push('assets'); }
          const r = await add('txns', { date: v.date, area: debt ? debt.area : acc ? acc.area : v.area, kind: s.kind, amount: s.amount, currency: s.currency, category: debt ? 'emi' : s.category, note: debt ? `EMI • ${debt.name}` : s.party, account: acc ? acc.id : 0 }, { noSave: true, source: v.id ? 'mail' : 'sms', extra: { ...(balAdj ? { bal_adj: balAdj } : {}), ext: key, ext2: tkey, last4: s.last4 || '' } }); dirty.push(...r.dirty); n++;
          if (debt) { payDebt(debt, C.toInr(s.amount, s.currency, fxNow())); debt.paid_m = C.payCycle(debt, v.date || todayQ()); dirty.push('debts'); }
          if (acc && s.balance !== null && s.balance >= 0 && (!acc.bal_date || !v.date || v.date >= acc.bal_date)) {
            // the bank sends no alert for small UPI payments (under ₹500): the gap between what we tracked and the bank's balance is those
            if (acc.bal_ts) { recalc(); const expect = acc.value + (s.kind === 'in' ? s.amount : -s.amount); const gap = Math.round((s.balance - expect) * 100) / 100;
              if (Math.abs(gap) >= 1 && Math.abs(gap) <= 50000) { const g = await add('txns', { date: v.date || todayQ(), area: acc.area || 'personal', kind: gap < 0 ? 'out' : 'in', amount: Math.abs(gap), currency: acc.currency || s.currency, category: 'other', note: gap < 0 ? 'SMS வராத சின்ன செலவுகள் (₹500-க்கு கீழ)' : 'SMS வராத வரவு', account: acc.id }, { noSave: true, source: 'gap' }); dirty.push(...g.dirty); } }
            recalc(); setBase(acc, s.balance, r.row.id); acc.bal_date = v.date || acc.bal_date; acc.bal_ts = at; dirty.push('assets'); } // bank's own "Avl Bal" keeps the account exact
        } else {
          // never drop a message silently: keep it (encrypted) for the owner to review
          S.data.meta.review = [{ id: Date.now() + Math.random(), key, key2: tkey, date: v.date, text: String(v.text).slice(0, 900) }, ...(S.data.meta.review || [])].slice(0, 50);
          dirty.push('meta'); n++;
        }
      } else if (it.kind === 'lorav') {
        // Lorav business summary: keep the latest, and show the business value as one asset (cash + bank + stock + receivable − payable)
        if (!S.data.meta.lorav || v.date >= S.data.meta.lorav.date) {
          S.data.meta.lorav = v; dirty.push('meta');
          const val = Math.round((v.cash + v.bank + v.stock_value + v.receivable - v.payable) * 100) / 100;
          const a = S.data.assets.find((x) => x.name === 'Lorav business');
          if (a) setBase(a, val); else pushRow('assets', { name: 'Lorav business', area: 'business', kind: 'other', value: val, currency: 'INR', note: 'auto from Lorav CFO' }, dirty);
          dirty.push('assets');
        }
        n++;
      } else if (it.kind === 'dhan') {
        for (const p of v.positions) {
          const ex = S.data.trades.find((t) => t.ext_id === p.ext_id);
          if (ex) { ex.pnl = p.pnl; dirty.push(blobName('trades', ex)); }
          else { const r = await add('trades', { date: v.date, symbol: p.symbol, segment: p.segment, pnl: p.pnl, note: 'Dhan auto' }, { noSave: true, extra: { source: 'dhan', ext_id: p.ext_id } }); dirty.push(...r.dirty); }
          n++;
        }
        if (v.fund > 0) {
          const a = S.data.assets.find((x) => x.name === 'Dhan' && x.kind === 'trading_capital');
          if (a) setBase(a, v.fund); else pushRow('assets', { name: 'Dhan', area: 'trading', kind: 'trading_capital', value: v.fund, currency: 'INR', note: 'auto' }, dirty);
          dirty.push('assets');
        }
      }
      done.push(it.id);
    } catch (e) { console.log('inbox item', it.id, e); S.data.meta.review = [{ id: Date.now() + Math.random(), date: todayQ(), text: '⚠️ படிக்க முடியல (' + (e.message || e) + ')' }, ...(S.data.meta.review || [])].slice(0, 50); dirty.push('meta'); done.push(it.id); }
  }
  if (recalc()) dirty.push('assets', 'items');
  if (dirty.length) await save(dirty);
  if (done.length) await api('/inbox/done', { method: 'POST', body: { ids: done } });
  return n;
}
export function viewData() { return { ...S.data, fxRows: S.fxRows, rate_target: S.rateTarget }; }

// ---------- statement import (dedupe against existing entries) ----------
// Statement import + check against entries that came from bank mails / SMS:
//  same amount + same type (debit/credit) + date within 2 days (+ same account when both known) = SAME transaction → one entry, marked ✅ confirmed
//  in statement but no mail → added, marked "statement-only";  mail entry in the statement period but missing in statement → marked "not in statement"
const dayDiff = (a, b) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);
export async function importTxns(txns, { account = 0 } = {}) {
  const rows = txns.filter((t) => t.date && t.amount > 0);
  const dirty = []; const rep = { added: 0, dup: 0, matched: 0, onlyStmt: [], onlyMail: [] };
  if (!rows.length) return rep;
  const from = rows.reduce((m, t) => (t.date < m ? t.date : m), rows[0].date), to = rows.reduce((m, t) => (t.date > m ? t.date : m), rows[0].date);
  const accOk = (t) => !account || !t.account || t.account === account;
  const cents = (n) => Math.round(n * 100);
  // earlier imports of the same statement: count per key so two genuine ₹100 payments on one day both stay
  const prev = {}; for (const t of S.data.txns) if (t.source === 'statement' && accOk(t)) { const k = `${t.date}|${cents(t.amount)}|${t.kind}`; prev[k] = (prev[k] || 0) + 1; }
  const alerts = S.data.txns.filter((t) => (t.source === 'mail' || t.source === 'sms') && accOk(t) && t.date >= addDays(from, -2) && t.date <= addDays(to, 2));
  const used = new Set();
  // "SMS வராத" guesses in this period are replaced by the statement's real rows
  const gaps = S.data.txns.filter((t) => t.source === 'gap' && accOk(t) && t.date >= from && t.date <= to);
  if (gaps.length) { dirty.push(...gaps.map((g) => blobName('txns', g))); S.data.txns = S.data.txns.filter((t) => !gaps.includes(t)); rep.gaps = gaps.length; }
  for (const t of rows) {
    const k = `${t.date}|${cents(t.amount)}|${t.kind}`;
    if (prev[k] > 0) { prev[k]--; rep.dup++; continue; }
    const cand = alerts.filter((a) => !used.has(a.id) && a.kind === t.kind && a.currency === t.currency && cents(a.amount) === cents(t.amount) && dayDiff(a.date, t.date) <= 2)
      .sort((a, b) => (b.account === account) - (a.account === account) || dayDiff(a.date, t.date) - dayDiff(b.date, t.date));
    if (cand[0]) {
      const a = cand[0]; used.add(a.id); rep.matched++;
      a.recon = 'ok'; if (!a.account && account) a.account = account; if (t.note && (!a.note || a.note.length < 4)) a.note = t.note.slice(0, 80);
      dirty.push(blobName('txns', a)); continue;
    }
    try { const r = await add('txns', t, { noSave: true, source: 'statement', extra: { recon: 'stmt_only' } }); dirty.push(...r.dirty); rep.added++; rep.onlyStmt.push(r.row); } catch { /* skip bad row */ }
  }
  for (const a of alerts) if (!used.has(a.id) && a.date >= from && a.date <= to && a.recon !== 'ok') { a.recon = 'not_in_stmt'; rep.onlyMail.push(a); dirty.push(blobName('txns', a)); }
  if (dirty.length) await save([...new Set(dirty)]);
  return rep;
}
function addDays(d, n) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }

// account for a statement: chosen one, or one with the same last 4 digits, or a new one
export async function ensureAccount(id, { name, last4, currency = 'INR', area = 'personal', note = '' }) {
  let a = id ? S.data.assets.find((x) => x.id === id) : null;
  if (!a && last4) a = S.data.assets.find((x) => x.last4 === last4);
  if (a) { if (last4 && !a.last4) { a.last4 = last4; await save(['assets']); } if (/^Bank ••/.test(a.name) && name && !/^Bank ••/.test(name)) { a.name = name; await save(['assets']); } return a; }
  const r = await add('assets', { name: name || 'Bank', area, kind: 'savings', value: 0, currency, last4: last4 || '', note });
  return r.row;
}
// statement closing balance (can be minus for current / overdraft); newer mail "Avl Bal" can still update it later
export async function setAccountBalance(id, balance, date) {
  const a = S.data.assets.find((x) => x.id === id); if (!a) return;
  if (a.bal_date && date && date < a.bal_date) return;
  setBase(a, balance); a.bal_date = date || a.bal_date; a.bal_ts = Date.now(); await save(['assets']);
}

// ---------- encrypted backup (file stays encrypted; only your Face ID / password can open it) ----------
export async function backupJson() {
  const rows = await api('/vault');
  return JSON.stringify({ app: 'logu-ai-cfo', v: 1, created: new Date().toISOString(), vault: rows });
}
export async function restoreBackup(text) {
  const b = JSON.parse(text);
  if (b.app !== 'logu-ai-cfo' || !Array.isArray(b.vault)) throw new Error('இது Logu CFO backup file இல்லை');
  for (const r of b.vault) await Z.openJson(S.keys.vault, r.blob); // throws if it belongs to other keys
  const cur = await api('/vault'); const ver = Object.fromEntries(cur.map((r) => [r.name, r.ver]));
  for (const r of b.vault) await api('/vault/' + r.name, { method: 'PUT', body: { ver: ver[r.name] || 0, blob: r.blob } });
  await loadAll();
  return b.vault.length;
}

export async function dismissReview(id) { S.data.meta.review = (S.data.meta.review || []).filter((r) => r.id !== id); await save(['meta']); }

// fresh start: totals count only entries from now; old entries stay (hidden), balances set to what the bank shows today
export async function freshStart(balances) {
  const maxId = S.data.txns.reduce((m, t) => Math.max(m, t.id), 0); const d = todayQ();
  S.data.meta.fresh = { id: maxId, date: d, at: Date.now(), prev: S.data.meta.fresh || null };
  for (const b of balances) { const a = S.data.assets.find((x) => x.id === b.id); if (a && Number.isFinite(b.value)) { setBase(a, b.value); a.bal_date = d; a.bal_ts = Date.now(); } }
  await save(['meta', 'assets']);
}
export async function undoFresh() { S.data.meta.fresh = S.data.meta.fresh?.prev || null; await save(['meta']); }

// ---------- "கொடுத்தாச்சா?" — scheduled payments ask until answered ----------
// Yes → an expense (or income) entry on the chosen account, the loan / due is marked paid. No → keeps asking.
export async function markPaid(kind, id, { account, amount, date, note }) {
  const dirty = []; const extra = {}; const amt = Number(amount); if (!(amt > 0)) throw new Error('தொகை சரியா போடுங்க');
  const a = S.data.assets.find((x) => x.id === Number(account)); const cur = a ? a.currency : 'INR';
  let row;
  if (kind === 'debt') {
    const d = S.data.debts.find((x) => x.id === Number(id)); if (!d) throw new Error('கடன் இல்லை');
    payDebt(d, C.toInr(amt, cur, fxNow())); d.paid_m = C.payCycle(d, date); dirty.push('debts');
    row = { date, area: d.area || 'personal', kind: 'out', amount: amt, currency: cur, category: 'emi', note: note || `${C.isInterestOnly(d) ? 'வட்டி' : 'EMI'} ${d.name}`, account: a ? a.id : 0 };
  } else {
    const u = S.data.dues.find((x) => x.id === Number(id)); if (!u) throw new Error('இல்லை');
    u.paid = 1; dirty.push('dues');
    row = { date, area: 'personal', kind: u.kind === 'receivable' ? 'in' : 'out', amount: amt, currency: cur, category: u.kind === 'receivable' ? 'received' : 'due', note: note || u.party, account: a ? a.id : 0 };
  }
  row = clean('txns', row); row.amount_inr = C.toInr(row.amount, row.currency, fxNow()); row.source = 'manual';
  if (a) { extra.bal_adj = a.id; dirty.push('assets'); }
  pushRow('txns', row, dirty, extra); recalc();
  await save(dirty);
}
// already entered from SMS / statement: only mark this month's EMI as paid (balance not touched again)
export function payDebtOnly(d, date) { if (d) d.paid_m = C.payCycle(d, date); }
