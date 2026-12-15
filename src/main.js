import './style.css';
import {
  newDoc, addPdfSource, addImageSource, renderPage, buildPdf, compressPdf, formatSize, loadImage,
} from './pdfcore.js';
import { detectCorners, warp, applyFilter, rotateCanvas } from './scanner.js';
import { App } from '@capacitor/app';
import { pickFiles, fileToBytes, takePhoto, pickImagesAsDataUrls, savePdf } from './platform.js';

const app = document.getElementById('app');
let doc = null;
let onBack = null; // what the phone's back button does on the current screen

// ---------- small helpers ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), 2800);
}
function busy(on, text = 'Working…') {
  document.getElementById('busy').hidden = !on;
  document.getElementById('busy-text').textContent = text;
}
async function run(text, fn) {
  busy(true, text);
  await new Promise((r) => setTimeout(r, 30));
  try { return await fn(); } catch (e) { console.error(e); toast(errorText(e)); } finally { busy(false); }
}
function errorText(e) {
  const m = String(e && e.message || e);
  if (/encrypt|password/i.test(m)) return 'This PDF is password protected, so it can’t be edited.';
  if (/Invalid PDF|No PDF header/i.test(m)) return 'That file doesn’t look like a PDF.';
  return 'Something went wrong: ' + m.slice(0, 120);
}
function modal(content, { onClose } = {}) {
  const root = document.getElementById('modal-root');
  const box = h('div', { class: 'modal' }, content);
  const wrap = h('div', { class: 'modal-wrap', onclick: (e) => { if (e.target === wrap) close(); } }, box);
  function close() { wrap.remove(); onClose && onClose(); }
  root.append(wrap);
  return close;
}
function askText(title, initial = '') {
  return new Promise((resolve) => {
    const input = h('textarea', { class: 'input', rows: 3 });
    input.value = initial;
    let done = false;
    const close = modal(h('div', {},
      h('h3', {}, title), input,
      h('div', { class: 'row end' },
        h('button', { class: 'btn ghost', onclick: () => { done = true; close(); resolve(null); } }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => { done = true; close(); resolve(input.value.trim() || null); } }, 'OK'))),
    { onClose: () => { if (!done) resolve(null); } });
    setTimeout(() => input.focus(), 50);
  });
}
const icon = (name) => h('span', { class: 'ic', html: ICONS[name] || '' });
const ICONS = {
  open: '<svg viewBox="0 0 24 24"><path d="M4 4h6l2 2h8v12a2 2 0 0 1-2 2H4z"/></svg>',
  scan: '<svg viewBox="0 0 24 24"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M4 12h16"/></svg>',
  merge: '<svg viewBox="0 0 24 24"><path d="M6 3v6a6 6 0 0 0 6 6h0a6 6 0 0 1 6 6M18 3v6a6 6 0 0 1-6 6"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 16l5-5 5 5 3-3 5 5"/></svg>',
};

// ---------- home ----------
function showHome() {
  doc = null;
  onBack = () => App.exitApp();
  app.innerHTML = '';
  app.append(
    h('header', { class: 'top' }, h('div', { class: 'brand' }, h('img', { src: './icon.svg', alt: '' }), 'MagicPDF')),
    h('main', { class: 'home' },
      h('p', { class: 'muted' }, 'Edit, sign and scan PDFs. Everything stays on your phone.'),
      h('div', { class: 'tiles' },
        tile('open', 'Open PDF', 'Annotate, sign, rotate, delete pages', openPdf),
        tile('scan', 'Scan document', 'Camera to clean PDF', () => showScanner(false)),
        tile('merge', 'Merge PDFs', 'Join files into one', mergePdfs),
        tile('image', 'Images to PDF', 'Photos from your gallery', imagesToPdf),
      ),
    ),
  );
}
function tile(ic, title, sub, onclick) {
  return h('button', { class: 'tile', onclick }, icon(ic), h('b', {}, title), h('small', {}, sub));
}

