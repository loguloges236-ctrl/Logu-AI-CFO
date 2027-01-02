// Logu AI CFO — iPhone PWA (vanilla JS, no build step). Zero-knowledge: data is decrypted only here.
import * as St from './lib/store.js';
import { computeAll, chatReply, upcomingNotes } from './lib/compute.js';
import { parseStatementRows, parsePdfLines, toTxns, accountInfo, closingFromRows, splitByAccount } from './lib/statement.js';
import { parseReceipt, parseNoteLines } from './lib/receipt.js';
import { prepImage } from './lib/ocrprep.js';
import { parseChatEntry } from './lib/text.js';
import { monthSummary, fmt as fmtI, summaryText, selfTransfers, pendingPays } from './lib/calc.js';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => { const v = Math.round(Number(n) || 0); const neg = v < 0; const s = String(Math.abs(v)); const l3 = s.slice(-3); const r = s.slice(0, -3); return (neg ? '-' : '') + (r ? r.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + l3 : l3); };
const store = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
let O = null; let CUR = store.get('cur', 'INR'); const forms = {}; const acts = {}; let sub = 'fx';
const money = (inr) => CUR === 'QAR' && O ? 'QAR ' + fmt(inr / O.fx) : '₹' + fmt(inr);
const cls = (n) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');
const today = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);

async function api(path, opt = {}) {
  try { return await St.api(path, opt); } catch (e) { if (e.status === 401 && !path.startsWith('/auth')) { St.lock(); showLogin(); throw new Error('login'); } throw e; }
}
const todayIndia = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
function toast(msg) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 2600); }

// ---------- form + list builders ----------
let fid = 0;
function form(fields, handler, label = 'Save') {
  const id = 'f' + (++fid); forms[id] = handler;
  return `<form class="f" data-form="${id}">${fields.map((f) => {
    const v = f.val ?? (f.type === 'date' ? today() : '');
    const inp = f.type === 'select'
      ? `<select name="${f.k}">${f.opts.map((o) => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(lab)}</option>`; }).join('')}</select>`
      : f.type === 'textarea' ? `<textarea name="${f.k}" rows="4" placeholder="${esc(f.ph || '')}">${esc(v)}</textarea>`
        : `<input name="${f.k}" type="${f.type || 'text'}" ${f.type === 'number' ? 'step="any" inputmode="decimal"' : ''} value="${esc(v)}" placeholder="${esc(f.ph || '')}" ${f.req ? 'required' : ''}>`;
    return `<label class="${f.full ? 'full' : ''}">${esc(f.label)}${inp}</label>`;
  }).join('')}<button type="submit">${esc(label)}</button></form>`;
}
function act(fn) { const id = 'a' + (++fid); acts[id] = fn; return `data-act="${id}"`; }
const del = (table, id) => `<button class="x" ${act(async () => { if (!confirm('Delete பண்ணவா?')) return; await St.remove(table, id); toast('Deleted'); await refresh(); })}>✕</button>`;
const saveTo = (table, after) => async (d) => { await St.add(table, d); toast('✅ Saved (encrypted)'); if (after) after(); await refresh(); };
const AREA = [['personal', 'Personal'], ['business', 'Business'], ['trading', 'Trading']];

document.addEventListener('submit', async (e) => {
  const id = e.target.dataset.form; if (!id || !forms[id]) return; e.preventDefault();
  const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
  try { await forms[id](Object.fromEntries(new FormData(e.target)), e.target); } catch (err) { if (err.message !== 'login') toast('❌ ' + err.message); } finally { btn.disabled = false; }
});
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]'); if (!el || !acts[el.dataset.act]) return; e.preventDefault();
  try { await acts[el.dataset.act](el); } catch (err) { if (err.message !== 'login') toast('❌ ' + err.message); }
});

// ---------- setup / unlock (Face ID passkey + backup password) ----------
let ST = null;
async function showLogin(msg = '') {
  ST = await api('/auth/state');
  const hasPk = ST.cred_ids.length && St.passkeySupported();
  const head = `<img src="/apple-touch-icon.png" alt=""><h2 style="text-align:center">Logu AI CFO</h2>`;
  if (ST.setup) {
    $('#app').innerHTML = `<div class="login card">${head}<p class="muted small">முதல் தடவை setup. உங்க data இந்த phone-லயே encrypt ஆகும் — server-ஆல படிக்க முடியாது.</p>
    ${form([...(ST.setup_code ? [{ k: 'setup_code', label: 'Setup code', req: true, full: true }] : []), { k: 'pw', label: 'Backup password (குறைஞ்சது 12 எழுத்து)', type: 'password', req: true, full: true }, { k: 'pw2', label: 'மறுபடி password', type: 'password', req: true, full: true }], async (d) => {
      if (d.pw.length < 12) throw new Error('Password குறைஞ்சது 12 எழுத்து'); if (d.pw !== d.pw2) throw new Error('ரெண்டு password-ம் ஒன்னா இல்லை');
      toast('🔐 Keys உருவாகுது… Face ID கேக்கும்');
      try { await St.setup({ password: d.pw, setupCode: d.setup_code, usePasskey: St.passkeySupported() }); }
      catch (e) { if (/Face ID|PRF|NotAllowed|abort/i.test(e.message + e.name) && confirm('Face ID setup ஆகல (' + e.message + '). Password மட்டும் வெச்சு setup பண்ணவா? பிறகு Settings-ல Face ID சேர்க்கலாம்.')) await St.setup({ password: d.pw, setupCode: d.setup_code, usePasskey: false }); else throw e; }
      await enter();
    }, '👤 Face ID + Password Setup')}
    <div class="alert yellow small" style="margin-top:10px">⚠️ Face ID-ம் இந்த password-ம் ரெண்டுமே போனா data-வை யாராலயும் திறக்க முடியாது. Password-ஐ எழுதி பத்திரமா வெச்சுக்குங்க.</div></div>`;
    return;
  }
  $('#app').innerHTML = `<div class="login card">${head}<p class="muted" style="text-align:center">வணக்கம் Boss 🙏 ${esc(msg)}</p>
    ${hasPk ? `<button style="width:100%;font-size:18px;padding:16px" ${act(async () => { await St.unlockPasskey(ST.cred_ids); await enter(); })}>👤 Face ID-ல திற</button><p class="muted small" style="text-align:center">Laptop-ல: "phone / QR" option select பண்ணி iPhone-ல scan பண்ணுங்க</p>` : ''}
    <details ${hasPk ? '' : 'open'}><summary>🔑 Backup password-ல திற</summary>${form([{ k: 'pw', label: 'Password', type: 'password', req: true, full: true }], async (d) => { toast('🔓 திறக்குது…'); await St.unlockPassword(d.pw, ST); await enter(); }, 'திற')}</details></div>`;
}
async function enter() {
  document.body.classList.remove('nologin'); shell();
  try { const n = await St.processInbox(); if (n) toast(`📥 ${n} புது entries (SMS/Dhan) சேர்ந்தது`); } catch (e) { console.log(e); }
  await refresh();
}
// auto-lock after 5 minutes in background
let hiddenAt = 0;
// after 5 min in background: lock AND reload, so the newest app version is always used
document.addEventListener('visibilitychange', () => { if (document.hidden) hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > 5 * 60000) { St.lock(); location.reload(); } });

// ---------- shell ----------
const TABS = [['home', '🏠', 'முகப்பு'], ['plan', '🧭', 'Plan'], ['business', '🏪', 'Business'], ['trading', '📈', 'Trading'], ['more', '☰', 'More']];
function shell() {
  $('#app').innerHTML = `<header><img src="/apple-touch-icon.png" alt=""><h1>Logu AI CFO</h1><button ${act(() => { CUR = CUR === 'INR' ? 'QAR' : 'INR'; store.set('cur', CUR); render(); })} id="curbtn"></button><button ${act(async () => { await St.loadAll(); await St.processInbox(); await refresh(); toast('Updated'); })}>↻</button><button ${act(() => { St.lock(); showLogin('🔒 Locked'); })}>🔒</button></header>
  <main id="main"></main>
  <button id="chatbtn">💬</button>
  <div id="chat"><header><h1>Logu CFO Chat</h1><button ${act(() => $('#chat').classList.remove('on'))}>மூடு</button></header><div class="msgs" id="msgs"></div>
  <form id="chatf"><input id="chatin" placeholder='"petrol 50 QAR" / "help"' autocomplete="off"><button>➤</button></form></div>
  <nav>${TABS.map(([k, i, l]) => `<a href="#${k}" data-tab="${k}"><b>${i}</b>${l}</a>`).join('')}</nav>`;
  makeDraggable($('#chatbtn'));
  $('#chatf').addEventListener('submit', async (e) => {
    e.preventDefault(); const v = $('#chatin').value.trim(); if (!v) return; $('#chatin').value = ''; say(v, 'me');
    try {
      if (PENDING_DEL) { // waiting for "yes" to delete
        const id = PENDING_DEL; PENDING_DEL = 0;
        if (/^(yes|y|ok|okay|aama|aamaa|ama|ஆமா|ஆம்|சரி|sari|seri|delete|pannu|பண்ணு|confirm)\b/i.test(v)) { await St.remove('txns', id); say(`🗑️ #${id} delete ஆச்சு ✅`, 'bot'); await refresh(); return; }
        say('சரி, delete பண்ணல 👍', 'bot'); return;
      }
      const r = chatReply(v, O);
      if (r.undo) {
        const all = St.S.data.txns; const t = r.undo === 'last' ? all.reduce((m, x) => (!m || x.id > m.id ? x : m), null) : all.find((x) => x.id === r.undo);
        if (!t) { say(r.undo === 'last' ? 'Entry எதுவும் இல்லை Boss.' : `#${r.undo} entry இல்லை Boss.`, 'bot'); return; }
        PENDING_DEL = t.id;
        say(`இதை delete பண்ணவா?\n#${t.id} • ${t.date} • ${t.kind === 'in' ? 'வரவு +' : 'செலவு -'}${t.currency === 'QAR' ? 'QAR ' : '₹'}${fmt(t.amount)} • ${t.note || t.category || ''} (${t.source})\n👉 "ஆமா" / "yes" type பண்ணுங்க. வேற entry-ன்னா "#எண் delete" (எண் முகப்பு list-ல இருக்கு).`, 'bot'); return;
      }
      if (r.balance) {
        let b = r.balance; const low = v.toLowerCase();
        const l4 = St.S.data.assets.find((a) => a.last4 && new RegExp('\\b' + a.last4 + '\\b').test(v));
        if (l4) { const e2 = parseChatEntry(v.replace(new RegExp('\\b' + l4.last4 + '\\b'), ' ')); if (e2) b = e2; } // "4819 la 25000" → 25000, not 4819
        const val = b.neg ? -b.amount : b.amount;
        const banks = St.S.data.assets.filter((a) => a.currency === b.currency && ['savings', 'cash', 'emergency'].includes(a.kind));
        // which account? by last 4 digits, NRO / NRE / current, or bank name said in the message
        const said = banks.filter((a) => (a.last4 && low.includes(a.last4)) || ['nro', 'nre', 'current', 'savings', 'hdfc', 'icici', 'sbi', 'axis', 'kotak', 'iob', 'canara', 'kvb', 'tmb', 'cub', 'federal', 'indian'].some((w) => low.includes(w) && a.name.toLowerCase().includes(w)));
        const real = banks.filter((a) => !/^Bank \((INR|QAR)\)$/.test(a.name));
        let acc = said.length === 1 ? said[0] : null;
        if (!acc && !said.length && real.length === 1) acc = real[0];
        if (!acc && !said.length && !real.length) acc = banks.find((a) => a.name === (b.currency === 'QAR' ? 'Bank (QAR)' : 'Bank (INR)')) || null;
        if (!acc && (said.length > 1 || real.length > 1)) { say(`எந்த account Boss? இப்படி சொல்லுங்க: ${(said.length ? said : real).map((a) => `"${a.name.split(' ').filter((w) => /nro|nre|current|savings/i.test(w))[0] || (a.last4 || a.name)} ${val} irukku"`).join(' / ')}`, 'bot'); return; }
        const sym = (n) => (n < 0 ? '-' : '') + (b.currency === 'QAR' ? 'QAR ' : '₹') + fmt(Math.abs(n));
        if (acc) await St.setAccountBalance(acc.id, val, today()); else acc = (await St.add('assets', { name: b.currency === 'QAR' ? 'Bank (QAR)' : 'Bank (INR)', kind: 'savings', area: 'personal', value: val, currency: b.currency })).row;
        say(`✅ ${acc.name} balance ${sym(val)}-ஆ update ஆச்சு${val < 0 ? ' (minus / overdraft)' : ''} — இது செலவு இல்லை, account இருப்பு.`, 'bot'); await refresh();
      } else if (r.debt) {
        const d = r.debt; const ex = St.S.data.debts.find((x) => x.name.toLowerCase() === d.name.toLowerCase());
        const bal = d.currency === 'QAR' ? Math.round(d.balance * St.fxNow()) : d.balance;
        const row = { name: d.name, balance: bal, rate: d.rate, emi: d.emi || Math.round(bal * d.rate / 1200), due_day: d.due_day, area: d.area, last4: d.last4 };
        if (ex) await St.update('debts', ex.id, row); else await St.add('debts', row);
        say(`✅ கடன் ${ex ? 'update' : 'சேர்த்தாச்சு'}: ${row.name} • ₹${fmt(row.balance)} • வட்டி ${row.rate ? row.rate + '%/வருஷம் (' + Math.round(row.rate / 12 * 100) / 100 + ' ரூ/மாசம்)' : 'இல்லை'} • மாசம் ₹${fmt(row.emi)} • ${row.due_day}ம் தேதி\n👉 இவங்களுக்கு bank-ல இருந்து பணம் போனா, அந்த debit தானா இந்த கடன்ல கழியும் (வட்டி போக மீதி மட்டும் அசல்ல குறையும்). Bank-ல வர்ற பெயர் வேற மாதிரி இருந்தா Plan → கடன் → "Bank/UPI பெயர்"-ல போடுங்க.`, 'bot'); await refresh();
      } else if (r.entry) { const e = r.entry; const { row } = await St.add('txns', { kind: e.kind, area: e.area, amount: e.amount, currency: e.currency, category: e.category, note: e.note }, { source: 'chat' }); say(`✅ பதிவு: ${e.kind === 'in' ? 'வரவு' : 'செலவு'} ${e.currency === 'QAR' ? 'QAR ' + e.amount + ' (₹' + fmt(row.amount_inr) + ')' : '₹' + fmt(e.amount)} • ${e.area} • ${e.category}${e.note ? ' • ' + e.note : ''}\n(தப்புன்னா முகப்பு-ல #${row.id} delete பண்ணுங்க)`, 'bot'); await refresh(); }
      else say(r.reply, 'bot');
    } catch (err) { say('❌ ' + err.message, 'bot'); }
  });
}
// draggable chat bubble: drag anywhere, tap to open; position remembered on this device
function makeDraggable(btn) {
  const size = 56; const clamp = (v, max) => Math.max(8, Math.min(max - size - 8, v));
  const place = (x, y) => { btn.style.left = clamp(x, innerWidth) + 'px'; btn.style.top = clamp(y, innerHeight) + 'px'; btn.style.right = 'auto'; btn.style.bottom = 'auto'; };
  try { const p = JSON.parse(store.get('chatpos', 'null')); if (p) place(p.x * innerWidth, p.y * innerHeight); } catch { /* default spot */ }
  let start = null; let moved = false;
  btn.addEventListener('pointerdown', (e) => { const r = btn.getBoundingClientRect(); start = { dx: e.clientX - r.left, dy: e.clientY - r.top, x: e.clientX, y: e.clientY }; moved = false; btn.setPointerCapture(e.pointerId); });
  btn.addEventListener('pointermove', (e) => { if (!start) return; if (Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) > 8) moved = true; if (moved) { e.preventDefault(); place(e.clientX - start.dx, e.clientY - start.dy); } });
  btn.addEventListener('pointerup', () => {
    if (!start) return; start = null;
    if (moved) { const r = btn.getBoundingClientRect(); store.set('chatpos', JSON.stringify({ x: r.left / innerWidth, y: r.top / innerHeight })); }
    else openChat();
  });
  btn.addEventListener('pointercancel', () => { start = null; });
}
function say(t, who) { const d = document.createElement('div'); d.className = 'm ' + who; d.textContent = t; $('#msgs').appendChild(d); $('#msgs').scrollTop = 1e9; }
function openChat() { $('#chat').classList.add('on'); if (!$('#msgs').children.length) say('வணக்கம் Boss 🙏 என்ன வேணும்? "help" type பண்ணுங்க.', 'bot'); setTimeout(() => $('#chatin').focus(), 50); }

