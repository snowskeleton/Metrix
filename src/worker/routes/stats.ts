import { badRequest, notFound } from '../lib/http';
import { requireApp } from '../lib/perms';
import { AppIdParam, api, jsonOk, newRouter, Pagination, z } from './util';

const router = newRouter();
const DAY = 86400_000;

const Filters = z.object({
  buildMode: z.enum(['release', 'debug']).default('release').describe('Debug builds are kept apart from release builds.'),
  startDate: z.string().optional().describe('ISO 8601. Defaults to 30 days before endDate.'),
  endDate: z.string().optional().describe('ISO 8601. Defaults to now.'),
  granularity: z.enum(['hour', 'day', 'month']).default('day'),
  countryCode: z.string().optional(),
  osName: z.string().optional(),
  osVersion: z.string().optional(),
  deviceModel: z.string().optional(),
  eventName: z.string().optional(),
  appVersion: z.string().optional(),
});
type F = z.infer<typeof Filters>;

function range(f: F): { from: number; to: number } {
  const to = f.endDate ? Date.parse(f.endDate) : Date.now();
  const from = f.startDate ? Date.parse(f.startDate) : to - 30 * DAY;
  if (Number.isNaN(to) || Number.isNaN(from)) throw badRequest('startDate and endDate must be ISO 8601 timestamps');
  return { from, to };
}

/** WHERE clause over the events table, using alias `e`. */
function where(appId: string, f: F, r = range(f)) {
  const parts = ['e.app_id = ?', 'e.is_debug = ?', 'e.ts BETWEEN ? AND ?'];
  const binds: unknown[] = [appId, f.buildMode === 'debug' ? 1 : 0, r.from, r.to];
  const eq: [string | undefined, string][] = [
    [f.countryCode, 'e.country_code'], [f.osName, 'e.os_name'], [f.osVersion, 'e.os_version'],
    [f.deviceModel, 'e.device_model'], [f.eventName, 'e.event_name'], [f.appVersion, 'e.app_version'],
  ];
  for (const [v, col] of eq) if (v !== undefined && v !== '') (parts.push(`${col} = ?`), binds.push(v));
  return { sql: parts.join(' AND '), binds };
}

const BUCKET: Record<F['granularity'], string> = {
  hour: "strftime('%Y-%m-%dT%H:00:00Z', e.ts/1000, 'unixepoch')",
  day: "strftime('%Y-%m-%dT00:00:00Z', e.ts/1000, 'unixepoch')",
  month: "strftime('%Y-%m-01T00:00:00Z', e.ts/1000, 'unixepoch')",
};

const KeyMetricsRow = z.object({ dailyUsers: z.number(), sessions: z.number(), events: z.number(), durationSeconds: z.number().describe('Median session duration') });

