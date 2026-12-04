import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Auth, HonoEnv, UserRow } from '../types';
import { sha256Hex } from './crypto';
import { unauthorized } from './http';

export const SESSION_COOKIE = 'metrix_session';
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

function bearer(c: Context): string | null {
  const h = c.req.header('Authorization');
  if (!h) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1]!.trim() : null;
}

export async function authenticate(c: Context<HonoEnv>): Promise<Auth> {
  const db = c.env.DB;
  const now = Date.now();
  const raw = bearer(c) ?? getCookie(c, SESSION_COOKIE) ?? null;
  if (!raw) throw unauthorized();
  const hash = await sha256Hex(raw);

  if (raw.startsWith('mtx_')) {
    const t = await db
      .prepare(
        `SELECT t.id, t.scopes, t.app_id, t.expires_at, t.revoked_at,
                u.id AS uid, u.email, u.name, u.role, u.disabled, u.created_at
         FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?`,
      )
      .bind(hash)
      .first<any>();
    if (!t || t.revoked_at || t.disabled || (t.expires_at && t.expires_at < now)) throw unauthorized('Invalid or expired token');
    // Fire and forget; a failed timestamp update must not fail the request.
    c.executionCtx.waitUntil(db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').bind(now, t.id).run().catch(() => {}));
    const user: UserRow = { id: t.uid, email: t.email, name: t.name, role: t.role, disabled: t.disabled, created_at: t.created_at };
    return { user, token: { id: t.id, scopes: JSON.parse(t.scopes), appId: t.app_id } };
  }

  const s = await db
    .prepare(
      `SELECT u.id, u.email, u.name, u.role, u.disabled, u.created_at, s.expires_at
       FROM login_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    )
    .bind(hash)
    .first<any>();
  if (!s || s.disabled || s.expires_at < now) throw unauthorized('Invalid or expired session');
  const { expires_at: _e, ...user } = s;
  return { user: user as UserRow };
}

/** Attaches `auth` to the context. Permission checks happen in handlers, next to the data they guard. */
export const authMiddleware: MiddlewareHandler<HonoEnv> = async (c, next) => {
  c.set('auth', await authenticate(c));
  await next();
};

export async function audit(
  c: Context<HonoEnv>,
  action: string,
  opts: { appId?: string; target?: string; detail?: unknown } = {},
): Promise<void> {
  const a = c.get('auth');
  await c.env.DB.prepare(
    'INSERT INTO audit_log (ts, user_id, token_id, action, app_id, target, detail) VALUES (?,?,?,?,?,?,?)',
  )
    .bind(Date.now(), a?.user.id ?? null, a?.token?.id ?? null, action, opts.appId ?? null, opts.target ?? '', opts.detail ? JSON.stringify(opts.detail) : '')
    .run();
}
