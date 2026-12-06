import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { statements } from '../../src/worker/lib/sqlsplit';

describe('migrations', () => {
  it('every file in /migrations is registered in migrate.ts, in order', () => {
    const files = readdirSync('migrations').filter((f) => f.endsWith('.sql')).sort().map((f) => f.replace('.sql', ''));
    const code = readFileSync('src/worker/migrate.ts', 'utf8');
    const registered = [...code.matchAll(/\['(\d{4}_[a-z0-9_]+)'/g)].map((m) => m[1]);
    expect(registered).toEqual(files);
  });
  it('splits statements and ignores comments', () => {
    expect(statements('-- hi; there\nCREATE TABLE a (x);\n\nCREATE INDEX i ON a(x);')).toEqual(['CREATE TABLE a (x)', 'CREATE INDEX i ON a(x)']);
  });
  it('real migrations are re-runnable', () => {
    for (const f of readdirSync('migrations')) for (const s of statements(readFileSync(`migrations/${f}`, 'utf8')))
      if (/^CREATE (TABLE|INDEX)/.test(s)) expect(s).toMatch(/IF NOT EXISTS/);
  });
});