async function keyMetrics(db: D1Database, appId: string, f: F, r: { from: number; to: number }) {
  const w = where(appId, f, r);
  // Per-session rows first, so users, sessions, events and duration all come from one scan.
  const row = await db
    .prepare(
      `WITH s AS (
         SELECT e.user_id, e.session_id, MIN(e.ts) AS mn, MAX(e.ts) AS mx, COUNT(*) AS n
         FROM events e WHERE ${w.sql} GROUP BY e.user_id, e.session_id
       ), d AS (
         SELECT (mx - mn) / 1000.0 AS dur, ROW_NUMBER() OVER (ORDER BY mx - mn) AS rn, COUNT(*) OVER () AS cnt FROM s
       )
       SELECT
         COUNT(DISTINCT user_id) AS users,
         COUNT(*) AS sessions,
         COALESCE(SUM(n), 0) AS events,
         CAST(julianday(date(MAX(mx)/1000, 'unixepoch')) - julianday(date(MIN(mn)/1000, 'unixepoch')) AS INTEGER) AS span,
         (SELECT AVG(dur) FROM d WHERE rn IN ((cnt + 1) / 2, (cnt + 2) / 2)) AS median
       FROM s`,
    )
    .bind(...w.binds)
    .first<any>();
  const days = Math.max(row?.span ?? 0, 1);
  return { dailyUsers: (row?.users ?? 0) / days, sessions: row?.sessions ?? 0, events: row?.events ?? 0, durationSeconds: row?.median ?? 0 };
}

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/stats/metrics',
    operationId: 'getKeyMetrics',
    summary: 'Daily users, sessions, events and median session duration, with the previous period',
    tags: ['Stats'],
    request: { params: AppIdParam, query: Filters },
    responses: jsonOk(z.object({ current: KeyMetricsRow, previous: KeyMetricsRow })),
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    const f = c.req.valid('query');
    await requireApp(c.env.DB, c.get('auth'), appId, 'stats:read');
    const r = range(f);
    const span = r.to - r.from;
    const [current, previous] = await Promise.all([
      keyMetrics(c.env.DB, appId, f, r),
      keyMetrics(c.env.DB, appId, f, { from: r.from - span, to: r.from - 1 }),
    ]);
    return c.json({ current, previous }, 200);
  },
);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/stats/periodic',
    operationId: 'getPeriodicStats',
    summary: 'Users, sessions and events per hour, day or month',
    tags: ['Stats'],
    request: { params: AppIdParam, query: Filters },
    responses: jsonOk(z.array(z.object({ period: z.string(), users: z.number(), sessions: z.number(), events: z.number() }))),
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    const f = c.req.valid('query');
    await requireApp(c.env.DB, c.get('auth'), appId, 'stats:read');
    const w = where(appId, f);
    const { results } = await c.env.DB.prepare(
      `SELECT ${BUCKET[f.granularity]} AS period, COUNT(DISTINCT e.user_id) AS users, COUNT(DISTINCT e.session_id) AS sessions, COUNT(*) AS events
       FROM events e WHERE ${w.sql} GROUP BY period ORDER BY period`,
    )
      .bind(...w.binds)
      .all();
    return c.json(results as any, 200);
  },
);

