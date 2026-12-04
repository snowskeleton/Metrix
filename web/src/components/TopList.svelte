<script lang="ts">
  import { get } from '../lib/api';
  import { country, flag, num } from '../lib/format';
  import { filterQuery, filters } from '../lib/store.svelte';

  let { appId }: { appId: string } = $props();
  const tabs = [
    { id: 'countries', label: 'Countries', filter: 'countryCode' },
    { id: 'regions', label: 'Regions' },
    { id: 'operating-systems', label: 'OS', filter: 'osName' },
    { id: 'os-versions', label: 'OS versions', filter: 'osVersion' },
    { id: 'devices', label: 'Devices', filter: 'deviceModel' },
    { id: 'app-versions', label: 'App versions', filter: 'appVersion' },
    { id: 'build-numbers', label: 'Builds' },
    { id: 'events', label: 'Events', filter: 'eventName' },
  ] as const;
  let tab = $state<(typeof tabs)[number]['id']>('events');
  let rows = $state<{ name: string; value: number }[]>([]);
  let loading = $state(true);

  $effect(() => {
    const t = tab;
    // Read reactive filters so the list reloads when they change.
    const q = filterQuery();
    loading = true;
    get(`/apps/${appId}/stats/top/${t}`, { ...q, limit: 20 })
      .then((r) => (rows = r))
      .finally(() => (loading = false));
  });

  const max = $derived(Math.max(1, ...rows.map((r) => r.value)));
  const current = $derived(tabs.find((t) => t.id === tab)!);
  function pick(name: string) {
    const f = (current as any).filter as keyof typeof filters | undefined;
    if (f && name) (filters[f] as string) = name;
  }
</script>

<div class="card">
  <div class="tabs">{#each tabs as t}<button class:on={tab === t.id} onclick={() => (tab = t.id)}>{t.label}</button>{/each}</div>
  {#if loading && !rows.length}<div class="muted">Loading…</div>
  {:else if !rows.length}<div class="muted">No data for this period.</div>
  {:else}
    {#each rows as r}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="bar" class:click={!!(current as any).filter && !!r.name} onclick={() => pick(r.name)}>
        <div class="fill" style={`width: ${(r.value / max) * 100}%`}></div>
        <span>{tab === 'countries' ? `${flag(r.name)} ${country(r.name)}` : r.name || '(none)'}</span>
        <span>{num(r.value)}</span>
      </div>
    {/each}
  {/if}
</div>
