<script lang="ts">
  // The host's controls. Everything here only changes what the table shows; the host decides
  // when and why.
  import type { Action } from '@backfire/protocol';
  import type { TableConnection } from '../../lib/connection.svelte';
  import { player, type Names } from '../../lib/game';
  import { t } from '../../lib/text';

  let { conn, names, onclose }: { conn: TableConnection; names: Names; onclose: () => void } = $props();

  const view = $derived(names.view);
  let error = $state('');
  let mode = $state<'' | 'establish' | 'resolve'>('');
  let sceneSeat = $state('');
  let nameDrafts = $state<Record<string, string>>({});

  // Suggest whoever comes next in turn order after the last scene.
  const suggested = $derived.by(() => {
    const last = view.sceneSeat ?? view.sceneSeats.at(-1);
    const i = last ? view.order.indexOf(last) : -1;
    return view.order[(i + 1) % view.order.length];
  });
  $effect(() => {
    sceneSeat = suggested;
  });
  const hidden = $derived(view.order.filter((s) => (view.zones[`out:${s}`] ?? []).some((r) => !r.up)));
  // Only once a scene or phase has started: before that, "back to the start" would undo the whole setup.
  const afterScene = $derived(view.sceneStart > 0 && view.log.some((e) => e.seq > view.sceneStart && e.type !== 'undo'));

  async function act(action: Action) {
    error = '';
    const r = await conn.act(action);
    if (!r.ok) error = r.error ?? '';
    return r.ok;
  }

  async function revealAll() {
    for (const s of hidden) if (!(await act({ type: 'reveal', seat: s }))) break;
  }

  function newGame() {
    if (confirm(t('End this game and start a new one?'))) void act({ type: 'newGame' }).then((ok) => ok && onclose());
  }
</script>

<aside class="card tools" aria-labelledby="tools-h">
  <header>
    <h2 id="tools-h">{t('Host tools')}</h2>
    <button class="btn small" onclick={onclose}><span>{t('Close')}</span></button>
  </header>

  <section>
    <h3>{t('Undo')}</h3>
    <div class="row">
      <button class="btn" disabled={!view.canUndo} onclick={() => act({ type: 'undo' })}><span>{t('Undo last')}</span></button>
      <button class="btn" disabled={!view.canUndo || !afterScene} onclick={() => act({ type: 'undo', to: view.sceneStart })}><span>{t('Back to scene start')}</span></button>
    </div>
  </section>

  {#if view.phase !== 'setup'}
    <section>
      <h3>{t('Next scene')}</h3>
      <div class="row">
        <label class="field"><span>{t('Whose scene')}</span>
          <select bind:value={sceneSeat}>
            {#each view.order as s (s)}<option value={s}>{s === suggested ? t('{who} (next)', { who: player(names, s) }) : player(names, s)}</option>{/each}
          </select>
        </label>
        <label class="field"><span>{t('They')}</span>
          <select bind:value={mode}>
            <option value="">—</option>
            <option value="establish">{t('establish')}</option>
            <option value="resolve">{t('resolve')}</option>
          </select>
        </label>
        <button class="btn primary" onclick={() => act({ type: 'scene', seat: sceneSeat, mode: mode || null })}><span>{t('Start scene {n}', { n: view.scene + 1 })}</span></button>
      </div>
    </section>
  {/if}

  {#if view.decks.engine}
    <section>
      <h3>{t('Outcomes')}</h3>
      <div class="row">
        <button class="btn" disabled={!hidden.length} onclick={revealAll}><span>{t('Turn everyone’s face up')}</span></button>
        {#each hidden as s (s)}
          <button class="btn small" onclick={() => act({ type: 'reveal', seat: s })}><span>{player(names, s)}</span></button>
        {/each}
      </div>
      <div class="row">
        <span class="note">{t('Positive totals use the')}</span>
        {#each ['blue', 'red'] as const as c (c)}
          <button class="btn small" class:on={view.aftermathPositive === c} aria-pressed={view.aftermathPositive === c} onclick={() => act({ type: 'aftermathColours', positive: c })}><span>{c === 'blue' ? t('blue') : t('red')}</span></button>
        {/each}
        <span class="note">{t('Aftermath cards; negative totals the other colour.')}</span>
      </div>
    </section>
  {/if}

  <section>
    <h3>{t('Character names')}</h3>
    <div class="names">
      {#each view.order as s (s)}
        <form class="row" onsubmit={(e) => { e.preventDefault(); void act({ type: 'character', seat: s, name: nameDrafts[s] ?? view.characters[s] ?? '' }); }}>
          <label class="field"><span>{player(names, s)}</span><input value={nameDrafts[s] ?? view.characters[s] ?? ''} oninput={(e) => (nameDrafts[s] = e.currentTarget.value)} maxlength="60" /></label>
          <button class="btn small"><span>{t('Set')}</span></button>
        </form>
      {/each}
    </div>
  </section>

  <section>
    <h3>{t('Cards')}</h3>
    <div class="row">
      <button class="btn" disabled={!view.zones.deck?.length} onclick={() => act({ type: 'shuffle' })}><span>{t('Shuffle undealt ({n})', { n: view.zones.deck?.length ?? 0 })}</span></button>
    </div>
  </section>

  <section>
    <div class="row"><button class="btn" onclick={newGame}><span>{t('New game…')}</span></button></div>

  </section>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</aside>

<style>
  .tools { position: fixed; right: 16px; top: 16px; bottom: 16px; width: min(440px, calc(100vw - 32px)); overflow: auto; z-index: 15; display: flex; flex-direction: column; box-shadow: -8px 8px 0 var(--pink); }
  header { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 3px solid var(--ink); position: sticky; top: 0; background: var(--paper); }
  header h2 { font-size: 28px; }
  section { padding: 12px 18px 14px; border-bottom: 2px solid #ddd3b9; display: flex; flex-direction: column; gap: 10px; }
  h3 { font-size: 18px; }
  .row { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px 12px; }
  .row .field { flex: 1 1 140px; }
  .names { display: flex; flex-direction: column; gap: 8px; }
  .note { font-size: 15px; }
  .btn.on { background: var(--amber); }
  .error { margin: 12px 18px; }
</style>
