import test from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../public/lib/biz.js';
import { canWrite, canRead, canReadKind, clsOf, needsApproval } from '../public/lib/roles.js';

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

test('old entries that repeat an app bill / purchase / expense are found once each', () => {
  const db = { customer: [{ id: 'c1', name: 'Nathan Electricals' }, { id: 'c2', name: 'Kumar Store' }], supplier: [{ id: 's1', name: 'Alpha Lights' }],
    bill: [{ id: 'b1', type: 'invoice', no: 'LRV-1', date: '2026-12-24', cust: 'c1', taxable: 5000, total: 5900 }, { id: 'b2', type: 'cash', no: 'LRV-2', date: '2026-12-22', cust: 'c2', taxable: 300, total: 300 }, { id: 'b3', type: 'estimate', date: '2026-12-26', cust_name: 'Velan', total: 450 }],
    purchase: [{ id: 'p1', supplier: 's1', bill_no: '55', date: '2026-12-01', taxable: 8000, total: 8000 }], expense: [{ id: 'e1', cat: 'rent', amount: 1500, date: '2026-12-22' }], staffpay: [{ id: 'y1', kind: 'salary', name: 'Staff', amount: 6000, date: '2026-12-05' }],
    hist: [{ id: 'h1', type: 'sale', date: '2026-12-24', party: 'Natan Electricals', amount: 5000, note: 'Bill 20' }, { id: 'h2', type: 'sale', date: '2026-12-22', party: 'Kumar Store', amount: 300, note: 'Bill 19' }, { id: 'h3', type: 'sale', date: '2026-12-18', party: 'Kumar Store', amount: 300, note: 'Bill 18' },
      { id: 'h4', type: 'sale', date: '2026-12-26', party: 'Velan Electricals', amount: 450, note: 'Bill 21' }, { id: 'h5', type: 'purchase', date: '2026-11-26', party: 'Alpha Lights', amount: 8000, note: 'Invoice 55' }, { id: 'h6', type: 'purchase', date: '2026-10-29', party: 'Alpha Lights', amount: 7000, note: 'Invoice 77' },
      { id: 'h7', type: 'expense', cat: 'Rent', date: '2026-12-24', party: '', amount: 1500, note: 'Office' }, { id: 'h8', type: 'expense', cat: 'Salary', date: '2026-12-24', party: '', amount: 6000, note: 'Salesman' }] };
  const d = B.histDups(db); assert.deepEqual(d.map((x) => x.h.id).sort(), ['h1', 'h2', 'h5', 'h7', 'h8']); assert.ok(d.every((x) => x.sure));
  db.hist[0].nodup = true; assert.ok(!B.histDups(db).some((x) => x.h.id === 'h1'));
  assert.equal(B.sameName('Selvam Electricals', 'Salvam Electricals'), true); assert.equal(B.sameName('Mani Store', 'Murali Store'), false); assert.equal(B.sameName('Karthik Electricals', 'Banumathi Electricals'), false);
  const h = { type: 'sale', date: '2026-01-01', party: 'A Store', amount: 100 }; // twice in the old books
  assert.equal(B.histDups({ hist: [{ ...h, id: '1', note: 'Bill 5' }, { ...h, id: '2', note: 'Bill 6' }] }).length, 0); assert.equal(B.histDups({ hist: [{ ...h, id: '1', note: 'x' }, { ...h, id: '2', note: 'x' }] }).length, 1);
});

test('co-admin sees money but edits / deletes wait for the admin and access stays with the admin', () => {
  const r = ['coadmin']; assert.ok(canRead(r, 'fin')); assert.ok(canWrite(r, 'purchase')); for (const k of ['setting', 'finsetting', 'catalog']) assert.ok(!canWrite(r, k));
  for (const k of ['item', 'customer', 'bill', 'hist']) { assert.ok(needsApproval(r, k, 'edit')); assert.ok(needsApproval(r, k, 'delete')); }
  assert.ok(needsApproval(['coadmin', 'accountant'], 'customer', 'edit')); assert.ok(!needsApproval(['admin'], 'bill', 'delete')); assert.ok(!needsApproval(['accountant'], 'customer', 'edit'));
});
test('ideas come only from the numbers', () => {
  const h = (date, type, amount, party = '', cat = '') => ({ id: date + type + party, date, type, amount, party, cat }); const hist = [];
  for (const m of ['05', '06', '07']) hist.push(h(`2026-${m}-02`, 'sale', 1000, 'Old Buyer Electricals'), h(`2026-${m}-03`, 'expense', 400, '', 'Salary')); for (const m of ['08', '09', '10']) hist.push(h(`2026-${m}-02`, 'sale', 2000, 'Natan Electricals'), h(`2026-${m}-03`, 'expense', 400, '', 'Salary'));
  const db = { hist, bill: [], purchase: [], expense: [], customer: [], payment: [] }; const k = B.bizIdeas(db, B.history(db), { t: '2026-11-10', stockValue: 9000 }); const by = Object.fromEntries(k.map((x) => [x.k, x.text]));
  assert.match(by.trend, /100% கூடி/); assert.match(by.quiet, /Old Buyer/); assert.doesNotMatch(by.quiet, /Natan/); assert.match(by.stock, /4\.5 மாச/); assert.match(by.fixed, /₹20 /); assert.equal(B.bizIdeas({ hist: [], bill: [], purchase: [], expense: [] }).length, 0);
});

