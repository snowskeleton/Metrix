<script lang="ts">
  let { app }: { app: { id: string; name: string; appKey: string } } = $props();
  const host = location.origin;
  const web = $derived(`import { init, trackEvent } from '@aptabase/web';

init('${app.appKey}', { host: '${host}' });
trackEvent('app_started');`);
  const curl = $derived(`curl -X POST ${host}/api/v0/event \\
  -H 'App-Key: ${app.appKey}' -H 'Content-Type: application/json' \\
  -d '{"timestamp":"'$(date -u +%Y-%m-%dT%H:%M:%SZ)'","sessionId":"'$(date +%s)00000001'","eventName":"hello","systemProps":{"sdkVersion":"curl@1"}}'`);
</script>

<h1>Setup · {app.name}</h1>
<div class="card">
  <h2>App key</h2>
  <pre>{app.appKey}</pre>
  <p class="muted">Any Aptabase SDK works. Set its host to <span class="mono">{host}</span>. Self-hosted keys contain <span class="mono">SH</span>, which tells SDKs to require a host option.</p>
</div>
<div class="card" style="margin-top: 14px"><h2>Web (JavaScript)</h2><pre>{web}</pre></div>
<div class="card" style="margin-top: 14px"><h2>Test with curl</h2><pre>{curl}</pre></div>
<div class="card" style="margin-top: 14px">
  <h2>Agents and scripts</h2>
  <p class="muted">Everything in this UI is available over the API. Create a token under API tokens, then use the OpenAPI spec at <a href="/api/v1/openapi.json">/api/v1/openapi.json</a> or point an MCP client at <span class="mono">{host}/mcp</span>.</p>
</div>
