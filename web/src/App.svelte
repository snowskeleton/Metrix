<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, unauthorizedEvent } from './lib/api';
  import { go, parse, route } from './lib/router.svelte';
  import { can, refreshSession, session } from './lib/store.svelte';
  import Login from './pages/Login.svelte';
  import Home from './pages/Home.svelte';
  import Dashboard from './pages/Dashboard.svelte';
  import Live from './pages/Live.svelte';
  import Sessions from './pages/Sessions.svelte';
  import Errors from './pages/Errors.svelte';
  import Flags from './pages/Flags.svelte';
  import Settings from './pages/Settings.svelte';
  import Instructions from './pages/Instructions.svelte';
  import Users from './pages/Users.svelte';
  import Tokens from './pages/Tokens.svelte';
  import Audit from './pages/Audit.svelte';
  import Password from './pages/Password.svelte';

  onMount(() => {
    refreshSession();
    const h = () => ((session.me = null), (session.ready = true));
    window.addEventListener(unauthorizedEvent, h);
    return () => window.removeEventListener(unauthorizedEvent, h);
  });

  const r = $derived(parse(route.path));
  const appId = $derived(r.appId);
  const app = $derived(session.apps.find((a) => a.id === appId));
  const appPages = [
    ['dashboard', 'Dashboard'], ['live', 'Live'], ['sessions', 'Sessions'], ['errors', 'Errors'], ['flags', 'Feature flags'], ['instructions', 'Setup'], ['settings', 'Settings'],
  ];

  async function logout() {
    await post('/auth/logout');
    session.me = null;
    go('/');
  }
</script>

{#if !session.ready}
  <div class="center muted">Loading…</div>
{:else if !session.me}
  <Login onDone={refreshSession} />
{:else}
  <div class="shell">
    <nav class="side">
      <div class="brand">📈 Metrix</div>
      <a href="#/" class:on={r.page === 'home' && !appId}>All apps</a>
      {#if session.apps.length}
        <div class="sec">Apps</div>
        {#each session.apps as a (a.id)}
          <a href={`#/apps/${a.id}/dashboard`} class:on={appId === a.id}>{a.name}</a>
          {#if appId === a.id}
            {#each appPages as [p, label]}
              <a href={`#/apps/${a.id}/${p}`} class:on={r.page === p} style="margin-left: 12px; font-size: 13px">{label}</a>
            {/each}
          {/if}
        {/each}
      {/if}
      <div class="sec">Account</div>
      <a href="#/tokens" class:on={r.page === 'tokens'}>API tokens</a>
      {#if can('users:read')}<a href="#/users" class:on={r.page === 'users'}>Users</a>{/if}
      {#if can('audit:read')}<a href="#/audit" class:on={r.page === 'audit'}>Audit log</a>{/if}
      <a href="#/password" class:on={r.page === 'password'}>Change password</a>
      <div class="foot">
        {session.me.user.email}<br />{session.me.user.role}
        · <button class="link" onclick={logout}>Log out</button><br />
        <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">OpenAPI</a> · <a href="/llms.txt" target="_blank" rel="noreferrer">Agent guide</a>
      </div>
    </nav>
    <main>
      {#if appId && !app}
        <div class="empty">App not found, or you don't have access.</div>
      {:else if appId && app}
        {#key appId + r.page + (r.arg ?? '')}
          {#if r.page === 'dashboard'}<Dashboard {app} />
          {:else if r.page === 'live'}<Live {app} sessionId={r.arg} />
          {:else if r.page === 'sessions'}<Sessions {app} sessionId={r.arg} />
          {:else if r.page === 'errors'}<Errors {app} errorId={r.arg} />
          {:else if r.page === 'flags'}<Flags {app} />
          {:else if r.page === 'instructions'}<Instructions {app} />
          {:else if r.page === 'settings'}<Settings {app} />
          {:else}<Dashboard {app} />{/if}
        {/key}
      {:else if r.page === 'tokens'}<Tokens />
      {:else if r.page === 'users'}<Users />
      {:else if r.page === 'audit'}<Audit />
      {:else if r.page === 'password'}<Password />
      {:else}<Home />{/if}
    </main>
  </div>
{/if}
