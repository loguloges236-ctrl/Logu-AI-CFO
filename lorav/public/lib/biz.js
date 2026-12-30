// Lorav business maths — runs on the device (data is decrypted only here). Pure functions, unit-tested.
export const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export const fmt = (n, dec = 0) => {
  const v = Number(n) || 0; const neg = v < 0; const [i, d] = Math.abs(v).toFixed(dec).split('.');
  const l3 = i.slice(-3); const rest = i.slice(0, -3);
  return (neg ? '-' : '') + (rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' : '') + l3 + (d ? '.' + d : '');
};
export const today = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10); // business runs on India time
export const fy = (date = today()) => { const y = +date.slice(0, 4); const m = +date.slice(5, 7); const s = m >= 4 ? y : y - 1; return String(s % 100).padStart(2, '0') + String((s + 1) % 100).padStart(2, '0'); };

export const BILL_TYPES = {
  invoice: { ta: 'GST Tax Invoice', stock: -1, ledger: 1, series: 'INV' },
  cash: { ta: 'Cash Bill', stock: -1, ledger: 1, series: 'CSH' },
  estimate: { ta: 'Estimate / Quotation', stock: 0, ledger: 0, series: 'EST' },
  order: { ta: 'Sale Order', stock: 0, ledger: 0, series: 'ORD' },
  challan: { ta: 'Delivery Challan', stock: -1, ledger: 0, series: 'DC' },
  return: { ta: 'Sales Return (Credit Note)', stock: 1, ledger: -1, series: 'CN' },
};
export const CUST_TYPES = { dealer: 'Dealer', wholesale: 'Wholesale', retail: 'Retail', electrician: 'Electrician', contractor: 'Contractor' };
// which selling rate applies to which customer type
export const rateFor = (item, custType) => { const rt = item.rate || {}; return Number(custType === 'dealer' || custType === 'wholesale' ? rt.dealer || rt.wholesale || rt.retail || item.mrp : custType === 'electrician' || custType === 'contractor' ? rt.electrician || rt.retail || item.mrp : rt.retail || item.mrp) || 0; };

// GST-inclusive or exclusive line maths. inter = other state (IGST)
export function lineCalc(l, inter = false, inclusive = false) {
  const qty = Number(l.qty) || 0; const rate = Number(l.rate) || 0; const gst = Number(l.gst) || 0; const disc = Number(l.disc) || 0;
  let gross = qty * rate * (1 - disc / 100);
  const taxable = inclusive ? gross / (1 + gst / 100) : gross;
  const tax = taxable * gst / 100;
  return { taxable: r2(taxable), tax: r2(tax), cgst: inter ? 0 : r2(tax / 2), sgst: inter ? 0 : r2(tax / 2), igst: inter ? r2(tax) : 0, total: r2(taxable + tax) };
}
export function billTotals(lines, { inter = false, inclusive = false, gstBill = true } = {}) {
  const t = { taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0 }; const byRate = {};
  for (const l of lines) {
    const c = lineCalc(gstBill ? l : { ...l, gst: 0 }, inter, inclusive);
    for (const k of Object.keys(t)) t[k] += c[k];
    const g = gstBill ? Number(l.gst) || 0 : 0; byRate[g] = byRate[g] || { taxable: 0, tax: 0 }; byRate[g].taxable += c.taxable; byRate[g].tax += c.tax;
  }
  const raw = t.taxable + t.tax; const total = Math.round(raw);
  return { ...Object.fromEntries(Object.entries(t).map(([k, v]) => [k, r2(v)])), round: r2(total - raw), total, byRate };
}

// ---------- landed cost: spread transport / loading / other charges over the purchase lines ----------
// alloc: 'value' (by amount) | 'qty' (by pieces). itc=true: GST comes back as input credit, so it is NOT part of cost.
// gstInCost=true (Lorav's way): every GST paid — items, transport, packing, printing — is part of landed cost, credit or not.
// charges: [{ name, amt, gst }] — gst is the % on that charge's bill.
export function landedCost(lines, charges = [], { alloc = 'value', itc = true, gstInCost = false } = {}) {
  const withGst = gstInCost || !itc;
  const extra = charges.reduce((s, c) => { const a = Number(c.amt) || 0; return s + a + (withGst ? a * (Number(c.gst) || 0) / 100 : 0); }, 0);
  const base = lines.map((l) => ({ ...l, value: (Number(l.qty) || 0) * (Number(l.rate) || 0) }));
  const totVal = base.reduce((s, l) => s + l.value, 0); const totQty = base.reduce((s, l) => s + (Number(l.qty) || 0), 0);
  return base.map((l) => {
    const q = Number(l.qty) || 0; if (!q) return { ...l, landed: 0 };
    const share = alloc === 'qty' ? (totQty ? extra * q / totQty : 0) : (totVal ? extra * l.value / totVal : 0);
    const gstPart = withGst ? l.value * (Number(l.gst) || 0) / 100 : 0;
    return { ...l, share: r2(share), gstPart: r2(gstPart), landed: r2((l.value + share + gstPart) / q) };
  });
}
export const chargeTotals = (charges = []) => charges.reduce((o, c) => { const a = Number(c.amt) || 0; o.amt = r2(o.amt + a); o.gst = r2(o.gst + a * (Number(c.gst) || 0) / 100); return o; }, { amt: 0, gst: 0 });
// one bill line vs landed cost: price per piece without GST, and markup % over landed (landed × 0.25 = 25%)
export function lineMarkup(l, cost, inclusive = false) {
  const eff = (Number(l.rate) || 0) * (1 - (Number(l.disc) || 0) / 100) / (inclusive ? 1 + (Number(l.gst) || 0) / 100 : 1);
  return { eff: r2(eff), pct: cost > 0 ? r2((eff - cost) / cost * 100) : null, profit: cost > 0 ? r2((eff - cost) * (Number(l.qty) || 0)) : null };
}
// moving average cost after a purchase
export const avgCost = (oldQty, oldCost, inQty, inCost) => { const q = Math.max(0, oldQty) + inQty; return q > 0 ? r2((Math.max(0, oldQty) * (oldCost || inCost) + inQty * inCost) / q) : inCost; };
export const profitPct = (profit, sale, cost, mode = 'margin') => (mode === 'markup' ? (cost > 0 ? r2(profit / cost * 100) : 0) : sale > 0 ? r2(profit / sale * 100) : 0);
export function billProfit(bill, costs, mode = 'margin') {
  // a line whose item has no landed cost yet is left out (counting it would show its whole price as profit)
  const inter = !!bill.inter; let sale = 0; let cost = 0; let missing = 0; let nocost = 0;
  for (const l of bill.lines || []) {
    const c = lineCalc(bill.gst_bill === false ? { ...l, gst: 0 } : l, inter, !!bill.inclusive); const lc = costs[l.item];
    if (lc > 0) { sale += c.taxable; cost += lc * (Number(l.qty) || 0); } else { missing++; nocost += c.taxable; }
  }
  const sign = bill.type === 'return' ? -1 : 1; const profit = r2(sign * (sale - cost));
  return { sale: r2(sign * sale), cost: r2(sign * cost), profit, pct: profitPct(sale - cost, sale, cost, mode), missing, nocost: r2(sign * nocost) };
}

