import assert from 'node:assert/strict';
import test from 'node:test';
import * as C from '../public/lib/calc.js';
import { parseBankSms, parseChatEntry, chatIntent } from '../public/lib/text.js';

const P = C.DEFAULT_PREFS;

test('debt plan: avalanche beats minimum, snowball pays smallest first', () => {
  const debts = [
    { id: 1, name: 'Card', balance: 50000, rate: 36, emi: 3000 },
    { id: 2, name: 'Personal', balance: 200000, rate: 14, emi: 7000 },
    { id: 3, name: 'Gold', balance: 20000, rate: 9, emi: 2000 },
  ];
  const c = C.debtCompare(debts, 5000, '2026-12-14');
  assert.ok(c.avalanche.ok && c.snowball.ok && c.minimum_only.ok);
  assert.ok(c.avalanche.months < c.minimum_only.months);
  assert.ok(c.avalanche.total_interest <= c.snowball.total_interest);
  const card = c.avalanche.debts.find((d) => d.name === 'Card');
  const gold = c.snowball.debts.find((d) => d.name === 'Gold');
  assert.ok(card.months <= c.avalanche.debts.find((d) => d.name === 'Personal').months);
  assert.ok(gold.months <= c.snowball.debts.find((d) => d.name === 'Card').months);
});

test('debt plan flags EMI below interest', () => {
  const r = C.debtPlan([{ id: 1, name: 'X', balance: 100000, rate: 24, emi: 1000 }], 0);
  assert.equal(r.ok, false);
});

test('cash plan waterfall', () => {
  const prefs = { ...P, salary_qar: 10000, monthly_essentials_inr: 50000, emergency_months: 3 };
  const p = C.cashPlan({ prefs, debts: [{ balance: 50000, rate: 36, emi: 5000 }], assets: [{ kind: 'emergency', value: 1000000, currency: 'INR', name: 'EF' }], txns: [], fx: 23, today: '2026-12-14' });
  assert.equal(p.income, 230000);
  assert.equal(p.emergency.gap, 0);
  assert.equal(p.steps[3].amount, 50000); // high-interest debt gets extra
  assert.equal(p.steps[4].amount, 230000 - 5000 - 50000 - 50000);
  assert.equal(p.invest_ready, false);
  assert.equal(C.affordability(10000, p).ok, true);
  assert.equal(C.affordability(10000000, p).ok, false);
});

test('stock plan reorder + supplier', () => {
  const items = [{ id: 1, name: 'LED 9W', unit: 'pcs', qty: 20, cost: 50, price: 70, reorder_level: 30 }];
  const moves = [
    { item_id: 1, date: '2026-12-01', kind: 'sell', qty: 60, rate: 70 },
    { item_id: 1, date: '2026-11-20', kind: 'buy', qty: 80, rate: 52, party: 'A' },
    { item_id: 1, date: '2026-11-25', kind: 'buy', qty: 10, rate: 48, party: 'B' },
  ];
  const [s] = C.stockPlan(items, moves, '2026-12-14', P);
  assert.equal(s.reorder, true);
  assert.equal(s.daily_sales, 2);
  assert.ok(s.suggest_qty >= 54);
  assert.equal(s.best_supplier.party, 'B');
});

test('trading stats + stop', () => {
  const trades = [
    { id: 1, date: '2026-12-14', pnl: -6000, charges: 100, setup: 'OB' },
    { id: 2, date: '2026-12-10', pnl: 9000, charges: 100, setup: 'FVG' },
  ];
  const t = C.tradingStats(trades, '2026-12-14', P, 100000);
  assert.equal(t.today, -6100);
  assert.equal(t.stop_today, true);
  assert.equal(t.win_rate, 50);
  assert.equal(t.risk_per_trade, 1000);
});

