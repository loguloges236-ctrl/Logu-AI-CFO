import test from 'node:test';
import assert from 'node:assert/strict';
import { pdfTable, parseInvoice, matchItem, reconcile } from '../public/lib/pdfin.js';
import { importRows } from '../public/lib/biz.js';

// helper: a text line from [x, text] pairs (pdf.js gives x positions)
const L = (...p) => p.map(([x, s]) => ({ x, w: s.length * 5, s }));

const inv = [
  L([40, 'TAX INVOICE']),
  L([40, 'SRI MURUGAN ELECTRIC TRADERS']),
  L([40, 'GSTIN: 33ABCDE1234F1Z5'], [300, 'Invoice No: SME/245']),
  L([300, 'Date: 12-12-2026']),
  L([40, 'Bill To: LORAV ELECTRICALS']),
  L([40, 'GSTIN: 33LORAV1234A1Z9']),
  L([40, 'S.No'], [70, 'Description'], [220, 'HSN'], [270, 'Qty'], [310, 'Rate'], [360, 'GST %'], [410, 'Amount']),
  L([40, '1'], [70, 'LED Bulb 9W'], [220, '8539'], [270, '100 Nos'], [310, '60.00'], [365, '18'], [410, '6,000.00']),
  L([40, '2'], [70, 'Modular Switch'], [220, '8536'], [270, '50'], [410, '1,250.00']),
  L([70, '6A white']),
  L([70, 'Sub Total'], [410, '7,250.00']),
  L([70, 'CGST 9%'], [410, '652.50']),
  L([70, 'Grand Total'], [410, '8,555.00']),
];

test('purchase invoice PDF → supplier, bill no, date, item lines', () => {
  const r = parseInvoice(inv, { own_gstin: '33LORAV1234A1Z9' });
  assert.equal(r.party_gstin, '33ABCDE1234F1Z5'); assert.equal(r.bill_no, 'SME/245'); assert.equal(r.date, '2026-12-12'); assert.equal(r.total, 8555);
  assert.equal(r.party, 'SRI MURUGAN ELECTRIC TRADERS');
  assert.equal(r.lines.length, 2);
  assert.deepEqual([r.lines[0].name, r.lines[0].qty, r.lines[0].rate, r.lines[0].gst, r.lines[0].hsn], ['LED Bulb 9W', 100, 60, 18, '8539']);
  assert.equal(r.lines[1].name, 'Modular Switch 6A white'); assert.equal(r.lines[1].rate, 25); assert.equal(r.lines[1].gst, 18);
});

test('sales invoice PDF → the buyer is the other GSTIN', () => {
  const r = parseInvoice(inv, { own_gstin: '33ABCDE1234F1Z5' });
  assert.equal(r.party_gstin, '33LORAV1234A1Z9'); assert.equal(r.party, 'LORAV ELECTRICALS');
});

test('item / party list PDF → rows the Excel importer understands', () => {
  const lines = [L([40, 'Price List']), L([40, 'Item Name'], [200, 'MRP'], [260, 'Dealer'], [320, 'Stock']), L([40, 'LED Bulb 9W'], [205, '120'], [265, '70'], [325, '40']), L([40, 'Tube 20W'], [205, '350'], [265, '210'], [325, '12'])];
  const items = importRows(pdfTable(lines, /name|item|product/i), 'item');
  assert.equal(items.length, 2); assert.equal(items[1].name, 'Tube 20W'); assert.equal(items[1].mrp, 350); assert.equal(items[1].rate.dealer, 210); assert.equal(items[1].opening, 12);
  const pl = [L([40, 'Party Name'], [200, 'Mobile'], [300, 'Balance']), L([40, 'Jeyam Electricals'], [200, '9876543210'], [300, '15,000.00'])];
  const cs = importRows(pdfTable(pl, /name|party/i), 'customer'); assert.equal(cs[0].mobile, '9876543210'); assert.equal(cs[0].opening, 15000);
});

test('item name matching', () => {
  const items = [{ id: 'a', name: 'LED Bulb 9 W' }, { id: 'b', name: 'Modular Switch 6A' }];
  assert.equal(matchItem('LED Bulb 9W', items).id, 'a'); assert.equal(matchItem('Modular Switch 6A white', items).id, 'b'); assert.equal(matchItem('Fan 48 inch', items), null);
});

