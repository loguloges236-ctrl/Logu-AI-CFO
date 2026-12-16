import test from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../public/lib/biz.js';
import { canWrite, canRead, needsApproval } from '../public/lib/roles.js';

test('GST bill totals, intra vs inter state', () => {
  const lines = [{ qty: 10, rate: 100, gst: 18 }, { qty: 2, rate: 50, gst: 12, disc: 10 }];
  const t = B.billTotals(lines);
  assert.equal(t.taxable, 1090); assert.equal(t.cgst, 95.4); assert.equal(t.sgst, 95.4); assert.equal(t.total, 1281);
  const i = B.billTotals(lines, { inter: true }); assert.equal(i.igst, 190.8); assert.equal(i.cgst, 0);
  assert.equal(B.billTotals([{ qty: 1, rate: 118, gst: 18 }], { inclusive: true }).taxable, 100);
});
test('landed cost spreads transport + loading', () => {
  const r = B.landedCost([{ item: 'a', qty: 100, rate: 60, gst: 18 }], [{ name: 'transport', amt: 400 }, { name: 'loading', amt: 100 }]);
  assert.equal(r[0].landed, 65);
  const q = B.landedCost([{ item: 'a', qty: 10, rate: 100 }, { item: 'b', qty: 30, rate: 10 }], [{ amt: 400 }], { alloc: 'qty' });
  assert.equal(q[0].landed, 110); assert.equal(q[1].landed, 20);
  const v = B.landedCost([{ item: 'a', qty: 10, rate: 100 }, { item: 'b', qty: 30, rate: 10 }], [{ amt: 260 }]);
  assert.equal(v[0].landed, 120); assert.equal(v[1].landed, 12);
  assert.equal(B.landedCost([{ qty: 1, rate: 100, gst: 18 }], [], { itc: false })[0].landed, 118);
});
test('profit % from landed cost (margin and markup)', () => {
  const p = B.billProfit({ type: 'invoice', lines: [{ item: 'a', qty: 1, rate: 90, gst: 18 }] }, { a: 65 });
  assert.equal(p.profit, 25); assert.equal(p.pct, 27.78);
  assert.equal(B.billProfit({ type: 'invoice', lines: [{ item: 'a', qty: 1, rate: 90, gst: 18 }] }, { a: 65 }, 'markup').pct, 38.46);
  assert.equal(B.avgCost(10, 60, 10, 70), 65);
});
test('stock, customer balance, dues', () => {
  const db = { item: [{ id: 'a', opening: 100 }], stockmove: [{ item: 'a', qty: 50 }], customer: [{ id: 'c', opening: 1000 }],
    bill: [{ id: 'b1', type: 'invoice', cust: 'c', date: '2026-11-01', total: 4730, lines: [{ item: 'a', qty: 30 }] }, { id: 'b2', type: 'estimate', cust: 'c', date: '2026-11-02', total: 999, lines: [{ item: 'a', qty: 5 }] }],
    payment: [{ id: 'p1', cust: 'c', amount: 1000, date: '2026-12-15', bills: [{ bill: 'b1', amt: 1000 }] }] };
  assert.equal(B.stockOf(db).a, 120);
  assert.equal(B.customerBalances(db).c, 4730);
  const d = B.billDues(db, 'c'); assert.equal(d.length, 1); assert.equal(d[0].due, 3730);
  assert.equal(B.ledger(db, 'c').at(-1).bal, 4730);
});
test('amount in words, fy, roles', () => {
  assert.equal(B.inWords(3730), 'Rupees Three Thousand Seven Hundred Thirty Only');
  assert.equal(B.inWords(125000), 'Rupees One Lakh Twenty Five Thousand Only');
  assert.equal(B.fy('2026-12-15'), '2627'); assert.equal(B.fy('2027-02-01'), '2627');
  assert.equal(canWrite(['stock'], 'bill'), false); assert.equal(canWrite(['billing'], 'bill'), true);
  assert.equal(canRead(['stock'], 'fin'), false); assert.equal(canRead(['accountant'], 'fin'), true);
  assert.equal(needsApproval(['billing'], 'bill', 'edit'), true); assert.equal(needsApproval(['admin'], 'bill', 'delete'), false);
});

