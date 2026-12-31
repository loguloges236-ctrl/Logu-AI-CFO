// Lorav CFO — business app (iPhone PWA for the admin, Android APK for staff). Vanilla JS, no build step.
import * as St from './lib/store.js';
import * as Z from './lib/zk.js';
import * as B from './lib/biz.js';
import { ROLES, KINDS, canWrite, seesMoney, seesPrices, isAdmin, isCoAdmin, seesHistory } from './lib/roles.js';
import { reply as chatReply } from './lib/chat.js';
import qrcode from './vendor/qrcode.mjs';
import { pdfTable, parseInvoice, matchItem, reconcile, detectDoc, findItem, addAlias, aliasItem, normName } from './lib/pdfin.js';
import { parsePdfLines, parseStatementRows, closingFromRows } from './lib/statement.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f = B.fmt; const f2 = (n) => B.fmt(n, 2);
const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* private */ } } };
const acts = {}; const forms = {}; let fid = 0; let TAB = 'home'; let Q = {};
function act(fn) { const id = 'a' + (++fid); acts[id] = fn; return `data-act="${id}"`; }
function toast(msg) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 2800); }
function form(fields, handler, label = 'Save') {
  const id = 'f' + (++fid); forms[id] = handler;
  return `<form class="f" data-form="${id}">${fields.map((x) => {
    const v = x.val ?? (x.type === 'date' ? B.today() : '');
    const inp = x.type === 'select' ? `<select name="${x.k}">${x.opts.map((o) => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(lab)}</option>`; }).join('')}</select>`
      : x.type === 'textarea' ? `<textarea name="${x.k}" rows="3" placeholder="${esc(x.ph || '')}">${esc(v)}</textarea>`
        : `<input name="${x.k}" type="${x.type || 'text'}" ${x.type === 'number' ? 'step="any" inputmode="decimal"' : ''} ${x.list ? `list="${x.list}"` : ''} value="${esc(v)}" placeholder="${esc(x.ph || '')}" ${x.req ? 'required' : ''}>`;
    return `<label class="${x.full ? 'full' : ''}">${esc(x.label)}${inp}</label>`;
  }).join('')}<button type="submit">${esc(label)}</button></form>`;
}
function sheet(title, html) { const ex = $('#sheet'); if (ex) { ex.querySelector('.sheetin').innerHTML = `<div class="row" style="border:0"><h2 class="grow" style="margin:0">${esc(title)}</h2><button class="sec" ${act(closeSheet)}>மூடு</button></div>${html}`; return; } const d = document.createElement('div'); d.id = 'sheet'; d.innerHTML = `<div class="sheetin"><div class="row" style="border:0"><h2 class="grow" style="margin:0">${esc(title)}</h2><button class="sec" ${act(closeSheet)}>மூடு</button></div>${html}</div>`; d.addEventListener('click', (e) => { if (e.target === d) closeSheet(); }); document.body.appendChild(d); }
function closeSheet() { try { $('#sheet')?.remove(); } catch { /* already gone */ } if (PUR && !$('#sheet')) PUR = PUR; }
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]'); if (!el || !acts[el.dataset.act]) return; e.preventDefault();
  if (el.dataset.busy) return; el.dataset.busy = '1'; el.style.opacity = '.55'; // one tap = one action, even on a slow net
  try { await acts[el.dataset.act](el); } catch (err) { if (err.message !== 'login') toast('❌ ' + err.message); } finally { delete el.dataset.busy; el.style.opacity = ''; }
});
document.addEventListener('submit', async (e) => {
  const fm = e.target.closest('form[data-form]'); if (!fm) return; e.preventDefault();
  const data = Object.fromEntries(new FormData(fm).entries()); const btn = fm.querySelector('button[type=submit]'); if (btn) btn.disabled = true;
  try { await forms[fm.dataset.form](data, fm); } catch (err) { if (err.message !== 'login') toast('❌ ' + err.message); } finally { if (btn) btn.disabled = false; }
});

// ---------- helpers on the decrypted data ----------
const D = () => St.S.db; const me = () => St.S.me; const R = () => me().roles;
const money = () => seesMoney(R()); const boss = () => seesHistory(R()); const prices = () => seesPrices(R());
const setting = () => D().setting.find((x) => x.id === 'main') || {};
const costs = () => Object.fromEntries(D().itemcost.map((c) => [c.item, Number(c.cost) || 0]));
const mode = () => 'markup'; // profit % = (sale − landed) ÷ landed, the way Lorav prices (landed × 0.25 = 25%)
const custOf = (id) => D().customer.find((c) => c.id === id);
const itemOf = (id) => D().item.find((i) => i.id === id);
const byDate = (a, b) => String(b.date).localeCompare(String(a.date)) || String(b.no || '').localeCompare(String(a.no || ''));
const can = (k) => canWrite(R(), k);
async function saveRec(kind, obj, msg = '✅ Saved') { const r = await St.save(kind, obj); toast(r.approval ? '✋ Admin approval-க்கு அனுப்பியாச்சு' : r.offline ? '📴 Net இல்லை — net வந்ததும் தானா போகும்' : msg); return r; }
async function delRec(kind, id) { if (!confirm('Delete பண்ணவா?')) return; const r = await St.remove(kind, id); toast(r.approval ? '✋ Admin approval-க்கு அனுப்பியாச்சு' : 'Deleted'); closeSheet(); render(); }

// ---------- login / setup / access request ----------
async function boot() {
  let st; try { st = await St.api('/auth/state'); } catch { $('#app').innerHTML = '<div class="center">❌ Server-ஐ reach பண்ண முடியல. Net check பண்ணுங்க.<br><br><button onclick="location.reload()">மீண்டும்</button></div>'; return; }
  if (st.setup) return showSetup();
  showLogin(st);
}
function shell(html) { $('#app').innerHTML = `<div class="login"><img src="/logo.png" alt=""><h2 style="text-align:center;margin:0 0 4px">LORAV CFO</h2>${html}</div>`; }
function showSetup() {
  shell(`<p class="muted small" style="text-align:center">முதல் தடவை setup — நீங்க தான் Main Admin.</p>${form([
    { k: 'business', label: 'Business பெயர்', val: 'LORAV', full: true }, { k: 'name', label: 'உங்க பெயர்', val: 'Boss', full: true },
    { k: 'login', label: 'Email / Mobile (login)', req: true, full: true }, { k: 'pw', label: 'Password (8+)', type: 'password', req: true }, { k: 'pw2', label: 'மறுபடி', type: 'password', req: true },
    { k: 'code', label: 'Setup code', type: 'password', req: true, full: true }, { k: 'faceid', label: 'Face ID', type: 'select', opts: [['1', 'Face ID-உம் வேணும்'], ['0', 'Password மட்டும்']], full: true }], async (d) => {
    if (d.pw.length < 8 || d.pw !== d.pw2) throw new Error('Password 8 எழுத்து + ரெண்டும் ஒன்னா இருக்கணும்');
    try { await St.setupAdmin({ name: d.name, login: d.login, password: d.pw, setupCode: d.code, business: d.business, usePasskey: d.faceid === '1' && St.passkeySupported() }); }
    catch (e) { if (/Face ID|NotAllowed|PRF|support/i.test(e.message + e.name) && confirm('Face ID setup ஆகல. Password மட்டும் வெச்சு தொடரவா?')) await St.setupAdmin({ name: d.name, login: d.login, password: d.pw, setupCode: d.code, business: d.business, usePasskey: false }); else throw e; }
    await St.save('setting', { id: 'main', business: d.business, state_code: '33', state: 'Tamil Nadu', prefix: 'LRV', profit_mode: 'margin' }); start();
  }, '🚀 Setup')}`);
}
function showLogin(st, msg = '') {
  const last = ls.get('lorav_login', '');
  shell(`${msg ? `<div class="alert yellow">${esc(msg)}</div>` : ''}
  ${st.cred_ids?.length && St.passkeySupported() ? `<button style="width:100%;margin-bottom:12px" ${act(async () => { await St.loginPasskey(st.cred_ids); start(); })}>🔐 Face ID-ல திற</button>` : ''}
  ${form([{ k: 'login', label: 'Email / Mobile', val: last, req: true, full: true }, { k: 'pw', label: 'Password', type: 'password', req: true, full: true }], async (d) => { await St.loginPassword(d.login, d.pw); ls.set('lorav_login', d.login); start(); }, 'Login')}
  <div class="grid2" style="margin-top:12px"><button class="sec" ${act(() => showRequest(st, false))}>🙋 புது access கேளுங்க</button><button class="sec" ${act(() => showRequest(st, true))}>🔑 Password மறந்துட்டேன்</button></div>`);
}
function showRequest(st, reset) {
  shell(`<p class="muted small">${reset ? 'புது password போடுங்க. Admin approve பண்ணதும் அதை வெச்சு login பண்ணலாம்.' : 'உங்க விவரம் போடுங்க. Admin approve பண்ணதும் login பண்ணலாம்.'}</p>${form([
    { k: 'name', label: 'உங்க பெயர்', req: true, full: true }, { k: 'login', label: 'Email அல்லது Mobile number', req: true, full: true },
    { k: 'pw', label: reset ? 'புது password (8+)' : 'Password (8+)', type: 'password', req: true }, { k: 'pw2', label: 'மறுபடி', type: 'password', req: true }], async (d) => {
    if (d.pw.length < 8 || d.pw !== d.pw2) throw new Error('Password 8 எழுத்து + ரெண்டும் ஒன்னா இருக்கணும்');
    await St.requestAccess({ name: d.name, login: d.login, password: d.pw }); ls.set('lorav_login', d.login);
    showLogin(st, '✅ Request அனுப்பியாச்சு. Admin approve பண்ணதும் இதே password-ல login பண்ணுங்க.');
  }, reset ? 'Reset request அனுப்பு' : 'Request அனுப்பு')}<button class="sec" style="width:100%;margin-top:10px" ${act(() => showLogin(st))}>← Login</button>`);
}

// ---------- app shell ----------
const TABS = () => [['home', '🏠', 'முகப்பு'], ...(can('bill') ? [['bill', '🧾', 'Bill']] : []), ['stock', '📦', 'Stock'], ...(can('customer') || money() ? [['party', '👥', 'Party']] : []), ['more', '☰', 'More']];
function start() {
  TAB = (location.hash || '#home').slice(1).split('/')[0]; if (!TABS().some(([k]) => k === TAB) && !['users', 'approvals', 'att', 'hist'].includes(TAB)) TAB = 'home';
  $('#app').innerHTML = `<header><img src="/logo.png" alt=""><h1>${esc(setting().business || 'LORAV')} <span class="pill">${esc(R().map((r) => ROLES[r]?.label).join(', '))}</span></h1><span id="net" class="small"></span><button ${act(async () => { await St.sync(); render(); toast('Updated'); })}>↻</button></header>
  <main id="main"></main><button id="chatbtn">💬</button>
  <div id="chat"><header><h1>Lorav Chat</h1><button ${act(() => $('#chat').classList.remove('on'))}>மூடு</button></header><div class="msgs" id="msgs"><div class="m bot">வணக்கம் ${esc(me().name)} 🙏 "help" type பண்ணுங்க.</div></div><form id="chatf"><button type="button" class="sec" ${act(chatFile)} title="PDF / Excel">📎</button><input id="chatin" placeholder='"Abinaya 9W bulb 50 bill"' autocomplete="off"><button>➤</button></form></div>
  <nav>${TABS().map(([k, i, l]) => `<a href="#${k}" data-tab="${k}"><b>${i}</b>${l}</a>`).join('')}</nav><div id="printarea"></div>`;
  $('#chatbtn').onclick = () => $('#chat').classList.add('on');
  $('#chatf').onsubmit = onChat;
  render(); if (isAdmin(R())) St.shareOldParty().catch(() => {});
  attStart();
  clearInterval(window.__sync); window.__sync = setInterval(async () => { if (document.visibilityState === 'visible' && St.S.me) { await St.sync().catch(() => {}); if (!$('#sheet') && !BILL) render(); } }, 60000);
}
window.addEventListener('hashchange', () => { if (!St.S.me) return; TAB = location.hash.slice(1).split('/')[0] || 'home'; if (!/^#bill\/(new|edit)/.test(location.hash)) BILL = null; if (TAB !== 'users') USERS = null; if (TAB !== 'approvals') APS = null; if (TAB !== 'att') ATTL = null; render(); });
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > 10 * 60000 && St.S.me) { St.lock(); boot(); } });
function render() {
  if (!St.S.me) return;
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('on', a.dataset.tab === TAB));
  const n = $('#net'); if (n) n.textContent = St.S.online ? '' : '📴 offline' + (St.S.outbox.length ? ` (${St.S.outbox.length})` : '');
  const v = { home, bill: billPage, stock: stockPage, party: partyPage, more: morePage, users: usersPage, approvals: approvalsPage, att: attPage, hist: boss() ? histPage : home }[TAB] || home;
  $('#main').innerHTML = v();
  if (TAB === 'home') { loadAdminBox(); const ch = document.querySelector('.bizch'); if (ch) ch.scrollLeft = BIZX ?? ch.scrollWidth; }
  clearTimeout(window.__sum); window.__sum = setTimeout(scheduleSummary, 4000);
}

// ---------- HOME ----------
function home() {
  const d = B.dashboard(D(), costs(), { fin: money(), mode: mode() });
  const recent = [...D().bill].sort(byDate).slice(0, 5);
  return `${isAdmin(R()) ? `<div id="adminbox"></div>` : ''}${attCard()}
  <div class="tiles">${can('bill') ? `<a class="tile" href="#bill/new"><b>🧾</b>புது Bill</a>` : ''}${can('payment') ? `<a class="tile" ${act(() => paymentSheet())}><b>💰</b>Payment வாங்கு</a>` : ''}${can('stockmove') ? `<a class="tile" ${act(() => stockSheet())}><b>📦</b>Stock உள்ள / வெளிய</a>` : ''}${can('purchase') ? `<a class="tile" ${act(() => { if (PUR?.editId) PUR = null; purchaseSheet(); })}><b>🚚</b>Purchase</a>` : ''}${can('cashclose') ? `<a class="tile" ${act(closingSheet)}><b>🔒</b>Cash closing</a>` : ''}</div>
  ${prices() ? `<div class="grid2"><div class="stat"><div class="l">இன்னைக்கு sale (${d.today_bills})</div><div class="v">₹${f(d.today_sales)}</div></div><div class="stat"><div class="l">இன்னைக்கு collection</div><div class="v pos">₹${f(d.today_coll)}</div></div>
  <div class="stat"><div class="l">இந்த மாசம் sale</div><div class="v">₹${f(d.month_sales)}</div></div><div class="stat"><div class="l">வர வேண்டியது</div><div class="v neg">₹${f(d.outstanding)}</div></div>
  ${money() ? `<div class="stat"><div class="l">இந்த மாசம் profit</div><div class="v pos">₹${f(d.month_profit)} <span class="small">${d.month_pct}%</span></div>${d.month_nocost ? `<div class="small muted">⚠️ landed cost இல்லாத ₹${f(d.month_nocost)} sale சேர்க்கல — Purchase போட்டா வரும்</div>` : ''}</div><div class="stat"><div class="l">Stock மதிப்பு (landed)</div><div class="v">₹${f(d.stock_value)}</div></div>` : ''}</div>` : ''}
  ${boss() ? bizBox(d.stock_value, d.outstanding) : ''}
  ${d.low.length ? `<h2>⚠️ Low stock</h2><div class="card">${d.low.map((i) => `<div class="row"><span class="grow">${esc(i.name)}</span><b class="neg">${f(B.stockOf(D())[i.id] || 0)}</b><span class="muted small">min ${i.min}</span></div>`).join('')}</div>` : ''}
  ${prices() && d.top_due.length ? `<h2>💰 Collect பண்ணணும்</h2><div class="card">${d.top_due.map((x) => `<div class="row"><a class="grow" href="#party/${x.c.id}">${esc(x.c.name)}</a><b>₹${f(x.due)}</b></div>`).join('')}</div>` : ''}
  ${prices() ? `<h2>சமீபத்திய bills</h2><div class="card">${recent.map(billRow).join('') || '<div class="muted">இன்னும் bill இல்லை</div>'}</div>` : ''}`;
}
// 📈 home: how the business is doing — this month, last 12 months (tap a month), total profit / loss, ideas from the numbers
let BIZM = ''; let BIZX = null;
function bizBox(stockValue, due = 0) {
  const H = B.history(D()); if (!H.months.length) return '';
  const now = B.today().slice(0, 7); const ms = []; for (let d = new Date((H.first < now ? H.first : now) + '-01T00:00:00Z'); ms.length < 240; d.setUTCMonth(d.getUTCMonth() + 1)) { const m = d.toISOString().slice(0, 7); if (m > now) break; ms.push(m); }
  const zero = { sale: 0, purchase: 0, expense: 0, gst: 0, profit: 0 }; const M = (m) => H.M[m] || zero; const out = (m) => M(m).purchase + M(m).expense + M(m).gst;
  if (!ms.includes(BIZM)) BIZM = now; const x = M(BIZM); const max = Math.max(1, ...ms.map((m) => Math.max(M(m).sale, out(m)))); const h = (v) => (v > 0 ? Math.max(3, Math.round((v / max) * 120)) : 0);
  const mon = (m) => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' }) + (m.endsWith('-01') ? `<br>${m.slice(0, 4)}` : ''); const t = H.tot; const own = Math.max(t.capital, t.purchase + t.expense + t.gst - t.sale); const real = t.profit + (stockValue || 0); const pl = (v) => `<span class="${v >= 0 ? 'pos' : 'neg'}">${v >= 0 ? 'லாபம்' : 'நஷ்டம்'} ₹${f(Math.abs(v))}</span>`;
  const ideas = B.bizIdeas(D(), H, { stockValue }); const rc = B.received(D()); const share = rc.total + due > 0 ? Math.round((rc.total / (rc.total + due)) * 100) : 0;
  return `<h2>📈 Business எப்படி போகுது</h2><div class="card">
    <div class="grid2"><div class="stat"><div class="l">✅ வந்த பணம் (Received)</div><div class="v">₹${f(rc.total)}</div></div><a class="stat" href="#party" style="text-decoration:none;color:inherit"><div class="l">⏳ வர வேண்டியது (Balance)</div><div class="v">₹${f(due)}</div></a></div>
    <div class="bar" style="margin:10px 0 4px" role="img" aria-label="${share}% வந்துடுச்சு"><i style="width:${share}%;background:var(--in)"></i></div>
    <div class="small muted" style="margin-bottom:6px">${share}% வந்துடுச்சு • மொத்த Sales ₹${f(t.sale)}${rc.other ? ` • return / less ₹${f(rc.other)}` : ''}</div>
    <div class="grid2"><div class="stat"><div class="l">Stock வாங்கினது</div><div class="v">₹${f(t.purchase)}</div></div><div class="stat"><div class="l">செலவு</div><div class="v">₹${f(t.expense)}</div></div>
    <div class="stat"><div class="l">GST கட்டினது</div><div class="v">₹${f(t.gst)}</div></div><div class="stat"><div class="l">நான் கையில இருந்து போட்டது</div><div class="v">₹${f(own)}</div></div></div>
    <div class="row small" style="margin-top:6px"><span class="grow">${monTa(H.first)} முதல் இன்னைக்கு வரை</span><b>${pl(t.profit)}</b></div>
    <div class="row small"><span class="grow">கையில இருக்குற stock (app கணக்கு)</span><b>₹${f(stockValue || 0)}</b></div>
    <div class="row"><span class="grow">Stock-ஐயும் சேர்த்தா</span><b>${pl(real)}</b></div>
    <div class="bizleg small"><span><i style="background:var(--in)"></i>Sales</span><span><i style="background:var(--out)"></i>போனது (stock + செலவு + GST)</span></div>
    <div class="bizch" role="group" aria-label="மாசாமாசம் sales, போனது">${ms.map((m) => `<button type="button" class="bizm ${m === BIZM ? 'on' : ''}" aria-pressed="${m === BIZM}" aria-label="${monTa(m)}: Sales ₹${f(M(m).sale)}, போனது ₹${f(out(m))}" title="${monTa(m)}: Sales ₹${f(M(m).sale)} • போனது ₹${f(out(m))}" ${act(() => { BIZM = m; BIZX = document.querySelector('.bizch')?.scrollLeft ?? null; const y = window.scrollY; render(); window.scrollTo(0, y); })}><span class="bizb"><i style="height:${h(M(m).sale)}px;background:var(--in)"></i><i style="height:${h(out(m))}px;background:var(--out)"></i></span><span>${mon(m)}</span></button>`).join('')}</div>
    <h3>${monTa(BIZM)}${BIZM === now ? ' (இன்னைக்கு வரை)' : ''}</h3>
    <div class="grid2"><div class="stat"><div class="l">Sales</div><div class="v">₹${f(x.sale)}</div></div><div class="stat"><div class="l">✅ வந்த பணம்</div><div class="v">₹${f(rc.M[BIZM] || 0)}</div></div><div class="stat"><div class="l">செலவு + GST</div><div class="v">₹${f(x.expense + x.gst)}</div></div>
    <div class="stat"><div class="l">Stock வாங்கினது</div><div class="v">₹${f(x.purchase)}</div></div><div class="stat" style="grid-column:1/-1"><div class="l">மீதி (Sales − செலவு − stock)</div><div class="v ${x.profit >= 0 ? 'pos' : 'neg'}">${x.profit < 0 ? '−' : ''}₹${f(Math.abs(x.profit))}</div></div></div>
    ${ms.length > 12 ? '<div class="small muted" style="margin-top:8px">👈 Chart-ஐ தள்ளினா பழைய மாசங்களும் தெரியும்; மாசத்தை அழுத்துங்க.</div>' : ''}</div>
  ${histDupBanner()}${histPartyBanner()}
  ${ideas.length ? `<h2>💡 என்ன பண்ணலாம்</h2><div class="card">${ideas.map((i) => `<div class="row small" style="align-items:flex-start"><span>${i.icon}</span><span class="grow">${esc(i.text)}</span></div>`).join('')}</div>` : ''}
  ${H.cats.length ? `<h2>💸 எந்த செலவு அதிகம்</h2><div class="card">${H.cats.slice(0, 8).map(([c, v]) => `<div class="row small"><span class="grow">${esc(c)}</span><b>₹${f(v)}</b><span class="muted" style="width:44px;text-align:right">${t.expense ? Math.round((v / t.expense) * 100) : 0}%</span></div>`).join('')}</div>` : ''}
  ${H.parties.length ? `<h2>🏆 அதிகம் வாங்குற customers</h2><div class="card">${H.parties.slice(0, 8).map(([c, v]) => `<div class="row small"><span class="grow">${esc(custOf(c)?.name || c)}</span><b>₹${f(v)}</b><span class="muted" style="width:44px;text-align:right">${t.sale ? Math.round((v / t.sale) * 100) : 0}%</span></div>`).join('')}</div>` : ''}
  <details class="card"><summary>⚙️ பழைய entry / Excel</summary><div class="grid2" style="margin-top:10px"><button class="sec" ${act(() => histSheet(null))}>➕ பழைய entry</button><button class="sec" ${act(() => pickFile('.xlsx,.xls,.csv', histImport))}>📥 Excel import</button><button class="sec" ${act(histList)}>📋 எல்லா entries (${(D().hist || []).length})</button><button class="sec" ${act(auditExcel)}>⬇️ சரிபார்க்க Excel</button></div></details>`;
}
async function loadAdminBox() {
  const box = $('#adminbox'); if (!box) return;
  try {
    const [users, aps] = await Promise.all([St.listUsers(), St.listApprovals()]);
    const pend = users.filter((u) => u.request);
    box.innerHTML = (pend.length ? `<a class="alert yellow" style="display:block;text-decoration:none;color:inherit" href="#users">🙋 ${pend.length} பேர் access / reset கேக்குறாங்க — tap பண்ணி approve பண்ணுங்க</a>` : '') + (aps.length ? `<a class="alert yellow" style="display:block;text-decoration:none;color:inherit" href="#approvals">✋ ${aps.length} மாற்றம் / delete உங்க approval-க்கு காத்திருக்கு</a>` : '');
  } catch { /* offline */ }
}
const billRow = (b) => `<div class="row" ${act(() => showBill(b.id))}><div class="grow"><div class="t">${esc(b.cust_name || custOf(b.cust)?.name || 'Cash')}</div><div class="muted small">${esc(b.no)} • ${b.date} • ${B.BILL_TYPES[b.type]?.ta || b.type}${St.S.pendingApproval.has(b.id) ? ' • ✋' : ''}</div></div><b>₹${f(b.total)}</b></div>`;


// ---------- daily summary (sealed to the admin) + Logu AI CFO link ----------
let lastSum = '';
async function scheduleSummary() {
  if (!St.S.me || !St.S.online) return;
  const s = setting(); const hour = Number.isFinite(Number(s.summary_hour)) && s.summary_hour !== '' && s.summary_hour !== undefined ? Number(s.summary_hour) : 21;
  const now = new Date(Date.now() + 5.5 * 3600000); const t = now.toISOString().slice(0, 10);
  const fs = D().finsetting.find((x) => x.id === 'main') || {}; if (isAdmin(R()) && fs.cfo_url && fs.cfo_key) postToCfo({ ...s, ...fs }, t).catch(() => {});
  if (now.getUTCHours() >= hour) return; // today's summary already went
  const note = B.dailySummary(D(), costs(), { t, fin: money(), mode: mode(), s, hhmm: now.toISOString().slice(11, 16) });
  const sig = JSON.stringify(note.body); if (sig === lastSum) return; lastSum = sig;
  try { await St.putSummary(`${t}@${String(hour).padStart(2, '0')}`, note); } catch { lastSum = ''; }
}
async function postToCfo(s, t) {
  const key = 'lorav_cfo_sent'; const d = B.dashboard(D(), costs(), { fin: true, mode: mode() }); const cb = B.cashBook(D(), s);
  const sup = Object.values(B.supplierBalances(D())).filter((v) => v > 0).reduce((a, v) => a + v, 0);
  const sum = { date: t, sales_today: d.today_sales, coll_today: d.today_coll, profit_today: d.today_profit, month_sales: d.month_sales, month_profit: d.month_profit, cash: cb.bal.cash || 0, bank: B.r2(Object.entries(cb.bal).filter(([k]) => k !== 'cash').reduce((a, [, v]) => a + v, 0)), stock_value: d.stock_value, receivable: d.outstanding, payable: B.r2(sup) };
  const sig = JSON.stringify(sum); if (ls.get(key, '') === sig) return;
  const r = await fetch(s.cfo_url.replace(/\/+$/, '') + '/api/biz', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Logu-Key': s.cfo_key }, body: sig });
  if (r.ok) ls.set(key, sig);
}
async function alertAdmins(title, body) { if (isAdmin(R())) return; await St.sendAlert({ title, body }); }

// ---------- BILL: list + 3-tap editor ----------
let BILL = null;
function billPage() {
  const sub = location.hash.split('/')[1];
  if (sub === 'new' || BILL) { if (!BILL) newBill(); return billEditor(); }
  const q = (Q.bill || '').toLowerCase().trim(); const all = B.allBills(D()); const ms = [...new Set([B.today().slice(0, 7), ...all.map((b) => b.date.slice(0, 7))])].filter(Boolean).sort().reverse();
  if (!Q.bm || (Q.bm !== 'all' && !ms.includes(Q.bm))) Q.bm = ms.find((m) => all.some((b) => b.date.startsWith(m))) || ms[0];
  const wide = !!q || Q.bm === 'all'; const hit = (b) => !q || b.name.toLowerCase().replace(/th/g, 't').includes(q.replace(/th/g, 't')) || [b.no, b.date, monTa(b.date.slice(0, 7)), String(b.total)].some((x) => String(x || '').toLowerCase().includes(q));
  const inM = all.filter((b) => (wide || b.date.startsWith(Q.bm)) && hit(b)); const list = Q.bdue && money() ? inM.filter((b) => b.due > 0) : inM; const at = ms.indexOf(Q.bm);
  const sum = (l) => { const x = l.filter((b) => b.ledger); return { n: x.length, t: x.reduce((a, b) => a + b.total, 0), d: x.reduce((a, b) => a + (b.due || 0), 0) }; };
  const row = (b) => `<div class="row" ${b.src === 'app' ? act(() => showBill(b.id)) : can('hist') ? act(() => { const h = D().hist.find((x) => x.id === b.id); if (h) oldEntrySheet(h, h.party || b.name); }) : ''}><div class="grow"><div class="t">${esc(b.name)}</div><div class="muted small">${esc(b.no || 'பழைய bill')} • ${b.date.split('-').reverse().join('-')}${b.src === 'app' && b.type !== 'invoice' ? ' • ' + esc((B.BILL_TYPES[b.type]?.ta || b.type).split(' (')[0]) : ''}${b.src === 'app' && St.S.pendingApproval.has(b.id) ? ' • ✋' : ''}</div></div><div style="text-align:right"><b>₹${f(b.total)}</b>${!money() || !b.ledger ? '' : b.due === null ? '' : b.due > 0 ? `<div class="small neg">பாக்கி ₹${f(b.due)}</div>` : '<div class="small pos">✅ வந்தது</div>'}</div></div>`;
  const shown = list.slice(0, Q.billAll || !wide ? 2000 : 60); const groups = [...new Set(shown.map((b) => b.date.slice(0, 7)))]; const S0 = sum(list);
  const go = (k) => act(() => { Q.bm = ms[k]; render(); });
  return `<a class="btn" style="display:block;text-align:center;text-decoration:none;margin-bottom:10px" href="#bill/new">➕ புது Bill</a>${can('bill') ? `<button class="sec" style="width:100%;margin-bottom:10px" ${act(() => pickFile('.pdf,application/pdf,image/*', (fl) => invoiceFromPdf(fl, 'sale')))}>📄 Sales invoice PDF / photo-ல இருந்து</button>` : ''}
  <input id="billq" type="search" placeholder="🔍 customer / bill no / தொகை (எல்லா மாசமும்)" value="${esc(Q.bill || '')}" style="margin-bottom:8px">
  <div id="billlist">${q ? '' : `<div style="display:flex;gap:6px;margin-bottom:8px"><button class="sec" aria-label="முந்தின மாசம்" ${wide || at >= ms.length - 1 ? 'disabled' : go(at + 1)}>◀</button><select id="billm" aria-label="மாசம்" style="flex:1;text-align:center">${ms.map((m) => `<option value="${m}" ${m === Q.bm ? 'selected' : ''}>📅 ${monTa(m)}</option>`).join('')}<option value="all" ${Q.bm === 'all' ? 'selected' : ''}>📚 எல்லா மாசமும்</option></select><button class="sec" aria-label="அடுத்த மாசம்" ${wide || at <= 0 ? 'disabled' : go(at - 1)}>▶</button></div>`}
  <div class="grid2"><div class="stat"><div class="l">${S0.n} bills — மொத்தம்</div><div class="v">₹${f(S0.t)}</div></div>${money() ? `<div class="stat"><div class="l">இதுல பாக்கி</div><div class="v ${S0.d > 0 ? 'neg' : 'pos'}">₹${f(S0.d)}</div></div>` : ''}</div>
  ${money() ? `<div class="seg" style="margin-top:8px"><button class="${Q.bdue ? 'sec' : ''}" ${act(() => { Q.bdue = 0; render(); })}>எல்லா bill</button><button class="${Q.bdue ? '' : 'sec'}" ${act(() => { Q.bdue = 1; render(); })}>🔴 பாக்கி மட்டும்</button></div>` : ''}
  ${groups.map((m) => { const g = shown.filter((b) => b.date.startsWith(m)); const x = sum(list.filter((b) => b.date.startsWith(m))); return `${wide ? `<h3 style="display:flex;gap:8px"><span class="grow">📅 ${monTa(m)}</span><span>${x.n} • ₹${f(x.t)}</span></h3>` : ''}<div class="card">${g.map(row).join('')}</div>`; }).join('') || '<div class="card muted">Bill இல்லை</div>'}
  ${list.length > shown.length ? `<button class="sec" style="width:100%;margin-top:8px" ${act(() => { Q.billAll = 1; render(); })}>📋 எல்லாம் காட்டு (${list.length})</button>` : ''}</div>`;
}
function newBill(draft = {}) {
  const s = setting();
  BILL = { type: draft.type || 'invoice', date: B.today(), cust: draft.cust?.id || '', lines: draft.lines || [], paid: '', mode: 'cash', manual: false, no: '', note: '', inclusive: !!s.inclusive, gst: draft.gst ?? (draft.type || 'invoice') !== 'cash', dc: draft.dc || [] };
  if (draft.cust) BILL.cust_name = draft.cust.name;
}
const gstOn = () => (BILL.gst ?? BILL.gst_bill ?? BILL.type !== 'cash') !== false;
function billCalc() {
  const c = custOf(BILL.cust); const s = setting();
  BILL.inter = !!(c?.state_code && s.state_code && c.state_code !== s.state_code);
  return B.billTotals(BILL.lines, { inter: BILL.inter, inclusive: BILL.inclusive, gstBill: gstOn() });
}
function billEditor() {
  const t = billCalc(); const c = custOf(BILL.cust); const cs = costs(); const bal = c ? B.customerBalances(D())[c.id] || 0 : 0;
  const over = c && Number(c.limit) > 0 && bal + t.total > Number(c.limit);
  const old = c && Number(c.days) > 0 && B.billDues(D(), c.id).some((x) => B.ageDays(x.date) > Number(c.days));
  return `<div class="seg">${Object.entries(B.BILL_TYPES).map(([k, v]) => `<button class="${BILL.type === k ? '' : 'sec'}" ${act(() => { BILL.type = k; BILL.gst = k !== 'cash'; if (!BILL.paid) BILL.pay = k === 'cash' ? 'full' : 'credit'; render(); })}>${esc(v.ta.split(' (')[0])}</button>`).join('')}</div>
  ${(BILL.dc || []).length ? `<div class="alert green" style="margin-top:6px">🚚 Challan ${esc(BILL.dc.map((id) => D().bill.find((x) => x.id === id)?.no || '').join(', '))}-ஓட இணைஞ்சது — அந்த qty-க்கு stock மறுபடி குறையாது <button class="sec" style="padding:2px 8px" ${act(() => { BILL.dc = []; render(); })}>✕</button></div>` : ''}
  <div class="seg" style="margin-top:6px"><button class="${gstOn() ? '' : 'sec'}" ${act(() => { BILL.gst = true; render(); })}>✅ GST போடு</button><button class="${gstOn() ? 'sec' : ''}" ${act(() => { BILL.gst = false; render(); })}>❌ GST வேணாம்</button></div>
  <div class="card"><div class="grid2"><label class="small">📅 Bill தேதி<input id="bdate" type="date" value="${esc(BILL.date)}"></label>${BILL.editId ? `<div class="small">Bill no<div style="padding:10px 0"><b>${esc(BILL.no)}</b></div></div>` : `<label class="small">Bill no (manual)<input id="bno" placeholder="தானா வரும்" value="${esc(BILL.no)}"></label>`}</div></div>
  <div class="card"><label class="small muted">1️⃣ Customer</label>
  <input id="bcust" list="custlist" placeholder="பெயர் / mobile type பண்ணுங்க" value="${esc(c?.name || BILL.cust_name || '')}"><datalist id="custlist">${D().customer.map((x) => `<option value="${esc(x.name)}">${esc(x.mobile || '')} ${esc(B.CUST_TYPES[x.type] || '')}</option>`).join('')}</datalist>
  ${c ? `<div class="small muted" style="margin-top:4px">${esc(B.CUST_TYPES[c.type] || '')} • பழைய பாக்கி ₹${f(bal)}${c.gstin ? ' • GSTIN ' + esc(c.gstin) : ''}${BILL.inter ? ' • IGST' : ''}</div>` : `<button class="sec" style="margin-top:6px" ${act(() => customerSheet(null, (nc) => { BILL.cust = nc.id; render(); }))}>➕ புது customer</button>`}
  ${over ? `<div class="alert red" style="margin-top:6px">🔴 Credit limit ₹${f(c.limit)} தாண்டுது${isAdmin(R()) ? '' : ' — Admin approval இல்லாம bill போட முடியாது'}</div>` : ''}${old ? `<div class="alert yellow" style="margin-top:6px">🟡 ${c.days} நாளுக்கு மேல பழைய பாக்கி இருக்கு</div>` : ''}</div>
  <div class="card"><label class="small muted">2️⃣ Item</label>
  <div style="display:flex;gap:6px"><input id="bitem" list="itemlist" placeholder="Item பெயர் / 9W / barcode">${'BarcodeDetector' in window ? `<button class="sec" ${act(scanItem)}>📷</button>` : ''}</div><datalist id="itemlist">${D().item.map((i) => `<option value="${esc(i.name)}">${prices() ? '₹' + B.rateFor(i, c?.type) : ''}</option>`).join('')}</datalist>
  <div id="blines" style="margin-top:8px">${BILL.lines.map((l, i) => { const lc = B.lineCalc(l, BILL.inter, BILL.inclusive); const loss = money() && cs[l.item] && Number(l.rate) * (1 - (Number(l.disc) || 0) / 100) / (BILL.inclusive ? 1 + (Number(l.gst) || 0) / 100 : 1) < cs[l.item];
    return `<div class="line"><div class="top"><span class="grow">${esc(l.name)}</span><span>₹${f2(lc.total)}</span><button class="x" ${act(() => { BILL.lines.splice(i, 1); render(); })}>✕</button></div>
    <div class="nums"><label>Qty<input data-l="${i}" data-k="qty" type="number" inputmode="decimal" value="${esc(l.qty)}"></label><label>Rate<input data-l="${i}" data-k="rate" type="number" inputmode="decimal" value="${esc(l.rate)}"></label><label>Disc %<input data-l="${i}" data-k="disc" type="number" inputmode="decimal" value="${esc(l.disc || '')}"></label><label>மொத்தம் ₹<input data-l="${i}" data-k="lt" type="number" inputmode="decimal" value="${esc(lineAmt(l) || '')}"></label></div>
    <div class="small muted">GST ${l.gst}%${l.hsn ? ' • HSN ' + esc(l.hsn) : ''}</div><div class="small" id="bli${i}">${lineInfo(l)}</div></div>`; }).join('')}</div></div>
  <div class="card" id="btot">${billTotHtml(t)}</div>
  <div class="card"><label class="small muted">3️⃣ Payment</label><div class="seg">${[['credit', '💳 Credit (பாக்கி)'], ['full', '✅ முழுசும் வாங்கியாச்சு'], ['part', '➗ கொஞ்சம்']].map(([k, v]) => `<button class="${payOf() === k ? '' : 'sec'}" ${act(() => { BILL.pay = k; if (k === 'credit') BILL.paid = ''; render(); })}>${v}</button>`).join('')}</div>
  ${payOf() === 'credit' ? `<div class="small muted" style="margin-top:6px">இன்னும் பணம் வாங்கல — ₹${f(t.total)} customer பாக்கியில சேரும்</div>` : `<div class="grid2" style="margin-top:6px">${payOf() === 'part' ? `<input id="bpaid" type="number" inputmode="decimal" placeholder="வாங்கின ₹" value="${esc(BILL.paid)}">` : `<div class="small" style="align-self:center">₹${f(t.total)} வாங்கியாச்சு</div>`}<select id="bmode">${['cash', 'upi', 'bank', 'cheque'].map((m) => `<option ${BILL.mode === m ? 'selected' : ''}>${m}</option>`).join('')}</select></div>${BILL.editId ? '' : `<label class="small" style="display:block;margin-top:8px">📅 பணம் வந்த தேதி<input id="bpdate" type="date" value="${esc(BILL.pdate || BILL.date)}"></label>`}`}
  <details style="margin-top:8px"><summary>மேலும் (note, rate-ல GST)</summary><label class="small"><input id="bincl" type="checkbox" style="width:auto" ${BILL.inclusive ? 'checked' : ''}> Rate-ல GST சேர்ந்திருக்கு</label><input id="bnote" placeholder="Note" value="${esc(BILL.note)}" style="margin-top:6px"></details></div>
  <div class="grid2"><button class="sec" ${act(() => { BILL = null; location.hash = '#bill'; })}>Cancel</button><button ${act(saveBillAny)} ${over && !isAdmin(R()) ? 'disabled' : ''}>✅ Save</button></div>`;
}
const lineAmt = (l) => B.r2((Number(l.qty) || 0) * (Number(l.rate) || 0) * (1 - (Number(l.disc) || 0) / 100));
function lineInfo(l) {
  if (!money()) return ''; const c = costs()[l.item]; if (!(c > 0)) return '<span class="muted">Landed cost இன்னும் இல்லை (purchase போட்டா வரும்)</span>';
  const m = B.lineMarkup(gstOn() ? l : { ...l, gst: 0 }, c, BILL?.inclusive); const col = m.pct < 0 ? 'neg' : m.pct < 10 ? '' : 'pos';
  return `Landed ₹${f2(c)} • இவருக்கு ₹${f2(m.eff)} → <b class="${col}">${m.pct > 0 ? '+' : ''}${m.pct}%</b> ${m.pct < 0 ? '🔴 நஷ்டம்' : m.pct < 10 ? '🟡' : '🟢'} • லாபம் ₹${f(m.profit)}`;
}
// payment state: credit (nothing yet) is the default for a bill; Cash Bill is paid in full
const payOf = () => BILL.pay || (BILL.mode === 'credit' ? 'credit' : BILL.paid !== '' && BILL.paid !== undefined ? 'part' : BILL.type === 'cash' ? 'full' : 'credit');
function billTotHtml(t) {
  return `<div class="tot"><span>Taxable</span><span>₹${f2(t.taxable)}</span></div>${t.igst ? `<div class="tot"><span>IGST</span><span>₹${f2(t.igst)}</span></div>` : t.cgst || t.sgst ? `<div class="tot"><span>CGST</span><span>₹${f2(t.cgst)}</span></div><div class="tot"><span>SGST</span><span>₹${f2(t.sgst)}</span></div>` : '<div class="tot muted"><span>GST</span><span>இல்லை</span></div>'}<div class="tot"><span>Round off</span><span>${f2(t.round)}</span></div><div class="tot big"><span>மொத்தம்</span><span>₹${f(t.total)}</span></div>${money() ? (() => { const p = B.billProfit({ ...BILL, gst_bill: BILL.type !== 'cash' }, costs(), mode()); return `<div class="small ${p.profit >= 0 ? 'pos' : 'neg'}">Profit ₹${f(p.profit)} (${p.pct}%)${p.missing ? ` • ${p.missing} item-க்கு landed cost இல்லை` : ''}</div>`; })() : ''}`;
}
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'billq') { Q.bill = el.value; const l = $('#billlist'); if (l) { const keep = el.selectionStart; render(); const n = $('#billq'); n.focus(); n.setSelectionRange(keep, keep); } return; }
  if (el.id === 'itemq') { Q.item = el.value; const l = $('#itemlist2'); if (l) l.innerHTML = itemRows(); return; }
  if (el.id === 'partyq') { Q.party = el.value; const l = $('#partylist'); if (l) l.innerHTML = partyRows(); return; }
  if (!BILL) return;
  if (el.dataset.l !== undefined) {
    const i = +el.dataset.l; const l = BILL.lines[i]; const k = el.dataset.k; const box = (kk) => document.querySelector(`[data-l="${i}"][data-k="${kk}"]`);
    if (k === 'lt') { const q = Number(l.qty) || 0; const d = 1 - (Number(l.disc) || 0) / 100; if (q > 0 && d > 0 && el.value !== '') { l.rate = String(B.r2(Number(el.value) / q / d)); const r = box('rate'); if (r) r.value = l.rate; } }
    else { l[k] = el.value; const t = box('lt'); if (t) t.value = lineAmt(l) || ''; }
    const info = $('#bli' + i); if (info) info.innerHTML = lineInfo(l); $('#btot').innerHTML = billTotHtml(billCalc()); return;
  }
  if (el.id === 'bpaid') BILL.paid = el.value; if (el.id === 'bnote') BILL.note = el.value; if (el.id === 'bno') BILL.no = el.value; if (el.id === 'bdate') { BILL.date = el.value; const p = $('#bpdate'); if (p && !BILL.pdate) p.value = el.value; } if (el.id === 'bpdate') BILL.pdate = el.value;
});
document.addEventListener('change', (e) => {
  const el = e.target; if (!BILL) return;
  if (el.id === 'bcust') { const c = D().customer.find((x) => x.name.toLowerCase() === el.value.trim().toLowerCase()); if (c) { BILL.cust = c.id; BILL.lines = BILL.lines.map((l) => ({ ...l, rate: itemOf(l.item) ? B.rateFor(itemOf(l.item), c.type) : l.rate })); } else { BILL.cust = ''; BILL.cust_name = el.value.trim(); } render(); }
  if (el.id === 'bitem') { const v = el.value.trim().toLowerCase(); el.value = ''; const it = D().item.find((i) => i.name.toLowerCase() === v || (i.barcode && i.barcode === v)) || aliasItem(v, D().item); if (it) { const ex = BILL.lines.find((l) => l.item === it.id); if (ex) ex.qty = Number(ex.qty || 0) + 1; else BILL.lines.push({ item: it.id, name: it.name, hsn: it.hsn || '', unit: it.unit || 'pcs', qty: 1, rate: B.rateFor(it, custOf(BILL.cust)?.type), gst: Number(it.gst ?? 18), disc: 0 }); render(); setTimeout(() => $('#bitem')?.focus(), 50); } }
  if (el.id === 'bmode') BILL.mode = el.value; if (el.id === 'bincl') { BILL.inclusive = el.checked; render(); }
});
async function saveBill() {
  if (!BILL.date) throw new Error('Bill தேதி போடுங்க'); if (!BILL.lines.length) throw new Error('Item சேருங்க'); if (BILL.lines.some((l) => !(Number(l.qty) > 0))) throw new Error('Qty சரி பாருங்க');
  const t = billCalc(); const type = B.BILL_TYPES[BILL.type]; const s = setting();
  const no = BILL.no || await St.nextNo(type.series, BILL.type === 'invoice' ? s.prefix || 'LRV' : type.series).catch(() => 'OFF-' + Date.now().toString().slice(-6));
  const c = custOf(BILL.cust);
  if (type.stock < 0 && BILL.type !== 'challan' && BILL.cust && !(BILL.dc || []).length) {
    const st = B.dcStatus(D()); const ids = new Set(BILL.lines.map((l) => l.item));
    const open = B.dcOpen(D(), BILL.cust, st).filter((d) => Object.entries(st.left[d.id]).some(([it, q]) => q > 0 && ids.has(it)));
    if (open.length && confirm(`🚚 ${c?.name || ''}-க்கு ${open.length} Delivery Challan bill ஆகாம இருக்கு (${open.map((d) => d.no).join(', ')}).\n\nஇந்த bill அந்த delivery-க்கு தானா? "OK" அழுத்தினா stock மறுபடி குறையாது.`)) BILL.dc = open.map((d) => d.id);
  }
  const bill = { type: BILL.type, no, date: BILL.date, cust: BILL.cust, cust_name: c?.name || BILL.cust_name || 'Cash', inter: BILL.inter, inclusive: BILL.inclusive, gst_bill: gstOn(), lines: BILL.lines.map((l) => ({ ...l, qty: Number(l.qty), rate: Number(l.rate), disc: Number(l.disc) || 0, gst: Number(l.gst) })), ...t, note: BILL.note, manual: !!BILL.no, dc: BILL.type === 'challan' ? [] : BILL.dc || [] };
  delete bill.byRate; bill.tax_by_rate = t.byRate;
  const id = St.newId(); await saveRec('bill', { id, ...bill }, `✅ ${no} saved`);
  const cs0 = costs(); const lossLines = money() ? bill.lines.filter((l) => cs0[l.item] && Number(l.rate) * (1 - (l.disc || 0) / 100) / (bill.inclusive ? 1 + l.gst / 100 : 1) < cs0[l.item]) : [];
  const disc = bill.lines.filter((l) => Number(l.disc) >= 10);
  if (type.ledger === 1 && (disc.length || lossLines.length)) alertAdmins(`⚠️ ${me().name}: ${no}`, `${bill.cust_name} ₹${f(t.total)}${disc.length ? ` • discount ${disc.map((l) => `${l.name} ${l.disc}%`).join(', ')}` : ''}${lossLines.length ? ' • landed cost-க்கு கீழ' : ''}`);
  const pay = payOf(); const paid = pay === 'credit' ? 0 : pay === 'full' ? (type.ledger === 1 ? t.total : 0) : Number(BILL.paid) || 0;
  if (pay === 'part' && !(paid > 0)) throw new Error('வாங்கின தொகையை போடுங்க');
  if (pay !== 'credit' && BILL.mode === 'credit') BILL.mode = 'cash';
  if (paid > 0 && type.ledger === 1 && BILL.cust) await saveRec('payment', { no: await St.nextNo('RCT').catch(() => ''), date: BILL.pdate || BILL.date, cust: BILL.cust, amount: paid, mode: BILL.mode, bills: [{ bill: id, amt: paid }], dir: 'in' }, '✅ Bill + payment saved');
  BILL = null; location.hash = '#bill'; showBill(id);
}

// ---------- invoice view / print / share ----------
function invoiceHtml(b) {
  const s = setting(); const c = custOf(b.cust) || {}; const t = b;
  const pend = b.cust ? B.customerBalances(D())[b.cust] || 0 : 0;
  const upi = s.upi && B.BILL_TYPES[b.type]?.ledger === 1 ? B.upiLink(s.upi, s.business, Math.max(0, pend) || b.total, b.no) : '';
  let qr = ''; if (upi) { const q = qrcode(0, 'M'); q.addData(upi); q.make(); qr = q.createSvgTag({ cellSize: 3, margin: 2, scalable: true }); }
  return `<div id="inv"><div class="hdr"><div style="display:flex;gap:10px;align-items:center"><img src="/logo.png" alt="" style="height:60px"><div><h1>${esc(s.business || 'LORAV')}</h1><div class="muted">${esc(s.address || '')}</div><div class="muted">${esc(s.phone || '')} ${esc(s.email || '')}</div>${s.gstin ? `<div><b>GSTIN:</b> ${esc(s.gstin)}</div>` : ''}</div></div>
  <div class="r"><b>${esc(b.type === 'invoice' && b.gst_bill === false ? 'Invoice' : B.BILL_TYPES[b.type]?.ta || '')}</b><div>No: <b>${esc(b.no)}</b></div><div>Date: ${esc(b.date.split('-').reverse().join('-'))}</div></div></div>
  <div><b>To:</b> ${esc(b.cust_name)}${c.address ? '<br>' + esc(c.address) : ''}${c.mobile ? '<br>📞 ' + esc(c.mobile) : ''}${c.gstin ? '<br>GSTIN: ' + esc(c.gstin) : ''}</div>
  <table style="margin-top:8px"><tr><th>#</th><th>Item</th><th>HSN</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">GST%</th><th class="r">Amount</th></tr>
  ${b.lines.map((l, i) => { const lc = B.lineCalc(b.gst_bill === false ? { ...l, gst: 0 } : l, b.inter, b.inclusive); return `<tr><td>${i + 1}</td><td>${esc(l.name)}${l.disc ? ` <span class="muted">(-${l.disc}%)</span>` : ''}</td><td>${esc(l.hsn || '')}</td><td class="r">${l.qty} ${esc(l.unit || '')}</td><td class="r">${f2(l.rate)}</td><td class="r">${b.gst_bill === false ? '-' : l.gst}</td><td class="r">${f2(lc.taxable)}</td></tr>`; }).join('')}</table>
  <table style="margin-top:6px;width:60%;margin-left:auto"><tr><td>Taxable</td><td class="r">${f2(t.taxable)}</td></tr>${t.igst ? `<tr><td>IGST</td><td class="r">${f2(t.igst)}</td></tr>` : t.cgst ? `<tr><td>CGST</td><td class="r">${f2(t.cgst)}</td></tr><tr><td>SGST</td><td class="r">${f2(t.sgst)}</td></tr>` : ''}<tr><td>Round off</td><td class="r">${f2(t.round)}</td></tr><tr><th>Total</th><th class="r">₹${f(t.total)}</th></tr></table>
  <div style="margin-top:6px"><b>${esc(B.inWords(t.total))}</b></div>${b.note ? `<div class="muted">${esc(b.note)}</div>` : ''}
  <div class="foot"><div>${s.bank_name ? `<div><b>Bank:</b> ${esc(s.bank_name)} • A/c ${esc(s.bank_ac || '')} • IFSC ${esc(s.bank_ifsc || '')}</div>` : ''}${s.upi ? `<div><b>UPI:</b> ${esc(s.upi)}</div>` : ''}${pend > 0 ? `<div>மொத்த பாக்கி: ₹${f(pend)}</div>` : ''}<div class="muted">${esc(s.terms || 'Goods once sold will not be taken back.')}</div></div>
  <div style="text-align:center">${qr ? `<div class="qr">${qr}</div><div class="muted">Scan & pay</div>` : ''}<div style="margin-top:18px">For ${esc(s.business || 'LORAV')}</div></div></div></div>`;
}
function showBill(id) {
  const b = D().bill.find((x) => x.id === id); if (!b) return;
  const p = money() ? B.billProfit(b, costs(), mode()) : null; const c = custOf(b.cust);
  sheet(`${b.no}`, `${invoiceHtml(b)}${p ? `<div class="small ${p.profit >= 0 ? 'pos' : 'neg'}" style="margin-top:8px">Profit ₹${f(p.profit)} (${p.pct}%)${p.missing ? ' • சில item-க்கு landed cost இல்லை' : ''}</div>` : ''}
  <div class="small muted" style="margin-top:6px">போட்டவர்: ${esc(b.created_by || '')}${b.updated_by && b.updated_by !== b.created_by ? ' • மாற்றியவர்: ' + esc(b.updated_by) : ''}</div>
  <div class="grid2" style="margin-top:10px"><button ${act(() => printInv(b))}>🖨️ Print / PDF</button><button ${act(() => shareInv(b, c))}>📲 WhatsApp</button>
  ${can('payment') && b.cust && B.BILL_TYPES[b.type]?.ledger === 1 ? `<button class="sec" ${act(() => paymentSheet(b.cust, b.id))}>💰 Payment</button>` : ''}
  ${b.type === 'challan' ? (() => { const left = B.dcStatus(D()).left[b.id] || {}; const rest = (b.lines || []).map((l) => ({ ...l, qty: left[l.item] || 0 })).filter((l, i, a) => l.qty > 0 && a.findIndex((x) => x.item === l.item) === i);
    return rest.length ? `<div class="alert yellow" style="grid-column:1/-1">🟡 Bill ஆகாதது: ${rest.map((l) => `${esc(l.name)} ${l.qty}`).join(', ')}</div>${can('bill') ? `<button style="grid-column:1/-1" ${act(() => { closeSheet(); newBill({ type: 'invoice', cust: c, lines: rest.map((l) => ({ ...l, rate: Number(l.rate) || (itemOf(l.item) && c ? B.rateFor(itemOf(l.item), c.type) : 0) })), dc: [b.id] }); location.hash = '#bill/new'; render(); })}>➡️ Bill ஆக்கு (stock மறுபடி குறையாது)</button>` : ''}` : '<div class="alert green" style="grid-column:1/-1">✅ முழுசா bill ஆயிடுச்சு</div>'; })() : ''}
  ${b.dc?.length ? `<div class="small muted" style="grid-column:1/-1">🚚 Challan: ${esc(b.dc.map((id) => D().bill.find((x) => x.id === id)?.no || '').join(', '))}</div>` : ''}
  ${['estimate', 'order'].includes(b.type) && can('bill') ? `<button class="sec" ${act(() => { closeSheet(); newBill({ type: 'invoice', cust: c, lines: b.lines }); location.hash = '#bill/new'; render(); })}>➡️ Bill-ஆ மாத்து</button>` : ''}
  ${can('bill') ? `<button class="sec" ${act(() => { closeSheet(); BILL = { ...b, gst: b.gst_bill !== false, paid: '0', mode: 'credit', editId: b.id }; location.hash = '#bill/edit'; render(); })}>✏️ மாற்று</button><button class="sec" ${act(() => delRec('bill', b.id))}>🗑️ Delete</button>` : ''}</div>`);
}
function printInv(b) { const pa = $('#printarea'); pa.innerHTML = invoiceHtml(b); document.body.classList.add('printing'); setTimeout(() => { window.print(); setTimeout(() => document.body.classList.remove('printing'), 500); }, 100); }
function shareInv(b, c) {
  const s = setting(); const pend = b.cust ? B.customerBalances(D())[b.cust] || 0 : 0;
  const text = `*${s.business || 'LORAV'}*\n${B.BILL_TYPES[b.type]?.ta} ${b.no} (${b.date})\n${b.lines.map((l) => `• ${l.name} × ${l.qty} @ ₹${l.rate}`).join('\n')}\n*மொத்தம்: ₹${f(b.total)}*${pend > 0 ? `\nமொத்த பாக்கி: ₹${f(pend)}` : ''}${s.upi ? `\nUPI: ${s.upi}` : ''}\nநன்றி 🙏`;
  const num = String(c?.mobile || '').replace(/\D/g, '').slice(-10);
  window.open(`https://wa.me/${num ? '91' + num : ''}?text=${encodeURIComponent(text)}`, '_blank');
}
// edit save: same editor, saves over the old bill (staff edits go to the admin)
async function saveBillAny() { if (BILL?.editId) { if (!BILL.date) throw new Error('Bill தேதி போடுங்க'); const t = billCalc(); const old = D().bill.find((x) => x.id === BILL.editId); const upd = { ...old, ...t, date: BILL.date, cust: BILL.cust, cust_name: custOf(BILL.cust)?.name || BILL.cust_name || old.cust_name, lines: BILL.lines.map((l) => ({ ...l, qty: Number(l.qty), rate: Number(l.rate), disc: Number(l.disc) || 0 })), note: BILL.note, inter: BILL.inter, type: BILL.type }; delete upd.byRate; await saveRec('bill', upd); BILL = null; location.hash = '#bill'; render(); return; } return saveBill(); }

