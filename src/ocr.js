// Offline text recognition for scanned pages (Tesseract, English), bundled in the app.
import { createWorker } from 'tesseract.js';

let workerPromise = null;
function getWorker() {
  if (!workerPromise) {
    const base = new URL('./ocr/', document.baseURI).href;
    workerPromise = createWorker('eng', 1, {
      workerPath: base + 'worker.min.js',
      corePath: base,
      langPath: base,
      gzip: false,
      workerBlobURL: false,
      cacheMethod: 'none',
    }).catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

// Returns text lines with boxes in canvas pixels.
export async function recognizeLines(canvas) {
  const worker = await getWorker();
  const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
  const lines = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) {
    const text = l.text.replace(/\s+/g, ' ').trim();
    if (!text || l.confidence < 35) continue;
    lines.push({ text, bbox: l.bbox, baseline: l.baseline, height: l.rowAttributes?.rowHeight || (l.bbox.y1 - l.bbox.y0) });
  }
  return lines;
}
