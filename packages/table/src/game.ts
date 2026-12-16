// The table as zones of cards, and what each action does to it.
//
//   decide(state, actor, action, ctx) checks who may do it and turns the action into an event,
//     with anything random (shuffles, the deal) already worked out, so replaying events always
//     gives the same table;
//   apply(state, event) is the change itself, and never fails;
//   describe(before, event, after) is the log line everyone may read.
//
// It checks only who may touch which card. It never checks whether a move is legal in Fiasco:
// the host decides that.

import type { Action, CardKind, LogEntry, Phase, Polarity } from '@backfire/protocol';
import { ownersOf } from './layout.ts';

export interface GameState {
  phase: Phase;
  scene: number;
  sceneSeat: string | null;
  sceneMode: 'establish' | 'resolve' | null;
  sceneStart: number;
  /** Who has had a scene in this act, the current one last. */
  sceneSeats: string[];
  /** Seat ids in turn order. */
  order: string[];
  characters: Record<string, string>;
  config: { playset: string | null; engine: string | null };
  dealt: boolean;
  /** Card ids in each zone, bottom first: the last one is the top of a pile. */
  zones: Record<string, string[]>;
  /** Outcomes turned face up. */
  up: Record<string, boolean>;
  letsNot: { by: string; seq: number } | null;
  aftermathPositive: 'red' | 'blue';
}

export interface Actor {
  seatId: string;
  isHost: boolean;
}

/**
 * Someone looking at the table: a seat, or nobody in particular (what the log may say). `also`:
 * other players sharing the same screen (two people at one computer), whose hands it shows too.
 */
export interface Viewer {
  seatId: string | null;
  isHost: boolean;
  also?: readonly string[];
}

const owns = (viewer: Viewer, seat: string | undefined) => seat !== undefined && (viewer.seatId === seat || Boolean(viewer.also?.includes(seat)));

export const PUBLIC: Viewer = { seatId: null, isHost: false };

/** The cards of an imported deck, as far as the rules of the table need them. */
export interface DeckCards {
  deck: 'playset' | 'engine';
  cards: { id: string; kind: CardKind; polarity?: Polarity }[];
}

export interface Context {
  deck(id: string): DeckCards | undefined;
  random(): number;
}

export type GameEvent =
  | { type: 'configure'; playset: string | null; engine: string | null }
  | { type: 'swapSeats'; a: string; b: string }
  | { type: 'deal'; each: number; pos: number; neg: number; zones: Record<string, string[]> }
  | { type: 'play'; card: string; from: string; pair: number }
  | { type: 'move'; card: string; from: string; to: string; polarity?: Polarity }
  | { type: 'flip'; card: string; up: boolean }
  | { type: 'reveal'; seat: string; cards: string[] }
  | { type: 'give'; polarity: Polarity; seat: string; card: string }
  | { type: 'character'; seat: string; name: string }
  | { type: 'phase'; phase: Phase }
  | { type: 'scene'; seat: string; mode: 'establish' | 'resolve' | null }
  | { type: 'shuffle'; order: string[] }
  | { type: 'letsNot' }
  | { type: 'letsNotClear' }
  | { type: 'aftermathColours'; positive: 'red' | 'blue' };

export interface EventMeta {
  seq: number;
  by: string | null;
  at: string;
}

export type Decision = { ok: true; event: GameEvent } | { ok: false; error: string };

export const PLAYSET_KINDS: CardKind[] = ['relationship', 'need', 'object', 'location'];
const PUBLIC_ZONES = /^(pair:|tilt$|after:)/;

export function zoneIds(order: string[]): string[] {
  return [
    'deck', 'setAside', 'box', 'pos', 'neg', 'tilt',
    ...order.flatMap((s) => [`hand:${s}`, `out:${s}`, `after:${s}`]),
    ...order.map((_, i) => `pair:${i}`),
  ];
}

function emptyZones(order: string[]): Record<string, string[]> {
  return Object.fromEntries(zoneIds(order).map((z) => [z, [] as string[]]));
}

export function initialState(order: string[]): GameState {
  return {
    phase: 'setup',
    scene: 0,
    sceneSeat: null,
    sceneMode: null,
    sceneStart: 0,
    sceneSeats: [],
    order: [...order],
    characters: {},
    config: { playset: null, engine: null },
    dealt: false,
    zones: emptyZones(order),
    up: {},
    letsNot: null,
    aftermathPositive: 'blue', // blue Aftermath cards go with a positive total
  };
}

