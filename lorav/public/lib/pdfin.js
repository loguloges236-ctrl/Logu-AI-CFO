// PDF → tables / invoices / reconciliation. Pure functions (tested in node); the PDF itself is read on the phone.
import { parseDate, parseAmount } from './statement.js';

// lines: [[{x, w, s}]] (one array per text line, any order inside). Joins close pieces into cells.
export function toCells(line, gap = 4) {
  const its = [...line].filter((t) => String(t.s).trim()).sort((a, b) => a.x - b.x); const out = [];
  for (const t of its) { const last = out[out.length - 1]; const w = Number(t.w) || String(t.s).length * 4.5;
    if (last && t.x - last.end <= gap) { last.s += (t.x - last.end > 1 ? ' ' : '') + t.s; last.end = Math.max(last.end, t.x + w); }
    else out.push({ x: t.x, end: t.x + w, s: String(t.s) }); }
  return out.map((c) => ({ ...c, s: c.s.replace(/\s+/g, ' ').trim() }));
}
export const lineText = (line) => toCells(line).map((c) => c.s).join('  ');

// Find the header row (by regex) and put each later cell under the nearest header column.
// Returns a 2D array [header, ...rows] like a spreadsheet, or [] if no header.
export function pdfTable(lines, headerRe) {
  const cl = lines.map((l) => toCells(l)); const hi = cl.findIndex((r) => r.filter((c) => headerRe.test(c.s)).length && r.length >= 2);
  if (hi < 0) return [];
  const head = cl[hi]; const mid = head.map((c) => (c.x + c.end) / 2);
  const col = (c) => { const m = (c.x + c.end) / 2; let best = 0; let bd = Infinity;
    head.forEach((h, j) => { const inside = c.x < h.end + 2 && c.end > h.x - 2; const d = inside ? 0 : Math.abs(m - mid[j]); if (d < bd) { bd = d; best = j; } }); return best; };
  const rows = [head.map((c) => c.s)];
  for (const r of cl.slice(hi + 1)) { const row = head.map(() => ''); for (const c of r) { const j = col(c); row[j] = (row[j] ? row[j] + ' ' : '') + c.s; } rows.push(row); }
  return rows;
}

const GSTIN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/g;
const num = (v) => { const a = parseAmount(String(v ?? '').replace(/[₹]|rs\.?/gi, '')); return a === null ? null : Math.abs(a); };
const H = {
  name: /description|particulars|item|product|goods|material|^name$/i,
  hsn: /hsn|sac/i,
  qty: /^qty|quantity|^qnty|nos\.?$/i,
  gst: /gst\s*%|tax\s*%|gst\s*rate|rate\s*of\s*tax|^gst$|igst\s*%|^tax$|%/i,
  rate: /rate|price|mrp/i,
  disc: /disc/i,
  amt: /taxable|amount|value|total/i,
  unit: /^unit$|^uom$|^per$/i,
};
const HEAD = /description|particulars|item|product|goods/i;
const STOP = /^(sub\s*-?\s*total|total|grand total|taxable value|cgst|sgst|igst|round|net amount|amount in words|bank|declaration|terms)/i;

