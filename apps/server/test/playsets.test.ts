// Saving, listing, editing and serving playsets. Uses a made-up three-card playset with
// stand-in image bytes: the real decks are copyrighted and never go into the repository.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/app.ts';
import { call, cookieOf } from './helpers.ts';

/** Bytes that pass the server's WebP check: a RIFF header saying WEBP, then filler. */
const webp = (fill: number) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(64, fill)]);
/** Stand-in bytes for one image, different for each path. */
const webpFor = (path: string) => webp([...path].reduce((a, ch) => (a + ch.charCodeAt(0)) % 256, 0));
const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(100, 32)]);

function card(n: number, kind: string, extra: object = {}) {
  const id = `c0${n}`;
  return {
    id,
    index: n - 1,
    sheet: 1,
    row: 0,
    col: n - 1,
    kind,
    title: `Made-up title ${n}`,
    detail: `Made-up detail ${n}`,
    front: { image: `cards/${id}-front.webp`, lines: [`Line on card ${n}`] },
    back: { image: `cards/${id}-back.webp`, lines: [] },
    flags: [],
    ...extra,
  };
}

const manifest = (over: object = {}) => ({
  format: 'fiasco-table/playset@1',
  id: 'test-playset',
  title: 'Test Playset',
  deck: 'playset',
  lang: 'en',
  source: { file: 'test.pdf', pages: 2, pageSize: { w: 612, h: 792 } },
  layout: { cols: 2, rows: 2, card: { w: 252, h: 180 }, orientation: 'landscape', duplex: 'long', gridMethod: ['lines', 'lines'] },
  image: { w: 760, h: 543, type: 'image/webp' },
  counts: { setAside: 1, relationship: 1, need: 1 },
  cards: [card(1, 'setAside', { role: 'cover' }), card(2, 'relationship', { name: 'Alex' }), card(3, 'need', { name: 'Sam' })],
  warnings: [],
  ...over,
});

