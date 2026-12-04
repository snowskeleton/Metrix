import { audit } from '../lib/auth';
import { hashPassword, newSecret, sha256Hex } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { newId } from '../lib/ids';
import { ALL_PERMISSIONS, APP_PERMISSIONS, GLOBAL_PERMISSIONS, SESSION_ONLY_PERMISSIONS, appPermissions, globalPermissions, requireGlobal, requireSession } from '../lib/perms';
import { toUser, UserSchema } from './auth';
import { api, jsonBody, jsonOk, newRouter, Pagination, z } from './util';

const router = newRouter();
const Role = z.enum(['owner', 'admin', 'member']);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/users',
    operationId: 'listUsers',
    summary: 'List users',
    tags: ['Users'],
    request: { query: Pagination },
    responses: jsonOk(z.object({ users: z.array(UserSchema), total: z.number() })),
  }),
  async (c) => {
    requireGlobal(c.get('auth'), 'users:read');
    const { limit, offset } = c.req.valid('query');
    const { results } = await c.env.DB.prepare('SELECT * FROM users ORDER BY created_at LIMIT ? OFFSET ?').bind(limit, offset).all();
    const total = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
    return c.json({ users: results.map(toUser), total: total!.n }, 200);
  },
);

/** Admins manage members only; owners manage everyone. */
function assertCanManage(actorRole: string, targetRole: string, newRole?: string) {
  if (actorRole === 'owner') return;
  if (targetRole !== 'member' || (newRole && newRole !== 'member')) throw forbidden('Only an owner can manage admins and owners');
}

router.openapi(
  api({
    method: 'post',
    path: '/api/v1/users',
    operationId: 'createUser',
    summary: 'Create a user',
    description: 'Session-only. Owners can create any role; admins can create members.',
    tags: ['Users'],
    mcp: false,
    request: { body: jsonBody(z.object({ email: z.string().email(), name: z.string().default(''), password: z.string().min(10), role: Role.default('member') })) },
    responses: jsonOk(UserSchema),
  }),
  async (c) => {
    const auth = c.get('auth');
    requireSession(auth);
    requireGlobal(auth, 'users:write');
    const b = c.req.valid('json');
    assertCanManage(auth.user.role, 'member', b.role);
    const id = newId('usr');
    try {
      await c.env.DB.prepare('INSERT INTO users (id,email,name,password_hash,role,disabled,created_at) VALUES (?,?,?,?,?,0,?)')
        .bind(id, b.email.toLowerCase(), b.name, await hashPassword(b.password), b.role, Date.now())
        .run();
    } catch (e: any) {
      if (String(e.message).includes('UNIQUE')) throw conflict('A user with that email already exists');
      throw e;
    }
    await audit(c, 'user.created', { target: id, detail: { role: b.role } });
    const u = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    return c.json(toUser(u), 200);
  },
);

router.openapi(
  api({
    method: 'patch',
    path: '/api/v1/users/{userId}',
    operationId: 'updateUser',
    summary: 'Update a user',
    description: 'Session-only. Change name, role, disabled state or reset the password. Disabling revokes access immediately, including API tokens.',
    tags: ['Users'],
    mcp: false,
    request: {
      params: z.object({ userId: z.string() }),
      body: jsonBody(z.object({ name: z.string().optional(), role: Role.optional(), disabled: z.boolean().optional(), password: z.string().min(10).optional() })),
    },
    responses: jsonOk(UserSchema),
  }),
  async (c) => {
    const auth = c.get('auth');
    requireSession(auth);
    requireGlobal(auth, 'users:write');
    const { userId } = c.req.valid('param');
    const b = c.req.valid('json');
    const target = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<any>();
    if (!target) throw notFound('User not found');
    assertCanManage(auth.user.role, target.role, b.role);
    if (userId === auth.user.id && (b.role || b.disabled)) throw badRequest('You cannot change your own role or disable yourself');
    if ((b.role && b.role !== 'owner' && target.role === 'owner') || b.disabled) {
      if (target.role === 'owner') {
        const owners = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role='owner' AND disabled=0").first<{ n: number }>();
        if (owners!.n <= 1) throw conflict('There must be at least one active owner');
      }
    }
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (b.name !== undefined) (sets.push('name = ?'), vals.push(b.name));
    if (b.role !== undefined) (sets.push('role = ?'), vals.push(b.role));
    if (b.disabled !== undefined) (sets.push('disabled = ?'), vals.push(b.disabled ? 1 : 0));
    if (b.password !== undefined) (sets.push('password_hash = ?'), vals.push(await hashPassword(b.password)));
    if (!sets.length) throw badRequest('Nothing to update');
    const stmts = [c.env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, userId)];
    if (b.password !== undefined || b.disabled) stmts.push(c.env.DB.prepare('DELETE FROM login_sessions WHERE user_id = ?').bind(userId));
    await c.env.DB.batch(stmts);
    await audit(c, 'user.updated', { target: userId, detail: { fields: Object.keys(b) } });
    const u = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
    return c.json(toUser(u), 200);
  },
);

// ---- API tokens ----

const TokenSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    prefix: z.string().describe('First characters of the token, for recognising it in lists'),
    scopes: z.array(z.string()),
    appId: z.string().nullable(),
    expiresAt: z.number().nullable(),
    lastUsedAt: z.number().nullable(),
    createdAt: z.number(),
    revokedAt: z.number().nullable(),
  })
  .openapi('ApiToken');

