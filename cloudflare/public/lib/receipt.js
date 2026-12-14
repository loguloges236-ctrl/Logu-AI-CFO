// Turn OCR text from a bill / receipt / handwritten note into entries (runs on device)
import { parseChatEntry, guessCategory } from './text.js';
import { parseDate } from './statement.js';

const AMT = /(?:₹|rs\.?|inr|qar|qr)?\s*([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/gi;
const TOTAL = /(grand\s*total|net\s*(amount|total|payable)|total\s*(amount|due|payable)?|amount\s*(paid|due|payable)|balance\s*due|மொத்தம்|தொகை)/i;
const num = (s) => parseFloat(String(s).replace(/,/g, ''));

export function parseReceipt(text) {
  const lines = String(text || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  let amount = null;
  for (const l of [...lines].reverse()) {           // totals are usually near the bottom
    if (!TOTAL.test(l) || /sub\s*total/i.test(l)) continue;
    const ns = [...l.matchAll(AMT)].map((m) => num(m[1])).filter((n) => n > 0 && n < 1e8);
    if (ns.length) { amount = Math.max(...ns); break; }
  }
  if (amount === null) {
    const all = lines.flatMap((l) => [...l.matchAll(AMT)].filter((m) => /\.\d{2}$/.test(m[1])).map((m) => num(m[1])));
    if (all.length) amount = Math.max(...all);
  }
  let date = null;
  for (const l of lines) { const m = l.match(/(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}[-\s][A-Za-z]{3}[a-z]*[-\s,]*\d{2,4})/); if (m) { date = parseDate(m[1]); if (date) break; } }
  const merchant = (lines.find((l) => /[A-Za-z஀-௿]{3,}/.test(l) && !/^(tax|gst|invoice|bill|receipt|cash)\b/i.test(l)) || '').slice(0, 60);
  const currency = /\b(qar|qr)\b/i.test(text) ? 'QAR' : 'INR';
  return { amount, date, merchant, currency, category: guessCategory(String(text).toLowerCase()) };
}

// Handwritten list: each line with an amount becomes one entry ("petrol 200", "sales 25000", "பால் 50")
export function parseNoteLines(text) {
  return String(text || '').split(/\n+/).map((l) => l.replace(/[|_]/g, ' ').trim()).filter((l) => /\d/.test(l) && /[A-Za-z஀-௿]/.test(l))
    .map((l) => { const e = parseChatEntry(l); return e && e.amount > 0 ? { ...e, line: l } : null; }).filter(Boolean);
}