test('old-book bills and receipts move the party balance, not the profit', () => {
  const db = { customer: [{ id: 'c1', name: 'Jeyam Electricals' }], supplier: [{ id: 's1', name: 'Calyx' }], bill: [], payment: [], purchase: [], suppay: [], expense: [],
    hist: [{ id: 1, type: 'sale', party: 'Jeyam Electricals', amount: 25000, date: '2025-03-18' }, { id: 2, type: 'receipt', party: 'jeyam electrical', amount: 20000, date: '2025-04-01' }, { id: 3, type: 'purchase', party: 'Calyx', amount: 9500, date: '2026-12-12' }, { id: 4, type: 'paid', party: 'Calyx', amount: 3000, date: '2026-12-12' }] };
  assert.equal(B.customerBalances(db).c1, 5000); assert.equal(B.supplierBalances(db).s1, 6500); assert.equal(B.ledger(db, 'c1').at(-1).bal, 5000);
  assert.equal(B.history(db).tot.sale, 25000); assert.deepEqual(B.histRows([['Date', 'Type', 'Party', 'Amount'], ['01/04/2025', 'Receipt', 'Jeyam', '200']])[0].type, 'receipt');
});

test('received money counts payments and old receipts, not returns / less', () => {
  const r = B.received({ payment: [{ date: '2026-12-01', amount: 200 }, { date: '2026-12-02', amount: 50, dir: 'out' }], hist: [{ type: 'receipt', date: '2026-11-05', amount: 1000, note: 'Receipt 7' }, { type: 'receipt', date: '2026-11-06', amount: 300, note: 'Bill 9: less கழிச்சு வாங்கினது' },
    { type: 'receipt', date: '2026-11-07', amount: 400, note: 'Material return' }, { type: 'receipt', date: '2026-11-08', amount: 10, note: 'Less' }, { type: 'receipt', date: '2026-11-08', amount: 70, note: 'சரிக்கட்டல்: x' }, { type: 'sale', date: '2026-11-08', amount: 999 }] });
  assert.equal(r.total, 1500); assert.equal(r.other, 480); assert.equal(r.M['2026-11'], 1300); assert.equal(r.M['2026-12'], 200);
});
test('business history is only for the admin and the co-admin; the accountant gets party bills / receipts', () => {
  assert.ok(canReadKind(['admin'], 'hist', 'fin')); assert.ok(canReadKind(['coadmin'], 'hist', 'fin'));
  for (const r of ['accountant', 'billing', 'stock', 'sales']) assert.ok(!canReadKind([r], 'hist', 'fin'));
  for (const r of ['billing', 'stock', 'sales']) { assert.ok(!canReadKind([r], 'hist', 'party')); assert.ok(!canWrite([r], 'hist')); }
  assert.ok(canReadKind(['accountant'], 'hist', 'party')); assert.equal(clsOf('hist', { type: 'receipt' }), 'party'); assert.equal(clsOf('hist', { type: 'expense' }), 'fin'); assert.equal(clsOf('bill', { type: 'sale' }), 'ops');
  assert.ok(!needsApproval(['accountant'], 'payment', 'edit')); assert.ok(!needsApproval(['accountant'], 'hist', 'edit')); assert.ok(needsApproval(['accountant'], 'payment', 'delete')); assert.ok(needsApproval(['accountant'], 'bill', 'edit')); assert.ok(needsApproval(['billing'], 'payment', 'edit'));
});
test('party check finds money entered twice and more received than billed', () => {
  const db = { customer: [{ id: 'c1', name: 'Test Shop' }, { id: 'c2', name: 'Other Shop' }], bill: [], payment: [{ id: 'p1', cust: 'c1', date: '2026-05-10', amount: 500, mode: 'cash' }], hist: [{ id: 'h1', type: 'sale', party: 'Test Shop', date: '2026-05-01', amount: 900 }, { id: 'h2', type: 'receipt', party: 'Test Shop', date: '2026-05-08', amount: 500 }, { id: 'h3', type: 'sale', party: 'Other Shop', date: '2026-05-01', amount: 100 }] };
  const p = B.partyProblems(db); assert.deepEqual(p.c1.map((x) => x.k), ['dup', 'over']); assert.equal(p.c1[1].amount, 100); assert.ok(!p.c2);
  assert.equal(B.samePay(db, 'c1', 500, '2026-05-11').length, 2); assert.equal(B.samePay(db, 'c1', 500, '2026-07-12').length, 0);
  db.hist[1].nodup = true; db.payment[0].nodup = true; assert.deepEqual(B.partyProblems(db).c1.map((x) => x.k), ['over']);
});
test('all bills: old books and app bills together, oldest bill cleared first', () => {
  const db = { customer: [{ id: 'c1', name: 'Test Shop', opening: 100 }], hist: [{ id: 'h1', type: 'sale', party: 'Test Shop', date: '2026-07-01', amount: 1000, note: 'Bill 79' }, { id: 'h2', type: 'sale', party: 'Test Shop', date: '2026-08-01', amount: 500, note: 'Bill 110' }, { id: 'h3', type: 'receipt', party: 'Test Shop', date: '2026-09-01', amount: 1200 }, { id: 'h4', type: 'sale', party: 'Nobody', date: '2026-07-02', amount: 50 }],
    bill: [{ id: 'b1', type: 'cash', no: 'C1', cust: 'c1', date: '2026-12-01', total: 300 }, { id: 'b2', type: 'cash', no: 'C2', cust: 'c1', date: '2026-12-05', total: 200 }], payment: [{ id: 'p1', cust: 'c1', date: '2026-12-05', amount: 200, bills: [{ bill: 'b2', amt: 200 }] }] };
  const l = Object.fromEntries(B.allBills(db).map((x) => [x.id, x])); assert.equal(l.h1.due, 0); assert.equal(l.h1.no, 'Bill 79'); assert.equal(l.h2.due, 400); assert.equal(l.b1.due, 300); assert.equal(l.b2.due, 0); assert.equal(l.h4.due, null);
  assert.equal(l.h2.due + l.b1.due, B.customerBalances(db).c1);
});
