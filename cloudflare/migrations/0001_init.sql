-- Logu AI CFO (Cloudflare D1) — ZERO-KNOWLEDGE schema.
-- The server never stores readable financial data: every money record lives inside
-- AES-GCM encrypted "vault" blobs whose key exists only on the owner's devices
-- (unlocked by Face ID passkey PRF or the backup password).
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, created TEXT NOT NULL, expires TEXT NOT NULL, ua TEXT);
CREATE TABLE IF NOT EXISTS login_fail (ip TEXT NOT NULL, ts TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS api_keys (key_hash TEXT PRIMARY KEY, label TEXT, created TEXT NOT NULL);

-- unlock methods: each stores only a hash of an auth secret + the master key wrapped by a key the server never sees
CREATE TABLE IF NOT EXISTS auth_pw (id INTEGER PRIMARY KEY CHECK (id = 1), salt TEXT NOT NULL, iter INTEGER NOT NULL, auth_hash TEXT NOT NULL, wrapped TEXT NOT NULL, updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS auth_passkeys (cred_id TEXT PRIMARY KEY, auth_hash TEXT NOT NULL, wrapped TEXT NOT NULL, label TEXT, created TEXT NOT NULL);

-- encrypted data
CREATE TABLE IF NOT EXISTS vault (name TEXT PRIMARY KEY, ver INTEGER NOT NULL, blob TEXT NOT NULL, updated TEXT NOT NULL);
-- server-written items (bank SMS, Dhan) sealed to the owner's inbox PUBLIC key; only the device can open them
CREATE TABLE IF NOT EXISTS inbox_key (id INTEGER PRIMARY KEY CHECK (id = 1), pub_jwk TEXT NOT NULL, wrapped_priv TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, kind TEXT NOT NULL, blob TEXT NOT NULL, hash TEXT);
CREATE INDEX IF NOT EXISTS idx_inbox_hash ON inbox(hash);
CREATE TABLE IF NOT EXISTS seen_hashes (hash TEXT PRIMARY KEY, ts TEXT NOT NULL);
-- notifications pre-computed and encrypted by the device; server only knows the date
CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, blob TEXT NOT NULL);

-- public market data (not personal)
CREATE TABLE IF NOT EXISTS fx (date TEXT PRIMARY KEY, qar_inr REAL NOT NULL);
CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created TEXT NOT NULL);
