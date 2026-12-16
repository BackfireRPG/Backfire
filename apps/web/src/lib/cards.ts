// How card kinds are named and coloured in the app (Immersive After Hours), and how the review screen groups them.

import type { CardKind, PlaysetCard, PlaysetManifest } from '@backfire/protocol';
import { t } from './text';

// Labels are getters, so they come out in the current language wherever they are read.
export const KIND: Record<CardKind, { label: string; bg: string; fg: string }> = {
  relationship: { get label() { return t('Relationship'); }, bg: '#FF3EA5', fg: '#14112B' },
  need: { get label() { return t('Need'); }, bg: '#FFB547', fg: '#14112B' },
  object: { get label() { return t('Object'); }, bg: '#4DE3FF', fg: '#14112B' },
  location: { get label() { return t('Location'); }, bg: '#9BF27C', fg: '#14112B' },
  blank: { get label() { return t('Blank'); }, bg: '#cfc9dd', fg: '#14112B' },
  setAside: { get label() { return t('Not in play'); }, bg: '#14112B', fg: '#ffffff' },
  outcome: { get label() { return t('Outcome'); }, bg: '#ffffff', fg: '#14112B' },
  aftermath: { get label() { return t('Aftermath'); }, bg: '#d7263d', fg: '#ffffff' },
  letsNot: { get label() { return t('Let’s Not'); }, bg: '#FF3EA5', fg: '#14112B' },
};

/** Band colours for one card: Outcomes by polarity, Aftermath by colour. */
export function bandOf(c: Pick<PlaysetCard, 'kind' | 'polarity' | 'colour' | 'total'>): { bg: string; fg: string; label: string } {
  if (c.kind === 'outcome') return c.polarity === 'negative' ? { bg: '#14112B', fg: '#ffffff', label: t('Negative') } : { bg: '#ffffff', fg: '#14112B', label: t('Positive') };
  if (c.kind === 'aftermath') return c.colour === 'blue' ? { bg: '#0023D1', fg: '#ffffff', label: t('Aftermath {total}', { total: c.total ?? '' }) } : { bg: '#d7263d', fg: '#ffffff', label: t('Aftermath {total}', { total: c.total ?? '' }) };
  return KIND[c.kind];
}

const tone = (k: CardKind) => ({ bg: KIND[k].bg, fg: KIND[k].fg });

export interface Group {
  id: string;
  label: string;
  kinds: CardKind[];
  bg: string;
  fg: string;
}

const PLAYSET: Group[] = [
  { id: 'relationship', get label() { return t('Relationships'); }, kinds: ['relationship'], ...tone('relationship') },
  { id: 'need', get label() { return t('Needs'); }, kinds: ['need'], ...tone('need') },
  { id: 'object', get label() { return t('Objects'); }, kinds: ['object'], ...tone('object') },
  { id: 'location', get label() { return t('Locations'); }, kinds: ['location'], ...tone('location') },
];
const ENGINE: Group[] = [
  { id: 'outcome', get label() { return t('Outcomes'); }, kinds: ['outcome'], bg: '#ffffff', fg: '#14112B' },
  { id: 'aftermath', get label() { return t('Aftermath'); }, kinds: ['aftermath'], ...tone('aftermath') },
  { id: 'letsNot', get label() { return t('Let’s Not'); }, kinds: ['letsNot'], ...tone('letsNot') },
];

/** Tabs for the review screen. Every card lands in exactly one; anything unusual goes to the last. */
export function groupsFor(m: PlaysetManifest): Group[] {
  const main = m.deck === 'engine' ? ENGINE : PLAYSET;
  const used = new Set(main.flatMap((g) => g.kinds));
  const rest = (Object.keys(KIND) as CardKind[]).filter((k) => !used.has(k));
  return [...main, { id: 'other', label: m.deck === 'engine' ? t('Other') : t('Set aside'), kinds: rest, bg: '#14112B', fg: '#ffffff' }];
}

/** Kinds offered when re-sorting a card, the deck's own first. */
export function kindsFor(m: PlaysetManifest): CardKind[] {
  const all = Object.keys(KIND) as CardKind[];
  const first: CardKind[] = m.deck === 'engine' ? ['outcome', 'aftermath', 'letsNot'] : ['relationship', 'need', 'object', 'location', 'blank', 'setAside'];
  return [...first, ...all.filter((k) => !first.includes(k))];
}

/** Things worth a second look on a card. */
export function concerns(c: PlaysetCard): string[] {
  const out: string[] = [];
  if (c.flags.includes('no-text')) out.push(t('No text found on this card'));
  if (['relationship', 'need', 'object', 'location'].includes(c.kind) && (!c.title || !c.detail)) out.push(t('Category or detail missing'));
  if (c.kind === 'outcome' && !c.polarity) out.push(t('Positive or negative?'));
  if (c.kind === 'aftermath' && (!c.colour || !c.total)) out.push(t('Colour or total missing'));
  return out;
}

export function recount(m: PlaysetManifest): PlaysetManifest['counts'] {
  const counts: PlaysetManifest['counts'] = {};
  for (const c of m.cards) counts[c.kind] = (counts[c.kind] ?? 0) + 1;
  return counts;
}

/** Tidies a manifest before saving: empty text fields and number fields are left out, counts are redone. */
export function tidy(m: PlaysetManifest): PlaysetManifest {
  const cards = m.cards.map((c) => {
    const out: Record<string, unknown> = { ...c };
    for (const k of ['title', 'detail', 'name', 'code', 'total'] as const) {
      if (typeof out[k] === 'string') out[k] = (out[k] as string).trim() || undefined;
    }
    if (c.tilt) {
      const tilt: Record<string, unknown> = { ...c.tilt };
      if (typeof tilt.value !== 'number' || Number.isNaN(tilt.value)) delete tilt.value;
      for (const k of ['category', 'text'] as const) if (typeof tilt[k] === 'string') tilt[k] = (tilt[k] as string).trim() || undefined;
      out.tilt = Object.values(tilt).some((v) => v !== undefined) ? tilt : undefined;
    }
    if (c.kind !== 'outcome') delete out.tilt;
    return out as PlaysetCard;
  });
  const next = { ...m, title: m.title.trim(), cards };
  return { ...next, counts: recount(next) };
}
