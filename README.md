# Metrix

An Aptabase-compatible analytics server that runs entirely on Cloudflare Workers and D1. Existing Aptabase SDKs work against it by changing only the host. Every feature is a REST endpoint with an OpenAPI spec, the web UI uses nothing else, and the same operations are exposed to AI agents over MCP.

## What you get

- **SDK compatibility:** `POST /api/v0/event`, `POST /api/v0/events` (max 25), `POST /api/v0/error`, `GET /api/v0/feature-flags[/{key}]`. Same payloads, validation rules, status codes and CORS behaviour as the Aptabase server, including answering 200 for unknown keys so deployed SDKs do not retry forever.
- **Dashboard:** daily users, sessions, events and median session length with change against the previous period; a time chart; top countries, regions, OS, OS versions, devices, app versions, builds and events; event property breakdowns; live view; session timelines; error reports; feature flags; filters on every dimension; release and debug builds kept apart.
- **Agents as first-class users:** OpenAPI 3.1 at `/api/v1/openapi.json`, an MCP server at `/mcp`, scoped API tokens, an audit log, and `GET /api/v1/me` so an agent can discover what it may do.
- **Roles and permissions:** global roles (owner, admin, member) and per-app roles (admin, editor, viewer), enforced identically for the UI, API tokens and MCP.

## How the "GUI is just an API client" rule is enforced

- The Svelte UI in `web/` only calls `/api/v1/*` through `web/src/lib/api.ts`.
- MCP tools are generated at runtime from the OpenAPI document and dispatched through the normal HTTP routes with the caller's own credentials. A new route becomes a tool with no extra work.
- `test/e2e.ts` fails if an API operation is missing from the MCP tool list, unless it is explicitly marked session-only.
- Session-only actions: login, setup, creating or changing users, and minting or revoking API tokens. They can change who may sign in, so a stolen token must not be able to use them.

## Deploy

No Cloudflare setup beyond the project itself. The database is created on first deploy and the Worker applies its own schema on its first request.

1. In Cloudflare: Workers & Pages > Create > Import a repository, and pick this repo. The defaults work (build command `npm ci && npm run build`, deploy command `npx wrangler deploy`).
2. Add one secret to the Worker: `BOOTSTRAP_TOKEN` (any long random string).
3. Open the Worker URL, enter the bootstrap token and create the owner account. After that the token does nothing.
4. Create an app, copy its key, and point an Aptabase SDK at your Worker:
   ```js
   import { init } from '@aptabase/web';
   init('A-SH-1234567890', { host: 'https://metrix.<you>.workers.dev' });
   ```
   Keys look like `A-SH-<10 digits>`. The `SH` region tells SDKs to require a `host` option.

The repo holds no account ids or secrets, so it can be public. Schema changes go in `migrations/` and are applied automatically after the next deploy.

## CI and previews (GitHub Actions)

Production deploys come from Cloudflare's own Git integration (above), not from GitHub Actions.

Repository secrets for previews: `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit, D1 Edit, Account Settings Read), `CLOUDFLARE_ACCOUNT_ID`, `PREVIEW_BOOTSTRAP_TOKEN`.

- `ci.yml`: type check, unit tests, build, bundle dry run, and the full end-to-end suite against a local Worker on every PR and push.
- `preview.yml`: every PR from this repo deploys its own Worker (`metrix-pr-<n>`) with its own empty D1 database and comments the URL. Previews never see production data.
- `preview-cleanup.yml`: deletes the preview Worker and database when the PR closes.

Without the secrets, the preview workflows skip themselves.

## Using the API

```sh
# 1. In the UI: API tokens > New token. Copy the mtx_... secret.
TOKEN=mtx_...
curl -H "Authorization: Bearer $TOKEN" https://your.host/api/v1/me
curl -H "Authorization: Bearer $TOKEN" "https://your.host/api/v1/apps/<appId>/stats/metrics?startDate=2026-11-01T00:00:00Z"
```

Times in responses are epoch milliseconds. Query parameters take ISO 8601.

### Login sessions

Scripts and agents should use API tokens. Apps where a person signs in can use a login session instead, which can do everything the user can:

1. `POST /api/v1/auth/login` with `email` and `password` returns a session token (`mts_...`). Send it as the bearer token.
2. About once a day, `POST /api/v1/auth/refresh` returns a replacement. Save it, then use it. The old token stops working a minute after the new one is first used, so a lost answer locks nobody out: keep the old token and refresh again.
3. `POST /api/v1/auth/logout` ends the session.

A session lasts as long as it's refreshed at least every 90 days. Using a replaced token again ends the session, because it means there are two copies. The web UI works the same way, with the token in an HttpOnly cookie that the server replaces by itself. Changing your password ends all your sessions.

### MCP

Point any MCP client that supports Streamable HTTP at `https://your.host/mcp` with the header `Authorization: Bearer mtx_...`. For Claude Code:

