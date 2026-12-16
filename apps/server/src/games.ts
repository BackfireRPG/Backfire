// Games: each table has one current game, kept in memory and rebuilt at start by replaying its
// events from SQLite. Actions for one table are handled one at a time, in arrival order, so
// there is never a conflict to merge.

import { randomInt } from 'node:crypto';
import type { Action, CardInfo, DeckInfo, GameView, LogEntry, PlaysetCard, PlaysetManifest } from '@backfire/protocol';
import { apply, decide, describe, initialState, view, type Actor, type DeckCards, type EventMeta, type GameEvent, type GameState, type Viewer } from '@backfire/table';
import { newId } from './auth.ts';
import type { Playsets } from './playsets.ts';
import type { Db } from './store.ts';
import type { Tables } from './tables.ts';

interface EventRow {
  seq: number;
  type: string;
  data: string;
  by_seat: string | null;
  at: string;
  reverted: number;
}

interface Deck {
  manifest: PlaysetManifest;
  base: string;
  byId: Map<string, PlaysetCard>;
}

export type ActResult = { ok: true } | { ok: false; error: string };

const random = () => randomInt(2 ** 31) / 2 ** 31;

export class Game {
  state!: GameState;
  seq = 0;
  log: LogEntry[] = [];
  /** Seqs of the game events in effect (not undone), oldest first. */
  applied: number[] = [];

  constructor(
    readonly id: string,
    readonly tableId: string,
    readonly start: { order: string[] },
  ) {}

  /** Rebuilds the table from the stored events. */
  replay(rows: EventRow[]) {
    this.state = initialState(this.start.order);
    this.log = [];
    this.applied = [];
    this.seq = 0;
    for (const row of rows) {
      this.seq = row.seq;
      const meta: EventMeta = { seq: row.seq, by: row.by_seat, at: row.at };
      if (row.type === 'undo') {
        const { seqs } = JSON.parse(row.data) as { seqs: number[] };
        this.log.push({ seq: row.seq, at: row.at, type: 'undo', by: row.by_seat, n: seqs.length });
        continue;
      }
      if (row.reverted) continue;
      this.record(JSON.parse(row.data) as GameEvent, meta);
    }
  }

  record(ev: GameEvent, meta: EventMeta) {
    const before = this.state;
    this.state = apply(before, ev, meta);
    this.log.push(describe(before, ev, this.state, meta));
    this.applied.push(meta.seq);
    this.seq = meta.seq;
  }
}

export class Games {
  private live = new Map<string, Promise<Game>>();
  private decks = new Map<string, Promise<Deck | null>>();
  private queues = new Map<string, Promise<unknown>>();
  /** Called after every change to a table's game, so the hub can send everyone their view. */
  onChange: (tableId: string) => void = () => {};

  constructor(
    private db: Db,
    private tables: Tables,
    private playsets: Playsets,
  ) {}

  // ---- decks ----

  private deck(id: string | null): Promise<Deck | null> {
    if (!id) return Promise.resolve(null);
    let p = this.decks.get(id);
    if (!p) {
      p = this.playsets.read(id).then(
        (manifest) => (manifest ? { manifest, base: this.playsets.base(manifest), byId: new Map(manifest.cards.map((c) => [c.id, c])) } : null),
        () => null,
      );
      this.decks.set(id, p);
    }
    return p;
  }

  /** The decks a game uses, loaded. */
  private async decksOf(game: Game) {
    const [playset, engine] = await Promise.all([this.deck(game.state.config.playset), this.deck(game.state.config.engine)]);
    return { playset, engine };
  }

  /** A playset was imported again, edited or removed: games using it show the new cards. */
  async playsetChanged(id: string) {
    this.decks.delete(id);
    for (const [tableId, p] of this.live) {
      const game = await p.catch(() => undefined);
      if (game && (game.state.config.playset === id || game.state.config.engine === id)) {
        await this.decksOf(game);
        this.onChange(tableId);
      }
    }
  }

  // ---- games ----

  /** The table's current game, started on first use with the seats in their table order. */
  current(tableId: string): Promise<Game> {
    let p = this.live.get(tableId);
    if (!p) {
      p = this.load(tableId);
      this.live.set(tableId, p);
      p.catch(() => this.live.delete(tableId));
    }
    return p;
  }

  private async load(tableId: string): Promise<Game> {
    const row = this.db.prepare('select id, start from games where table_id = ? and ended is null order by created desc limit 1').get(tableId) as { id: string; start: string } | undefined;
    const game = row ? new Game(row.id, tableId, JSON.parse(row.start)) : this.create(tableId, this.tables.seats(tableId).map((s) => s.id));
    game.replay(this.rows(game.id));
    await this.decksOf(game);
    return game;
  }

  private create(tableId: string, order: string[]): Game {
    const game = new Game(newId(12), tableId, { order });
    this.db.prepare('insert into games (id, table_id, created, start) values (?, ?, ?, ?)').run(game.id, tableId, new Date().toISOString(), JSON.stringify(game.start));
    return game;
  }

  private rows(gameId: string): EventRow[] {
    return this.db.prepare('select seq, type, data, by_seat, at, reverted from events where game_id = ? order by seq').all(gameId) as unknown as EventRow[];
  }