// ---------- ledgers ----------
// Delivery challans: stock leaves at the challan. A bill made for that delivery carries dc:[challan ids];
// the qty it covers is not taken from stock again. left = what each challan still has to be billed.
export function dcStatus(db) {
  const left = {}; const cover = {};
  for (const c of db.bill) if (c.type === 'challan') { left[c.id] = {}; for (const l of c.lines || []) if (l.item) left[c.id][l.item] = (left[c.id][l.item] || 0) + (Number(l.qty) || 0); }
  const linked = db.bill.filter((b) => b.type !== 'challan' && Array.isArray(b.dc) && b.dc.length).sort((a, b) => (a.date + a.id).localeCompare(b.date + b.id));
  for (const b of linked) { cover[b.id] = {}; for (const l of b.lines || []) { if (!l.item) continue; let need = Number(l.qty) || 0;
    for (const cid of b.dc) { const r = left[cid]?.[l.item] || 0; if (r <= 0 || need <= 0) continue; const u = Math.min(r, need); left[cid][l.item] = r - u; need -= u; cover[b.id][l.item] = (cover[b.id][l.item] || 0) + u; } } }
  return { left, cover };
}
export const dcOpen = (db, cust, st = dcStatus(db)) => db.bill.filter((b) => b.type === 'challan' && (!cust || b.cust === cust) && Object.values(st.left[b.id] || {}).some((q) => q > 0));
// a count typed into the Unit box ("470 pcs") → { qty: 470, unit: 'pcs' }; null when the unit is just a unit
export function unitFix(u) { const m = String(u ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*([A-Za-z.]{0,8})$/); return m ? { qty: Number(m[1]), unit: (m[2] || 'pcs').toLowerCase().replace(/\.$/, '') || 'pcs' } : null; }
export function stockOf(db) {
  const q = {}; for (const it of db.item) q[it.id] = Number(it.opening) || 0; const st = dcStatus(db);
  for (const m of db.stockmove) q[m.item] = (q[m.item] || 0) + (Number(m.qty) || 0);
  for (const b of db.bill) { const s = BILL_TYPES[b.type]?.stock || 0; if (!s) continue; const cov = { ...(st.cover[b.id] || {}) };
    for (const l of b.lines || []) { if (!l.item) continue; let n = Number(l.qty) || 0; if (s < 0 && cov[l.item]) { const u = Math.min(cov[l.item], n); cov[l.item] -= u; n -= u; } q[l.item] = (q[l.item] || 0) + s * n; } }
  return q;
}
export function customerBalances(db) {
  const bal = {}; for (const c of db.customer) bal[c.id] = Number(c.opening) || 0;
  for (const b of db.bill) { const s = BILL_TYPES[b.type]?.ledger || 0; if (s && b.cust) bal[b.cust] = (bal[b.cust] || 0) + s * (Number(b.total) || 0); }
  for (const p of db.payment) if (p.cust && p.dir !== 'out') bal[p.cust] = (bal[p.cust] || 0) - (Number(p.amount) || 0);
  for (const { id, h } of histOf(db, 'customer')) bal[id] = (bal[id] || 0) + (h.type === 'sale' ? 1 : -1) * (Number(h.amount) || 0); // old books: bills − receipts
  return bal;
}
// money that really came in (app payments + old receipts), month by month; goods returned / less / corrections lower a party's balance but are not money
const NOTMONEY = /சரிக்கட்டல்|material return|^\s*less\b|-ல less \d/i;
export function received(db) {
  const M = {}; let total = 0, other = 0; const add = (d, v) => { total += v; const m = String(d || '').slice(0, 7); M[m] = (M[m] || 0) + v; };
  for (const p of db.payment || []) if (p.dir !== 'out') add(p.date, Number(p.amount) || 0);
  for (const h of db.hist || []) if (h.type === 'receipt') { const v = Number(h.amount) || 0; if (NOTMONEY.test(h.note || '')) other += v; else add(h.date, v); }
  return { total: r2(total), other: r2(other), M };
}
// old-book entries that belong to a customer / supplier in the app (matched by name)
const HIST_SIDE = { customer: ['sale', 'receipt'], supplier: ['purchase', 'paid'] };
export function histOf(db, kind, only) {
  const list = (db[kind] || []).filter((c) => !only || c.id === only); if (!list.length) return []; const out = []; const memo = new Map();
  for (const h of db.hist || []) { if (!HIST_SIDE[kind].includes(h.type) || !h.party) continue; let id = memo.get(h.party);
    if (id === undefined) { id = (list.find((c) => c.name.trim().toLowerCase() === h.party.trim().toLowerCase()) || list.find((c) => sameName(c.name, h.party)))?.id || null; memo.set(h.party, id); }
    if (id) out.push({ id, h }); }
  return out;
}
export function ledger(db, custId) {
  const c = db.customer.find((x) => x.id === custId); const rows = [];
  if (c && Number(c.opening)) rows.push({ date: '', what: 'Opening balance', dr: Number(c.opening), cr: 0 });
  for (const b of db.bill) { const s = BILL_TYPES[b.type]?.ledger || 0; if (s && b.cust === custId) rows.push({ date: b.date, what: `${BILL_TYPES[b.type].ta} ${b.no}`, dr: s > 0 ? b.total : 0, cr: s < 0 ? b.total : 0, ref: b.id }); }
  for (const p of db.payment) if (p.cust === custId && p.dir !== 'out') rows.push({ date: p.date, what: `Payment ${p.no || ''} (${p.mode || 'cash'})`, dr: 0, cr: Number(p.amount) || 0, ref: p.id });
  for (const { h } of histOf(db, 'customer', custId)) rows.push({ date: h.date, what: `📋 பழைய ${h.type === 'sale' ? 'bill' : 'receipt'}${h.note ? ' • ' + h.note : ''}`, dr: h.type === 'sale' ? Number(h.amount) : 0, cr: h.type === 'receipt' ? Number(h.amount) : 0, hist: h.id });
  rows.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  let run = 0; for (const r of rows) { run += r.dr - r.cr; r.bal = r2(run); }
  return rows;
}
// ---------- party check (accountant): money entered twice, more received than billed ----------
const near = (a, b, n = 3) => Math.abs(Date.parse(a) - Date.parse(b)) <= n * 86400000;
function credits(db) {
  const m = {}; const add = (id, x) => (m[id] = m[id] || []).push(x);
  for (const p of db.payment || []) if (p.cust && p.dir !== 'out') add(p.cust, { kind: 'payment', id: p.id, date: p.date, amount: Number(p.amount) || 0, what: `Payment ${p.no || ''} (${p.mode || 'cash'})`, nodup: p.nodup });
  for (const { id, h } of histOf(db, 'customer')) if (h.type === 'receipt') add(id, { kind: 'hist', id: h.id, date: h.date, amount: Number(h.amount) || 0, what: `📋 பழைய receipt${h.note ? ' • ' + h.note : ''}`, nodup: h.nodup });
  return m;
}
// money already entered for this customer with the same amount within 3 days of the date
export const samePay = (db, cust, amount, date) => (credits(db)[cust] || []).filter((x) => Math.abs(x.amount - Number(amount)) < 1 && near(x.date, date));
export function partyProblems(db) {
  const out = {}; const bal = customerBalances(db);
  for (const [id, l] of Object.entries(credits(db))) { const s = [...l].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) if (s[i].amount > 0 && Math.abs(s[i].amount - s[j].amount) < 1 && near(s[i].date, s[j].date) && !(s[i].nodup && s[j].nodup)) (out[id] = out[id] || []).push({ k: 'dup', a: s[i], b: s[j] }); }
  for (const [id, v] of Object.entries(bal)) if (v < -1) (out[id] = out[id] || []).push({ k: 'over', amount: r2(-v) });
  return out;
}
// how much of each bill is still unpaid (payments are applied to the bills they name, then oldest first)
export function billDues(db, custId) {
  const bills = db.bill.filter((b) => b.cust === custId && BILL_TYPES[b.type]?.ledger === 1).sort((a, b) => a.date.localeCompare(b.date)).map((b) => ({ id: b.id, no: b.no, date: b.date, total: Number(b.total) || 0, due: Number(b.total) || 0 }));
  let free = 0;
  for (const p of db.payment.filter((x) => x.cust === custId && x.dir !== 'out')) {
    let left = Number(p.amount) || 0;
    for (const a of p.bills || []) { const b = bills.find((x) => x.id === a.bill); if (b) { const use = Math.min(b.due, Number(a.amt) || 0, left); b.due -= use; left -= use; } }
    free += left;
  }
  for (const r of db.bill.filter((b) => b.cust === custId && b.type === 'return')) free += Number(r.total) || 0;
  for (const b of bills) { const use = Math.min(b.due, free); b.due = r2(b.due - use); free -= use; }
  return bills.filter((b) => b.due > 0.5);
}
// every sale bill, app and old books together, with what is still unpaid (money received clears the oldest bill first)
export function allBills(db) {
  const by = {}; const out = []; const cn = new Map((db.customer || []).map((c) => [c.id, c]));
  const push = (x) => { out.push(x); if (x.ledger && cn.has(x.cust)) (by[x.cust] = by[x.cust] || []).push(x); };
  for (const b of db.bill || []) push({ src: 'app', id: b.id, no: b.no || '', date: b.date || '', cust: b.cust, name: cn.get(b.cust)?.name || b.cust_name || 'Cash', type: b.type, total: Number(b.total) || 0, due: null, ledger: BILL_TYPES[b.type]?.ledger === 1 });
  const own = new Map(histOf(db, 'customer').map(({ id, h }) => [h.id, id]));
  for (const h of db.hist || []) if (h.type === 'sale') { const cust = own.get(h.id); const no = (String(h.note || '').match(/bill\s*(?:no\.?\s*)?(\d+(?:-[a-z])?)/i) || [])[1]; push({ src: 'hist', id: h.id, no: no ? `Bill ${no}` : '', date: h.date || '', cust, name: cn.get(cust)?.name || h.party || 'Cash', type: 'old', total: Number(h.amount) || 0, due: null, ledger: true }); }
  const free = {}; const add = (id, v) => { free[id] = (free[id] || 0) + v; };
  for (const c of db.customer || []) add(c.id, -(Number(c.opening) || 0));
  for (const { id, h } of histOf(db, 'customer')) if (h.type === 'receipt') add(id, Number(h.amount) || 0);
  for (const b of db.bill || []) if (b.type === 'return') add(b.cust, Number(b.total) || 0);
  const app = new Map(out.filter((x) => x.src === 'app').map((x) => [x.id, x])); const paid = {};
  for (const p of db.payment || []) { let left = Number(p.amount) || 0; if (p.dir === 'out') { add(p.cust, -left); continue; }
    for (const a of p.bills || []) { const b = app.get(a.bill); if (b?.ledger && b.cust === p.cust && b.date === p.date) { const use = Math.min(b.total - (paid[b.id] || 0), Number(a.amt) || 0, left); if (use > 0) { paid[b.id] = (paid[b.id] || 0) + use; left -= use; } } } // paid on the spot
    add(p.cust, left); }
  for (const [id, l] of Object.entries(by)) { let f = free[id] || 0; l.sort((x, y) => x.date.localeCompare(y.date) || x.no.localeCompare(y.no, undefined, { numeric: true }));
    for (const b of l) { const need = b.total - (paid[b.id] || 0); const use = Math.max(0, Math.min(need, f)); f -= use; b.due = need - use < 0.99 ? 0 : r2(need - use); } }
  return out.sort((x, y) => y.date.localeCompare(x.date) || y.no.localeCompare(x.no, undefined, { numeric: true }));
}
export const ageDays = (date, t = today()) => Math.round((Date.parse(t) - Date.parse(date)) / 86400000);
export function ageing(dues, t = today()) {
  const out = { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
  for (const d of dues) { const a = ageDays(d.date, t); out[a <= 30 ? '0-30' : a <= 60 ? '31-60' : a <= 90 ? '61-90' : '90+'] += d.due; }
  return out;
}

// ---------- words, UPI ----------
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : ''));
const three = (n) => (n >= 100 ? ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + two(n % 100) : '') : two(n));
export function inWords(amount) {
  let n = Math.round(Math.abs(Number(amount) || 0)); if (!n) return 'Zero Rupees Only';
  const parts = []; const cr = Math.floor(n / 1e7); n %= 1e7; const lk = Math.floor(n / 1e5); n %= 1e5; const th = Math.floor(n / 1000); n %= 1000;
  if (cr) parts.push(three(cr) + ' Crore'); if (lk) parts.push(two(lk) + ' Lakh'); if (th) parts.push(two(th) + ' Thousand'); if (n) parts.push(three(n));
  return 'Rupees ' + parts.join(' ') + ' Only';
}
export const upiLink = (upi, name, amount, note) => upi ? `upi://pay?pa=${encodeURIComponent(upi)}&pn=${encodeURIComponent(name || '')}&am=${(Number(amount) || 0).toFixed(2)}&cu=INR&tn=${encodeURIComponent(String(note || '').slice(0, 40))}` : '';

