// Logu AI CFO — Cloudflare Worker (zero-knowledge). The server stores only encrypted blobs,
// hashes of auth secrets, public FX data and push subscriptions. It can never read money data.
import { makeVapidKeys, sendPush } from './push.js';
import { SCHEMA, SCHEMA_VERSION } from './schema.js';
import { b64u, unb64u, rand, eciesSeal } from '../public/lib/zk.js';

const enc = new TextEncoder();
const nowIso = () => new Date().toISOString();
const todayAt = (h) => new Date(Date.now() + h * 3600000).toISOString().slice(0, 10);
const today = () => todayAt(3);       // Qatar
const todayIndia = () => todayAt(5.5);
const sha = async (s) => b64u(await crypto.subtle.digest('SHA-256', typeof s === 'string' ? enc.encode(s) : s));
const randToken = (n = 32) => b64u(rand(n));
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
const json = (d, status = 200, extra = {}) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SEC, ...extra } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Logu-Key', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const eq = (a, b) => { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
const VAULT_NAME = /^[a-z_]{2,20}(:\d{4})?$/;
const MAX_BLOB = 900000;

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  try { const r = await env.DB.prepare("SELECT value FROM settings WHERE key='schema_version'").first(); if (r && Number(JSON.parse(r.value)) >= SCHEMA_VERSION) { schemaReady = true; return; } } catch { /* first run */ }
  await env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q)));
  await env.DB.prepare("INSERT INTO settings(key,value) VALUES('schema_version',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(SCHEMA_VERSION)).run();
  schemaReady = true;
}
async function getSetting(env, k) { const r = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(k).first(); return r ? JSON.parse(r.value) : null; }
async function setSetting(env, k, v) { await env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(k, JSON.stringify(v)).run(); }
const all = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results;

// ---------- sessions ----------
function cookie(req, name) { const m = (req.headers.get('Cookie') || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)')); return m ? m[1] : null; }
async function newSession(env, req) {
  const tok = randToken(); const exp = new Date(Date.now() + 30 * 86400000).toISOString();
  await env.DB.prepare('INSERT INTO sessions(token_hash,created,expires,ua) VALUES(?,?,?,?)').bind(await sha(tok), nowIso(), exp, (req.headers.get('User-Agent') || '').slice(0, 200)).run();
  return `logu_s=${tok}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${30 * 86400}`;
}
async function authed(env, req) {
  const tok = cookie(req, 'logu_s'); if (!tok) return false;
  const r = await env.DB.prepare('SELECT expires FROM sessions WHERE token_hash=?').bind(await sha(tok)).first();
  return !!r && r.expires > nowIso();
}
async function keyOk(env, key) { return !!key && !!(await env.DB.prepare('SELECT 1 FROM api_keys WHERE key_hash=?').bind(await sha(key)).first()); }
async function isSetup(env) { return !!(await env.DB.prepare('SELECT 1 FROM auth_pw WHERE id=1').first()); }

// ---------- Dhan token (server must use it, so it is sealed with ENC_KEY secret) ----------
async function serverKey(env) {
  if (!env.ENC_KEY || env.ENC_KEY.length < 16) throw new Error('ENC_KEY secret set பண்ணல (Cloudflare → Settings → Variables and Secrets)');
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode(env.ENC_KEY)), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function sealS(env, obj) { const iv = rand(12); const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await serverKey(env), enc.encode(JSON.stringify(obj))); return { iv: b64u(iv), ct: b64u(ct) }; }
async function openS(env, box) { const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(box.iv) }, await serverKey(env), unb64u(box.ct)); return JSON.parse(new TextDecoder().decode(pt)); }

// ---------- inbox (sealed to owner's public key) ----------
async function toInbox(env, kind, obj, hash = null) {
  const k = await env.DB.prepare('SELECT pub_jwk FROM inbox_key WHERE id=1').first(); if (!k) throw new Error('setup பண்ணல');
  await env.DB.prepare('INSERT INTO inbox(ts,kind,blob,hash) VALUES(?,?,?,?)').bind(nowIso(), kind, await eciesSeal(JSON.parse(k.pub_jwk), obj), hash).run();
}

