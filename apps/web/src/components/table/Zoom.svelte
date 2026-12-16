<script lang="ts">
  // A card at full size, front and back, with what this person may do with it: put it on a
  // tile (from their hand), turn over or pass on an Outcome (their own), or move it anywhere
  // (the host, for any card they can see).
  import type { Action } from '@backfire/protocol';
  import { bandOf, KIND } from '../../lib/cards';
  import CardFace from './CardFace.svelte';
  import type { TableConnection } from '../../lib/connection.svelte';
  import { cardName, placeName, player, tileName, type Names } from '../../lib/game';
  import { t } from '../../lib/text';

  let { conn, names, cardId, onclose }: { conn: TableConnection; names: Names; cardId: string | null; onclose: () => void } = $props();

  let dlg = $state<HTMLDialogElement>();
  let target = $state('');
  let passTo = $state('');
  let error = $state('');

  const view = $derived(names.view);
  // With two players at this computer, a card in either one's hand or Outcomes is acted on as that player.
  const mine = $derived(conn.you ? [conn.you.seatId, ...conn.you.also] : []);
  const zoneOwner = $derived(zone && /^(hand|out):/.test(zone) ? zone.slice(zone.indexOf(':') + 1) : '');
  const you = $derived(mine.includes(zoneOwner) ? zoneOwner : (conn.you?.seatId ?? ''));
  const isHost = $derived(Boolean(conn.you?.isHost));
  const info = $derived(cardId ? view.cards[cardId] : undefined);
  const zone = $derived(cardId ? Object.entries(view.zones).find(([, refs]) => refs.some((r) => r.id === cardId))?.[0] : undefined);
  const ref = $derived(zone && cardId ? view.zones[zone].find((r) => r.id === cardId) : undefined);
  const deck = $derived(info?.deck === 'engine' ? view.decks.engine : view.decks.playset);
  const ratio = $derived(deck?.ratio ?? 0.71);
  const n = $derived(view.order.length);
  const myIndex = $derived(view.order.indexOf(you));
  const myTiles = $derived(myIndex < 0 ? [] : [myIndex, (myIndex - 1 + n) % n]);
  const inHand = $derived(zone === `hand:${you}`);
  const ownOutcome = $derived(zone === `out:${you}`);
  const places = $derived([
    ...view.order.map((_, i) => `pair:${i}`),
    'tilt',
    ...view.order.flatMap((s) => [`hand:${s}`, `out:${s}`, `after:${s}`]),
    'setAside',
    'box',
    'deck',
  ].filter((z) => z !== zone && z in view.zones));

  $effect(() => {
    if (cardId && dlg && !dlg.open) {
      error = '';
      target = '';
      passTo = '';
      dlg.showModal();
    }
    if (!cardId && dlg?.open) dlg.close();
  });
  // The card left this person's sight (someone moved it): close.
  $effect(() => {
    if (cardId && !info) onclose();
  });

  /** As this browser's own player (host moves), or `as` the player whose card it is. */
  async function act(action: Action, as?: string) {
    error = '';
    const r = await conn.act(action, as);
    if (!r.ok) error = r.error ?? t('That didn’t work.');
    else onclose();
  }

  const otherTiles = $derived(view.order.map((_, i) => i).filter((i) => !myTiles.includes(i)));
  const others = $derived(view.order.filter((s) => s !== you));
  const neighbour = (i: number) => player(names, view.order[i === myIndex ? (i + 1) % n : i]);
</script>

