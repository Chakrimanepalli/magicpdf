# MagicPDF

Offline PDF editor and document scanner. Everything runs on the phone: no server, no account, no paid services.

## What it does
- Open a PDF, draw, highlight, add text, sign, white-out (erase)
- Rotate, reorder, delete and extract pages; merge PDFs; images to PDF
- Compress (turns pages into images, so text stops being selectable)
- Scan with the camera: finds page edges, flattens, Auto / Original / Grey / B&W looks, rotate, multi-page to PDF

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
