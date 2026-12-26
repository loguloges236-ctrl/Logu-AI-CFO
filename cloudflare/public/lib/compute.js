// Runs on the device: everything is calculated after decryption, never on the server.
import * as C from './calc.js';
import { parseChatEntry, chatIntent, parseDebtEntry } from './text.js';

export function computeAll(d, t, tIndia = t) {
  const prefs = { ...C.DEFAULT_PREFS, ...(d.prefs || {}) };
  const tx = C.liveTxns(d.txns, d.meta?.fresh);
  const fx = d.fxRows.length ? d.fxRows[0].qar_inr : prefs.fx_fallback;
  const capital = d.assets.filter((a) => a.kind === 'trading_capital').reduce((s, a) => s + C.toInr(a.value, a.currency, fx), 0);
  const plan = C.cashPlan({ prefs, debts: d.debts, assets: d.assets, txns: tx, fx, today: t });
  const stock = C.stockPlan(d.items, d.stock_moves, t, prefs);
  const trading = C.tradingStats(d.trades, tIndia, prefs, capital);
  const goals = C.goalsPlan(d.goals, t, prefs);
  const tax = C.taxSummary({ trades: d.trades, moves: d.stock_moves, items: d.items, indiaDays: d.india_days, today: t, prefs });
  const fxs = C.fxSummary(d.fxRows, d.remittances, { ...prefs, rate_target: d.rate_target ?? prefs.rate_target });
  const savedRetire = d.assets.filter((a) => ['equity_mf', 'stocks', 'fd', 'gold'].includes(a.kind)).reduce((s, a) => s + C.toInr(a.value, a.currency, fx), 0);
  const gross = C.netWorth({ assets: d.assets, debts: [], items: [], dues: [], fx }).total;
  const out = {
    today: t, fx, prefs,
    month: C.monthSummary(tx, C.monthKey(t)),
    networth: C.netWorth({ assets: d.assets, debts: d.debts, items: d.items, dues: d.dues, fx }),
    accounts: d.assets.filter((a) => ['savings', 'cash', 'emergency'].includes(a.kind)).map((a) => ({ name: a.name, value: a.value, currency: a.currency, date: a.bal_date || '' })),
    summary: C.dailySummary({ txns: tx, assets: d.assets, debts: d.debts, prefs, fx, today: t }),
    split: C.currencySplit({ assets: d.assets, debts: d.debts, items: d.items, dues: d.dues, txns: tx, fx }, t.slice(0, 7)),
    plan, debt: C.debtCompare(d.debts, prefs.extra_debt_payment, t), strategy: prefs.debt_strategy,
    stock, stock_value: C.stockValue(d.items),
    dues: { receivable: C.round(d.dues.filter((x) => !x.paid && x.kind === 'receivable').reduce((s, x) => s + x.amount, 0)), payable: C.round(d.dues.filter((x) => !x.paid && x.kind === 'payable').reduce((s, x) => s + x.amount, 0)) },
    trading: { ...trading, capital: C.round(capital), capital_limit: C.round(Math.max(0, gross) * prefs.trading_capital_pct / 100) },
    goals, retirement: C.retirementPlan(prefs, savedRetire), tax, fx_info: fxs,
  };
  out.alerts = C.buildAlerts({ prefs, debts: d.debts, dues: d.dues, stock, trading, fx: fxs, tax, plan, today: t, goals });
  return out;
}

