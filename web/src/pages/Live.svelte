<script lang="ts">
  import { onMount } from 'svelte';
  import { get } from '../lib/api';
  import SessionList from '../components/SessionList.svelte';
  import SessionDetail from '../components/SessionDetail.svelte';
  import { country, flag, num } from '../lib/format';
  import { filters } from '../lib/store.svelte';

  let { app, sessionId }: { app: { id: string; name: string }; sessionId?: string } = $props();
  let geo = $state<any[]>([]);
  let sessions = $state<any[]>([]);
  let error = $state('');

  async function load() {
    try {
      const q = { buildMode: filters.buildMode };
      [geo, sessions] = await Promise.all([get(`/apps/${app.id}/live/geo`, q), get(`/apps/${app.id}/sessions`, { ...q, limit: 50 }).then((r) => r.sessions)]);
      error = '';
    } catch (e: any) {
      error = e.message;
    }
  }
  onMount(() => {
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  });
  $effect(() => {
    filters.buildMode;
    load();
  });
  const total = $derived(geo.reduce((a, g) => a + g.users, 0));
</script>

<h1>Live · {app.name}</h1>
<p class="muted">Sessions active in the last hour. Refreshes every 10 seconds.</p>
{#if error}<div class="err">{error}</div>{/if}
{#if sessionId}
  <SessionDetail appId={app.id} {sessionId} back={`#/apps/${app.id}/live`} />
{:else}
  <div class="grid g2">
    <div class="card">
      <h2>{num(total)} active user{total === 1 ? '' : 's'}</h2>
      {#each geo as g}<div class="bar"><span>{flag(g.countryCode)} {country(g.countryCode)}{g.regionName ? ` · ${g.regionName}` : ''}</span><span>{g.users}</span></div>{:else}<div class="muted">Nobody right now.</div>{/each}
    </div>
    <div class="card"><h2>Recent sessions</h2><SessionList {sessions} base={`#/apps/${app.id}/live`} /></div>
  </div>
{/if}
