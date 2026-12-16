<script lang="ts">
  // Picks the page from the address: the host's pages at /, /import, /playsets/new and /playsets/<id>, a table
  // at /t/<id>, and the table's invite link at /t/<id>/j/<token> (the token is kept, then hidden
  // from the address bar). The playset pages load on demand, so players never download pdf.js.
  import type { ServerStatus } from '@backfire/protocol';
  import { api } from './lib/api';
  import { t } from './lib/text';
  import { invites } from './lib/connection.svelte';
  import FirstRun from './pages/FirstRun.svelte';
  import SignIn from './pages/SignIn.svelte';
  import Host from './pages/Host.svelte';
  import Room from './pages/Room.svelte';

  let path = $state(location.pathname);
  let status = $state<ServerStatus | null>(null);
  let failed = $state('');

  const join = path.match(/^\/t\/([a-z0-9]+)\/j\/([A-Za-z0-9_-]+)$/);
  if (join) {
    invites.set(join[1], join[2]);
    history.replaceState(null, '', `/t/${join[1]}`);
    path = `/t/${join[1]}`;
  }
  const table = $derived(path.match(/^\/t\/([a-z0-9]+)$/)?.[1]);
  const asHost = new URLSearchParams(location.search).has('host');
  const creating = $derived(path === '/playsets/new');
  const playset = $derived(creating ? undefined : path.match(/^\/playsets\/([a-z0-9-]+)$/)?.[1]);
  const importing = $derived(path === '/import');

  async function refresh() {
    try {
      status = await api.status();
      failed = '';
    } catch {
      failed = t('Can’t reach the server.');
    }
  }
  refresh();

  window.addEventListener('popstate', () => (path = location.pathname));
</script>

{#if failed}
  <main class="page"><p class="error">{failed}</p></main>
{:else if !status}
  <main class="page"><p class="mono">{t('Loading…')}</p></main>
{:else if table}
  {#key table}
    <Room tableId={table} {asHost} />
  {/key}
{:else if !status.setUp}
  <FirstRun {status} onDone={(s) => (status = s)} />
{:else if !status.signedIn}
  <SignIn {status} onDone={(s) => (status = s)} />
{:else if importing}
  {#await import('./pages/Import.svelte') then m}<m.default />{/await}
{:else if creating}
  {#await import('./pages/PlaysetCreator.svelte') then m}<m.default newDeck={new URLSearchParams(location.search).get('deck') === 'engine' ? 'engine' : 'playset'} />{/await}
{:else if playset}
  {#await import('./pages/PlaysetEdit.svelte') then m}<m.default id={playset} />{/await}
{:else}
  <Host {status} onSignOut={refresh} />
{/if}
