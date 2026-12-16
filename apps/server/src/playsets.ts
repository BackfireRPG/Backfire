// Saved playsets: one folder each under <data>/playsets/<id>/ with manifest.json, the card
// images (cards/*.webp) and, if the host kept it, source.pdf. The cards are copyrighted, so
// they live only here, in the host's own data folder.
//
// Saving is an upload in three steps: the manifest (checked here), then every file it names,
// then "finish", which moves the finished folder into place in one rename. A half-finished
// upload never shows up as a playset.

import { createHmac, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PlaysetManifest, type PlaysetSummary } from '@backfire/protocol';

const INCOMING = '.incoming';
const MAX_IMAGE = 4 * 1024 * 1024;
const MAX_PDF = 200 * 1024 * 1024;
const UPLOAD_TTL = 60 * 60 * 1000;
export const SOURCE_PDF = 'source.pdf';

export class PlaysetError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly exists = false,
  ) {
    super(message);
  }
}

interface Upload {
  id: string;
  manifest: PlaysetManifest;
  replace: boolean;
  expected: Set<string>;
  optional: Set<string>;
  received: Set<string>;
  started: number;
}

const isWebp = (b: Buffer) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP';
const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const isPdf = (b: Buffer) => b.length > 5 && b.toString('latin1', 0, 5) === '%PDF-';

export const MIME: Record<string, string> = { webp: 'image/webp', jpg: 'image/jpeg', pdf: 'application/pdf' };

/**
 * Every image file the manifest refers to. Throws if two cards share an id or an image, if an
 * imported playset has no picture at all, or if a typed one (playset creator) has any.
 */
function imagesOf(m: PlaysetManifest): Set<string> {
  const ids = new Set<string>();
  const files = new Set<string>();
  for (const c of m.cards) {
    if (ids.has(c.id)) throw new PlaysetError(`Two cards are called ${c.id}.`, 400);
    ids.add(c.id);
    for (const f of [c.front.image, c.back.image]) {
      if (!f) continue;
      if (files.has(f)) throw new PlaysetError(`Two cards use the image ${f}.`, 400);
      files.add(f);
    }
  }
  if (m.origin === 'typed') {
    if (files.size) throw new PlaysetError('Typed cards have no pictures.', 400);
  } else if (!m.cards.some((c) => c.front.image)) {
    throw new PlaysetError('No card has a picture.', 400);
  }
  return files;
}

export class Playsets {
  private uploads = new Map<string, Upload>();
  private sweep: NodeJS.Timeout;

  constructor(
    private dir: string,
    private secret: () => string,
  ) {
    this.sweep = setInterval(() => this.expire(), 10 * 60 * 1000);
    this.sweep.unref();
  }

  /** Removes uploads that were never finished, including any left by a crash. */
  async init() {
    await rm(join(this.dir, INCOMING), { recursive: true, force: true });
    await mkdir(join(this.dir, INCOMING), { recursive: true, mode: 0o700 });
  }

  private async expire() {
    for (const u of this.uploads.values()) if (Date.now() - u.started > UPLOAD_TTL) await this.abort(u.id);
  }

  close() {
    clearInterval(this.sweep);
  }

  /** Part of every image URL: knowing it is what lets a browser see the cards. Changes when the playset is uploaded again. */
  token(m: PlaysetManifest): string {
    return createHmac('sha256', Buffer.from(this.secret(), 'base64')).update(`playset:${m.id}:${m.saved}`).digest('base64url').slice(0, 22);
  }

  base(m: PlaysetManifest): string {
    return `/p/${m.id}/${this.token(m)}/`;
  }

