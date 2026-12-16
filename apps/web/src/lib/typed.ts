// The playset creator's workings (pages/PlaysetCreator.svelte): cards the host types in, a pasted
// list read into cards, and the manifest saved for them. Typed cards have no pictures, so the
// PDF-only parts of a manifest (source, layout, image) get neutral values, and every card is
// drawn from its words on the table.

import type { CardKind, PlaysetCard, PlaysetManifest } from '@backfire/protocol';

/** An Aftermath total the table can match: one number, a range like 6-7, or 12+ (as totals.ts reads it). */
export const readableTotal = (s: string) => /^\d+\s*(?:[-–]\s*\d+|\+)?$/.test(s.trim());

export type Deck = PlaysetManifest['deck'];

/** The kinds each deck is typed in, in the order of the creator's tabs. */
export const TYPED_KINDS: Record<Deck, CardKind[]> = {
  playset: ['relationship', 'need', 'object', 'location'],
  engine: ['outcome', 'aftermath', 'letsNot'],
};

/**
 * The kinds the creator groups by category: the host names a category once and types its cards
 * under it. Playset cards group by their category (the card's title), Outcomes by their Tilt
 * category.
 */
export const GROUPED: CardKind[] = ['relationship', 'need', 'object', 'location', 'outcome'];

/** A card's category: the Tilt category for an Outcome, the title for a playset card. */
export const categoryOf = (c: PlaysetCard): string => (c.kind === 'outcome' ? c.tilt?.category : c.title) ?? '';

/** Sets a card's category (see categoryOf). An empty one is left out. */
export function setCategory(c: PlaysetCard, name: string): void {
  const v = name.trim() || undefined;
  if (c.kind === 'outcome') c.tilt = { ...c.tilt, category: v };
  else c.title = v;
}

/** Categories match whatever their case and surrounding spaces. */
const sameCategory = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** One category of a tab in the creator: its cards, with their place in the deck. */
export type Group = { key: string; name: string; items: { c: PlaysetCard; i: number; n: number }[] };

/**
 * The cards of one kind, grouped by category in the order each category first appears. A
 * group's key is its first card's id, so it stays put while the category is renamed; `n` numbers
 * the cards down the whole tab.
 */
export function groupCards(cards: PlaysetCard[], kind: CardKind): Group[] {
  const groups: Group[] = [];
  cards.forEach((c, i) => {
    if (c.kind !== kind) return;
    const name = categoryOf(c);
    const g = groups.find((x) => sameCategory(x.name, name));
    if (g) g.items.push({ c, i, n: 0 });
    else groups.push({ key: c.id, name: name.trim(), items: [{ c, i, n: 0 }] });
  });
  let n = 0;
  for (const g of groups) for (const item of g.items) item.n = ++n;
  return groups;
}

/** Where a new card goes in the deck: after the last card of its category, else at the end. */
export function insertIndex(cards: PlaysetCard[], card: PlaysetCard): number {
  if (!GROUPED.includes(card.kind)) return cards.length;
  const name = categoryOf(card);
  const last = cards.findLastIndex((c) => c.kind === card.kind && sameCategory(categoryOf(c), name));
  return last < 0 ? cards.length : last + 1;
}

/** The name an existing category already has, so a renamed or new one joins it as it is spelled. */
export function knownCategory(cards: PlaysetCard[], kind: CardKind, name: string): string {
  const found = cards.find((c) => c.kind === kind && categoryOf(c).trim() && sameCategory(categoryOf(c), name));
  return found ? categoryOf(found).trim() : name.trim();
}

/** Card size for typed cards: a landscape card, like most printed playsets. */
const CARD = { w: 88, h: 63 };

/** A new, empty card of this kind. Ids are only unique within the deck. */
export function blankCard(kind: CardKind, id: string): PlaysetCard {
  const card: PlaysetCard = { id, index: 0, sheet: 0, row: 0, col: 0, kind, front: { image: '', lines: [] }, back: { image: '', lines: [] }, flags: [] };
  if (kind === 'outcome') {
    card.polarity = 'positive';
    card.tilt = {};
  }
  if (kind === 'aftermath') card.colour = 'blue';
  return card;
}

/** The next free card id: c1, c2, … after the highest one in use. */
export function nextId(cards: PlaysetCard[]): string {
  const top = Math.max(0, ...cards.map((c) => Number(c.id.match(/^c(\d+)$/)?.[1] ?? 0)));
  return `c${top + 1}`;
}

/**
 * What pasted lines look like for this kind, shown above the paste box. For grouped kinds the
 * second example names the category once, on a line of its own ending in a colon.
 */
