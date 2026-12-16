// Turns a print-and-play PDF into a playset: finds the card grid on every page,
// pairs fronts with backs, cuts out each card's art, reads its text and sorts it.

import type {
  CanvasLike,
  CardKind,
  Grid,
  ImportedCard,
  ImportOptions,
  ImportResult,
  PlaysetManifest,
  Rect,
  TextLine,
} from './types.ts';
import { extractVectors } from './vectors.ts';
import { cellsOf, findGrid, mirrorGrid, sameShape } from './grid.ts';
import { linesIn, placeItems, type PlacedItem } from './text.ts';
import {
  compact,
  contentLines,
  engineFace,
  findCode,
  letters,
  nameCandidate,
  playsetHeader,
  repeatedChunks,
  titleAndDetail,
  type EngineFace,
} from './classify.ts';

interface PageInfo {
  w: number;
  h: number;
  grid: Grid | null;
  items: PlacedItem[];
}

interface RawFace {
  page: number;
  rect: Rect;
  lines: TextLine[];
  ink: number;
  accent?: string;
  bytes?: Uint8Array | Blob;
}

interface RawCard {
  sheet: number;
  row: number;
  col: number;
  a: RawFace;
  b: RawFace;
}

const INSET = 1; // points trimmed inside the cut line, so the line itself doesn't show

/** Share of pixels that aren't paper-white, and the most common strong colour in the top quarter. */
function analyse(canvas: CanvasLike): { ink: number; accent?: string } {
  const ctx = canvas.getContext('2d');
  const { width: w, height: h } = canvas;
  const data: Uint8ClampedArray = ctx.getImageData(0, 0, w, h).data;
  let inked = 0;
  let total = 0;
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  const step = 3;
  for (let y = Math.floor(h * 0.03); y < h * 0.97; y += step) {
    for (let x = Math.floor(w * 0.03); x < w * 0.97; x += step) {
      const i = (y * w + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      total++;
      if (Math.min(r, g, b) < 215) inked++;
      if (y < h * 0.25 && Math.max(r, g, b) - Math.min(r, g, b) > 60) {
        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
        const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
        e.n++;
        e.r += r;
        e.g += g;
        e.b += b;
        buckets.set(key, e);
      }
    }
  }
  let top: { n: number; r: number; g: number; b: number } | undefined;
  for (const e of buckets.values()) if (!top || e.n > top.n) top = e;
  const hex = (v: number) => Math.round(v).toString(16).padStart(2, '0');
  const accent = top && top.n > total * 0.01 ? `#${hex(top.r / top.n)}${hex(top.g / top.n)}${hex(top.b / top.n)}` : undefined;
  return { ink: total ? inked / total : 0, accent };
}

/** A playset's id from its title: lower case, plain letters, hyphens; at most 63 characters. */
export function slugify(s: string) {
  const slug = s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 63)
    .replace(/^-+|-+$/g, '');
  return slug || 'playset';
}

