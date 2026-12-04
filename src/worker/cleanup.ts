const DAY = 86400_000;
// Retention mirrors Aptabase: debug data for about 6 months, release data for 5 years.
const DEBUG_DAYS = 182;
const RELEASE_DAYS = 5 * 365;

/** Deletes in slices so a single run never holds a long write lock. */
async function purge(db: D1Database, table: string, tsCol: string, debug: number, cutoff: number) {
  for (let i = 0; i < 20; i++) {
    const r = await db
      .prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE is_debug = ? AND ${tsCol} < ? LIMIT 2000)`)
      .bind(debug, cutoff)
      .run();
    if (r.meta.changes < 2000) break;
  }
}

export async function runCleanup(db: D1Database): Promise<void> {
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM login_sessions WHERE expires_at < ?').bind(now),
    db.prepare('DELETE FROM app_salts WHERE day < ?').bind(new Date(now - 3 * DAY).toISOString().slice(0, 10)),
    db.prepare('DELETE FROM audit_log WHERE ts < ?').bind(now - 365 * DAY),
    db.prepare('DELETE FROM api_tokens WHERE (revoked_at IS NOT NULL AND revoked_at < ?) OR (expires_at IS NOT NULL AND expires_at < ?)').bind(now - 90 * DAY, now - 90 * DAY),
  ]);
  for (const [debug, days] of [[1, DEBUG_DAYS], [0, RELEASE_DAYS]] as const) {
    const cutoff = now - days * DAY;
    await purge(db, 'events', 'ts', debug, cutoff);
    await purge(db, 'sessions', 'last_at', debug, cutoff);
    await purge(db, 'errors', 'ts', debug, cutoff);
  }
}
