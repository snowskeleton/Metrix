<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post } from '../lib/api';

  let { onDone }: { onDone: () => void } = $props();
  let needsSetup = $state(false);
  let email = $state('');
  let password = $state('');
  let name = $state('');
  let bootstrap = $state('');
  let error = $state('');
  let busy = $state(false);

  onMount(async () => {
    needsSetup = (await get('/setup')).needsSetup;
  });

  async function submit(e: Event) {
    e.preventDefault();
    busy = true;
    error = '';
    try {
      if (needsSetup) await post('/setup', { bootstrapToken: bootstrap, email, name, password });
      else await post('/auth/login', { email, password });
      onDone();
    } catch (err: any) {
      error = err.message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="center card">
  <h1>📈 Metrix</h1>
  <form onsubmit={submit}>
    {#if needsSetup}
      <p class="muted">First run: create the owner account. You need the BOOTSTRAP_TOKEN secret set on this Worker.</p>
      <label for="b">Bootstrap token</label><input id="b" type="password" bind:value={bootstrap} required />
      <label for="n">Name</label><input id="n" type="text" bind:value={name} />
    {/if}
    <label for="e">Email</label><input id="e" type="email" bind:value={email} required autocomplete="username" />
    <label for="p">Password{needsSetup ? ' (10+ characters)' : ''}</label><input id="p" type="password" bind:value={password} required minlength={needsSetup ? 10 : 1} autocomplete={needsSetup ? 'new-password' : 'current-password'} />
    {#if error}<div class="err">{error}</div>{/if}
    <p><button class="primary" disabled={busy}>{needsSetup ? 'Create owner' : 'Log in'}</button></p>
  </form>
</div>
