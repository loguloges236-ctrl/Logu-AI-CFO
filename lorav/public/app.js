// Lorav CFO — business app (iPhone PWA for the admin, Android APK for staff). Vanilla JS, no build step.
import * as St from './lib/store.js';
import * as B from './lib/biz.js';
import { ROLES, KINDS, canWrite, seesMoney, seesPrices, isAdmin } from './lib/roles.js';
import { reply as chatReply } from './lib/chat.js';
import qrcode from './vendor/qrcode.mjs';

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
  try { await acts[el.dataset.act](el); } catch (err) { if (err.message !== 'login') toast('❌ ' + err.message); }
});
document.addEventListener('submit', async (e) => {
  const fm = e.target.closest('form[data-form]'); if (!fm) return; e.preventDefault();
  const data = Object.fromEntries(new FormData(fm).entries()); const btn = fm.querySelector('button[type=submit]'); if (btn) btn.disabled = true;
  try { await forms[fm.dataset.form](data, fm); } catch (err) { if (err.message !== 'login') toast('❌ ' + err.message); } finally { if (btn) btn.disabled = false; }
});

// ---------- helpers on the decrypted data ----------
const D = () => St.S.db; const me = () => St.S.me; const R = () => me().roles;
const money = () => seesMoney(R()); const prices = () => seesPrices(R());
const setting = () => D().setting.find((x) => x.id === 'main') || {};
const costs = () => Object.fromEntries(D().itemcost.map((c) => [c.item, Number(c.cost) || 0]));
const mode = () => setting().profit_mode || 'margin';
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
function shell(html) { $('#app').innerHTML = `<div class="login"><img src="/apple-touch-icon.png" alt=""><h2 style="text-align:center;margin:0 0 4px">LORAV CFO</h2>${html}</div>`; }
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
  TAB = (location.hash || '#home').slice(1).split('/')[0]; if (!TABS().some(([k]) => k === TAB) && !['users', 'approvals'].includes(TAB)) TAB = 'home';
  $('#app').innerHTML = `<header><img src="/apple-touch-icon.png" alt=""><h1>${esc(setting().business || 'LORAV')} <span class="pill">${esc(R().map((r) => ROLES[r]?.label).join(', '))}</span></h1><span id="net" class="small"></span><button ${act(async () => { await St.sync(); render(); toast('Updated'); })}>↻</button></header>
  <main id="main"></main><button id="chatbtn">💬</button>
  <div id="chat"><header><h1>Lorav Chat</h1><button ${act(() => $('#chat').classList.remove('on'))}>மூடு</button></header><div class="msgs" id="msgs"><div class="m bot">வணக்கம் ${esc(me().name)} 🙏 "help" type பண்ணுங்க.</div></div><form id="chatf"><input id="chatin" placeholder='"Abinaya 9W bulb 50 bill"' autocomplete="off"><button>➤</button></form></div>
  <nav>${TABS().map(([k, i, l]) => `<a href="#${k}" data-tab="${k}"><b>${i}</b>${l}</a>`).join('')}</nav><div id="printarea"></div>`;
  $('#chatbtn').onclick = () => $('#chat').classList.add('on');
  $('#chatf').onsubmit = onChat;
  render();
  clearInterval(window.__sync); window.__sync = setInterval(async () => { if (document.visibilityState === 'visible' && St.S.me) { await St.sync().catch(() => {}); if (!$('#sheet') && !BILL) render(); } }, 60000);
}
window.addEventListener('hashchange', () => { if (!St.S.me) return; TAB = location.hash.slice(1).split('/')[0] || 'home'; if (!/^#bill\/(new|edit)/.test(location.hash)) BILL = null; if (TAB !== 'users') USERS = null; if (TAB !== 'approvals') APS = null; render(); });
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > 10 * 60000 && St.S.me) { St.lock(); boot(); } });
function render() {
  if (!St.S.me) return;
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('on', a.dataset.tab === TAB));
  const n = $('#net'); if (n) n.textContent = St.S.online ? '' : '📴 offline' + (St.S.outbox.length ? ` (${St.S.outbox.length})` : '');
  const v = { home, bill: billPage, stock: stockPage, party: partyPage, more: morePage, users: usersPage, approvals: approvalsPage }[TAB] || home;
  $('#main').innerHTML = v();
  if (TAB === 'home') loadAdminBox();
}