// Future notifications (computed + encrypted on device; server only learns the date)
export function upcomingNotes(d, o, t, days = 35) {
  const map = {}; const add = (at, text) => { if (at >= t && at <= C.addDays(t, days)) (map[at] = map[at] || []).push(text); };
  for (let i = 0; i <= days; i++) {
    const day = C.addDays(t, i); const dn = +day.slice(8, 10);
    for (const x of d.debts) if (x.balance > 0 && x.emi > 0) {
      if (dn === x.due_day) add(day, `இன்னைக்கு ${C.isInterestOnly(x) ? 'வட்டி' : 'EMI'}: ${x.name} ₹${C.fmt(x.emi)}`);
      // after the due day, ask every day until it is confirmed in the app (up to 10 days)
      const due = Math.min(x.due_day, new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7), 0)).getUTCDate());
      if (dn > due && dn <= due + 10 && !(x.paid_m && x.paid_m >= day.slice(0, 7))) add(day, `${x.name} ${C.isInterestOnly(x) ? 'வட்டி' : 'EMI'} ₹${C.fmt(x.emi)} கொடுத்தாச்சா? App-ல ✅ சொல்லுங்க`);
      if (C.addDays(day, o.prefs.alert_emi_days).slice(8, 10) === String(x.due_day).padStart(2, '0')) add(day, `${o.prefs.alert_emi_days} நாள்ல EMI: ${x.name} ₹${C.fmt(x.emi)}`);
    }
    if (dn === o.prefs.gst_due_day - 2) add(day, `GST filing 2 நாள்ல (${o.prefs.gst_due_day}ம் தேதி)`);
  }
  for (const u of d.dues) if (!u.paid && u.due_date < t) for (let i = 0; i <= 10; i++) add(C.addDays(t, i), `${u.party} ₹${C.fmt(u.amount)} ${u.kind === 'receivable' ? 'வந்துச்சா?' : 'கொடுத்தாச்சா?'} App-ல ✅ சொல்லுங்க`);
  for (const u of d.dues) if (!u.paid) { add(C.addDays(u.due_date, -1), `நாளைக்கு: ${u.party} ₹${C.fmt(u.amount)} ${u.kind === 'receivable' ? 'வரணும்' : 'கொடுக்கணும்'}`); add(u.due_date, `இன்னைக்கு due: ${u.party} ₹${C.fmt(u.amount)}`); }
  if (o.tax.advance_tax_next) add(C.addDays(o.tax.advance_tax_next.date, -3), `Advance tax ${o.tax.advance_tax_next.date} (${o.tax.advance_tax_next.cumulative})`);
  const top = o.alerts.filter((a) => a.level !== 'green').slice(0, 2).map((a) => a.text);
  if (top.length) add(C.addDays(t, 1), top.join('\n'));
  const out = Object.entries(map).map(([at, texts]) => ({ at, title: '🔔 Logu CFO', body: [...new Set(texts)].slice(0, 4).join('\n') }));
  // daily summary at the chosen hour: today's (fresh, computed now on this phone) + next days as a reminder to open the app
  const hh = String(Math.min(23, Math.max(0, Math.round(o.prefs.summary_hour ?? 21)))).padStart(2, '0');
  const nowH = new Date(Date.now() + 3 * 3600000).getUTCHours(); const stamp = new Date(Date.now() + 3 * 3600000).toISOString().slice(11, 16);
  const s0 = o.summary;
  if (nowH < +hh) out.push({ at: `${t}@${hh}`, title: `📊 இன்னைக்கு கணக்கு (${stamp} வரை)`, body: C.summaryText(s0, { short: true }) });
  for (let i = 1; i <= 6; i++) out.push({ at: `${C.addDays(t, i)}@${hh}`, title: '📊 Logu CFO — daily summary', body: `இன்னைக்கு app திறக்கல Boss — புது mail entries இன்னும் கணக்குல சேரல.\nகடைசியா தெரிஞ்சது (${t}): India ₹${C.fmt(s0.inr_total)}${s0.qar_total ? ' • QAR ' + C.fmt(s0.qar_total) : ''}\nTap பண்ணி திறந்தா இன்னைக்கு செலவு + advice வரும்.` });
  return out;
}