// ---------- dashboard ----------
export function dashboard(db, costs, { t = today(), fin = false, mode = 'margin' } = {}) {
  const sales = db.bill.filter((b) => BILL_TYPES[b.type]?.ledger === 1);
  const todays = sales.filter((b) => b.date === t); const month = sales.filter((b) => b.date.slice(0, 7) === t.slice(0, 7));
  const coll = db.payment.filter((p) => p.dir !== 'out');
  const stock = stockOf(db); const low = db.item.filter((i) => Number(i.min) > 0 && (stock[i.id] || 0) <= Number(i.min));
  const bal = customerBalances(db); const outstanding = Object.values(bal).filter((v) => v > 0).reduce((s, v) => s + v, 0);
  const d = {
    today_sales: r2(todays.reduce((s, b) => s + b.total, 0)), today_bills: todays.length,
    today_coll: r2(coll.filter((p) => p.date === t).reduce((s, p) => s + Number(p.amount), 0)),
    month_sales: r2(month.reduce((s, b) => s + b.total, 0)), outstanding: r2(outstanding), low,
    top_due: db.customer.map((c) => ({ c, due: bal[c.id] || 0 })).filter((x) => x.due > 0).sort((a, b) => b.due - a.due).slice(0, 5),
  };
  if (fin) {
    const p = (bs) => bs.reduce((a, b) => { const x = billProfit(b, costs, mode); return { sale: a.sale + x.sale, profit: a.profit + x.profit, cost: a.cost + x.cost, nocost: a.nocost + x.nocost }; }, { sale: 0, profit: 0, cost: 0, nocost: 0 });
    const pt = p(todays); const pm = p(month.concat(db.bill.filter((b) => b.type === 'return' && b.date.slice(0, 7) === t.slice(0, 7))));
    d.today_profit = r2(pt.profit); d.month_profit = r2(pm.profit); d.month_pct = pm.sale ? profitPct(pm.profit, pm.sale, pm.cost, mode) : 0; d.month_nocost = r2(pm.nocost);
    d.stock_value = r2(db.item.reduce((s, i) => s + Math.max(0, stock[i.id] || 0) * (costs[i.id] || 0), 0));
  }
  return d;
}

