// Lorav CFO — Cloudflare Worker (zero-knowledge, multi-user).
// The server stores encrypted business records, hashes of login secrets, roles and an audit log.
// It decides WHO may read / write WHAT (by role and record kind), but it can never read the business data itself.
import { makeVapidKeys, sendPush } from './push.js';
import { SCHEMA, SCHEMA_VERSION, ALTERS } from './schema.js';
import { b64u, rand } from '../public/lib/zk.js';
import { ROLES, canWrite, canReadKind, seesHistory, needsApproval, KINDS } from '../public/lib/roles.js';

const enc = new TextEncoder();
const nowIso = () => new Date().toISOString();
const sha = async (s) => b64u(await crypto.subtle.digest('SHA-256', typeof s === 'string' ? enc.encode(s) : s));
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
const json = (d, status = 200, extra = {}) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SEC, ...extra } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const eq = (a, b) => { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
const MAX_BLOB = 200000;
const LOGIN = /^([a-z0-9._%+-]{1,64}@[a-z0-9.-]{2,120}\.[a-z]{2,}|[0-9]{10,13})$/;
export const normLogin = (s) => { const t = String(s || '').trim().toLowerCase(); return /@/.test(t) ? t : t.replace(/[^0-9]/g, '').replace(/^(91|0)(?=\d{10}$)/, ''); };

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  try { const r = await env.DB.prepare("SELECT value FROM settings WHERE key='schema_version'").first(); if (r && Number(JSON.parse(r.value)) >= SCHEMA_VERSION) { schemaReady = true; return; } } catch { /* first run */ }
  await env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q)));
  for (const q of ALTERS) { try { await env.DB.prepare(q).run(); } catch { /* column already there */ } }
  await env.DB.prepare("INSERT INTO settings(key,value) VALUES('schema_version',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(SCHEMA_VERSION)).run();
  schemaReady = true;
}
async function getSetting(env, k) { const r = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(k).first(); return r ? JSON.parse(r.value) : null; }
async function setSetting(env, k, v) { await env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(k, JSON.stringify(v)).run(); }
const all = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results;
const roles = (u) => { try { return JSON.parse(u.roles || '[]'); } catch { return []; } };
const isAdmin = (u) => roles(u).includes('admin');
const device = (ua) => (/iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : 'Device');

// ---------- sessions ----------
function cookie(req, name) { const m = (req.headers.get('Cookie') || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)')); return m ? m[1] : null; }
async function newSession(env, req, userId) {
  const tok = b64u(rand(32)); const days = 30; const exp = new Date(Date.now() + days * 86400000).toISOString();
  await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,created,expires,ua) VALUES(?,?,?,?,?)').bind(await sha(tok), userId, nowIso(), exp, (req.headers.get('User-Agent') || '').slice(0, 200)).run();
  await env.DB.prepare('UPDATE users SET last_login=? WHERE id=?').bind(nowIso(), userId).run();
  return `lorav_s=${tok}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${days * 86400}`;
}
async function sessionUser(env, req) {
  const tok = cookie(req, 'lorav_s'); if (!tok) return null;
  const th = await sha(tok); const s = await env.DB.prepare('SELECT user_id, expires, seen FROM sessions WHERE token_hash=?').bind(th).first();
  if (!s || s.expires < nowIso()) return null;
  const u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(s.user_id).first();
  if (!u || u.status !== 'active') return null; // blocked users lose access at once
  // "who is active now": the open app syncs every minute; note it at most once a minute to keep database writes low
  if (!s.seen || Date.now() - Date.parse(s.seen) > 60000) { const t = nowIso(); try { await env.DB.batch([env.DB.prepare('UPDATE sessions SET seen=? WHERE token_hash=?').bind(t, th), env.DB.prepare('UPDATE users SET last_seen=? WHERE id=?').bind(t, u.id)]); } catch { /* best effort */ } }
  return u;
}
async function audit(env, req, userId, action, kind = '', ref = '') {
  await env.DB.prepare('INSERT INTO audit(ts,user_id,action,kind,ref,ua) VALUES(?,?,?,?,?,?)').bind(nowIso(), userId, action, kind, String(ref).slice(0, 80), device(req.headers.get('User-Agent') || '')).run();
}

