import { deleteCookie, getCookie } from 'hono/cookie';
import { audit, SESSION_COOKIE, setSessionCookie } from '../lib/auth';
import { hashPassword, timingSafeEqual, verifyPassword } from '../lib/crypto';
import { badRequest, conflict, forbidden, HttpError } from '../lib/http';
import { newId } from '../lib/ids';
import { ALL_PERMISSIONS, APP_ROLE_PERMISSIONS, GLOBAL_ROLE_PERMISSIONS, SESSION_ONLY_PERMISSIONS, appPermissions, globalPermissions, requireSession } from '../lib/perms';
import { createSession, offerToken } from '../lib/session';
import { api, jsonBody, jsonOk, newRouter, z } from './util';

const UserSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    name: z.string(),
    role: z.enum(['owner', 'admin', 'member']),
    disabled: z.boolean(),
    createdAt: z.number().describe('Epoch milliseconds'),
  })
  .openapi('User');

export const toUser = (u: any) => ({
  id: u.id as string,
  email: u.email as string,
  name: u.name as string,
  role: u.role as 'owner' | 'admin' | 'member',
  disabled: !!u.disabled,
  createdAt: u.created_at as number,
});

const SessionResponse = z.object({ user: UserSchema, token: z.string().describe('Session token; also set as an HttpOnly cookie.') });

const router = newRouter();

// Per-isolate brute force brake. Not a security boundary, but it slows scripted guessing.
const attempts = new Map<string, { n: number; until: number }>();
function throttle(key: string) {
  const a = attempts.get(key);
  if (a && a.until > Date.now()) throw new HttpError(429, 'rate_limited', 'Too many attempts, try again in a minute');
}
function fail(key: string) {
  const a = attempts.get(key) ?? { n: 0, until: 0 };
  a.n += 1;
  if (a.n >= 8) {
    a.until = Date.now() + 60_000;
    a.n = 0;
  }
  attempts.set(key, a);
}

async function startSession(c: any, userId: string) {
  const token = await createSession(c.env.DB, userId, c.req.header('User-Agent') ?? '');
  setSessionCookie(c, token);
  return token;
}

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/setup',
    operationId: 'getSetupStatus',
    summary: 'Whether first-run setup is still needed',
    tags: ['Auth'],
    public: true,
    mcp: false,
    responses: jsonOk(z.object({ needsSetup: z.boolean() })),
  }),
  async (c) => {
    const row = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
    return c.json({ needsSetup: (row?.n ?? 0) === 0 }, 200);
  },
);

router.openapi(
  api({
    method: 'post',
    path: '/api/v1/setup',
    operationId: 'setup',
    summary: 'Create the first owner account',
    description: 'Only works while no users exist and requires the BOOTSTRAP_TOKEN Worker secret.',
    tags: ['Auth'],
    public: true,
    mcp: false,
    request: { body: jsonBody(z.object({ bootstrapToken: z.string(), email: z.string().email(), name: z.string().default(''), password: z.string().min(10) })) },
    responses: jsonOk(SessionResponse),
  }),
  async (c) => {
    const b = c.req.valid('json');
    const expected = c.env.BOOTSTRAP_TOKEN;
    if (!expected) throw forbidden('BOOTSTRAP_TOKEN is not configured on this Worker');
    throttle('setup');
    if (!timingSafeEqual(b.bootstrapToken, expected)) {
      fail('setup');
      throw forbidden('Wrong bootstrap token');
    }
    const id = newId('usr');
    // Insert only when the table is empty so two racing requests cannot both become owner.
    const r = await c.env.DB.prepare(
      `INSERT INTO users (id,email,name,password_hash,role,disabled,created_at)
       SELECT ?,?,?,?, 'owner', 0, ? WHERE NOT EXISTS (SELECT 1 FROM users)`,
    )
      .bind(id, b.email.toLowerCase(), b.name, await hashPassword(b.password), Date.now())
      .run();
    if (!r.meta.changes) throw conflict('Setup already completed');
    const user = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    const token = await startSession(c, id);
    c.set('auth', { user: user as any });
    await audit(c, 'setup.owner_created', { target: id });
    return c.json({ user: toUser(user), token }, 200);
  },
);

router.openapi(
  api({
    method: 'post',
    path: '/api/v1/auth/login',
    operationId: 'login',
    summary: 'Log in with email and password',
    tags: ['Auth'],
    public: true,
    mcp: false,
    request: { body: jsonBody(z.object({ email: z.string(), password: z.string() })) },
    responses: jsonOk(SessionResponse),
  }),
  async (c) => {
    const b = c.req.valid('json');
    const key = `login:${b.email.toLowerCase()}`;
    throttle(key);
    const u = await c.env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(b.email.toLowerCase()).first<any>();
    // Verify against a dummy hash for unknown users so timing does not reveal which emails exist.
    const ok = u ? await verifyPassword(b.password, u.password_hash) : (await verifyPassword(b.password, 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), false);
    if (!u || !ok || u.disabled) {
      fail(key);
      throw new HttpError(401, 'unauthorized', 'Wrong email or password');
    }
    attempts.delete(key);
    const token = await startSession(c, u.id);
    return c.json({ user: toUser(u), token }, 200);
  },
);

