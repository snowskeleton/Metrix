// End-to-end checks against a running Worker (wrangler dev). Usage:
//   BASE_URL=http://localhost:8787 BOOTSTRAP_TOKEN=... npx tsx test/e2e.ts
const BASE = process.env.BASE_URL ?? 'http://localhost:8787';
const BOOT = process.env.BOOTSTRAP_TOKEN ?? 'test-bootstrap-secret';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, extra?: unknown) {
  if (ok) passed++;
  else {
    failures.push(name);
    console.log(`FAIL ${name}`, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : '');
  }
}

async function call(method: string, path: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const h: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) h.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) h['Content-Type'] = 'application/json';
  const r = await fetch(BASE + path, { method, headers: h, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await r.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: r.status, json, text, headers: r.headers };
}

async function mcp(token: string | undefined, method: string, params?: unknown, id = 1) {
  const r = await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id, method, params } });
  return r;
}

const sessionId = () => String(Math.floor(Date.now() / 1000)) + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const sdkEvent = (name: string, sid: string, extra: any = {}) => ({
  timestamp: new Date().toISOString(),
  sessionId: sid,
  eventName: name,
  systemProps: { isDebug: false, locale: 'en-US', appVersion: '1.2.3', sdkVersion: 'aptabase-swift@0.3.0', osName: 'iOS', osVersion: '17.1', deviceModel: 'iPhone15,2', ...extra.systemProps },
  props: extra.props,
});