test('bank statement vs books', () => {
  const stmt = [{ date: '2026-12-01', amount: 5000, kind: 'in' }, { date: '2026-12-03', amount: 1200, kind: 'out' }, { date: '2026-12-05', amount: 99, kind: 'out' }];
  const book = [{ date: '2026-12-02', amt: 5000, what: 'Payment' }, { date: '2026-12-03', amt: -1200, what: 'Supplier' }, { date: '2026-12-04', amt: -700, what: 'Expense' }, { date: '2026-11-01', amt: -50, what: 'old' }];
  const r = reconcile(stmt, book);
  assert.equal(r.matched.length, 2); assert.equal(r.stmtOnly.length, 1); assert.equal(r.stmtOnly[0].amount, 99); assert.equal(r.booksOnly.length, 1); assert.equal(r.booksOnly[0].amt, -700);
});

import { detectDoc, parseReceipt } from '../public/lib/pdfin.js';
test('chat bot works out what a PDF is', () => {
  const own = { gstin: '33LORAV1234A1Z9', business: 'LORAV ELECTRICALS' };
  assert.equal(detectDoc(inv, own).kind, 'purchase');
  const sale = [L([40, 'TAX INVOICE']), L([40, 'LORAV ELECTRICALS']), L([40, 'GSTIN: 33LORAV1234A1Z9'], [300, 'Invoice No: LRV-12']), L([40, 'Bill To: Jeyam Electricals']), L([40, 'GSTIN: 33JEYAM1234B1Z2']), ...inv.slice(6)];
  const s = detectDoc(sale, own); assert.equal(s.kind, 'sale'); assert.equal(s.inv.party_gstin, '33JEYAM1234B1Z2'); assert.equal(s.inv.party, 'Jeyam Electricals'); assert.equal(s.inv.bill_no, 'LRV-12');
  const rc = [L([40, 'LORAV ELECTRICALS']), L([40, 'MONEY RECEIPT'], [300, 'Receipt No: 45']), L([40, 'Date: 10/12/2026']), L([40, 'Received with thanks from Taj Electricals  the sum of Rs. 12,500/- by UPI'])];
  const r = detectDoc(rc, own); assert.equal(r.kind, 'receipt_in'); assert.deepEqual([r.receipt.amount, r.receipt.party, r.receipt.mode, r.receipt.date, r.receipt.no], [12500, 'Taj Electricals', 'upi', '2026-12-10', '45']);
  assert.equal(detectDoc([L([40, 'Item Name'], [200, 'MRP'], [260, 'Stock']), L([40, 'Tube 20W'], [205, '350'], [265, '12'])], own).kind, 'item');
  assert.equal(detectDoc([L([40, 'Party Name'], [200, 'Mobile']), L([40, 'Jeyam'], [200, '98765'])], own).kind, 'customer');
  assert.equal(detectDoc(inv, own, [{}, {}, {}]).kind, 'purchase');
  assert.equal(detectDoc([L([40, 'Account Statement']), L([40, 'Opening Balance 100.00'])], own, [{}, {}, {}]).kind, 'statement');
  assert.equal(parseReceipt([L([40, 'Amount: 500'])]).amount, 500);
});

test('a picture catalog PDF is recognised as the catalog', () => {
  assert.equal(detectDoc([L([40, 'PRODUCT']), L([40, 'CATALOG']), L([40, 'Theni-625531'])], {}).kind, 'catalog');
});

import { findItem, addAlias, aliasItem } from '../public/lib/pdfin.js';
test('supplier names: remember once, match next time', () => {
  let items = [{ id: 'a', name: '9W LED Bulb' }, { id: 'b', name: '12W LED Bulb' }];
  assert.equal(findItem('9W GAMMA BULB', items, 'Sri Murugan').how, 'guess');
  items = [addAlias(items[0], '9 WATT GAMMA', 'Sri Murugan'), items[1]];
  items[0] = addAlias(items[0], '9W ALPHA DOB', 'Kavin Traders');
  assert.equal(findItem('9 Watt Gamma', items, 'Sri Murugan').item.id, 'a');
  assert.equal(findItem('9W Alpha DOB', items, 'Kavin Traders').how, 'alias');
  assert.equal(aliasItem('9w led bulb', items).id, 'a');
  assert.equal(addAlias(items[0], '9 watt gamma', 'sri murugan'), null);
  assert.equal(findItem('Ceiling Fan 48', items).item, null);
});

