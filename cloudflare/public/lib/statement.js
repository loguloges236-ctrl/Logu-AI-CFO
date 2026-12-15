// Bank statement parsing on the device (CSV / Excel rows, or PDF text lines). Nothing is uploaded in plain text.
import { guessCategory } from './text.js';

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

// Day-first dates (India / Qatar banks), ISO dates and Excel serial numbers
export function parseDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) { const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000); return d.toISOString().slice(0, 10); }
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})\b/);
  if (m) { let y = +m[3]; if (y < 100) y += 2000; const d = +m[1]; const mo = +m[2]; if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${pad(mo)}-${pad(d)}`; }
  m = s.match(/^(\d{1,2})[-/. ]?([A-Za-z]{3,4})[a-z]*[-/. ,]*(\d{2,4})\b/);
  if (m && MON[m[2].toLowerCase()]) { let y = +m[3]; if (y < 100) y += 2000; return `${y}-${pad(MON[m[2].toLowerCase()])}-${pad(m[1])}`; }
  return null;
}
export function parseAmount(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  let s = String(v).trim(); if (!s || s === '-') return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /\bdr\b/i.test(s);
  s = s.replace(/[^0-9.]/g, ''); if (!s || isNaN(+s)) return null;
  return neg ? -Number(s) : Number(s);
}

const H = {
  date: /^(txn|tran|transaction|value|posting|book)?\s*\.?\s*date$|^date$/i,
  desc: /(narration|description|particulars|details|remarks|transaction details|merchant)/i,
  debit: /(withdrawal|debit|dr\b|paid out|money out)/i,
  credit: /(deposit|credit|cr\b|paid in|money in)/i,
  amount: /^(amount|txn amount|transaction amount)/i,
  type: /^(type|dr\/cr|cr\/dr|debit\/credit)$/i,
  balance: /balance/i,
};

// rows: 2D array (from CSV/XLSX). Returns [{date, desc, amount, kind}]
export function parseStatementRows(rows) {
  let hi = -1; let col = null;
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const r = (rows[i] || []).map((c) => String(c ?? '').trim());
    const find = (re, skip = []) => r.findIndex((c, j) => c && re.test(c) && !skip.includes(j));
    const date = r.findIndex((c) => H.date.test(c) || /date/i.test(c));
    if (date < 0) continue;
    const bal = find(H.balance);
    const c = { date, desc: find(H.desc), debit: find(H.debit, [bal]), credit: find(H.credit, [bal]), amount: find(H.amount), type: find(H.type), balance: bal };
    if (c.debit >= 0 || c.credit >= 0 || c.amount >= 0) { hi = i; col = c; break; }
  }
  if (!col) return [];
  const out = []; out.headText = rows.slice(0, hi).map((r) => (r || []).join(' ')).join('\n');
  for (const r of rows.slice(hi + 1)) {
    if (!r) continue;
    const date = parseDate(r[col.date]); if (!date) continue;
    const desc = col.desc >= 0 ? String(r[col.desc] ?? '').trim() : r.filter((x, j) => j !== col.date && typeof x === 'string').join(' ').trim();
    let amount = null; let kind = null;
    const dr = col.debit >= 0 ? parseAmount(r[col.debit]) : null;
    const cr = col.credit >= 0 ? parseAmount(r[col.credit]) : null;
    if (dr) { amount = Math.abs(dr); kind = 'out'; } else if (cr) { amount = Math.abs(cr); kind = 'in'; }
    else if (col.amount >= 0) {
      const a = parseAmount(r[col.amount]); if (!a) continue;
      const t = col.type >= 0 ? String(r[col.type] ?? '').toLowerCase() : '';
      amount = Math.abs(a); kind = /cr|credit|dep/.test(t) ? 'in' : /dr|debit|wd/.test(t) ? 'out' : a < 0 ? 'out' : 'in';
    }
    if (!amount) continue;
    const bal = col.balance >= 0 ? parseAmount(r[col.balance]) : null;
    out.push({ date, desc: desc.slice(0, 120), amount: Math.round(amount * 100) / 100, kind, bal });
  }
  return out;
}

// PDF statements: each text line → date + amounts; debit/credit worked out from the running balance change
const NUM = /-?\d{1,3}(?:,\d{2,3})*(?:\.\d{2})|-?\d+\.\d{2}/g;
export function parsePdfLines(lines) {
  const out = []; let prevBal = null;
  for (const raw of lines) {
    const line = raw.replace(/\s+/g, ' ').trim(); if (!line) continue;
    const nums = (line.match(NUM) || []).map((x) => parseAmount(x));
    if (/opening balance|balance b\/f|brought forward/i.test(line) && nums.length) { prevBal = nums[nums.length - 1]; continue; }
    const date = parseDate(line); if (!date) continue;
    if (nums.length < 2) continue;
    let bal = nums[nums.length - 1]; if (/\d\s*\(?\s*dr\b\)?\s*$/i.test(line) && bal > 0) bal = -bal;
    const amt = Math.abs(nums[nums.length - 2]);
    let kind = null;
    if (prevBal !== null) { const d = Math.round((bal - prevBal) * 100) / 100; if (Math.abs(Math.abs(d) - amt) < 0.02) kind = d < 0 ? 'out' : 'in'; }
    if (!kind) kind = /\b(cr|credit|deposit|salary|refund)\b/i.test(line) ? 'in' : 'out';
    prevBal = bal;
    const desc = line.replace(/^\S+\s+/, '').replace(NUM, '').replace(/\s+/g, ' ').trim();
    if (amt > 0) out.push({ date, desc: desc.replace(/\b(dr|cr)\b\.?$/i, '').trim().slice(0, 120), amount: amt, kind, bal });
  }
  return out;
}

export function toTxns(parsed, { area = 'personal', currency = 'INR' } = {}) {
  return parsed.map((p) => ({ date: p.date, area, kind: p.kind, amount: p.amount, currency, category: guessCategory(p.desc.toLowerCase()), note: p.desc }));
}

// ---------- which account is this statement, and what is its closing balance ----------
const ACCNO = /(?:a\/?c|acct|account)\s*(?:no|number|num|#)?\s*\.?\s*[:\-]?\s*([X*x•\d][X*x•\d\s-]{3,24}\d{4})\b/i;
export function accountInfo(headText) {
  const t = String(headText || '');
  let last4 = '';
  const m = ACCNO.exec(t) || /\b[X*x•]{2,}\s*-?\s*(\d{4})\b/.exec(t);
  if (m) last4 = m[1].replace(/\D/g, '').slice(-4);
  const type = /\bNRO\b/i.test(t) ? 'NRO' : /\bNRE\b/i.test(t) ? 'NRE' : /\b(current\s*(a\/?c|account|acct)|CA\s*-|ca\s+account|\bCC\s*a\/c|overdraft|\bOD\b)/i.test(t) ? 'Current' : /\bsavings?\b|\bSB\s*a\/?c\b/i.test(t) ? 'Savings' : /\bcurrent\b/i.test(t) ? 'Current' : '';
  const bank = (/\b(HDFC|ICICI|SBI|State Bank of India|Axis|Kotak|IndusInd|Federal|Canara|Indian Overseas|Indian Bank|Bank of Baroda|Punjab National|Union Bank|IDFC|Yes Bank|South Indian|Karur Vysya|City Union|Tamilnad Mercantile|KVB|TMB|CUB|IOB|BOB|PNB)\b/i.exec(t) || [])[1] || '';
  let closing = null; const cm = /closing\s*(?:available\s*)?balance[^0-9\-]{0,25}(-?[\d,]+\.\d{2})\s*(dr|cr)?/i.exec(t);
  if (cm) { closing = parseAmount(cm[1]); if (/dr/i.test(cm[2] || '') && closing > 0) closing = -closing; }
  return { last4, type, bank: bank.toUpperCase().replace('STATE BANK OF INDIA', 'SBI'), closing };
}
// closing balance = balance on the newest row (statements may be newest-first or oldest-first)
export function closingFromRows(rows) {
  const b = rows.filter((r) => r.bal !== null && r.bal !== undefined && !isNaN(r.bal)); if (!b.length) return null;
  const asc = b[0].date <= b[b.length - 1].date;
  const last = asc ? b[b.length - 1] : b[0];
  return { balance: last.bal, date: last.date };
}
// one PDF may hold several accounts: split the text lines where a new account number starts
export function splitByAccount(lines) {
  const parts = []; let cur = { head: [], lines: [], last4: '' };
  for (const l of lines) {
    const m = ACCNO.exec(l); const l4 = m ? m[1].replace(/\D/g, '').slice(-4) : '';
    if (l4 && cur.last4 && l4 !== cur.last4 && cur.lines.some((x) => parseDate(x))) { parts.push(cur); cur = { head: [], lines: [], last4: '' }; }
    if (l4 && !cur.last4) cur.last4 = l4;
    if (!cur.lines.some((x) => parseDate(x)) && !parseDate(l)) cur.head.push(l);
    cur.lines.push(l);
  }
  parts.push(cur);
  return parts.filter((p) => p.lines.length);
}