const ORDER = { txns: (a, b) => b.date.localeCompare(a.date) || b.id - a.id, trades: (a, b) => b.date.localeCompare(a.date) || b.id - a.id, stock_moves: (a, b) => b.date.localeCompare(a.date) || b.id - a.id, remittances: (a, b) => b.date.localeCompare(a.date), india_days: (a, b) => b.from_date.localeCompare(a.from_date), debts: (a, b) => b.rate - a.rate, goals: (a, b) => a.priority - b.priority, dues: (a, b) => a.paid - b.paid || a.due_date.localeCompare(b.due_date), items: (a, b) => a.name.localeCompare(b.name), assets: (a, b) => a.area.localeCompare(b.area) };
let noteTimer = null;
async function refresh() {
  O = computeAll(St.viewData(), today(), todayIndia()); await render();
  clearTimeout(noteTimer); noteTimer = setTimeout(scheduleNotes, 3000);
}
async function scheduleNotes() {
  try { const notes = upcomingNotes(St.viewData(), O, today()); await api('/notes', { method: 'PUT', body: { notes: await Promise.all(notes.map(async (n) => ({ at: n.at, blob: await St.sealNote({ title: n.title, body: n.body }) }))) } }); } catch (e) { console.log('notes', e); }
}
async function list(table) { return [...St.S.data[table]].sort(ORDER[table] || (() => 0)); }

async function render() {
  const tab = (location.hash || '#home').slice(1).split('/')[0];
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  $('#curbtn').textContent = CUR === 'INR' ? '₹ INR' : 'QAR';
  const fn = { home, plan, business, trading, more }[tab] || home;
  $('#main').innerHTML = await fn();
}
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });


// tap on QAR / INR card: this month's entries of that currency with running total + India net worth breakdown
function curList(cur) {
  const m = today().slice(0, 7); const tx = St.S.data.txns.filter((t) => t.currency === cur && t.date.slice(0, 7) === m).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const sym = (n) => (n < 0 ? '-' : '') + (cur === 'QAR' ? 'QAR ' : '₹') + fmt(Math.abs(n)); let run = 0;
  const rows = tx.map((t) => { if (t.kind === 'out') run += t.amount; return `<tr><td>${t.date.slice(5)}</td><td>${esc((t.note || t.category || '').slice(0, 28))}</td><td class="${t.kind === 'in' ? 'pos' : 'neg'}">${t.kind === 'in' ? '+' : '-'}${fmt(t.amount)}</td><td class="muted small">${t.kind === 'out' ? sym(run) : ''}</td></tr>`; }).join('');
  const sp = O.split;
  const head = cur === 'QAR'
    ? `<div class="row"><span class="grow">கையில / bank-ல இருப்பு</span><b>${sym(sp.qar.cash)}</b></div><div class="row"><span class="grow">இந்த மாசம் மொத்த செலவு</span><b class="neg">${sym(sp.qar.out)}</b></div><div class="muted small">QAR செலவு போட்டா (chat / photo / form) இருப்புல இருந்து தானா கழியும்.</div>`
    : `${St.S.data.assets.filter((a) => a.currency === 'INR' && ['savings', 'cash', 'emergency'].includes(a.kind)).map((a) => `<div class="row"><span class="grow">🏦 ${esc(a.name)}<div class="muted small">${a.bal_date ? 'balance ' + a.bal_date : 'balance தேதி இல்லை'}</div></span><b class="${a.value < 0 ? 'neg' : ''}">${sym(a.value)}</b></div>`).join('')}<div class="row"><span class="grow"><b>Bank accounts மொத்தம்</b></span><b class="${sp.inr.cash < 0 ? 'neg' : ''}">${sym(sp.inr.cash)}</b></div><div class="row"><span class="grow">FD / MF / gold / மற்றது</span><b>${sym(sp.inr.other)}</b></div><div class="row"><span class="grow">Business stock</span><b>${sym(sp.inr.stock)}</b></div><div class="row"><span class="grow">வர வேண்டியது − கொடுக்க வேண்டியது</span><b>${sym(sp.inr.dues)}</b></div><div class="row"><span class="grow">கடன்</span><b class="neg">−${sym(sp.inr.debts)}</b></div><div class="row"><span class="grow"><b>India net worth</b></span><b class="${cls(sp.inr.net)}">${sym(sp.inr.net)}</b></div><hr><div class="row"><span class="grow">இந்த மாசம் வந்தது</span><b class="pos">${sym(sp.inr.in)}</b></div><div class="row"><span class="grow">இந்த மாசம் செலவு</span><b class="neg">${sym(sp.inr.out)}</b></div>`;
  sheet(cur === 'QAR' ? '🇶🇦 QAR — இந்த மாசம்' : '🇮🇳 India ₹ — இந்த மாசம்', `${head}<h3>Entries (${m})</h3>${tx.length ? `<div style="max-height:320px;overflow:auto"><table><tr><th>தேதி</th><th>விவரம்</th><th>தொகை</th><th>செலவு கூட்டல்</th></tr>${rows}</table></div>` : '<div class="muted">இந்த மாசம் entry இல்லை</div>'}`);
}


