// Logu AI CFO — Cloudflare Worker (API + cron). Free plan: Workers + D1 + Cron Triggers + static assets.
import * as C from './calc.js';
import { parseBankSms, parseChatEntry, chatIntent } from './text.js';
import { makeVapidKeys, sendPush, b64u, unb64u } from './push.js';
import { SCHEMA, SCHEMA_VERSION } from './schema.js';

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  try { const r = await env.DB.prepare("SELECT value FROM settings WHERE key='schema_version'").first(); if (r && Number(JSON.parse(r.value)) >= SCHEMA_VERSION) { schemaReady = true; return; } } catch { /* first run */ }
  await env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q)));
  await env.DB.prepare("INSERT INTO settings(key,value) VALUES('schema_version',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(SCHEMA_VERSION)).run();
  schemaReady = true;
}

const enc = new TextEncoder();
const nowIso = () => new Date().toISOString();
const today = () => C.todayAt(3);          // Qatar
const todayIndia = () => C.todayAt(5.5);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const randToken = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));

const SEC_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SEC_HEADERS, ...extra } });
const bad = (msg, status = 400) => json({ error: msg }, status);

// ---------- table definitions for generic CRUD ----------
const T = {
  txns: { order: 'date DESC, id DESC', limit: 500, fields: { date: 'date', area: ['personal', 'business', 'trading'], kind: ['in', 'out'], amount: 'num', currency: ['INR', 'QAR'], category: 'text', note: 'text' } },
  assets: { order: 'area, kind', fields: { name: 'text!', area: ['personal', 'business', 'trading'], kind: ['cash', 'savings', 'emergency', 'fd', 'liquid_mf', 'equity_mf', 'stocks', 'gold', 'trading_capital', 'other'], value: 'num', currency: ['INR', 'QAR'], note: 'text' } },
  debts: { order: 'rate DESC', fields: { name: 'text!', balance: 'num', rate: 'num', emi: 'num', due_day: 'int', area: ['personal', 'business', 'trading'], note: 'text' } },
  goals: { order: 'priority, target_date', fields: { name: 'text!', target: 'num', target_date: 'date', saved: 'num', priority: 'int', inflation: 'num' } },
  items: { order: 'name', fields: { name: 'text!', unit: 'text', qty: 'num', cost: 'num', price: 'num', reorder_level: 'num', gst_rate: 'num' } },
  stock_moves: { order: 'date DESC, id DESC', limit: 500, fields: { item_id: 'int', date: 'date', kind: ['buy', 'sell', 'adjust'], qty: 'num', rate: 'num', party: 'text', note: 'text' } },
  dues: { order: 'paid, due_date', fields: { party: 'text!', kind: ['receivable', 'payable'], amount: 'num', due_date: 'date', paid: 'int', note: 'text' } },
  trades: { order: 'date DESC, id DESC', limit: 500, fields: { date: 'date', symbol: 'text', segment: ['intraday', 'fno', 'delivery_st', 'delivery_lt'], setup: 'text', pnl: 'num', charges: 'num', note: 'text' } },
  remittances: { order: 'date DESC', fields: { date: 'date', qar: 'num', inr: 'num', fee_qar: 'num', service: 'text' } },
  india_days: { order: 'from_date DESC', fields: { from_date: 'date', to_date: 'date', note: 'text' } },
};

const DEFAULTS = { gst_rate: 18, unit: 'pcs', inflation: 6, priority: 3, due_day: 5 };
function clean(table, body, partial = false) {
  const def = T[table].fields; const out = {};
  for (const [k, type] of Object.entries(def)) {
    let v = body[k];
    if (v === undefined || v === null || v === '') {
      if (partial) continue;
      if (type === 'text!') throw new Error(`${k} வேணும்`);
      if (k in DEFAULTS) v = DEFAULTS[k]; else if (type === 'date') v = today(); else if (Array.isArray(type)) v = type[0]; else if (type === 'num' || type === 'int') v = 0; else v = '';
    }
    if (type === 'num') { v = Number(v); if (!Number.isFinite(v)) throw new Error(`${k} number-ஆ இருக்கணும்`); }
    else if (type === 'int') { v = Math.trunc(Number(v)); if (!Number.isFinite(v)) throw new Error(`${k} number-ஆ இருக்கணும்`); }
    else if (type === 'date') { v = String(v).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`${k} date தப்பு`); }
    else if (Array.isArray(type)) { if (!type.includes(v)) throw new Error(`${k}: ${type.join('/')}`); }
    else v = String(v).slice(0, 300);
    out[k] = v;
  }
  return out;
}