// Supplier / sales invoice PDF → { gstins, party_gstin, bill_no, date, party, total, lines:[{name,hsn,qty,unit,rate,gst,disc,amount}] }
export function parseInvoice(lines, { own_gstin = '' } = {}) {
  const text = lines.map(lineText); const all = text.join('\n'); const up = all.toUpperCase();
  const gstins = [...new Set(up.match(GSTIN) || [])]; const own = String(own_gstin || '').toUpperCase().trim();
  const party_gstin = gstins.find((g) => g !== own) || '';
  const bn = /(?:invoice|inv|bill)\.?\s*(?:no|number|#)\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/\-]{0,24})/i.exec(all);
  let date = null; const dm = /(?:invoice\s*|bill\s*)?date[d]?\s*[:\-]?\s*([0-9]{1,4}[\/\-. ][0-9A-Za-z]{1,9}[\/\-. ,]+[0-9]{2,4})/i.exec(all);
  if (dm) date = parseDate(dm[1]); if (!date) for (const t of text) { for (const w of t.split(/\s{2,}|\s(?=\d)/)) { date = parseDate(w.trim()); if (date) break; } if (date) break; }
  let total = null; for (const t of text) if (/grand\s*total|invoice\s*total|net\s*amount|total\s*amount|amount\s*payable|^total\b/i.test(t) && !/due|balance|received|paid|words|qty|quantity/i.test(t)) { const n = (t.match(/[\d,]+\.\d{1,2}|\d[\d,]*/g) || []).map(num).filter((x) => x > 0); if (n.length) total = n[n.length - 1]; }
  // party name: the first meaningful line that is not a heading, near the party GSTIN when the bill shows two GSTINs
  const skip = /tax invoice|invoice|original|duplicate|triplicate|copy|gstin|phone|mobile|email|state|page|^\W*$/i;
  let party = ''; const gi = party_gstin ? text.findIndex((t) => t.toUpperCase().includes(party_gstin)) : -1;
  if (gi > 0) { const blk = /buyer|bill\s*to|billed\s*to|consignee|ship\s*to|customer|m\/s/i; for (let i = gi - 1; i >= Math.max(0, gi - 6); i--) { const t = text[i].replace(/^(buyer|bill(ed)?\s*to|consignee|customer|m\/s\.?)\s*[:\-]?\s*/i, '').split(/\s{2,}/)[0].trim(); if (t && !skip.test(t) && !/\d{6}/.test(t) && !blk.test(t) && /[A-Za-z]{3}/.test(t)) { party = t; if (/^(m\/s|buyer|bill)/i.test(text[i]) || i < gi - 1) break; } } }
  if (!party) party = (text.find((t) => !skip.test(t) && /[A-Za-z]{3}/.test(t)) || '').split(/\s{2,}/)[0].trim();
  const out = { gstins, party_gstin, bill_no: bn ? bn[1] : '', date, party: party.slice(0, 80), total, lines: [], charges: [] };
  const rows = pdfTable(lines, HEAD); if (!rows.length) return out;
  const h = rows[0]; const used = new Set();
  const pick = (re, not = []) => { const j = h.findIndex((c, i) => !used.has(i) && re.test(c) && !not.some((n) => n.test(c))); if (j >= 0) used.add(j); return j; };
  const c = {}; c.name = pick(H.name); c.hsn = pick(H.hsn); c.gst = pick(H.gst, [/amount|amt/i]); c.qty = pick(H.qty); c.disc = pick(H.disc); c.unit = pick(H.unit); c.rate = pick(H.rate); c.amt = pick(/taxable/i); if (c.amt < 0) c.amt = pick(H.amt);
  for (const r of rows.slice(1)) {
    const name = c.name >= 0 ? r[c.name].trim() : ''; const lineAll = r.join(' ').trim(); if (!lineAll) continue;
    if (STOP.test(name || lineAll)) { if (out.lines.length) break; continue; }
    let qtyS = c.qty >= 0 ? r[c.qty] : ''; const qm = /([\d.,]+)\s*([A-Za-z]{1,5})?/.exec(qtyS); const qty = qm ? num(qm[1]) : null;
    if (!(qty > 0)) { if (name && out.lines.length && !/\d{3,}/.test(lineAll.replace(name, ''))) out.lines[out.lines.length - 1].name += ' ' + name; continue; }
    let rate = c.rate >= 0 ? num(r[c.rate]) : null; let amount = c.amt >= 0 ? num(r[c.amt]) : null;
    const disc = c.disc >= 0 ? num(r[c.disc]) || 0 : 0; let gst = c.gst >= 0 ? num(r[c.gst]) : null;
    const rateRead = rate > 0; if (!(rate > 0) && amount > 0) rate = Math.round((amount / qty) * 100) / 100;
    const unit = (c.unit >= 0 ? r[c.unit] : qm?.[2] || '').trim().toLowerCase();
    const nm = name.replace(/^\d{1,3}[.)]?\s+/, '').trim();
    if (!nm || !(rate > 0)) continue;
    // photo bills: the ₹ sign is often read as a leading 2 or 7 ("₹8,000" → "28,000"): keep every reading that still adds up; the bill total picks one below
    let opts = [[rate, amount]]; if (amount > 0) { const ok = (r2, a2) => Math.abs(qty * r2 * (1 - disc / 100) - a2) <= Math.max(1, a2 * 0.02) || Math.abs(qty * r2 * (1 - disc / 100) * (1 + (gst || 0) / 100) - a2) <= Math.max(1, a2 * 0.02);
      const as = [amount, ...dropSign(r[c.amt])]; const rs = rateRead ? [rate, ...dropSign(r[c.rate])] : null; const all = [];
      for (const a2 of as) { if (rs) { for (const r2 of rs) if (ok(r2, a2)) all.push([r2, a2]); } else all.push([Math.round((a2 / qty) * 100) / 100, a2]); }
      if (all.length) opts = all; [rate, amount] = opts[0]; if (all.length && all.every((o) => o[1] !== as[0])) out.slip = true; }
    else if (rateRead) opts = [rate, ...dropSign(r[c.rate])].map((r2) => [r2, null]); // only a price was read: it may carry the slip too
    if (CHG.test(nm)) { out.charges.push({ name: nm, amt: amount > 0 ? amount : Math.round(qty * rate * 100) / 100, _o: opts.map((o) => ({ amt: o[1] > 0 ? o[1] : Math.round(qty * o[0] * 100) / 100 })) }); continue; }
    out.lines.push({ name: nm, hsn: c.hsn >= 0 ? r[c.hsn].replace(/\D/g, '') : '', qty, unit: unit || 'pcs', rate, gst, disc: disc <= 100 ? disc : 0, amount, _o: opts.map((o) => ({ rate: o[0], amount: o[1] })) });
  }
  // ₹ read as a digit: pick the readings where the lines add up to a total printed on the bill (Sub Total / Total)
  const tots = []; for (const t of text) if (/total|amount\s*payable|net\s*amount/i.test(t) && !/due|balance|received|paid|words|qty|quantity/i.test(t)) for (const m of t.match(/[\d,]+\.\d{1,2}|\d[\d,]{2,}/g) || []) { const v = num(m); if (v > 0) tots.push({ v, alt: false }); for (const a of dropSign(m)) tots.push({ v: a, alt: true }); }
  const items = [...out.lines, ...out.charges]; const amb = items.filter((x) => x._o.length > 1).slice(0, 12); const val = (x, o) => (o.amount ?? o.amt) || (x.qty || 1) * (o.rate || 0);
  const pickO = (x, mask) => { const k = amb.indexOf(x); return k < 0 ? x._o[0] : x._o[(mask >> k) & 1] || x._o[0]; }; let best = null;
  if (tots.length && amb.length) for (let mask = 0; mask < 1 << amb.length; mask++) {
    let sum = 0; let tax = 0; for (const x of items) { const v = val(x, pickO(x, mask)); sum += v; tax += v * ((x.gst || 0) / 100); }
    const hit = tots.find((t) => Math.abs(t.v - sum) <= Math.max(1, sum * 0.002)) || tots.find((t) => Math.abs(t.v - sum - tax) <= Math.max(2, sum * 0.005));
    // fewest changes wins — unless this bill already showed the ₹ slip on a line that could be checked, then the slip is everywhere
    const bits = mask.toString(2).replace(/0/g, '').length * (out.slip ? -1 : 1); if (hit && (!best || bits < best.bits)) best = { mask, bits, sum, hit };
  }
  if (best) { for (const x of amb) { const o = pickO(x, best.mask); if ('amt' in o) x.amt = o.amt; else { x.rate = o.rate; x.amount = o.amount; } } }
  { const sum = items.reduce((a, x) => a + ((x.amount ?? x.amt) || (x.qty || 1) * (x.rate || 0)), 0); // a printed total that is far off is probably the ₹ slip too
    if (out.total > 0 && sum > 0 && !(out.total >= sum - 1 && out.total <= sum * 1.3)) { const ok = tots.map((t) => t.v).filter((v) => v >= sum - 1 && v <= sum * 1.3); if (ok.length) out.total = Math.max(...ok); } }
  for (const x of items) delete x._o; delete out.slip;
  // GST % for lines that did not show one: from "CGST 9%" / "IGST 18%" on the bill, else 18
  const cg = /cgst\D{0,10}?(\d{1,2}(?:\.\d+)?)\s*%/i.exec(all); const ig = /igst\D{0,10}?(\d{1,2}(?:\.\d+)?)\s*%/i.exec(all);
  const dflt = ig ? +ig[1] : cg ? +cg[1] * 2 : 18;
  // a bill with no tax at all (Sub Total = Total, no CGST / IGST anywhere) → GST 0
  const lsum = out.lines.reduce((a, l) => a + (l.amount || l.qty * l.rate), 0) + out.charges.reduce((a, x) => a + x.amt, 0);
  const noTax = !cg && !ig && !/sgst|cgst|igst|tax\s*amount|gst\s*@|gst\s*\d{1,2}\s*%/i.test(all) && out.total > 0 && Math.abs(out.total - lsum) <= Math.max(2, lsum * 0.005);
  for (const l of out.lines) if (noTax && !(l.gst > 0)) l.gst = 0; else if (!(l.gst >= 0 && l.gst <= 28 && [0, 0.25, 3, 5, 12, 18, 28].includes(l.gst))) l.gst = dflt;
  out.no_tax = noTax;
  if (out.bill_no && !/\d/.test(out.bill_no)) out.bill_no = '';
  return out;
}
// transport, packing, printing… on a supplier bill are landed-cost charges, not stock items
export const CHG = /courier|transport|freight|cartage|lorry|parcel|delivery\s*charge|packing|packaging|printing|loading|unloading|handling|shipping/i;
function dropSign(raw) { const s = String(raw || '').trim().replace(/^\D+/, ''); if (!/^[27][\d,]*\d(\.\d+)?$/.test(s) || s.replace(/\D/g, '').length < 3) return []; const v = num(s.slice(1).replace(/^,/, '')); return v > 0 ? [v] : []; }

