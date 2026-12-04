// Aptabase-compatible ingestion: /api/v0/event, /api/v0/events, /api/v0/error, /api/v0/feature-flags.
// Rejections answer 200 where Aptabase does, because deployed SDKs retry every non-2xx forever.
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Env } from '../types';
import { hashVisitor, randomBytes, toHex } from '../lib/crypto';
import { formatLocale } from '../lib/locale';
import { parseBrowser, parseOperatingSystem } from '../lib/ua';
import { sanitizePii } from '../lib/pii';

const MAX_BATCH = 25;
const DAY_MS = 24 * 3600 * 1000;

interface CachedApp {
  id: string;
  expires: number;
}
// Per-isolate caches. Entries are short-lived so a deleted app stops ingesting within a minute.
const appCache = new Map<string, CachedApp | null>();
const appCacheExpiry = new Map<string, number>();
const saltCache = new Map<string, string>();
const sessionUserCache = new Map<string, string>();
const APP_CACHE_MS = 60_000;

export function clearIngestCaches(): void {
  appCache.clear();
  appCacheExpiry.clear();
}

async function findApp(db: D1Database, key: string): Promise<string | null> {
  const now = Date.now();
  if (appCache.has(key) && (appCacheExpiry.get(key) ?? 0) > now) return appCache.get(key)?.id ?? null;
  const row = await db
    .prepare('SELECT id FROM apps WHERE app_key = ? AND deleted_at IS NULL')
    .bind(key)
    .first<{ id: string }>();
  appCache.set(key, row ? { id: row.id, expires: now + APP_CACHE_MS } : null);
  appCacheExpiry.set(key, now + (row ? APP_CACHE_MS : 15_000));
  if (appCache.size > 1000) clearIngestCaches();
  return row?.id ?? null;
}

async function dailySalt(db: D1Database, appId: string, day: string): Promise<string> {
  const ck = `${appId}:${day}`;
  const cached = saltCache.get(ck);
  if (cached) return cached;
  await db
    .prepare('INSERT OR IGNORE INTO app_salts (app_id, day, salt) VALUES (?,?,?)')
    .bind(appId, day, toHex(randomBytes(16)))
    .run();
  const row = await db.prepare('SELECT salt FROM app_salts WHERE app_id = ? AND day = ?').bind(appId, day).first<{ salt: string }>();
  saltCache.set(ck, row!.salt);
  if (saltCache.size > 1000) saltCache.clear();
  return row!.salt;
}

interface SystemProps {
  isDebug?: boolean;
  osName?: string | null;
  osVersion?: string | null;
  locale?: string | null;
  appVersion?: string | null;
  appBuildNumber?: string | null;
  engineName?: string | null;
  engineVersion?: string | null;
  sdkVersion?: string | null;
  deviceModel?: string | null;
}

interface EventBody {
  timestamp?: string;
  sessionId?: string | number;
  eventName?: string;
  systemProps?: SystemProps;
  props?: unknown;
}

interface Clean {
  ts: number;
  eventName: string;
  sessionId: string;
  sys: Required<{ [K in keyof SystemProps]: K extends 'isDebug' ? boolean : string }>;
  stringProps: Record<string, string>;
  numericProps: Record<string, number>;
}

const tooLong = (v: unknown, max: number) => typeof v === 'string' && v.length > max;

