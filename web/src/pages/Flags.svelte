<script lang="ts">
  import { onMount } from 'svelte';
  import { del, get, put } from '../lib/api';
  import { ago } from '../lib/format';
  import { can } from '../lib/store.svelte';

  let { app }: { app: { id: string; name: string } } = $props();
  let flags = $state<any[]>([]);
  let key = $state('');
  let value = $state('');
  let error = $state('');
  const canWrite = $derived(can('flags:write', app.id));

  const load = async () => (flags = (await get(`/apps/${app.id}/flags`)).flags);
  onMount(load);

  async function save(k: string, v: string) {
    error = '';
    try {
      await put(`/apps/${app.id}/flags/${encodeURIComponent(k)}`, { value: v });
      key = value = '';
      await load();
    } catch (e: any) {
      error = e.message;
    }
  }
  async function remove(k: string) {
    if (!confirm(`Delete flag "${k}"?`)) return;
    await del(`/apps/${app.id}/flags/${encodeURIComponent(k)}`);
    await load();
  }
</script>

<h1>Feature flags · {app.name}</h1>
<p class="muted">SDKs read these from <span class="mono">/api/v0/feature-flags</span> using the app key. Values are strings.</p>
<div class="card">
  {#if !flags.length}<div class="muted">No flags yet.</div>{:else}
    <table>
      <thead><tr><th>Key</th><th>Value</th><th>Updated</th><th></th></tr></thead>
      <tbody>
        {#each flags as f (f.key)}
          <tr>
            <td class="mono">{f.key}</td>
            <td>{#if canWrite}<input type="text" value={f.value} onchange={(e) => save(f.key, e.currentTarget.value)} />{:else}{f.value}{/if}</td>
            <td class="muted small">{ago(f.updatedAt)}</td>
            <td>{#if canWrite}<button class="danger" onclick={() => remove(f.key)}>Delete</button>{/if}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</div>
{#if canWrite}
  <form class="card" style="margin-top: 14px" onsubmit={(e) => (e.preventDefault(), save(key, value))}>
    <h2>Add flag</h2>
    <div class="row"><input type="text" class="grow" placeholder="key" bind:value={key} required /><input type="text" class="grow" placeholder="value" bind:value required /><button class="primary">Save</button></div>
    {#if error}<div class="err">{error}</div>{/if}
  </form>
{/if}