export const TOP_DIMENSIONS = {
  countries: { col: 'country_code', events: false },
  regions: { col: 'region_name', events: false },
  'operating-systems': { col: 'os_name', events: false },
  'os-versions': { col: 'os_version', events: false },
  devices: { col: 'device_model', events: false },
  events: { col: 'event_name', events: true },
  'app-versions': { col: 'app_version', events: false },
  'build-numbers': { col: 'app_build_number', events: false },
  locales: { col: 'locale', events: false },
  'sdk-versions': { col: 'sdk_version', events: false },
} as const;

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/stats/top/{dimension}',
    operationId: 'getTopValues',
    summary: 'Top values of one dimension',
    description: 'Counts unique sessions per value, except for `events`, which counts events.',
    tags: ['Stats'],
    request: {
      params: AppIdParam.extend({ dimension: z.enum(Object.keys(TOP_DIMENSIONS) as [keyof typeof TOP_DIMENSIONS]) }),
      query: Filters.extend({ limit: z.coerce.number().int().min(1).max(500).default(50) }),
    },
    responses: jsonOk(z.array(z.object({ name: z.string(), value: z.number() }))),
  }),
  async (c) => {
    const { appId, dimension } = c.req.valid('param');
    const { limit, ...f } = c.req.valid('query');
    await requireApp(c.env.DB, c.get('auth'), appId, 'stats:read');
    const d = TOP_DIMENSIONS[dimension];
    const w = where(appId, f);
    const { results } = await c.env.DB.prepare(
      `SELECT e.${d.col} AS name, ${d.events ? 'COUNT(*)' : 'COUNT(DISTINCT e.session_id)'} AS value
       FROM events e WHERE ${w.sql} GROUP BY e.${d.col} ORDER BY value DESC, name LIMIT ?`,
    )
      .bind(...w.binds, limit)
      .all();
    return c.json(results as any, 200);
  },
);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/stats/props',
    operationId: 'getEventProps',
    summary: 'Breakdown of custom event properties',
    description: 'String properties are counted per value. Numeric properties return count, min, max, sum and median. Filter by eventName to look at one event.',
    tags: ['Stats'],
    request: { params: AppIdParam, query: Filters },
    responses: jsonOk(
      z.object({
        strings: z.array(z.object({ key: z.string(), value: z.string(), events: z.number() })),
        numerics: z.array(z.object({ key: z.string(), events: z.number(), median: z.number(), min: z.number(), max: z.number(), sum: z.number() })),
      }),
    ),
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    const f = c.req.valid('query');
    await requireApp(c.env.DB, c.get('auth'), appId, 'stats:read');
    const w = where(appId, f);
    const [s, n] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT j.key AS key, j.value AS value, COUNT(*) AS events FROM events e, json_each(e.string_props) j
         WHERE ${w.sql} GROUP BY j.key, j.value ORDER BY j.key, events DESC LIMIT 1000`,
      ).bind(...w.binds),
      c.env.DB.prepare(
        `WITH v AS (
           SELECT j.key AS key, CAST(j.value AS REAL) AS val FROM events e, json_each(e.numeric_props) j WHERE ${w.sql}
         ), r AS (
           SELECT key, val, ROW_NUMBER() OVER (PARTITION BY key ORDER BY val) AS rn, COUNT(*) OVER (PARTITION BY key) AS cnt FROM v
         )
         SELECT key, COUNT(*) AS events, MIN(val) AS min, MAX(val) AS max, SUM(val) AS sum,
                AVG(CASE WHEN rn IN ((cnt + 1) / 2, (cnt + 2) / 2) THEN val END) AS median
         FROM r GROUP BY key ORDER BY key LIMIT 200`,
      ).bind(...w.binds),
    ]);
    return c.json({ strings: s!.results as any, numerics: n!.results as any }, 200);
  },
);

// ---- Live view and sessions ----

const SessionSchema = z
  .object({
    id: z.string(), startedAt: z.number(), lastAt: z.number(), durationSeconds: z.number(), eventsCount: z.number(),
    appVersion: z.string(), countryCode: z.string(), regionName: z.string(), osName: z.string(), osVersion: z.string(), deviceModel: z.string(),
  })
  .openapi('Session');

const toSession = (s: any) => ({
  id: s.session_id, startedAt: s.started_at, lastAt: s.last_at, durationSeconds: (s.last_at - s.started_at) / 1000, eventsCount: s.events_count,
  appVersion: s.app_version, countryCode: s.country_code, regionName: s.region_name, osName: s.os_name, osVersion: s.os_version, deviceModel: s.device_model,
});

const BuildMode = z.object({ buildMode: z.enum(['release', 'debug']).default('release') });

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/live/geo',
    operationId: 'getLiveGeo',
    summary: 'Where sessions active in the last hour come from',
    tags: ['Live'],
    request: { params: AppIdParam, query: BuildMode },
    responses: jsonOk(z.array(z.object({ countryCode: z.string(), regionName: z.string(), users: z.number() }))),
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    const q = c.req.valid('query');
    await requireApp(c.env.DB, c.get('auth'), appId, 'stats:read');
    const { results } = await c.env.DB.prepare(
      `SELECT country_code AS countryCode, region_name AS regionName, COUNT(DISTINCT user_id) AS users
       FROM sessions WHERE app_id = ? AND is_debug = ? AND last_at >= ? GROUP BY country_code, region_name ORDER BY users DESC`,
    )
      .bind(appId, q.buildMode === 'debug' ? 1 : 0, Date.now() - 3600_000)
      .all();
    return c.json(results as any, 200);
  },
);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/sessions',
    operationId: 'listSessions',
    summary: 'List sessions, newest first',
    description: 'Without startDate this shows the last hour, like the live view.',
    tags: ['Live'],
    request: {
      params: AppIdParam,
      query: Pagination.extend({
        buildMode: z.enum(['release', 'debug']).default('release'),
        startDate: z.string().optional(), endDate: z.string().optional(),
        countryCode: z.string().optional(), osName: z.string().optional(), appVersion: z.string().optional(),
      }),
    },
    responses: jsonOk(z.object({ sessions: z.array(SessionSchema), total: z.number() })),
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    const q = c.req.valid('query');
    await requireApp(c.env.DB, c.get('auth'), appId, 'stats:read');
    const to = q.endDate ? Date.parse(q.endDate) : Date.now();
    const from = q.startDate ? Date.parse(q.startDate) : to - 3600_000;
    const parts = ['app_id = ?', 'is_debug = ?', 'last_at BETWEEN ? AND ?'];
    const binds: unknown[] = [appId, q.buildMode === 'debug' ? 1 : 0, from, to];
    if (q.countryCode) (parts.push('country_code = ?'), binds.push(q.countryCode));
    if (q.osName) (parts.push('os_name = ?'), binds.push(q.osName));
    if (q.appVersion) (parts.push('app_version = ?'), binds.push(q.appVersion));
    const w = parts.join(' AND ');
    const [rows, total] = await c.env.DB.batch([
      c.env.DB.prepare(`SELECT * FROM sessions WHERE ${w} ORDER BY last_at DESC LIMIT ? OFFSET ?`).bind(...binds, q.limit, q.offset),
      c.env.DB.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE ${w}`).bind(...binds),
    ]);
    return c.json({ sessions: rows!.results.map(toSession), total: (total!.results[0] as any).n }, 200);
  },
);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/sessions/{sessionId}',
    operationId: 'getSession',
    summary: 'One session with its event timeline',
    tags: ['Live'],
    request: { params: AppIdParam.extend({ sessionId: z.string() }) },
    responses: jsonOk(
      SessionSchema.extend({
        events: z.array(z.object({ name: z.string(), ts: z.number(), stringProps: z.record(z.string(), z.string()), numericProps: z.record(z.string(), z.number()) })),
      }),
    ),
  }),
  async (c) => {
    const { appId, sessionId } = c.req.valid('param');
    await requireApp(c.env.DB, c.get('auth'), appId, 'stats:read');
    const s = await c.env.DB.prepare('SELECT * FROM sessions WHERE app_id = ? AND session_id = ?').bind(appId, sessionId).first<any>();
    if (!s) throw notFound('Session not found');
    const { results } = await c.env.DB.prepare(
      'SELECT event_name, ts, string_props, numeric_props FROM events WHERE app_id = ? AND session_id = ? ORDER BY ts, id LIMIT 1000',
    )
      .bind(appId, sessionId)
      .all<any>();
    return c.json(
      {
        ...toSession(s),
        events: results.map((e) => ({ name: e.event_name, ts: e.ts, stringProps: JSON.parse(e.string_props), numericProps: JSON.parse(e.numeric_props) })),
      },
      200,
    );
  },
);