// ---------- external syncs ----------
async function syncFx(env) {
  const r = await fetch('https://open.er-api.com/v6/latest/QAR'); if (!r.ok) throw new Error('fx http ' + r.status);
  const rate = (await r.json())?.rates?.INR; if (!(rate > 0)) throw new Error('fx no INR');
  await env.DB.prepare('INSERT INTO fx(date,qar_inr) VALUES(?,?) ON CONFLICT(date) DO UPDATE SET qar_inr=excluded.qar_inr').bind(today(), Math.round(rate * 10000) / 10000).run();
  return rate;
}
async function syncDhan(env) {
  const box = await getSetting(env, 'dhan'); if (!box) return 'Dhan token இல்லை';
  const { client_id, token } = await openS(env, box);
  const h = { 'access-token': token, 'client-id': client_id, Accept: 'application/json' };
  const day = todayIndia(); const out = { date: day, positions: [], fund: null };
  const pr = await fetch('https://api.dhan.co/v2/positions', { headers: h }); if (!pr.ok) throw new Error('Dhan positions ' + pr.status);
  for (const p of (await pr.json()) || []) {
    const pnl = Number(p.realizedProfit || 0); if (!pnl) continue;
    out.positions.push({ ext_id: `dhan:${day}:${p.securityId}:${p.productType}`, symbol: p.tradingSymbol || '', pnl, segment: p.productType === 'INTRADAY' ? 'intraday' : /FNO/.test(p.exchangeSegment || '') ? 'fno' : 'delivery_st' });
  }
  const fr = await fetch('https://api.dhan.co/v2/fundlimit', { headers: h });
  if (fr.ok) { const f = await fr.json(); out.fund = Number(f.availabelBalance ?? f.availableBalance ?? 0) + Number(f.utilizedAmount || 0); }
  await toInbox(env, 'dhan', out); // plaintext only lived in memory for this request
  return `Dhan: ${out.positions.length} positions → encrypted inbox`;
}

