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
export function landedCost(lines, charges = [], { alloc = 'value', itc = true } = {}) {
  const extra = charges.reduce((s, c) => s + (Number(c.amt) || 0), 0);
  const base = lines.map((l) => ({ ...l, value: (Number(l.qty) || 0) * (Number(l.rate) || 0) }));
  const totVal = base.reduce((s, l) => s + l.value, 0); const totQty = base.reduce((s, l) => s + (Number(l.qty) || 0), 0);
  return base.map((l) => {
    const q = Number(l.qty) || 0; if (!q) return { ...l, landed: 0 };
    const share = alloc === 'qty' ? (totQty ? extra * q / totQty : 0) : (totVal ? extra * l.value / totVal : 0);
    const gstPart = itc ? 0 : l.value * (Number(l.gst) || 0) / 100;
    return { ...l, share: r2(share), landed: r2((l.value + share + gstPart) / q) };
  });
}
// moving average cost after a purchase
export const avgCost = (oldQty, oldCost, inQty, inCost) => { const q = Math.max(0, oldQty) + inQty; return q > 0 ? r2((Math.max(0, oldQty) * (oldCost || inCost) + inQty * inCost) / q) : inCost; };
export const profitPct = (profit, sale, cost, mode = 'margin') => (mode === 'markup' ? (cost > 0 ? r2(profit / cost * 100) : 0) : sale > 0 ? r2(profit / sale * 100) : 0);
export function billProfit(bill, costs, mode = 'margin') {
  const inter = !!bill.inter; let sale = 0; let cost = 0; let missing = 0;
  for (const l of bill.lines || []) {
    const c = lineCalc(bill.gst_bill === false ? { ...l, gst: 0 } : l, inter, !!bill.inclusive);
    sale += c.taxable; const lc = costs[l.item];
    if (lc > 0) cost += lc * (Number(l.qty) || 0); else missing++;
  }
  const sign = bill.type === 'return' ? -1 : 1; const profit = r2(sign * (sale - cost));
  return { sale: r2(sign * sale), cost: r2(sign * cost), profit, pct: profitPct(sale - cost, sale, cost, mode), missing };
}

// ---------- ledgers ----------
export function stockOf(db) {
  const q = {}; for (const it of db.item) q[it.id] = Number(it.opening) || 0;
  for (const m of db.stockmove) q[m.item] = (q[m.item] || 0) + (Number(m.qty) || 0);
  for (const b of db.bill) { const s = BILL_TYPES[b.type]?.stock || 0; if (!s) continue; for (const l of b.lines || []) if (l.item) q[l.item] = (q[l.item] || 0) + s * (Number(l.qty) || 0); }
  return q;
}
export function customerBalances(db) {
  const bal = {}; for (const c of db.customer) bal[c.id] = Number(c.opening) || 0;
  for (const b of db.bill) { const s = BILL_TYPES[b.type]?.ledger || 0; if (s && b.cust) bal[b.cust] = (bal[b.cust] || 0) + s * (Number(b.total) || 0); }
  for (const p of db.payment) if (p.cust && p.dir !== 'out') bal[p.cust] = (bal[p.cust] || 0) - (Number(p.amount) || 0);
  return bal;
}
export function ledger(db, custId) {
  const c = db.customer.find((x) => x.id === custId); const rows = [];
  if (c && Number(c.opening)) rows.push({ date: '', what: 'Opening balance', dr: Number(c.opening), cr: 0 });
  for (const b of db.bill) { const s = BILL_TYPES[b.type]?.ledger || 0; if (s && b.cust === custId) rows.push({ date: b.date, what: `${BILL_TYPES[b.type].ta} ${b.no}`, dr: s > 0 ? b.total : 0, cr: s < 0 ? b.total : 0, ref: b.id }); }
  for (const p of db.payment) if (p.cust === custId && p.dir !== 'out') rows.push({ date: p.date, what: `Payment ${p.no || ''} (${p.mode || 'cash'})`, dr: 0, cr: Number(p.amount) || 0, ref: p.id });
  rows.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  let run = 0; for (const r of rows) { run += r.dr - r.cr; r.bal = r2(run); }
  return rows;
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
    const p = (bs) => bs.reduce((a, b) => { const x = billProfit(b, costs, mode); return { sale: a.sale + x.sale, profit: a.profit + x.profit }; }, { sale: 0, profit: 0 });
    const pt = p(todays); const pm = p(month.concat(db.bill.filter((b) => b.type === 'return' && b.date.slice(0, 7) === t.slice(0, 7))));
    d.today_profit = r2(pt.profit); d.month_profit = r2(pm.profit); d.month_pct = pm.sale ? r2(pm.profit / pm.sale * 100) : 0;
    d.stock_value = r2(db.item.reduce((s, i) => s + Math.max(0, stock[i.id] || 0) * (costs[i.id] || 0), 0));
  }
  return d;
}
