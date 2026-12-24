// Login sessions, for the web UI (as a cookie) and for apps (as a bearer token).
//
// A session's token is replaced about once a day, and each replacement extends the session. Handing out a new
// token doesn't retire the old one: that happens when the new one is first used. So a client that never got the
// answer (lost connection, closed tab) still holds a token that works, and simply asks again.
import type { UserRow } from '../types';
import { newSecret, sha256Hex } from './crypto';
import { unauthorized } from './http';

/** A session ends when it goes unused for this long. */
export const SESSION_TTL_MS = 90 * 24 * 3600 * 1000;
/** How old a cookie's token gets before a request replaces it. */
export const ROTATE_AFTER_MS = 24 * 3600 * 1000;
/** How long a replaced token still works, for requests that were already under way. Also how long a new cookie may take to arrive. */
export const GRACE_MS = 60_000;

export interface SessionInfo {
  /** Hash of the session's current token. */
  hash: string;
  rotatedAt: number;
  /** False when the caller used the token that was just replaced. */
  isCurrent: boolean;
}

export async function createSession(db: D1Database, userId: string, userAgent: string): Promise<string> {
  const token = newSecret('mts');
  const now = Date.now();
  await db
    .prepare('INSERT INTO login_sessions (token_hash, user_id, created_at, expires_at, user_agent, rotated_at) VALUES (?,?,?,?,?,?)')
    .bind(await sha256Hex(token), userId, now, now + SESSION_TTL_MS, userAgent.slice(0, 200), now)
    .run();
  return token;
}

export async function findSession(db: D1Database, token: string): Promise<{ user: UserRow; session: SessionInfo }> {
  const hash = await sha256Hex(token);
  const now = Date.now();
  const s = await db
    .prepare(
      `SELECT u.id, u.email, u.name, u.role, u.disabled, u.created_at,
              s.token_hash, s.next_hash, s.prev_until, s.rotated_at, s.expires_at
       FROM login_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?1 OR s.next_hash = ?1 OR s.prev_hash = ?1`,
    )
    .bind(hash)
    .first<any>();
  if (!s || s.disabled || s.expires_at < now) throw unauthorized('Invalid or expired session');
  const user: UserRow = { id: s.id, email: s.email, name: s.name, role: s.role, disabled: s.disabled, created_at: s.created_at };

  if (s.token_hash === hash) return { user, session: { hash, rotatedAt: s.rotated_at, isCurrent: true } };

  if (s.next_hash === hash) {
    // First use: the client has the new token, so the old one can go. Two requests racing here is harmless,
    // since only the first still matches next_hash.
    await db
      .prepare(
        `UPDATE login_sessions SET prev_hash = token_hash, prev_until = ?, token_hash = next_hash, next_hash = NULL, rotated_at = ?, expires_at = ?
         WHERE next_hash = ?`,
      )
      .bind(now + GRACE_MS, now, now + SESSION_TTL_MS, hash)
      .run();
    return { user, session: { hash, rotatedAt: now, isCurrent: true } };
  }

  if (now < s.prev_until) return { user, session: { hash: s.token_hash, rotatedAt: s.rotated_at, isCurrent: false } };

  // The rightful client moved on, so someone else has a copy, or they do and the client is the one left behind.
  // There's no telling which, so the session ends for both.
  await db.batch([
    db.prepare('DELETE FROM login_sessions WHERE prev_hash = ?').bind(hash),
    db.prepare("INSERT INTO audit_log (ts, user_id, action) VALUES (?, ?, 'session.reuse_detected')").bind(now, user.id),
  ]);
  throw unauthorized('Invalid or expired session');
}

/**
 * Makes a replacement token, which takes over when it's first used. Returns null when the session has moved on.
 * With `ifNoneOffered`, also when one was handed out moments ago: a page sends several requests at once with the
 * same cookie, and only one of the answers may set a new one.
 */
export async function offerToken(db: D1Database, currentHash: string, opts: { ifNoneOffered?: boolean } = {}): Promise<string | null> {
  const token = newSecret('mts');
  const now = Date.now();
  const r = await db
    .prepare(`UPDATE login_sessions SET next_hash = ?, next_at = ? WHERE token_hash = ? ${opts.ifNoneOffered ? 'AND (next_hash IS NULL OR next_at < ?)' : ''}`)
    .bind(...[await sha256Hex(token), now, currentHash, ...(opts.ifNoneOffered ? [now - GRACE_MS] : [])])
    .run();
  return r.meta.changes ? token : null;
}