// ---------- suppliers ----------
export function supplierBalances(db) {
  const bal = {}; for (const s of db.supplier) bal[s.id] = Number(s.opening) || 0;
  for (const p of db.purchase) if (p.supplier) bal[p.supplier] = (bal[p.supplier] || 0) + (Number(p.total) || 0) - (Number(p.paid) || 0);
  for (const p of db.suppay) if (p.supplier) bal[p.supplier] = (bal[p.supplier] || 0) - (Number(p.amount) || 0);
  for (const { id, h } of histOf(db, 'supplier')) bal[id] = (bal[id] || 0) + (h.type === 'purchase' ? 1 : -1) * (Number(h.amount) || 0);
  return bal;
}
// ---------- cash & bank: every rupee in / out by account ----------
export const acctOf = (mode, s = {}) => (mode === 'cash' ? 'cash' : s.default_bank || 'bank');
export function cashBook(db, s = {}, { upto = '9999-12-31' } = {}) {
  const banks = [{ id: 'cash', name: 'Cash (கையில)' }, ...((s.banks && s.banks.length) ? s.banks : [{ id: 'bank', name: 'Bank' }])];
  const bal = Object.fromEntries(banks.map((b) => [b.id, Number((s.opening || {})[b.id]) || 0]));
  const rows = [];
  const add = (date, acct, amt, what, ref) => { if (!date || date > upto || !amt) return; const a = bal[acct] === undefined ? (banks.find((b) => b.id !== 'cash') || {}).id || 'bank' : acct; bal[a] = (bal[a] || 0) + amt; rows.push({ date, acct: a, amt: r2(amt), what, ref }); };
  for (const p of db.payment) if (p.dir !== 'out' && p.mode !== 'credit') add(p.date, p.acct || acctOf(p.mode, s), Number(p.amount), `Payment ${p.no || ''}`, p.id);
  for (const x of db.expense) add(x.date, x.acct || acctOf(x.mode, s), -Number(x.amount), `Expense ${x.cat || ''}`, x.id);
  for (const x of db.suppay) add(x.date, x.acct || acctOf(x.mode, s), -Number(x.amount), `Supplier ${x.sup_name || ''}`, x.id);
  for (const x of db.purchase) if (Number(x.paid)) add(x.date, x.acct || acctOf(x.mode || 'cash', s), -Number(x.paid), `Purchase ${x.bill_no || ''}`, x.id);
  for (const x of db.staffpay) add(x.date, x.acct || acctOf(x.mode, s), -Number(x.amount), `${x.kind === 'advance' ? 'Advance' : 'Salary'} ${x.name || ''}`, x.id);
  for (const t of db.transfer) { add(t.date, t.from, -Number(t.amount), t.note || 'Transfer', t.id); add(t.date, t.to, Number(t.amount), t.note || 'Transfer', t.id); }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return { banks, bal: Object.fromEntries(Object.entries(bal).map(([k, v]) => [k, r2(v)])), rows };
}
// cash expected on a day = cash balance up to that day
export const expectedCash = (db, s, date) => cashBook(db, s, { upto: date }).bal.cash || 0;

