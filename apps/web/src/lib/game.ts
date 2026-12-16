// Words and colours for the table: phases, seats, places on the table.
// Everything is worded in the current language (t()), so read it in markup or in $derived.

import type { CardInfo, GameView, Phase, Seat } from '@backfire/protocol';
import { TONES } from './api';
import { KIND } from './cards';
import { t } from './text';

/** A phase and its name; the name is a getter, so it comes out in the current language. */
const phase = (p: Phase, name: () => string) => Object.defineProperty([p], 1, { get: name, enumerable: true }) as unknown as [Phase, string];

export const PHASES: [Phase, string][] = [
  phase('setup', () => t('Setup')),
  phase('act1', () => t('Act One')),
  phase('tilt', () => t('The Tilt')),
  phase('act2', () => t('Act Two')),
  phase('aftermath', () => t('Aftermath')),
];
export const phaseName = (p: Phase) => PHASES.find(([k]) => k === p)?.[1] ?? p;

export interface Names {
  seats: Seat[];
  view: GameView;
}

/** The player's name, or "Seat N" while the seat is open. */
export function player({ seats }: Names, seatId: string | null | undefined): string {
  const s = seats.find((x) => x.id === seatId);
  if (!s) return t('Someone');
  return s.name || t('Seat {n}', { n: s.position + 1 });
}

/** A seat's colour: fixed per seat, as on the seat list. */
export function toneOf(seats: Seat[], seatId: string): string {
  const s = seats.find((x) => x.id === seatId);
  return TONES[(s?.position ?? 0) % TONES.length];
}

/** The places on the table, by zone. */
const PLACES: Record<string, () => string> = {
  deck: () => t('the undealt cards'),
  setAside: () => t('the set-aside cards'),
  box: () => t('the Engine box'),
  pos: () => t('the positive Outcomes'),
  neg: () => t('the negative Outcomes'),
  tilt: () => t('the Tilt'),
};

/** A seat's places: "your …" for the viewer, "Rosa's …" for anyone else. */
const SEAT_PLACES: Record<string, { yours: () => string; theirs: (who: string) => string }> = {
  hand: { yours: () => t('your hand'), theirs: (who) => t('{who}’s hand', { who }) },
  out: { yours: () => t('your Outcomes'), theirs: (who) => t('{who}’s Outcomes', { who }) },
  after: { yours: () => t('your Aftermath'), theirs: (who) => t('{who}’s Aftermath', { who }) },
};

export function tileName(n: Names, pair: number): string {
  const order = n.view.order;
  return t('the tile between {a} and {b}', { a: player(n, order[pair]), b: player(n, order[(pair + 1) % order.length]) });
}

/** A place on the table; `you` turns that seat's places into "your …". */
export function placeName(n: Names, zone: string, you?: string | null): string {
  const [kind, rest] = zone.split(':');
  if (kind === 'pair') return tileName(n, Number(rest));
  if (PLACES[kind]) return PLACES[kind]();
  const seat = SEAT_PLACES[kind];
  if (seat) return rest === you ? seat.yours() : seat.theirs(player(n, rest));
  return zone;
}

function outcomeName(polarity: string | undefined, value: number | undefined): string {
  if (value === undefined) return polarity === 'positive' ? t('a positive Outcome') : polarity === 'negative' ? t('a negative Outcome') : t('an Outcome');
  return polarity === 'positive' ? t('a positive Outcome ({value})', { value }) : polarity === 'negative' ? t('a negative Outcome ({value})', { value }) : t('an Outcome ({value})', { value });
}

function aftermathName(colour: string | undefined, total: string, object: boolean): string {
  const name = object
    ? colour === 'blue' ? t('a blue Aftermath card {total}', { total }) : colour === 'red' ? t('a red Aftermath card {total}', { total }) : t('an Aftermath card {total}', { total })
    : colour === 'blue' ? t('Aftermath blue {total}', { total }) : colour === 'red' ? t('Aftermath red {total}', { total }) : t('Aftermath {total}', { total });
  return name.trim();
}

/** A card in words: on its own (labels, headings), or as the object of a sentence ("Give a blue Aftermath card 4-6"). */
export function cardName(c: CardInfo | undefined, form: 'name' | 'object' = 'name'): string {
  const object = form === 'object';
  if (!c) return object ? t('a card') : t('Card');
  if (c.kind === 'outcome') return outcomeName(c.polarity, c.tilt?.value);
  if (c.kind === 'aftermath') return aftermathName(c.colour, c.total ?? '', object);
  const kind = KIND[c.kind].label;
  const words = [c.title, c.detail].filter(Boolean).join(': ');
  return words ? t('{kind} “{words}”', { kind, words }) : kind;
}

/** The names on the backs of cards a seat can see as theirs (hand and their two tiles): ideas for a character name. */
export function nameIdeas(view: GameView, seatId: string): string[] {
  const i = view.order.indexOf(seatId);
  const n = view.order.length;
  const zones = [`hand:${seatId}`, `pair:${i}`, `pair:${(i - 1 + n) % n}`];
  const names = zones.flatMap((z) => (view.zones[z] ?? []).map((r) => (r.id ? view.cards[r.id]?.name : undefined)));
  return [...new Set(names.filter((x): x is string => Boolean(x)))];
}
