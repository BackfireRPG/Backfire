<script lang="ts">
  // The review screen's middle and right columns: a page of the PDF with the cut boxes drawn
  // on it, and the cards sorted into tabs. Click a card (or its box) to check and fix it.
  import type { PlaysetManifest } from '@backfire/protocol';
  import type { Grid } from '@backfire/pdf-import';
  import { bandOf, concerns, groupsFor, KIND, kindsFor } from '../lib/cards';
  import { plural, t } from '../lib/text';

  type Preview = { pages: number; render: (page: number, width: number) => Promise<string> };

  let {
    manifest = $bindable(),
    imageUrl,
    preview = null,
    pageGrids = null,
  }: {
    manifest: PlaysetManifest;
    imageUrl: (path: string) => string;
    /** The PDF, for drawing pages (only right after an import). */
    preview?: Preview | null;
    pageGrids?: { w: number; h: number; grid: Grid }[] | null;
  } = $props();

  const groups = $derived(groupsFor(manifest));
  let tab = $state('');
  const current = $derived(groups.find((g) => g.id === tab) ?? groups[0]);
  const inGroup = (kind: string, g = current) => g.kinds.includes(kind as never);
  const shown = $derived(manifest.cards.map((c, i) => ({ c, i })).filter(({ c }) => inGroup(c.kind)));
  const toCheck = $derived(manifest.cards.filter((c) => concerns(c).length).length);
  const names = $derived(manifest.cards.filter((c) => c.name).length);

  // ---- page preview ----
  let page = $state(1);
  let pageImg = $state('');
  const rendered = new Map<number, string>();
  $effect(() => {
    if (!preview) return;
    const p = page;
    let stale = false;
    const hit = rendered.get(p);
    if (hit) {
      pageImg = hit;
      return;
    }
    pageImg = '';
    preview.render(p, 340).then((url) => {
      rendered.set(p, url);
      if (!stale) pageImg = url;
    });
    return () => (stale = true);
  });
  const isBack = (p: number) => manifest.layout.duplex !== 'none' && p % 2 === 0;
  const boxes = $derived.by(() => {
    const g = pageGrids?.[page - 1];
    if (!g) return [];
    const { xs, ys } = g.grid;
    const cols = xs.length - 1;
    const rows = ys.length - 1;
    const sheet = manifest.layout.duplex === 'none' ? page : Math.ceil(page / 2);
    const out = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let row = r;
        let col = c;
        if (isBack(page)) {
          if (manifest.layout.duplex === 'long') col = cols - 1 - c;
          else row = rows - 1 - r;
        }
        const index = manifest.cards.findIndex((k) => k.sheet === sheet && k.row === row && k.col === col);
        out.push({
          index,
          style: `left:${(xs[c] / g.w) * 100}%;top:${(ys[r] / g.h) * 100}%;width:${((xs[c + 1] - xs[c]) / g.w) * 100}%;height:${((ys[r + 1] - ys[r]) / g.h) * 100}%`,
        });
      }
    }
    return out;
  });

  // ---- card editor ----
  let editing = $state<number | null>(null);
  let dlg = $state<HTMLDialogElement>();
  const card = $derived(editing === null ? null : manifest.cards[editing]);
  $effect(() => {
    if (editing !== null && dlg && !dlg.open) dlg.showModal();
  });
  $effect(() => {
    if (card && card.kind === 'outcome' && !card.tilt) card.tilt = {};
  });
  function open(i: number) {
    if (i >= 0) editing = i;
  }
  function step(d: number) {
    if (editing === null) return;
    editing = (editing + d + manifest.cards.length) % manifest.cards.length;
  }
  function keys(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) return;
    if (e.key === 'ArrowRight') step(1);
    if (e.key === 'ArrowLeft') step(-1);
  }
  const ratio = $derived(`${manifest.image.w} / ${manifest.image.h}`);
  const playsetKind = (k: string) => ['relationship', 'need', 'object', 'location', 'blank'].includes(k);
</script>