function validate(body: EventBody, now: number): { ok: true; value: Clean } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Body must be an object.' };
  const name = body.eventName;
  if (typeof name !== 'string' || !name || name.length > 60) return { ok: false, error: 'eventName is required and must be at most 60 characters.' };
  const sys = body.systemProps ?? {};
  if (!sys.sdkVersion || tooLong(sys.sdkVersion, 40)) return { ok: false, error: 'systemProps.sdkVersion is required.' };
  const limits: [keyof SystemProps, number][] = [
    ['osName', 30], ['osVersion', 100], ['locale', 10], ['appVersion', 50], ['appBuildNumber', 20],
    ['engineName', 30], ['engineVersion', 30], ['deviceModel', 100],
  ];
  for (const [k, max] of limits) if (tooLong(sys[k], max)) return { ok: false, error: `systemProps.${k} is too long.` };

  const sid = body.sessionId == null ? '' : String(body.sessionId);
  if (!sid) return { ok: false, error: 'sessionId is required.' };
  if (/^\d+$/.test(sid) && sid.length > 8) {
    // Numeric ids are epoch seconds followed by 8 random digits.
    const started = Number(sid.slice(0, -8)) * 1000;
    if (started > now + 10 * 60_000) return { ok: false, error: 'Future sessions are not allowed.' };
    if (started < now - 7 * DAY_MS) return { ok: false, error: 'Session is too old.' };
  } else if (sid.length > 36) {
    return { ok: false, error: 'sessionId must be at most 36 characters.' };
  }

  let ts = body.timestamp ? Date.parse(body.timestamp) : NaN;
  if (Number.isNaN(ts)) return { ok: false, error: 'timestamp is required and must be ISO 8601.' };
  if (ts > now) ts = now; // Clock skew: clamp rather than reject.
  if (ts < now - DAY_MS) return { ok: false, error: 'Event is too old.' };

  const locale = formatLocale(sys.locale);
  if (locale === null) console.warn('invalid locale', sys.locale);

  let props: unknown = body.props;
  if (typeof props === 'string') {
    try {
      props = JSON.parse(props);
    } catch {
      return { ok: false, error: 'Props must be an object or a valid stringified JSON.' };
    }
  }
  const stringProps: Record<string, string> = {};
  const numericProps: Record<string, number> = {};
  if (props !== undefined && props !== null) {
    if (typeof props !== 'object' || Array.isArray(props)) return { ok: false, error: 'Props must be an object or a valid stringified JSON.' };
    for (const k of Object.keys(props as object).sort()) {
      if (!k.trim()) return { ok: false, error: 'Property key must not be empty.' };
      if (k.length > 40) return { ok: false, error: `Property key '${k}' must be at most 40 characters.` };
      const v = (props as Record<string, unknown>)[k];
      if (typeof v === 'number') numericProps[k] = v;
      else if (typeof v === 'string') stringProps[k] = v.length > 180 ? v.slice(0, 177) + '...' : v;
      else if (typeof v === 'boolean') stringProps[k] = String(v);
      else if (Array.isArray(v)) stringProps[k] = '[Array]';
      else if (v === null || v === undefined) stringProps[k] = '';
      else stringProps[k] = '{Object}';
    }
  }

  return {
    ok: true,
    value: {
      ts,
      eventName: name,
      sessionId: sid,
      sys: {
        isDebug: !!sys.isDebug,
        osName: sys.osName ?? '',
        osVersion: sys.osVersion ?? '',
        locale: locale ?? '',
        appVersion: sys.appVersion ?? '',
        appBuildNumber: sys.appBuildNumber ?? '',
        engineName: sys.engineName ?? '',
        engineVersion: sys.engineVersion ?? '',
        sdkVersion: sys.sdkVersion,
        deviceModel: sys.deviceModel ?? '',
      },
      stringProps,
      numericProps,
    },
  };
}

function dropped(c: any, reason: string) {
  return c.json({ error: `${reason} Events are not being recorded.` }, 200);
}

