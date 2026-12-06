// Writes a wrangler config for a named environment (used by CI for per-PR previews).
// Usage: node scripts/cf-config.mjs <worker-name> <d1-database-name> <d1-database-id> > out.jsonc
import { readFileSync } from 'node:fs';

const [name, dbName, dbId] = process.argv.slice(2);
if (!name || !dbName || !dbId) {
  console.error('usage: cf-config.mjs <worker-name> <d1-name> <d1-id>');
  process.exit(1);
}
// wrangler.jsonc only has whole-line // comments, so a line filter is enough to parse it as JSON.
const text = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')
  .split('\n')
  .filter((l) => !l.trim().startsWith('//'))
  .join('\n');
const cfg = JSON.parse(text);
cfg.name = name;
cfg.d1_databases = [{ ...cfg.d1_databases[0], database_name: dbName, database_id: dbId }];
// Previews must not run the nightly cleanup against their throwaway data.
cfg.triggers = { crons: [] };
cfg.rules = [{ type: 'Text', globs: [new URL('../**/*.sql', import.meta.url).pathname], fallthrough: true }];
cfg.main = new URL('../src/worker/index.ts', import.meta.url).pathname;
cfg.assets.directory = new URL('../dist/web', import.meta.url).pathname;
delete cfg.$schema;
console.log(JSON.stringify(cfg, null, 2));
