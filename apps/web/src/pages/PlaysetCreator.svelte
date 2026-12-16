<script lang="ts">
  // The playset creator: a playset or an Engine deck typed in by the host, card by card or as a
  // pasted list. New ones open at /playsets/new (?deck=engine for an Engine deck); saved ones open
  // here again from their page (PlaysetEdit hands typed decks over). The workings are in lib/typed.ts.
  import type { CardKind, PlaysetCard, PlaysetManifest, PlaysetSummary } from '@backfire/protocol';
  import { tick, untrack } from 'svelte';
  import { api } from '../lib/api';
  import { bandOf, KIND } from '../lib/cards';
  import { t } from '../lib/text';
  import { blankCard, categoryOf, GROUPED, groupCards, idFor, insertIndex, isEmpty, knownCategory, nextId, parseLines, pasteFormat, problems, setCategory, TYPED_KINDS, typedManifest, type Deck, type Group } from '../lib/typed';

  let { initial = null, newDeck = 'playset' }: { initial?: PlaysetManifest | null; newDeck?: Deck } = $props();

  // Outcomes keep their Tilt in an object the fields bind to.
  const ready = (cards: PlaysetCard[]) => cards.map((c) => (c.kind === 'outcome' && !c.tilt ? { ...c, tilt: {} } : c));

  // The page reads its props once: a saved deck to edit, or the kind of new deck.
  const start = untrack(() => ({ m: initial, deck: initial?.deck ?? newDeck }));
  let id = $state(start.m?.id ?? '');
  let deck = $state<Deck>(start.deck);
  let title = $state(start.m?.title ?? '');
  let cards = $state<PlaysetCard[]>(ready(start.m?.cards ?? []));
  let useNames = $state(start.m?.useNames ?? true);
  let tab = $state<CardKind>(TYPED_KINDS[start.deck][0]);
  let others = $state<PlaysetSummary[]>([]);
  let error = $state('');
  let note = $state('');
  let busy = $state(false);
  let pasteText = $state('');
  let pasteNote = $state('');
  let newCategory = $state('');

  const snapshot = () => JSON.stringify({ deck, title, cards, useNames });
  let savedJson = $state(untrack(() => (start.m ? snapshot() : JSON.stringify({ deck: start.deck, title: '', cards: [], useNames: true }))));
  const changed = $derived(snapshot() !== savedJson);
  const kinds = $derived(TYPED_KINDS[deck]);
  const here = $derived(cards.map((c, i) => ({ c, i })).filter(({ c }) => c.kind === tab));
  // Playset cards and Outcomes are typed under their category: the category is named once.
  const grouped = $derived(GROUPED.includes(tab));
  const groups = $derived(grouped ? groupCards(cards, tab) : []);
  const names = $derived(cards.filter((c) => c.name?.trim()).length);
  const issues = $derived(problems(deck, title, cards));
  const outcomes = $derived({
    positive: cards.filter((c) => c.kind === 'outcome' && c.polarity === 'positive' && !isEmpty(c)).length,
    negative: cards.filter((c) => c.kind === 'outcome' && c.polarity === 'negative' && !isEmpty(c)).length,
  });

  api.playsets().then((p) => (others = p)).catch(() => {});

  // Leaving with unsaved changes asks first.
  $effect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (changed) e.preventDefault();
    };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  });

  function switchDeck(d: Deck) {
    if (d === deck) return;
    if (cards.some((c) => !isEmpty(c)) && !confirm(t('Switch to the other kind of deck? The cards typed so far are dropped.'))) return;
    deck = d;
    cards = [];
    tab = TYPED_KINDS[d][0];
  }

  async function focusCard(cardId: string) {
    await tick();
    const row = document.querySelector<HTMLElement>(`[data-card="${cardId}"]`);
    row?.querySelector<HTMLElement>('[data-first]')?.focus() ?? row?.querySelector<HTMLElement>('input, select')?.focus();
  }

  /**
   * A new card of this kind. Like `after`, if given: the same category, and for an Outcome the
   * same sign, for an Aftermath card the same colour. It goes after the last card of its category.
   */
  function addCard(kind: CardKind = tab, after?: PlaysetCard, category?: string) {
    const card = blankCard(kind, nextId(cards));
    if (GROUPED.includes(kind)) setCategory(card, category ?? (after ? categoryOf(after) : ''));
    if (after?.polarity) card.polarity = after.polarity;
    if (after?.colour) card.colour = after.colour;
    cards.splice(insertIndex(cards, card), 0, card);
    void focusCard(card.id);
  }

  function removeCard(i: number) {
    if (!isEmpty(cards[i]) && !confirm(t('Remove this card?'))) return;
    cards.splice(i, 1);
  }

  // Enter in a card's fields starts the next card (in the same category), for typing a deck in one go.
  function rowKeys(e: KeyboardEvent, card: PlaysetCard) {
    if (e.key !== 'Enter' || e.shiftKey || (e.target as HTMLElement).tagName === 'SELECT') return;
    e.preventDefault();
    addCard(card.kind, card);
  }

  // A new category starts with one empty card in it; one that exists already just gets the card.
  function addCategory(e: SubmitEvent) {
    e.preventDefault();
    const name = newCategory.trim();
    if (!name) return;
    addCard(tab, undefined, knownCategory(cards, tab, name));
    newCategory = '';
  }

  // Renaming a category renames all its cards; a name another category has joins the two.
  function rename(g: Group, value: string) {
    const name = knownCategory(cards.filter((c) => !g.items.some((x) => x.c.id === c.id)), tab, value);
    for (const { c } of g.items) setCategory(c, name);
  }

  // Enter in a category's name moves on to its first card.
  function nameKeys(e: KeyboardEvent & { currentTarget: HTMLInputElement }, g: Group) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    rename(g, e.currentTarget.value);
    void focusCard(g.items[0].c.id);
  }

  function removeGroup(g: Group) {
    if (g.items.some(({ c }) => !isEmpty(c)) && !confirm(g.name ? t('Remove “{name}” and all its cards?', { name: g.name }) : t('Remove these cards?'))) return;
    const gone = new Set(g.items.map(({ c }) => c.id));
    cards = cards.filter((c) => !gone.has(c.id));
  }

  function addPasted() {
    const first = Number(nextId(cards).slice(1));
    const { cards: found, skipped } = parseLines(tab, pasteText, first);
    for (const card of found) cards.splice(insertIndex(cards, card), 0, card);
    pasteText = skipped.map((s) => s.line).join('\n');
    pasteNote = skipped.length
      ? t('Added {n}. These lines couldn’t be read and stay in the box: {why}', { n: found.length, why: [...new Set(skipped.map((s) => t(s.why)))].join(' ') })
      : t('Added {n}.', { n: found.length });
  }

  async function save() {
    if (issues.length) return (error = issues.map((i) => t(i.text, i.vars)).join(' '));
    busy = true;
    error = '';
    try {
      const saveId = id || idFor(title, others.map((p) => p.id));
      const manifest = typedManifest({ id: saveId, title, deck, cards: $state.snapshot(cards) as PlaysetCard[], useNames });
      if (id) {
        const d = await api.updatePlayset(id, manifest);
        cards = ready(d.manifest.cards);
        savedJson = snapshot();
        note = t('Saved.');
        setTimeout(() => (note = ''), 2500);
      } else {
        const started = await api.startUpload({ manifest });
        await api.finishUpload(started.upload);
        savedJson = snapshot();
        location.href = `/playsets/${saveId}`;
      }
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  async function remove() {
    if (!id || !confirm(t('Remove “{title}” from the server?', { title }))) return;
    await api.deletePlayset(id);
    savedJson = snapshot();
    location.href = '/';
  }

  const tabLabel: Record<string, () => string> = {
    relationship: () => t('Relationships'),
    need: () => t('Needs'),
    object: () => t('Objects'),
    location: () => t('Locations'),
    outcome: () => t('Outcomes'),
    aftermath: () => t('Aftermath'),
    letsNot: () => t('Let’s Not'),
  };
  const help: Partial<Record<string, () => string>> = {
    outcome: () => t('The usual pool is 2 positive and 2 negative Outcomes per player: 12 of each for 6 players.'),
    aftermath: () => t('Blue goes with a positive total, red with a negative one.'),
  };
</script>

<header class="topbar">
  <a class="logo" href="/"><span>BACKFIRE</span></a>
  <div class="actions">
    {#if note}<span class="chip ok">{note}</span>{/if}
    <a class="btn small ghost" href="/"><span>{t('← Host page')}</span></a>
    <button class="btn primary" onclick={save} disabled={busy || (Boolean(id) && !changed)}><span>{busy ? t('Saving…') : id ? (changed ? t('Save changes') : t('No changes')) : t('Save')}</span></button>
  </div>
</header>

<main class="page wide">
  <div class="intro">
    <h1>{id ? title || t('Untitled') : deck === 'engine' ? t('New Engine deck') : t('New playset')}</h1>
  </div>

  {#if error}<p class="error" role="alert">{error}</p>{/if}

  <div class="top">
    <label class="field title-field"><span>{t('Title')}</span><input bind:value={title} maxlength="100" placeholder={deck === 'engine' ? t('My Engine deck') : t('My playset')} /></label>
    {#if !id}
      <div class="field">
        <span>{t('Kind of deck')}</span>
        <div class="seg">
          <button type="button" class:on={deck === 'playset'} aria-pressed={deck === 'playset'} onclick={() => switchDeck('playset')}>{t('Playset')}</button>
          <button type="button" class:on={deck === 'engine'} aria-pressed={deck === 'engine'} onclick={() => switchDeck('engine')}>{t('Engine deck')}</button>
        </div>
      </div>
    {/if}
  </div>

  <div role="tablist" aria-label={t('Card categories')} class="tabs">
    {#each kinds as k}
      {@const n = cards.filter((c) => c.kind === k).length}
      <button role="tab" aria-selected={tab === k} class="tab" class:on={tab === k} style={tab === k ? `background:${KIND[k].bg};color:${KIND[k].fg}` : ''} onclick={() => { tab = k; pasteNote = ''; newCategory = ''; }}><span>{tabLabel[k]()} {n}</span></button>
    {/each}
  </div>

  <div class="card sheet" role="tabpanel" aria-label={tabLabel[tab]()}>
    {#if deck === 'engine' && help[tab]}<p class="note">{help[tab]!()}</p>{/if}
    {#if tab === 'outcome'}<p class="mono count">{t('{pos} positive · {neg} negative', { pos: outcomes.positive, neg: outcomes.negative })}</p>{/if}

    {#if grouped}
      {#each groups as g (g.key)}
        <section class="group" aria-label={g.name || t('No category')}>
          <div class="ghead">
            <label class="field gname"><span>{tab === 'outcome' ? t('Tilt category') : t('Category')}</span>
              <input value={g.name} maxlength={tab === 'outcome' ? 80 : 200} placeholder={t('Name this category')} onchange={(e) => rename(g, e.currentTarget.value)} onkeydown={(e) => nameKeys(e, g)} />
            </label>
            <button class="remove" type="button" aria-label={g.name ? t('Remove “{name}” and all its cards', { name: g.name }) : t('Remove these cards')} title={t('Remove the category')} onclick={() => removeGroup(g)}>✕</button>
          </div>
          <ol class="rows">
            {#each g.items as { c, i, n } (c.id)}
              <!-- svelte-ignore a11y_no_noninteractive_element_interactions (keys come from the fields inside) -->
              <li class="row" data-card={c.id} onkeydown={(e) => rowKeys(e, c)}>
                <span class="num mono" style={`background:${bandOf(c).bg};color:${bandOf(c).fg}`}>{n}</span>
                {#if c.kind === 'outcome' && c.tilt}
                  <label class="field f-sel"><span>{t('Outcome')}</span>
                    <select bind:value={c.polarity}><option value="positive">{t('Positive')}</option><option value="negative">{t('Negative')}</option></select>
                  </label>
                  <label class="field f-wide"><span>{t('Tilt text')}</span><input data-first bind:value={c.tilt.text} maxlength="400" /></label>
                  <label class="field f-num"><span>{t('Tilt value')}</span><input type="number" min="0" max="9" bind:value={c.tilt.value} /></label>
                {:else}
                  <label class="field f-wide"><span>{t('Detail')}</span><input data-first bind:value={c.detail} maxlength="1000" /></label>
                  <label class="field f-mid"><span>{t('Name on the back')}</span><input bind:value={c.name} maxlength="80" /></label>
                {/if}
                <button class="remove" type="button" aria-label={t('Remove card {n}', { n })} title={t('Remove')} onclick={() => removeCard(i)}>✕</button>
              </li>
            {/each}
          </ol>
          <div class="add">
            <button class="btn small blue" type="button" onclick={() => addCard(tab, g.items[g.items.length - 1].c)}><span>{t('+ Add a card')}</span></button>
            <span class="mono hint">{t('Enter adds the next card')}</span>
          </div>
        </section>
      {:else}
        <p class="none">{t('No cards yet.')}</p>
      {/each}
      <form class="newcat" onsubmit={addCategory}>
        <label class="field gname"><span>{tab === 'outcome' ? t('New Tilt category') : t('New category')}</span><input bind:value={newCategory} maxlength={tab === 'outcome' ? 80 : 200} placeholder={tab === 'outcome' ? t('Like Bad Luck or Greed') : t('Like Old Friends or Money')} /></label>
        <button class="btn small blue" disabled={!newCategory.trim()}><span>{t('+ Add a category')}</span></button>
      </form>
    {:else}
    <ol class="rows">
      {#each here as { c, i }, n (c.id)}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions (keys come from the fields inside) -->
        <li class="row" data-card={c.id} onkeydown={(e) => rowKeys(e, c)}>
          <span class="num mono" style={`background:${bandOf(c).bg};color:${bandOf(c).fg}`}>{n + 1}</span>
          {#if c.kind === 'aftermath'}
            <label class="field f-sel"><span>{t('Colour')}</span>
              <select bind:value={c.colour}><option value="blue">{t('Blue')}</option><option value="red">{t('Red')}</option></select>
            </label>
            <label class="field f-num"><span>{t('Total')}</span><input bind:value={c.total} maxlength="12" placeholder="6-7" /></label>
            <label class="field f-wide"><span>{t('Text')}</span><input bind:value={c.detail} maxlength="1000" /></label>
          {:else}
            <label class="field f-wide"><span>{t('Text')}</span><input bind:value={c.detail} maxlength="1000" /></label>
          {/if}
          <button class="remove" type="button" aria-label={t('Remove card {n}', { n: n + 1 })} title={t('Remove')} onclick={() => removeCard(i)}>✕</button>
        </li>
      {:else}
        <li class="none">{t('No cards here yet.')}</li>
      {/each}
    </ol>
    <div class="add">
      <button class="btn small blue" type="button" onclick={() => addCard()}><span>{t('+ Add a card')}</span></button>
      <span class="mono hint">{t('Enter adds the next card')}</span>
    </div>
    {/if}

    <details class="paste">
      <summary>{t('Paste a list')}</summary>
      <p class="note">{grouped ? t('One card per line. A line ending in a colon starts a category.') : t('One card per line, like this:')}</p>
      <pre class="example">{pasteFormat(tab).join('\n')}</pre>
      <textarea bind:value={pasteText} rows="6" aria-label={t('Cards to add, one per line')}></textarea>
      <div class="add">
        <button class="btn small" type="button" disabled={!pasteText.trim()} onclick={addPasted}><span>{t('Add these')}</span></button>
        {#if pasteNote}<span class="note">{pasteNote}</span>{/if}
      </div>
    </details>
  </div>

  <div class="foot">
    {#if deck === 'playset' && names}
      <label class="check"><input type="checkbox" bind:checked={useNames} /> {t('Offer the names on the backs ({n}) as character names', { n: names })}</label>
    {/if}
    {#if issues.length}<p class="note todo">{issues.map((i) => t(i.text, i.vars)).join(' ')}</p>{/if}
    {#if id}<button class="btn small" type="button" onclick={remove}><span>{deck === 'engine' ? t('Remove Engine deck') : t('Remove playset')}</span></button>{/if}
  </div>
</main>

<style>
  .wide { max-width: 1180px; }
  .actions { display: flex; align-items: center; gap: 16px; }
  .intro { display: flex; flex-direction: column; gap: 10px; margin: 8px 0 24px; }
  .intro h1 { font-size: 56px; line-height: 0.95; overflow-wrap: anywhere; }
  .error { margin-bottom: 20px; max-width: 760px; }
  .top { display: flex; flex-wrap: wrap; gap: 18px 28px; align-items: flex-end; margin-bottom: 26px; }
  .title-field { flex: 1 1 320px; max-width: 520px; }
  .seg { display: flex; border: 3px solid var(--ink); background: var(--paper); }
  .seg button { height: 40px; padding: 0 16px; border: 0; background: var(--paper); color: var(--ink); font: inherit; font-weight: 700; text-transform: uppercase; cursor: pointer; }
  .seg button + button { border-left: 3px solid var(--ink); }
  .seg button.on { background: var(--amber); }
  .tabs { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 18px; }
  .tab { height: 42px; padding: 0 12px; transform: skewX(-8deg); border: 3px solid var(--ink); background: var(--paper); color: var(--ink); box-shadow: 3px 3px 0 var(--deep); font-weight: 700; font-size: 15px; text-transform: uppercase; letter-spacing: 0.02em; cursor: pointer; }
  .tab > span { display: inline-block; transform: skewX(8deg); }
  .tab.on { box-shadow: 5px 5px 0 var(--ink); }
  .sheet { padding: 18px 20px 20px; display: flex; flex-direction: column; gap: 14px; }
  .count { font-size: 11px; }
  .rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
  .row { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px 12px; padding: 10px 0 12px; border-bottom: 2px dashed #cfc5ab; }
  .num { flex: none; align-self: center; width: 34px; height: 34px; display: grid; place-items: center; border: 2px solid var(--ink); font-size: 12px; letter-spacing: 0; }
  .row .field input, .row .field select { height: 40px; font-size: 16px; }
  .f-sel { flex: 0 0 140px; }
  .f-num { flex: 0 0 96px; }
  .f-mid { flex: 1 1 170px; min-width: 0; }
  .f-wide { flex: 3 1 280px; min-width: 0; }
  .remove { flex: none; width: 40px; height: 40px; border: 2px solid var(--ink); background: var(--paper); color: var(--ink); font-size: 16px; cursor: pointer; }
  .remove:hover { background: var(--pink); }
  .none { opacity: 0.75; padding: 6px 0; }
  .group { display: flex; flex-direction: column; gap: 4px; padding: 12px 14px 14px; border: 3px solid var(--ink); background: var(--field); box-shadow: 4px 4px 0 var(--amber); }
  .ghead { display: flex; align-items: flex-end; gap: 12px; padding-bottom: 6px; border-bottom: 3px solid var(--ink); }
  .gname { flex: 0 1 380px; min-width: 0; }
  .ghead .remove { margin-left: auto; }
  .gname input { height: 42px; font-weight: 700; font-size: 19px; text-transform: uppercase; letter-spacing: 0.02em; }
  .gname input::placeholder { text-transform: none; font-weight: 400; }
  .group .rows { gap: 0; }
  .group .row:last-child { border-bottom: 0; }
  .newcat { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px 12px; padding-top: 4px; }
  .example { margin: 0; font-family: var(--mono); font-size: 13px; line-height: 1.5; background: var(--cream); padding: 6px 10px; border: 1px solid var(--ink); white-space: pre-wrap; }
  .add { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; }
  .hint { font-size: 10px; opacity: 0.75; }
  .paste { border-top: 3px solid var(--ink); padding-top: 12px; }
  .paste summary { cursor: pointer; font-weight: 700; text-transform: uppercase; font-size: 16px; }
  .paste[open] { display: flex; flex-direction: column; gap: 10px; }
  .paste textarea { width: 100%; box-sizing: border-box; border: 3px solid var(--ink); padding: 10px 12px; font: inherit; font-size: 15px; resize: vertical; }
  .foot { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 24px; margin-top: 24px; }
  .check { flex: 1 1 320px; display: flex; align-items: flex-start; gap: 10px; font-size: 16px; line-height: 1.4; }
  .check input { width: 22px; height: 22px; margin: 0; flex: none; accent-color: var(--amber); }
  .todo { flex: 1 1 260px; }
</style>