export function chatReply(msg, o) {
  const it = chatIntent(msg); const f = C.fmt;
  switch (it.intent) {
    case 'help': return { reply: 'இப்படி கேளுங்க Boss:\n• "petrol 50 QAR" / "சம்பளம் 9000 QAR வந்தது" / "sales 25000" — entry\n• "இந்த மாசம் மிச்சம்?"\n• "₹2L stock வாங்கலாமா?"\n• "Kumaresan kadan 2 lakh 2 rupees vatti 10th" — கடன் சேர்க்க\n• "கடன் எப்போ முடியும்?"\n• "stock" • "alerts" • "rate" • "invest" • "tax" • "trading" • "net worth" • "goals"' };
    case 'month': { const m = o.month; return { reply: `இந்த மாசம் (${m.month}):\nவந்தது ₹${f(m.total.in)} • போனது ₹${f(m.total.out)} • மிச்சம் ₹${f(m.total.net)}\nPersonal ₹${f(m.areas.personal.net)} | Business ₹${f(m.areas.business.net)} | Trading ₹${f(m.areas.trading.net)}` }; }
    case 'afford': return { reply: C.affordability(it.amount, o.plan).msg + (o.dues.receivable > 0 ? `\n(Client-கள்ட்ட இருந்து ₹${f(o.dues.receivable)} வரணும் — அது வந்த பிறகு வாங்கினா safe)` : '') };
    case 'debt': { const p = o.debt[o.strategy]; if (!p.debts.length) return { reply: 'கடன் எதுவும் பதிவு பண்ணல Boss.' }; return { reply: p.ok ? `${o.strategy === 'avalanche' ? 'Avalanche' : 'Snowball'} plan-ல ${p.debt_free_date}-க்குள்ள எல்லா கடனும் முடியும் (${p.months} மாசம்). மொத்த interest ₹${f(p.total_interest)}.\nவரிசை: ${p.debts.filter((x) => x.date).sort((a, b) => a.months - b.months).map((x) => `${x.name} → ${x.date}`).join(', ')}` : p.note }; }
    case 'stock': { const r = o.stock.filter((s) => s.reorder); return { reply: r.length ? 'வாங்க வேண்டியது:\n' + r.map((s) => `• ${s.name}: ${s.suggest_qty} ${s.unit}${s.best_supplier ? ` (${s.best_supplier.party} ₹${s.best_supplier.last_rate})` : ''}`).join('\n') : 'எல்லா stock-ம் போதுமான அளவு இருக்கு Boss.' }; }
    case 'alerts': return { reply: o.alerts.length ? o.alerts.map((a) => `${a.level === 'red' ? '🔴' : a.level === 'yellow' ? '🟡' : '🟢'} ${a.text}`).join('\n') : 'இன்னைக்கு அவசரமா ஒன்னும் இல்லை Boss ✅' };
    case 'fx': return { reply: `QAR→INR ${o.fx_info.latest} (30 நாள் சராசரி ${o.fx_info.avg30}) — ${o.fx_info.verdict}` };
    case 'invest': return { reply: `${o.plan.invest_ready ? '✅' : '⏳'} ${o.plan.invest_reason}. இந்த மாசம் investment-க்கு ₹${f(o.plan.steps[4].amount)}. SIP date: ${o.plan.sip_date}` };
    case 'tax': return { reply: `${o.tax.fy}: India-ல ${o.tax.india_days} நாள் — ${o.tax.residency_note}\nGST இந்த மாசம் ~₹${f(o.tax.gst_month.payable)} (due ${o.tax.gst_month.due})\n${o.tax.advance_tax_next ? `Advance tax: ${o.tax.advance_tax_next.date} (${o.tax.advance_tax_next.cumulative})\n` : ''}${o.tax.note}` };
    case 'trading': { const t = o.trading; return { reply: `Trading: இன்னைக்கு ₹${f(t.today)} • வாரம் ₹${f(t.week)} • மாசம் ₹${f(t.month)}\nWin rate ${t.win_rate}% • Avg RR ${t.avg_rr ?? '-'} • Drawdown ₹${f(t.drawdown_now)}\nRisk/trade: ₹${f(t.risk_per_trade)}${t.stop_today ? '\n🔴 இன்னைக்கு STOP' : ''}${t.setups[0] ? `\nBest setup: ${t.setups[0].setup} (₹${f(t.setups[0].pnl)})` : ''}` }; }
    case 'networth': return { reply: `Net worth ₹${f(o.networth.total)} (QAR ${f(o.networth.total_qar)})\nPersonal ₹${f(o.networth.byArea.personal)} | Business ₹${f(o.networth.byArea.business)} | Trading ₹${f(o.networth.byArea.trading)}` };
    case 'goals': return { reply: o.goals.length ? o.goals.map((g) => `${g.on_track ? '✅' : '⚠️'} ${g.name}: ${g.progress_pct}% — மாசம் ₹${f(g.monthly_needed)} (${g.date})`).join('\n') + `\nRetirement: ₹${f(o.retirement.corpus)} வேணும், மாசம் SIP ₹${f(o.retirement.monthly_sip)}` : 'Goal எதுவும் இல்லை — Plan tab-ல add பண்ணுங்க.' };
    case 'accounts': {
      const sym = (n, c) => (n < 0 ? '-' : '') + (c === 'QAR' ? 'QAR ' : '₹') + f(Math.abs(n));
      if (!o.accounts.length) return { reply: 'Account எதுவும் இல்லை Boss. Statement upload பண்ணுங்க (More → ⚙️ Settings), இல்லன்னா "NRO 25000 irukku" மாதிரி சொல்லுங்க.' };
      return { reply: o.accounts.map((a) => `🏦 ${a.name}: ${sym(a.value, a.currency)}${a.date ? ' (' + a.date + ')' : ''}`).join('\n') + `\n— India accounts மொத்தம் ${sym(o.split.inr.cash, 'INR')} • QAR ${f(o.split.qar.cash)}\nIndia net worth ${sym(o.split.inr.net, 'INR')}` };
    }
    case 'spend': { const m = o.month; return { reply: `இந்த மாசம் (${m.month}) செலவு ₹${f(m.total.out)}\nPersonal ₹${f(m.areas.personal.out)} | Business ₹${f(m.areas.business.out)} | Trading ₹${f(m.areas.trading.out)}\nQAR-ல செலவு QAR ${f(o.split.qar.out)}` }; }
    case 'summary': return { reply: '📊 ' + C.summaryText(o.summary) + (o.summary.today_items.length ? '\n\nஇன்னைக்கு:\n' + o.summary.today_items.map((x) => `${x.type === 'unwanted' ? '🟡' : x.type === 'wanted' ? '🟢' : '⚪'} ${x.note} ₹${f(x.amount)}`).join('\n') : '') };
    case 'undo': return { undo: it.id || 'last' };
    case 'debt_add': return { debt: parseDebtEntry(msg) };
    case 'entry': { const e = parseChatEntry(msg); if (e) return { entry: e }; break; }
    case 'balance': { const e = parseChatEntry(msg); if (e) return { balance: e }; break; }
  }
  return { reply: 'இதை புரிஞ்சுக்க முடியல Boss 🙏 இப்படி type பண்ணுங்க:\n• "petrol 50 QAR" — செலவு\n• "salary 9000 QAR vanthathu" — வரவு\n• "NRO 25000 irukku" / "current -1951 irukku" — account balance\n• "account evlo irukku" — எல்லா account\n• "intha maasam selavu evlo"\n• "net worth"\n• "kadan eppo mudiyum"\n• "Kumaresan kadan 2 lakh 2 rupees vatti"\n• "2 lakh stock vangalama"', unknown: true };
}
