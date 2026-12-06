-- Metrix schema. D1 is SQLite: timestamps are integer epoch milliseconds.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','member')),
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- Browser logins. Only the SHA-256 of the session token is stored.
CREATE TABLE IF NOT EXISTS login_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_login_sessions_user ON login_sessions(user_id);

-- API tokens for agents and scripts. Only the SHA-256 of the token is stored.
CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  scopes TEXT NOT NULL,               -- JSON array of permission strings
  app_id TEXT,                        -- when set, the token only works on this app
  expires_at INTEGER,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);

CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  app_key TEXT NOT NULL UNIQUE,       -- the value SDKs send in the App-Key header
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS app_members (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','editor','viewer')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_app_members_user ON app_members(user_id);

-- Per-app, per-day salt used to hash visitors into anonymous user ids.
CREATE TABLE IF NOT EXISTS app_salts (
  app_id TEXT NOT NULL,
  day TEXT NOT NULL,                  -- YYYY-MM-DD (UTC)
  salt TEXT NOT NULL,
  PRIMARY KEY (app_id, day)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL,
  is_debug INTEGER NOT NULL DEFAULT 0,
  ts INTEGER NOT NULL,
  event_name TEXT NOT NULL,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  os_name TEXT NOT NULL DEFAULT '',
  os_version TEXT NOT NULL DEFAULT '',
  device_model TEXT NOT NULL DEFAULT '',
  locale TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  app_build_number TEXT NOT NULL DEFAULT '',
  engine_name TEXT NOT NULL DEFAULT '',
  engine_version TEXT NOT NULL DEFAULT '',
  sdk_version TEXT NOT NULL DEFAULT '',
  country_code TEXT NOT NULL DEFAULT '',
  region_name TEXT NOT NULL DEFAULT '',
  string_props TEXT NOT NULL DEFAULT '{}',
  numeric_props TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_events_app_ts ON events(app_id, is_debug, ts);
CREATE INDEX IF NOT EXISTS idx_events_session ON events(app_id, session_id, ts);

-- One row per session, maintained on ingest so session views never scan events.
CREATE TABLE IF NOT EXISTS sessions (
  app_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  is_debug INTEGER NOT NULL DEFAULT 0,
  user_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  events_count INTEGER NOT NULL DEFAULT 0,
  app_version TEXT NOT NULL DEFAULT '',
  os_name TEXT NOT NULL DEFAULT '',
  os_version TEXT NOT NULL DEFAULT '',
  device_model TEXT NOT NULL DEFAULT '',
  country_code TEXT NOT NULL DEFAULT '',
  region_name TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (app_id, session_id)
);
CREATE INDEX IF NOT EXISTS idx_sessions_last ON sessions(app_id, is_debug, last_at);

CREATE TABLE IF NOT EXISTS errors (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  is_debug INTEGER NOT NULL DEFAULT 0,
  ts INTEGER NOT NULL,
  error_message TEXT NOT NULL,
  error_type TEXT NOT NULL,
  stack_trace TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  os_name TEXT NOT NULL DEFAULT '',
  os_version TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  sdk_version TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_errors_app_ts ON errors(app_id, is_debug, ts);

CREATE TABLE IF NOT EXISTS feature_flags (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (app_id, key)
);

-- Who did what, through the GUI or an agent. Never holds secrets.
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  user_id TEXT,
  token_id TEXT,
  action TEXT NOT NULL,
  app_id TEXT,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts);
