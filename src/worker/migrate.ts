// Applies D1 migrations on the first request after a deploy, so a fresh Cloudflare
// project needs no manual `wrangler d1 migrations apply` step.
import { statements } from './lib/sqlsplit';
import m0001 from '../../migrations/0001_init.sql';
import m0002 from '../../migrations/0002_rotating_sessions.sql';

// Add each new file in /migrations here, in order. test/unit/migrations.test.ts fails if one is missing.
export const MIGRATIONS: [name: string, sql: string][] = [['0001_init', m0001], ['0002_rotating_sessions', m0002]];

export async function migrate(db: D1Database): Promise<void> {
  await db.prepare('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)').run();
  const { results } = await db.prepare('SELECT name FROM _migrations').all<{ name: string }>();
  const done = new Set(results.map((r) => r.name));
  if (!done.size) {
    // Wrangler reuses a D1 database by name; refuse to build on top of someone else's schema.
    const foreign = await db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'users'").first();
    if (foreign) throw new Error('The bound D1 database already has a users table that Metrix did not create. Bind an empty database.');
  }
  for (const [name, sql] of MIGRATIONS) {
    if (done.has(name)) continue;
    try {
      // A batch is one transaction, so a migration applies as a whole or not at all.
      await db.batch([
        ...statements(sql).map((s) => db.prepare(s)),
        db.prepare('INSERT OR IGNORE INTO _migrations (name, applied_at) VALUES (?, ?)').bind(name, Date.now()),
      ]);
    } catch (e) {
      // ADD COLUMN fails when another isolate got there first. That's only a problem if it didn't finish.
      if (!(await db.prepare('SELECT 1 AS x FROM _migrations WHERE name = ?').bind(name).first())) throw e;
    }
  }
}

let pending: Promise<void> | null = null;

/** Runs once per isolate. A failure is not cached, so the next request retries. */
export function ensureMigrated(db: D1Database): Promise<void> {
  pending ??= migrate(db).catch((e) => {
    pending = null;
    throw e;
  });
  return pending;
}