// ---------- GST ----------
const pos2 = (gstinOrCode, fallback) => String(gstinOrCode || fallback || '').slice(0, 2);
const ddmmyyyy = (d) => d.split('-').reverse().join('-');
export function gstr1(db, s, ym) {
  const inMonth = (b) => b.date.slice(0, 7) === ym; const custs = Object.fromEntries(db.customer.map((c) => [c.id, c]));
  const out = { gstin: s.gstin || '', fp: ym.slice(5, 7) + ym.slice(0, 4), b2b: [], b2cs: [], cdnr: [], hsn: { data: [] } };
  const b2b = {}; const b2cs = {}; const hsn = {};
  for (const b of db.bill.filter((x) => inMonth(x) && ['invoice', 'return'].includes(x.type) && x.gst_bill !== false)) {
    const c = custs[b.cust] || {}; const pos = pos2(c.gstin || c.state_code, s.state_code); const items = {};
    for (const l of b.lines || []) {
      const lc = lineCalc(l, b.inter, b.inclusive); const rt = Number(l.gst) || 0; const sg = b.type === 'return' ? -1 : 1;
      items[rt] = items[rt] || { rt, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
      items[rt].txval += lc.taxable; items[rt].iamt += lc.igst; items[rt].camt += lc.cgst; items[rt].samt += lc.sgst;
      const h = l.hsn || 'NA'; hsn[h + '|' + rt] = hsn[h + '|' + rt] || { hsn_sc: h, desc: l.name, uqc: 'NOS', qty: 0, rt, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
      const H = hsn[h + '|' + rt]; H.qty += sg * l.qty; H.txval += sg * lc.taxable; H.iamt += sg * lc.igst; H.camt += sg * lc.cgst; H.samt += sg * lc.sgst;
    }
    const itms = Object.values(items).map((x, i) => ({ num: i + 1, itm_det: Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'rt' ? v : r2(v)])) }));
    if (b.type === 'return') { if (c.gstin) out.cdnr.push({ ctin: c.gstin, nt: [{ ntty: 'C', nt_num: b.no, nt_dt: ddmmyyyy(b.date), val: b.total, pos, rchrg: 'N', inv_typ: 'R', itms }] }); continue; }
    if (c.gstin) { (b2b[c.gstin] = b2b[c.gstin] || []).push({ inum: b.no, idt: ddmmyyyy(b.date), val: b.total, pos, rchrg: 'N', inv_typ: 'R', itms }); }
    else for (const x of Object.values(items)) { const k = pos + '|' + x.rt; b2cs[k] = b2cs[k] || { sply_ty: pos === pos2(s.state_code, '33') ? 'INTRA' : 'INTER', pos, typ: 'OE', rt: x.rt, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 }; for (const f of ['txval', 'iamt', 'camt', 'samt']) b2cs[k][f] += x[f]; }
  }
  out.b2b = Object.entries(b2b).map(([ctin, inv]) => ({ ctin, inv }));
  out.b2cs = Object.values(b2cs).map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === 'number' && k !== 'rt' ? r2(v) : v])));
  out.hsn.data = Object.values(hsn).map((x, i) => ({ num: i + 1, ...Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === 'number' && k !== 'rt' ? r2(v) : v])), val: r2(x.txval + x.iamt + x.camt + x.samt) }));
  return out;
}
export function gstr3b(db, s, ym) {
  const inM = (d) => d.slice(0, 7) === ym; const o = { txval: 0, iamt: 0, camt: 0, samt: 0 }; const itc = { iamt: 0, camt: 0, samt: 0 };
  for (const b of db.bill.filter((x) => inM(x.date) && ['invoice', 'return'].includes(x.type))) { const sg = b.type === 'return' ? -1 : 1; o.txval += sg * b.taxable; o.iamt += sg * (b.igst || 0); o.camt += sg * (b.cgst || 0); o.samt += sg * (b.sgst || 0); }
  for (const p of db.purchase.filter((x) => inM(x.date) && x.itc !== false)) { const t = Number(p.tax) || 0; if (p.inter) itc.iamt += t; else { itc.camt += t / 2; itc.samt += t / 2; } }
  for (const e of db.expense.filter((x) => inM(x.date) && Number(x.gst))) { itc.camt += Number(e.gst) / 2; itc.samt += Number(e.gst) / 2; }
  // set off: IGST credit first against IGST, then CGST, then SGST (simplified)
  let ig = itc.iamt; const pay = { iamt: o.iamt, camt: o.camt, samt: o.samt };
  for (const k of ['iamt', 'camt', 'samt']) { const u = Math.min(ig, pay[k]); pay[k] -= u; ig -= u; }
  pay.camt = Math.max(0, pay.camt - itc.camt); pay.samt = Math.max(0, pay.samt - itc.samt);
  const R = (x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, r2(v)]));
  return { outward: R(o), itc: R(itc), payable: R(pay), total_payable: r2(pay.iamt + pay.camt + pay.samt), carry_igst: r2(ig) };
}
const normNo = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');
// GSTR-2B (portal JSON) vs our purchase bills: supplier GSTIN + bill number (+ amount)
export function match2b(db, json) {
  const b2b = json?.data?.docdata?.b2b || json?.docdata?.b2b || json?.b2b || [];
  const sup = Object.fromEntries(db.supplier.map((x) => [x.id, x]));
  const ours = db.purchase.map((p) => ({ p, gstin: (sup[p.supplier]?.gstin || '').toUpperCase(), no: normNo(p.bill_no), val: Number(p.total) || 0 }));
  const used = new Set(); const matched = []; const onlyPortal = []; const mismatch = [];
  for (const s of b2b) for (const inv of s.inv || []) {
    const val = Number(inv.val) || 0; const no = normNo(inv.inum);
    const hit = ours.find((o) => !used.has(o.p.id) && o.gstin === String(s.ctin).toUpperCase() && o.no === no);
    if (hit) { used.add(hit.p.id); (Math.abs(hit.val - val) <= 2 ? matched : mismatch).push({ supplier: s.trdnm || s.ctin, no: inv.inum, portal: val, books: hit.val }); }
    else onlyPortal.push({ supplier: s.trdnm || s.ctin, gstin: s.ctin, no: inv.inum, date: inv.dt, val });
  }
  const onlyBooks = ours.filter((o) => !used.has(o.p.id) && o.p.itc !== false).map((o) => ({ supplier: o.p.sup_name, gstin: o.gstin, no: o.p.bill_no, date: o.p.date, val: o.val }));
  return { matched, mismatch, onlyPortal, onlyBooks };
}

// ---------- daily summary text (Tamil) ----------
export function dailySummary(db, costs, { t = today(), fin = false, mode = 'margin', s = {}, hhmm = '' } = {}) {
  const d = dashboard(db, costs, { t, fin, mode }); const stock = stockOf(db); const out = [];
  out.push(`🧾 Sale ₹${fmt(d.today_sales)} (${d.today_bills} bill) • 💰 Collection ₹${fmt(d.today_coll)}`);
  if (fin) { const exp = db.expense.filter((x) => x.date === t).reduce((a, x) => a + Number(x.amount), 0); out.push(`📈 Profit ₹${fmt(d.today_profit)}${exp ? ` • Expense ₹${fmt(exp)}` : ''} • மாசம் ₹${fmt(d.month_profit)} (${d.month_pct}%)`); const cb = cashBook(db, s); out.push(`🏦 Cash ₹${fmt(cb.bal.cash || 0)} • Bank ₹${fmt(Object.entries(cb.bal).filter(([k]) => k !== 'cash').reduce((a, [, v]) => a + v, 0))}`); }
  const byStaff = {}; for (const b of db.bill) if (b.date === t && BILL_TYPES[b.type]?.ledger === 1) byStaff[b.created_by || '?'] = (byStaff[b.created_by || '?'] || 0) + b.total;
  if (Object.keys(byStaff).length > 1) out.push('👥 ' + Object.entries(byStaff).map(([k, v]) => `${k} ₹${fmt(v)}`).join(' • '));
  const advice = [];
  if (d.low.length) advice.push(`📦 Low stock: ${d.low.slice(0, 3).map((i) => `${i.name} (${fmt(stock[i.id] || 0)})`).join(', ')} — order பண்ணுங்க`);
  // fast movers in the last 7 days with less than a week of stock left
  const wk = addDaysIso(t, -7); const sold = {}; for (const b of db.bill) if (b.date > wk && BILL_TYPES[b.type]?.stock === -1) for (const l of b.lines || []) sold[l.item] = (sold[l.item] || 0) + Number(l.qty);
  for (const [id, q] of Object.entries(sold).sort((a, b) => b[1] - a[1]).slice(0, 2)) { const it = db.item.find((i) => i.id === id); if (it && (stock[id] || 0) < q) advice.push(`🔥 ${it.name} நல்லா போகுது (வாரம் ${fmt(q)}) — stock ${fmt(stock[id] || 0)} தான்`); }
  const bal = customerBalances(db); const old = db.customer.map((c) => ({ c, dues: billDues(db, c.id) })).map((x) => ({ ...x, oldest: x.dues.length ? ageDays(x.dues[0].date, t) : 0 })).filter((x) => x.oldest > (Number(x.c.days) || 30)).sort((a, b) => b.oldest - a.oldest).slice(0, 3);
  for (const x of old) advice.push(`⏰ ${x.c.name} பாக்கி ₹${fmt(bal[x.c.id] || 0)} — ${x.oldest} நாள் ஆச்சு`);
  if (fin) {
    const ym = t.slice(0, 7); const prev = addDaysIso(ym + '-01', -1).slice(0, 7); const day = +t.slice(8, 10);
    const cat = (m, upto) => db.expense.filter((x) => x.date.slice(0, 7) === m && +x.date.slice(8, 10) <= upto).reduce((a, x) => { a[x.cat] = (a[x.cat] || 0) + Number(x.amount); return a; }, {});
    const now = cat(ym, day); const before = cat(prev, day);
    for (const [k, v] of Object.entries(now)) if (v > 1000 && v > (before[k] || 0) * 1.3) advice.push(`📈 ${k} செலவு போன மாசத்தை விட அதிகம் (₹${fmt(v)} / ₹${fmt(before[k] || 0)})`);
    for (const c of db.cashclose.filter((x) => x.date === t)) { const diff = Number(c.counted) - expectedCash(db, s, t); if (Math.abs(diff) > 1) advice.push(`🔴 Cash closing வித்தியாசம் ₹${fmt(diff)} (${c.created_by || ''})`); }
    const loss = db.bill.filter((b) => b.date === t && BILL_TYPES[b.type]?.ledger === 1 && billProfit(b, costs, mode).profit < 0); if (loss.length) advice.push(`🔴 நஷ்டத்துல ${loss.length} bill: ${loss.map((b) => b.no).join(', ')}`);
  }
  return { title: `📊 ${s.business || 'LORAV'} — ${t}${hhmm ? ` (${hhmm} வரை)` : ''}`, body: [...out, ...advice.slice(0, 5)].join('\n') };
}
export const addDaysIso = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

