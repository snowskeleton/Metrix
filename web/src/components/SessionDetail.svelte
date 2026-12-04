<script lang="ts">
  import { get } from '../lib/api';
  import { country, dateTime, duration, flag } from '../lib/format';

  let { appId, sessionId, back }: { appId: string; sessionId: string; back: string } = $props();
  let s = $state<any>(null);
  let error = $state('');
  $effect(() => {
    get(`/apps/${appId}/sessions/${sessionId}`).then((r) => (s = r)).catch((e) => (error = e.message));
  });
</script>

<p><a href={back}>← Back</a></p>
{#if error}<div class="err">{error}</div>{:else if s}
  <div class="card">
    <h2>Session <span class="mono">{s.id}</span></h2>
    <div class="muted">{flag(s.countryCode)} {country(s.countryCode)}{s.regionName ? `, ${s.regionName}` : ''} · {s.osName} {s.osVersion} {s.deviceModel} · v{s.appVersion || '?'} · {s.eventsCount} events · {duration(s.durationSeconds)}</div>
    <table style="margin-top: 10px">
      <thead><tr><th>Time</th><th>Event</th><th>Properties</th></tr></thead>
      <tbody>
        {#each s.events as e}
          <tr><td class="small muted" style="white-space: nowrap">{dateTime(e.ts)}</td><td>{e.name}</td><td class="mono">{Object.entries({ ...e.stringProps, ...e.numericProps }).map(([k, v]) => `${k}=${v}`).join('  ')}</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
{:else}<div class="muted">Loading…</div>{/if}
