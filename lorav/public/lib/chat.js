// Lorav chat (Tamil / Tanglish, rule based — runs on the phone, nothing leaves it)
import * as B from './biz.js';
import { seesMoney } from './roles.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9஀-௿.]+/g, ' ').trim();
const words = (s) => norm(s).split(' ').filter(Boolean);
// best match by shared words (wattage like "9w" counts a lot)
export function findBest(list, text, key = 'name') {
  const tw = words(text); let best = null; let score = 0;
  for (const x of list) {
    const nw = words(x[key]); let s = 0;
    for (const w of nw) if (tw.includes(w)) s += /\d/.test(w) ? 3 : w.length >= 3 ? 2 : 0.5;
    if (norm(text).includes(norm(x[key]))) s += 5;
    if (s > score) { score = s; best = x; }
  }
  return score >= 2 ? best : null;
}
const NUM = /([0-9]+(?:\.[0-9]+)?)/;
// "Abinaya Traders 9W bulb 50, 20W tube 10 bill"
export function parseBillDraft(text, db) {
  const cust = findBest(db.customer, text); let rest = text;
  if (cust) for (const w of words(cust.name)) rest = rest.replace(new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '') + '\\b', 'i'), ' ');
  rest = rest.replace(/\b(bill|podu|போடு|pannu|பண்ணு|invoice|cash|estimate|quotation)\b/gi, ' ');
  const lines = [];
  for (const part of rest.split(/,|\n| and | அப்புறம் /i)) {
    if (!part.trim()) continue;
    const item = findBest(db.item, part); if (!item) continue;
    let p = part; for (const w of words(item.name)) p = p.replace(new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '') + '\\b', 'i'), ' ');
    const q = NUM.exec(p.replace(/\b\d+\s*w\b/gi, ' ')); const rate = /@\s*([0-9]+(?:\.[0-9]+)?)/.exec(part);
    lines.push({ item: item.id, name: item.name, hsn: item.hsn || '', unit: item.unit || 'pcs', qty: q ? Number(q[1]) : 1, rate: rate ? Number(rate[1]) : B.rateFor(item, cust?.type), gst: Number(item.gst ?? 18), disc: 0 });
  }
  return { cust, lines, type: /\bestimate|quotation\b/i.test(text) ? 'estimate' : /\bcash\b/i.test(text) ? 'cash' : 'invoice' };
}
export function reply(text, db, { roles, costs, mode }) {
  const s = norm(text); const fin = seesMoney(roles); const f = B.fmt;
  const stock = B.stockOf(db); const bal = B.customerBalances(db); const t = B.today();
  if (/^(help|உதவி|hi|hello|vanakkam|வணக்கம்)\b/.test(s)) return { text: 'இப்படி type பண்ணுங்க:\n• "Abinaya Traders 9W bulb 50, 20W tube 10 bill"\n• "Abinaya 5000 cash vanthathu"\n• "innaikku sales evlo"\n• "Abinaya evlo tharanum"\n• "9W bulb stock evlo"\n• "low stock"\n• "yaarkitta collect pannanum"' + (fin ? '\n• "intha maasam profit"\n• "entha item adhigam profit"' : '') };
  if (/\b(bill|invoice|estimate|quotation)\b/.test(s) && db.item.length) { const d = parseBillDraft(text, db); if (d.lines.length) return { draft: d }; }
  const pay = /([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:rs|ரூ)?\s*(cash|upi|gpay|phonepe|cheque|bank|neft)?\s*(vanthathu|vandhathu|வந்தது|received|kuduthanga|குடுத்தாங்க|kattinanga|கட்டினாங்க|collect)/i.exec(text);
  if (pay) { const cust = findBest(db.customer, text); if (cust) return { payment: { cust, amount: Number(pay[1].replace(/,/g, '')), mode: (pay[2] || 'cash').toLowerCase().replace(/gpay|phonepe/, 'upi') } }; }
  const ask = /(evlo|evvalo|எவ்வளவு|எவ்ளோ|how much|\?|enna|sollu|kaattu|list)/.test(s);
  if (/(low stock|stock kammi|kuraivu|reorder|order pannanum)/.test(s)) { const low = db.item.filter((i) => Number(i.min) > 0 && (stock[i.id] || 0) <= Number(i.min)); return { text: low.length ? '⚠️ Low stock:\n' + low.map((i) => `• ${i.name}: ${f(stock[i.id] || 0)} (min ${i.min})`).join('\n') : 'எல்லா item-உம் போதுமான அளவு இருக்கு ✅' }; }
  if (/stock/.test(s)) { const it = findBest(db.item, text); if (it) return { text: `${it.name}: ${f(stock[it.id] || 0)} ${it.unit || 'pcs'}` }; }
  if (/(tharanum|தரணும்|baaki|பாக்கி|balance|due|outstanding)/.test(s)) { const c = findBest(db.customer, text); if (c) { const dues = B.billDues(db, c.id); return { text: `${c.name}: ₹${f(bal[c.id] || 0)} தரணும்${dues.length ? '\n' + dues.map((d) => `• ${d.no} (${d.date}, ${B.ageDays(d.date)} நாள்) ₹${f(d.due)}`).join('\n') : ''}` }; } }
  if (/(collect|vasool|வசூல்|yaar|யார்)/.test(s)) { const top = db.customer.map((c) => ({ c, d: bal[c.id] || 0 })).filter((x) => x.d > 0).sort((a, b) => b.d - a.d).slice(0, 8); return { text: top.length ? 'Collect பண்ண வேண்டியது:\n' + top.map((x) => `• ${x.c.name}: ₹${f(x.d)}`).join('\n') : 'யாரும் பாக்கி இல்லை ✅' }; }
  if (/(profit|லாபம்|labam|margin)/.test(s)) {
    if (!fin) return { text: 'Profit பார்க்க உங்களுக்கு access இல்லை.' };
    if (/(item|entha|எந்த)/.test(s)) { const by = {}; for (const b of db.bill) if (B.BILL_TYPES[b.type]?.ledger === 1) for (const l of b.lines || []) { const c = B.lineCalc(l, b.inter); const cost = (costs[l.item] || 0) * l.qty; const k = l.name; by[k] = by[k] || { sale: 0, profit: 0 }; by[k].sale += c.taxable; by[k].profit += c.taxable - cost; } const top = Object.entries(by).sort((a, b) => b[1].profit - a[1].profit).slice(0, 8); return { text: top.map(([k, v]) => `• ${k}: ₹${f(v.profit)} (${v.sale ? Math.round(v.profit / v.sale * 100) : 0}%)`).join('\n') || 'இன்னும் sale இல்லை' }; }
    const d = B.dashboard(db, costs, { fin: true, mode }); return { text: `இன்னைக்கு profit ₹${f(d.today_profit)}\nஇந்த மாசம் ₹${f(d.month_profit)} (${d.month_pct}%) • sale ₹${f(d.month_sales)}` };
  }
  if (/(sales|sale|விற்பனை|vithathu|vyabaram|வியாபாரம்)/.test(s) || (/(innaikku|today|இன்னைக்கு)/.test(s) && ask)) { const d = B.dashboard(db, costs, { fin, mode }); return { text: `இன்னைக்கு: ${d.today_bills} bill • ₹${f(d.today_sales)} sale • ₹${f(d.today_coll)} collection\nஇந்த மாசம் sale ₹${f(d.month_sales)}${fin ? ` • profit ₹${f(d.month_profit)}` : ''}` }; }
  if (ask) { const c = findBest(db.customer, text); if (c) return { text: `${c.name}: ₹${f(bal[c.id] || 0)} தரணும்` }; const it = findBest(db.item, text); if (it) return { text: `${it.name}: stock ${f(stock[it.id] || 0)}${fin && costs[it.id] ? ` • landed cost ₹${f(costs[it.id], 2)}` : ''}` }; }
  return { text: 'புரியல 🙏 "help" type பண்ணுங்க.' };
}