// ---------- Excel / CSV import: guess columns by header names ----------
const pick = (h, ...names) => h.findIndex((x) => names.some((n) => n.test(x)));
export function importRows(rows, what) {
  let hi = rows.findIndex((r) => (r || []).some((c) => /name|item|product|party|customer|description|particulars|பெயர்/i.test(String(c)))); if (hi < 0) return [];
  const h = rows[hi].map((c) => String(c || '').trim().toLowerCase()); const num = (v) => Number(String(v ?? '').replace(/[^0-9.\-]/g, '')) || 0;
  const out = [];
  if (what === 'item') {
    const c = { name: pick(h, /^(item|product)?\s*name|^item$|^product$|description|particulars|பெயர்/), hsn: pick(h, /hsn/), gst: pick(h, /gst|tax/), unit: pick(h, /unit|uom/), mrp: pick(h, /mrp/), retail: pick(h, /retail|sale|selling|^rate$|^price$/), dealer: pick(h, /dealer|wholesale/), elec: pick(h, /electrician|contractor/), min: pick(h, /min|reorder/), qty: pick(h, /opening|stock|qty|quantity/), cost: pick(h, /cost|landed|purchase/), cat: pick(h, /categ|type|group/), bc: pick(h, /barcode|code/) };
    for (const r of rows.slice(hi + 1)) { const name = String(r[c.name] ?? '').trim(); if (!name) continue; const uf = c.unit >= 0 ? unitFix(r[c.unit]) : null; out.push({ name, hsn: c.hsn >= 0 ? String(r[c.hsn] ?? '') : '', gst: c.gst >= 0 ? num(r[c.gst]) : 18, unit: uf ? uf.unit : c.unit >= 0 ? String(r[c.unit] || 'pcs') : 'pcs', mrp: c.mrp >= 0 ? num(r[c.mrp]) : 0, rate: { retail: c.retail >= 0 ? num(r[c.retail]) : 0, dealer: c.dealer >= 0 ? num(r[c.dealer]) : 0, electrician: c.elec >= 0 ? num(r[c.elec]) : 0 }, min: c.min >= 0 ? num(r[c.min]) : 0, opening: c.qty >= 0 && num(r[c.qty]) ? num(r[c.qty]) : uf ? uf.qty : 0, cost: c.cost >= 0 ? num(r[c.cost]) : 0, cat: c.cat >= 0 ? String(r[c.cat] ?? '') : '', barcode: c.bc >= 0 ? String(r[c.bc] ?? '') : '' }); }
  } else {
    const c = { name: pick(h, /name|party|customer|shop|பெயர்/), mobile: pick(h, /mobile|phone|contact/), gstin: pick(h, /gst/), type: pick(h, /type|category/), area: pick(h, /area|route|city|place/), address: pick(h, /address/), limit: pick(h, /limit/), days: pick(h, /days|credit period/), opening: pick(h, /opening|balance|due|outstanding/) };
    for (const r of rows.slice(hi + 1)) { const name = String(r[c.name] ?? '').trim(); if (!name) continue; const t = String(c.type >= 0 ? r[c.type] : '').toLowerCase(); const gst = c.gstin >= 0 ? String(r[c.gstin] ?? '').toUpperCase().trim() : '';
      out.push({ name, mobile: c.mobile >= 0 ? String(r[c.mobile] ?? '').replace(/\.0$/, '') : '', gstin: gst, state_code: gst ? gst.slice(0, 2) : '33', type: Object.keys(CUST_TYPES).find((k) => t.includes(k)) || 'dealer', area: c.area >= 0 ? String(r[c.area] ?? '') : '', address: c.address >= 0 ? String(r[c.address] ?? '') : '', limit: c.limit >= 0 ? num(r[c.limit]) : 0, days: c.days >= 0 ? num(r[c.days]) : 0, opening: c.opening >= 0 ? num(r[c.opening]) : 0 }); }
  }
  return out;
}