// entries list: last 5 by default, search box, "View all"
let TXQ = ''; let TXALL = false; let TXOLD = false; let SELF = new Set();
const isOld = (t) => { const fr = St.S.data.meta.fresh; return !!fr && !(t.id > fr.id && t.date >= fr.date); };
function txRow(t) { return `<div class="row"${isOld(t) ? ' style="opacity:.5"' : ''}><div class="grow"><div class="t">${SELF.has(t.id) ? '🔁 ' : ''}${esc(t.note || t.category || '-')}</div><div class="muted small">#${t.id} • ${t.date} • ${t.area} • ${t.source === 'gap' ? 'SMS வராதது (balance-ல இருந்து)' : t.source}${SELF.has(t.id) ? ' • சொந்த account transfer (செலவு இல்லை)' : ''}${t.account ? ' • ' + esc((St.S.data.assets.find((a) => a.id === t.account) || {}).name || '') : ''}${t.recon === 'ok' ? ' • ✅ statement-ல உறுதி' : t.recon === 'not_in_stmt' ? ' • <span class="neg">⚠️ statement-ல இல்லை</span>' : t.recon === 'stmt_only' ? ' • 🏦 mail வரல' : ''}</div></div><b class="${t.kind === 'in' ? 'pos' : 'neg'}">${t.kind === 'in' ? '+' : '-'}${t.currency === 'QAR' ? 'QAR ' + fmt(t.amount) : '₹' + fmt(t.amount)}</b><button class="x" ${act(() => editTxn(t.id))}>✏️</button>${del('txns', t.id)}</div>`; }
function txRows() {
  const q = TXQ.trim().toLowerCase().replace(/^#/, '');
  SELF = selfTransfers(St.S.data.txns); const oldN = St.S.data.txns.filter(isOld).length;
  let tx = [...St.S.data.txns].filter((t) => TXOLD || !isOld(t)).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  if (q) tx = tx.filter((t) => String(t.id) === q || [t.note, t.category, t.date, t.area, t.source, String(t.amount), (St.S.data.assets.find((a) => a.id === t.account) || {}).name].some((x) => String(x || '').toLowerCase().includes(q)));
  const shown = TXALL || q ? tx.slice(0, 300) : tx.slice(0, 5);
  return (shown.map(txRow).join('') || `<div class="muted">${q ? 'கிடைக்கல' : 'இன்னும் entry இல்லை'}</div>`) +
    (tx.length > shown.length || TXALL ? `<button class="sec" style="width:100%;margin-top:8px" ${act(() => { TXALL = !TXALL; $('#txlist').innerHTML = txRows(); })}>${TXALL ? '⬆️ கடைசி 5 மட்டும்' : `📋 View all (${tx.length})`}</button>` : '') +
    (oldN ? `<button class="sec" style="width:100%;margin-top:8px" ${act(() => { TXOLD = !TXOLD; TXALL = TXOLD; $('#txlist').innerHTML = txRows(); })}>${TXOLD ? '🙈 பழைய entries மறை' : `📦 Fresh start-க்கு முன்னாடி உள்ள entries (${oldN}) — கணக்குல சேராது`}</button>` : '');
}
document.addEventListener('input', (e) => { if (e.target.id === 'txq') { TXQ = e.target.value; const l = $('#txlist'); if (l) l.innerHTML = txRows(); } });
// bank accounts: balance of each account, edit balance, delete a wrong one
function setBalSheet(a) {
  sheet(`✏️ ${esc(a.name)}`, form([{ k: 'value', label: 'இப்போ இருக்கிற balance (minus-ன்னா -1951.54)', type: 'number', val: a.value, req: true }, { k: 'name', label: 'பெயர்', val: a.name }], async (d) => { await St.update('assets', a.id, { name: d.name || a.name }); await St.setAccountBalance(a.id, Number(d.value), today()); closeSheet(); toast('✅ Balance update'); await refresh(); }, '✅ Save'));
}
// ---------- "கொடுத்தாச்சா?" cards: stay until Yes ----------
function payAsk() {
  const P = pendingPays(St.S.data, today()); if (!P.length) return '';
  const no = St.S.data.meta.pay_no || {};
  return P.map((p) => { const k = `${p.kind}:${p.id}:${p.due}`; const said = no[k];
    return `<div class="card" style="border:2px solid ${p.dir === 'in' ? '#22c55e' : '#f59e0b'};margin-bottom:8px"><div><b>${p.dir === 'in' ? '💰' : '💸'} ${esc(p.name)} ${esc(p.what)} ₹${fmt(p.amount)}</b></div>
    <div class="muted small">${p.due} due${said ? ` • ${said}-ல "இன்னும் இல்ல"-னு சொன்னீங்க` : ''}</div><div style="margin:6px 0">${p.dir === 'in' ? 'பணம் வந்துச்சா?' : 'கொடுத்தாச்சா?'}</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><button ${act(() => paySheet(p))}>✅ ${p.dir === 'in' ? 'வந்துச்சு' : 'கொடுத்தாச்சு'}</button><button class="sec" ${act(async () => { St.S.data.meta.pay_no = { ...(St.S.data.meta.pay_no || {}), [k]: today() }; await St.save(['meta']); toast('சரி Boss, கொடுக்கிற வரைக்கும் தினமும் கேப்பேன்'); render(); })}>⏳ இன்னும் இல்ல</button></div></div>`; }).join('');
}
function paySheet(p) {
  const accs = St.S.data.assets.filter((a) => ['savings', 'cash', 'emergency'].includes(a.kind));
  const def = accs.find((a) => a.currency === 'INR' && (!p.area || a.area === p.area)) || accs.find((a) => a.currency === 'INR') || accs[0];
  sheet(`✅ ${p.name} ${p.what}`, form([
    { k: 'amount', label: 'தொகை (account currency-ல)', type: 'number', val: p.amount, req: true },
    { k: 'account', label: p.dir === 'in' ? 'எந்த account-க்கு வந்துச்சு' : 'எந்த account-ல இருந்து', type: 'select', opts: [...accs.map((a) => [a.id, `${a.name} (${a.currency})`]), [0, 'Account இல்லாம']], val: def ? def.id : 0 },
    { k: 'date', label: 'தேதி', type: 'date', val: today() },
    { k: 'entry', label: 'Entry', type: 'select', opts: [['yes', p.dir === 'in' ? 'வரவு entry போடு (account கூடும்)' : 'செலவு entry போடு (account குறையும்)'], ['no', 'ஏற்கனவே SMS / statement-ல entry இருக்கு — paid மட்டும்']], val: 'yes' },
  ], async (v) => {
    if (v.entry === 'no') { if (p.kind === 'debt') { const d = St.S.data.debts.find((x) => x.id === p.id); St.payDebtOnly(d, v.date); await St.save(['debts']); } else { St.S.data.dues.find((x) => x.id === p.id).paid = 1; await St.save(['dues']); } }
    else await St.markPaid(p.kind, p.id, { account: Number(v.account), amount: Number(v.amount), date: v.date });
    closeSheet(); toast(p.dir === 'in' ? '✅ வரவு சேர்ந்தது' : '✅ செலவு entry சேர்ந்தது'); await refresh();
  }, '✅ Confirm'));
}
// 🔍 how the app reached this account's balance: every entry that moved it, newest first, with the running balance; likely double entries flagged
function balWhySheet(a) {
  const D = St.S.data; const moves = St.movesOf(a).sort((x, y) => String(y.date).localeCompare(String(x.date)) || y.id - x.id);
  const sgn = (t) => (t.kind === 'in' ? 1 : -1) * t.amount; const sym = (n) => (n < 0 ? '-' : '') + (a.currency === 'QAR' ? 'QAR ' : '₹') + fmt(Math.abs(n));
  const dup = (t) => moves.some((o) => o !== t && o.kind === t.kind && Math.abs(o.amount - t.amount) < 0.01 && Math.abs(Date.parse(o.date) - Date.parse(t.date)) <= 2 * 864e5);
  let run = a.value; const rows = moves.map((t) => { const r = `<div class="row small" style="align-items:flex-start${dup(t) ? ';background:rgba(245,158,11,.12);border-radius:8px' : ''}"><span class="grow">${t.date} • ${esc(t.note || t.category || '')}<div class="muted">${{ sms: '📩 SMS', mail: '📧 Mail', manual: '✍️ கையால', chat: '💬 Chat', photo: '📷 Photo' }[t.source] || t.source}${dup(t) ? ' • <b style="color:#f59e0b">👯 ரெண்டு தடவை?</b>' : ''} • அப்போ balance ${sym(run)}</div></span><b class="${t.kind === 'in' ? 'pos' : 'neg'}">${t.kind === 'in' ? '+' : '−'}${fmt(t.amount)}</b>${del('txns', t.id)}</div>`; run -= sgn(t); return r; }).join('');
  sheet(`🔍 ${a.name} — balance எப்படி வந்துச்சு`, `<div class="muted small">இப்போ app-ல: <b>${sym(a.value)}</b>${a.bal_date ? ` • கடைசியா balance போட்டது ${a.bal_date}` : ''}. கீழ இருக்குற ஒவ்வொரு entry-யும் balance-ஐ மாத்தினது. 👯 மஞ்சள் = ஒரே தொகை 2 நாளுக்குள்ள ரெண்டு தடவை — ஒன்னு duplicate-ஆ இருக்கலாம்; ✕ அழுத்தினா அந்த entry போய் balance திரும்ப சரியாகும்.</div>
  <div class="card" style="margin-top:8px">${rows || '<div class="muted">Balance போட்டதுக்கு அப்புறம் எதுவும் மாத்தல</div>'}<div class="row small"><span class="grow muted">${a.bal_date ? a.bal_date + '-ல ' : ''}bank / நீங்க கொடுத்த balance (இதுல இருந்து கணக்கு)</span><b>${sym(a.base ?? run)}</b></div></div>
  <button class="sec" style="width:100%;margin-top:8px" ${act(() => { closeSheet(); setBalSheet(a); })}>✏️ உண்மையான balance போடு</button>`);
}
function accountsCard() {
  const accs = St.S.data.assets.filter((a) => ['savings', 'cash', 'emergency'].includes(a.kind));
  if (!accs.length) return '';
  const sym = (n, c) => (n < 0 ? '-' : '') + (c === 'QAR' ? 'QAR ' : '₹') + fmt(Math.abs(n));
  const tot = (c) => accs.filter((a) => a.currency === c).reduce((x, a) => x + a.value, 0);
  const fr = St.S.data.meta.fresh;
  return `<h2>🏦 Bank accounts</h2>${fr ? `<div class="muted small" style="margin:-4px 0 8px">🔄 ${fr.date} முதல் கணக்கு • <a href="#" ${act(async () => { if (!confirm('பழைய entries-ஐயும் மறுபடி கணக்குல சேர்க்கவா?')) return; await St.undoFresh(); toast('↩️ பழைய கணக்கு'); await refresh(); })}>↩️ undo</a></div>` : ''}<button class="sec" style="width:100%;margin-bottom:8px" ${act(freshSheet)}>🔄 இன்னைல இருந்து புதுசா ஆரம்பி</button><div class="card">${accs.map((a) => `<div class="row"><div class="grow" ${act(() => balWhySheet(a))} style="cursor:pointer"><b>${esc(a.name)}</b><div class="muted small">🔍 ${a.bal_date ? 'balance ' + a.bal_date : 'தேதி இல்லை'}${/^Bank \((INR|QAR)\)$/.test(a.name) ? ' • chat-ல போட்டது' : ''}</div></div><b class="${a.value < 0 ? 'neg' : ''}">${sym(a.value, a.currency)}</b><button class="x" ${act(() => setBalSheet(a))}>✏️</button>${del('assets', a.id)}</div>`).join('')}
  <div class="row"><span class="grow"><b>India மொத்தம்</b></span><b class="${tot('INR') < 0 ? 'neg' : 'pos'}">${sym(tot('INR'), 'INR')}</b></div>${accs.some((a) => a.currency === 'QAR') ? `<div class="row"><span class="grow"><b>Qatar மொத்தம்</b></span><b>${sym(tot('QAR'), 'QAR')}</b></div>` : ''}</div>`;
}


function summaryCard() {
  const s = O.summary; if (!s) return '';
  const f = (n) => (n < 0 ? '-' : '') + '₹' + fmt(Math.abs(n));
  const m = s.month; const w = m.spent ? Math.round(m.wanted / m.spent * 100) : 0, u = m.unwanted_pct, k = m.spent ? 100 - w - u : 0;
  return `<h2>📊 இன்னைக்கு summary</h2><div class="card">
  <div class="row"><span class="grow">இன்னைக்கு செலவு</span><b class="neg">${f(s.today_out)}</b></div>${s.today_in ? `<div class="row"><span class="grow">இன்னைக்கு வரவு</span><b class="pos">${f(s.today_in)}</b></div>` : ''}
  ${s.today_items.map((x) => `<div class="row small"><span class="grow">${x.type === 'unwanted' ? '🟡' : x.type === 'wanted' ? '🟢' : '⚪'} ${esc(String(x.note).slice(0, 30))}</span><span>${f(x.amount)}</span></div>`).join('')}
  <div class="row" style="margin-top:6px"><span class="grow">இந்த மாசம் (personal)</span><b>${f(m.spent)}${m.budget ? ' / ' + f(m.budget) : ''}</b></div>
  <div class="bar" style="display:flex;height:10px;border-radius:6px;overflow:hidden;margin:6px 0"><i style="width:${w}%;background:var(--grn)"></i><i style="width:${u}%;background:var(--yel)"></i><i style="width:${k}%;background:#555"></i></div>
  <div class="muted small">🟢 தேவையானது ${f(m.wanted)} • 🟡 தேவையில்லாதது ${f(m.unwanted)} • ⚪ வகை தெரியாதது ${f(m.unknown)}</div>
  ${s.advice.map((a) => `<div class="small" style="margin-top:6px">${esc(a)}</div>`).join('')}
  <div class="muted small" style="margin-top:6px">தினமும் ${String(O.prefs.summary_hour ?? 21).padStart(2, '0')}:00-க்கு இந்த summary notification வரும் (Settings-ல நேரம் மாத்தலாம்).</div></div>`;
}

// ---------- HOME (Feature 1 + 7) ----------
async function home() {
  const tx = await list('txns'); const m = O.month; const nw = O.networth;
  const card = (k, l) => `<div class="stat"><div class="l">${l}</div><div class="small pos">+${money(m.areas[k].in)}</div><div class="small neg">-${money(m.areas[k].out)}</div><div class="v ${cls(m.areas[k].net)}">${money(m.areas[k].net)}</div></div>`;
  return `<h2>இன்னைக்கு</h2>${payAsk()}${O.alerts.length ? O.alerts.map((a) => `<div class="alert ${a.level}">${esc(a.text)}</div>`).join('') : '<div class="alert green">அவசரமா ஒன்னும் இல்லை Boss ✅</div>'}
  <div class="grid2" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
   <div class="card" style="margin:0" ${act(() => curList('QAR'))}><div class="muted small">🇶🇦 கத்தார் (QAR)</div><div class="big">QAR ${fmt(O.split.qar.cash)}</div><div class="muted small">கையில / bank-ல இருப்பு</div><div class="small neg">இந்த மாசம் செலவு QAR ${fmt(O.split.qar.out)}</div><div class="small pos">வந்தது QAR ${fmt(O.split.qar.in)}</div><div class="muted small">👆 tap: QAR செலவு list</div></div>
   <div class="card" style="margin:0" ${act(() => curList('INR'))}><div class="muted small">🇮🇳 இந்தியா (₹)</div><div class="big ${cls(O.split.inr.net)}">₹${fmt(O.split.inr.net)}</div><div class="muted small">India net worth</div><div class="small">Account-ல ₹${fmt(O.split.inr.cash)}</div><div class="small neg">இந்த மாசம் செலவு ₹${fmt(O.split.inr.out)}</div><div class="small pos">வந்தது ₹${fmt(O.split.inr.in)}</div><div class="muted small">👆 tap: விவரம்</div></div>
  </div>
  ${accountsCard()}
  ${summaryCard()}
  <div class="card"><div class="muted small">மொத்த Net worth (ரெண்டும் சேர்த்து)</div><div class="big ${cls(nw.total)}">${money(nw.total)}</div><div class="muted small">₹${fmt(nw.total)} • QAR ${fmt(nw.total_qar)} • 1 QAR = ₹${O.fx}</div>
  <div class="grid3" style="margin-top:10px"><div class="stat"><div class="l">Personal</div><div class="v">${money(nw.byArea.personal)}</div></div><div class="stat"><div class="l">Business</div><div class="v">${money(nw.byArea.business)}</div></div><div class="stat"><div class="l">Trading</div><div class="v">${money(nw.byArea.trading)}</div></div></div></div>
  <h2>இந்த மாசம் (${m.month})</h2><div class="grid3">${card('personal', 'Personal')}${card('business', 'Business')}${card('trading', 'Trading')}</div>
  <div class="card" style="margin-top:8px"><div class="row"><span class="grow">வந்தது</span><b class="pos">${money(m.total.in)}</b></div><div class="row"><span class="grow">போனது</span><b class="neg">${money(m.total.out)}</b></div><div class="row"><span class="grow">மிச்சம்</span><b class="${cls(m.total.net)}">${money(m.total.net)}</b></div></div>
  ${(St.S.data.meta.review || []).length ? `<h2>📥 படிக்க முடியாத SMS / mail (${St.S.data.meta.review.length})</h2><div class="card">${St.S.data.meta.review.slice(0, 10).map((r) => `<div class="row" style="align-items:flex-start"><div class="grow small">${esc(r.text.slice(0, 220))}<div class="muted small">${r.date}</div></div><button class="sec" ${act(() => reviewToEntry(r))}>➕</button><button class="x" ${act(async () => { await St.dismissReview(r.id); await refresh(); })}>✕</button></div>`).join('')}<div class="muted small">➕ அழுத்தி entry-ஆ சேர்க்கலாம், தேவையில்லைன்னா ✕.</div></div>` : ''}
  <div class="seg" style="margin-bottom:10px"><button ${act(() => { PHOTO_LANG = 'eng'; $('#photofile').click(); })}>📸 Bill photo</button><button class="sec" ${act(() => { PHOTO_LANG = 'tam'; $('#photofile').click(); })}>📸 தமிழ் bill</button><button class="sec" ${act(pasteText)}>📋 Live Text paste</button></div><input type="file" id="photofile" accept="image/*" style="display:none">
  <details class="card" open><summary>➕ வரவு / செலவு சேர்க்க</summary>${form([
    { k: 'kind', label: 'வகை', type: 'select', opts: [['out', 'செலவு'], ['in', 'வரவு']] }, { k: 'area', label: 'Area', type: 'select', opts: AREA },
    { k: 'amount', label: 'தொகை', type: 'number', req: true }, { k: 'currency', label: 'Currency', type: 'select', opts: ['INR', 'QAR'], val: CUR },
    { k: 'category', label: 'Category', ph: 'food / fuel / rent' }, { k: 'date', label: 'Date', type: 'date' }, { k: 'note', label: 'Note', full: true }], saveTo('txns'))}</details>
  <h2>சமீபத்திய entries</h2><input id="txq" type="search" placeholder="🔍 தேடு: பெயர் / தொகை / தேதி / #எண்" value="${esc(TXQ)}" autocomplete="off" style="margin-bottom:8px"><div class="card" id="txlist">${txRows()}</div>`;
}

// ---------- PLAN (Feature 2 + 4) ----------
const addMonthsISO = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 10); };
function debtSheet(x) {
  sheet('✏️ கடன் மாத்து', form([{ k: 'name', label: 'பெயர்', req: true, val: x.name }, { k: 'balance', label: 'மீதி தொகை (அசல்) ₹', type: 'number', req: true, val: x.balance },
    { k: 'type', label: 'கடன் வகை', type: 'select', opts: [['emi', 'EMI (அசல் + வட்டி சேர்ந்து குறையும்)'], ['interest_only', 'வட்டி மட்டும் (அசல் குறையாது)']], val: isIO(x) ? 'interest_only' : 'emi' },
    { k: 'repay', label: 'அசல் எப்படி அடைக்கணும்', type: 'select', opts: [['lump', 'மொத்தமா ஒரே தடவை'], ['part', 'பகுதி பகுதியா']], val: x.repay || 'lump' },
    { k: 'rate', label: 'வட்டி %', type: 'number', val: Math.round(x.rate / 12 * 100) / 100 }, { k: 'rate_unit', label: 'வட்டி %', type: 'select', opts: [['m', 'மாசத்துக்கு'], ['y', 'வருஷத்துக்கு']], val: 'm' },
    { k: 'emi', label: 'மாச payment ₹ (வட்டி மட்டும்னா காலியா விட்டா தானா கணக்கு)', type: 'number', val: x.emi }, { k: 'due_day', label: 'Due தேதி (1-31)', type: 'number', val: x.due_day },
    { k: 'area', label: 'Area', type: 'select', opts: AREA, val: x.area }, { k: 'last4', label: 'Loan A/c கடைசி 4 digit', val: x.last4 || '' }, { k: 'payee', label: 'Bank/UPI-ல வர்ற பெயர்', val: x.payee || '' }],
  async (f) => { const rate = Number(f.rate || 0) * (f.rate_unit === 'm' ? 12 : 1); const bal = Number(f.balance); const emi = f.type === 'interest_only' && (!Number(f.emi) || Math.abs(Number(f.emi) - x.balance * x.rate / 1200) < 1) ? Math.round(bal * rate / 1200) : Number(f.emi) || 0; const { rate_unit, ...rest } = f;
    await St.update('debts', x.id, { ...rest, balance: bal, rate, emi }); closeSheet(); toast('✅ கடன் மாத்தியாச்சு'); await refresh(); }, '✅ Save'));
}
const isIO = (x) => x.type === 'interest_only' || (x.type !== 'emi' && x.balance > 0 && x.rate > 0 && x.emi > 0 && Math.abs(x.emi - x.balance * x.rate / 1200) <= Math.max(1, x.balance * x.rate / 1200 * 0.02));
async function plan() {
  const [debts, goals, assets] = await Promise.all([list('debts'), list('goals'), list('assets')]);
  const p = O.plan; const d = O.debt; const s = d[O.strategy]; const pr = O.prefs;
  const setPref = (k, v) => async () => { await St.setPrefs({ [k]: v }); await refresh(); };
  const cmp = (l, x) => `<tr><td>${l}</td><td>${x.ok ? x.months + ' மாசம்' : '❌'}</td><td>${x.debt_free_date || '-'}</td><td>${x.ok ? '₹' + fmt(x.total_interest) : 'முடியாது'}</td></tr>`;
  return `<h2>இந்த மாசம் பணம் எங்க போகணும்</h2><div class="card"><div class="muted small">வருமானம் (salary ₹${fmt(p.salary_inr)} + business avg ₹${fmt(p.business_avg)})</div><div class="big">${money(p.income)}</div>
  ${p.steps.map((x) => `<div class="row"><span class="grow">${esc(x.step)}</span><b>${money(x.amount)}</b></div>`).join('')}
  ${p.shortfall ? `<div class="alert red">₹${fmt(p.shortfall)} குறையுது</div>` : ''}
  <div class="alert ${p.invest_ready ? 'green' : 'yellow'}">${p.invest_ready ? '✅' : '⏳'} ${esc(p.invest_reason)} • SIP date: ${p.sip_date}</div>
  <div class="muted small">Emergency fund: ₹${fmt(p.emergency.now)} / ₹${fmt(p.emergency.target)}</div><div class="bar"><i style="width:${Math.min(100, p.emergency.target ? p.emergency.now / p.emergency.target * 100 : 100)}%"></i></div></div>
  <h2>கடன் அடைக்கும் plan</h2><div class="card"><div class="seg"><button class="${O.strategy === 'avalanche' ? '' : 'sec'}" ${act(setPref('debt_strategy', 'avalanche'))}>Avalanche (interest மிச்சம்)</button><button class="${O.strategy === 'snowball' ? '' : 'sec'}" ${act(setPref('debt_strategy', 'snowball'))}>Snowball (சின்னது முதல்ல)</button></div>
  ${(d.interest_only || []).map((x) => `<div class="alert yellow" style="margin:8px 0"><b>🟡 ${esc(x.name)} — வட்டி மட்டும் கட்டுற கடன்</b><br>அசல் ₹${fmt(x.principal)} குறையாது • ${x.monthly_rate}% மாசம் (${x.rate}% வருஷம்)<br>மாசம் ₹${fmt(x.monthly_interest)} • வருஷம் <b>₹${fmt(x.yearly_interest)}</b> வட்டி மட்டும் போகுது
    ${x.lump ? `<div class="small" style="margin-top:6px"><b>மொத்தமா தான் அடைக்க முடியும்</b> — வட்டி ₹${fmt(x.payment)} கட்டிக்கிட்டே, மாசம் இவ்ளோ சேமிச்சா:</div>${x.options.map((o) => `<div class="row small"><div class="grow"><b>₹${fmt(o.save)} / மாசம் சேமிச்சா → ${o.months} மாசம்</b><div class="muted">அதுவரை வட்டி ₹${fmt(o.interest)}</div></div><button class="sec" style="padding:2px 8px" ${act(async () => { await St.add('goals', { name: x.name + ' கடன் அடைக்க', target: x.principal, target_date: addMonthsISO(today(), o.months), saved: 0, priority: 1 }); toast('🎯 சேமிப்பு goal சேர்ந்தது'); await refresh(); })}>🎯</button></div>`).join('')}<div class="muted small">🎯 அழுத்தினா அந்த சேமிப்பு Goal-ஆ சேரும். சீக்கிரம் அடைச்சா அவ்ளோ வட்டி மிச்சம்: ஒவ்வொரு மாசமும் ₹${fmt(x.monthly_interest)}.</div>`
    : `<div class="small" style="margin-top:6px">₹${fmt(x.payment)}-க்கு மேல மாசம் extra கட்டினா:</div>${x.options.map((o) => `<div class="row small"><span class="grow">+₹${fmt(o.extra)} / மாசம்</span><span>${o.months ? o.months + ' மாசத்துல முடியும்' : '❌'} • வட்டி ₹${fmt(o.interest)}</span></div>`).join('')}`}
    <div class="small" style="margin-top:4px"><a href="#" ${act(async () => { await St.update('debts', x.id, { repay: x.lump ? 'part' : 'lump' }); await refresh(); })}>${x.lump ? 'பகுதி பகுதியா கட்டலாம்-னா இங்க அழுத்துங்க' : 'மொத்தமா தான் கட்ட முடியும்-னா இங்க அழுத்துங்க'}</a></div></div>`).join('')}
  ${s.debts.length ? `<div class="big">${s.ok ? s.debt_free_date : '❌'}</div><div class="muted small">Debt-free date • மாசம் ₹${fmt(s.monthly_budget)} • ${esc(s.note || '')}</div>
  <table><tr><th>Plan</th><th>காலம்</th><th>முடியும்</th><th>Interest</th></tr>${cmp('EMI மட்டும்', d.minimum_only)}${cmp('Avalanche', d.avalanche)}${cmp('Snowball', d.snowball)}</table>
  ${d.months_saved ? `<div class="alert green">Extra ₹${fmt(pr.extra_debt_payment)}/மாசம் கட்டினா ${d.months_saved} மாசம் முன்னாடி முடியும், ₹${fmt(d.interest_saved)} interest மிச்சம்</div>` : ''}
  <h3>வரிசை</h3>${s.debts.filter((x) => x.date).sort((a, b) => a.months - b.months).map((x) => `<div class="row"><span class="grow">${esc(x.name)}</span><span class="muted small">${x.date}</span></div>`).join('')}` : '<div class="muted">கடன் சேர்த்தா plan வரும்</div>'}
  ${form([{ k: 'extra_debt_payment', label: 'What-if: மாசம் extra கட்டினா (₹)', type: 'number', val: pr.extra_debt_payment, full: true }], async (x) => { await St.setPrefs(x); await refresh(); }, 'கணக்கு போடு')}</div>
  <div class="card">${debts.map((x) => `<div class="row"><div class="grow"><b>${esc(x.name)}</b><div class="muted small">₹${fmt(x.balance)} • ${x.rate}% வருஷம் (${Math.round(x.rate / 12 * 100) / 100}% மாசம்) • ${isIO(x) ? '<span class="pill">வட்டி மட்டும்</span> ' : ''}${isIO(x) ? 'வட்டி' : 'EMI'} ₹${fmt(x.emi)} • ${x.due_day}ம் தேதி${x.last4 ? ' • ••' + esc(x.last4) : ''}${x.payee ? ' • 🏦 ' + esc(x.payee) : ''}</div></div><button class="x" title="மாத்து" ${act(() => debtSheet(x))}>✏️</button>${del('debts', x.id)}</div>`).join('')}
  <details><summary>➕ கடன் சேர்க்க</summary>${form([{ k: 'name', label: 'பெயர்', req: true }, { k: 'balance', label: 'மீதி தொகை (அசல்) ₹', type: 'number', req: true }, { k: 'type', label: 'கடன் வகை', type: 'select', opts: [['emi', 'EMI (அசல் + வட்டி சேர்ந்து குறையும்)'], ['interest_only', 'வட்டி மட்டும் (அசல் குறையாது)']] }, { k: 'rate', label: 'வட்டி %', type: 'number' }, { k: 'rate_unit', label: 'வட்டி %', type: 'select', opts: [['m', 'மாசத்துக்கு (உதா: 5% / 2 ரூபாய் வட்டி)'], ['y', 'வருஷத்துக்கு (bank loan)']] }, { k: 'emi', label: 'மாச payment ₹ (வட்டி மட்டும்னா காலியா விடுங்க)', type: 'number' }, { k: 'due_day', label: 'Due தேதி (1-31)', type: 'number', val: 5 }, { k: 'area', label: 'Area', type: 'select', opts: AREA }, { k: 'last4', label: 'Loan A/c கடைசி 4 digit (EMI SMS-க்கு)', ph: '5678' }, { k: 'payee', label: 'Bank/UPI-ல வர்ற பெயர்', ph: 'KUMARESAN' }], async (x) => { const rate = Number(x.rate || 0) * (x.rate_unit === 'm' ? 12 : 1); const bal = Number(x.balance); const emi = Number(x.emi) || (x.type === 'interest_only' ? Math.round(bal * rate / 1200) : 0); const { rate_unit, ...rest } = x; await St.add('debts', { ...rest, balance: bal, rate, emi }); toast('✅ கடன் சேர்ந்தது'); await refresh(); })}</details>
  <details><summary>✏️ Balance update</summary>${form([{ k: 'id', label: 'கடன்', type: 'select', opts: debts.map((x) => [x.id, x.name]) }, { k: 'balance', label: 'புது மீதி ₹', type: 'number', req: true }, { k: 'last4', label: 'Loan A/c கடைசி 4 digit (optional)' }, { k: 'payee', label: 'Bank/UPI பெயர் (optional)' }], async (x) => { await St.update('debts', x.id, { balance: x.balance, ...(x.last4 ? { last4: x.last4 } : {}), ...(x.payee ? { payee: x.payee } : {}) }); toast('✅'); await refresh(); })}</details></div>
  <h2>எப்போ எடுக்கணும் (Withdraw order)</h2><div class="card">${p.withdraw_order.map((a, i) => `<div class="row"><span>${i + 1}.</span><span class="grow">${esc(a.name)} <span class="pill">${a.kind}</span></span><b>${money(a.value_inr)}</b></div>`).join('') || '<div class="muted">Assets சேர்த்தா வரும்</div>'}<div class="muted small">Tax, exit load குறைவானது முதல்ல; emergency fund கடைசியா.</div></div>
  <h2>Goals</h2>${O.goals.map((g) => `<div class="card"><div class="row" style="border:0;padding:0"><b class="grow">${esc(g.name)}</b><span class="pill ${g.on_track ? 'ok' : 'warn'}">${g.on_track ? 'on track' : 'பின்னாடி'}</span>${del('goals', g.id)}</div>
  <div class="muted small">இன்னைக்கு ₹${fmt(g.target_today)} → ${g.date}-ல ₹${fmt(g.target_future)} (inflation சேர்த்து)</div><div class="bar" style="margin:6px 0"><i style="width:${g.progress_pct}%"></i></div><div class="small">சேர்த்தது ₹${fmt(g.saved)} • மாசம் <b>₹${fmt(g.monthly_needed)}</b> வேணும் • ${g.months} மாசம்</div></div>`).join('')}
  <details class="card"><summary>➕ Goal சேர்க்க</summary>${form([{ k: 'name', label: 'Goal', req: true, ph: 'வீடு / கார் / படிப்பு' }, { k: 'target', label: 'இன்றைய விலை ₹', type: 'number', req: true }, { k: 'target_date', label: 'Target date', type: 'date' }, { k: 'saved', label: 'இதுவரை சேர்த்தது ₹', type: 'number' }, { k: 'priority', label: 'Priority (1=முதல்)', type: 'number', val: 3 }, { k: 'inflation', label: 'Inflation %', type: 'number', val: 6 }], saveTo('goals'))}
  ${goals.length ? `<h3>Saved update</h3>${form([{ k: 'id', label: 'Goal', type: 'select', opts: goals.map((x) => [x.id, x.name]) }, { k: 'saved', label: 'சேர்த்தது ₹', type: 'number', req: true }], async (x) => { await St.update('goals', x.id, { saved: x.saved }); toast('✅'); await refresh(); })}` : ''}</details>
  <h2>Retirement</h2><div class="card"><div class="big">₹${fmt(O.retirement.corpus)}</div><div class="muted small">${pr.retire_age} வயசுல மாசம் ₹${fmt(O.retirement.monthly_need_then)} வேணும் (${O.retirement.years} வருஷம் கழிச்சு)</div><div>மாசம் SIP: <b>₹${fmt(O.retirement.monthly_sip)}</b></div>
  <details><summary>மாற்ற</summary>${form([{ k: 'current_age', label: 'இப்போ வயசு', type: 'number', val: pr.current_age }, { k: 'retire_age', label: 'Retire வயசு', type: 'number', val: pr.retire_age }, { k: 'retire_monthly_need', label: 'மாசம் தேவை (இன்றைய ₹)', type: 'number', val: pr.retire_monthly_need }, { k: 'expected_return', label: 'Return %', type: 'number', val: pr.expected_return }, { k: 'inflation', label: 'Inflation %', type: 'number', val: pr.inflation }], async (x) => { await St.setPrefs(x); await refresh(); })}</details></div>
  <h2>சொத்து / Accounts</h2><div class="card">${assets.map((a) => `<div class="row"><div class="grow"><b>${esc(a.name)}</b> <span class="pill">${a.kind}</span>${a.last4 ? ` <span class="pill">••${esc(a.last4)}</span>` : ''}<div class="muted small">${a.area}</div></div><b>${a.currency === 'QAR' ? 'QAR ' : '₹'}${fmt(a.value)}</b>${del('assets', a.id)}</div>`).join('')}
  <details><summary>➕ சேர்க்க</summary>${form([{ k: 'name', label: 'பெயர்', req: true, ph: 'SBI savings / QNB / FD' }, { k: 'last4', label: 'A/c கடைசி 4 digit', ph: '1234' }, { k: 'kind', label: 'வகை', type: 'select', opts: [['savings', 'Savings'], ['emergency', 'Emergency fund'], ['cash', 'Cash'], ['fd', 'FD'], ['liquid_mf', 'Liquid MF'], ['equity_mf', 'Equity MF'], ['stocks', 'Stocks'], ['gold', 'Gold'], ['trading_capital', 'Trading capital'], ['other', 'Other']] }, { k: 'value', label: 'மதிப்பு', type: 'number', req: true }, { k: 'currency', label: 'Currency', type: 'select', opts: ['INR', 'QAR'] }, { k: 'area', label: 'Area', type: 'select', opts: AREA }], saveTo('assets'))}</details>
  ${assets.length ? `<details><summary>✏️ மதிப்பு update</summary>${form([{ k: 'id', label: 'Account', type: 'select', opts: assets.map((x) => [x.id, x.name]) }, { k: 'value', label: 'புது மதிப்பு', type: 'number', req: true }, { k: 'last4', label: 'A/c கடைசி 4 digit (optional)' }], async (x) => { await St.update('assets', x.id, x.last4 ? { value: x.value, last4: x.last4 } : { value: x.value }); toast('✅'); await refresh(); })}</details>` : ''}</div>`;
}