```sh
claude mcp add --transport http metrix https://your.host/mcp --header "Authorization: Bearer mtx_..."
```

The server is stateless and answers with plain JSON. Call `getMe` first.

### Permissions

| Scope | Meaning |
|---|---|
| `stats:read`, `errors:read` | Read dashboards, sessions, events, errors |
| `events:export` | Bulk export as NDJSON or CSV |
| `flags:read`, `flags:write` | Feature flags |
| `app:update`, `app:delete` | Rename; rotate key and delete the app |
| `members:read`, `members:write` | Who has access to an app |
| `apps:create`, `users:read`, `audit:read` | Global |

App roles: **viewer** reads data; **editor** also edits flags, exports and renames; **admin** has every app permission. Owners and admins of the whole instance are admin on every app. A token's power is the intersection of its scopes and what its user can do right now, so removing a user's access or disabling them takes effect on their tokens immediately. A token can be limited to one app. `GET /api/v1/permissions` lists everything.

## How privacy works

- IP addresses and user agents are never stored. They are hashed with a per-app, per-day random salt into an anonymous visitor id, and a session keeps its visitor id even if the IP changes. Salts older than 3 days are deleted, so old ids cannot be recomputed.
- Country and region come from Cloudflare's request metadata. There is no city.
- Error messages and stack traces pass through the same PII scrubber Aptabase uses (emails, IPs, cards, phone numbers, JWTs, key-like values).
- Retention matches Aptabase: debug data 182 days, release data 5 years, purged by a nightly cron.

## Cost and limits

Storage is D1. Each event costs roughly 6 row writes (event, two indexes, session row and its indexes). Rough capacity:

- **Free plan** (100k row writes/day): about 16,000 events/day.
- **Workers Paid $5** (50M row writes/month included): about 270,000 events/day before overage, at $1 per extra million rows written.
- Dashboard queries read the raw events in the selected range (5M rows/day free, 25B/month on paid). That is cheap at small volume and gets slow around millions of events per range.

If volume grows well beyond that, the usual next step is Workers Analytics Engine for event storage. It is much cheaper per write but samples, keeps data about 3 months, and has no UPDATE, so sessions and long retention would need another design.

## Differences from Aptabase

- No billing, quotas, OAuth sign-in, app icons or ownership transfer. App sharing is replaced by per-app roles.
- User ids are HMAC-SHA256 (Aptabase uses SipHash). Ids are not comparable with an old server, which is fine since no history is imported.
- The live view lists regions rather than drawing a map.
- Raw access is broader than Aptabase's: `listEvents` and `exportEvents` give agents every event, so they can build analyses the dashboard does not have.

## Development

```sh
npm ci
cp .dev.vars.example .dev.vars
npm run build
npm run dev                    # Worker + built UI on :8787
npm run dev:web                # Vite on :5173, proxying /api to :8787
npm run check && npm test      # types, unit tests
npm run test:e2e               # needs the dev server above, BASE_URL=http://localhost:8787
BASE_URL=http://localhost:8787 APP_KEY=A-SH-... npx tsx scripts/seed.ts   # demo data
```

Layout: `src/worker/routes/*` (one file per area; every route declares its zod schema once and appears in the OpenAPI doc and MCP automatically), `src/worker/lib/*` (auth, permissions, crypto, parsing), `migrations/` (D1 schema), `web/` (Svelte UI).
