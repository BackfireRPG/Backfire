<script lang="ts">
  // Import a playset: pick a print-and-play PDF, the importer finds and cuts out the cards in
  // this browser, the host checks and fixes them, and saving uploads them to the server.
  import { onDestroy } from 'svelte';
  import type { PlaysetManifest, PlaysetSummary } from '@backfire/protocol';
  import type { ImportResult } from '@backfire/pdf-import';
  import { api, ApiError } from '../lib/api';
  import { tidy } from '../lib/cards';
  import { plural, t } from '../lib/text';
  import { importInBrowser, openPreview, type Duplex } from '../lib/importer';
  import SourcePanel from '../components/SourcePanel.svelte';
  import Review from '../components/Review.svelte';

  type Stage = 'pick' | 'working' | 'review' | 'saving' | 'saved';
  let stage = $state<Stage>('pick');
  let error = $state('');
  let file = $state<File | null>(null);
  let data: Uint8Array | null = null;
  let duplex = $state<Duplex>('auto');
  let progress = $state({ done: 0, total: 1, step: 'Opening the PDF' });
  let result = $state.raw<ImportResult | null>(null);
  let manifest = $state<PlaysetManifest | null>(null);
  let preview = $state.raw<Awaited<ReturnType<typeof openPreview>> | null>(null);
  let urls = new Map<string, string>();
  let keepPdf = $state(true);
  let saving = $state({ done: 0, total: 1 });
  let saved = $state<PlaysetSummary | null>(null);
  let existing = $state<PlaysetSummary[]>([]);
  let input = $state<HTMLInputElement>();
  let dragging = $state(false);

  api.playsets().then((p) => (existing = p)).catch(() => {});

  function clear() {
    for (const u of urls.values()) URL.revokeObjectURL(u);
    urls = new Map();
    preview?.close();
    preview = null;
  }
  onDestroy(clear);

  async function run() {
    if (!file || !data) return;
    clear();
    stage = 'working';
    error = '';
    progress = { done: 0, total: 1, step: 'Opening the PDF' };
    try {
      const r = await importInBrowser(data, file.name, { duplex, onProgress: (done, total, step) => (progress = { done, total, step }) });
      for (const [path, bytes] of r.images) urls.set(path, URL.createObjectURL(bytes instanceof Blob ? bytes : new Blob([bytes as BlobPart])));
      result = r;
      manifest = { ...(r.manifest as PlaysetManifest), useNames: true };
      stage = 'review';
      preview = await openPreview(data);
    } catch (e) {
      error = t('Couldn’t find the cards in this PDF. {error}', { error: (e as Error).message });
      stage = 'pick';
    }
  }

  async function choose(f: File | undefined | null) {
    if (!f) return;
    if (f.type && f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')) return (error = t('That isn’t a PDF.'));
    file = f;
    data = new Uint8Array(await f.arrayBuffer());
    duplex = 'auto';
    run();
  }

  function onDuplex(d: Duplex) {
    if (manifest && JSON.stringify(manifest.cards) !== JSON.stringify(result?.manifest.cards) && !confirm(t('Reading the PDF again undoes your changes to the cards. Go ahead?'))) return;
    duplex = d;
    run();
  }

  async function save(replace = false) {
    if (!manifest || !result || !file) return;
    const { slugify } = await import('@backfire/pdf-import');
    const m = tidy($state.snapshot(manifest) as PlaysetManifest);
    if (!m.title) return (error = t('Give the playset a title.'));
    m.id = slugify(m.title);
    error = '';
    let upload = '';
    try {
      const started = await api.startUpload({ manifest: m, replace, withSource: keepPdf });
      upload = started.upload;
      stage = 'saving';
      saving = { done: 0, total: started.files.length };
      const queue = [...started.files];
      const worker = async () => {
        for (let path = queue.shift(); path; path = queue.shift()) {
          const isPdf = path.endsWith('.pdf');
          const blob = isPdf ? file! : (result!.images.get(path) as Blob);
          await api.uploadFile(upload, path, blob, isPdf ? 'application/pdf' : path.endsWith('.jpg') ? 'image/jpeg' : 'image/webp');
          saving.done++;
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      saved = await api.finishUpload(upload);
      stage = 'saved';
    } catch (e) {
      if (upload) api.abortUpload(upload).catch(() => {});
      stage = 'review';
      if (e instanceof ApiError && e.exists) {
        if (confirm(t('A playset called “{title}” is already saved. Replace it with this one?', { title: m.title }))) return save(true);
        error = t('Not saved. Change the title to keep both.');
        return;
      }
      error = (e as Error).message;
    }
  }

  const imageUrl = (path: string) => urls.get(path) ?? '';
  /** What was saved: "36 cards, 12 character names, and the PDF." */
  function savedLine(s: PlaysetSummary) {
    const cards = plural(s.cards, ['{n} card', '{n} cards']);
    const names = plural(s.names, ['{n} character name', '{n} character names']);
    if (s.names && s.hasSource) return t('{cards}, {names}, and the PDF.', { cards, names });
    if (s.names) return t('{cards}, {names}.', { cards, names });
    if (s.hasSource) return t('{cards}, and the PDF.', { cards });
    return t('{cards}.', { cards });
  }
  const pct = $derived(Math.round((progress.done / Math.max(1, progress.total)) * 100));
</script>

<header class="topbar">
  <a class="logo" href="/"><span>BACKFIRE</span></a>
  <div class="actions">
    <a class="btn small ghost" href="/"><span>{t('← Host page')}</span></a>
    {#if stage === 'review'}<button class="btn primary" onclick={() => save()}><span>{t('Save playset →')}</span></button>{/if}
  </div>
</header>

<main class="page wide">
  <div class="intro">
    <h1>{t('Import a playset')}</h1>
  </div>

  {#if error}<p class="error" role="alert">{error}</p>{/if}

  {#if stage === 'pick'}
    <input bind:this={input} type="file" accept="application/pdf,.pdf" class="visually-hidden" onchange={(e) => choose(e.currentTarget.files?.[0])} />
    <button
      class="drop card"
      class:dragging
      onclick={() => input?.click()}
      ondragover={(e) => {
        e.preventDefault();
        dragging = true;
      }}
      ondragleave={() => (dragging = false)}
      ondrop={(e) => {
        e.preventDefault();
        dragging = false;
        choose(e.dataTransfer?.files[0]);
      }}
    >
      <svg width="54" height="66" viewBox="0 0 36 44" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M3 3h20l10 10v28H3z"></path><path d="M23 3v10h10"></path><path d="M18 34V20M12 26l6-6 6 6"></path></svg>
      <span class="big">{t('Choose a PDF')}</span>
      <span>{t('or drop it here')}</span>
      <span class="mono">{t('Playset or Engine deck PDF')}</span>
    </button>
  {:else if stage === 'working'}
    <section class="card working" aria-live="polite">
      <h2>{file?.name}</h2>
      <p>{t(progress.step)}… {pct}%</p>
      <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={pct}><div style={`width:${pct}%`}></div></div>
      <p class="note">{t('Large PDFs can take a minute or two. Keep this tab open.')}</p>
    </section>
  {:else if stage === 'saved' && saved}
    <section class="card working">
      <h2>{t('Saved: {title}', { title: saved.title })}</h2>
      <p>{savedLine(saved)}</p>
      <div class="row">
        <a class="btn primary" href="/"><span>{t('Back to the host page')}</span></a>
        <a class="btn" href="/import"><span>{t('Import another')}</span></a>
      </div>
    </section>
  {:else if manifest && result}
    <div class="cols">
      <div class="left">
        <SourcePanel bind:manifest {duplex} {onDuplex} onOtherFile={() => ((stage = 'pick'), clear())} />
        <label class="check"><input type="checkbox" bind:checked={keepPdf} /> {t('Keep a copy of the PDF')}</label>
      </div>
      <Review bind:manifest {imageUrl} {preview} pageGrids={result.pages} />
    </div>
    {#if stage === 'saving'}
      <div class="overlay" role="status">
        <section class="card working">
          <h2>{t('Saving…')}</h2>
          <p>{t('{done} of {total} files', { done: saving.done, total: saving.total })}</p>
          <div class="bar"><div style={`width:${(saving.done / saving.total) * 100}%`}></div></div>
        </section>
      </div>
    {/if}
  {/if}
</main>

<style>
  .wide { max-width: 1376px; }
  .actions { display: flex; align-items: center; gap: 16px; }
  .intro { display: flex; flex-direction: column; gap: 10px; margin: 8px 0 28px; }
  .intro h1 { font-size: 64px; line-height: 0.95; }
  .error { margin-bottom: 24px; max-width: 760px; }
  .drop { width: 100%; max-width: 640px; min-height: 260px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; cursor: pointer; border-style: dashed; font: inherit; font-size: 17px; }
  .drop.dragging, .drop:hover { background: var(--cream); }
  .drop .big { font-weight: 700; font-size: 32px; text-transform: uppercase; }
  .working { max-width: 640px; padding: 24px 28px; display: flex; flex-direction: column; gap: 12px; }
  .working h2 { font-size: 30px; overflow-wrap: anywhere; }
  .bar { height: 22px; border: 3px solid var(--ink); background: var(--paper); }
  .bar > div { height: 100%; background: var(--pink); transition: width 0.3s; }
  .row { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 8px; }
  .cols { display: flex; flex-wrap: wrap; gap: 32px; align-items: flex-start; }
  .left { flex: 0 1 280px; min-width: 0; display: flex; flex-direction: column; gap: 22px; }
  .check { display: flex; align-items: flex-start; gap: 10px; font-size: 15px; line-height: 1.4; }
  .check input { width: 22px; height: 22px; margin: 0; flex: none; accent-color: var(--amber); }
  .overlay { position: fixed; inset: 0; background: rgb(7 6 15 / 0.8); display: grid; place-items: center; z-index: 30; }
  .overlay .working { width: min(480px, 90vw); }
</style>
