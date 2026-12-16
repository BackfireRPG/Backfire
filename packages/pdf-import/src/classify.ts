// Works out what each card is from its text: playset category headers, Engine
// deck faces (Outcome, Tilt, Aftermath, Let's Not), names on the backs, codes and
// footers that repeat on every card.

import type { PlaysetKind, TextLine } from './types.ts';

/** Lower-case ASCII letters only, so "R E LAt io n s h ip" and "💔 Relationship" both read "relationship". */
export const letters = (s: string) =>
  s
    .replace(/[łŁ]/g, 'l')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');

/** Letters, digits and the + and - of totals. */
export const compact = (s: string) =>
  s
    .replace(/[łŁ]/g, 'l')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[–—]/g, '-')
    .replace(/[^a-z0-9+\-]/g, '');

const KIND_WORDS: Record<PlaysetKind, { en: string[]; pl: string[] }> = {
  relationship: { en: ['relationship', 'relationships'], pl: ['relacja', 'relacje'] },
  need: { en: ['need', 'needs'], pl: ['potrzeba', 'potrzeby'] },
  object: { en: ['object', 'objects'], pl: ['przedmiot', 'przedmioty'] },
  location: { en: ['location', 'locations'], pl: ['miejsce', 'miejsca'] },
};

export interface Header {
  kind: PlaysetKind;
  lang: 'en' | 'pl';
  line: TextLine;
}

/** A playset category word in the top part of the card. */
export function playsetHeader(lines: TextLine[]): Header | null {
  for (const line of lines) {
    if (!line.upright || line.cy > 0.4) continue;
    const l = letters(line.text);
    for (const [kind, words] of Object.entries(KIND_WORDS) as [PlaysetKind, { en: string[]; pl: string[] }][]) {
      for (const lang of ['en', 'pl'] as const) {
        if (words[lang].some((w) => l === w)) return { kind, lang, line };
      }
    }
  }
  return null;
}

export type EngineFace =
  | { type: 'aftermathIndex'; total?: string }
  | { type: 'aftermathText'; colour: 'red' | 'blue'; total: string; body: string }
  | { type: 'outcome'; polarity: 'positive' | 'negative' }
  | { type: 'tilt'; value?: number; category?: string; text?: string }
  | { type: 'letsNot' };

const upright = (lines: TextLine[]) => {
  const up = lines.filter((l) => l.upright);
  return up.length ? up : lines;
};

const joinText = (lines: TextLine[]) => lines.map((l) => l.text.replace(/\s+/g, ' ').trim()).join(' ').replace(/\s+/g, ' ').trim();

function parseTotal(s: string): string | undefined {
  const c = compact(s);
  if (c === 'zero') return '0';
  const m = c.match(/(\d+-\d+|\d+\+?)/);
  return m?.[1];
}

export function engineFace(lines: TextLine[]): EngineFace | null {
  const up = upright(lines);
  if (!up.length) return null;
  const all = letters(up.map((l) => l.text).join(''));
  if (all.startsWith('aftermathtotal')) {
    const rest = up.filter((l) => !letters(l.text).startsWith('aftermath'));
    return { type: 'aftermathIndex', total: rest.length ? parseTotal(rest.map((l) => l.text).join('')) : undefined };
  }
  const headIdx = up.findIndex((l) => letters(l.text).startsWith('aftermath'));
  if (headIdx >= 0) {
    const m = compact(up[headIdx].text).match(/aftermath(red|blue)(\d+(?:-\d+)?\+?)/);
    if (m) return { type: 'aftermathText', colour: m[1] as 'red' | 'blue', total: m[2], body: joinText(up.slice(headIdx + 1)) };
  }
  if (all === 'positive') return { type: 'outcome', polarity: 'positive' };
  if (all === 'negative') return { type: 'outcome', polarity: 'negative' };
  if (all.startsWith('tilt')) {
    const value = up.map((l) => compact(l.text).match(/\+(\d+)/)?.[1]).find(Boolean);
    const catIdx = up.findIndex((l) => /:\s*$/.test(l.text.trim()));
    const category = catIdx >= 0 ? up[catIdx].text.trim().replace(/:\s*$/, '') : undefined;
    const body = catIdx >= 0 ? up.slice(catIdx + 1) : up.filter((l) => !letters(l.text).startsWith('tilt') && !/^\+\d+$/.test(compact(l.text)));
    return { type: 'tilt', value: value ? Number(value) : undefined, category, text: joinText(body) || undefined };
  }
  if (all.includes('letsnot')) return { type: 'letsNot' };
  return null;
}

/** A card number or code printed near the bottom: "PM01", "01". */
export function findCode(lines: TextLine[]): string | undefined {
  for (const l of lines) {
    if (!l.upright || l.cy < 0.7) continue;
    for (const c of l.chunks) if (/^([A-Z]{1,4}\d{1,3}|\d{1,3})$/.test(c.trim())) return c.trim();
  }
  return undefined;
}

/** Chunks of text that repeat on a large share of faces: footers, web addresses, the back's logo. */
export function repeatedChunks(faces: TextLine[][]): Set<string> {
  const counts = new Map<string, number>();
  let withText = 0;
  for (const lines of faces) {
    if (!lines.length) continue;
    withText++;
    const seen = new Set<string>();
    for (const l of lines) for (const c of l.chunks) seen.add(compact(c));
    for (const k of seen) if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const min = Math.max(3, withText * 0.3);
  return new Set([...counts].filter(([k, n]) => n >= min && !/^\d+$/.test(k)).map(([k]) => k));
}

/** Lines with repeated chunks, codes and the given header removed. */
export function contentLines(lines: TextLine[], repeated: Set<string>, drop: (TextLine | undefined)[] = []): TextLine[] {
  const out: TextLine[] = [];
  for (const l of lines) {
    if (!l.upright || drop.includes(l)) continue;
    const chunks = l.chunks.filter((c) => {
      const k = compact(c);
      if (!k || repeated.has(k)) return false;
      if (l.cy >= 0.7 && /^([A-Z]{1,4}\d{1,3}|\d{1,3})$/.test(c.trim())) return false;
      return true;
    });
    if (chunks.length) out.push({ ...l, chunks, text: chunks.join(' ') });
  }
  return out;
}

/** Splits a card's content into the category line(s) and the detail below them, by type size. */
export function titleAndDetail(lines: TextLine[]): { title?: string; detail?: string } {
  if (!lines.length) return {};
  const max = Math.max(...lines.map((l) => l.size));
  let n = 0;
  while (n < lines.length && lines[n].size >= max * 0.92) n++;
  if (n === 0 || n === lines.length) n = 1;
  const clean = (ls: TextLine[]) => ls.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim() || undefined;
  return { title: clean(lines.slice(0, n)), detail: clean(lines.slice(n)) };
}

/** The biggest upright line on a face, as a candidate character name. */
export function nameCandidate(lines: TextLine[], repeated: Set<string>): string | undefined {
  const content = contentLines(lines, repeated);
  if (!content.length || content.length > 3) return undefined;
  const max = Math.max(...content.map((l) => l.size));
  const big = content.filter((l) => l.size >= max * 0.92);
  const name = big.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
  return name.length && name.length <= 32 ? name : undefined;
}