// ---------- settings / prefs ----------
async function getSetting(env, key) { const r = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(key).first(); return r ? JSON.parse(r.value) : null; }
async function setSetting(env, key, val) { await env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key, JSON.stringify(val)).run(); }
async function getPrefs(env) { return { ...C.DEFAULT_PREFS, ...((await getSetting(env, 'prefs')) || {}) }; }
async function getFx(env, prefs) { const r = await env.DB.prepare('SELECT qar_inr FROM fx ORDER BY date DESC LIMIT 1').first(); return r ? r.qar_inr : prefs.fx_fallback; }

// ---------- auth ----------
async function pbkdf2(password, saltB64) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return b64u(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64u(saltB64), iterations: 100000 }, key, 256));
}
function eq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
function cookie(req, name) { const m = (req.headers.get('Cookie') || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)')); return m ? m[1] : null; }
async function newSession(env, req) {
  const tok = randToken(); const exp = new Date(Date.now() + 30 * 86400000).toISOString();
  await env.DB.prepare('INSERT INTO sessions(token_hash,created,expires,ua) VALUES(?,?,?,?)').bind(await sha256(tok), nowIso(), exp, (req.headers.get('User-Agent') || '').slice(0, 200)).run();
  return `logu_s=${tok}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${30 * 86400}`;
}
async function authed(env, req) {
  const tok = cookie(req, 'logu_s'); if (!tok) return false;
  const r = await env.DB.prepare('SELECT expires FROM sessions WHERE token_hash=?').bind(await sha256(tok)).first();
  return !!r && r.expires > nowIso();
}
async function keyOk(env, key) { if (!key) return false; return !!(await env.DB.prepare('SELECT 1 FROM api_keys WHERE key_hash=?').bind(await sha256(key)).first()); }

// ---------- data loading + compute ----------
async function all(env, sql, ...b) { return (await env.DB.prepare(sql).bind(...b).all()).results; }
async function loadAll(env) {
  const prefs = await getPrefs(env);
  const fx = await getFx(env, prefs);
  const since = C.addMonths(today(), -15);
  const [txns, assets, debts, goals, items, moves, dues, trades, fxRows, remits, indiaDays] = await Promise.all([
    all(env, 'SELECT * FROM txns WHERE date>=?', since), all(env, 'SELECT * FROM assets'), all(env, 'SELECT * FROM debts'), all(env, 'SELECT * FROM goals'),
    all(env, 'SELECT * FROM items'), all(env, 'SELECT * FROM stock_moves WHERE date>=?', since), all(env, 'SELECT * FROM dues'),
    all(env, 'SELECT * FROM trades'), all(env, 'SELECT * FROM fx ORDER BY date DESC LIMIT 120'), all(env, 'SELECT * FROM remittances'), all(env, 'SELECT * FROM india_days'),
  ]);
  return { prefs, fx, txns, assets, debts, goals, items, moves, dues, trades, fxRows, remits, indiaDays };
}
export function computeAll(d, t = today(), tIndia = t) {
  const { prefs, fx } = d;
  const capital = d.assets.filter((a) => a.kind === 'trading_capital').reduce((s, a) => s + C.toInr(a.value, a.currency, fx), 0);
  const plan = C.cashPlan({ prefs, debts: d.debts, assets: d.assets, txns: d.txns, fx, today: t });
  const stock = C.stockPlan(d.items, d.moves, t, prefs);
  const trading = C.tradingStats(d.trades, tIndia, prefs, capital);
  const goals = C.goalsPlan(d.goals, t, prefs);
  const tax = C.taxSummary({ trades: d.trades, moves: d.moves, items: d.items, indiaDays: d.indiaDays, today: t, prefs });
  const fxs = C.fxSummary(d.fxRows, d.remits, prefs);
  const savedRetire = d.assets.filter((a) => ['equity_mf', 'stocks', 'fd', 'gold'].includes(a.kind)).reduce((s, a) => s + C.toInr(a.value, a.currency, fx), 0);
  const out = {
    today: t, fx, prefs,
    month: C.monthSummary(d.txns, C.monthKey(t)),
    networth: C.netWorth({ assets: d.assets, debts: d.debts, items: d.items, dues: d.dues, fx }),
    plan, debt: C.debtCompare(d.debts, prefs.extra_debt_payment, t), strategy: prefs.debt_strategy,
    stock, stock_value: C.stockValue(d.items),
    dues: { receivable: C.round(d.dues.filter((x) => !x.paid && x.kind === 'receivable').reduce((s, x) => s + x.amount, 0)), payable: C.round(d.dues.filter((x) => !x.paid && x.kind === 'payable').reduce((s, x) => s + x.amount, 0)) },
    trading: { ...trading, capital: C.round(capital), capital_limit: C.round(Math.max(0, C.netWorth({ assets: d.assets, debts: [], items: [], dues: [], fx }).total) * prefs.trading_capital_pct / 100) },
    goals, retirement: C.retirementPlan(prefs, savedRetire), tax, fx_info: fxs,
  };
  out.alerts = C.buildAlerts({ prefs, debts: d.debts, dues: d.dues, stock, trading, fx: fxs, tax, plan, today: t, goals });
  return out;
}

// ---------- chat ----------
async function chat(env, msg) {
  msg = String(msg || '').slice(0, 300);
  const it = chatIntent(msg);
  const d = await loadAll(env); const o = computeAll(d, today(), todayIndia()); const f = C.fmt;
  switch (it.intent) {
    case 'help': return 'இப்படி கேளுங்க Boss:\n• "petrol 50 QAR" / "சம்பளம் 9000 QAR வந்தது" / "sales 25000" — entry\n• "இந்த மாசம் மிச்சம்?"\n• "₹2L stock வாங்கலாமா?"\n• "கடன் எப்போ முடியும்?"\n• "stock" • "alerts" • "rate" • "invest" • "tax" • "trading" • "net worth" • "goals"';
    case 'month': { const m = o.month; return `இந்த மாசம் (${m.month}):\nவந்தது ₹${f(m.total.in)} • போனது ₹${f(m.total.out)} • மிச்சம் ₹${f(m.total.net)}\nPersonal ₹${f(m.areas.personal.net)} | Business ₹${f(m.areas.business.net)} | Trading ₹${f(m.areas.trading.net)}`; }
    case 'afford': return C.affordability(it.amount, o.plan).msg + (o.dues.receivable > 0 ? `\n(Client-கள்ட்ட இருந்து ₹${f(o.dues.receivable)} வரணும் — அது வந்த பிறகு வாங்கினா safe)` : '');
    case 'debt': { const p = o.debt[o.strategy]; if (!p.debts.length) return 'கடன் எதுவும் பதிவு பண்ணல Boss.'; return p.ok ? `${o.strategy === 'avalanche' ? 'Avalanche' : 'Snowball'} plan-ல ${p.debt_free_date}-க்குள்ள எல்லா கடனும் முடியும் (${p.months} மாசம்). மொத்த interest ₹${f(p.total_interest)}.\nவரிசை: ${p.debts.filter((x) => x.date).sort((a, b) => a.months - b.months).map((x) => `${x.name} → ${x.date}`).join(', ')}` : p.note; }
    case 'stock': { const r = o.stock.filter((s) => s.reorder); return r.length ? 'வாங்க வேண்டியது:\n' + r.map((s) => `• ${s.name}: ${s.suggest_qty} ${s.unit}${s.best_supplier ? ` (${s.best_supplier.party} ₹${s.best_supplier.last_rate})` : ''}`).join('\n') : 'எல்லா stock-ம் போதுமான அளவு இருக்கு Boss.'; }
    case 'alerts': return o.alerts.length ? o.alerts.map((a) => `${a.level === 'red' ? '🔴' : a.level === 'yellow' ? '🟡' : '🟢'} ${a.text}`).join('\n') : 'இன்னைக்கு அவசரமா ஒன்னும் இல்லை Boss ✅';
    case 'fx': return `QAR→INR ${o.fx_info.latest} (30 நாள் சராசரி ${o.fx_info.avg30}) — ${o.fx_info.verdict}`;
    case 'invest': return `${o.plan.invest_ready ? '✅' : '⏳'} ${o.plan.invest_reason}. இந்த மாசம் investment-க்கு ₹${f(o.plan.steps[4].amount)}. SIP date: ${o.plan.sip_date}`;
    case 'tax': return `${o.tax.fy}: India-ல ${o.tax.india_days} நாள் — ${o.tax.residency_note}\nGST இந்த மாசம் ~₹${f(o.tax.gst_month.payable)} (due ${o.tax.gst_month.due})\n${o.tax.advance_tax_next ? `Advance tax: ${o.tax.advance_tax_next.date} (${o.tax.advance_tax_next.cumulative})` : ''}\n${o.tax.note}`;
    case 'trading': { const t = o.trading; return `Trading: இன்னைக்கு ₹${f(t.today)} • வாரம் ₹${f(t.week)} • மாசம் ₹${f(t.month)}\nWin rate ${t.win_rate}% • Avg RR ${t.avg_rr ?? '-'} • Drawdown ₹${f(t.drawdown_now)}\nRisk/trade: ₹${f(t.risk_per_trade)}${t.stop_today ? '\n🔴 இன்னைக்கு STOP' : ''}${t.setups[0] ? `\nBest setup: ${t.setups[0].setup} (₹${f(t.setups[0].pnl)})` : ''}`; }
    case 'networth': return `Net worth ₹${f(o.networth.total)} (QAR ${f(o.networth.total_qar)})\nPersonal ₹${f(o.networth.byArea.personal)} | Business ₹${f(o.networth.byArea.business)} | Trading ₹${f(o.networth.byArea.trading)}`;
    case 'goals': return o.goals.length ? o.goals.map((g) => `${g.on_track ? '✅' : '⚠️'} ${g.name}: ${g.progress_pct}% — மாசம் ₹${f(g.monthly_needed)} (${g.date})`).join('\n') + `\nRetirement: ₹${f(o.retirement.corpus)} வேணும், மாசம் SIP ₹${f(o.retirement.monthly_sip)}` : 'Goal எதுவும் இல்லை — Plan tab-ல add பண்ணுங்க.';
    case 'entry': {
      const e = parseChatEntry(msg); if (!e) break;
      const inr = C.toInr(e.amount, e.currency, d.fx);
      const r = await env.DB.prepare('INSERT INTO txns(date,area,kind,amount,currency,amount_inr,category,note,source,created) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .bind(today(), e.area, e.kind, e.amount, e.currency, inr, e.category, e.note, 'chat', nowIso()).run();
      return `✅ பதிவு: ${e.kind === 'in' ? 'வரவு' : 'செலவு'} ${e.currency === 'QAR' ? 'QAR ' + e.amount + ' (₹' + f(inr) + ')' : '₹' + f(e.amount)} • ${e.area} • ${e.category}${e.note ? ' • ' + e.note : ''}\n(தப்புன்னா "Money" tab-ல #${r.meta.last_row_id} delete பண்ணுங்க)`;
    }
  }
  return 'புரியல Boss 🙏 "help" type பண்ணுங்க.';
}

// ---------- external syncs (free APIs) ----------
async function syncFx(env) {
  const r = await fetch('https://open.er-api.com/v6/latest/QAR', { cf: { cacheTtl: 3600 } });
  if (!r.ok) throw new Error('fx http ' + r.status);
  const j = await r.json(); const rate = j?.rates?.INR;
  if (!(rate > 0)) throw new Error('fx no INR');
  await env.DB.prepare('INSERT INTO fx(date,qar_inr) VALUES(?,?) ON CONFLICT(date) DO UPDATE SET qar_inr=excluded.qar_inr').bind(today(), C.round(rate, 4)).run();
  return rate;
}

async function aesKey(env) {
  if (!env.ENC_KEY || env.ENC_KEY.length < 16) throw new Error('ENC_KEY secret set பண்ணல (Cloudflare → Settings → Variables and Secrets)');
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(env.ENC_KEY));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(env, obj) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), enc.encode(JSON.stringify(obj))); return { iv: b64u(iv), ct: b64u(ct) }; }
async function unseal(env, box) { const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(box.iv) }, await aesKey(env), unb64u(box.ct)); return JSON.parse(new TextDecoder().decode(pt)); }