test('goals + tax + fmt', () => {
  const g = C.goalsPlan([{ id: 1, name: 'House', target: 5000000, target_date: '2031-12-14', saved: 0, priority: 1, inflation: 6, created: '2026-12-14' }], '2026-12-14', P);
  assert.ok(g[0].target_future > 6500000 && g[0].monthly_needed > 0);
  const tx = C.taxSummary({ trades: [], moves: [], items: [], indiaDays: [{ from_date: '2026-05-01', to_date: '2026-05-30' }], today: '2026-12-14', prefs: P });
  assert.equal(tx.india_days, 30); assert.equal(tx.fy, 'FY 2026-27'); assert.equal(tx.advance_tax_next.date, '2026-12-15');
  assert.equal(C.fmt(12345678), '1,23,45,678');
});

test('bank sms parsing', () => {
  let s = parseBankSms('Rs.1,250.00 debited from A/c XX1234 on 14-12-26 to VPA swiggy@icici. Avl Bal Rs 5,000');
  assert.equal(s.amount, 1250); assert.equal(s.kind, 'out'); assert.equal(s.currency, 'INR'); assert.equal(s.category, 'food');
  s = parseBankSms('Your account has been credited with QAR 9,500.00 Salary');
  assert.equal(s.amount, 9500); assert.equal(s.kind, 'in'); assert.equal(s.currency, 'QAR');
  s = parseBankSms('Purchase of QAR 45.50 at WOQOD PETROL STATION with card ending 1234');
  assert.equal(s.kind, 'out'); assert.equal(s.category, 'fuel');
  assert.equal(parseBankSms('Your OTP is 123456 for Rs 500'), null);
  assert.equal(parseBankSms('EMI of Rs 5000 will be debited on 5th'), null);
});

test('chat parsing', () => {
  let e = parseChatEntry('petrol 50 QAR');
  assert.deepEqual([e.amount, e.currency, e.kind, e.area], [50, 'QAR', 'out', 'personal']);
  e = parseChatEntry('sales 25000');
  assert.deepEqual([e.kind, e.area], ['in', 'business']);
  e = parseChatEntry('சம்பளம் 9000 QAR வந்தது');
  assert.equal(e.kind, 'in');
  assert.equal(chatIntent('2L stock வாங்கலாமா').amount, 200000);
  assert.equal(chatIntent('கடன் எப்போ முடியும்').intent, 'debt');
  assert.equal(chatIntent('இந்த மாசம் மிச்சம்?').intent, 'month');
});

import * as Z from '../public/lib/zk.js';
test('zero-knowledge crypto round trips', async () => {
  const mk = Z.rand(32); const keys = await Z.masterKeys(mk);
  const salt = Z.b64u(Z.rand(16));
  const a = await Z.splitSecret(await Z.passwordSecret('my long password 123', salt, 1000));
  const b = await Z.splitSecret(await Z.passwordSecret('my long password 123', salt, 1000));
  const w = await Z.splitSecret(await Z.passwordSecret('wrong password 1234', salt, 1000));
  assert.equal(a.auth, b.auth); assert.notEqual(a.auth, w.auth);
  const wrapped = await Z.sealBytes(a.wrap, mk);
  assert.deepEqual([...await Z.openBytes(b.wrap, wrapped)], [...mk]);
  await assert.rejects(() => Z.openBytes(w.wrap, wrapped));
  const blob = await Z.sealJson(keys.vault, { txns: [{ amount: 500 }] });
  assert.ok(!blob.includes('500'));
  assert.equal((await Z.openJson((await Z.masterKeys(mk)).vault, blob)).txns[0].amount, 500);
  const ib = await Z.makeInboxKeys();
  const sealed = await Z.eciesSeal(ib.pubJwk, { text: 'Rs 500 debited' });
  assert.ok(!sealed.includes('debited'));
  assert.equal((await Z.eciesOpen(ib.privJwk, sealed)).text, 'Rs 500 debited');
  const other = await Z.makeInboxKeys();
  await assert.rejects(() => Z.eciesOpen(other.privJwk, sealed));
});

