<script lang="ts">
  import { get } from '../lib/api';
  import Filters from '../components/Filters.svelte';
  import SessionList from '../components/SessionList.svelte';
  import SessionDetail from '../components/SessionDetail.svelte';
  import { filterQuery, filters } from '../lib/store.svelte';

  let { app, sessionId }: { app: { id: string; name: string }; sessionId?: string } = $props();
  let sessions = $state<any[]>([]);
  let total = $state(0);
  let offset = $state(0);
  let error = $state('');
  const limit = 50;

  $effect(() => {
    const q = filterQuery();
    const o = offset;
    get(`/apps/${app.id}/sessions`, { buildMode: q.buildMode, startDate: q.startDate, endDate: q.endDate, countryCode: q.countryCode, osName: q.osName, appVersion: q.appVersion, limit, offset: o })
      .then((r) => ((sessions = r.sessions), (total = r.total), (error = '')))
      .catch((e) => (error = e.message));
  });
  $effect(() => {
    filters.period; filters.buildMode; filters.countryCode; filters.osName; filters.appVersion;
    offset = 0;
  });
</script>

<h1>Sessions · {app.name}</h1>
{#if sessionId}
  <SessionDetail appId={app.id} {sessionId} back={`#/apps/${app.id}/sessions`} />
{:else}
  <Filters />
  {#if error}<div class="err">{error}</div>{/if}
  <div class="card">
    <SessionList {sessions} base={`#/apps/${app.id}/sessions`} />
    <div class="row between" style="margin-top: 10px">
      <span class="muted small">{total ? `${offset + 1}–${Math.min(offset + limit, total)} of ${total}` : ''}</span>
      <span class="row"><button disabled={offset === 0} onclick={() => (offset = Math.max(0, offset - limit))}>Previous</button><button disabled={offset + limit >= total} onclick={() => (offset += limit)}>Next</button></span>
    </div>
  </div>
{/if}
