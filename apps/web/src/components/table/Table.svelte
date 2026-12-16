<script lang="ts">
  // The game table (Immersive): players and the tiles each pair of neighbours shares go round a
  // board track; the scene and the Outcome pool sit in the middle (5–6 players) or below it.
  // Under the board: turn order, your hand, your Outcomes and the Tilt.
  // Two players may share this computer: then both hands and both sets of Outcomes show here.
  import type { Action, Polarity } from '@backfire/protocol';
  import { aftermathFor, outcomeTotals, tiltMarks, trackLayout, type PairCell, type SeatCell } from '@backfire/table';
  import type { TableConnection } from '../../lib/connection.svelte';
  import { cardName, nameIdeas, phaseName, PHASES, player, toneOf, type Names } from '../../lib/game';
  import { onDestroy, untrack } from 'svelte';
  import { feed, Video } from '../../lib/video.svelte';
  import Cameras from './Cameras.svelte';
  import { plural, t } from '../../lib/text';
  import CardFace from './CardFace.svelte';
  import HostTools from './HostTools.svelte';
  import SetupPanel from './SetupPanel.svelte';
  import Zoom from './Zoom.svelte';

  let { conn }: { conn: TableConnection } = $props();

  const view = $derived(conn.game!);
  const names: Names = $derived({ seats: conn.seats, view });
  const you = $derived(conn.you?.seatId ?? '');
  const isHost = $derived(Boolean(conn.you?.isHost));
  const n = $derived(view.order.length);
  const layout = $derived(trackLayout(n));
  /** The players at this computer: this browser's own, then a second one if someone sat down here too. */
  const mine = $derived(conn.you ? [conn.you.seatId, ...conn.you.also] : []);
  const shared = $derived(mine.length > 1);
  /** The two tiles a player shares with their neighbours. */
  const tilesOf = (seat: string) => {
    const i = view.order.indexOf(seat);
    return i < 0 ? [] : [i, (i - 1 + n) % n];
  };
  const myTiles = $derived(mine.flatMap(tilesOf));
  const openSeats = $derived(conn.seats.filter((s) => !s.taken));
  const totals = $derived(outcomeTotals(view));
  const marks = $derived(view.phase === 'tilt' ? tiltMarks(view) : { positive: [], negative: [] });
  const playsetRatio = $derived(view.decks.playset?.ratio ?? 0.71);
  const engineRatio = $derived(view.decks.engine?.ratio ?? 0.71);
  const cardsOnTiles = $derived(view.order.some((_, i) => view.zones[`pair:${i}`]?.length));
  const canSwap = $derived(isHost && view.phase === 'setup' && !cardsOnTiles);

  let zoom = $state<string | null>(null);
  let giving = $state<Polarity | null>(null);
  let swapPick = $state<string | null>(null);
  let tools = $state(false);
  let cams = $state(false);

  // Cameras: joined after the page opens and again after every reconnect.
  // One connection for the page's whole life (Room makes it), so one Video for it.
  const video = untrack(() => new Video(conn));
  $effect(() => {
    void conn.opened;
    untrack(() => {
      if (conn.state === 'open' && conn.you) void video.join();
    });
  });
  onDestroy(() => video.close());
  /** Whose character name is being typed (one of the players at this computer). */
  let naming = $state<string | null>(null);
  let adding = $state(false);
  let addSeat = $state('');
  let addName = $state('');
  let nameDraft = $state('');
  let dragging = $state<string | null>(null);
  let toast = $state('');

  const online = (seat: string) => conn.seats.find((s) => s.id === seat)?.online ?? false;
  const pad = (x: number) => String(x).padStart(2, '0');
  const signed = (x: number) => (x > 0 ? `+${x}` : x < 0 ? `−${-x}` : '0');

  async function act(action: Action, as?: string) {
    const r = await conn.act(action, as);
    if (!r.ok) toast = r.error ?? t('That didn’t work.');
    return r.ok;
  }
  $effect(() => {
    if (!toast) return;
    const timer = setTimeout(() => (toast = ''), 5000);
    return () => clearTimeout(timer);
  });

  function seatClick(seat: string) {
    if (giving) {
      const polarity = giving;
      giving = null;
      void act({ type: 'give', polarity, seat });
    } else if (canSwap) {
      if (!swapPick) swapPick = seat;
      else if (swapPick === seat) swapPick = null;
      else {
        const a = swapPick;
        swapPick = null;
        void act({ type: 'swapSeats', a, b: seat });
      }
    }
  }

  function drop(e: DragEvent, pair: number) {
    e.preventDefault();
    const card = dragging ?? e.dataTransfer?.getData('text/plain');
    dragging = null;
    // Played by whichever player at this computer holds it.
    const owner = mine.find((s) => view.zones[`hand:${s}`]?.some((r) => r.id === card)) ?? you;
    if (card) void act({ type: 'play', card, pair }, owner);
  }

  function startNaming(seat: string) {
    nameDraft = view.characters[seat] ?? '';
    naming = seat;
  }
  async function saveName(e: SubmitEvent) {
    e.preventDefault();
    if (naming && (await act({ type: 'character', seat: naming, name: nameDraft }, naming))) naming = null;
  }

  function addPlayer(e: SubmitEvent) {
    e.preventDefault();
    if (addSeat && addName.trim()) conn.claim(addSeat, addName.trim(), true);
  }
  // Seated: close the form.
  $effect(() => {
    if (conn.you?.also.length) adding = false;
  });
  $effect(() => {
    if (adding && !openSeats.some((s) => s.id === addSeat)) addSeat = openSeats[0]?.id ?? '';
  });

  function keys(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      giving = null;
      swapPick = null;
    }
  }

  // Tilt values (the numbers on Outcomes), and the totals and marks made from them, show only
  // during The Tilt and the Aftermath, when they count.
  const scoring = $derived(view.phase === 'tilt' || view.phase === 'aftermath');
  const sceneLine = $derived.by(() => {
    if (!view.sceneSeat) return phaseName(view.phase);
    const who = player(names, view.sceneSeat);
    return view.sceneMode === 'establish' ? t('{who} establishes', { who }) : view.sceneMode === 'resolve' ? t('{who} resolves', { who }) : who;
  });