// best existing item for a name from a bill (token overlap), or null
const toks = (s) => String(s || '').toLowerCase().replace(/(\d+)\s*(w|watt|mm|sqmm|a|amp|m|mtr)\b/g, '$1$2').split(/[^a-z0-9]+/).filter((t) => t.length > 1 || /\d/.test(t));
// supplier names: item.aliases = [{ n: 'LED LAMP 9W GAMMA', sup: 'sri murugan' }] — one item, many supplier names
export const normName = (s) => String(s || '').toLowerCase().replace(/(\d+)\s*(w|watt|watts)\b/g, '$1w').replace(/[^a-z0-9]+/g, ' ').trim();
export function aliasItem(name, items, sup = '') {
  const n = normName(name); const sp = normName(sup); if (!n) return null; let any = null;
  for (const it of items) { if (normName(it.name) === n) return it; for (const a of it.aliases || []) if (normName(a.n) === n) { if (!sp || normName(a.sup) === sp) return it; any = any || it; } }
  return any;
}
// how a bill line found its item: 'alias' (remembered / same name), 'guess' (similar words — check), or none
export function findItem(name, items, sup = '') { const a = aliasItem(name, items, sup); if (a) return { item: a, how: 'alias' }; const g = matchItem(name, items); return g ? { item: g, how: 'guess' } : { item: null, how: '' }; }
export function addAlias(item, name, sup = '') {
  const n = String(name || '').trim(); if (!n || normName(n) === normName(item.name)) return null; const al = [...(item.aliases || [])];
  if (al.some((a) => normName(a.n) === normName(n) && normName(a.sup) === normName(sup))) return null; al.push({ n, sup: String(sup || '').trim() }); return { ...item, aliases: al };
}
export function matchItem(name, items) {
  const a = new Set(toks(name)); if (!a.size) return null; let best = null; let bs = 0;
  for (const it of items) { const exact = it.name.toLowerCase().trim() === String(name).toLowerCase().trim(); if (exact) return it;
    const b = new Set(toks(it.name)); if (!b.size) continue; let k = 0; for (const t of a) if (b.has(t)) k++;
    const sc = k / Math.max(a.size, b.size); if (sc > bs) { bs = sc; best = it; } }
  return bs >= 0.5 ? best : null;
}

