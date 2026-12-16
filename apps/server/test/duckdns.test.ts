// The DuckDNS client against a stand-in for duckdns.org.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DuckDns } from '../src/duckdns.ts';

test('DuckDNS client', async (t) => {
  const seen: URLSearchParams[] = [];
  const fake = createServer((req, res) => {
    const q = new URL(req.url!, 'http://x').searchParams;
    seen.push(q);
    res.end(q.get('token') === 'good-token' ? 'OK\n203.0.113.7\n\nUPDATED' : 'KO');
  });
  await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', () => ok()));
  t.after(() => fake.close());
  const base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

  const duck = new DuckDns('mytable', 'good-token', base);
  assert.equal(duck.domain, 'mytable.duckdns.org');

  assert.equal(await duck.updateIp(), '203.0.113.7');
  assert.equal(seen[0].get('domains'), 'mytable');
  assert.equal(seen[0].get('ip'), '');

  await duck.setTxt('abc123');
  assert.equal(seen[1].get('txt'), 'abc123');
  assert.equal(seen[1].get('clear'), null);

  await duck.clearTxt();
  assert.equal(seen[2].get('clear'), 'true');

  await assert.rejects(new DuckDns('mytable', 'bad-token', base).updateIp(), /refused/);
});