</script>

<svelte:window onkeydown={keys} />

<header class="topbar">
  <div class="brand">
    <span class="logo"><span>BACKFIRE</span></span>
    {#if view.decks.playset}<span class="playset">{view.decks.playset.title}</span>{/if}
  </div>
  <div class="actions">
    {#if view.dealt}<button class="btn small pinkish" disabled={Boolean(view.letsNot)} onclick={() => act({ type: 'letsNot' })}><span>{t('Let’s not')}</span></button>{/if}
    <button class="btn small" class:primary={isHost && view.phase === 'setup'} class:ghost={!(isHost && view.phase === 'setup')} aria-expanded={cams} onclick={() => { cams = !cams; tools = false; }}><span>{isHost ? t('Cameras & invite') : video.local ? t('Camera') : t('Camera: off')}</span></button>
    {#if isHost}
      <button class="btn small blue" aria-expanded={tools} onclick={() => { tools = !tools; cams = false; }}><span>{t('Host tools')}</span></button>
      <a class="btn small ghost" href="/"><span>{t('← Host page')}</span></a>
    {/if}
  </div>
</header>

{#if view.letsNot}
  <div class="letsnot card" role="alert">
    <strong>{t('{by} said: Let’s not.', { by: player(names, view.letsNot.by) })}</strong>
    {#if isHost}
      <div class="row">
        {#if view.sceneStart > 0}<button class="btn primary" onclick={() => act({ type: 'undo', to: view.sceneStart }).then((ok) => ok && view.letsNot && act({ type: 'letsNotClear' }))}><span>{t('Back to scene start')}</span></button>{/if}
        <button class="btn" onclick={() => act({ type: 'letsNotClear' })}><span>{t('Carry on')}</span></button>
      </div>
    {/if}
  </div>
{/if}
{#if giving}
  <div class="banner" role="status"><span>{giving === 'positive' ? t('Click the player who gets the positive Outcome · Esc cancels') : t('Click the player who gets the negative Outcome · Esc cancels')}</span></div>
{/if}
{#if toast}
  <button class="banner bad" onclick={() => (toast = '')}><span>{toast}</span></button>
{/if}

<nav class="phases" aria-label={t('Phase')}>
  {#each PHASES as [p], i (p)}
    {#if i}<span aria-hidden="true" class="dash">—</span>{/if}
    {#if isHost}
      <button class="phase" class:now={view.phase === p} aria-current={view.phase === p ? 'step' : undefined} onclick={() => view.phase !== p && act({ type: 'phase', phase: p })}><span>{phaseName(p)}</span></button>
    {:else}
      <span class="phase" class:now={view.phase === p} aria-current={view.phase === p ? 'step' : undefined}><span>{phaseName(p)}</span></span>
    {/if}
  {/each}
</nav>

{#if isHost && view.phase === 'setup'}
  <div class="setup-wrap"><SetupPanel {conn} swapping={Boolean(swapPick)} /></div>
{:else if !view.dealt}
  <p class="waiting">{view.decks.playset ? t('The host is setting up the table with {playset}.', { playset: view.decks.playset.title }) : t('The host is setting up the table.')}</p>
{/if}
{#if !video.local && !video.busy && !cams && view.phase === 'setup'}
  <p class="cam-hint">
    {#if video.problem}<span>{video.problem}</span>{:else}<span>{t('Let the others see you:')}</span>{/if}
    <button class="btn small primary" onclick={() => video.cameraOn()}><span>{t('Turn camera on')}</span></button>
  </p>
{/if}

<div class="board-wrap">
  <div aria-hidden="true" class="decor"><div class="blinds warm"></div><div class="blinds cool"></div></div>
  <div class="board" style={`grid-template-columns: repeat(${layout.cols}, minmax(0, 240px))`}>
    {#each layout.cells as c (c.kind + (c.kind === 'seat' ? c.seat : c.pair))}
      {#if c.kind === 'seat'}{@render seatTile(view.order[c.seat], c)}{:else}{@render pairTile(c)}{/if}
    {/each}
    {#if layout.centre}
      <div class="middle" style={`grid-column: ${layout.centre.col[0]} / ${layout.centre.col[1]}; grid-row: ${layout.centre.row[0]} / ${layout.centre.row[1]}`}>{@render middle()}</div>
    {/if}
  </div>
</div>
{#if !layout.centre}<div class="strip">{@render middle()}</div>{/if}

{#if view.phase !== 'setup'}
  <div class="order" aria-label={t('Turn order')}>
    <span class="mono">{t('Turn order')}</span>
    {#each view.order as s, i (s)}
      {@const now = view.sceneSeat === s}
      {@const done = !now && view.sceneSeats.includes(s)}
      <span class="turn" class:now class:done>{i + 1} {player(names, s).toUpperCase()}{done ? ' ✓' : ''}</span>
    {/each}
  </div>
{/if}

{#if view.zones.tilt?.length || view.phase === 'tilt'}
  <section class="area" aria-labelledby="tilt-h">
    <div class="area-head"><h2 id="tilt-h">{t('The Tilt')}</h2></div>
    <div class="cards">
      {#each view.zones.tilt ?? [] as r (r.id)}
        <div class="artcard" style={`width:${engineRatio > 1 ? 150 : 210}px`}><CardFace info={r.id ? view.cards[r.id] : undefined} ratio={engineRatio} onclick={() => r.id && (zoom = r.id)} /></div>
      {:else}<p class="note">{t('No Tilt cards yet.')}</p>{/each}
    </div>
  </section>
{/if}

{#each mine as me (me)}
  {@const hand = view.zones[`hand:${me}`] ?? []}
  {@const outs = view.zones[`out:${me}`] ?? []}
  {@const who = player(names, me)}
  <section class="hand" aria-labelledby={`hand-h-${me}`}>
    <div class="hand-head">
      <h2 id={`hand-h-${me}`}>{shared ? t('{who}’s hand', { who }) : t('Your hand')}</h2>
      <svg class="arrow" aria-hidden="true" width="150" height="78" viewBox="0 0 250 130"><path d="M10 40 H170 V12 L238 65 L170 118 V90 H10 Z" fill="none" stroke="var(--pink)" stroke-width="7" stroke-linejoin="round"></path><path d="M24 52 H182 V38 L218 65 L182 92 V78 H24 Z" fill="none" stroke="var(--amber)" stroke-width="3" stroke-linejoin="round"></path></svg>
    </div>
    <div class="cards">
      {#each hand as r, k (r.id ?? `h${k}`)}
        <div class="artcard" draggable="true" role="listitem" style={`width:${playsetRatio > 1 ? 160 : 230}px`}
          ondragstart={(e) => { dragging = r.id; e.dataTransfer?.setData('text/plain', r.id ?? ''); }} ondragend={() => (dragging = null)}>
          <CardFace info={r.id ? view.cards[r.id] : undefined} ratio={playsetRatio} onclick={() => r.id && (zoom = r.id)} />
        </div>
      {:else}
        <p class="note">{view.dealt ? t('No cards left in this hand.') : t('No cards yet.')}</p>
      {/each}
    </div>
  </section>

  {#if view.decks.engine && outs.length}
    <section class="hand" aria-labelledby={`out-h-${me}`}>
      <div class="hand-head">
        <h2 id={`out-h-${me}`}>{shared ? t('{who}’s Outcomes', { who }) : t('Your Outcomes')}</h2>
      </div>
      <div class="cards">
        {#each outs as r, k (r.id ?? `h${k}`)}
          <div class="artcard outcome" class:down={!r.up} style={`width:${engineRatio > 1 ? 130 : 190}px`}>
            <CardFace info={r.id ? view.cards[r.id] : undefined} ratio={engineRatio} onclick={() => r.id && (zoom = r.id)} />
            <span class="mono">{r.up ? t('Face up') : t('Face down')}</span>
          </div>
        {/each}
      </div>
    </section>
  {/if}
{/each}

{#if openSeats.length && mine.length === 1}
  <section class="add" aria-labelledby="add-h">
    {#if adding}
      <form class="card add-form" onsubmit={addPlayer}>
        <h2 id="add-h">{t('Another player at this computer')}</h2>
        <p>{t('Both hands show on this screen.')}</p>
        <div class="row">
          <label class="field"><span>{t('Seat')}</span>
            <select bind:value={addSeat}>{#each openSeats as s (s.id)}<option value={s.id}>{t('Seat {n}', { n: s.position + 1 })}</option>{/each}</select>
          </label>
          <label class="field"><span>{t('Their name')}</span><input bind:value={addName} maxlength="40" required /></label>
          <button class="btn primary" disabled={conn.claiming || !addName.trim()}><span>{t('Sit down')}</span></button>
          <button type="button" class="btn" onclick={() => (adding = false)}><span>{t('Cancel')}</span></button>
        </div>
        {#if conn.message}<p class="bad" role="alert">{conn.message}</p>{/if}
      </form>
    {:else}
      <button class="link" onclick={() => { addName = ''; conn.message = ''; adding = true; }}>{t('Someone else playing at this computer?')}</button>
    {/if}
  </section>
{/if}

<Zoom {conn} {names} cardId={zoom} onclose={() => (zoom = null)} />
{#if tools && isHost}<HostTools {conn} {names} onclose={() => (tools = false)} />{/if}
{#if cams}<Cameras {conn} {video} {names} onclose={() => (cams = false)} />{/if}

{#snippet seatTile(seat: string, c: SeatCell)}
  {@const tot = totals[seat]}
  {@const isYou = mine.includes(seat)}
  {@const clickable = Boolean(giving) || canSwap}
  {@const after = view.zones[`after:${seat}`] ?? []}
  <div class="tile seat" style={`grid-column:${c.col};grid-row:${c.row};--tone:${toneOf(conn.seats, seat)}`} class:scene={view.sceneSeat === seat} class:you={isYou} class:picked={swapPick === seat}>
    <div class="cam">
      {#if (seat === you ? video.local : video.streams[seat])}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video class="feed" class:mirror={seat === you} use:feed={seat === you ? video.local : video.streams[seat]} autoplay playsinline muted></video>
      {:else}
      <svg viewBox="0 0 160 90" width="100%" height="100%" preserveAspectRatio="xMidYMax meet" aria-hidden="true"><circle cx="80" cy="44" r="17" fill="var(--tone)" opacity={online(seat) ? 0.8 : 0.25}></circle><path d="M44 92c4-22 20-30 36-30s32 8 36 30z" fill="var(--tone)" opacity={online(seat) ? 0.65 : 0.2}></path></svg>
      {/if}
      <span class="who">{player(names, seat).toUpperCase()}</span>
      {#if !online(seat)}<span class="chip off away">{t('Away')}</span>{/if}
      {#if view.decks.engine}<span class="counts" aria-label={t('Outcome cards')}><span class="p">+{tot.pos}</span><span class="m">−{tot.neg}</span></span>{/if}
      {#if clickable}
        <button class="pick" class:quiet={!giving && !swapPick} onclick={() => seatClick(seat)} aria-label={giving === 'positive' ? t('Give the positive Outcome to {who}', { who: player(names, seat) }) : giving === 'negative' ? t('Give the negative Outcome to {who}', { who: player(names, seat) }) : t('Swap {who}', { who: player(names, seat) })}>
          <span>{giving ? t('Give') : swapPick === seat ? t('Picked') : swapPick ? t('Move here') : t('Swap')}</span>
        </button>
      {/if}
    </div>
    <div class="char">
      {#if naming === seat}
        <form onsubmit={saveName} class="name-form">
          <input bind:value={nameDraft} list="name-ideas" maxlength="60" aria-label={t('Your character’s name')} />
          <datalist id="name-ideas">{#each nameIdeas(view, seat) as idea (idea)}<option value={idea}></option>{/each}</datalist>
          <button class="btn small primary"><span>OK</span></button>
        </form>
      {:else if view.characters[seat]}
        {#if isYou}<button class="charname" onclick={() => startNaming(seat)} title={t('Rename the character')}>{view.characters[seat]}</button>{:else}<span class="charname">{view.characters[seat]}</span>{/if}
      {:else if isYou && view.dealt}
        <button class="namebtn" onclick={() => startNaming(seat)}>{shared ? t('Name the character') : t('Name your character')}</button>
      {:else}
        <span class="charname dim">{t('Seat {n}', { n: c.seat + 1 })}</span>
      {/if}
    </div>
    {#if (view.zones[`out:${seat}`] ?? []).length || after.length}
      <div class="extras">
        <div class="outs" aria-label={t('{who}’s Outcomes', { who: player(names, seat) })}>
          {#each view.zones[`out:${seat}`] ?? [] as r, k (r.id ?? `h${k}`)}
            {@const info = r.id ? view.cards[r.id] : undefined}
            {@const polarity = info?.polarity ?? r.polarity}
            {#if r.id}
              {@const named = cardName(scoring ? info : info && { ...info, tilt: undefined })}
              <button class="ob {polarity}" class:down={!r.up} onclick={() => (zoom = r.id)} title={r.up ? named : t('{card} (face down)', { card: named })}>{scoring ? (info?.tilt?.value ?? '?') : ''}</button>
            {:else}
              <span class="ob {polarity}" title={polarity === 'positive' ? t('A face-down positive Outcome') : polarity === 'negative' ? t('A face-down negative Outcome') : t('A face-down Outcome')}>{scoring ? '?' : ''}</span>
            {/if}
          {/each}
        </div>
        {#if scoring && tot.hidden < tot.pos + tot.neg}
          <span class="total">{tot.hidden ? t('Total {total} · {hidden}', { total: signed(tot.total), hidden: plural(tot.hidden, ['{n} face down', '{n} face down']) }) : t('Total {total}', { total: signed(tot.total) })}</span>
        {/if}
        {#if scoring && marks.positive.includes(seat)}<span class="chip ok">{t('Highest positive')}</span>{/if}
        {#if scoring && marks.negative.includes(seat)}<span class="chip bad">{t('Highest negative')}</span>{/if}
        {#each after as r (r.id)}
          <div class="after"><CardFace info={r.id ? view.cards[r.id] : undefined} ratio={engineRatio} onclick={() => r.id && (zoom = r.id)} /></div>
        {/each}
      </div>
    {/if}
    {#if isHost && view.phase === 'aftermath' && !after.length && tot.pos + tot.neg > 0 && !tot.hidden}
      <div class="suggest">
        {#each aftermathFor(view, tot.total) as id (id)}
          <button class="btn small primary" onclick={() => act({ type: 'move', card: id, to: `after:${seat}` })}><span>{t('Give {card}', { card: cardName(view.cards[id], 'object') })}</span></button>
        {:else}<span class="note">{t('No Aftermath card left for {total}.', { total: tot.total })}</span>{/each}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet pairTile(c: PairCell)}
  {@const cards = view.zones[`pair:${c.pair}`] ?? []}
  {@const a = view.order[c.ends[0].seat]}
  {@const b = view.order[c.ends[1].seat]}
  <div class="tile pair" role="group" aria-label={t('Cards {a} and {b} share', { a: player(names, a), b: player(names, b) })} style={`grid-column:${c.col};grid-row:${c.row}`} class:mine={myTiles.includes(c.pair)} class:target={Boolean(dragging)}
    ondragover={(e) => dragging && e.preventDefault()} ondrop={(e) => drop(e, c.pair)}>
    <div class="ends">
      <span class="end" style={`background:${toneOf(conn.seats, a)}`}>{c.ends[0].arrow} {player(names, a).toUpperCase()}</span>
      <span class="end" style={`background:${toneOf(conn.seats, b)}`}>{player(names, b).toUpperCase()} {c.ends[1].arrow}</span>
    </div>
    <div class="slots">
      {#each cards as r (r.id)}
        <div class="slot"><CardFace mode="header" info={r.id ? view.cards[r.id] : undefined} ratio={playsetRatio} onclick={() => r.id && (zoom = r.id)} /></div>
      {:else}
        <span class="empty" aria-hidden="true"></span><span class="empty" aria-hidden="true"></span>
      {/each}
    </div>
  </div>
{/snippet}

{#snippet middle()}
  <div class="scene-box">
    {#if view.scene && view.sceneSeat}<span class="mono">{t('Scene')}</span><span class="num">{pad(view.scene)}</span>{/if}
    <span class="line">{sceneLine}</span>
  </div>
  {#if view.decks.engine && view.dealt}
    <div class="pool">
      <div class="pile pos"><b>{view.zones.pos?.length ?? 0}</b><span class="mono">{t('Pos')}</span></div>
      <div class="pile neg"><b>{view.zones.neg?.length ?? 0}</b><span class="mono">{t('Neg')}</span></div>
    </div>
    {#if isHost}
      <div class="give">
        <button class="btn" class:on={giving === 'positive'} disabled={!view.zones.pos?.length} onclick={() => (giving = giving === 'positive' ? null : 'positive')}><span>{t('Give positive')}</span></button>
        <button class="btn dark" class:on={giving === 'negative'} disabled={!view.zones.neg?.length} onclick={() => (giving = giving === 'negative' ? null : 'negative')}><span>{t('Give negative')}</span></button>
      </div>
    {/if}
  {/if}
{/snippet}

<style>
  .brand { display: flex; align-items: center; gap: 16px; }
  .playset { font-weight: 500; font-size: 18px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--amber); }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }

  .btn.pinkish { background: var(--pink); border-color: var(--pink); box-shadow: 3px 3px 0 var(--amber); }
  .btn.pinkish:hover { background: #ff6cb9; }
  .btn.dark { background: var(--deep); color: var(--paper); border-color: var(--paper); box-shadow: 5px 5px 0 var(--amber); }
  .btn.on { outline: 4px solid var(--amber); outline-offset: 3px; }

  .letsnot { position: fixed; left: 50%; top: 80px; transform: translateX(-50%); z-index: 18; background: var(--pink); box-shadow: 8px 8px 0 var(--amber); padding: 16px 22px; display: flex; flex-direction: column; gap: 12px; align-items: center; text-align: center; font-size: 18px; }
  .letsnot strong { font-size: 30px; text-transform: uppercase; }
  .row { display: flex; flex-wrap: wrap; gap: 12px; justify-content: center; }
  button.banner { cursor: pointer; font: inherit; }

  .phases { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 10px; padding: 0 32px 12px; }
  .phase { display: inline-block; transform: skewX(-8deg); border: 3px solid var(--paper); padding: 4px 12px; background: transparent; color: var(--paper); font: inherit; }
  button.phase { cursor: pointer; }
  button.phase:hover { background: rgb(244 238 220 / 0.12); }
  .phase > span { display: inline-block; transform: skewX(8deg); font-weight: 700; font-size: 15px; letter-spacing: 0.04em; text-transform: uppercase; }
  .phase.now { background: var(--amber); color: var(--ink); border-color: var(--amber); box-shadow: 4px 4px 0 var(--pink); }
  .dash { font-weight: 700; color: var(--amber); }

  .setup-wrap { padding: 8px 32px 16px; }
  .waiting { text-align: center; font-size: 20px; padding: 8px 32px 0; }

  .board-wrap { position: relative; padding: 16px 32px 0; display: flex; justify-content: center; }
  .blinds.warm { left: -10%; top: 6%; width: 62%; height: 62%; transform: rotate(-11deg); }
  .blinds.cool { right: -8%; bottom: -4%; width: 44%; height: 52%; transform: rotate(9deg); }
  .board { position: relative; z-index: 1; display: grid; gap: 20px; justify-content: center; align-items: stretch; width: 100%; }

  /* Shared tiles are cream index cards; player tiles are dark screens that cast a shadow in
     the player's own colour. */
  .tile { background: var(--paper); color: var(--ink); border: 3px solid var(--paper); box-shadow: 8px 8px 0 var(--deep); align-self: stretch; min-width: 0; display: flex; flex-direction: column; }
  .tile.seat { background: var(--panel); color: var(--paper); box-shadow: 8px 8px 0 var(--tone); }
  .seat.scene { outline: 4px solid var(--pink); outline-offset: 5px; transform: rotate(-1.5deg); }
  .seat.you { outline: 3px dashed var(--amber); outline-offset: 6px; }
  .seat.scene.you { outline: 4px solid var(--pink); }
  .seat.picked { outline: 4px solid var(--amber); outline-offset: 4px; transform: rotate(-2deg); box-shadow: 8px 8px 0 var(--pink); }
  .cam { position: relative; width: 100%; aspect-ratio: 16 / 9; background: #0d0b1f; border-bottom: 3px solid var(--paper); overflow: hidden; }
  .cam svg { position: absolute; inset: 0; }
  .feed { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .feed.mirror { transform: scaleX(-1); }
  .cam-hint { display: flex; align-items: center; justify-content: center; gap: 14px; flex-wrap: wrap; margin: 10px 32px 0; font-size: 16px; color: var(--paper); }
  .who { position: absolute; left: 0; top: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); font-size: 13px; padding: 3px 9px; background: var(--paper); color: var(--ink); }
  .scene .who { background: var(--pink); }
  .away { position: absolute; left: 6px; bottom: 6px; }
  .counts { position: absolute; right: 0; bottom: 0; display: flex; font-family: var(--mono); font-size: 12px; }
  .counts span { padding: 2px 7px; border-left: 2px solid var(--ink); border-top: 2px solid var(--ink); }
  .counts .p { background: var(--paper); color: var(--ink); }
  .counts .m { background: var(--deep); color: var(--paper); }
  .pick { position: absolute; inset: 0; display: grid; place-items: center; background: rgb(255 210 63 / 0.25); border: 0; cursor: pointer; font: inherit; }
  .pick:hover { background: rgb(255 210 63 / 0.5); }
  .pick.quiet { inset: auto 6px auto auto; top: 6px; background: none; }
  .pick.quiet span { font-size: 13px; padding: 2px 10px; box-shadow: 3px 3px 0 var(--ink); }
  .pick span { transform: skewX(-8deg); background: var(--amber); border: 3px solid var(--ink); box-shadow: 4px 4px 0 var(--ink); padding: 4px 14px; font-weight: 700; font-size: 18px; text-transform: uppercase; }
  .char { padding: 8px 12px 10px; }
  .charname { display: block; font-weight: 700; font-size: 26px; line-height: 1; text-transform: uppercase; overflow-wrap: anywhere; background: none; border: 0; padding: 0; color: inherit; font-family: inherit; text-align: left; }
  button.charname { cursor: pointer; }
  button.charname:hover { color: var(--amber); }
  .charname.dim { color: var(--muted); font-size: 22px; }
  .namebtn { font: inherit; font-weight: 700; font-size: 17px; text-transform: uppercase; background: transparent; color: var(--amber); border: 2px dashed var(--amber); padding: 4px 10px; cursor: pointer; max-width: 100%; overflow-wrap: anywhere; text-align: left; }
  .namebtn:hover { background: rgb(255 181 71 / 0.14); }
  .name-form { display: flex; gap: 8px; align-items: center; }
  .name-form input { flex: 1; min-width: 0; height: 36px; border: 2px solid var(--paper); padding: 0 8px; font-weight: 700; font-size: 18px; text-transform: uppercase; background: var(--field); color: var(--ink); }
  .extras { padding: 0 12px 10px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
  .outs { display: flex; flex-wrap: wrap; gap: 5px; }
  .ob { width: 24px; height: 32px; display: grid; place-items: center; border: 2px solid var(--paper); font-family: var(--mono); font-size: 12px; padding: 0; font-weight: 600; }
  button.ob { cursor: pointer; }
  .ob.positive { background: var(--paper); color: var(--ink); }
  .ob.negative { background: var(--deep); color: var(--paper); }
  .ob.down { opacity: 0.6; border-style: dashed; }
  .total { font-family: var(--mono); font-size: 12px; padding: 2px 6px; background: var(--cream); color: var(--ink); border: 2px solid var(--ink); }
  .after { width: 100%; }
  .suggest { padding: 0 12px 12px; display: flex; flex-wrap: wrap; gap: 8px; }

  .pair.mine { background: var(--cream); }
  .pair.target { outline: 3px dashed var(--amber); outline-offset: 3px; }
  .ends { display: flex; justify-content: space-between; gap: 6px; padding: 8px 10px; border-bottom: 3px solid var(--ink); }
  .end { font-weight: 700; font-size: 14px; letter-spacing: 0.02em; padding: 2px 7px; border: 2px solid var(--ink); color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .slots { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px; }
  .slot { flex: 1 1 96px; min-width: 0; max-width: 100%; }
  .empty { flex: 1 1 60px; min-height: 80px; border: 2px dashed #b3ab95; }

  .middle, .strip { position: relative; display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 22px 32px; padding: 12px; color: var(--paper); }
  .strip { padding: 32px 32px 0; }
  .scene-box { display: flex; flex-direction: column; align-items: center; gap: 4px; text-align: center; }
  .scene-box .mono { color: var(--amber); letter-spacing: 0.24em; }
  .scene-box .num { font-family: var(--sign); font-weight: 400; font-size: 92px; line-height: 0.9; text-shadow: 5px 5px 0 var(--pink); }
  .scene-box .line { font-weight: 700; font-size: 24px; line-height: 1.05; text-transform: uppercase; }
  .strip .scene-box { flex-direction: row; gap: 14px; align-items: baseline; }
  .strip .scene-box .num { font-size: 52px; text-shadow: 3px 3px 0 var(--pink); }
  .pool { display: flex; gap: 14px; }
  .pile { width: 64px; height: 90px; display: flex; flex-direction: column; align-items: center; justify-content: center; border: 3px solid var(--ink); box-shadow: 5px 5px 0 var(--ink); }
  .pile b { font-weight: 700; font-size: 32px; line-height: 1; }
  .pile .mono { font-size: 10px; }
  .pile.pos { background: var(--paper); color: var(--ink); border-color: var(--paper); box-shadow: 5px 5px 0 var(--pink); }
  .pile.neg { background: var(--deep); color: var(--paper); border-color: var(--paper); box-shadow: 5px 5px 0 var(--amber); }
  .give { display: flex; flex-direction: column; gap: 14px; min-width: 190px; }
  .give .btn { height: 52px; border-color: var(--paper); box-shadow: 6px 6px 0 var(--pink); }
  .give .btn.dark { box-shadow: 6px 6px 0 var(--amber); }
  .give .btn > span { font-size: 20px; }

  .order { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 10px; padding: 28px 32px 0; }
  .order .mono { margin-right: 6px; color: var(--amber); letter-spacing: 0.22em; }
  .turn { font-weight: 700; font-size: 16px; padding: 6px 14px; border: 3px solid var(--paper); background: transparent; color: var(--paper); }
  .turn.now { background: var(--amber); color: var(--ink); border-color: var(--amber); box-shadow: 4px 4px 0 var(--pink); }
  .turn.done { background: var(--dim); border-color: var(--dim); color: var(--paper); }

  .add { display: flex; justify-content: center; padding: 22px 32px 0; }
  .add .link { background: none; border: 0; color: var(--paper); text-decoration: underline; cursor: pointer; font-size: 16px; }
  .add-form { display: flex; flex-direction: column; gap: 10px; padding: 18px 22px; max-width: 760px; }
  .add-form h2 { font-size: 26px; }
  .add-form p { font-size: 15px; }
  .add-form .row { display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
  .add-form .bad { color: #b00020; }
  .area, .hand { position: relative; display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 24px 36px; padding: 28px 32px 0; }
  .area-head, .hand-head { display: flex; flex-direction: column; gap: 6px; width: 230px; }
  .area h2, .hand h2 { font-family: var(--sign); font-weight: 400; font-size: 34px; text-shadow: 3px 3px 0 var(--pink); }
  .arrow { align-self: flex-end; margin-top: 4px; transform: rotate(-6deg); }
  .cards { display: flex; gap: 16px; flex-wrap: wrap; justify-content: center; }
  .artcard { box-shadow: 6px 6px 0 var(--pink); background: var(--paper); }
  .artcard[draggable='true'] { cursor: grab; }
  .artcard.outcome { display: flex; flex-direction: column; box-shadow: 5px 5px 0 var(--amber); }
  .artcard.outcome .mono { color: var(--ink); font-size: 10px; padding: 3px 6px; }
  .artcard.outcome.down { opacity: 0.85; }
  .note { font-size: 15px; }

</style>