const toToken = (t: any) => ({
  id: t.id, name: t.name, prefix: t.prefix, scopes: JSON.parse(t.scopes), appId: t.app_id,
  expiresAt: t.expires_at, lastUsedAt: t.last_used_at, createdAt: t.created_at, revokedAt: t.revoked_at,
});

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/tokens',
    operationId: 'listMyTokens',
    summary: 'List my API tokens',
    tags: ['Tokens'],
    mcp: false,
    responses: jsonOk(z.object({ tokens: z.array(TokenSchema) })),
  }),
  async (c) => {
    const auth = c.get('auth');
    requireSession(auth);
    const { results } = await c.env.DB.prepare('SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC').bind(auth.user.id).all();
    return c.json({ tokens: results.map(toToken) }, 200);
  },
);

router.openapi(
  api({
    method: 'post',
    path: '/api/v1/tokens',
    operationId: 'createToken',
    summary: 'Create an API token',
    description:
      'Session-only. The token acts as you, limited to the scopes you pick, and loses power if you do. The secret is returned once. ' +
      `Valid scopes: ${ALL_PERMISSIONS.filter((p) => !SESSION_ONLY_PERMISSIONS.includes(p)).join(', ')}.`,
    tags: ['Tokens'],
    mcp: false,
    request: {
      body: jsonBody(
        z.object({
          name: z.string().min(1).max(80),
          scopes: z.array(z.string()).min(1),
          appId: z.string().optional().describe('Limit the token to one app. Required for app-level scopes unless you want them on every app.'),
          expiresInDays: z.number().int().min(1).max(3650).optional(),
        }),
      ),
    },
    responses: jsonOk(z.object({ token: z.string(), info: TokenSchema })),
  }),
  async (c) => {
    const auth = c.get('auth');
    requireSession(auth);
    const b = c.req.valid('json');
    const scopes = [...new Set(b.scopes)];
    const globalHeld = globalPermissions(auth);
    for (const s of scopes) {
      if (!ALL_PERMISSIONS.includes(s)) throw badRequest(`Unknown scope: ${s}`);
      if (SESSION_ONLY_PERMISSIONS.includes(s)) throw badRequest(`Scope ${s} cannot be given to an API token`);
      if ((GLOBAL_PERMISSIONS as readonly string[]).includes(s)) {
        if (b.appId) throw badRequest(`Scope ${s} is global and cannot be combined with appId`);
        if (!globalHeld.has(s as any)) throw forbidden(`You do not hold ${s}`);
      }
    }
    if (b.appId) {
      const held = await appPermissions(c.env.DB, auth, b.appId);
      if (!held.size) throw notFound('App not found');
      for (const s of scopes) if (!held.has(s as any)) throw forbidden(`You do not hold ${s} on that app`);
    } else {
      // A token with no app limit: every app scope must be held on at least one app.
      const appScopes = scopes.filter((s) => (APP_PERMISSIONS as readonly string[]).includes(s));
      if (appScopes.length) {
        const { results } = await c.env.DB.prepare('SELECT id FROM apps WHERE deleted_at IS NULL').all<{ id: string }>();
        const union = new Set<string>();
        for (const a of results) for (const p of await appPermissions(c.env.DB, auth, a.id)) union.add(p);
        for (const s of appScopes) if (!union.has(s)) throw forbidden(`You do not hold ${s} on any app`);
      }
    }
    const secret = newSecret('mtx');
    const id = newId('tok');
    const now = Date.now();
    await c.env.DB.prepare('INSERT INTO api_tokens (id,user_id,name,token_hash,prefix,scopes,app_id,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(id, auth.user.id, b.name, await sha256Hex(secret), secret.slice(0, 10), JSON.stringify(scopes), b.appId ?? null, b.expiresInDays ? now + b.expiresInDays * 86400_000 : null, now)
      .run();
    await audit(c, 'token.created', { appId: b.appId, target: id, detail: { scopes } });
    const row = await c.env.DB.prepare('SELECT * FROM api_tokens WHERE id = ?').bind(id).first();
    return c.json({ token: secret, info: toToken(row) }, 200);
  },
);

router.openapi(
  api({
    method: 'delete',
    path: '/api/v1/tokens/{tokenId}',
    operationId: 'revokeToken',
    summary: 'Revoke an API token',
    tags: ['Tokens'],
    mcp: false,
    request: { params: z.object({ tokenId: z.string() }) },
    responses: jsonOk(z.object({ ok: z.boolean() })),
  }),
  async (c) => {
    const auth = c.get('auth');
    requireSession(auth);
    const { tokenId } = c.req.valid('param');
    // Owners and admins can revoke anyone's token; everyone else only their own.
    const own = auth.user.role === 'member' ? 'AND user_id = ?' : '';
    const r = await c.env.DB.prepare(`UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL ${own}`)
      .bind(...[Date.now(), tokenId, ...(own ? [auth.user.id] : [])])
      .run();
    if (!r.meta.changes) throw notFound('Token not found');
    await audit(c, 'token.revoked', { target: tokenId });
    return c.json({ ok: true }, 200);
  },
);

export default router;
