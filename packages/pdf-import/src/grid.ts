// Finds the card grid on a page from its cut lines: clusters collinear segments
// into lines, then looks for evenly spaced runs of lines in both directions that
// split the page into cells of a playing card's proportions.

import type { Grid, PageVectors, Seg } from './types.ts';

export interface Line {
  pos: number;
  intervals: [number, number][];
  covered: number;
}

/** Groups segments lying on the same line; dashes closer than `bridge` count as one stroke. */
export function clusterLines(segs: Seg[], tol = 1.2, bridge = 8): Line[] {
  const sorted = [...segs].sort((p, q) => p.pos - q.pos);
  const groups: Seg[][] = [];
  for (const s of sorted) {
    const g = groups[groups.length - 1];
    if (g && s.pos - g[0].pos <= tol) g.push(s);
    else groups.push([s]);
  }
  return groups.map((g) => {
    const len = g.reduce((t, s) => t + (s.b - s.a), 0) || 1;
    const pos = g.reduce((t, s) => t + s.pos * (s.b - s.a), 0) / len;
    const merged: [number, number][] = [];
    for (const [a, b] of g.map((s) => [s.a, s.b] as [number, number]).sort((p, q) => p[0] - q[0])) {
      const m = merged[merged.length - 1];
      if (m && a <= m[1] + bridge) m[1] = Math.max(m[1], b);
      else merged.push([a, b]);
    }
    return { pos, intervals: merged, covered: merged.reduce((t, [a, b]) => t + b - a, 0) };
  });
}

/** Share of a..b that the line covers. */
export function coverage(line: Line, a: number, b: number): number {
  let c = 0;
  for (const [p, q] of line.intervals) c += Math.max(0, Math.min(q, b) - Math.max(p, a));
  return c / (b - a);
}

interface Chain {
  lines: Line[];
  step: number;
  err: number;
}

/** Runs of evenly spaced lines, longest first. */
function chains(lines: Line[], minStep: number, maxStep: number, tol = 2): Chain[] {
  const cand = lines.filter((l) => l.covered >= 40);
  const found: Chain[] = [];
  for (let i = 0; i < cand.length; i++) {
    for (let j = i + 1; j < cand.length; j++) {
      const step = cand[j].pos - cand[i].pos;
      if (step < minStep) continue;
      if (step > maxStep) break;
      const chain = [cand[i]];
      let err = 0;
      let cur = cand[i].pos;
      for (;;) {
        const want = cur + step;
        let best: Line | null = null;
        for (const l of cand) if (!best || Math.abs(l.pos - want) < Math.abs(best.pos - want)) best = l;
        if (!best || Math.abs(best.pos - want) > tol) break;
        chain.push(best);
        err += Math.abs(best.pos - want);
        cur = best.pos;
      }
      found.push({ lines: chain, step, err });
    }
  }
  return found.sort((p, q) => q.lines.length - p.lines.length || p.err - q.err);
}

// Card sides between about 1.25 in (90 pt) and 5.8 in (420 pt) cover minis to tarot.
const MIN_SIDE = 90;
const MAX_SIDE = 420;

export function findGrid(vectors: PageVectors): Grid | null {
  const xChains = chains(clusterLines(vectors.vertical), MIN_SIDE, MAX_SIDE).slice(0, 10);
  const yChains = chains(clusterLines(vectors.horizontal), MIN_SIDE, MAX_SIDE).slice(0, 10);
  let best: { grid: Grid; score: number } | null = null;
  for (const cx of xChains) {
    for (const cy of yChains) {
      const ratio = Math.max(cx.step, cy.step) / Math.min(cx.step, cy.step);
      if (ratio < 1.15 || ratio > 1.85) continue;
      const xs = cx.lines.map((l) => l.pos);
      const ys = cy.lines.map((l) => l.pos);
      const [x0, x1] = [xs[0], xs[xs.length - 1]];
      const [y0, y1] = [ys[0], ys[ys.length - 1]];
      // Cut lines run along the whole grid; card decorations don't.
      if (!cx.lines.every((l) => coverage(l, y0, y1) >= 0.5)) continue;
      if (!cy.lines.every((l) => coverage(l, x0, x1) >= 0.5)) continue;
      // More cells first; then lines that run the whole grid (cut lines) over boxes that only frame parts of it.
      const cover = [...cx.lines.map((l) => coverage(l, y0, y1)), ...cy.lines.map((l) => coverage(l, x0, x1))];
      const meanCover = cover.reduce((t, v) => t + Math.min(v, 1), 0) / cover.length;
      const score = (xs.length - 1) * (ys.length - 1) * 1000 + meanCover * 100 - cx.err - cy.err;
      if (!best || score > best.score) best = { grid: { xs, ys, method: 'lines' }, score };
    }
  }
  return best?.grid ?? null;
}

export function cellsOf(grid: Grid) {
  const cells: { row: number; col: number; x: number; y: number; w: number; h: number }[] = [];
  for (let r = 0; r < grid.ys.length - 1; r++) {
    for (let c = 0; c < grid.xs.length - 1; c++) {
      cells.push({ row: r, col: c, x: grid.xs[c], y: grid.ys[r], w: grid.xs[c + 1] - grid.xs[c], h: grid.ys[r + 1] - grid.ys[r] });
    }
  }
  return cells;
}

export const sameShape = (a: Grid, b: Grid) => a.xs.length === b.xs.length && a.ys.length === b.ys.length;

/** The grid as seen from the other side of the sheet. */
export function mirrorGrid(g: Grid, pageW: number, pageH: number, flip: 'long' | 'short'): Grid {
  return flip === 'long'
    ? { xs: g.xs.map((x) => pageW - x).reverse(), ys: g.ys, method: 'copied' }
    : { xs: g.xs, ys: g.ys.map((y) => pageH - y).reverse(), method: 'copied' };
}