async function main() {
  // ---- setup ----
  check('setup needed', (await call('GET', '/api/v1/setup')).json?.needsSetup === true);
  check('setup wrong token rejected', (await call('POST', '/api/v1/setup', { body: { bootstrapToken: 'nope', email: 'o@x.io', password: 'longenoughpw' } })).status === 403);
  const setup = await call('POST', '/api/v1/setup', { body: { bootstrapToken: BOOT, email: 'Owner@Example.com', name: 'Owner', password: 'correct horse battery' } });
  check('setup ok', setup.status === 200 && setup.json?.user?.role === 'owner', setup.json);
  check('setup closed', (await call('POST', '/api/v1/setup', { body: { bootstrapToken: BOOT, email: 'b@x.io', password: 'longenoughpw' } })).status === 409);
  const owner0 = setup.json.token as string;

  check('no auth -> 401', (await call('GET', '/api/v1/me')).status === 401);
  const bad = await call('POST', '/api/v1/auth/login', { body: { email: 'owner@example.com', password: 'wrong password!' } });
  check('bad login 401', bad.status === 401);
  const login = await call('POST', '/api/v1/auth/login', { body: { email: 'owner@example.com', password: 'correct horse battery' } });
  check('login ok, cookie set', login.status === 200 && (login.headers.get('set-cookie') ?? '').includes('HttpOnly'), login.json);

  // ---- rotating sessions ----
  const refresh = (token?: string, headers?: Record<string, string>) => call('POST', '/api/v1/auth/refresh', { token, headers });
  const meStatus = async (token: string) => (await call('GET', '/api/v1/me', { token })).status;
  const t0 = login.json.token as string;
  const lost = await refresh(t0);
  check('refresh gives a new token', lost.status === 200 && lost.json?.token?.startsWith('mts_') && lost.json.token !== t0, lost.json);
  check('old token works until the new one is used', (await meStatus(t0)) === 200);
  const t1 = (await refresh(t0)).json?.token as string;
  check('refresh can be repeated when the answer was lost', !!t1 && (await meStatus(t1)) === 200);
  check('the lost token never works', (await meStatus(lost.json.token)) === 401);
  check('replaced token finishes requests under way', (await meStatus(t0)) === 200);
  check('replaced token cannot refresh', (await refresh(t0)).status === 409);
  const viaCookie = await refresh(undefined, { Cookie: `metrix_session=${t1}` });
  check('refresh by cookie sets the cookie', (viaCookie.headers.get('set-cookie') ?? '').includes(viaCookie.json?.token), viaCookie.json);
  check('fresh cookie is left alone', (await call('GET', '/api/v1/me', { headers: { Cookie: `metrix_session=${viaCookie.json.token}` } })).headers.get('set-cookie') === null);
  check('logout ends the session', (await call('POST', '/api/v1/auth/logout', { token: viaCookie.json.token })).status === 200 && (await meStatus(viaCookie.json.token)) === 401 && (await meStatus(t1)) === 401);
  const pw = 'correct horse battery';
  const lostDevice = (await call('POST', '/api/v1/auth/login', { body: { email: 'owner@example.com', password: pw } })).json.token as string;
  check('changing the password works', (await call('POST', '/api/v1/me/password', { token: owner0, body: { currentPassword: pw, newPassword: pw } })).status === 200);
  check('changing the password ends every session', (await meStatus(lostDevice)) === 401 && (await meStatus(owner0)) === 401);
  const owner = (await call('POST', '/api/v1/auth/login', { body: { email: 'owner@example.com', password: pw } })).json.token as string;
  check('refresh needs a session', (await refresh()).status === 401);

  // ---- app + ingest ----
  const app = (await call('POST', '/api/v1/apps', { token: owner, body: { name: 'Test App' } })).json;
  check('app created with SH key', /^A-SH-\d{10}$/.test(app?.appKey ?? ''), app);
  const key = app.appKey as string;
  const ingestH = { 'App-Key': key, 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15' };

  const unknown = await call('POST', '/api/v0/event', { body: sdkEvent('x', sessionId()), headers: { 'App-Key': 'A-SH-0000000000' } });
  check('unknown key -> 200 dropped', unknown.status === 200 && !!unknown.json?.error, unknown);
  const nokey = await call('POST', '/api/v0/event', { body: sdkEvent('x', sessionId()) });
  check('missing key -> 200 dropped', nokey.status === 200 && !!nokey.json?.error);

  const s1 = sessionId();
  const r1 = await call('POST', '/api/v0/event', { headers: ingestH, body: sdkEvent('app_launched', s1, { props: { plan: 'pro', count: 3, flag: true, nested: { a: 1 }, list: [1] } }) });
  check('single event 200 {}', r1.status === 200 && JSON.stringify(r1.json) === '{}', r1);
  // web SDK sends no osName; server derives it from the User-Agent
  const rWeb = await call('POST', '/api/v0/event', { headers: ingestH, body: { ...sdkEvent('web_hit', sessionId()), systemProps: { isDebug: false, locale: 'en', appVersion: '', sdkVersion: 'aptabase-web@0.5.0' } } });
  check('web event ok', rWeb.status === 200);
  const batch = await call('POST', '/api/v0/events', { headers: ingestH, body: [sdkEvent('screen_view', s1, { props: { screen: 'home' } }), sdkEvent('purchase', s1, { props: { price: 9.5 } }), sdkEvent('purchase', s1, { props: { price: 20 } })] });
  check('batch ok', batch.status === 200, batch);
  check('batch > 25 rejected', (await call('POST', '/api/v0/events', { headers: ingestH, body: Array.from({ length: 26 }, () => sdkEvent('e', s1)) })).status === 400);
  check('too old rejected', (await call('POST', '/api/v0/event', { headers: ingestH, body: { ...sdkEvent('old', s1), timestamp: new Date(Date.now() - 3 * 86400_000).toISOString() } })).status === 400);
  check('missing sdkVersion rejected', (await call('POST', '/api/v0/event', { headers: ingestH, body: { ...sdkEvent('e', s1), systemProps: { locale: 'en' } } })).status === 400);
  check('long eventName rejected', (await call('POST', '/api/v0/event', { headers: ingestH, body: sdkEvent('x'.repeat(61), s1) })).status === 400);
  check('stringified props ok', (await call('POST', '/api/v0/event', { headers: ingestH, body: { ...sdkEvent('str_props', s1), props: JSON.stringify({ k: 'v' }) } })).status === 200);
  check('long prop key rejected', (await call('POST', '/api/v0/event', { headers: ingestH, body: sdkEvent('e', s1, { props: { ['k'.repeat(41)]: 1 } }) })).status === 400);
  const s2 = sessionId();
  await call('POST', '/api/v0/event', { headers: { ...ingestH, 'App-Key': key.toLowerCase() }, body: sdkEvent('lowercase_key_ok', s2) });
  await call('POST', '/api/v0/event', { headers: ingestH, body: sdkEvent('debug_evt', s2, { systemProps: { isDebug: true } }) });
  const cors = await fetch(BASE + '/api/v0/event', { method: 'OPTIONS', headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'app-key,content-type' } });
  check('CORS preflight', cors.status < 300 && cors.headers.get('access-control-allow-origin') === '*', cors.status);

  // errors
  const err = await call('POST', '/api/v0/error', { headers: ingestH, body: { errorMessage: 'Failed for bob@example.com from 10.1.2.3', errorType: 'NullReference', stackTrace: 'at x\nat y', platform: 'ios', osName: 'iOS', appVersion: '1.2.3', sdkVersion: 'sdk', severity: 'FATAL', kind: 'crash', sessionId: s1 } });
  check('error accepted 202', err.status === 202, err);
  check('error invalid 400', (await call('POST', '/api/v0/error', { headers: ingestH, body: { errorMessage: '' } })).status === 400);
  check('error missing key 400', (await call('POST', '/api/v0/error', { body: { errorMessage: 'a', errorType: 'b' } })).status === 400);

  // ---- stats ----
  const base = `/api/v1/apps/${app.id}`;
  const m = await call('GET', `${base}/stats/metrics`, { token: owner });
  check('metrics', m.json?.current?.events === 7 && m.json.current.sessions === 3, m.json);
  const dbgm = await call('GET', `${base}/stats/metrics?buildMode=debug`, { token: owner });
  check('debug separated', dbgm.json?.current?.events === 1, dbgm.json);
  const per = await call('GET', `${base}/stats/periodic?granularity=hour`, { token: owner });
  check('periodic', per.json?.length === 1 && per.json[0].events === 7 && /Z$/.test(per.json[0].period), per.json);
  const topEv = await call('GET', `${base}/stats/top/events`, { token: owner });
  check('top events', topEv.json?.[0]?.name === 'purchase' && topEv.json[0].value === 2, topEv.json);
  const topOs = await call('GET', `${base}/stats/top/operating-systems`, { token: owner });
  const osNames = new Set((topOs.json ?? []).map((x: any) => x.name));
  check('top os incl. UA-derived macOS', osNames.has('iOS') && osNames.has('macOS'), topOs.json);
  const props = await call('GET', `${base}/stats/props?eventName=purchase`, { token: owner });
  const price = props.json?.numerics?.find((n: any) => n.key === 'price');
  check('numeric props', price?.events === 2 && price.sum === 29.5 && price.min === 9.5 && price.max === 20 && price.median === 14.75, props.json);
  const propsAll = await call('GET', `${base}/stats/props`, { token: owner });
  check('string props incl bool/array/object', ['plan', 'flag', 'list', 'nested'].every((k) => propsAll.json?.strings?.some((x: any) => x.key === k)) && propsAll.json.strings.find((x: any) => x.key === 'list').value === '[Array]', propsAll.json);
  const filtered = await call('GET', `${base}/stats/metrics?eventName=purchase`, { token: owner });
  check('filtered metrics', filtered.json?.current?.events === 2, filtered.json);
  const sess = await call('GET', `${base}/sessions`, { token: owner });
  check('sessions listed', sess.json?.total === 3, sess.json);
  const detail = await call('GET', `${base}/sessions/${s1}`, { token: owner });
  check('session detail', detail.json?.eventsCount === 5 && detail.json.events.length === 5 && detail.json.events[0].name === 'app_launched', detail.json);
  const geo = await call('GET', `${base}/live/geo`, { token: owner });
  check('live geo', Array.isArray(geo.json), geo.json);
  const evs = await call('GET', `${base}/events?limit=3`, { token: owner });
  check('events list paged', evs.json?.events?.length === 3 && evs.json.total === 7, evs.json);
  const ex = await call('GET', `${base}/export?format=csv&limit=2`, { token: owner });
  check('csv export', ex.status === 200 && ex.text.split('\n').length === 3 && ex.headers.get('x-has-more') === 'true', ex.text);
  const nd = await call('GET', `${base}/export`, { token: owner });
  check('ndjson export', nd.status === 200 && nd.text.split('\n').length === 7, nd.text.slice(0, 200));
  const errs = await call('GET', `${base}/errors`, { token: owner });
  check('error listed + PII redacted + severity canonical', errs.json?.total === 1 && errs.json.errors[0].message === 'Failed for [EMAIL_REDACTED] from [IP_REDACTED]' && errs.json.errors[0].severity === 'fatal', errs.json);
  const errId = errs.json.errors[0].id;
  check('error by id', (await call('GET', `${base}/errors/${errId}`, { token: owner })).json?.stackTrace === 'at x\nat y');
  check('error types', (await call('GET', `${base}/errors/types`, { token: owner })).json?.[0]?.count === 1);
  check('bad date -> 400', (await call('GET', `${base}/stats/metrics?startDate=garbage`, { token: owner })).status === 400);
  check('unknown dimension -> 400', (await call('GET', `${base}/stats/top/nope`, { token: owner })).status === 400);

  // ---- flags (SDK read + API write) ----
  check('set flag', (await call('PUT', `${base}/flags/new-ui`, { token: owner, body: { value: 'true' } })).status === 200);
  const flag = await call('GET', '/api/v0/feature-flags/new-ui', { headers: ingestH });
  check('SDK reads flag', flag.json?.value === 'true', flag);
  check('SDK unknown flag 204', (await call('GET', '/api/v0/feature-flags/nope', { headers: ingestH })).status === 204);
  check('SDK lists flags', (await call('GET', '/api/v0/feature-flags', { headers: ingestH })).json?.length === 1);

  // ---- users, roles, tokens ----
  const mk = (email: string, role = 'member') => call('POST', '/api/v1/users', { token: owner, body: { email, password: 'a-long-password-1', role } });
  const bob = (await mk('bob@example.com')).json;
  const carol = (await mk('carol@example.com')).json;
  const adm = (await mk('admin@example.com', 'admin')).json;
  check('users created', bob?.role === 'member' && adm?.role === 'admin', [bob, adm]);
  const loginT = async (email: string) => (await call('POST', '/api/v1/auth/login', { body: { email, password: 'a-long-password-1' } })).json.token as string;
  const bobS = await loginT('bob@example.com');
  const carolS = await loginT('carol@example.com');
  const admS = await loginT('admin@example.com');

  check('member sees no apps', (await call('GET', '/api/v1/apps', { token: bobS })).json?.apps?.length === 0);
  check('member cannot read app stats (404, existence hidden)', (await call('GET', `${base}/stats/metrics`, { token: bobS })).status === 404);
  check('member cannot list users', (await call('GET', '/api/v1/users', { token: bobS })).status === 403);
  check('admin can list users', (await call('GET', '/api/v1/users', { token: admS })).json?.total === 4);
  check('admin cannot create admin', (await call('POST', '/api/v1/users', { token: admS, body: { email: 'z@x.io', password: 'a-long-password-1', role: 'admin' } })).status === 403);
  check('admin cannot demote owner', (await call('PATCH', `/api/v1/users/${setup.json.user.id}`, { token: admS, body: { role: 'member' } })).status === 403);

  // viewer / editor via app membership
  check('add viewer', (await call('PUT', `${base}/members`, { token: owner, body: { email: 'bob@example.com', role: 'viewer' } })).status === 200);
  check('add editor', (await call('PUT', `${base}/members`, { token: owner, body: { email: 'carol@example.com', role: 'editor' } })).status === 200);
  check('viewer reads stats', (await call('GET', `${base}/stats/metrics`, { token: bobS })).status === 200);
  check('viewer cannot write flags', (await call('PUT', `${base}/flags/x`, { token: bobS, body: { value: '1' } })).status === 403);
  check('viewer cannot export', (await call('GET', `${base}/export`, { token: bobS })).status === 403);
  check('viewer cannot delete app', (await call('DELETE', `${base}?confirm=true`, { token: bobS })).status === 403);
  check('editor writes flags', (await call('PUT', `${base}/flags/x`, { token: carolS, body: { value: '1' } })).status === 200);
  check('editor cannot manage members', (await call('PUT', `${base}/members`, { token: carolS, body: { email: 'bob@example.com', role: 'admin' } })).status === 403);
  check('editor cannot rotate key', (await call('POST', `${base}/rotate-key`, { token: carolS })).status === 403);

  // tokens
  check('session can create tokens', (await call('POST', '/api/v1/tokens', { token: owner, body: { name: 'x', scopes: ['stats:read'] } })).status === 200);
  const tk = await call('POST', '/api/v1/tokens', { token: bobS, body: { name: 'bob agent', scopes: ['stats:read', 'errors:read'], appId: app.id } });
  check('viewer mints read token', tk.status === 200 && tk.json.token.startsWith('mtx_'), tk.json);
  const bobT = tk.json.token as string;
  check('stored token is hashed, secret not retrievable', !JSON.stringify((await call('GET', '/api/v1/tokens', { token: bobS })).json).includes(bobT));
  check('viewer cannot mint beyond own power', (await call('POST', '/api/v1/tokens', { token: bobS, body: { name: 'x', scopes: ['flags:write'], appId: app.id } })).status === 403);
  check('cannot mint users:write token', (await call('POST', '/api/v1/tokens', { token: owner, body: { name: 'x', scopes: ['users:write'] } })).status === 400);
  check('unknown scope rejected', (await call('POST', '/api/v1/tokens', { token: owner, body: { name: 'x', scopes: ['nope'] } })).status === 400);
  check('token reads stats', (await call('GET', `${base}/stats/metrics`, { token: bobT })).status === 200);
  check('token lacks errors scope? has it', (await call('GET', `${base}/errors`, { token: bobT })).status === 200);
  check('token lacks flags scope', (await call('GET', `${base}/flags`, { token: bobT })).status === 403);
  check('token cannot mint tokens', (await call('POST', '/api/v1/tokens', { token: bobT, body: { name: 'x', scopes: ['stats:read'] } })).status === 403);
  check('token cannot create users', (await call('POST', '/api/v1/users', { token: bobT, body: { email: 'q@x.io', password: 'a-long-password-1' } })).status === 403);
  const me = await call('GET', '/api/v1/me', { token: bobT });
  check('me shows token scopes and per-app perms', me.json?.viaToken === true && me.json.apps?.[0]?.permissions?.includes('stats:read') && !me.json.apps[0].permissions.includes('flags:write'), me.json);

  const ownerTok = (await call('POST', '/api/v1/tokens', { token: owner, body: { name: 'owner-agent', scopes: ['apps:create', 'stats:read', 'flags:read', 'flags:write', 'app:delete', 'members:write', 'audit:read'] } })).json.token as string;
  check('owner API token can create an app', (await call('POST', '/api/v1/apps', { token: ownerTok, body: { name: 'Agent App' } })).status === 200);
  check('owner API token cannot use unscoped perm', (await call('GET', `${base}/errors`, { token: ownerTok })).status === 403);
  const otherApp = (await call('POST', '/api/v1/apps', { token: owner, body: { name: 'Other' } })).json;
  check('app-limited token cannot touch other app', (await call('GET', `/api/v1/apps/${otherApp.id}/stats/metrics`, { token: bobT })).status === 404);

  // privilege loss propagates to tokens
  await call('DELETE', `${base}/members/${bob.id}`, { token: owner });
  check('removing membership kills token access immediately', (await call('GET', `${base}/stats/metrics`, { token: bobT })).status === 404);
  await call('PUT', `${base}/members`, { token: owner, body: { email: 'bob@example.com', role: 'viewer' } });
  check('restored', (await call('GET', `${base}/stats/metrics`, { token: bobT })).status === 200);
  await call('PATCH', `/api/v1/users/${bob.id}`, { token: owner, body: { disabled: true } });
  check('disabled user: token dead', (await call('GET', `${base}/stats/metrics`, { token: bobT })).status === 401);
  check('disabled user: session dead', (await call('GET', '/api/v1/me', { token: bobS })).status === 401);
  const tokList = (await call('GET', '/api/v1/tokens', { token: owner })).json.tokens;
  const toRevoke = tokList.find((t: any) => t.name === 'owner-agent');
  await call('DELETE', `/api/v1/tokens/${toRevoke.id}`, { token: owner });
  check('revoked token dead', (await call('GET', '/api/v1/me', { token: ownerTok })).status === 401);
  check('cannot demote last owner', (await call('PATCH', `/api/v1/users/${setup.json.user.id}`, { token: owner, body: { role: 'admin' } })).status === 400);

  // ---- MCP ----
  const mcpTok = (await call('POST', '/api/v1/tokens', { token: owner, body: { name: 'mcp', scopes: ['stats:read', 'flags:read', 'apps:create'] } })).json.token as string;
  check('mcp unauthenticated -> 401', (await mcp(undefined, 'tools/list')).status === 401);
  const init = await mcp(mcpTok, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  check('mcp initialize', init.json?.result?.serverInfo?.name === 'metrix' && init.json.result.protocolVersion === '2025-06-18', init.json);
  check('mcp notification -> 202', (await call('POST', '/mcp', { token: mcpTok, body: { jsonrpc: '2.0', method: 'notifications/initialized' } })).status === 202);
  const tools = (await mcp(mcpTok, 'tools/list')).json.result.tools as any[];
  const toolNames = new Set(tools.map((t) => t.name));
  const spec = (await call('GET', '/api/v1/openapi.json')).json;
  const expected: string[] = [];
  const sessionOnly: string[] = [];
  for (const [, item] of Object.entries<any>(spec.paths)) for (const m of ['get', 'post', 'put', 'patch', 'delete']) {
    const op = item[m];
    if (!op) continue;
    const pub = Array.isArray(op.security) && op.security.length === 0;
    if (pub || op['x-mcp'] === false) sessionOnly.push(op.operationId);
    else expected.push(op.operationId);
  }
  check('every non-session-only API operation is an MCP tool', expected.every((n) => toolNames.has(n)) && tools.length === expected.length, { missing: expected.filter((n) => !toolNames.has(n)) });
  check('session-only operations are not MCP tools', sessionOnly.every((n) => !toolNames.has(n)), sessionOnly);
  console.log(`  api operations: ${expected.length} agent-visible, ${sessionOnly.length} session/public-only: ${sessionOnly.join(', ')}`);
  const gm = tools.find((t) => t.name === 'getKeyMetrics');
  check('tool schema has path+query props', gm?.inputSchema?.required?.includes('appId') && !!gm.inputSchema.properties.eventName, gm);
  const setFlagTool = tools.find((t) => t.name === 'setFeatureFlag');
  check('body props flattened', setFlagTool?.inputSchema?.properties?.value?.type === 'string' && setFlagTool.inputSchema.required.includes('value'), setFlagTool);
  const callTool = async (tok: string, name: string, args: any) => (await mcp(tok, 'tools/call', { name, arguments: args })).json.result;
  const c1 = await callTool(mcpTok, 'getKeyMetrics', { appId: app.id });
  check('mcp tool call returns data', !c1.isError && JSON.parse(c1.content[0].text).current.events === 7, c1);
  const c2 = await callTool(mcpTok, 'setFeatureFlag', { appId: app.id, key: 'k', value: 'v' });
  check('mcp enforces scopes (no flags:write)', c2.isError === true && c2.content[0].text.includes('forbidden'), c2);
  const c3 = await callTool(mcpTok, 'createApp', { name: 'Made by agent' });
  check('mcp write works within scope', !c3.isError && JSON.parse(c3.content[0].text).name === 'Made by agent', c3);
  const c4 = await callTool(mcpTok, 'getKeyMetrics', {});
  check('mcp missing arg reported', c4.isError === true);
  check('mcp unknown tool', (await mcp(mcpTok, 'tools/call', { name: 'nope', arguments: {} })).json.error?.code === -32602);

  // ---- delete app: ingestion stops, data gone ----
  const del = await call('DELETE', `/api/v1/apps/${otherApp.id}?confirm=true`, { token: owner });
  check('delete app', del.status === 200);
  check('deleted app 404', (await call('GET', `/api/v1/apps/${otherApp.id}`, { token: owner })).status === 404);
  check('delete needs confirm', (await call('DELETE', `${base}`, { token: owner })).status === 400);
  const audit = await call('GET', '/api/v1/audit', { token: owner });
  check('audit log has entries incl. token creation but no secrets', audit.json?.entries?.some((e: any) => e.action === 'token.created') && !JSON.stringify(audit.json).includes('mtx_'), audit.json?.entries?.length);

  // rotate key
  const rot = await call('POST', `${base}/rotate-key`, { token: owner });
  check('rotate key', rot.json?.appKey && rot.json.appKey !== key);
  const afterRot = await call('POST', '/api/v0/event', { headers: { ...ingestH, 'App-Key': key }, body: sdkEvent('after_rotate', sessionId()) });
  // Ingest caches app keys per isolate for 60s; rotation clears the local cache, so this is dropped at once here.
  check('old key dropped after rotation', afterRot.status === 200 && !!afterRot.json?.error, afterRot.json);

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log(failures.join('\n'));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
