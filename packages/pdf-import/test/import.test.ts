// Runs the importer on real print-and-play PDFs. They are copyrighted, so they are not in the
// repository: list local copies in BACKFIRE_TEST_PDFS (paths separated by ":"). Without it the
// test is skipped. Checks the shape of the result and, for the decks we know, the card counts.
//   BACKFIRE_TEST_PDFS=/path/to/playset.pdf:/path/to/engine-deck.pdf npm test -w @backfire/pdf-import

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createCanvas } from '@napi-rs/canvas';
import { PlaysetManifest } from '@backfire/protocol';
import { importPdf, type Platform } from '../src/index.ts';

const files = (process.env.BACKFIRE_TEST_PDFS ?? '').split(':').filter(Boolean);

const platform: Platform = {
  createCanvas: (w, h) => createCanvas(w, h) as any,
  encode: async (canvas, type, quality) => (canvas as any).encode(type === 'image/webp' ? 'webp' : 'jpeg', Math.round(quality * 100)),
};

/** How many cards of each kind the official print-and-play decks hold, by the id the importer gives them. */
const KNOWN: Record<string, { counts: Record<string, number>; names?: number; lang?: string }> = {
  'poppleton-mall': { counts: { setAside: 1, relationship: 18, need: 13, object: 9, location: 9, blank: 4 }, names: 49 },
  'fiasco-engine-deck': { counts: { outcome: 32, aftermath: 20, letsNot: 2 } },
  'a-new-holiday-classic': { counts: { setAside: 2, relationship: 19, need: 13, object: 9, location: 9, blank: 2 }, names: 50, lang: 'en' },
  'nowy-swiateczny-klasyk': { counts: { setAside: 2, relationship: 19, need: 13, object: 9, location: 9, blank: 2 }, names: 50, lang: 'pl' },
};

test('importing print-and-play PDFs', { skip: !files.length && 'BACKFIRE_TEST_PDFS is not set' }, async (t) => {
  for (const file of files) {
    await t.test(basename(file), { timeout: 300_000 }, async () => {
      const { manifest, images } = await importPdf(new Uint8Array(await readFile(file)), { pdfjs, platform, fileName: basename(file) });

      // The server accepts it as it is.
      const parsed = PlaysetManifest.safeParse(manifest);
      assert.ok(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues.slice(0, 3)));

      // Every image the manifest names exists, and is WebP.
      for (const c of manifest.cards) {
        assert.ok(c.front.image, `${c.id} has a front`);
        for (const path of [c.front.image, c.back.image].filter(Boolean)) {
          const bytes = Buffer.from(images.get(path) as Uint8Array);
          assert.equal(bytes.toString('latin1', 8, 12), 'WEBP', path);
        }
      }
      assert.equal(Object.values(manifest.counts).reduce((a, b) => a + (b ?? 0), 0), manifest.cards.length);

      const known = KNOWN[manifest.id];
      if (!known) return t.diagnostic(`${manifest.id}: no expected counts, checked the shape only`);
      assert.deepEqual(manifest.counts, known.counts);
      if (known.names) assert.equal(manifest.cards.filter((c) => c.name).length, known.names);
      if (known.lang) assert.equal(manifest.lang, known.lang);
    });
  }
});
