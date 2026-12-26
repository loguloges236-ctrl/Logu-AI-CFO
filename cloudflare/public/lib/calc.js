// Logu AI CFO — pure calculation engine (no AI, no network). All money in INR unless noted.

export const DEFAULT_PREFS = {
  fx_fallback: 23,               // QAR -> INR if no live rate yet
  salary_qar: 0,
  salary_day: 1,
  monthly_essentials_inr: 30000, // rent, food, family etc. (without EMI)
  emergency_months: 6,
  invest_rate_threshold: 12,     // debts above this % are cleared before investing
  debt_strategy: 'avalanche',    // avalanche | snowball
  extra_debt_payment: 0,         // extra INR per month towards debt
  risk_pct: 1,
  daily_loss_limit: 5000,
  weekly_loss_limit: 15000,
  trading_capital_pct: 20,
  profit_target: 20000,          // monthly trading profit above this -> withdraw alert
  drawdown_alert_pct: 10,
  rate_target: 0,                // QAR->INR rate alert (0 = off)
  stock_target_days: 30,
  stock_lead_days: 7,
  dead_stock_days: 90,
  gst_due_day: 20,
  nri_days_warn: 150,
  alert_emi_days: 3,
  retire_age: 55,
  current_age: 35,
  retire_monthly_need: 50000,
  expected_return: 10,
  inflation: 6,
  summary_hour: 21,              // daily summary notification time (Qatar hour, 0-23)
};

export const round = (n, d = 0) => { const f = 10 ** d; return Math.round((Number(n) || 0) * f) / f; };
export const ymd = (d) => d.toISOString().slice(0, 10);
export const parseDate = (s) => new Date(s + 'T00:00:00Z');
export const addDays = (s, n) => { const d = parseDate(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
export const daysBetween = (a, b) => Math.round((parseDate(b) - parseDate(a)) / 86400000);
export const monthKey = (s) => s.slice(0, 7);
export function addMonths(s, n) {
  const d = parseDate(s); const day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last)); return ymd(d);
}
// Local "today" for a UTC offset in hours (Qatar = 3, India = 5.5)
export const todayAt = (offsetH, now = new Date()) => ymd(new Date(now.getTime() + offsetH * 3600000));

export function toInr(amount, currency, fx) {
  return currency === 'QAR' ? round(amount * fx, 2) : round(amount, 2);
}

// money moved between the owner's own accounts (NRE → NRO, NRO → Current…) is not spend or income:
// an "out" from one account and an "in" to another, same amount and currency, within 2 days
export function selfTransfers(txns) {
  const ids = new Set(); const used = new Set(); const day = (d) => Date.parse(d + 'T00:00:00Z') / 86400000;
  const ins = txns.filter((t) => t.kind === 'in' && t.account);
  for (const o of txns) { if (o.kind !== 'out' || !o.account) continue;
    const m = ins.find((i) => !used.has(i.id) && i.account !== o.account && i.currency === o.currency && Math.abs(i.amount - o.amount) < 0.5 && Math.abs(day(i.date) - day(o.date)) <= 2);
    if (m) { used.add(m.id); ids.add(o.id); ids.add(m.id); } }
  return ids;
}
// what counts: entries after the owner's fresh start, without own-account transfers
export function liveTxns(txns, fresh) {
  const self = selfTransfers(txns);
  return txns.filter((t) => (!fresh || (t.id > fresh.id && t.date >= fresh.date)) && !self.has(t.id));
}

// ---------- Feature 1: dashboard ----------
export function monthSummary(txns, month) {
  const areas = { personal: { in: 0, out: 0 }, business: { in: 0, out: 0 }, trading: { in: 0, out: 0 } };
  for (const t of txns) {
    if (monthKey(t.date) !== month) continue;
    const a = areas[t.area] || (areas[t.area] = { in: 0, out: 0 });
    a[t.kind === 'in' ? 'in' : 'out'] += t.amount_inr;
  }
  const total = { in: 0, out: 0 };
  for (const k of Object.keys(areas)) {
    areas[k].net = round(areas[k].in - areas[k].out);
    areas[k].in = round(areas[k].in); areas[k].out = round(areas[k].out);
    total.in += areas[k].in; total.out += areas[k].out;
  }
  return { month, areas, total: { in: round(total.in), out: round(total.out), net: round(total.in - total.out) } };
}

export function stockValue(items) {
  return round(items.reduce((s, i) => s + Math.max(0, i.qty) * i.cost, 0));
}

export function netWorth({ assets, debts, items, dues, fx }) {
  const byArea = { personal: 0, business: 0, trading: 0 };
  for (const a of assets) byArea[a.area] = (byArea[a.area] || 0) + toInr(a.value, a.currency, fx);
  byArea.business += stockValue(items);
  for (const d of dues) if (!d.paid) byArea.business += d.kind === 'receivable' ? d.amount : -d.amount;
  for (const d of debts) byArea[d.area] = (byArea[d.area] || 0) - d.balance;
  const total = Object.values(byArea).reduce((s, v) => s + v, 0);
  return { byArea: Object.fromEntries(Object.entries(byArea).map(([k, v]) => [k, round(v)])), total: round(total), total_qar: round(total / fx) };
}