// ---------- BUSINESS (Feature 2b) ----------
async function business() {
  const [items, dues, moves] = await Promise.all([list('items'), list('dues'), list('stock_moves')]);
  const st = O.stock; const re = st.filter((s) => s.reorder); const names = Object.fromEntries(items.map((i) => [i.id, i.name]));
  const lv = St.S.data.meta.lorav;
  const lorav = lv ? `<h2>🏪 Lorav (${lv.date})</h2><div class="card"><div class="grid3"><div class="stat"><div class="l">இன்னைக்கு sale</div><div class="v">₹${fmt(lv.sales_today)}</div></div><div class="stat"><div class="l">Collection</div><div class="v pos">₹${fmt(lv.coll_today)}</div></div><div class="stat"><div class="l">Profit</div><div class="v pos">₹${fmt(lv.profit_today)}</div></div></div>
  <div class="row"><span class="grow">இந்த மாசம் sale / profit</span><b>₹${fmt(lv.month_sales)} / ₹${fmt(lv.month_profit)}</b></div><div class="row"><span class="grow">Cash + Bank</span><b>₹${fmt(lv.cash + lv.bank)}</b></div><div class="row"><span class="grow">Stock (landed)</span><b>₹${fmt(lv.stock_value)}</b></div><div class="row"><span class="grow">வர வேண்டியது / கொடுக்க வேண்டியது</span><b>₹${fmt(lv.receivable)} / ₹${fmt(lv.payable)}</b></div></div>` : '';
  return lorav + `<div class="grid3"><div class="stat"><div class="l">Stock மதிப்பு</div><div class="v">${money(O.stock_value)}</div></div><div class="stat"><div class="l">வரவேண்டியது</div><div class="v pos">${money(O.dues.receivable)}</div></div><div class="stat"><div class="l">கொடுக்கணும்</div><div class="v neg">${money(O.dues.payable)}</div></div></div>
  <h2>வாங்க வேண்டிய stock</h2><div class="card">${re.length ? re.map((s) => `<div class="row"><div class="grow"><b>${esc(s.name)}</b><div class="muted small">இருப்பு ${s.qty} ${esc(s.unit)}${s.days_cover !== null ? ' • ' + s.days_cover + ' நாள் வரும்' : ''} • நாளுக்கு ${s.daily_sales} விற்பனை${s.best_supplier ? ` • குறைந்த rate: ${esc(s.best_supplier.party)} ₹${s.best_supplier.last_rate}` : ''}</div></div><b>${s.suggest_qty} ${esc(s.unit)}</b></div>`).join('') : '<div class="muted">எல்லாம் போதுமான அளவு இருக்கு ✅</div>'}
  <div class="muted small">வாங்குறதுக்கு முன்னாடி chat-ல "₹50000 stock வாங்கலாமா?" கேளுங்க — cash flow check பண்ணும்.</div></div>
  <details class="card" open><summary>➕ வாங்கினது / வித்தது</summary>${items.length ? form([{ k: 'item_id', label: 'Item', type: 'select', opts: items.map((i) => [i.id, i.name]) }, { k: 'kind', label: 'வகை', type: 'select', opts: [['sell', 'விற்பனை'], ['buy', 'வாங்கினது'], ['adjust', 'Adjust (+/-)']] }, { k: 'qty', label: 'எண்ணிக்கை', type: 'number', req: true }, { k: 'rate', label: 'Rate ₹ (ஒன்றுக்கு)', type: 'number' }, { k: 'party', label: 'Client / Supplier' }, { k: 'date', label: 'Date', type: 'date' }], saveTo('stock_moves')) : '<div class="muted">முதல்ல item சேர்க்கணும்</div>'}</details>
  <h2>Stock</h2><div class="card" style="overflow-x:auto"><table><tr><th>Item</th><th>இருப்பு</th><th>நாள்</th><th>Margin</th><th></th></tr>${st.map((s) => `<tr><td>${esc(s.name)}${s.dead ? ' <span class="pill bad">dead</span>' : ''}${s.reorder ? ' <span class="pill warn">வாங்கு</span>' : ''}</td><td>${s.qty}</td><td>${s.days_cover ?? '-'}</td><td>${s.margin_pct ?? '-'}%</td><td>${del('items', s.id)}</td></tr>`).join('')}</table>
  <details><summary>➕ புது item</summary>${form([{ k: 'name', label: 'பெயர்', req: true, ph: 'LED Bulb 9W' }, { k: 'unit', label: 'Unit', val: 'pcs' }, { k: 'qty', label: 'இப்போ இருப்பு', type: 'number' }, { k: 'cost', label: 'வாங்கும் விலை ₹', type: 'number' }, { k: 'price', label: 'விற்கும் விலை ₹', type: 'number' }, { k: 'reorder_level', label: 'Reorder level', type: 'number' }, { k: 'gst_rate', label: 'GST %', type: 'number', val: 18 }], saveTo('items'))}</details></div>
  <h2>Client / Supplier பாக்கி</h2><div class="card">${dues.map((u) => `<div class="row"><div class="grow"><b>${esc(u.party)}</b> <span class="pill ${u.paid ? 'ok' : u.due_date < today() ? 'bad' : ''}">${u.paid ? 'paid' : u.kind === 'receivable' ? 'வரணும்' : 'கொடுக்கணும்'}</span><div class="muted small">₹${fmt(u.amount)} • ${u.due_date} ${esc(u.note)}</div></div>${u.paid ? '' : `<button class="sec" ${act(async () => { await St.update('dues', u.id, { paid: 1 }); toast('✅ Paid'); await refresh(); })}>Paid</button>`}${del('dues', u.id)}</div>`).join('') || '<div class="muted">பாக்கி இல்லை</div>'}
  <details><summary>➕ சேர்க்க</summary>${form([{ k: 'party', label: 'Client / Supplier', req: true }, { k: 'kind', label: 'வகை', type: 'select', opts: [['receivable', 'Client தரணும்'], ['payable', 'Supplier-க்கு கொடுக்கணும்']] }, { k: 'amount', label: 'தொகை ₹', type: 'number', req: true }, { k: 'due_date', label: 'Due date', type: 'date' }, { k: 'note', label: 'Note', full: true }], saveTo('dues'))}</details></div>
  <h2>சமீபத்திய stock moves</h2><div class="card">${moves.slice(0, 25).map((x) => `<div class="row"><div class="grow"><div class="t">${esc(names[x.item_id] || '#' + x.item_id)} • ${x.kind} ${x.qty}</div><div class="muted small">${x.date} • ₹${x.rate} • ${esc(x.party)}</div></div>${del('stock_moves', x.id)}</div>`).join('') || '<div class="muted">இல்லை</div>'}</div>`;
}

