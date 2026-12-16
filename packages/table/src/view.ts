// The table as one seat sees it. Other players' hands, the undealt cards and face-down Outcomes
// are sent without their ids, so a browser never holds what its player may not see.

import type { CardInfo, CardRef, DeckInfo, GameView, LogEntry } from '@backfire/protocol';
import { canSee, type GameState, type Viewer } from './game.ts';

export interface ViewContext {
  id: string;
  seq: number;
  /** What may be shown about a card, or undefined if its deck is gone. */
  info(card: string): CardInfo | undefined;
  decks: { playset: DeckInfo | null; engine: DeckInfo | null };
  log: LogEntry[];
  canUndo: boolean;
}

/** How many of the latest log entries to send. */
const LOG_LINES = 200;

export function view(state: GameState, viewer: Viewer, ctx: ViewContext): GameView {
  const seen = new Set<string>();
  const zones: Record<string, CardRef[]> = {};
  for (const [zone, cards] of Object.entries(state.zones)) {
    zones[zone] = cards.map((id): CardRef => {
      if (canSee(state, viewer, id, zone)) {
        seen.add(id);
        return zone.startsWith('out:') ? { id, up: Boolean(state.up[id]) } : { id };
      }
      if (zone === 'pos') return { id: null, polarity: 'positive' };
      if (zone === 'neg') return { id: null, polarity: 'negative' };
      if (zone.startsWith('out:')) return { id: null, polarity: ctx.info(id)?.polarity };
      return { id: null };
    });
  }
  const log = ctx.log.slice(-LOG_LINES);
  for (const e of log) if (e.card) seen.add(e.card);
  const cards: Record<string, CardInfo> = {};
  for (const id of seen) {
    const info = ctx.info(id);
    if (info) cards[id] = info;
  }
  return {
    id: ctx.id,
    seq: ctx.seq,
    phase: state.phase,
    scene: state.scene,
    sceneSeat: state.sceneSeat,
    sceneMode: state.sceneMode,
    sceneStart: state.sceneStart,
    sceneSeats: state.sceneSeats,
    order: state.order,
    characters: state.characters,
    dealt: state.dealt,
    config: state.config,
    decks: ctx.decks,
    zones,
    cards,
    letsNot: state.letsNot,
    aftermathPositive: state.aftermathPositive,
    log,
    canUndo: viewer.isHost && ctx.canUndo,
  };
}
