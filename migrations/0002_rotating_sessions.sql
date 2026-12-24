-- Login sessions renew themselves by swapping their token for a new one.
-- token_hash is the current token. next_hash is a replacement that was handed out but not used yet; its first
-- use makes it current. prev_hash is the token it replaced, still accepted until prev_until.
-- SQLite has no ADD COLUMN IF NOT EXISTS; migrate.ts copes with another isolate having got here first.
ALTER TABLE login_sessions ADD COLUMN next_hash TEXT;
ALTER TABLE login_sessions ADD COLUMN next_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE login_sessions ADD COLUMN prev_hash TEXT;
ALTER TABLE login_sessions ADD COLUMN prev_until INTEGER NOT NULL DEFAULT 0;
ALTER TABLE login_sessions ADD COLUMN rotated_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_login_sessions_next ON login_sessions(next_hash);
CREATE INDEX IF NOT EXISTS idx_login_sessions_prev ON login_sessions(prev_hash);
