// Shared types for the PDF importer. Coordinates are PDF points with the
// origin at the page's top-left corner (y grows downward), as pdf.js's
// viewport at scale 1 gives them.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** An axis-aligned stroke or thin filled bar. For a horizontal segment `pos` is y and a..b is the x range. */
export interface Seg {
  pos: number;
  a: number;
  b: number;
  thickness: number;
}

export interface PageVectors {
  horizontal: Seg[];
  vertical: Seg[];
}

export interface Grid {
  /** Column edges, left to right (cols + 1 values). */
  xs: number[];
  /** Row edges, top to bottom (rows + 1 values). */
  ys: number[];
  method: 'lines' | 'copied' | 'manual';
}

/** One run of text on a card, after joining pdf.js items that share a baseline. */
export interface TextLine {
  text: string;
  /** Parts of the line separated by wide gaps (columns, a footer and its number). */
  chunks: string[];
  size: number;
  /** Centre of the line relative to the card's top-left corner, as fractions of the card's size. */
  cx: number;
  cy: number;
  upright: boolean;
}

export type PlaysetKind = 'relationship' | 'need' | 'object' | 'location';
export type CardKind =
  | PlaysetKind
  | 'blank'
  | 'setAside'
  | 'outcome'
  | 'aftermath'
  | 'letsNot';

export interface CardFace {
  /** Path of the image inside the playset folder, e.g. `cards/c01-front.webp`. */
  image: string;
  lines: string[];
}

export interface ImportedCard {
  id: string;
  /** Reading order: sheet by sheet, row by row. */
  index: number;
  sheet: number;
  row: number;
  col: number;
  kind: CardKind;
  /** Printed code such as `PM01`, or the printed number. */
  code?: string;
  /** Category line, e.g. "Old Friends"; for set-aside cards their heading. */
  title?: string;
  /** The specific detail, e.g. "Rival lighthouse keepers"; for Aftermath and Tilt their body text. */
  detail?: string;
  /** Character name printed on the back. */
  name?: string;
  /** Outcome cards. */
  polarity?: 'positive' | 'negative';
  /** Aftermath cards: which colour they belong to, and the totals they cover ("0", "6-7", "12+"). */
  colour?: 'red' | 'blue';
  total?: string;
  /** The Tilt element printed on the back of an Outcome card. */
  tilt?: { value?: number; category?: string; text?: string };
  /** For set-aside cards: what they look like. */
  role?: 'cover' | 'kickers' | 'other';
  /** Main colour of the card's header, sampled from the art, as #rrggbb. */
  accent?: string;
  front: CardFace;
  back: CardFace;
  flags: string[];
}

export interface PlaysetManifest {
  format: 'fiasco-table/playset@1';
  id: string;
  title: string;
  deck: 'playset' | 'engine';
  lang: 'en' | 'pl';
  source: {
    file: string;
    pages: number;
    pageSize: { w: number; h: number };
  };
  layout: {
    cols: number;
    rows: number;
    /** Card size in points. */
    card: { w: number; h: number };
    orientation: 'landscape' | 'portrait';
    duplex: 'long' | 'short' | 'none';
    gridMethod: Grid['method'][];
  };
  image: { w: number; h: number; type: string };
  counts: Partial<Record<CardKind, number>>;
  cards: ImportedCard[];
  warnings: string[];
}

/** What the importer needs from its host: a canvas and an image encoder. Node and the browser each provide one. */
export interface CanvasLike {
  width: number;
  height: number;
  getContext(type: '2d'): any;
}

export interface Platform {
  createCanvas(w: number, h: number): CanvasLike;
  encode(canvas: CanvasLike, type: string, quality: number): Promise<Uint8Array | Blob>;
}

export interface ImportOptions {
  /** The pdf.js module: `pdfjs-dist/legacy/build/pdf.mjs` in Node, `pdfjs-dist` in the browser. */
  pdfjs: any;
  platform: Platform;
  fileName: string;
  /** Long side of each card image in pixels. */
  imageLongSide?: number;
  /** How card images are encoded. WebP unless the browser can't encode it (Safari), then JPEG. */
  imageType?: 'image/webp' | 'image/jpeg';
  duplex?: 'auto' | 'long' | 'short' | 'none';
  onProgress?: (done: number, total: number, step: string) => void;
}

export interface ImportResult {
  manifest: PlaysetManifest;
  /** Image bytes keyed by the path used in the manifest. */
  images: Map<string, Uint8Array | Blob>;
  /** Each page's size and the grid its cards were cut along (for showing the cuts on a preview). */
  pages: { w: number; h: number; grid: Grid }[];
}