test('cash book, supplier dues, GSTR-1/3B, 2B match', async () => {
  const db = { item: [], stockmove: [], customer: [{ id: 'c1', gstin: '33AAAAA0000A1Z5' }, { id: 'c2' }], supplier: [{ id: 's1', name: 'Delhi LED', gstin: '07BBBBB1111B1Z1' }],
    bill: [{ id: 'b1', type: 'invoice', no: 'LRV/26-27/0001', cust: 'c1', date: '2026-12-02', total: 1180, taxable: 1000, cgst: 90, sgst: 90, lines: [{ name: '9W', hsn: '8539', qty: 10, rate: 100, gst: 18 }] },
      { id: 'b2', type: 'invoice', no: 'LRV/26-27/0002', cust: 'c2', date: '2026-12-03', total: 590, taxable: 500, cgst: 45, sgst: 45, lines: [{ name: '9W', hsn: '8539', qty: 5, rate: 100, gst: 18 }] }],
    payment: [{ id: 'p1', cust: 'c1', amount: 1180, mode: 'cash', date: '2026-12-02' }, { id: 'p2', cust: 'c2', amount: 590, mode: 'upi', date: '2026-12-03' }],
    expense: [{ id: 'e1', amount: 200, mode: 'cash', date: '2026-12-02', gst: 18 }], purchase: [{ id: 'u1', supplier: 's1', sup_name: 'Delhi LED', bill_no: 'DL-045', date: '2026-12-01', total: 7080, tax: 1080, inter: true, paid: 0, itc: true }],
    suppay: [{ id: 'sp1', supplier: 's1', amount: 3000, mode: 'upi', date: '2026-12-04' }], transfer: [{ id: 't1', from: 'cash', to: 'bank', amount: 500, date: '2026-12-03' }], staffpay: [] };
  const cb = B.cashBook(db, { opening: { cash: 100 } }); assert.equal(cb.bal.cash, 580); assert.equal(cb.bal.bank, -1910);
  assert.equal(B.expectedCash(db, { opening: { cash: 100 } }, '2026-12-02'), 1080);
  assert.equal(B.supplierBalances(db).s1, 4080);
  const g1 = B.gstr1(db, { gstin: '33LORAV', state_code: '33' }, '2026-12');
  assert.equal(g1.b2b[0].inv[0].itms[0].itm_det.txval, 1000); assert.equal(g1.b2cs[0].txval, 500); assert.equal(g1.hsn.data[0].qty, 15); assert.equal(g1.fp, '122026');
  const g3 = B.gstr3b(db, {}, '2026-12'); assert.equal(g3.outward.camt, 135); assert.equal(g3.itc.iamt, 1080); assert.equal(g3.total_payable, 0); assert.equal(g3.carry_igst, 810);
  const m = B.match2b(db, { data: { docdata: { b2b: [{ ctin: '07BBBBB1111B1Z1', trdnm: 'Delhi LED', inv: [{ inum: 'DL/045', val: 7080 }, { inum: 'DL-046', val: 500 }] }] } } });
  assert.equal(m.matched.length, 1); assert.equal(m.onlyPortal.length, 1); assert.equal(m.onlyBooks.length, 0);
});