  private folder(id: string) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(id)) throw new PlaysetError('No such playset.', 404);
    return join(this.dir, id);
  }

  async read(id: string): Promise<PlaysetManifest | undefined> {
    let text: string;
    try {
      text = await readFile(join(this.folder(id), 'manifest.json'), 'utf8');
    } catch {
      return undefined;
    }
    const parsed = PlaysetManifest.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  }

  hasSource(id: string): boolean {
    return existsSync(join(this.folder(id), SOURCE_PDF));
  }

  summary(m: PlaysetManifest): PlaysetSummary {
    const cover = m.cards.find((c) => c.role === 'cover') ?? m.cards.find((c) => c.kind === 'outcome') ?? m.cards[0];
    return {
      id: m.id,
      title: m.title,
      deck: m.deck,
      lang: m.lang,
      counts: m.counts,
      cards: m.cards.length,
      names: m.cards.filter((c) => c.name).length,
      useNames: m.useNames ?? true,
      saved: m.saved ?? '',
      base: this.base(m),
      cover: cover?.front.image || undefined,
      hasSource: this.hasSource(m.id),
      typed: m.origin === 'typed',
    };
  }

  async list(): Promise<PlaysetSummary[]> {
    const out: PlaysetSummary[] = [];
    for (const entry of await readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const m = await this.read(entry.name).catch(() => undefined);
      if (m) out.push(this.summary(m));
    }
    return out.sort((a, b) => (a.deck === b.deck ? a.title.localeCompare(b.title) : a.deck === 'playset' ? -1 : 1));
  }

  async begin(manifest: PlaysetManifest, opts: { replace?: boolean; withSource?: boolean }): Promise<{ upload: string; files: string[] }> {
    const images = imagesOf(manifest);
    if (!opts.replace && existsSync(this.folder(manifest.id))) {
      throw new PlaysetError(`A playset called “${manifest.title}” is already saved.`, 409, true);
    }
    const id = randomBytes(12).toString('base64url');
    await mkdir(join(this.dir, INCOMING, id, 'cards'), { recursive: true, mode: 0o700 });
    const optional = new Set(opts.withSource ? [SOURCE_PDF] : []);
    this.uploads.set(id, { id, manifest, replace: Boolean(opts.replace), expected: images, optional, received: new Set(), started: Date.now() });
    return { upload: id, files: [...images, ...optional] };
  }

  private upload(id: string): Upload {
    const u = this.uploads.get(id);
    if (!u) throw new PlaysetError('This upload has expired. Save again.', 404);
    return u;
  }

  async put(uploadId: string, path: string, bytes: Buffer) {
    const u = this.upload(uploadId);
    if (!u.expected.has(path) && !u.optional.has(path)) throw new PlaysetError(`${path} is not part of this playset.`, 400);
    const ext = path.split('.').pop()!;
    const ok = ext === 'pdf' ? isPdf(bytes) && bytes.length <= MAX_PDF : bytes.length <= MAX_IMAGE && (ext === 'webp' ? isWebp(bytes) : isJpeg(bytes));
    if (!ok) throw new PlaysetError(`${path} is not a ${ext.toUpperCase()} file of a sensible size.`, 400);
    await writeFile(join(this.dir, INCOMING, u.id, path), bytes, { mode: 0o600 });
    u.received.add(path);
  }

  async finish(uploadId: string): Promise<PlaysetManifest> {
    const u = this.upload(uploadId);
    const missing = [...u.expected].filter((f) => !u.received.has(f));
    if (missing.length) throw new PlaysetError(`${missing.length} card images didn’t arrive (first: ${missing[0]}).`, 400);
    const manifest: PlaysetManifest = { ...u.manifest, saved: new Date().toISOString(), edited: undefined };
    const staged = join(this.dir, INCOMING, u.id);
    await writeFile(join(staged, 'manifest.json'), JSON.stringify(manifest, null, 1), { mode: 0o600 });
    const target = this.folder(manifest.id);
    const old = join(this.dir, INCOMING, `${u.id}-old`);
    if (existsSync(target)) {
      if (!u.replace) throw new PlaysetError(`A playset called “${manifest.title}” is already saved.`, 409, true);
      await rename(target, old);
    }
    await rename(staged, target);
    await rm(old, { recursive: true, force: true });
    this.uploads.delete(u.id);
    return manifest;
  }

  async abort(uploadId: string) {
    this.uploads.delete(uploadId);
    await rm(join(this.dir, INCOMING, uploadId), { recursive: true, force: true });
  }

  /** The host changed text, sorting or names. The images stay as they are. */
  async update(id: string, next: PlaysetManifest): Promise<PlaysetManifest> {
    const current = await this.read(id);
    if (!current) throw new PlaysetError('No such playset.', 404);
    if (next.id !== id) throw new PlaysetError('A playset’s id can’t change.', 400);
    const before = imagesOf(current);
    const after = imagesOf(next);
    if (before.size !== after.size || [...after].some((f) => !before.has(f))) throw new PlaysetError('Card images can’t be added or removed here: import the PDF again instead.', 400);
    const manifest: PlaysetManifest = { ...next, saved: current.saved, edited: new Date().toISOString() };
    const file = join(this.folder(id), 'manifest.json');
    await writeFile(`${file}.tmp`, JSON.stringify(manifest, null, 1), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
    return manifest;
  }

  async remove(id: string): Promise<boolean> {
    const folder = this.folder(id);
    if (!existsSync(folder)) return false;
    await rm(folder, { recursive: true, force: true });
    return true;
  }

  /** The file behind an image URL, if the token is right. */
  async file(id: string, token: string, path: string): Promise<{ path: string; size: number; type: string } | undefined> {
    if (!/^(cards\/[a-z0-9-]{1,40}\.(webp|jpg)|source\.pdf)$/.test(path)) return undefined;
    const m = await this.read(id).catch(() => undefined);
    if (!m || token.length !== 22 || token !== this.token(m)) return undefined;
    const abs = join(this.folder(id), path);
    const st = await stat(abs).catch(() => undefined);
    if (!st?.isFile()) return undefined;
    return { path: abs, size: st.size, type: MIME[path.split('.').pop()!] };
  }
}