// ---------- HOME ----------
function home() {
  const d = B.dashboard(D(), costs(), { fin: money(), mode: mode() });
  const recent = [...D().bill].sort(byDate).slice(0, 5);
  return `${isAdmin(R()) ? `<div id="adminbox"></div>` : ''}
  <div class="tiles">${can('bill') ? `<a class="tile" href="#bill/new"><b>🧾</b>புது Bill</a>` : ''}${can('payment') ? `<a class="tile" ${act(() => paymentSheet())}><b>💰</b>Payment வாங்கு</a>` : ''}${can('stockmove') ? `<a class="tile" ${act(() => stockSheet())}><b>📦</b>Stock உள்ள / வெளிய</a>` : ''}${can('purchase') ? `<a class="tile" ${act(() => purchaseSheet())}><b>🚚</b>Purchase</a>` : ''}</div>
  ${prices() ? `<div class="grid2"><div class="stat"><div class="l">இன்னைக்கு sale (${d.today_bills})</div><div class="v">₹${f(d.today_sales)}</div></div><div class="stat"><div class="l">இன்னைக்கு collection</div><div class="v pos">₹${f(d.today_coll)}</div></div>
  <div class="stat"><div class="l">இந்த மாசம் sale</div><div class="v">₹${f(d.month_sales)}</div></div><div class="stat"><div class="l">வர வேண்டியது</div><div class="v neg">₹${f(d.outstanding)}</div></div>
  ${money() ? `<div class="stat"><div class="l">இந்த மாசம் profit</div><div class="v pos">₹${f(d.month_profit)} <span class="small">${d.month_pct}%</span></div></div><div class="stat"><div class="l">Stock மதிப்பு (landed)</div><div class="v">₹${f(d.stock_value)}</div></div>` : ''}</div>` : ''}
  ${d.low.length ? `<h2>⚠️ Low stock</h2><div class="card">${d.low.map((i) => `<div class="row"><span class="grow">${esc(i.name)}</span><b class="neg">${f(B.stockOf(D())[i.id] || 0)}</b><span class="muted small">min ${i.min}</span></div>`).join('')}</div>` : ''}
  ${prices() && d.top_due.length ? `<h2>💰 Collect பண்ணணும்</h2><div class="card">${d.top_due.map((x) => `<div class="row"><a class="grow" href="#party/${x.c.id}">${esc(x.c.name)}</a><b>₹${f(x.due)}</b></div>`).join('')}</div>` : ''}
  ${prices() ? `<h2>சமீபத்திய bills</h2><div class="card">${recent.map(billRow).join('') || '<div class="muted">இன்னும் bill இல்லை</div>'}</div>` : ''}`;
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

// ---------- BILL: list + 3-tap editor ----------
let BILL = null;
function billPage() {
  const sub = location.hash.split('/')[1];
  if (sub === 'new' || BILL) { if (!BILL) newBill(); return billEditor(); }
  const q = (Q.bill || '').toLowerCase();
  const list = [...D().bill].sort(byDate).filter((b) => !q || [b.no, b.cust_name, b.date, String(b.total)].some((x) => String(x || '').toLowerCase().includes(q)));
  return `<a class="btn" style="display:block;text-align:center;text-decoration:none;margin-bottom:10px" href="#bill/new">➕ புது Bill</a>
  <input id="billq" type="search" placeholder="🔍 bill no / customer / தேதி / தொகை" value="${esc(Q.bill || '')}" style="margin-bottom:8px">
  <div class="card" id="billlist">${list.slice(0, Q.billAll ? 500 : 20).map(billRow).join('') || '<div class="muted">இல்லை</div>'}${list.length > 20 && !Q.billAll ? `<button class="sec" style="width:100%;margin-top:8px" ${act(() => { Q.billAll = 1; render(); })}>📋 View all (${list.length})</button>` : ''}</div>`;
}
function newBill(draft = {}) {
  const s = setting();
  BILL = { type: draft.type || 'invoice', date: B.today(), cust: draft.cust?.id || '', lines: draft.lines || [], paid: '', mode: 'cash', manual: false, no: '', note: '', inclusive: !!s.inclusive };
  if (draft.cust) BILL.cust_name = draft.cust.name;
}
function billCalc() {
  const c = custOf(BILL.cust); const s = setting();
  BILL.inter = !!(c?.state_code && s.state_code && c.state_code !== s.state_code);
  return B.billTotals(BILL.lines, { inter: BILL.inter, inclusive: BILL.inclusive, gstBill: BILL.type !== 'cash' });
}
function billEditor() {
  const t = billCalc(); const c = custOf(BILL.cust); const cs = costs(); const bal = c ? B.customerBalances(D())[c.id] || 0 : 0;
  const over = c && Number(c.limit) > 0 && bal + t.total > Number(c.limit);
  const old = c && Number(c.days) > 0 && B.billDues(D(), c.id).some((x) => B.ageDays(x.date) > Number(c.days));
  return `<div class="seg">${Object.entries(B.BILL_TYPES).map(([k, v]) => `<button class="${BILL.type === k ? '' : 'sec'}" ${act(() => { BILL.type = k; render(); })}>${esc(v.ta.split(' (')[0])}</button>`).join('')}</div>
  <div class="card"><label class="small muted">1️⃣ Customer</label>
  <input id="bcust" list="custlist" placeholder="பெயர் / mobile type பண்ணுங்க" value="${esc(c?.name || BILL.cust_name || '')}"><datalist id="custlist">${D().customer.map((x) => `<option value="${esc(x.name)}">${esc(x.mobile || '')} ${esc(B.CUST_TYPES[x.type] || '')}</option>`).join('')}</datalist>
  ${c ? `<div class="small muted" style="margin-top:4px">${esc(B.CUST_TYPES[c.type] || '')} • பழைய பாக்கி ₹${f(bal)}${c.gstin ? ' • GSTIN ' + esc(c.gstin) : ''}${BILL.inter ? ' • IGST' : ''}</div>` : `<button class="sec" style="margin-top:6px" ${act(() => customerSheet(null, (nc) => { BILL.cust = nc.id; render(); }))}>➕ புது customer</button>`}
  ${over ? `<div class="alert red" style="margin-top:6px">🔴 Credit limit ₹${f(c.limit)} தாண்டுது${isAdmin(R()) ? '' : ' — Admin approval இல்லாம bill போட முடியாது'}</div>` : ''}${old ? `<div class="alert yellow" style="margin-top:6px">🟡 ${c.days} நாளுக்கு மேல பழைய பாக்கி இருக்கு</div>` : ''}</div>
  <div class="card"><label class="small muted">2️⃣ Item</label>
  <input id="bitem" list="itemlist" placeholder="Item பெயர் / 9W / barcode"><datalist id="itemlist">${D().item.map((i) => `<option value="${esc(i.name)}">${prices() ? '₹' + B.rateFor(i, c?.type) : ''}</option>`).join('')}</datalist>
  <div id="blines" style="margin-top:8px">${BILL.lines.map((l, i) => { const lc = B.lineCalc(l, BILL.inter, BILL.inclusive); const loss = money() && cs[l.item] && Number(l.rate) * (1 - (Number(l.disc) || 0) / 100) / (BILL.inclusive ? 1 + (Number(l.gst) || 0) / 100 : 1) < cs[l.item];
    return `<div class="line"><div class="top"><span class="grow">${esc(l.name)}</span><span>₹${f2(lc.total)}</span><button class="x" ${act(() => { BILL.lines.splice(i, 1); render(); })}>✕</button></div>
    <div class="nums"><label>Qty<input data-l="${i}" data-k="qty" type="number" inputmode="decimal" value="${esc(l.qty)}"></label><label>Rate<input data-l="${i}" data-k="rate" type="number" inputmode="decimal" value="${esc(l.rate)}"></label><label>Disc %<input data-l="${i}" data-k="disc" type="number" inputmode="decimal" value="${esc(l.disc || '')}"></label></div>
    <div class="small muted">GST ${l.gst}%${l.hsn ? ' • HSN ' + esc(l.hsn) : ''}${money() && cs[l.item] ? ` • landed ₹${f2(cs[l.item])}` : ''}</div>${loss ? '<div class="warn">⚠️ நஷ்டம் — landed cost-ஐ விட கம்மி rate</div>' : ''}</div>`; }).join('')}</div></div>
  <div class="card" id="btot">${billTotHtml(t)}</div>
  <div class="card"><label class="small muted">3️⃣ Payment (இப்போ வாங்கினது)</label><div class="grid2"><input id="bpaid" type="number" inputmode="decimal" placeholder="₹ (முழுசுன்னா ${f(t.total)})" value="${esc(BILL.paid)}"><select id="bmode">${['cash', 'upi', 'bank', 'cheque', 'credit'].map((m) => `<option ${BILL.mode === m ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
  <details style="margin-top:8px"><summary>மேலும் (தேதி, பழைய / manual bill, note)</summary><div class="grid2" style="margin-top:6px"><input id="bdate" type="date" value="${esc(BILL.date)}"><input id="bno" placeholder="Bill no (manual-ன்னா மட்டும்)" value="${esc(BILL.no)}"></div><label class="small"><input id="bincl" type="checkbox" style="width:auto" ${BILL.inclusive ? 'checked' : ''}> Rate-ல GST சேர்ந்திருக்கு</label><input id="bnote" placeholder="Note" value="${esc(BILL.note)}" style="margin-top:6px"></details></div>
  <div class="grid2"><button class="sec" ${act(() => { BILL = null; location.hash = '#bill'; })}>Cancel</button><button ${act(saveBillAny)} ${over && !isAdmin(R()) ? 'disabled' : ''}>✅ Save</button></div>`;
}
function billTotHtml(t) {
  return `<div class="tot"><span>Taxable</span><span>₹${f2(t.taxable)}</span></div>${t.igst ? `<div class="tot"><span>IGST</span><span>₹${f2(t.igst)}</span></div>` : `<div class="tot"><span>CGST</span><span>₹${f2(t.cgst)}</span></div><div class="tot"><span>SGST</span><span>₹${f2(t.sgst)}</span></div>`}<div class="tot"><span>Round off</span><span>${f2(t.round)}</span></div><div class="tot big"><span>மொத்தம்</span><span>₹${f(t.total)}</span></div>${money() ? (() => { const p = B.billProfit({ ...BILL, gst_bill: BILL.type !== 'cash' }, costs(), mode()); return `<div class="small ${p.profit >= 0 ? 'pos' : 'neg'}">Profit ₹${f(p.profit)} (${p.pct}%)${p.missing ? ` • ${p.missing} item-க்கு landed cost இல்லை` : ''}</div>`; })() : ''}`;
}
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'billq') { Q.bill = el.value; const l = $('#billlist'); if (l) { const keep = el.selectionStart; render(); const n = $('#billq'); n.focus(); n.setSelectionRange(keep, keep); } return; }
  if (el.id === 'itemq') { Q.item = el.value; const l = $('#itemlist2'); if (l) l.innerHTML = itemRows(); return; }
  if (el.id === 'partyq') { Q.party = el.value; const l = $('#partylist'); if (l) l.innerHTML = partyRows(); return; }
  if (!BILL) return;
  if (el.dataset.l !== undefined) { BILL.lines[+el.dataset.l][el.dataset.k] = el.value; $('#btot').innerHTML = billTotHtml(billCalc()); return; }
  if (el.id === 'bpaid') BILL.paid = el.value; if (el.id === 'bnote') BILL.note = el.value; if (el.id === 'bno') BILL.no = el.value; if (el.id === 'bdate') BILL.date = el.value;
});
document.addEventListener('change', (e) => {
  const el = e.target; if (!BILL) return;
  if (el.id === 'bcust') { const c = D().customer.find((x) => x.name.toLowerCase() === el.value.trim().toLowerCase()); if (c) { BILL.cust = c.id; BILL.lines = BILL.lines.map((l) => ({ ...l, rate: itemOf(l.item) ? B.rateFor(itemOf(l.item), c.type) : l.rate })); } else { BILL.cust = ''; BILL.cust_name = el.value.trim(); } render(); }
  if (el.id === 'bitem') { const v = el.value.trim().toLowerCase(); el.value = ''; const it = D().item.find((i) => i.name.toLowerCase() === v || (i.barcode && i.barcode === v)); if (it) { const ex = BILL.lines.find((l) => l.item === it.id); if (ex) ex.qty = Number(ex.qty || 0) + 1; else BILL.lines.push({ item: it.id, name: it.name, hsn: it.hsn || '', unit: it.unit || 'pcs', qty: 1, rate: B.rateFor(it, custOf(BILL.cust)?.type), gst: Number(it.gst ?? 18), disc: 0 }); render(); setTimeout(() => $('#bitem')?.focus(), 50); } }
  if (el.id === 'bmode') BILL.mode = el.value; if (el.id === 'bincl') { BILL.inclusive = el.checked; render(); }
});
async function saveBill() {
  if (!BILL.lines.length) throw new Error('Item சேருங்க'); if (BILL.lines.some((l) => !(Number(l.qty) > 0))) throw new Error('Qty சரி பாருங்க');
  const t = billCalc(); const type = B.BILL_TYPES[BILL.type]; const s = setting();
  const no = BILL.no || await St.nextNo(type.series, BILL.type === 'invoice' ? s.prefix || 'LRV' : type.series).catch(() => 'OFF-' + Date.now().toString().slice(-6));
  const c = custOf(BILL.cust);
  const bill = { type: BILL.type, no, date: BILL.date, cust: BILL.cust, cust_name: c?.name || BILL.cust_name || 'Cash', inter: BILL.inter, inclusive: BILL.inclusive, gst_bill: BILL.type !== 'cash', lines: BILL.lines.map((l) => ({ ...l, qty: Number(l.qty), rate: Number(l.rate), disc: Number(l.disc) || 0, gst: Number(l.gst) })), ...t, note: BILL.note, manual: !!BILL.no };
  delete bill.byRate; bill.tax_by_rate = t.byRate;
  const id = St.newId(); await saveRec('bill', { id, ...bill }, `✅ ${no} saved`);
  const paid = BILL.mode === 'credit' ? 0 : BILL.paid === '' ? (type.ledger === 1 ? t.total : 0) : Number(BILL.paid) || 0;
  if (paid > 0 && type.ledger === 1 && BILL.cust) await saveRec('payment', { no: await St.nextNo('RCT').catch(() => ''), date: BILL.date, cust: BILL.cust, amount: paid, mode: BILL.mode, bills: [{ bill: id, amt: paid }], dir: 'in' }, '✅ Bill + payment saved');
  BILL = null; location.hash = '#bill'; showBill(id);
}

// ---------- invoice view / print / share ----------
function invoiceHtml(b) {
  const s = setting(); const c = custOf(b.cust) || {}; const t = b;
  const pend = b.cust ? B.customerBalances(D())[b.cust] || 0 : 0;
  const upi = s.upi && B.BILL_TYPES[b.type]?.ledger === 1 ? B.upiLink(s.upi, s.business, Math.max(0, pend) || b.total, b.no) : '';
  let qr = ''; if (upi) { const q = qrcode(0, 'M'); q.addData(upi); q.make(); qr = q.createSvgTag({ cellSize: 3, margin: 2, scalable: true }); }
  return `<div id="inv"><div class="hdr"><div><h1>${esc(s.business || 'LORAV')}</h1><div class="muted">${esc(s.address || '')}</div><div class="muted">${esc(s.phone || '')} ${esc(s.email || '')}</div>${s.gstin ? `<div><b>GSTIN:</b> ${esc(s.gstin)}</div>` : ''}</div>
  <div class="r"><b>${esc(B.BILL_TYPES[b.type]?.ta || '')}</b><div>No: <b>${esc(b.no)}</b></div><div>Date: ${esc(b.date.split('-').reverse().join('-'))}</div></div></div>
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
  ${['estimate', 'order'].includes(b.type) && can('bill') ? `<button class="sec" ${act(() => { closeSheet(); newBill({ type: 'invoice', cust: c, lines: b.lines }); location.hash = '#bill/new'; render(); })}>➡️ Bill-ஆ மாத்து</button>` : ''}
  ${can('bill') ? `<button class="sec" ${act(() => { closeSheet(); BILL = { ...b, paid: '0', mode: 'credit', editId: b.id }; location.hash = '#bill/edit'; render(); })}>✏️ மாற்று</button><button class="sec" ${act(() => delRec('bill', b.id))}>🗑️ Delete</button>` : ''}</div>`);
}
function printInv(b) { const pa = $('#printarea'); pa.innerHTML = invoiceHtml(b); document.body.classList.add('printing'); setTimeout(() => { window.print(); setTimeout(() => document.body.classList.remove('printing'), 500); }, 100); }
function shareInv(b, c) {
  const s = setting(); const pend = b.cust ? B.customerBalances(D())[b.cust] || 0 : 0;
  const text = `*${s.business || 'LORAV'}*\n${B.BILL_TYPES[b.type]?.ta} ${b.no} (${b.date})\n${b.lines.map((l) => `• ${l.name} × ${l.qty} @ ₹${l.rate}`).join('\n')}\n*மொத்தம்: ₹${f(b.total)}*${pend > 0 ? `\nமொத்த பாக்கி: ₹${f(pend)}` : ''}${s.upi ? `\nUPI: ${s.upi}` : ''}\nநன்றி 🙏`;
  const num = String(c?.mobile || '').replace(/\D/g, '').slice(-10);
  window.open(`https://wa.me/${num ? '91' + num : ''}?text=${encodeURIComponent(text)}`, '_blank');
}
// edit save: same editor, saves over the old bill (staff edits go to the admin)
async function saveBillAny() { if (BILL?.editId) { const t = billCalc(); const old = D().bill.find((x) => x.id === BILL.editId); const upd = { ...old, ...t, date: BILL.date, cust: BILL.cust, cust_name: custOf(BILL.cust)?.name || BILL.cust_name || old.cust_name, lines: BILL.lines.map((l) => ({ ...l, qty: Number(l.qty), rate: Number(l.rate), disc: Number(l.disc) || 0 })), note: BILL.note, inter: BILL.inter, type: BILL.type }; delete upd.byRate; await saveRec('bill', upd); BILL = null; location.hash = '#bill'; render(); return; } return saveBill(); }

// ---------- payments / receipts ----------
function paymentSheet(custId = '', billId = '') {
  const c = custOf(custId); const dues = c ? B.billDues(D(), c.id) : [];
  sheet('💰 Payment வாங்கு', `${form([
    { k: 'cust', label: 'Customer', type: 'select', opts: [['', '— தேர்ந்தெடுங்க —'], ...D().customer.map((x) => [x.id, x.name])], val: custId, full: true },
    { k: 'amount', label: 'தொகை ₹', type: 'number', req: true, val: billId ? dues.find((d) => d.id === billId)?.due || '' : '' }, { k: 'mode', label: 'எப்படி', type: 'select', opts: ['cash', 'upi', 'bank', 'cheque'] },
    { k: 'date', label: 'தேதி', type: 'date' }, { k: 'ref', label: 'Cheque / UTR no' }, { k: 'note', label: 'Note', full: true }], async (d) => {
    if (!d.cust) throw new Error('Customer தேர்ந்தெடுங்க'); const amt = Number(d.amount); if (!(amt > 0)) throw new Error('தொகை');
    const dl = B.billDues(D(), d.cust); let left = amt; const bills = [];
    if (billId) { const b = dl.find((x) => x.id === billId); if (b) { const u = Math.min(b.due, left); bills.push({ bill: b.id, amt: u }); left -= u; } }
    for (const b of dl) { if (left <= 0) break; if (b.id === billId) continue; const u = Math.min(b.due, left); bills.push({ bill: b.id, amt: u }); left -= u; }
    const no = await St.nextNo('RCT').catch(() => '');
    const id = St.newId(); await saveRec('payment', { id, no, date: d.date, cust: d.cust, amount: amt, mode: d.mode, ref: d.ref, note: d.note, bills, advance: left > 0 ? left : 0, dir: 'in' }, `✅ Receipt ${no}`);
    closeSheet(); showReceipt(id);
  }, '✅ Save + Receipt')}${dues.length ? `<h3>கட்டாத bills</h3>${dues.map((x) => `<div class="row small"><span class="grow">${esc(x.no)} • ${x.date} (${B.ageDays(x.date)} நாள்)</span><b>₹${f(x.due)}</b></div>`).join('')}` : ''}`);
}
function showReceipt(id) {
  const p = D().payment.find((x) => x.id === id); if (!p) return; const c = custOf(p.cust) || {}; const s = setting();
  const pend = B.customerBalances(D())[p.cust] || 0; const billNos = (p.bills || []).map((b) => D().bill.find((x) => x.id === b.bill)?.no).filter(Boolean);
  const kind = (p.bills || []).length ? ((p.bills || []).every((b) => B.billDues(D(), p.cust).every((d) => d.id !== b.bill)) ? 'FULL' : 'PART') : 'ADV';
  const html = `<div id="inv"><div class="hdr"><div><h1>${esc(s.business || 'LORAV')}</h1><div class="muted">${esc(s.address || '')}</div>${s.gstin ? `<div>GSTIN: ${esc(s.gstin)}</div>` : ''}</div><div class="r"><b>MONEY RECEIPT</b><div>No: <b>${esc(p.no)}</b></div><div>Date: ${esc(p.date.split('-').reverse().join('-'))}</div></div></div>
  <p>Received with thanks from <b>${esc(c.name || '')}</b></p><p>a sum of <b>${esc(B.inWords(p.amount))}</b></p><p>Pending Amount: <b>${pend > 0 ? esc(B.inWords(pend)) + ` (₹${f(pend)})` : 'Nil'}</b></p>
  <p>against <b>${kind}</b> Payment of Bill No. <b>${esc(billNos.join(', ') || '-')}</b> • by ${esc(p.mode)}${p.ref ? ' (' + esc(p.ref) + ')' : ''}</p>
  <div class="foot"><div style="font-size:22px;border:2px solid #0b4f3f;padding:4px 12px">Rs. ${f(p.amount)}/-</div><div>For ${esc(s.business || 'LORAV')}</div></div></div>`;
  sheet('🧾 Receipt', `${html}<div class="grid2" style="margin-top:10px"><button ${act(() => { const pa = $('#printarea'); pa.innerHTML = html; document.body.classList.add('printing'); setTimeout(() => { window.print(); setTimeout(() => document.body.classList.remove('printing'), 500); }, 100); })}>🖨️ Print</button><button ${act(() => { const num = String(c.mobile || '').replace(/\D/g, '').slice(-10); window.open(`https://wa.me/${num ? '91' + num : ''}?text=${encodeURIComponent(`*${s.business || 'LORAV'}* — Receipt ${p.no}\nReceived with thanks ₹${f(p.amount)} (${p.mode}) on ${p.date}.\nPending: ₹${f(Math.max(0, pend))}\nநன்றி 🙏`)}`, '_blank'); })}>📲 WhatsApp</button>${can('payment') ? `<button class="sec" ${act(() => delRec('payment', p.id))}>🗑️ Delete</button>` : ''}</div>`);
}

// ---------- STOCK ----------
const itemRows = () => { const st = B.stockOf(D()); const q = (Q.item || '').toLowerCase(); const cs = costs(); return D().item.filter((i) => !q || [i.name, i.hsn, i.barcode, i.cat].some((x) => String(x || '').toLowerCase().includes(q))).sort((a, b) => a.name.localeCompare(b.name)).map((i) => `<div class="row" ${act(() => itemSheet(i))}><div class="grow"><div class="t">${esc(i.name)}</div><div class="muted small">${prices() ? `₹${f(B.rateFor(i, 'retail'))} retail • ₹${f(B.rateFor(i, 'dealer'))} dealer` : esc(i.cat || '')}${money() && cs[i.id] ? ` • landed ₹${f2(cs[i.id])}` : ''}</div></div><b class="${Number(i.min) > 0 && (st[i.id] || 0) <= Number(i.min) ? 'neg' : ''}">${f(st[i.id] || 0)}</b><span class="muted small">${esc(i.unit || 'pcs')}</span></div>`).join('') || '<div class="muted">Item இல்லை</div>'; };
function stockPage() {
  return `<div class="grid2" style="margin-bottom:10px">${can('item') ? `<button ${act(() => itemSheet(null))}>➕ புது Item</button>` : ''}${can('stockmove') ? `<button class="sec" ${act(() => stockSheet())}>📦 Stock உள்ள / வெளிய</button>` : ''}${can('stockcount') ? `<button class="sec" ${act(() => countSheet())}>🔢 Stock எண்ணி போடு</button>` : ''}</div>
  <input id="itemq" type="search" placeholder="🔍 item / HSN / barcode" value="${esc(Q.item || '')}" style="margin-bottom:8px"><div class="card" id="itemlist2">${itemRows()}</div>
  ${D().stockcount.length && isAdmin(R()) ? `<h2>🔢 Stock count (கவனிக்க)</h2><div class="card">${D().stockcount.filter((c) => !c.applied).map((c) => { const st = B.stockOf(D()); const it = itemOf(c.item); const diff = Number(c.qty) - (st[c.item] || 0); return `<div class="row"><span class="grow">${esc(it?.name || '?')} • எண்ணினது ${c.qty} • app ${f(st[c.item] || 0)} <span class="${diff ? 'neg' : 'pos'}">(${diff > 0 ? '+' : ''}${f(diff)})</span><div class="muted small">${esc(c.created_by || '')} • ${c.date}</div></span>${diff ? `<button class="sec" ${act(async () => { await saveRec('stockmove', { date: B.today(), item: c.item, qty: diff, why: 'count', note: 'Stock count adjust' }); await saveRec('stockcount', { ...c, applied: true }); render(); })}>Apply</button>` : ''}</div>`; }).join('') || '<div class="muted">எல்லாம் சரி</div>'}</div>` : ''}`;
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
  })}${i && can('item') ? `<button class="sec" style="width:100%;margin-top:8px" ${act(() => delRec('item', i.id))}>🗑️ Delete</button>` : ''}`);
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
const partyRows = () => { const bal = B.customerBalances(D()); const q = (Q.party || '').toLowerCase(); return D().customer.filter((c) => !q || [c.name, c.mobile, c.area, c.gstin].some((x) => String(x || '').toLowerCase().includes(q))).sort((a, b) => (bal[b.id] || 0) - (bal[a.id] || 0)).map((c) => `<a class="row" style="color:inherit;text-decoration:none" href="#party/${c.id}"><div class="grow"><div class="t">${esc(c.name)}</div><div class="muted small">${esc(B.CUST_TYPES[c.type] || '')} ${esc(c.mobile || '')} ${esc(c.area || '')}</div></div><b class="${(bal[c.id] || 0) > 0 ? 'neg' : ''}">₹${f(bal[c.id] || 0)}</b></a>`).join('') || '<div class="muted">இல்லை</div>'; };
function partyPage() {
  const id = location.hash.split('/')[1]; if (id) return customerView(id);
  return `${can('customer') ? `<button style="width:100%;margin-bottom:10px" ${act(() => customerSheet(null))}>➕ புது Customer</button>` : ''}<input id="partyq" type="search" placeholder="🔍 பெயர் / mobile / area" value="${esc(Q.party || '')}" style="margin-bottom:8px"><div class="card" id="partylist">${partyRows()}</div>`;
}
function customerView(id) {
  const c = custOf(id); if (!c) return '<div class="muted">இல்லை</div>';
  const led = B.ledger(D(), id); const dues = B.billDues(D(), id); const ag = B.ageing(dues); const bal = led.length ? led.at(-1).bal : 0; const s = setting();
  let prof = ''; if (money()) { const bs = D().bill.filter((b) => b.cust === id && (B.BILL_TYPES[b.type]?.ledger === 1 || b.type === 'return')); const x = bs.reduce((a, b) => { const p = B.billProfit(b, costs(), mode()); return { sale: a.sale + p.sale, profit: a.profit + p.profit }; }, { sale: 0, profit: 0 }); prof = `<div class="stat"><div class="l">இவங்ககிட்ட profit</div><div class="v pos">₹${f(x.profit)} <span class="small">${x.sale ? B.r2(x.profit / x.sale * 100) : 0}%</span></div></div>`; }
  const remind = () => { const num = String(c.mobile || '').replace(/\D/g, '').slice(-10); const upi = B.upiLink(s.upi, s.business, bal, 'Balance'); window.open(`https://wa.me/${num ? '91' + num : ''}?text=${encodeURIComponent(`வணக்கம் ${c.name} 🙏\n*${s.business || 'LORAV'}* — பாக்கி நினைவூட்டல்\n${dues.map((d) => `• ${d.no} (${d.date}) ₹${f(d.due)}`).join('\n')}\n*மொத்தம்: ₹${f(bal)}*${s.upi ? `\nUPI: ${s.upi}${upi ? '\n' + upi : ''}` : ''}\nநன்றி`)}`, '_blank'); };
  return `<a href="#party" class="small">← Party</a><h2>${esc(c.name)}</h2><div class="muted small">${esc(B.CUST_TYPES[c.type] || '')} • ${esc(c.mobile || '')} ${c.gstin ? '• ' + esc(c.gstin) : ''}${c.limit ? ` • limit ₹${f(c.limit)} / ${c.days || 0} நாள்` : ''}</div>
  <div class="grid2" style="margin:10px 0"><div class="stat"><div class="l">பாக்கி</div><div class="v ${bal > 0 ? 'neg' : 'pos'}">₹${f(bal)}</div></div>${prof}</div>
  <div class="grid2">${can('payment') ? `<button ${act(() => paymentSheet(id))}>💰 Payment</button>` : ''}${can('bill') ? `<button ${act(() => { newBill({ cust: c }); location.hash = '#bill/new'; })}>🧾 Bill</button>` : ''}${bal > 0 ? `<button class="sec" ${act(remind)}>📲 Reminder</button>` : ''}${can('customer') ? `<button class="sec" ${act(() => customerSheet(c))}>✏️ மாற்று</button>` : ''}</div>
  ${dues.length ? `<h3>கட்டாத bills</h3><div class="card">${Object.entries(ag).map(([k, v]) => `<span class="pill ${k === '90+' && v ? 'bad' : k === '61-90' && v ? 'warn' : ''}">${k}: ₹${f(v)}</span> `).join('')}${dues.map((d) => `<div class="row small" ${act(() => showBill(d.id))}><span class="grow">${esc(d.no)} • ${d.date} (${B.ageDays(d.date)} நாள்)</span><b>₹${f(d.due)}</b></div>`).join('')}</div>` : ''}
  <h3>Ledger</h3><div class="card"><table><tr><th>தேதி</th><th>விவரம்</th><th>Dr</th><th>Cr</th><th>மீதி</th></tr>${led.map((r) => `<tr ${r.ref ? act(() => (D().bill.some((b) => b.id === r.ref) ? showBill(r.ref) : showReceipt(r.ref))) : ''}><td>${r.date}</td><td>${esc(r.what)}</td><td>${r.dr ? f(r.dr) : ''}</td><td>${r.cr ? f(r.cr) : ''}</td><td>${f(r.bal)}</td></tr>`).join('')}</table></div>`;
}
function customerSheet(c, after) {
  sheet(c ? '✏️ ' + c.name : '➕ புது Customer', form([{ k: 'name', label: 'கடை / பெயர்', val: c?.name, req: true, full: true }, { k: 'mobile', label: 'Mobile', val: c?.mobile, type: 'tel' }, { k: 'type', label: 'வகை', type: 'select', opts: Object.entries(B.CUST_TYPES), val: c?.type || 'dealer' },
    { k: 'gstin', label: 'GSTIN', val: c?.gstin }, { k: 'state_code', label: 'State code (TN = 33)', val: c?.state_code || '33' }, { k: 'area', label: 'Area / route', val: c?.area }, { k: 'address', label: 'Address', val: c?.address, full: true },
    { k: 'limit', label: 'Credit limit ₹', type: 'number', val: c?.limit }, { k: 'days', label: 'Credit நாள்', type: 'number', val: c?.days }, ...(c ? [] : [{ k: 'opening', label: 'பழைய பாக்கி ₹', type: 'number' }])], async (d) => {
    const id = c?.id || St.newId(); const gstin = String(d.gstin || '').toUpperCase().trim();
    const obj = { ...(c || {}), id, name: d.name.trim(), mobile: d.mobile, type: d.type, gstin, state_code: gstin ? gstin.slice(0, 2) : d.state_code, area: d.area, address: d.address, limit: Number(d.limit) || 0, days: Number(d.days) || 0 };
    if (!c) obj.opening = Number(d.opening) || 0;
    await saveRec('customer', obj); closeSheet(); if (after) after(obj); else render();
  }));
}