// ---------- business history: old hand-written books (hist) + everything entered in the app, month by month ----------
export const HIST_TYPES = { sale: 'Sales (bill)', receipt: 'பணம் வந்தது (customer கொடுத்தது)', purchase: 'Purchase (stock வாங்கினது)', paid: 'Supplier-க்கு கொடுத்தது', expense: 'செலவு', gst: 'GST கட்டினது', capital: 'முதலீடு (நான் போட்ட பணம்)' };
export const HIST_CATS = ['License / registration', 'Auditor', 'Marketing / app', 'Transport', 'Rent', 'Salary', 'Electricity', 'Phone / internet', 'Travel', 'Tea / food', 'Bank charges', 'Other'];
export function history(db) {
  const M = {}; const cat = {}; const party = {}; let first = '';
  const at = (d) => { const m = String(d || '').slice(0, 7); if (!/^\d{4}-\d{2}$/.test(m)) return null; if (!first || m < first) first = m; return (M[m] = M[m] || { sale: 0, purchase: 0, expense: 0, gst: 0, capital: 0 }); };
  const addC = (c, v) => { cat[c] = (cat[c] || 0) + v; };
  for (const h of db.hist || []) { const r = at(h.date); const v = Number(h.amount) || 0; if (!r || !HIST_TYPES[h.type] || !(h.type in r)) continue; r[h.type] += v; // receipts / supplier payments move party balances, not profit
    if (h.type === 'expense') addC(h.cat || 'Other', v); if (h.type === 'sale' && h.party) party[h.party] = (party[h.party] || 0) + v; }
  for (const b of db.bill) { const s = BILL_TYPES[b.type]?.ledger || 0; if (!s) continue; const r = at(b.date); if (!r) continue; const v = s * (Number(b.total) || 0); r.sale += v; const n = b.cust || b.cust_name || 'Cash'; party[n] = (party[n] || 0) + v; }
  for (const p of db.purchase) { const r = at(p.date); if (r) r.purchase += Number(p.total) || 0; }
  for (const x of db.expense) { const r = at(x.date); if (r) { r.expense += Number(x.amount) || 0; addC(x.cat || 'other', Number(x.amount) || 0); } }
  for (const x of db.staffpay || []) { const r = at(x.date); if (r) { r.expense += Number(x.amount) || 0; addC('Salary', Number(x.amount) || 0); } }
  const months = Object.keys(M).sort(); const tot = { sale: 0, purchase: 0, expense: 0, gst: 0, capital: 0 };
  for (const m of months) { const r = M[m]; r.profit = r.sale - r.purchase - r.expense - r.gst; for (const k in tot) tot[k] += r[k]; }
  tot.profit = tot.sale - tot.purchase - tot.expense - tot.gst;
  return { first, months, M, tot, cats: Object.entries(cat).sort((a, b) => b[1] - a[1]), parties: Object.entries(party).sort((a, b) => b[1] - a[1]) };
}
// Excel rows (Date, Type, Category, Party, Amount, Note) → hist entries
export function histRows(rows) {
  if (!rows.length) return [];
  const h = rows[0].map((x) => String(x ?? '').toLowerCase().trim()); const pick = (re) => h.findIndex((x) => re.test(x));
  const c = { date: pick(/date|தேதி/), type: pick(/type|வகை|kind/), cat: pick(/categ|head|purpose/), party: pick(/party|customer|supplier|name|பெயர்/), amount: pick(/amount|total|தொகை|rs|₹/), note: pick(/note|detail|desc|particular/) };
  if (c.date < 0 || c.amount < 0) return [];
  const tmap = (t) => { t = String(t || '').toLowerCase(); return /receipt|received|collection|வந்தது|வரவு/.test(t) ? 'receipt' : /paid to|supplier pay|சப்ளையர்.*கொடு/.test(t) ? 'paid' : /sale|விற்|sold/.test(t) ? 'sale' : /purch|stock|வாங்/.test(t) ? 'purchase' : /gst|tax/.test(t) ? 'gst' : /capital|invest|முதல/.test(t) ? 'capital' : 'expense'; };
  const day = (v) => { if (v instanceof Date) return v.toISOString().slice(0, 10); if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10); const s = String(v || '').trim(); let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/); if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; return ''; };
  const out = [];
  for (const r of rows.slice(1)) { const amount = Number(String(r[c.amount] ?? '').replace(/[₹,\s]/g, '')); const date = day(r[c.date]); if (!date || !(amount > 0)) continue;
    out.push({ date, type: c.type >= 0 ? tmap(r[c.type]) : 'expense', cat: c.cat >= 0 ? String(r[c.cat] ?? '').trim() : '', party: c.party >= 0 ? String(r[c.party] ?? '').trim() : '', amount, note: c.note >= 0 ? String(r[c.note] ?? '').trim() : '' }); }
  return out;
}
// ---------- old entries that are also in the app (the same sale / purchase / expense counted twice) ----------
const nmKey = (s) => { const t = String(s || '').toLowerCase().replace(/th/g, 't').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim(); return t.replace(/\b(sri|shri|electricals?|electronics|stores?|traders?|enterprises?|agency|agencies|super|mart|market|shop|the|and)\b/g, ' ').replace(/\s+/g, '') || t.replace(/\s+/g, ''); };
const lev1 = (a, b) => { if (Math.abs(a.length - b.length) > 1) return false; let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i); };
export function sameName(a, b) { const x = nmKey(a), y = nmKey(b); if (!x || !y) return false; return x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x) || lev1(x, y))); }
const noOf = (s) => (String(s || '').match(/(?:bill|invoice|inv|no)[\s.#:-]*(\d+(?:-[a-z])?)\b/i) || [])[1]?.toLowerCase() || '';
const dayGap = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
// → [{ h: old entry to remove, x: what it repeats, src: 'app' | 'hist', sure }] — nothing is removed here, the owner ticks
export function histDups(db) {
  const hist = (db.hist || []).filter((h) => !h.nodup && Number(h.amount) > 0); const cn = new Map((db.customer || []).map((c) => [c.id, c.name])); const sn = new Map((db.supplier || []).map((c) => [c.id, c.name]));
  const app = [
    ...(db.bill || []).filter((b) => BILL_TYPES[b.type]?.ledger === 1).map((b) => ({ kind: 'bill', type: 'sale', id: b.id, date: b.date, amts: [b.total, b.taxable], party: cn.get(b.cust) || b.cust_name || '', no: b.no || '', manual: noOf(b.note) })),
    ...(db.purchase || []).map((p) => ({ kind: 'purchase', type: 'purchase', id: p.id, date: p.date, amts: [p.total, p.taxable], party: sn.get(p.supplier) || p.sup_name || '', no: p.bill_no || '', manual: String(p.bill_no || '').toLowerCase() })),
    ...(db.expense || []).map((e) => ({ kind: 'expense', type: 'expense', id: e.id, date: e.date, amts: [e.amount], cat: e.cat || '', party: '', note: e.note || '', no: '' })),
    ...(db.staffpay || []).filter((e) => e.kind !== 'recover').map((e) => ({ kind: 'staffpay', type: 'expense', id: e.id, date: e.date, amts: [e.amount], cat: 'Salary', party: e.name || '', no: '' })),
  ].filter((x) => x.date);
  const cand = [];
  for (const h of hist) for (const x of app) {
    if (x.type !== h.type) continue; const amt = Number(h.amount); const amts = x.amts.map(Number).filter((v) => v > 0); if (!amts.length) continue;
    const off = Math.min(...amts.map((v) => Math.abs(v - amt))); const gap = dayGap(h.date, x.date); if (!(gap <= 31)) continue; let score = 0;
    if (h.type === 'expense') {
      if (off > 1) continue; const cat = String(h.cat || '').toLowerCase().split(/[^a-z]+/)[0]; const same = cat && cat !== 'other' && String(x.cat).toLowerCase().startsWith(cat);
      if (same && (gap <= 5 || (cat === 'salary' && h.date.slice(0, 7) === x.date.slice(0, 7)))) score = Math.max(80, 90 - gap); else if (gap <= 2 && amt >= 100) score = 40 - gap;
    } else {
      const nm = sameName(h.party, x.party); const no = noOf(h.note); const sameNo = !!no && !!x.manual && no === x.manual; const otherNo = !!no && !!x.manual && no !== x.manual;
      if (sameNo && nm) score = 100; else if (otherNo) continue; else if (off <= 1 && nm && gap <= 7) score = 95 - gap; else if (off <= amt * 0.03 && nm && gap <= 2) score = 50 - gap; else if (off <= 1 && gap <= 3 && amt >= 100) score = 40 - gap;
    }
    if (score) cand.push({ h, x, src: 'app', score, sure: score >= 80 });
  }
  cand.sort((a, b) => b.score - a.score || b.h.amount - a.h.amount); const usedH = new Set(), usedX = new Set(), out = [];
  for (const c of cand) { const k = c.x.kind + c.x.id; if (usedH.has(c.h.id) || usedX.has(k)) continue; usedH.add(c.h.id); usedX.add(k); out.push(c); }
  // the same old entry twice in the old books
  const seen = new Map();
  for (const h of hist) { if (usedH.has(h.id)) continue; const pk = nmKey(h.party); const k = [h.date, h.type, h.amount, pk, h.cat || ''].join('|'); const o = seen.get(k);
    if (!o) { seen.set(k, h); continue; } const a = noOf(o.note), b = noOf(h.note); const n1 = String(o.note || '').trim(), n2 = String(h.note || '').trim(); if (n1 === n2 || (a && a === b) || (pk && !(a && b) && h.type !== 'expense')) out.push({ h, x: o, src: 'hist', score: n1 === n2 ? 85 : 45, sure: n1 === n2 }); }
  return out.sort((a, b) => b.sure - a.sure || String(b.h.date).localeCompare(String(a.h.date)));
}
// ---------- 💡 what the numbers say: short, only from the owner's own data ----------
export function bizIdeas(db, H = history(db), { t = today(), stockValue = 0 } = {}) {
  const out = []; const now = t.slice(0, 7); const f = fmt; const full = H.months.filter((m) => m < now); const last = full.slice(-3), prev = full.slice(-6, -3); if (last.length < 2) return out;
  const avg = (ms, k) => ms.reduce((a, m) => a + H.M[m][k], 0) / (ms.length || 1); const s3 = avg(last, 'sale'), e3 = avg(last, 'expense') + avg(last, 'gst');
  if (e3 > 0 && s3 > 0) out.push({ icon: '⚖️', k: 'fixed', text: `கடைசி ${last.length} மாச சராசரி: sales ₹${f(s3)}, நடத்துற செலவு ₹${f(e3)}. Sales-ல ஒவ்வொரு ₹100-க்கும் ₹${Math.round((e3 / s3) * 100)} செலவுக்கே போகுது (stock விலை இல்லாம).` });
  if (prev.length === 3) { const p3 = avg(prev, 'sale'); const g = p3 ? Math.round(((s3 - p3) / p3) * 100) : 0; if (Math.abs(g) >= 10) out.push({ icon: g > 0 ? '📈' : '📉', k: 'trend', text: g > 0 ? `Sales முந்தின 3 மாசத்தை விட ${g}% கூடியிருக்கு.` : `Sales முந்தின 3 மாசத்தை விட ${-g}% குறைஞ்சிருக்கு.` }); }
  const from = last[0] + '-01'; const cat = {}; for (const h of db.hist || []) if (h.type === 'expense' && h.date >= from) cat[h.cat || 'Other'] = (cat[h.cat || 'Other'] || 0) + Number(h.amount); for (const x of db.expense || []) if (x.date >= from) cat[x.cat || 'Other'] = (cat[x.cat || 'Other'] || 0) + (Number(x.amount) || 0); for (const x of db.staffpay || []) if (x.date >= from) cat.Salary = (cat.Salary || 0) + (Number(x.amount) || 0);
  const tot = Object.values(cat).reduce((a, v) => a + v, 0); const top = Object.entries(cat).filter(([c]) => !/^other$/i.test(c)).sort((a, b) => b[1] - a[1])[0]; if (top && tot && top[1] / tot >= 0.3) out.push({ icon: '💸', k: 'topcost', text: `செலவுல பெருசு: ${top[0]} — ₹${f(top[1])}, சமீபத்திய செலவுல ${Math.round((top[1] / tot) * 100)}%.` });
  // customers who bought at least twice and then stopped
  const cn = new Map((db.customer || []).map((c) => [c.id, c.name])); const P = new Map(); const add = (n, d, v) => { const k = nmKey(n); if (!k || n === 'Cash') return; const o = P.get(k) || { n, days: new Set(), last: '', v: 0, recent: 0 }; o.days.add(d); if (d > o.last) o.last = d; o.v += v; if (dayGap(t, d) <= 180) o.recent += v; P.set(k, o); };
  for (const h of db.hist || []) if (h.type === 'sale' && h.party) add(h.party, h.date, Number(h.amount)); for (const b of db.bill || []) if (BILL_TYPES[b.type]?.ledger === 1) add(cn.get(b.cust) || b.cust_name || '', b.date, Number(b.total) || 0);
  const all = [...P.values()]; const quiet = all.filter((o) => o.days.size >= 2 && dayGap(t, o.last) > 45).sort((a, b) => b.v - a.v).slice(0, 4);
  if (quiet.length) out.push({ icon: '📞', k: 'quiet', text: `45 நாளுக்கு மேல வாங்காத பழைய customers: ${quiet.map((o) => o.n).join(', ')}. ஒரு call பண்ணி பார்க்கலாம்.` });
  const rec = all.reduce((a, o) => a + o.recent, 0); const big = all.sort((a, b) => b.recent - a.recent)[0]; if (rec > 0 && big && big.recent / rec >= 0.2) out.push({ icon: '🎯', k: 'big', text: `6 மாச sales-ல ${Math.round((big.recent / rec) * 100)}% ${big.n} ஒருத்தர் கிட்ட இருந்து தான். அவரை தக்க வெச்சுக்கணும், மத்த customers-ஐயும் கூட்டணும்.` });
  if (stockValue > 0 && s3 > 0 && stockValue / s3 >= 2) out.push({ icon: '📦', k: 'stock', text: `Stock-ல ₹${f(stockValue)} முடங்கியிருக்கு — ${(stockValue / s3).toFixed(1)} மாச sales அளவு. ஓடாத item-ஐ முதல்ல வித்துட்டு புதுசு வாங்கலாம்.` });
  const due = Object.values(customerBalances(db)).filter((v) => v > 0).reduce((a, v) => a + v, 0); if (due > 0 && s3 > 0 && due / s3 >= 1) out.push({ icon: '💰', k: 'due', text: `வர வேண்டியது ₹${f(due)} — ஒரு மாச sales-ஐ விட அதிகம். Collection-ஐ முதல்ல பாருங்க.` });
  return out;
}
