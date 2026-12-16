// A game played over real WebSockets: host and two players, made-up decks (the real ones are
// copyrighted and never go into the repository). Checks who sees what, undo, and that a
// restarted server rebuilds the same table from its event log.

import { PROTOCOL_VERSION } from '@backfire/protocol';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, type RunningServer } from '../src/app.ts';
import { call, client, cookieOf } from './helpers.ts';

const webp = (fill: number) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(64, fill)]);

function card(id: string, index: number, kind: string, extra: object = {}) {
  return {
    id, index, sheet: 1, row: 0, col: 0, kind,
    title: `Made-up ${id}`, detail: `Detail of ${id}`, name: `Name ${id}`,
    front: { image: `cards/${id}-front.webp`, lines: [] },
    back: { image: `cards/${id}-back.webp`, lines: [] },
    flags: [],
    ...extra,
  };
}

function manifest(id: string, deck: 'playset' | 'engine', cards: ReturnType<typeof card>[]) {
  const counts: Record<string, number> = {};
  for (const c of cards) counts[c.kind] = (counts[c.kind] ?? 0) + 1;
  return {
    format: 'fiasco-table/playset@1', id, title: `Test ${deck}`, deck, lang: 'en',
    source: { file: 'test.pdf', pages: 2, pageSize: { w: 612, h: 792 } },
    layout: { cols: 2, rows: 2, card: { w: 252, h: 180 }, orientation: 'landscape', duplex: 'long', gridMethod: ['lines', 'lines'] },
    image: { w: 760, h: 543, type: 'image/webp' },
    counts, cards, warnings: [],
  };
}

const kinds = ['relationship', 'need', 'object', 'location'];
const PLAYSET = manifest('test-playset', 'playset', [
  card('cover', 0, 'setAside', { role: 'cover' }),
  ...kinds.flatMap((k, i) => [0, 1, 2, 3].map((j) => card(`k${i}${j}`, 1 + i * 4 + j, k))),
]);
const ENGINE = manifest('test-engine', 'engine', [
  ...[1, 2, 3, 4].map((v) => card(`pos${v}`, v, 'outcome', { polarity: 'positive', tilt: { value: v } })),
  ...[1, 2, 3, 4].map((v) => card(`neg${v}`, 4 + v, 'outcome', { polarity: 'negative', tilt: { value: v } })),
  card('ab3', 9, 'aftermath', { colour: 'blue', total: '3' }),
  card('ar3', 10, 'aftermath', { colour: 'red', total: '3' }),
]);