// Net worth split by currency: what is in Qatar (QAR) and what is in India (INR), each in its own money
export function currencySplit({ assets, debts, items, dues, txns, fx }, month) {
  const q = { cash: 0, in: 0, out: 0 }, r = { cash: 0, other: 0, stock: stockValue(items), dues: 0, debts: 0, in: 0, out: 0 };
  for (const a of assets) {
    if (a.currency === 'QAR') q.cash += a.value;
    else if (['savings', 'cash', 'emergency'].includes(a.kind)) r.cash += a.value; else r.other += a.value;
  }
  for (const d of dues) if (!d.paid) r.dues += d.kind === 'receivable' ? d.amount : -d.amount;
  for (const d of debts) r.debts += d.balance;
  for (const t of txns) if (t.date.slice(0, 7) === month) { const b = t.currency === 'QAR' ? q : r; b[t.kind === 'in' ? 'in' : 'out'] += t.amount; }
  const r_net = r.cash + r.other + r.stock + r.dues - r.debts;
  return { qar: { ...q, cash: round(q.cash), net: round(q.cash), in_inr: round(q.cash * fx) }, inr: { ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, round(v)])), net: round(r_net) } };
}

// ---------- Feature 2: debt planner ----------
// Simulates month by month. Freed EMIs roll over into the target debt.
// interest-only loan (private "vatti" loan): the monthly payment is just the interest, the principal never comes down
export const monthlyInterest = (d) => (d.balance || 0) * (d.rate || 0) / 1200;
export const isInterestOnly = (d) => d.type === 'interest_only' || (d.type !== 'emi' && d.balance > 0 && d.rate > 0 && d.emi > 0 && Math.abs(d.emi - monthlyInterest(d)) <= Math.max(1, monthlyInterest(d) * 0.02));
// lump: the lender takes the principal back only in one go — save every month, close it when the savings reach the principal
export function interestOnlyInfo(d, extras = [5000, 10000, 15000, 20000]) {
  const im = monthlyInterest(d);
  if (d.repay !== 'part') {
    const options = extras.map((x) => { const months = Math.ceil(d.balance / x); return { save: x, months, interest: round(months * im) }; });
    return { id: d.id, name: d.name, lump: true, principal: round(d.balance), monthly_rate: round(d.rate / 12 * 100) / 100, rate: d.rate, monthly_interest: round(im), yearly_interest: round(im * 12), payment: round(d.emi || im), options };
  }
  const options = extras.map((x) => { let bal = d.balance; let m = 0; let paid = 0;
    while (bal > 0.5 && m < 600) { m++; const i = bal * d.rate / 1200; paid += i; bal = bal + i - Math.min(bal + i, (d.emi || im) + x); }
    return { extra: x, months: m < 600 ? m : null, interest: round(paid) }; });
  return { id: d.id, name: d.name, principal: round(d.balance), monthly_rate: round(d.rate / 12 * 100) / 100, rate: d.rate, monthly_interest: round(im), yearly_interest: round(im * 12), payment: round(d.emi || im), options };
}
export function debtPlan(debts, extra = 0, strategy = 'avalanche', startDate = ymd(new Date())) {
  const ds = debts.filter((d) => d.balance > 0).map((d) => ({ id: d.id, name: d.name, bal: d.balance, rate: d.rate, emi: d.emi, paidOff: null, interest: 0, lump: isInterestOnly(d) && d.repay !== 'part', fund: 0 }));
  if (!ds.length) return { months: 0, debt_free_date: startDate, total_interest: 0, debts: [], ok: true };
  const order = () => ds.filter((d) => d.bal > 0.5).sort((a, b) => strategy === 'snowball' ? a.bal - b.bal : b.rate - a.rate || a.bal - b.bal);
  const budget = ds.reduce((s, d) => s + d.emi, 0) + extra;
  let m = 0; let totalInterest = 0;
  while (ds.some((d) => d.bal > 0.5) && m < 600) {
    m++;
    for (const d of ds) if (d.bal > 0.5) { const i = d.bal * d.rate / 1200; d.bal += i; d.interest += i; totalInterest += i; }
    let left = budget;
    for (const d of ds) if (d.bal > 0.5) { const p = Math.min(d.emi, d.bal, left); d.bal -= p; left -= p; }
    for (const d of order()) { if (left <= 0) break;
      if (d.lump) { const p = Math.min(Math.max(0, d.bal - d.fund), left); d.fund += p; left -= p; if (d.fund >= d.bal - 0.5) { d.bal = 0; d.fund = 0; } continue; }
      const p = Math.min(d.bal, left); d.bal -= p; left -= p; }
    for (const d of ds) if (d.bal <= 0.5 && !d.paidOff) d.paidOff = m;
  }
  const ok = m < 600;
  return {
    ok, months: m, debt_free_date: ok ? addMonths(startDate, m) : null, total_interest: round(totalInterest), monthly_budget: round(budget),
    debts: ds.map((d) => ({ id: d.id, name: d.name, months: d.paidOff, date: d.paidOff ? addMonths(startDate, d.paidOff) : null, interest: round(d.interest) })),
    note: ok ? '' : debts.some((d) => d.balance > 0 && isInterestOnly(d)) ? 'வட்டி மட்டும் கட்டுற கடன் இருக்கு — extra கட்டாம அசல் குறையாது' : 'EMI interest-ஐ கூட cover பண்ணல — EMI/extra கூட்டணும்',
  };
}

