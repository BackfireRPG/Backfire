// Cameras: the signalling over the WebSocket and who may do what. No real video flows here (that
// needs browsers); mediasoup accepts made-up camera parameters, which is enough to check that the
// right players hear about the right cameras.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROTOCOL_VERSION } from '@backfire/protocol';
import { startServer, type RunningServer } from '../src/app.ts';
import { addressesFor, isPrivate } from '../src/video.ts';
import { call, client, cookieOf } from './helpers.ts';

const CAMERA = {
  mid: '0',
  codecs: [{ mimeType: 'video/VP8', payloadType: 101, clockRate: 90000, rtcpFeedback: [{ type: 'nack' }, { type: 'ccm', parameter: 'fir' }] }],
  headerExtensions: [],
  encodings: [{ ssrc: 22222222 }],
  rtcp: { cname: 'test' },
};

test('cameras', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'backfire-video-'));
  let server: RunningServer = await startServer({ dataDir, port: 0, log: () => {} });
  t.after(async () => {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  assert.equal(server.videoOff, null, 'the video router runs');
  const http = (path = '') => `http://127.0.0.1:${server.port}${path}`;
  const ws = () => `ws://127.0.0.1:${server.port}/ws`;
  const setup = await call('POST', http('/api/setup'), { body: { password: 'correct horse', hostName: 'Hosta', https: { mode: 'selfsigned', publicName: '127.0.0.1' } } });
  const cookie = cookieOf(setup);
  const newTable = async (name: string) => {
    const table = (await call('POST', http('/api/tables'), { cookie, body: { name, players: 3 } })).body;
    return { id: table.id as string, invite: table.invite.split('/j/')[1] as string };
  };
  const t1 = await newTable('One');
  const t2 = await newTable('Two');

  type C = ReturnType<typeof client>;
  let n = 0;
  async function video(c: C, req: object) {
    const id = `v${++n}`;
    c.ws.send(JSON.stringify({ t: 'video', id, req }));
    const reply = await c.next('videoReply');
    assert.equal(reply.id, id);
    return reply;
  }
  async function sit(table: { id: string; invite: string }, name: string) {
    const c = client(ws(), { t: 'hello', v: PROTOCOL_VERSION, table: table.id, invite: table.invite });
    const welcome = await c.next('welcome');
    const seat = welcome.seats.find((s: any) => !s.taken);
    c.ws.send(JSON.stringify({ t: 'claim', seatId: seat.id, name }));
    await c.next('claimed');
    return { c, seatId: seat.id as string };
  }

  const host = client(ws(), { t: 'hello', v: PROTOCOL_VERSION, table: t1.id }, { cookie, origin: http() });
  const hostSeat = (await host.next('welcome')).you.seatId;
  const bo = await sit(t1, 'Bo');
  const zed = await sit(t2, 'Zed');

  let caps: any;
  await t.test('only seated players join', async () => {
    const guest = client(ws(), { t: 'hello', v: PROTOCOL_VERSION, table: t1.id, invite: t1.invite });
    await guest.next('welcome');
    assert.match((await video(guest, { do: 'join' })).error, /seat/);
    await guest.close();
    assert.match((await video(bo.c, { do: 'transport', direction: 'send' })).error, /Join/);
    const joined = await video(host, { do: 'join' });
    assert.equal(joined.ok, true, joined.error);
    caps = joined.data.rtpCapabilities;
    assert.ok(caps.codecs.some((c: any) => c.mimeType === 'video/VP8'));
    assert.ok(!caps.codecs.some((c: any) => c.kind === 'audio'), 'no sound at all');
    assert.deepEqual(joined.data.cameras, []);
    assert.equal(joined.data.quality, 'normal');
    for (const c of [bo.c, zed.c]) assert.equal((await video(c, { do: 'join' })).ok, true);
  });

  let producer = '';
  await t.test('a camera goes in on the one UDP port and everyone at the table hears of it', async () => {
    const send = await video(host, { do: 'transport', direction: 'send' });
    assert.equal(send.ok, true, send.error);
    assert.ok(send.data.iceCandidates.length);
    for (const c of send.data.iceCandidates) {
      assert.equal(c.port, server.port, 'the same port number as the web page');
      assert.equal(c.protocol, 'udp');
    }
    assert.ok(send.data.iceCandidates.some((c: any) => c.address === '127.0.0.1'), 'the address this browser used');
    assert.match((await video(host, { do: 'produce', kind: 'audio', rtpParameters: CAMERA })).error, /no sound/);
    const made = await video(host, { do: 'produce', kind: 'video', rtpParameters: CAMERA });
    assert.equal(made.ok, true, made.error);
    producer = made.data.producer;
    const ev = (await bo.c.next('videoEvent')).ev;
    assert.deepEqual(ev, { event: 'camera', seatId: hostSeat, producer });
    await assert.rejects(zed.c.next('videoEvent', 300), 'another table hears nothing');
  });

  await t.test('players watch cameras at their own table only', async () => {
    assert.equal((await video(bo.c, { do: 'transport', direction: 'recv', rtpCapabilities: caps })).ok, true);
    const watched = await video(bo.c, { do: 'consume', producer });
    assert.equal(watched.ok, true, watched.error);
    assert.equal(watched.data.kind, 'video');
    assert.equal(watched.data.seatId, hostSeat);
    assert.equal((await video(bo.c, { do: 'resume', consumer: watched.data.id })).ok, true);
    assert.equal((await video(zed.c, { do: 'transport', direction: 'recv', rtpCapabilities: caps })).ok, true);
    assert.match((await video(zed.c, { do: 'consume', producer })).error, /off/);
    const rejoined = await video(bo.c, { do: 'join' });
    assert.deepEqual(rejoined.data.cameras, [{ seatId: hostSeat, producer }], 'a player joining later sees who has a camera on');
    assert.equal((await video(bo.c, { do: 'transport', direction: 'recv', rtpCapabilities: caps })).ok, true);
  });

  await t.test('the host sets the quality and sees the numbers', async () => {
    assert.match((await video(bo.c, { do: 'quality', quality: 'low' })).error, /host/);
    assert.match((await video(bo.c, { do: 'stats' })).error, /host/);
    assert.equal((await video(host, { do: 'quality', quality: 'low' })).ok, true);
    assert.deepEqual((await bo.c.next('videoEvent')).ev, { event: 'quality', quality: 'low' });
    const stats = await video(host, { do: 'stats' });
    assert.ok(stats.data.seats.some((s: any) => s.seatId === bo.seatId && s.where === 'this computer'));
  });

  await t.test('a camera goes away when its browser closes', async () => {
    await host.close();
    assert.deepEqual((await bo.c.next('videoEvent')).ev, { event: 'gone', seatId: hostSeat, producer });
    await server.close();
    server = await startServer({ dataDir, port: 0, log: () => {} });
    const back = client(`ws://127.0.0.1:${server.port}/ws`, { t: 'hello', v: PROTOCOL_VERSION, table: t1.id }, { cookie, origin: `http://127.0.0.1:${server.port}` });
    await back.next('welcome');
    assert.equal((await video(back, { do: 'join' })).data.quality, 'low', 'the quality is kept');
    await back.close();
    for (const c of [bo.c, zed.c]) await c.close();
  });
});

test('without the video router the table still works', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'backfire-novideo-'));
  const server = await startServer({ dataDir, port: 0, video: false, log: () => {} });
  try {
    assert.match(server.videoOff ?? '', /off/);
  } finally {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('which addresses a browser is told to send video to', async () => {
  const v4 = new Set([4]);
  assert.deepEqual(await addressesFor('127.0.0.1:30000', '127.0.0.1', v4), ['127.0.0.1', ...(await addressesFor(undefined, '192.168.1.9', v4))].filter((a, i, all) => all.indexOf(a) === i));
  assert.deepEqual(await addressesFor('203.0.113.7:30000', '198.51.100.2', v4), ['203.0.113.7'], 'from the internet: only the address it used');
  assert.deepEqual(await addressesFor('[::1]:30000', '::1', new Set([4, 6])).then((a) => a.slice(0, 2)), ['::1', '127.0.0.1']);
  assert.ok((await addressesFor('localhost:30000', '::1', new Set([4, 6]))).includes('127.0.0.1'));
  assert.ok(isPrivate('192.168.0.4') && isPrivate('::ffff:10.1.2.3') && isPrivate('fd00::1') && !isPrivate('8.8.8.8'));
});
