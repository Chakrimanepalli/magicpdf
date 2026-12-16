// PDF loading, rendering and saving. pdf.js renders, pdf-lib writes.
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.js';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.js?url';
import { PDFDocument, StandardFonts, rgb, degrees, LineCapStyle, PDFName, PDFDict, PDFArray, PDFRef, PDFBool, PDFObjectCopier } from 'pdf-lib';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
export { pdfjsLib };

// A working document is a list of page refs into one or more source PDFs.
export function newDoc(name) {
  return { name: name || 'document', sources: [], pages: [] };
}

export async function addPdfSource(doc, bytes, password) {
  // Locked PDFs are unlocked once on open, so every later step works on a plain copy.
  // A quick byte scan first: reading a big PDF twice on open costs a cheap phone seconds and memory.
  // The /Encrypt key always sits in the (never compressed) trailer, so plain PDFs skip pdf-lib here.
  try {
    if (hasBytes(bytes, '/Encrypt')) await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    if (!/encrypt/i.test(e.message)) throw e;
    // pdf.js checks the password first; it raises PasswordException when it's missing or wrong.
    const probe = await pdfjsLib.getDocument({ data: bytes.slice(), password: password || '' }).promise;
    probe.destroy();
    const { decryptPdf } = await import('./qpdf.js');
    bytes = await decryptPdf(bytes, password || '');
  }
  // pdf.js may detach the buffer it is given, so it gets its own copy.
  const js = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  const srcIdx = doc.sources.length;
  doc.sources.push({ kind: 'pdf', bytes, js });
  for (let i = 0; i < js.numPages; i++) {
    doc.pages.push({ src: srcIdx, index: i, rotate: 0, annots: [], id: Math.random().toString(36).slice(2) });
  }
  return js.numPages;
}

function hasBytes(bytes, text) {
  const t = [...text].map((c) => c.charCodeAt(0));
  outer: for (let i = bytes.length - t.length; i >= 0; i--) {
    if (bytes[i] !== t[0]) continue;
    for (let j = 1; j < t.length; j++) if (bytes[i + j] !== t[j]) continue outer;
    return true;
  }
  return false;
}

// Swaps a source PDF for an edited copy of itself (same pages, same order).
export async function replaceSourceBytes(doc, srcIdx, bytes) {
  const src = doc.sources[srcIdx];
  const js = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  const old = src.js;
  src.bytes = bytes;
  src.js = js;
  old?.destroy?.();
}

// An image page (from the scanner or the gallery). Width in points defaults to A4 width.
export async function addImageSource(doc, dataUrl) {
  let img = await loadImage(dataUrl);
  if (!/^data:image\/(png|jpe?g)/.test(dataUrl)) { // gif, webp, bmp…: PDFs take JPG or PNG
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0);
    dataUrl = c.toDataURL('image/jpeg', 0.92);
    img = await loadImage(dataUrl);
  }
  const w = 595.28;
  const h = (img.naturalHeight / img.naturalWidth) * w;
  const srcIdx = doc.sources.length;
  doc.sources.push({ kind: 'image', dataUrl, w, h, img });
  doc.pages.push({ src: srcIdx, index: 0, rotate: 0, annots: [], id: Math.random().toString(36).slice(2) });
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