async function openPdf() {
  const [file] = await pickFiles({ accept: 'application/pdf,.pdf' });
  if (!file) return;
  await run('Opening…', async () => {
    const d = newDoc(file.name.replace(/\.pdf$/i, ''));
    await addPdfSource(d, await fileToBytes(file));
    doc = d;
    showEditor();
  });
}
async function mergePdfs() {
  const files = await pickFiles({ accept: 'application/pdf,.pdf', multiple: true });
  if (!files.length) return;
  await run('Merging…', async () => {
    const d = newDoc('merged');
    for (const f of files) await addPdfSource(d, await fileToBytes(f));
    doc = d;
    showEditor();
    toast(files.length + ' files joined. Drag order with the arrows, then Save.');
  });
}
async function imagesToPdf() {
  const urls = await pickImagesAsDataUrls();
  if (!urls.length) return;
  await run('Adding images…', async () => {
    const d = newDoc('images');
    for (const u of urls) await addImageSource(d, u);
    doc = d;
    showEditor();
  });
}

// ---------- editor (page grid) ----------
const selected = new Set();
function showEditor() {
  selected.clear();
  onBack = () => { if (confirm('Close this PDF? Unsaved changes will be lost.')) showHome(); };
  app.innerHTML = '';
  const grid = h('div', { class: 'grid' });
  const sel = h('span', { class: 'muted small' });
  const bar = h('div', { class: 'actions' });
  app.append(
    h('header', { class: 'top' },
      h('button', { class: 'btn ghost', onclick: () => { if (confirm('Close this PDF? Unsaved changes will be lost.')) showHome(); } }, '‹ Back'),
      h('div', { class: 'title', onclick: renameDoc }, doc.name + '.pdf'),
      h('button', { class: 'btn primary', onclick: saveDoc }, 'Save')),
    h('div', { class: 'subbar' }, sel,
      h('button', { class: 'btn ghost small', onclick: () => { if (selected.size === doc.pages.length) selected.clear(); else doc.pages.forEach((p) => selected.add(p.id)); refresh(); } }, 'Select all')),
    h('main', { class: 'editor' }, grid),
    bar,
  );
  function refresh() {
    sel.textContent = selected.size ? selected.size + ' selected' : doc.pages.length + ' pages · tap a page to edit, long-press to select';
    renderBar();
    grid.querySelectorAll('.thumb').forEach((t) => t.classList.toggle('sel', selected.has(t.dataset.id)));
  }
  function renderBar() {
    bar.innerHTML = '';
    const any = selected.size > 0;
    const B = (label, fn, cls = '') => h('button', { class: 'act ' + cls, onclick: fn }, label);
    if (any) {
      bar.append(
        B('⟳ Rotate', () => { doc.pages.forEach((p) => { if (selected.has(p.id)) p.rotate = (p.rotate + 90) % 360; }); drawGrid(); }),
        B('◀ Move', () => move(-1)), B('Move ▶', () => move(1)),
        B('Extract', extractSelected),
        B('Delete', deleteSelected, 'danger'),
      );
    } else {
      bar.append(
        B('+ PDF', addMorePdf), B('+ Images', addMoreImages), B('+ Scan', () => showScanner(true)),
        B('Compress', compressDoc),
      );
    }
  }
  function move(dir) {
    const idx = doc.pages.map((p, i) => (selected.has(p.id) ? i : -1)).filter((i) => i >= 0);
    if (dir > 0) idx.reverse();
    for (const i of idx) {
      const j = i + dir;
      if (j < 0 || j >= doc.pages.length || selected.has(doc.pages[j].id)) continue;
      [doc.pages[i], doc.pages[j]] = [doc.pages[j], doc.pages[i]];
    }
    drawGrid();
  }
  function deleteSelected() {
    if (selected.size === doc.pages.length) return toast('A PDF needs at least one page.');
    if (!confirm('Delete ' + selected.size + ' page(s)?')) return;
    doc.pages = doc.pages.filter((p) => !selected.has(p.id));
    selected.clear();
    drawGrid();
  }
  async function extractSelected() {
    await run('Extracting…', async () => {
      const bytes = await buildPdf(doc, (p) => selected.has(p.id));
      toast(await savePdf(bytes, doc.name + '-pages'));
    });
  }
  async function addMorePdf() {
    const files = await pickFiles({ accept: 'application/pdf,.pdf', multiple: true });
    if (!files.length) return;
    await run('Adding…', async () => { for (const f of files) await addPdfSource(doc, await fileToBytes(f)); drawGrid(); });
  }
  async function addMoreImages() {
    const urls = await pickImagesAsDataUrls();
    if (!urls.length) return;
    await run('Adding…', async () => { for (const u of urls) await addImageSource(doc, u); drawGrid(); });
  }
  let drawToken = 0;
  async function drawGrid() {
    const token = ++drawToken;
    grid.innerHTML = '';
    const cells = doc.pages.map((p, i) => {
      const box = h('div', { class: 'thumb', 'data-id': p.id }, h('div', { class: 'ph' }), h('span', { class: 'num' }, String(i + 1)));
      if (p.annots.length) box.append(h('span', { class: 'dot', title: 'Has edits' }));
      let pressTimer, long = false;
      box.addEventListener('pointerdown', () => { long = false; pressTimer = setTimeout(() => { long = true; toggle(p.id); }, 450); });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => box.addEventListener(ev, () => clearTimeout(pressTimer)));
      box.addEventListener('click', () => {
        if (long) return;
        if (selected.size) toggle(p.id); else showPage(i);
      });
      box.addEventListener('contextmenu', (e) => e.preventDefault());
      grid.append(box);
      return box;
    });
    refresh();
    for (let i = 0; i < doc.pages.length; i++) {
      if (token !== drawToken) return;
      try {
        const { canvas } = await renderPage(doc, doc.pages[i], 150);
        if (token !== drawToken) return;
        cells[i].querySelector('.ph').replaceWith(canvas);
      } catch (e) { console.error(e); }
    }
  }
  function toggle(id) { if (selected.has(id)) selected.delete(id); else selected.add(id); refresh(); }
  drawGrid();
}

