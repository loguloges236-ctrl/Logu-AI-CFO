-- Logu AI CFO (Cloudflare D1) schema
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK (id = 1), pass_hash TEXT NOT NULL, salt TEXT NOT NULL, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, created TEXT NOT NULL, expires TEXT NOT NULL, ua TEXT);
CREATE TABLE IF NOT EXISTS login_fail (ip TEXT NOT NULL, ts TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS api_keys (key_hash TEXT PRIMARY KEY, label TEXT, created TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS txns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  area TEXT NOT NULL DEFAULT 'personal',      -- personal | business | trading
  kind TEXT NOT NULL DEFAULT 'out',           -- in | out
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',       -- INR | QAR
  amount_inr REAL NOT NULL,
  category TEXT DEFAULT '',
  note TEXT DEFAULT '',
  source TEXT DEFAULT 'manual',               -- manual | sms | chat | import | dhan
  raw_hash TEXT,
  created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_txns_date ON txns(date);
CREATE INDEX IF NOT EXISTS idx_txns_hash ON txns(raw_hash);

CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  area TEXT NOT NULL DEFAULT 'personal',
  kind TEXT NOT NULL DEFAULT 'savings',       -- cash | savings | emergency | fd | liquid_mf | equity_mf | stocks | gold | trading_capital | other
  value REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  note TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS debts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  balance REAL NOT NULL,
  rate REAL NOT NULL DEFAULT 0,               -- yearly interest %
  emi REAL NOT NULL DEFAULT 0,
  due_day INTEGER NOT NULL DEFAULT 5,
  area TEXT NOT NULL DEFAULT 'personal',
  note TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  target REAL NOT NULL,
  target_date TEXT NOT NULL,
  saved REAL NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 3,
  inflation REAL NOT NULL DEFAULT 6,
  created TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  unit TEXT DEFAULT 'pcs',
  qty REAL NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  price REAL NOT NULL DEFAULT 0,
  reorder_level REAL NOT NULL DEFAULT 0,
  gst_rate REAL NOT NULL DEFAULT 18
);

CREATE TABLE IF NOT EXISTS stock_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  kind TEXT NOT NULL,                         -- buy | sell | adjust
  qty REAL NOT NULL,
  rate REAL NOT NULL DEFAULT 0,
  party TEXT DEFAULT '',
  note TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_moves_item ON stock_moves(item_id, date);

CREATE TABLE IF NOT EXISTS dues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  party TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'receivable',    -- receivable (client owes us) | payable (we owe supplier)
  amount REAL NOT NULL,
  due_date TEXT NOT NULL,
  paid INTEGER NOT NULL DEFAULT 0,
  note TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  symbol TEXT DEFAULT '',
  segment TEXT NOT NULL DEFAULT 'fno',        -- intraday | fno | delivery_st | delivery_lt
  setup TEXT DEFAULT '',
  pnl REAL NOT NULL,
  charges REAL NOT NULL DEFAULT 0,
  note TEXT DEFAULT '',
  source TEXT DEFAULT 'manual',
  ext_id TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_trades_date ON trades(date);

CREATE TABLE IF NOT EXISTS fx (date TEXT PRIMARY KEY, qar_inr REAL NOT NULL);
CREATE TABLE IF NOT EXISTS remittances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  qar REAL NOT NULL,
  inr REAL NOT NULL,
  fee_qar REAL NOT NULL DEFAULT 0,
  service TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS india_days (id INTEGER PRIMARY KEY AUTOINCREMENT, from_date TEXT NOT NULL, to_date TEXT NOT NULL, note TEXT DEFAULT '');

CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS alerts_sent (key TEXT PRIMARY KEY, ts TEXT NOT NULL);