// Renders a page into a canvas. extraRotate is the user's rotation on top.
// Returns { canvas, viewport } where viewport maps between screen and PDF space.
export async function renderPage(doc, page, targetWidth, extraRotate = page.rotate) {
  const src = doc.sources[page.src];
  const canvas = document.createElement('canvas');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (src.kind === 'pdf') {
    const p = await src.js.getPage(page.index + 1);
    const base = p.getViewport({ scale: 1, rotation: (p.rotate + extraRotate) % 360 });
    const scale = (targetWidth / base.width) * dpr;
    const viewport = p.getViewport({ scale, rotation: (p.rotate + extraRotate) % 360 });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await p.render({ canvasContext: ctx, viewport, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
    p.cleanup(); // frees the page's decoded fonts and pictures; matters on low-memory phones
    return { canvas, viewport, pageRotate: p.rotate, dpr };
  }
  // Image page: build a viewport-like mapping by hand (PDF y goes up).
  const rot = extraRotate % 360;
  const swap = rot === 90 || rot === 270;
  const scale = (targetWidth / (swap ? src.h : src.w)) * dpr;
  const cw = Math.floor((swap ? src.h : src.w) * scale);
  const ch = Math.floor((swap ? src.w : src.h) * scale);
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.save();
  ctx.translate(cw / 2, ch / 2);
  ctx.rotate((rot * Math.PI) / 180);
  const dw = src.w * scale, dh = src.h * scale;
  ctx.drawImage(src.img, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
  const viewport = imageViewport(src.w, src.h, scale, rot);
  return { canvas, viewport, pageRotate: 0, dpr };
}

// Draws one page of some PDF bytes onto an existing canvas, at that canvas's size.
// Used for the live preview while text is being edited.
export async function drawPdfBytesPage(bytes, pageIndex, canvas, extraRotate = 0) {
  const task = pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false });
  const js = await task.promise;
  try {
    const p = await js.getPage(pageIndex + 1);
    const rotation = (p.rotate + extraRotate) % 360;
    const base = p.getViewport({ scale: 1, rotation });
    const viewport = p.getViewport({ scale: canvas.width / base.width, rotation });
    const off = document.createElement('canvas');
    off.width = canvas.width; off.height = canvas.height;
    const ctx = off.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, off.width, off.height);
    await p.render({ canvasContext: ctx, viewport, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
    canvas.getContext('2d').drawImage(off, 0, 0);
    off.width = off.height = 0;
  } finally {
    js.destroy();
  }
}

function imageViewport(w, h, scale, rot) {
  // PDF point (x, y-up) -> canvas pixel, rotated clockwise by rot.
  const toView = (x, y) => {
    const ux = x, uy = h - y; // y-down, unrotated
    let vx, vy;
    if (rot === 0) { vx = ux; vy = uy; }
    else if (rot === 90) { vx = h - uy; vy = ux; }
    else if (rot === 180) { vx = w - ux; vy = h - uy; }
    else { vx = uy; vy = w - ux; }
    return [vx * scale, vy * scale];
  };
  const toPdf = (px, py) => {
    const vx = px / scale, vy = py / scale;
    let ux, uy;
    if (rot === 0) { ux = vx; uy = vy; }
    else if (rot === 90) { ux = vy; uy = h - vx; }
    else if (rot === 180) { ux = w - vx; uy = h - vy; }
    else { ux = w - vy; uy = vx; }
    return [ux, h - uy];
  };
  return { convertToViewportPoint: toView, convertToPdfPoint: toPdf, scale };
}

const STD_FONTS = {
  Helvetica: StandardFonts.Helvetica, HelveticaB: StandardFonts.HelveticaBold,
  HelveticaI: StandardFonts.HelveticaOblique, HelveticaBI: StandardFonts.HelveticaBoldOblique,
  Times: StandardFonts.TimesRoman, TimesB: StandardFonts.TimesRomanBold,
  TimesI: StandardFonts.TimesRomanItalic, TimesBI: StandardFonts.TimesRomanBoldItalic,
  Courier: StandardFonts.Courier, CourierB: StandardFonts.CourierBold,
  CourierI: StandardFonts.CourierOblique, CourierBI: StandardFonts.CourierBoldOblique,
};

// Lines of existing text on a PDF page, in PDF space, for "Edit text".
export async function getTextRuns(doc, pg) {
  const src = doc.sources[pg.src];
  if (src.kind !== 'pdf') return [];
  const p = await src.js.getPage(pg.index + 1);
  const tc = await p.getTextContent();
  const runs = [];
  for (const it of tc.items) {
    if (!it.str || !it.str.trim() || !it.transform) continue;
    const [a, b, , d, e, f] = it.transform;
    const size = Math.hypot(a, b) || Math.abs(d);
    if (size < 2 || Math.abs(b) > 0.01 * size) continue; // horizontal text only
    const st = tc.styles[it.fontName] || {};
    let name = '';
    try { if (p.commonObjs.has(it.fontName)) name = p.commonObjs.get(it.fontName).name || ''; } catch (e) { /* font not loaded */ }
    const fam = /courier|mono|consol/i.test(name + st.fontFamily) ? 'Courier'
      : /times|serif|roman|georgia|garamond|cambria/i.test(name) || st.fontFamily === 'serif' ? 'Times' : 'Helvetica';
    const run = {
      x: e, y: f, w: it.width, size, str: it.str, font: fam,
      bold: /bold|black|heavy|semibold/i.test(name), italic: /italic|oblique/i.test(name),
      ascent: st.ascent || 0.8, descent: st.descent || -0.2,
    };
    const last = runs[runs.length - 1];
    // Join pieces of the same line that sit next to each other.
    if (last && Math.abs(last.y - run.y) < size * 0.2 && Math.abs(last.size - size) < 0.5 && last.font === run.font
      && run.x >= last.x + last.w - size * 0.3 && run.x - (last.x + last.w) < size * 0.6) {
      const gap = run.x - (last.x + last.w);
      last.str += (gap > size * 0.15 && !last.str.endsWith(' ') ? ' ' : '') + run.str;
      last.w = run.x + run.w - last.x;
    } else runs.push(run);
  }
  return runs;
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function dataUrlToBytes(dataUrl) {
  const b64 = dataUrl.split(',')[1];
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function embedDataUrl(out, dataUrl) {
  const bytes = dataUrlToBytes(dataUrl);
  return dataUrl.startsWith('data:image/png') ? out.embedPng(bytes) : out.embedJpg(bytes);
}

// Builds the final PDF. pageFilter lets "extract selected pages" reuse this.
export async function buildPdf(doc, pageFilter = null) {
  const out = await PDFDocument.create();
  const fonts = new Map();
  const font = async (a) => {
    const fam = a.font || 'Helvetica';
    const key = fam + (a.bold ? 'B' : '') + (a.italic ? 'I' : '');
    if (!fonts.has(key)) fonts.set(key, await out.embedFont(STD_FONTS[key] || StandardFonts.Helvetica));
    return fonts.get(key);
  };
  const loaded = new Map();
  const imgCache = new Map();
  const pages = pageFilter ? doc.pages.filter(pageFilter) : doc.pages;
  for (const pg of pages) {
    const src = doc.sources[pg.src];
    let page;
    let baseRotate = 0;
    if (src.kind === 'pdf') {
      if (!loaded.has(pg.src)) loaded.set(pg.src, await PDFDocument.load(src.bytes, { updateMetadata: false }));
      const [copied] = await out.copyPages(loaded.get(pg.src), [pg.index]);
      page = out.addPage(copied);
      baseRotate = page.getRotation().angle || 0;
    } else {
      page = out.addPage([src.w, src.h]);
      const key = 'src' + pg.src;
      if (!imgCache.has(key)) imgCache.set(key, await embedDataUrl(out, src.dataUrl));
      page.drawImage(imgCache.get(key), { x: 0, y: 0, width: src.w, height: src.h });
    }
    for (const a of pg.annots) await drawAnnot(out, page, a, font, baseRotate, imgCache);
    // Text read from a scan goes in as invisible text, so the PDF can be searched and copied.
    if (pg.ocr) {
      const f = await font({});
      for (const o of pg.ocr) {
        if (o.edited) continue;
        const t = o.text.replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ');
        if (!t.trim()) continue;
        page.drawText(t, { x: o.x, y: o.y, size: o.size, font: f, opacity: 0 });
      }
    }
    page.setRotation(degrees((baseRotate + pg.rotate) % 360));
  }
  keepFormFields(out, loaded);
  return out.save({ useObjectStreams: true });
}

// Copying pages leaves form fields behind, so link the copied widgets back into a form.
function keepFormFields(out, loaded) {
  const fields = [];
  const seen = new Set();
  for (const page of out.getPages()) {
    const annots = page.node.lookup(PDFName.of('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      let ref = annots.get(i);
      let dict = out.context.lookup(ref);
      if (!(dict instanceof PDFDict) || dict.get(PDFName.of('Subtype'))?.toString() !== '/Widget') continue;
      for (let d = 0; d < 20; d++) {
        const parent = dict.get(PDFName.of('Parent'));
        if (!(parent instanceof PDFRef)) break;
        ref = parent; dict = out.context.lookup(ref);
      }
      if (ref instanceof PDFRef && !seen.has(ref.toString())) { seen.add(ref.toString()); fields.push(ref); }
    }
  }
  if (!fields.length) return;
  const form = out.context.obj({ Fields: fields });
  for (const src of loaded.values()) {
    const af = src.catalog.lookup(PDFName.of('AcroForm'));
    if (!(af instanceof PDFDict)) continue;
    const copier = PDFObjectCopier.for(src.context, out.context);
    for (const k of ['DR', 'DA', 'Q']) {
      const v = af.get(PDFName.of(k));
      if (v) form.set(PDFName.of(k), copier.copy(v));
    }
    break;
  }
  form.set(PDFName.of('NeedAppearances'), PDFBool.False);
  out.catalog.set(PDFName.of('AcroForm'), out.context.register(form));
}

async function drawAnnot(out, page, a, font, baseRotate, imgCache) {
  if (a.hidden) return;
  if (a.type === 'ink' || a.type === 'highlight') {
    const color = hexToRgb(a.color);
    const opacity = a.type === 'highlight' ? 0.35 : 1;
    const pts = a.points;
    if (pts.length === 1) pts.push([pts[0][0] + 0.1, pts[0][1]]);
    for (let i = 1; i < pts.length; i++) {
      page.drawLine({
        start: { x: pts[i - 1][0], y: pts[i - 1][1] },
        end: { x: pts[i][0], y: pts[i][1] },
        thickness: a.width,
        color,
        opacity,
        lineCap: LineCapStyle.Round,
      });
    }
  } else if (a.type === 'text') {
    const f = await font(a);
    const opts = { x: a.x, y: a.y, size: a.size, font: f, color: hexToRgb(a.color), rotate: degrees(a.rot || 0), lineHeight: a.size * 1.2 };
    try {
      page.drawText(a.text, opts);
    } catch (e) {
      // Built-in PDF fonts only cover Western letters; swap the rest.
      const safe = a.text.replace(/\u20B9/g, 'Rs').replace(/[^\n\x20-\xFF]/g, '?');
      page.drawText(safe, opts);
    }
  } else if (a.type === 'image') {
    if (!imgCache.has(a.dataUrl)) imgCache.set(a.dataUrl, await embedDataUrl(out, a.dataUrl));
    page.drawImage(imgCache.get(a.dataUrl), { x: a.x, y: a.y, width: a.w, height: a.h, rotate: degrees(a.rot || 0) });
  } else if (a.type === 'rect') {
    page.drawRectangle({ x: a.x, y: a.y, width: a.w, height: a.h, color: hexToRgb(a.color) });
  }
}

// Compress by turning every page into a JPEG. Text stops being selectable.
export async function compressPdf(bytes, quality = 0.6, dpi = 110, onProgress) {
  const js = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  const out = await PDFDocument.create();
  for (let i = 1; i <= js.numPages; i++) {
    onProgress && onProgress(i, js.numPages);
    const p = await js.getPage(i);
    const base = p.getViewport({ scale: 1 });
    const vp = p.getViewport({ scale: dpi / 72 });
    const c = document.createElement('canvas');
    c.width = Math.floor(vp.width);
    c.height = Math.floor(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    await p.render({ canvasContext: ctx, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
    const jpg = await out.embedJpg(dataUrlToBytes(c.toDataURL('image/jpeg', quality)));
    const page = out.addPage([base.width, base.height]);
    page.drawImage(jpg, { x: 0, y: 0, width: base.width, height: base.height });
    c.width = c.height = 0;
  }
  return out.save({ useObjectStreams: true });
}

export function formatSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}
