<script lang="ts">
  import Credits from '../components/Credits.svelte';
  // The host's page: is HTTPS ready, the tables, and each table's invite link.
  import type { HostTable, PlaysetSummary, ServerStatus } from '@backfire/protocol';
  import { hasInternetAddress, shown } from '../lib/address';
  import { api, TONES } from '../lib/api';
  import { plural, t } from '../lib/text';

  let { status, onSignOut }: { status: ServerStatus; onSignOut: () => void } = $props();

  let tables = $state<HostTable[]>([]);
  let error = $state('');
  let copied = $state('');
  // Internet addresses stay hidden until asked for, in case this page is on a stream (lib/address.ts).
  let showAddress = $state(false);

  // New table form
  let tableName = $state('');
  let count = $state(4);

  async function load() {
    try {
      tables = await api.tables();
    } catch (err) {
      error = (err as Error).message;
    }
  }
  load();
  // Seats fill up and players come and go.
  $effect(() => {
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  });

  let playsets = $state<PlaysetSummary[]>([]);
  api.playsets().then((p) => (playsets = p)).catch(() => {});
  const sets = $derived(playsets.filter((p) => p.deck === 'playset'));
  const engines = $derived(playsets.filter((p) => p.deck === 'engine'));

  async function removePlayset(p: PlaysetSummary) {
    if (!confirm(t('Remove “{title}” and its card images from the server?', { title: p.title }))) return;
    await api.deletePlayset(p.id);
    playsets = playsets.filter((x) => x.id !== p.id);
  }

  const replace = (table: HostTable) => (tables = tables.map((x) => (x.id === table.id ? table : x)));

  async function create(e: SubmitEvent) {
    e.preventDefault();
    if (!tableName.trim()) return (error = t('Give the table a name.'));
    error = '';
    try {
      const table = await api.createTable({ name: tableName.trim(), players: count });
      tables = [table, ...tables];
      tableName = '';
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function copy(link: string, key: string) {
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      prompt(t('Copy this invite link:'), link);
    }
    copied = key;
    setTimeout(() => copied === key && (copied = ''), 1800);
  }

  async function newLink(table: HostTable) {
    if (!confirm(t('Make a new invite link? The old one stops working.'))) return;
    replace(await api.newLink(table.id));
  }

  async function free(table: HostTable, seatId: string, name: string) {
    if (!confirm(t('Free {name}’s seat?', { name }))) return;
    replace(await api.freeSeat(table.id, seatId));
  }

  async function remove(table: HostTable) {
    if (!confirm(t('Remove the table “{name}”? Its invite link stops working.', { name: table.name }))) return;
    await api.deleteTable(table.id);
    tables = tables.filter((x) => x.id !== table.id);
  }

  async function signOut() {
    await api.logout();
    onSignOut();
  }

  const https = $derived(status.https);
</script>

<header class="topbar">
  <span class="logo"><span>BACKFIRE</span></span>
  <div class="who">
    <span class="mono">{t('Host · {name}', { name: status.hostName ?? '' })}</span>
    <button class="btn small ghost" onclick={signOut}><span>{t('Sign out')}</span></button>
  </div>
</header>

<main class="page">
  <div aria-hidden="true" class="decor"><div class="blinds warm"></div><div class="blinds cool"></div></div>
  {#if https}
    <section class="card server">
      <div>
        <span class="mono">{t('Players connect to')}</span>
        <p class="url">{shown(https.publicUrl, showAddress)}</p>
        {#if hasInternetAddress(https.publicUrl)}<button class="link" aria-pressed={showAddress} onclick={() => (showAddress = !showAddress)}>{showAddress ? t('Hide address') : t('Show address')}</button>{/if}
        {#if https.homeUrl}<p class="note">{t('Home network: {url}', { url: https.homeUrl })}</p>{/if}
      </div>
      <div class="state">
        {#if https.state === 'ready'}<span class="chip ok">{t('Certificate ready')}</span>
        {:else if https.state === 'pending'}<span class="chip wait">{t('Getting certificate…')}</span>
        {:else}<span class="chip bad">{t('Certificate problem')}</span>{/if}
        <span class="mono">{https.mode === 'duckdns' ? 'DuckDNS + Let’s Encrypt' : https.mode === 'custom' ? t('Your certificate') : t('Self-signed')}</span>
      </div>
      {#if https.detail}<p class="note detail">{https.detail}</p>{/if}
    </section>
  {/if}

  {#if error}<p class="error" role="alert">{error}</p>{/if}

  <div class="cols">
    <section class="tables" aria-label={t('Tables')}>
      <h1>{t('Your tables')}</h1>
      {#if !tables.length}<p class="note">{t('No tables yet.')}</p>{/if}
      {#each tables as table (table.id)}
        <article class="card table">
          <header>
            <h2>{table.name}</h2>
            <div class="tools">
              <a class="btn small blue" href={`/t/${table.id}?host`}><span>{t('Open table →')}</span></a>
              <button class="btn small" onclick={() => remove(table)}><span>{t('Remove')}</span></button>
            </div>
          </header>
          <div class="invite">
            <span class="mono">{t('Invite link')}</span>
            <div class="linkrow">
              <input class="link-text" readonly value={shown(table.invite, showAddress)} aria-label={t('Invite link')} onfocus={(e) => e.currentTarget.select()} />
              <button class="btn small blue" onclick={() => copy(table.invite, table.id)}><span>{copied === table.id ? t('Copied ✓') : t('Copy')}</span></button>
              <button class="link" onclick={() => newLink(table)}>{t('New link')}</button>
            </div>
            {#if table.homeInvite}
              <span class="mono">{t('Home network')}</span>
              <div class="linkrow">
                <input class="link-text" readonly value={table.homeInvite} aria-label={t('Home-network invite link')} onfocus={(e) => e.currentTarget.select()} />
                <button class="btn small" onclick={() => copy(table.homeInvite!, `${table.id}:home`)}><span>{copied === `${table.id}:home` ? t('Copied ✓') : t('Copy')}</span></button>
              </div>
            {/if}
          </div>
          <ol class="seats">
            {#each table.seats as s (s.id)}
              <li>
                <span class="pos" style={`background:${TONES[s.position % TONES.length]}`}>{s.position + 1}</span>
                <span class="name" class:open={!s.taken}>{s.taken ? s.name : t('Open seat')}</span>
                {#if s.taken}<span class="chip {s.online ? 'ok' : 'off'}">{s.online ? t('At the table') : t('Away')}</span>{/if}
                {#if s.isHost}
                  <span class="mono you">{t('Host · you')}</span>
                {:else if s.taken}
                  <button class="link" onclick={() => free(table, s.id, s.name)}>{t('Free seat')}</button>
                {/if}
              </li>
            {/each}
          </ol>
        </article>
      {/each}
    </section>

    <form class="card new" onsubmit={create}>
      <h2>{t('New table')}</h2>
      <label class="field"><span>{t('Table name')}</span><input bind:value={tableName} placeholder={t('Friday night')} maxlength="60" /></label>
      <div class="field">
        <span>{t('Players, you included')}</span>
        <div class="count">{#each [3, 4, 5, 6] as k}<button type="button" class:on={count === k} aria-pressed={count === k} onclick={() => (count = k)}>{k}</button>{/each}</div>
      </div>
      <button class="btn primary" type="submit"><span>{t('Create table')}</span></button>
    </form>
  </div>
  <section class="playsets" aria-labelledby="ps-h">
    <div class="ps-head">
      <h1 id="ps-h">{t('Playsets')}</h1>
      <div class="ps-actions">
        <a class="btn primary" href="/import"><span>{t('Import a PDF')}</span></a>
        <a class="btn" href="/playsets/new"><span>{t('Create a playset')}</span></a>
        <a class="btn" href="/playsets/new?deck=engine"><span>{t('Create an Engine deck')}</span></a>
      </div>
    </div>
    {#if !engines.length}
      <p class="card hint">{t('No Engine deck yet: Outcomes are plain positive and negative markers.')}</p>
    {/if}
    <div class="ps-grid">
      {#each [...sets, ...engines] as p (p.id)}
        <article class="card ps">
          {#if p.cover}<img src={p.base + p.cover} alt="" loading="lazy" />{/if}
          <div class="ps-body">
            <span class="mono">{p.deck === 'engine' ? t('Engine deck') : t('Playset')}{p.typed ? ` · ${t('Typed')}` : ` · ${p.lang.toUpperCase()}`}</span>
            <h2>{p.title}</h2>
            <p class="counts">
              {#if p.deck === 'engine'}
                {plural(p.counts.outcome ?? 0, ['{n} Outcome', '{n} Outcomes'])} · {plural(p.counts.aftermath ?? 0, ['{n} Aftermath', '{n} Aftermath'])}
              {:else}
                {plural((p.counts.relationship ?? 0) + (p.counts.need ?? 0) + (p.counts.object ?? 0) + (p.counts.location ?? 0), ['{n} card', '{n} cards'])}{p.names ? ` · ${plural(p.names, ['{n} name', '{n} names'])}` : ''}
              {/if}
            </p>
            <div class="ps-tools">
              <a class="btn small blue" href={`/playsets/${p.id}`}><span>{p.typed ? t('Edit cards') : t('Check cards')}</span></a>
              <button class="link" onclick={() => removePlayset(p)}>{t('Remove')}</button>
            </div>
          </div>
        </article>
      {/each}
    </div>
  </section>
</main>
<Credits />

<style>
  .who { display: flex; align-items: center; gap: 16px; }
  .who .mono { color: var(--amber); }
  main.page { position: relative; }
  .blinds.warm { left: -12%; top: 120px; width: 70%; height: 520px; transform: rotate(-11deg); }
  .blinds.cool { right: -10%; top: 40%; width: 46%; height: 420px; transform: rotate(9deg); }
  .server { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; padding: 16px 22px; margin-bottom: 28px; }
  .url { font-weight: 700; font-size: 26px; word-break: break-all; }
  .state { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
  .detail { flex-basis: 100%; }
  .cols { display: flex; flex-wrap: wrap; gap: 32px; align-items: flex-start; }
  .tables { flex: 1 1 560px; display: flex; flex-direction: column; gap: 20px; }
  .tables h1 { font-size: 40px; }
  .table { padding: 16px 20px 18px; }
  .table header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
  .table h2 { font-size: 28px; }
  .tools { display: flex; gap: 12px; }
  .invite { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; padding: 10px 12px 12px; background: var(--cream); border: 3px solid var(--ink); }
  .linkrow { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .link-text { flex: 1 1 260px; min-width: 0; height: 36px; border: 2px solid var(--ink); padding: 0 8px; font-family: var(--mono); font-size: 13px; background: var(--paper); color: var(--ink); }
  .seats { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .seats li { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; min-height: 38px; }
  .pos { display: inline-grid; place-items: center; width: 34px; height: 34px; border: 3px solid var(--ink); font-weight: 700; }
  .name { flex: 1 1 140px; font-size: 20px; font-weight: 500; }
  .name.open { opacity: 0.5; font-style: italic; }
  .you { min-width: 90px; text-align: right; }
  .link { background: none; border: 0; color: var(--cobalt); text-decoration: underline; cursor: pointer; font-size: 15px; padding: 0 4px; }
  .new { flex: 0 1 340px; padding: 20px 22px 24px; display: flex; flex-direction: column; gap: 14px; }
  .new h2 { font-size: 30px; }
  .new .btn { align-self: flex-start; margin-top: 4px; }
  .count { display: flex; }
  .count button { width: 52px; height: 46px; border: 3px solid var(--ink); margin-right: -3px; background: var(--paper); font-weight: 700; font-size: 20px; cursor: pointer; }
  .count button.on { background: var(--amber); }
  .playsets { margin-top: 48px; display: flex; flex-direction: column; gap: 16px; }
  .ps-head { display: flex; flex-wrap: wrap; align-items: center; gap: 16px 28px; }
  .ps-head h1 { font-size: 40px; }
  .hint { padding: 12px 16px; max-width: 760px; font-size: 16px; }
  .ps-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 24px; }
  .ps { display: flex; flex-direction: column; }
  .ps img { width: 100%; display: block; border-bottom: 3px solid var(--ink); max-height: 200px; object-fit: cover; object-position: top; }
  .ps-body { padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 6px; }
  .ps-body h2 { font-size: 24px; }
  .counts { font-size: 16px; }
  .ps-tools { display: flex; align-items: center; gap: 12px; margin-top: 6px; }
</style>