test('chat balance vs entry', () => {
  assert.equal(chatIntent('Ipa account la irukku 186 QAR').intent, 'balance');
  assert.equal(chatIntent('balance 5000').intent, 'balance');
  assert.equal(chatIntent('petrol 50 QAR').intent, 'entry');
  assert.equal(parseChatEntry('sambalam 9000 QAR vanthuchu').kind, 'in');
});

import { parseStatementRows, parsePdfLines, parseDate } from '../public/lib/statement.js';
test('statement parsing', () => {
  assert.equal(parseDate('14/12/2026'), '2026-12-14');
  assert.equal(parseDate('05-Dec-26'), '2026-12-05');
  assert.equal(parseDate(46005), '2025-12-14');
  const rows = [['HDFC BANK'], ['Statement of account'], ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
    ['01/12/26', 'UPI-SWIGGY-123', '0001', '01/12/26', '450.00', '', '10,550.00'], ['02/12/26', 'NEFT SALARY', '0002', '02/12/26', '', '50,000.00', '60,550.00'], ['', 'total', '', '', '', '', '']];
  const p = parseStatementRows(rows);
  assert.equal(p.length, 2); assert.deepEqual([p[0].kind, p[0].amount, p[1].kind, p[1].amount], ['out', 450, 'in', 50000]);
  const q = parseStatementRows([['Transaction Date', 'Description', 'Amount', 'Type'], ['2026-12-03', 'LULU', '120.50', 'DR'], ['2026-12-04', 'SALARY', '9,000.00', 'CR']]);
  assert.deepEqual(q.map((x) => x.kind), ['out', 'in']);
  const pdf = parsePdfLines(['Opening Balance 10,000.00', '01/12/2026 UPI/SWIGGY/123 450.00 9,550.00', '02/12/2026 NEFT SALARY ACME 50,000.00 59,550.00', 'Page 1 of 2']);
  assert.deepEqual(pdf.map((x) => [x.kind, x.amount]), [['out', 450], ['in', 50000]]);
});

test('sms account + balance extraction', () => {
  let s = parseBankSms('Rs.1,250.00 debited from A/c XX1234 on 14-12-26 to VPA swiggy@icici. Avl Bal Rs 5,000.50');
  assert.equal(s.last4, '1234'); assert.equal(s.balance, 5000.5);
  s = parseBankSms('INR 500 credited to your account ending 9876. Available balance: INR 12,345.00');
  assert.equal(s.last4, '9876'); assert.equal(s.balance, 12345); assert.equal(s.kind, 'in');
  s = parseBankSms('Purchase of QAR 45.50 at WOQOD with card ending 4321');
  assert.equal(s.last4, '4321'); assert.equal(s.balance, null);
});

import { parseReceipt, parseNoteLines } from '../public/lib/receipt.js';
test('receipt + handwritten note parsing', () => {
  const r = parseReceipt('LULU HYPERMARKET\nDoha Qatar\nDate: 14/12/2026\nMilk 2 x 6.50 13.00\nBread 4.25\nSub Total 17.25\nTOTAL QAR 17.25\nCash 20.00');
  assert.equal(r.amount, 17.25); assert.equal(r.date, '2026-12-14'); assert.equal(r.merchant, 'LULU HYPERMARKET'); assert.equal(r.currency, 'QAR');
  const n = parseNoteLines('14/12\npetrol 200\nsales 25000\nபால் 50');
  assert.deepEqual(n.map((x) => [x.amount, x.kind, x.area]), [[200, 'out', 'personal'], [25000, 'in', 'business'], [50, 'out', 'personal']]);
});

test('bank email with OTP footer is still a transaction', () => {
  const s = parseBankSms('Dear Customer, Rs.250.00 has been debited from account **4321 to VPA zomato@hdfc on 14-12-26. Your UPI transaction reference number is 434918876543. Please never share your OTP, PIN or password with anyone.');
  assert.ok(s); assert.equal(s.amount, 250); assert.equal(s.kind, 'out'); assert.equal(s.last4, '4321');
  assert.equal(parseBankSms('123456 is your OTP for txn of Rs 500 at Amazon'), null);
  assert.equal(parseBankSms('Your OTP is 123456 for Rs 500'), null);
});