  /** The game if it is already loaded (for building views without waiting). */
  async peek(tableId: string): Promise<Game | undefined> {
    return this.live.get(tableId)?.catch(() => undefined);
  }

  forget(tableId: string) {
    this.live.delete(tableId);
  }

  /** Does one action for one person. Actions for a table run one after another. */
  act(tableId: string, actor: Actor, action: Action): Promise<ActResult> {
    const prev = this.queues.get(tableId) ?? Promise.resolve();
    const next = prev.then(() => this.run(tableId, actor, action)).catch((e: Error): ActResult => ({ ok: false, error: `Something went wrong: ${e.message}` }));
    this.queues.set(tableId, next);
    next.finally(() => {
      if (this.queues.get(tableId) === next) this.queues.delete(tableId);
    });
    return next;
  }

  private async run(tableId: string, actor: Actor, action: Action): Promise<ActResult> {
    const game = await this.current(tableId);
    if (action.type === 'undo') return this.undo(game, actor, action.to);
    if (action.type === 'newGame') return this.newGame(game, actor);
    if (action.type === 'configure') await Promise.all([this.deck(action.playset), this.deck(action.engine)]);
    const decks = new Map<string, DeckCards>();
    for (const id of action.type === 'configure' ? [action.playset, action.engine] : [game.state.config.playset, game.state.config.engine]) {
      const d = await this.deck(id);
      if (id && d) decks.set(id, { deck: d.manifest.deck, cards: d.manifest.cards });
    }
    const decision = decide(game.state, actor, action, { deck: (id) => decks.get(id), random });
    if (!decision.ok) return decision;
    const meta: EventMeta = { seq: game.seq + 1, by: actor.seatId, at: new Date().toISOString() };
    this.db.prepare('insert into events (game_id, seq, type, data, by_seat, at) values (?, ?, ?, ?, ?, ?)').run(game.id, meta.seq, decision.event.type, JSON.stringify(decision.event), meta.by, meta.at);
    game.record(decision.event, meta);
    if (decision.event.type === 'configure') await this.decksOf(game);
    this.onChange(tableId);
    return { ok: true };
  }

  private undo(game: Game, actor: Actor, to: number | undefined): ActResult {
    if (!actor.isHost) return { ok: false, error: 'Only the host can undo.' };
    const seqs = to === undefined ? game.applied.slice(-1) : game.applied.filter((s) => s > to);
    if (!seqs.length) return { ok: false, error: 'Nothing to undo.' };
    const at = new Date().toISOString();
    this.db.exec('begin');
    try {
      const mark = this.db.prepare('update events set reverted = 1 where game_id = ? and seq = ?');
      for (const s of seqs) mark.run(game.id, s);
      this.db.prepare('insert into events (game_id, seq, type, data, by_seat, at) values (?, ?, ?, ?, ?, ?)').run(game.id, game.seq + 1, 'undo', JSON.stringify({ seqs }), actor.seatId, at);
      this.db.exec('commit');
    } catch (e) {
      this.db.exec('rollback');
      throw e;
    }
    game.replay(this.rows(game.id));
    this.onChange(game.tableId);
    return { ok: true };
  }

  private async newGame(game: Game, actor: Actor): Promise<ActResult> {
    if (!actor.isHost) return { ok: false, error: 'Only the host can start a new game.' };
    this.db.prepare('update games set ended = ? where id = ?').run(new Date().toISOString(), game.id);
    const next = this.create(game.tableId, game.state.order);
    next.replay([]);
    this.live.set(game.tableId, Promise.resolve(next));
    this.onChange(game.tableId);
    return { ok: true };
  }

  // ---- what each seat sees ----

  async view(game: Game, viewer: Viewer): Promise<GameView> {
    const { playset, engine } = await this.decksOf(game);
    const info = (card: string): CardInfo | undefined => {
      const deck = card.startsWith('p.') ? playset : engine;
      const c = deck?.byId.get(card.slice(2));
      if (!deck || !c) return undefined;
      const url = (path: string) => (path ? deck.base + path : '');
      return {
        deck: deck.manifest.deck,
        kind: c.kind,
        title: c.title,
        detail: c.detail,
        name: deck.manifest.useNames === false ? undefined : c.name,
        code: c.code,
        polarity: c.polarity,
        colour: c.colour,
        total: c.total,
        tilt: c.tilt,
        accent: c.accent,
        front: url(c.front.image),
        back: url(c.back.image),
      };
    };
    const deckInfo = (d: Deck | null): DeckInfo | null =>
      d && {
        id: d.manifest.id,
        title: d.manifest.title,
        lang: d.manifest.lang,
        orientation: d.manifest.layout.orientation,
        ratio: d.manifest.image.h / d.manifest.image.w,
        useNames: d.manifest.useNames ?? true,
      };
    return view(game.state, viewer, {
      id: game.id,
      seq: game.seq,
      info,
      decks: { playset: deckInfo(playset), engine: deckInfo(engine) },
      log: game.log,
      canUndo: game.applied.length > 0,
    });
  }
}
