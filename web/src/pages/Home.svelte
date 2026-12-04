<script lang="ts">
  import { post } from '../lib/api';
  import { go } from '../lib/router.svelte';
  import { can, refreshSession, session } from '../lib/store.svelte';

  let name = $state('');
  let error = $state('');

  async function create(e: Event) {
    e.preventDefault();
    error = '';
    try {
      const a = await post('/apps', { name });
      await refreshSession();
      go(`/apps/${a.id}/instructions`);
    } catch (err: any) {
      error = err.message;
    }
  }
</script>

<h1>Apps</h1>
<div class="grid g4">
  {#each session.apps as a (a.id)}
    <a class="card" href={`#/apps/${a.id}/dashboard`} style="color: inherit">
      <h2>{a.name}</h2>
      <div class="mono muted">{a.appKey}</div>
      <div class="small" style="margin-top: 8px">{a.hasEvents ? 'Receiving events' : 'No events yet'} · <span class="pill">{a.role}</span></div>
    </a>
  {/each}
  {#if !session.apps.length}<div class="empty card">No apps yet.</div>{/if}
</div>
{#if can('apps:create')}
  <form class="card" style="margin-top: 16px; max-width: 420px" onsubmit={create}>
    <h2>New app</h2>
    <input type="text" bind:value={name} placeholder="App name" required maxlength="80" />
    {#if error}<div class="err">{error}</div>{/if}
    <p><button class="primary">Create app</button></p>
  </form>
{/if}
