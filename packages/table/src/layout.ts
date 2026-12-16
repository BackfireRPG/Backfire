// The board: players and the tiles each pair of neighbours shares alternate clockwise around
// the ring of a cols × rows grid. The Setup preview and the table both draw from this.

export type Arrow = '←' | '→' | '↑' | '↓';

export interface SeatCell {
  kind: 'seat';
  /** Index in turn order. */
  seat: number;
  col: number;
  row: number;
}

export interface PairCell {
  kind: 'pair';
  /** The tile between seat `pair` and seat `pair + 1` (the last one wraps to seat 0). */
  pair: number;
  col: number;
  row: number;
  /** The tile's two owners, in reading order: each with the arrow from this tile towards them. */
  ends: [{ seat: number; arrow: Arrow }, { seat: number; arrow: Arrow }];
}

export interface TrackLayout {
  players: number;
  cols: number;
  rows: number;
  cells: (SeatCell | PairCell)[];
  /** The middle of the ring (5 and 6 players), as CSS grid lines; null when there is none. */
  centre: { col: [number, number]; row: [number, number] } | null;
}

const GRID: Record<number, [number, number]> = { 3: [3, 2], 4: [4, 2], 5: [4, 3], 6: [5, 3] };
const READING: Record<Arrow, number> = { '←': 0, '↑': 1, '↓': 2, '→': 3 };

function arrow(from: [number, number], to: [number, number]): Arrow {
  if (to[0] < from[0]) return '←';
  if (to[0] > from[0]) return '→';
  return to[1] < from[1] ? '↑' : '↓';
}

export function trackLayout(players: number): TrackLayout {
  const grid = GRID[players];
  if (!grid) throw new RangeError(`A table has 3 to 6 players, not ${players}.`);
  const [cols, rows] = grid;
  const ring: [number, number][] = [];
  for (let c = 1; c <= cols; c++) ring.push([c, 1]);
  for (let r = 2; r < rows; r++) ring.push([cols, r]);
  for (let c = cols; c >= 1; c--) ring.push([c, rows]);
  for (let r = rows - 1; r >= 2; r--) ring.push([1, r]);

  const cells = ring.map((pos, k): SeatCell | PairCell => {
    if (k % 2 === 0) return { kind: 'seat', seat: k / 2, col: pos[0], row: pos[1] };
    const pair = (k - 1) / 2;
    const prev = ring[k - 1];
    const next = ring[(k + 1) % ring.length];
    const ends = [
      { seat: pair, arrow: arrow(pos, prev) },
      { seat: (pair + 1) % players, arrow: arrow(pos, next) },
    ].sort((a, b) => READING[a.arrow] - READING[b.arrow]) as PairCell['ends'];
    return { kind: 'pair', pair, col: pos[0], row: pos[1], ends };
  });
  return { players, cols, rows, cells, centre: rows >= 3 ? { col: [2, cols], row: [2, rows] } : null };
}

/** The two tiles a seat shares with its neighbours: with the next seat, then with the previous one. */
export function tilesOf(seat: number, players: number): [number, number] {
  return [seat, (seat - 1 + players) % players];
}

/** The two seats (indexes in turn order) that share a tile. */
export function ownersOf(pair: number, players: number): [number, number] {
  return [pair, (pair + 1) % players];
}