export function debtCompare(debts, extra, startDate) {
  const base = debtPlan(debts, 0, 'avalanche', startDate);
  const aval = debtPlan(debts, extra, 'avalanche', startDate);
  const snow = debtPlan(debts, extra, 'snowball', startDate);
  return { interest_only: debts.filter((d) => d.balance > 0 && isInterestOnly(d)).map((d) => interestOnlyInfo(d)), minimum_only: base, avalanche: aval, snowball: snow, months_saved: base.ok && aval.ok ? base.months - aval.months : null, interest_saved: base.ok && aval.ok ? round(base.total_interest - aval.total_interest) : null };
}

// ---------- Feature 2: monthly cash-flow waterfall + invest / withdraw timing ----------
const WITHDRAW_ORDER = ['cash', 'savings', 'liquid_mf', 'fd', 'trading_capital', 'gold', 'equity_mf', 'stocks', 'other', 'emergency'];
export function cashPlan({ prefs, debts, assets, txns, fx, today }) {
  const salary = round(prefs.salary_qar * fx);
  const months = [-1, -2, -3].map((n) => monthKey(addMonths(today, n)));
  const bizNet = months.map((m) => monthSummary(txns, m).areas.business.net);
  const bizAvg = round(bizNet.reduce((s, v) => s + v, 0) / 3);
  const income = salary + Math.max(0, bizAvg);
  const emi = round(debts.filter((d) => d.balance > 0).reduce((s, d) => s + d.emi, 0));
  const essentials = prefs.monthly_essentials_inr;
  const emergencyTarget = round(essentials * prefs.emergency_months + emi * prefs.emergency_months);
  const emergencyNow = round(assets.filter((a) => a.kind === 'emergency').reduce((s, a) => s + toInr(a.value, a.currency, fx), 0));
  const emergencyGap = Math.max(0, emergencyTarget - emergencyNow);
  const highDebts = debts.filter((d) => d.balance > 0 && d.rate > prefs.invest_rate_threshold);
  let left = income - emi - essentials;
  const steps = [];
  steps.push({ step: '1. EMI', amount: emi });
  steps.push({ step: '2. அவசிய செலவு', amount: essentials });
  const toEmergency = Math.max(0, Math.min(left, emergencyGap)); left -= toEmergency;
  steps.push({ step: '3. Emergency fund', amount: round(toEmergency) });
  const highBal = highDebts.reduce((s, d) => s + d.balance, 0);
  const toDebt = Math.max(0, Math.min(left, highBal)); left -= toDebt;
  steps.push({ step: '4. Extra கடன் payment', amount: round(toDebt) });
  const toInvest = Math.max(0, left);
  steps.push({ step: '5. Investment', amount: round(toInvest) });
  const investReady = emergencyGap <= 0 && highDebts.length === 0;
  let sipDate = addDays(`${today.slice(0, 8)}${String(Math.min(prefs.salary_day, 28)).padStart(2, '0')}`, 1);
  if (sipDate < today) sipDate = addMonths(sipDate, 1);
  const withdrawOrder = assets.filter((a) => a.value > 0).sort((a, b) => WITHDRAW_ORDER.indexOf(a.kind) - WITHDRAW_ORDER.indexOf(b.kind))
    .map((a) => ({ name: a.name, kind: a.kind, value_inr: toInr(a.value, a.currency, fx) }));
  return {
    income: round(income), salary_inr: salary, business_avg: bizAvg, emi, essentials, shortfall: income - emi - essentials < 0 ? round(emi + essentials - income) : 0,
    emergency: { target: emergencyTarget, now: emergencyNow, gap: round(emergencyGap) },
    steps, invest_ready: investReady,
    invest_reason: investReady ? 'Emergency fund ready, high-interest கடன் இல்லை — invest பண்ணலாம்' : emergencyGap > 0 ? 'முதல்ல emergency fund நிரப்பணும்' : `முதல்ல ${prefs.invest_rate_threshold}% மேல interest உள்ள கடன் அடைக்கணும்`,
    sip_date: sipDate, withdraw_order: withdrawOrder,
  };
}

// Can I spend X now? (chat + purchase check)
export function affordability(amount, plan) {
  const free = plan.steps.find((s) => s.step.startsWith('5'))?.amount || 0;
  const debtExtra = plan.steps.find((s) => s.step.startsWith('4'))?.amount || 0;
  if (amount <= free) return { ok: true, msg: `ஆமா Boss — இந்த மாசம் investment-க்கு ஒதுக்கின ₹${fmt(free)}-ல இருந்து வாங்கலாம். EMI, emergency பாதிக்காது.` };
  if (amount <= free + debtExtra) return { ok: 'partial', msg: `வாங்கலாம், ஆனா extra கடன் payment ₹${fmt(amount - free)} குறையும் — debt-free date தள்ளிப் போகும்.` };
  return { ok: false, msg: `இப்போ வேண்டாம் Boss — free பணம் ₹${fmt(free + debtExtra)} தான். ₹${fmt(amount)} வாங்கினா EMI/emergency பாதிக்கும்.` };
}

