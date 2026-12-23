// Lorav CFO — D1 schema (applied automatically on first request). Business data is only ever stored encrypted.
export const SCHEMA_VERSION = 4;
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`,
  // users: login = email or mobile. Server keeps only a hash of the auth secret. pw_wrapped / priv_enc are sealed on the device.
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, login TEXT UNIQUE NOT NULL, name TEXT, roles TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL,
     salt TEXT, iter INTEGER, auth_hash TEXT, pw_wrapped TEXT, pub_jwk TEXT, priv_enc TEXT, grant_blob TEXT, pending TEXT, created TEXT, approved TEXT, last_login TEXT, last_seen TEXT)`,
  `CREATE TABLE IF NOT EXISTS passkeys (cred_id TEXT PRIMARY KEY, user_id INTEGER, auth_hash TEXT, wrapped TEXT, label TEXT, created TEXT)`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER, created TEXT, expires TEXT, ua TEXT, seen TEXT)`,
  `CREATE TABLE IF NOT EXISTS login_fail (ip TEXT, ts TEXT)`,
  `CREATE TABLE IF NOT EXISTS req_log (ip TEXT, ts TEXT)`,
  // every business record: id made on the device, kind/cls visible (for access rules), content encrypted
  `CREATE TABLE IF NOT EXISTS recs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, cls TEXT NOT NULL, ver INTEGER NOT NULL, upd INTEGER NOT NULL, by INTEGER, blob TEXT, del INTEGER DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS recs_upd ON recs(upd)`,
  `CREATE TABLE IF NOT EXISTS counters (series TEXT PRIMARY KEY, n INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, ts TEXT, user_id INTEGER, action TEXT, kind TEXT, ref TEXT, ua TEXT)`,
  `CREATE TABLE IF NOT EXISTS approvals (id INTEGER PRIMARY KEY, ts TEXT, user_id INTEGER, action TEXT, rec_id TEXT, kind TEXT, cls TEXT, blob TEXT, status TEXT, decided_by INTEGER, decided_ts TEXT)`,
  `CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, user_id INTEGER, p256dh TEXT, auth TEXT, created TEXT)`,
  `CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, user_id INTEGER, at TEXT, blob TEXT)`,
  // big files (catalog pages), one row per page, sealed on the admin's phone with the business key
  // attendance: times are the server's clock (staff cannot change them); places are sealed on the phone to the business attendance key — only admin / accountant can open them
  `CREATE TABLE IF NOT EXISTS att (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, day TEXT NOT NULL, in_ts TEXT, out_ts TEXT, in_loc TEXT, out_loc TEXT, late INTEGER DEFAULT 0, UNIQUE(user_id, day))`,
  `CREATE TABLE IF NOT EXISTS att_pt (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, day TEXT NOT NULL, ts TEXT NOT NULL, loc TEXT)`,
  `CREATE INDEX IF NOT EXISTS att_pt_ud ON att_pt(user_id, day)`,
  `CREATE TABLE IF NOT EXISTS files (id TEXT NOT NULL, part INTEGER NOT NULL, upd TEXT, by INTEGER, blob TEXT, PRIMARY KEY(id, part))`,
];
// columns added after first release (each one may already exist on a new database)
export const ALTERS = ['ALTER TABLE users ADD COLUMN last_seen TEXT', 'ALTER TABLE sessions ADD COLUMN seen TEXT'];