async function syncDhan(env) {
  const box = await getSetting(env, 'dhan'); if (!box) return 'Dhan token இல்லை';
  const { client_id, token } = await unseal(env, box);
  const h = { 'access-token': token, 'client-id': client_id, Accept: 'application/json' };
  const day = todayIndia(); let n = 0;
  const pr = await fetch('https://api.dhan.co/v2/positions', { headers: h });
  if (!pr.ok) throw new Error('Dhan positions ' + pr.status);
  const pos = await pr.json();
  for (const p of Array.isArray(pos) ? pos : []) {
    const pnl = Number(p.realizedProfit || 0); if (!pnl) continue;
    const seg = p.productType === 'INTRADAY' ? 'intraday' : /FNO/.test(p.exchangeSegment || '') ? 'fno' : 'delivery_st';
    await env.DB.prepare('INSERT INTO trades(date,symbol,segment,setup,pnl,charges,note,source,ext_id) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(ext_id) DO UPDATE SET pnl=excluded.pnl')
      .bind(day, p.tradingSymbol || '', seg, '', pnl, 0, 'Dhan auto', 'dhan', `dhan:${day}:${p.securityId}:${p.productType}`).run(); n++;
  }
  const fr = await fetch('https://api.dhan.co/v2/fundlimit', { headers: h });
  if (fr.ok) {
    const f = await fr.json(); const bal = Number(f.availabelBalance ?? f.availableBalance ?? 0) + Number(f.utilizedAmount || 0);
    if (bal > 0) {
      const ex = await env.DB.prepare("SELECT id FROM assets WHERE name='Dhan' AND kind='trading_capital'").first();
      if (ex) await env.DB.prepare('UPDATE assets SET value=? WHERE id=?').bind(bal, ex.id).run();
      else await env.DB.prepare("INSERT INTO assets(name,area,kind,value,currency,note) VALUES('Dhan','trading','trading_capital',?,'INR','auto')").bind(bal).run();
    }
  }
  return `Dhan sync: ${n} positions`;
}

