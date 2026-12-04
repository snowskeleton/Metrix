<script lang="ts">
  import { onMount } from 'svelte';
  import { get } from '../lib/api';
  import { dateTime } from '../lib/format';

  let entries = $state<any[]>([]);
  let error = $state('');
  onMount(() => get('/audit', { limit: 200 }).then((r) => (entries = r.entries)).catch((e) => (error = e.message)));
</script>

<h1>Audit log</h1>
<p class="muted">Every change made through the UI or the API. Secrets are never recorded.</p>
{#if error}<div class="err">{error}</div>{/if}
<div class="card">
  <table>
    <thead><tr><th>When</th><th>Action</th><th>Target</th><th>Actor</th><th>Detail</th></tr></thead>
    <tbody>
      {#each entries as e (e.id)}
        <tr><td class="small muted" style="white-space: nowrap">{dateTime(e.ts)}</td><td>{e.action}</td><td class="mono">{e.target}</td>
          <td class="small">{e.tokenId ? `token ${e.tokenId}` : e.userId ? 'browser session' : ''}</td><td class="mono">{e.detail}</td></tr>
      {/each}
    </tbody>
  </table>
</div>