test('amounts without commas (INR 3000.00) and party', () => {
  let s = parseBankSms('INR 3000.00 was debited from your A/c no. XX4819 on 14-12-2026 by UPI ref 1234567890.');
  assert.equal(s.amount, 3000); assert.equal(s.last4, '4819'); assert.ok(!/^your/i.test(s.party));
  s = parseBankSms('Rs 12500 debited from A/c XX1111 to VPA amazon@apl on 01-12-26');
  assert.equal(s.amount, 12500); assert.equal(s.party, 'amazon@apl');
  s = parseBankSms('QAR 1250.75 spent at CARREFOUR CITY CENTER on card ending 9999');
  assert.equal(s.amount, 1250.75); assert.equal(s.party, 'CARREFOUR CITY CENTER');
});

test('promotional mails are not transactions', () => {
  assert.equal(parseBankSms('Congratulations! Pre-approved personal loan up to Rs.5,00,000 credited instantly. Apply now'), null);
  assert.equal(parseBankSms('Get cashback up to Rs.500 on your credit card. T&C apply'), null);
  assert.ok(parseBankSms('INR 3000.00 was debited from your A/c no. XX4819.'));
  assert.ok(parseBankSms('Purchase of QAR 45.50 at WOQOD with card ending 1234'));
});

test('UPI ref number next to "never share your OTP" footer is not an OTP', () => {
  const mail = 'INR 3000.00 was debited from your A/c no. XX4819. Dear Customer, INR 3000.00 was debited from your A/c no. XX4819 on 13-12-26 by UPI/DR/434912/RAMESH. Never share your OTP, PIN or CVV.';
  const s = parseBankSms(mail); assert.ok(s); assert.equal(s.amount, 3000); assert.equal(s.kind, 'out');
  assert.equal(parseBankSms('OTP 123456 for purchase of Rs 500 at Amazon. Do not share.'), null);
  assert.equal(parseBankSms('483920 is your OTP for txn of INR 999 on card XX1111'), null);
});

test('payee from UPI ref, fallback note', () => {
  assert.equal(parseBankSms('INR 3000.00 was debited from your A/c no. XX4819 on 13-12-26 by UPI/DR/434912/RAMESH KUMAR. Never share your OTP').party, 'RAMESH KUMAR');
});

test('debt by chat', async () => {
  const { parseDebtEntry, chatIntent } = await import('../public/lib/text.js');
  const a = parseDebtEntry('Kumaresan kadan 2 lakh 2 rupees vatti 10th');
  assert.equal(a.name, 'Kumaresan'); assert.equal(a.balance, 200000); assert.equal(a.rate, 24); assert.equal(a.due_day, 10);
  const b = parseDebtEntry('HDFC personal loan 350000 14% year emi 12000 5th date');
  assert.equal(b.balance, 350000); assert.equal(b.rate, 14); assert.equal(b.emi, 12000); assert.equal(b.due_day, 5); assert.ok(/HDFC/.test(b.name));
  const c = parseDebtEntry('குமரேசன் கடன் 50000 1.5 வட்டி');
  assert.equal(c.name, 'குமரேசன்'); assert.equal(c.balance, 50000); assert.equal(c.rate, 18);
  assert.equal(chatIntent('kadan eppo mudiyum').intent, 'debt');
  assert.equal(chatIntent('Kumaresan kadan 2 lakh 2 rupees vatti').intent, 'debt_add');
  assert.equal(chatIntent('petrol 50 QAR').intent, 'entry');
});