router.openapi(
  api({
    method: 'post',
    path: '/api/v1/auth/refresh',
    operationId: 'refreshSession',
    summary: 'Replace the session token and extend the session',
    description:
      'For apps that keep a session token (mts_...). Call it about once a day, save the new token, then use it. ' +
      'The old token stops working shortly after the new one is first used, so if the answer gets lost, keep using the old one and call this again. ' +
      'Using a replaced token later ends the session. A session ends after 90 days without a refresh. Browsers get a new cookie by themselves.',
    tags: ['Auth'],
    mcp: false,
    responses: jsonOk(z.object({ token: z.string() })),
  }),
  async (c) => {
    const auth = c.get('auth');
    requireSession(auth);
    const token = auth.session?.isCurrent ? await offerToken(c.env.DB, auth.session.hash) : null;
    if (!token) throw conflict('This token was already replaced; use the new one');
    if (getCookie(c, SESSION_COOKIE) && !c.req.header('Authorization')) setSessionCookie(c, token);
    return c.json({ token }, 200);
  },
);

router.openapi(
  api({
    method: 'post',
    path: '/api/v1/auth/logout',
    operationId: 'logout',
    summary: 'End the current login session',
    tags: ['Auth'],
    mcp: false,
    responses: jsonOk(z.object({ ok: z.boolean() })),
  }),
  async (c) => {
    const { session } = c.get('auth');
    if (session) await c.env.DB.prepare('DELETE FROM login_sessions WHERE token_hash = ?').bind(session.hash).run();
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true }, 200);
  },
);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/me',
    operationId: 'getMe',
    summary: 'Who am I, and what can I do?',
    description: 'Returns the caller, global permissions, and per-app permissions. Call this first to learn what an API token can do.',
    tags: ['Auth'],
    responses: jsonOk(
      z.object({
        user: UserSchema,
        viaToken: z.boolean(),
        tokenScopes: z.array(z.string()).nullable(),
        globalPermissions: z.array(z.string()),
        apps: z.array(z.object({ id: z.string(), name: z.string(), permissions: z.array(z.string()) })),
      }),
    ),
  }),
  async (c) => {
    const auth = c.get('auth');
    const { results } = await c.env.DB.prepare('SELECT id, name FROM apps WHERE deleted_at IS NULL ORDER BY name').all<{ id: string; name: string }>();
    const apps = [];
    for (const a of results) {
      const perms = await appPermissions(c.env.DB, auth, a.id);
      if (perms.size) apps.push({ id: a.id, name: a.name, permissions: [...perms] });
    }
    return c.json(
      {
        user: toUser(auth.user),
        viaToken: !!auth.token,
        tokenScopes: auth.token?.scopes ?? null,
        globalPermissions: [...globalPermissions(auth)],
        apps,
      },
      200,
    );
  },
);

router.openapi(
  api({
    method: 'post',
    path: '/api/v1/me/password',
    operationId: 'changeMyPassword',
    summary: 'Change my password',
    tags: ['Auth'],
    mcp: false,
    request: { body: jsonBody(z.object({ currentPassword: z.string(), newPassword: z.string().min(10) })) },
    responses: jsonOk(z.object({ ok: z.boolean() })),
  }),
  async (c) => {
    const auth = c.get('auth');
    requireSession(auth);
    const b = c.req.valid('json');
    const u = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(auth.user.id).first<{ password_hash: string }>();
    if (!u || !(await verifyPassword(b.currentPassword, u.password_hash))) throw badRequest('Current password is wrong');
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(b.newPassword), auth.user.id),
      // Sign out every other device.
      c.env.DB.prepare('DELETE FROM login_sessions WHERE user_id = ?').bind(auth.user.id),
    ]);
    await audit(c, 'user.password_changed', { target: auth.user.id });
    return c.json({ ok: true }, 200);
  },
);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/permissions',
    operationId: 'getPermissionCatalog',
    summary: 'List all permissions and which roles hold them',
    tags: ['Auth'],
    responses: jsonOk(
      z.object({
        permissions: z.array(z.string()),
        sessionOnlyPermissions: z.array(z.string()),
        globalRoles: z.record(z.string(), z.array(z.string())),
        appRoles: z.record(z.string(), z.array(z.string())),
      }),
    ),
  }),
  async (c) =>
    c.json(
      {
        permissions: [...ALL_PERMISSIONS],
        sessionOnlyPermissions: [...SESSION_ONLY_PERMISSIONS],
        globalRoles: Object.fromEntries(Object.entries(GLOBAL_ROLE_PERMISSIONS).map(([k, v]) => [k, [...v]])),
        appRoles: Object.fromEntries(Object.entries(APP_ROLE_PERMISSIONS).map(([k, v]) => [k, [...v]])),
      },
      200,
    ),
);

export { UserSchema };
export default router;