// ---------- Feature 2b: stock purchase planning ----------
export function stockPlan(items, moves, today, prefs) {
  const since30 = addDays(today, -30);
  return items.map((it) => {
    const mv = moves.filter((m) => m.item_id === it.id);
    const sold30 = mv.filter((m) => m.kind === 'sell' && m.date > since30).reduce((s, m) => s + m.qty, 0);
    const daily = sold30 / 30;
    const cover = daily > 0 ? round(it.qty / daily) : null;
    const lastSale = mv.filter((m) => m.kind === 'sell').map((m) => m.date).sort().pop() || null;
    const dead = it.qty > 0 && (!lastSale || daysBetween(lastSale, today) >= prefs.dead_stock_days) && mv.some((m) => m.kind !== 'sell' && daysBetween(m.date, today) >= prefs.dead_stock_days);
    const need = Math.max(0, Math.ceil(daily * (prefs.stock_target_days + prefs.stock_lead_days) - it.qty));
    const reorder = (it.reorder_level > 0 && it.qty <= it.reorder_level) || (cover !== null && cover <= prefs.stock_lead_days);
    const buys = mv.filter((m) => m.kind === 'buy' && m.rate > 0);
    const bySupplier = {};
    for (const b of buys) { const k = b.party || '-'; (bySupplier[k] = bySupplier[k] || []).push(b.rate); }
    const suppliers = Object.entries(bySupplier).map(([party, rates]) => ({ party, last_rate: rates[rates.length - 1], min_rate: Math.min(...rates) })).sort((a, b) => a.last_rate - b.last_rate);
    return {
      id: it.id, name: it.name, qty: it.qty, unit: it.unit, daily_sales: round(daily, 2), days_cover: cover, reorder,
      suggest_qty: reorder ? Math.max(need, it.reorder_level > 0 ? Math.ceil(it.reorder_level * 2 - it.qty) : 0) : 0,
      margin_pct: it.cost > 0 ? round((it.price - it.cost) / it.cost * 100, 1) : null,
      sold_30d_value: round(sold30 * it.price), dead, best_supplier: suppliers[0] || null, suppliers,
    };
  }).sort((a, b) => (b.reorder - a.reorder) || (b.sold_30d_value - a.sold_30d_value));
}

// ---------- Feature 3: trading ----------
export function tradingStats(trades, today, prefs, capital = 0) {
  const net = (t) => t.pnl - (t.charges || 0);
  const sorted = [...trades].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const sum = (arr) => round(arr.reduce((s, t) => s + net(t), 0));
  const weekStart = addDays(today, -((parseDate(today).getUTCDay() + 6) % 7));
  const todayT = sorted.filter((t) => t.date === today);
  const weekT = sorted.filter((t) => t.date >= weekStart);
  const monthT = sorted.filter((t) => monthKey(t.date) === monthKey(today));
  const wins = sorted.filter((t) => net(t) > 0); const losses = sorted.filter((t) => net(t) < 0);
  const avgWin = wins.length ? wins.reduce((s, t) => s + net(t), 0) / wins.length : 0;
  const avgLoss = losses.length ? -losses.reduce((s, t) => s + net(t), 0) / losses.length : 0;
  let cum = 0; let peak = 0; let maxDd = 0;
  for (const t of sorted) { cum += net(t); peak = Math.max(peak, cum); maxDd = Math.max(maxDd, peak - cum); }
  const ddNow = peak - cum;
  const bySetup = {};
  for (const t of sorted) { const k = t.setup || 'Other'; const s = bySetup[k] || (bySetup[k] = { setup: k, trades: 0, wins: 0, pnl: 0 }); s.trades++; if (net(t) > 0) s.wins++; s.pnl += net(t); }
  const setups = Object.values(bySetup).map((s) => ({ ...s, pnl: round(s.pnl), win_rate: round(s.wins / s.trades * 100) })).sort((a, b) => b.pnl - a.pnl);
  const todayPnl = sum(todayT); const weekPnl = sum(weekT); const monthPnl = sum(monthT);
  return {
    today: todayPnl, week: weekPnl, month: monthPnl, total: round(cum), trades: sorted.length,
    charges: round(sorted.reduce((s, t) => s + (t.charges || 0), 0)),
    win_rate: sorted.length ? round(wins.length / sorted.length * 100) : 0, avg_win: round(avgWin), avg_loss: round(avgLoss), avg_rr: avgLoss ? round(avgWin / avgLoss, 2) : null,
    max_drawdown: round(maxDd), drawdown_now: round(ddNow), drawdown_pct: capital > 0 ? round(ddNow / capital * 100, 1) : null,
    risk_per_trade: round(capital * prefs.risk_pct / 100),
    stop_today: todayPnl <= -prefs.daily_loss_limit, stop_week: weekPnl <= -prefs.weekly_loss_limit,
    withdraw_profit: monthPnl > prefs.profit_target ? round(monthPnl - prefs.profit_target) : 0,
    setups,
  };
}

