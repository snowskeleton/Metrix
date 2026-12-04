import type { AppRole, Auth, GlobalRole } from '../types';
import { forbidden, notFound } from './http';

/** Permissions that apply inside one app. */
export const APP_PERMISSIONS = [
  'stats:read',
  'errors:read',
  'events:export',
  'app:update',
  'app:delete',
  'flags:read',
  'flags:write',
  'members:read',
  'members:write',
] as const;

/** Permissions that are not tied to one app. */
export const GLOBAL_PERMISSIONS = ['apps:create', 'users:read', 'users:write', 'audit:read'] as const;

export type AppPermission = (typeof APP_PERMISSIONS)[number];
export type GlobalPermission = (typeof GLOBAL_PERMISSIONS)[number];
export type Permission = AppPermission | GlobalPermission;

export const ALL_PERMISSIONS: readonly string[] = [...GLOBAL_PERMISSIONS, ...APP_PERMISSIONS];

/**
 * Permissions that only a logged-in browser session may use. They can change who
 * can sign in, so an API token must not be able to hold them.
 */
export const SESSION_ONLY_PERMISSIONS: readonly string[] = ['users:write'];

export const APP_ROLE_PERMISSIONS: Record<AppRole, readonly AppPermission[]> = {
  viewer: ['stats:read', 'errors:read', 'flags:read', 'members:read'],
  editor: ['stats:read', 'errors:read', 'flags:read', 'flags:write', 'events:export', 'app:update', 'members:read'],
  admin: [...APP_PERMISSIONS],
};

export const GLOBAL_ROLE_PERMISSIONS: Record<GlobalRole, readonly GlobalPermission[]> = {
  owner: [...GLOBAL_PERMISSIONS],
  admin: ['apps:create', 'users:read', 'users:write', 'audit:read'],
  member: ['apps:create'],
};

export function isAppPermission(p: string): p is AppPermission {
  return (APP_PERMISSIONS as readonly string[]).includes(p);
}

/** The app role a user holds, counting owners and admins as admin on every app. */
export async function appRoleOf(db: D1Database, auth: Auth, appId: string): Promise<AppRole | null> {
  if (auth.user.role === 'owner' || auth.user.role === 'admin') return 'admin';
  const row = await db
    .prepare('SELECT role FROM app_members WHERE app_id = ? AND user_id = ?')
    .bind(appId, auth.user.id)
    .first<{ role: AppRole }>();
  return row?.role ?? null;
}

/** Permissions the caller has in an app right now: role permissions limited by token scopes. */
export async function appPermissions(db: D1Database, auth: Auth, appId: string): Promise<Set<AppPermission>> {
  if (auth.token?.appId && auth.token.appId !== appId) return new Set();
  const role = await appRoleOf(db, auth, appId);
  if (!role) return new Set();
  const perms = new Set<AppPermission>(APP_ROLE_PERMISSIONS[role]);
  if (auth.token) for (const p of [...perms]) if (!auth.token.scopes.includes(p)) perms.delete(p);
  return perms;
}

export function globalPermissions(auth: Auth): Set<GlobalPermission> {
  const perms = new Set<GlobalPermission>(GLOBAL_ROLE_PERMISSIONS[auth.user.role]);
  if (auth.token) {
    for (const p of [...perms]) if (!auth.token.scopes.includes(p) || SESSION_ONLY_PERMISSIONS.includes(p)) perms.delete(p);
    // A token limited to one app cannot create apps or read global data.
    if (auth.token.appId) perms.clear();
  }
  return perms;
}

export function requireGlobal(auth: Auth, perm: GlobalPermission): void {
  if (!globalPermissions(auth).has(perm)) throw forbidden(`Missing permission: ${perm}`);
}

/** Throws 404 when the app does not exist or the caller has no role in it, 403 when the role lacks the permission. */
export async function requireApp(db: D1Database, auth: Auth, appId: string, perm: AppPermission): Promise<void> {
  const app = await db.prepare('SELECT 1 AS x FROM apps WHERE id = ? AND deleted_at IS NULL').bind(appId).first();
  if (!app) throw notFound('App not found');
  const role = await appRoleOf(db, auth, appId);
  if (!role) throw notFound('App not found');
  const perms = await appPermissions(db, auth, appId);
  if (!perms.has(perm)) throw forbidden(`Missing permission: ${perm}`);
}

/** Session-only guard for account-takeover levers. */
export function requireSession(auth: Auth): void {
  if (auth.token) throw forbidden('This action needs a logged-in session, not an API token');
}
