// Helpers for the Tilt and the Aftermath. They read a view (what this person can see) and only
// suggest; the host still moves the cards.

import type { GameView } from '@backfire/protocol';

export interface SeatTotals {
  /** Outcome cards held, by polarity (everyone knows these). */
  pos: number;
  neg: number;
  /** Values of the face-up ones. */
  posSum: number;
  negSum: number;
  /** Still face down. */
  hidden: number;
  /** posSum − negSum. */
  total: number;
}

export function outcomeTotals(v: GameView): Record<string, SeatTotals> {
  const out: Record<string, SeatTotals> = {};
  for (const seat of v.order) {
    const t: SeatTotals = { pos: 0, neg: 0, posSum: 0, negSum: 0, hidden: 0, total: 0 };
    for (const ref of v.zones[`out:${seat}`] ?? []) {
      const info = ref.id ? v.cards[ref.id] : undefined;
      const polarity = info?.polarity ?? ref.polarity;
      if (polarity === 'positive') t.pos++;
      else if (polarity === 'negative') t.neg++;
      if (!ref.id || !ref.up) {
        t.hidden++;
        continue;
      }
      const value = info?.tilt?.value ?? 0;
      if (polarity === 'positive') t.posSum += value;
      else if (polarity === 'negative') t.negSum += value;
    }
    t.total = t.posSum - t.negSum;
    out[seat] = t;
  }
  return out;
}

/** At the Tilt: who holds the highest positive and the highest negative (face-up cards; ties are all marked). */
export function tiltMarks(v: GameView): { positive: string[]; negative: string[] } {
  const totals = outcomeTotals(v);
  const top = (key: 'posSum' | 'negSum') => {
    const best = Math.max(0, ...v.order.map((s) => totals[s][key]));
    return best > 0 ? v.order.filter((s) => totals[s][key] === best) : [];
  };
  return { positive: top('posSum'), negative: top('negSum') };
}

/** Whether an Aftermath card's printed total ("3", "6-7", "12+") covers this many points. */
export function totalCovers(printed: string, points: number): boolean {
  const m = printed.trim().match(/^(\d+)\s*(?:([-–])\s*(\d+)|(\+))?$/);
  if (!m) return false;
  const low = Number(m[1]);
  if (m[4]) return points >= low;
  if (m[3]) return points >= low && points <= Number(m[3]);
  return points === low;
}

/**
 * The Aftermath cards that match a total: the colour the host set for a positive total (the other
 * for a negative one), and the printed total covering its size. A total of zero matches both colours.
 */
export function aftermathFor(v: GameView, total: number): string[] {
  const negative = v.aftermathPositive === 'blue' ? 'red' : 'blue';
  const colours = total > 0 ? [v.aftermathPositive] : total < 0 ? [negative] : [v.aftermathPositive, negative];
  return Object.entries(v.cards)
    .filter(([, c]) => c.kind === 'aftermath' && c.colour && colours.includes(c.colour) && c.total && totalCovers(c.total, Math.abs(total)))
    .map(([id]) => id);
}