// ---------- TRADING (Feature 3) ----------
async function trading() {
  const trades = await list('trades'); const t = O.trading; const pr = O.prefs;
  return `${t.stop_today ? '<div class="alert red">🔴 இன்னைக்கு loss limit தாண்டிடுச்சு — STOP</div>' : ''}${t.stop_week ? '<div class="alert red">🔴 வார loss limit தாண்டிடுச்சு</div>' : ''}
  <div class="grid2"><div class="stat"><div class="l">இன்னைக்கு</div><div class="v ${cls(t.today)}">₹${fmt(t.today)}</div></div><div class="stat"><div class="l">இந்த வாரம்</div><div class="v ${cls(t.week)}">₹${fmt(t.week)}</div></div><div class="stat"><div class="l">இந்த மாசம்</div><div class="v ${cls(t.month)}">₹${fmt(t.month)}</div></div><div class="stat"><div class="l">மொத்தம்</div><div class="v ${cls(t.total)}">₹${fmt(t.total)}</div></div></div>
  <div class="card" style="margin-top:10px"><div class="row"><span class="grow">Capital (limit ${pr.trading_capital_pct}% = ₹${fmt(t.capital_limit)})</span><b class="${t.capital > t.capital_limit && t.capital_limit > 0 ? 'neg' : ''}">₹${fmt(t.capital)}</b></div>
  <div class="row"><span class="grow">Risk per trade (${pr.risk_pct}%)</span><b>₹${fmt(t.risk_per_trade)}</b></div><div class="row"><span class="grow">Daily / Weekly loss limit</span><b>₹${fmt(pr.daily_loss_limit)} / ₹${fmt(pr.weekly_loss_limit)}</b></div>
  <div class="row"><span class="grow">Win rate • Avg RR</span><b>${t.win_rate}% • ${t.avg_rr ?? '-'}</b></div><div class="row"><span class="grow">Drawdown இப்போ / max</span><b>₹${fmt(t.drawdown_now)} / ₹${fmt(t.max_drawdown)}${t.drawdown_pct !== null ? ` (${t.drawdown_pct}%)` : ''}</b></div>
  <div class="row"><span class="grow">Charges மொத்தம்</span><b>₹${fmt(t.charges)}</b></div>${t.withdraw_profit ? `<div class="alert green">₹${fmt(t.withdraw_profit)} profit withdraw பண்ணலாம் → கடன் / emergency / investment</div>` : ''}
  <button class="sec" style="width:100%;margin-top:8px" ${act(async () => { const r = await api('/sync', { method: 'POST' }); await St.loadAll(); const n = await St.processInbox(); toast((r.dhan_error || r.dhan || 'Synced') + (n ? ` • ${n} entries` : '')); await refresh(); })}>🔄 Dhan + Rate sync இப்போ</button></div>
  <h2>Setup வாரியா</h2><div class="card"><table><tr><th>Setup</th><th>Trades</th><th>Win%</th><th>P&L</th></tr>${t.setups.map((s) => `<tr><td>${esc(s.setup)}</td><td>${s.trades}</td><td>${s.win_rate}%</td><td class="${cls(s.pnl)}">₹${fmt(s.pnl)}</td></tr>`).join('')}</table></div>
  <details class="card"><summary>➕ Trade சேர்க்க</summary>${form([{ k: 'date', label: 'Date', type: 'date' }, { k: 'symbol', label: 'Symbol', ph: 'NIFTY' }, { k: 'segment', label: 'Segment', type: 'select', opts: [['fno', 'F&O'], ['intraday', 'Intraday equity'], ['delivery_st', 'Delivery <1yr'], ['delivery_lt', 'Delivery >1yr']] }, { k: 'setup', label: 'Setup', ph: 'OB / FVG / Liquidity sweep' }, { k: 'pnl', label: 'P&L ₹ (loss = -)', type: 'number', req: true }, { k: 'charges', label: 'Charges ₹', type: 'number' }, { k: 'note', label: 'Note', full: true }], saveTo('trades'))}</details>
  ${trades.some((x) => x.source === 'dhan' && !x.setup) ? `<details class="card"><summary>🏷️ Dhan trade-க்கு setup name</summary>${form([{ k: 'id', label: 'Trade', type: 'select', opts: trades.filter((x) => !x.setup).map((x) => [x.id, `${x.date} ${x.symbol} ₹${fmt(x.pnl)}`]) }, { k: 'setup', label: 'Setup', req: true }], async (x) => { await St.update('trades', x.id, { setup: x.setup }); toast('✅'); await refresh(); })}</details>` : ''}
  <h2>Trades</h2><div class="card">${trades.slice(0, 50).map((x) => `<div class="row"><div class="grow"><div class="t">${esc(x.symbol || '-')} <span class="pill">${esc(x.setup || x.segment)}</span></div><div class="muted small">${x.date} • ${x.source}</div></div><b class="${cls(x.pnl - x.charges)}">₹${fmt(x.pnl - x.charges)}</b>${del('trades', x.id)}</div>`).join('') || '<div class="muted">இன்னும் trade இல்லை</div>'}</div>`;
}

