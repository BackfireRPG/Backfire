<script lang="ts">
  import Credits from '../components/Credits.svelte';
  import type { ServerStatus } from '@backfire/protocol';
  import { api } from '../lib/api';
  import { t } from '../lib/text';

  let { status, onDone }: { status: ServerStatus; onDone: (s: ServerStatus) => void } = $props();
  let password = $state('');
  let error = $state('');
  let busy = $state(false);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = '';
    try {
      onDone(await api.login(password));
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<header class="topbar"><span class="logo"><span>BACKFIRE</span></span></header>
<main class="page">
  <form class="card box" onsubmit={submit}>
    <h1>{t('Host sign-in')}</h1>
    <label class="field"><span>{status.hostName ? t('Password for {name}', { name: status.hostName }) : t('Password')}</span><input type="password" bind:value={password} autocomplete="current-password" /></label>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <button class="btn primary" type="submit" disabled={busy || !password}><span>{t('Sign in')}</span></button>
  </form>
</main>
<Credits />

<style>
  .box { max-width: 460px; margin: 40px auto 0; padding: 26px 28px 30px; display: flex; flex-direction: column; gap: 16px; align-items: stretch; }
  h1 { font-size: 40px; }
  .box .btn { align-self: flex-start; }
</style>