test('a game at the table', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'backfire-game-'));
  let server: RunningServer = await startServer({ dataDir, port: 0, log: () => {} });
  t.after(async () => {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const http = (path = '') => `http://127.0.0.1:${server.port}${path}`;
  const ws = () => `ws://127.0.0.1:${server.port}/ws`;

  const setup = await call('POST', http('/api/setup'), { body: { password: 'correct horse', hostName: 'Hosta', https: { mode: 'selfsigned', publicName: '127.0.0.1' } } });
  const cookie = cookieOf(setup);
  for (const m of [PLAYSET, ENGINE]) {
    const started = await call('POST', http('/api/playsets'), { cookie, body: { manifest: m } });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    for (const f of started.body.files) assert.equal((await call('PUT', http(`/api/uploads/${started.body.upload}/${f}`), { cookie, raw: webp(1), type: 'image/webp' })).status, 200);
    assert.equal((await call('POST', http(`/api/uploads/${started.body.upload}/finish`), { cookie })).status, 200);
  }
  const table = (await call('POST', http('/api/tables'), { cookie, body: { name: 'Game night', players: 3 } })).body;
  const invite = table.invite.split('/j/')[1];
  const hello = (extra: object) => ({ t: 'hello', v: PROTOCOL_VERSION, table: table.id, ...extra });

  type C = ReturnType<typeof client>;
  /** The newest game view each client has been sent, and the newest change seen anywhere. */
  const last = new Map<C, any>();
  let seq = 0;
  function track(c: C) {
    c.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'game') last.set(c, m.view);
    });
    return c;
  }
  /** This client's view once it has caught up with the newest change (or matches `ready`). */
  async function viewOf(c: C, ready = (v: any) => v.seq >= seq) {
    for (let i = 0; i < 400; i++) {
      const v = last.get(c);
      if (v && ready(v)) return v;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`no view at change ${seq}`);
  }
  let n = 0;
  /** Sends an action and waits for its ack; the actor's new view arrives before the ack. */
  async function act(c: C, action: object) {
    const id = `a${++n}`;
    c.ws.send(JSON.stringify({ t: 'act', id, action }));
    const ack = await c.next('ack');
    assert.equal(ack.id, id);
    const view = last.get(c);
    if (ack.ok) seq = view.seq;
    return { ack, view };
  }

  const host = track(client(ws(), hello({}), { cookie, origin: http() }));
  await host.next('welcome');
  const first = await viewOf(host);
  assert.equal(first.phase, 'setup');
  assert.equal(first.order.length, 3);

  async function sit(name: string, seatIndex: number) {
    const c = track(client(ws(), hello({ invite })));
    const welcome = await c.next('welcome');
    const seat = welcome.seats[seatIndex];
    c.ws.send(JSON.stringify({ t: 'claim', seatId: seat.id, name }));
    const claimed = await c.next('claimed');
    await viewOf(c);
    return { c, seatId: seat.id as string, key: claimed.key as string };
  }
  const bo = await sit('Bo', 1);
  let cass = await sit('Cass', 2);
  const hostSeat = first.order[0];

  await t.test('only the host sets up and deals', async () => {
    assert.equal((await act(bo.c, { type: 'configure', playset: PLAYSET.id, engine: ENGINE.id })).ack.ok, false);
    const r = await act(host, { type: 'configure', playset: PLAYSET.id, engine: ENGINE.id });
    assert.equal(r.ack.ok, true, r.ack.error);
    assert.equal(r.view.decks.playset.title, 'Test playset');
    assert.equal((await viewOf(bo.c)).config.playset, PLAYSET.id, 'everyone gets the change');
    const dealt = await act(host, { type: 'deal', each: 5, pos: 3, neg: 3 });
    assert.equal(dealt.ack.ok, true, dealt.ack.error);
    assert.equal(dealt.view.zones.pos.length, 3);
  });

  let boCard = '';
  await t.test('hands are private', async () => {
    const va = await viewOf(bo.c);
    const vh = await viewOf(host);
    const vv = await viewOf(cass.c);
    assert.equal(va.zones[`hand:${bo.seatId}`].length, 5);
    assert.ok(va.zones[`hand:${bo.seatId}`].every((r: any) => r.id));
    assert.ok(va.zones[`hand:${cass.seatId}`].every((r: any) => r.id === null));
    const json = JSON.stringify(va);
    for (const r of [...vh.zones[`hand:${hostSeat}`], ...vv.zones[`hand:${cass.seatId}`]]) assert.ok(!json.includes(`"${r.id}"`), `${r.id} leaked to Bo`);
    assert.ok(vh.zones.setAside.every((r: any) => r.id), 'the host sees the set-aside cards');
    boCard = va.zones[`hand:${bo.seatId}`][0].id;
    const front = va.cards[boCard].front;
    assert.match(front, /^\/p\/test-playset\/[A-Za-z0-9_-]{22}\/cards\/k\d\d-front\.webp$/);
    assert.equal((await call('GET', http(front))).status, 200, 'card images load from the URL in the view');
  });

  await t.test('playing a card shows it to everyone', async () => {
    const r = await act(bo.c, { type: 'play', card: boCard, pair: 0 });
    assert.equal(r.ack.ok, true, r.ack.error);
    const vv = await viewOf(cass.c);
    assert.deepEqual(vv.zones['pair:0'], [{ id: boCard }]);
    assert.equal(vv.cards[boCard].title, `Made-up ${boCard.slice(2)}`);
    assert.equal(vv.log.at(-1).type, 'play');
    assert.equal((await act(cass.c, { type: 'play', card: boCard, pair: 1 })).ack.ok, false, 'not from someone else’s hand');
  });

  await t.test('outcomes are given face down; undo takes one back', async () => {
    await act(host, { type: 'phase', phase: 'act1' });
    await act(host, { type: 'scene', seat: bo.seatId, mode: 'establish' });
    const given = await act(host, { type: 'give', polarity: 'positive', seat: cass.seatId });
    assert.equal(given.ack.ok, true, given.ack.error);
    const vv = await viewOf(cass.c);
    const va = await viewOf(bo.c);
    const mine = vv.zones[`out:${cass.seatId}`];
    assert.equal(mine.length, 1);
    assert.ok(mine[0].id && mine[0].up === false);
    assert.deepEqual(va.zones[`out:${cass.seatId}`], [{ id: null, polarity: 'positive' }]);
    assert.equal((await act(bo.c, { type: 'undo' })).ack.ok, false, 'players can’t undo');
    const undone = await act(host, { type: 'undo' });
    assert.equal(undone.ack.ok, true, undone.ack.error);
    assert.equal(undone.view.zones[`out:${cass.seatId}`].length, 0);
    assert.equal(undone.view.zones.pos.length, 3);
    assert.equal(undone.view.log.at(-1).type, 'undo');
    assert.ok(!undone.view.log.some((e: any) => e.type === 'give'), 'the undone action leaves the log');
    await act(host, { type: 'give', polarity: 'negative', seat: cass.seatId });
  });

  let bo2!: C;
  let host2!: C;
  let restarted: any;
  await t.test('a restarted server rebuilds the same table', async () => {
    const before = { bo: await viewOf(bo.c), host: await viewOf(host) };
    await server.close();
    server = await startServer({ dataDir, port: 0, log: () => {} });
    bo2 = track(client(ws(), hello({ seat: bo.key })));
    await bo2.next('welcome');
    const after = await viewOf(bo2);
    restarted = after;
    assert.deepEqual(after.zones, before.bo.zones);
    assert.equal(after.seq, before.bo.seq);
    assert.equal(after.scene, 1);
    cass = { ...cass, c: track(client(ws(), hello({ seat: cass.key }))) };
    await cass.c.next('welcome');
    await viewOf(cass.c);
    host2 = track(client(ws(), hello({}), { cookie, origin: http() }));
    await host2.next('welcome');
    assert.deepEqual((await viewOf(host2)).zones, before.host.zones);

  });

  await t.test('the host starts a new game', async () => {
    const r = await act(host2, { type: 'newGame' });
    assert.equal(r.ack.ok, true);
    assert.notEqual(r.view.id, restarted.id);
    assert.equal(r.view.dealt, false);
    assert.equal(r.view.phase, 'setup');
    assert.deepEqual(r.view.order, restarted.order, 'seat order carries over');
    assert.equal((await viewOf(bo2, (v) => v.id === r.view.id)).dealt, false, 'everyone moves to the new game');
    for (const c of [bo2, cass.c, host2]) await c.close();
  });

  await t.test('two players at one computer', async () => {
    const t2 = (await call('POST', http('/api/tables'), { cookie, body: { name: 'Sofa', players: 4 } })).body;
    const invite2 = t2.invite.split('/j/')[1];
    const hello2 = (extra: object) => ({ t: 'hello', v: PROTOCOL_VERSION, table: t2.id, ...extra });
    const host = track(client(ws(), hello2({}), { cookie, origin: http() }));
    const hw = await host.next('welcome');
    const [hostSeat, s1, s2, s3] = hw.seats.map((s: any) => s.id as string);

    // One browser takes seat 2, then adds a second player at the same computer in seat 3.
    const sofa = track(client(ws(), hello2({ invite: invite2 })));
    await sofa.next('welcome');
    sofa.ws.send(JSON.stringify({ t: 'claim', seatId: s1, name: 'Dot' }));
    const k1 = (await sofa.next('claimed')).key;
    sofa.ws.send(JSON.stringify({ t: 'claim', seatId: s2, name: 'Bea', also: true }));
    const second = await sofa.next('claimed');
    assert.equal(second.also, true);
    sofa.ws.send(JSON.stringify({ t: 'claim', seatId: s3, name: 'Cy', also: true }));
    assert.match((await sofa.next('error')).message, /most/, 'two players per computer at most');
    let seats: any[] = [];
    while (!seats.find((s: any) => s.id === s2)?.taken) seats = (await host.next('seats')).seats;
    assert.ok(seats.find((s: any) => s.id === s2).online, 'the second player counts as here');

    assert.equal((await act(host, { type: 'configure', playset: PLAYSET.id, engine: ENGINE.id })).ack.ok, true);
    assert.equal((await act(host, { type: 'deal', each: 4, pos: 3, neg: 3 })).ack.ok, true);
    const shared = await viewOf(sofa);
    assert.ok(shared.zones[`hand:${s1}`].every((r: any) => r.id) && shared.zones[`hand:${s2}`].every((r: any) => r.id), 'both hands');
    assert.ok(shared.zones[`hand:${hostSeat}`].every((r: any) => r.id === null), 'nobody else’s');
    assert.ok((await viewOf(host)).zones[`hand:${s2}`].every((r: any) => r.id === null), 'others don’t see the second hand');

    // Each action says which of the two makes it.
    const send = async (action: object, as?: string) => {
      const id = `s${++n}`;
      sofa.ws.send(JSON.stringify({ t: 'act', id, action, as }));
      const ack = await sofa.next('ack');
      if (ack.ok) seq = last.get(sofa).seq;
      return ack;
    };
    const beaCard = shared.zones[`hand:${s2}`][0].id;
    assert.equal((await send({ type: 'play', card: beaCard, pair: 1 })).ok, false, 'not from the first player’s hand');
    assert.equal((await send({ type: 'play', card: beaCard, pair: 1 }, s2)).ok, true);
    assert.match((await send({ type: 'character', seat: s3, name: 'X' }, s3)).error, /isn’t at this computer/);
    assert.equal((await send({ type: 'character', seat: s2, name: 'Bea’s character' }, s2)).ok, true);
    assert.equal((await viewOf(host)).characters[s2], 'Bea’s character');

    // Coming back: both seat keys bring both players back.
    await sofa.close();
    const back = track(client(ws(), hello2({ seat: k1, also: [second.key], invite: invite2 })));
    assert.deepEqual((await back.next('welcome')).you.also, [s2]);
    assert.ok((await viewOf(back)).zones[`hand:${s2}`].every((r: any) => r.id));
    // Without the invite link on this computer, no second player can be added.
    const noInvite = client(ws(), hello2({ seat: k1 }));
    await noInvite.next('welcome');
    noInvite.ws.send(JSON.stringify({ t: 'claim', seatId: s3, name: 'Cy', also: true }));
    assert.equal((await noInvite.next('error')).code, 'not-invited');
    await noInvite.close();

    // The host frees the second player's seat: the first player stays connected.
    assert.equal((await call('POST', http(`/api/tables/${t2.id}/seats/${s2}/free`), { cookie, headers: { origin: http() } })).status, 200);
    assert.deepEqual((await back.next('also')).seats, []);
    assert.ok((await viewOf(back, (v) => v.zones[`hand:${s2}`].every((r: any) => r.id === null))), 'the freed hand is private again');
    assert.equal(back.ws.readyState, back.ws.OPEN);

    // The host can add a player at their own computer without an invite; host powers stay with the host's seat.
    host.ws.send(JSON.stringify({ t: 'claim', seatId: s3, name: 'Cy', also: true }));
    assert.equal((await host.next('claimed')).also, true);
    const id = `h${++n}`;
    host.ws.send(JSON.stringify({ t: 'act', id, action: { type: 'shuffle' }, as: s3 }));
    assert.match((await host.next('ack')).error, /host/);
    for (const c of [host, back]) await c.close();
  });
});