export function pasteFormat(kind: CardKind): string[] {
  if (kind === 'outcome') return ['+ | Tilt category | Tilt text | 3', 'Tilt category:', '− Tilt text | 2', '+ Tilt text'];
  if (kind === 'aftermath') return ['blue | 6-7 | What happens to you'];
  if (kind === 'letsNot') return ['Text of the card'];
  return ['Category: detail | Name on the back', 'Category:', 'Detail | Name on the back', 'Detail'];
}

const fields = (line: string) => line.split('|').map((f) => f.trim());

/** A leading + or −, or a word for one ("positive", "neg"), and the rest of the field. */
const SIGN = /^([+\-–−]|(?:positive|negative|pos|neg)\b)\s*(.*)$/i;

function polarityOf(word: string): 'positive' | 'negative' | undefined {
  const w = word.toLowerCase();
  if (w === '+' || w.startsWith('pos')) return 'positive';
  if (w === '-' || w === '–' || w === '−' || w.startsWith('neg')) return 'negative';
  return undefined;
}

/** A line that only names a category for the lines under it: "Old Friends:". */
function headingOf(kind: CardKind, line: string): string | undefined {
  if (!GROUPED.includes(kind) || line.includes('|') || !line.endsWith(':')) return undefined;
  if (kind === 'outcome' && SIGN.test(line)) return undefined;
  return line.slice(0, -1).trim() || undefined;
}

/** An Outcome's fields after its sign: category | text | value, or "Category: text", either with an optional | value. */
function outcomeFields(rest: string[], heading: string | undefined): { category?: string; text?: string; value?: number } {
  const digit = (s: string | undefined) => (s && /^\d$/.test(s) ? Number(s) : undefined);
  if (rest.length >= 3) return { category: rest[0] || heading, text: rest[1] || undefined, value: digit(rest[2]) };
  let value: number | undefined;
  if (rest.length === 2) {
    if (digit(rest[1]) === undefined) return { category: rest[0] || heading, text: rest[1] || undefined };
    value = digit(rest[1]);
  }
  const { title, detail } = categoryAndDetail(rest[0] ?? '');
  return { category: title ?? heading, text: detail, value };
}

/** Splits "Category: detail" at its first colon; without one, the whole line is the detail. */
function categoryAndDetail(text: string): { title?: string; detail?: string } {
  const i = text.indexOf(':');
  if (i < 0) return { detail: text.trim() || undefined };
  return { title: text.slice(0, i).trim() || undefined, detail: text.slice(i + 1).trim() || undefined };
}

/**
 * Cards read from pasted text, one per non-empty line, in this kind's format (pasteFormat).
 * For grouped kinds a line ending in a colon ("Old Friends:") names the category for the lines under
 * it that name none. Lines that can't be read come back in `skipped` with the reason.
 */
export function parseLines(kind: CardKind, text: string, firstId: number): { cards: PlaysetCard[]; skipped: { line: string; why: string }[] } {
  const cards: PlaysetCard[] = [];
  const skipped: { line: string; why: string }[] = [];
  let n = firstId;
  let heading: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const named = headingOf(kind, line);
    if (named) {
      heading = named;
      continue;
    }
    const card = blankCard(kind, `c${n}`);
    if (kind === 'outcome') {
      // "+ | Category | text | 3", "+ Category: text", or under a heading "− text | 2"
      const parts = fields(line);
      const m = parts[0].match(SIGN);
      const polarity = m ? polarityOf(m[1]) : undefined;
      if (!m || !polarity) {
        skipped.push({ line, why: 'Start with + or − (positive or negative).' });
        continue;
      }
      const t = outcomeFields(m[2] ? [m[2], ...parts.slice(1)] : parts.slice(1), heading);
      card.polarity = polarity;
      card.tilt = { category: t.category, text: t.text, value: t.value };
    } else if (kind === 'aftermath') {
      let parts = fields(line);
      if (parts.length === 1) {
        // "blue 6-7: text"
        const m = line.match(/^(red|blue)\s+(\S+?)\s*:\s*(.*)$/i);
        if (m) parts = [m[1], m[2], m[3]];
      }
      const colour = parts[0]?.toLowerCase();
      if (colour !== 'red' && colour !== 'blue') {
        skipped.push({ line, why: 'Start with red or blue, then the total.' });
        continue;
      }
      if (!parts[1] || !readableTotal(parts[1])) {
        skipped.push({ line, why: 'Add the total, such as 6-7 or 12+.' });
        continue;
      }
      card.colour = colour;
      card.total = parts[1];
      card.detail = parts[2] || undefined;
    } else if (kind === 'letsNot') {
      card.detail = line;
    } else {
      const parts = fields(line);
      if (!parts[0].includes(':') && (parts.length >= 3 || (parts.length === 2 && !heading))) {
        // "Category | Detail | Name"; under a heading, two fields are "Detail | Name"
        card.title = parts[0] || undefined;
        card.detail = parts[1] || undefined;
        card.name = parts[2] || undefined;
      } else {
        const { title, detail } = categoryAndDetail(parts[0]);
        card.title = title ?? heading;
        card.detail = detail;
        card.name = parts[1] || undefined;
      }
    }
    cards.push(card);
    n++;
  }
  return { cards, skipped };
}