// ---- Raw events and export ----

const EventSchema = z.object({
  id: z.number(), ts: z.number(), name: z.string(), userId: z.string(), sessionId: z.string(),
  osName: z.string(), osVersion: z.string(), deviceModel: z.string(), locale: z.string(), appVersion: z.string(), appBuildNumber: z.string(),
  engineName: z.string(), engineVersion: z.string(), sdkVersion: z.string(), countryCode: z.string(), regionName: z.string(),
  stringProps: z.record(z.string(), z.string()), numericProps: z.record(z.string(), z.number()),
});

const toEvent = (e: any) => ({
  id: e.id, ts: e.ts, name: e.event_name, userId: e.user_id, sessionId: e.session_id, osName: e.os_name, osVersion: e.os_version,
  deviceModel: e.device_model, locale: e.locale, appVersion: e.app_version, appBuildNumber: e.app_build_number, engineName: e.engine_name,
  engineVersion: e.engine_version, sdkVersion: e.sdk_version, countryCode: e.country_code, regionName: e.region_name,
  stringProps: JSON.parse(e.string_props), numericProps: JSON.parse(e.numeric_props),
});

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/events',
    operationId: 'listEvents',
    summary: 'Raw events, newest first',
    tags: ['Events'],
    request: { params: AppIdParam, query: Filters.extend(Pagination.shape) },
    responses: jsonOk(z.object({ events: z.array(EventSchema), total: z.number() })),
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    const { limit, offset, ...f } = c.req.valid('query');
    await requireApp(c.env.DB, c.get('auth'), appId, 'stats:read');
    const w = where(appId, f);
    const [rows, total] = await c.env.DB.batch([
      c.env.DB.prepare(`SELECT e.* FROM events e WHERE ${w.sql} ORDER BY e.ts DESC, e.id DESC LIMIT ? OFFSET ?`).bind(...w.binds, limit, offset),
      c.env.DB.prepare(`SELECT COUNT(*) AS n FROM events e WHERE ${w.sql}`).bind(...w.binds),
    ]);
    return c.json({ events: rows!.results.map(toEvent), total: (total!.results[0] as any).n }, 200);
  },
);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/export',
    operationId: 'exportEvents',
    summary: 'Export events as NDJSON or CSV',
    description: 'Returns at most `limit` events starting after the `after` cursor (an event id). Page by passing the last id back.',
    tags: ['Events'],
    request: {
      params: AppIdParam,
      query: Filters.extend({
        format: z.enum(['ndjson', 'csv']).default('ndjson'),
        after: z.coerce.number().int().min(0).default(0),
        limit: z.coerce.number().int().min(1).max(5000).default(1000),
      }),
    },
    responses: { 200: { description: 'Event stream', content: { 'application/x-ndjson': { schema: z.string() }, 'text/csv': { schema: z.string() } } } },
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    const { format, after, limit, ...f } = c.req.valid('query');
    await requireApp(c.env.DB, c.get('auth'), appId, 'events:export');
    const w = where(appId, f);
    const { results } = await c.env.DB.prepare(`SELECT e.* FROM events e WHERE ${w.sql} AND e.id > ? ORDER BY e.id LIMIT ?`)
      .bind(...w.binds, after, limit)
      .all<any>();
    const events = results.map(toEvent);
    const last = results.length ? results[results.length - 1].id : after;
    c.header('X-Next-After', String(last));
    c.header('X-Has-More', String(results.length === limit));
    if (format === 'csv') {
      const cols = ['id', 'ts', 'name', 'userId', 'sessionId', 'osName', 'osVersion', 'deviceModel', 'locale', 'appVersion', 'appBuildNumber', 'engineName', 'engineVersion', 'sdkVersion', 'countryCode', 'regionName', 'stringProps', 'numericProps'];
      const esc = (v: unknown) => {
        let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
        // Stop spreadsheet formula injection from user-controlled values.
        if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const body = [cols.join(','), ...events.map((e: any) => cols.map((k) => esc(e[k])).join(','))].join('\n');
      return c.body(body, 200, { 'Content-Type': 'text/csv; charset=utf-8' });
    }
    return c.body(events.map((e) => JSON.stringify(e)).join('\n'), 200, { 'Content-Type': 'application/x-ndjson' }) as any;
  },
);

