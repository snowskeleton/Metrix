<script lang="ts">
  import { post } from '../lib/api';
  import { session } from '../lib/store.svelte';

  let current = $state('');
  let next = $state('');
  let error = $state('');
  let done = $state(false);

  async function change(e: Event) {
    e.preventDefault();
    error = '';
    done = false;
    try {
      await post('/me/password', { currentPassword: current, newPassword: next });
      // That ended every session, this one included.
      await post('/auth/login', { email: session.me!.user.email, password: next });
      current = next = '';
      done = true;
    } catch (err: any) {
      error = err.message;
    }
  }
</script>

<h1>Change password</h1>
<p class="muted">This signs you out everywhere else, including the mobile app. Do it if you lose a device. API tokens keep working; revoke those under API tokens.</p>
<form class="card" style="max-width: 460px" onsubmit={change}>
  <label for="pc">Current password</label><input id="pc" type="password" bind:value={current} required autocomplete="current-password" />
  <label for="pn">New password (10+ characters)</label><input id="pn" type="password" bind:value={next} required minlength="10" autocomplete="new-password" />
  {#if error}<div class="err">{error}</div>{/if}
  {#if done}<p>Password changed. Your other devices are signed out.</p>{/if}
  <p><button class="primary">Change password</button></p>
</form>
