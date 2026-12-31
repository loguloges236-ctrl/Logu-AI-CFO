// Who may do what — used by BOTH the server (enforcement) and the app (what to show).
// cls 'ops' = shared business key (everyone approved), cls 'fin' = cost / profit / accounts key (admin + accountant only).
export const KINDS = {
  setting: { cls: 'ops', label: 'Settings' },
  item: { cls: 'ops', label: 'Item' },
  customer: { cls: 'ops', label: 'Customer' },
  supplier: { cls: 'ops', label: 'Supplier' },
  bill: { cls: 'ops', label: 'Bill' },
  payment: { cls: 'ops', label: 'Payment' },
  stockmove: { cls: 'ops', label: 'Stock' },
  stockcount: { cls: 'ops', label: 'Stock count' },
  itemcost: { cls: 'fin', label: 'Landed cost' },
  purchase: { cls: 'fin', label: 'Purchase' },
  expense: { cls: 'fin', label: 'Expense' },
  suppay: { cls: 'fin', label: 'Supplier payment' },
  transfer: { cls: 'fin', label: 'Cash / Bank transfer' },
  cashclose: { cls: 'ops', label: 'Cash closing' },
  staffpay: { cls: 'fin', label: 'Salary / advance' },
  staff: { cls: 'fin', label: 'Staff (சம்பளம்)' },
  finsetting: { cls: 'fin', label: 'Private settings' },
  catalog: { cls: 'ops', label: 'Catalog' },
  hist: { cls: 'fin', label: 'பழைய கணக்கு' },
};
export const ROLES = {
  admin: { label: 'Admin', ta: 'Main Admin', write: Object.keys(KINDS), fin: true, counters: true },
  // sees everything the admin sees; cannot give access, change settings, or edit / delete anything without the admin's approval
  coadmin: { label: 'Co-Admin', ta: 'நீங்க பார்க்கிற எல்லாம் பார்க்கலாம்; மாத்த / delete பண்ண உங்க approval வேணும்; access குடுக்க முடியாது', write: Object.keys(KINDS).filter((k) => !['setting', 'finsetting', 'catalog'].includes(k)), fin: true, counters: true },
  accountant: { label: 'Accountant', ta: 'கணக்கு', write: ['hist', 'item', 'customer', 'supplier', 'bill', 'payment', 'stockmove', 'itemcost', 'purchase', 'expense', 'suppay', 'transfer', 'cashclose', 'staffpay', 'staff'], fin: true, counters: true },
  billing: { label: 'Billing / Sales', ta: 'Bill போடுறவர்', write: ['customer', 'bill', 'payment', 'cashclose'], fin: false, counters: true },
  stock: { label: 'Stock keeper', ta: 'Stock பார்ப்பவர்', write: ['item', 'stockmove', 'stockcount'], fin: false, counters: false },
  sales: { label: 'Sales rep / Delivery', ta: 'Field / Delivery', write: ['customer', 'bill', 'payment', 'cashclose'], fin: false, counters: true },
};
export const isAdmin = (roles) => roles.includes('admin');
export const isCoAdmin = (roles) => !roles.includes('admin') && roles.includes('coadmin');
export const canWrite = (roles, kind) => roles.some((r) => ROLES[r]?.write.includes(kind));
export const canRead = (roles, cls) => cls === 'ops' || roles.some((r) => ROLES[r]?.fin);
// the business history (all old books, profit / loss) is only for the owner and the co-admin
export const seesHistory = (roles) => roles.includes('admin') || roles.includes('coadmin');
// old-book bills / receipts of a customer or supplier are class 'party' (same key as 'fin'): the accountant needs them to check balances.
// Everything else in the old books (expenses, GST, own money) stays 'fin' = owner and co-admin only.
export const PARTY_TYPES = ['sale', 'receipt', 'purchase', 'paid'];
export const clsOf = (kind, obj) => (kind === 'hist' && PARTY_TYPES.includes(obj?.type) ? 'party' : KINDS[kind].cls);
export const keyName = (cls) => (cls === 'party' ? 'fin' : cls);
export const canReadKind = (roles, kind, cls) => canRead(roles, cls) && (kind !== 'hist' || cls === 'party' || seesHistory(roles));
export const seesMoney = (roles) => roles.some((r) => ROLES[r]?.fin);              // cost, profit, purchase rates
export const seesPrices = (roles) => roles.some((r) => r !== 'stock');               // selling rates (stock keeper sees qty only)
// saved money records changed or removed by staff wait for the admin
const LOCKED = ['hist', 'bill', 'payment', 'purchase', 'expense', 'stockmove', 'stockcount', 'itemcost', 'suppay', 'transfer', 'cashclose', 'staffpay'];
export function needsApproval(roles, kind, action) {
  if (isAdmin(roles)) return false;
  if (roles.includes('accountant') && !isCoAdmin(roles) && action === 'edit' && ['payment', 'hist'].includes(kind)) return false; // the accountant corrects party money; every change is logged and the admin is told
  if (isCoAdmin(roles) || LOCKED.includes(kind)) return true;
  return action === 'delete';
}