test('playsets', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'backfire-playsets-'));
  const server = await startServer({ dataDir, port: 0, log: () => {} });
  const url = (path: string) => `http://127.0.0.1:${server.port}${path}`;
  t.after(async () => {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const setup = await call('POST', url('/api/setup'), { body: { password: 'correct horse', hostName: 'Host', https: { mode: 'selfsigned', publicName: '127.0.0.1' } } });
  const cookie = cookieOf(setup);

  /** Uploads every file the server asks for. */
  async function upload(files: string[], uploadId: string) {
    for (const f of files) {
      const res = await call('PUT', url(`/api/uploads/${uploadId}/${f}`), f.endsWith('.pdf') ? { cookie, raw: pdf, type: 'application/pdf' } : { cookie, raw: webpFor(f), type: 'image/webp' });
      assert.equal(res.status, 200, `${f}: ${JSON.stringify(res.body)}`);
    }
  }

  let base = '';

  await t.test('only the host can save', async () => {
    assert.equal((await call('POST', url('/api/playsets'), { body: { manifest: manifest() } })).status, 401);
    assert.equal((await call('GET', url('/api/playsets'))).status, 401);
  });

  await t.test('a manifest that names odd paths or repeats a card is refused', async () => {
    const bad = manifest({ cards: [card(1, 'need', { front: { image: '../../config.json', lines: [] } })] });
    assert.equal((await call('POST', url('/api/playsets'), { cookie, body: { manifest: bad } })).status, 400);
    const twice = manifest({ cards: [card(1, 'need'), card(1, 'need')] });
    assert.equal((await call('POST', url('/api/playsets'), { cookie, body: { manifest: twice } })).status, 400);
    const badId = manifest({ id: '../evil' });
    assert.equal((await call('POST', url('/api/playsets'), { cookie, body: { manifest: badId } })).status, 400);
  });

  await t.test('saving: manifest, every file, then finish', async () => {
    const begin = await call('POST', url('/api/playsets'), { cookie, body: { manifest: manifest(), withSource: true } });
    assert.equal(begin.status, 200);
    const { upload: id, files } = begin.body;
    assert.equal(files.length, 7); // 3 fronts, 3 backs, the PDF

    // Not part of the playset, or not what it claims to be.
    assert.equal((await call('PUT', url(`/api/uploads/${id}/cards/c09-front.webp`), { cookie, raw: webp(1), type: 'image/webp' })).status, 400);
    assert.equal((await call('PUT', url(`/api/uploads/${id}/cards/c01-front.webp`), { cookie, raw: Buffer.from('<html>'), type: 'image/webp' })).status, 400);
    assert.equal((await call('PUT', url(`/api/uploads/${id}/cards/c01-front.webp`), { cookie, body: { x: 1 } })).status, 415);

    // Finishing early says what is missing; nothing is saved yet.
    await upload(files.slice(0, 2), id);
    const early = await call('POST', url(`/api/uploads/${id}/finish`), { cookie });
    assert.equal(early.status, 400);
    assert.match(early.body.error, /4 card images/);
    assert.deepEqual((await call('GET', url('/api/playsets'), { cookie })).body, []);

    await upload(files.slice(2), id);
    const done = await call('POST', url(`/api/uploads/${id}/finish`), { cookie });
    assert.equal(done.status, 200);
    assert.equal(done.body.title, 'Test Playset');
    assert.equal(done.body.names, 2);
    assert.equal(done.body.cover, 'cards/c01-front.webp');
    assert.equal(done.body.hasSource, true);
    assert.match(done.body.base, /^\/p\/test-playset\/[A-Za-z0-9_-]{22}\/$/);
    base = done.body.base;
    assert.deepEqual(await readdir(join(dataDir, 'playsets', '.incoming')), []);
  });

  await t.test('images are served only with the right token', async () => {
    const img = await call('GET', url(`${base}cards/c02-front.webp`));
    assert.equal(img.status, 200);
    assert.equal(img.headers['content-type'], 'image/webp');
    assert.match(String(img.headers['cache-control']), /immutable/);
    assert.ok(img.bytes.equals(webpFor('cards/c02-front.webp')), 'the bytes that were uploaded');
    const wrong = base.replace(/\/[A-Za-z0-9_-]{22}\//, `/${'A'.repeat(22)}/`);
    assert.equal((await call('GET', url(`${wrong}cards/c02-front.webp`))).status, 404);
    assert.equal((await call('GET', url(`${base}manifest.json`))).status, 404);
    assert.equal((await call('GET', url(`${base}..%2Fmanifest.json`))).status, 404);
    assert.equal((await call('GET', url(`${base}source.pdf`))).headers['content-type'], 'application/pdf');
  });

  await t.test('the same id again needs “replace”, and gets new image addresses', async () => {
    const again = await call('POST', url('/api/playsets'), { cookie, body: { manifest: manifest() } });
    assert.equal(again.status, 409);
    assert.equal(again.body.exists, true);
    const begin = await call('POST', url('/api/playsets'), { cookie, body: { manifest: manifest({ title: 'Test Playset v2' }), replace: true } });
    await upload(begin.body.files, begin.body.upload);
    const done = await call('POST', url(`/api/uploads/${begin.body.upload}/finish`), { cookie });
    assert.equal(done.body.title, 'Test Playset v2');
    assert.equal(done.body.hasSource, false);
    assert.notEqual(done.body.base, base);
    assert.equal((await call('GET', url(`${base}cards/c02-front.webp`))).status, 404);
    base = done.body.base;
    assert.equal((await call('GET', url('/api/playsets'), { cookie })).body.length, 1);
  });

  await t.test('the host fixes sorting and text; images stay', async () => {
    const detail = (await call('GET', url('/api/playsets/test-playset'), { cookie })).body;
    const m = detail.manifest;
    m.cards[2].kind = 'object';
    m.cards[2].title = 'Fixed title';
    m.useNames = false;
    const saved = await call('PUT', url('/api/playsets/test-playset'), { cookie, body: m });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.manifest.cards[2].kind, 'object');
    assert.ok(saved.body.manifest.edited);
    assert.equal(saved.body.base, base, 'editing text keeps the image addresses');
    const list = (await call('GET', url('/api/playsets'), { cookie })).body;
    assert.equal(list[0].useNames, false);

    m.cards[2].front.image = 'cards/c09-front.webp';
    assert.equal((await call('PUT', url('/api/playsets/test-playset'), { cookie, body: m })).status, 400);
  });

  await t.test('an unfinished upload can be dropped', async () => {
    const begin = await call('POST', url('/api/playsets'), { cookie, body: { manifest: manifest({ id: 'other' }) } });
    assert.ok(existsSync(join(dataDir, 'playsets', '.incoming', begin.body.upload)));
    assert.equal((await call('DELETE', url(`/api/uploads/${begin.body.upload}`), { cookie })).status, 200);
    assert.ok(!existsSync(join(dataDir, 'playsets', '.incoming', begin.body.upload)));
    assert.equal((await call('POST', url(`/api/uploads/${begin.body.upload}/finish`), { cookie })).status, 404);
  });

  await t.test('a typed playset (playset creator): no pictures, no files to upload, cards can be added later', async () => {
    const typedCard = (n: number, kind: string, extra: object = {}) => ({
      ...card(n, kind, extra),
      sheet: 0,
      row: n - 1,
      col: 0,
      front: { image: '', lines: [] },
      back: { image: '', lines: [] },
    });
    const typed = manifest({
      id: 'typed-set',
      title: 'Typed Set',
      origin: 'typed',
      source: { file: '', pages: 1, pageSize: { w: 1, h: 1 } },
      layout: { cols: 1, rows: 1, card: { w: 88, h: 63 }, orientation: 'landscape', duplex: 'none', gridMethod: [] },
      image: { w: 880, h: 630, type: 'typed' },
      counts: { relationship: 1, need: 1 },
      cards: [typedCard(1, 'relationship', { name: 'Alex' }), typedCard(2, 'need')],
    });
    const begin = await call('POST', url('/api/playsets'), { cookie, body: { manifest: typed } });
    assert.equal(begin.status, 200);
    assert.deepEqual(begin.body.files, []);
    const done = await call('POST', url(`/api/uploads/${begin.body.upload}/finish`), { cookie });
    assert.equal(done.status, 200);
    const listed = (await call('GET', url('/api/playsets'), { cookie })).body.find((p: any) => p.id === 'typed-set');
    assert.equal(listed.typed, true);
    assert.equal(listed.cover, undefined);

    // Cards can be added and removed later, since there are no pictures to keep in step.
    const more = { ...typed, cards: [...typed.cards, typedCard(3, 'object')], counts: { relationship: 1, need: 1, object: 1 } };
    const put = await call('PUT', url('/api/playsets/typed-set'), { cookie, body: more });
    assert.equal(put.status, 200);
    assert.equal(put.body.manifest.cards.length, 3);

    // A typed playset may not carry pictures, and an imported one still needs some.
    const withPicture = { ...typed, id: 'typed-pic', cards: [card(1, 'relationship')] };
    assert.equal((await call('POST', url('/api/playsets'), { cookie, body: { manifest: withPicture } })).status, 400);
    const noPictures = { ...typed, id: 'pdf-nopic', origin: undefined };
    assert.equal((await call('POST', url('/api/playsets'), { cookie, body: { manifest: noPictures } })).status, 400);
    assert.equal((await call('DELETE', url('/api/playsets/typed-set'), { cookie })).status, 200);
  });

  await t.test('removing a playset', async () => {
    assert.equal((await call('DELETE', url('/api/playsets/test-playset'), { cookie })).status, 200);
    assert.equal((await call('GET', url(`${base}cards/c02-front.webp`))).status, 404);
    assert.equal((await call('DELETE', url('/api/playsets/test-playset'), { cookie })).status, 404);
  });
});