function titleFromFile(name: string) {
  return name
    .replace(/\.pdf$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b(pnp|print and play|cards|karty)\b/gi, '')
    .replace(/\b\d{8}\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function importPdf(data: Uint8Array, opts: ImportOptions): Promise<ImportResult> {
  const { pdfjs, platform } = opts;
  const longSide = opts.imageLongSide ?? 760;
  const imageType = opts.imageType ?? 'image/webp';
  const ext = imageType === 'image/jpeg' ? 'jpg' : 'webp';
  const progress = opts.onProgress ?? (() => {});
  const warnings: string[] = [];

  const task = pdfjs.getDocument({ data, isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  const n: number = doc.numPages;

  // 1. Read every page: cut lines, grid, text.
  const pages: PageInfo[] = [];
  for (let p = 1; p <= n; p++) {
    progress(p - 1, n * 2, 'Reading pages');
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const ops = await page.getOperatorList();
    const grid = findGrid(extractVectors(ops, pdfjs.OPS, vp.transform));
    const text = await page.getTextContent();
    pages.push({ w: vp.width, h: vp.height, grid, items: placeItems(text.items, vp.transform) });
    page.cleanup();
  }

  // 2. Fronts and backs: pages alternate when the PDF is meant for double-sided printing.
  const found = pages.filter((p) => p.grid);
  if (!found.length) throw new Error('No card grid found on any page.');
  const common = found[0].grid!;
  let duplex: 'long' | 'short' | 'none' = opts.duplex && opts.duplex !== 'auto' ? opts.duplex : 'none';
  if (opts.duplex === undefined || opts.duplex === 'auto') {
    const pairsMatch = n % 2 === 0 && pages.every((p, i) => i % 2 === 1 || !p.grid || !pages[i + 1].grid || sameShape(p.grid, pages[i + 1].grid!));
    duplex = pairsMatch ? 'long' : 'none';
  }
  for (let i = 0; i < n; i++) {
    if (pages[i].grid) continue;
    const partner = duplex === 'none' ? null : pages[i % 2 === 0 ? i + 1 : i - 1];
    pages[i].grid = partner?.grid ? mirrorGrid(partner.grid, pages[i].w, pages[i].h, duplex as 'long' | 'short') : { ...common, method: 'copied' };
    warnings.push(`Page ${i + 1}: no cut lines found; used the grid of ${partner?.grid ? 'the other side of the sheet' : 'another page'}.`);
  }

  const cellW = common.xs[1] - common.xs[0];
  const cellH = common.ys[1] - common.ys[0];
  const scale = longSide / Math.max(cellW - 2 * INSET, cellH - 2 * INSET);
  const imgW = Math.round((cellW - 2 * INSET) * scale);
  const imgH = Math.round((cellH - 2 * INSET) * scale);

  // 3. Render each page once and cut out the cards.
  const sheets: number[][] = duplex === 'none' ? pages.map((_, i) => [i]) : Array.from({ length: n / 2 }, (_, s) => [2 * s, 2 * s + 1]);
  const raw: RawCard[] = [];
  const blank = (page: number, rect: Rect): RawFace => ({ page, rect, lines: [], ink: 0 });

  const renderPage = async (index: number) => {
    const page = await doc.getPage(index + 1);
    const vp = page.getViewport({ scale });
    const canvas = platform.createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // 'print': these PDFs are made for printing, and the display intent waits for animation
    // frames, which browsers pause in background tabs (an import would stall if the host switched tabs).
    await page.render({ canvasContext: ctx, canvas, viewport: vp, intent: 'print' }).promise;
    page.cleanup();
    return canvas;
  };

  const cut = async (pageCanvas: CanvasLike, pageIndex: number, rect: Rect, turn: boolean): Promise<RawFace> => {
    const card = platform.createCanvas(imgW, imgH);
    const ctx = card.getContext('2d');
    if (turn) {
      ctx.translate(imgW, imgH);
      ctx.rotate(Math.PI);
    }
    ctx.drawImage(pageCanvas, (rect.x + INSET) * scale, (rect.y + INSET) * scale, (rect.w - 2 * INSET) * scale, (rect.h - 2 * INSET) * scale, 0, 0, imgW, imgH);
    const { ink, accent } = analyse(card);
    const lines = linesIn(pages[pageIndex].items, rect);
    const face: RawFace = { page: pageIndex + 1, rect, lines, ink, accent };
    if (ink > 0.004 || lines.length) face.bytes = await platform.encode(card, imageType, 0.86);
    return face;
  };

  for (let s = 0; s < sheets.length; s++) {
    const [ia, ib] = sheets[s];
    progress(n + s * 2, n * 2, 'Cutting out cards');
    const canvasA = await renderPage(ia);
    const canvasB = ib !== undefined ? await renderPage(ib) : null;
    const backCells = ib !== undefined ? cellsOf(pages[ib].grid!) : [];
    for (const cell of cellsOf(pages[ia].grid!)) {
      const a = await cut(canvasA, ia, cell, false);
      let b = blank(ib ?? ia, cell);
      if (canvasB && ib !== undefined) {
        const pb = pages[ib];
        const want =
          duplex === 'long'
            ? { x: pb.w - cell.x - cell.w, y: cell.y }
            : { x: cell.x, y: pb.h - cell.y - cell.h };
        const match = backCells.find((c) => Math.abs(c.x - want.x) < cell.w * 0.2 && Math.abs(c.y - want.y) < cell.h * 0.2);
        b = await cut(canvasB, ib, match ?? { ...want, w: cell.w, h: cell.h }, duplex === 'short');
      }
      if (!a.bytes && !b.bytes) continue; // empty cell on both sides
      raw.push({ sheet: s + 1, row: cell.row, col: cell.col, a, b });
    }
  }
  progress(n * 2, n * 2, 'Sorting cards');

  // 4. Sort the cards.
  const repeated = repeatedChunks(raw.flatMap((c) => [c.a.lines, c.b.lines]));
  const engine = raw.map((c) => [engineFace(c.a.lines), engineFace(c.b.lines)] as const);
  const headers = raw.map((c) => [playsetHeader(c.a.lines), playsetHeader(c.b.lines)] as const);
  const engineCount = engine.filter(([x, y]) => x || y).length;
  const playsetCount = headers.filter(([x, y]) => x || y).length;
  const deck: 'playset' | 'engine' = engineCount > playsetCount ? 'engine' : 'playset';
  const lang: 'en' | 'pl' = headers.some(([x, y]) => (x ?? y)?.lang === 'pl') ? 'pl' : 'en';

  // Playset title: the repeated footer that mentions Fiasco, else the file name.
  let title = titleFromFile(opts.fileName);
  for (const c of raw) {
    const footer = c.a.lines.flatMap((l) => l.chunks).find((ch) => repeated.has(compact(ch)) && /fiasco/i.test(ch));
    if (footer) {
      const t = footer.split(/[·|•]/)[0].replace(/\b(unofficial|nieoficjalny|fiasco|playset)\b/gi, '').replace(/\s+/g, ' ').trim();
      if (t) title = t;
      break;
    }
  }

  // Names on the backs. Official decks reuse some names (one family name on three cards), so
  // only text that is the playset's own title, or that sits on most backs like a logo, is skipped.
  const titleKey = compact(title);
  const names = raw.map((c) => [nameCandidate(c.a.lines, repeated), nameCandidate(c.b.lines, repeated)] as const);
  const nameUse = new Map<string, number>();
  for (const [x, y] of names) for (const v of [x, y]) if (v) nameUse.set(compact(v), (nameUse.get(compact(v)) ?? 0) + 1);
  const nameOf = (v?: string) => {
    if (!v) return undefined;
    const k = compact(v);
    if (titleKey.includes(k) || k.includes(titleKey) || (nameUse.get(k) ?? 0) > raw.length * 0.3) return undefined;
    return v;
  };
  // Lines that mention the playset's title ("<title> · blank card") aren't card content.
  const notTitle = (ls: TextLine[]) => ls.filter((l) => !compact(l.text).includes(titleKey));

  const images = new Map<string, Uint8Array | Blob>();
  const cards: ImportedCard[] = raw.map((c, index) => {
    const id = `c${String(index + 1).padStart(2, '0')}`;
    const [ea, eb] = engine[index];
    const [ha, hb] = headers[index];
    let front = c.a;
    let back = c.b;
    const card: Partial<ImportedCard> = { id, index, sheet: c.sheet, row: c.row, col: c.col, flags: [] };
    const flip = () => ([front, back] = [c.b, c.a]);

    const pick = (x: EngineFace | null, y: EngineFace | null, type: EngineFace['type']) =>
      x?.type === type ? { mine: x, other: y, swap: false } : y?.type === type ? { mine: y, other: x, swap: true } : null;

    const outcome = pick(ea, eb, 'outcome');
    const after = pick(ea, eb, 'aftermathText');
    if (outcome) {
      if (outcome.swap) flip();
      const o = outcome.mine as Extract<EngineFace, { type: 'outcome' }>;
      card.kind = 'outcome';
      card.polarity = o.polarity;
      if (outcome.other?.type === 'tilt') {
        const { value, category, text } = outcome.other;
        card.tilt = { value, category, text };
      }
    } else if (after) {
      if (after.swap) flip();
      const t = after.mine as Extract<EngineFace, { type: 'aftermathText' }>;
      card.kind = 'aftermath';
      card.colour = t.colour;
      card.total = (after.other?.type === 'aftermathIndex' && after.other.total) || t.total;
      card.detail = t.body || undefined;
    } else if (ea?.type === 'letsNot' || eb?.type === 'letsNot') {
      card.kind = 'letsNot';
    } else if (ha || hb) {
      if (!ha) flip();
      const h = (ha ?? hb)!;
      const content = notTitle(contentLines(front.lines, repeated, [h.line]));
      card.code = findCode(front.lines);
      if (!content.length) card.kind = 'blank';
      else {
        card.kind = h.kind;
        Object.assign(card, titleAndDetail(content));
      }
      card.name = nameOf(ha ? names[index][1] : names[index][0]);
    } else {
      card.kind = 'setAside';
      const text = letters(front.lines.map((l) => l.text).join(' '));
      card.role = /kicker|napoczatek/.test(text) ? 'kickers' : text.includes(letters(title)) || index === 0 ? 'cover' : 'other';
      card.title = titleAndDetail(contentLines(front.lines, repeated)).title;
      card.code = findCode(front.lines);
    }

    card.accent = front.accent;
    card.front = { image: `cards/${id}-front.${ext}`, lines: front.lines.map((l) => l.text) };
    card.back = { image: back.bytes ? `cards/${id}-back.${ext}` : '', lines: back.lines.map((l) => l.text) };
    if (front.bytes) images.set(card.front.image, front.bytes);
    if (back.bytes) images.set(card.back.image, back.bytes);
    if (!front.lines.length && front.ink > 0.004) card.flags!.push('no-text');
    return card as ImportedCard;
  });

  const counts: Partial<Record<CardKind, number>> = {};
  for (const c of cards) counts[c.kind] = (counts[c.kind] ?? 0) + 1;

  const manifest: PlaysetManifest = {
    format: 'fiasco-table/playset@1',
    id: slugify(title),
    title,
    deck,
    lang,
    source: { file: opts.fileName, pages: n, pageSize: { w: pages[0].w, h: pages[0].h } },
    layout: {
      cols: common.xs.length - 1,
      rows: common.ys.length - 1,
      card: { w: +cellW.toFixed(1), h: +cellH.toFixed(1) },
      orientation: cellW > cellH ? 'landscape' : 'portrait',
      duplex,
      gridMethod: pages.map((p) => p.grid!.method),
    },
    image: { w: imgW, h: imgH, type: imageType },
    counts,
    cards,
    warnings,
  };
  await task.destroy();
  return { manifest, images, pages: pages.map((p) => ({ w: p.w, h: p.h, grid: p.grid! })) };
}
