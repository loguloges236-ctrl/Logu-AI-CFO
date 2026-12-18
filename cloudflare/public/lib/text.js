// Bank SMS parser + rule-based Tamil/English chat (no AI model needed)

const AMT = '([0-9][0-9,]*(?:\\.[0-9]{1,2})?)';
const CUR = '(rs\\.?|inr|₹|qar|qr)';

function num(s) { return parseFloat(String(s).replace(/,/g, '')); }
function cur(s) { s = s.toLowerCase(); return s.startsWith('q') ? 'QAR' : 'INR'; }

export function parseBankSms(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const low = t.toLowerCase();
  if (!t || (/\b(otp|one[- ]time password|verification code)\b\s*(is|:|-|=)?\s*\d{4,8}\b|\b\d{4,8}\b\s*(is|as)\s+(your|the)\s+(otp|one[- ]time password|verification code)/i.test(t) && !/\b(debited|credited)\b|\bspent\b|\bwithdrawn\b/i.test(t))) return null;
  const m = new RegExp(CUR + '\\s*' + AMT, 'i').exec(t) || new RegExp(AMT + '\\s*' + CUR, 'i').exec(t);
  if (!m) return null;
  let amount; let currency;
  if (/^[0-9]/.test(m[1])) { amount = num(m[1]); currency = cur(m[2]); } else { amount = num(m[2]); currency = cur(m[1]); }
  if (!(amount > 0)) return null;
  const outWords = /(debited|debit|spent|purchase|paid|withdrawn|withdrawal|sent|transferred to|payment of|deducted|pos\b|atm)/;
  const inWords = /(credited|credit(?:ed)? to|received|deposited|refund|reversed|salary)/;
  const io = low.search(outWords); const ii = low.search(inWords);
  let kind;
  if (io >= 0 && (ii < 0 || io < ii)) kind = 'out'; else if (ii >= 0) kind = 'in'; else return null;
  if (/(will be debited|is due|due on|requested|bill generated|minimum due)/.test(low)) return null; // reminders, not transactions
  // offers / ads ("pre-approved loan up to Rs.5,00,000 credited instantly") are not transactions
  const realTxn = /(a\/c|acct|account|card|xx\d{2,}|\*\*\d{2,}|\bupi\b|\bneft\b|\bimps\b|\brtgs\b|\batm\b|\bpos\b|\btxn\b|transaction|ref(erence)? ?(no|number)?)/.test(low);
  if (!realTxn) return null;
  if (/(pre-?approved|\boffer\b|eligible|apply now|\bup ?to\b|\bupto\b|instant loan|personal loan of|limit of|avail|click here|\bt&c\b|congratulations|you can get|get up)/.test(low) && !/(has been|was|is) (debited|credited)|debited from|credited to/.test(low)) return null;
  let party = '';
  for (const re of [/\bupi\/(?:dr|cr|p2[pm])\/\d+\/([A-Za-z][A-Za-z &]{1,30})/i, /\bvpa\s+([A-Za-z0-9@&.\-]{3,40})/i, /\b(?:to|at|towards)\s+(?!your\b|a\/c\b|ac\b|account\b)([A-Za-z0-9@&.\- ]{3,40})/i, /\binfo[:\-]?\s*([A-Za-z0-9@&.\-\/ ]{3,40})/i, /\bfrom\s+(?!your\b|a\/c\b|ac\b|account\b)([A-Za-z0-9@&.\- ]{3,40})/i]) {
    const pm = re.exec(t); if (pm) { party = pm[1].replace(/\s+(on|ref|avl|avbl|bal|upi|txn|dated?|with|using|card|via|by)\b.*$/i, '').replace(/[.\s]+$/, '').trim(); if (party) break; }
  }
  const lm = /(?:a\/c|acct|account|card|a\/c no\.?)[^0-9]{0,12}?(?:[x*]+\s*)?(\d{4})\b/i.exec(t) || /(?:ending|ending with|xx|\*\*)\s*(\d{4})\b/i.exec(t);
  const bm = /(?:avl|avbl|available|aval)\.?\s*(?:bal|balance|bal\.)[^0-9]{0,14}([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i.exec(t);
  if (!party) party = t.replace(/\s+/g, ' ').slice(0, 40);
  return { amount, currency, kind, party, category: guessCategory(low + ' ' + party.toLowerCase()), last4: lm ? lm[1] : '', balance: bm ? num(bm[1]) : null };
}

const CATS = [
  ['fuel', /(petrol|diesel|fuel|woqod|bpcl|hpcl|indian oil|பெட்ரோல்)/],
  ['food', /(swiggy|zomato|talabat|restaurant|hotel|cafe|food|snoonu|சாப்பாடு)/],
  ['grocery', /(lulu|carrefour|grocery|supermarket|dmart|bigbasket|monoprix|மளிகை)/],
  ['rent', /(rent|வாடகை)/],
  ['bills', /(ooredoo|vodafone|jio|airtel|kahramaa|electricity|recharge|bill|eb\b)/],
  ['transfer', /(remit|exchange|transfer|neft|imps|rtgs|western union|al zaman|al fardan|ட்ரான்ஸ்பர்)/],
  ['shopping', /(amazon|flipkart|noon|shopping|mall)/],
  ['emi', /(emi|loan|கடன்)/],
  ['salary', /(salary|சம்பளம்)/],
  ['medical', /(pharmacy|hospital|clinic|medical|மருந்து)/],
];
export function guessCategory(s) { for (const [c, re] of CATS) if (re.test(s)) return c; return 'other'; }

// ---- chat ----
const IN_WORDS = /(salary|sambalam|சம்பளம்|வந்தது|வந்துச்சு|vanthathu|vanthuchu|vandhuchu|vandhathu|received|income|credit|sales|sale|விற்பனை|வித்தது|vithathu|profit|labam|லாபம்|கிடைச்சது|kidaichathu)/i;
const BAL_WORDS = /(account\s*la\s*(irukku|iruku)|a\/c\s*la|balance|bal\b|irukku|iruku|இருக்கு|கையில|kaiyila|kaila|ipa\b|ippo\b)/i;
const BIZ_WORDS = /(sales|sale|stock|purchase|client|supplier|shop\b|கடை|business|விற்பனை|வித்தது|சரக்கு|bill)/i;
const TRD_WORDS = /(trade|trading|dhan|nifty|banknifty|option|f&o|fno)/i;

export function parseChatEntry(msg) {
  const m = /([0-9][0-9,]*(?:\.[0-9]+)?)\s*(k\b|l\b|lakhs?\b|லட்சம்|ஆயிரம்)?\s*(qar|qr|ரியால்|riyal|inr|rs|ரூ|₹)?/i.exec(msg);
  if (!m) return null;
  let amount = num(m[1]);
  const mult = (m[2] || '').toLowerCase();
  if (mult === 'k' || mult === 'ஆயிரம்') amount *= 1000; if (mult === 'l' || mult === 'lakh' || mult === 'lakhs' || mult === 'லட்சம்') amount *= 100000;
  const currency = /(qar|qr|ரியால்|riyal)/i.test(msg) ? 'QAR' : 'INR';
  const neg = new RegExp('(^|[\\s:=(])[-−–]\\s*' + m[1].replace(/[.,]/g, '[.,]')).test(msg) || /(minus|mainus|mynus|மைனஸ்|overdraft|\bod\b|\bdr\b|negative)/i.test(msg);
  const kind = IN_WORDS.test(msg) ? 'in' : 'out';
  const area = TRD_WORDS.test(msg) ? 'trading' : BIZ_WORDS.test(msg) ? 'business' : 'personal';
  const note = msg.replace(m[0], '').replace(/\s+/g, ' ').trim();
  return { amount, currency, kind, area, note, neg, category: guessCategory(msg.toLowerCase()) };
}


// ---------- debt by chat: "Kumaresan kadan 2 lakh 2 rupees vatti 5000 maasam 10th" ----------
const DEBT_WORDS = /(கடன்|kadan|kadhan|loan|debt|கைமாத்து|kaimathu)/i;
const ASK_WORDS = /(எப்போ|eppo|when|முடியும்|mudiyum|free|plan|\?|எவ்வளவு|evlo|evvalavu)/i;
function amtOf(str) {
  const m = /([0-9][0-9,]*(?:\.[0-9]+)?)\s*(k|l|lakh|lakhs|laksham|லட்சம்|ஆயிரம்|aayiram|ayiram)?\b/i.exec(str || ''); if (!m) return null;
  let a = num(m[1]); const u = (m[2] || '').toLowerCase();
  if (['k', 'ஆயிரம்', 'aayiram', 'ayiram'].includes(u)) a *= 1000; if (['l', 'lakh', 'lakhs', 'laksham', 'லட்சம்'].includes(u)) a *= 100000;
  return { a, m };
}
export function parseDebtEntry(msg) {
  let s = ' ' + String(msg).replace(/\s+/g, ' ').trim() + ' ';
  if (!DEBT_WORDS.test(s) || ASK_WORDS.test(s)) return null;
  const take = (re) => { const m = re.exec(s); if (m) s = s.replace(m[0], ' '); return m; };
  // interest: "2 rupees vatti" / "2% vatti" = per month (Indian private loans); "24% year" / "10% interest" = per year
  let rate = 0;
  const vr = take(/([0-9]+(?:\.[0-9]+)?)\s*(?:rs|rupees?|ரூபாய்|ரூ|%|percent)?\s*(வட்டி|vatti|vaddi|interest)(\s*(per\s*)?(year|yr|வருஷம்|varusham|annual|p\.?a\.?))?/i);
  if (vr) { const v = parseFloat(vr[1]); rate = vr[3] ? v : /interest/i.test(vr[2]) && v > 5 ? v : v * 12; }
  const ym = !vr && take(/([0-9]+(?:\.[0-9]+)?)\s*%\s*(year|yr|வருஷம்|varusham|p\.?a\.?)?/i); if (ym) { const v = parseFloat(ym[1]); rate = ym[2] || v > 5 ? v : v * 12; }
  const em = take(/(?:emi|maasam|மாசம்|monthly|month|மாதம்)\s*(?:rs\.?|₹)?\s*([0-9][0-9,]*(?:\.[0-9]+)?\s*(?:k|ஆயிரம்)?)/i) || take(/([0-9][0-9,]*(?:\.[0-9]+)?\s*(?:k|ஆயிரம்)?)\s*(?:emi|per\s*month|மாசம்|maasam|மாதம்)/i);
  const emi = em ? (amtOf(em[1] || em[2])?.a || 0) : 0;
  const dd = take(/\b([0-9]{1,2})\s*(?:ம்\s*தேதி|th|st|nd|rd|date|thethi|தேதி)/i);
  const l4 = take(/(?:xx|a\/c|account|ac|loan)\s*(?:no\.?)?\s*[x*]*([0-9]{4})\b/i);
  const am = amtOf(s); if (!am || am.a <= 0) return null;
  s = s.replace(am.m[0], ' ');
  const currency = /(qar|qr|ரியால்|riyal)/i.test(msg) ? 'QAR' : 'INR';
  const area = BIZ_WORDS.test(msg) ? 'business' : 'personal';
  const name = s.replace(DEBT_WORDS, ' ').replace(/\b(kitta|kita|கிட்ட|kitte|from|to|ku|kku|irukku|iruku|இருக்கு|vanginen|vaanginen|வாங்கினேன்|vangunathu|kudukkanum|கொடுக்கணும்|kodukanum|tharanum|தரணும்|rs\.?|inr|qar|qr|₹|baaki|பாக்கி|meethi|மீதி|naan|நான்|en|my|i|have|has|took|owe|bank|business|personal|rupees?|ரூபாய்)\b/gi, ' ')
    .replace(/[^A-Za-z஀-௿ .&]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  const io = /(vatti|vaddi|வட்டி|interest)\s*(mattum|mattume|மட்டும்|only)|asal\s*(adaiyathu|adaiyaadhu|kuraiyathu)|அசல்\s*(அடையாது|குறையாது)/i.test(msg);
  const emi2 = emi || (io ? Math.round(am.a * rate / 1200) : 0);
  const nm = name.replace(/\b(mattum|mattume|only|asal|adaiyathu|adaiyaadhu|kuraiyathu|maasam|matham)\b|மட்டும்|அசல்|அடையாது|குறையாது/gi, ' ').replace(/\s+/g, ' ').trim();
  return { name: nm || 'கடன்', balance: am.a, currency, rate: Math.round(rate * 100) / 100, emi: emi2, type: io ? 'interest_only' : 'emi', due_day: dd ? Math.min(31, +dd[1]) : 5, area, last4: l4 ? l4[1] : '' };
}

// Returns {intent, ...}
export function chatIntent(msg) {
  const s = msg.toLowerCase().replace(/\s+/g, ' ').trim();
  const has = (re) => re.test(s);
  const Q = /(evlo|evvalo|evalo|evvalavu|எவ்வளவு|எவ்ளோ|ethana|எத்தனை|how much|how many|what|enna|என்ன|epdi|eppadi|எப்படி|sollu|சொல்லு|kaattu|kattu|காட்டு|show|list|paaru|பாரு|\?|iruka|irukka|இருக்கா)/;
  if (/^(help|உதவி|\?|hi|hello|hai|vanakkam|வணக்கம்|enna panna mudiyum|என்ன பண்ண முடியும்)\b/.test(s) || s === '?') return { intent: 'help' };
  if (has(/(delete|remove|undo|azhi|azhichidu|அழி|அழிச்சிடு|neekku|நீக்கு|thookku|தூக்கு|cancel|வேண்டாம்|vendam|wrong entry|thappu|தப்பு)/)) { const id = /#\s*(\d+)/.exec(s); return { intent: 'undo', id: id ? +id[1] : 0 }; }
  const buy = has(/(வாங்கலாமா|vangalama|vaangalama|can i (buy|spend|afford)|afford|செலவு பண்ணலாமா|selavu pannalama|purchase pannalama|purchase பண்ணலாமா|edukkalama|எடுக்கலாமா)/);
  const amt = /([0-9][0-9,]*(?:\.[0-9]+)?)\s*(k\b|l\b|lakhs?\b|லட்சம்|ஆயிரம்)?/i.exec(s);
  if (buy && amt) { let a = num(amt[1]); const u = (amt[2] || '').toLowerCase(); if (u === 'k' || u === 'ஆயிரம்') a *= 1000; if (['l', 'lakh', 'lakhs', 'லட்சம்'].includes(u)) a *= 100000; return { intent: 'afford', amount: a }; }
  if (has(/(கடன்|debt|loan|emi|kadan|kadhan)/) && (has(/(எப்போ|when|முடியும்|free|plan|eppo|mudiyum|mudiyuma|adaikka|அடைக்க)/) || (!amt && has(Q)))) return { intent: 'debt' };
  if (amt && parseDebtEntry(msg)) return { intent: 'debt_add' };
  if (!amt && has(/(summary|summery|report|advice|advise|analys|analyz|அறிக்கை|கணக்கு சொல்லு|kanakku sollu|unwanted|wanted|தேவையில்லா|thevaiyilla|control|manage|reduce|kuraikka|குறைக்க|எங்க போகுது|enga poguthu|today spend|innaikku selavu|இன்னைக்கு செலவு)/)) return { intent: 'summary' };
  if (!amt) {
    if (has(/(account|a\/c|bank|nro|nre|current|savings|balance|bal\b|irukku|iruku|இருக்கு|kaiyila|கையில|cash|panam|பணம்)/) && has(/(evlo|evvalo|evalo|எவ்வளவு|எவ்ளோ|how much|enna|என்ன|list|kaattu|kattu|காட்டு|show|\?|ellam|எல்லா|all|irukku|iruku|இருக்கு)/)) return { intent: 'accounts' };
    if (has(/(selavu|செலவு|spent|spend|expense|pochu|போச்சு|ponathu|போனது)/)) return { intent: 'spend' };
    if (has(/(varavu|வரவு|income|vanthathu|வந்தது|vandhathu|earned|credit)/)) return { intent: 'month' };
    if (has(/(மிச்சம்|michcham|micham|saving|சேமிப்பு|இந்த மாசம்|intha maasam|indha maasam|this month|month)/)) return { intent: 'month' };
    if (has(/(net ?worth|சொத்து|sothu|soththu|மொத்தம்|motham|total)/)) return { intent: 'networth' };
    if (has(/(stock|சரக்கு|sarakku|reorder|item)/)) return { intent: 'stock' };
    if (has(/(alert|இன்னைக்கு|innaikku|innikki|today|என்ன பண்ணணும்|enna pannanum)/)) return { intent: 'alerts' };
    if (has(/(rate|exchange|ரேட்|anuppalama|அனுப்பலாமா|riyal|qar|remit|transfer pannalama)/)) return { intent: 'fx' };
    if (has(/(invest|முதலீடு|mudhaleedu|sip|mutual)/)) return { intent: 'invest' };
    if (has(/(tax|வரி|vari|gst|nri|itr)/)) return { intent: 'tax' };
    if (has(/(trading|p&l|pnl|trade|profit|loss|nifty)/)) return { intent: 'trading' };
    if (has(/(goal|retire|இலக்கு|ilakku)/)) return { intent: 'goals' };
  }
  if (amt && BAL_WORDS.test(s) && !IN_WORDS.test(s)) return { intent: 'balance' };
  if (amt) return { intent: 'entry' };
  return { intent: 'unknown' };
}
