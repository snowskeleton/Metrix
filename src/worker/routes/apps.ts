import { audit } from '../lib/auth';
import { badRequest, conflict, notFound } from '../lib/http';
import { newAppKey, newId } from '../lib/ids';
import { appPermissions, appRoleOf, globalPermissions, requireApp, requireGlobal } from '../lib/perms';
import { clearIngestCaches } from './ingest';
import { AppIdParam, api, jsonBody, jsonOk, newRouter, Pagination, z } from './util';

const router = newRouter();

const AppSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    appKey: z.string().describe('Value SDKs send in the App-Key header'),
    createdAt: z.number(),
    role: z.enum(['admin', 'editor', 'viewer']).describe('Your role in this app'),
    hasEvents: z.boolean(),
  })
  .openapi('App');

async function toApp(c: any, a: any, role: 'admin' | 'editor' | 'viewer') {
  const e = await c.env.DB.prepare('SELECT 1 AS x FROM events WHERE app_id = ? LIMIT 1').bind(a.id).first();
  return { id: a.id, name: a.name, appKey: a.app_key, createdAt: a.created_at, role, hasEvents: !!e };
}

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps',
    operationId: 'listApps',
    summary: 'List apps you can see',
    tags: ['Apps'],
    responses: jsonOk(z.object({ apps: z.array(AppSchema) })),
  }),
  async (c) => {
    const auth = c.get('auth');
    const { results } = await c.env.DB.prepare('SELECT * FROM apps WHERE deleted_at IS NULL ORDER BY name').all<any>();
    const out = [];
    for (const a of results) {
      const perms = await appPermissions(c.env.DB, auth, a.id);
      if (!perms.size) continue;
      out.push(await toApp(c, a, (await appRoleOf(c.env.DB, auth, a.id))!));
    }
    return c.json({ apps: out }, 200);
  },
);

router.openapi(
  api({
    method: 'post',
    path: '/api/v1/apps',
    operationId: 'createApp',
    summary: 'Create an app',
    description: 'Returns the new app, including the App-Key to put in SDKs. The creator becomes its admin.',
    tags: ['Apps'],
    request: { body: jsonBody(z.object({ name: z.string().min(1).max(80) })) },
    responses: jsonOk(AppSchema),
  }),
  async (c) => {
    const auth = c.get('auth');
    requireGlobal(auth, 'apps:create');
    const { name } = c.req.valid('json');
    const id = newId('app');
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO apps (id,name,app_key,created_by,created_at) VALUES (?,?,?,?,?)').bind(id, name, newAppKey(), auth.user.id, now),
      c.env.DB.prepare("INSERT INTO app_members (app_id,user_id,role,created_at) VALUES (?,?, 'admin', ?)").bind(id, auth.user.id, now),
    ]);
    await audit(c, 'app.created', { appId: id, target: name });
    const a = await c.env.DB.prepare('SELECT * FROM apps WHERE id = ?').bind(id).first();
    return c.json(await toApp(c, a, 'admin'), 200);
  },
);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}',
    operationId: 'getApp',
    summary: 'Get one app',
    tags: ['Apps'],
    request: { params: AppIdParam },
    responses: jsonOk(AppSchema),
  }),
  async (c) => {
    const auth = c.get('auth');
    const { appId } = c.req.valid('param');
    const perms = await appPermissions(c.env.DB, auth, appId);
    const a = await c.env.DB.prepare('SELECT * FROM apps WHERE id = ? AND deleted_at IS NULL').bind(appId).first<any>();
    if (!a || !perms.size) throw notFound('App not found');
    return c.json(await toApp(c, a, (await appRoleOf(c.env.DB, auth, appId))!), 200);
  },
);

router.openapi(
  api({
    method: 'patch',
    path: '/api/v1/apps/{appId}',
    operationId: 'updateApp',
    summary: 'Rename an app',
    tags: ['Apps'],
    request: { params: AppIdParam, body: jsonBody(z.object({ name: z.string().min(1).max(80) })) },
    responses: jsonOk(AppSchema),
  }),
  async (c) => {
    const auth = c.get('auth');
    const { appId } = c.req.valid('param');
    await requireApp(c.env.DB, auth, appId, 'app:update');
    await c.env.DB.prepare('UPDATE apps SET name = ? WHERE id = ?').bind(c.req.valid('json').name, appId).run();
    await audit(c, 'app.renamed', { appId });
    const a = await c.env.DB.prepare('SELECT * FROM apps WHERE id = ?').bind(appId).first();
    return c.json(await toApp(c, a, (await appRoleOf(c.env.DB, auth, appId))!), 200);
  },
);

