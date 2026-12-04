<script lang="ts">
  import { ago, country, duration, flag } from '../lib/format';
  import { go } from '../lib/router.svelte';
  let { sessions, base }: { sessions: any[]; base: string } = $props();
</script>

{#if !sessions.length}<div class="muted">No sessions.</div>{:else}
  <table>
    <thead><tr><th>Last seen</th><th>Where</th><th>Device</th><th>Version</th><th>Events</th><th>Duration</th></tr></thead>
    <tbody>
      {#each sessions as s (s.id)}
        <tr class="click" onclick={() => go(`${base.replace(/^#/, '')}/${s.id}`)}>
          <td>{ago(s.lastAt)}</td>
          <td>{flag(s.countryCode)} {country(s.countryCode)}</td>
          <td>{s.osName} {s.osVersion}{s.deviceModel ? ` · ${s.deviceModel}` : ''}</td>
          <td>{s.appVersion || '–'}</td>
          <td>{s.eventsCount}</td>
          <td>{duration(s.durationSeconds)}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}