async function renameDoc() {
  const name = await askText('File name', doc.name);
  if (name) { doc.name = name.replace(/\.pdf$/i, ''); showEditor(); }
}

async function saveDoc() {
  await run('Saving…', async () => {
    const bytes = await buildPdf(doc);
    toast(await savePdf(bytes, doc.name));
  });
}

async function compressDoc() {
  const levels = [['Small file', 0.5, 90], ['Balanced', 0.65, 120], ['Better quality', 0.8, 150]];
  const close = modal(h('div', {},
    h('h3', {}, 'Compress PDF'),
    h('p', { class: 'muted small' }, 'Pages are turned into images, so text can no longer be selected or searched.'),
    ...levels.map(([label, q, dpi]) => h('button', { class: 'btn block', onclick: async () => {
      close();
      await run('Compressing…', async () => {
        const before = await buildPdf(doc);
        const after = await compressPdf(before, q, dpi, (i, n) => busy(true, `Compressing page ${i} of ${n}…`));
        if (after.length >= before.length) { toast('This PDF is already small (' + formatSize(before.length) + '). Nothing saved.'); return; }
        toast(formatSize(before.length) + ' → ' + formatSize(after.length));
        await savePdf(after, doc.name + '-compressed');
      });
    } }, label)),
  ));
}

// ---------- page view: annotate ----------
const COLORS = ['#111827', '#2563eb', '#dc2626', '#16a34a'];
let tool = 'pen', color = COLORS[0], penWidth = 2, textSize = 14;
let savedSignature = null;

