<script lang="ts">
  // A saved playset: check its cards again and fix sorting, text and names. The images stay;
  // to cut the cards differently, import the PDF again. Typed decks open in the playset creator.
  import PlaysetCreator from './PlaysetCreator.svelte';
  import type { PlaysetManifest } from '@backfire/protocol';
  import { api } from '../lib/api';
  import { tidy } from '../lib/cards';
  import { t } from '../lib/text';
  import SourcePanel from '../components/SourcePanel.svelte';
  import Review from '../components/Review.svelte';

  let { id }: { id: string } = $props();
  let manifest = $state<PlaysetManifest | null>(null);
  let typed = $state<PlaysetManifest | null>(null);
  let base = $state('');
  let hasSource = $state(false);
  let error = $state('');
  let note = $state('');
  let busy = $state(false);
  let savedJson = '';

  api
    .playset(id)
    .then((d) => {
      if (d.manifest.origin === 'typed') return void (typed = d.manifest);
      manifest = { ...d.manifest, useNames: d.manifest.useNames ?? true };
      savedJson = JSON.stringify(manifest);
      base = d.base;
      hasSource = d.hasSource;
    })
    .catch((e) => (error = (e as Error).message));
  const changed = $derived(manifest ? JSON.stringify(manifest) !== savedJson : false);

  // Leaving with unsaved changes asks first.
  $effect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (changed) e.preventDefault();
    };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  });

  async function save() {
    if (!manifest) return;
    const m = tidy($state.snapshot(manifest) as PlaysetManifest);
    if (!m.title) return (error = t('Give the playset a title.'));
    busy = true;
    error = '';
    try {
      const d = await api.updatePlayset(id, m);
      manifest = { ...d.manifest, useNames: d.manifest.useNames ?? true };
      savedJson = JSON.stringify(manifest);
      note = t('Saved.');
      setTimeout(() => (note = ''), 2500);
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  async function remove() {
    if (!manifest || !confirm(t('Remove “{title}” and its card images from the server?', { title: manifest.title }))) return;
    await api.deletePlayset(id);
    location.href = '/';
  }
</script>

{#if typed}
  <PlaysetCreator initial={typed} />
{:else}
<header class="topbar">
  <a class="logo" href="/"><span>BACKFIRE</span></a>
  <div class="actions">
    {#if note}<span class="chip ok">{note}</span>{/if}
    <a class="btn small ghost" href="/"><span>{t('← Host page')}</span></a>
    {#if manifest}<button class="btn primary" onclick={save} disabled={busy || !changed}><span>{changed ? t('Save changes') : t('No changes')}</span></button>{/if}
  </div>
</header>

<main class="page wide">
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if manifest}
    <div class="intro">
      <h1>{manifest.title}</h1>
    </div>
    <div class="cols">
      <div class="left">
        <SourcePanel bind:manifest />
        <div class="links">
          {#if hasSource}<a class="btn small" href={`${base}source.pdf`} download={manifest.source.file}><span>{t('Download the PDF')}</span></a>{/if}
          <button class="btn small" onclick={remove}><span>{t('Remove playset')}</span></button>
        </div>
      </div>
      <Review bind:manifest imageUrl={(p) => (p ? base + p : '')} />
    </div>
  {:else if !error}
    <p class="mono">{t('Loading…')}</p>
  {/if}
</main>
{/if}

<style>
  .wide { max-width: 1376px; }
  .actions { display: flex; align-items: center; gap: 16px; }
  .intro { display: flex; flex-direction: column; gap: 10px; margin: 8px 0 28px; }
  .intro h1 { font-size: 56px; line-height: 0.95; }
  .error { margin-bottom: 24px; max-width: 760px; }
  .cols { display: flex; flex-wrap: wrap; gap: 32px; align-items: flex-start; }
  .left { flex: 0 1 280px; min-width: 0; display: flex; flex-direction: column; gap: 22px; }
  .links { display: flex; flex-wrap: wrap; gap: 12px; }
</style>