test('daily summary text with advice', () => {
  const t = '2026-12-15';
  const db = { item: [{ id: 'a', name: '9W', opening: 30, min: 20 }], stockmove: [], customer: [{ id: 'c', name: 'Abinaya', days: 30 }], supplier: [], purchase: [], suppay: [], transfer: [], staffpay: [], cashclose: [{ date: t, counted: 900, created_by: 'Ramesh' }],
    bill: [{ id: 'b0', type: 'invoice', no: 'OLD', cust: 'c', date: '2026-10-01', total: 5000, lines: [] }, { id: 'b1', type: 'invoice', no: 'N1', cust: 'c', date: t, total: 1180, taxable: 1000, created_by: 'Ramesh', lines: [{ item: 'a', name: '9W', qty: 10, rate: 50, gst: 18 }] }],
    payment: [{ cust: 'c', amount: 1000, mode: 'cash', date: t }], expense: [] };
  const s = B.dailySummary(db, { a: 65 }, { t, fin: true, s: { opening: { cash: 0 } } });
  assert.ok(/Sale ₹1,180/.test(s.body)); assert.ok(/Low stock: 9W \(20\)/.test(s.body)); assert.ok(/Abinaya பாக்கி/.test(s.body)); assert.ok(/Cash closing வித்தியாசம் ₹-100/.test(s.body)); assert.ok(/நஷ்டத்துல 1 bill/.test(s.body));
});

test('excel import guesses columns', () => {
  const items = B.importRows([['LORAV PRICE LIST'], ['Item Name', 'HSN', 'GST %', 'MRP', 'Dealer Rate', 'Retail', 'Stock'], ['9W LED Bulb', '8539', '18', '120', '80', '90', '100'], ['', '', '']], 'item');
  assert.equal(items.length, 1); assert.equal(items[0].rate.dealer, 80); assert.equal(items[0].rate.retail, 90); assert.equal(items[0].opening, 100); assert.equal(items[0].gst, 18);
  const cs = B.importRows([['Customer', 'Mobile', 'GSTIN', 'Type', 'Balance'], ['Abinaya Traders', 9000000001, '33abc', 'Retail', '4730']], 'customer');
  assert.equal(cs[0].type, 'retail'); assert.equal(cs[0].opening, 4730); assert.equal(cs[0].mobile, '9000000001'); assert.equal(cs[0].state_code, '33');
});

test('Lorav landed cost: items + transport + packing + printing + all GST; markup on landed', () => {
  const r = B.landedCost([{ item: 'a', qty: 100, rate: 60, gst: 18 }], [{ name: 'Transport', amt: 500, gst: 18 }, { name: 'Packing', amt: 200, gst: 18 }, { name: 'Printing', amt: 300, gst: 18 }], { gstInCost: true });
  assert.equal(r[0].landed, 82.6);
  assert.deepEqual(B.chargeTotals([{ amt: 500, gst: 18 }, { amt: 200, gst: 5 }]), { amt: 700, gst: 100 });
  assert.equal(B.lineMarkup({ qty: 50, rate: 10 }, 8).pct, 25);
  assert.equal(B.lineMarkup({ qty: 1, rate: 118, gst: 18 }, 80, true).pct, 25);
  assert.equal(B.lineMarkup({ qty: 1, rate: 100, disc: 10 }, 100).pct, -10);
  assert.equal(B.profitPct(25, 125, 100, 'markup'), 25);
});

test('delivery challan + bill for the same goods takes stock only once', () => {
  const db = { item: [{ id: 'a', opening: 100 }], stockmove: [], bill: [
    { id: 'c1', type: 'challan', date: '2026-12-01', cust: 'x', lines: [{ item: 'a', qty: 50 }] },
    { id: 'b1', type: 'invoice', date: '2026-12-02', cust: 'x', dc: ['c1'], lines: [{ item: 'a', qty: 60 }] },
  ] };
  assert.equal(B.stockOf(db).a, 40); // 50 at challan + only the extra 10 at the bill
  assert.equal(B.dcOpen(db, 'x').length, 0);
  db.bill[1].lines[0].qty = 30; assert.equal(B.stockOf(db).a, 50); assert.equal(B.dcStatus(db).left.c1.a, 20); assert.equal(B.dcOpen(db, 'x').length, 1);
  db.bill[1].dc = []; assert.equal(B.stockOf(db).a, 20); // not linked → taken twice
});