// ---------- push ----------
async function vapid(env) { let v = await getSetting(env, 'vapid'); if (!v) { v = await makeVapidKeys(); await setSetting(env, 'vapid', v); } return v; }
async function pushAll(env, data) {
  const subs = await all(env, 'SELECT * FROM push_subs'); if (!subs.length) return 0;
  const v = await vapid(env); let ok = 0;
  for (const s of subs) {
    try { const st = await sendPush(s, data, v); if (st === 404 || st === 410) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint=?').bind(s.endpoint).run(); else if (st < 300) ok++; } catch (e) { console.log('push fail', e.message); }
  }
  return ok;
}
async function pushNewAlerts(env) {
  const o = computeAll(await loadAll(env), today(), todayIndia());
  const fresh = [];
  for (const a of o.alerts.filter((x) => x.level !== 'green')) {
    const seen = await env.DB.prepare('SELECT 1 FROM alerts_sent WHERE key=?').bind(a.key).first();
    if (!seen) { fresh.push(a); await env.DB.prepare('INSERT INTO alerts_sent(key,ts) VALUES(?,?)').bind(a.key, nowIso()).run(); }
  }
  if (fresh.length) await pushAll(env, { title: fresh[0].level === 'red' ? '🔴 Logu CFO' : '🟡 Logu CFO', body: fresh.map((a) => a.text).slice(0, 3).join('\n'), url: '/#home' });
  await env.DB.prepare('DELETE FROM alerts_sent WHERE ts < ?').bind(new Date(Date.now() - 60 * 86400000).toISOString()).run();
  return fresh.length;
}
async function dailySummary(env) {
  const o = computeAll(await loadAll(env), today(), todayIndia());
  const top = o.alerts.slice(0, 3).map((a) => a.text);
  await pushAll(env, { title: 'காலை வணக்கம் Boss ☀️', body: [`இந்த மாசம் மிச்சம் ₹${C.fmt(o.month.total.net)}`, ...top].join('\n'), url: '/#home' });
}

// ---------- CSV ----------
function csvLine(arr) { return arr.map((v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(','); }
function parseCsv(text) {
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

// ---------- router ----------
async function api(req, env, url) {
  const p = url.pathname.replace(/^\/api/, ''); const m = req.method;
  const body = m === 'GET' || m === 'DELETE' ? {} : await req.json().catch(() => ({}));

  // SMS / Shortcuts ingest (API key, no cookie)
  if (p === '/sms' && m === 'POST') {
    if (!(await keyOk(env, req.headers.get('X-Logu-Key') || body.key))) return bad('key தப்பு', 401);
    const text = String(body.text || '').slice(0, 1000);
    const s = parseBankSms(text); if (!s) return json({ ok: true, skipped: true });
    const h = await sha256(text);
    if (await env.DB.prepare('SELECT 1 FROM txns WHERE raw_hash=?').bind(h).first()) return json({ ok: true, duplicate: true });
    const prefs = await getPrefs(env); const fx = await getFx(env, prefs);
    const area = ['personal', 'business', 'trading'].includes(body.area) ? body.area : 'personal';
    await env.DB.prepare('INSERT INTO txns(date,area,kind,amount,currency,amount_inr,category,note,source,raw_hash,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .bind(today(), area, s.kind, s.amount, s.currency, C.toInr(s.amount, s.currency, fx), s.category, s.party, 'sms', h, nowIso()).run();
    return json({ ok: true, saved: s });
  }

  // auth
  if (p === '/auth/state') return json({ setup: !(await env.DB.prepare('SELECT 1 FROM owner').first()), logged: await authed(env, req) });
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  if ((p === '/auth/setup' || p === '/auth/login') && m === 'POST') {
    const pw = String(body.password || '');
    if (p === '/auth/setup') {
      if (await env.DB.prepare('SELECT 1 FROM owner').first()) return bad('Owner already set', 409);
      if (pw.length < 4) return bad('Password குறைஞ்சது 4 எழுத்து');
      if (env.SETUP_CODE && body.setup_code !== env.SETUP_CODE) return bad('Setup code தப்பு', 403);
      const salt = randToken(16);
      await env.DB.prepare('INSERT INTO owner(id,pass_hash,salt,created) VALUES(1,?,?,?)').bind(await pbkdf2(pw, salt), salt, nowIso()).run();
      return json({ ok: true }, 200, { 'Set-Cookie': await newSession(env, req) });
    }
    const since = new Date(Date.now() - 15 * 60000).toISOString();
    const fails = await env.DB.prepare('SELECT COUNT(*) n FROM login_fail WHERE ip=? AND ts>?').bind(ip, since).first();
    if (fails.n >= 5) return bad('ரொம்ப தடவை தப்பு — 15 நிமிஷம் கழிச்சு try பண்ணுங்க', 429);
    const o = await env.DB.prepare('SELECT * FROM owner WHERE id=1').first();
    if (!o || !eq(await pbkdf2(pw, o.salt), o.pass_hash)) { await env.DB.prepare('INSERT INTO login_fail(ip,ts) VALUES(?,?)').bind(ip, nowIso()).run(); return bad('Password தப்பு', 401); }
    await env.DB.prepare('DELETE FROM login_fail WHERE ts<?').bind(since).run();
    return json({ ok: true }, 200, { 'Set-Cookie': await newSession(env, req) });
  }

  // everything below needs login + CSRF header for writes
  if (!(await authed(env, req))) return bad('Login பண்ணுங்க', 401);
  if (m !== 'GET' && req.headers.get('X-Logu') !== '1') return bad('CSRF', 403);

  if (p === '/auth/logout' && m === 'POST') { const tok = cookie(req, 'logu_s'); if (tok) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha256(tok)).run(); return json({ ok: true }, 200, { 'Set-Cookie': 'logu_s=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' }); }
  if (p === '/auth/logout-all' && m === 'POST') { await env.DB.prepare('DELETE FROM sessions').run(); return json({ ok: true }); }
  if (p === '/auth/password' && m === 'POST') {
    const o = await env.DB.prepare('SELECT * FROM owner WHERE id=1').first();
    if (!eq(await pbkdf2(String(body.old || ''), o.salt), o.pass_hash)) return bad('பழைய password தப்பு', 401);
    if (String(body.new || '').length < 4) return bad('புது password குறைஞ்சது 4 எழுத்து');
    const salt = randToken(16); await env.DB.prepare('UPDATE owner SET pass_hash=?, salt=? WHERE id=1').bind(await pbkdf2(String(body.new), salt), salt).run();
    await env.DB.prepare('DELETE FROM sessions').run();
    return json({ ok: true }, 200, { 'Set-Cookie': await newSession(env, req) });
  }

  if (p === '/overview') return json(computeAll(await loadAll(env), today(), todayIndia()));
  if (p === '/chat' && m === 'POST') return json({ reply: await chat(env, body.msg) });
  if (p === '/prefs') {
    if (m === 'PUT') { const cur = await getPrefs(env); const next = { ...cur }; for (const k of Object.keys(C.DEFAULT_PREFS)) if (body[k] !== undefined) next[k] = typeof C.DEFAULT_PREFS[k] === 'number' ? Number(body[k]) || 0 : String(body[k]); await setSetting(env, 'prefs', next); return json(next); }
    return json(await getPrefs(env));
  }
  if (p === '/apikey' && m === 'POST') { const k = 'lg_' + randToken(24); await env.DB.prepare('INSERT INTO api_keys(key_hash,label,created) VALUES(?,?,?)').bind(await sha256(k), String(body.label || 'iPhone Shortcuts'), nowIso()).run(); return json({ key: k }); }
  if (p === '/apikey' && m === 'DELETE') { await env.DB.prepare('DELETE FROM api_keys').run(); return json({ ok: true }); }
  if (p === '/apikey') return json({ count: (await env.DB.prepare('SELECT COUNT(*) n FROM api_keys').first()).n });
  if (p === '/dhan' && m === 'PUT') { if (!body.client_id || !body.token) return bad('client_id, token வேணும்'); await setSetting(env, 'dhan', await seal(env, { client_id: String(body.client_id), token: String(body.token) })); return json({ ok: true }); }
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
    const s = body.sub || {}; if (!s.endpoint || !s.keys?.p256dh || !s.keys?.auth) return bad('subscription தப்பு');
    if (!/^https:\/\//.test(s.endpoint)) return bad('endpoint');
    await env.DB.prepare('INSERT INTO push_subs(endpoint,p256dh,auth,created) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth').bind(s.endpoint, s.keys.p256dh, s.keys.auth, nowIso()).run();
    return json({ ok: true });
  }
  if (p === '/push/test' && m === 'POST') return json({ sent: await pushAll(env, { title: 'Logu CFO ✅', body: 'Notification வேலை செய்யுது Boss!', url: '/#home' }) });
  if (p === '/export.csv') {
    const rows = await all(env, 'SELECT date,area,kind,amount,currency,amount_inr,category,note,source FROM txns ORDER BY date');
    const csv = [csvLine(['date', 'area', 'kind', 'amount', 'currency', 'amount_inr', 'category', 'note', 'source']), ...rows.map((r) => csvLine(Object.values(r)))].join('\n');
    return new Response(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="logu-cfo-${today()}.csv"`, ...SEC_HEADERS } });
  }
  if (p === '/import' && m === 'POST') {
    const rows = parseCsv(String(body.csv || '')); if (rows.length < 2) return bad('CSV காலி');
    const head = rows[0].map((h) => h.trim().toLowerCase()); const prefs = await getPrefs(env); const fx = await getFx(env, prefs);
    const stmts = [];
    for (const r of rows.slice(1, 2001)) {
      const o = Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()]));
      try {
        const c = clean('txns', { ...o, amount: Math.abs(Number(String(o.amount).replace(/,/g, ''))), kind: o.kind || (Number(String(o.amount).replace(/,/g, '')) < 0 ? 'out' : 'in'), currency: (o.currency || 'INR').toUpperCase(), area: o.area || 'personal' });
        stmts.push(env.DB.prepare('INSERT INTO txns(date,area,kind,amount,currency,amount_inr,category,note,source,created) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(c.date, c.area, c.kind, c.amount, c.currency, C.toInr(c.amount, c.currency, fx), c.category, c.note, 'import', nowIso()));
      } catch { /* skip bad row */ }
    }
    if (stmts.length) await env.DB.batch(stmts);
    return json({ imported: stmts.length, skipped: rows.length - 1 - stmts.length });
  }

  // generic CRUD: /t/:table[/:id]
  const cm = p.match(/^\/t\/([a-z_]+)(?:\/(\d+))?$/);
  if (cm && T[cm[1]]) {
    const [, table, idStr] = cm; const id = idStr ? Number(idStr) : null; const def = T[table];
    try {
      if (m === 'GET') return json(await all(env, `SELECT * FROM ${table} ORDER BY ${def.order} LIMIT ${def.limit || 1000}`));
      if (m === 'POST' && !id) {
        const row = clean(table, body);
        if (table === 'txns') { const prefs = await getPrefs(env); row.amount_inr = C.toInr(row.amount, row.currency, await getFx(env, prefs)); row.source = 'manual'; row.created = nowIso(); }
        if (table === 'goals') row.created = today();
        if (table === 'stock_moves') {
          const item = await env.DB.prepare('SELECT * FROM items WHERE id=?').bind(row.item_id).first(); if (!item) return bad('Item இல்லை');
          const delta = row.kind === 'buy' ? row.qty : row.kind === 'sell' ? -row.qty : row.qty;
          await env.DB.prepare('UPDATE items SET qty=qty+?' + (row.kind === 'buy' && row.rate > 0 ? ', cost=?' : '') + ' WHERE id=?').bind(...(row.kind === 'buy' && row.rate > 0 ? [delta, row.rate, item.id] : [delta, item.id])).run();
          if (row.kind !== 'adjust' && body.post_txn !== false && row.rate > 0) {
            await env.DB.prepare('INSERT INTO txns(date,area,kind,amount,currency,amount_inr,category,note,source,created) VALUES(?,?,?,?,?,?,?,?,?,?)')
              .bind(row.date, 'business', row.kind === 'sell' ? 'in' : 'out', row.qty * row.rate, 'INR', row.qty * row.rate, row.kind === 'sell' ? 'sales' : 'purchase', `${item.name} × ${row.qty}${row.party ? ' • ' + row.party : ''}`, 'stock', nowIso()).run();
          }
        }
        const cols = Object.keys(row);
        const r = await env.DB.prepare(`INSERT INTO ${table}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).bind(...cols.map((c) => row[c])).run();
        return json({ id: r.meta.last_row_id });
      }
      if (m === 'PUT' && id) {
        const row = clean(table, body, true);
        if (table === 'txns' && (row.amount !== undefined || row.currency !== undefined)) {
          const cur = await env.DB.prepare('SELECT * FROM txns WHERE id=?').bind(id).first(); const prefs = await getPrefs(env);
          row.amount_inr = C.toInr(row.amount ?? cur.amount, row.currency ?? cur.currency, await getFx(env, prefs));
        }
        const cols = Object.keys(row); if (!cols.length) return bad('மாற்ற ஒன்னும் இல்லை');
        await env.DB.prepare(`UPDATE ${table} SET ${cols.map((c) => c + '=?').join(',')} WHERE id=?`).bind(...cols.map((c) => row[c]), id).run();
        return json({ ok: true });
      }
      if (m === 'DELETE' && id) {
        if (table === 'stock_moves') {
          const mv = await env.DB.prepare('SELECT * FROM stock_moves WHERE id=?').bind(id).first();
          if (mv) { const delta = mv.kind === 'buy' ? -mv.qty : mv.kind === 'sell' ? mv.qty : -mv.qty; await env.DB.prepare('UPDATE items SET qty=qty+? WHERE id=?').bind(delta, mv.item_id).run(); }
        }
        if (table === 'items') await env.DB.prepare('DELETE FROM stock_moves WHERE item_id=?').bind(id).run();
        await env.DB.prepare(`DELETE FROM ${table} WHERE id=?`).bind(id).run();
        return json({ ok: true });
      }
    } catch (e) { return bad(e.message); }
  }
  return bad('Not found', 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try { await ensureSchema(env); return await api(req, env, url); } catch (e) { console.log('api error', e.stack || e.message); return bad('Server error: ' + e.message, 500); }
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(event, env, ctx) {
    await ensureSchema(env);
    const c = event.cron;
    const run = async (name, fn) => { try { console.log(name, await fn()); } catch (e) { console.log(name, 'failed', e.message); } };
    if (c === '30 10 * * 1-5') await run('dhan', () => syncDhan(env));
    if (c === '0 3 * * *') { await run('fx', () => syncFx(env)); await run('daily', () => dailySummary(env)); }
    if (c === '0 */6 * * *') { await run('fx', () => syncFx(env)); await run('alerts', () => pushNewAlerts(env)); }
  },
};
