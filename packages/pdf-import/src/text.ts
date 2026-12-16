// Places pdf.js text items on the page and joins them into lines per card.

import type { Rect, TextLine } from './types.ts';

export interface PlacedItem {
  str: string;
  /** Baseline origin in page coordinates (top-left origin). */
  ox: number;
  oy: number;
  /** Unit vector along the text, and unit vector toward the top of the glyphs. */
  ux: number;
  uy: number;
  upx: number;
  upy: number;
  size: number;
  width: number;
  cx: number;
  cy: number;
  /** 0 upright, 1 and 3 sideways, 2 upside down. */
  turn: number;
}

type M = number[];
const mul = (m: M, n: M) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

export function placeItems(items: any[], viewportTransform: number[]): PlacedItem[] {
  const out: PlacedItem[] = [];
  for (const it of items) {
    if (typeof it.str !== 'string' || !it.str.trim()) continue;
    const t = mul(viewportTransform, it.transform);
    const size = Math.hypot(t[2], t[3]);
    const along = Math.hypot(t[0], t[1]);
    if (size < 0.5 || along < 0.01) continue;
    const ux = t[0] / along;
    const uy = t[1] / along;
    const upx = t[2] / size;
    const upy = t[3] / size;
    const width = it.width || it.str.length * size * 0.5;
    const turn = ((Math.round(Math.atan2(uy, ux) / (Math.PI / 2)) % 4) + 4) % 4;
    out.push({
      str: it.str,
      ox: t[4],
      oy: t[5],
      ux,
      uy,
      upx,
      upy,
      size,
      width,
      cx: t[4] + (ux * width) / 2 + upx * size * 0.35,
      cy: t[5] + (uy * width) / 2 + upy * size * 0.35,
      turn,
    });
  }
  return out;
}

const inside = (r: Rect, x: number, y: number) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

/** Lines of text whose centre falls inside the card, top to bottom. */
export function linesIn(items: PlacedItem[], rect: Rect): TextLine[] {
  const mine: PlacedItem[] = [];
  for (const it of items) {
    if (!inside(rect, it.cx, it.cy)) continue;
    // Some art prints the same words twice on top of each other (an outline and a fill).
    const twin = mine.some((m) => m.str === it.str && Math.abs(m.ox - it.ox) < 0.3 * it.size && Math.abs(m.oy - it.oy) < 0.3 * it.size);
    if (!twin) mine.push(it);
  }
  const groups: { turn: number; base: number; size: number; items: PlacedItem[] }[] = [];
  for (const it of mine) {
    const base = it.ox * it.upx + it.oy * it.upy;
    const g = groups.find((g) => g.turn === it.turn && Math.abs(g.base - base) <= 0.4 * Math.max(g.size, it.size));
    if (g) {
      g.items.push(it);
      g.size = Math.max(g.size, it.size);
    } else groups.push({ turn: it.turn, base, size: it.size, items: [it] });
  }
  const lines: TextLine[] = groups.map((g) => {
    const along = (it: PlacedItem) => it.ox * it.ux + it.oy * it.uy;
    const sorted = g.items.sort((p, q) => along(p) - along(q));
    const chunks: string[] = [];
    let cur = '';
    let end = -Infinity;
    for (const it of sorted) {
      const start = along(it);
      const gap = start - end;
      if (cur && gap > 1.5 * g.size) {
        chunks.push(cur.trim());
        cur = '';
      } else if (cur && gap > 0.18 * g.size && !cur.endsWith(' ') && !it.str.startsWith(' ')) {
        cur += ' ';
      }
      cur += it.str;
      end = Math.max(end, start + it.width);
    }
    if (cur.trim()) chunks.push(cur.trim());
    const wsum = sorted.reduce((t, it) => t + it.width, 0) || 1;
    const cx = sorted.reduce((t, it) => t + it.cx * it.width, 0) / wsum;
    const cy = sorted.reduce((t, it) => t + it.cy * it.width, 0) / wsum;
    return {
      text: chunks.join('  '),
      chunks,
      size: g.size,
      cx: (cx - rect.x) / rect.w,
      cy: (cy - rect.y) / rect.h,
      upright: g.turn === 0,
    };
  });
  return lines.sort((p, q) => p.cy - q.cy || p.cx - q.cx);
}