// photo bill read by OCR: ₹ came out as a leading "2", one rate missing, charges mixed with items
test('photo bill: ₹ read as 2 is undone by the printed total, charges split out', async () => {
  const { parseInvoice } = await import('../public/lib/pdfin.js');
  const X = [10, 30, 300, 380, 470]; const row = (...cs) => cs.map((s, i) => (s ? { x: X[i], w: String(s).length * 4, s: String(s) } : null)).filter(Boolean);
  const lines = [[{ x: 10, w: 90, s: 'Calyx Electricals' }], [{ x: 300, w: 60, s: 'INVOICE NO.' }, { x: 500, w: 10, s: '91' }], [{ x: 300, w: 20, s: 'DATE' }, { x: 450, w: 80, s: '12-12-2026, 12:11 PM' }],
    row('#', 'ITEM NAME', 'QUANTITY', 'PRICE/UNIT', 'AMOUNT'), row('1', '20W TUBELIGHT READY WITH BOX', '100 pc', '80.00', '28,000.00'), row('2', 'LAZER PRINTING', '100 pc', '1.00', '2100.00'),
    row('3', 'PACKING CHARGE', '1 box', '', '2100.00'), row('4', 'COURIER CHARGE', '1pc', '1,300.00', '21,300.00'), row('', 'Total (4 items)', '202', '', '29,500.00'),
    [{ x: 300, w: 40, s: 'Sub Total' }, { x: 470, w: 40, s: '9,500.00' }], [{ x: 300, w: 40, s: 'Total due' }, { x: 470, w: 40, s: '26,530.00' }]];
  const r = parseInvoice(lines, {});
  assert.equal(r.lines.length, 1); assert.equal(r.lines[0].rate, 80); assert.equal(r.lines[0].amount, 8000); assert.equal(r.lines[0].gst, 0);
  assert.deepEqual(r.charges.map((x) => x.amt), [100, 100, 1300]); assert.equal(r.total, 9500); assert.equal(r.bill_no, '91');
});

test('photo bill: once one line shows the ₹ slip, an unchecked amount is read the same way', async () => {
  const { parseInvoice } = await import('../public/lib/pdfin.js');
  const X = [10, 30, 300, 380, 470]; const row = (...cs) => cs.map((s, i) => (s ? { x: X[i], w: String(s).length * 4, s: String(s) } : null)).filter(Boolean);
  const lines = [[{ x: 10, w: 90, s: 'Calyx Electricals' }], row('#', 'ITEM NAME', 'QUANTITY', 'PRICE/UNIT', 'AMOUNT'), row('1', '20W TUBELIGHT', '100 pc', '80.00', '28,000.00'),
    row('2', 'COURIER CHARGE', '1 pc', '', '21,300.00'), row('', 'Total (2 items)', '101', '', '29,300.00'), [{ x: 300, w: 40, s: 'Total' }, { x: 470, w: 40, s: '29,300.00' }]];
  const r = parseInvoice(lines, {});
  assert.equal(r.lines[0].amount, 8000); assert.deepEqual(r.charges.map((x) => x.amt), [1300]); assert.equal(r.total, 9300);
});

test('photo bill: an amount that landed under the price column still gets the ₹ fix', async () => {
  const { parseInvoice } = await import('../public/lib/pdfin.js');
  const X = [10, 30, 300, 380, 470]; const row = (...cs) => cs.map((s, i) => (s ? { x: X[i], w: String(s).length * 4, s: String(s) } : null)).filter(Boolean);
  const lines = [row('#', 'ITEM NAME', 'QUANTITY', 'PRICE/UNIT', 'AMOUNT'), row('1', '20W TUBELIGHT', '100 pc', '80.00', '28,000.00'),
    row('2', 'COURIER CHARGE', '1pc', '21,300.00', ''), [{ x: 300, w: 40, s: 'Sub Total' }, { x: 470, w: 40, s: '9,300.00' }], [{ x: 300, w: 40, s: 'Total' }, { x: 470, w: 40, s: '29,300.00' }]];
  const r = parseInvoice(lines, {});
  assert.deepEqual(r.charges.map((x) => x.amt), [1300]); assert.equal(r.total, 9300);
});
