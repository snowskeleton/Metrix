<script lang="ts">
  import { onMount } from 'svelte';
  import { get, patch, post } from '../lib/api';
  import { can, session } from '../lib/store.svelte';

  let users = $state<any[]>([]);
  let f = $state({ email: '', name: '', password: '', role: 'member' });
  let error = $state('');
  const canWrite = $derived(can('users:write'));
  const isOwner = $derived(session.me?.user.role === 'owner');
  const load = async () => (users = (await get('/users', { limit: 500 })).users);
  onMount(load);

  async function run(fn: () => Promise<unknown>) {
    error = '';
    try {
      await fn();
      await load();
    } catch (e: any) {
      error = e.message;
    }
  }
</script>

<h1>Users</h1>
<p class="muted small">Owner: everything. Admin: all apps, can manage member accounts. Member: only apps they are added to. App roles are set in each app's Settings.</p>
{#if error}<div class="err">{error}</div>{/if}
<div class="card">
  <table>
    <thead><tr><th>Email</th><th>Name</th><th>Role</th><th>Status</th><th></th></tr></thead>
    <tbody>
      {#each users as u (u.id)}
        <tr>
          <td>{u.email}</td><td>{u.name}</td>
          <td>
            {#if canWrite && isOwner && u.id !== session.me?.user.id}
              <select value={u.role} onchange={(e) => run(() => patch(`/users/${u.id}`, { role: e.currentTarget.value }))}>{#each ['owner', 'admin', 'member'] as r}<option>{r}</option>{/each}</select>
            {:else}{u.role}{/if}
          </td>
          <td>{#if u.disabled}<span class="pill bad">disabled</span>{:else}active{/if}</td>
          <td>{#if canWrite && u.id !== session.me?.user.id && (isOwner || u.role === 'member')}<button onclick={() => run(() => patch(`/users/${u.id}`, { disabled: !u.disabled }))}>{u.disabled ? 'Enable' : 'Disable'}</button>{/if}</td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>
{#if canWrite}
  <form class="card" style="margin-top: 14px; max-width: 460px" onsubmit={(e) => (e.preventDefault(), run(async () => (await post('/users', f), (f = { email: '', name: '', password: '', role: 'member' }))))}>
    <h2>Add user</h2>
    <label for="ue">Email</label><input id="ue" type="email" bind:value={f.email} required />
    <label for="un">Name</label><input id="un" type="text" bind:value={f.name} />
    <label for="up">Initial password (10+ characters)</label><input id="up" type="password" bind:value={f.password} required minlength="10" autocomplete="new-password" />
    <label for="ur">Role</label><select id="ur" bind:value={f.role}>{#each isOwner ? ['member', 'admin', 'owner'] : ['member'] as r}<option>{r}</option>{/each}</select>
    <p><button class="primary">Create user</button></p>
  </form>
{/if}
