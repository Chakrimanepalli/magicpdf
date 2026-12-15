// Copies the offline OCR engine and English data into public/ocr (kept out of git).
import fs from 'fs';
const out = 'public/ocr';
fs.mkdirSync(out, { recursive: true });
const files = [
  ['node_modules/tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ['node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'eng.traineddata.gz'],
  ...['lstm', 'simd-lstm', 'relaxedsimd-lstm'].map((v) => [`node_modules/tesseract.js-core/tesseract-core-${v}.wasm.js`, `tesseract-core-${v}.wasm.js`]),
];
for (const [from, to] of files) fs.copyFileSync(from, `${out}/${to}`);
