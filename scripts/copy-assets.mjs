// Copies the offline OCR engine and English data into public/ocr (kept out of git).
import fs from 'fs';
import zlib from 'zlib';
const out = 'public/ocr';
fs.mkdirSync(out, { recursive: true });
const files = [
  ['node_modules/tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ...['lstm', 'simd-lstm', 'relaxedsimd-lstm'].map((v) => [`node_modules/tesseract.js-core/tesseract-core-${v}.wasm.js`, `tesseract-core-${v}.wasm.js`]),
];
for (const [from, to] of files) fs.copyFileSync(from, `${out}/${to}`);
// Android's build unpacks .gz assets and drops the .gz name, so ship the data unpacked.
fs.writeFileSync(`${out}/eng.traineddata`, zlib.gunzipSync(fs.readFileSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz')));
fs.rmSync(`${out}/eng.traineddata.gz`, { force: true });
