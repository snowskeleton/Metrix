<script lang="ts">
  import { onMount } from 'svelte';
  import { del, get, post } from '../lib/api';
  import { ago } from '../lib/format';
  import { session } from '../lib/store.svelte';

  const APP_SCOPES = ['stats:read', 'errors:read', 'events:export', 'flags:read', 'flags:write', 'app:update', 'app:delete', 'members:read', 'members:write'];
  const GLOBAL_SCOPES = ['apps:create', 'users:read', 'audit:read'];

  let tokens = $state<any[]>([]);
  let name = $state('');
  let appId = $state('');
  let scopes = $state<string[]>(['stats:read']);
  let days = $state<number | ''>(90);
  let created = $state('');
  let error = $state('');
  const load = async () => (tokens = (await get('/tokens')).tokens);
  onMount(load);
  const globals = $derived(GLOBAL_SCOPES.filter((s) => session.me?.globalPermissions.includes(s)));

  function toggle(s: string) {
    scopes = scopes.includes(s) ? scopes.filter((x) => x !== s) : [...scopes, s];
  }

  async function create(e: Event) {
    e.preventDefault();
    error = created = '';
    try {
      const r = await post('/tokens', { name, scopes, appId: appId || undefined, expiresInDays: days || undefined });
      created = r.token;
      name = '';
      await load();
    } catch (err: any) {
      error = err.message;
    }
  }
</script>

<h1>API tokens</h1>
<p class="muted">Tokens let agents and scripts use the same API as this UI. A token acts as you, limited to the scopes you pick, and loses power whenever you do. Creating tokens needs a browser login, so a token can never mint more tokens.</p>
{#if created}
  <div class="card" style="border-color: var(--good); margin-bottom: 14px">
    <h2>Copy your token now</h2><p class="muted">It will not be shown again.</p><pre>{created}</pre>
    <p class="small muted">MCP URL: <span class="mono">{location.origin}/mcp</span> · header <span class="mono">Authorization: Bearer …</span></p>
  </div>
{/if}
<div class="card">
  {#if !tokens.length}<div class="muted">No tokens.</div>{:else}
    <table>
      <thead><tr><th>Name</th><th>Prefix</th><th>Scopes</th><th>App</th><th>Last used</th><th>Expires</th><th></th></tr></thead>
      <tbody>
        {#each tokens as t (t.id)}
          <tr>
            <td>{t.name}{#if t.revokedAt} <span class="pill bad">revoked</span>{/if}</td><td class="mono">{t.prefix}…</td>
            <td class="small">{t.scopes.join(', ')}</td>
            <td class="small">{session.apps.find((a) => a.id === t.appId)?.name ?? (t.appId ? t.appId : 'all')}</td>
            <td class="small muted">{t.lastUsedAt ? ago(t.lastUsedAt) : 'never'}</td>
            <td class="small muted">{t.expiresAt ? new Date(t.expiresAt).toLocaleDateString() : 'never'}</td>
            <td>{#if !t.revokedAt}<button class="danger" onclick={async () => (await del(`/tokens/${t.id}`), await load())}>Revoke</button>{/if}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</div>
<form class="card" style="margin-top: 14px; max-width: 560px" onsubmit={create}>
  <h2>New token</h2>
  <label for="tn">Name</label><input id="tn" type="text" bind:value={name} required placeholder="e.g. Claude analytics agent" maxlength="80" />
  <label for="ta">Limit to app</label>
  <select id="ta" bind:value={appId}><option value="">All apps I can access</option>{#each session.apps as a}<option value={a.id}>{a.name}</option>{/each}</select>
  <label for="td">Expires after (days, blank for never)</label><input id="td" type="number" min="1" max="3650" bind:value={days} />
  <h3 style="margin-top: 12px">Scopes</h3>
  {#each APP_SCOPES as s}<label class="chk"><input type="checkbox" checked={scopes.includes(s)} onchange={() => toggle(s)} />{s}</label>{/each}
  {#if !appId}{#each globals as s}<label class="chk"><input type="checkbox" checked={scopes.includes(s)} onchange={() => toggle(s)} />{s} <span class="muted">(global)</span></label>{/each}{/if}
  {#if error}<div class="err">{error}</div>{/if}
  <p><button class="primary" disabled={!scopes.length}>Create token</button></p>
</form>