// ---------- payments / receipts ----------
function paymentSheet(custId = '', billId = '') {
  const c = custOf(custId); const dues = c ? B.billDues(D(), c.id) : [];
  sheet('💰 பணம் வந்துச்சு', `${c ? `<div class="card"><div class="row"><b class="grow">${esc(c.name)}</b><span class="small">இப்போ பாக்கி <b>₹${f(B.customerBalances(D())[c.id] || 0)}</b></span></div></div>` : ''}${form([
    { k: 'cust', label: 'Customer', type: 'select', opts: [['', '— தேர்ந்தெடுங்க —'], ...D().customer.map((x) => [x.id, x.name])], val: custId, full: true },
    { k: 'date', label: '📅 பணம் வந்த தேதி', type: 'date', req: true, full: true },
    { k: 'amount', label: 'தொகை ₹', type: 'number', req: true, val: billId ? dues.find((d) => d.id === billId)?.due || '' : '' }, { k: 'mode', label: 'எப்படி', type: 'select', opts: ['cash', 'upi', 'bank', 'cheque'] },
    { k: 'ref', label: 'Cheque / UTR no' }, { k: 'note', label: 'Note', full: true }], async (d) => {
    if (!d.cust) throw new Error('Customer தேர்ந்தெடுங்க'); const amt = Number(d.amount); if (!(amt > 0)) throw new Error('தொகை');
    const same = B.samePay(D(), d.cust, amt, d.date); if (same.length && !confirm(`⚠️ இதே தொகை ஏற்கனவே இருக்கு:\n${same.map((x) => `${x.date} • ₹${f(x.amount)} • ${x.what}`).join('\n')}\n\nஇது வேற பணமா? வேற பணம்னா மட்டும் OK அழுத்துங்க.`)) return;
    const dl = B.billDues(D(), d.cust); let left = amt; const bills = [];
    if (billId) { const b = dl.find((x) => x.id === billId); if (b) { const u = Math.min(b.due, left); bills.push({ bill: b.id, amt: u }); left -= u; } }
    for (const b of dl) { if (left <= 0) break; if (b.id === billId) continue; const u = Math.min(b.due, left); bills.push({ bill: b.id, amt: u }); left -= u; }
    const no = await St.nextNo('RCT').catch(() => '');
    const id = St.newId(); await saveRec('payment', { id, no, date: d.date, cust: d.cust, amount: amt, mode: d.mode, ref: d.ref, note: d.note, bills, advance: left > 0 ? left : 0, dir: 'in' }, `✅ Receipt ${no}`);
    closeSheet(); showReceipt(id);
  }, '✅ Save + Receipt')}${dues.length ? `<h3>கட்டாத bills</h3>${dues.map((x) => `<div class="row small"><span class="grow">${esc(x.no)} • ${x.date} (${B.ageDays(x.date)} நாள்)</span><b>₹${f(x.due)}</b></div>`).join('')}` : ''}`);
}
// every correction keeps what it was before, who changed it and when; the admin gets an alert
const withLog = (old, obj) => ({ ...obj, log: [...(old.log || []), { at: new Date().toISOString(), by: me().name, was: { date: old.date, amount: old.amount, type: old.type || '', mode: old.mode || '' } }].slice(-20) });
const logHtml = (x) => (x?.log?.length ? `<h3>முன்னாடி என்ன இருந்துச்சு</h3>${[...x.log].reverse().map((l) => `<div class="small muted">${new Date(l.at).toLocaleString('en-IN')} • ${esc(l.by)} மாத்தினார் • அப்போ ₹${f(l.was.amount)} (${esc(l.was.date)})</div>`).join('')}` : '');
async function fixSave(kind, old, obj, who) {
  const r = await saveRec(kind, withLog(old, obj), '✅ திருத்தியாச்சு');
  if (!r.approval) alertAdmins('✏️ பாக்கி திருத்தம்', `${me().name}: ${who} — ₹${f(old.amount)} (${old.date}) → ₹${f(obj.amount)} (${obj.date})`).catch(() => {});
  closeSheet(); render();
}
function payEdit(p) {
  sheet('✏️ வந்த பணத்தை திருத்து', `<div class="card"><b>${esc(custOf(p.cust)?.name || '')}</b> <span class="muted small">${esc(p.no || '')}</span></div>${form([{ k: 'amount', label: 'சரியான தொகை ₹', type: 'number', val: p.amount, req: true }, { k: 'date', label: 'பணம் வந்த தேதி', type: 'date', val: p.date, req: true }, { k: 'mode', label: 'எப்படி', type: 'select', opts: ['cash', 'upi', 'bank', 'cheque'], val: p.mode }, { k: 'ref', label: 'Cheque / UTR no', val: p.ref }, { k: 'note', label: 'Note', val: p.note, full: true }], async (d) => {
    const amt = Number(d.amount); if (!(amt > 0)) throw new Error('தொகை'); let left = amt; const bills = [];
    const dl = B.billDues({ ...D(), payment: D().payment.filter((x) => x.id !== p.id) }, p.cust); const first = (p.bills || []).map((b) => b.bill); dl.sort((a, b) => first.includes(b.id) - first.includes(a.id));
    for (const b of dl) { if (left <= 0) break; const u = Math.min(b.due, left); bills.push({ bill: b.id, amt: u }); left -= u; }
    await fixSave('payment', p, { ...p, amount: amt, date: d.date, mode: d.mode, ref: d.ref, note: d.note, bills, advance: Math.max(0, B.r2(left)) }, custOf(p.cust)?.name || '');
  }, '✅ திருத்து')}${logHtml(p)}`);
}
// one old-book bill / receipt of a party: correct it, or add one that was missed
function oldEntrySheet(h, party, side = 'customer') {
  const T = side === 'customer' ? [['sale', 'Bill (நாம குடுத்த சரக்கு)'], ['receipt', 'பணம் வந்தது']] : [['purchase', 'Bill (நாம வாங்கினது)'], ['paid', 'பணம் கொடுத்தது']];
  sheet(h ? '✏️ பழைய entry-ஐ திருத்து' : '➕ விட்டுப்போன பழைய bill', `<div class="card"><b>${esc(party)}</b></div>${form([{ k: 'type', label: 'என்ன', type: 'select', opts: T, val: h?.type || T[0][0], full: true }, { k: 'amount', label: 'தொகை ₹', type: 'number', val: h?.amount, req: true }, { k: 'date', label: 'தேதி', type: 'date', val: h?.date, req: true }, { k: 'note', label: 'Note (bill no)', val: h?.note, full: true }], async (d) => {
    const amt = Number(d.amount); if (!(amt > 0)) throw new Error('தொகை'); const obj = { ...(h || { party, cat: '' }), type: d.type, amount: amt, date: d.date, note: d.note || '' };
    if (h) return fixSave('hist', h, obj, party);
    if (!confirm(`${party}\n${T.find(([k]) => k === d.type)[1]} ₹${f(amt)} (${d.date}) — சேர்க்கவா?`)) return;
    const r = await saveRec('hist', obj); if (!r.approval) alertAdmins('➕ பழைய entry', `${me().name}: ${party} — ₹${f(amt)} (${d.date})`).catch(() => {}); closeSheet(); render();
  }, h ? '✅ திருத்து' : '✅ சேர்')}${h ? `<button class="sec" style="width:100%;margin-top:8px" ${act(() => delRec('hist', h.id))}>🗑️ இது தப்பான entry — delete</button>${isAdmin(R()) ? '' : '<div class="small muted">Delete பண்ண Admin approval வேணும்.</div>'}${logHtml(h)}` : ''}`);
}
const openCredit = (x) => (x.kind === 'payment' ? showReceipt(x.id) : oldEntrySheet(D().hist.find((h) => h.id === x.id), D().hist.find((h) => h.id === x.id)?.party || ''));
function problemBox(id) {
  const l = B.partyProblems(D())[id] || []; if (!l.length) return '';
  const row = (x) => `<div class="row small" ${act(() => openCredit(x))}><span class="grow">${x.date} • ${esc(x.what)}</span><b>₹${f(x.amount)}</b><span>✏️</span></div>`;
  return `<h3>⚠️ இங்க தப்பு இருக்கலாம் (${l.length})</h3>${l.map((p) => (p.k === 'over' ? `<div class="alert yellow">Bill-ஐ விட ₹${f(p.amount)} அதிகமா பணம் வந்ததா காட்டுது. ஒரு bill விட்டுப்போயிருக்கலாம், இல்ல பணம் ரெண்டு தடவை போட்டிருக்கலாம், இல்ல advance-ஆ இருக்கலாம்.</div>`
    : `<div class="alert yellow">ஒரே தொகை, பக்கத்து தேதி — ஒரே பணம் ரெண்டு தடவை போட்டாச்சா? தப்பானதை அழுத்தி delete பண்ணுங்க.${row(p.a)}${row(p.b)}<button class="sec small" style="margin-top:6px" ${act(async () => { for (const x of [p.a, p.b]) { const o = D()[x.kind].find((y) => y.id === x.id); if (o && !o.nodup) await St.save(x.kind, { ...o, nodup: true }); } toast('✅ சரி'); render(); })}>ரெண்டும் வேற வேற பணம் தான்</button></div>`)).join('')}`;
}
function chkBox(c, bal) {
  if (!money()) return ''; const k = c.chk; const ok = k && Math.abs(k.bal - bal) < 1;
  return `<div class="card"><div class="small">${ok ? `✅ <b>சரிபார்த்தாச்சு</b> — ${esc(k.by)}, ${esc(k.at)}` : k ? `🔎 ${esc(k.by)} ${esc(k.at)} அன்னைக்கு பார்த்தப்போ பாக்கி ₹${f(k.bal)}; அப்புறம் மாறியிருக்கு` : '🔎 இந்த party-ஐ இன்னும் சரிபார்க்கல'}</div>${ok || !can('customer') ? '' : `<button class="sec" style="width:100%;margin-top:8px" ${act(async () => { if (!confirm(`${c.name}\nபாக்கி ₹${f(bal)} சரி தானா? Bill book, receipt book-ஓட பார்த்துட்டீங்களா?`)) return; await saveRec('customer', { ...c, chk: { at: B.today(), by: me().name, bal } }, '✅ சரிபார்த்தாச்சு'); render(); })}>✅ பாக்கி ₹${f(bal)} சரி — பார்த்துட்டேன்</button>`}</div>`;
}
function showReceipt(id) {
  const p = D().payment.find((x) => x.id === id); if (!p) return; const c = custOf(p.cust) || {}; const s = setting();
  const pend = B.customerBalances(D())[p.cust] || 0; const billNos = (p.bills || []).map((b) => D().bill.find((x) => x.id === b.bill)?.no).filter(Boolean);
  const kind = (p.bills || []).length ? ((p.bills || []).every((b) => B.billDues(D(), p.cust).every((d) => d.id !== b.bill)) ? 'FULL' : 'PART') : 'ADV';
  const html = `<div id="inv"><div class="hdr"><div style="display:flex;gap:10px;align-items:center"><img src="/logo.png" alt="" style="height:60px"><div><h1>${esc(s.business || 'LORAV')}</h1><div class="muted">${esc(s.address || '')}</div>${s.gstin ? `<div>GSTIN: ${esc(s.gstin)}</div>` : ''}</div><div class="r"><b>MONEY RECEIPT</b><div>No: <b>${esc(p.no)}</b></div><div>Date: ${esc(p.date.split('-').reverse().join('-'))}</div></div></div>
  <p>Received with thanks from <b>${esc(c.name || '')}</b></p><p>a sum of <b>${esc(B.inWords(p.amount))}</b></p><p>Pending Amount: <b>${pend > 0 ? esc(B.inWords(pend)) + ` (₹${f(pend)})` : 'Nil'}</b></p>
  <p>against <b>${kind}</b> Payment of Bill No. <b>${esc(billNos.join(', ') || '-')}</b> • by ${esc(p.mode)}${p.ref ? ' (' + esc(p.ref) + ')' : ''}</p>
  <div class="foot"><div style="font-size:22px;border:2px solid #0b4f3f;padding:4px 12px">Rs. ${f(p.amount)}/-</div><div>For ${esc(s.business || 'LORAV')}</div></div></div>`;
  sheet('🧾 Receipt', `${html}<div class="grid2" style="margin-top:10px"><button ${act(() => { const pa = $('#printarea'); pa.innerHTML = html; document.body.classList.add('printing'); setTimeout(() => { window.print(); setTimeout(() => document.body.classList.remove('printing'), 500); }, 100); })}>🖨️ Print</button><button ${act(() => { const num = String(c.mobile || '').replace(/\D/g, '').slice(-10); window.open(`https://wa.me/${num ? '91' + num : ''}?text=${encodeURIComponent(`*${s.business || 'LORAV'}* — Receipt ${p.no}\nReceived with thanks ₹${f(p.amount)} (${p.mode}) on ${p.date}.\nPending: ₹${f(Math.max(0, pend))}\nநன்றி 🙏`)}`, '_blank'); })}>📲 WhatsApp</button>${can('payment') ? `<button class="sec" ${act(() => payEdit(p))}>✏️ திருத்து</button>` : ''}</div>${can('payment') ? `<button class="sec" style="width:100%;margin-top:8px" ${act(() => delRec('payment', p.id))}>🗑️ Delete receipt</button>` : ''}${logHtml(p)}`);
}

// ---------- STOCK ----------
const itemRows = () => { const st = B.stockOf(D()); const q = (Q.item || '').toLowerCase(); const cs = costs(); return D().item.filter((i) => !q || [i.name, i.hsn, i.barcode, i.cat].some((x) => String(x || '').toLowerCase().includes(q))).sort((a, b) => a.name.localeCompare(b.name)).map((i) => `<div class="row" ${act(() => itemSheet(i))}><div class="grow"><div class="t">${esc(i.name)}</div><div class="muted small">${prices() ? `₹${f(B.rateFor(i, 'retail'))} retail • ₹${f(B.rateFor(i, 'dealer'))} dealer` : esc(i.cat || '')}${money() && cs[i.id] ? ` • landed ₹${f2(cs[i.id])}` : ''}</div></div><b class="${Number(i.min) > 0 && (st[i.id] || 0) <= Number(i.min) ? 'neg' : ''}">${f(st[i.id] || 0)}</b><span class="muted small">${esc(i.unit || 'pcs')}</span></div>`).join('') || '<div class="muted">Item இல்லை</div>'; };
// same item name more than once (e.g. an import tapped twice): keep one, remove the unused copies after the owner ticks them
function dupGroups() { const m = new Map(); for (const it of D().item) { const k = normName(it.name); if (!m.has(k)) m.set(k, []); m.get(k).push(it); } return [...m.values()].filter((g) => g.length > 1); }
function usedItemIds() {
  const u = new Set(); const d = D(); for (const b of [...d.bill, ...(d.purchase || [])]) for (const l of b.lines || []) if (l.item) u.add(l.item);
  for (const k of ['stockmove', 'stockcount', 'itemcost']) for (const r of d[k] || []) if (r.item) u.add(r.item);
  for (const it of d.item) if (Number(it.opening) || (it.aliases || []).length) u.add(it.id); return u;
}
function dupSheet() {
  const used = usedItemIds(); const rows = [];
  const html = dupGroups().map((g) => { const keep = g.find((x) => used.has(x.id)) || g[0];
    return `<div class="line"><b>${esc(g[0].name)}</b> <span class="small muted">× ${g.length}</span>${g.filter((x) => x.id !== keep.id).map((x) => { const k = rows.push(x) - 1; return used.has(x.id) ? `<div class="small muted">• ஒரு copy bill / purchase / stock-ல use ஆகியிருக்கு — நீக்க முடியாது</div>` : `<label class="row small" style="gap:8px"><input type="checkbox" class="dpck" data-k="${k}"><span class="grow">இந்த copy நீக்கு</span></label>`; }).join('')}<div class="small pos">✅ ஒன்னு வெச்சுக்கும்</div></div>`; }).join('');
  sheet('🧹 Duplicate items', `<p class="small muted">ஒவ்வொரு பெயருக்கும் ஒன்னு வெச்சுக்கும். நீக்க வேண்டியதை ✔ tick பண்ணுங்க.</p>${tickBar('dpck')}${html}
  <button style="width:100%;margin-top:8px" ${act(async () => { const ids = ticked('dpck').map((k) => rows[k].id); if (!ids.length) throw new Error('ஒன்னையாவது ✔ tick பண்ணுங்க'); await St.removeMany('item', ids); closeSheet(); toast(`✅ ${ids.length} duplicate நீக்கியாச்சு`); render(); })}>🗑️ Tick பண்ணின <span class="dpck-n">0</span> நீக்கு</button>`);
}
function stockPage() {
  return `<div class="grid2" style="margin-bottom:10px">${can('item') ? `<button ${act(() => itemSheet(null))}>➕ புது Item</button>` : ''}${can('stockmove') ? `<button class="sec" ${act(() => stockSheet())}>📦 Stock உள்ள / வெளிய</button>` : ''}${can('stockcount') ? `<button class="sec" ${act(() => countSheet())}>🔢 Stock எண்ணி போடு</button>` : ''}${can('item') ? `<button class="sec" ${act(() => importPick('item'))}>📥 Excel / PDF import</button>` : ''}<button class="sec" ${act(labelsSheet)}>🏷️ QR labels</button></div>
  ${money() && noCostItems().length ? `<div class="alert yellow" ${act(noCostSheet)} style="margin-bottom:8px">🟡 ${noCostItems().length} items-க்கு landed cost இல்லை — அந்த sale-க்கு profit கணக்காகாது. 👉 பார்</div>` : ''}
  ${can('item') && unitBad().length ? `<div class="alert yellow" ${act(unitFixSheet)} style="margin-bottom:8px">🟡 ${unitBad().length} items-ல stock எண்ணிக்கை "Unit"-ல போயிருக்கு (உதா: "${esc(unitBad()[0].unit)}") — அதனால stock மைனஸ்-ஆ தெரியுது. 👉 சரி பண்ணு</div>` : ''}
  ${can('item') && dupGroups().length ? `<div class="alert yellow" ${act(dupSheet)} style="margin-bottom:8px">🟡 ${dupGroups().reduce((n, g) => n + g.length - 1, 0)} items ஒரே பெயர்ல திரும்ப திரும்ப இருக்கு — <b>🧹 சரி பண்ணு</b></div>` : ''}
  <input id="itemq" type="search" placeholder="🔍 item / HSN / barcode" value="${esc(Q.item || '')}" style="margin-bottom:8px"><div class="card" id="itemlist2">${itemRows()}</div>
  ${D().stockcount.length && (isAdmin(R()) || isCoAdmin(R())) ? `<h2>🔢 Stock count (கவனிக்க)</h2><div class="card">${D().stockcount.filter((c) => !c.applied).map((c) => { const st = B.stockOf(D()); const it = itemOf(c.item); const diff = Number(c.qty) - (st[c.item] || 0); return `<div class="row"><span class="grow">${esc(it?.name || '?')} • எண்ணினது ${c.qty} • app ${f(st[c.item] || 0)} <span class="${diff ? 'neg' : 'pos'}">(${diff > 0 ? '+' : ''}${f(diff)})</span><div class="muted small">${esc(c.created_by || '')} • ${c.date}</div></span>${diff && isAdmin(R()) ? `<button class="sec" ${act(async () => { await saveRec('stockmove', { date: B.today(), item: c.item, qty: diff, why: 'count', note: 'Stock count adjust' }); await saveRec('stockcount', { ...c, applied: true }); render(); })}>Apply</button>` : ''}</div>`; }).join('') || '<div class="muted">எல்லாம் சரி</div>'}</div>` : ''}`;
}
function aliasBlock(i) {
  const al = i.aliases || []; const ed = can('item');
  return `<h3>🏭 Supplier பெயர்கள் (${al.length})</h3><p class="small muted">Supplier bill-ல இந்த பெயர்கள்ல எது வந்தாலும் "${esc(i.name)}"-ஆவே எடுக்கும்.</p><div class="card">${al.map((a, k) => `<div class="row small"><span class="grow">${esc(a.n)}${a.sup ? ` <span class="muted">• ${esc(a.sup)}</span>` : ''}</span>${ed ? `<button class="sec" style="padding:2px 10px" ${act(async () => { await saveRec('item', { ...i, aliases: al.filter((_, x) => x !== k) }, '✅ நீக்கியாச்சு'); itemSheet(D().item.find((x) => x.id === i.id)); })}>✕</button>` : ''}</div>`).join('') || '<div class="muted small">இன்னும் இல்லை — supplier PDF போடும்போது தானா சேரும்.</div>'}
  ${ed ? `<div style="display:flex;gap:6px;margin-top:8px"><input id="aln" placeholder="Supplier பெயர் (உதா: 9W GAMMA)" style="flex:2"><input id="als" list="alsup" placeholder="Supplier" style="flex:1"><datalist id="alsup">${D().supplier.map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist><button ${act(async () => { const n = $('#aln').value.trim(); if (!n) throw new Error('பெயர் போடுங்க'); const other = aliasItem(n, D().item.filter((x) => x.id !== i.id)); if (other && normName(other.name) !== normName(n)) throw new Error(`இந்த பெயர் ஏற்கனவே "${other.name}"-க்கு இருக்கு`); const nx = addAlias(i, n, $('#als').value); if (!nx) throw new Error('ஏற்கனவே இருக்கு'); await saveRec('item', nx, '✅ சேர்த்தாச்சு'); itemSheet(D().item.find((x) => x.id === i.id)); })}>➕</button></div>` : ''}</div>`;
}
function itemSheet(i) {
  const cs = costs(); const st = B.stockOf(D());
  const ro = !can('item');
  sheet(i ? i.name : '➕ புது Item', `${i ? `<div class="stat" style="margin-bottom:8px"><div class="l">Stock</div><div class="v">${f(st[i.id] || 0)} ${esc(i.unit || 'pcs')}</div>${money() ? `<div class="small">Landed cost ₹${f2(cs[i.id] || 0)}</div>` : ''}</div>` : ''}
  ${ro ? '' : form([{ k: 'name', label: 'பெயர் (உதா: 9W LED Bulb)', val: i?.name, req: true, full: true }, { k: 'cat', label: 'வகை', val: i?.cat, ph: 'Bulb / Tube / Flood' }, { k: 'unit', label: 'Unit', val: i?.unit || 'pcs' },
    { k: 'hsn', label: 'HSN', val: i?.hsn || '8539' }, { k: 'gst', label: 'GST %', type: 'number', val: i?.gst ?? 18 },
    ...(prices() ? [{ k: 'mrp', label: 'MRP ₹', type: 'number', val: i?.mrp }, { k: 'retail', label: 'Retail rate ₹', type: 'number', val: i?.rate?.retail }, { k: 'dealer', label: 'Dealer rate ₹', type: 'number', val: i?.rate?.dealer }, { k: 'electrician', label: 'Electrician rate ₹', type: 'number', val: i?.rate?.electrician }] : []),
    { k: 'min', label: 'Minimum stock (alert)', type: 'number', val: i?.min }, { k: 'barcode', label: 'Barcode', val: i?.barcode }, ...(i ? [] : [{ k: 'opening', label: 'இப்போ இருக்கிற stock', type: 'number' }]),
    ...(money() ? [{ k: 'cost', label: 'Landed cost ₹ (தெரிஞ்சா)', type: 'number', val: cs[i?.id] || '' }] : [])], async (d) => {
    const it = { ...(i || {}), name: d.name.trim(), cat: d.cat, unit: d.unit || 'pcs', hsn: d.hsn, gst: Number(d.gst) || 0, min: Number(d.min) || 0, barcode: d.barcode };
    if (prices()) { it.mrp = Number(d.mrp) || 0; it.rate = { retail: Number(d.retail) || 0, dealer: Number(d.dealer) || 0, electrician: Number(d.electrician) || 0 }; }
    if (!i) it.opening = Number(d.opening) || 0; const id = i?.id || St.newId();
    await saveRec('item', { ...it, id });
    if (money() && d.cost !== '' && Number(d.cost) !== cs[id]) await saveRec('itemcost', { id: 'cost-' + id, item: id, cost: Number(d.cost), date: B.today(), how: 'manual' });
    closeSheet(); render();
  })}${i ? aliasBlock(i) : ''}${i && can('item') ? `<button class="sec" style="width:100%;margin-top:8px" ${act(() => delRec('item', i.id))}>🗑️ Delete</button>` : ''}`);
}
function stockSheet() {
  sheet('📦 Stock உள்ள / வெளிய', form([{ k: 'item', label: 'Item', type: 'select', opts: D().item.map((i) => [i.id, i.name]), full: true }, { k: 'dir', label: 'என்ன', type: 'select', opts: [['in', '➕ உள்ள வந்தது'], ['out', '➖ வெளிய போனது'], ['damage', '💥 Damage'], ['warranty', '🔁 Warranty return (customer-கிட்ட இருந்து)'], ['replace', '📤 Supplier-க்கு replacement அனுப்பினது']] },
    { k: 'qty', label: 'Qty', type: 'number', req: true }, { k: 'date', label: 'தேதி', type: 'date' }, { k: 'note', label: 'Note', full: true }], async (d) => {
    const q = Math.abs(Number(d.qty)); if (!q) throw new Error('Qty'); const sign = d.dir === 'in' ? 1 : d.dir === 'warranty' ? 0 : -1;
    await saveRec('stockmove', { date: d.date, item: d.item, qty: sign * q, why: d.dir, note: d.note, track_qty: d.dir === 'warranty' ? q : undefined }); closeSheet(); render();
  }));
}
function countSheet() {
  sheet('🔢 Godown-ல எண்ணினது', `<p class="small muted">எண்ணின qty போடுங்க. வித்தியாசம் இருந்தா Admin approve பண்ணதும் stock மாறும்.</p>${form([{ k: 'item', label: 'Item', type: 'select', opts: D().item.map((i) => [i.id, i.name]), full: true }, { k: 'qty', label: 'எண்ணின qty', type: 'number', req: true }, { k: 'date', label: 'தேதி', type: 'date' }], async (d) => { await saveRec('stockcount', { item: d.item, qty: Number(d.qty), date: d.date }); closeSheet(); render(); })}`);
}

// ---------- PARTY (customers) ----------
const partyRows = () => { const bal = B.customerBalances(D()); const bad = money() ? B.partyProblems(D()) : {}; const mark = (c) => (!money() ? '' : (bad[c.id] ? ' ⚠️' : '') + (c.chk && Math.abs(c.chk.bal - (bal[c.id] || 0)) < 1 ? ' ✅' : '')); const q = (Q.party || '').toLowerCase(); return D().customer.filter((c) => !q || [c.name, c.mobile, c.area, c.gstin].some((x) => String(x || '').toLowerCase().includes(q))).sort((a, b) => (bal[b.id] || 0) - (bal[a.id] || 0)).map((c) => `<a class="row" style="color:inherit;text-decoration:none" href="#party/${c.id}"><div class="grow"><div class="t">${esc(c.name)}${mark(c)}</div><div class="muted small">${esc(B.CUST_TYPES[c.type] || '')} ${esc(c.mobile || '')} ${esc(c.area || '')}</div></div><b class="${(bal[c.id] || 0) > 0 ? 'neg' : ''}">₹${f(bal[c.id] || 0)}</b></a>`).join('') || '<div class="muted">இல்லை</div>'; };
function partyPage() {
  const id = location.hash.split('/')[1]; if (id) return customerView(id);
  return `${can('customer') ? `<div class="grid2" style="margin-bottom:10px"><button ${act(() => customerSheet(null))}>➕ புது Customer</button><button class="sec" ${act(() => importPick('customer'))}>📥 Excel / PDF import</button></div>` : ''}${isAdmin(R()) && custDupGroups().length ? `<div class="alert yellow" ${act(custMergeSheet)} style="margin-bottom:8px">👯 ${custDupGroups().length} customer ஒரே பெயர்ல ரெண்டு தடவை இருக்கு — பாக்கி பிரிஞ்சு தெரியுது. <b>👉 ஒன்னா சேர்</b></div>` : ''}${money() ? histPartyBanner() : ''}${money() && !boss() ? histDupBanner() : ''}${money() ? '<div class="small muted" style="margin-bottom:8px">⚠️ தப்பு இருக்கலாம் • ✅ சரிபார்த்தாச்சு. பெயரை அழுத்தி உள்ள போய் பணம் சேர்க்கலாம், திருத்தலாம்.</div>' : ''}<input id="partyq" type="search" placeholder="🔍 பெயர் / mobile / area" value="${esc(Q.party || '')}" style="margin-bottom:8px"><div class="card" id="partylist">${partyRows()}</div>`;
}
// the same shop added twice (e.g. once as Dealer, once as Wholesale): merge into one — bills, payments and opening move to the one kept
function custDupGroups() {
  const cs = D().customer; const used = new Set(); const out = [];
  for (const c of cs) { if (used.has(c.id)) continue; const g = cs.filter((x) => !used.has(x.id) && (x.id === c.id || B.sameName(x.name, c.name))); if (g.length > 1) { g.forEach((x) => used.add(x.id)); out.push(g); } }
  return out;
}
function custMergeSheet() {
  const gs = custDupGroups(); if (!gs.length) { closeSheet(); toast('✅ Duplicate customer இல்லை'); render(); return; }
  const bal = B.customerBalances(D()); const cnt = (id) => D().bill.filter((b) => b.cust === id).length + D().payment.filter((p) => p.cust === id).length;
  sheet('👯 ஒரே customer ரெண்டு தடவை', `<p class="small muted">ஒவ்வொரு group-லயும் வெச்சுக்க வேண்டியதை ◉ தேர்ந்தெடுங்க. ✔ tick பண்ணின group மட்டும் ஒன்னா சேரும் — மத்தவங்களோட bills, payments, opening எல்லாம் அதுக்கு போகும், அப்புறம் அந்த copy நீங்கும்.</p>${tickBar('cmck')}
  ${gs.map((g, k) => `<div class="card"><label class="row small" style="gap:8px"><input type="checkbox" class="cmck" data-k="${k}"><b class="grow">ஒன்னா சேர் (${g.length})</b></label>${g.map((c, i) => `<label class="row small" style="gap:8px"><input type="radio" name="keep${k}" value="${c.id}" ${i === 0 ? 'checked' : ''}><span class="grow">${esc(c.name)} <span class="muted">• ${esc(B.CUST_TYPES?.[c.type] || c.type || '')} • ${cnt(c.id)} entry${c.mobile ? ' • ' + esc(c.mobile) : ''}</span></span><b>₹${f(bal[c.id] || 0)}</b></label>`).join('')}</div>`).join('')}
  <button style="width:100%;margin-top:8px" ${act(async () => { const pick = ticked('cmck'); if (!pick.length) throw new Error('ஒன்னையாவது ✔ tick பண்ணுங்க'); let n = 0;
    for (const k of pick) { const g = gs[k]; const keepId = document.querySelector(`input[name=keep${k}]:checked`)?.value || g[0].id; const keep = g.find((c) => c.id === keepId); const others = g.filter((c) => c.id !== keepId);
      for (const o of others) {
        for (const b of D().bill.filter((x) => x.cust === o.id)) await St.save('bill', { ...b, cust: keep.id });
        for (const p of D().payment.filter((x) => x.cust === o.id)) await St.save('payment', { ...p, cust: keep.id });
      }
      const merged = { ...keep, opening: g.reduce((a, c) => a + (Number(c.opening) || 0), 0), mobile: keep.mobile || others.find((o) => o.mobile)?.mobile || '', gstin: keep.gstin || others.find((o) => o.gstin)?.gstin || '' };
      await St.save('customer', merged); await St.removeMany('customer', others.map((o) => o.id)); n++; }
    closeSheet(); toast(`✅ ${n} group ஒன்னா சேர்ந்தது`); render(); })}>✅ Tick பண்ணினதை ஒன்னா சேர் (<span class="cmck-n">0</span>)</button>`);
}
function customerView(id) {
  const c = custOf(id); if (!c) return '<div class="muted">இல்லை</div>';
  const led = B.ledger(D(), id); const dues = B.billDues(D(), id); const ag = B.ageing(dues); const bal = led.length ? led.at(-1).bal : 0; const s = setting();
  let prof = ''; if (money()) { const bs = D().bill.filter((b) => b.cust === id && (B.BILL_TYPES[b.type]?.ledger === 1 || b.type === 'return')); const x = bs.reduce((a, b) => { const p = B.billProfit(b, costs(), mode()); return { sale: a.sale + p.sale, profit: a.profit + p.profit }; }, { sale: 0, profit: 0 }); prof = `<div class="stat"><div class="l">இவங்ககிட்ட profit</div><div class="v pos">₹${f(x.profit)} <span class="small">${x.sale ? B.r2(x.profit / x.sale * 100) : 0}%</span></div></div>`; }
  const remind = () => { const num = String(c.mobile || '').replace(/\D/g, '').slice(-10); const upi = B.upiLink(s.upi, s.business, bal, 'Balance'); window.open(`https://wa.me/${num ? '91' + num : ''}?text=${encodeURIComponent(`வணக்கம் ${c.name} 🙏\n*${s.business || 'LORAV'}* — பாக்கி நினைவூட்டல்\n${dues.map((d) => `• ${d.no} (${d.date}) ₹${f(d.due)}`).join('\n')}\n*மொத்தம்: ₹${f(bal)}*${s.upi ? `\nUPI: ${s.upi}${upi ? '\n' + upi : ''}` : ''}\nநன்றி`)}`, '_blank'); };
  return `<a href="#party" class="small">← Party</a><h2>${esc(c.name)}</h2><div class="muted small">${esc(B.CUST_TYPES[c.type] || '')} • ${esc(c.mobile || '')} ${c.gstin ? '• ' + esc(c.gstin) : ''}${c.limit ? ` • limit ₹${f(c.limit)} / ${c.days || 0} நாள்` : ''}</div>
  <div class="grid2" style="margin:10px 0"><div class="stat"><div class="l">பாக்கி</div><div class="v ${bal > 0 ? 'neg' : 'pos'}">₹${f(bal)}</div></div>${prof}<div class="stat"><div class="l">மொத்த bill</div><div class="v">₹${f(led.reduce((a, x) => a + (Number(x.dr) || 0), 0))}</div></div><div class="stat"><div class="l">வந்தது (return சேர்த்து)</div><div class="v">₹${f(led.reduce((a, x) => a + (Number(x.cr) || 0), 0))}</div></div></div>
  ${can('payment') ? `<button style="width:100%;margin-bottom:8px" ${act(() => paymentSheet(id))}>💰 பணம் வந்துச்சு — சேர்</button>` : ''}
  <div class="grid2">${can('hist') ? `<button class="sec" ${act(() => oldEntrySheet(null, c.name))}>➕ விட்டுப்போன பழைய bill</button>` : ''}${can('bill') ? `<button ${act(() => { newBill({ cust: c }); location.hash = '#bill/new'; })}>🧾 Bill</button>` : ''}${bal > 0 ? `<button class="sec" ${act(remind)}>📲 Reminder</button>` : ''}${can('customer') ? `<button class="sec" ${act(() => customerSheet(c))}>✏️ மாற்று</button>` : ''}</div>
  ${(() => { const st = B.dcStatus(D()); const op = B.dcOpen(D(), id, st); return op.length ? `<h3>🚚 Bill ஆகாத challans (${op.length})</h3><div class="card">${op.map((d) => `<div class="row small" ${act(() => showBill(d.id))}><span class="grow">${esc(d.no)} • ${d.date}</span><span>${Object.entries(st.left[d.id]).filter(([, q]) => q > 0).map(([it, q]) => `${esc(itemOf(it)?.name || '')} ${q}`).join(', ')}</span></div>`).join('')}</div>` : ''; })()}
  ${dues.length ? `<h3>கட்டாத bills</h3><div class="card">${Object.entries(ag).map(([k, v]) => `<span class="pill ${k === '90+' && v ? 'bad' : k === '61-90' && v ? 'warn' : ''}">${k}: ₹${f(v)}</span> `).join('')}${dues.map((d) => `<div class="row small" ${act(() => showBill(d.id))}><span class="grow">${esc(d.no)} • ${d.date} (${B.ageDays(d.date)} நாள்)</span><b>₹${f(d.due)}</b></div>`).join('')}</div>` : ''}
  ${money() ? problemBox(id) : ''}${chkBox(c, bal)}
  <h3>Ledger — எல்லா bill, பணம்</h3><div class="small muted">தப்பா இருக்குற வரியை அழுத்தினா திருத்தலாம்.</div><div class="card"><table><tr><th>தேதி</th><th>விவரம்</th><th>Bill</th><th>வந்தது</th><th>மீதி</th></tr>${led.map((r) => `<tr ${r.hist ? (can('hist') ? act(() => oldEntrySheet(D().hist.find((h) => h.id === r.hist), c.name)) : '') : r.ref ? act(() => (D().bill.some((b) => b.id === r.ref) ? showBill(r.ref) : showReceipt(r.ref))) : ''}><td>${r.date}</td><td>${esc(r.what)}</td><td>${r.dr ? f(r.dr) : ''}</td><td>${r.cr ? f(r.cr) : ''}</td><td>${f(r.bal)}</td></tr>`).join('')}</table></div>`;
}
// a party can go only when nothing points to it (bills, payments, purchases) — otherwise the ledger would break
async function delParty(kind, x) {
  const used = kind === 'customer' ? D().bill.filter((b) => b.cust === x.id).length + D().payment.filter((p) => p.cust === x.id).length : D().purchase.filter((p) => p.supplier === x.id).length + D().suppay.filter((p) => p.supplier === x.id).length;
  if (used) throw new Error(`${x.name}-க்கு ${used} bill / payment இருக்கு — முதல்ல அவற்றை delete பண்ணுங்க, அப்புறம் தான் party-ஐ நீக்க முடியும்`);
  if (!confirm(`${x.name} — delete பண்ணவா?`)) return;
  const r = await St.remove(kind, x.id); closeSheet(); toast(r.approval ? '✋ Admin approval-க்கு அனுப்பியாச்சு' : '🗑️ Delete ஆச்சு');
  if (kind === 'customer' && location.hash.startsWith('#party/')) location.hash = '#party'; else render();
}
function customerSheet(c, after) {
  sheet(c ? '✏️ ' + c.name : '➕ புது Customer', form([{ k: 'name', label: 'கடை / பெயர்', val: c?.name, req: true, full: true }, { k: 'mobile', label: 'Mobile', val: c?.mobile, type: 'tel' }, { k: 'type', label: 'வகை', type: 'select', opts: Object.entries(B.CUST_TYPES), val: c?.type || 'dealer' },
    { k: 'gstin', label: 'GSTIN', val: c?.gstin }, { k: 'state_code', label: 'State code (TN = 33)', val: c?.state_code || '33' }, { k: 'area', label: 'Area / route', val: c?.area }, { k: 'address', label: 'Address', val: c?.address, full: true },
    { k: 'limit', label: 'Credit limit ₹', type: 'number', val: c?.limit }, { k: 'days', label: 'Credit நாள்', type: 'number', val: c?.days }, ...(c ? [] : [{ k: 'opening', label: 'பழைய பாக்கி ₹', type: 'number' }])], async (d) => {
    const id = c?.id || St.newId(); const gstin = String(d.gstin || '').toUpperCase().trim();
    const obj = { ...(c || {}), id, name: d.name.trim(), mobile: d.mobile, type: d.type, gstin, state_code: gstin ? gstin.slice(0, 2) : d.state_code, area: d.area, address: d.address, limit: Number(d.limit) || 0, days: Number(d.days) || 0 };
    if (!c) obj.opening = Number(d.opening) || 0;
    await saveRec('customer', obj); closeSheet(); if (after) after(obj); else render();
  }) + (c && can('customer') ? `<button class="sec" style="width:100%;margin-top:8px" ${act(() => delParty('customer', c))}>🗑️ இந்த customer-ஐ delete பண்ணு</button>` : ''));
}

// ---------- PURCHASE with landed cost (admin / accountant) ----------
let PUR = null;
// 📋 purchases already entered: month by month, open one, edit or delete it (stock from that bill is undone)
let PURM = '';
function purchaseList(m) {
  const ms = [...new Set(D().purchase.map((p) => String(p.date).slice(0, 7)))].sort().reverse(); PURM = typeof m === 'string' ? m : ms.includes(PURM) ? PURM : ms[0] || B.today().slice(0, 7);
  const list = D().purchase.filter((p) => String(p.date).startsWith(PURM)).sort(byDate); const sn = (p) => D().supplier.find((x) => x.id === p.supplier)?.name || p.sup_name || '—';
  sheet('📋 பழைய purchases', `<select id="purm" style="width:100%">${(ms.length ? ms : [PURM]).map((x) => `<option value="${x}" ${x === PURM ? 'selected' : ''}>${monTa2(x)}</option>`).join('')}</select>
  <div class="muted small" style="margin:6px 0">${list.length} bill • மொத்தம் ₹${f(list.reduce((a, p) => a + Number(p.total || 0), 0))} • கொடுத்தது ₹${f(list.reduce((a, p) => a + Number(p.paid || 0), 0))}</div>
  <div class="card">${list.map((p) => `<div class="row small" ${act(() => purchaseView(p))} style="cursor:pointer"><span class="grow">${p.date} • <b>${esc(sn(p))}</b>${p.bill_no ? ' • #' + esc(p.bill_no) : ''}<div class="muted">${(p.lines || []).length} item${Number(p.paid) ? ' • கொடுத்தது ₹' + f(p.paid) : ''}</div></span><b>₹${f(p.total)}</b><span class="muted">›</span></div>`).join('') || '<div class="muted">இந்த மாசம் purchase இல்லை</div>'}</div>
  <button class="sec" style="width:100%;margin-top:8px" ${act(() => { PUR = null; purchaseSheet(); })}>➕ புது purchase</button>`);
  const sel = document.getElementById('purm'); if (sel) sel.onchange = () => purchaseList(sel.value);
}
function purchaseView(p) {
  const sup = D().supplier.find((x) => x.id === p.supplier); const it = (id) => itemOf(id)?.name;
  sheet(`🚚 ${sup?.name || p.sup_name || 'Purchase'}${p.bill_no ? ' #' + p.bill_no : ''}`, `<div class="muted small">${p.date}${sup?.gstin ? ' • ' + esc(sup.gstin) : ''}</div>
  <table style="margin-top:8px"><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Landed</th></tr>${(p.lines || []).map((l) => `<tr><td>${esc(it(l.item) || l.name || '')}</td><td>${f(l.qty)}</td><td>${f2(l.rate)}</td><td>${l.landed ? f2(l.landed) : ''}</td></tr>`).join('')}</table>
  ${(p.charges || []).length ? `<div class="small" style="margin-top:6px">${p.charges.map((c) => `${esc(c.name)} ₹${f(c.amt)}${c.gst ? ' +' + c.gst + '%' : ''}`).join(' • ')}</div>` : ''}
  <div class="grid2" style="margin-top:8px"><div class="stat"><div class="l">மொத்தம்</div><div class="v">₹${f(p.total)}</div></div><div class="stat"><div class="l">கொடுத்தது</div><div class="v">₹${f(p.paid || 0)}</div></div></div>
  ${can('purchase') ? `<div class="grid2" style="margin-top:8px"><button ${act(() => purchaseEdit(p))}>✏️ திருத்து</button><button class="sec" ${act(async () => { if (!confirm('இந்த purchase-ஐ delete பண்ணவா? இந்த bill-ல வந்த stock-உம் குறையும்.')) return; const mv = D().stockmove.filter((m) => m.ref === p.id).map((m) => m.id); const r1 = await St.remove('purchase', p.id); if (mv.length && !r1.approval) await St.removeMany('stockmove', mv); toast(r1.approval ? '✋ Admin approval-க்கு அனுப்பியாச்சு' : '🗑️ Delete ஆச்சு — stock குறைஞ்சது'); purchaseList(); render(); })}>🗑️ Delete</button></div>` : ''}`);
}
function purchaseEdit(p) {
  const base = [{ name: 'Transport', amt: '', gst: 18 }, { name: 'Packing', amt: '', gst: 18 }, { name: 'Printing', amt: '', gst: 18 }, { name: 'Loading / unloading', amt: '', gst: 0 }];
  const charges = base.map((c) => { const o = (p.charges || []).find((x) => x.name === c.name); return o ? { ...c, amt: o.amt, gst: o.gst } : c; }).concat((p.charges || []).filter((x) => !base.some((c) => c.name === x.name)));
  const sup = D().supplier.find((x) => x.id === p.supplier);
  PUR = { editId: p.id, lines: (p.lines || []).map(({ landed, last_landed, share, ...l }) => ({ ...l })), charges, alloc: p.alloc || 'value', itc: true, supplier: sup?.name || p.sup_name || '', gstin: sup?.gstin || '', date: p.date, bill_no: p.bill_no || '', paid: p.paid || '', mode: p.mode || 'cash' };
  purchaseSheet();
}
function purchaseSheet() {
  PUR = PUR || { lines: [], charges: [{ name: 'Transport', amt: '', gst: 18 }, { name: 'Packing', amt: '', gst: 18 }, { name: 'Printing', amt: '', gst: 18 }, { name: 'Loading / unloading', amt: '', gst: 0 }], alloc: 'value', itc: true, supplier: '', gstin: '', date: B.today(), bill_no: '', paid: '', mode: 'cash' };
  const LCO = { alloc: PUR.alloc, itc: true, gstInCost: true }; const lc = B.landedCost(PUR.lines, PUR.charges, LCO); const st = B.stockOf(D()); const cs = costs();
  const tot = B.billTotals(PUR.lines, {}); const ch = B.chargeTotals(PUR.charges); const extra = ch.amt;
  sheet(PUR.editId ? '✏️ Purchase திருத்து' : '🚚 Purchase (landed cost)', `${PUR.editId ? '<div class="alert yellow">✏️ பழைய purchase-ஐ திருத்துறீங்க — Save பண்ணா stock-உம் மாறும்</div>' : `<button class="sec" style="width:100%;margin-bottom:8px" ${act(() => purchaseList())}>📋 பழைய purchases (${D().purchase.length})</button>`}<button class="sec" style="width:100%;margin-bottom:8px" ${act(() => pickFile('.pdf,application/pdf,image/*', (fl) => invoiceFromPdf(fl, 'purchase')))}>📄 Supplier bill PDF / photo-ல இருந்து எடு</button><div class="grid2"><input id="psup" list="suplist" placeholder="Supplier" value="${esc(PUR.supplier)}"><datalist id="suplist">${D().supplier.map((s) => `<option value="${esc(s.name)}">`).join('')}</datalist><input id="pbill" placeholder="Supplier bill no" value="${esc(PUR.bill_no)}"></div><input id="pgstin" placeholder="Supplier GSTIN (input credit-க்கு)" value="${esc(PUR.gstin || D().supplier.find((x) => x.name.toLowerCase() === PUR.supplier.trim().toLowerCase())?.gstin || '')}" style="margin-top:8px">
  <input id="pitem" list="itemlist3" placeholder="➕ Item சேர்க்க" style="margin-top:8px"><datalist id="itemlist3">${D().item.map((i) => `<option value="${esc(i.name)}">${(i.aliases || []).map((a) => `<option value="${esc(a.n)}" label="→ ${esc(i.name)}">`).join('')}`).join('')}</datalist>
  ${lc.map((l, i) => `<div class="line"><div class="top"><span class="grow">${esc(l.name)}</span><button class="x" ${act(() => { PUR.lines.splice(i, 1); purchaseSheet(); })}>✕</button></div><div class="nums"><label>Qty<input data-p="${i}" data-k="qty" type="number" value="${esc(l.qty)}"></label><label>Rate (GST இல்லாம)<input data-p="${i}" data-k="rate" type="number" value="${esc(l.rate)}"></label><label>GST %<input data-p="${i}" data-k="gst" type="number" value="${esc(l.gst)}"></label></div>
  <div class="small">Landed: <b>₹${f2(l.landed)}</b> / ${esc(l.unit || 'pcs')}${l.share ? ` (charges + GST ₹${f2(l.share)})` : ''}${l.gstPart ? ` (GST ₹${f2(l.gstPart / (Number(l.qty) || 1))})` : ''}${cs[l.item] ? ` • பழைய avg ₹${f2(cs[l.item])}` : ''}</div></div>`).join('')}
  <h3>கூடுதல் செலவு (GST இல்லாத தொகை + GST %)</h3>${PUR.charges.map((c, i) => `<div style="display:grid;grid-template-columns:1.4fr 1fr .8fr;gap:6px;margin-bottom:6px"><input data-c="${i}" data-k="name" value="${esc(c.name)}" placeholder="பெயர்"><input data-c="${i}" data-k="amt" type="number" inputmode="decimal" placeholder="₹" value="${esc(c.amt)}"><select data-c="${i}" data-k="gst">${[0, 5, 12, 18, 28].map((g) => `<option value="${g}" ${Number(c.gst ?? 0) === g ? 'selected' : ''}>GST ${g}%</option>`).join('')}</select></div>`).join('')}
  <button class="sec" ${act(() => { PUR.charges.push({ name: '', amt: '', gst: 18 }); purchaseSheet(); })}>➕ வேற செலவு (commission, packing, customs…)</button>
  <div class="grid2" style="margin-top:8px"><select id="palloc"><option value="value" ${PUR.alloc === 'value' ? 'selected' : ''}>தொகை வாரியா பிரி</option><option value="qty" ${PUR.alloc === 'qty' ? 'selected' : ''}>Qty வாரியா பிரி</option></select><div class="small muted" style="align-self:center">Landed = items + செலவு + எல்லா GST</div></div>
  <div class="card" style="margin-top:8px"><div class="tot"><span>Items (GST இல்லாம)</span><span>₹${f2(tot.taxable)}</span></div><div class="tot"><span>Items GST</span><span>₹${f2(tot.tax)}</span></div><div class="tot"><span>கூடுதல் செலவு</span><span>₹${f2(ch.amt)}</span></div><div class="tot"><span>செலவு GST</span><span>₹${f2(ch.gst)}</span></div><div class="tot big"><span>மொத்தம் (landed)</span><span>₹${f(B.r2(tot.taxable + tot.tax + ch.amt + ch.gst))}</span></div></div>
  <div class="grid2"><input id="pdate" type="date" value="${esc(PUR.date)}"><input id="ppaid" type="number" placeholder="இப்போ கொடுத்தது ₹" value="${esc(PUR.paid)}"></div><select id="pmode" style="margin-top:6px">${['cash', 'upi', 'bank', 'cheque'].map((m) => `<option ${PUR.mode === m ? 'selected' : ''}>${m}</option>`).join('')}</select>
  <button style="width:100%;margin-top:10px" ${act(async () => {
    if (!PUR.lines.length) throw new Error('Item சேருங்க');
    let sup = D().supplier.find((s) => s.name.toLowerCase() === PUR.supplier.trim().toLowerCase());
    const gstin = String(PUR.gstin || '').toUpperCase().trim();
    if (!sup && PUR.supplier.trim()) { sup = { id: St.newId(), name: PUR.supplier.trim(), gstin }; await St.save('supplier', sup); }
    else if (sup && gstin && sup.gstin !== gstin) { sup = { ...sup, gstin }; await St.save('supplier', sup); }
    const inter = !!(sup?.gstin && setting().state_code && sup.gstin.slice(0, 2) !== setting().state_code);
    const lcs = B.landedCost(PUR.lines, PUR.charges, LCO); const pid = PUR.editId || St.newId();
    const oldMv = PUR.editId ? D().stockmove.filter((m) => m.ref === pid) : []; const oldQ = {}; for (const m of oldMv) oldQ[m.item] = (oldQ[m.item] || 0) + Number(m.qty);
    if (oldMv.length) await St.removeMany('stockmove', oldMv.map((m) => m.id)); // editing: the old stock from this bill goes first
    await saveRec('purchase', { ...(PUR.editId ? D().purchase.find((x) => x.id === pid) || {} : {}), id: pid, date: PUR.date, supplier: sup?.id || '', sup_name: sup?.name || '', bill_no: PUR.bill_no, lines: lcs, charges: PUR.charges.filter((c) => Number(c.amt)).map((c) => ({ ...c, amt: Number(c.amt), gst: Number(c.gst) || 0 })), alloc: PUR.alloc, itc: true, gst_in_cost: true, taxable: tot.taxable, tax: B.r2(tot.tax + ch.gst), extra, total: B.r2(tot.total + ch.amt + ch.gst), paid: Number(PUR.paid) || 0, mode: PUR.mode, inter });
    for (const l of lcs) {
      const before = (st[l.item] || 0) - (oldQ[l.item] || 0); const nc = B.avgCost(Math.max(0, before), cs[l.item] || 0, Number(l.qty), l.landed);
      await St.save('stockmove', { date: PUR.date, item: l.item, qty: Number(l.qty), why: 'purchase', ref: pid });
      await St.save('itemcost', { id: 'cost-' + l.item, item: l.item, cost: nc, last_landed: l.landed, date: PUR.date, how: 'purchase' });
    }
    const was = PUR.editId; PUR = null; closeSheet(); toast(was ? '✅ Purchase திருத்தியாச்சு — stock update ஆச்சு' : '✅ Purchase saved — stock + landed cost update ஆச்சு'); render();
  })}>✅ Save (stock + cost update)</button>`);
}
document.addEventListener('input', (e) => {
  const el = e.target; if (!PUR) return;
  if (el.dataset.p !== undefined) PUR.lines[+el.dataset.p][el.dataset.k] = el.value;
  if (el.dataset.c !== undefined) PUR.charges[+el.dataset.c][el.dataset.k] = el.value;
  if (el.id === 'psup') PUR.supplier = el.value; if (el.id === 'pgstin') PUR.gstin = el.value; if (el.id === 'pmode') PUR.mode = el.value; if (el.id === 'pbill') PUR.bill_no = el.value; if (el.id === 'pdate') PUR.date = el.value; if (el.id === 'ppaid') PUR.paid = el.value;
});
document.addEventListener('change', (e) => {
  const el = e.target; if (!PUR) return;
  if (el.dataset.p !== undefined || el.dataset.c !== undefined) { const pos = el.closest('.sheetin')?.scrollTop; purchaseSheet(); const si = $('.sheetin'); if (si) si.scrollTop = pos; }
  if (el.id === 'pitem') { const it = D().item.find((i) => i.name.toLowerCase() === el.value.trim().toLowerCase()) || aliasItem(el.value, D().item); el.value = ''; if (it) { PUR.lines.push({ item: it.id, name: it.name, unit: it.unit, qty: 1, rate: costs()[it.id] || '', gst: it.gst ?? 18 }); purchaseSheet(); } }
  if (el.id === 'pmode') PUR.mode = el.value;
  if (el.id === 'palloc') { PUR.alloc = el.value; purchaseSheet(); } if (el.id === 'pitc') { PUR.itc = el.value === '1'; purchaseSheet(); }
});

// ---------- 📈 Business history: from the first day (old books) till today ----------
let HISTM = '';
const monTa = (m) => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
function histPage() {
  const H = B.history(D()); const t = H.tot;
  // the owner's own money = everything that went out minus what came in (unless he entered more as capital himself)
  const own = Math.max(t.capital, t.purchase + t.expense + t.gst - t.sale); const sv = B.dashboard(D(), costs(), { fin: true, mode: mode() }).stock_value || 0; const real = t.profit + sv; const max = Math.max(1, ...H.months.map((m) => Math.max(H.M[m].sale, H.M[m].purchase + H.M[m].expense + H.M[m].gst)));
  const bar = (v, c) => `<div style="height:8px;border-radius:4px;background:${c};width:${Math.max(1, Math.round((v / max) * 100))}%"></div>`;
  return `<a href="#more" class="small">← More</a><h2>📈 Business வரலாறு</h2>
  <div class="muted small">${H.first ? `${monTa(H.first)} முதல் இன்னைக்கு வரை` : 'இன்னும் entry இல்லை'} • பழைய கணக்கு + app-ல போட்டது எல்லாம் சேர்த்து</div>
  <div class="grid2" style="margin:10px 0">
    <div class="stat"><div class="l">மொத்த Sales</div><div class="v pos">₹${f(t.sale)}</div></div>
    <div class="stat"><div class="l">லாபம் / நஷ்டம்</div><div class="v ${t.profit >= 0 ? 'pos' : 'neg'}">₹${f(t.profit)}</div></div>
    <div class="stat"><div class="l">Purchase (stock)</div><div class="v">₹${f(t.purchase)}</div></div>
    <div class="stat"><div class="l">செலவு</div><div class="v neg">₹${f(t.expense)}</div></div>
    <div class="stat"><div class="l">GST கட்டினது</div><div class="v">₹${f(t.gst)}</div></div>
    <div class="stat"><div class="l">நான் கையில இருந்து போட்டது</div><div class="v">₹${f(own)}</div>${t.capital < own ? '<div class="small muted">போனது − வந்தது (தானா கணக்கு)</div>' : ''}</div>
  </div>
  <div class="card"><div class="row small"><span class="grow">கையில இருக்குற stock (landed விலை)</span><b>₹${f(sv)}</b></div>
    <div class="row"><span class="grow">Stock-ஐயும் சேர்த்தா</span><b class="${real >= 0 ? 'pos' : 'neg'}">${real >= 0 ? 'லாபம்' : 'நஷ்டம்'} ₹${f(Math.abs(real))}</b></div></div>
  <div class="muted small">லாபம் = Sales − Purchase − செலவு − GST. Purchase, செலவு எல்லாம் உங்க பணம் தான் — வந்த sales பணம் போக மீதியை நீங்க கையில இருந்து போட்டீங்க, அது தான் "நான் கையில இருந்து போட்டது". தனியா entry போட வேண்டாம்.</div>
  ${histDupBanner()}${histPartyBanner()}<div class="grid2" style="margin:10px 0"><button ${act(() => histSheet(null))}>➕ பழைய entry</button><button class="sec" ${act(() => pickFile('.xlsx,.xls,.csv', histImport))}>📥 Excel import</button></div>
  <button class="sec" style="width:100%" ${act(histList)}>📋 எல்லா பழைய entries (${(D().hist || []).length})</button><button class="sec" style="width:100%;margin-top:8px" ${act(auditExcel)}>⬇️ சரிபார்க்க எல்லா கணக்கும் Excel</button>
  <h3>மாசம் மாசமா</h3><div class="card">${H.months.slice().reverse().map((m) => { const r = H.M[m]; const out = r.purchase + r.expense + r.gst; return `<div style="padding:6px 0;border-bottom:1px solid var(--line)"><div class="row small"><b class="grow">${monTa(m)}</b><span class="${r.profit >= 0 ? 'pos' : 'neg'}">₹${f(r.profit)}</span></div>
    <div class="small muted">Sales ₹${f(r.sale)}</div>${bar(r.sale, '#22c55e')}<div class="small muted" style="margin-top:2px">போனது ₹${f(out)} (stock ₹${f(r.purchase)} • செலவு ₹${f(r.expense)} • GST ₹${f(r.gst)})</div>${bar(out, '#ef4444')}</div>`; }).join('') || '<div class="muted">➕ பழைய entry அல்லது 📥 Excel import வெச்சு ஆரம்பிங்க</div>'}</div>
  ${H.cats.length ? `<h3>எந்த செலவு அதிகம்</h3><div class="card">${H.cats.slice(0, 12).map(([c, v]) => `<div class="row small"><span class="grow">${esc(c)}</span><b>₹${f(v)}</b><span class="muted" style="width:44px;text-align:right">${t.expense ? Math.round((v / t.expense) * 100) : 0}%</span></div>`).join('')}</div>` : ''}
  ${H.parties.length ? `<h3>அதிகம் வாங்குற customers</h3><div class="card">${H.parties.slice(0, 10).map(([c, v]) => `<div class="row small"><span class="grow">${esc(custOf(c)?.name || c)}</span><b>₹${f(v)}</b><span class="muted" style="width:44px;text-align:right">${t.sale ? Math.round((v / t.sale) * 100) : 0}%</span></div>`).join('')}</div>` : ''}`;
}
// one Excel with everything entered (old books + app bills, payments, purchases, expenses) and each party's balance — to check against the books
async function auditExcel() {
  await loadScript('/vendor/xlsx.full.min.js'); const X = window.XLSX; const db = D(); const cn = (id) => custOf(id)?.name || ''; const sn = (id) => db.supplier.find((x) => x.id === id)?.name || '';
  const hist = [['Date', 'Type', 'Category', 'Party', 'Amount', 'Note']].concat([...(db.hist || [])].sort((a, b) => String(a.date).localeCompare(String(b.date))).map((h) => [h.date, B.HIST_TYPES[h.type] || h.type, h.cat || '', h.party || '', Number(h.amount), h.note || '']));
  const bills = [['Date', 'Bill no', 'Type', 'Customer', 'Total', 'Paid now', 'Note']].concat(db.bill.map((b) => [b.date, b.no || '', B.BILL_TYPES[b.type]?.ta || b.type, cn(b.cust) || b.cust_name || '', Number(b.total) || 0, Number(b.paid) || 0, b.note || '']));
  const pays = [['Date', 'Receipt no', 'Customer', 'Amount', 'Mode', 'Note']].concat(db.payment.filter((p) => p.dir !== 'out').map((p) => [p.date, p.no || '', cn(p.cust), Number(p.amount) || 0, p.mode || '', p.note || '']));
  const purs = [['Date', 'Bill no', 'Supplier', 'Total', 'Paid']].concat(db.purchase.map((p) => [p.date, p.bill_no || '', sn(p.supplier) || p.sup_name || '', Number(p.total) || 0, Number(p.paid) || 0]));
  const exps = [['Date', 'Category', 'Amount', 'Mode', 'Note']].concat(db.expense.map((x) => [x.date, x.cat || '', Number(x.amount) || 0, x.mode || '', x.note || '']));
  const cb = B.customerBalances(db); const sb = B.supplierBalances(db);
  const bal = [['Party', 'Customer / Supplier', 'Type', 'பாக்கி ₹']].concat(db.customer.map((c) => [c.name, 'Customer', c.type || '', Math.round((cb[c.id] || 0) * 100) / 100]), db.supplier.map((x) => [x.name, 'Supplier', '', Math.round((sb[x.id] || 0) * 100) / 100]));
  const wb = X.utils.book_new(); for (const [n, a] of [['பாக்கி', bal], ['பழைய கணக்கு', hist], ['App bills', bills], ['App receipts', pays], ['Purchase', purs], ['Expense', exps]]) X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(a), n);
  X.writeFile(wb, `Lorav-check-${B.today()}.xlsx`);
}
// 👥 names in the old books that are not yet a customer / supplier in the app — the owner ticks which to add
function histNewParties() {
  const out = []; const seen = new Set();
  for (const [kind, types] of [['customer', ['sale', 'receipt']], ['supplier', ['purchase', 'paid']]]) {
    const have = D()[kind].map((c) => c.name);
    for (const h of D().hist || []) { const n = String(h.party || '').trim(); if (!types.includes(h.type) || !n || /^cash$/i.test(n)) continue; const k = kind + '|' + n.toLowerCase();
      if (seen.has(k) || have.some((x) => B.sameName(x, n))) continue; seen.add(k);
      const tot = (D().hist || []).filter((x) => x.type === types[0] && B.sameName(x.party, n)).reduce((a, x) => a + Number(x.amount), 0); out.push({ kind, name: n, tot }); }
  }
  return out;
}
function histPartyBanner() { const l = histNewParties(); return l.length ? `<div class="alert yellow">👥 பழைய bills-ல <b>${l.length}</b> பெயர் Party list-ல இல்லை<button class="sec" style="width:100%;margin-top:8px" ${act(histPartySheet)}>👀 பார்த்து சேர்</button></div>` : ''; }
function histPartySheet() {
  const l = histNewParties(); if (!l.length) { closeSheet(); toast('✅ எல்லா பெயரும் Party-ல இருக்கு'); render(); return; }
  sheet('👥 பழைய bills-ல இருக்குற பெயர்கள்', `<p class="small muted">Tick பண்ணினது மட்டும் Party list-ல சேரும். ஒரே ஆளுக்கு ரெண்டு spelling இருந்தா ஒன்னை மட்டும் tick பண்ணுங்க.</p>${tickBar('hpck')}
  <div class="card">${l.map((x, k) => `<label class="row small" style="gap:8px"><input type="checkbox" class="hpck" data-k="${k}"><span class="grow"><b>${esc(x.name)}</b><div class="muted">${x.kind === 'customer' ? '🧑 Customer' : '🏭 Supplier'}</div></span><span>₹${f(x.tot)}</span></label>`).join('')}</div>
  <button style="width:100%;margin-top:8px" ${act(async () => { const pick = ticked('hpck').map((k) => l[k]); if (!pick.length) throw new Error('ஒன்னையாவது ✔ tick பண்ணுங்க');
    const c = pick.filter((x) => x.kind === 'customer').map((x) => ({ id: St.newId(), name: x.name, type: 'retail', note: 'பழைய bills-ல இருந்து' })); const sp = pick.filter((x) => x.kind === 'supplier').map((x) => ({ id: St.newId(), name: x.name, note: 'பழைய bills-ல இருந்து' }));
    if (c.length) await St.saveMany('customer', c); if (sp.length) await St.saveMany('supplier', sp); closeSheet(); toast(`✅ ${pick.length} பெயர் Party-ல சேர்ந்தது`); render(); })}>✅ Tick பண்ணினதை சேர் (<span class="hpck-n">0</span>)</button>`);
}
// 👯 the same sale / purchase / expense both in the old books and in the app: show it, the owner ticks what to remove
const histDupSum = (l) => l.reduce((a, d) => a + Number(d.h.amount), 0);
function histDupBanner() {
  const l = B.histDups(D()); if (!l.length) return ''; const sure = l.filter((d) => d.sure);
  return `<div class="alert ${sure.length ? 'red' : 'yellow'}">👯 ${sure.length ? `<b>${sure.length} duplicate</b> இருக்கு (₹${f(histDupSum(sure))}) — ரெண்டு தடவை கணக்காகுது.` : ''} ${l.length > sure.length ? `${l.length - sure.length} சந்தேகம்.` : ''}<button class="sec" style="width:100%;margin-top:8px" ${act(histDupSheet)}>👀 பார்த்து delete பண்ணு</button></div>`;
}
function histDupSheet() {
  const l = B.histDups(D()); if (!l.length) { closeSheet(); toast('✅ Duplicate எதுவும் இல்லை'); render(); return; }
  const kind = { bill: '🧾 App bill', purchase: '🚚 App purchase', expense: '💸 App expense', staffpay: '👷 App சம்பளம்' };
  const row = (d, k) => { const x = d.x; const xa = d.src === 'app' ? x.amts.map(Number).filter((v) => v > 0).sort((a, b) => Math.abs(a - d.h.amount) - Math.abs(b - d.h.amount))[0] : x.amount;
    return `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><div class="row small"><span class="grow">✅ <b>இருக்கட்டும்</b> • ${d.src === 'app' ? kind[x.kind] : '📋 பழைய entry'} ${esc(x.no || '')}<div class="muted">${x.date} • ${esc(x.party || x.cat || '')} ${esc(x.note || '')}</div></span><b>₹${f(xa)}</b></div>
    <label class="row small" style="gap:8px;margin-top:6px"><input type="checkbox" class="hdck" data-k="${k}"><span class="grow">🗑️ <b>எடுக்க வேண்டியது</b> • 📋 பழைய entry<div class="muted">${d.h.date} • ${esc(d.h.party || d.h.cat || '')} • ${esc(d.h.note || '')}</div></span><b>₹${f(d.h.amount)}</b></label>
    <button class="sec small" style="margin-top:6px" ${act(async () => { const res = await St.save('hist', { ...d.h, nodup: true }); render(); if (res.approval) { closeSheet(); toast('✋ Admin approval-க்கு அனுப்பியாச்சு'); } else { toast('👍 இனி இதை காட்டாது'); histDupSheet(); } })}>இது duplicate இல்ல</button></div>`; };
  const sure = l.filter((d) => d.sure), may = l.filter((d) => !d.sure);
  sheet('👯 Duplicate entries', `<p class="small muted">ஒரே கணக்கு ரெண்டு இடத்துல இருக்கு. Tick பண்ணின பழைய entry மட்டும் delete ஆகும்; app-ல போட்ட bill, stock, பாக்கி மாறாது.</p>${tickBar('hdck')}
  ${sure.length ? `<h3>🔴 ஒண்ணே தான் (${sure.length})</h3><div class="card">${sure.map((d, k) => row(d, k)).join('')}</div>` : ''}
  ${may.length ? `<h3>🟡 சந்தேகம் — பார்த்து சொல்லுங்க (${may.length})</h3><div class="card">${may.map((d, k) => row(d, sure.length + k)).join('')}</div>` : ''}
  <button style="width:100%;margin-top:8px" ${act(async () => { const o = [...sure, ...may]; const pick = ticked('hdck').map((k) => o[k]); if (!pick.length) throw new Error('ஒன்னையாவது ✔ tick பண்ணுங்க'); if (!confirm(`${pick.length} பழைய entry (₹${f(histDupSum(pick))}) delete பண்ணவா? திரும்ப எடுக்க முடியாது.`)) return;
    const res = await St.removeMany('hist', pick.map((d) => d.h.id)); render(); if (res.approval) { closeSheet(); toast('✋ Admin approval-க்கு அனுப்பியாச்சு'); } else { toast(`✅ ${pick.length} duplicate எடுத்தாச்சு`); histDupSheet(); } })}>🗑️ Tick பண்ணினதை delete (<span class="hdck-n">0</span>)</button>`);
}
function histSheet(h) {
  sheet(h ? '✏️ பழைய entry' : '➕ பழைய entry', form([
    { k: 'date', label: 'தேதி', type: 'date', val: h?.date || '', req: true }, { k: 'type', label: 'என்ன', type: 'select', opts: Object.entries(B.HIST_TYPES), val: h?.type || 'expense' },
    { k: 'amount', label: 'தொகை ₹', type: 'number', val: h?.amount, req: true }, { k: 'cat', label: 'செலவு வகை (செலவுக்கு மட்டும்)', type: 'select', opts: [['', '—'], ...B.HIST_CATS], val: h?.cat || '' },
    { k: 'party', label: 'யார் (customer / supplier / கடை)', val: h?.party }, { k: 'note', label: 'Note', val: h?.note, full: true }], async (d) => {
    await saveRec('hist', { ...(h || {}), date: d.date, type: d.type, amount: Number(d.amount), cat: d.type === 'expense' ? d.cat || 'Other' : '', party: (d.party || '').trim(), note: d.note || '' });
    if (h) histList(); else histSheet(null); render();
  }) + (h ? `<button class="sec" style="width:100%;margin-top:8px" ${act(async () => { await delRec('hist', h.id); histList(); })}>🗑️ Delete</button>` : '<div class="muted small" style="margin-top:6px">Save பண்ணினதும் அடுத்த entry-க்கு இந்த form காலியா திறக்கும்.</div>'));
}
function histList() {
  const all = [...(D().hist || [])].sort((a, b) => String(b.date).localeCompare(String(a.date))); const ms = [...new Set(all.map((x) => x.date.slice(0, 7)))]; HISTM = ms.includes(HISTM) ? HISTM : ms[0] || '';
  const list = all.filter((x) => x.date.startsWith(HISTM)); const tot = (t) => list.filter((x) => x.type === t).reduce((a, x) => a + Number(x.amount), 0);
  sheet('📋 பழைய entries', `<select id="histm" style="width:100%">${ms.map((m) => `<option value="${m}" ${m === HISTM ? 'selected' : ''}>${monTa(m)}</option>`).join('')}</select>
  <div class="muted small" style="margin:6px 0">Sales ₹${f(tot('sale'))} • Purchase ₹${f(tot('purchase'))} • செலவு ₹${f(tot('expense'))} • GST ₹${f(tot('gst'))}</div>
  ${list.map((x) => `<div class="row small" ${act(() => histSheet(x))}><span class="grow">${x.date.slice(8)} • ${esc(B.HIST_TYPES[x.type] || x.type)}${x.cat ? ' • ' + esc(x.cat) : ''}${x.party ? ' • ' + esc(x.party) : ''}<div class="muted">${esc(x.note || '')}</div></span><b class="${x.type === 'sale' || x.type === 'capital' ? 'pos' : 'neg'}">₹${f(x.amount)}</b></div>`).join('') || '<div class="muted">entry இல்லை</div>'}`);
  const sel = document.getElementById('histm'); if (sel) sel.onchange = () => { HISTM = sel.value; histList(); };
}
async function histImport(file) {
  const rows = await sheetRows(file, (r) => B.histRows(r).length); const list = B.histRows(rows);
  if (!list.length) throw new Error('Date, Amount column கண்டுபிடிக்க முடியல — முதல் வரியில Date / Type / Category / Party / Amount / Note heading வேணும்');
  const key = (x) => [x.date, x.type, x.amount, (x.party || '').toLowerCase(), (x.note || '').toLowerCase()].join('|'); const have = new Set((D().hist || []).map(key)); const fresh = list.filter((x) => !have.has(key(x)));
  const twice = new Set(B.histDups({ ...D(), hist: fresh.map((x, k) => ({ ...x, id: k })) }).map((d) => d.h.id));
  sheet('📥 பழைய கணக்கு import', `<p>${list.length} entries • புதுசு <b>${fresh.length}</b> • ஏற்கனவே இருக்கிறது ${list.length - fresh.length}</p><p class="small muted">பார்த்து சரியானதை மட்டும் ✔ tick பண்ணுங்க.</p>${twice.size ? `<div class="alert yellow">👯 ${twice.size} entries ஏற்கனவே app-ல இருக்கிற மாதிரி தெரியுது — கீழ 👯 குறி பாருங்க, அதை tick பண்ணாதீங்க.</div>` : ''}${tickBar('hick')}
  <div class="card">${fresh.map((x, k) => `<label class="row small" style="gap:8px"><input type="checkbox" class="hick" data-k="${k}"><span class="grow">${twice.has(k) ? '👯 ' : ''}${x.date} • ${esc(B.HIST_TYPES[x.type])}${x.cat ? ' • ' + esc(x.cat) : ''}${x.party ? ' • ' + esc(x.party) : ''}<div class="muted">${esc(x.note)}</div></span><b>₹${f(x.amount)}</b></label>`).join('')}</div>
  <button style="width:100%;margin-top:8px" ${act(async () => { const pick = ticked('hick'); if (!pick.length) throw new Error('ஒன்னையாவது ✔ tick பண்ணுங்க'); await St.saveMany('hist', pick.map((k) => ({ ...fresh[k], id: St.newId() }))); closeSheet(); toast(`✅ ${pick.length} சேர்ந்தது`); render(); })}>✅ Tick பண்ணினதை சேர் (<span class="hick-n">0</span>)</button>`);
}

// items with no landed cost yet (profit cannot be worked out for them)
const noCostItems = () => { const cs = costs(); return D().item.filter((i) => !(cs[i.id] > 0)); };
function noCostSheet() {
  const st = B.stockOf(D());
  sheet('🟡 Landed cost இல்லாத items', `<p class="small muted">இவங்களுக்கு Purchase போட்டா தானா வரும். இல்லன்னா item-ஐ tap பண்ணி "Landed cost ₹" box-ல போடுங்க, அல்லது landed cost Excel-ஐ 📥 import பண்ணுங்க.</p><div class="card">${noCostItems().map((i) => `<div class="row small" ${act(() => itemSheet(i))} style="cursor:pointer"><span class="grow">${esc(i.name)}</span><span class="muted">stock ${f(st[i.id] || 0)}</span><span>›</span></div>`).join('')}</div>`);
}
// ---------- items whose stock count went into the Unit box ----------
const unitBad = () => D().item.filter((i) => B.unitFix(i.unit));
function unitFixSheet() {
  const st = B.stockOf(D()); const list = unitBad();
  sheet('🔧 Unit-ல இருக்குற stock எண்ணிக்கை', `<div class="muted small">Unit-ல இருக்குற எண் → opening stock ஆகும், Unit "pcs" மாதிரி ஆகும். Tick பண்ணினது மட்டும் மாறும்.</div>${tickBar('ufck')}
  ${list.map((i) => { const u = B.unitFix(i.unit); return `<label class="line small" style="display:flex;gap:8px;align-items:center"><input type="checkbox" class="ufck" data-id="${i.id}" checked><span class="grow"><b>${esc(i.name)}</b><div class="muted">Unit "${esc(i.unit)}" → opening ${f(u.qty)}, unit ${esc(u.unit)}</div></span><span>stock ${f(st[i.id] || 0)} → <b>${f((st[i.id] || 0) + u.qty)}</b></span></label>`; }).join('')}
  <button style="width:100%;margin-top:10px" ${act(async () => { const ids = new Set([...document.querySelectorAll('.ufck:checked')].map((x) => x.dataset.id)); let n = 0;
    for (const i of list) { if (!ids.has(i.id)) continue; const u = B.unitFix(i.unit); await St.save('item', { ...i, unit: u.unit, opening: (Number(i.opening) || 0) + u.qty }); n++; if (n % 10 === 0) toast(`🔧 ${n}/${ids.size}…`); }
    closeSheet(); toast(`✅ ${n} items சரி பண்ணியாச்சு`); render(); })}>🔧 Tick பண்ணின ${list.length} சரி பண்ணு</button>`);
}
// ---------- ATTENDANCE (check-in / out with place, route while working) ----------
// Times come from the server clock. Places are sealed on this phone to the attendance key: only admin / accountant can open them.
let ATT = null; let ATTL = null; let ATTD = ''; let ATTM = ''; let ATTPRIV = null;
const staffUser = () => !isAdmin(R()) && !isCoAdmin(R());
const seesAtt = () => isAdmin(R()) || isCoAdmin(R()) || R().includes('accountant');
const hm = (t) => (t ? new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : ''); // staff work in India: show India time everywhere
const hrs = (a, b) => { const m = Math.max(0, Math.round(((b ? Date.parse(b) : Date.now()) - Date.parse(a)) / 60000)); return `${Math.floor(m / 60)}h ${m % 60}m`; };
const mapUrl = (l) => `https://www.google.com/maps?q=${l.lat},${l.lng}`;
const km = (a, b) => { const R0 = 6371, r = Math.PI / 180, dl = (b.lat - a.lat) * r, dn = (b.lng - a.lng) * r; const h = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dn / 2) ** 2; return 2 * R0 * Math.asin(Math.sqrt(h)); };
function getLoc() {
  return new Promise((ok, bad) => {
    if (!navigator.geolocation) return bad(new Error('இந்த phone-ல location வசதி இல்லை'));
    navigator.geolocation.getCurrentPosition((p) => ok({ lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), acc: Math.round(p.coords.accuracy || 0) }),
      (e) => bad(new Error(e.code === 1 ? 'Location permission இல்லை — phone Settings-ல இந்த app-க்கு Location "Allow" பண்ணுங்க, அப்புறம் மறுபடி அழுத்துங்க' : 'Location கிடைக்கல — GPS / Location on பண்ணி மறுபடி முயற்சி பண்ணுங்க')),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  });
}
async function sealLoc(l) { const pub = setting().att_pub; if (!pub) throw new Error('Admin இன்னும் attendance setup பண்ணல — admin ஒரு தடவை app திறந்தா தானா ஆயிடும்'); return Z.eciesSeal(pub, l); }
// admin: make the attendance key once (private half kept under the money key, public half in the shared settings)
async function attKeySetup() {
  if (!isAdmin(R()) || !money() || setting().att_pub) return;
  let k = D().finsetting.find((x) => x.id === 'att_key');
  if (!k) { const kp = await Z.makeInboxKeys(); await St.save('finsetting', { id: 'att_key', priv: kp.privJwk }); k = { priv: kp.privJwk }; }
  const { kty, crv, x, y } = k.priv; await St.save('setting', { ...setting(), att_pub: { kty, crv, x, y } });
}
async function openLoc(blob) {
  if (!blob) return null;
  if (!ATTPRIV) ATTPRIV = D().finsetting.find((x) => x.id === 'att_key')?.priv; if (!ATTPRIV) return null;
  try { return await Z.eciesOpen(ATTPRIV, blob); } catch { return null; }
}
function lateMin() { const st = setting().att_start || '09:30'; const [h, m] = st.split(':').map(Number); const n = new Date(Date.now() + 5.5 * 3600000); return Math.max(0, n.getUTCHours() * 60 + n.getUTCMinutes() - (h * 60 + m)); }
function attStart() {
  attKeySetup().catch(() => {});
  if (!staffUser()) return;
  St.api('/att/me').then((r) => { ATT = r; if (TAB === 'home') render(); }).catch(() => {});
  clearInterval(window.__trail); window.__trail = setInterval(trailPoint, 5 * 60000);
}
async function trailPoint() {
  if (!ATT || !ATT.in_ts || ATT.out_ts || document.visibilityState !== 'visible' || !St.S.me) return;
  try { const l = await getLoc(); await St.api('/att/pt', { method: 'POST', body: { loc: await sealLoc(l) } }); } catch { /* next time */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(trailPoint, 3000); });