// ---------- Feature 4: goals ----------
export function goalsPlan(goals, today, prefs) {
  const r = prefs.expected_return / 1200;
  return goals.map((g) => {
    const months = Math.max(1, Math.round(daysBetween(today, g.target_date) / 30.44));
    const years = months / 12;
    const future = round(g.target * (1 + g.inflation / 100) ** years);
    const gap = Math.max(0, future - g.saved * (1 + r) ** months);
    const monthly = r > 0 ? round(gap * r / ((1 + r) ** months - 1)) : round(gap / months);
    const created = g.created || today;
    const total = Math.max(1, daysBetween(created, g.target_date));
    const elapsed = Math.min(total, Math.max(0, daysBetween(created, today)));
    const expected = future * elapsed / total;
    return { id: g.id, name: g.name, priority: g.priority, target_today: g.target, target_future: future, saved: g.saved, months, monthly_needed: monthly, progress_pct: round(Math.min(100, g.saved / future * 100)), on_track: g.saved + 1 >= expected, date: g.target_date };
  }).sort((a, b) => a.priority - b.priority || a.months - b.months);
}

export function retirementPlan(prefs, currentSaved = 0) {
  const years = Math.max(1, prefs.retire_age - prefs.current_age);
  const needAtRetire = prefs.retire_monthly_need * (1 + prefs.inflation / 100) ** years;
  const corpus = round(needAtRetire * 12 * 25); // ~4% withdrawal rule
  const r = prefs.expected_return / 1200; const n = years * 12;
  const fvSaved = currentSaved * (1 + r) ** n;
  const sip = r > 0 ? round(Math.max(0, corpus - fvSaved) * r / ((1 + r) ** n - 1)) : round((corpus - fvSaved) / n);
  return { years, monthly_need_then: round(needAtRetire), corpus, monthly_sip: sip };
}

// ---------- Feature 5: tax ----------
export function fyOf(dateStr) { const y = +dateStr.slice(0, 4); const m = +dateStr.slice(5, 7); const start = m >= 4 ? y : y - 1; return { start: `${start}-04-01`, end: `${start + 1}-03-31`, label: `FY ${start}-${String(start + 1).slice(2)}` }; }
export function taxSummary({ trades, moves, items, indiaDays, today, prefs }) {
  const fy = fyOf(today);
  let days = 0;
  for (const s of indiaDays) {
    const a = s.from_date > fy.start ? s.from_date : fy.start; const b = (s.to_date || today) < fy.end ? (s.to_date || today) : fy.end;
    if (b >= a) days += daysBetween(a, b) + 1;
  }
  const seg = { intraday: 0, fno: 0, delivery_st: 0, delivery_lt: 0 };
  let fnoTurnover = 0;
  for (const t of trades) if (t.date >= fy.start && t.date <= fy.end) { seg[t.segment] = (seg[t.segment] || 0) + t.pnl - (t.charges || 0); if (t.segment === 'fno') fnoTurnover += Math.abs(t.pnl); }
  const month = monthKey(today); const gstRate = Object.fromEntries(items.map((i) => [i.id, i.gst_rate]));
  let outGst = 0; let inGst = 0;
  for (const m of moves) if (monthKey(m.date) === month) { const g = m.qty * m.rate * (gstRate[m.item_id] || 0) / 100; if (m.kind === 'sell') outGst += g; if (m.kind === 'buy') inGst += g; }
  const y = +fy.start.slice(0, 4);
  const adv = [[`${y}-06-15`, '15%'], [`${y}-09-15`, '45%'], [`${y}-12-15`, '75%'], [`${y + 1}-03-15`, '100%']];
  const nextAdv = adv.find(([d]) => d >= today) || null;
  const gstDue = `${month}-${String(prefs.gst_due_day).padStart(2, '0')}`;
  return {
    fy: fy.label, india_days: days,
    residency_note: days >= 182 ? 'India-ல 182+ நாள் — Resident ஆகலாம், CA-கிட்ட check பண்ணுங்க' : days >= 120 ? '120+ நாள் — India income ₹15L மேல இருந்தா Resident ஆகலாம், CA check' : 'NRI status safe range-ல இருக்கு',
    trading: Object.fromEntries(Object.entries(seg).map(([k, v]) => [k, round(v)])), fno_turnover_approx: round(fnoTurnover),
    gst_month: { output: round(outGst), input: round(inGst), payable: round(Math.max(0, outGst - inGst)), due: gstDue },
    advance_tax_next: nextAdv ? { date: nextAdv[0], cumulative: nextAdv[1] } : null,
    itr_due: `${y + 1}-07-31`,
    note: 'Tax rates/slabs வருஷா வருஷம் மாறும் — இது estimate மட்டும். Filing-க்கு முன் CA check.',
  };
}

// ---------- Feature 6: currency ----------
export function fxSummary(rows, remits, prefs) {
  const r = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  const latest = r.length ? r[r.length - 1].qar_inr : prefs.fx_fallback;
  const avg = (n) => { const s = r.slice(-n); return s.length ? round(s.reduce((t, x) => t + x.qar_inr, 0) / s.length, 3) : latest; };
  const a30 = avg(30); const a90 = avg(90);
  const verdict = latest >= a30 * 1.005 ? 'நல்ல rate — அனுப்பலாம்' : latest <= a30 * 0.995 ? 'Rate குறைவு — அவசியமானது மட்டும்' : 'சராசரி rate';
  const byService = {};
  for (const m of remits) {
    const eff = (m.inr) / (m.qar + (m.fee_qar || 0)); const k = m.service || '-';
    const s = byService[k] || (byService[k] = { service: k, count: 0, eff: 0 }); s.count++; s.eff += eff;
  }
  const services = Object.values(byService).map((s) => ({ service: s.service, count: s.count, effective_rate: round(s.eff / s.count, 3) })).sort((a, b) => b.effective_rate - a.effective_rate);
  const year = new Date().getUTCFullYear().toString();
  const yr = remits.filter((m) => m.date.startsWith(year));
  return { latest, avg30: a30, avg90: a90, verdict, target_hit: prefs.rate_target > 0 && latest >= prefs.rate_target, history: r.slice(-90), services, year_sent_qar: round(yr.reduce((s, m) => s + m.qar, 0)), year_fee_qar: round(yr.reduce((s, m) => s + (m.fee_qar || 0), 0)) };
}