test('receipt total: skips qty/cash, next-line total, OCR digit slips', async () => {
  const { parseReceipt } = await import('../public/lib/receipt.js');
  assert.equal(parseReceipt('SRI MURUGAN\nGRAND TOTAL Rs. 4,495.80\nTotal Qty: 16').amount, 4495.8);
  assert.equal(parseReceipt('LULU\nTOTAL QR 51.25\nCASH QR 60.00').amount, 51.25);
  assert.equal(parseReceipt('SHOP\nNet Amount\n1,250.00').amount, 1250);
  assert.equal(parseReceipt('KADAI\nTotal Rs 45O.0O\nPh 9876543210').amount, 450);
  const r = parseReceipt('Bill\nTotal Items 5\nAmount Payable 2,380');
  assert.equal(r.amount, 2380); assert.ok(!/Total/.test(r.merchant));
});

test('currency split: QAR on hand vs India net worth', async () => {
  const { currencySplit } = await import('../public/lib/calc.js');
  const r = currencySplit({ assets: [{ currency: 'QAR', kind: 'savings', value: 450 }, { currency: 'INR', kind: 'savings', value: 40000 }, { currency: 'INR', kind: 'fd', value: 100000 }], debts: [{ balance: 194000 }], items: [], dues: [], txns: [{ date: '2026-12-10', currency: 'QAR', kind: 'out', amount: 50 }, { date: '2026-12-11', currency: 'INR', kind: 'out', amount: 3000 }], fx: 23 }, '2026-12');
  assert.equal(r.qar.cash, 450); assert.equal(r.qar.out, 50); assert.equal(r.inr.cash, 40000); assert.equal(r.inr.out, 3000); assert.equal(r.inr.net, -54000);
});

test('minus balance by chat', async () => {
  const { parseChatEntry, chatIntent } = await import('../public/lib/text.js');
  for (const m of ['-1951.54 irukku', 'current account -1,951.54 irukku', '1951.54 minus la irukku']) { assert.equal(chatIntent(m).intent, 'balance', m); const e = parseChatEntry(m); assert.equal(e.amount, 1951.54, m); assert.equal(e.neg, true, m); }
  assert.equal(parseChatEntry('NRO 25000 irukku').neg, false);
  assert.equal(parseChatEntry('petrol 50 QAR').neg, false);
});

test('chat understands more Tanglish', async () => {
  const { chatIntent } = await import('../public/lib/text.js');
  const c = (m) => chatIntent(m).intent;
  assert.equal(c('Last ah potta entry ah delete pannu'), 'undo');
  assert.equal(chatIntent('#12 delete').id, 12);
  assert.equal(c('account la evlo irukku'), 'accounts');
  assert.equal(c('NRO la evlo irukku'), 'accounts');
  assert.equal(c('intha maasam selavu evlo'), 'spend');
  assert.equal(c('net worth evlo'), 'networth');
  assert.equal(c('kadan evlo'), 'debt');
  assert.equal(c('petrol 50 QAR'), 'entry');
  assert.equal(c('NRO 25000 irukku'), 'balance');
  assert.equal(c('2 lakh stock vangalama'), 'afford');
  assert.equal(c('Kumaresan kadan 2 lakh 2 rupees vatti'), 'debt_add');
});

test('money receipt voucher (handwritten, via Live Text)', async () => {
  const { parseReceipt, wordsToNumber } = await import('../public/lib/receipt.js');
  assert.equal(wordsToNumber('Three thousand Seven hundred thirty only'), 3730);
  const r = parseReceipt('LORAV\nNo. 130\nDate. 15/12/26\nReceived with thanks from....Abinaya Traders.......\na sum of Rupees....One thousand only.......\nPending Amount...Three thousand Seven hundred thirty only\nagainst PART Payment of Bill No. 161 ....... Date 16/11/2026\nRs. 1000/-');
  assert.equal(r.amount, 1000); assert.equal(r.kind, 'in'); assert.equal(r.area, 'business'); assert.equal(r.merchant, 'Abinaya Traders'); assert.equal(r.pending, 3730); assert.equal(r.bill, '161');
  const t = parseReceipt('ceived with hans Jn FARIS\nPayment of Bill NO. .Ndokwveueeeee');
  assert.equal(t.kind, 'in'); assert.equal(t.bill, ''); assert.equal(t.amount, null);
});