// Bank statement rows [{date, amount, kind:'in'|'out', desc, bal}] vs book rows [{date, amt(+/-), what, ref}] of the same account.
// Same amount + direction within ±4 days → matched (each used once). Book rows outside the statement period are ignored.
export function reconcile(stmt, book, days = 4) {
  const dn = (d) => Date.parse(d + 'T00:00:00Z') / 86400000; const used = new Set(); const matched = []; const stmtOnly = [];
  const lo = stmt.reduce((m, r) => (r.date < m ? r.date : m), '9999'); const hi = stmt.reduce((m, r) => (r.date > m ? r.date : m), '0000');
  const pool = book.filter((b) => b.date >= lo && b.date <= hi);
  for (const s of [...stmt].sort((a, b) => a.date.localeCompare(b.date))) {
    const sg = s.kind === 'in' ? 1 : -1; let bi = -1; let bd = Infinity;
    pool.forEach((b, i) => { if (used.has(i) || Math.sign(b.amt) !== sg || Math.abs(Math.abs(b.amt) - s.amount) > 0.5) return; const d = Math.abs(dn(b.date) - dn(s.date)); if (d <= days && d < bd) { bd = d; bi = i; } });
    if (bi >= 0) { used.add(bi); matched.push({ stmt: s, book: pool[bi] }); } else stmtOnly.push(s);
  }
  return { matched, stmtOnly, booksOnly: pool.filter((_, i) => !used.has(i)), from: lo, to: hi };
}