// ---------- Feature 7: alerts ----------
export function buildAlerts(ctx) {
  const { prefs, debts, dues, stock, trading, fx, tax, plan, today, goals } = ctx;
  const A = [];
  const day = +today.slice(8, 10);
  for (const d of debts) if (d.balance > 0 && d.emi > 0) {
    let diff = d.due_day - day; if (diff < 0) { const dim = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 0)).getUTCDate(); diff += dim; }
    const forM = d.due_day >= day ? today.slice(0, 7) : new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 1)).toISOString().slice(0, 7); // month of the coming due
    if (d.paid_m && d.paid_m >= forM) continue; // already confirmed paid
    if (diff <= prefs.alert_emi_days && diff > 0) A.push({ level: diff <= 1 ? 'red' : 'yellow', key: `emi:${d.id}:${today.slice(0, 7)}`, text: `EMI ${d.name} ₹${fmt(d.emi)} — ${diff === 0 ? 'இன்னைக்கு' : diff + ' நாள்ல'} due` });
  }
  for (const u of dues) if (!u.paid) {
    const diff = daysBetween(today, u.due_date);
    if (diff < 0) A.push({ level: 'red', key: `due:${u.id}:late`, text: `${u.kind === 'receivable' ? u.party + ' தர வேண்டியது' : u.party + '-க்கு கட்ட வேண்டியது'} ₹${fmt(u.amount)} — ${-diff} நாள் late` });
    else if (diff <= 3) A.push({ level: 'yellow', key: `due:${u.id}:soon`, text: `${u.kind === 'receivable' ? u.party + ' payment வரணும்' : u.party + '-க்கு pay பண்ணணும்'} ₹${fmt(u.amount)} — ${diff} நாள்ல` });
  }
  for (const s of stock) if (s.reorder) A.push({ level: 'yellow', key: `stock:${s.id}:${today}`, text: `Stock குறைவு: ${s.name} (${s.qty} ${s.unit}${s.days_cover !== null ? ', ' + s.days_cover + ' நாள்' : ''}) — ${s.suggest_qty} வாங்கலாம்` });
  const dead = stock.filter((s) => s.dead);
  if (dead.length) A.push({ level: 'green', key: `dead:${today.slice(0, 7)}`, text: `Dead stock: ${dead.map((s) => s.name).slice(0, 4).join(', ')}` });
  if (trading.stop_today) A.push({ level: 'red', key: `stop:${today}`, text: `இன்னைக்கு loss limit தாண்டிடுச்சு (₹${fmt(-trading.today)}) — இன்னைக்கு trading STOP` });
  else if (trading.stop_week) A.push({ level: 'red', key: `stopw:${today}`, text: `இந்த வாரம் loss limit தாண்டிடுச்சு — position size குறைங்க` });
  if (trading.drawdown_pct !== null && trading.drawdown_pct >= prefs.drawdown_alert_pct) A.push({ level: 'yellow', key: `dd:${today}`, text: `Drawdown ${trading.drawdown_pct}% — position size குறைங்க` });
  if (trading.withdraw_profit > 0) A.push({ level: 'green', key: `wd:${today.slice(0, 7)}`, text: `Trading profit target தாண்டிடுச்சு — ₹${fmt(trading.withdraw_profit)} withdraw பண்ணி கடன்/emergency-க்கு அனுப்பலாம்` });
  if (fx.target_hit) A.push({ level: 'green', key: `fx:${today}`, text: `QAR→INR ${fx.latest} — உங்க target ${prefs.rate_target} தாண்டிடுச்சு, அனுப்பலாம்` });
  if (tax.advance_tax_next && daysBetween(today, tax.advance_tax_next.date) <= 7) A.push({ level: 'yellow', key: `adv:${tax.advance_tax_next.date}`, text: `Advance tax ${tax.advance_tax_next.date} (${tax.advance_tax_next.cumulative})` });
  const gd = daysBetween(today, tax.gst_month.due);
  if (gd >= 0 && gd <= 3 && tax.gst_month.output > 0) A.push({ level: 'yellow', key: `gst:${tax.gst_month.due}`, text: `GST filing ${tax.gst_month.due} — payable ~₹${fmt(tax.gst_month.payable)}` });
  if (tax.india_days >= prefs.nri_days_warn) A.push({ level: 'yellow', key: `nri:${tax.fy}:${Math.floor(tax.india_days / 10)}`, text: `இந்த FY India-ல ${tax.india_days} நாள் — NRI status கவனிங்க` });
  if (plan.shortfall > 0 && plan.income > 0) A.push({ level: 'red', key: `short:${today.slice(0, 7)}`, text: `இந்த மாசம் வருமானம் EMI+செலவுக்கு ₹${fmt(plan.shortfall)} குறையுது` });
  if (plan.emergency.gap > 0 && plan.emergency.now < plan.emergency.target / 2) A.push({ level: 'yellow', key: `emg:${today.slice(0, 7)}`, text: `Emergency fund ${fmt(plan.emergency.now)} / ${fmt(plan.emergency.target)} — பாதிக்கும் கீழ` });
  for (const g of goals) if (!g.on_track) A.push({ level: 'green', key: `goal:${g.id}:${today.slice(0, 7)}`, text: `Goal "${g.name}" பின்னாடி இருக்கு — மாசம் ₹${fmt(g.monthly_needed)} வேணும்` });
  const rank = { red: 0, yellow: 1, green: 2 };
  return A.sort((a, b) => rank[a.level] - rank[b.level]);
}