test('daily summary: wanted vs unwanted, advice', async () => {
  const { dailySummary, summaryText, DEFAULT_PREFS } = await import('../public/lib/calc.js');
  const tx = (date, cat, amt, note) => ({ date, kind: 'out', area: 'personal', category: cat, amount: amt, currency: 'INR', amount_inr: amt, note });
  const s = dailySummary({ txns: [tx('2026-12-15', 'food', 800, 'zomato'), tx('2026-12-15', 'fuel', 500, 'petrol'), tx('2026-12-03', 'shopping', 6000, 'amazon'), tx('2026-12-02', 'rent', 8000, 'rent'), tx('2026-11-03', 'shopping', 1000, 'amazon')],
    assets: [{ name: 'AXIS NRO ••4819', kind: 'savings', currency: 'INR', value: 11333 }, { name: 'AXIS Current ••3519', kind: 'savings', currency: 'INR', value: -1951.54 }], debts: [], prefs: { ...DEFAULT_PREFS, monthly_essentials_inr: 20000 }, fx: 25, today: '2026-12-15' });
  assert.equal(s.today_out, 1300); assert.equal(s.month.unwanted, 6800); assert.equal(s.month.wanted, 8500);
  assert.ok(s.advice.some((a) => /minus/.test(a))); assert.ok(s.advice.some((a) => /தேவையில்லாத/.test(a))); assert.ok(s.advice.some((a) => /shopping/.test(a)));
  assert.ok(/India மொத்தம் ₹9,381/.test(summaryText(s)));
});

test('own-account transfers and entries before a fresh start do not count', async () => {
  const C = await import('../public/lib/calc.js');
  const tx = [
    { id: 1, date: '2026-12-10', kind: 'out', amount: 500, currency: 'INR', account: 1 },
    { id: 2, date: '2026-12-17', kind: 'out', amount: 6000, currency: 'INR', account: 1 },
    { id: 3, date: '2026-12-17', kind: 'in', amount: 6000, currency: 'INR', account: 2 },
    { id: 4, date: '2026-12-17', kind: 'out', amount: 250, currency: 'INR', account: 2 },
    { id: 5, date: '2026-12-17', kind: 'out', amount: 40, currency: 'QAR' },
  ];
  assert.deepEqual([...C.selfTransfers(tx)].sort(), [2, 3]);
  assert.deepEqual(C.liveTxns(tx).map((t) => t.id), [1, 4, 5]);
  assert.deepEqual(C.liveTxns(tx, { id: 4, date: '2026-12-17' }).map((t) => t.id), [5]);
});

test('interest-only loan: principal stays, plan shows what extra closes it', async () => {
  const C = await import('../public/lib/calc.js'); const T = await import('../public/lib/text.js');
  const d = T.parseDebtEntry('Ravi kitta 80000 kadan 5 rupees vatti mattum');
  assert.deepEqual([d.balance, d.rate, d.emi, d.type], [80000, 60, 4000, 'interest_only']);
  assert.equal(C.isInterestOnly({ balance: 80000, rate: 60, emi: 4000 }), true);
  assert.equal(C.isInterestOnly({ balance: 200000, rate: 12, emi: 6000 }), false);
  const i = C.interestOnlyInfo({ name: 'Ravi', balance: 80000, rate: 60, emi: 4000 });
  assert.deepEqual([i.monthly_interest, i.yearly_interest, i.monthly_rate], [4000, 48000, 5]);
  assert.deepEqual([i.lump, i.options.find((o) => o.save === 10000).months, i.options.find((o) => o.save === 10000).interest], [true, 8, 32000]);
  assert.equal(C.interestOnlyInfo({ balance: 80000, rate: 60, emi: 4000, repay: 'part' }, [10000]).options[0].months, 7);
  const p = C.debtPlan([{ id: 1, name: 'Ravi', balance: 80000, rate: 60, emi: 4000 }], 10000, 'avalanche', '2026-12-18');
  assert.deepEqual([p.ok, p.months, p.total_interest], [true, 8, 32000]);
});
