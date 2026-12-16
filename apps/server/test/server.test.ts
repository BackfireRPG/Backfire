// End-to-end tests of the server: first run, sign-in, tables, invite links, live
// presence over WebSocket, reconnecting, replacing links, and a restart.
//   npm test -w @backfire/server

import { PROTOCOL_VERSION } from '@backfire/protocol';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { WebSocket } from 'ws';
import { startServer, type RunningServer } from '../src/app.ts';
import { lanAddresses } from '../src/certs.ts';
import { isLoopback } from '../src/listener.ts';
import { inviteToken } from '../src/auth.ts';
import { call, client, cookieOf } from './helpers.ts';

test('server', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'backfire-test-'));
  let server: RunningServer = await startServer({ dataDir, port: 0, log: () => {} });
  const http = () => `http://127.0.0.1:${server.port}`;
  const https = () => `https://127.0.0.1:${server.port}`;
  const ws = () => `ws://127.0.0.1:${server.port}/ws`;
  const wss = () => `wss://127.0.0.1:${server.port}/ws`;
  let cookie = '';
  let table: any;

  t.after(async () => {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  await t.test('loopback detection', () => {
    assert.ok(isLoopback('127.0.0.1'));
    assert.ok(isLoopback('::1'));
    assert.ok(isLoopback('::ffff:127.0.0.1'));
    assert.ok(!isLoopback('192.168.1.20'));
    assert.ok(!isLoopback('::ffff:10.0.0.2'));
    assert.ok(!isLoopback(undefined));
  });

  await t.test('before setup, both http and https answer on the one port', async () => {
    const a = await call('GET', `${http()}/api/status`);
    assert.equal(a.status, 200);
    assert.equal(a.body.setUp, false);
    assert.equal(a.body.local, true);
    const b = await call('GET', `${https()}/api/status`);
    assert.equal(b.body.setUp, false);
    assert.ok(server.setupCode, 'a setup code is printed before setup');
  });

  const lan = lanAddresses()[0];
  await t.test('other devices get https and need the setup code', { skip: !lan && 'no LAN address' }, async () => {
    const plain = await call('GET', `http://${lan}:${server.port}/api/status`);
    assert.equal(plain.status, 308);
    assert.match(String(plain.headers.location), new RegExp(`^https://${lan.replace(/\./g, '\\.')}:${server.port}/api/status`));
    const body = { password: 'correct horse', hostName: 'Ren', https: { mode: 'selfsigned' } };
    const denied = await call('POST', `https://${lan}:${server.port}/api/setup`, { body });
    assert.equal(denied.status, 403);
    const status = await call('GET', `https://${lan}:${server.port}/api/status`);
    assert.equal(status.body.local, false);
  });

  await t.test('setup checks its input, then signs the host in', async () => {
    const bad = await call('POST', `${http()}/api/setup`, { body: { password: 'short', hostName: '', https: { mode: 'selfsigned' } } });
    assert.equal(bad.status, 400);
    const duckNoAgree = await call('POST', `${http()}/api/setup`, {
      body: { password: 'correct horse', hostName: 'Ren', https: { mode: 'duckdns', subdomain: 'x', token: '00000000-0000-0000-0000-000000000000' } },
    });
    assert.equal(duckNoAgree.status, 400, 'DuckDNS needs the Let’s Encrypt agreement');
    const crossSite = await call('POST', `${http()}/api/setup`, {
      body: { password: 'correct horse', hostName: 'Ren', https: { mode: 'selfsigned', publicName: '127.0.0.1' } },
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(crossSite.status, 403);
    const ok = await call('POST', `${http()}/api/setup`, { body: { password: 'correct horse', hostName: 'Ren', https: { mode: 'selfsigned', publicName: '127.0.0.1' } } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.signedIn, true);
    assert.equal(ok.body.https.state, 'ready');
    assert.equal(ok.body.https.publicUrl, `https://127.0.0.1:${server.port}`);
    cookie = cookieOf(ok);
    assert.match(String(ok.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
    const again = await call('POST', `${http()}/api/setup`, { body: { password: 'x'.repeat(9), hostName: 'Someone', https: { mode: 'selfsigned' } } });
    assert.equal(again.status, 409);
  });

  await t.test('host API needs the session', async () => {
    const anon = await call('GET', `${https()}/api/tables`);
    assert.equal(anon.status, 401);
    const good = await call('POST', `${https()}/api/login`, { body: { password: 'correct horse' } });
    assert.equal(good.status, 200);
  });

  await t.test('a table has one invite link; the host has seat 1 and the rest are open', async () => {
    const res = await call('POST', `${https()}/api/tables`, { cookie, body: { name: 'Friday', players: 4 } });
    assert.equal(res.status, 200);
    table = res.body;
    assert.match(table.invite, new RegExp(`^https://127\\.0\\.0\\.1:${server.port}/t/${table.id}/j/[A-Za-z0-9_-]{22}$`));
    assert.deepEqual(
      table.seats.map((s: any) => [s.name, s.isHost, s.taken]),
      [['Ren', true, true], ['', false, false], ['', false, false], ['', false, false]],
    );
    assert.equal((await call('POST', `${https()}/api/tables`, { cookie, body: { name: 'x', players: 2 } })).status, 400);
    assert.equal((await call('POST', `${https()}/api/tables`, { cookie, body: { name: 'x', players: 7 } })).status, 400);
  });

  const inviteOf = (tbl: any) => tbl.invite.split('/j/')[1];
  const hello = (extra: object) => ({ t: 'hello', v: PROTOCOL_VERSION, table: table.id, ...extra });
  const claim = (c: ReturnType<typeof client>, seatId: string, name: string) => c.ws.send(JSON.stringify({ t: 'claim', seatId, name }));
  let boKey = '';

  await t.test('players open the link, pick a seat, and come back to it', async () => {
    const host = client(ws(), hello({}), { cookie, origin: http() });
    assert.equal((await host.next('welcome')).you.isHost, true);

    // Two players open the link: not seated yet, they see the seats.
    const bo = client(wss(), hello({ invite: inviteOf(table) }));
    const cass = client(wss(), hello({ invite: inviteOf(table) }));
    const aw = await bo.next('welcome');
    assert.equal(aw.you, null);
    assert.equal(aw.seats.filter((s: any) => !s.taken).length, 3);
    await cass.next('welcome');
    // Someone still picking doesn't count as online.
    await assert.rejects(host.next('presence', 300), /no presence/);

    // Both go for seat 2 at once: one gets it, the other is told.
    const [seat2, seat3] = [table.seats[1].id, table.seats[2].id];
    claim(bo, seat2, 'Bo');
    claim(cass, seat2, 'Cass');
    const got = await bo.next('claimed');
    assert.equal(got.seatId, seat2);
    boKey = got.key;
    assert.equal((await cass.next('error')).code, 'seat-taken');
    for (const c of [host, bo, cass]) {
      const s = (await c.next('seats')).seats[1];
      assert.deepEqual([s.name, s.taken, s.online], ['Bo', true, true]);
    }
    claim(cass, seat3, 'Cass');
    const cassKey = (await cass.next('claimed')).key;
    for (const c of [host, bo, cass]) assert.equal((await c.next('seats')).seats[2].name, 'Cass');

    // No second seat, no empty names, no taking the host's or a taken seat.
    claim(bo, table.seats[3].id, 'Bo again');
    assert.equal((await bo.next('error')).code, 'bad-message');
    const dot = client(wss(), hello({ invite: inviteOf(table) }));
    await dot.next('welcome');
    claim(dot, table.seats[3].id, '   ');
    assert.equal((await dot.next('error')).code, 'bad-message');
    claim(dot, table.seats[0].id, 'Dot');
    assert.equal((await dot.next('error')).code, 'seat-taken');
    claim(dot, seat2, 'Dot');
    assert.equal((await dot.next('error')).code, 'seat-taken');

    // Bo drops and comes back with the seat key alone.
    await bo.close();
    assert.deepEqual(await host.next('presence'), { t: 'presence', seatId: seat2, online: false });
    const bo2 = client(wss(), hello({ seat: boKey }));
    assert.equal((await bo2.next('welcome')).you.seatId, seat2);
    assert.deepEqual(await host.next('presence'), { t: 'presence', seatId: seat2, online: true });

    // Two tabs on one seat: closing one keeps the seat online.
    const bo3 = client(wss(), hello({ seat: boKey }));
    await bo3.next('welcome');
    await bo3.close();
    await assert.rejects(host.next('presence', 400), /no presence/);

    // A page on another site can't use the host's cookie.
    const evil = client(ws(), hello({}), { cookie, origin: 'https://evil.example' });
    assert.equal((await evil.next('error')).code, 'not-invited');
    assert.equal((await evil.closedWith()).code, 4001);

    // Rubbish, a made-up invite, a made-up seat key and a wrong table are refused.
    const junk = client(wss(), { nope: true });
    assert.equal((await junk.next('error')).code, 'bad-message');
    const fake = client(wss(), hello({ invite: 'A'.repeat(22) }));
    assert.equal((await fake.next('error')).code, 'not-invited');
    const fakeKey = client(wss(), hello({ seat: 'B'.repeat(43) }));
    assert.equal((await fakeKey.next('error')).code, 'not-invited');
    const lost = client(wss(), { t: 'hello', v: PROTOCOL_VERSION, table: 'nosuchtab', invite: inviteOf(table) });
    assert.equal((await lost.next('error')).code, 'unknown-table');

    // A new link: whoever is still picking with the old one is let go; seated players stay.
    const fresh = await call('POST', `${https()}/api/tables/${table.id}/new-link`, { cookie });
    assert.equal(fresh.status, 200);
    assert.notEqual(inviteOf(fresh.body), inviteOf(table));
    assert.equal((await dot.next('error')).code, 'revoked');
    assert.equal((await dot.closedWith()).code, 4001);
    const stale = client(wss(), hello({ invite: inviteOf(table) }));
    assert.equal((await stale.next('error')).code, 'not-invited');
    assert.equal(bo2.ws.readyState, WebSocket.OPEN);
    table = fresh.body;

    // The host frees Cass's seat: Cass is told, the key stops working, and with the
    // current link Cass is back to picking a seat.
    assert.equal((await call('POST', `${https()}/api/tables/${table.id}/seats/${table.seats[0].id}/free`, { cookie })).status, 404);
    const freed = await call('POST', `${https()}/api/tables/${table.id}/seats/${seat3}/free`, { cookie });
    assert.deepEqual([freed.body.seats[2].name, freed.body.seats[2].taken], ['', false]);
    assert.equal((await cass.next('error')).code, 'freed');
    assert.equal((await cass.closedWith()).code, 4001);
    const cassBack = client(wss(), hello({ seat: cassKey, invite: inviteOf(table) }));
    assert.equal((await cassBack.next('welcome')).you, null);

    await Promise.all([bo2.close(), cassBack.close(), host.close()]);
  });

  await t.test('wrong passwords are limited', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await call('POST', `${https()}/api/login`, { body: { password: 'nope' } })).status, 401);
    assert.equal((await call('POST', `${https()}/api/login`, { body: { password: 'correct horse' } })).status, 429);
  });

  await t.test('after a restart, the host session, tables, link and seats still work', async () => {
    await server.close();
    server = await startServer({ dataDir, port: 0, log: () => {} });
    const s = await call('GET', `${https()}/api/status`, { cookie });
    assert.equal(s.body.setUp, true);
    assert.equal(s.body.signedIn, true);
    assert.equal(server.setupCode, undefined);
    const tables = await call('GET', `${https()}/api/tables`, { cookie });
    assert.equal(tables.body[0].id, table.id);
    // The link carries the port, which port 0 changes; the token itself is the same.
    assert.equal(inviteOf(tables.body[0]), inviteOf(table));
    assert.equal(tables.body[0].seats[1].name, 'Bo');
    const bo = client(wss(), hello({ seat: boKey }));
    const w = await bo.next('welcome');
    assert.equal(w.you.seatId, table.seats[1].id);
    assert.equal(w.table.name, 'Friday');

    // Removing the table lets everyone go and the link stops working.
    assert.equal((await call('DELETE', `${https()}/api/tables/${table.id}`, { cookie })).status, 200);
    assert.equal((await bo.next('error')).code, 'unknown-table');
    const late = client(wss(), hello({ invite: inviteOf(table) }));
    assert.equal((await late.next('error')).code, 'unknown-table');
  });

  await t.test('invite tokens depend on the secret, the table and the version', () => {
    const secret = Buffer.alloc(32, 7).toString('base64');
    const a = inviteToken(secret, 'table1', 1);
    assert.equal(a.length, 22);
    assert.notEqual(a, inviteToken(secret, 'table1', 2));
    assert.notEqual(a, inviteToken(secret, 'table2', 1));
    assert.notEqual(a, inviteToken(Buffer.alloc(32, 8).toString('base64'), 'table1', 1));
  });
});

test('with no address typed in, links use the internet address, and the home one is offered too', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'backfire-test-'));
  const ip = '203.0.113.7'; // a documentation address: nothing here goes online
  const server = await startServer({ dataDir, port: 0, log: () => {}, findPublicIp: async () => ip });
  t.after(async () => {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const local = `http://127.0.0.1:${server.port}`;
  const ok = await call('POST', `${local}/api/setup`, { body: { password: 'correct horse', hostName: 'Ren', https: { mode: 'selfsigned' } } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.https.publicUrl, `https://${ip}:${server.port}`);
  const lan = lanAddresses()[0];
  assert.equal(ok.body.https.homeUrl, lan ? `https://${lan}:${server.port}` : undefined);

  // The self-signed certificate now names the internet address as well.
  const cert = await new Promise<import('node:crypto').X509Certificate>((done, fail) => {
    const s = tlsConnect({ host: '127.0.0.1', port: server.port, rejectUnauthorized: false }, () => {
      done(s.getPeerX509Certificate()!);
      s.end();
    });
    s.on('error', fail);
  });
  assert.ok(cert.checkIP(ip), 'the certificate covers the internet address');

  const table = (await call('POST', `${local}/api/tables`, { cookie: cookieOf(ok), body: { name: 'Friday', players: 3 } })).body;
  assert.match(table.invite, new RegExp(`^https://203\\.0\\.113\\.7:${server.port}/t/${table.id}/j/`));
  if (lan) {
    assert.equal(table.homeInvite, table.invite.replace(`https://${ip}:`, `https://${lan}:`));
    // Plain http from the home network goes to https on the same address, not out to the internet one.
    const plain = await call('GET', `http://${lan}:${server.port}/api/status`);
    assert.equal(plain.status, 308);
    assert.equal(plain.headers.location, `https://${lan}:${server.port}/api/status`);
  }
});
