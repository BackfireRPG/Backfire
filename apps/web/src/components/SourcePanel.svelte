<script lang="ts">
  // The left column of the review screen: which PDF, what the importer found in it,
  // and the few things the host can set for the whole playset.
  import type { PlaysetManifest } from '@backfire/protocol';
  import type { Duplex } from '../lib/importer';
  import { plural, t } from '../lib/text';

  let {
    manifest = $bindable(),
    duplex,
    onDuplex,
    onOtherFile,
  }: {
    manifest: PlaysetManifest;
    /** Import only: how backs were matched, and a way to try another way. */
    duplex?: Duplex;
    onDuplex?: (d: Duplex) => void;
    onOtherFile?: () => void;
  } = $props();

  const mm = (pt: number) => Math.round((pt * 25.4) / 72);
  const paper = $derived.by(() => {
    const { w, h } = manifest.source.pageSize;
    const [a, b] = [Math.min(w, h), Math.max(w, h)];
    if (Math.abs(a - 595) < 6 && Math.abs(b - 842) < 6) return 'A4';
    if (Math.abs(a - 612) < 6 && Math.abs(b - 792) < 6) return 'US Letter';
    return `${mm(a)} × ${mm(b)} mm`;
  });
  const sheets = $derived(manifest.layout.duplex === 'none' ? manifest.source.pages : manifest.source.pages / 2);
  const copied = $derived(manifest.layout.gridMethod.flatMap((g, i) => (g === 'lines' ? [] : [i + 1])));
  const BACKS: Record<string, string> = $derived({
    auto: t('Find out from the PDF'),
    long: t('Every other page, flipped on the long edge'),
    short: t('Every other page, flipped on the short edge'),
    none: t('No backs (single-sided)'),
  });
</script>

<section class="col" aria-label={t('Source PDF')}>
  <div class="file-wrap">
    <div class="file-back" aria-hidden="true"></div>
    <div class="file card">
      <svg width="34" height="42" viewBox="0 0 36 44" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M3 3h20l10 10v28H3z"></path><path d="M23 3v10h10"></path><path d="M9 25h18M9 31h12"></path></svg>
      <div class="file-text">
        <span class="fname">{manifest.source.file}</span>
        <span class="mono">{plural(manifest.source.pages, ['{n} page', '{n} pages'])} · {paper}{manifest.layout.duplex !== 'none' ? ` · ${plural(sheets, ['{n} front + {n} back', '{n} fronts + {n} backs'])}` : ''}</span>
        {#if onOtherFile}<button class="btn small" onclick={onOtherFile}><span>{t('Other file')}</span></button>{/if}
      </div>
    </div>
  </div>

  <div class="card box">
    <h2>{t('Detection')}</h2>
    <dl>
      <dt class="mono">{t('Card layout')}</dt>
      <dd>{copied.length ? t('{cols} × {rows} per page', { cols: manifest.layout.cols, rows: manifest.layout.rows }) : t('{cols} × {rows} per page (cut lines found)', { cols: manifest.layout.cols, rows: manifest.layout.rows })}</dd>
      <dt class="mono">{t('Card size')}</dt>
      <dd>{manifest.layout.orientation === 'portrait' ? t('{w} × {h} mm, portrait', { w: mm(manifest.layout.card.w), h: mm(manifest.layout.card.h) }) : t('{w} × {h} mm, landscape', { w: mm(manifest.layout.card.w), h: mm(manifest.layout.card.h) })}</dd>
    </dl>
    {#if onDuplex}
      <label class="field"><span>{t('Card backs')}</span>
        <select value={duplex} onchange={(e) => onDuplex(e.currentTarget.value as Duplex)}>
          {#each Object.entries(BACKS) as [v, label]}<option value={v}>{label}</option>{/each}
        </select>
        {#if duplex === 'auto'}<small>{t('Found: {what}', { what: BACKS[manifest.layout.duplex].toLowerCase() })}</small>{/if}
      </label>
    {:else}
      <dl><dt class="mono">{t('Card backs')}</dt><dd>{BACKS[manifest.layout.duplex]}</dd></dl>
    {/if}
    <label class="field"><span>{t('Deck')}</span>
      <select bind:value={manifest.deck}>
        <option value="playset">{t('A playset')}</option>
        <option value="engine">{t('The Engine deck')}</option>
      </select>
    </label>
    <label class="field"><span>{t('Language')}</span>
      <select bind:value={manifest.lang}>
        <option value="en">{t('English')}</option>
        <option value="pl">Polski</option>
      </select>
    </label>
  </div>

  <div class="status" role="status">
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><path d="M4 12l5 5L20 6"></path></svg>
    <span>{t('{cards} on {sheets}', { cards: plural(manifest.cards.length, ['{n} card', '{n} cards']), sheets: plural(sheets, ['{n} sheet', '{n} sheets']) })}</span>
  </div>

  {#if manifest.warnings.length}
    <div class="card box warn">
      <h3 class="mono">{t('Worth a look')}</h3>
      <ul>{#each manifest.warnings as w}<li>{w}</li>{/each}</ul>
    </div>
  {/if}
</section>

<style>
  .col { min-width: 0; display: flex; flex-direction: column; gap: 22px; }
  .file-wrap { position: relative; padding: 18px 0 0 10px; }
  .file-back { position: absolute; left: 0; top: 0; width: 150px; height: 110px; background: var(--pink); transform: rotate(-6deg); }
  .file { position: relative; display: flex; gap: 14px; align-items: flex-start; padding: 16px; transform: rotate(-1deg); }
  .file svg { flex: none; }
  .file-text { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .fname { font-weight: 700; font-size: 18px; line-height: 1.15; overflow-wrap: anywhere; }
  .file-text .mono { font-size: 11px; line-height: 1.5; letter-spacing: 0.06em; }
  .file-text .btn { align-self: flex-start; margin-top: 6px; }
  .box { display: flex; flex-direction: column; gap: 14px; padding: 18px; }
  .box h2 { font-size: 26px; }
  dl { margin: 0; display: grid; gap: 4px; }
  dt { font-size: 11px; }
  dd { margin: 0 0 8px; font-size: 17px; }
  .status { display: flex; align-items: center; gap: 12px; background: var(--amber); color: var(--ink); border: 3px solid var(--ink); box-shadow: 6px 6px 0 var(--ink); padding: 12px 14px; }
  .status svg { flex: none; }
  .status span { font-weight: 700; font-size: 20px; line-height: 1.1; text-transform: uppercase; }
  .warn h3 { font-size: 12px; }
  .warn ul { margin: 0; padding-left: 18px; font-size: 14px; line-height: 1.4; }
</style>