router.openapi(
  api({
    method: 'post',
    path: '/api/v1/apps/{appId}/rotate-key',
    operationId: 'rotateAppKey',
    summary: 'Replace the App-Key',
    description: 'The old key stops accepting events within a minute. Every SDK instance must be updated.',
    tags: ['Apps'],
    request: { params: AppIdParam },
    responses: jsonOk(AppSchema),
  }),
  async (c) => {
    const auth = c.get('auth');
    const { appId } = c.req.valid('param');
    await requireApp(c.env.DB, auth, appId, 'app:delete');
    await c.env.DB.prepare('UPDATE apps SET app_key = ? WHERE id = ?').bind(newAppKey(), appId).run();
    clearIngestCaches();
    await audit(c, 'app.key_rotated', { appId });
    const a = await c.env.DB.prepare('SELECT * FROM apps WHERE id = ?').bind(appId).first();
    return c.json(await toApp(c, a, (await appRoleOf(c.env.DB, auth, appId))!), 200);
  },
);

router.openapi(
  api({
    method: 'delete',
    path: '/api/v1/apps/{appId}',
    operationId: 'deleteApp',
    summary: 'Delete an app and all its data',
    description: 'Stops ingestion immediately and erases events, sessions, errors and flags. Cannot be undone.',
    tags: ['Apps'],
    request: { params: AppIdParam, query: z.object({ confirm: z.literal('true').describe('Must be "true"') }) },
    responses: jsonOk(z.object({ ok: z.boolean() })),
  }),
  async (c) => {
    const auth = c.get('auth');
    const { appId } = c.req.valid('param');
    await requireApp(c.env.DB, auth, appId, 'app:delete');
    const db = c.env.DB;
    await db.batch([
      db.prepare('UPDATE apps SET deleted_at = ?, app_key = ? WHERE id = ?').bind(Date.now(), `DELETED-${appId}`, appId),
      db.prepare('DELETE FROM events WHERE app_id = ?').bind(appId),
      db.prepare('DELETE FROM sessions WHERE app_id = ?').bind(appId),
      db.prepare('DELETE FROM errors WHERE app_id = ?').bind(appId),
      db.prepare('DELETE FROM app_salts WHERE app_id = ?').bind(appId),
      db.prepare('DELETE FROM feature_flags WHERE app_id = ?').bind(appId),
      db.prepare('DELETE FROM app_members WHERE app_id = ?').bind(appId),
    ]);
    clearIngestCaches();
    await audit(c, 'app.deleted', { appId });
    return c.json({ ok: true }, 200);
  },
);

// ---- Members ----

const MemberSchema = z
  .object({ userId: z.string(), email: z.string(), name: z.string(), role: z.enum(['admin', 'editor', 'viewer']) })
  .openapi('AppMember');
const AppRoleEnum = z.enum(['admin', 'editor', 'viewer']);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/members',
    operationId: 'listAppMembers',
    summary: 'List who has access to an app',
    description: 'Owners and admins have implicit admin access and are not listed.',
    tags: ['Members'],
    request: { params: AppIdParam },
    responses: jsonOk(z.object({ members: z.array(MemberSchema) })),
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    await requireApp(c.env.DB, c.get('auth'), appId, 'members:read');
    const { results } = await c.env.DB.prepare(
      'SELECT u.id AS userId, u.email, u.name, m.role FROM app_members m JOIN users u ON u.id = m.user_id WHERE m.app_id = ? ORDER BY u.email',
    )
      .bind(appId)
      .all();
    return c.json({ members: results as any }, 200);
  },
);

router.openapi(
  api({
    method: 'put',
    path: '/api/v1/apps/{appId}/members',
    operationId: 'setAppMember',
    summary: 'Give a user a role in an app',
    description: 'Adds the user or changes their role. Identify the user by email. The user must already exist.',
    tags: ['Members'],
    request: { params: AppIdParam, body: jsonBody(z.object({ email: z.string().email(), role: AppRoleEnum })) },
    responses: jsonOk(MemberSchema),
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    const b = c.req.valid('json');
    await requireApp(c.env.DB, c.get('auth'), appId, 'members:write');
    const u = await c.env.DB.prepare('SELECT id, email, name, disabled FROM users WHERE email = ?').bind(b.email.toLowerCase()).first<any>();
    if (!u || u.disabled) throw notFound('No active user with that email');
    await c.env.DB.prepare(
      'INSERT INTO app_members (app_id,user_id,role,created_at) VALUES (?,?,?,?) ON CONFLICT(app_id,user_id) DO UPDATE SET role = excluded.role',
    )
      .bind(appId, u.id, b.role, Date.now())
      .run();
    await audit(c, 'member.set', { appId, target: u.id, detail: { role: b.role } });
    return c.json({ userId: u.id, email: u.email, name: u.name, role: b.role }, 200);
  },
);

router.openapi(
  api({
    method: 'delete',
    path: '/api/v1/apps/{appId}/members/{userId}',
    operationId: 'removeAppMember',
    summary: 'Remove a user from an app',
    tags: ['Members'],
    request: { params: AppIdParam.extend({ userId: z.string() }) },
    responses: jsonOk(z.object({ ok: z.boolean() })),
  }),
  async (c) => {
    const { appId, userId } = c.req.valid('param');
    await requireApp(c.env.DB, c.get('auth'), appId, 'members:write');
    const r = await c.env.DB.prepare('DELETE FROM app_members WHERE app_id = ? AND user_id = ?').bind(appId, userId).run();
    if (!r.meta.changes) throw notFound('Member not found');
    await audit(c, 'member.removed', { appId, target: userId });
    return c.json({ ok: true }, 200);
  },
);

// ---- Feature flags ----

const FlagSchema = z.object({ key: z.string(), value: z.string(), updatedAt: z.number() }).openapi('FeatureFlag');
const toFlag = (f: any) => ({ key: f.key, value: f.value, updatedAt: f.updated_at });

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/flags',
    operationId: 'listFeatureFlags',
    summary: 'List feature flags',
    description: 'SDKs read these from /api/v0/feature-flags with the App-Key header.',
    tags: ['Feature flags'],
    request: { params: AppIdParam },
    responses: jsonOk(z.object({ flags: z.array(FlagSchema) })),
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    await requireApp(c.env.DB, c.get('auth'), appId, 'flags:read');
    const { results } = await c.env.DB.prepare('SELECT * FROM feature_flags WHERE app_id = ? ORDER BY key').bind(appId).all();
    return c.json({ flags: results.map(toFlag) }, 200);
  },
);

