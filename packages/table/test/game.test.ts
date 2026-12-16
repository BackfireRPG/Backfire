// Plays a short made-up game through decide/apply and checks who sees what.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Action, CardInfo } from '@backfire/protocol';
import { apply, canSee, decide, describe, initialState, where, type Actor, type Context, type DeckCards, type GameEvent, type GameState } from '../src/game.ts';
import { view } from '../src/view.ts';
import { aftermathFor, outcomeTotals, tiltMarks, totalCovers } from '../src/totals.ts';

// Made-up decks: 4 of each playset kind plus a cover and a blank; 6 positive and 6 negative Outcomes valued 1–3, and Aftermath cards.
const kinds = ['relationship', 'need', 'object', 'location'] as const;
const playset: DeckCards = {
  deck: 'playset',
  cards: [
    ...kinds.flatMap((k, i) => [0, 1, 2, 3].map((j) => ({ id: `c${i}${j}`, kind: k }))),
    { id: 'cover', kind: 'setAside' as const },
    { id: 'blank', kind: 'blank' as const },
  ],
};
const engine: DeckCards = {
  deck: 'engine',
  cards: [
    ...[0, 1, 2, 3, 4, 5].map((i) => ({ id: `p${i}`, kind: 'outcome' as const, polarity: 'positive' as const })),
    ...[0, 1, 2, 3, 4, 5].map((i) => ({ id: `n${i}`, kind: 'outcome' as const, polarity: 'negative' as const })),
    ...['0', '1', '2-3', '4+'].flatMap((t) => [{ id: `ab${t.replace(/\W/g, '')}`, kind: 'aftermath' as const }, { id: `ar${t.replace(/\W/g, '')}`, kind: 'aftermath' as const }]),
  ],
};
const info = (id: string): CardInfo | undefined => {
  const [d, cid] = id.split('.');
  const c = (d === 'p' ? playset : engine).cards.find((x) => x.id === cid);
  if (!c) return undefined;
  const extra: Partial<CardInfo> = {};
  if (c.kind === 'outcome') extra.tilt = { value: (Number(cid.slice(1)) % 3) + 1 };
  if (c.kind === 'aftermath') Object.assign(extra, { colour: cid[1] === 'b' ? 'blue' : 'red', total: { '0': '0', '1': '1', '23': '2-3', '4': '4+' }[cid.slice(2)] });
  return { deck: d === 'p' ? 'playset' : 'engine', kind: c.kind, polarity: c.polarity, front: `/img/${id}`, back: '', ...extra };
};

let seed = 7;
const ctx: Context = {
  deck: (id) => (id === 'ps' ? playset : id === 'eng' ? engine : undefined),
  random: () => ((seed = (seed * 16807) % 2147483647) / 2147483647),
};

const HOST: Actor = { seatId: 'h', isHost: true };
const A: Actor = { seatId: 'a', isHost: false };
const B: Actor = { seatId: 'b', isHost: false };

class Table {
  state: GameState = initialState(['h', 'a', 'b']);
  seq = 0;
  events: GameEvent[] = [];
  do(actor: Actor, action: Action) {
    const d = decide(this.state, actor, action, ctx);
    if (!d.ok) throw new Error(d.error);
    this.seq++;
    const meta = { seq: this.seq, by: actor.seatId, at: '2026-01-01T00:00:00Z' };
    const before = this.state;
    this.state = apply(this.state, d.event, meta);
    this.events.push(d.event);
    return describe(before, d.event, this.state, meta);
  }
  refuse(actor: Actor, action: Action): string {
    const d = decide(this.state, actor, action, ctx);
    assert.equal(d.ok, false, `${action.type} should be refused`);
    return d.ok ? '' : d.error;
  }
  view(actor: Actor) {
    return view(this.state, actor, { id: 'g', seq: this.seq, info, decks: { playset: null, engine: null }, log: [], canUndo: true });
  }
}