async function showPage(index) {
  const page = doc.pages[index];
  onBack = () => showEditor();
  app.innerHTML = '';
  const stage = h('div', { class: 'stage' });
  const toolsEl = h('div', { class: 'tools' });
  const optsEl = h('div', { class: 'opts' });
  app.append(
    h('header', { class: 'top' },
      h('button', { class: 'btn ghost', onclick: () => showEditor() }, '‹ Pages'),
      h('div', { class: 'title' }, `Page ${index + 1} of ${doc.pages.length}`),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost', disabled: index === 0 ? '' : false, onclick: () => showPage(index - 1) }, '‹'),
        h('button', { class: 'btn ghost', disabled: index === doc.pages.length - 1 ? '' : false, onclick: () => showPage(index + 1) }, '›'))),
    h('main', { class: 'pagewrap' }, stage),
    optsEl, toolsEl,
  );

  const width = Math.min(app.clientWidth - 16, 900);
  const r = await renderPage(doc, page, width);
  const { canvas, viewport, dpr } = r;
  canvas.style.width = width + 'px';
  const overlay = document.createElement('canvas');
  overlay.width = canvas.width; overlay.height = canvas.height;
  overlay.className = 'overlay';
  overlay.style.width = width + 'px';
  stage.append(canvas, overlay);
  const viewRot = (r.pageRotate + page.rotate) % 360;
  const octx = overlay.getContext('2d');
  const imgCache = new Map();

  const toView = (x, y) => viewport.convertToViewportPoint(x, y);
  const toPdf = (x, y) => viewport.convertToPdfPoint(x, y);
  const pdfScale = viewport.scale; // canvas px per PDF point

  function redraw(live) {
    octx.clearRect(0, 0, overlay.width, overlay.height);
    for (const a of [...page.annots, ...(live ? [live] : [])]) drawAnnotOnCanvas(a);
  }
  function drawAnnotOnCanvas(a) {
    octx.save();
    if (a.type === 'ink' || a.type === 'highlight') {
      octx.strokeStyle = a.color;
      octx.globalAlpha = a.type === 'highlight' ? 0.35 : 1;
      octx.lineWidth = a.width * pdfScale;
      octx.lineCap = octx.lineJoin = 'round';
      octx.beginPath();
      a.points.forEach(([x, y], i) => { const [vx, vy] = toView(x, y); i ? octx.lineTo(vx, vy) : octx.moveTo(vx, vy); });
      if (a.points.length === 1) { const [vx, vy] = toView(...a.points[0]); octx.lineTo(vx + 0.1, vy); }
      octx.stroke();
    } else if (a.type === 'text') {
      const [vx, vy] = toView(a.x, a.y);
      octx.translate(vx, vy);
      octx.rotate(((a.rot - viewRot) * Math.PI) / 180 * -1);
      octx.fillStyle = a.color;
      octx.font = `${a.size * pdfScale}px Helvetica, Arial, sans-serif`;
      a.text.split('\n').forEach((line, i) => octx.fillText(line, 0, i * a.size * 1.2 * pdfScale));
    } else if (a.type === 'image') {
      let img = imgCache.get(a.dataUrl);
      if (!img) { img = new Image(); img.onload = () => redraw(); img.src = a.dataUrl; imgCache.set(a.dataUrl, img); }
      const [vx, vy] = toView(a.x, a.y);
      octx.translate(vx, vy);
      octx.rotate(((viewRot - a.rot) * Math.PI) / 180);
      if (img.complete) octx.drawImage(img, 0, -a.h * pdfScale, a.w * pdfScale, a.h * pdfScale);
    } else if (a.type === 'rect') {
      const [x1, y1] = toView(a.x, a.y), [x2, y2] = toView(a.x + a.w, a.y + a.h);
      octx.fillStyle = a.color;
      octx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    }
    octx.restore();
  }

  function evPoint(e) {
    const rect = overlay.getBoundingClientRect();
    return [(e.clientX - rect.left) * (overlay.width / rect.width), (e.clientY - rect.top) * (overlay.height / rect.height)];
  }

  let live = null, start = null;
  overlay.addEventListener('pointerdown', async (e) => {
    const [px, py] = evPoint(e);
    if (tool === 'pen' || tool === 'highlight') {
      overlay.setPointerCapture(e.pointerId);
      live = tool === 'pen'
        ? { type: 'ink', color, width: penWidth, points: [toPdf(px, py)] }
        : { type: 'highlight', color: '#facc15', width: 14, points: [toPdf(px, py)] };
      redraw(live);
    } else if (tool === 'whiteout') {
      overlay.setPointerCapture(e.pointerId);
      start = [px, py];
      live = null;
    } else if (tool === 'text') {
      const text = await askText('Add text');
      if (!text) return;
      const [x, y] = toPdf(px, py + textSize * pdfScale * 0.8);
      page.annots.push({ type: 'text', text, x, y, size: textSize, color, rot: viewRot });
      redraw();
    } else if (tool === 'sign') {
      if (!savedSignature) savedSignature = await drawSignature();
      if (!savedSignature) return;
      const img = await loadImage(savedSignature);
      const wPt = 150, hPt = (img.naturalHeight / img.naturalWidth) * wPt;
      const left = px - (wPt * pdfScale) / 2, bottom = py + (hPt * pdfScale) / 2;
      const [x, y] = toPdf(left, bottom);
      page.annots.push({ type: 'image', dataUrl: savedSignature, x, y, w: wPt, h: hPt, rot: viewRot });
      redraw();
    }
  });
  overlay.addEventListener('pointermove', (e) => {
    const [px, py] = evPoint(e);
    if (live && (live.type === 'ink' || live.type === 'highlight')) { live.points.push(toPdf(px, py)); redraw(live); }
    else if (start && tool === 'whiteout') {
      const [x1, y1] = toPdf(start[0], start[1]), [x2, y2] = toPdf(px, py);
      live = { type: 'rect', color: '#ffffff', x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
      redraw({ ...live, color: '#e5e7eb' });
    }
  });
  const finish = () => {
    if (live && (live.type !== 'rect' || (live.w > 2 && live.h > 2))) page.annots.push(live);
    live = null; start = null;
    redraw();
  };
  overlay.addEventListener('pointerup', finish);
  overlay.addEventListener('pointercancel', finish);

  function renderTools() {
    toolsEl.innerHTML = '';
    const T = (id, label) => h('button', { class: 'tool' + (tool === id ? ' on' : ''), onclick: () => { tool = id; renderTools(); } }, label);
    toolsEl.append(
      T('pen', '✎ Draw'), T('highlight', '▮ Highlight'), T('text', 'T Text'), T('sign', '✍ Sign'), T('whiteout', '▭ Erase'),
      h('button', { class: 'tool', onclick: () => { page.annots.pop(); redraw(); } }, '↶ Undo'),
    );
    optsEl.innerHTML = '';
    if (tool === 'pen' || tool === 'text') {
      optsEl.append(...COLORS.map((c) => h('button', { class: 'swatch' + (c === color ? ' on' : ''), style: `background:${c}`, onclick: () => { color = c; renderTools(); } })));
      if (tool === 'pen') optsEl.append(...[1, 2, 4].map((w) => h('button', { class: 'chip' + (w === penWidth ? ' on' : ''), onclick: () => { penWidth = w; renderTools(); } }, ['Thin', 'Medium', 'Thick'][[1, 2, 4].indexOf(w)])));
      if (tool === 'text') optsEl.append(...[10, 14, 20].map((s) => h('button', { class: 'chip' + (s === textSize ? ' on' : ''), onclick: () => { textSize = s; renderTools(); } }, ['Small', 'Normal', 'Large'][[10, 14, 20].indexOf(s)])), h('span', { class: 'muted small' }, 'Tap the page to place text'));
    } else if (tool === 'sign') {
      optsEl.append(h('span', { class: 'muted small' }, savedSignature ? 'Tap the page to place your signature' : 'Tap the page, then draw your signature'));
      if (savedSignature) optsEl.append(h('button', { class: 'chip', onclick: async () => { const s = await drawSignature(); if (s) savedSignature = s; renderTools(); } }, 'New signature'));
    } else if (tool === 'whiteout') {
      optsEl.append(h('span', { class: 'muted small' }, 'Drag a box to cover text with white'));
    } else if (tool === 'highlight') {
      optsEl.append(h('span', { class: 'muted small' }, 'Drag over text to highlight it'));
    }
  }
  renderTools();
  redraw();
}

