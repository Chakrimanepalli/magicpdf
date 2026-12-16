# MagicPDF

Offline PDF editor and document scanner. Everything runs on the phone: no server, no account, no paid services.

## What it does
- Edit a PDF's own text in place: tap a line, type, and it's rewritten inside the page in its original font, size and colour (`src/pdfedit.js`). PDFs usually embed only the letters they use, so a letter that isn't in the font is offered in the closest standard font instead.
- Draw, highlight, add text, sign, add pictures, white-out (erase); move, resize and delete what you added; zoom
- Rotate, reorder, delete and extract pages; merge PDFs; images to PDF
- Compress (turns pages into images, so text stops being selectable)
- Scan with the camera: finds page edges, flattens, Auto / Original / Grey / B&W looks, rotate, multi-page to PDF
- Paragraphs: edit a whole block of lines; text re-wraps in the original font (a longer paragraph can run into text below it)
- Offline OCR for scanned pages (English, tesseract.js, `src/ocr.js`); the saved PDF gets a hidden text layer so it can be searched and copied
- Fill and tick form fields (`src/forms.js`); fields stay fillable in the saved PDF
- Open locked PDFs and save with a password (AES-256 via qpdf compiled to WebAssembly, `src/qpdf.js`)
- Convert, one file or many at once, all offline:
  - PDF to Word (text and paragraphs), Excel (tables, columns guessed from the layout), PowerPoint (each page as a slide picture) and JPG pictures (`src/convert.js`)
  - Word, Excel and PowerPoint (.docx, .xlsx, .pptx) to PDF with a simplified layout (`src/office.js`); old .doc, .xls and .ppt are not supported
  - Pictures to PDF, one PDF per picture or all in one
- View Word, Excel, PowerPoint and picture files: they open in the viewer as a PDF
- Android: open PDFs and Office files from other apps with "Open with" or Share

## Stack
Vite + plain JS, pdf.js (rendering), pdf-lib (writing), Capacitor 9 for Android.

## Run
```
npm ci
npm run dev            # web, http://localhost:5173
npm run android:sync   # build web and copy into android/
```
Node 24 and Java 21 are needed for the Android side.

## Builds (GitHub Actions)
Every push to `main` builds a test APK and a web zip (artifacts). A `v*` tag also makes a pre-release with them.
The Play Store bundle (`.aab`) is built only when these repo secrets exist:
`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.

## Web on Cloudflare
`npm run deploy:web` (needs `wrangler login`), or connect this repo in Cloudflare Workers Builds with build command `npm run build` and deploy command `npx wrangler deploy`.

## Store listing files
`store/play-icon-512.png` is the 512 px Play icon.