test('a short game', () => {
  const t = new Table();
  assert.match(t.refuse(A, { type: 'configure', playset: 'ps', engine: 'eng' }), /host/);
  t.refuse(HOST, { type: 'configure', playset: 'nope', engine: null });
  t.refuse(HOST, { type: 'configure', playset: 'eng', engine: null });
  t.refuse(HOST, { type: 'deal', each: 4, pos: 4, neg: 4 });
  t.do(HOST, { type: 'configure', playset: 'ps', engine: 'eng' });
  t.do(HOST, { type: 'swapSeats', a: 'a', b: 'b' });
  assert.deepEqual(t.state.order, ['h', 'b', 'a']);

  const dealt = t.do(HOST, { type: 'deal', each: 9, pos: 4, neg: 4 });
  assert.equal(dealt.n, 5, 'asked for 9 each, but 16 cards make 5 each for 3 players');
  for (const s of ['h', 'a', 'b']) assert.equal(t.state.zones[`hand:${s}`].length, 5);
  assert.equal(t.state.zones.deck.length, 1);
  assert.deepEqual([...t.state.zones.setAside].sort(), ['p.blank', 'p.cover']);
  assert.equal(t.state.zones.pos.length, 4);
  assert.equal(t.state.zones.neg.length, 4);
  assert.equal(t.state.zones.box.length, 12, '4 spare Outcomes and 8 Aftermath cards');
  const all = Object.values(t.state.zones).flat();
  assert.equal(new Set(all).size, all.length, 'every card is in exactly one place');
  assert.equal(all.length, playset.cards.length + engine.cards.length);

  // Privacy: a player sees their own hand only; nobody sees the deck or the pool.
  const va = t.view(A);
  assert.ok(va.zones['hand:a'].every((r) => r.id));
  assert.ok(va.zones['hand:b'].every((r) => r.id === null) && va.zones['hand:b'].length === 5);
  assert.ok(va.zones.deck.every((r) => r.id === null));
  assert.ok(va.zones.setAside.every((r) => r.id === null));
  assert.ok(t.view(HOST).zones.setAside.every((r) => r.id), 'the host sees the set-aside cards');
  assert.ok(t.view(HOST).zones['hand:a'].every((r) => r.id === null), 'the host doesn’t see other hands');
  const bCard = t.state.zones['hand:b'][0];
  assert.equal(va.cards[bCard], undefined, 'no details of cards in other hands');

  // Playing: only from your own hand; any tile (the app doesn't enforce neighbours).
  const aCard = t.state.zones['hand:a'][0];
  t.refuse(B, { type: 'play', card: aCard, pair: 0 });
  const line = t.do(A, { type: 'play', card: aCard, pair: 1 });
  assert.equal(line.card, aCard);
  assert.equal(where(t.state, aCard), 'pair:1');
  assert.ok(t.view(B).cards[aCard], 'a card on a tile is everyone’s to see');
  t.refuse(A, { type: 'swapSeats', a: 'a', b: 'b' });
  assert.match(t.refuse(HOST, { type: 'swapSeats', a: 'a', b: 'b' }), /before any card/);

  // Outcomes: the host gives them face down; everyone sees the polarity, only the owner the card.
  t.do(HOST, { type: 'phase', phase: 'act1' });
  t.do(HOST, { type: 'scene', seat: 'h', mode: 'establish' });
  assert.equal(t.state.scene, 1);
  const given = t.do(HOST, { type: 'give', polarity: 'positive', seat: 'a' });
  assert.equal(given.card, undefined, 'the log doesn’t name a face-down Outcome');
  const out = t.state.zones['out:a'][0];
  assert.deepEqual(t.view(B).zones['out:a'], [{ id: null, polarity: 'positive' }]);
  assert.deepEqual(t.view(A).zones['out:a'], [{ id: out, up: false }]);
  t.refuse(B, { type: 'flip', card: out });
  t.refuse(HOST, { type: 'flip', card: out });
  t.refuse(HOST, { type: 'move', card: out, to: 'out:b' });
  // Passing it on (Act One): the owner may move their Outcome to another player.
  t.do(A, { type: 'move', card: out, to: 'out:b' });
  t.refuse(A, { type: 'move', card: out, to: 'out:a' });
  t.do(HOST, { type: 'give', polarity: 'negative', seat: 'b' });
  t.do(HOST, { type: 'give', polarity: 'positive', seat: 'h' });
  t.do(B, { type: 'flip', card: out });
  assert.ok(t.view(A).zones['out:b'].some((r) => r.id === out && r.up), 'a flipped Outcome is seen by all');

  // Totals and the Tilt helper count face-up cards only.
  let totals = outcomeTotals(t.view(A));
  assert.deepEqual([totals.b.pos, totals.b.neg, totals.b.hidden], [1, 1, 1]);
  t.do(HOST, { type: 'reveal', seat: 'b' });
  t.do(HOST, { type: 'reveal', seat: 'h' });
  const vh = t.view(HOST);
  totals = outcomeTotals(vh);
  const value = (id: string) => info(id)!.tilt!.value!;
  const bCards = t.state.zones['out:b'];
  assert.equal(totals.b.total, bCards.reduce((sum, c) => sum + (info(c)!.polarity === 'positive' ? value(c) : -value(c)), 0));
  const marks = tiltMarks(vh);
  assert.deepEqual(marks.negative, ['b']);

  // Aftermath helper: matches colour and printed total among the cards this viewer can see (the host sees the box).
  assert.ok(totalCovers('2-3', 3) && totalCovers('4+', 9) && totalCovers('0', 0) && !totalCovers('1', 2) && !totalCovers('x', 1));
  assert.deepEqual(aftermathFor(vh, 3), ['e.ab23']);
  assert.deepEqual(aftermathFor(vh, -5), ['e.ar4']);
  assert.deepEqual(aftermathFor(vh, 0).sort(), ['e.ab0', 'e.ar0']);
  t.do(HOST, { type: 'aftermathColours', positive: 'red' });
  assert.deepEqual(aftermathFor(t.view(HOST), 3), ['e.ar23']);
  assert.deepEqual(aftermathFor(t.view(A), 3), [], 'players don’t see the box');
  t.do(HOST, { type: 'move', card: 'e.ar23', to: 'after:b' });
  assert.ok(t.view(A).cards['e.ar23'], 'an Aftermath card given out is public');

  // Characters, Let's Not.
  t.refuse(A, { type: 'character', seat: 'b', name: 'Nick' });
  t.do(A, { type: 'character', seat: 'a', name: 'Nick' });
  t.do(HOST, { type: 'character', seat: 'b', name: 'Holly' });
  assert.deepEqual(t.state.characters, { a: 'Nick', b: 'Holly' });
  t.do(B, { type: 'letsNot' });
  assert.equal(t.state.letsNot?.by, 'b');
  t.refuse(A, { type: 'letsNot' });
  t.refuse(A, { type: 'letsNotClear' });
  t.do(HOST, { type: 'letsNotClear' });
  assert.equal(t.state.letsNot, null);

  // The host moves what they can see; never a card hidden from them.
  t.refuse(HOST, { type: 'move', card: t.state.zones['hand:a'][0], to: 'tilt' });
  t.refuse(HOST, { type: 'move', card: t.state.zones.deck[0], to: 'tilt' });
  t.do(HOST, { type: 'move', card: out, to: 'tilt' });
  assert.equal(where(t.state, out), 'tilt');
  t.refuse(HOST, { type: 'move', card: out, to: 'pair:9' });

  // Replaying the events from the start gives the same table.
  let replay = initialState(['h', 'a', 'b']);
  t.events.forEach((ev, i) => (replay = apply(replay, ev, { seq: i + 1, by: null, at: '' })));
  assert.deepEqual({ ...replay, letsNot: null }, { ...t.state, letsNot: null });
});