function drawSignature() {
  return new Promise((resolve) => {
    const pad = document.createElement('canvas');
    const W = Math.min(window.innerWidth - 60, 520), H = 200;
    const dpr = 2;
    pad.width = W * dpr; pad.height = H * dpr;
    pad.style.width = W + 'px'; pad.style.height = H + 'px';
    pad.className = 'sigpad';
    const ctx = pad.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.lineWidth = 2.5; ctx.lineCap = ctx.lineJoin = 'round'; ctx.strokeStyle = '#0b1f6b';
    let drawing = false, any = false;
    const pt = (e) => { const r = pad.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    pad.addEventListener('pointerdown', (e) => { drawing = true; any = true; pad.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...pt(e)); });
    pad.addEventListener('pointermove', (e) => { if (!drawing) return; ctx.lineTo(...pt(e)); ctx.stroke(); });
    pad.addEventListener('pointerup', () => { drawing = false; });
    let done = false;
    const close = modal(h('div', {},
      h('h3', {}, 'Draw your signature'), pad,
      h('div', { class: 'row end' },
        h('button', { class: 'btn ghost', onclick: () => { ctx.clearRect(0, 0, W, H); any = false; } }, 'Clear'),
        h('button', { class: 'btn ghost', onclick: () => { done = true; close(); resolve(null); } }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => { done = true; close(); resolve(any ? trimCanvas(pad) : null); } }, 'Use'))),
    { onClose: () => { if (!done) resolve(null); } });
  });
}

