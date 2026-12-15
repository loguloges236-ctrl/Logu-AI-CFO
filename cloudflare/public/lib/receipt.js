// Turn OCR text from a bill / receipt / handwritten note into entries (runs on device)
import { parseChatEntry, guessCategory } from './text.js';
import { parseDate } from './statement.js';

const AMT = /(?:₹|rs\.?|inr|qar|qr)?\s*([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/gi;
const TOTAL = /(grand\s*total|net\s*(amount|total|payable)|total\s*(amount|due|payable)?|amount\s*(paid|due|payable)|balance\s*due|மொத்தம்|தொகை)/i;
const num = (s) => parseFloat(String(s).replace(/,/g, ''));

// fix common OCR slips inside numbers: O→0, l/I/|→1, S→5, B→8 (only when touching digits)
export function fixDigits(t) {
  return String(t || '').replace(/(?<=[0-9.,])[Oo]|[Oo](?=[0-9.,][0-9])/g, '0').replace(/(?<=[0-9.,])[lI|]|[lI|](?=[0-9.,][0-9])/g, '1')
    .replace(/(?<=[0-9][.,]?)S(?=[0-9])/g, '5').replace(/(?<=[0-9])B(?=[0-9])/g, '8').replace(/(\d)\s*[.,]\s*(\d{2})\b(?!\d)/g, '$1.$2');
}
const NOT_MONEY = /(qty|quantity|items?\b|nos\b|pcs|count|gstin|gst\s*no|phone|ph[.:]|mob|tel|bill\s*no|invoice\s*no|inv\s*no|a\/c|card\s*no|token|table|order\s*no)/i;
const PAY_LINES = /(cash|change|tendered|paid\s*by|card\s*(paid)?|upi\s*paid|round\s*off|discount|saving|you\s*saved|balance\s*(points|pts))/i;
const money = (l) => [...l.matchAll(AMT)].map((m) => m[1]).filter((v) => !/^\d{6,}$/.test(v.replace(/,/g, '')) || /\./.test(v)).map(num).filter((n) => n > 0 && n < 1e8);

export function parseReceipt(text) {
  text = fixDigits(text);
  const lines = String(text || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  let amount = null;
  for (let i = lines.length - 1; i >= 0 && amount === null; i--) {   // totals are usually near the bottom
    const l = lines[i];
    if (!TOTAL.test(l) || /sub\s*-?\s*total/i.test(l) || NOT_MONEY.test(l)) continue;
    let ns = money(l.replace(/\d{1,2}(\.\d+)?\s*%/g, ''));
    if (!ns.length && lines[i + 1] && !TOTAL.test(lines[i + 1])) ns = money(lines[i + 1]); // number printed on the next line
    if (ns.length) amount = ns[ns.length - 1];                          // rightmost number on the total line
  }
  if (amount === null) {
    const all = lines.filter((l) => !NOT_MONEY.test(l) && !PAY_LINES.test(l)).flatMap((l) => money(l.replace(/\d{1,2}(\.\d+)?\s*%/g, '')).filter((n, _, a) => a.length && /\.\d{2}\b/.test(l)));
    if (all.length) amount = Math.max(...all);
  }
  let date = null;
  for (const l of lines) { const m = l.match(/(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}[-\s][A-Za-z]{3}[a-z]*[-\s,]*\d{2,4})/); if (m) { date = parseDate(m[1]); if (date) break; } }
  if (date) { const y = +date.slice(0, 4), now = new Date().getFullYear(); if (y > now + 1 || y < now - 5) date = y % 100 === now % 100 || String(y).slice(2) === String(now).slice(2) ? now + date.slice(4) : null; }
  const merchant = (lines.slice(0, 6).find((l) => /[A-Za-z஀-௿]{3,}/.test(l) && !TOTAL.test(l) && !NOT_MONEY.test(l) && !/^(tax|gst|invoice|bill|receipt|cash|welcome|date|tel|ph)\b/i.test(l)) || '').replace(/\s+[A-Za-z]{1,3}$/, '').slice(0, 60);
  const currency = /\b(qar|qr)\b/i.test(text) ? 'QAR' : 'INR';
  return { amount, date, merchant, currency, category: guessCategory(String(text).toLowerCase()) };
}

// Handwritten list: each line with an amount becomes one entry ("petrol 200", "sales 25000", "பால் 50")
export function parseNoteLines(text) {
  return fixDigits(text).split(/\n+/).map((l) => l.replace(/[|_]/g, ' ').trim()).filter((l) => /\d/.test(l) && /[A-Za-z஀-௿]/.test(l))
    .map((l) => { const e = parseChatEntry(l); return e && e.amount > 0 ? { ...e, line: l } : null; }).filter(Boolean);
}