async function store(c: any, appId: string, events: Clean[], userAgent: string): Promise<void> {
  const db: D1Database = c.env.DB;
  const ip = c.req.header('CF-Connecting-IP') ?? '';
  const cf = (c.req.raw as any).cf ?? {};
  const country: string = cf.country ?? '';
  const region: string = cf.region ?? '';
  const stmts: D1PreparedStatement[] = [];
  const batchUsers = new Map<string, string>();

  for (const e of events) {
    const isWeb = !e.sys.osName;
    if (isWeb && userAgent) {
      [e.sys.osName, e.sys.osVersion] = parseOperatingSystem(userAgent);
      [e.sys.engineName, e.sys.engineVersion] = parseBrowser(userAgent);
    }
    // SDKs other than web cannot set a User-Agent, so build a stable one from device fields.
    const ua = isWeb ? userAgent : `${e.sys.osName}/${e.sys.osVersion} ${e.sys.engineName}/${e.sys.engineVersion} ${e.sys.locale}`;

    const sk = `${appId}:${e.sessionId}`;
    let userId = batchUsers.get(sk) ?? sessionUserCache.get(sk);
    if (!userId) {
      const existing = await db
        .prepare('SELECT user_id FROM sessions WHERE app_id = ? AND session_id = ?')
        .bind(appId, e.sessionId)
        .first<{ user_id: string }>();
      userId = existing?.user_id;
    }
    if (!userId) {
      const day = new Date(e.ts).toISOString().slice(0, 10);
      userId = await hashVisitor(await dailySalt(db, appId, day), ip, ua);
    }
    batchUsers.set(sk, userId);
    sessionUserCache.set(sk, userId);
    if (sessionUserCache.size > 5000) sessionUserCache.clear();

    const dbg = e.sys.isDebug ? 1 : 0;
    stmts.push(
      db
        .prepare(
          `INSERT INTO events (app_id,is_debug,ts,event_name,user_id,session_id,os_name,os_version,device_model,locale,
             app_version,app_build_number,engine_name,engine_version,sdk_version,country_code,region_name,string_props,numeric_props)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .bind(appId, dbg, e.ts, e.eventName, userId, e.sessionId, e.sys.osName, e.sys.osVersion, e.sys.deviceModel, e.sys.locale,
          e.sys.appVersion, e.sys.appBuildNumber, e.sys.engineName, e.sys.engineVersion, e.sys.sdkVersion, country, region,
          JSON.stringify(e.stringProps), JSON.stringify(e.numericProps)),
      db
        .prepare(
          `INSERT INTO sessions (app_id,session_id,is_debug,user_id,started_at,last_at,events_count,app_version,os_name,os_version,device_model,country_code,region_name)
           VALUES (?,?,?,?,?,?,1,?,?,?,?,?,?)
           ON CONFLICT(app_id,session_id) DO UPDATE SET
             started_at = min(started_at, excluded.started_at),
             last_at = max(last_at, excluded.last_at),
             events_count = events_count + 1`,
        )
        .bind(appId, e.sessionId, dbg, userId, e.ts, e.ts, e.sys.appVersion, e.sys.osName, e.sys.osVersion, e.sys.deviceModel, country, region),
    );
  }
  await db.batch(stmts);
}

const ingest = new Hono<{ Bindings: Env }>();
ingest.use('/api/v0/*', cors({ origin: '*', allowHeaders: ['App-Key', 'Content-Type', 'User-Agent'], allowMethods: ['GET', 'POST', 'OPTIONS'], maxAge: 86400 }));

ingest.post('/api/v0/event', async (c) => {
  const key = (c.req.header('App-Key') ?? '').toUpperCase();
  if (!key.trim()) return dropped(c, 'Missing App-Key header.');
  const appId = await findApp(c.env.DB, key);
  if (!appId) return dropped(c, `Application not found with given app key: ${key}.`);

  let body: EventBody;
  try {
    body = await c.req.json();
  } catch {
    return c.text('Invalid JSON body.', 400);
  }
  const v = validate(body, Date.now());
  if (!v.ok) return c.text(v.error, 400);
  await store(c, appId, [v.value], c.req.header('User-Agent') ?? '');
  return c.json({});
});

ingest.post('/api/v0/events', async (c) => {
  const key = (c.req.header('App-Key') ?? '').toUpperCase();
  if (!key.trim()) return dropped(c, 'Missing App-Key header.');
  const appId = await findApp(c.env.DB, key);
  if (!appId) return dropped(c, `Application not found with given app key: ${key}.`);

  let body: EventBody[];
  try {
    body = await c.req.json();
  } catch {
    return c.text('Invalid JSON body.', 400);
  }
  if (!Array.isArray(body)) return c.text('Body must be an array of events.', 400);
  if (body.length > MAX_BATCH) return c.text(`Too many events (${body.length}) in a single request. Maximum is ${MAX_BATCH}.`, 400);

  const now = Date.now();
  const valid: Clean[] = [];
  for (const e of body) {
    const v = validate(e, now);
    if (v.ok) valid.push(v.value);
    else console.warn(`Dropping event from ${key}: ${v.error}`);
  }
  if (valid.length) await store(c, appId, valid, c.req.header('User-Agent') ?? '');
  return c.json({});
});

const SEVERITIES = ['fatal', 'error'];
const KINDS = ['crash', 'unhandled', 'taskException', 'handled'];
const canon = (v: unknown, known: string[]) => (typeof v === 'string' ? known.find((k) => k.toLowerCase() === v.toLowerCase()) ?? '' : '');

ingest.post('/api/v0/error', async (c) => {
  const key = (c.req.header('App-Key') ?? '').toUpperCase();
  if (!key.trim()) return c.json({ error: 'Missing App-Key header' }, 400);
  const appId = await findApp(c.env.DB, key);
  if (!appId) return dropped(c, `Application not found with given app key: ${key}.`);

  let b: any;
  try {
    b = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid error payload' }, 400);
  }
  const bad = () => c.json({ error: 'Invalid error payload' }, 400);
  const str = (v: unknown, max: number): string | null => (v == null || v === '' ? '' : typeof v === 'string' && v.length <= max ? v : null);
  if (!b || typeof b.errorMessage !== 'string' || !b.errorMessage.trim() || typeof b.errorType !== 'string' || !b.errorType.trim()) return bad();
  const fields = {
    errorMessage: str(b.errorMessage, 5000), errorType: str(b.errorType, 100), stackTrace: str(b.stackTrace, 10000),
    platform: str(b.platform, 30), osName: str(b.osName, 30), osVersion: str(b.osVersion, 100), appVersion: str(b.appVersion, 50),
    sdkVersion: str(b.sdkVersion, 40), sessionId: str(b.sessionId, 100),
  };
  if (Object.values(fields).some((v) => v === null)) return bad();

  const now = Date.now();
  let ts = b.timestamp ? Date.parse(b.timestamp) : now;
  if (Number.isNaN(ts) || ts > now) ts = now;

  await c.env.DB
    .prepare(
      `INSERT INTO errors (id,app_id,is_debug,ts,error_message,error_type,stack_trace,platform,os_name,os_version,app_version,sdk_version,session_id,severity,kind)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(crypto.randomUUID(), appId, b.isDebug ? 1 : 0, ts, sanitizePii(fields.errorMessage), fields.errorType, sanitizePii(fields.stackTrace),
      fields.platform, fields.osName, fields.osVersion, fields.appVersion, fields.sdkVersion, fields.sessionId, canon(b.severity, SEVERITIES), canon(b.kind, KINDS))
    .run();
  return c.body(null, 202);
});

async function flagApp(c: any): Promise<string | Response> {
  const key = (c.req.header('App-Key') ?? '').toUpperCase();
  const appId = key ? await findApp(c.env.DB, key) : null;
  if (!appId) return c.text(`Appplication not found with given app key: ${key}`, 404);
  return appId;
}

ingest.get('/api/v0/feature-flags', async (c) => {
  const appId = await flagApp(c);
  if (typeof appId !== 'string') return appId;
  const { results } = await c.env.DB.prepare('SELECT key, value FROM feature_flags WHERE app_id = ? ORDER BY key LIMIT 50').bind(appId).all();
  return c.json(results);
});

ingest.get('/api/v0/feature-flags/:key', async (c) => {
  const appId = await flagApp(c);
  if (typeof appId !== 'string') return appId;
  const row = await c.env.DB.prepare('SELECT key, value FROM feature_flags WHERE app_id = ? AND key = ?').bind(appId, c.req.param('key')).first();
  // Aptabase answers an unknown flag with an empty 204.
  return row ? c.json(row) : c.body(null, 204);
});

export default ingest;
