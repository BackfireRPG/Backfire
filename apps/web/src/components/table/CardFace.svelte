<script lang="ts">
  // One card. "art" shows the real card picture (hands, Tilt, Aftermath); "header" shows the
  // top strip of the picture and then the card's words in the table's type (pair tiles), and
  // falls back to the picture when the card has no words (a scanned PDF). A card with no picture
  // (typed in the playset creator) is drawn from its words: a coloured band, a heading, a text.
  import type { CardInfo } from '@backfire/protocol';
  import { bandOf, KIND } from '../../lib/cards';
  import { cardName } from '../../lib/game';
  import { t } from '../../lib/text';

  let {
    info,
    ratio = 0.71,
    mode = 'art',
    onclick,
    selected = false,
    title,
  }: {
    info: CardInfo | undefined;
    /** Card height ÷ width. */
    ratio?: number;
    mode?: 'art' | 'header';
    onclick?: () => void;
    selected?: boolean;
    title?: string;
  } = $props();

  // An Outcome's words are its Tilt; other cards have a heading and a detail.
  const head = $derived(info?.kind === 'outcome' ? [info.tilt?.category, info.tilt?.value ? `· ${info.tilt.value}` : ''].filter(Boolean).join(' ') : (info?.title ?? ''));
  const body = $derived(info?.kind === 'outcome' ? (info.tilt?.text ?? '') : (info?.detail ?? ''));
  const words = $derived(Boolean(head || body));
  const useHeader = $derived(mode === 'header' && words);
  const share = $derived(ratio > 1 ? 0.17 : 0.3);
  const label = $derived(title ?? cardName(info));
  const band = $derived(info ? bandOf(info) : KIND.setAside);
</script>

<svelte:element this={onclick ? 'button' : 'div'} class="face" class:header={useHeader} class:selected {onclick} type={onclick ? 'button' : undefined} aria-label={label} title={label} role={onclick ? undefined : 'img'}>
  {#if !info}
    <span class="missing" style={`aspect-ratio: ${1 / ratio}`}>{t('Card missing from the playset')}</span>

  {:else if useHeader}
    {#if info.front}
      <span class="strip" style={`background-image: url('${info.front}'); aspect-ratio: ${1 / (ratio * share)}`}></span>
    {:else}
      <span class="band" style={`background:${band.bg};color:${band.fg}`}>{band.label}</span>
    {/if}
    <span class="t">{head}</span>
    <span class="d">{body}</span>
  {:else if info.front}
    <img src={info.front} alt="" loading="lazy" style={`aspect-ratio: ${1 / ratio}`} />
  {:else}
    <span class="band" style={`background:${band.bg};color:${band.fg}`}>{band.label}</span>
    <span class="t">{head}</span>
    <span class="d">{body}</span>
  {/if}
</svelte:element>

<style>
  .face { display: flex; flex-direction: column; width: 100%; padding: 0; margin: 0; border: 2px solid var(--ink); background: var(--paper); color: var(--ink); text-align: left; font: inherit; overflow: hidden; }
  button.face { cursor: pointer; }
  button.face:hover { outline: 3px solid var(--amber); outline-offset: 1px; }
  button.face:focus-visible { outline: 4px solid var(--amber); outline-offset: 2px; }
  .face.selected { outline: 4px solid var(--pink); outline-offset: 2px; }
  img { display: block; width: 100%; height: auto; object-fit: cover; background: #e6dfcb; }
  .strip { display: block; width: 100%; background-repeat: no-repeat; background-size: 100% auto; background-position: top center; border-bottom: 2px solid var(--ink); }
  .band { display: block; font-family: var(--mono); font-size: 10px; letter-spacing: 0.06em; text-transform: uppercase; padding: 3px 7px; border-bottom: 2px solid var(--ink); }
  .t { padding: 5px 7px 0; font-weight: 700; font-size: 14px; line-height: 1.05; text-transform: uppercase; overflow-wrap: anywhere; }
  .d { padding: 2px 7px 7px; font-size: 13px; line-height: 1.25; overflow-wrap: anywhere; }
  .missing { display: grid; place-items: center; padding: 8px; font-size: 12px; text-align: center; background: #e6dfcb; }
</style>