{#if preview && pageGrids}
  <section class="col preview-col" aria-labelledby="page-h">
    <div class="head">
      <h2 id="page-h">{t('Page {page} of {pages}', { page, pages: preview.pages })}</h2>
      <span class="mono">{t('Click a box to open its card.')}</span>
    </div>
    <div class="page-wrap">
      <div class="page-back" aria-hidden="true"></div>
      <div class="page" style={`aspect-ratio:${pageGrids[page - 1].w} / ${pageGrids[page - 1].h}`}>
        {#if pageImg}<img src={pageImg} alt={t('Page {page} of the PDF', { page })} />{:else}<span class="mono loading">{t('Drawing page…')}</span>{/if}
        {#each boxes as b}
          <button class="cut" class:empty={b.index < 0} class:on={b.index === editing} style={b.style} disabled={b.index < 0} aria-label={b.index < 0 ? t('Empty cell') : t('Card {n}', { n: b.index + 1 })} onclick={() => open(b.index)}></button>
        {/each}
      </div>
    </div>
    <div class="thumbs" aria-label={t('Pages')}>
      {#each Array(preview.pages) as _, i}
        <button class="thumb" class:back={isBack(i + 1)} class:on={page === i + 1} aria-pressed={page === i + 1} onclick={() => (page = i + 1)}>{i + 1}</button>
      {/each}
    </div>
    {#if manifest.layout.duplex !== 'none'}<span class="mono note">{manifest.layout.duplex === 'long' ? t('White = fronts · dark = backs, mirrored for long-edge duplex') : t('White = fronts · dark = backs, mirrored for short-edge duplex')}</span>{/if}
  </section>
{/if}

<section class="col cards-col" aria-labelledby="cards-h">
  <div class="cards-head">
    <h2 id="cards-h">{manifest.deck === 'engine' ? t('Engine deck') : t('Your playset')} · {plural(manifest.cards.length, ['{n} card', '{n} cards'])}</h2>
    {#if toCheck}<span class="chip bad">{t('{n} to check', { n: toCheck })}</span>{:else}<span class="chip ok">{t('Nothing flagged')}</span>{/if}
  </div>
  <label class="field title-field"><span>{t('Title')}</span><input bind:value={manifest.title} maxlength="100" /></label>

  <div role="tablist" aria-label={t('Card categories')} class="tabs">
    {#each groups as g}
      {@const n = manifest.cards.filter((c) => inGroup(c.kind, g)).length}
      {#if n || g.id !== 'other'}
        <button role="tab" aria-selected={current.id === g.id} class="tab" class:on={current.id === g.id} style={current.id === g.id ? `background:${g.bg};color:${g.fg}` : ''} onclick={() => (tab = g.id)}><span>{g.label} {n}</span></button>
      {/if}
    {/each}
  </div>

  <div role="tabpanel" class="grid" style={`--w:${manifest.layout.orientation === 'landscape' ? 168 : 128}px`}>
    {#each shown as { c, i } (c.id)}
      {@const b = bandOf(c)}
      {@const warn = concerns(c).length > 0}
      <button class="tile" class:warn onclick={() => open(i)}>
        <img src={imageUrl(c.front.image)} alt="" loading="lazy" style={`aspect-ratio:${ratio}`} />
        <span class="band" style={`background:${b.bg};color:${b.fg}`}>{b.label}</span>
        {#if c.kind === 'outcome'}
          <span class="t">{c.tilt?.category ?? ''}{c.tilt?.value ? ` · ${c.tilt.value}` : ''}</span>
          <span class="d">{c.tilt?.text ?? ''}</span>
        {:else}
          <span class="t">{c.title ?? ''}</span>
          <span class="d">{c.detail ?? ''}</span>
        {/if}
        <span class="foot"><span>{c.name ?? ''}</span><span class="mono">{c.code ?? ''}</span></span>
        {#if warn}<span class="flag mono">{t('Check this card')}</span>{/if}
      </button>
    {:else}
      <p class="none">{t('No cards here.')}</p>
    {/each}
  </div>

  <div class="foot-row">
    {#if names && manifest.deck === 'playset'}
      <label class="check"><input type="checkbox" bind:checked={manifest.useNames} /> {plural(names, ['Offer the name on the backs as a character name', 'Offer the {n} names on the backs as character names'])}</label>
    {/if}
  </div>
</section>

<dialog bind:this={dlg} class="card editor" onclose={() => (editing = null)} onkeydown={keys} aria-labelledby="ed-h">
  {#if card && editing !== null}
    {@const b = bandOf(card)}
    <header>
      <h2 id="ed-h">{t('Card {n} of {total}', { n: editing + 1, total: manifest.cards.length })}</h2>
      <span class="band" style={`background:${b.bg};color:${b.fg}`}>{b.label}</span>
      <button class="btn small primary" onclick={() => dlg?.close()}><span>{t('Done')}</span></button>
    </header>
    <div class="faces" class:portrait={manifest.layout.orientation === 'portrait'}>
      <figure><img src={imageUrl(card.front.image)} alt={t('Front of the card')} style={`aspect-ratio:${ratio}`} /><figcaption class="mono">{t('Front')}</figcaption></figure>
      <figure>
        {#if card.back.image}<img src={imageUrl(card.back.image)} alt={t('Back of the card')} style={`aspect-ratio:${ratio}`} />{:else}<div class="noback" style={`aspect-ratio:${ratio}`}>{t('Nothing printed')}</div>{/if}
        <figcaption class="mono">{t('Back')}</figcaption>
      </figure>
    </div>
    {#each concerns(card) as c}<p class="error">{c}</p>{/each}
    <div class="fields">
      <label class="field"><span>{t('Sort into')}</span>
        <select bind:value={card.kind}>{#each kindsFor(manifest) as k}<option value={k}>{KIND[k].label}</option>{/each}</select>
      </label>
      {#if playsetKind(card.kind)}
        <label class="field"><span>{t('Category')}</span><input bind:value={card.title} maxlength="200" /></label>
        <label class="field wide"><span>{t('Detail')}</span><input bind:value={card.detail} maxlength="1000" /></label>
        <label class="field"><span>{t('Name on the back')}</span><input bind:value={card.name} maxlength="80" /></label>
        <label class="field"><span>{t('Code')}</span><input bind:value={card.code} maxlength="24" /></label>
      {:else if card.kind === 'setAside'}
        <label class="field"><span>{t('What it is')}</span>
          <select bind:value={card.role}><option value="cover">{t('Cover')}</option><option value="kickers">{t('Kickers')}</option><option value="other">{t('Other')}</option></select>
        </label>
        <label class="field wide"><span>{t('Heading')}</span><input bind:value={card.title} maxlength="200" /></label>
      {:else if card.kind === 'outcome' && card.tilt}
        <label class="field"><span>{t('Outcome')}</span>
          <select bind:value={card.polarity}><option value="positive">{t('Positive')}</option><option value="negative">{t('Negative')}</option></select>
        </label>
        <label class="field"><span>{t('Tilt value')}</span><input type="number" min="0" max="9" bind:value={card.tilt.value} /></label>
        <label class="field"><span>{t('Tilt category')}</span><input bind:value={card.tilt.category} maxlength="80" /></label>
        <label class="field wide"><span>{t('Tilt text')}</span><input bind:value={card.tilt.text} maxlength="400" /></label>
      {:else if card.kind === 'aftermath'}
        <label class="field"><span>{t('Colour')}</span>
          <select bind:value={card.colour}><option value="red">{t('Red')}</option><option value="blue">{t('Blue')}</option></select>
        </label>
        <label class="field"><span>{t('Total')}</span><input bind:value={card.total} maxlength="12" placeholder={t('e.g. 6-7 or 12+')} /></label>
        <label class="field wide"><span>{t('Text')}</span><input bind:value={card.detail} maxlength="1000" /></label>
      {/if}
    </div>
    <footer>
      <button class="btn small" onclick={() => step(-1)}><span>{t('← Previous')}</span></button>
      <span class="mono">{t('← → keys move between cards')}</span>
      <button class="btn small" onclick={() => step(1)}><span>{t('Next →')}</span></button>
    </footer>
  {/if}
</dialog>

<style>
  .col { min-width: 0; display: flex; flex-direction: column; gap: 14px; }
  .preview-col { flex: 0 1 320px; }
  .cards-col { flex: 1 1 560px; gap: 16px; }
  h2 { font-size: 26px; }
  .head { display: flex; flex-direction: column; gap: 4px; }
  .head .mono { font-size: 11px; letter-spacing: 0.08em; }
  .page-wrap { position: relative; width: 100%; max-width: 350px; align-self: center; }
  .page-back { position: absolute; right: -14px; bottom: -18px; width: 120px; height: 120px; background: var(--pink); transform: rotate(6deg); }
  .page { position: relative; background: var(--paper); border: 3px solid var(--ink); box-shadow: 8px 8px 0 var(--ink); overflow: hidden; }
  .page img { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .loading { position: absolute; inset: 0; display: grid; place-items: center; color: var(--ink); }
  .cut { position: absolute; padding: 0; background: transparent; border: 0; outline: 2px solid var(--pink); outline-offset: -2px; cursor: pointer; }
  .cut:hover, .cut.on { background: rgb(255 62 165 / 0.25); outline-width: 3px; }
  .cut.empty { outline: 2px dashed #9aa3ad; cursor: default; }
  .thumbs { display: flex; flex-wrap: wrap; gap: 4px; padding-top: 8px; }
  .thumb { width: 24px; height: 32px; padding: 0; display: grid; place-items: center; font-family: var(--mono); font-size: 10px; border: 2px solid var(--ink); background: var(--paper); color: var(--ink); cursor: pointer; }
  .thumb.back { background: var(--dim); color: var(--paper); }
  .thumb.on { background: var(--amber); color: var(--ink); box-shadow: 3px 3px 0 var(--ink); }
  .note { font-size: 11px; line-height: 1.5; letter-spacing: 0.06em; }

  .cards-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 20px; }
  .title-field { max-width: 460px; }
  .tabs { display: flex; flex-wrap: wrap; gap: 12px; }
  .tab { height: 42px; padding: 0 12px; transform: skewX(-8deg); border: 3px solid var(--ink); background: var(--paper); color: var(--ink); box-shadow: 3px 3px 0 var(--deep); font-weight: 700; font-size: 15px; text-transform: uppercase; letter-spacing: 0.02em; cursor: pointer; }
  .tab > span { display: inline-block; transform: skewX(8deg); }
  .tab.on { box-shadow: 5px 5px 0 var(--ink); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(var(--w), 1fr)); gap: 18px 14px; }
  .tile { display: flex; flex-direction: column; text-align: left; padding: 0; background: var(--paper); color: var(--ink); border: 2px solid var(--ink); box-shadow: 4px 4px 0 var(--ink); cursor: pointer; font: inherit; min-width: 0; }
  .tile:hover { transform: translate(-1px, -1px); box-shadow: 6px 6px 0 var(--ink); }
  .tile.warn { outline: 4px solid var(--pink); outline-offset: 3px; }
  .tile img { width: 100%; display: block; border-bottom: 2px solid var(--ink); background: #e6dfcb; }
  .band { display: block; font-family: var(--mono); font-size: 10px; letter-spacing: 0.06em; text-transform: uppercase; padding: 3px 8px; border-bottom: 2px solid var(--ink); }
  .tile .t { padding: 6px 8px 0; font-weight: 700; font-size: 15px; line-height: 1.05; text-transform: uppercase; }
  .tile .d { padding: 3px 8px 6px; font-size: 13px; line-height: 1.25; }
  .tile .foot { margin-top: auto; display: flex; justify-content: space-between; gap: 6px; padding: 0 8px 6px; font-size: 13px; }
  .tile .foot .mono { font-size: 10px; }
  .flag { background: var(--ink); color: var(--paper); font-size: 10px; padding: 4px 8px; }
  .none { opacity: 0.8; }
  .foot-row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 20px; padding-top: 14px; border-top: 3px solid var(--muted); }
  .check { flex: 1 1 300px; display: flex; align-items: flex-start; gap: 10px; font-size: 16px; line-height: 1.4; }
  .check input { width: 22px; height: 22px; margin: 0; flex: none; accent-color: var(--amber); }

  .editor { width: min(860px, calc(100vw - 32px)); max-height: calc(100vh - 32px); padding: 0; overflow: auto; }
  .editor::backdrop { background: rgb(7 6 15 / 0.8); }
  .editor header { display: flex; align-items: center; gap: 14px; padding: 16px 20px; border-bottom: 3px solid var(--ink); position: sticky; top: 0; background: var(--paper); z-index: 1; }
  .editor header h2 { font-size: 26px; margin-right: auto; }
  .editor .band { border: 2px solid var(--ink); }
  .faces { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; padding: 18px 20px 6px; }
  .faces.portrait { grid-template-columns: repeat(2, minmax(0, 260px)); justify-content: center; }
  figure { margin: 0; display: flex; flex-direction: column; gap: 6px; }
  figure img, .noback { width: 100%; display: block; border: 2px solid var(--ink); box-shadow: 4px 4px 0 var(--ink); background: #e6dfcb; }
  .noback { display: grid; place-items: center; font-size: 15px; color: #5b6470; }
  figcaption { font-size: 11px; }
  .editor .error { margin: 8px 20px 0; }
  .fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px 18px; padding: 16px 20px; }
  .fields .wide { grid-column: 1 / -1; }
  .editor footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 20px 18px; border-top: 3px solid var(--ink); }
  .editor footer .mono { font-size: 11px; }
</style>