// ---------- PURCHASE with landed cost (admin / accountant) ----------
let PUR = null;
function purchaseSheet() {
  PUR = PUR || { lines: [], charges: [{ name: 'Transport', amt: '' }, { name: 'Loading / unloading', amt: '' }], alloc: 'value', itc: true, supplier: '', date: B.today(), bill_no: '', paid: '' };
  const lc = B.landedCost(PUR.lines, PUR.charges, { alloc: PUR.alloc, itc: PUR.itc }); const st = B.stockOf(D()); const cs = costs();
  const tot = B.billTotals(PUR.lines, {}); const extra = PUR.charges.reduce((s, c) => s + (Number(c.amt) || 0), 0);
  sheet('🚚 Purchase (landed cost)', `<div class="grid2"><input id="psup" list="suplist" placeholder="Supplier" value="${esc(PUR.supplier)}"><datalist id="suplist">${D().supplier.map((s) => `<option value="${esc(s.name)}">`).join('')}</datalist><input id="pbill" placeholder="Supplier bill no" value="${esc(PUR.bill_no)}"></div>
  <input id="pitem" list="itemlist3" placeholder="➕ Item சேர்க்க" style="margin-top:8px"><datalist id="itemlist3">${D().item.map((i) => `<option value="${esc(i.name)}">`).join('')}</datalist>
  ${lc.map((l, i) => `<div class="line"><div class="top"><span class="grow">${esc(l.name)}</span><button class="x" ${act(() => { PUR.lines.splice(i, 1); purchaseSheet(); })}>✕</button></div><div class="nums"><label>Qty<input data-p="${i}" data-k="qty" type="number" value="${esc(l.qty)}"></label><label>Rate (GST இல்லாம)<input data-p="${i}" data-k="rate" type="number" value="${esc(l.rate)}"></label><label>GST %<input data-p="${i}" data-k="gst" type="number" value="${esc(l.gst)}"></label></div>
  <div class="small">Landed: <b>₹${f2(l.landed)}</b> / ${esc(l.unit || 'pcs')}${l.share ? ` (charges ₹${f2(l.share)})` : ''}${cs[l.item] ? ` • பழைய avg ₹${f2(cs[l.item])}` : ''}</div></div>`).join('')}
  <h3>கூடுதல் செலவு</h3>${PUR.charges.map((c, i) => `<div class="grid2" style="margin-bottom:6px"><input data-c="${i}" data-k="name" value="${esc(c.name)}"><input data-c="${i}" data-k="amt" type="number" placeholder="₹" value="${esc(c.amt)}"></div>`).join('')}
  <button class="sec" ${act(() => { PUR.charges.push({ name: '', amt: '' }); purchaseSheet(); })}>➕ வேற செலவு (commission, packing, customs…)</button>
  <div class="grid2" style="margin-top:8px"><select id="palloc"><option value="value" ${PUR.alloc === 'value' ? 'selected' : ''}>தொகை வாரியா பிரி</option><option value="qty" ${PUR.alloc === 'qty' ? 'selected' : ''}>Qty வாரியா பிரி</option></select><select id="pitc"><option value="1" ${PUR.itc ? 'selected' : ''}>GST input credit கிடைக்கும்</option><option value="0" ${PUR.itc ? '' : 'selected'}>GST credit கிடைக்காது (cost-ல சேர்)</option></select></div>
  <div class="card" style="margin-top:8px"><div class="tot"><span>Items (taxable)</span><span>₹${f2(tot.taxable)}</span></div><div class="tot"><span>GST</span><span>₹${f2(tot.tax)}</span></div><div class="tot"><span>கூடுதல் செலவு</span><span>₹${f2(extra)}</span></div><div class="tot big"><span>மொத்தம்</span><span>₹${f(tot.total + extra)}</span></div></div>
  <div class="grid2"><input id="pdate" type="date" value="${esc(PUR.date)}"><input id="ppaid" type="number" placeholder="கொடுத்தது ₹" value="${esc(PUR.paid)}"></div>
  <button style="width:100%;margin-top:10px" ${act(async () => {
    if (!PUR.lines.length) throw new Error('Item சேருங்க');
    let sup = D().supplier.find((s) => s.name.toLowerCase() === PUR.supplier.trim().toLowerCase());
    if (!sup && PUR.supplier.trim()) { sup = { id: St.newId(), name: PUR.supplier.trim() }; await St.save('supplier', sup); }
    const lcs = B.landedCost(PUR.lines, PUR.charges, { alloc: PUR.alloc, itc: PUR.itc }); const pid = St.newId();
    await saveRec('purchase', { id: pid, date: PUR.date, supplier: sup?.id || '', sup_name: sup?.name || '', bill_no: PUR.bill_no, lines: lcs, charges: PUR.charges.filter((c) => Number(c.amt)), alloc: PUR.alloc, itc: PUR.itc, taxable: tot.taxable, tax: tot.tax, extra, total: B.r2(tot.total + extra), paid: Number(PUR.paid) || 0 });
    for (const l of lcs) {
      const before = st[l.item] || 0; const nc = B.avgCost(before, cs[l.item] || 0, Number(l.qty), l.landed);
      await St.save('stockmove', { date: PUR.date, item: l.item, qty: Number(l.qty), why: 'purchase', ref: pid });
      await St.save('itemcost', { id: 'cost-' + l.item, item: l.item, cost: nc, last_landed: l.landed, date: PUR.date, how: 'purchase' });
    }
    PUR = null; closeSheet(); toast('✅ Purchase saved — stock + landed cost update ஆச்சு'); render();
  })}>✅ Save (stock + cost update)</button>`);
}
document.addEventListener('input', (e) => {
  const el = e.target; if (!PUR) return;
  if (el.dataset.p !== undefined) PUR.lines[+el.dataset.p][el.dataset.k] = el.value;
  if (el.dataset.c !== undefined) PUR.charges[+el.dataset.c][el.dataset.k] = el.value;
  if (el.id === 'psup') PUR.supplier = el.value; if (el.id === 'pbill') PUR.bill_no = el.value; if (el.id === 'pdate') PUR.date = el.value; if (el.id === 'ppaid') PUR.paid = el.value;
});
document.addEventListener('change', (e) => {
  const el = e.target; if (!PUR) return;
  if (el.dataset.p !== undefined || el.dataset.c !== undefined) { const pos = el.closest('.sheetin')?.scrollTop; purchaseSheet(); const si = $('.sheetin'); if (si) si.scrollTop = pos; }
  if (el.id === 'pitem') { const it = D().item.find((i) => i.name.toLowerCase() === el.value.trim().toLowerCase()); el.value = ''; if (it) { PUR.lines.push({ item: it.id, name: it.name, unit: it.unit, qty: 1, rate: costs()[it.id] || '', gst: it.gst ?? 18 }); purchaseSheet(); } }
  if (el.id === 'palloc') { PUR.alloc = el.value; purchaseSheet(); } if (el.id === 'pitc') { PUR.itc = el.value === '1'; purchaseSheet(); }
});