// ---------- push (to admins only for business alerts) ----------
async function vapid(env) { let v = await getSetting(env, 'vapid'); if (!v) { v = await makeVapidKeys(); await setSetting(env, 'vapid', v); } return v; }
async function pushTo(env, sql, data, ...b) {
  const subs = await all(env, sql, ...b); if (!subs.length) return 0;
  const v = await vapid(env); let ok = 0; const subject = (await getSetting(env, 'origin')) || 'https://lorav-cfo.workers.dev'; // Apple needs a real https / mailto subject
  for (const s of subs) { try { const st = await sendPush(s, data, v, subject); if (st === 404 || st === 410) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint=?').bind(s.endpoint).run(); else if (st < 300) ok++; } catch (e) { console.log('push fail', e.message); } }
  return ok;
}
const pushAdmins = (env, data) => pushTo(env, "SELECT p.* FROM push_subs p JOIN users u ON u.id=p.user_id WHERE u.roles LIKE '%\"admin\"%' AND u.status='active'", data);

const okAuthBundle = (b) => b && b.salt && b.iter >= 100000 && b.auth && String(b.pw_wrapped).startsWith('v1.') && b.pub_jwk?.kty === 'EC' && String(b.priv_enc).startsWith('v1.');

// ---------- router ----------
async function api(req, env, url) {
  const p = url.pathname.replace(/^\/api/, ''); const m = req.method;
  const body = m === 'GET' || m === 'DELETE' ? {} : await req.json().catch(() => ({}));
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  const ua = req.headers.get('User-Agent') || '';

  if (p === '/auth/state') {
    const admin = await env.DB.prepare("SELECT 1 FROM users WHERE roles LIKE '%\"admin\"%'").first();
    const pk = await all(env, 'SELECT cred_id FROM passkeys');
    const u = await sessionUser(env, req);
    return json({ setup: !admin, logged: !!u, cred_ids: pk.map((x) => x.cred_id), business: (await getSetting(env, 'business_name')) || 'LORAV' });
  }
  // first run: the owner becomes the main admin (needs the SETUP_CODE secret)
  if (p === '/auth/setup' && m === 'POST') {
    if (await env.DB.prepare("SELECT 1 FROM users WHERE roles LIKE '%\"admin\"%'").first()) return bad('ஏற்கனவே setup ஆயிடுச்சு', 409);
    if (!env.SETUP_CODE || !eq(body.setup_code || '', env.SETUP_CODE)) return bad('Setup code தப்பு', 403);
    const login = normLogin(body.login); if (!LOGIN.test(login)) return bad('Email / mobile number சரியா இல்லை');
    if (!okAuthBundle(body.auth_bundle) || !String(body.grant).startsWith('{')) return bad('setup data முழுசா இல்லை');
    const a = body.auth_bundle;
    const r = await env.DB.prepare('INSERT INTO users(login,name,roles,status,salt,iter,auth_hash,pw_wrapped,pub_jwk,priv_enc,grant_blob,created,approved) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(login, String(body.name || 'Boss').slice(0, 60), '["admin"]', 'active', a.salt, a.iter, await sha(a.auth), a.pw_wrapped, JSON.stringify(a.pub_jwk), a.priv_enc, String(body.grant), nowIso(), nowIso()).run();
    const id = r.meta.last_row_id;
    if (body.passkey?.cred_id) await env.DB.prepare('INSERT INTO passkeys(cred_id,user_id,auth_hash,wrapped,label,created) VALUES(?,?,?,?,?,?)').bind(body.passkey.cred_id, id, await sha(body.passkey.auth), body.passkey.wrapped, 'iPhone Face ID', nowIso()).run();
    await setSetting(env, 'max_users', 5); await setSetting(env, 'business_name', String(body.business || 'LORAV').slice(0, 60));
    await audit(env, req, id, 'setup');
    return json({ ok: true, me: { id, name: body.name || 'Boss', roles: ['admin'] } }, 200, { 'Set-Cookie': await newSession(env, req, id) });
  }
  // password login step 1: salt for this login (a fake but stable salt for unknown logins, so nobody can probe who exists)
  if (p === '/auth/salt' && m === 'POST') {
    const login = normLogin(body.login);
    const u = await env.DB.prepare('SELECT salt, iter, status, pending FROM users WHERE login=?').bind(login).first();
    if (u && u.status === 'active') return json({ salt: u.salt, iter: u.iter });
    return json({ salt: (await sha('fake-salt:' + login + (env.SETUP_CODE || ''))).slice(0, 22), iter: 600000 });
  }
  if (p === '/auth/login' && m === 'POST') {
    const since = new Date(Date.now() - 15 * 60000).toISOString();
    const fails = await env.DB.prepare('SELECT COUNT(*) n FROM login_fail WHERE ip=? AND ts>?').bind(ip, since).first();
    if (fails.n >= 6) return bad('ரொம்ப தடவை தப்பு — 15 நிமிஷம் கழிச்சு try பண்ணுங்க', 429);
    let u = null; let wrapped = null;
    if (body.method === 'passkey') {
      const pk = await env.DB.prepare('SELECT * FROM passkeys WHERE cred_id=?').bind(String(body.cred_id || '')).first();
      if (pk && eq(await sha(String(body.auth || '')), pk.auth_hash)) { u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(pk.user_id).first(); wrapped = pk.wrapped; }
    } else {
      const cand = await env.DB.prepare('SELECT * FROM users WHERE login=?').bind(normLogin(body.login)).first();
      if (cand && cand.auth_hash && eq(await sha(String(body.auth || '')), cand.auth_hash)) { u = cand; wrapped = cand.pw_wrapped; }
      else if (cand && cand.status === 'pending') return bad('உங்க request இன்னும் approve ஆகல — Admin approve பண்ணணும்', 403);
    }
    if (!u) { await env.DB.prepare('INSERT INTO login_fail(ip,ts) VALUES(?,?)').bind(ip, nowIso()).run(); return bad('Login / password தப்பு', 401); }
    if (u.status === 'blocked') return bad('உங்க access நிறுத்தப்பட்டிருக்கு — Admin-கிட்ட கேளுங்க', 403);
    if (u.status !== 'active' || !u.grant_blob) return bad('உங்க request இன்னும் approve ஆகல — Admin approve பண்ணணும்', 403);
    await env.DB.prepare('DELETE FROM login_fail WHERE ts<?').bind(since).run();
    await audit(env, req, u.id, 'login');
    if (!isAdmin(u)) { try { await pushAdmins(env, { title: '🔐 Lorav — login', body: `${u.name || u.login} • ${device(ua)}`, url: '/#more' }); } catch { /* best effort */ } }
    return json({ me: { id: u.id, name: u.name, login: u.login, roles: roles(u) }, wrapped, priv_enc: u.priv_enc, grant: u.grant_blob, pub_jwk: JSON.parse(u.pub_jwk) }, 200, { 'Set-Cookie': await newSession(env, req, u.id) });
  }
  // staff: ask for access (new) or ask for a password reset (existing login) — both wait for the admin
  if (p === '/auth/request' && m === 'POST') {
    const hour = new Date(Date.now() - 3600000).toISOString();
    const n = await env.DB.prepare('SELECT COUNT(*) n FROM req_log WHERE ip=? AND ts>?').bind(ip, hour).first();
    if (n.n >= 5) return bad('ரொம்ப request — 1 மணி நேரம் கழிச்சு try பண்ணுங்க', 429);
    await env.DB.prepare('INSERT INTO req_log(ip,ts) VALUES(?,?)').bind(ip, nowIso()).run();
    const login = normLogin(body.login); if (!LOGIN.test(login)) return bad('Email அல்லது 10 digit mobile number போடுங்க');
    if (!okAuthBundle(body.auth_bundle)) return bad('data முழுசா இல்லை');
    const name = String(body.name || '').trim().slice(0, 60); if (!name) return bad('பெயர் போடுங்க');
    const ex = await env.DB.prepare('SELECT id, status, roles FROM users WHERE login=?').bind(login).first();
    const pending = JSON.stringify({ ...body.auth_bundle, name, ts: nowIso() });
    if (ex) {
      if (ex.status === 'blocked') return bad('இந்த login block பண்ணப்பட்டிருக்கு', 403);
      if (JSON.parse(ex.roles || '[]').includes('admin')) return bad('Admin password-ஐ இங்க reset பண்ண முடியாது', 403);
      await env.DB.prepare('UPDATE users SET pending=? WHERE id=?').bind(pending, ex.id).run();
    } else {
      const max = (await getSetting(env, 'max_users')) ?? 5;
      const cnt = await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE status IN ('active','pending') AND roles NOT LIKE '%\"admin\"%'").first();
      if (cnt.n >= max) return bad(`User limit (${max}) முடிஞ்சது — Admin-கிட்ட சொல்லுங்க`, 403);
      await env.DB.prepare('INSERT INTO users(login,name,roles,status,pending,created) VALUES(?,?,?,?,?,?)').bind(login, name, '[]', 'pending', pending, nowIso()).run();
    }
    try { await pushAdmins(env, { title: '🙋 Lorav — access request', body: `${name} (${login}) ${ex ? 'password reset' : 'access'} கேக்குறாங்க — approve பண்ணுங்க`, url: '/#users' }); } catch { /* best effort */ }
    return json({ ok: true, reset: !!ex });
  }

  const me = await sessionUser(env, req);
  if (!me) return bad('Login பண்ணுங்க', 401);
  if ((await getSetting(env, 'origin')) !== url.origin) await setSetting(env, 'origin', url.origin);
  if (m !== 'GET' && req.headers.get('X-Lorav') !== '1') return bad('CSRF', 403);
  const myRoles = roles(me); const admin = myRoles.includes('admin');

  if (p === '/me') return json({ id: me.id, name: me.name, login: me.login, roles: myRoles, business: (await getSetting(env, 'business_name')) || 'LORAV', max_users: (await getSetting(env, 'max_users')) ?? 5 });
  if (p === '/auth/logout' && m === 'POST') { const t = cookie(req, 'lorav_s'); if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha(t)).run(); return json({ ok: true }, 200, { 'Set-Cookie': 'lorav_s=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' }); }
  if (p === '/auth/password' && m === 'POST') {
    if (!eq(await sha(String(body.old_auth || '')), me.auth_hash)) return bad('பழைய password தப்பு', 401);
    if (!body.salt || !(body.iter >= 100000) || !body.auth || !String(body.pw_wrapped).startsWith('v1.')) return bad('data இல்லை');
    await env.DB.prepare('UPDATE users SET salt=?, iter=?, auth_hash=?, pw_wrapped=? WHERE id=?').bind(body.salt, body.iter, await sha(body.auth), body.pw_wrapped, me.id).run();
    await audit(env, req, me.id, 'password');
    return json({ ok: true });
  }
  if (p === '/auth/passkeys' && m === 'POST') {
    if (!body.cred_id || !body.auth || !String(body.wrapped).startsWith('v1.')) return bad('passkey data இல்லை');
    await env.DB.prepare('INSERT INTO passkeys(cred_id,user_id,auth_hash,wrapped,label,created) VALUES(?,?,?,?,?,?) ON CONFLICT(cred_id) DO UPDATE SET auth_hash=excluded.auth_hash, wrapped=excluded.wrapped').bind(String(body.cred_id), me.id, await sha(body.auth), body.wrapped, String(body.label || device(ua)).slice(0, 60), nowIso()).run();
    return json({ ok: true });
  }

  // ---------- files (catalog pages): sealed on the admin's phone with the business key — the server keeps only ciphertext ----------
  if (p === '/files') {
    const id = String((m === 'GET' ? url.searchParams.get('id') : body.id) || ''); const part = Number(m === 'GET' ? url.searchParams.get('part') : body.part);
    if (!/^[A-Za-z0-9_-]{6,48}$/.test(id) || !(Number.isInteger(part) && part >= 0 && part < 500)) return bad('bad file id');
    if (m === 'GET') { const r = await env.DB.prepare('SELECT blob FROM files WHERE id=? AND part=?').bind(id, part).first(); if (!r) return bad('இல்லை', 404); return json({ blob: r.blob }); }
    if (!admin) return bad('Admin மட்டும்', 403);
    if (m === 'POST') { const blob = String(body.blob || ''); if (!blob.startsWith('v1.') || blob.length > 1900000) return bad('File பெருசு / தப்பு');
      await env.DB.prepare('INSERT INTO files(id,part,upd,by,blob) VALUES(?,?,?,?,?) ON CONFLICT(id,part) DO UPDATE SET blob=excluded.blob, upd=excluded.upd, by=excluded.by').bind(id, part, nowIso(), me.id, blob).run(); return json({ ok: true }); }
    if (m === 'DELETE' || (m === 'PUT' && body.del)) { await env.DB.prepare('DELETE FROM files WHERE id=?').bind(id).run(); await audit(env, req, me.id, 'file_delete', 'catalog', id); return json({ ok: true }); }
    return bad('bad method', 405);
  }

  // ---------- users (admin) ----------
  // ---------- attendance ----------
  if (p.startsWith('/att')) {
    const day = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10); const ts = nowIso();
    const loc = (v) => (typeof v === 'string' && v.length <= 2000 ? v : null);
    const mine = () => env.DB.prepare('SELECT * FROM att WHERE user_id=? AND day=?').bind(me.id, day).first();
    if (p === '/att/me' && m === 'GET') { const r = await mine(); return json({ day, now: ts, in_ts: r?.in_ts || null, out_ts: r?.out_ts || null }); }
    if (p === '/att/in' && m === 'POST') {
      const r = await mine(); if (r && !r.out_ts) return bad('ஏற்கனவே check-in ஆயிருக்கு');
      const late = Math.max(0, Math.min(720, Math.round(Number(body.late) || 0)));
      if (r) await env.DB.prepare('UPDATE att SET out_ts=NULL, out_loc=NULL WHERE id=?').bind(r.id).run(); // came back after check-out: same day continues
      else await env.DB.prepare('INSERT INTO att(user_id,day,in_ts,in_loc,late) VALUES(?,?,?,?,?)').bind(me.id, day, ts, loc(body.loc), late).run();
      await env.DB.prepare('INSERT INTO att_pt(user_id,day,ts,loc) VALUES(?,?,?,?)').bind(me.id, day, ts, loc(body.loc)).run();
      await audit(env, req, me.id, 'check-in', 'att', day);
      if (!r && late > 0) { try { await pushAdmins(env, { title: '🕘 Lorav — late', body: `${me.name}: ${late} நிமிஷம் late-ஆ check-in`, url: '/#att' }); } catch { /* best effort */ } }
      return json({ day, in_ts: r ? r.in_ts : ts, out_ts: null });
    }
    if (p === '/att/out' && m === 'POST') {
      const r = await mine(); if (!r || r.out_ts) return bad('முதல்ல check-in பண்ணுங்க');
      await env.DB.batch([env.DB.prepare('UPDATE att SET out_ts=?, out_loc=? WHERE id=?').bind(ts, loc(body.loc), r.id), env.DB.prepare('INSERT INTO att_pt(user_id,day,ts,loc) VALUES(?,?,?,?)').bind(me.id, day, ts, loc(body.loc))]);
      await audit(env, req, me.id, 'check-out', 'att', day);
      return json({ day, in_ts: r.in_ts, out_ts: ts });
    }
    if (p === '/att/pt' && m === 'POST') { // the route while working: one point every few minutes while the app is open
      const r = await mine(); if (!r || r.out_ts || !loc(body.loc)) return json({ ok: false });
      const last = await env.DB.prepare('SELECT ts FROM att_pt WHERE user_id=? AND day=? ORDER BY id DESC LIMIT 1').bind(me.id, day).first();
      if (last && Date.now() - Date.parse(last.ts) < 3.5 * 60000) return json({ ok: false, wait: true });
      await env.DB.prepare('INSERT INTO att_pt(user_id,day,ts,loc) VALUES(?,?,?,?)').bind(me.id, day, ts, body.loc).run(); return json({ ok: true });
    }
    if (!(admin || myRoles.includes('coadmin') || myRoles.includes('accountant'))) return bad('Admin / Accountant மட்டும்', 403);
    if (p === '/att/list' && m === 'GET') {
      const from = String(url.searchParams.get('from') || day).slice(0, 10); const to = String(url.searchParams.get('to') || from).slice(0, 10);
      return json({ day, rows: await all(env, 'SELECT a.*, u.name, (SELECT COUNT(*) FROM att_pt t WHERE t.user_id=a.user_id AND t.day=a.day) AS pts FROM att a JOIN users u ON u.id=a.user_id WHERE a.day BETWEEN ? AND ? ORDER BY a.day, a.in_ts', from, to) });
    }
    if (p === '/att/pts' && m === 'GET') return json(await all(env, 'SELECT ts, loc FROM att_pt WHERE user_id=? AND day=? ORDER BY id', Number(url.searchParams.get('user')), String(url.searchParams.get('day') || day).slice(0, 10)));
    return bad('not found', 404);
  }
  if (p === '/users' && m === 'GET') {
    if (!admin) return bad('Admin மட்டும்', 403);
    const rows = await all(env, 'SELECT id, login, name, roles, status, pending, pub_jwk, created, approved, last_login, last_seen FROM users ORDER BY status, id');
    const ses = await all(env, 'SELECT user_id, created, seen, ua FROM sessions WHERE expires > ? ORDER BY seen DESC', nowIso()); const devs = {};
    for (const x of ses) (devs[x.user_id] = devs[x.user_id] || []).push({ device: device(x.ua || ''), since: x.created, seen: x.seen });
    return json(rows.map((u) => { const pd = u.pending ? JSON.parse(u.pending) : null; return { id: u.id, login: u.login, name: u.name, roles: JSON.parse(u.roles || '[]'), status: u.status, pub_jwk: u.pub_jwk ? JSON.parse(u.pub_jwk) : null, created: u.created, approved: u.approved, last_login: u.last_login, last_seen: u.last_seen, devices: devs[u.id] || [], request: pd ? { name: pd.name, ts: pd.ts, pub_jwk: pd.pub_jwk } : null }; }));
  }
  if (p === '/users/approve' && m === 'POST') {
    if (!admin) return bad('Admin மட்டும்', 403);
    const u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(Number(body.id)).first(); if (!u || !u.pending) return bad('Request இல்லை', 404);
    const rs = (Array.isArray(body.roles) ? body.roles : []).filter((r) => r !== 'admin' && ROLES[r]); if (!rs.length) return bad('Role தேர்ந்தெடுங்க');
    if (!String(body.grant || '').startsWith('{')) return bad('key இல்லை');
    const pd = JSON.parse(u.pending);
    await env.DB.prepare("UPDATE users SET name=?, roles=?, status='active', salt=?, iter=?, auth_hash=?, pw_wrapped=?, pub_jwk=?, priv_enc=?, grant_blob=?, pending=NULL, approved=? WHERE id=?")
      .bind(pd.name, JSON.stringify(rs), pd.salt, pd.iter, await sha(pd.auth), pd.pw_wrapped, JSON.stringify(pd.pub_jwk), pd.priv_enc, String(body.grant), nowIso(), u.id).run();
    await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id).run(); // reset: old sessions out
    await audit(env, req, me.id, 'approve', 'user', `${u.login} ${rs.join(',')}`);
    return json({ ok: true });
  }
  if (p === '/users/reject' && m === 'POST') {
    if (!admin) return bad('Admin மட்டும்', 403);
    const u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(Number(body.id)).first(); if (!u) return bad('இல்லை', 404);
    if (u.status === 'pending') await env.DB.prepare('DELETE FROM users WHERE id=?').bind(u.id).run(); else await env.DB.prepare('UPDATE users SET pending=NULL WHERE id=?').bind(u.id).run();
    await audit(env, req, me.id, 'reject', 'user', u.login);
    return json({ ok: true });
  }
  if (p === '/users/update' && m === 'POST') { // change roles (+ new key grant) or block / unblock
    if (!admin) return bad('Admin மட்டும்', 403);
    const u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(Number(body.id)).first(); if (!u || isAdmin(u)) return bad('இல்லை', 404);
    if (body.status === 'blocked') { await env.DB.prepare("UPDATE users SET status='blocked', grant_blob=NULL WHERE id=?").bind(u.id).run(); await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id).run(); await env.DB.prepare('DELETE FROM push_subs WHERE user_id=?').bind(u.id).run(); }
    else if (Array.isArray(body.roles)) {
      const rs = body.roles.filter((r) => r !== 'admin' && ROLES[r]); if (!rs.length || !String(body.grant || '').startsWith('{')) return bad('Role / key இல்லை');
      await env.DB.prepare("UPDATE users SET roles=?, grant_blob=?, status='active' WHERE id=?").bind(JSON.stringify(rs), String(body.grant), u.id).run();
      await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id).run(); // log in again with the new keys
    }
    await audit(env, req, me.id, body.status === 'blocked' ? 'block' : 'roles', 'user', u.login);
    return json({ ok: true });
  }
  if (p === '/settings' && m === 'POST') {
    if (!admin) return bad('Admin மட்டும்', 403);
    if (body.max_users !== undefined) await setSetting(env, 'max_users', Math.max(0, Math.min(200, Number(body.max_users) || 0)));
    if (body.business) await setSetting(env, 'business_name', String(body.business).slice(0, 60));
    return json({ ok: true });
  }
  if (p === '/audit' && m === 'GET') {
    if (!admin) return bad('Admin மட்டும்', 403);
    return json(await all(env, 'SELECT a.ts, a.action, a.kind, a.ref, a.ua, u.name FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 300'));
  }

  // ---------- encrypted records ----------
  if (p === '/recs' && m === 'GET') {
    const since = Number(url.searchParams.get('since') || 0);
    const rows = await all(env, 'SELECT id, kind, cls, ver, upd, by, blob, del FROM recs WHERE upd>? ORDER BY upd LIMIT 2000', since);
    return json(rows.filter((r) => canReadKind(myRoles, r.kind, r.cls)).map((r) => (r.del ? { ...r, blob: null } : r)));
  }
  if (p === '/recs' && m === 'POST') {
    // Free plan allows 50 D1 queries per request: read all current versions in one query, write everything in one batch
    const list = Array.isArray(body.recs) ? body.recs.slice(0, 200) : []; const out = []; const writes = []; let asked = 0;
    const ids = [...new Set(list.map((r) => String(r.id || '')).filter((id) => /^[A-Za-z0-9_-]{3,48}$/.test(id)))]; const curOf = new Map();
    for (let i = 0; i < ids.length; i += 90) { const part = ids.slice(i, i + 90); const rs = await env.DB.prepare(`SELECT id, ver, kind, cls FROM recs WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).all(); for (const r of rs.results || []) curOf.set(r.id, r); }
    const ts = nowIso(); const ua = device(req.headers.get('User-Agent') || ''); const upd = Date.now();
    for (const r of list) {
      const id = String(r.id || ''); if (!/^[A-Za-z0-9_-]{3,48}$/.test(id) || !KINDS[r.kind]) { out.push({ id, error: 'bad' }); continue; }
      const cls = r.kind === 'hist' && (r.del ? curOf.get(id)?.cls : r.cls) === 'party' ? 'party' : KINDS[r.kind].cls; const blob = r.del ? null : String(r.blob || '');
      if (!r.del && (!blob.startsWith('v1.') || blob.length > MAX_BLOB)) { out.push({ id, error: 'blob' }); continue; }
      if (!canWrite(myRoles, r.kind)) { out.push({ id, error: 'இந்த entry போட உங்களுக்கு access இல்லை' }); continue; }
      const cur = curOf.get(id);
      if (cur && cur.kind !== r.kind) { out.push({ id, error: 'kind' }); continue; }
      if (r.kind === 'hist' && !seesHistory(myRoles) && (cls !== 'party' || (cur && cur.cls !== 'party'))) { out.push({ id, error: 'இந்த entry போட உங்களுக்கு access இல்லை' }); continue; }
      const curVer = cur ? cur.ver : 0;
      if (Number(r.ver || 0) !== curVer) { out.push({ id, error: 'conflict', ver: curVer }); continue; }
      // staff edits / deletes of saved bills, payments etc. go to the admin for approval
      if (cur && needsApproval(myRoles, r.kind, r.del ? 'delete' : 'edit')) {
        writes.push(env.DB.prepare('INSERT INTO approvals(ts,user_id,action,rec_id,kind,cls,blob,status) VALUES(?,?,?,?,?,?,?,?)').bind(ts, me.id, r.del ? 'delete' : 'edit', id, r.kind, cls, blob, 'pending'));
        writes.push(env.DB.prepare('INSERT INTO audit(ts,user_id,action,kind,ref,ua) VALUES(?,?,?,?,?,?)').bind(ts, me.id, r.del ? 'delete-request' : 'edit-request', r.kind, id, ua));
        asked++; out.push({ id, approval: true }); continue;
      }
      writes.push(env.DB.prepare('INSERT INTO recs(id,kind,cls,ver,upd,by,blob,del) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET cls=excluded.cls, ver=excluded.ver, upd=excluded.upd, by=excluded.by, blob=excluded.blob, del=excluded.del')
        .bind(id, r.kind, cls, curVer + 1, upd, me.id, blob, r.del ? 1 : 0));
      writes.push(env.DB.prepare('INSERT INTO audit(ts,user_id,action,kind,ref,ua) VALUES(?,?,?,?,?,?)').bind(ts, me.id, r.del ? 'delete' : cur ? 'edit' : 'add', r.kind, id, ua));
      curOf.set(id, { id, kind: r.kind, cls, ver: curVer + 1 }); out.push({ id, ver: curVer + 1, upd });
    }
    for (let i = 0; i < writes.length; i += 400) await env.DB.batch(writes.slice(i, i + 400));
    if (asked) { try { await pushAdmins(env, { title: '✋ Lorav — approval வேணும்', body: `${me.name}: ${asked} மாற்றம் / delete கேக்குறாங்க`, url: '/#approvals' }); } catch { /* push is best effort */ } }
    return json({ results: out });
  }
  if (p === '/approvals' && m === 'GET') {
    if (!admin) return bad('Admin மட்டும்', 403);
    return json(await all(env, "SELECT a.id, a.ts, a.action, a.rec_id, a.kind, a.cls, a.blob, u.name FROM approvals a LEFT JOIN users u ON u.id=a.user_id WHERE a.status='pending' ORDER BY a.id"));
  }
  if (p === '/approvals/decide' && m === 'POST') {
    if (!admin) return bad('Admin மட்டும்', 403);
    const a = await env.DB.prepare("SELECT * FROM approvals WHERE id=? AND status='pending'").bind(Number(body.id)).first(); if (!a) return bad('இல்லை', 404);
    if (body.ok) {
      const cur = await env.DB.prepare('SELECT ver FROM recs WHERE id=?').bind(a.rec_id).first();
      await env.DB.prepare('UPDATE recs SET cls=?, ver=?, upd=?, by=?, blob=?, del=? WHERE id=?').bind(a.cls, (cur?.ver || 0) + 1, Date.now(), a.user_id, a.blob, a.action === 'delete' ? 1 : 0, a.rec_id).run();
    }
    await env.DB.prepare('UPDATE approvals SET status=?, decided_by=?, decided_ts=? WHERE id=?').bind(body.ok ? 'approved' : 'rejected', me.id, nowIso(), a.id).run();
    await audit(env, req, me.id, body.ok ? 'approved' : 'rejected', a.kind, a.rec_id);
    return json({ ok: true });
  }
  // bill / receipt numbers: one shared counter per series so two phones never give the same number
  if (p === '/counter' && m === 'POST') {
    const series = String(body.series || ''); if (!/^[A-Z]{2,5}-\d{4}$/.test(series)) return bad('series');
    if (!myRoles.some((r) => ROLES[r]?.counters)) return bad('access இல்லை', 403);
    const r = await env.DB.prepare('INSERT INTO counters(series,n) VALUES(?,1) ON CONFLICT(series) DO UPDATE SET n=n+1 RETURNING n').bind(series).first();
    return json({ n: r.n });
  }

  // ---------- encrypted alerts / daily summary for the admins (sealed on the phone to each admin's key) ----------
  if (p === '/admins/keys') return json((await all(env, "SELECT id, pub_jwk FROM users WHERE status='active' AND roles LIKE '%\"admin\"%'")).map((u) => ({ id: u.id, pub_jwk: JSON.parse(u.pub_jwk) })));
  const okBlobs = (b) => Array.isArray(b) && b.length <= 5 && b.every((x) => Number(x.user_id) > 0 && String(x.blob).startsWith('{') && String(x.blob).length < 20000);
  if (p === '/notes' && m === 'PUT') { // daily summary: at = 'YYYY-MM-DD@HH' (India time); a richer (money) summary is kept unless the other one is much newer
    if (!/^\d{4}-\d{2}-\d{2}@\d{2}$/.test(body.at || '') || !okBlobs(body.blobs)) return bad('note');
    const level = myRoles.some((r) => ROLES[r]?.fin) ? 2 : 1;
    for (const b of body.blobs) {
      const ex = await env.DB.prepare('SELECT id, blob FROM notes WHERE user_id=? AND at=?').bind(Number(b.user_id), body.at).first();
      const meta = ex ? JSON.parse(ex.blob) : null;
      if (ex && meta.level > level && Date.now() - meta.ts < 2 * 3600000) continue;
      const row = JSON.stringify({ level, ts: Date.now(), blob: b.blob });
      if (ex) await env.DB.prepare('UPDATE notes SET blob=? WHERE id=?').bind(row, ex.id).run(); else await env.DB.prepare('INSERT INTO notes(user_id,at,blob) VALUES(?,?,?)').bind(Number(b.user_id), body.at, row).run();
    }
    return json({ ok: true });
  }
  if (p === '/alert' && m === 'POST') { // urgent: loss bill, credit limit, cash difference — pushed at once
    if (!okBlobs(body.blobs)) return bad('alert');
    const key = 'alerts_' + me.id + '_' + new Date().toISOString().slice(0, 13); const n = (await getSetting(env, key)) || 0; if (n >= 20) return json({ ok: true, limited: true }); await setSetting(env, key, n + 1);
    let sent = 0; for (const b of body.blobs) sent += await pushTo(env, 'SELECT * FROM push_subs WHERE user_id=?', { ecies: b.blob, title: 'Lorav ⚠️', body: 'புது alert — tap பண்ணுங்க', url: '/#home' }, Number(b.user_id));
    return json({ sent });
  }

  // ---------- push ----------
  if (p === '/push/key') return json({ key: (await vapid(env)).publicKey });
  if (p === '/push/subscribe' && m === 'POST') {
    const s = body.sub || {}; if (!/^https:\/\//.test(s.endpoint || '') || !s.keys?.p256dh || !s.keys?.auth) return bad('subscription தப்பு');
    await env.DB.prepare('INSERT INTO push_subs(endpoint,user_id,p256dh,auth,created) VALUES(?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth').bind(s.endpoint, me.id, s.keys.p256dh, s.keys.auth, nowIso()).run();
    return json({ ok: true });
  }
  if (p === '/push/test' && m === 'POST') return json({ sent: await pushTo(env, 'SELECT * FROM push_subs WHERE user_id=?', { title: 'Lorav ✅', body: 'Notification வேலை செய்யுது!' }, me.id) });
  return bad('Not found', 404);
}

async function sendDueNotes(env) {
  const now = new Date(Date.now() + 5.5 * 3600000); const key = now.toISOString().slice(0, 10) + '@' + String(now.getUTCHours()).padStart(2, '0');
  const due = await all(env, 'SELECT * FROM notes WHERE at<=? ORDER BY at DESC', key); const done = new Set(); let sent = 0;
  for (const n of due) { if (done.has(n.user_id)) continue; done.add(n.user_id); const meta = JSON.parse(n.blob); sent += await pushTo(env, 'SELECT * FROM push_subs WHERE user_id=?', { ecies: meta.blob, title: '📊 Lorav — இன்னைக்கு', body: 'Daily summary — tap பண்ணுங்க', url: '/#home' }, n.user_id); }
  if (due.length) await env.DB.prepare('DELETE FROM notes WHERE at<=?').bind(key).run();
  await env.DB.prepare('DELETE FROM login_fail WHERE ts<?').bind(new Date(Date.now() - 86400000).toISOString()).run();
  await env.DB.prepare('DELETE FROM req_log WHERE ts<?').bind(new Date(Date.now() - 86400000).toISOString()).run();
  await env.DB.prepare('DELETE FROM att_pt WHERE day<?').bind(new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10)).run(); // route points kept 4 months
  return sent;
}

export default {
  async scheduled(event, env) { await ensureSchema(env); try { console.log('notes', await sendDueNotes(env)); } catch (e) { console.log('notes failed', e.message); } },
  async fetch(req, env) {
    const url = new URL(req.url);
    // Android app (APK) link: proves the APK and this site belong together, so it opens full screen
    if (url.pathname === '/.well-known/assetlinks.json') return json([{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'in.lorav.cfo', sha256_cert_fingerprints: ['A7:10:CB:58:99:23:5A:46:A4:AE:92:70:32:36:B3:EA:49:85:0C:C0:4B:D7:EB:A5:BE:AC:19:2B:37:31:9A:FE'] } }], 200, { 'Cache-Control': 'public, max-age=3600' });
    if (url.pathname.startsWith('/api/')) {
      try { await ensureSchema(env); return await api(req, env, url); } catch (e) { console.log('api error', e.stack || e.message); return bad('Server error: ' + e.message, 500); }
    }
    return env.ASSETS.fetch(req);
  },
};
