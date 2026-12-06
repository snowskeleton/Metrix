import { OpenAPIHono } from '@hono/zod-openapi';
import { cors } from 'hono/cors';
import { ZodError } from 'zod';
import type { Env, HonoEnv } from './types';
import { HttpError } from './lib/http';
import { handleMcp } from './mcp';
import { runCleanup } from './cleanup';
import { ensureMigrated } from './migrate';
import ingest from './routes/ingest';
import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import appRoutes from './routes/apps';
import statsRoutes from './routes/stats';

const app = new OpenAPIHono<HonoEnv>();

app.get('/health', (c) => c.json({ ok: true }));

// Every other route needs the schema.
app.use('*', async (c, next) => {
  await ensureMigrated(c.env.DB);
  await next();
});

// Aptabase SDK endpoints (public, App-Key authenticated, CORS open).
app.route('/', ingest as any);

// Management API (everything the GUI does).
app.use('/api/v1/*', cors({ origin: (o, c) => (new URL(c.req.url).origin === o ? o : ''), credentials: true }));
app.route('/', authRoutes);
app.route('/', userRoutes);
app.route('/', appRoutes);
app.route('/', statsRoutes);

app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  description: 'API token (mtx_...) from Settings > API tokens, or a session token (mts_...) from /auth/login.',
});
app.openAPIRegistry.registerComponent('securitySchemes', 'cookieAuth', { type: 'apiKey', in: 'cookie', name: 'metrix_session' });

let docCache: any;
const openapiDoc = () =>
  (docCache ??= app.getOpenAPI31Document({
    openapi: '3.1.0',
    info: {
      title: 'Metrix API',
      version: '1.0.0',
      description:
        'Management and query API for Metrix, an Aptabase-compatible analytics server. The web UI uses only these endpoints. ' +
        'SDK ingestion lives under /api/v0 and is documented in the README.',
    },
  }));

app.get('/api/v1/openapi.json', (c) => c.json(openapiDoc()));

app.get('/llms.txt', (c) =>
  c.text(
    [
      '# Metrix',
      '',
      'Aptabase-compatible analytics. Everything in the web UI is available over this API.',
      '',
      '- REST API (OpenAPI 3.1): /api/v1/openapi.json',
      '- MCP server (Streamable HTTP, POST only): /mcp',
      '- Auth: Authorization: Bearer <API token starting mtx_>. Create tokens in the web UI (Settings > API tokens).',
      '- Start with GET /api/v1/me to see your permissions and apps.',
      '- Event ingestion for SDKs: POST /api/v0/event and /api/v0/events with the App-Key header.',
      '',
    ].join('\n'),
  ),
);

app.post('/mcp', (c) => handleMcp(c.req.raw, c.env, c.executionCtx as any, app, openapiDoc));
app.all('/mcp', (c) => c.text('POST only', 405));

app.all('/api/*', (c) => c.json({ error: { code: 'not_found', message: 'No such endpoint' } }, 404));

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: { code: err.code, message: err.message } }, err.status);
  if (err instanceof ZodError) return c.json({ error: { code: 'validation_error', message: 'Request validation failed', issues: err.issues } }, 400);
  console.error('unhandled', err);
  return c.json({ error: { code: 'internal', message: 'Internal error' } }, 500);
});

export default {
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => app.fetch(req, env, ctx),
  scheduled: (_e: ScheduledController, env: Env, ctx: ExecutionContext) => ctx.waitUntil(ensureMigrated(env.DB).then(() => runCleanup(env.DB))),
};