router.openapi(
  api({
    method: 'put',
    path: '/api/v1/apps/{appId}/flags/{key}',
    operationId: 'setFeatureFlag',
    summary: 'Create or update a feature flag',
    tags: ['Feature flags'],
    request: {
      params: AppIdParam.extend({ key: z.string().min(1).max(100) }),
      body: jsonBody(z.object({ value: z.string().max(1000) })),
    },
    responses: jsonOk(FlagSchema),
  }),
  async (c) => {
    const { appId, key } = c.req.valid('param');
    await requireApp(c.env.DB, c.get('auth'), appId, 'flags:write');
    const { value } = c.req.valid('json');
    if (!/^[A-Za-z0-9_.:-]+$/.test(key)) throw badRequest('Flag keys may contain letters, digits and _ . : -');
    const now = Date.now();
    const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM feature_flags WHERE app_id = ? AND key != ?').bind(appId, key).first<{ n: number }>();
    // SDKs fetch at most 50 flags per request.
    if (count!.n >= 50) throw conflict('An app can have at most 50 feature flags');
    await c.env.DB.prepare(
      `INSERT INTO feature_flags (id,app_id,key,value,created_at,updated_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(app_id,key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
      .bind(newId('flg'), appId, key, value, now, now)
      .run();
    await audit(c, 'flag.set', { appId, target: key, detail: { value } });
    return c.json({ key, value, updatedAt: now }, 200);
  },
);

router.openapi(
  api({
    method: 'delete',
    path: '/api/v1/apps/{appId}/flags/{key}',
    operationId: 'deleteFeatureFlag',
    summary: 'Delete a feature flag',
    tags: ['Feature flags'],
    request: { params: AppIdParam.extend({ key: z.string() }) },
    responses: jsonOk(z.object({ ok: z.boolean() })),
  }),
  async (c) => {
    const { appId, key } = c.req.valid('param');
    await requireApp(c.env.DB, c.get('auth'), appId, 'flags:write');
    const r = await c.env.DB.prepare('DELETE FROM feature_flags WHERE app_id = ? AND key = ?').bind(appId, key).run();
    if (!r.meta.changes) throw notFound('Flag not found');
    await audit(c, 'flag.deleted', { appId, target: key });
    return c.json({ ok: true }, 200);
  },
);

// ---- Audit log ----

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/audit',
    operationId: 'listAuditLog',
    summary: 'Recent changes made through the API and GUI',
    tags: ['Audit'],
    request: { query: Pagination.extend({ appId: z.string().optional() }) },
    responses: jsonOk(
      z.object({
        entries: z.array(z.object({ id: z.number(), ts: z.number(), userId: z.string().nullable(), tokenId: z.string().nullable(), action: z.string(), appId: z.string().nullable(), target: z.string(), detail: z.string() })),
      }),
    ),
  }),
  async (c) => {
    const auth = c.get('auth');
    const q = c.req.valid('query');
    if (q.appId) await requireApp(c.env.DB, auth, q.appId, 'members:read');
    else requireGlobal(auth, 'audit:read');
    const where = q.appId ? 'WHERE app_id = ?' : '';
    const binds = q.appId ? [q.appId, q.limit, q.offset] : [q.limit, q.offset];
    const { results } = await c.env.DB.prepare(`SELECT id, ts, user_id AS userId, token_id AS tokenId, action, app_id AS appId, target, detail FROM audit_log ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .bind(...binds)
      .all();
    return c.json({ entries: results as any }, 200);
  },
);

export default router;