// ---------- MORE ----------
function morePage() {
  const s = setting(); const adm = isAdmin(R());
  return `<div class="tiles">${adm ? `<a class="tile" href="#users"><b>👤</b>Users / Access</a><a class="tile" href="#approvals"><b>✋</b>Approvals</a>` : ''}${money() ? `<a class="tile" ${act(() => purchaseSheet())}><b>🚚</b>Purchase</a><a class="tile" ${act(expenseSheet)}><b>💸</b>Expense</a><a class="tile" ${act(reportSheet)}><b>📊</b>Reports</a>` : ''}${adm ? `<a class="tile" ${act(auditSheet)}><b>📜</b>Activity log</a>` : ''}</div>
  ${adm ? `<h2>🏢 Business விவரம் (bill-ல வரும்)</h2><div class="card">${form([{ k: 'business', label: 'Business பெயர்', val: s.business, full: true }, { k: 'gstin', label: 'GSTIN', val: s.gstin }, { k: 'state_code', label: 'State code', val: s.state_code || '33' }, { k: 'address', label: 'Address', val: s.address, full: true }, { k: 'phone', label: 'Phone', val: s.phone }, { k: 'email', label: 'Email', val: s.email },
    { k: 'bank_name', label: 'Bank', val: s.bank_name }, { k: 'bank_ac', label: 'A/c no', val: s.bank_ac }, { k: 'bank_ifsc', label: 'IFSC', val: s.bank_ifsc }, { k: 'upi', label: 'UPI ID (QR-க்கு)', val: s.upi }, { k: 'prefix', label: 'Bill prefix', val: s.prefix || 'LRV' },
    { k: 'profit_mode', label: 'Profit % காட்டுறது', type: 'select', opts: [['margin', 'Margin (விற்ற விலையில %)'], ['markup', 'Markup (cost-க்கு மேல %)']], val: s.profit_mode || 'margin' }, { k: 'terms', label: 'Bill கீழ வர்ற வரி', val: s.terms, full: true }], async (d) => { await saveRec('setting', { ...s, ...d, id: 'main' }); await St.api('/settings', { method: 'POST', body: { business: d.business } }).catch(() => {}); render(); })}</div>` : ''}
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
function expenseSheet() {
  const recent = [...D().expense].sort(byDate).slice(0, 15);
  sheet('💸 Business expense', `${form([{ k: 'cat', label: 'வகை', type: 'select', opts: ['rent', 'salary', 'electricity', 'transport', 'fuel', 'tea / food', 'repair', 'advertisement', 'other'] }, { k: 'amount', label: 'தொகை ₹', type: 'number', req: true }, { k: 'gst', label: 'GST ₹ (bill-ல இருந்தா)', type: 'number' }, { k: 'mode', label: 'எப்படி', type: 'select', opts: ['cash', 'upi', 'bank'] }, { k: 'date', label: 'தேதி', type: 'date' }, { k: 'note', label: 'Note', full: true }], async (d) => { await saveRec('expense', { cat: d.cat, amount: Number(d.amount), gst: Number(d.gst) || 0, mode: d.mode, date: d.date, note: d.note }); expenseSheet(); })}
  <h3>சமீபத்தியது</h3>${recent.map((x) => `<div class="row small"><span class="grow">${x.date} • ${esc(x.cat)} ${esc(x.note || '')}</span><b>₹${f(x.amount)}</b><button class="x" ${act(() => delRec('expense', x.id))}>✕</button></div>`).join('') || '<div class="muted">இல்லை</div>'}`);
}
function reportSheet() {
  const cs = costs(); const m = B.today().slice(0, 7); const md = mode();
  const bills = D().bill.filter((b) => (B.BILL_TYPES[b.type]?.ledger === 1 || b.type === 'return') && b.date.slice(0, 7) === m);
  const byCust = {}; const byItem = {};
  for (const b of bills) { const p = B.billProfit(b, cs, md); const k = b.cust_name || 'Cash'; byCust[k] = byCust[k] || { sale: 0, profit: 0 }; byCust[k].sale += p.sale; byCust[k].profit += p.profit;
    for (const l of b.lines || []) { const c = B.lineCalc(l, b.inter, b.inclusive); const sg = b.type === 'return' ? -1 : 1; byItem[l.name] = byItem[l.name] || { qty: 0, sale: 0, profit: 0 }; byItem[l.name].qty += sg * l.qty; byItem[l.name].sale += sg * c.taxable; byItem[l.name].profit += sg * (c.taxable - (cs[l.item] || 0) * l.qty); } }
  const exp = D().expense.filter((x) => x.date.slice(0, 7) === m).reduce((s, x) => s + Number(x.amount), 0);
  const gp = Object.values(byCust).reduce((s, x) => s + x.profit, 0); const sale = Object.values(byCust).reduce((s, x) => s + x.sale, 0);
  const tab = (o) => `<table><tr><th></th><th>Sale</th><th>Profit</th><th>%</th></tr>${Object.entries(o).sort((a, b) => b[1].profit - a[1].profit).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${f(v.sale)}</td><td class="${v.profit >= 0 ? 'pos' : 'neg'}">${f(v.profit)}</td><td>${B.profitPct(v.profit, v.sale, v.sale - v.profit, md)}</td></tr>`).join('')}</table>`;
  sheet(`📊 ${m} report`, `<div class="grid2"><div class="stat"><div class="l">Sale (taxable)</div><div class="v">₹${f(sale)}</div></div><div class="stat"><div class="l">Gross profit</div><div class="v pos">₹${f(gp)}</div></div><div class="stat"><div class="l">Expense</div><div class="v neg">₹${f(exp)}</div></div><div class="stat"><div class="l">Net profit</div><div class="v ${gp - exp >= 0 ? 'pos' : 'neg'}">₹${f(gp - exp)}</div></div></div>
  <h3>Customer வாரியா profit</h3>${tab(byCust)}<h3>Item வாரியா profit</h3>${tab(byItem)}<div class="muted small" style="margin-top:8px">Profit = விற்ற விலை (GST இல்லாம) − landed cost. ${md === 'markup' ? 'Markup %' : 'Margin %'}.</div>`);
}
async function auditSheet() {
  const rows = await St.api('/audit');
  sheet('📜 Activity log', `<table><tr><th>நேரம்</th><th>யார்</th><th>என்ன</th></tr>${rows.map((r) => `<tr><td class="small">${new Date(r.ts).toLocaleString('en-IN')}</td><td>${esc(r.name || '')}<div class="muted small">${esc(r.ua)}</div></td><td>${esc(r.action)} ${esc(KINDS[r.kind]?.label || r.kind || '')}</td></tr>`).join('')}</table>`);
}

// ---------- USERS + APPROVALS (admin) ----------
let USERS = null; let APS = null;
function usersPage() {
  if (!USERS) { St.listUsers().then((u) => { USERS = u; render(); }).catch((e) => toast('❌ ' + e.message)); return '<div class="muted">Loading…</div>'; }
  const pend = USERS.filter((u) => u.request); const active = USERS.filter((u) => !u.request || u.status === 'active');
  const roleBoxes = (u) => Object.entries(ROLES).filter(([k]) => k !== 'admin').map(([k, v]) => `<label class="small" style="display:block"><input type="checkbox" data-role="${u.id}" value="${k}" style="width:auto" ${u.roles.includes(k) ? 'checked' : ''}> ${esc(v.label)} — ${esc(v.ta)}</label>`).join('');
  const picked = (u) => [...document.querySelectorAll(`input[data-role="${u.id}"]:checked`)].map((x) => x.value);
  return `<a href="#more" class="small">← More</a><h2>🙋 காத்திருக்கிறவங்க (${pend.length})</h2>${pend.map((u) => `<div class="card"><b>${esc(u.request.name)}</b> <span class="pill">${esc(u.login)}</span> ${u.status === 'active' ? '<span class="pill warn">password reset</span>' : ''}<div class="muted small">${new Date(u.request.ts).toLocaleString('en-IN')}</div><div style="margin:8px 0">${roleBoxes(u)}</div>
  <div class="grid2"><button ${act(async () => { const rs = picked(u); if (!rs.length) throw new Error('Role தேர்ந்தெடுங்க'); await St.approveUser(u, rs); USERS = null; toast('✅ Approved'); render(); })}>✅ Approve</button><button class="sec" ${act(async () => { await St.rejectUser(u); USERS = null; render(); })}>✕ Reject</button></div></div>`).join('') || '<div class="card muted">யாரும் இல்லை</div>'}
  <h2>👤 Users (${active.length})</h2><div class="card">${active.map((u) => `<div class="row"><div class="grow"><b>${esc(u.name)}</b> <span class="pill ${u.status === 'blocked' ? 'bad' : 'ok'}">${u.status}</span><div class="muted small">${esc(u.login)} • ${esc(u.roles.map((r) => ROLES[r]?.label).join(', '))}${u.last_login ? ' • last ' + new Date(u.last_login).toLocaleDateString('en-IN') : ''}</div></div>${u.roles.includes('admin') || u.status === 'blocked' ? '' : `<button class="sec" ${act(async () => { if (!confirm(u.name + ' access நிறுத்தவா?')) return; await St.blockUser(u); USERS = null; render(); })}>Block</button>`}</div>`).join('')}</div>
  <h2>⚙️ User limit</h2><div class="card">${form([{ k: 'max', label: 'எத்தனை staff வரை (admin தவிர)', type: 'number', val: '' }], async (d) => { await St.api('/settings', { method: 'POST', body: { max_users: Number(d.max) } }); toast('✅ Saved'); })}</div>`;
}
function approvalsPage() {
  if (!APS) { St.sync().then(() => St.listApprovals()).then(async (a) => { APS = await Promise.all(a.map(async (x) => ({ ...x, obj: await St.openApproval(x) }))); render(); }).catch((e) => toast('❌ ' + e.message)); return '<div class="muted">Loading…</div>'; }
  const desc = (a) => { const cur = D()[a.kind]?.find((x) => x.id === a.rec_id); const o = a.obj || {}; if (a.kind === 'bill') return `${cur?.no || o.no}: ₹${f(cur?.total)} → ${a.action === 'delete' ? 'DELETE' : '₹' + f(o.total)}`; if (a.kind === 'payment') return `${cur?.no || ''} ₹${f(cur?.amount)} → ${a.action === 'delete' ? 'DELETE' : '₹' + f(o.amount)}`; return `${KINDS[a.kind]?.label} ${a.action}`; };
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