function trimCanvas(c) {
  const ctx = c.getContext('2d');
  const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
  let x1 = width, y1 = height, x2 = 0, y2 = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] > 10) { if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
  }
  const pad = 6;
  x1 = Math.max(0, x1 - pad); y1 = Math.max(0, y1 - pad); x2 = Math.min(width - 1, x2 + pad); y2 = Math.min(height - 1, y2 + pad);
  const out = document.createElement('canvas');
  out.width = x2 - x1 + 1; out.height = y2 - y1 + 1;
  out.getContext('2d').drawImage(c, x1, y1, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

// ---------- scanner ----------
let scans = [];
let scanIntoDoc = false;
// fresh=true when opened from Home or the editor; false when coming back from a crop.
function showScanner(appendToDoc = scanIntoDoc, fresh = true) {
  if (fresh) { scans = []; scanIntoDoc = appendToDoc; }
  appendToDoc = scanIntoDoc;
  onBack = () => (appendToDoc ? showEditor() : showHome());
  app.innerHTML = '';
  const list = h('div', { class: 'grid' });
  const empty = h('div', { class: 'empty' },
    h('p', {}, 'Take a photo of a page. I’ll find its edges and flatten it.'),
    h('p', { class: 'muted small' }, 'Tip: put the paper on a darker surface with good light.'));
  app.append(
    h('header', { class: 'top' },
      h('button', { class: 'btn ghost', onclick: () => (appendToDoc ? showEditor() : showHome()) }, '‹ Back'),
      h('div', { class: 'title' }, 'Scan'),
      h('button', { class: 'btn primary', onclick: finish }, appendToDoc ? 'Add pages' : 'Make PDF')),
    h('main', { class: 'editor' }, scans.length ? list : empty),
    h('div', { class: 'actions' },
      h('button', { class: 'act big', onclick: () => capture(false) }, '📷 Camera'),
      h('button', { class: 'act', onclick: () => capture(true) }, 'From gallery')),
  );
  scans.forEach((s, i) => {
    const img = h('img', { src: s });
    list.append(h('div', { class: 'thumb' }, img, h('span', { class: 'num' }, String(i + 1)),
      h('button', { class: 'x', onclick: () => { scans.splice(i, 1); showScanner(scanIntoDoc, false); } }, '×')));
  });
  async function capture(gallery) {
    const url = await takePhoto(gallery);
    if (!url) return;
    const result = await cropScreen(url);
    if (result) scans.push(result);
    showScanner(scanIntoDoc, false);
  }
  async function finish() {
    if (!scans.length) return toast('Scan at least one page first.');
    await run('Building PDF…', async () => {
      if (!appendToDoc || !doc) doc = newDoc('scan-' + new Date().toISOString().slice(0, 10));
      for (const s of scans) await addImageSource(doc, s);
      scans = [];
      showEditor();
    });
  }
}

// Lets the user adjust the 4 corners, pick a filter, then returns a JPEG data URL.
async function cropScreen(url) {
  const img = await loadImage(url);
  let corners = await run('Finding page edges…', async () => detectCorners(img));
  if (!corners) corners = [[0.05, 0.05], [0.95, 0.05], [0.95, 0.95], [0.05, 0.95]];
  return new Promise((resolve) => {
    onBack = () => resolve(null);
    app.innerHTML = '';
    const wrap = h('div', { class: 'cropwrap' });
    const view = h('canvas', { class: 'cropview' });
    wrap.append(view);
    let step = 'crop', flat = null, filter = 'enhance', rot = 0;
    const header = h('header', { class: 'top' });
    const footer = h('div', { class: 'opts' });
    app.append(header, h('main', { class: 'pagewrap' }, wrap), footer);

    const maxW = Math.min(app.clientWidth - 24, 900), maxH = window.innerHeight - 200;
    const k = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
    const dw = Math.round(img.naturalWidth * k), dh = Math.round(img.naturalHeight * k);
    view.width = dw * 2; view.height = dh * 2;
    view.style.width = dw + 'px'; view.style.height = dh + 'px';
    const vctx = view.getContext('2d');

    function drawCrop() {
      vctx.drawImage(img, 0, 0, view.width, view.height);
      const P = corners.map(([x, y]) => [x * view.width, y * view.height]);
      vctx.fillStyle = 'rgba(99,102,241,0.18)';
      vctx.strokeStyle = '#6366f1'; vctx.lineWidth = 5;
      vctx.beginPath(); P.forEach(([x, y], i) => (i ? vctx.lineTo(x, y) : vctx.moveTo(x, y))); vctx.closePath(); vctx.fill(); vctx.stroke();
      P.forEach(([x, y]) => { vctx.beginPath(); vctx.arc(x, y, 26, 0, Math.PI * 2); vctx.fillStyle = 'rgba(255,255,255,0.9)'; vctx.fill(); vctx.stroke(); });
    }
    let drag = -1;
    view.addEventListener('pointerdown', (e) => {
      if (step !== 'crop') return;
      const r = view.getBoundingClientRect();
      const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
      let best = -1, bd = 0.08;
      corners.forEach(([x, y], i) => { const d = Math.hypot((x - fx) * r.width, (y - fy) * r.height) / r.width; if (d < bd) { bd = d; best = i; } });
      drag = best;
      if (drag >= 0) view.setPointerCapture(e.pointerId);
    });
    view.addEventListener('pointermove', (e) => {
      if (drag < 0) return;
      const r = view.getBoundingClientRect();
      corners[drag] = [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
      drawCrop();
    });
    view.addEventListener('pointerup', () => { drag = -1; });

    function showFiltered() {
      const out = rotateCanvas(applyFilter(flat, filter), rot);
      const kk = Math.min(maxW / out.width, maxH / out.height);
      view.width = out.width; view.height = out.height;
      view.style.width = Math.round(out.width * kk) + 'px';
      view.style.height = Math.round(out.height * kk) + 'px';
      vctx.drawImage(out, 0, 0);
      return out;
    }

    function render() {
      header.innerHTML = '';
      footer.innerHTML = '';
      if (step === 'crop') {
        header.append(
          h('button', { class: 'btn ghost', onclick: () => resolve(null) }, 'Cancel'),
          h('div', { class: 'title' }, 'Adjust corners'),
          h('button', { class: 'btn primary', onclick: async () => {
            flat = await run('Flattening…', async () => warp(img, corners));
            if (!flat) return;
            step = 'filter'; render();
          } }, 'Next'));
        footer.append(
          h('button', { class: 'chip', onclick: () => { corners = detectCorners(img); drawCrop(); } }, 'Auto detect'),
          h('button', { class: 'chip', onclick: () => { corners = [[0, 0], [1, 0], [1, 1], [0, 1]]; drawCrop(); } }, 'Full photo'));
        drawCrop();
      } else {
        header.append(
          h('button', { class: 'btn ghost', onclick: () => { step = 'crop'; view.width = dw * 2; view.height = dh * 2; view.style.width = dw + 'px'; view.style.height = dh + 'px'; render(); } }, '‹ Corners'),
          h('div', { class: 'title' }, 'Look'),
          h('button', { class: 'btn primary', onclick: async () => {
            const url2 = await run('Saving page…', async () => showFiltered().toDataURL('image/jpeg', 0.85));
            resolve(url2);
          } }, 'Keep'));
        const F = (id, label) => h('button', { class: 'chip' + (filter === id ? ' on' : ''), onclick: async () => { filter = id; await run('Applying…', async () => render()); } }, label);
        footer.append(F('enhance', 'Auto'), F('color', 'Original'), F('gray', 'Grey'), F('bw', 'B&W'),
          h('button', { class: 'chip', onclick: () => { rot = (rot + 90) % 360; render(); } }, '⟳ Rotate'));
        showFiltered();
      }
    }
    render();
  });
}

showHome();

// Android back button: close an open dialog, else go back one screen.
App.addListener('backButton', () => {
  const open = document.querySelector('#modal-root .modal-wrap');
  if (open) { open.click(); return; }
  if (!document.getElementById('busy').hidden) return;
  onBack && onBack();
}).catch(() => {});