// Money receipt PDF → { amount, party, date, mode, no }
export function parseReceipt(lines) {
  const text = lines.map(lineText); const all = text.join('\n');
  const am = /(?:rs\.?|₹|inr|amount(?:\s*received)?|sum\s*of(?:\s*rs\.?)?)\s*[:\-]?\s*([\d,]+(?:\.\d{1,2})?)\s*\/?-?/i.exec(all);
  const pm = /received\s*(?:with\s*thanks\s*)?from\s*[:\-]?\s*(?:m\/s\.?\s*)?([A-Za-z][A-Za-z0-9 .&'\-]{2,60}?)(?:\s{2,}|\s+(?:the\s+sum|a\s+sum|rs\.?|₹|amount)|,|\n|$)/i.exec(all);
  const mode = /\bupi|gpay|phonepe|paytm\b/i.test(all) ? 'upi' : /\bcheque|chq\b/i.test(all) ? 'cheque' : /\bneft|rtgs|imps|bank\s*transfer\b/i.test(all) ? 'bank' : 'cash';
  const dm = /date\s*[:\-]?\s*([0-9]{1,4}[\/\-. ][0-9A-Za-z]{1,9}[\/\-. ,]+[0-9]{2,4})/i.exec(all);
  const nm = /(?:receipt|rcpt|voucher)\s*(?:no|number|#)\.?\s*[:\-]?\s*([A-Z0-9\/\-]{1,20})/i.exec(all);
  return { amount: am ? num(am[1]) : null, party: pm ? pm[1].trim() : '', date: dm ? parseDate(dm[1]) : null, mode, no: nm ? nm[1] : '' };
}

// What kind of document is this? The chat bot uses this to send a PDF to the right screen.
// own: { gstin, business } of this business. stmtRows: parsePdfLines() output for the same lines.
export function detectDoc(lines, own = {}, stmtRows = []) {
  const text = lines.map(lineText); const all = text.join('\n'); const up = all.toUpperCase();
  const g = String(own.gstin || '').toUpperCase().trim(); const biz = String(own.business || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const top = text.slice(0, 5).join(' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  const weIssued = (gstins) => (g && gstins[0] === g) || (!(g && gstins.includes(g)) && biz.length > 3 && top.includes(biz));
  if (stmtRows.length >= 3 && /statement|opening\s*balance|closing\s*balance|withdrawal|deposit|narration|cheque\s*no|txn|transaction/i.test(all)) return { kind: 'statement' };
  const gstins = [...new Set(up.match(GSTIN) || [])];
  if (/invoice|bill\s*of\s*supply|tax\s*invoice|\bbill\s*(no|date)|estimate|quotation/i.test(all)) {
    const sale = weIssued(gstins); const inv = parseInvoice(lines, { own_gstin: g });
    if (inv.lines.length) { if (sale && !inv.party_gstin && inv.party && biz && inv.party.toLowerCase().includes(biz.split(' ')[0])) inv.party = ''; return { kind: sale ? 'sale' : 'purchase', inv }; }
  }
  if (/receipt|received\s*(with\s*thanks\s*)?from|payment\s*received/i.test(all)) { const rc = parseReceipt(lines); if (rc.amount) return { kind: weIssued(gstins) ? 'receipt_in' : 'receipt_out', receipt: rc }; }
  const party = pdfTable(lines, /party|customer|shop|dealer|client|name/i);
  if (party.length > 1 && party[0].some((c) => /mobile|phone|contact|gstin|area|outstanding|balance|due/i.test(c)) && !party[0].some((c) => /mrp|stock|qty|hsn|dealer\s*rate/i.test(c))) return { kind: 'customer', rows: party };
  const items = pdfTable(lines, /item|product|description|particulars|name/i);
  if (items.length > 1 && items[0].some((c) => /mrp|rate|price|stock|qty|hsn|dealer|retail/i.test(c))) return { kind: 'item', rows: items };
  if (/catalog|catalogue|price\s*list|product\s*range/i.test(all)) return { kind: 'catalog' };
  return { kind: 'unknown' };
}