/**
 * Whether a card has nothing typed on it. Its category alone doesn't count: that is an untouched
 * row under its category, and it isn't saved.
 */
export function isEmpty(c: PlaysetCard): boolean {
  const none = (...s: (string | undefined)[]) => s.every((x) => !x?.trim());
  if (c.kind === 'outcome') return none(c.tilt?.text);
  if (c.kind === 'aftermath') return none(c.total, c.detail);
  return none(c.detail);
}

/** One reason the deck can't be saved yet: an English text (the translation key) and its values. */
export type Problem = { text: string; vars?: Record<string, number> };

/** What still keeps the deck from being saved; empty when it can be. */
export function problems(deck: Deck, title: string, cards: PlaysetCard[]): Problem[] {
  const out: Problem[] = [];
  if (!title.trim()) out.push({ text: 'Give it a title.' });
  const filled = cards.filter((c) => !isEmpty(c));
  if (deck === 'playset' && !filled.length) out.push({ text: 'Type at least one card.' });
  if (deck === 'engine') {
    if (!filled.some((c) => c.kind === 'outcome')) out.push({ text: 'An Engine deck needs Outcomes.' });
    const n = filled.filter((c) => c.kind === 'aftermath' && !readableTotal(c.total ?? '')).length;
    if (n === 1) out.push({ text: 'An Aftermath card needs a total like 0, 6-7 or 12+.' });
    if (n > 1) out.push({ text: '{n} Aftermath cards need a total like 0, 6-7 or 12+.', vars: { n } });
  }
  if (filled.length > 400) out.push({ text: 'A deck holds at most 400 cards.' });
  return out;
}

/** A playset id from its title: lower case, dashes, unique among the ids given. */
export function idFor(title: string, taken: string[]): string {
  const base =
    title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/ł/g, 'l')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'playset';
  const safe = base === 'new' ? 'new-playset' : base;
  let id = safe;
  for (let i = 2; taken.includes(id); i++) id = `${safe}-${i}`;
  return id;
}

/** The manifest saved for typed cards. Empty cards are left out; the rest are numbered in order. */
export function typedManifest(opts: { id: string; title: string; deck: Deck; cards: PlaysetCard[]; useNames: boolean; lang?: 'en' | 'pl' }): PlaysetManifest {
  const tidy = (s: string | undefined) => (s?.trim() ? s.trim() : undefined);
  const cards = opts.cards
    .filter((c) => !isEmpty(c))
    .map((c, i): PlaysetCard => ({
      ...c,
      index: i,
      sheet: 0,
      row: i,
      col: 0,
      title: tidy(c.title),
      detail: tidy(c.detail),
      name: tidy(c.name),
      total: tidy(c.total),
      tilt: c.kind === 'outcome' ? { value: Number.isInteger(c.tilt?.value) ? c.tilt!.value : undefined, category: tidy(c.tilt?.category), text: tidy(c.tilt?.text) } : undefined,
      polarity: c.kind === 'outcome' ? (c.polarity ?? 'positive') : undefined,
      colour: c.kind === 'aftermath' ? (c.colour ?? 'blue') : undefined,
      front: { image: '', lines: [] },
      back: { image: '', lines: [] },
      flags: [],
    }));
  const counts: Partial<Record<CardKind, number>> = {};
  for (const c of cards) counts[c.kind] = (counts[c.kind] ?? 0) + 1;
  return {
    format: 'fiasco-table/playset@1',
    id: opts.id,
    origin: 'typed',
    title: opts.title.trim(),
    deck: opts.deck,
    lang: opts.lang ?? 'en',
    source: { file: '', pages: 1, pageSize: { w: 1, h: 1 } },
    layout: { cols: 1, rows: 1, card: CARD, orientation: 'landscape', duplex: 'none', gridMethod: [] },
    image: { w: CARD.w * 10, h: CARD.h * 10, type: 'typed' },
    counts,
    cards,
    warnings: [],
    useNames: opts.deck === 'playset' ? opts.useNames : undefined,
  };
}