// ---------- push ----------
async function vapid(env) { let v = await getSetting(env, 'vapid'); if (!v) { v = await makeVapidKeys(); await setSetting(env, 'vapid', v); } return v; }
async function pushAll(env, data, diag = null) {
  const subs = await all(env, 'SELECT * FROM push_subs'); if (!subs.length) return 0;
  const v = await vapid(env); let ok = 0;
  // Apple push rejects a fake "mailto:…@….local" subject (BadJwtToken), so use this app's own https address
  const subject = (await getSetting(env, 'origin')) || 'https://logu-ai-cfo.workers.dev';
  for (const s of subs) {
    try { const st = await sendPush(s, data, v, subject); if (diag) diag.push(st); if (st === 404 || st === 410) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint=?').bind(s.endpoint).run(); else if (st < 300) ok++; }
    catch (e) { if (diag) diag.push('err ' + e.message); console.log('push fail', e.message); }
  }
  return ok;
}
async function sendTimedNotes(env) {
  const now = new Date(Date.now() + 3 * 3600000); const key = now.toISOString().slice(0, 10) + '@' + String(now.getUTCHours()).padStart(2, '0');
  const due = await all(env, "SELECT * FROM notes WHERE at LIKE '%@%' AND at<=? ORDER BY at DESC", key);
  if (due.length) { await pushAll(env, { enc: due[0].blob, title: 'Logu CFO', body: 'இன்னைக்கு கணக்கு — tap பண்ணுங்க', url: '/#home' }); await env.DB.prepare("DELETE FROM notes WHERE at LIKE '%@%' AND at<=?").bind(key).run(); }
  return due.length;
}
async function sendDueNotes(env) {
  const due = await all(env, "SELECT * FROM notes WHERE at<=? AND at NOT LIKE '%@%' ORDER BY at", today());
  for (const n of due) await pushAll(env, { enc: n.blob, title: 'Logu CFO', body: 'புது alert — app திறந்து பாருங்க' });
  if (due.length) await env.DB.prepare("DELETE FROM notes WHERE at<=? AND at NOT LIKE '%@%'").bind(today()).run();
  const inbox = (await env.DB.prepare('SELECT COUNT(*) n FROM inbox').first()).n;
  if (!due.length) await pushAll(env, { title: 'காலை வணக்கம் Boss ☀️', body: inbox ? `${inbox} புது entries (SMS/Dhan) — Face ID-ல திறந்து பாருங்க` : 'இன்னைக்கு plan பார்க்க tap பண்ணுங்க', url: '/#home' });
  return due.length;
}
async function rateAlert(env) {
  const target = (await getSetting(env, 'rate_target')) || 0; if (!(target > 0)) return 'off';
  const r = await env.DB.prepare('SELECT qar_inr FROM fx ORDER BY date DESC LIMIT 1').first(); if (!r || r.qar_inr < target) return 'below';
  const key = 'rate_alert_' + today(); if (await getSetting(env, key)) return 'sent';
  await setSetting(env, key, 1);
  await pushAll(env, { title: '💱 Logu CFO', body: `QAR→INR ${r.qar_inr} — உங்க target ${target} தாண்டிடுச்சு, அனுப்பலாம்`, url: '/#more' });
  return 'pushed';
}

// ---------- router ----------
async function api(req, env, url) {
  const p = url.pathname.replace(/^\/api/, ''); const m = req.method;
  const body = m === 'GET' || m === 'DELETE' ? {} : await req.json().catch(() => ({}));
  const ip = req.headers.get('CF-Connecting-IP') || 'x';

  // Bank SMS from iPhone Shortcuts: key-auth, sealed to inbox immediately, never stored readable
  // Lorav CFO daily business summary → sealed straight into the owner's inbox (same key as Shortcuts)
  if (p === '/biz' && m === 'POST') {
    if (!(await keyOk(env, req.headers.get('X-Logu-Key')))) return json({ error: 'key தப்பு' }, 401, CORS);
    const n = (k) => (Number.isFinite(Number(body[k])) ? Math.round(Number(body[k]) * 100) / 100 : 0);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : today();
    const sum = { date, sales_today: n('sales_today'), coll_today: n('coll_today'), profit_today: n('profit_today'), month_sales: n('month_sales'), month_profit: n('month_profit'), cash: n('cash'), bank: n('bank'), stock_value: n('stock_value'), receivable: n('receivable'), payable: n('payable') };
    await toInbox(env, 'lorav', sum);
    return json({ ok: true }, 200, CORS);
  }
  if (p === '/sms' && m === 'POST') {
    // delivery log (no message content) so the owner can see whether Shortcuts / Gmail reached the server
    const logHit = async (result, len) => { const l = (await getSetting(env, 'sms_log')) || []; l.unshift({ t: nowIso(), r: result, n: len, src: /AppleWebKit|iPhone|Shortcuts|CFNetwork|Darwin/i.test(req.headers.get('User-Agent') || '') ? 'iPhone' : /Google/i.test(req.headers.get('User-Agent') || '') ? 'Gmail' : 'other' }); await setSetting(env, 'sms_log', l.slice(0, 15)); };
    if (!(await keyOk(env, req.headers.get('X-Logu-Key') || body.key))) { await logHit('key தப்பு', 0); return bad('key தப்பு', 401); }
    const text = String(typeof body.text === 'string' ? body.text : body.text ? JSON.stringify(body.text) : '').slice(0, 1000);
    if (!text.trim()) { await logHit('காலி text', 0); return json({ ok: true, skipped: true }); }
    if (/\b(otp|one[- ]time password|verification code)\b\s*(is|:|-|=)?\s*\d{4,8}\b|\b\d{4,8}\b\s*(is|as)\s+(your|the)\s+(otp|one[- ]time password|verification code)/i.test(text) && !/\b(debited|credited)\b|\bspent\b|\bwithdrawn\b/i.test(text)) { await logHit('OTP skip', text.length); return json({ ok: true, skipped: 'otp' }); } // only a real OTP code message; a 'never share your OTP' footer next to a UPI ref number is not one
    const mid = typeof body.id === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(body.id) ? body.id : '';
    const h = await sha(mid ? 'gm:' + mid : 'sms4:' + text); // Gmail: dedupe by message id; SMS: by text // v2: earlier mis-parsed messages can be re-sent once
    if (await env.DB.prepare('SELECT 1 FROM seen_hashes WHERE hash=?').bind(h).first()) { await logHit('duplicate', text.length); return json({ ok: true, duplicate: true }); }
    await env.DB.prepare('INSERT INTO seen_hashes(hash,ts) VALUES(?,?)').bind(h, nowIso()).run();
    await toInbox(env, 'sms', { text, id: mid, date: /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : today(), area: ['personal', 'business', 'trading'].includes(body.area) ? body.area : 'personal' }, h);
    await logHit('✅ வந்தது', text.length);
    return json({ ok: true, sealed: true });
  }

  if (p === '/auth/state') {
    const pw = await env.DB.prepare('SELECT salt, iter FROM auth_pw WHERE id=1').first();
    const pk = await all(env, 'SELECT cred_id FROM auth_passkeys');
    return json({ setup: !pw, logged: await authed(env, req), pw_salt: pw?.salt || null, pw_iter: pw?.iter || null, cred_ids: pk.map((x) => x.cred_id), setup_code: !!env.SETUP_CODE });
  }
  if (p === '/auth/setup' && m === 'POST') {
    if (await isSetup(env)) return bad('ஏற்கனவே setup ஆயிடுச்சு', 409);
    if (env.SETUP_CODE && !eq(body.setup_code || '', env.SETUP_CODE)) return bad('Setup code தப்பு', 403);
    const { pw, passkey, inbox } = body;
    if (!pw?.salt || !(pw.iter >= 100000) || !pw.auth || !pw.wrapped || !inbox?.pub_jwk || !inbox?.wrapped_priv) return bad('setup data முழுசா இல்லை');
    const stmts = [
      env.DB.prepare('INSERT INTO auth_pw(id,salt,iter,auth_hash,wrapped,updated) VALUES(1,?,?,?,?,?)').bind(pw.salt, pw.iter, await sha(pw.auth), pw.wrapped, nowIso()),
      env.DB.prepare('INSERT INTO inbox_key(id,pub_jwk,wrapped_priv) VALUES(1,?,?)').bind(JSON.stringify(inbox.pub_jwk), inbox.wrapped_priv),
    ];
    if (passkey?.cred_id) stmts.push(env.DB.prepare('INSERT INTO auth_passkeys(cred_id,auth_hash,wrapped,label,created) VALUES(?,?,?,?,?)').bind(passkey.cred_id, await sha(passkey.auth), passkey.wrapped, String(passkey.label || 'iPhone Face ID').slice(0, 60), nowIso()));
    await env.DB.batch(stmts);
    return json({ ok: true }, 200, { 'Set-Cookie': await newSession(env, req) });
  }
  if (p === '/auth/login' && m === 'POST') {
    const since = new Date(Date.now() - 15 * 60000).toISOString();
    const fails = await env.DB.prepare('SELECT COUNT(*) n FROM login_fail WHERE ip=? AND ts>?').bind(ip, since).first();
    if (fails.n >= 5) return bad('ரொம்ப தடவை தப்பு — 15 நிமிஷம் கழிச்சு try பண்ணுங்க', 429);
    let row = null;
    if (body.method === 'password') row = await env.DB.prepare('SELECT auth_hash, wrapped FROM auth_pw WHERE id=1').first();
    else if (body.method === 'passkey') row = await env.DB.prepare('SELECT auth_hash, wrapped FROM auth_passkeys WHERE cred_id=?').bind(String(body.cred_id || '')).first();
    if (!row || !eq(await sha(String(body.auth || '')), row.auth_hash)) {
      await env.DB.prepare('INSERT INTO login_fail(ip,ts) VALUES(?,?)').bind(ip, nowIso()).run();
      return bad(body.method === 'password' ? 'Password தப்பு' : 'Face ID key match ஆகல', 401);
    }
    await env.DB.prepare('DELETE FROM login_fail WHERE ts<?').bind(since).run();
    // alert only when an unknown device logs in (owner's own daily unlocks stay silent)
    const ua = (req.headers.get('User-Agent') || '').slice(0, 200); const dev = await sha('dev:' + ua);
    const known = (await getSetting(env, 'known_devices')) || [];
    if (!known.includes(dev)) {
      await setSetting(env, 'known_devices', [...known, dev].slice(-30));
      if (known.length) { try { await pushAll(env, { title: '🔐 Logu CFO — புது device login', body: `${/iPhone/.test(ua) ? 'iPhone' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : 'Device'} • ${body.method === 'password' ? 'password' : 'Face ID'} • நீங்க இல்லன்னா உடனே "எல்லா device logout" பண்ணுங்க`, url: '/#more' }); } catch (e) { console.log('login alert', e.message); } }
    }
    const ik = await env.DB.prepare('SELECT pub_jwk, wrapped_priv FROM inbox_key WHERE id=1').first();
    return json({ wrapped: row.wrapped, inbox_wrapped_priv: ik.wrapped_priv }, 200, { 'Set-Cookie': await newSession(env, req) });
  }

  if (!(await authed(env, req))) return bad('Login பண்ணுங்க', 401);
  if ((await getSetting(env, 'origin')) !== url.origin) await setSetting(env, 'origin', url.origin);
  if (m !== 'GET' && req.headers.get('X-Logu') !== '1') return bad('CSRF', 403);

  if (p === '/auth/logout' && m === 'POST') { const t = cookie(req, 'logu_s'); if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha(t)).run(); return json({ ok: true }, 200, { 'Set-Cookie': 'logu_s=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' }); }
  if (p === '/auth/logout-all' && m === 'POST') { await env.DB.prepare('DELETE FROM sessions').run(); return json({ ok: true }); }
  if (p === '/auth/passkeys' && m === 'GET') return json(await all(env, 'SELECT cred_id, label, created FROM auth_passkeys'));
  if (p === '/auth/passkeys' && m === 'POST') {
    if (!body.cred_id || !body.auth || !body.wrapped) return bad('passkey data இல்லை');
    await env.DB.prepare('INSERT INTO auth_passkeys(cred_id,auth_hash,wrapped,label,created) VALUES(?,?,?,?,?) ON CONFLICT(cred_id) DO UPDATE SET auth_hash=excluded.auth_hash, wrapped=excluded.wrapped').bind(String(body.cred_id), await sha(body.auth), String(body.wrapped), String(body.label || 'Device').slice(0, 60), nowIso()).run();
    return json({ ok: true });
  }
  if (p === '/auth/passkeys' && m === 'DELETE') { await env.DB.prepare('DELETE FROM auth_passkeys WHERE cred_id=?').bind(String(url.searchParams.get('id') || '')).run(); return json({ ok: true }); }
  if (p === '/auth/password' && m === 'POST') {
    const cur = await env.DB.prepare('SELECT auth_hash FROM auth_pw WHERE id=1').first();
    if (!eq(await sha(String(body.old_auth || '')), cur.auth_hash)) return bad('பழைய password தப்பு', 401);
    if (!body.salt || !(body.iter >= 100000) || !body.auth || !body.wrapped) return bad('data இல்லை');
    await env.DB.prepare('UPDATE auth_pw SET salt=?, iter=?, auth_hash=?, wrapped=?, updated=? WHERE id=1').bind(body.salt, body.iter, await sha(body.auth), body.wrapped, nowIso()).run();
    return json({ ok: true });
  }

  // encrypted vault blobs
  if (p === '/vault' && m === 'GET') return json(await all(env, 'SELECT name, ver, blob FROM vault'));
  const vm = p.match(/^\/vault\/([a-z_:0-9]+)$/);
  if (vm && m === 'PUT') {
    const name = vm[1]; if (!VAULT_NAME.test(name)) return bad('name');
    const blob = String(body.blob || ''); if (!blob.startsWith('v1.') || blob.length > MAX_BLOB) return bad('blob');
    const cur = await env.DB.prepare('SELECT ver FROM vault WHERE name=?').bind(name).first();
    const curVer = cur ? cur.ver : 0;
    if (Number(body.ver) !== curVer) return json({ error: 'conflict', ver: curVer }, 409);
    await env.DB.prepare('INSERT INTO vault(name,ver,blob,updated) VALUES(?,?,?,?) ON CONFLICT(name) DO UPDATE SET ver=excluded.ver, blob=excluded.blob, updated=excluded.updated').bind(name, curVer + 1, blob, nowIso()).run();
    return json({ ver: curVer + 1 });
  }
  if (p === '/inbox' && m === 'GET') return json(await all(env, 'SELECT id, ts, kind, blob FROM inbox ORDER BY id LIMIT 500'));
  if (p === '/inbox/done' && m === 'POST') {
    const ids = (body.ids || []).map(Number).filter(Number.isFinite).slice(0, 500);
    if (ids.length) await env.DB.prepare(`DELETE FROM inbox WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).run();
    await env.DB.prepare('DELETE FROM seen_hashes WHERE ts<?').bind(new Date(Date.now() - 60 * 86400000).toISOString()).run();
    return json({ ok: true });
  }
  if (p === '/notes' && m === 'PUT') {
    const notes = (body.notes || []).slice(0, 200).filter((n) => /^\d{4}-\d{2}-\d{2}(@\d{2})?$/.test(n.at) && String(n.blob).startsWith('v1.'));
    await env.DB.batch([env.DB.prepare('DELETE FROM notes'), ...notes.map((n) => env.DB.prepare('INSERT INTO notes(at,blob) VALUES(?,?)').bind(n.at, n.blob))]);
    return json({ scheduled: notes.length });
  }
  if (p === '/fx') return json({ rows: await all(env, 'SELECT date, qar_inr FROM fx ORDER BY date DESC LIMIT 120'), rate_target: (await getSetting(env, 'rate_target')) || 0 });
  if (p === '/rate_target' && m === 'PUT') { await setSetting(env, 'rate_target', Number(body.rate_target) || 0); return json({ ok: true }); }
  if (p === '/apikey' && m === 'POST') { const k = 'lg_' + randToken(24); await env.DB.prepare('INSERT INTO api_keys(key_hash,label,created) VALUES(?,?,?)').bind(await sha(k), 'iPhone Shortcuts', nowIso()).run(); return json({ key: k }); }
  if (p === '/apikey' && m === 'DELETE') { await env.DB.prepare('DELETE FROM api_keys').run(); return json({ ok: true }); }
  if (p === '/sms/log') return json((await getSetting(env, 'sms_log')) || []);
  if (p === '/apikey') return json({ count: (await env.DB.prepare('SELECT COUNT(*) n FROM api_keys').first()).n });
  if (p === '/dhan' && m === 'PUT') { if (!body.client_id || !body.token) return bad('client_id, token வேணும்'); await setSetting(env, 'dhan', await sealS(env, { client_id: String(body.client_id), token: String(body.token) })); return json({ ok: true }); }
  if (p === '/dhan' && m === 'DELETE') { await env.DB.prepare("DELETE FROM settings WHERE key='dhan'").run(); return json({ ok: true }); }
  if (p === '/dhan') return json({ set: !!(await getSetting(env, 'dhan')), enc_key: !!env.ENC_KEY });
  if (p === '/sync' && m === 'POST') {
    const r = {};
    try { r.fx = await syncFx(env); } catch (e) { r.fx_error = e.message; }
    try { r.dhan = await syncDhan(env); } catch (e) { r.dhan_error = e.message; }
    return json(r);
  }
  if (p === '/push/key') return json({ key: (await vapid(env)).publicKey });
  if (p === '/push/subscribe' && m === 'POST') {
    const s = body.sub || {}; if (!/^https:\/\//.test(s.endpoint || '') || !s.keys?.p256dh || !s.keys?.auth) return bad('subscription தப்பு');
    await env.DB.prepare('INSERT INTO push_subs(endpoint,p256dh,auth,created) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth').bind(s.endpoint, s.keys.p256dh, s.keys.auth, nowIso()).run();
    return json({ ok: true });
  }
  if (p === '/push/test' && m === 'POST') { const diag = []; const sent = await pushAll(env, body.enc ? { enc: String(body.enc), title: 'Logu CFO', body: 'Test' } : { title: 'Logu CFO ✅', body: 'Notification வேலை செய்யுது Boss!' }, diag); const subs = (await env.DB.prepare('SELECT COUNT(*) n FROM push_subs').first()).n; return json({ sent, subs, diag }); }
  return bad('Not found', 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/api/biz' && req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname.startsWith('/api/')) {
      try { await ensureSchema(env); return await api(req, env, url); } catch (e) { console.log('api error', e.stack || e.message); return bad('Server error: ' + e.message, 500); }
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(event, env) {
    await ensureSchema(env);
    const run = async (n, fn) => { try { console.log(n, await fn()); } catch (e) { console.log(n, 'failed', e.message); } };
    const c = event.cron;
    if (c === '30 10 * * 1-5') await run('dhan', () => syncDhan(env));
    if (c === '0 * * * *') {                       // every hour
      const h = new Date().getUTCHours();
      if (h === 3) { await run('fx', () => syncFx(env)); await run('notes', () => sendDueNotes(env)); }
      else if (h % 6 === 0) { await run('fx', () => syncFx(env)); await run('rate', () => rateAlert(env)); }
      await run('timed', () => sendTimedNotes(env));
    }
  },
};