export function fmt(n) {
  const v = Math.round(Number(n) || 0); const neg = v < 0; const s = String(Math.abs(v));
  const last3 = s.slice(-3); const rest = s.slice(0, -3);
  const out = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last3 : last3;
  return (neg ? '-' : '') + out;
}

// ---------- Daily summary: balances, today's spend, wanted vs unwanted, what to control ----------
export const WANTED = ['fuel', 'grocery', 'rent', 'bills', 'emi', 'medical', 'transfer', 'education', 'purchase', 'collection', 'sales', 'family', 'insurance'];
export const UNWANTED = ['food', 'shopping', 'entertainment', 'subscription', 'travel', 'party', 'smoke', 'drinks'];
export const spendType = (cat) => (WANTED.includes(cat) ? 'wanted' : UNWANTED.includes(cat) ? 'unwanted' : 'unknown');
export function dailySummary({ txns, assets, debts, prefs, fx, today }) {
  const ym = today.slice(0, 7); const day = +today.slice(8, 10);
  const dim = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
  const lastYm = ymd(new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 2, 1))).slice(0, 7);
  const inr = (t) => t.amount_inr ?? toInr(t.amount, t.currency, fx);
  const pers = txns.filter((t) => t.kind === 'out' && t.area === 'personal');
  const todayOut = txns.filter((t) => t.kind === 'out' && t.date === today); const todayIn = txns.filter((t) => t.kind === 'in' && t.date === today);
  const mtd = pers.filter((t) => t.date.slice(0, 7) === ym);
  const lastSame = pers.filter((t) => t.date.slice(0, 7) === lastYm && +t.date.slice(8, 10) <= day);
  const byCat = (rows) => rows.reduce((m, t) => { const c = t.category || 'other'; m[c] = (m[c] || 0) + inr(t); return m; }, {});
  const cNow = byCat(mtd), cLast = byCat(lastSame);
  const type = { wanted: 0, unwanted: 0, unknown: 0 }; for (const t of mtd) type[spendType(t.category || 'other')] += inr(t);
  const spent = mtd.reduce((x, t) => x + inr(t), 0);
  const emis = debts.filter((d) => d.balance > 0).reduce((x, d) => x + (d.emi || 0), 0);
  const budget = (prefs.monthly_essentials_inr || 0) + emis; const perDay = budget / dim;
  const projected = day ? (spent / day) * dim : 0;
  const accs = assets.filter((a) => ['savings', 'cash', 'emergency'].includes(a.kind));
  const tot = (c) => accs.filter((a) => a.currency === c).reduce((x, a) => x + a.value, 0);
  // top unwanted shops / people this month
  const shops = {}; for (const t of mtd) if (spendType(t.category || 'other') === 'unwanted') { const k = String(t.note || t.category).slice(0, 24); shops[k] = (shops[k] || 0) + inr(t); }
  const topUnwanted = Object.entries(shops).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const rising = Object.entries(cNow).filter(([c, v]) => v > 1000 && v > (cLast[c] || 0) * 1.3).sort((a, b) => b[1] - (cLast[b[0]] || 0) - (a[1] - (cLast[a[0]] || 0))).slice(0, 2);
  const falling = Object.entries(cLast).filter(([c, v]) => v > 1000 && (cNow[c] || 0) < v * 0.7).slice(0, 2);
  const advice = [];
  for (const a of accs) if (a.value < 0) advice.push(`🔴 ${a.name} minus-ல இருக்கு (${fmt(a.value)}) — முதல்ல இதை சரி பண்ணுங்க, OD வட்டி ஓடும்`);
  if (budget && projected > budget * 1.05) advice.push(`🔴 இதே வேகத்துல போனா மாச செலவு ₹${fmt(projected)} ஆகும் — budget ₹${fmt(budget)}. தினமும் ₹${fmt(Math.max(0, (budget - spent) / Math.max(1, dim - day)))}-க்குள்ள செலவு பண்ணுங்க`);
  else if (budget && spent) advice.push(`🟢 Budget-க்குள்ள இருக்கீங்க — மீதி ₹${fmt(Math.max(0, budget - spent))} (${dim - day} நாள்)`);
  const uPct = spent ? Math.round((type.unwanted / spent) * 100) : 0;
  if (uPct >= 20) advice.push(`🟡 தேவையில்லாத செலவு ${uPct}% (₹${fmt(type.unwanted)})${topUnwanted.length ? ' — அதிகம்: ' + topUnwanted.map(([k, v]) => `${k} ₹${fmt(v)}`).join(', ') : ''}. இதை பாதியா குறைச்சா மாசம் ₹${fmt(type.unwanted / 2)} மிச்சம்`);
  for (const [c, v] of rising) advice.push(`📈 ${c} செலவு போன மாசத்தை விட அதிகம்: ₹${fmt(v)} (போன மாசம் இதே நாள் வரை ₹${fmt(cLast[c] || 0)})`);
  for (const [c, v] of falling) advice.push(`📉 ${c} செலவு குறைஞ்சிருக்கு 👍 ₹${fmt(cNow[c] || 0)} (போன மாசம் ₹${fmt(v)})`);
  if (type.unknown > spent * 0.3 && type.unknown > 2000) advice.push(`ℹ️ ₹${fmt(type.unknown)} செலவுக்கு வகை தெரியல — entry-ல ✏️ அழுத்தி category போடுங்க (food / shopping / grocery…), அப்போ தான் சரியா analyse பண்ண முடியும்`);
  const todayAmt = todayOut.reduce((x, t) => x + inr(t), 0);
  if (perDay && todayAmt > perDay * 2) advice.push(`🟡 இன்னைக்கு செலவு ₹${fmt(todayAmt)} — ஒரு நாள் அளவு ₹${fmt(perDay)}-ஐ விட ரொம்ப அதிகம்`);
  return {
    today, today_out: round(todayAmt), today_in: round(todayIn.reduce((x, t) => x + inr(t), 0)), today_items: todayOut.sort((a, b) => inr(b) - inr(a)).slice(0, 5).map((t) => ({ note: t.note || t.category, amount: round(inr(t)), type: spendType(t.category || 'other') })),
    accounts: accs.map((a) => ({ name: a.name, value: a.value, currency: a.currency })), inr_total: round(tot('INR')), qar_total: round(tot('QAR')),
    month: { spent: round(spent), budget: round(budget), projected: round(projected), wanted: round(type.wanted), unwanted: round(type.unwanted), unknown: round(type.unknown), unwanted_pct: uPct },
    advice: advice.slice(0, 5),
  };
}
export function summaryText(s, { short = false } = {}) {
  const f = (n) => (n < 0 ? '-' : '') + fmt(Math.abs(n));
  const acc = s.accounts.map((a) => `${a.name.replace(/\s*••\d{4}$/, '')}: ${a.currency === 'QAR' ? 'QAR ' : '₹'}${f(a.value)}`);
  const lines = [
    `💰 India மொத்தம் ₹${f(s.inr_total)}${s.qar_total ? ` • QAR ${f(s.qar_total)}` : ''}`,
    ...(short ? [acc.join(' | ')] : acc.map((x) => '  ' + x)),
    `🧾 இன்னைக்கு செலவு ₹${f(s.today_out)}${s.today_in ? ` • வரவு ₹${f(s.today_in)}` : ''}`,
    `📅 மாசம்: ₹${f(s.month.spent)} / budget ₹${f(s.month.budget)} • தேவையானது ₹${f(s.month.wanted)} • தேவையில்லாதது ₹${f(s.month.unwanted)}`,
    ...(short ? s.advice.slice(0, 2) : s.advice),
  ];
  return lines.join('\n');
}

