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
