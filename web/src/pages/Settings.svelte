<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { del, get, patch, post, put } from '../lib/api';
  import { go } from '../lib/router.svelte';
  import { can, refreshSession } from '../lib/store.svelte';

  let { app }: { app: { id: string; name: string; appKey: string } } = $props();
  let name = $state(untrack(() => app.name));
  let members = $state<any[]>([]);
  let email = $state('');
  let role = $state('viewer');
  let msg = $state('');
  let error = $state('');
  let confirmName = $state('');

  const loadMembers = async () => {
    if (can('members:read', app.id)) members = (await get(`/apps/${app.id}/members`)).members;
  };
  onMount(loadMembers);

  async function run(fn: () => Promise<unknown>, ok = 'Saved') {
    error = msg = '';
    try {
      await fn();
      msg = ok;
    } catch (e: any) {
      error = e.message;
    }
  }
</script>

<h1>Settings · {app.name}</h1>
{#if error}<div class="err">{error}</div>{/if}{#if msg}<div class="ok">{msg}</div>{/if}

<div class="card">
  <h2>General</h2>
  <label for="nm">Name</label>
  <div class="row"><input id="nm" type="text" bind:value={name} class="grow" disabled={!can('app:update', app.id)} />
    <button disabled={!can('app:update', app.id) || name === app.name} onclick={() => run(async () => (await patch(`/apps/${app.id}`, { name }), await refreshSession()))}>Rename</button></div>
  <label for="ak">App key</label>
  <div class="row"><input id="ak" type="text" readonly value={app.appKey} class="grow mono" />
    {#if can('app:delete', app.id)}<button class="danger" onclick={() => confirm('Rotating the key stops every installed SDK from reporting until it is updated. Continue?') && run(async () => (await post(`/apps/${app.id}/rotate-key`), await refreshSession()), 'Key rotated')}>Rotate</button>{/if}</div>
</div>

{#if can('members:read', app.id)}
  <div class="card" style="margin-top: 14px">
    <h2>Access</h2>
    <p class="muted small">Owners and admins can see every app. Everyone else needs a role here. Viewer reads data, editor also edits flags and exports, admin manages everything including members.</p>
    <table>
      <thead><tr><th>User</th><th>Role</th><th></th></tr></thead>
      <tbody>
        {#each members as m (m.userId)}
          <tr>
            <td>{m.email}{m.name ? ` (${m.name})` : ''}</td>
            <td><select value={m.role} disabled={!can('members:write', app.id)} onchange={(e) => run(async () => (await put(`/apps/${app.id}/members`, { email: m.email, role: e.currentTarget.value }), await loadMembers()))}>
              {#each ['viewer', 'editor', 'admin'] as r}<option>{r}</option>{/each}</select></td>
            <td>{#if can('members:write', app.id)}<button onclick={() => run(async () => (await del(`/apps/${app.id}/members/${m.userId}`), await loadMembers()), 'Removed')}>Remove</button>{/if}</td>
          </tr>
        {:else}<tr><td colspan="3" class="muted">Nobody else has access.</td></tr>{/each}
      </tbody>
    </table>
    {#if can('members:write', app.id)}
      <div class="row" style="margin-top: 10px"><input type="email" class="grow" placeholder="user@example.com (must already have an account)" bind:value={email} />
        <select bind:value={role} style="width: auto">{#each ['viewer', 'editor', 'admin'] as r}<option>{r}</option>{/each}</select>
        <button class="primary" onclick={() => run(async () => (await put(`/apps/${app.id}/members`, { email, role }), (email = ''), await loadMembers()), 'Added')}>Add</button></div>
    {/if}
  </div>
{/if}

{#if can('app:delete', app.id)}
  <div class="card" style="margin-top: 14px; border-color: var(--bad)">
    <h2 class="bad">Danger zone</h2>
    <p class="muted">Deletes the app and every event, session and error. Type the app name to confirm.</p>
    <div class="row"><input type="text" bind:value={confirmName} placeholder={app.name} class="grow" />
      <button class="danger" disabled={confirmName !== app.name} onclick={() => run(async () => (await del(`/apps/${app.id}`, { confirm: 'true' }), await refreshSession(), go('/')))}>Delete app</button></div>
  </div>
{/if}
