<script lang="ts">
  import { get } from '../lib/api';
  import Chart from '../components/Chart.svelte';
  import Filters from '../components/Filters.svelte';
  import TopList from '../components/TopList.svelte';
  import { duration, growth, num } from '../lib/format';
  import { filterQuery } from '../lib/store.svelte';

  let { app }: { app: { id: string; name: string } } = $props();
  type KM = { dailyUsers: number; sessions: number; events: number; durationSeconds: number };
  let metrics = $state<{ current: KM; previous: KM } | null>(null);
  let periodic = $state<any[]>([]);
  let propStats = $state<{ strings: any[]; numerics: any[] } | null>(null);
  let metric = $state<'users' | 'sessions' | 'events'>('sessions');
  let error = $state('');
  let granularity = $state('day');

  $effect(() => {
    const q = filterQuery();
    granularity = q.granularity!;
    error = '';
    Promise.all([get(`/apps/${app.id}/stats/metrics`, q), get(`/apps/${app.id}/stats/periodic`, q), get(`/apps/${app.id}/stats/props`, q)])
      .then(([m, p, pr]) => ((metrics = m), (periodic = p), (propStats = pr)))
      .catch((e) => (error = e.message));
  });

  const cards = $derived(
    metrics
      ? ([
          ['Daily users', metrics.current.dailyUsers, metrics.previous.dailyUsers, num],
          ['Sessions', metrics.current.sessions, metrics.previous.sessions, num],
          ['Events', metrics.current.events, metrics.previous.events, num],
          ['Median session', metrics.current.durationSeconds, metrics.previous.durationSeconds, duration],
        ] as [string, number, number, (n: number) => string][])
      : [],
  );
  const stringGroups = $derived.by(() => {
    const g = new Map<string, any[]>();
    for (const s of propStats?.strings ?? []) g.set(s.key, [...(g.get(s.key) ?? []), s]);
    return [...g.entries()];
  });
</script>

<h1>{app.name}</h1>
<Filters />
{#if error}<div class="err">{error}</div>{/if}
<div class="grid g4">
  {#each cards as [label, cur, prev, fmt]}
    {@const g = growth(cur, prev)}
    <div class="card metric">
      <h3>{label}</h3>
      <div class="v">{fmt(cur)}</div>
      <div class="d" class:good={g !== null && g > 0} class:bad={g !== null && g < 0}>{g === null ? 'no previous data' : `${g > 0 ? '▲' : g < 0 ? '▼' : ''} ${Math.abs(g).toFixed(1)}% vs previous period`}</div>
    </div>
  {/each}
</div>
<div class="card" style="margin: 14px 0">
  <div class="tabs">
    {#each [['users', 'Users'], ['sessions', 'Sessions'], ['events', 'Events']] as [id, label]}
      <button class:on={metric === id} onclick={() => (metric = id as typeof metric)}>{label}</button>
    {/each}
  </div>
  {#if periodic.length}<Chart rows={periodic} {metric} {granularity} />{:else}<div class="empty">No events in this period.</div>{/if}
</div>
<TopList appId={app.id} />

{#if propStats && (propStats.strings.length || propStats.numerics.length)}
  <div class="grid g2" style="margin-top: 14px">
    {#if stringGroups.length}
      <div class="card">
        <h2>Properties</h2>
        <p class="small muted">Pick an event in the list above to narrow these down.</p>
        {#each stringGroups as [key, vals]}
          <h3 style="margin-top: 10px">{key}</h3>
          {#each vals.slice(0, 8) as v}<div class="bar"><span>{v.value || '(empty)'}</span><span>{num(v.events)}</span></div>{/each}
        {/each}
      </div>
    {/if}
    {#if propStats.numerics.length}
      <div class="card">
        <h2>Numeric properties</h2>
        <table>
          <thead><tr><th>Key</th><th>Events</th><th>Sum</th><th>Median</th><th>Min</th><th>Max</th></tr></thead>
          <tbody>{#each propStats.numerics as n}<tr><td>{n.key}</td><td>{num(n.events)}</td><td>{num(n.sum)}</td><td>{num(n.median)}</td><td>{num(n.min)}</td><td>{num(n.max)}</td></tr>{/each}</tbody>
        </table>
      </div>
    {/if}
  </div>
{/if}
