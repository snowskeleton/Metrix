import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authMiddleware } from '../../src/worker/lib/auth';
import { createSession, findSession, GRACE_MS, offerToken, ROTATE_AFTER_MS, SESSION_TTL_MS } from '../../src/worker/lib/session';
import { statements } from '../../src/worker/lib/sqlsplit';

/** The part of D1 the session code uses, on Node's SQLite. */
function fakeD1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of readdirSync('migrations').sort()) for (const s of statements(readFileSync(`migrations/${f}`, 'utf8'))) sqlite.exec(s);
  sqlite.exec("INSERT INTO users (id, email, password_hash, role, created_at) VALUES ('usr_1', 'a@b.c', '', 'member', 0)");
  const prepare = (sql: string, args: any[] = []): any => ({
    bind: (...a: any[]) => prepare(sql, a),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
  });
  const db = { prepare, batch: async (all: any[]) => Promise.all(all.map((s) => s.run())) };
  return { db: db as unknown as D1Database, count: (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n };
}

describe('login sessions', () => {
  let d1: ReturnType<typeof fakeD1>;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1) });
    d1 = fakeD1();
  });
  afterEach(() => void vi.useRealTimers());
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const rotate = async (token: string) => (await offerToken(d1.db, (await findSession(d1.db, token)).session.hash))!;

  it('keeps the old token until the new one is used, then for a short while', async () => {
    const old = await createSession(d1.db, 'usr_1', '');
    const next = await rotate(old);
    later(ROTATE_AFTER_MS);
    expect((await findSession(d1.db, old)).session.isCurrent).toBe(true);
    await findSession(d1.db, next);
    later(GRACE_MS - 1);
    expect((await findSession(d1.db, old)).session.isCurrent).toBe(false);
  });

  it('ends the session when a replaced token comes back', async () => {
    const old = await createSession(d1.db, 'usr_1', '');
    const next = await rotate(old);
    await findSession(d1.db, next);
    later(GRACE_MS);
    await expect(findSession(d1.db, old)).rejects.toThrow('expired session');
    await expect(findSession(d1.db, next)).rejects.toThrow('expired session');
    expect(d1.count('audit_log')).toBe(1);
  });

  it('lasts as long as it is rotated, and no longer', async () => {
    let token = await createSession(d1.db, 'usr_1', '');
    for (let i = 0; i < 5; i++) {
      later(SESSION_TTL_MS - 1000);
      token = await rotate(token);
      await findSession(d1.db, token);
    }
    later(SESSION_TTL_MS + 1);
    await expect(findSession(d1.db, token)).rejects.toThrow('expired session');
  });

  it('gives a day-old cookie one replacement, however many requests carry it', async () => {
    const app = new Hono<any>().use(authMiddleware as any).get('/', (c) => c.text('ok'));
    const send = async (headers: Record<string, string>) => (await app.request('https://x.test/', { headers }, { DB: d1.db })).headers.get('set-cookie');
    const token = await createSession(d1.db, 'usr_1', '');
    const cookie = { Cookie: `metrix_session=${token}` };
    expect(await send(cookie)).toBeNull();
    later(ROTATE_AFTER_MS + 1);
    expect(await send({ Authorization: `Bearer ${token}` })).toBeNull();
    const set = (await Promise.all([send(cookie), send(cookie), send(cookie)])).filter(Boolean);
    expect(set).toHaveLength(1);
    const next = /metrix_session=([^;]+)/.exec(set[0]!)![1]!;
    expect(await send({ Cookie: `metrix_session=${next}` })).toBeNull();
    expect((await findSession(d1.db, next)).session.isCurrent).toBe(true);
  });
});
