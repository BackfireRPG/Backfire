<script lang="ts">
  // The host's Setup: which playset and Engine deck, the seat order (swapped on the board), and
  // the deal. The numbers are suggestions; the host can change them. Picking a playset also
  // picks the Engine deck when there is only one.
  import type { PlaysetSummary } from '@backfire/protocol';
  import { api } from '../../lib/api';
  import type { TableConnection } from '../../lib/connection.svelte';
  import { t } from '../../lib/text';

  let { conn, swapping }: { conn: TableConnection; swapping: boolean } = $props();

  const view = $derived(conn.game!);
  const n = $derived(view.order.length);
  let list = $state<PlaysetSummary[] | null>(null);
  let error = $state('');
  let each = $state(0);
  let pos = $state(0);
  let neg = $state(0);
  let busy = $state(false);

  api.playsets().then(
    (l) => (list = l),
    (e) => (error = e.message),
  );

  const playsets = $derived((list ?? []).filter((p) => p.deck === 'playset'));
  const engines = $derived((list ?? []).filter((p) => p.deck === 'engine'));
  const chosen = $derived(playsets.find((p) => p.id === view.config.playset));
  const engine = $derived(engines.find((p) => p.id === view.config.engine));
  const inPlay = $derived(chosen ? (['relationship', 'need', 'object', 'location'] as const).reduce((sum, k) => sum + (chosen.counts[k] ?? 0), 0) : 0);
  const perPolarity = $derived(engine ? Math.floor((engine.counts.outcome ?? 0) / 2) : 0);
  const cardsOnTable = $derived(view.order.some((_, i) => view.zones[`pair:${i}`]?.length));

  // Suggestions follow the chosen decks: an equal share of the playset each, two Outcomes of each kind per player.
  $effect(() => {
    each = Math.floor(inPlay / n);
  });
  $effect(() => {
    pos = Math.min(2 * n, perPolarity);
    neg = Math.min(2 * n, perPolarity);
  });

  async function configure(playset: string | null, eng: string | null) {
    if (view.dealt && !confirm(t('Changing the decks takes every card back. Go on?'))) return;
    error = '';
    const r = await conn.act({ type: 'configure', playset, engine: eng });
    if (!r.ok) error = r.error ?? '';
  }

  async function deal() {
    if (cardsOnTable && !confirm(t('Dealing again takes back every card, including those on the tiles. Go on?'))) return;
    busy = true;
    error = '';
    const r = await conn.act({ type: 'deal', each, pos: engine ? pos : 0, neg: engine ? neg : 0 });
    busy = false;
    if (!r.ok) error = r.error ?? '';
  }
</script>

<section class="card setup" aria-labelledby="setup-h">
  <h2 id="setup-h">{t('Setup')}</h2>
  {#if !list && !error}
    <p class="mono">{t('Loading playsets…')}</p>
  {:else}
    <div class="grid">
      <label class="field"><span>{t('Playset')}</span>
        <select value={view.config.playset ?? ''} onchange={(e) => configure(e.currentTarget.value || null, view.config.engine ?? (engines.length === 1 ? engines[0].id : null))}>
          <option value="">{t('Pick a playset…')}</option>
          {#each playsets as p (p.id)}<option value={p.id}>{p.title} ({p.lang.toUpperCase()})</option>{/each}
        </select>
        {#if !playsets.length}<small>{t('No playsets yet.')} <a href="/import">{t('Import one from a PDF')}</a>.</small>{/if}
      </label>
      <label class="field"><span>{t('Engine deck')}</span>
        <select value={view.config.engine ?? ''} onchange={(e) => configure(view.config.playset, e.currentTarget.value || null)}>
          <option value="">{t('None')}</option>
          {#each engines as p (p.id)}<option value={p.id}>{p.title}</option>{/each}
        </select>
        {#if !engines.length}<small>{t('No Engine deck yet, so no Outcome cards.')}</small>{/if}
      </label>
    </div>

    <p class="note">{swapping ? t('Now click the seat they should move to.') : cardsOnTable ? t('Seat order is fixed once cards are on the tiles.') : t('Click two players to swap their seats.')}</p>

    {#if chosen}
      <div class="grid deal">
        <label class="field"><span>{t('Cards each')}</span><input type="number" min="0" max="30" bind:value={each} /><small>{t('{inPlay} playset cards, {dealt} dealt.', { inPlay, dealt: Math.min(each, Math.floor(inPlay / n)) * n })}</small></label>
        {#if engine}
          <label class="field"><span>{t('Positive Outcomes')}</span><input type="number" min="0" max={perPolarity} bind:value={pos} /></label>
          <label class="field"><span>{t('Negative Outcomes')}</span><input type="number" min="0" max={perPolarity} bind:value={neg} /><small>{t('Two of each per player is usual.')}</small></label>
        {/if}
      </div>
      <div class="row">
        <button class="btn primary" disabled={busy} onclick={deal}><span>{view.dealt ? t('Deal again') : t('Deal')}</span></button>
        {#if view.dealt}
          <button class="btn blue" onclick={() => conn.act({ type: 'phase', phase: 'act1' })}><span>{t('Start Act One →')}</span></button>

        {/if}
      </div>
    {/if}
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</section>

<style>
  .setup { padding: 18px 22px 22px; display: flex; flex-direction: column; gap: 16px; max-width: 980px; margin: 0 auto; }
  .setup h2 { font-size: 34px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px 20px; }
  .deal input { max-width: 140px; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 14px 20px; }
  .note { font-size: 16px; }
</style>