function attCard() {
  if (!staffUser() || !ATT) return '';
  if (!ATT.in_ts || ATT.out_ts) return `<div class="card" style="margin-bottom:10px"><div class="row"><span class="grow">🕘 <b>Attendance</b><div class="muted small">${ATT.out_ts ? `இன்னைக்கு ${hm(ATT.in_ts)} – ${hm(ATT.out_ts)} (${hrs(ATT.in_ts, ATT.out_ts)})` : 'இன்னும் check-in பண்ணல'}</div></span>
    <button ${act(checkIn)}>${ATT.out_ts ? '↩️ மறுபடி Check-in' : '✅ Check-in'}</button></div></div>`;
  return `<div class="card" style="margin-bottom:10px;border-color:#22c55e"><div class="row"><span class="grow">🟢 <b>வேலையில</b> — ${hm(ATT.in_ts)} முதல்<div class="muted small">⏱ ${hrs(ATT.in_ts)} • 📍 app திறந்திருக்கும்போது இடம் பதிவாகும்</div></span><button class="sec" ${act(checkOut)}>🔚 Check-out</button></div></div>`;
}
async function checkIn() {
  toast('📍 இடம் பார்க்கிறேன்…'); const l = await getLoc(); const late = ATT && ATT.out_ts ? 0 : lateMin();
  ATT = await St.api('/att/in', { method: 'POST', body: { loc: await sealLoc(l), late } });
  toast(late ? `✅ Check-in ${hm(ATT.in_ts)} — ${late} நிமிஷம் late` : `✅ Check-in ${hm(ATT.in_ts)}`); render();
}
async function checkOut() {
  if (!confirm('இன்னைக்கு வேலை முடிஞ்சதா? Check-out பண்ணட்டுமா?')) return;
  toast('📍 இடம் பார்க்கிறேன்…'); let loc = null; try { loc = await sealLoc(await getLoc()); } catch (e) { toast('⚠️ ' + e.message); }
  ATT = await St.api('/att/out', { method: 'POST', body: { loc } }); toast(`🔚 Check-out ${hm(ATT.out_ts)} • ${hrs(ATT.in_ts, ATT.out_ts)}`); render();
}
async function loadAtt(from, to) {
  const r = await St.api(`/att/list?from=${from}&to=${to}`);
  for (const x of r.rows) { x.inL = await openLoc(x.in_loc); x.outL = await openLoc(x.out_loc); }
  return r;
}
function attPage() {
  ATTD = ATTD || B.today();
  if (!ATTL) { Promise.all([loadAtt(ATTD, ATTD), isAdmin(R()) ? St.listUsers().catch(() => []) : []]).then(([r, users]) => { ATTL = { ...r, users }; render(); }).catch((e) => toast('❌ ' + e.message)); return '<a href="#more" class="small">← More</a><div class="muted">Loading…</div>'; }
  const s = setting(); const shop = s.shop_loc;
  const staff = (ATTL.users || []).filter((u) => u.status === 'active' && !u.roles.includes('admin'));
  const absent = staff.filter((u) => !ATTL.rows.some((x) => x.user_id === u.id));
  const place = (l) => (l ? `<a href="${mapUrl(l)}" target="_blank" rel="noopener">📍 map</a>${shop ? ` <span class="muted">(shop-ல இருந்து ${km(shop, l).toFixed(1)} km)</span>` : ''}` : '<span class="muted">இடம் இல்லை</span>');
  return `<a href="#more" class="small">← More</a><h2>🕘 Attendance</h2>
  <div class="row"><input type="date" id="attday" value="${ATTD}" style="flex:1"><button class="sec" ${act(() => { ATTD = $('#attday').value || B.today(); ATTL = null; render(); })}>பார்</button><button class="sec" ${act(() => { ATTL = null; render(); })}>🔄</button></div>
  <div class="card" style="margin-top:8px">${ATTL.rows.map((x) => `<div class="line" style="padding:8px 0;border-bottom:1px solid var(--line)"><div class="row"><b class="grow">${esc(x.name)}</b>${x.out_ts ? '<span class="pill">முடிஞ்சது</span>' : '<span class="pill ok">🟢 வேலையில</span>'}</div>
    <div class="small">✅ In ${hm(x.in_ts)} ${x.late ? `<span class="pill bad">${x.late} நிமி late</span>` : ''} • ${place(x.inL)}${isAdmin(R()) && x.inL ? ` <a ${act(async () => { await St.save('setting', { ...setting(), shop_loc: { lat: x.inL.lat, lng: x.inL.lng } }); toast('🏪 Shop இடம் save ஆச்சு'); render(); })}>🏪 இது shop</a>` : ''}</div>
    <div class="small">🔚 Out ${x.out_ts ? hm(x.out_ts) + ' • ' + place(x.outL) : '—'} • ⏱ ${hrs(x.in_ts, x.out_ts)}</div>
    <button class="sec small" style="margin-top:4px" ${act(() => routeSheet(x))}>🗺️ Route (${x.pts} இடம்)</button></div>`).join('') || '<div class="muted">இந்த நாள் யாரும் check-in பண்ணல</div>'}</div>
  ${absent.length ? `<h3>❌ வரல (${absent.length})</h3><div class="card">${absent.map((u) => `<div class="row small"><span class="grow">${esc(u.name)}</span><span class="muted">${esc(u.roles.map((r) => ROLES[r]?.label).join(', '))}</span></div>`).join('')}</div>` : ''}
  <h2>📅 மாச report</h2><div class="row"><input type="month" id="attmon" value="${ATTM || ATTD.slice(0, 7)}" style="flex:1"><button class="sec" ${act(() => { ATTM = $('#attmon').value; attMonthBox('attmonth', ATTM); })}>பார்</button><button class="sec" ${act(() => attExcel($('#attmon').value))}>⬇️ Excel</button></div><div id="attmonth"></div>${(setTimeout(() => attMonthBox('attmonth', ATTM || ATTD.slice(0, 7)), 0), '')}
  ${isAdmin(R()) ? `<h2>⚙️ வேலை நேரம்</h2><div class="card">${form([{ k: 'start', label: 'வேலை ஆரம்பம் (இதுக்கு மேல check-in = late, உங்களுக்கு notification)', type: 'time', val: s.att_start || '09:30' }], async (d) => { await St.save('setting', { ...setting(), att_start: d.start || '09:30' }); toast('✅ Saved'); })}
    <div class="muted small" style="margin-top:6px">${shop ? '🏪 Shop இடம் set ஆயிருக்கு — ஒவ்வொரு check-in-க்கும் shop-ல இருந்து தூரம் காட்டும்.' : '🏪 Shop இடம் set பண்ண: shop-ல நின்னு check-in பண்ணின ஒருத்தரோட "🏪 இது shop" அழுத்துங்க.'}<br>📍 இடம் staff app திறந்திருக்கும்போது மட்டும் பதிவாகும் (5 நிமிஷத்துக்கு ஒரு தடவை). Phone lock / app மூடினா அந்த நேரம் பதிவாகாது.</div></div>` : ''}`;
}
async function routeSheet(x) {
  const pts = await St.api(`/att/pts?user=${x.user_id}&day=${x.day}`); const ls = [];
  for (const p of pts) { const l = await openLoc(p.loc); if (l) ls.push({ ...l, ts: p.ts }); }
  let dist = 0; for (let i = 1; i < ls.length; i++) dist += km(ls[i - 1], ls[i]);
  const step = Math.max(1, Math.ceil(ls.length / 10)); const pick = ls.filter((_, i) => i % step === 0 || i === ls.length - 1).slice(-10);
  const dir = pick.length > 1 ? `https://www.google.com/maps/dir/${pick.map((l) => `${l.lat},${l.lng}`).join('/')}` : '';
  sheet(`🗺️ ${x.name} — ${x.day}`, `<div class="muted small">${ls.length} இடம் • சுமார் ${dist.toFixed(1)} km நகர்ந்தாங்க</div>${dir ? `<a class="btn" style="display:block;text-align:center;margin:8px 0" href="${dir}" target="_blank" rel="noopener">🗺️ Google Maps-ல route பார்</a>` : ''}
  ${ls.map((l) => `<div class="row small"><span class="grow">${hm(l.ts)}</span><span class="muted">±${l.acc}m</span><a href="${mapUrl(l)}" target="_blank" rel="noopener">📍 map</a></div>`).join('') || '<div class="muted">இடம் பதிவாகல</div>'}`);
}
async function attMonth(mon) {
  const last = new Date(Date.UTC(+mon.slice(0, 4), +mon.slice(5, 7), 0)).toISOString().slice(0, 10);
  const r = await St.api(`/att/list?from=${mon}-01&to=${last}`); const by = {};
  for (const x of r.rows) { const b = by[x.user_id] = by[x.user_id] || { name: x.name, days: 0, late: 0, min: 0, rows: [] }; b.days++; if (x.late) b.late++; if (x.out_ts) b.min += Math.round((Date.parse(x.out_ts) - Date.parse(x.in_ts)) / 60000); b.rows.push(x); }
  // every approved staff gets a line, even with 0 days
  const users = isAdmin(R()) ? await St.listUsers().catch(() => []) : [];
  for (const u of users) if (u.status === 'active' && !u.roles.includes('admin') && !by[u.id]) by[u.id] = { name: u.name, days: 0, late: 0, min: 0, rows: [] };
  return Object.values(by).sort((a, b) => a.name.localeCompare(b.name));
}
async function attMonthBox(id, mon) {
  const el = document.getElementById(id); if (!el || !seesAtt()) return;
  try { const list = await attMonth(mon); el.innerHTML = `<div class="card"><div class="muted small">📅 ${mon} attendance</div>${list.map((b) => `<div class="row small"><span class="grow"><b>${esc(b.name)}</b></span><span>${b.days} நாள்</span><span class="${b.late ? 'neg' : 'muted'}">${b.late} late</span><span class="muted">${Math.floor(b.min / 60)}h</span></div>`).join('') || '<div class="muted small">இந்த மாசம் attendance இல்லை</div>'}</div>`; } catch { /* offline */ }
}
async function attExcel(mon) {
  mon = mon || B.today().slice(0, 7); const list = await attMonth(mon); await loadScript('/vendor/xlsx.full.min.js'); const X = window.XLSX;
  const sum = [['Staff', 'நாள்', 'Late நாள்', 'மொத்த மணி']].concat(list.map((b) => [b.name, b.days, b.late, +(b.min / 60).toFixed(1)]));
  const daily = [['தேதி', 'Staff', 'In', 'Out', 'மணி', 'Late நிமி', 'In இடம்', 'Out இடம்']];
  for (const b of list) for (const x of b.rows) { const i = await openLoc(x.in_loc); const o = await openLoc(x.out_loc); daily.push([x.day, b.name, hm(x.in_ts), hm(x.out_ts), x.out_ts ? +((Date.parse(x.out_ts) - Date.parse(x.in_ts)) / 3600000).toFixed(2) : '', x.late || 0, i ? mapUrl(i) : '', o ? mapUrl(o) : '']); }
  const wb = X.utils.book_new(); X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(sum), 'Summary'); X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(daily), 'Daily');
  X.writeFile(wb, `Lorav-attendance-${mon}.xlsx`);
}