// ---------- scheduled payments that are due and not yet confirmed ----------
const dimOf = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
// the month whose EMI a payment on `date` settles: on / after this month's due day → this month, earlier → last month
export function payCycle(debt, date) {
  const y = +date.slice(0, 4), m = +date.slice(5, 7), dd = +date.slice(8, 10); const due = Math.min(debt.due_day || 5, dimOf(y, m));
  if (dd >= due - 7) return date.slice(0, 7); // paid a few days early still counts for this month
  const p = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); return p;
}
export function pendingPays(d, today) {
  const out = []; const y = +today.slice(0, 4), m = +today.slice(5, 7), dd = +today.slice(8, 10); const thisM = today.slice(0, 7);
  for (const x of d.debts || []) {
    if (!(x.balance > 0 && x.emi > 0 && x.due_day)) continue;
    const dueThis = Math.min(x.due_day, dimOf(y, m)); let cyc = thisM; let dueDate = `${thisM}-${String(dueThis).padStart(2, '0')}`;
    if (dd < dueThis) { if (!x.paid_m) continue; const p = new Date(Date.UTC(y, m - 2, 1)); cyc = p.toISOString().slice(0, 7); dueDate = `${cyc}-${String(Math.min(x.due_day, dimOf(p.getUTCFullYear(), p.getUTCMonth() + 1))).padStart(2, '0')}`; }
    if (x.paid_m && x.paid_m >= cyc) continue;
    out.push({ kind: 'debt', id: x.id, name: x.name, what: isInterestOnly(x) ? 'வட்டி' : 'EMI', amount: x.emi, currency: 'INR', due: dueDate, dir: 'out', area: x.area });
  }
  for (const u of d.dues || []) if (!u.paid && u.due_date && u.due_date <= today) out.push({ kind: 'due', id: u.id, name: u.party, what: u.kind === 'receivable' ? 'வர வேண்டியது' : 'கொடுக்க வேண்டியது', amount: u.amount, currency: 'INR', due: u.due_date, dir: u.kind === 'receivable' ? 'in' : 'out' });
  return out.sort((a, b) => a.due.localeCompare(b.due));
}