// ---------- MORE: currency (F6), tax (F5), settings, iPhone setup ----------
function spark(rows) {
  if (rows.length < 2) return '';
  const v = rows.map((r) => r.qar_inr); const mn = Math.min(...v); const mx = Math.max(...v); const w = 300; const h = 60;
  const pts = v.map((x, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(h - 4 - (mx === mn ? 0.5 : (x - mn) / (mx - mn)) * (h - 8)).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="#75e6c8" stroke-width="2"/></svg><div class="muted small">${rows[0].date} → ${rows[rows.length - 1].date} • min ${mn} • max ${mx}</div>`;
}
async function more() {
  const segs = [['fx', '💱 Rate'], ['tax', '🧾 Tax'], ['iphone', '📱 iPhone'], ['settings', '⚙️ Settings']];
  const head = `<div class="seg" style="margin-top:8px">${segs.map(([k, l]) => `<button class="${sub === k ? '' : 'sec'}" ${act(() => { sub = k; render(); })}>${l}</button>`).join('')}</div>`;
  const pr = O.prefs;
  if (sub === 'fx') {
    const f = O.fx_info; const rem = await list('remittances');
    return head + `<div class="card"><div class="muted small">1 QAR =</div><div class="big">₹${f.latest}</div><div>30 நாள் avg ₹${f.avg30} • 90 நாள் avg ₹${f.avg90}</div><div class="alert ${/நல்ல/.test(f.verdict) ? 'green' : /குறைவு/.test(f.verdict) ? 'yellow' : 'green'}" style="margin-top:8px">${esc(f.verdict)}</div>${spark(f.history)}
    ${form([{ k: 'rate_target', label: 'இந்த rate தாண்டினா alert (0 = off)', type: 'number', val: pr.rate_target, full: true }], async (x) => { await St.setPrefs(x); await refresh(); }, 'Save')}</div>
    <h2>Remittance</h2><div class="card"><div class="muted small">இந்த வருஷம் அனுப்பினது QAR ${fmt(f.year_sent_qar)} • fee QAR ${fmt(f.year_fee_qar)}</div>${f.services.map((s) => `<div class="row"><span class="grow">${esc(s.service)} (${s.count})</span><b>₹${s.effective_rate}/QAR</b></div>`).join('')}
    ${rem.slice(0, 20).map((r) => `<div class="row"><div class="grow">${r.date} • ${esc(r.service)}</div><span>QAR ${fmt(r.qar)} → ₹${fmt(r.inr)}</span>${del('remittances', r.id)}</div>`).join('')}
    <details><summary>➕ அனுப்பினதை பதிவு</summary>${form([{ k: 'date', label: 'Date', type: 'date' }, { k: 'service', label: 'Service', ph: 'Al Zaman / QNB / app' }, { k: 'qar', label: 'QAR அனுப்பினது', type: 'number', req: true }, { k: 'inr', label: '₹ கிடைச்சது', type: 'number', req: true }, { k: 'fee_qar', label: 'Fee QAR', type: 'number' }], saveTo('remittances'))}</details></div>`;
  }
  if (sub === 'tax') {
    const t = O.tax; const days = await list('india_days');
    return head + `<div class="card"><b>${t.fy}</b><div class="row"><span class="grow">India-ல நாள்</span><b>${t.india_days}</b></div><div class="alert ${t.india_days >= 120 ? 'yellow' : 'green'}">${esc(t.residency_note)}</div>
    <h3>Trading (FY)</h3>${Object.entries(t.trading).map(([k, v]) => `<div class="row"><span class="grow">${k}</span><b class="${cls(v)}">₹${fmt(v)}</b></div>`).join('')}<div class="muted small">F&O turnover (approx) ₹${fmt(t.fno_turnover_approx)}</div>
    <h3>GST இந்த மாசம்</h3><div class="row"><span class="grow">Output / Input</span><b>₹${fmt(t.gst_month.output)} / ₹${fmt(t.gst_month.input)}</b></div><div class="row"><span class="grow">கட்ட வேண்டியது (due ${t.gst_month.due})</span><b>₹${fmt(t.gst_month.payable)}</b></div>
    <h3>Dates</h3>${t.advance_tax_next ? `<div class="row"><span class="grow">Advance tax</span><b>${t.advance_tax_next.date} (${t.advance_tax_next.cumulative})</b></div>` : ''}<div class="row"><span class="grow">ITR due</span><b>${t.itr_due}</b></div>
    <div class="muted small">${esc(t.note)}</div></div>
    <h2>India-ல இருந்த நாட்கள்</h2><div class="card">${days.map((d) => `<div class="row"><span class="grow">${d.from_date} → ${d.to_date}</span>${del('india_days', d.id)}</div>`).join('')}${form([{ k: 'from_date', label: 'From', type: 'date' }, { k: 'to_date', label: 'To', type: 'date' }], saveTo('india_days'), 'சேர்')}</div>`;
  }
  if (sub === 'iphone') {
    const ak = await api('/apikey'); const dh = await api('/dhan');
    const standalone = window.navigator.standalone || matchMedia('(display-mode: standalone)').matches;
    return head + `<h2>1. Home Screen-ல install</h2><div class="card">${standalone ? '✅ App mode-ல ஓடுது' : 'Safari-ல <b>Share ⬆️ → Add to Home Screen</b> பண்ணுங்க. அப்புறம் Home Screen icon-ல இருந்து open பண்ணுங்க.'}</div>
    <h2>2. Notifications</h2><div class="card"><div class="muted small">Home Screen app-ல இருந்து மட்டும் வேலை செய்யும் (iOS 16.4+).</div><div class="grid2" style="margin-top:8px"><button ${act(enablePush)}>🔔 On பண்ணு</button><button class="sec" ${act(async () => { const r = await api('/push/test', { method: 'POST' }); toast(r.sent ? '✅ Sent' : r.subs ? `❌ Apple push அனுப்பல (${(r.diag || []).join(', ')}) — 🔔 On பண்ணு மறுபடி அழுத்துங்க` : 'Subscription இல்லை — 🔔 On பண்ணு அழுத்துங்க'); })}>Test</button></div><button class="sec" style="width:100%;margin-top:8px" ${act(async () => { const r = await api('/push/test', { method: 'POST', body: { enc: await St.sealNote({ title: '📊 இன்னைக்கு கணக்கு', body: summaryText(O.summary, { short: true }) }) } }); toast(r.sent ? '✅ Summary அனுப்பியாச்சு' : 'Subscription இல்லை — 🔔 On பண்ணு அழுத்துங்க'); })}>📊 Daily summary-ஐ இப்போவே அனுப்பு</button><div class="muted small" style="margin-top:6px">தினமும் ${String(O.prefs.summary_hour ?? 21).padStart(2, '0')}:00-க்கு தானா வரும் — அன்னைக்கு அந்த நேரத்துக்கு முன்னாடி app-ஐ ஒரு தடவையாவது திறந்திருக்கணும்.</div></div>
    <h2>📡 கடைசியா வந்த SMS / mail</h2><div class="card">${(await api('/sms/log')).map((l) => `<div class="row"><span class="grow small">${new Date(l.t).toLocaleString()} • ${esc(l.src)}</span><b class="small">${esc(l.r)}${l.n ? ' (' + l.n + ')' : ''}</b></div>`).join('') || '<div class="muted small">இன்னும் எதுவும் server-க்கு வரல — Shortcuts automation ஓடலன்னு அர்த்தம்</div>'}</div>
    <h2>3. Bank SMS auto (Shortcuts)</h2><div class="card"><div>Keys: ${ak.count}</div><button style="width:100%;margin:8px 0" ${act(async () => { const r = await api('/apikey', { method: 'POST', body: {} }); $('#keyout').innerHTML = `<p>இந்த key-ஐ copy பண்ணுங்க (திரும்ப காட்டாது):</p><code>${esc(r.key)}</code>`; })}>🔑 புது Shortcuts key</button><div id="keyout"></div>
    <ol class="small"><li>Shortcuts app-ல உங்க shortcut-ஐ திறங்க (புது iOS-ல automation shortcut-க்குள்ளயே இருக்கும்) → <b>Automation</b> → <b>Message</b> → "Message contains" = <b>Debit</b> / <b>Credit</b> / <b>Purchase</b> (ஒவ்வொன்னுக்கும் ஒரு shortcut)</li><li>Automation <b>Turned On</b>-ல இருக்கணும், கேக்காமலே ஓடணும் (Duplicate பண்ணா off ஆயிடும் — மறுபடி on பண்ணுங்க)</li><li>Action: <b>Get Contents of URL</b><br>URL: <code>${esc(location.origin)}/api/sms</code><br>Method: <b>POST</b> • Headers: <code>X-Logu-Key</code> = உங்க key<br>Request Body: JSON → <code>text</code> = <b>Shortcut Input</b> (Message content)</li><li>ஒவ்வொரு bank-க்கும் ஒரு automation. OTP SMS தானா skip ஆகும்.</li></ol>
    <button class="sec" style="width:100%" ${act(async () => { if (!confirm('எல்லா keys-ம் delete?')) return; await api('/apikey', { method: 'DELETE' }); render(); })}>எல்லா keys-ம் நீக்கு</button></div>
    <h2>4. Dhan auto sync</h2><div class="card">${dh.enc_key ? '' : '<div class="alert yellow">Cloudflare-ல ENC_KEY secret set பண்ணணும் (README பாருங்க)</div>'}<div>Status: ${dh.set ? '✅ Connected' : '❌ இல்லை'}</div>
    ${form([{ k: 'client_id', label: 'Dhan Client ID', req: true }, { k: 'token', label: 'Access Token', type: 'password', req: true }], async (x) => { await api('/dhan', { method: 'PUT', body: x }); toast('✅ Saved (encrypted)'); render(); }, 'Save')}<div class="muted small">Dhan web → Profile → DhanHQ Trading APIs → Access token. Token expire ஆனா புதுசு போடுங்க. தினமும் 4PM IST-க்கு தானா sync.</div></div>`;
  }
  const L = { salary_qar: 'Salary (QAR/மாசம்)', salary_day: 'Salary தேதி', monthly_essentials_inr: 'அவசிய செலவு ₹/மாசம் (EMI தவிர)', emergency_months: 'Emergency fund (மாசம்)', invest_rate_threshold: 'இந்த % மேல கடன் முதல்ல அடை', fx_fallback: 'QAR→INR (live rate இல்லன்னா)', risk_pct: 'Risk per trade %', daily_loss_limit: 'Daily loss limit ₹', weekly_loss_limit: 'Weekly loss limit ₹', trading_capital_pct: 'Trading capital limit %', profit_target: 'மாசம் profit target ₹', drawdown_alert_pct: 'Drawdown alert %', stock_target_days: 'எத்தனை நாளுக்கு stock', stock_lead_days: 'Supplier lead days', dead_stock_days: 'Dead stock நாள்', gst_due_day: 'GST due தேதி', nri_days_warn: 'India நாள் warning', alert_emi_days: 'EMI alert (நாள் முன்)', summary_hour: 'Daily summary நேரம் (மணி 0-23, Qatar)' };
  return head + `<h2>Settings</h2><div class="card">${form(Object.entries(L).map(([k, l]) => ({ k, label: l, type: 'number', val: pr[k] })), async (x) => { await St.setPrefs(x); toast('✅ Saved'); await refresh(); })}</div>
  <h2>📄 Reports</h2><div class="card"><div class="grid2"><button ${act(() => showReport('month'))}>இந்த மாசம்</button><button class="sec" ${act(() => showReport('year'))}>இந்த வருஷம் (FY)</button></div><div class="muted small" style="margin-top:6px">Report திறந்து 🖨️ அழுத்தினா PDF-ஆ save பண்ணலாம்.</div></div>
  <h2>🏦 Bank statement upload</h2><div class="card"><div class="muted small">PDF / Excel / CSV statement-ஐ தேர்ந்தெடுங்க (ஒரே தடவையில பல account statement-உம் தேர்ந்தெடுக்கலாம்). Account number, NRO / NRE / Current, closing balance எல்லாம் தானா கண்டுபிடிக்கும். File இந்த phone-லயே படிக்கப்படும் — server-க்கு போகாது. Import-க்கு முன்னாடி preview காட்டும்; ஏற்கனவே இருக்குற entries மறுபடி சேராது.</div>
  <div class="grid2" style="margin-top:8px"><select id="stmtarea">${AREA.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select><select id="stmtcur"><option>INR</option><option>QAR</option></select></div>
  <input type="file" id="stmtfile" multiple accept=".pdf,.csv,.xlsx,.xls,application/pdf,text/csv" style="margin-top:8px"><div id="stmtout"></div></div>
  <h2>Data</h2><div class="card"><button style="width:100%" ${act(exportCsv)}>⬇️ Excel/CSV export (இந்த phone-ல மட்டும்)</button>
  <div class="grid2" style="margin-top:8px"><button class="sec" ${act(downloadBackup)}>🔐 Encrypted backup</button><button class="sec" ${act(() => $('#restorefile').click())}>♻️ Backup restore</button></div><input type="file" id="restorefile" accept=".json,application/json" style="display:none">
  <div class="muted small">Backup file encrypted-ஆ இருக்கும் — உங்க Face ID / password இல்லாம யாராலும் திறக்க முடியாது.</div>
  <details><summary>⬆️ CSV paste (manual)</summary><div class="muted small">Columns: date,area,kind,amount,currency,category,note (amount மைனஸ்னா செலவு)</div>${form([{ k: 'csv', label: 'CSV paste பண்ணுங்க', type: 'textarea', full: true }], async (x) => { const rows = parseCsv(x.csv); const n = await St.importCsvRows(rows); toast(`✅ ${n} imported, ${rows.length - n} skipped`); await refresh(); }, 'Import')}</details></div>
  <h2>🔐 Security</h2><div class="card"><div class="small">✅ Zero-knowledge: data இந்த device-லயே encrypt ஆகுது. Server-ல ciphertext மட்டும்.</div>
  <h3>Face ID / Fingerprint devices</h3>${(await api('/auth/passkeys')).map((k) => `<div class="row"><span class="grow">👤 ${esc(k.label)} <span class="muted small">${k.created.slice(0, 10)}</span></span><button class="x" ${act(async () => { if (!confirm('இந்த device key-ஐ நீக்கவா?')) return; await api('/auth/passkeys?id=' + encodeURIComponent(k.cred_id), { method: 'DELETE' }); render(); })}>✕</button></div>`).join('') || '<div class="muted small">இல்லை</div>'}
  ${form([{ k: 'label', label: 'இந்த device பெயர்', val: /iPhone/.test(navigator.userAgent) ? 'iPhone Face ID' : 'Laptop', full: true }], async (x) => { await St.addPasskeyHere(x.label); toast('✅ இந்த device-க்கு Face/Fingerprint key சேர்ந்தது'); render(); }, '👤 இந்த device-ல Face ID / Fingerprint சேர்')}
  <h3>Backup password மாற்று</h3>${form([{ k: 'old', label: 'பழைய password', type: 'password', req: true }, { k: 'new', label: 'புது password (12+)', type: 'password', req: true }], async (x) => { if (x.new.length < 12) throw new Error('குறைஞ்சது 12 எழுத்து'); await St.changePassword(x.old, x.new, ST || await api('/auth/state')); ST = await api('/auth/state'); toast('✅ Password மாறிடுச்சு'); }, 'Password மாற்று')}
  <div class="grid2" style="margin-top:10px"><button class="sec" ${act(async () => { await api('/auth/logout', { method: 'POST' }); St.lock(); showLogin(); })}>Logout</button><button class="sec" ${act(async () => { if (!confirm('எல்லா device-லயும் logout?')) return; await api('/auth/logout-all', { method: 'POST' }); St.lock(); showLogin(); })}>எல்லா device logout</button></div></div>
  <p class="muted small center">Logu AI CFO • encrypted • key உங்க Face ID-லயும் password-லயும் மட்டும்</p>`;
}

async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) { toast('Home Screen app-ல இருந்து open பண்ணுங்க (iOS 16.4+)'); return; }
  const perm = await Notification.requestPermission(); if (perm !== 'granted') { toast('Permission கொடுக்கல'); return; }
  const reg = await navigator.serviceWorker.ready; const { key } = await api('/push/key');
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((key.length + 3) % 4)), (c) => c.charCodeAt(0));
  const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
  await api('/push/subscribe', { method: 'POST', body: { sub: s.toJSON() } }); toast('🔔 Notifications on');
}

function parseCsv(text) {
  const rows = []; let row = []; let f = ''; let q = false; text = String(text || '');
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; } else f += c; }
  if (f || row.length) { row.push(f); rows.push(row); }
  const all = rows.filter((r) => r.some((x) => x.trim())); if (all.length < 2) return [];
  const head = all[0].map((h) => h.trim().toLowerCase());
  return all.slice(1, 3001).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
}
function exportCsv() {
  const cols = ['date', 'area', 'kind', 'amount', 'currency', 'amount_inr', 'category', 'note', 'source'];
  const line = (a) => a.map((v) => { const x = String(v ?? ''); return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; }).join(',');
  const rows = [...St.S.data.txns].sort((a, b) => a.date.localeCompare(b.date));
  const blob = new Blob(['﻿' + [line(cols), ...rows.map((r) => line(cols.map((c) => r[c])))].join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `logu-cfo-${today()}.csv`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
// ---------- bank statement upload (parsed on device) ----------
let pendingStmt = null;
function loadScript(src) { return new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)) return res(); const sc = document.createElement('script'); sc.src = src; sc.onload = res; sc.onerror = () => rej(new Error('load ' + src)); document.head.appendChild(sc); }); }
async function readStatement(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') {
    const pdfjs = await import('/vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
    let doc;
    try { doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise; }
    catch (e) { if (/password/i.test(e.name + e.message)) { const pw = prompt('இந்த PDF-க்கு password இருக்கு (bank statement password):'); if (!pw) throw new Error('Password இல்லாம திறக்க முடியாது'); doc = await pdfjs.getDocument({ data: await file.arrayBuffer(), password: pw }).promise; } else throw e; }
    const lines = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const tc = await (await doc.getPage(i)).getTextContent(); const byY = new Map();
      for (const it of tc.items) { const y = Math.round(it.transform[5] / 3); if (!byY.has(y)) byY.set(y, []); byY.get(y).push({ x: it.transform[4], s: it.str }); }
      [...byY.entries()].sort((a, b) => b[0] - a[0]).forEach(([, its]) => lines.push(its.sort((a, b) => a.x - b.x).map((t) => t.s).join(' ')));
    }
    return splitByAccount(lines).map((p) => { const rows = parsePdfLines(p.lines); return { rows, info: accountInfo(p.head.join('\n') + '\n' + p.lines.filter((l) => /closing|account|a\/c|nro|nre|current/i.test(l)).join('\n')) }; }).filter((p) => p.rows.length);
  }
  if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
    await loadScript('/vendor/xlsx.full.min.js');
    const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
    const parts = [];
    for (const sn of wb.SheetNames) { const rows = window.XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: '' }); const p = parseStatementRows(rows); if (p.length) parts.push({ rows: p, info: accountInfo(p.headText + '\n' + rows.slice(-15).map((r) => r.join(' ')).join('\n') + '\n' + file.name) }); }
    return parts;
  }
  const text = await file.text();
  const rows = text.split(/\r?\n/).map((l) => { const r = []; let f = ''; let q = false; for (const c of l) { if (q) { if (c === '"') q = false; else f += c; } else if (c === '"') q = true; else if (c === ',') { r.push(f); f = ''; } else f += c; } r.push(f); return r; });
  const p = parseStatementRows(rows); return p.length ? [{ rows: p, info: accountInfo(p.headText + '\n' + rows.slice(-15).map((r) => r.join(' ')).join('\n') + '\n' + file.name) }] : [];
}
document.addEventListener('change', async (e) => {
  if (e.target.id === 'stmtfile' && e.target.files.length) {
    const out = $('#stmtout'); out.innerHTML = '<div class="muted">படிக்குது…</div>';
    try {
      const area = $('#stmtarea').value; const currency = $('#stmtcur').value;
      const parts = [];
      for (const f of e.target.files) for (const p of await readStatement(f)) parts.push({ ...p, file: f.name });
      if (!parts.length) { out.innerHTML = '<div class="alert yellow">இந்த file-ல transactions கண்டுபிடிக்க முடியல. Excel/CSV format-ல download பண்ணி try பண்ணுங்க.</div>'; return; }
      const accs = St.S.data.assets.filter((a) => ['savings', 'cash', 'emergency'].includes(a.kind) && a.currency === currency);
      pendingStmt = parts.map((p) => {
        const cl = closingFromRows(p.rows) || (p.info.closing !== null ? { balance: p.info.closing, date: p.rows.reduce((m, r) => (r.date > m ? r.date : m), '') } : null);
        const match = p.info.last4 ? accs.find((a) => a.last4 === p.info.last4) : null;
        const name = [p.info.bank, p.info.type || 'Bank'].filter(Boolean).join(' ') + (p.info.last4 ? ' ••' + p.info.last4 : '');
        return { ...p, cl, accId: match ? match.id : 0, name, txns: toTxns(p.rows, { area, currency }) };
      });
      const sym = (n) => (n < 0 ? '-' : '') + (currency === 'QAR' ? 'QAR ' : '₹') + fmt(Math.abs(n));
      out.innerHTML = pendingStmt.map((p, i) => {
        const tin = p.txns.filter((t) => t.kind === 'in').reduce((x, t) => x + t.amount, 0); const tout = p.txns.filter((t) => t.kind === 'out').reduce((x, t) => x + t.amount, 0);
        return `<div class="card" style="margin-top:8px"><b>🏦 ${esc(p.name)}</b><div class="muted small">${esc(p.file)} • ${p.txns.length} transactions • வரவு ${fmt(tin)} • செலவு ${fmt(tout)}</div>
        <div class="row"><span class="grow">Closing balance${p.cl ? ' (' + p.cl.date + ')' : ''}</span><b class="${p.cl && p.cl.balance < 0 ? 'neg' : 'pos'}">${p.cl ? sym(p.cl.balance) : 'கண்டுபிடிக்கல'}</b></div>
        <select data-acc="${i}"><option value="0">➕ புது account: ${esc(p.name)}</option>${accs.map((a) => `<option value="${a.id}" ${a.id === p.accId ? 'selected' : ''}>${esc(a.name)}${a.last4 && !a.name.includes(a.last4) ? ' ••' + esc(a.last4) : ''}</option>`).join('')}</select>
        ${p.info.last4 ? '' : '<div class="muted small">⚠️ Account number கண்டுபிடிக்கல — மேல சரியான account-ஐ தேர்ந்தெடுங்க</div>'}</div>`;
      }).join('') + `<button style="width:100%;margin-top:8px" ${act(async () => {
          const li = (t) => `<tr><td>${t.date}</td><td>${esc((t.note || '').slice(0, 36))}</td><td class="${t.kind === 'in' ? 'pos' : 'neg'}">${t.kind === 'in' ? '+' : '-'}${fmt(t.amount)}</td></tr>`;
          let html = ''; let total = 0;
          for (const [i, p] of pendingStmt.entries()) {
            const sel = Number(document.querySelector(`select[data-acc="${i}"]`).value) || 0;
            const acc = await St.ensureAccount(sel, { name: p.name, last4: p.info.last4, currency, area, note: p.info.type });
            const r = await St.importTxns(p.txns.map((t) => ({ ...t, account: acc.id })), { account: acc.id });
            if (p.cl) await St.setAccountBalance(acc.id, p.cl.balance, p.cl.date);
            total += St.S.data.assets.find((a) => a.id === acc.id).value;
            html += `<h3>🏦 ${esc(acc.name)} — ${sym(St.S.data.assets.find((a) => a.id === acc.id).value)}</h3><div class="alert green">✅ ${r.matched} mail-லயும் statement-லயும் ஒன்னு — ஒரே entry (✅ உறுதி)</div>
            ${r.onlyMail.length ? `<div class="alert red">⚠️ ${r.onlyMail.length} mail-ல வந்தது, statement-ல இல்லை — சரி பாருங்க</div><table>${r.onlyMail.map(li).join('')}</table>` : ''}
            ${r.onlyStmt.length ? `<div class="alert yellow">🏦 ${r.onlyStmt.length} statement-ல மட்டும் (mail வரல) — சேர்த்தாச்சு</div><table>${r.onlyStmt.slice(0, 30).map(li).join('')}</table>` : ''}
            ${r.dup ? `<div class="muted small">${r.dup} ஏற்கனவே import ஆனது — மறுபடி சேர்க்கல</div>` : ''}`;
          }
          pendingStmt = null; await refresh();
          sheet('🏦 Statement சரிபார்ப்பு', `<div class="row"><span class="grow"><b>இந்த accounts மொத்தம்</b></span><b class="${total < 0 ? 'neg' : 'pos'}">${sym(total)}</b></div>${html}`);
        })}>✅ ${pendingStmt.length} account statement import பண்ணு</button>`;
    } catch (err) { out.innerHTML = `<div class="alert red">❌ ${esc(err.message)}</div>`; }
    e.target.value = '';
  }
  if (e.target.id === 'restorefile' && e.target.files[0]) {
    try {
      if (!confirm('Backup restore பண்ணா இப்போ இருக்குற data backup-ல இருக்குறதால மாறும். தொடரவா?')) return;
      const n = await St.restoreBackup(await e.target.files[0].text()); toast(`✅ ${n} parts restore ஆச்சு`); await refresh();
    } catch (err) { toast('❌ ' + err.message); }
    e.target.value = '';
  }
});
async function downloadBackup() {
  const blob = new Blob([await St.backupJson()], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `logu-cfo-backup-${today()}.json`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  toast('🔐 Encrypted backup download ஆச்சு');
}

// ---------- bottom sheet ----------
function freshSheet() {
  const accs = St.S.data.assets.filter((a) => ['savings', 'cash', 'emergency'].includes(a.kind));
  sheet('🔄 இன்னைல இருந்து புதுசா ஆரம்பி', `<p class="small">இதுவரைக்கும் உள்ள entries <b>அழியாது</b>, ஆனா செலவு / வரவு / summary கணக்குல சேராது. இன்னைல இருந்து வர்ற entries மட்டும் கணக்கு ஆகும். வேணும்னா ↩️ undo பண்ணலாம்.</p>
  <p class="small"><b>ஒவ்வொரு account-லயும் bank app-ல இப்போ காட்டுற balance-ஐ போடுங்க</b> (minus-ன்னா -1951.54):</p>
  ${accs.map((a) => `<label class="small">${esc(a.name)} (${a.currency === 'QAR' ? 'QAR' : '₹'})<input id="fsb${a.id}" type="number" inputmode="decimal" step="0.01" value="${a.value}"></label>`).join('')}
  <button style="width:100%;margin-top:10px" ${act(async () => { const bal = accs.map((a) => ({ id: a.id, value: Number($('#fsb' + a.id).value) })); if (bal.some((b) => !Number.isFinite(b.value))) throw new Error('எல்லா balance-உம் போடுங்க'); await St.freshStart(bal); closeSheet(); TXOLD = false; toast('✅ இன்னைல இருந்து புது கணக்கு'); await refresh(); })}>✅ இன்னைல இருந்து ஆரம்பி</button>`);
}
function sheet(title, inner) {
  let ov = $('#sheet'); if (!ov) { ov = document.createElement('div'); ov.id = 'sheet'; document.body.appendChild(ov); }
  ov.innerHTML = `<div class="sheetin"><div class="row" style="border:0"><b class="grow">${title}</b><button class="sec" ${act(closeSheet)}>மூடு</button></div>${inner}</div>`;
  return ov;
}
function closeSheet() { const ov = $('#sheet'); if (ov) ov.remove(); }

function reviewToEntry(r) {
  const m = /(?:rs\.?|inr|₹|qar|qr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i.exec(r.text);
  sheet('➕ Entry', form([{ k: 'kind', label: 'வகை', type: 'select', opts: [['out', 'செலவு'], ['in', 'வரவு']], val: /credit/i.test(r.text) ? 'in' : 'out' }, { k: 'area', label: 'Area', type: 'select', opts: AREA }, { k: 'amount', label: 'தொகை', type: 'number', val: m ? m[1].replace(/,/g, '') : '', req: true }, { k: 'currency', label: 'Currency', type: 'select', opts: ['INR', 'QAR'], val: /qar|qr\b/i.test(r.text) ? 'QAR' : 'INR' }, { k: 'category', label: 'Category' }, { k: 'date', label: 'Date', type: 'date', val: r.date }, { k: 'note', label: 'Note', val: r.text.slice(0, 60), full: true }], async (d) => { await St.add('txns', d, { source: 'sms' }); await St.dismissReview(r.id); closeSheet(); toast('✅ Saved'); await refresh(); }, '✅ Save'));
}

// edit an entry — changing the Area teaches the app this shop/person
function editTxn(id) {
  const t = St.S.data.txns.find((x) => x.id === id); if (!t) return; const oldArea = t.area;
  sheet('✏️ Entry மாற்று', `${form([{ k: 'kind', label: 'வகை', type: 'select', opts: [['out', 'செலவு'], ['in', 'வரவு']], val: t.kind }, { k: 'area', label: 'Area', type: 'select', opts: AREA, val: t.area }, { k: 'amount', label: 'தொகை', type: 'number', val: t.amount }, { k: 'currency', label: 'Currency', type: 'select', opts: ['INR', 'QAR'], val: t.currency }, { k: 'category', label: 'Category', val: t.category }, { k: 'date', label: 'Date', type: 'date', val: t.date }, { k: 'note', label: 'Note', val: t.note, full: true }], async (d) => { await St.update('txns', id, d); closeSheet(); toast(d.area !== oldArea ? '✅ Saved — இனி இந்த பெயருக்கு ' + d.area + ' தானா போடுவேன்' : '✅ Saved'); await refresh(); })}`);
}

// ---------- photo: bill / receipt / handwritten note → entries (OCR on this phone) ----------
let tessWorker = null; let tessLang = ''; let PHOTO_LANG = 'eng'; let PENDING_DEL = 0;
async function ocr(file, onp, lang = 'eng') {
  await loadScript('/vendor/tess/tesseract.min.js');
  if (tessWorker && tessLang !== lang) { await tessWorker.terminate(); tessWorker = null; }
  if (!tessWorker) { tessWorker = await window.Tesseract.createWorker(lang === 'tam' ? ['eng', 'tam'] : 'eng', 1, { workerPath: '/vendor/tess/worker.min.js', corePath: '/vendor/tess/', langPath: '/vendor/tess/lang', workerBlobURL: false, gzip: true, logger: (m) => m.progress && onp(m.status, m.progress) }); tessLang = lang; }
  // photo may be sideways: quick small read in 4 directions, keep the clearest one, then read it properly
  let best = { rot: 0, conf: -1 };
  for (const rot of [0, 90, 270, 180]) {
    const q = await tessWorker.recognize(await prepImage(file, { mode: 'gray', target: 900, rotate: rot }));
    const words = (q.data.text.match(/[A-Za-z]{4,}/g) || []).length;
    const score = q.data.confidence + words * 0.5;
    if (score > best.conf) best = { rot, conf: score };
    if (q.data.confidence > 75) break;
  }
  const { data } = await tessWorker.recognize(await prepImage(file, { mode: 'gray', rotate: best.rot }));
  return data.text || '';
}
// Paste text copied with iPhone Live Text (Photos → photo → Live Text button → Select All → Copy) — Apple's own on-phone reader, best for handwriting
async function pasteText() {
  let t = '';
  try { t = await navigator.clipboard.readText(); } catch { /* user can paste by hand below */ }
  if (t && /\d/.test(t)) return photoResult(t);
  sheet('📋 Text paste', `<div class="muted small">iPhone Photos-ல bill photo-வ திறந்து → கீழ வலது மூலையில இருக்கிற <b>Live Text</b> button → <b>Select All</b> / <b>Copy</b> → இங்க paste பண்ணுங்க.</div><textarea id="pastet" rows="10" placeholder="இங்க paste பண்ணுங்க"></textarea><button style="width:100%;margin-top:6px" ${act(() => photoResult($('#pastet').value))}>✅ கணக்கு போடு</button>`);
}
function photoResult(text) {
  const r = parseReceipt(text); const lines = parseNoteLines(text);
  const guess = St.ruleArea(r.merchant) || 'personal';
  const vHead = r.voucher ? `<div class="alert green">🧾 Money receipt: ${esc(r.merchant || '?')} கிட்ட இருந்து வரவு${r.pending ? ` • இன்னும் வர வேண்டியது ₹${fmt(r.pending)}` : ''}</div>` : (!r.amount ? '<div class="alert yellow">தொகை கண்டுபிடிக்கல. கை எழுத்தை இந்த phone OCR சரியா படிக்காது — <b>📋 Live Text paste</b> use பண்ணுங்க, இல்லன்னா கீழ தொகையை type பண்ணுங்க.</div>' : '');
  sheet('📸 Photo-ல இருந்து', `${vHead}
  <div class="seg"><button ${act(() => { $('#pbill').style.display = ''; $('#plist').style.display = 'none'; })}>🧾 Bill (ஒரு entry)</button><button class="sec" ${act(() => { $('#pbill').style.display = 'none'; $('#plist').style.display = ''; })}>📝 குறிப்பு list (${lines.length})</button></div>
  <div id="pbill">${form([{ k: 'kind', label: 'வகை', type: 'select', opts: [['out', 'செலவு'], ['in', 'வரவு']], val: r.kind || 'out' }, { k: 'area', label: 'Area', type: 'select', opts: AREA, val: r.area || guess }, { k: 'amount', label: 'தொகை (சரி பாருங்க)', type: 'number', val: r.amount ?? '', req: true }, { k: 'currency', label: 'Currency', type: 'select', opts: ['INR', 'QAR'], val: r.currency }, { k: 'category', label: 'Category', val: r.category }, { k: 'date', label: 'Date', type: 'date', val: r.date || today() }, { k: 'note', label: 'கடை / விவரம்', val: r.voucher ? `${r.merchant}${r.bill ? ' • Bill ' + r.bill : ''}${r.pending ? ' • Pending ₹' + fmt(r.pending) : ''}` : r.merchant, full: true }], async (d) => { await St.add('txns', d, { source: 'photo' }); closeSheet(); toast('✅ Bill entry சேர்ந்தது'); await refresh(); }, '✅ Save')}</div>
  <div id="plist" style="display:none">${lines.length ? lines.map((e, i) => `<label class="row"><input type="checkbox" data-i="${i}" checked style="width:auto"><span class="grow">${esc(e.line)}<div class="muted small">${e.kind === 'in' ? 'வரவு' : 'செலவு'} • ${St.ruleArea(e.note) || e.area}</div></span><b>${e.currency === 'QAR' ? 'QAR ' : '₹'}${fmt(e.amount)}</b></label>`).join('') + `<button style="width:100%;margin-top:8px" ${act(async () => { const sel = [...document.querySelectorAll('#plist input[type=checkbox]')].filter((c) => c.checked).map((c) => lines[+c.dataset.i]); for (const e of sel) await St.add('txns', { kind: e.kind, area: e.area, amount: e.amount, currency: e.currency, category: e.category, note: e.note || e.line }, { source: 'photo' }); closeSheet(); toast(`✅ ${sel.length} entries சேர்ந்தது`); await refresh(); })}>✅ Select பண்ணதை Save</button>` : '<div class="muted">தொகை உள்ள வரி எதுவும் கிடைக்கல</div>'}</div>
  <details><summary>படிச்ச text (திருத்தலாம்)</summary><textarea id="ocrtext" rows="8">${esc(text)}</textarea><button class="sec" style="width:100%;margin-top:6px" ${act(() => photoResult($('#ocrtext').value))}>🔄 திருத்தின text-ல இருந்து மறுபடி கணக்கு</button></details>
  <div class="muted small" style="margin-top:6px">Photo இந்த phone-லயே படிக்கப்படுது — server-க்கு போகாது. Save-க்கு முன்னாடி தொகையை சரி பாருங்க. கை எழுத்து / மங்கலான bill-க்கு <b>📋 Live Text paste</b> தான் best.</div>`);
}
document.addEventListener('change', async (e) => {
  if (e.target.id !== 'photofile' || !e.target.files[0]) return;
  const file = e.target.files[0]; e.target.value = '';
  sheet('📸 படிக்குது…', '<div id="ocrp" class="muted">தயாராகுது… (முதல் தடவை OCR files download ஆகும், கொஞ்சம் நேரம் ஆகும்)</div><div class="bar" style="margin-top:8px"><i id="ocrbar" style="width:0%"></i></div>');
  try {
    const text = await ocr(file, (st, pr) => { const b = $('#ocrbar'); if (b) b.style.width = Math.round(pr * 100) + '%'; const p = $('#ocrp'); if (p) p.textContent = (st.includes('recogn') ? 'படிக்குது' : 'தயாராகுது') + '… ' + Math.round(pr * 100) + '%'; }, PHOTO_LANG);
    if (text.replace(/\s/g, '').length < 15) return sheet('📸 Photo', `<div class="alert yellow">Photo-ல எழுத்து சரியா தெரியல. நல்ல வெளிச்சத்துல, bill மட்டும் frame-ல வர்ற மாதிரி நேரா எடுங்க. இல்லைன்னா <b>📋 Live Text paste</b> use பண்ணுங்க (கை எழுத்துக்கு அது தான் best).</div><button style="width:100%;margin-top:8px" ${act(pasteText)}>📋 Live Text paste</button>`);
    photoResult(text);
  } catch (err) { sheet('📸 Photo', `<div class="alert red">❌ ${esc(err.message || String(err))}</div>`); }
});

// ---------- monthly / yearly report (print → PDF) ----------
function showReport(kind) {
  const d = St.S.data; const t = today();
  const fyStart = (+t.slice(5, 7) >= 4 ? t.slice(0, 4) : String(+t.slice(0, 4) - 1)) + '-04-01';
  const inP = (date) => (kind === 'month' ? date.slice(0, 7) === t.slice(0, 7) : date >= fyStart && date <= t);
  const title = kind === 'month' ? `மாத report — ${t.slice(0, 7)}` : `வருட report — FY ${fyStart.slice(0, 4)}-${String(+fyStart.slice(2, 4) + 1)}`;
  const tx = d.txns.filter((x) => inP(x.date));
  const area = { personal: { in: 0, out: 0 }, business: { in: 0, out: 0 }, trading: { in: 0, out: 0 } };
  for (const x of tx) area[x.area][x.kind === 'in' ? 'in' : 'out'] += x.amount_inr;
  const tot = Object.values(area).reduce((s, a) => ({ in: s.in + a.in, out: s.out + a.out }), { in: 0, out: 0 });
  const cats = {}; for (const x of tx.filter((y) => y.kind === 'out')) cats[x.category || 'other'] = (cats[x.category || 'other'] || 0) + x.amount_inr;
  const top = tx.filter((x) => x.kind === 'out').sort((a, b) => b.amount_inr - a.amount_inr).slice(0, 10);
  const tr = d.trades.filter((x) => inP(x.date)); const trNet = tr.reduce((s, x) => s + x.pnl - (x.charges || 0), 0);
  const rem = d.remittances.filter((x) => inP(x.date));
  const s = O.debt[O.strategy];
  const r = (n) => '₹' + fmtI(n);
  const html = `<div class="rep"><h1>Logu AI CFO</h1><h2>${title}</h2><p class="muted small">Generated ${new Date().toLocaleString()}</p>
  <h3>சுருக்கம்</h3><table><tr><th></th><th>வந்தது</th><th>போனது</th><th>மிச்சம்</th></tr>${Object.entries(area).map(([k, a]) => `<tr><td>${k}</td><td>${r(a.in)}</td><td>${r(a.out)}</td><td>${r(a.in - a.out)}</td></tr>`).join('')}<tr><th>மொத்தம்</th><th>${r(tot.in)}</th><th>${r(tot.out)}</th><th>${r(tot.in - tot.out)}</th></tr></table>
  <h3>செலவு — category வாரியா</h3><table>${Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([c, v]) => `<tr><td>${esc(c)}</td><td>${r(v)}</td><td>${tot.out ? Math.round(v / tot.out * 100) : 0}%</td></tr>`).join('') || '<tr><td>—</td></tr>'}</table>
  <h3>பெரிய செலவுகள் (Top 10)</h3><table>${top.map((x) => `<tr><td>${x.date}</td><td>${esc((x.note || x.category || '').slice(0, 50))}</td><td>${r(x.amount_inr)}</td></tr>`).join('') || '<tr><td>—</td></tr>'}</table>
  <h3>Net worth</h3><p>${r(O.networth.total)} (QAR ${fmtI(O.networth.total_qar)}) — Personal ${r(O.networth.byArea.personal)} • Business ${r(O.networth.byArea.business)} • Trading ${r(O.networth.byArea.trading)}</p>
  <h3>கடன்</h3>${d.debts.length ? `<table>${d.debts.map((x) => `<tr><td>${esc(x.name)}</td><td>${r(x.balance)}</td><td>${x.rate}%</td><td>EMI ${r(x.emi)}</td></tr>`).join('')}</table><p>Debt-free date: <b>${s.debt_free_date || '—'}</b> (${O.strategy})</p>` : '<p>கடன் இல்லை</p>'}
  <h3>Goals</h3>${O.goals.length ? `<table>${O.goals.map((g) => `<tr><td>${esc(g.name)}</td><td>${g.progress_pct}%</td><td>மாசம் ${r(g.monthly_needed)}</td><td>${g.date}</td></tr>`).join('')}</table>` : '<p>—</p>'}
  <h3>Trading</h3><p>${tr.length} trades • Net P&L ${r(trNet)}</p>
  <h3>Remittance</h3><p>${rem.length} transfers • QAR ${fmtI(rem.reduce((a, x) => a + x.qar, 0))} → ${r(rem.reduce((a, x) => a + x.inr, 0))}</p>
  <h3>Tax (${O.tax.fy})</h3><p>India நாள்: ${O.tax.india_days} • GST இந்த மாசம் ~${r(O.tax.gst_month.payable)} • ${esc(O.tax.note)}</p></div>`;
  let ov = $('#report'); if (!ov) { ov = document.createElement('div'); ov.id = 'report'; document.body.appendChild(ov); }
  ov.innerHTML = `<div class="repbar"><button ${act(() => window.print())}>🖨️ Print / PDF</button><button class="sec" ${act(() => { ov.remove(); document.body.classList.remove('reporting'); })}>மூடு</button></div>${html}`;
  document.body.classList.add('reporting');
}

async function boot() {
  try { await showLogin(); } catch (e) { if (e.message !== 'login') $('#app').innerHTML = `<div class="center">❌ ${esc(e.message)}<br><button ${act(boot)}>மீண்டும்</button></div>`; }
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
boot();
