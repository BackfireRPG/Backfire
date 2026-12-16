import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownersOf, tilesOf, trackLayout } from '../src/layout.ts';

const GRIDS: Record<number, [number, number]> = { 3: [3, 2], 4: [4, 2], 5: [4, 3], 6: [5, 3] };

for (const n of [3, 4, 5, 6]) {
  test(`track for ${n} players`, () => {
    const t = trackLayout(n);
    assert.deepEqual([t.cols, t.rows], GRIDS[n]);
    assert.equal(t.cells.length, 2 * n, 'one seat and one tile per player');
    t.cells.forEach((c, k) => assert.equal(c.kind, k % 2 === 0 ? 'seat' : 'pair', 'seats and tiles alternate'));
    assert.deepEqual(t.cells.filter((c) => c.kind === 'seat').map((c) => c.kind === 'seat' && c.seat), [...Array(n).keys()]);
    const at = new Map(t.cells.map((c) => [`${c.col},${c.row}`, c]));
    assert.equal(at.size, t.cells.length, 'no two cells share a place');
    for (const c of t.cells) {
      assert.ok(c.col === 1 || c.col === t.cols || c.row === 1 || c.row === t.rows, 'every cell is on the ring');
      if (c.kind !== 'pair') continue;
      assert.deepEqual(c.ends.map((e) => e.seat).sort(), ownersOf(c.pair, n).sort(), 'a tile belongs to its two neighbours');
      for (const end of c.ends) {
        const step = { '←': [-1, 0], '→': [1, 0], '↑': [0, -1], '↓': [0, 1] }[end.arrow];
        const target = at.get(`${c.col + step[0]},${c.row + step[1]}`);
        assert.ok(target?.kind === 'seat' && target.seat === end.seat, `the ${end.arrow} arrow on tile ${c.pair} points at seat ${end.seat}`);
      }
    }
    assert.equal(Boolean(t.centre), n >= 5, 'the middle holds the scene and piles with 5 or 6 players');
  });
}

test('tiles a seat shares', () => {
  assert.deepEqual(tilesOf(0, 4), [0, 3]);
  assert.deepEqual(tilesOf(2, 4), [2, 1]);
  assert.deepEqual(ownersOf(3, 4), [3, 0]);
  assert.throws(() => trackLayout(7));
});