// ---- Errors ----

const ErrorSchema = z.object({
  id: z.string(), ts: z.number(), message: z.string(), type: z.string(), stackTrace: z.string(), platform: z.string(),
  osName: z.string(), osVersion: z.string(), appVersion: z.string(), sdkVersion: z.string(), sessionId: z.string(), severity: z.string(), kind: z.string(),
}).openapi('AppError');

const toError = (e: any) => ({
  id: e.id, ts: e.ts, message: e.error_message, type: e.error_type, stackTrace: e.stack_trace, platform: e.platform,
  osName: e.os_name, osVersion: e.os_version, appVersion: e.app_version, sdkVersion: e.sdk_version, sessionId: e.session_id, severity: e.severity, kind: e.kind,
});

const ErrFilters = z.object({
  buildMode: z.enum(['release', 'debug']).default('release'),
  startDate: z.string().optional(), endDate: z.string().optional(),
  errorType: z.string().optional(), osName: z.string().optional(), severity: z.string().optional(), kind: z.string().optional(), appVersion: z.string().optional(),
});

function errWhere(appId: string, q: z.infer<typeof ErrFilters>) {
  const to = q.endDate ? Date.parse(q.endDate) : Date.now();
  const from = q.startDate ? Date.parse(q.startDate) : to - 7 * DAY;
  const parts = ['app_id = ?', 'is_debug = ?', 'ts BETWEEN ? AND ?'];
  const binds: unknown[] = [appId, q.buildMode === 'debug' ? 1 : 0, from, to];
  const eq: [string | undefined, string][] = [[q.errorType, 'error_type'], [q.osName, 'os_name'], [q.severity, 'severity'], [q.kind, 'kind'], [q.appVersion, 'app_version']];
  for (const [v, col] of eq) if (v) (parts.push(`${col} = ?`), binds.push(v));
  return { sql: parts.join(' AND '), binds };
}

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/errors',
    operationId: 'listErrors',
    summary: 'Reported errors and crashes, newest first',
    description: 'Defaults to the last 7 days.',
    tags: ['Errors'],
    request: { params: AppIdParam, query: ErrFilters.extend(Pagination.shape) },
    responses: jsonOk(z.object({ errors: z.array(ErrorSchema), total: z.number() })),
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    const { limit, offset, ...q } = c.req.valid('query');
    await requireApp(c.env.DB, c.get('auth'), appId, 'errors:read');
    const w = errWhere(appId, q);
    const [rows, total] = await c.env.DB.batch([
      c.env.DB.prepare(`SELECT * FROM errors WHERE ${w.sql} ORDER BY ts DESC LIMIT ? OFFSET ?`).bind(...w.binds, limit, offset),
      c.env.DB.prepare(`SELECT COUNT(*) AS n FROM errors WHERE ${w.sql}`).bind(...w.binds),
    ]);
    return c.json({ errors: rows!.results.map(toError), total: (total!.results[0] as any).n }, 200);
  },
);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/errors/types',
    operationId: 'listErrorTypes',
    summary: 'Error types with counts and last seen time',
    tags: ['Errors'],
    request: { params: AppIdParam, query: ErrFilters },
    responses: jsonOk(z.array(z.object({ type: z.string(), count: z.number(), lastSeen: z.number() }))),
  }),
  async (c) => {
    const { appId } = c.req.valid('param');
    await requireApp(c.env.DB, c.get('auth'), appId, 'errors:read');
    const w = errWhere(appId, c.req.valid('query'));
    const { results } = await c.env.DB.prepare(
      `SELECT error_type AS type, COUNT(*) AS count, MAX(ts) AS lastSeen FROM errors WHERE ${w.sql} GROUP BY error_type ORDER BY count DESC`,
    )
      .bind(...w.binds)
      .all();
    return c.json(results as any, 200);
  },
);

router.openapi(
  api({
    method: 'get',
    path: '/api/v1/apps/{appId}/errors/{errorId}',
    operationId: 'getError',
    summary: 'One error with its stack trace',
    tags: ['Errors'],
    request: { params: AppIdParam.extend({ errorId: z.string() }) },
    responses: jsonOk(ErrorSchema),
  }),
  async (c) => {
    const { appId, errorId } = c.req.valid('param');
    await requireApp(c.env.DB, c.get('auth'), appId, 'errors:read');
    const e = await c.env.DB.prepare('SELECT * FROM errors WHERE app_id = ? AND id = ?').bind(appId, errorId).first();
    if (!e) throw notFound('Error not found');
    return c.json(toError(e), 200);
  },
);

export default router;
