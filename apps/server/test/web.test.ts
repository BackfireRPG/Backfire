// Serving the built web app: files added after the server started are served (an updated
// build needs no restart), app routes get index.html, and a missing file is a plain 404.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/app.ts';
import { call } from './helpers.ts';

test('web app files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'backfire-web-'));
  const webDir = join(root, 'web');
  await mkdir(join(webDir, 'assets'), { recursive: true });
  await writeFile(join(webDir, 'index.html'), '<!doctype html><title>app</title>');
  await writeFile(join(webDir, 'assets', 'old-1234.js'), 'export {}');
  const server = await startServer({ dataDir: join(root, 'data'), port: 0, webDir, log: () => {} });
  t.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  const url = (p: string) => `http://127.0.0.1:${server.port}${p}`;

  const home = await call('GET', url('/'));
  assert.equal(home.status, 200);
  assert.match(home.body, /<title>app/);
  assert.equal(home.headers['cache-control'], 'no-cache');

  await writeFile(join(webDir, 'assets', 'new-5678.js'), 'export {}');
  const fresh = await call('GET', url('/assets/new-5678.js'));
  assert.equal(fresh.status, 200, 'a file added after start is served');
  assert.match(String(fresh.headers['content-type']), /javascript/);
  assert.match(String(fresh.headers['cache-control']), /immutable/);

  for (const route of ['/import', '/playsets/some-id', '/t/abc123']) {
    const page = await call('GET', url(route));
    assert.equal(page.status, 200, route);
    assert.match(page.body, /<title>app/, route);
  }
  assert.equal((await call('GET', url('/assets/gone-0000.js'))).status, 404);
  assert.equal((await call('GET', url('/missing.png'))).status, 404);
  assert.equal((await call('GET', url('/api/nothing'))).status, 404);
});
