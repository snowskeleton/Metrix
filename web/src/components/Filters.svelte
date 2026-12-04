<script lang="ts">
  import { activeFilters, clearFilters, filters, PERIODS } from '../lib/store.svelte';
  import { country } from '../lib/format';

  let { showPeriod = true, showBuild = true }: { showPeriod?: boolean; showBuild?: boolean } = $props();
  const labels: Record<string, string> = { countryCode: 'Country', osName: 'OS', osVersion: 'OS version', deviceModel: 'Device', eventName: 'Event', appVersion: 'Version' };
</script>

<div class="row" style="margin-bottom: 14px">
  {#if showPeriod}
    <select bind:value={filters.period} style="width: auto">
      {#each PERIODS as p}<option value={p.id}>{p.label}</option>{/each}
    </select>
  {/if}
  {#if showBuild}
    <select bind:value={filters.buildMode} style="width: auto">
      <option value="release">Release builds</option>
      <option value="debug">Debug builds</option>
    </select>
  {/if}
  {#each activeFilters() as [k, v]}
    <span class="pill x" role="button" tabindex="0" title="Remove filter" onclick={() => (filters[k as keyof typeof filters] = '' as never)} onkeydown={(e) => e.key === 'Enter' && (filters[k as keyof typeof filters] = '' as never)}>
      {labels[k]}: {k === 'countryCode' ? country(v) : v} ✕
    </span>
  {/each}
  {#if activeFilters().length > 1}<button class="link" onclick={clearFilters}>Clear all</button>{/if}
</div>