export function where(state: GameState, card: string): string | undefined {
  for (const [zone, cards] of Object.entries(state.zones)) if (cards.includes(card)) return zone;
  return undefined;
}

/** The seat a hand, Outcome pile or Aftermath area belongs to. */
export function ownerOf(zone: string): string | undefined {
  const m = zone.match(/^(hand|out|after):(.+)$/);
  return m?.[2];
}

export function canSee(state: GameState, viewer: Viewer, card: string, zone = where(state, card)): boolean {
  if (!zone) return false;
  if (PUBLIC_ZONES.test(zone)) return true;
  if (zone.startsWith('hand:')) return owns(viewer, ownerOf(zone));
  if (zone.startsWith('out:')) return Boolean(state.up[card]) || owns(viewer, ownerOf(zone));
  if (zone === 'setAside' || zone === 'box') return viewer.isHost;
  return false; // deck and the Outcome pool are face down for everyone
}

function shuffled<T>(items: T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const HOST_ONLY = new Set<Action['type']>(['configure', 'swapSeats', 'deal', 'reveal', 'give', 'phase', 'scene', 'shuffle', 'letsNotClear', 'aftermathColours', 'undo', 'newGame']);

const no = (error: string): Decision => ({ ok: false, error });
const yes = (event: GameEvent): Decision => ({ ok: true, event });

export function decide(state: GameState, actor: Actor, action: Action, ctx: Context): Decision {
  if (HOST_ONLY.has(action.type) && !actor.isHost) return no('Only the host can do that.');
  const seated = (seat: string) => state.order.includes(seat);
  const n = state.order.length;

  switch (action.type) {
    case 'configure': {
      if (state.phase !== 'setup') return no('The playset can only change during Setup.');
      if (action.playset && ctx.deck(action.playset)?.deck !== 'playset') return no('That playset isn’t on this server.');
      if (action.engine && ctx.deck(action.engine)?.deck !== 'engine') return no('That Engine deck isn’t on this server.');
      return yes({ type: 'configure', playset: action.playset, engine: action.engine });
    }
    case 'swapSeats': {
      if (!seated(action.a) || !seated(action.b) || action.a === action.b) return no('Pick two different seats.');
      if (state.order.some((_, i) => state.zones[`pair:${i}`].length)) return no('Seats can only change before any card is on the table.');
      return yes({ type: 'swapSeats', a: action.a, b: action.b });
    }
    case 'deal': {
      if (state.phase !== 'setup') return no('Deal during Setup.');
      const playset = state.config.playset ? ctx.deck(state.config.playset) : undefined;
      if (!playset) return no('Pick a playset first.');
      const zones = emptyZones(state.order);
      const inPlay: string[] = [];
      for (const c of playset.cards) (PLAYSET_KINDS.includes(c.kind) ? inPlay : zones.setAside).push(`p.${c.id}`);
      const pile = shuffled(inPlay, ctx.random);
      const each = Math.min(action.each, Math.floor(pile.length / n));
      for (let r = 0; r < each; r++) for (const seat of state.order) zones[`hand:${seat}`].push(pile.pop()!);
      zones.deck = pile;
      let pos = 0;
      let neg = 0;
      const engine = state.config.engine ? ctx.deck(state.config.engine) : undefined;
      if (engine) {
        const outcomes = (p: Polarity) => shuffled(engine.cards.filter((c) => c.kind === 'outcome' && c.polarity === p).map((c) => `e.${c.id}`), ctx.random);
        const positive = outcomes('positive');
        const negative = outcomes('negative');
        pos = Math.min(action.pos, positive.length);
        neg = Math.min(action.neg, negative.length);
        zones.pos = positive.slice(0, pos);
        zones.neg = negative.slice(0, neg);
        const pooled = new Set([...zones.pos, ...zones.neg]);
        zones.box = engine.cards.map((c) => `e.${c.id}`).filter((id) => !pooled.has(id));
      }
      return yes({ type: 'deal', each, pos, neg, zones });
    }
    case 'play': {
      const from = where(state, action.card);
      if (from !== `hand:${actor.seatId}`) return no('That card isn’t in your hand any more.');
      if (action.pair >= n) return no('No such tile.');
      return yes({ type: 'play', card: action.card, from, pair: action.pair });
    }
    case 'move': {
      const from = where(state, action.card);
      if (!from) return no('That card isn’t on the table.');
      if (!zoneIds(state.order).includes(action.to)) return no('No such place on the table.');
      if (from === action.to) return no('The card is already there.');
      // A player may pass on an Outcome they were given; anything else is the host's.
      const passing = from === `out:${actor.seatId}` && action.to.startsWith('out:');
      if (!passing && !actor.isHost) return no('Only the host can move that card.');
      if (!passing && !canSee(state, actor, action.card, from)) return no('You can’t see that card.');
      // An Outcome's colour is public, so the log can say which one changed hands.
      const engine = state.config.engine ? ctx.deck(state.config.engine) : undefined;
      const polarity = action.card.startsWith('e.') ? engine?.cards.find((c) => `e.${c.id}` === action.card)?.polarity : undefined;
      return yes({ type: 'move', card: action.card, from, to: action.to, ...(polarity ? { polarity } : {}) });
    }
    case 'flip': {
      const zone = where(state, action.card);
      if (!zone?.startsWith('out:')) return no('Only Outcome cards are turned over.');
      const own = zone === `out:${actor.seatId}`;
      if (!own && !(actor.isHost && canSee(state, actor, action.card, zone))) return no('That isn’t your card to turn over.');
      return yes({ type: 'flip', card: action.card, up: !state.up[action.card] });
    }
    case 'reveal': {
      if (!seated(action.seat)) return no('No such seat.');
      const cards = state.zones[`out:${action.seat}`].filter((c) => !state.up[c]);
      if (!cards.length) return no('Nothing to turn over.');
      return yes({ type: 'reveal', seat: action.seat, cards });
    }
    case 'give': {
      if (!seated(action.seat)) return no('No such seat.');
      const pile = state.zones[action.polarity === 'positive' ? 'pos' : 'neg'];
      const card = pile[pile.length - 1];
      if (!card) return no(`No ${action.polarity} Outcomes left.`);
      return yes({ type: 'give', polarity: action.polarity, seat: action.seat, card });
    }
    case 'character': {
      if (!seated(action.seat)) return no('No such seat.');
      if (action.seat !== actor.seatId && !actor.isHost) return no('You can only name your own character.');
      return yes({ type: 'character', seat: action.seat, name: action.name });
    }
    case 'phase':
      if (action.phase === state.phase) return no('The table is already there.');
      return yes({ type: 'phase', phase: action.phase });
    case 'scene':
      if (!seated(action.seat)) return no('No such seat.');
      return yes({ type: 'scene', seat: action.seat, mode: action.mode });
    case 'shuffle':
      if (!state.zones.deck.length) return no('There are no undealt cards.');
      return yes({ type: 'shuffle', order: shuffled(state.zones.deck, ctx.random) });
    case 'letsNot':
      if (state.letsNot) return no('Someone already said it.');
      return yes({ type: 'letsNot' });
    case 'letsNotClear':
      if (!state.letsNot) return no('Nobody said Let’s Not.');
      return yes({ type: 'letsNotClear' });
    case 'aftermathColours':
      return yes({ type: 'aftermathColours', positive: action.positive });
    case 'undo':
    case 'newGame':
      return no('The server handles that.');
  }
}

function take(zones: Record<string, string[]>, card: string) {
  for (const cards of Object.values(zones)) {
    const i = cards.indexOf(card);
    if (i >= 0) cards.splice(i, 1);
  }
}

/** One event's change. Works on a copy; tolerates an event that no longer fits (it changes nothing then). */
export function apply(state: GameState, ev: GameEvent, meta: EventMeta): GameState {
  const s: GameState = structuredClone(state);
  switch (ev.type) {
    case 'configure':
      s.config = { playset: ev.playset, engine: ev.engine };
      s.zones = emptyZones(s.order);
      s.up = {};
      s.dealt = false;
      break;
    case 'swapSeats': {
      const a = s.order.indexOf(ev.a);
      const b = s.order.indexOf(ev.b);
      if (a >= 0 && b >= 0) [s.order[a], s.order[b]] = [s.order[b], s.order[a]];
      break;
    }
    case 'deal':
      s.zones = { ...emptyZones(s.order), ...structuredClone(ev.zones) };
      s.up = {};
      s.dealt = true;
      break;
    case 'play':
      if (s.zones[`pair:${ev.pair}`]) {
        take(s.zones, ev.card);
        s.zones[`pair:${ev.pair}`].push(ev.card);
      }
      break;
    case 'move':
      if (s.zones[ev.to]) {
        take(s.zones, ev.card);
        s.zones[ev.to].push(ev.card);
        if (!ev.to.startsWith('out:')) delete s.up[ev.card];
      }
      break;
    case 'flip':
      if (ev.up) s.up[ev.card] = true;
      else delete s.up[ev.card];
      break;
    case 'reveal':
      for (const c of ev.cards) s.up[c] = true;
      break;
    case 'give':
      if (s.zones[`out:${ev.seat}`]) {
        take(s.zones, ev.card);
        s.zones[`out:${ev.seat}`].push(ev.card);
      }
      break;
    case 'character':
      if (ev.name) s.characters[ev.seat] = ev.name;
      else delete s.characters[ev.seat];
      break;
    case 'phase':
      s.phase = ev.phase;
      s.sceneSeat = null;
      s.sceneMode = null;
      s.sceneSeats = [];
      s.sceneStart = meta.seq;
      break;
    case 'scene':
      s.scene += 1;
      s.sceneSeat = ev.seat;
      s.sceneMode = ev.mode;
      s.sceneSeats = [...s.sceneSeats, ev.seat];
      s.sceneStart = meta.seq;
      break;
    case 'shuffle':
      if (ev.order.length === s.zones.deck.length && ev.order.every((c) => s.zones.deck.includes(c))) s.zones.deck = [...ev.order];
      break;
    case 'letsNot':
      if (meta.by) s.letsNot = { by: meta.by, seq: meta.seq };
      break;
    case 'letsNotClear':
      s.letsNot = null;
      break;
    case 'aftermathColours':
      s.aftermathPositive = ev.positive;
      break;
  }
  return s;
}

/** The log line for an event: cards are named only if everyone could see them before or after. */
export function describe(before: GameState, ev: GameEvent, after: GameState, meta: EventMeta): LogEntry {
  const base: LogEntry = { seq: meta.seq, at: meta.at, type: ev.type, by: meta.by };
  const shown = (card: string, from?: string, to?: string) => canSee(before, PUBLIC, card, from) || canSee(after, PUBLIC, card, to);
  switch (ev.type) {
    case 'configure':
      return base;
    case 'swapSeats':
      return { ...base, seat: ev.a, other: ev.b };
    case 'deal':
      return { ...base, n: ev.each, pos: ev.pos, neg: ev.neg };
    case 'play':
      return { ...base, card: ev.card, from: ev.from, to: `pair:${ev.pair}` };
    case 'move':
      return { ...base, card: shown(ev.card, ev.from, ev.to) ? ev.card : undefined, from: ev.from, to: ev.to, polarity: ev.polarity };
    case 'flip':
      return { ...base, card: shown(ev.card) ? ev.card : undefined, seat: ownerOf(where(after, ev.card) ?? ''), n: ev.up ? 1 : 0 };
    case 'reveal':
      return { ...base, seat: ev.seat, n: ev.cards.length };
    case 'give':
      return { ...base, polarity: ev.polarity, seat: ev.seat };
    case 'character':
      return { ...base, seat: ev.seat, name: ev.name };
    case 'phase':
      return { ...base, phase: ev.phase };
    case 'scene':
      return { ...base, seat: ev.seat, scene: after.scene, mode: ev.mode ?? undefined };
    case 'shuffle':
      return { ...base, n: ev.order.length };
    case 'letsNot':
    case 'letsNotClear':
      return base;
    case 'aftermathColours':
      return { ...base, name: ev.positive };
  }
}

/** Who sits either side of a tile, as seat ids. */
export function tileOwners(state: GameState, pair: number): [string, string] {
  const [a, b] = ownersOf(pair, state.order.length);
  return [state.order[a], state.order[b]];
}
