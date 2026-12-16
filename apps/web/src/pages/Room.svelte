<script lang="ts">
  import Credits from '../components/Credits.svelte';
  // A table. A player who came by the invite link first picks an open seat and gives their
  // name; after that (and on every later visit) they see the game from their seat.
  import { onDestroy } from 'svelte';
  import Table from '../components/table/Table.svelte';
  import { TONES } from '../lib/api';
  import { t } from '../lib/text';
  import { TableConnection } from '../lib/connection.svelte';

  let { tableId, asHost }: { tableId: string; asHost: boolean } = $props();
  const conn = new TableConnection(tableId, asHost);
  onDestroy(() => conn.close());

  let name = $state(localStorage.getItem('fiasco:name') ?? '');
  const me = $derived(conn.seats.find((s) => s.id === conn.you?.seatId));
  const open = $derived(conn.seats.filter((s) => !s.taken).length);

  function sit(seatId: string) {
    const n = name.trim();
    if (!n) return;
    localStorage.setItem('fiasco:name', n);
    conn.claim(seatId, n);
  }
</script>

{#if conn.state === 'retrying'}
  <div class="banner" role="status"><span>{conn.retryIn ? t('Connection lost · retrying in {s}s', { s: conn.retryIn }) : t('Connection lost · retrying…')}</span></div>
{/if}

{#if conn.you && conn.game && conn.state !== 'denied'}
  <Table {conn} />
{:else}
<header class="topbar">
  <span class="logo"><span>BACKFIRE</span></span>
  {#if conn.you?.isHost}<a class="btn small ghost" href="/"><span>{t('← Host page')}</span></a>{/if}
</header>

<main class="page">
  {#if conn.state === 'denied'}
    <section class="card msg">
      <h1>{t('Can’t join')}</h1>
      <p>{conn.message || t('This invite link no longer works. Ask the host for the current one.')}</p>
    </section>
  {:else if !conn.tableName}
    <p class="mono">{t('Connecting…')}</p>
  {:else}
    <h1 class="title">{conn.tableName}</h1>
    {#if conn.you}
      <p class="lede">{#each (conn.you.isHost ? t('You’re seated as {name}, the host.') : t('You’re seated as {name}.')).split('{name}') as part, i}{#if i}<b>{me?.name}</b>{/if}{part}{/each}</p>
    {:else}
      {#if !open}<p class="lede">{t('Every seat is taken. Ask the host to free one.')}</p>{/if}
      {#if open}
        <label class="field name"><span>{t('Your name')}</span><input bind:value={name} maxlength="40" autocomplete="nickname" placeholder={t('What the table calls you')} /></label>
      {/if}
    {/if}
    {#if conn.message && conn.state === 'open'}<p class="error" role="alert">{conn.message}</p>{/if}

    <ol class="seats" aria-label={t('Seats')}>
      {#each conn.seats as s (s.id)}
        <li class="seat" style={`--tone:${TONES[s.position % TONES.length]}`} class:me={s.id === conn.you?.seatId} class:free={!s.taken}>
          <div class="cam">
            {#if s.taken}
              <svg viewBox="0 0 160 90" width="100%" height="100%" preserveAspectRatio="xMidYMax meet" aria-hidden="true"><circle cx="80" cy="44" r="17" fill="var(--tone)" opacity={s.online ? 0.8 : 0.25}></circle><path d="M44 92c4-22 20-30 36-30s32 8 36 30z" fill="var(--tone)" opacity={s.online ? 0.65 : 0.2}></path></svg>
              <span class="who">{s.name.toUpperCase()}</span>
              <span class="chip {s.online ? 'ok' : 'off'} state">{s.online ? t('Here') : t('Away')}</span>
            {:else if !conn.you}
              <button class="btn primary sit" disabled={!name.trim() || conn.claiming} onclick={() => sit(s.id)}><span>{t('Sit here')}</span></button>
            {:else}
              <span class="empty mono">{t('Open seat')}</span>
            {/if}
          </div>
          <div class="under">{t('Seat {n}{tags}', { n: s.position + 1, tags: (s.isHost ? ` · ${t('host')}` : '') + (s.id === conn.you?.seatId ? ` · ${t('you')}` : '') })}</div>
        </li>
      {/each}
    </ol>
  {/if}
</main>
<Credits />
{/if}

<style>
  .title { font-size: 56px; margin-top: 8px; }
  .lede { font-size: 19px; margin: 10px 0 20px; }
  .name { max-width: 360px; margin-bottom: 24px; }
  .error { margin-bottom: 20px; max-width: 560px; }
  .msg { max-width: 560px; padding: 24px 28px; display: flex; flex-direction: column; gap: 12px; }
  .msg h1 { font-size: 40px; }
  .seats { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 24px; }
  /* The same dark tiles as the table: each casts a shadow in its seat's colour. */
  .seat { background: var(--panel); color: var(--paper); border: 3px solid var(--paper); box-shadow: 8px 8px 0 var(--tone); }
  .seat.free { box-shadow: 8px 8px 0 var(--deep); }
  .seat.me { outline: 3px dashed var(--amber); outline-offset: 6px; }
  .cam { position: relative; aspect-ratio: 16 / 9; background: #0d0b1f; border-bottom: 3px solid var(--paper); overflow: hidden; display: grid; place-items: center; }
  .cam svg { position: absolute; inset: 0; }
  .seat.free .cam { background: repeating-linear-gradient(-45deg, #1a1636 0 12px, #0d0b1f 12px 24px); }
  .empty { color: var(--muted); }
  .who { position: absolute; left: 0; top: 0; font-family: var(--mono); font-size: 13px; padding: 3px 9px; background: var(--paper); color: var(--ink); }
  .state { position: absolute; right: 6px; bottom: 6px; }
  .under { padding: 8px 12px 10px; font-weight: 700; font-size: 22px; text-transform: uppercase; }
</style>
