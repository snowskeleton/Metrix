<script lang="ts">
  import { get } from '../lib/api';
  import Filters from '../components/Filters.svelte';
  import { dateTime } from '../lib/format';
  import { filterQuery } from '../lib/store.svelte';
  import { go } from '../lib/router.svelte';

  let { app, errorId }: { app: { id: string; name: string }; errorId?: string } = $props();
  let errors = $state<any[]>([]);
  let types = $state<any[]>([]);
  let total = $state(0);
  let offset = $state(0);
  let type = $state('');
  let detail = $state<any>(null);
  let error = $state('');
  const limit = 50;

  $effect(() => {
    if (errorId) return;
    const q = filterQuery();
    const base = { buildMode: q.buildMode, startDate: q.startDate, endDate: q.endDate };
    Promise.all([
      get(`/apps/${app.id}/errors`, { ...base, errorType: type, limit, offset }),
      get(`/apps/${app.id}/errors/types`, base),
    ])
      .then(([e, t]) => ((errors = e.errors), (total = e.total), (types = t), (error = '')))
      .catch((e) => (error = e.message));
  });
  $effect(() => {
    if (errorId) get(`/apps/${app.id}/errors/${errorId}`).then((d) => (detail = d)).catch((e) => (error = e.message));
  });
</script>

<h1>Errors · {app.name}</h1>
{#if error}<div class="err">{error}</div>{/if}
{#if errorId}
  <p><a href={`#/apps/${app.id}/errors`}>← Back</a></p>
  {#if detail}
    <div class="card">
      <h2>{detail.type}</h2>
      <p>{detail.message}</p>
      <div class="muted small">{dateTime(detail.ts)} · {detail.osName} {detail.osVersion} · v{detail.appVersion || '?'} · {detail.platform} · {detail.severity || 'error'} {detail.kind}</div>
      {#if detail.sessionId}<div class="small">Session: <a href={`#/apps/${app.id}/sessions/${detail.sessionId}`}>{detail.sessionId}</a></div>{/if}
      <pre>{detail.stackTrace || '(no stack trace)'}</pre>
    </div>
  {/if}
{:else}
  <Filters />
  <div class="row" style="margin-bottom: 12px">
    <span class="pill x" class:warn={type} role="button" tabindex="0" onclick={() => ((type = ''), (offset = 0))} onkeydown={() => {}}>All types</span>
    {#each types as t}
      <span class="pill x" role="button" tabindex="0" onclick={() => ((type = t.type), (offset = 0))} onkeydown={() => {}}>{t.type} · {t.count}</span>
    {/each}
  </div>
  <div class="card">
    {#if !errors.length}<div class="muted">No errors reported in this period.</div>{:else}
      <table>
        <thead><tr><th>When</th><th>Type</th><th>Message</th><th>Version</th><th>OS</th></tr></thead>
        <tbody>
          {#each errors as e (e.id)}
            <tr class="click" onclick={() => go(`/apps/${app.id}/errors/${e.id}`)}>
              <td class="small muted" style="white-space: nowrap">{dateTime(e.ts)}</td>
              <td>{e.type} {#if e.severity === 'fatal'}<span class="pill bad">fatal</span>{/if}</td>
              <td>{e.message.slice(0, 120)}</td><td>{e.appVersion}</td><td>{e.osName} {e.osVersion}</td>
            </tr>
          {/each}
        </tbody>
      </table>
      <div class="row between" style="margin-top: 10px">
        <span class="muted small">{offset + 1}–{Math.min(offset + limit, total)} of {total}</span>
        <span class="row"><button disabled={offset === 0} onclick={() => (offset = Math.max(0, offset - limit))}>Previous</button><button disabled={offset + limit >= total} onclick={() => (offset += limit)}>Next</button></span>
      </div>
    {/if}
  </div>
{/if}
