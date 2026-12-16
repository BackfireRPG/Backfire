// Runs the PDF importer in this browser tab. pdf.js is loaded only here, so the other
// pages stay small. The PDF never leaves the browser until the host saves the playset.

import type { ImportResult } from '@backfire/pdf-import';
import { t } from './text';

async function loadPdfjs() {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

/** Safari can't encode WebP from a canvas; it gets JPEG instead. */
function imageType(): 'image/webp' | 'image/jpeg' {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  return c.toDataURL('image/webp').startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';
}

export type Duplex = 'auto' | 'long' | 'short' | 'none';

export async function importInBrowser(
  data: Uint8Array,
  fileName: string,
  opts: { duplex?: Duplex; onProgress?: (done: number, total: number, step: string) => void } = {},
): Promise<ImportResult> {
  const [pdfjs, { importPdf }] = await Promise.all([loadPdfjs(), import('@backfire/pdf-import')]);
  return importPdf(data.slice(), {
    pdfjs,
    fileName,
    duplex: opts.duplex ?? 'auto',
    imageType: imageType(),
    onProgress: opts.onProgress,
    platform: {
      createCanvas: (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }),
      encode: (canvas, type, quality) =>
        new Promise((ok, fail) => (canvas as HTMLCanvasElement).toBlob((b) => (b ? ok(b) : fail(new Error(t('Could not encode a card image.')))), type, quality)),
    },
  });
}

/** Renders one page small, for the preview with the cut boxes. Keep the returned close() for when the preview goes. */
export async function openPreview(data: Uint8Array) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data: data.slice(), verbosity: 0 });
  const doc = await task.promise;
  return {
    pages: doc.numPages as number,
    async render(pageNo: number, width: number): Promise<string> {
      const page = await doc.getPage(pageNo);
      const vp1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: (width * (window.devicePixelRatio || 1)) / vp1.width });
      const canvas = Object.assign(document.createElement('canvas'), { width: Math.ceil(vp.width), height: Math.ceil(vp.height) });
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, canvas, viewport: vp, intent: 'print' }).promise;
      page.cleanup();
      return canvas.toDataURL('image/jpeg', 0.8);
    },
    close: () => task.destroy(),
  };
}