test('the view never leaks hidden ids', () => {
  const t = new Table();
  t.do(HOST, { type: 'configure', playset: 'ps', engine: 'eng' });
  t.do(HOST, { type: 'deal', each: 5, pos: 4, neg: 4 });
  t.do(HOST, { type: 'give', polarity: 'negative', seat: 'b' });
  const json = JSON.stringify(t.view(A));
  for (const zone of ['hand:b', 'hand:h', 'deck', 'pos', 'neg', 'out:b', 'setAside', 'box']) {
    for (const id of t.state.zones[zone]) assert.ok(!json.includes(`"${id}"`), `${id} in ${zone} must not reach player a`);
  }
  for (const id of t.state.zones['hand:a']) assert.ok(canSee(t.state, A, id));
});

test('two players at one computer see both their hands, and nobody else’s', () => {
  const t = new Table();
  t.do(HOST, { type: 'configure', playset: 'ps', engine: 'eng' });
  t.do(HOST, { type: 'deal', each: 5, pos: 4, neg: 4 });
  t.do(HOST, { type: 'give', polarity: 'positive', seat: 'b' });
  const shared = view(t.state, { seatId: 'a', isHost: false, also: ['b'] }, { id: 'g', seq: t.seq, info, decks: { playset: null, engine: null }, log: [], canUndo: true });
  assert.ok(shared.zones['hand:a'].every((r) => r.id), 'the first player’s hand');
  assert.ok(shared.zones['hand:b'].every((r) => r.id), 'the second player’s hand');
  assert.ok(shared.zones['out:b'].every((r) => r.id), 'the second player’s face-down Outcome');
  assert.ok(shared.zones['hand:h'].every((r) => r.id === null), 'not the host’s hand');
  assert.ok(shared.zones.setAside.every((r) => r.id === null), 'no host powers');
  // The host sharing a screen with a guest still sees only what the host and that guest may see.
  const hostShared = view(t.state, { seatId: 'h', isHost: true, also: ['a'] }, { id: 'g', seq: t.seq, info, decks: { playset: null, engine: null }, log: [], canUndo: true });
  assert.ok(hostShared.zones['hand:a'].every((r) => r.id) && hostShared.zones['hand:b'].every((r) => r.id === null));
  assert.ok(canSee(t.state, { seatId: 'a', isHost: false, also: ['b'] }, t.state.zones['hand:b'][0]));
});