// ---------- MORE ----------
function morePage() {
  const s = setting(); const adm = isAdmin(R());
  return `<div class="tiles"><a class="tile" ${act(catalogSheet)}><b>📖</b>Catalog</a>${adm ? `<a class="tile" href="#users"><b>👤</b>Users / Access</a><a class="tile" href="#approvals"><b>✋</b>Approvals</a>` : ''}${seesAtt() ? `<a class="tile" href="#att"><b>🕘</b>Attendance</a>` : ''}${boss() ? `<a class="tile" href="#hist"><b>📈</b>Business வரலாறு</a>` : ''}${money() ? `<a class="tile" ${act(() => purchaseSheet())}><b>🚚</b>Purchase</a><a class="tile" ${act(expenseSheet)}><b>💸</b>Expense</a><a class="tile" ${act(reportSheet)}><b>📊</b>Reports</a>` : ''}${money() ? `<a class="tile" ${act(supplierSheet)}><b>🏭</b>Suppliers</a><a class="tile" ${act(cashSheet)}><b>🏦</b>Cash & Bank</a><a class="tile" ${act(() => gstSheet())}><b>🧾</b>GST</a><a class="tile" ${act(staffPaySheet)}><b>👷</b>சம்பளம் / Advance</a>` : ''}${can('cashclose') ? `<a class="tile" ${act(closingSheet)}><b>🔒</b>இன்னைக்கு cash closing</a>` : ''}${adm ? `<a class="tile" ${act(auditSheet)}><b>📜</b>Activity log</a>` : ''}</div>
  ${adm ? `<h2>🏢 Business விவரம் (bill-ல வரும்)</h2><div class="card">${form([{ k: 'business', label: 'Business பெயர்', val: s.business, full: true }, { k: 'gstin', label: 'GSTIN', val: s.gstin }, { k: 'state_code', label: 'State code', val: s.state_code || '33' }, { k: 'address', label: 'Address', val: s.address, full: true }, { k: 'phone', label: 'Phone', val: s.phone }, { k: 'email', label: 'Email', val: s.email },
    { k: 'bank_name', label: 'Bank', val: s.bank_name }, { k: 'bank_ac', label: 'A/c no', val: s.bank_ac }, { k: 'bank_ifsc', label: 'IFSC', val: s.bank_ifsc }, { k: 'upi', label: 'UPI ID (QR-க்கு)', val: s.upi }, { k: 'prefix', label: 'Bill prefix', val: s.prefix || 'LRV' },
    { k: 'terms', label: 'Bill கீழ வர்ற வரி', val: s.terms, full: true }, { k: 'summary_hour', label: 'Daily summary நேரம் (மணி 0-23, India)', type: 'number', val: s.summary_hour ?? 21 }], async (d) => { await saveRec('setting', { ...s, ...d, id: 'main' }); await St.api('/settings', { method: 'POST', body: { business: d.business } }).catch(() => {}); render(); })}</div>` : ''}
  ${adm ? (() => { const fs = D().finsetting.find((x) => x.id === 'main') || {}; return `<h2>🔗 Logu AI CFO link</h2><div class="card"><p class="small muted">Lorav-ஓட daily sale, profit, cash, stock உங்க Logu AI CFO Business-ல தானா வரும். CFO app-ல More → 📱 iPhone → "புது Shortcuts key" எடுத்து இங்க போடுங்க. இது Admin-க்கு மட்டும் தெரியும்.</p>${form([{ k: 'cfo_url', label: 'CFO link', val: fs.cfo_url || '', ph: 'https://logu-ai-cfo.xxxx.workers.dev', full: true }, { k: 'cfo_key', label: 'Key', type: 'password', val: fs.cfo_key || '', full: true }], async (d) => { await saveRec('finsetting', { id: 'main', cfo_url: d.cfo_url.trim(), cfo_key: d.cfo_key.trim() }); ls.set('lorav_cfo_sent', ''); scheduleSummary(); })}</div>`; })() : ''}
  <h2>🔐 என் account</h2><div class="card"><div class="small muted">${esc(me().name)} • ${esc(me().login)} • ${esc(R().map((r) => ROLES[r]?.label).join(', '))}</div>
  ${form([{ k: 'old', label: 'பழைய password', type: 'password', req: true }, { k: 'pw', label: 'புது password (8+)', type: 'password', req: true }], async (d) => { if (d.pw.length < 8) throw new Error('8 எழுத்து'); await St.changePassword(d.old, d.pw); toast('✅ Password மாறிடுச்சு'); }, 'Password மாற்று')}
  ${St.passkeySupported() && adm ? `<button class="sec" style="width:100%;margin-top:8px" ${act(async () => { const pw = prompt('Face ID சேர்க்க உங்க password:'); if (!pw) return; await St.addFaceId(pw); toast('✅ Face ID சேர்ந்தது'); })}>🔐 இந்த phone-ல Face ID சேர்</button>` : ''}
  <div class="grid2" style="margin-top:8px"><button class="sec" ${act(enablePush)}>🔔 Notification on</button><button class="sec" ${act(async () => { await St.logout(); boot(); })}>🚪 Logout</button></div></div>`;
}
async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('இந்த browser-ல notification இல்லை (iPhone-ல Home Screen app-ல இருந்து திறங்க)');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notification allow பண்ணல');
  const reg = await navigator.serviceWorker.ready; const { key } = await St.api('/push/key');
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((key.length + 3) % 4)), (c) => c.charCodeAt(0));
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
  await St.api('/push/subscribe', { method: 'POST', body: { sub: sub.toJSON() } }); const r = await St.api('/push/test', { method: 'POST' }); toast(r.sent ? '✅ Test notification அனுப்பியாச்சு' : 'Subscription சேர்ந்தது');
}
// ---------- 💸 expenses: month by month, edit / delete ----------
const EXP_CATS = [['rent', 'வாடகை'], ['electricity', 'Current bill'], ['transport', 'Transport / courier'], ['fuel', 'Petrol / diesel'], ['tea / food', 'டீ / சாப்பாடு'], ['phone', 'Phone / internet'], ['repair', 'Repair'], ['advertisement', 'Marketing / விளம்பரம்'], ['license', 'License / registration'], ['auditor', 'Auditor / CA'], ['bank', 'Bank charges'], ['travel', 'பயணம்'], ['other', 'மற்றவை']];
const expLab = (c) => (EXP_CATS.find((x) => x[0] === c) || [c, c === 'salary' ? 'சம்பளம்' : c])[1];
let EXPM = '';
function expenseSheet(m, edit) {
  const ms = [...new Set([B.today().slice(0, 7), ...D().expense.map((x) => String(x.date).slice(0, 7))])].sort().reverse(); EXPM = typeof m === 'string' ? m : ms.includes(EXPM) ? EXPM : ms[0];
  const list = D().expense.filter((x) => String(x.date).startsWith(EXPM)).sort(byDate); const tot = list.reduce((a, x) => a + Number(x.amount), 0); const byCat = {};
  for (const x of list) byCat[x.cat] = (byCat[x.cat] || 0) + Number(x.amount);
  const e = edit || null;
  sheet(e ? '✏️ Expense திருத்து' : '💸 Business expense', `${form([{ k: 'cat', label: 'வகை', type: 'select', opts: [...EXP_CATS, ...(e && !EXP_CATS.some((c) => c[0] === e.cat) ? [[e.cat, expLab(e.cat)]] : [])], val: e?.cat || 'rent' }, { k: 'amount', label: 'தொகை ₹', type: 'number', req: true, val: e?.amount ?? '' }, { k: 'gst', label: 'GST ₹ (bill-ல இருந்தா)', type: 'number', val: e?.gst || '' }, { k: 'mode', label: 'எப்படி', type: 'select', opts: [['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank']], val: e?.mode || 'cash' }, { k: 'date', label: 'தேதி', type: 'date', val: e?.date }, { k: 'note', label: 'Note', full: true, val: e?.note || '' }], async (d) => {
    await saveRec('expense', { ...(e || {}), cat: d.cat, amount: Number(d.amount), gst: Number(d.gst) || 0, mode: d.mode, date: d.date, note: d.note }); expenseSheet(String(d.date).slice(0, 7)); }, e ? '✅ மாத்து' : 'Save')}
  ${e ? `<button class="sec" style="width:100%;margin-top:8px" ${act(() => expenseSheet(EXPM))}>✖ திருத்தாம திரும்பு</button>` : '<div class="muted small" style="margin-top:4px">👷 சம்பளம் இங்க வேண்டாம் — More → சம்பளம் / Advance-ல போடுங்க (ரெண்டு தடவை கணக்காகாது).</div>'}
  <h3 style="margin-top:12px">📅 மாசம்</h3><select id="expm" style="width:100%">${ms.map((x) => `<option value="${x}" ${x === EXPM ? 'selected' : ''}>${monTa2(x)}</option>`).join('')}</select>
  <div class="stat" style="margin:8px 0"><div class="l">${monTa2(EXPM)} மொத்த செலவு</div><div class="v neg">₹${f(tot)}</div></div>
  ${Object.keys(byCat).length ? `<div class="small muted">${Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => `${esc(expLab(c))} ₹${f(v)}`).join(' • ')}</div>` : ''}
  <div class="card" style="margin-top:8px">${list.map((x) => `<div class="row small"><span class="grow" ${act(() => expenseSheet(EXPM, x))} style="cursor:pointer">${x.date} • <b>${esc(expLab(x.cat))}</b> ✏️<div class="muted">${esc(x.mode || '')}${x.note ? ' • ' + esc(x.note) : ''}${x.gst ? ' • GST ₹' + f(x.gst) : ''}</div></span><b>₹${f(x.amount)}</b><button class="x" ${act(() => delRec('expense', x.id))}>✕</button></div>`).join('') || '<div class="muted">இந்த மாசம் செலவு இல்லை</div>'}</div>`);
  const sel = document.getElementById('expm'); if (sel) sel.onchange = () => expenseSheet(sel.value);
}
function reportSheet(m) {
  if (typeof m !== 'string' || !/^\d{4}-\d{2}$/.test(m)) m = B.today().slice(0, 7);
  const cs = costs(); const md = mode();
  const bills = D().bill.filter((b) => (B.BILL_TYPES[b.type]?.ledger === 1 || b.type === 'return') && b.date.slice(0, 7) === m);
  const byCust = {}; const byItem = {};
  for (const b of bills) { const p = B.billProfit(b, cs, md); const k = custOf(b.cust)?.name || b.cust_name || 'Cash'; byCust[k] = byCust[k] || { sale: 0, profit: 0 }; byCust[k].sale += p.sale; byCust[k].profit += p.profit;
    for (const l of b.lines || []) { const c = B.lineCalc(l, b.inter, b.inclusive); const sg = b.type === 'return' ? -1 : 1; byItem[l.name] = byItem[l.name] || { qty: 0, sale: 0, profit: 0 }; byItem[l.name].qty += sg * l.qty; byItem[l.name].sale += sg * c.taxable; byItem[l.name].profit += sg * (c.taxable - (cs[l.item] || 0) * l.qty); } }
  const exp = D().expense.filter((x) => String(x.date).slice(0, 7) === m).reduce((s, x) => s + Number(x.amount), 0) + D().staffpay.filter((x) => isPay(x) && (x.month || String(x.date).slice(0, 7)) === m).reduce((s, x) => s + Number(x.amount), 0); // salaries are a cost too
  const gp = Object.values(byCust).reduce((s, x) => s + x.profit, 0); const sale = Object.values(byCust).reduce((s, x) => s + x.sale, 0);
  const tab = (o) => `<table><tr><th></th><th>Sale</th><th>Profit</th><th>%</th></tr>${Object.entries(o).sort((a, b) => b[1].profit - a[1].profit).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${f(v.sale)}</td><td class="${v.profit >= 0 ? 'pos' : 'neg'}">${f(v.profit)}</td><td>${B.profitPct(v.profit, v.sale, v.sale - v.profit, md)}</td></tr>`).join('')}</table>`;
  sheet(`📊 ${m} report`, `<input type="month" id="repm" value="${m}" style="margin-bottom:8px"><div class="grid2"><div class="stat"><div class="l">Sale (taxable)</div><div class="v">₹${f(sale)}</div></div><div class="stat"><div class="l">Gross profit</div><div class="v pos">₹${f(gp)}</div></div><div class="stat"><div class="l">செலவு + சம்பளம்</div><div class="v neg">₹${f(exp)}</div></div><div class="stat"><div class="l">Net profit</div><div class="v ${gp - exp >= 0 ? 'pos' : 'neg'}">₹${f(gp - exp)}</div></div></div>
  <h3>Customer வாரியா profit</h3>${tab(byCust)}<h3>Item வாரியா profit</h3>${tab(byItem)}<div class="muted small" style="margin-top:8px">Profit = விற்ற விலை (GST இல்லாம) − landed cost. ${md === 'markup' ? 'Markup %' : 'Margin %'}.</div>`);
}
async function auditSheet() {
  const rows = await St.api('/audit');
  sheet('📜 Activity log', `<table><tr><th>நேரம்</th><th>யார்</th><th>என்ன</th></tr>${rows.map((r) => `<tr><td class="small">${new Date(r.ts).toLocaleString('en-IN')}</td><td>${esc(r.name || '')}<div class="muted small">${esc(r.ua)}</div></td><td>${esc(r.action)} ${esc(KINDS[r.kind]?.label || r.kind || '')}</td></tr>`).join('')}</table>`);
}


// ---------- suppliers ----------
const download = (name, text, type = 'application/json') => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); };
const csv = (rows) => '﻿' + rows.map((r) => r.map((v) => { const x = String(v ?? ''); return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; }).join(',')).join('\n');
function supplierSheet() {
  const bal = B.supplierBalances(D());
  sheet('🏭 Suppliers', `${D().supplier.sort((a, b) => (bal[b.id] || 0) - (bal[a.id] || 0)).map((x) => `<div class="row" ${act(() => supplierView(x))}><div class="grow"><b>${esc(x.name)}</b><div class="muted small">${esc(x.gstin || '')} ${esc(x.mobile || '')}</div></div><b class="${(bal[x.id] || 0) > 0 ? 'neg' : ''}">₹${f(bal[x.id] || 0)}</b></div>`).join('') || '<div class="muted">இல்லை — Purchase போடும்போது தானா சேரும்</div>'}
  <h3>➕ புது supplier</h3>${form([{ k: 'name', label: 'பெயர்', req: true }, { k: 'gstin', label: 'GSTIN' }, { k: 'mobile', label: 'Mobile' }, { k: 'opening', label: 'பழைய பாக்கி ₹', type: 'number' }], async (d) => { await saveRec('supplier', { name: d.name.trim(), gstin: d.gstin.toUpperCase().trim(), mobile: d.mobile, opening: Number(d.opening) || 0 }); supplierSheet(); })}`);
}
function supplierEdit(x) {
  sheet(`✏️ ${x.name}`, form([{ k: 'name', label: 'பெயர்', val: x.name, req: true, full: true }, { k: 'gstin', label: 'GSTIN', val: x.gstin || '' }, { k: 'mobile', label: 'Mobile', val: x.mobile || '' }, { k: 'opening', label: 'பழைய பாக்கி ₹ (app-க்கு முன்னாடி)', type: 'number', val: x.opening || '' }, { k: 'address', label: 'Address', val: x.address || '', full: true }], async (d) => {
    const nx = { ...x, name: d.name.trim(), gstin: String(d.gstin || '').toUpperCase().trim(), mobile: d.mobile || '', opening: Number(d.opening) || 0, address: d.address || '' }; await saveRec('supplier', nx); supplierView(D().supplier.find((s) => s.id === x.id) || nx); }));
}
function supplierView(x) {
  const bal = B.supplierBalances(D())[x.id] || 0;
  const rows = [...(Number(x.opening) ? [{ date: '', what: 'பழைய பாக்கி (opening)', dr: 0, cr: Number(x.opening) }] : []), ...D().purchase.filter((p) => p.supplier === x.id).map((p) => ({ date: p.date, what: `🚚 Purchase ${p.bill_no || ''} ›`, dr: 0, cr: p.total, paid: p.paid, pur: p })), ...D().suppay.filter((p) => p.supplier === x.id).map((p) => ({ date: p.date, what: `💸 Payment (${p.mode})${p.ref ? ' ' + p.ref : ''}`, dr: p.amount, cr: 0, pay: p })), ...B.histOf(D(), 'supplier', x.id).map(({ h }) => ({ date: h.date, what: `📋 ${h.note || (h.type === 'paid' ? 'பழைய payment' : 'பழைய bill')}`, dr: h.type === 'paid' ? h.amount : 0, cr: h.type === 'purchase' ? h.amount : 0, h }))].sort((a, b) => a.date.localeCompare(b.date));
  sheet(`🏭 ${x.name}`, `<div class="stat"><div class="l">கொடுக்க வேண்டியது</div><div class="v ${bal > 0 ? 'neg' : 'pos'}">₹${f(bal)}</div></div>${x.gstin || x.mobile ? `<div class="small muted" style="margin-top:6px">${esc(x.gstin || '')} ${x.mobile ? '📞 ' + esc(x.mobile) : ''}</div>` : ''}${can('supplier') ? `<button class="sec" style="width:100%;margin-top:8px" ${act(() => supplierEdit(x))}>✏️ Supplier விவரம் மாத்து</button>` : ''}
  <table style="margin-top:8px"><tr><th>தேதி</th><th>விவரம்</th><th>Bill</th><th>கொடுத்தது</th></tr>${rows.map((r) => `<tr ${r.h && can('hist') ? act(() => oldEntrySheet(r.h, x.name, 'supplier')) : r.pur ? act(() => purchaseView(r.pur)) : ''}><td>${r.date}</td><td>${esc(r.what)}${r.pay && can('suppay') ? ` <button class="x" ${act(() => delRec('suppay', r.pay.id))}>✕</button>` : ''}</td><td>${r.cr ? f(r.cr) : ''}</td><td>${r.dr ? f(r.dr) : r.paid ? f(r.paid) : ''}</td></tr>`).join('')}</table>
  <h3>💸 Supplier-க்கு payment</h3>${form([{ k: 'amount', label: 'தொகை ₹', type: 'number', req: true, val: bal > 0 ? bal : '' }, { k: 'mode', label: 'எப்படி', type: 'select', opts: ['upi', 'bank', 'cash', 'cheque'] }, { k: 'date', label: 'தேதி', type: 'date' }, { k: 'ref', label: 'UTR / cheque no' }], async (d) => { await saveRec('suppay', { supplier: x.id, sup_name: x.name, amount: Number(d.amount), mode: d.mode, date: d.date, ref: d.ref }); supplierView(x); })}${can('supplier') ? `<button class="sec" style="width:100%;margin-top:10px" ${act(() => delParty('supplier', x))}>🗑️ இந்த supplier-ஐ delete பண்ணு</button>` : ''}`);
}
// ---------- cash & bank ----------
function cashSheet() {
  const s = setting(); const cb = B.cashBook(D(), s); const nm = Object.fromEntries(cb.banks.map((b) => [b.id, b.name]));
  const noOpen = !s.opening || s.opening.cash === undefined;
  sheet('🏦 Cash & Bank', `${noOpen ? `<div class="alert yellow">⚠️ Cash / Bank opening balance இன்னும் போடல — அதனால balance மைனஸ்-ஆ தெரியலாம். ${isAdmin(R()) ? 'கீழ <b>⚙️ Bank accounts + opening balance</b>-ல app ஆரம்பிச்ச அன்னைக்கு கையில / bank-ல இருந்த பணத்தை போடுங்க.' : 'Admin-கிட்ட சொல்லுங்க.'}</div>` : ''}<button class="sec" style="width:100%;margin-bottom:8px" ${act(stmtSheet)}>📄 Bank statement match (PDF / Excel)</button>${cb.banks.map((b) => `<div class="row"><span class="grow">${esc(b.name)}</span><b class="${cb.bal[b.id] < 0 ? 'neg' : ''}">₹${f(cb.bal[b.id] || 0)}</b></div>`).join('')}<div class="row"><b class="grow">மொத்தம்</b><b>₹${f(Object.values(cb.bal).reduce((a, b) => a + b, 0))}</b></div>
  <h3>🔁 Transfer (cash → bank, bank → cash, owner எடுத்தது / போட்டது)</h3>${form([{ k: 'from', label: 'இருந்து', type: 'select', opts: [...cb.banks.map((b) => [b.id, b.name]), ['owner', 'Owner (நான் போட்டது)']] }, { k: 'to', label: 'க்கு', type: 'select', opts: [...cb.banks.map((b) => [b.id, b.name]), ['owner', 'Owner (நான் எடுத்தது)']], val: cb.banks[1]?.id }, { k: 'amount', label: 'தொகை ₹', type: 'number', req: true }, { k: 'date', label: 'தேதி', type: 'date' }, { k: 'note', label: 'Note', full: true }], async (d) => { if (d.from === d.to) throw new Error('ரெண்டும் ஒன்னா இருக்கு'); await saveRec('transfer', { from: d.from, to: d.to, amount: Number(d.amount), date: d.date, note: d.note || `${nm[d.from] || 'Owner'} → ${nm[d.to] || 'Owner'}` }); cashSheet(); })}
  ${isAdmin(R()) ? `<details ${noOpen ? 'open' : ''}><summary>⚙️ Bank accounts + opening balance</summary>${form([{ k: 'banks', label: 'Bank பெயர்கள் — ஒவ்வொன்னுக்கும் நடுவுல comma (,) போடுங்க. உதா: AXIS Current, SBI', val: (s.banks || []).map((b) => b.name).join(', '), full: true }, { k: 'cash_open', label: 'Cash opening ₹', type: 'number', val: s.opening?.cash || '' }, { k: 'bank_open', label: 'Bank opening ₹ (comma போட்டு, அதே வரிசையில)', val: (s.banks || []).map((b) => s.opening?.[b.id] || 0).join(', '), full: true }], async (d) => {
    const names = d.banks.split(',').map((x) => x.trim()).filter(Boolean); const banks = names.map((n) => ({ id: 'bk-' + n.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: n })); const ob = d.bank_open.split(',').map((x) => Number(x.trim()) || 0);
    await saveRec('setting', { ...s, id: 'main', banks, default_bank: banks[0]?.id || 'bank', opening: { cash: Number(d.cash_open) || 0, ...Object.fromEntries(banks.map((b, i) => [b.id, ob[i] || 0])) } }); cashSheet(); })}</details>` : ''}
  <h3>சமீபத்தியது</h3><table>${cb.rows.slice(-25).reverse().map((r) => `<tr><td>${r.date}</td><td>${esc(nm[r.acct] || r.acct)}</td><td>${esc(r.what)}</td><td class="${r.amt < 0 ? 'neg' : 'pos'}">${f(r.amt)}</td></tr>`).join('')}</table>
  ${closingList()}`);
}
function closingList() {
  const s = setting(); const list = [...D().cashclose].sort(byDate).slice(0, 10);
  return list.length ? `<h3>🔒 Cash closing</h3><table><tr><th>தேதி</th><th>யார்</th><th>எண்ணினது</th><th>இருக்கணும்</th><th>வித்தியாசம்</th></tr>${list.map((c) => { const exp = B.expectedCash(D(), s, c.date); const diff = B.r2(Number(c.counted) - exp); return `<tr><td>${c.date}</td><td>${esc(c.created_by || '')}</td><td>${f(c.counted)}</td><td>${f(exp)}</td><td class="${Math.abs(diff) > 1 ? 'neg' : 'pos'}">${diff > 0 ? '+' : ''}${f(diff)}</td></tr>`; }).join('')}</table>` : '';
}
function closingSheet() {
  const t = B.today(); const cashIn = D().payment.filter((p) => p.date === t && p.mode === 'cash' && p.dir !== 'out').reduce((a, p) => a + Number(p.amount), 0);
  const expect = money() ? B.expectedCash(D(), setting(), t) : null;
  sheet('🔒 இன்னைக்கு cash closing', `<div class="stat"><div class="l">இன்னைக்கு cash வசூல் (bill / payment)</div><div class="v">₹${f(cashIn)}</div></div>${expect !== null ? `<div class="stat" style="margin-top:6px"><div class="l">கையில இருக்கணும் (opening + வந்தது − போனது)</div><div class="v">₹${f(expect)}</div></div>` : ''}
  <p class="small muted">கல்லாவுல இருக்கிற cash-ஐ எண்ணி போடுங்க. வித்தியாசம் இருந்தா Admin-க்கு தெரியும்.</p>${form([{ k: 'counted', label: 'எண்ணின cash ₹', type: 'number', req: true }, { k: 'note', label: 'Note' }], async (d) => {
    await saveRec('cashclose', { date: t, counted: Number(d.counted), note: d.note }); if (expect !== null && Math.abs(Number(d.counted) - expect) > 1) toast(`⚠️ வித்தியாசம் ₹${f(Number(d.counted) - expect)}`); closeSheet(); })}${money() ? closingList() : ''}`);
}
// ---------- 👷 staff, salary, advance ----------
const KIND_TA = { salary: '💰 சம்பளம்', allowance: '🛵 Allowance', advance: '🤝 Advance', recover: '↩️ Advance கழிச்சது' };
const ALW = [['petrol', 'Petrol'], ['batta', 'Batta (தினசரி)'], ['phone', 'Phone'], ['food', 'சாப்பாடு'], ['bonus', 'Bonus / Incentive'], ['other', 'மற்றவை']];
const isPay = (x) => x.kind === 'salary' || x.kind === 'allowance'; // money that is the staff's cost (advance is a loan)
const monTa2 = (m) => (m ? new Date(m + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
// every staff name: saved staff + people given app access + names already paid
function staffList() {
  const m = new Map(); const key = (n) => String(n || '').trim().toLowerCase();
  for (const x of D().staff || []) if (x.name && !x.left) m.set(key(x.name), { ...x, rec: x });
  for (const u of USERS || []) if (u.status === 'active' && !u.roles.includes('admin') && !m.has(key(u.name))) m.set(key(u.name), { name: u.name, from: 'app' });
  for (const p of D().staffpay) if (p.name && !m.has(key(p.name)) && !(D().staff || []).some((x) => key(x.name) === key(p.name) && x.left)) m.set(key(p.name), { name: p.name });
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
}
function staffSum(name) {
  const r = D().staffpay.filter((x) => String(x.name).trim().toLowerCase() === String(name).trim().toLowerCase()); const ym = B.today().slice(0, 7);
  const adv = r.filter((x) => x.kind === 'advance').reduce((a, x) => a + Number(x.amount), 0) - r.filter((x) => x.kind === 'recover').reduce((a, x) => a + Number(x.amount), 0);
  const inM = (x) => (x.month || String(x.date).slice(0, 7)) === ym; const month = r.filter((x) => x.kind === 'salary' && inM(x)).reduce((a, x) => a + Number(x.amount), 0); const alw = r.filter((x) => x.kind === 'allowance' && inM(x)).reduce((a, x) => a + Number(x.amount), 0);
  return { r: r.sort(byDate), adv, month, alw };
}
function staffPaySheet() {
  if (!USERS && isAdmin(R())) St.listUsers().then((u) => { USERS = u; USERS_AT = Date.now(); if (document.querySelector('#sheet h2')?.textContent.includes('சம்பளம்')) staffPaySheet(); }).catch(() => {});
  const staff = staffList(); const list = [...D().staffpay].sort(byDate); const ym = B.today().slice(0, 7);
  setTimeout(() => attMonthBox('attsum', ym), 0);
  sheet('👷 சம்பளம் / Advance', `<div id="attsum"></div>
  <h3>Staff (${staff.length})</h3><div class="card">${staff.map((x) => { const s = staffSum(x.name); return `<div class="row" ${act(() => staffView(x.name))} style="cursor:pointer"><span class="grow"><b>${esc(x.name)}</b><div class="muted small">${x.salary ? 'மாச சம்பளம் ₹' + f(x.salary) + ' • ' : ''}${x.allowance ? 'Allowance ₹' + f(x.allowance) + ' • ' : ''}${x.batta ? 'Batta ₹' + f(x.batta) + '/நாள் • ' : ''}இந்த மாசம் குடுத்தது ₹${f(s.month + s.alw)}${s.adv ? ' • Advance மீதி ₹' + f(s.adv) : ''}</div></span><span class="muted">›</span></div>`; }).join('') || '<div class="muted">இன்னும் staff இல்லை — கீழ ➕ புது staff</div>'}</div>
  <button class="sec" style="width:100%;margin:8px 0" ${act(() => staffEdit(null))}>➕ புது staff சேர்</button>
  <h3>💸 சம்பளம் / Advance போடு</h3>
  ${staff.length ? form([{ k: 'name', label: 'Staff', type: 'select', opts: staff.map((x) => x.name), full: true }, { k: 'kind', label: 'என்ன', type: 'select', opts: [['salary', 'சம்பளம்'], ['allowance', 'Allowance (petrol / batta / phone…)'], ['advance', 'Advance குடுத்தது'], ['recover', 'Advance சம்பளத்துல கழிச்சது']] }, { k: 'alw', label: 'Allowance வகை (allowance-க்கு மட்டும்)', type: 'select', opts: ALW }, { k: 'month', label: 'எந்த மாசத்துக்கு', type: 'month', val: ym }, { k: 'amount', label: 'தொகை ₹ (காலியா விட்டா மாச சம்பளம் / allowance)', type: 'number' }, { k: 'mode', label: 'எப்படி', type: 'select', opts: [['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank']] }, { k: 'date', label: 'குடுத்த தேதி', type: 'date' }, { k: 'note', label: 'Note', full: true }], async (d) => {
    const st = staff.find((x) => x.name === d.name); const amount = Number(d.amount) || (d.kind === 'salary' ? Number(st?.salary) : d.kind === 'allowance' ? (d.alw === 'batta' ? await battaFor(st, d.month || ym) : Number(st?.allowance)) : 0) || 0; if (!(amount > 0)) throw new Error('தொகை போடுங்க');
    await saveRec('staffpay', { name: d.name, kind: d.kind, alw: d.kind === 'allowance' ? d.alw : undefined, amount, mode: d.kind === 'recover' ? 'credit' : d.mode, date: d.date || B.today(), month: d.month || String(d.date || B.today()).slice(0, 7), note: d.note || '' }); staffPaySheet(); }) : '<div class="muted small">முதல்ல ➕ புது staff சேர்த்துட்டு சம்பளம் போடுங்க.</div>'}
  <h3>சமீபத்தியது</h3><div class="card">${list.slice(0, 20).map(payRow).join('') || '<div class="muted">இன்னும் இல்லை</div>'}</div>`);
}
const payRow = (x) => `<div class="row small"><span class="grow">${x.date} • <b>${esc(x.name)}</b> • ${KIND_TA[x.kind] || x.kind}${x.kind === 'allowance' && x.alw ? ' – ' + (ALW.find((a) => a[0] === x.alw)?.[1] || x.alw) : ''}${isPay(x) && x.month ? ' (' + monTa2(x.month) + ')' : ''}<div class="muted">${esc(x.mode || '')}${x.note ? ' • ' + esc(x.note) : ''}</div></span><b>₹${f(x.amount)}</b>${can('staffpay') ? `<button class="x" ${act(() => delRec('staffpay', x.id))}>✕</button>` : ''}</div>`;
// batta for a month = days present (attendance) × batta per day
async function battaFor(st, mon) {
  if (!st?.batta) return 0; let days = 0; try { days = (await attMonth(mon)).find((b) => b.name.trim().toLowerCase() === st.name.trim().toLowerCase())?.days || 0; } catch { /* offline */ }
  if (!days) throw new Error(`${st.name}-க்கு ${monTa2(mon)} attendance இல்லை — நாள் × ₹${f(st.batta)} தொகையை நீங்களே போடுங்க`);
  toast(`🛵 ${days} நாள் × ₹${f(st.batta)} = ₹${f(days * st.batta)}`); return days * st.batta;
}
function staffView(name) {
  const x = staffList().find((s) => s.name === name) || { name }; const s = staffSum(name); const by = {};
  for (const p of s.r) { const m = isPay(p) ? p.month || String(p.date).slice(0, 7) : String(p.date).slice(0, 7); (by[m] = by[m] || []).push(p); }
  sheet(`👷 ${name}`, `<div class="grid2"><div class="stat"><div class="l">மாச சம்பளம்</div><div class="v">${x.salary ? '₹' + f(x.salary) : '—'}</div></div><div class="stat"><div class="l">Advance மீதி</div><div class="v ${s.adv > 0 ? 'neg' : ''}">₹${f(s.adv)}</div></div></div>${x.allowance || x.batta ? `<div class="small muted" style="margin-top:6px">🛵 ${x.allowance ? 'Allowance ₹' + f(x.allowance) + '/மாசம்' : ''}${x.allowance && x.batta ? ' • ' : ''}${x.batta ? 'Batta ₹' + f(x.batta) + '/நாள் (வந்த நாள் × batta)' : ''}</div>` : ''}
  ${x.mobile ? `<div class="small muted" style="margin:6px 0">📞 ${esc(x.mobile)}${x.join ? ' • சேர்ந்தது ' + x.join : ''}</div>` : ''}
  <button class="sec" style="width:100%;margin:8px 0" ${act(() => staffEdit(x.rec || { name }))}>✏️ விவரம் மாத்து</button>
  <h3>மாசம் மாசமா</h3>${Object.keys(by).sort().reverse().map((m) => { const r = by[m]; const sal = r.filter((p) => p.kind === 'salary').reduce((a, p) => a + Number(p.amount), 0); const al = r.filter((p) => p.kind === 'allowance').reduce((a, p) => a + Number(p.amount), 0); return `<div class="card" style="margin-bottom:8px"><div class="row"><b class="grow">${monTa2(m)}</b><span class="small">${al ? 'Allowance ₹' + f(al) + ' • ' : ''}சம்பளம் ₹${f(sal)}${x.salary && sal < x.salary ? ` <span class="neg">(₹${f(x.salary - sal)} குறைவு)</span>` : ''}</span></div>${r.map(payRow).join('')}</div>`; }).join('') || '<div class="muted">இன்னும் சம்பளம் போடல</div>'}`);
}
function staffEdit(rec) {
  sheet(rec?.id ? `✏️ ${rec.name}` : '➕ புது staff', form([{ k: 'name', label: 'பெயர்', val: rec?.name || '', req: true, full: true }, { k: 'salary', label: 'மாச சம்பளம் ₹', type: 'number', val: rec?.salary ?? '' }, { k: 'allowance', label: 'மாச allowance ₹ (petrol / phone…)', type: 'number', val: rec?.allowance ?? '' }, { k: 'batta', label: 'Batta ₹ ஒரு நாளுக்கு', type: 'number', val: rec?.batta ?? '' }, { k: 'mobile', label: 'Mobile', val: rec?.mobile || '' }, { k: 'join', label: 'சேர்ந்த தேதி', type: 'date', val: rec?.join || '' }, { k: 'role', label: 'வேலை (உதா: Salesman)', val: rec?.role || '' }], async (d) => {
    const name = d.name.trim(); if (!name) throw new Error('பெயர் போடுங்க');
    if (!rec?.id && (D().staff || []).some((x) => x.name.trim().toLowerCase() === name.toLowerCase() && !x.left)) throw new Error('இந்த பெயர்ல staff ஏற்கனவே இருக்கு');
    const old = rec?.name; await saveRec('staff', { ...(rec?.id ? rec : {}), name, salary: Number(d.salary) || 0, allowance: Number(d.allowance) || 0, batta: Number(d.batta) || 0, mobile: d.mobile || '', join: d.join || '', role: d.role || '' });
    if (old && old !== name) for (const p of D().staffpay.filter((p) => p.name === old)) await St.save('staffpay', { ...p, name }); // renamed: keep the history with the person
    staffPaySheet(); }) + (rec?.id ? `<button class="sec" style="width:100%;margin-top:8px" ${act(async () => { if (!confirm(rec.name + ' வேலையை விட்டுட்டாங்களா? List-ல இருந்து மறைக்கும் (பழைய சம்பள கணக்கு அப்படியே இருக்கும்)')) return; await saveRec('staff', { ...rec, left: B.today() }); staffPaySheet(); })}>🚪 வேலையை விட்டுட்டாங்க</button>` : ''));
}
// ---------- GST ----------
function gstSheet(ym = B.today().slice(0, 7)) {
  const s = setting(); const g = B.gstr3b(D(), s, ym); const g1 = B.gstr1(D(), s, ym);
  sheet(`🧾 GST — ${ym}`, `<input id="gstym" type="month" value="${ym}" style="margin-bottom:8px">
  <h3>GSTR-3B (கணக்கு)</h3><table><tr><th></th><th>IGST</th><th>CGST</th><th>SGST</th></tr><tr><td>Sales GST</td><td>${f2(g.outward.iamt)}</td><td>${f2(g.outward.camt)}</td><td>${f2(g.outward.samt)}</td></tr><tr><td>Input credit</td><td>${f2(g.itc.iamt)}</td><td>${f2(g.itc.camt)}</td><td>${f2(g.itc.samt)}</td></tr><tr><th>கட்டணும்</th><th>${f2(g.payable.iamt)}</th><th>${f2(g.payable.camt)}</th><th>${f2(g.payable.samt)}</th></tr></table>
  <div class="big" style="margin:8px 0">₹${f(g.total_payable)} <span class="small muted">கட்ட வேண்டிய GST</span></div>${g.carry_igst ? `<div class="small">அடுத்த மாசத்துக்கு IGST credit ₹${f2(g.carry_igst)}</div>` : ''}<div class="small muted">Taxable sales ₹${f2(g.outward.txval)}</div>
  <h3>GSTR-1</h3><div class="small">B2B invoices: ${g1.b2b.reduce((a, x) => a + x.inv.length, 0)} • B2C rows: ${g1.b2cs.length} • HSN: ${g1.hsn.data.length} • Credit notes: ${g1.cdnr.length}</div>
  <div class="grid2" style="margin-top:8px"><button ${act(() => download(`GSTR1_${g1.fp}.json`, JSON.stringify(g1, null, 1)))}>⬇️ GSTR-1 JSON</button><button class="sec" ${act(() => download(`GSTR1_HSN_${g1.fp}.csv`, csv([['HSN', 'Description', 'UQC', 'Qty', 'Rate', 'Taxable', 'IGST', 'CGST', 'SGST', 'Total'], ...g1.hsn.data.map((h) => [h.hsn_sc, h.desc, h.uqc, h.qty, h.rt, h.txval, h.iamt, h.camt, h.samt, h.val])]), 'text/csv'))}>⬇️ HSN CSV</button>
  <button class="sec" ${act(() => download(`Sales_${ym}.csv`, csv([['Bill no', 'Date', 'Customer', 'GSTIN', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total'], ...D().bill.filter((b) => b.date.slice(0, 7) === ym && ['invoice', 'cash', 'return'].includes(b.type)).sort((a, b) => a.date.localeCompare(b.date)).map((b) => [b.no, b.date, b.cust_name, custOf(b.cust)?.gstin || '', (b.type === 'return' ? -1 : 1) * b.taxable, b.cgst, b.sgst, b.igst, (b.type === 'return' ? -1 : 1) * b.total])]), 'text/csv'))}>⬇️ Sales register</button>
  <button class="sec" ${act(() => download(`Purchase_${ym}.csv`, csv([['Supplier', 'GSTIN', 'Bill no', 'Date', 'Taxable', 'GST', 'Extra', 'Total'], ...D().purchase.filter((p) => p.date.slice(0, 7) === ym).map((p) => [p.sup_name, D().supplier.find((x) => x.id === p.supplier)?.gstin || '', p.bill_no, p.date, p.taxable, p.tax, p.extra, p.total])]), 'text/csv'))}>⬇️ Purchase register</button></div>
  <div class="small muted" style="margin-top:6px">இந்த file-களை auditor-கிட்ட குடுங்க / GST portal offline tool-ல சரி பார்த்து upload பண்ணுங்க. App நேரடியா file பண்ணாது.</div>
  <h3>GSTR-2B match</h3><p class="small muted">GST portal-ல இருந்து GSTR-2B JSON download பண்ணி இங்க போடுங்க.</p><input type="file" id="g2b" accept=".json,application/json"><div id="g2bout"></div>`);
}
document.addEventListener('change', async (e) => {
  if (e.target.id === 'billm') { Q.bm = e.target.value; render(); return; }
  if (e.target.id === 'gstym') { gstSheet(e.target.value); return; }
  if (e.target.id === 'repm') { reportSheet(e.target.value || B.today().slice(0, 7)); return; }
  if (e.target.id === 'g2b' && e.target.files[0]) {
    try { const m = B.match2b(D(), JSON.parse(await e.target.files[0].text())); const li = (x) => `<div class="row small"><span class="grow">${esc(x.supplier)} • ${esc(x.no)}</span><b>₹${f(x.val ?? x.portal)}</b></div>`;
      $('#g2bout').innerHTML = `<div class="alert green">✅ ${m.matched.length} bills match</div>${m.mismatch.length ? `<div class="alert yellow">🟡 தொகை வேற: ${m.mismatch.map((x) => `${esc(x.no)} portal ₹${f(x.portal)} / books ₹${f(x.books)}`).join(', ')}</div>` : ''}${m.onlyBooks.length ? `<div class="alert red">🔴 Supplier upload பண்ணல — input credit கிடைக்காது:</div>${m.onlyBooks.map(li).join('')}` : ''}${m.onlyPortal.length ? `<div class="alert yellow">🟡 Portal-ல இருக்கு, நம்ம books-ல இல்லை:</div>${m.onlyPortal.map(li).join('')}` : ''}`;
    } catch (err) { $('#g2bout').innerHTML = `<div class="alert red">❌ ${esc(err.message)}</div>`; }
  }
});


// ---------- Excel import, QR labels, camera scan ----------
function loadScript(src) { return new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)) return res(); const sc = document.createElement('script'); sc.src = src; sc.onload = res; sc.onerror = () => rej(new Error('load ' + src)); document.head.appendChild(sc); }); }
function importPick(what) { pickFile('.xlsx,.xls,.csv,.pdf,application/pdf', (f) => importFile(f, what)); }
async function importFile(file, what) {
  const rows = isPdf(file) ? pdfTable(await pdfLines(file), what === 'item' ? /item|product|description|particulars|name/i : /party|customer|shop|dealer|client|name/i) : await sheetRows(file, (r) => B.importRows(r, what).length);
  importPreview(rows, what);
}
// tick lists: nothing is added until the owner ticks it
const ticked = (cls) => [...document.querySelectorAll('input.' + cls)].filter((c) => c.checked).map((c) => +c.dataset.k);
const tickCount = (cls) => document.querySelectorAll('.' + cls + '-n').forEach((e) => { e.textContent = ticked(cls).length; });
const tickBar = (cls) => `<div style="display:flex;gap:6px;margin:6px 0"><button class="sec" ${act(() => { document.querySelectorAll('input.' + cls).forEach((c) => { c.checked = true; }); tickCount(cls); })}>☑️ எல்லாம் tick</button><button class="sec" ${act(() => { document.querySelectorAll('input.' + cls).forEach((c) => { c.checked = false; }); tickCount(cls); })}>⬜ எல்லாம் எடு</button><span class="small muted" style="align-self:center">✔ <b class="${cls}-n">0</b></span></div>`;
document.addEventListener('change', (e) => { const c = e.target; if (c.type === 'checkbox') for (const k of ['imck', 'imup', 'ivck', 'dpck', 'ufck', 'hick', 'hdck', 'hpck', 'cmck']) if (c.classList.contains(k)) tickCount(k); });
function importPreview(rows, what) {
  const list = B.importRows(rows, what);
  if (!list.length) throw new Error('இந்த file-ல பெயர் column கண்டுபிடிக்க முடியல — முதல் வரியில "Name" மாதிரி heading வேணும்');
  const byName = new Map(D()[what].map((x) => [normName(x.name), x])); const fresh = list.filter((x) => !byName.has(normName(x.name)));
  // items already in the app: show what the file would change (landed cost, retail rate, GST) — only ticked ones change
  const cs = costs(); const ups = what !== 'item' ? [] : list.map((x) => { const it = byName.get(normName(x.name)); if (!it) return null; const ch = [];
    if (money() && x.cost > 0 && Math.abs(x.cost - (cs[it.id] || 0)) >= 0.01) ch.push({ k: 'cost', from: cs[it.id] || 0, to: x.cost, lab: 'Landed' });
    if (prices() && x.rate?.retail > 0 && Number(x.rate.retail) !== Number(it.rate?.retail || 0)) ch.push({ k: 'retail', from: Number(it.rate?.retail || 0), to: Number(x.rate.retail), lab: 'Retail' });
    if (x.gst >= 0 && x.gst !== '' && Number(x.gst) !== Number(it.gst)) ch.push({ k: 'gst', from: Number(it.gst), to: Number(x.gst), lab: 'GST %' });
    return ch.length ? { it, ch } : null; }).filter(Boolean);
  const same = list.length - fresh.length - ups.length;
  sheet('📥 Import', `<p>${list.length} ${what === 'item' ? 'items' : 'customers'} கிடைச்சது • புதுசு <b>${fresh.length}</b>${what === 'item' ? ` • மாற்றம் <b>${ups.length}</b> • மாற்றம் இல்லாதது ${same}` : ` • ஏற்கனவே இருக்கிறது ${list.length - fresh.length} (மாத்தாது)`}</p><p class="small muted">பார்த்து சரியானதை மட்டும் ✔ tick பண்ணுங்க. Tick பண்ணினது மட்டும் தான் சேரும் / மாறும்.</p>
  ${ups.length ? `<h3>🔄 ஏற்கனவே இருக்கிற items — மாற்றம் (${ups.length})</h3>${tickBar('imup')}<div class="card">${ups.map((u, k) => `<label class="row small" style="gap:8px"><input type="checkbox" class="imup" data-k="${k}"><span class="grow"><b>${esc(u.it.name)}</b><div class="muted">${u.ch.map((c) => `${c.lab} ${c.k === 'gst' ? c.from : '₹' + f2(c.from)} → <b style="color:var(--fg)">${c.k === 'gst' ? c.to : '₹' + f2(c.to)}</b>`).join(' • ')}</div></span></label>`).join('')}</div>` : ''}
  ${fresh.length ? `<h3>➕ புது ${what === 'item' ? 'items' : 'customers'} (${fresh.length})</h3>${tickBar('imck')}<div class="card">${fresh.map((x, k) => `<label class="row small" style="gap:8px"><input type="checkbox" class="imck" data-k="${k}"><span class="grow">${esc(x.name)}${x.cat ? ` <span class="muted">• ${esc(x.cat)}</span>` : ''}</span><span>${what === 'item' ? `₹${f(x.rate.retail || x.mrp)}${x.cost ? ' • landed ₹' + f2(x.cost) : ''}${x.opening ? ' • stock ' + f(x.opening) : ''}` : `${esc(x.mobile)}${x.opening ? ' • ₹' + f(x.opening) : ''}`}</span></label>`).join('')}</div>` : ''}
  <button style="width:100%;margin-top:8px" ${act(async () => {
    const pick = ticked('imck'); const upk = ticked('imup'); if (!pick.length && !upk.length) throw new Error('ஒன்னையாவது ✔ tick பண்ணுங்க');
    const now = new Set(D()[what].map((x) => normName(x.name)));
    const objs = pick.map((k) => fresh[k]).filter((x) => { const n = normName(x.name); if (now.has(n)) return false; now.add(n); return true; }).map((x) => { const { cost, ...rest } = x; return { ...rest, id: St.newId(), _cost: cost }; });
    if (objs.length) {
      await St.saveMany(what, objs.map(({ _cost, ...o }) => (prices() ? o : { ...o, rate: undefined, mrp: undefined })));
      if (what === 'item' && money()) { const c2 = objs.filter((o) => o._cost > 0).map((o) => ({ id: 'cost-' + o.id, item: o.id, cost: o._cost, date: B.today(), how: 'import' })); if (c2.length) await St.saveMany('itemcost', c2); }
    }
    let n = 0;
    for (const k of upk) { const u = ups[k]; const cur = itemOf(u.it.id) || u.it; const c = u.ch.find((x) => x.k === 'cost'); const r = u.ch.find((x) => x.k === 'retail'); const g = u.ch.find((x) => x.k === 'gst');
      if (c) { const old = D().itemcost.find((x) => x.item === cur.id); await St.save('itemcost', { ...(old || { id: 'cost-' + cur.id, item: cur.id }), cost: c.to, date: B.today(), how: 'import' }); }
      if (r || g) await St.save('item', { ...cur, ...(r ? { rate: { ...(cur.rate || {}), retail: r.to } } : {}), ...(g ? { gst: g.to } : {}) });
      if (++n % 10 === 0) toast(`🔄 ${n}/${upk.length}…`); }
    closeSheet(); toast(`✅ ${objs.length} புது • ${n} மாற்றம்`); render(); })}>✅ Tick பண்ணினதை சேர் / மாத்து</button>`);
}
// ---------- PDF / Excel reading (on this phone only — the file never goes to the server) ----------
const isPdf = (file) => /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
// iPhone Safari: the file box must sit in the page until a file is picked, or the pick is lost
function pickFile(accept, fn) {
  document.getElementById('pickf')?.remove();
  const i = document.createElement('input'); i.type = 'file'; i.id = 'pickf'; i.accept = accept; i.style.cssText = 'position:fixed;left:-1000px;top:0;opacity:0;width:1px;height:1px';
  i.addEventListener('change', async () => { const f = i.files && i.files[0]; if (!f) return; toast('⏳ ' + f.name + ' படிக்கிறேன்…'); try { await fn(f); } catch (e) { toast('❌ ' + (e.message || e)); } finally { i.remove(); } });
  document.body.appendChild(i); i.click();
}
function csvRows(text) { return text.split(/\r?\n/).map((l) => { const r = []; let fld = ''; let q = false; for (const c of l) { if (q) { if (c === '"') q = false; else fld += c; } else if (c === '"') q = true; else if (c === ',') { r.push(fld); fld = ''; } else fld += c; } r.push(fld); return r; }); }
async function sheetRows(file, score = (r) => r.length) {
  if (/\.csv$/i.test(file.name)) return csvRows(await file.text());
  await loadScript('/vendor/xlsx.full.min.js'); const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' }); let best = [];
  for (const sn of wb.SheetNames) { const r = window.XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: '' }); if (score(r) > score(best)) best = r; }
  return best;
}
const isImg = (file) => /^image\//.test(file.type) || /\.(jpe?g|png|heic|heif|webp)$/i.test(file.name);
const ocrTick = (p) => toast('🔎 Photo-ல இருந்து எழுத்து படிக்கிறேன்… ' + Math.round(p * 100) + '%');
async function ocrMod() { try { return await import('/lib/ocr.js'); } catch (e) { throw new Error('Photo reader load ஆகல — internet சரி பார்த்து மறுபடி முயற்சி பண்ணுங்க'); } }
// photo bill (JPG / PNG / iPhone photo) → same lines as a PDF; read on this phone only
async function imgLines(file) { toast('🔎 Photo படிக்கிறேன் (முதல் தடவை கொஞ்சம் நேரம் ஆகும்)…'); const L = await (await ocrMod()).ocrImageFile(file, ocrTick); if (!L.length) throw new Error('Photo-ல எழுத்து எதுவும் படிக்க முடியல — தெளிவா, நேரா எடுத்த photo போடுங்க'); L.ocr = true; return L; }
async function pdfLines(file) {
  if (isImg(file)) return imgLines(file);
  let pdfjs; try { pdfjs = await import('/vendor/pdf.min.mjs'); } catch (e) { throw new Error('PDF reader load ஆகல — internet சரி பார்த்து மறுபடி முயற்சி பண்ணுங்க'); } pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
  const data = await file.arrayBuffer(); let doc;
  try { doc = await pdfjs.getDocument({ data: data.slice(0) }).promise; }
  catch (e) { if (!/password/i.test(e.name + e.message)) throw e; const pw = prompt('இந்த PDF-க்கு password இருக்கு:'); if (!pw) throw new Error('Password இல்லாம திறக்க முடியாது'); doc = await pdfjs.getDocument({ data: data.slice(0), password: pw }).promise; }
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent(); const byY = new Map();
    for (const it of tc.items) { if (!it.str || !it.str.trim()) continue; const y = Math.round(it.transform[5] / 3); if (!byY.has(y)) byY.set(y, []); byY.get(y).push({ x: it.transform[4], w: it.width, s: it.str }); }
    [...byY.entries()].sort((a, b) => b[0] - a[0]).forEach(([, its]) => lines.push(its));
  }
  if (!lines.length) { // scan / photo inside a PDF: draw each page (max 3) and read the picture
    toast('🔎 இது photo PDF — படத்துல இருந்து எழுத்து படிக்கிறேன் (முதல் தடவை கொஞ்சம் நேரம் ஆகும்)…'); const O = await ocrMod();
    for (let p = 1; p <= Math.min(3, doc.numPages); p++) { const pg = await doc.getPage(p); const vp0 = pg.getViewport({ scale: 1 }); const vp = pg.getViewport({ scale: Math.min(4, 2200 / vp0.width) }); const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height); await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise; lines.push(...await O.ocrCanvas(c, ocrTick)); }
    if (!lines.length) throw new Error('இந்த PDF-ல எழுத்து எதுவும் படிக்க முடியல — தெளிவான photo / original PDF போடுங்க');
    lines.ocr = true;
  }
  return lines;
}
const plain = (lines) => lines.map((l) => [...l].sort((a, b) => a.x - b.x).map((t) => t.s).join(' '));

const chSlot = (n) => /pack/i.test(n) ? 'Packing' : /print/i.test(n) ? 'Printing' : /load|handling/i.test(n) ? 'Loading / unloading' : 'Transport';
// purchase / sales invoice PDF → check screen → Purchase screen or Bill screen
let INV = null;
async function invoiceFromPdf(file, mode) { const L = await pdfLines(file); const r = parseInvoice(L, { own_gstin: setting().gstin }); r.ocr = !!L.ocr; if (!r.lines.length) throw new Error('இந்த PDF-ல item table கண்டுபிடிக்க முடியல'); invSheet(r, mode); }
function invSheet(r, mode) {
  const pur = mode === 'purchase'; r.charges = r.charges || [];
  if (!pur && r.charges.length) { r.lines = [...r.lines, ...r.charges.map((x) => ({ name: x.name, hsn: '', qty: 1, unit: 'nos', rate: x.amt, gst: r.no_tax ? 0 : 18, disc: 0, amount: x.amt }))]; r.charges = []; }
  INV = { r, mode }; const list = pur ? D().supplier : D().customer;
  const party = list.find((x) => r.party_gstin && x.gstin === r.party_gstin) || list.find((x) => r.party && x.name.toLowerCase() === r.party.toLowerCase());
  const supName = party?.name || r.party || ''; const lines = r.lines.map((l) => { const m = findItem(l.name, D().item, pur ? supName : ''); return { ...l, match: m.item, how: m.how }; }); INV.nw = new Set(); const calc = B.billTotals(lines.map((l) => ({ qty: l.qty, rate: l.rate, gst: l.gst, disc: l.disc })), {}); const chT = r.charges.reduce((a, x) => a + x.amt * (1 + (r.no_tax ? 0 : 0.18)), 0);
  const dup = r.bill_no && (pur ? D().purchase.some((p) => p.bill_no === r.bill_no && (!party || p.supplier === party.id)) : D().bill.some((b) => b.no === r.bill_no));
  sheet(pur ? '📄 Purchase invoice' : '📄 Sales invoice', `${r.ocr ? '<div class="alert yellow">📷 Photo-ல இருந்து படிச்சது — பெயர், bill no, qty, rate எல்லாம் ஒரு தடவை சரி பாருங்க</div>' : ''}${dup ? '<div class="alert yellow">🟡 இந்த bill no ஏற்கனவே இருக்கு — duplicate-ஆ இருக்கலாம்</div>' : ''}
  <div class="grid2"><input id="ivp" list="ivplist" placeholder="${pur ? 'Supplier' : 'Customer'}" value="${esc(party?.name || r.party)}"><datalist id="ivplist">${list.map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist><input id="ivg" placeholder="GSTIN" value="${esc(party?.gstin || r.party_gstin)}"></div>
  <div class="grid2" style="margin-top:6px"><input id="ivn" placeholder="Bill no" value="${esc(r.bill_no)}"><input id="ivd" type="date" value="${esc(r.date || B.today())}"></div>
  ${party ? '' : `<div class="small muted" style="margin-top:4px">🆕 புது ${pur ? 'supplier' : 'customer'}-ஆ சேரும்</div>`}<datalist id="ivitems">${D().item.map((i) => `<option value="${esc(i.name)}">`).join('')}</datalist>
  <p class="small muted">ஒவ்வொரு வரியையும் பார்த்து ✔ tick பண்ணுங்க. Tick பண்ணினது மட்டும் தான் சேரும்.</p>${tickBar('ivck')}${lines.map((l, i) => `<div class="line"><label class="small" style="display:flex;gap:8px;align-items:center"><input type="checkbox" class="ivck" data-k="${i}"><span class="muted">${pur ? 'Supplier பெயர்' : 'PDF'}: <b>${esc(l.name)}</b></span></label><div class="small" id="ivh${i}">${l.how === 'alias' ? '✅ நம்ம item: ' + esc(l.match.name) : l.how === 'guess' ? '🟡 இது தானா? சரி பாருங்க' : '🔴 நம்ம item-ஐ select பண்ணுங்க, இல்லைன்னா 🆕'}</div><div style="display:flex;gap:6px"><input id="ivi${i}" list="ivitems" placeholder="நம்ம item…" value="${esc(l.match?.name || '')}" style="flex:1"><button class="sec" ${act(() => { $('#ivi' + i).value = l.name; INV.nw.add(i); $('#ivh' + i).textContent = '🆕 புது item-ஆ சேரும்'; })}>🆕</button></div><div class="nums"><label>Qty<input id="ivq${i}" type="number" value="${esc(l.qty)}"></label><label>Rate (GST இல்லாம)<input id="ivr${i}" type="number" value="${esc(l.rate)}"></label><label>GST %<input id="ivt${i}" type="number" value="${esc(l.gst)}"></label></div></div>`).join('')}
  ${r.charges.length ? `<h3 style="margin-top:10px">🚚 Charges — landed cost-ல சேரும் (stock item இல்லை)</h3>${r.charges.map((x, k) => `<label class="line small" style="display:flex;gap:8px;align-items:center"><input type="checkbox" class="ivch" data-k="${k}" checked><span class="grow">${esc(x.name)} → <b>${esc(chSlot(x.name))}</b></span><b>₹${f(x.amt)}</b></label>`).join('')}` : ''}
  <div class="card" style="margin-top:8px"><div class="tot"><span>கணக்கு (GST சேர்த்து)</span><span>₹${f(calc.total + chT)}</span></div>${r.total ? `<div class="tot"><span>${r.ocr ? 'Photo' : 'PDF'}-ல மொத்தம்</span><span>₹${f(r.total)}</span></div>${Math.abs(calc.total + chT - r.total) > 2 ? `<div class="warn">⚠️ தொகை match ஆகல — rate / GST சரி பாருங்க${pur ? ' (transport மாதிரி charges அடுத்த screen-ல சேருங்க)' : ''}</div>` : ''}` : ''}</div>
  <button style="width:100%" ${act(invGo)}>➡️ Tick பண்ணின <span class="ivck-n">0</span> வரி ${pur ? 'Purchase' : 'Bill'} screen-க்கு</button>`);
}
async function invGo() {
  const { r, mode } = INV; const v = (id) => String($('#' + id)?.value ?? '').trim(); const fresh = []; const link = [];
  const pick = new Set(ticked('ivck')); if (!pick.size) throw new Error('ஒரு வரியையாவது ✔ tick பண்ணுங்க');
  const lines = r.lines.map((l, i) => {
    if (!pick.has(i)) return null;
    const nm = v('ivi' + i); if (!nm) throw new Error(`"${l.name}" — நம்ம item-ஐ select பண்ணுங்க, இல்லைன்னா 🆕 அழுத்துங்க`); const low = nm.toLowerCase();
    let it = D().item.find((x) => x.name.toLowerCase() === low) || aliasItem(nm, D().item) || fresh.find((x) => x.name.toLowerCase() === low);
    if (!it && !INV.nw.has(i)) throw new Error(`"${nm}" நம்ம item list-ல இல்லை — list-ல இருந்து select பண்ணுங்க, இல்லைன்னா 🆕 அழுத்துங்க`);
    if (it && !fresh.includes(it)) link.push([it, l.name]);
    if (!it) { if (!can('item')) throw new Error(`"${nm}" item இல்லை — Admin / Stock keeper சேர்க்கணும்`); it = { id: St.newId(), name: nm, hsn: l.hsn || '', gst: Number(v('ivt' + i)) || 0, unit: l.unit || 'pcs', mrp: 0, rate: { retail: mode === 'sale' ? Number(v('ivr' + i)) || 0 : 0, dealer: 0, electrician: 0 }, min: 0, opening: 0, cat: '', barcode: '' }; fresh.push(it); }
    return { item: it.id, name: it.name, hsn: it.hsn || l.hsn || '', unit: it.unit || 'pcs', qty: Number(v('ivq' + i)) || 0, rate: Number(v('ivr' + i)) || 0, gst: Number(v('ivt' + i)) || 0, disc: Number(l.disc) || 0 };
  }).filter(Boolean);
  if (fresh.length) await St.saveMany('item', fresh);
  const pname = v('ivp');
  if (mode === 'purchase' && can('item')) { // remember this supplier's names for next time
    const upd = new Map(); for (const [it, sn] of link) { const cur = upd.get(it.id) || it; const nx = addAlias(cur, sn, pname); if (nx) upd.set(it.id, nx); }
    if (upd.size) { for (const x of upd.values()) await St.save('item', x); toast(`🧠 ${upd.size} supplier பெயர் நினைவுல வெச்சாச்சு`); }
  } const gstin = v('ivg').toUpperCase(); const date = v('ivd') || B.today();
  if (mode === 'purchase') { const charges = [{ name: 'Transport', amt: '', gst: 18 }, { name: 'Packing', amt: '', gst: 18 }, { name: 'Printing', amt: '', gst: 18 }, { name: 'Loading / unloading', amt: '', gst: 0 }];
    const chk = new Set(ticked('ivch')); r.charges.forEach((x, k) => { if (!chk.has(k)) return; const c = charges.find((y) => y.name === chSlot(x.name)); c.amt = (Number(c.amt) || 0) + x.amt; if (r.no_tax) c.gst = 0; });
    PUR = { lines, charges, alloc: 'value', itc: true, supplier: pname, gstin, date, bill_no: v('ivn'), paid: '', mode: 'cash' }; INV = null; purchaseSheet(); toast('✅ சரி பார்த்து Save அழுத்துங்க'); return; }
  let c = D().customer.find((x) => (gstin && x.gstin === gstin) || x.name.toLowerCase() === pname.toLowerCase());
  if (!c && pname) { if (!can('customer')) throw new Error('Customer இல்லை'); c = { id: St.newId(), name: pname, gstin, state_code: gstin ? gstin.slice(0, 2) : setting().state_code || '33', type: 'dealer', mobile: '', area: '', address: '', limit: 0, days: 0, opening: 0 }; await St.save('customer', c); }
  BILL = { type: 'invoice', date, cust: c?.id || '', cust_name: c?.name || pname, lines, paid: '', mode: 'credit', manual: true, no: v('ivn'), note: '', inclusive: false, gst: true };
  INV = null; closeSheet(); location.hash = '#bill/new'; render(); toast('✅ சரி பார்த்து Save அழுத்துங்க');
}

// money receipt PDF → customer payment (in) or supplier payment (out)
async function receivePay(cust, amount, mode, date, extra = {}) {
  const dl = B.billDues(D(), cust); let left = amount; const bills = []; for (const x of dl) { if (left <= 0) break; const u = Math.min(x.due, left); bills.push({ bill: x.id, amt: u }); left -= u; }
  const no = await St.nextNo('RCT').catch(() => ''); await saveRec('payment', { no, date, cust, amount, mode, bills, advance: Math.max(0, B.r2(left)), dir: 'in', ...extra }, `✅ Receipt ${no}`);
}
function receiptPdfSheet(rc, dir) {
  const list = dir === 'in' ? D().customer : D().supplier; const m = rc.party ? list.find((x) => x.name.toLowerCase() === rc.party.toLowerCase()) || matchItem(rc.party, list) : null;
  if (!list.length) throw new Error(dir === 'in' ? 'முதல்ல customer சேருங்க' : 'முதல்ல supplier சேருங்க');
  sheet(dir === 'in' ? '📄 Receipt — customer கொடுத்தது' : '📄 Receipt — supplier-க்கு கொடுத்தது', `<div class="small muted">PDF: ${esc(rc.party || '?')} • ₹${f(rc.amount)} • ${esc(rc.mode)}${rc.no ? ' • No ' + esc(rc.no) : ''}</div>${form([{ k: 'who', label: dir === 'in' ? 'Customer' : 'Supplier', type: 'select', opts: list.map((x) => [x.id, x.name]), val: m?.id }, { k: 'amount', label: 'தொகை ₹', type: 'number', req: true, val: rc.amount }, { k: 'mode', label: 'எப்படி', type: 'select', opts: ['cash', 'upi', 'bank', 'cheque'], val: rc.mode }, { k: 'date', label: 'தேதி', type: 'date', val: rc.date || B.today() }], async (d) => {
    const date = d.date || B.today(); if (!d.who) throw new Error('யாருன்னு select பண்ணுங்க');
    if (dir === 'in') await receivePay(d.who, Number(d.amount), d.mode, date, { ref: rc.no ? 'PDF ' + rc.no : 'PDF' });
    else { const sp = D().supplier.find((x) => x.id === d.who); await saveRec('suppay', { supplier: sp.id, sup_name: sp.name, amount: Number(d.amount), mode: d.mode, date, ref: rc.no || '' }); }
    closeSheet(); render(); })}`);
}

// bank statement (PDF / Excel) vs our cash & bank book
let STMT = null;
function stmtSheet() {
  const banks = B.cashBook(D(), setting()).banks.filter((b) => b.id !== 'cash');
  sheet('📄 Bank statement match', `<p class="small muted">Bank statement PDF / Excel போடுங்க. Phone-லயே படிச்சு books-ஓட ஒப்பிடும்; books-ல விடுபட்டதை இங்கயே சேர்க்கலாம்.</p><select id="stmtbank">${banks.map((b) => `<option value="${esc(b.id)}" ${STMT?.bank === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select><input type="file" id="stmtf" accept=".pdf,.xlsx,.xls,.csv,application/pdf" style="margin-top:8px"><div id="stmtout"></div>`);
}
async function readStmt(file) { return isPdf(file) ? parsePdfLines(plain(await pdfLines(file))) : parseStatementRows(await sheetRows(file, (r) => parseStatementRows(r).length)); }
function stmtShow() {
  if (!STMT || !$('#stmtout')) return; const { bank, rows } = STMT; const cb = B.cashBook(D(), setting());
  const rc = reconcile(rows, cb.rows.filter((r) => r.acct === bank)); const cl = closingFromRows(rows);
  const cOpts = D().customer.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join(''); const sOpts = D().supplier.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  const one = (x, i) => `<div class="line"><div class="top"><span class="grow small">${x.date} • ${esc(x.desc)}</span><b class="${x.kind === 'in' ? 'pos' : 'neg'}">${x.kind === 'in' ? '+' : '−'}₹${f(x.amount)}</b></div>${x.kind === 'in'
    ? `<div style="display:flex;gap:6px"><select id="sc${i}"><option value="">Customer…</option>${cOpts}</select><button ${act(() => stmtAdd(x, 'pay', $('#sc' + i).value))}>💰 Receipt</button></div>`
    : `<div style="display:flex;gap:6px"><select id="ss${i}"><option value="">Supplier…</option>${sOpts}</select><button ${act(() => stmtAdd(x, 'sup', $('#ss' + i).value))}>🏭</button><button class="sec" ${act(() => stmtAdd(x, 'exp'))}>💸 Expense</button></div>`}</div>`;
  $('#stmtout').innerHTML = `<div class="alert green" style="margin-top:8px">✅ ${rc.matched.length} / ${rows.length} entries books-ஓட match (${rc.from} → ${rc.to})</div>
  ${cl ? `<div class="row"><span class="grow">Statement closing (${cl.date})</span><b>₹${f(cl.balance)}</b></div><div class="row"><span class="grow">நம்ம books balance</span><b class="${Math.abs((cb.bal[bank] || 0) - cl.balance) > 1 ? 'neg' : 'pos'}">₹${f(cb.bal[bank] || 0)}</b></div>` : ''}
  ${rc.stmtOnly.length ? `<h3>🔴 Statement-ல இருக்கு, books-ல இல்லை (${rc.stmtOnly.length})</h3>${rc.stmtOnly.map(one).join('')}` : ''}
  ${rc.booksOnly.length ? `<h3>🟡 Books-ல இருக்கு, statement-ல இல்லை (${rc.booksOnly.length})</h3>${rc.booksOnly.map((b) => `<div class="row small"><span class="grow">${b.date} • ${esc(b.what)}</span><b>${f(b.amt)}</b></div>`).join('')}<div class="small muted">Cash-ஆ வாங்கினதை bank-னு போட்டிருக்கலாம், அல்லது இன்னும் bank-ல clear ஆகல.</div>` : ''}
  ${!rc.stmtOnly.length && !rc.booksOnly.length ? '<div class="alert green">🎉 எல்லாம் சரியா இருக்கு</div>' : ''}`;
}
async function stmtAdd(x, what, id) {
  const bank = STMT.bank; const ref = String(x.desc || '').slice(0, 60);
  if (what === 'exp') await saveRec('expense', { cat: 'other', amount: x.amount, gst: 0, mode: 'bank', acct: bank, date: x.date, note: x.desc });
  else if (what === 'sup') { const sp = D().supplier.find((s) => s.id === id); if (!sp) throw new Error('Supplier select பண்ணுங்க'); await saveRec('suppay', { supplier: sp.id, sup_name: sp.name, amount: x.amount, mode: 'bank', acct: bank, date: x.date, ref }); }
  else { if (!id) throw new Error('Customer select பண்ணுங்க'); await receivePay(id, x.amount, 'bank', x.date, { acct: bank, ref }); }
  stmtShow();
}
document.addEventListener('change', async (e) => {
  if (e.target.id === 'stmtbank' && STMT) { STMT.bank = e.target.value; stmtShow(); }
  if (e.target.id === 'stmtf' && e.target.files[0]) {
    $('#stmtout').innerHTML = '<div class="muted">⏳ படிக்கிறேன்…</div>';
    try { const rows = await readStmt(e.target.files[0]); if (!rows.length) throw new Error('Statement-ல entries கண்டுபிடிக்க முடியல'); STMT = { bank: $('#stmtbank').value, rows }; stmtShow(); }
    catch (err) { $('#stmtout').innerHTML = `<div class="alert red">❌ ${esc(err.message)}</div>`; }
  }
});

// chat 📎: the bot works out what the file is and opens the right screen
function chatFile() { pickFile('.pdf,.xlsx,.xls,.csv,application/pdf,image/*', async (file) => { say('📎 ' + file.name, 'me'); const w = say('⏳ படிக்கிறேன்…', 'bot'); try { await chatDoc(file, w); } catch (err) { w.textContent = '❌ ' + err.message; } }); }
async function chatDoc(file, w) {
  let d;
  if (isPdf(file) || isImg(file)) { const lines = await pdfLines(file); const st = parsePdfLines(plain(lines)); d = detectDoc(lines, { gstin: setting().gstin, business: setting().business }, st); if (d.kind === 'statement') d.rows = st; if (d.inv) d.inv.ocr = !!lines.ocr; if (d.kind === 'catalog' && lines.ocr) d.kind = 'unknown'; }
  else {
    const rows = await sheetRows(file, (r) => Math.max(parseStatementRows(r).length, B.importRows(r, 'item').length)); const st = parseStatementRows(rows);
    if (st.length >= 3) d = { kind: 'statement', rows: st };
    else { const hdr = (rows.find((r) => (r || []).some((c) => /name|item|party|customer|product/i.test(String(c)))) || []).map(String); d = { kind: hdr.some((c) => /mobile|phone|gstin|outstanding|area/i.test(c)) && !hdr.some((c) => /mrp|stock|hsn/i.test(c)) ? 'customer' : 'item', rows }; }
  }
  if (d.kind === 'catalog') {
    if (!isAdmin(R())) { w.textContent = 'இது 📖 Catalog. Catalog போட Admin-ஆல மட்டும் முடியும். More → 📖 Catalog-ல பாருங்க.'; return; }
    if (catRec() && !confirm('இது 📖 Catalog. App-ல இருக்குற பழைய catalog-ஐ இதை வெச்சு மாத்தவா?')) { w.textContent = 'சரி, catalog மாத்தல.'; return; }
    w.textContent = 'இது 📖 Catalog — app Catalog-ல சேர்க்கிறேன் ⏳'; $('#chat').classList.remove('on'); await catalogUpload(file); w.textContent = '✅ Catalog சேர்த்தாச்சு. More → 📖 Catalog-ல பாருங்க.'; return;
  }
  if (d.kind === 'unknown') { w.textContent = 'இது என்ன document-னு புரியல 🤔 Purchase / Sales invoice, receipt, bank statement, item / stock list, party list மட்டும் படிக்க முடியும்.'; return; }
  const ok = { purchase: money(), statement: money(), receipt_out: money(), sale: can('bill'), receipt_in: can('payment'), item: can('item'), customer: can('customer') }[d.kind];
  if (!ok) { w.textContent = 'இதுக்கு உங்களுக்கு access இல்லை — Admin-கிட்ட கேளுங்க.'; return; }
  const name = { purchase: '🚚 Purchase invoice', sale: '🧾 Sales invoice', receipt_in: '💰 Customer கொடுத்த receipt', receipt_out: '💸 Supplier-க்கு கொடுத்த receipt', statement: '🏦 Bank statement', item: '📦 Item / stock list', customer: '👥 Party list' }[d.kind];
  const detail = d.inv ? ` — ${d.inv.party || '?'}, ${d.inv.lines.length} items${d.inv.total ? ', ₹' + f(d.inv.total) : ''}` : d.receipt ? ` — ${d.receipt.party || '?'}, ₹${f(d.receipt.amount)}` : d.kind === 'statement' ? ` — ${d.rows.length} entries` : '';
  w.textContent = `இது ${name}${detail}. சரி பார்த்து save பண்ணுங்க 👇`;
  $('#chat').classList.remove('on');
  if (d.inv) invSheet(d.inv, d.kind); else if (d.receipt) receiptPdfSheet(d.receipt, d.kind === 'receipt_in' ? 'in' : 'out'); else if (d.kind === 'statement') { STMT = { bank: '', rows: d.rows }; stmtSheet(); STMT.bank = $('#stmtbank').value; stmtShow(); } else importPreview(d.rows, d.kind);
}

// ---------- 📖 Catalog: pages are pictures made on the admin's phone, sealed with the business key ----------
const catRec = () => D().catalog.find((x) => x.id === 'catalog-main');
const CATURL = {};
async function catPage(c, i) { const k = c.fid + ':' + i; if (!CATURL[k]) CATURL[k] = URL.createObjectURL(new Blob([await St.getFilePart(c.fid, i)], { type: 'image/jpeg' })); return CATURL[k]; }
function catalogSheet() {
  const c = catRec(); const adm = isAdmin(R());
  sheet('📖 Catalog', `${adm ? `<button class="sec" style="width:100%;margin-bottom:8px" ${act(() => pickFile('.pdf,application/pdf', catalogUpload))}>📤 ${c ? 'புது catalog போடு (பழையது மாறும்)' : 'Catalog PDF போடு'}</button>` : ''}
  ${c ? `<div class="small muted">${esc(c.name || '')} • ${c.pages} pages • ${esc(c.date || '')}</div><button class="sec" style="width:100%;margin:6px 0" ${act(() => catShare(null))}>📲 எல்லா pages-உம் அனுப்பு</button>
  <div id="catpages">${Array.from({ length: c.pages }, (_, i) => `<div class="catpg" data-cp="${i}" style="aspect-ratio:${c.ratio || 0.707};background:var(--card, #f3f3f3);border-radius:10px;margin-bottom:10px;display:flex;align-items:center;justify-content:center"><span class="muted small">⏳ Page ${i + 1}</span></div>`).join('')}</div>`
  : `<p class="muted">${adm ? 'இன்னும் catalog போடல. மேல இருக்குற button-ல PDF-ஐ போடுங்க.' : 'இன்னும் catalog போடல — Admin போடணும்.'}</p>`}`);
  if (c) catLoad(c);
}
async function catLoad(c) {
  const boxes = [...document.querySelectorAll('#catpages .catpg')]; const show = async (el) => {
    if (el.dataset.done) return; el.dataset.done = '1'; const i = +el.dataset.cp;
    try { const u = await catPage(c, i); el.innerHTML = `<img src="${u}" alt="Page ${i + 1}" style="width:100%;border-radius:10px;display:block" ${act(() => catZoom(c, i))}>`; el.style.background = 'none'; el.style.aspectRatio = ''; }
    catch (e) { el.dataset.done = ''; el.innerHTML = `<span class="small">❌ ${esc(e.message)} <button class="sec" ${act(() => show(el))}>மறுபடி</button></span>`; }
  };
  if ('IntersectionObserver' in window) { const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { io.unobserve(e.target); show(e.target); } }), { rootMargin: '600px' }); boxes.forEach((b) => io.observe(b)); }
  else for (const b of boxes) await show(b);
}
function catZoom(c, i) {
  document.getElementById('catz')?.remove(); let w = 100;
  const z = document.createElement('div'); z.id = 'catz'; z.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#000;display:flex;flex-direction:column';
  z.innerHTML = `<div style="display:flex;gap:6px;padding:calc(env(safe-area-inset-top) + 8px) 8px 8px;background:#111"><button class="sec" data-z="-">➖</button><button class="sec" data-z="+">➕</button><button class="sec" data-z="p">◀</button><button class="sec" data-z="n">▶</button><button data-z="s">📲</button><span style="flex:1;color:#fff;align-self:center;text-align:center" id="catzn"></span><button class="sec" data-z="x">✕</button></div><div id="catzb" style="flex:1;overflow:auto;-webkit-overflow-scrolling:touch"><img id="catzi" style="display:block;width:100%"></div>`;
  document.body.appendChild(z);
  const draw = async () => { $('#catzn').textContent = `${i + 1} / ${c.pages}`; $('#catzi').style.width = w + '%'; $('#catzi').src = await catPage(c, i).catch(() => ''); };
  z.addEventListener('click', (e) => { const k = e.target.dataset?.z; if (!k) return; if (k === 'x') z.remove(); if (k === '+') { w = Math.min(400, w + 50); draw(); } if (k === '-') { w = Math.max(100, w - 50); draw(); } if (k === 'p' && i > 0) { i--; w = 100; draw(); } if (k === 'n' && i < c.pages - 1) { i++; w = 100; draw(); } if (k === 's') catShare(i).catch((er) => toast('❌ ' + er.message)); });
  draw();
}
async function catShare(only) {
  const c = catRec(); const idx = only === null ? Array.from({ length: c.pages }, (_, i) => i) : [only];
  toast('⏳ தயார் பண்றேன்…'); const files = []; for (const i of idx) files.push(new File([await St.getFilePart(c.fid, i)], `Lorav-catalog-${i + 1}.jpg`, { type: 'image/jpeg' }));
  const s = setting(); const text = `${s.business || 'LORAV'} — Catalog${s.phone ? ' • ' + s.phone : ''}`;
  if (navigator.canShare && navigator.canShare({ files })) { try { await navigator.share({ files, text }); } catch (e) { if (e.name !== 'AbortError') throw e; } return; }
  for (const f of files) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); }
}
async function catalogUpload(file) {
  if (!isPdf(file)) throw new Error('PDF file போடுங்க');
  let pdfjs; try { pdfjs = await import('/vendor/pdf.min.mjs'); } catch { throw new Error('PDF reader load ஆகல'); } pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise; const old = catRec(); const fid = 'cat' + St.newId().replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
  sheet('📖 Catalog', '<div id="catup" class="muted">⏳ ஆரம்பிக்கிறேன்…</div><p class="small muted">App-ஐ மூடாதீங்க. ஒவ்வொரு page-உம் இந்த phone-லயே படமா மாறி, lock பண்ணி upload ஆகுது.</p>');
  let ratio = 0.707;
  for (let i = 0; i < doc.numPages; i++) {
    $('#catup') && ($('#catup').textContent = `⏳ Page ${i + 1} / ${doc.numPages}…`);
    const pg = await doc.getPage(i + 1); const v1 = pg.getViewport({ scale: 1 }); if (!i) ratio = Math.round((v1.width / v1.height) * 1000) / 1000;
    let bytes = null;
    for (const [wpx, q] of [[1400, 0.78], [1200, 0.66], [1000, 0.55]]) {
      const vp = pg.getViewport({ scale: wpx / v1.width }); const cv = document.createElement('canvas'); cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); await pg.render({ canvasContext: cx, viewport: vp }).promise;
      const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', q)); cv.width = cv.height = 0; bytes = new Uint8Array(await blob.arrayBuffer()); if (bytes.length < 1300000) break;
    }
    await St.putFilePart(fid, i, bytes);
  }
  await saveRec('catalog', { id: 'catalog-main', fid, pages: doc.numPages, name: file.name.replace(/\.pdf$/i, ''), date: B.today(), ratio }, '✅ Catalog ready');
  if (old?.fid && old.fid !== fid) { await St.deleteFile(old.fid).catch(() => {}); await St.clearFiles(fid); }
  catalogSheet();
}

function labelsSheet() {
  const items = [...D().item].sort((a, b) => a.name.localeCompare(b.name));
  sheet('🏷️ QR labels', `<p class="small muted">Tick பண்ணி print பண்ணுங்க. Camera-ல scan பண்ணா bill-ல item வரும்.</p>${items.map((i) => `<label class="row"><input type="checkbox" class="lblpick" value="${i.id}" style="width:auto" checked><span class="grow">${esc(i.name)}</span><input type="number" class="lblqty" data-id="${i.id}" value="1" style="width:70px"></label>`).join('')}
  <button style="width:100%;margin-top:8px" ${act(() => { const pick = [...document.querySelectorAll('.lblpick:checked')].map((c) => c.value); const qty = Object.fromEntries([...document.querySelectorAll('.lblqty')].map((q) => [q.dataset.id, Math.max(0, Math.min(200, Number(q.value) || 0))]));
    const cells = []; for (const id of pick) { const it = itemOf(id); const code = it.barcode || 'LRV:' + id; const q = qrcode(0, 'M'); q.addData(code); q.make(); for (let k = 0; k < qty[id]; k++) cells.push(`<div style="border:1px dashed #999;padding:6px;text-align:center;break-inside:avoid"><div style="width:80px;margin:0 auto">${q.createSvgTag({ cellSize: 2, margin: 1, scalable: true })}</div><div style="font-size:11px;font-weight:700">${esc(it.name)}</div>${prices() ? `<div style="font-size:11px">MRP ₹${f(it.mrp || B.rateFor(it, 'retail'))}</div>` : ''}</div>`); }
    const pa = $('#printarea'); pa.innerHTML = `<div id="inv"><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px">${cells.join('')}</div></div>`; document.body.classList.add('printing'); setTimeout(() => { window.print(); setTimeout(() => document.body.classList.remove('printing'), 500); }, 150); })}>🖨️ Print labels</button>`);
}
async function scanItem() {
  const det = new window.BarcodeDetector(); const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  sheet('📷 Scan', '<video id="scanv" playsinline muted style="width:100%;border-radius:12px"></video><div class="small muted">QR / barcode-ஐ camera முன்னாடி காட்டுங்க</div>');
  const v = $('#scanv'); v.srcObject = stream; await v.play(); let done = false;
  const stop = () => { done = true; stream.getTracks().forEach((t) => t.stop()); };
  const obs = new MutationObserver(() => { if (!$('#scanv')) { stop(); obs.disconnect(); } }); obs.observe(document.body, { childList: true });
  while (!done) {
    const codes = await det.detect(v).catch(() => []);
    if (codes.length) { const raw = codes[0].rawValue; const it = D().item.find((i) => (i.barcode && i.barcode === raw) || 'LRV:' + i.id === raw);
      if (it && BILL) { const ex = BILL.lines.find((l) => l.item === it.id); if (ex) ex.qty = Number(ex.qty || 0) + 1; else BILL.lines.push({ item: it.id, name: it.name, hsn: it.hsn || '', unit: it.unit || 'pcs', qty: 1, rate: B.rateFor(it, custOf(BILL.cust)?.type), gst: Number(it.gst ?? 18), disc: 0 }); toast('✅ ' + it.name); stop(); closeSheet(); render(); return; }
      toast(it ? it.name : 'இந்த code-க்கு item இல்லை: ' + raw); await new Promise((r) => setTimeout(r, 1200)); }
    await new Promise((r) => setTimeout(r, 250));
  }
}

// ---------- USERS + APPROVALS (admin) ----------
let USERS = null; let APS = null;
let USERS_AT = 0;
const isOn = (t) => !!t && Date.now() - Date.parse(t) < 3 * 60000;
function ago(t) { if (!t) return ''; const m = Math.round((Date.now() - Date.parse(t)) / 60000); if (m < 2) return 'இப்போ'; if (m < 60) return m + ' நிமிஷம் முன்'; const h = Math.round(m / 60); if (h < 24) return h + ' மணி நேரம் முன்'; return new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); }
function usersPage() {
  if (!USERS || Date.now() - USERS_AT > 60000) { St.listUsers().then((u) => { USERS = u; USERS_AT = Date.now(); render(); }).catch((e) => toast('❌ ' + e.message)); if (!USERS) return '<div class="muted">Loading…</div>'; }
  const pend = USERS.filter((u) => u.request); const active = USERS.filter((u) => !u.request || u.status === 'active');
  const on = active.filter((u) => u.status === 'active' && isOn(u.last_seen)).sort((a, b) => (b.last_seen || '').localeCompare(a.last_seen || ''));
  const roleBoxes = (u) => Object.entries(ROLES).filter(([k]) => k !== 'admin').map(([k, v]) => `<label class="small" style="display:block"><input type="checkbox" data-role="${u.id}" value="${k}" style="width:auto" ${u.roles.includes(k) ? 'checked' : ''}> ${esc(v.label)} — ${esc(v.ta)}</label>`).join('');
  const picked = (u) => [...document.querySelectorAll(`input[data-role="${u.id}"]:checked`)].map((x) => x.value);
  return `<a href="#more" class="small">← More</a>
  <h2>🟢 இப்போ active (${on.length}) <button class="sec small" style="float:right;padding:4px 10px" ${act(() => { USERS_AT = 0; render(); })}>🔄</button></h2><div class="card">${on.map((u) => `<div class="row"><span class="grow">🟢 <b>${esc(u.name)}</b><div class="muted small">${esc(u.devices.filter((d) => isOn(d.seen)).map((d) => d.device).join(', ') || '')} • ${ago(u.last_seen)}</div></span></div>`).join('') || '<div class="muted">இப்போ யாரும் app-ல இல்லை</div>'}<div class="muted small" style="margin-top:6px">App திறந்து வெச்சிருக்கிறவங்க இங்க வருவாங்க. App மூடினா / phone lock ஆனா 3 நிமிஷத்துல ⚪ ஆயிடுவாங்க.</div></div>
  <h2>🙋 காத்திருக்கிறவங்க (${pend.length})</h2>${pend.map((u) => `<div class="card"><b>${esc(u.request.name)}</b> <span class="pill">${esc(u.login)}</span> ${u.status === 'active' ? '<span class="pill warn">password reset</span>' : ''}<div class="muted small">${new Date(u.request.ts).toLocaleString('en-IN')}</div><div style="margin:8px 0">${roleBoxes(u)}</div>
  <div class="grid2"><button ${act(async () => { const rs = picked(u); if (!rs.length) throw new Error('Role தேர்ந்தெடுங்க'); await St.approveUser(u, rs); USERS = null; toast('✅ Approved'); render(); })}>✅ Approve</button><button class="sec" ${act(async () => { await St.rejectUser(u); USERS = null; render(); })}>✕ Reject</button></div></div>`).join('') || '<div class="card muted">யாரும் இல்லை</div>'}
  <h2>👤 Users (${active.length})</h2><div class="card">${active.map((u) => `<div class="row"><div class="grow"><b>${esc(u.name)}</b> <span class="pill ${u.status === 'blocked' ? 'bad' : 'ok'}">${u.status}</span><div class="muted small">${esc(u.login)} • ${esc(u.roles.map((r) => ROLES[r]?.label).join(', '))}</div><div class="small">${u.status !== 'active' ? '' : isOn(u.last_seen) ? '🟢 இப்போ active' : u.last_seen ? '⚪ கடைசியா பார்த்தது ' + ago(u.last_seen) : u.last_login ? '⚪ கடைசி login ' + new Date(u.last_login).toLocaleDateString('en-IN') : '⚪ இன்னும் login பண்ணல'}${u.devices.length ? ' • 📱 ' + u.devices.length + ' device-ல login (' + esc([...new Set(u.devices.map((d) => d.device))].join(', ')) + ')' : ''}</div></div>${u.roles.includes('admin') ? '' : `<button class="sec" ${act(() => rolesSheet(u))}>${u.status === 'blocked' ? 'Unblock' : '✏️ Role'}</button>${u.status === 'blocked' ? '' : `<button class="sec" ${act(async () => { if (!confirm(u.name + ' access நிறுத்தவா?')) return; await St.blockUser(u); USERS = null; render(); })}>Block</button>`}`}</div>`).join('')}</div>
  <h2>⚙️ User limit</h2><div class="card">${form([{ k: 'max', label: 'எத்தனை staff வரை (admin தவிர)', type: 'number', val: '' }], async (d) => { await St.api('/settings', { method: 'POST', body: { max_users: Number(d.max) } }); toast('✅ Saved'); })}</div>`;
}
function rolesSheet(u) {
  if (!u.pub_jwk) throw new Error('இவர் key இல்லை — மறுபடி access request பண்ணச் சொல்லுங்க');
  sheet(`👤 ${u.name} — roles`, `<p class="small muted">ஒன்னுக்கு மேல tick பண்ணலாம். Cost / profit பார்க்கணும்னா Accountant tick பண்ணுங்க.</p>${Object.entries(ROLES).filter(([k]) => k !== 'admin').map(([k, v]) => `<label style="display:block;padding:6px 0"><input type="checkbox" class="rolepick" value="${k}" style="width:auto" ${u.roles.includes(k) ? 'checked' : ''}> <b>${esc(v.label)}</b> — ${esc(v.ta)}</label>`).join('')}
  <button style="width:100%;margin-top:8px" ${act(async () => { const rs = [...document.querySelectorAll('.rolepick:checked')].map((x) => x.value); if (!rs.length) throw new Error('ஒரு role-ஆவது வேணும்'); await St.setRoles(u, rs); USERS = null; closeSheet(); toast('✅ Roles மாறிடுச்சு — அவங்க மறுபடி login பண்ணணும்'); render(); })}>✅ Save</button>`);
}
function approvalsPage() {
  if (!APS) { St.sync().then(() => St.listApprovals()).then(async (a) => { APS = await Promise.all(a.map(async (x) => ({ ...x, obj: await St.openApproval(x) }))); render(); }).catch((e) => toast('❌ ' + e.message)); return '<div class="muted">Loading…</div>'; }
  const desc = (a) => { const cur = D()[a.kind]?.find((x) => x.id === a.rec_id); const o = a.obj || {}; if (a.kind === 'bill') return `${cur?.no || o.no}: ₹${f(cur?.total)} → ${a.action === 'delete' ? 'DELETE' : '₹' + f(o.total)}`; if (a.kind === 'payment') return `${cur?.no || ''} ₹${f(cur?.amount)} → ${a.action === 'delete' ? 'DELETE' : '₹' + f(o.amount)}`; if (a.kind === 'hist') return `${cur?.party || o.party || ''} ₹${f(cur?.amount)} (${cur?.date || ''}) → ${a.action === 'delete' ? 'DELETE' : '₹' + f(o.amount)}`; return `${KINDS[a.kind]?.label} ${a.action}`; };
  return `<a href="#more" class="small">← More</a><h2>✋ Approval வேணும் (${APS.length})</h2>${APS.map((a) => `<div class="card"><b>${esc(a.name)}</b> • ${esc(KINDS[a.kind]?.label)} <span class="pill warn">${a.action}</span><div>${esc(desc(a))}</div><div class="muted small">${new Date(a.ts).toLocaleString('en-IN')}</div><div class="grid2" style="margin-top:8px"><button ${act(async () => { await St.decide(a.id, true); APS = null; render(); })}>✅ சரி</button><button class="sec" ${act(async () => { await St.decide(a.id, false); APS = null; render(); })}>✕ வேண்டாம்</button></div></div>`).join('') || '<div class="card muted">எதுவும் இல்லை ✅</div>'}`;
}

// ---------- chat ----------
function say(text, who) { const m = document.createElement('div'); m.className = 'm ' + who; m.textContent = text; $('#msgs').appendChild(m); m.scrollIntoView(); return m; }
async function onChat(e) {
  e.preventDefault(); const v = $('#chatin').value.trim(); if (!v) return; $('#chatin').value = ''; say(v, 'me');
  try {
    const r = chatReply(v, D(), { roles: R(), costs: costs(), mode: mode() });
    if (r.draft) {
      if (!can('bill')) return say('Bill போட உங்களுக்கு access இல்லை.', 'bot');
      const t = B.billTotals(r.draft.lines, {});
      const m = say(`🧾 Draft: ${r.draft.cust?.name || '(customer தெரியல)'}\n${r.draft.lines.map((l) => `• ${l.name} × ${l.qty} @ ₹${l.rate}`).join('\n')}\nமொத்தம் ~₹${f(t.total)}\n👉 கீழ ✅ அழுத்தி bill screen-ல சரி பார்த்து Save பண்ணுங்க`, 'bot');
      const b = document.createElement('button'); b.textContent = '✅ Bill screen-ல திற'; b.style.marginTop = '6px'; b.onclick = () => { $('#chat').classList.remove('on'); newBill(r.draft); location.hash = '#bill/new'; TAB = 'bill'; render(); }; m.appendChild(document.createElement('br')); m.appendChild(b); return;
    }
    if (r.payment) {
      if (!can('payment')) return say('Payment போட உங்களுக்கு access இல்லை.', 'bot');
      const m = say(`💰 ${r.payment.cust.name} • ₹${f(r.payment.amount)} • ${r.payment.mode}\nSave பண்ணவா?`, 'bot');
      const b = document.createElement('button'); b.textContent = '✅ Save + Receipt'; b.style.marginTop = '6px';
      b.onclick = async () => { b.disabled = true; try { const dl = B.billDues(D(), r.payment.cust.id); let left = r.payment.amount; const bills = []; for (const x of dl) { if (left <= 0) break; const u = Math.min(x.due, left); bills.push({ bill: x.id, amt: u }); left -= u; } const no = await St.nextNo('RCT').catch(() => ''); await saveRec('payment', { no, date: B.today(), cust: r.payment.cust.id, amount: r.payment.amount, mode: r.payment.mode, bills, advance: Math.max(0, left), dir: 'in' }, `✅ Receipt ${no}`); say(`✅ Saved ${no}`, 'bot'); render(); } catch (err) { say('❌ ' + err.message, 'bot'); } };
      m.appendChild(document.createElement('br')); m.appendChild(b); return;
    }
    say(r.text, 'bot');
  } catch (err) { say('❌ ' + err.message, 'bot'); }
}

// draggable chat bubble
document.addEventListener('pointerdown', (e) => {
  const btn = e.target.closest('#chatbtn'); if (!btn) return; const sx = e.clientX; const sy = e.clientY; const r = btn.getBoundingClientRect(); let moved = false;
  const mv = (ev) => { if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 8) moved = true; if (moved) { btn.style.left = Math.max(8, Math.min(innerWidth - 64, r.left + ev.clientX - sx)) + 'px'; btn.style.top = Math.max(8, Math.min(innerHeight - 64, r.top + ev.clientY - sy)) + 'px'; btn.style.right = 'auto'; btn.style.bottom = 'auto'; } };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); if (moved) btn.onclick = (ev) => { ev.preventDefault(); btn.onclick = () => $('#chat').classList.add('on'); }; };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
boot();