<dialog bind:this={dlg} class="card zoom" onclose={onclose} aria-labelledby="zoom-h">
  {#if info && cardId}
    <header>
      <span class="chip" style={`background:${KIND[info.kind].bg};color:${KIND[info.kind].fg}`}>{KIND[info.kind].label}</span>
      <h2 id="zoom-h">{info.title ?? cardName(info)}</h2>
      <button class="btn small" onclick={onclose}><span>{t('Close')}</span></button>
    </header>
    <div class="faces" class:portrait={ratio > 1}>
      <figure>
        {#if info.front}<img src={info.front} alt={t('Front: {card}', { card: cardName(info) })} style={`aspect-ratio:${1 / ratio}`} />{:else}<div class="typed" style={`aspect-ratio:${1 / ratio}`}><CardFace {info} {ratio} /></div>{/if}
        <figcaption class="mono">{t('Front')}</figcaption>
      </figure>
      <figure>
        {#if info.back}<img src={info.back} alt={t('Back')} style={`aspect-ratio:${1 / ratio}`} />{:else if !info.front}{@const b = bandOf(info)}<div class="typed-back" style={`aspect-ratio:${1 / ratio};background:${b.bg};color:${b.fg}`}><span>{info.name ?? b.label}</span></div>{:else}<div class="noimg" style={`aspect-ratio:${1 / ratio}`}>{t('Nothing printed on the back')}</div>{/if}
        <figcaption class="mono">{info.name ? t('Back · {name}', { name: info.name }) : t('Back')}</figcaption>
      </figure>
    </div>
    <div class="words">
      <!-- A typed card's face already shows its words. -->
      {#if info.detail && info.front}<p>{info.detail}</p>{/if}
      {#if info.kind === 'outcome' && info.tilt && info.front}<p class="mono">{info.tilt.category ? t('Value {value} · {category}', { value: info.tilt.value ?? '?', category: info.tilt.category }) : t('Value {value}', { value: info.tilt.value ?? '?' })}</p>{/if}
      {#if zone}<p class="mono where">{t('On {place}', { place: placeName(names, zone, mine.length > 1 ? null : you) })}</p>{/if}
    </div>

    {#if inHand}
      <section class="do">
        <h3>{t('Put it on the table')}</h3>
        <div class="row">
          {#each myTiles as i (i)}
            <button class="btn primary" onclick={() => act({ type: 'play', card: cardId!, pair: i }, you)}><span>{mine.length > 1 ? t('Between {who} and {other}', { who: player(names, you), other: neighbour(i) }) : t('Between you and {other}', { other: neighbour(i) })}</span></button>
          {/each}
        </div>
        {#if otherTiles.length}
          <div class="row">
            <label class="field"><span>{t('Another tile')}</span>
              <select bind:value={target}>
                <option value="">{t('Pick a tile…')}</option>
                {#each otherTiles as i (i)}<option value={`pair:${i}`}>{tileName(names, i)}</option>{/each}
              </select>
            </label>
            <button class="btn" disabled={!target} onclick={() => act({ type: 'play', card: cardId!, pair: Number(target.split(':')[1]) }, you)}><span>{t('Put it there')}</span></button>
          </div>
        {/if}
      </section>
    {/if}

    {#if ownOutcome}
      <section class="do">
        <h3>{mine.length > 1 ? t('{who}’s Outcome', { who: player(names, you) }) : t('Your Outcome')}</h3>
        <div class="row">
          <button class="btn" onclick={() => act({ type: 'flip', card: cardId! }, you)}><span>{ref?.up ? t('Turn face down') : t('Turn face up')}</span></button>
          <label class="field"><span>{t('Pass it on to')}</span>
            <select bind:value={passTo}>
              <option value="">{t('Pick a player…')}</option>
              {#each others as s (s)}<option value={s}>{player(names, s)}</option>{/each}
            </select>
          </label>
          <button class="btn" disabled={!passTo} onclick={() => act({ type: 'move', card: cardId!, to: `out:${passTo}` }, you)}><span>{t('Give')}</span></button>
        </div>
      </section>
    {/if}

    {#if isHost && !inHand}
      <section class="do host">
        <h3>{t('Host')}</h3>
        <div class="row">
          <label class="field"><span>{t('Move it to')}</span>
            <select bind:value={target}>
              <option value="">{t('Pick a place…')}</option>
              {#each places as z (z)}<option value={z}>{placeName(names, z, you)}</option>{/each}
            </select>
          </label>
          <button class="btn blue" disabled={!target} onclick={() => act({ type: 'move', card: cardId!, to: target })}><span>{t('Move')}</span></button>
          {#if zone?.startsWith('out:') && !ownOutcome}
            <button class="btn" onclick={() => act({ type: 'flip', card: cardId! })}><span>{ref?.up ? t('Turn face down') : t('Turn face up')}</span></button>

          {/if}
        </div>
      </section>
    {/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  {/if}
</dialog>

<style>
  .zoom { width: min(900px, calc(100vw - 32px)); max-height: calc(100vh - 32px); padding: 0; overflow: auto; box-shadow: 10px 10px 0 var(--pink); }
  .zoom::backdrop { background: rgb(7 6 15 / 0.8); }
  header { display: flex; align-items: center; gap: 14px; padding: 14px 20px; border-bottom: 3px solid var(--ink); position: sticky; top: 0; background: var(--paper); z-index: 1; }
  header h2 { font-size: 26px; margin-right: auto; }
  .faces { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; padding: 18px 20px 6px; }
  .faces.portrait { grid-template-columns: repeat(2, minmax(0, 300px)); justify-content: center; }
  figure { margin: 0; display: flex; flex-direction: column; gap: 6px; }
  figure img, .noimg { width: 100%; display: block; border: 2px solid var(--ink); box-shadow: 4px 4px 0 var(--ink); background: #e6dfcb; }
  .noimg { display: grid; place-items: center; font-size: 15px; color: #5b6470; }
  /* A typed card, drawn from its words at full size. */
  .typed { display: flex; box-shadow: 4px 4px 0 var(--ink); }
  .typed :global(.face) { height: 100%; }
  .typed :global(.t) { font-size: 22px; padding: 10px 12px 0; }
  .typed :global(.d) { font-size: 18px; padding: 6px 12px 12px; }
  .typed :global(.band) { font-size: 13px; padding: 5px 12px; }
  .typed-back { display: grid; place-items: center; padding: 16px; text-align: center; border: 2px solid var(--ink); box-shadow: 4px 4px 0 var(--ink); }
  .typed-back span { font-weight: 700; font-size: 26px; line-height: 1.05; text-transform: uppercase; overflow-wrap: anywhere; }
  figcaption { font-size: 11px; }
  .words { padding: 6px 20px 12px; display: flex; flex-direction: column; gap: 6px; font-size: 17px; }
  .where { font-size: 11px; opacity: 0.75; }
  .do { padding: 14px 20px 18px; border-top: 3px solid var(--ink); display: flex; flex-direction: column; gap: 12px; }
  .do.host { background: #ebe5ff; }
  .do h3 { font-size: 20px; }
  .row { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px 16px; }
  .row .field { min-width: 240px; }
  .error { margin: 0 20px 18px; }
</style>
