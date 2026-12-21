import '@fontsource-variable/bricolage-grotesque';
import './style.css';
import { listRecent, addRecent, removeRecent, clearRecent } from './recent.js';
import {
  newDoc, addPdfSource, addImageSource, renderPage, buildPdf, compressPdf, formatSize, loadImage, replaceSourceBytes, drawPdfBytesPage,
} from './pdfcore.js';
import { detectCorners, warp, applyFilter, rotateCanvas } from './scanner.js';
import { App } from '@capacitor/app';
import { readLines, replaceLine, readImages, placeImage } from './pdfedit.js';
import { recognizeLines } from './ocr.js';
import { readFields, setField } from './forms.js';
import { pdfToImages, pdfToDocx, pdfToXlsx, pdfToPptx } from './convert.js';
import { officeKind, officeToPdf } from './office.js';
import { isPro, proPrice, buyPro, restorePro, onProChange, initMonetize, setBannerWanted } from './pro.js';
const APP_VERSION = import.meta.env.VITE_APP_VERSION || '1.0.0';
import { pickFiles, fileToBytes, fileToDataUrl, takePhoto, pickImagesAsDataUrls, savePdf, saveFiles, listenForOpenedFiles } from './platform.js';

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
  if (/Invalid PDF|No PDF header/i.test(m)) return 'That file doesn’t look like a PDF.';
  if (/out of memory|allocation failed|Invalid array length|Maximum call stack/i.test(m)) return 'This phone ran low on memory for that. Try fewer pages at a time, or close other apps.';
  return 'Something went wrong: ' + m.slice(0, 120);
}
// Anything that slips through: never leave the "Working…" screen stuck, and say what happened.
let lastCrash = 0;
function onCrash(e) {
  const err = e?.reason || e?.error || e;
  const m = String(err?.message || err || '');
  if (!m || /ResizeObserver|Script error|AbortError|cancelled|Worker was destroyed|Transport destroyed/i.test(m)) return;
  console.error(err);
  busy(false);
  if (Date.now() - lastCrash > 4000) { lastCrash = Date.now(); toast(errorText(err)); }
}
window.addEventListener('error', onCrash);
window.addEventListener('unhandledrejection', onCrash);

function modal(content, { onClose } = {}) {
  const root = document.getElementById('modal-root');
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', tabindex: '-1' }, content);
  const opener = document.activeElement;
  const onKey = (e) => { if (e.key === 'Escape' && root.lastElementChild === wrap) { e.preventDefault(); close(); } };
  const wrap = h('div', { class: 'modal-wrap', onclick: (e) => { if (e.target === wrap) close(); } }, box);
  function close() {
    if (!wrap.isConnected) return;
    wrap.remove(); document.removeEventListener('keydown', onKey); opener?.focus?.(); onClose && onClose();
  }
  root.append(wrap);
  document.addEventListener('keydown', onKey);
  box.focus();
  return close;
}
function pickOption(title, options, current) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); close(); } };
    const close = modal(h('div', {}, h('h3', {}, title),
      h('div', { class: 'optlist' }, ...options.map((o) => h('button', { class: 'chip' + (o === current ? ' on' : ''), onclick: () => finish(o) }, o))),
      h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => finish(null) }, 'Cancel'))),
    { onClose: () => finish(null) });
  });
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
        h('button', { class: 'btn primary', onclick: () => { done = true; close(); resolve(input.value.trim()); } }, 'OK'))),
    { onClose: () => { if (!done) resolve(null); } });
    setTimeout(() => input.focus(), 50);
  });
}
const icon = (name) => h('span', { class: 'ic', 'aria-hidden': 'true', html: ICONS[name] || '' });
const ICONS = {
  home: '<svg viewBox="0 0 24 24"><path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/></svg>',
  info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
  theme: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 4v16M12 8h6M12 12h8M12 16h6"/></svg>',
  compress: '<svg viewBox="0 0 24 24"><path d="M12 3v7M9 7l3 3 3-3M12 21v-7M9 17l3-3 3 3M4 12h16"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M4 4h6l2 2h8v12a2 2 0 0 1-2 2H4z"/></svg>',
  scan: '<svg viewBox="0 0 24 24"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M4 12h16"/></svg>',
  merge: '<svg viewBox="0 0 24 24"><path d="M6 3v6a6 6 0 0 0 6 6h0a6 6 0 0 1 6 6M18 3v6a6 6 0 0 1-6 6"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 16l5-5 5 5 3-3 5 5"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 7V5h12v2M10 5v14M7 19h6M17 11v10M15 11h4M15 21h4"/></svg>',
  text: '<svg viewBox="0 0 24 24"><path d="M5 6V4h14v2M12 4v16M9 20h6"/></svg>',
  pen: '<svg viewBox="0 0 24 24"><path d="M4 20l4-1 11-11-3-3L5 16zM14 6l3 3"/></svg>',
  highlight: '<svg viewBox="0 0 24 24"><path d="M9 15l-3 3v2h4l3-3M9 15l7-7 3 3-7 7zM4 21h16"/></svg>',
  sign: '<svg viewBox="0 0 24 24"><path d="M3 17c3-6 5-9 6-8s-3 8-1 8 3-4 5-4 1 4 3 4 3-2 5-3M3 21h18"/></svg>',
  pic: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-8 8"/></svg>',
  erase: '<svg viewBox="0 0 24 24"><path d="M7 20h13M5 15l9-9 5 5-9 9H8z"/></svg>',
  move: '<svg viewBox="0 0 24 24"><path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/></svg>',
  undo: '<svg viewBox="0 0 24 24"><path d="M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10h-3"/></svg>',
  form: '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h3M14 15l1.5 1.5L19 13"/></svg>',
  word: '<svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13l1.5 5 2.5-4 2.5 4 1.5-5"/></svg>',
  grid: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 10h16M4 15h16M10 4v16"/></svg>',
  slides: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/></svg>',
  convert: '<svg viewBox="0 0 24 24"><path d="M4 8h13l-3-3M20 16H7l3 3"/></svg>',
  chev: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
};

// ---------- Pro ----------
const PRO_PERKS = ['No ads', 'Read text from scans (OCR)', 'Save PDFs as Word files', 'Lock PDFs with a password'];
// Resolves true once Pro is on.
function showProSheet(feature) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); close(); } };
    const buy = h('button', { class: 'btn primary block', onclick: async () => {
      busy(true, 'Opening Google Play…');
      const msg = await buyPro(); busy(false); toast(msg);
      if (isPro()) finish(true);
    } }, 'Buy Pro for ' + proPrice());
    const close = modal(h('div', { class: 'pro-sheet' },
      h('h3', {}, feature ? feature + ' is part of MagicPDF Pro' : 'MagicPDF Pro'),
      h('ul', {}, ...PRO_PERKS.map((p) => h('li', {}, p))),
      h('p', { class: 'muted small' }, 'One payment through Google Play. No subscription. It stays yours on a new phone with the same Google account.'),
      buy,
      h('div', { class: 'row end' },
        h('button', { class: 'btn ghost', onclick: async () => { busy(true, 'Checking Google Play…'); const m = await restorePro(); busy(false); toast(m); if (isPro()) finish(true); } }, 'Restore purchase'),
        h('button', { class: 'btn ghost', onclick: () => finish(false) }, 'Not now'))),
    { onClose: () => finish(isPro()) });
  });
}
async function requirePro(feature) {
  if (isPro()) return true;
  return showProSheet(feature);
}

// ---------- home ----------
function showAbout() {
  app.innerHTML = ''; app.className = '';
  const pre = h('pre', { class: 'licenses' }, 'Loading…');
  app.append(
    h('header', { class: 'top' }, h('button', { class: 'btn ghost', onclick: showHome }, '‹ Back'), h('div', { class: 'title' }, 'About'), h('span', { style: 'width:64px' })),
    h('main', { class: 'about' },
      h('div', { class: 'about-head' }, h('img', { src: './icon.png', alt: '' }),
        h('div', {}, h('b', {}, 'MagicPDF'), h('small', {}, 'Version ' + APP_VERSION + '. Works offline.'))),
      h('div', { class: 'about-pro' },
        h('p', {}, isPro() ? 'MagicPDF Pro is on. Thank you!' : 'You are using the free version, with ads on the home screen.'),
        h('div', { class: 'row' },
          isPro() ? '' : h('button', { class: 'btn primary', onclick: () => showProSheet() }, 'Get Pro'),
          h('button', { class: 'btn ghost', onclick: () => run('Checking Google Play…', async () => { toast(await restorePro()); showAbout(); }) }, 'Restore purchase'))),
      h('h2', {}, 'Open-source licences'),
      h('p', { class: 'muted small' }, 'MagicPDF is built with these open-source parts. Their licences and notices are below.'),
      pre));
  fetch('./licenses.txt').then((r) => r.text()).then((t) => { pre.textContent = t; }).catch(() => { pre.textContent = 'Couldn’t load the licences.'; });
}

function showHome() {
  doc = null;
  onBack = () => App.exitApp();
  app.innerHTML = ''; app.className = 'dash';
  const recent = h('section', { class: 'recent', 'aria-label': 'Recent files' });
  const resume = h('section', { class: 'resume', 'aria-label': 'Continue with your last file', hidden: '' });
  const nav = (ic, label, fn, on) => h('button', { class: 'navbtn' + (on ? ' on' : ''), onclick: fn }, icon(ic), h('span', {}, label));
  const quick = (ic, title, onclick, tone) => h('button', { class: 'quick ' + tone, onclick }, h('span', { class: 'chipic' }, icon(ic)), h('b', {}, title));
  app.append(
    h('header', { class: 'top home-top' },
      h('div', { class: 'brand' }, h('img', { src: './icon.png', alt: '' }), h('span', { translate: 'no' }, 'MagicPDF')),
      h('nav', { class: 'sidenav' },
        nav('home', 'Home', showHome, true), nav('scan', 'Scan', () => showScanner(false)),
        nav('convert', 'Convert', showConvert), nav('info', 'About', showAbout)),
      h('div', { class: 'top-end' },
        h('button', { class: 'iconbtn', title: 'Light or dark', 'aria-label': 'Switch light or dark theme', onclick: toggleTheme }, icon('theme')),
        isPro() ? h('span', { class: 'pro-badge' }, 'PRO') : h('button', { class: 'pro-btn', onclick: () => showProSheet() }, 'Go Pro'))),
    h('main', { class: 'home' },
      resume,
      h('section', { class: 'sheet-hero' },
        h('h1', {}, h('span', { class: 'editbox' }, 'Edit any PDF like a document')),
        h('p', {}, 'Tap a line and type. The font, size and colour stay the same.'),
        h('div', { class: 'hero-actions' },
          h('button', { class: 'btn primary big', onclick: openPdf }, icon('open'), 'Open a PDF'),
          h('button', { class: 'btn outline big', onclick: openAnyFile }, 'View Word, Excel or pictures')),
        h('p', { class: 'drop-hint' }, 'You can also drop a file anywhere on this page.')),
      h('h2', { class: 'sec' }, 'Tools'),
      h('div', { class: 'quickgrid' },
        quick('edit', 'Edit text', () => openFor('edit'), 'violet'),
        quick('sign', 'Sign', () => openFor('sign'), 'blue'),
        quick('form', 'Fill a form', () => openFor('form'), 'amber'),
        quick('scan', 'Scan', () => showScanner(false), 'teal'),
        quick('merge', 'Merge', mergePdfs, 'pink'),
        quick('image', 'Images to PDF', imagesToPdf, 'blue'),
        quick('convert', 'Convert', showConvert, 'violet'),
        quick('compress', 'Compress', () => openFor('compress'), 'teal'),
        quick('lock', 'Lock with password', () => openFor('lock'), 'amber')),
      recent,
      h('h2', { class: 'sec' }, 'What MagicPDF does'),
      h('div', { class: 'feats' }, ...[
        ['text', 'Real text editing', 'Changes the PDF’s own words in their font'],
        ['sign', 'Sign and fill', 'Signatures and form fields'],
        ['word', 'Read scans', 'Turns photos of text into text'],
        ['lock', 'Private', 'Works offline. Files never leave this device.'],
      ].map(([ic, title, sub]) => h('div', { class: 'feat' }, icon(ic), h('b', {}, title), h('small', {}, sub)))),
      isPro() ? '' : h('button', { class: 'pro-card', onclick: () => showProSheet() },
        h('b', {}, 'MagicPDF Pro, ' + proPrice() + ' once'),
        h('small', {}, 'No ads, read text from scans, save as Word, lock PDFs with a password')),
      h('p', { class: 'privacy' }, icon('lock'), 'Works offline. Your files never leave your device.'),
      h('p', { class: 'about-link' }, h('button', { class: 'btn ghost', onclick: showAbout }, 'About MagicPDF')),
    ),
  );
  drawRecent(recent, resume);
}
// The last file, ready to carry on with. It takes the big opening card's place once there is one.
function drawResume(box, f) {
  box.innerHTML = '';
  box.hidden = !f;
  box.parentElement?.classList.toggle('has-file', !!f);
  if (!f) return;
  const act = (ic, label, what, cls = 'outline') => h('button', { class: 'btn ' + cls, onclick: () => openFor(what, f) }, icon(ic), label);
  box.append(
    h('span', { class: 'resume-page' }, f.thumb ? h('img', { src: f.thumb, alt: '', width: 150, height: 212 }) : icon('open')),
    h('div', { class: 'resume-body' },
      h('p', { class: 'muted small' }, 'Continue where you left off'),
      h('h1', {}, f.name),
      h('p', { class: 'muted small' }, (f.pages === 1 ? '1 page, ' : f.pages + ' pages, ') + formatSize(f.size)),
      h('div', { class: 'resume-actions' },
        act('edit', 'Edit text', 'edit', 'primary'), act('sign', 'Sign', 'sign'), act('compress', 'Compress', 'compress'),
        h('button', { class: 'btn ghost', onclick: openPdf }, 'Open another'))));
}
async function drawRecent(box, resume) {
  const files = await listRecent();
  drawResume(resume, files[0]);
  box.innerHTML = '';
  box.append(h('div', { class: 'sec-row' }, h('h2', { class: 'sec' }, 'Recent'),
    files.length ? h('button', { class: 'btn ghost small', onclick: async () => { if (confirm('Clear the recent list? Files you saved stay where they are.')) { await clearRecent(); drawRecent(box, resume); } } }, 'Clear') : ''));
  if (!files.length) {
    box.append(h('p', { class: 'recent-empty' }, 'Files you open or save will appear here, ready to pick up again.'));
    return;
  }
  box.append(h('div', { class: 'recent-grid' }, ...files.map((f) => h('article', { class: 'rfile' },
    h('button', { class: 'ropen', onclick: () => openBytes(f.bytes.slice(), f.name) },
      h('span', { class: 'rthumb' }, f.thumb ? h('img', { src: f.thumb, alt: '' }) : icon('lock')),
      h('span', { class: 'rmeta' }, h('b', {}, f.name),
        h('small', {}, (f.pages ? f.pages + (f.pages === 1 ? ' page, ' : ' pages, ') : '') + formatSize(f.size)))),
    h('button', { class: 'rdel', 'aria-label': 'Remove ' + f.name + ' from recent', onclick: async () => { if (confirm('Remove ' + f.name + ' from recent?')) { await removeRecent(f.name); drawRecent(box, resume); } } }, '×')))));
}
// Keeps a copy for the Recent list. Locked PDFs are never kept: no readable copy or preview of them is stored.
async function remember(d, bytes, name) {
  if (d.locked) return;
  let thumb = '';
  try { thumb = await thumbUrl(d, d.pages[0]); } catch (e) { console.warn(e); }
  await addRecent({ name, bytes, thumb, pages: d.pages.length });
}
// A home tool that needs a file first: pick a PDF, then go straight to that tool.
async function openFor(what, file) {
  if (file) await openBytes(file.bytes.slice(), file.name);
  else await openPdf();
  if (!doc) return;
  if (what === 'compress') return compressDoc();
  if (what === 'lock') return saveLocked();
  tool = what;
  showPage(0);
}
function toggleTheme() {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  syncThemeColor();
  try { localStorage.setItem('magicpdf-theme', root.dataset.theme); } catch {}
}
function syncThemeColor() {
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
}
try { const t = localStorage.getItem('magicpdf-theme'); if (t) document.documentElement.dataset.theme = t; } catch {}
syncThemeColor();
// Web: warn before a tab with an open PDF is closed or reloaded.
window.addEventListener('beforeunload', (e) => { if (doc && !window.Capacitor?.isNativePlatform?.()) { e.preventDefault(); e.returnValue = ''; } });

// Web: drop a file anywhere on the home screen; Ctrl/Cmd + O, S and Z.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (!file || !app.querySelector('.home-top') || document.querySelector('.modal-wrap')) return;
  await openBytes(await fileToBytes(file), file.name);
});
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || document.querySelector('.modal-wrap') || /INPUT|TEXTAREA/.test(e.target.tagName)) return;
  const k = e.key.toLowerCase();
  if (k === 'o' && app.querySelector('.home-top')) { e.preventDefault(); openPdf(); }
  else if (k === 's' && doc) { e.preventDefault(); saveDoc(); }
  else if (k === 'z' && doc) { const u = app.querySelector('.tool-undo'); if (u) { e.preventDefault(); u.click(); } }
});

function tile(ic, title, sub, onclick, tone = '') {
  return h('button', { class: 'tile ' + tone, onclick }, h('span', { class: 'chipic' }, icon(ic)), h('span', { class: 'tt' }, h('b', {}, title), h('small', {}, sub)), icon('chev'));
}

const OFFICE_ACCEPT = '.docx,.xlsx,.pptx,.ppsx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation';
const ANY_ACCEPT = 'application/pdf,.pdf,' + OFFICE_ACCEPT + ',image/*,.doc,.xls,.ppt';
async function openPdf() {
  const [file] = await pickFiles({ accept: 'application/pdf,.pdf' });
  if (!file) return;
  await openBytes(await fileToBytes(file), file.name);
}
async function openAnyFile() {
  const [file] = await pickFiles({ accept: ANY_ACCEPT });
  if (!file) return;
  await openBytes(await fileToBytes(file), file.name);
}
const baseName = (name) => name.replace(/\.[a-z0-9]{2,5}$/i, '');
// What a file really is, from its first bytes, not its name (files opened from other apps all arrive as .pdf).
function fileKind(bytes, name = '') {
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'pdf';
  if ((bytes[0] === 0xff && bytes[1] === 0xd8) || (bytes[0] === 0x89 && bytes[1] === 0x50) || (bytes[0] === 0x47 && bytes[1] === 0x49) || (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) || (bytes[0] === 0x42 && bytes[1] === 0x4d)) return 'image';
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return 'old';
  const k = officeKind(bytes, name);
  if (k) return k;
  // Some PDFs carry junk before the header.
  if (new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) return 'pdf';
  return null;
}
const OLD_FORMAT = 'Old .doc, .xls and .ppt files can’t be opened. Save it as .docx, .xlsx or .pptx first.';
async function officeBytesToPdf(kind, bytes, label) {
  return officeToPdf(kind, bytes, (i, n) => busy(true, `${label} ${i} of ${n}`));
}
async function openBytes(bytes, name) {
  const kind = fileKind(bytes, name);
  const d = newDoc(baseName(name));
  const original = bytes.slice(); // pdf.js may take over the buffer
  if (kind === 'pdf') { if (await addPdf(d, bytes, name)) { doc = d; showEditor(); await remember(d, original, name); } return; }
  if (kind === 'old') { toast(OLD_FORMAT); return; }
  if (!kind) { toast('MagicPDF can’t open this kind of file.'); return; }
  await run('Opening…', async () => {
    if (kind === 'image') await addImageSource(d, await fileToDataUrl(new Blob([bytes])));
    else await addPdfSource(d, await officeBytesToPdf(kind, bytes, 'Reading…'));
    doc = d;
    showEditor();
    if (kind !== 'image') toast('Shown as a PDF. Tap Save to keep it as a PDF.');
    await remember(d, original, name);
  });
}

// ---------- convert (one file or many at once) ----------
const CONVERSIONS = [
  { id: 'pdf-word', ic: 'word', title: 'PDF to Word', sub: 'Text and paragraphs (.docx)', from: 'pdf' },
  { id: 'pdf-excel', ic: 'grid', title: 'PDF to Excel', sub: 'Tables and numbers (.xlsx)', from: 'pdf' },
  { id: 'pdf-ppt', ic: 'slides', title: 'PDF to PowerPoint', sub: 'One slide per page (.pptx)', from: 'pdf' },
  { id: 'pdf-img', ic: 'image', title: 'PDF to pictures', sub: 'One JPG per page', from: 'pdf' },
  { id: 'office-pdf', ic: 'open', title: 'Word, Excel or PowerPoint to PDF', sub: '.docx, .xlsx and .pptx files', from: 'office' },
  { id: 'img-pdf', ic: 'image', title: 'Pictures to PDF', sub: 'Each picture becomes a PDF, or all in one', from: 'image' },
];
function showConvert() {
  onBack = showHome;
  app.innerHTML = ''; app.className = '';
  app.append(
    h('header', { class: 'top' }, h('button', { class: 'btn ghost', onclick: showHome }, '‹ Back'), h('div', { class: 'title' }, 'Convert'), h('span', { style: 'width:64px' })),
    h('main', { class: 'home' },
      h('p', { class: 'muted small' }, 'Pick one file or many. Everything is converted on your phone.'),
      h('div', { class: 'tiles' }, ...CONVERSIONS.map((c) => tile(c.ic, c.title, c.sub, () => convertBatch(c))))));
}
async function convertBatch(c) {
  if (c.id === 'pdf-word' && !(await requirePro('PDF to Word'))) return;
  const accept = c.from === 'pdf' ? 'application/pdf,.pdf' : c.from === 'office' ? OFFICE_ACCEPT + ',.doc,.xls,.ppt' : 'image/*';
  const files = await pickFiles({ accept, multiple: true });
  if (!files.length) return;
  let together = false;
  if (c.id === 'img-pdf' && files.length > 1) {
    const all = 'One PDF with all ' + files.length + ' pictures';
    const pick = await pickOption('Make one PDF or one for each picture?', [all, 'One PDF for each picture']);
    if (!pick) return;
    together = pick === all;
  }
  const out = [], skipped = [];
  await run('Converting…', async () => {
    const n = files.length;
    const step = (i, what) => busy(true, n > 1 ? `File ${i} of ${n}: ${what}` : what);
    if (together) {
      const d = newDoc('pictures');
      for (let i = 0; i < n; i++) { step(i + 1, 'adding'); await addImageSource(d, await fileToDataUrl(files[i])); }
      out.push({ bytes: await buildPdf(d), name: 'pictures.pdf', mime: 'application/pdf' });
    } else for (let i = 0; i < n; i++) {
      const f = files[i], name = baseName(f.name);
      step(i + 1, 'reading');
      const bytes = await fileToBytes(f);
      const kind = fileKind(bytes, f.name);
      const prog = (what) => (p, t) => step(i + 1, `${what} ${p} of ${t}`);
      if (c.from === 'pdf') {
        if (kind !== 'pdf') { skipped.push(f.name); continue; }
        const d = newDoc(name);
        busy(false);
        if (!(await addPdf(d, bytes, f.name))) { skipped.push(f.name); continue; }
        busy(true);
        const pdf = await buildPdf(d);
        if (c.id === 'pdf-word') out.push(await pdfToDocx(pdf, name, prog('page')));
        else if (c.id === 'pdf-excel') out.push(await pdfToXlsx(pdf, name, prog('page')));
        else if (c.id === 'pdf-ppt') out.push(await pdfToPptx(pdf, name, prog('slide')));
        else out.push(...(await pdfToImages(pdf, name, prog('page'))));
      } else if (c.from === 'office') {
        if (!['docx', 'xlsx', 'pptx'].includes(kind)) { skipped.push(f.name); continue; }
        out.push({ bytes: await officeBytesToPdf(kind, bytes, n > 1 ? `File ${i + 1} of ${n}: part` : 'Converting part'), name: name + '.pdf', mime: 'application/pdf' });
      } else {
        if (kind !== 'image') { skipped.push(f.name); continue; }
        const d = newDoc(name);
        await addImageSource(d, await fileToDataUrl(f));
        out.push({ bytes: await buildPdf(d), name: name + '.pdf', mime: 'application/pdf' });
      }
    }
    if (out.length) {
      const seen = new Map(); // two inputs with the same name must not overwrite each other
      for (const f of out) {
        const k = f.name.toLowerCase(), c = seen.get(k) || 0;
        seen.set(k, c + 1);
        if (c) f.name = f.name.replace(/(\.[a-z0-9]+)$/i, ` (${c + 1})$1`);
      }
      const msg = await saveFiles(out, out.length > 1 ? 'Save or share ' + out.length + ' files' : 'Save or share');
      toast(skipped.length ? `${msg}. Skipped ${skipped.length}: ${skipped.join(', ')}` : msg);
    } else if (skipped.length) toast(skipped.some((s) => /\.(doc|xls|ppt)$/i.test(s)) ? OLD_FORMAT : 'Those files can’t be converted this way.');
  });
}

// Adds a PDF, asking for its password when it's locked. Returns false if the user gives up.
async function addPdf(d, bytes, name) {
  let password;
  for (;;) {
    try {
      busy(true, password === undefined ? 'Opening…' : 'Unlocking…');
      await addPdfSource(d, bytes, password);
      if (password !== undefined) d.locked = true;
      return true;
    } catch (e) {
      if (e.name !== 'PasswordException') { busy(false); toast(errorText(e)); return false; }
      busy(false);
      password = await askPassword(name, password !== undefined);
      if (password == null) return false;
    } finally { busy(false); }
  }
}
function askPassword(name, wrong) {
  return new Promise((resolve) => {
    const input = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: 'Password' });
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); close(); } };
    const close = modal(h('div', {},
      h('h3', {}, '🔒 This PDF is locked'),
      h('p', { class: 'muted' }, wrong ? 'That password didn’t work. Try again.' : `Type the password for ${name}.`),
      input,
      h('div', { class: 'row end' },
        h('button', { class: 'btn ghost', onclick: () => finish(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => finish(input.value) }, 'Unlock'))),
    { onClose: () => finish(null) });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(input.value); });
    setTimeout(() => input.focus(), 50);
  });
}
async function mergePdfs() {
  const files = await pickFiles({ accept: 'application/pdf,.pdf', multiple: true });
  if (!files.length) return;
  await run('Merging…', async () => {
    const d = newDoc('merged');
    for (const f of files) if (!(await addPdf(d, await fileToBytes(f), f.name))) return;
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
  app.innerHTML = ''; app.className = '';
  const grid = h('div', { class: 'grid' });
  const sel = h('span', { class: 'muted small' });
  const bar = h('div', { class: 'actions' });
  app.append(
    h('header', { class: 'top' },
      h('button', { class: 'btn ghost', onclick: () => { if (confirm('Close this PDF? Unsaved changes will be lost.')) showHome(); } }, '‹ Back'),
      h('div', { class: 'title', onclick: renameDoc }, doc.name + '.pdf'),
      h('button', { class: 'btn primary', onclick: saveSheet }, 'Save')),
    h('div', { class: 'subbar' }, sel,
      h('button', { class: 'btn ghost small', onclick: () => { if (selected.size === doc.pages.length) selected.clear(); else doc.pages.forEach((p) => selected.add(p.id)); refresh(); } }, 'Select all')),
    h('main', { class: 'editor' }, grid),
    bar,
  );
  function refresh() {
    sel.textContent = selected.size ? selected.size + ' selected' : doc.pages.length + (doc.pages.length === 1 ? ' page' : ' pages') + ' · tap to edit, hold to select';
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
    await run('Adding…', async () => { for (const f of files) await addPdf(doc, await fileToBytes(f), f.name); drawGrid(); });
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
    // Thumbnails are drawn only as they scroll into view, one at a time, and kept as small
    // pictures; a 300-page PDF no longer means 300 full canvases in a cheap phone's memory.
    const queue = [];
    let drawing = false;
    const pump = async () => {
      if (drawing) return;
      drawing = true;
      while (queue.length && token === drawToken) {
        const i = queue.shift();
        const ph = cells[i].querySelector('.ph');
        if (!ph) continue;
        try {
          const url = await thumbUrl(doc, doc.pages[i]);
          if (token !== drawToken) break;
          ph.replaceWith(h('img', { src: url, alt: 'Page ' + (i + 1) }));
        } catch (e) { console.error(e); ph.classList.add('failed'); }
      }
      drawing = false;
    };
    const io = new IntersectionObserver((entries) => {
      if (token !== drawToken) { io.disconnect(); return; }
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        queue.push(cells.indexOf(en.target));
      }
      queue.sort((a, b) => a - b);
      pump();
    }, { rootMargin: '600px 0px' });
    cells.forEach((c) => io.observe(c));
  }
  function toggle(id) { if (selected.has(id)) selected.delete(id); else selected.add(id); refresh(); }
  drawGrid();
}

// Small page pictures for the page grid, cached until that page's PDF or rotation changes.
const thumbCache = new WeakMap();
async function thumbUrl(d, p) {
  const src = d.sources[p.src];
  const key = src.bytes || src;
  let m = thumbCache.get(key);
  if (!m) thumbCache.set(key, (m = new Map()));
  const k = p.index + ':' + p.rotate;
  if (!m.has(k)) {
    const { canvas } = await renderPage(d, p, 150);
    m.set(k, canvas.toDataURL('image/jpeg', 0.8));
    canvas.width = canvas.height = 0;
  }
  return m.get(k);
}

async function renameDoc() {
  const name = await askText('File name', doc.name);
  if (name) { doc.name = name.replace(/\.pdf$/i, ''); showEditor(); }
}

// Save choices: plain PDF, locked PDF, pictures, or Word.
function saveSheet() {
  const close = modal(h('div', { class: 'sheet' },
    h('h3', {}, 'Save or convert'),
    sheetItem('open', 'Save PDF', 'With all your changes', () => { close(); saveDoc(); }),
    sheetItem('lock', 'Save with a password', 'Needs the password to open', () => { close(); saveLocked(); }),
    sheetItem('image', 'Pages as pictures', 'One JPG for each page', () => { close(); exportImages(); }),
    sheetItem('word', 'Word document', 'Text and paragraphs; layout is simplified', () => { close(); exportWord(); }),
    sheetItem('grid', 'Excel workbook', 'Tables and numbers, one sheet per page', () => { close(); exportOffice(pdfToXlsx, 'Excel'); }),
    sheetItem('slides', 'PowerPoint', 'Each page as a slide', () => { close(); exportOffice(pdfToPptx, 'PowerPoint'); }),
  ));
}
function sheetItem(ic, title, sub, onclick) {
  return h('button', { class: 'tile flat', onclick }, h('span', { class: 'chipic' }, icon(ic)), h('span', { class: 'tt' }, h('b', {}, title), h('small', {}, sub)));
}
async function saveLocked() {
  if (!(await requirePro('Locking PDFs with a password'))) return;
  const pw = await askNewPassword();
  if (!pw) return;
  await run('Locking…', async () => {
    const { encryptPdf } = await import('./qpdf.js');
    const bytes = await encryptPdf(await buildPdf(doc), pw);
    toast(await savePdf(bytes, doc.name + '-locked'));
  });
}
function askNewPassword() {
  return new Promise((resolve) => {
    const a = h('input', { class: 'input', type: 'password', placeholder: 'New password', autocomplete: 'new-password' });
    const b = h('input', { class: 'input', type: 'password', placeholder: 'Type it again', autocomplete: 'new-password', style: 'margin-top:8px' });
    const msg = h('p', { class: 'muted small' }, 'Keep it safe. There is no way to open the file without it.');
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); close(); } };
    const ok = () => {
      if (a.value.length < 4) { msg.textContent = 'Use at least 4 characters.'; return; }
      if (a.value !== b.value) { msg.textContent = 'The two passwords don’t match.'; return; }
      finish(a.value);
    };
    const close = modal(h('div', {}, h('h3', {}, 'Lock this PDF'), a, b, msg,
      h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => finish(null) }, 'Cancel'), h('button', { class: 'btn primary', onclick: ok }, 'Lock and save'))),
    { onClose: () => finish(null) });
    setTimeout(() => a.focus(), 50);
  });
}
async function exportImages() {
  await run('Making pictures…', async () => {
    const files = await pdfToImages(await buildPdf(doc), doc.name, (i, n) => busy(true, `Making pictures… ${i} of ${n}`));
    toast(await saveFiles(files, 'Save or share pictures'));
  });
}
async function exportWord() {
  if (!(await requirePro('Saving as Word'))) return;
  await run('Making Word file…', async () => {
    const file = await pdfToDocx(await buildPdf(doc), doc.name, (i, n) => busy(true, `Making Word file… ${i} of ${n}`));
    toast(await saveFiles([file], 'Save or share Word file'));
  });
}

async function exportOffice(fn, label) {
  await run(`Making ${label} file…`, async () => {
    const file = await fn(await buildPdf(doc), doc.name, (i, n) => busy(true, `Making ${label} file… ${i} of ${n}`));
    toast(await saveFiles([file], `Save or share ${label} file`));
  });
}

async function saveDoc() {
  await run('Saving…', async () => {
    const bytes = await buildPdf(doc);
    const d = doc, copy = bytes.slice();
    toast(await savePdf(bytes, doc.name));
    await remember(d, copy, d.name + '.pdf');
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
// "ABCDEF+LiberationSans-BoldItalic" -> "Liberation Sans Bold Italic"
function prettyFont(n) {
  return (n || 'Font').replace(/^[A-Z]{6}\+/, '').replace(/[-_,]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\bMT\b|\bPS\b/g, '').trim();
}

const COLORS = ['#111827', '#2563eb', '#dc2626', '#16a34a'];
let tool = 'edit', color = COLORS[0], penWidth = 2, textSize = 14;
let savedSignature = null;
let keepPageImg = null; // after moving a page's own picture, keep it selected on the redrawn page
let zoom = 1;

async function showPage(index) {
  const page = doc.pages[index];
  onBack = () => showEditor();
  app.innerHTML = ''; app.className = 'fixed';
  const stage = h('div', { class: 'stage' });
  const toolsEl = h('div', { class: 'tools' });
  const optsEl = h('div', { class: 'opts' });
  app.append(
    h('header', { class: 'top' },
      h('button', { class: 'btn ghost', onclick: () => showEditor() }, '‹ Pages'),
      h('div', { class: 'title' }, `${index + 1} / ${doc.pages.length}`),
      h('div', { class: 'row' },
        h('button', { class: 'iconbtn', 'aria-label': 'Zoom out', disabled: zoom <= 1 ? '' : false, onclick: () => { zoom = Math.max(1, zoom / 1.5); showPage(index); } }, '−'),
        h('button', { class: 'iconbtn', 'aria-label': 'Zoom in', disabled: zoom >= 3.3 ? '' : false, onclick: () => { zoom = Math.min(3.375, zoom * 1.5); showPage(index); } }, '+'),
        h('button', { class: 'iconbtn', 'aria-label': 'Previous page', disabled: index === 0 ? '' : false, onclick: () => showPage(index - 1) }, '‹'),
        h('button', { class: 'iconbtn', 'aria-label': 'Next page', disabled: index === doc.pages.length - 1 ? '' : false, onclick: () => showPage(index + 1) }, '›'))),
    h('main', { class: 'pagewrap' }, stage),
    optsEl, toolsEl,
  );

  const width = Math.round(Math.min(stage.parentElement.clientWidth - 16, 900) * zoom);
  let r;
  try {
    r = await renderPage(doc, page, width);
  } catch (e) {
    // Usually memory on a big page at high zoom: try once more smaller before giving up.
    console.error(e);
    if (zoom > 1) { zoom = 1; toast('That zoom was too much for this phone, so I zoomed back out.'); return showPage(index); }
    stage.append(h('div', { class: 'empty' }, h('p', {}, 'This page couldn’t be shown.'), h('p', { class: 'muted small' }, errorText(e))));
    return;
  }
  const { canvas, viewport } = r;
  canvas.style.width = width + 'px';
  const overlay = document.createElement('canvas');
  overlay.width = canvas.width; overlay.height = canvas.height;
  overlay.className = 'overlay';
  overlay.style.width = width + 'px';
  stage.append(canvas, overlay);
  const viewRot = (r.pageRotate + page.rotate) % 360;
  const octx = overlay.getContext('2d');
  const imgCache = new Map();
  let lines = null; // the page's own text lines, loaded when "Edit text" is first used
  let editing = null; // line open in the inline editor
  let fields = null; // the page's form boxes, loaded when "Fill form" is first used
  let sel = null; // selected item in Move mode
  let pageImgs = null; // the page's own pictures, loaded when Move is first used

  const toView = (x, y) => viewport.convertToViewportPoint(x, y);
  const toPdf = (x, y) => viewport.convertToPdfPoint(x, y);
  const pdfScale = viewport.scale; // canvas px per PDF point
  const CSS_FONT = { Helvetica: 'Helvetica, Arial, sans-serif', Times: '"Times New Roman", Times, serif', Courier: '"Courier New", Courier, monospace' };
  const cssFont = (a, px) => `${a.italic ? 'italic ' : ''}${a.bold ? 'bold ' : ''}${px}px ${CSS_FONT[a.font || 'Helvetica']}`;

  // Axis-aligned box of an item on screen, as [x1, y1, x2, y2] in canvas pixels.
  function viewBox(a) {
    let pts = [];
    if (a.type === 'ink' || a.type === 'highlight') {
      const pad = (a.width * pdfScale) / 2 + 6;
      a.points.forEach(([x, y]) => { const [vx, vy] = toView(x, y); pts.push([vx - pad, vy - pad], [vx + pad, vy + pad]); });
    } else if (a.type === 'rect' || a.type === 'pageimg') {
      pts = [toView(a.x, a.y), toView(a.x + a.w, a.y + a.h)];
    } else {
      let w, top, bottom;
      if (a.type === 'text') {
        octx.font = cssFont(a, a.size * pdfScale);
        const lines = a.text.split('\n');
        w = Math.max(...lines.map((l) => octx.measureText(l).width));
        top = -a.size * pdfScale; bottom = (lines.length - 1) * a.size * 1.2 * pdfScale + a.size * 0.3 * pdfScale;
      } else { w = a.w * pdfScale; top = -a.h * pdfScale; bottom = 0; }
      const [ox, oy] = toView(a.x, a.y);
      const t = ((viewRot - (a.rot || 0)) * Math.PI) / 180;
      pts = [[0, top], [w, top], [w, bottom], [0, bottom]].map(([x, y]) => [ox + x * Math.cos(t) - y * Math.sin(t), oy + x * Math.sin(t) + y * Math.cos(t)]);
    }
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  function runBox(run) {
    const corners = [toView(run.x, run.y + run.descent * run.size), toView(run.x + run.w, run.y + Math.max(run.ascent, 0.75) * run.size)];
    return [Math.min(corners[0][0], corners[1][0]), Math.min(corners[0][1], corners[1][1]), Math.max(corners[0][0], corners[1][0]), Math.max(corners[0][1], corners[1][1])];
  }

  function redraw(live) {
    octx.clearRect(0, 0, overlay.width, overlay.height);
    for (const a of [...page.annots, ...(live ? [live] : [])]) if (!a.hidden) drawAnnotOnCanvas(a);
    if (tool === 'edit' && lines) {
      octx.save();
      octx.lineWidth = 2;
      for (const ln of lines) {
        if (ln === editing) continue;
        const [x1, y1, x2, y2] = lineBox(ln);
        octx.strokeStyle = ln.editable ? 'rgba(99,102,241,.55)' : 'rgba(148,163,184,.6)';
        octx.fillStyle = ln.editable ? 'rgba(99,102,241,.06)' : 'transparent';
        octx.setLineDash(ln.editable ? [] : [4, 4]);
        octx.beginPath(); octx.roundRect(x1 - 3, y1 - 2, x2 - x1 + 6, y2 - y1 + 4, 4); octx.fill(); octx.stroke();
      }
      octx.restore();
    }
    if (tool === 'form' && fields) {
      octx.save(); octx.lineWidth = 2;
      for (const f of fields) {
        const [x1, y1, x2, y2] = rectBox(f.rect);
        octx.strokeStyle = 'rgba(217,119,6,.8)'; octx.fillStyle = 'rgba(251,191,36,.12)';
        octx.beginPath(); octx.roundRect(x1, y1, x2 - x1, y2 - y1, 4); octx.fill(); octx.stroke();
      }
      octx.restore();
    }
    if (tool === 'move' && sel) {
      const [x1, y1, x2, y2] = viewBox(sel);
      if (sel.type === 'pageimg' && sel.snap && sel.changed) {
        // While it's being moved, the old spot is covered and the picture is shown in its new box.
        const [o1, p1, o2, p2] = rectBox([sel.orig.x, sel.orig.y, sel.orig.x + sel.orig.w, sel.orig.y + sel.orig.h]);
        octx.fillStyle = 'rgba(255,255,255,.85)'; octx.fillRect(o1, p1, o2 - o1, p2 - p1);
        octx.globalAlpha = 0.9; octx.drawImage(sel.snap, x1, y1, x2 - x1, y2 - y1); octx.globalAlpha = 1;
      }
      octx.save(); octx.strokeStyle = '#4f46e5'; octx.lineWidth = 3; octx.setLineDash([8, 6]);
      octx.strokeRect(x1 - 4, y1 - 4, x2 - x1 + 8, y2 - y1 + 8); octx.restore();
      if (sel.type === 'image' || sel.type === 'pageimg') { // corner handle to resize
        octx.save(); octx.fillStyle = '#4f46e5'; octx.strokeStyle = '#fff'; octx.lineWidth = 3;
        octx.beginPath(); octx.arc(x2 + 4, y2 + 4, 13, 0, Math.PI * 2); octx.fill(); octx.stroke(); octx.restore();
      }
    }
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
      octx.rotate(((viewRot - (a.rot || 0)) * Math.PI) / 180);
      octx.fillStyle = a.color;
      octx.font = cssFont(a, a.size * pdfScale);
      a.text.split('\n').forEach((line, i) => octx.fillText(line, 0, i * a.size * 1.2 * pdfScale));
    } else if (a.type === 'image') {
      let img = imgCache.get(a.dataUrl);
      if (!img) { img = new Image(); img.onload = () => redraw(); img.src = a.dataUrl; imgCache.set(a.dataUrl, img); }
      const [vx, vy] = toView(a.x, a.y);
      octx.translate(vx, vy);
      octx.rotate(((viewRot - (a.rot || 0)) * Math.PI) / 180);
      if (img.complete) octx.drawImage(img, 0, -a.h * pdfScale, a.w * pdfScale, a.h * pdfScale);
    } else if (a.type === 'rect') {
      const [x1, y1] = toView(a.x, a.y), [x2, y2] = toView(a.x + a.w, a.y + a.h);
      octx.fillStyle = a.color;
      octx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    }
    octx.restore();
  }

  function lineBox(ln) {
    const pts = ln.corners.map(([x, y]) => toView(x, y));
    const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }

  // Opens a text box right on top of the line, in the line's size, like a word processor.
  function openLineEditor(ln) {
    if (!ln.editable) { toast('This line uses a font that can’t be read back, so it can’t be edited here. Use Erase and Add text instead.'); return; }
    editing = ln;
    redraw();
    const k = overlay.getBoundingClientRect().width / overlay.width;
    const [x1, y1, x2, y2] = lineBox(ln);
    const multi = ln.lines > 1;
    const fs = Math.max(13, ((y2 - y1) / (ln.lines || 1)) * k * 0.62);
    const input = multi ? h('textarea', { class: 'inline-edit multi' }) : h('input', { class: 'inline-edit', enterkeyhint: 'done' });
    input.value = ln.text;
    const boxW = Math.max((x2 - x1) * k + 8, multi ? 220 : 0);
    input.style.cssText = `left:${Math.max(0, x1 * k - 4)}px;top:${y1 * k - 4}px;${multi ? 'width' : 'min-width'}:${boxW}px;${multi ? 'min-height:' + Math.max(90, (y2 - y1) * k + 30) : 'height:' + ((y2 - y1) * k + 8)}px;font-size:${fs}px;font-weight:${ln.bold ? 700 : 400};font-style:${ln.italic ? 'italic' : 'normal'};font-family:${/courier|mono|consol/i.test(ln.font) ? 'monospace' : /times|serif|georgia|garamond|roman|cambria/i.test(ln.font) && !/sans/i.test(ln.font) ? 'serif' : 'sans-serif'}`;
    stage.append(input);
    optsEl.innerHTML = '';
    optsEl.append(
      h('span', { class: 'fontpill' }, prettyFont(ln.font), ' · ', Math.round(ln.size) + ' pt'),
      h('button', { class: 'chip', onclick: () => close(false) }, 'Cancel'),
      h('button', { class: 'chip primary', onclick: () => close(true) }, 'Done'),
    );
    input.focus(); input.select();
    let closed = false;
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !multi) close(true); if (e.key === 'Escape') close(false); });
    // Live preview for paragraphs: the page is redrawn as you type, with the text below
    // moving down (or up) to make room, so you see the reflow before pressing Done.
    let saved = null, timer = 0, runId = 0, previewing = Promise.resolve();
    const grow = () => { input.style.height = 'auto'; input.style.height = input.scrollHeight + 4 + 'px'; };
    if (multi && !ln.ocr && doc.sources[page.src].kind === 'pdf') {
      grow();
      input.addEventListener('input', () => {
        grow();
        clearTimeout(timer);
        timer = setTimeout(() => { previewing = preview(++runId); }, 450);
      });
    }
    async function preview(id) {
      try {
        const r = await replaceLine(doc.sources[page.src].bytes, page.index, ln.id, input.value, true);
        if (id !== runId || closed || !r.bytes) return;
        if (!saved) { saved = document.createElement('canvas'); saved.width = canvas.width; saved.height = canvas.height; saved.getContext('2d').drawImage(canvas, 0, 0); }
        await drawPdfBytesPage(r.bytes, page.index, canvas, page.rotate);
      } catch (e) { console.warn('preview', e); }
    }
    async function close(save) {
      if (closed) return; closed = true;
      clearTimeout(timer); runId++;
      await previewing;
      const text = input.value;
      input.remove(); editing = null;
      if (save && text !== ln.text) await commitLine(ln, text);
      else {
        if (saved) canvas.getContext('2d').drawImage(saved, 0, 0);
        renderTools(); redraw();
      }
      if (saved) saved.width = saved.height = 0;
    }
  }

  function rectBox([a, b, c, d]) {
    const p1 = toView(a, b), p2 = toView(c, d);
    return [Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1])];
  }
  async function fillField(f) {
    let value;
    if (f.kind === 'check') value = !f.value;
    else if (f.kind === 'radio') value = f.onValue;
    else if (f.kind === 'choice') value = await pickOption(f.name, f.options, f.value);
    else value = await askText(f.name, f.value);
    if (value == null || value === f.value) return;
    await run('Filling…', async () => {
      const src = doc.sources[page.src];
      const before = src.bytes;
      const bytes = await setField(before, f.name, value);
      doc.textHistory = doc.textHistory || [];
      doc.textHistory.push({ pageId: page.id, src: page.src, bytes: before, annLen: page.annots.length });
      await replaceSourceBytes(doc, page.src, bytes);
    });
    showPage(index);
  }

  // Scanned pages: the recognised line is covered with its paper colour and retyped.
  function commitOcrLine(ln, text) {
    const o = ln.ref;
    const { bg, ink } = sampleColors(lineBox(ln));
    const group = 'o' + Math.random().toString(36).slice(2);
    const pad = o.size * 0.12;
    page.annots.push({ type: 'rect', color: bg, group, x: o.x - pad, y: o.y - o.size * 0.25 - pad, w: o.w + pad * 2, h: o.size * 1.15 + pad * 2 });
    if (text.trim()) page.annots.push({ type: 'text', text, x: o.x, y: o.y, size: o.size, color: ink, rot: 0, group });
    o.edited = true; o.text = text;
    ln.text = text;
    lines = null;
    setTool('edit');
  }
  function sampleColors([x1, y1, x2, y2]) {
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const at = (x, y) => g.getImageData(Math.max(0, Math.min(canvas.width - 1, Math.round(x))), Math.max(0, Math.min(canvas.height - 1, Math.round(y))), 1, 1).data;
    const lum = (c) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
    const ring = [at(x1 - 4, y1 - 4), at(x2 + 4, y1 - 4), at(x1 - 4, y2 + 4), at(x2 + 4, y2 + 4), at((x1 + x2) / 2, y1 - 5), at((x1 + x2) / 2, y2 + 5)].sort((a, b) => lum(b) - lum(a));
    const bg = ring[1];
    const w = Math.max(1, Math.round(x2 - x1)), hh = Math.max(1, Math.round(y2 - y1));
    const d = g.getImageData(Math.max(0, Math.round(x1)), Math.max(0, Math.round(y1)), w, hh).data;
    let ink = [0, 0, 0], best = 999;
    for (let i = 0; i < d.length; i += 16) { const l = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; if (l < best) { best = l; ink = [d[i], d[i + 1], d[i + 2]]; } }
    const hex = (c) => '#' + [c[0], c[1], c[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    return { bg: hex(bg), ink: lum(bg) - best < 40 ? '#000000' : hex(ink) };
  }
  async function runOcr() {
    if (!(await requirePro('Reading text from scans'))) return;
    await run('Reading text…', async () => {
      const r = await renderPage(doc, page, 1300, 0);
      const found = await recognizeLines(r.canvas);
      page.ocr = found.map((l) => {
        const [x, y] = r.viewport.convertToPdfPoint(l.bbox.x0, (l.baseline.y0 + l.baseline.y1) / 2);
        const [x2, top] = r.viewport.convertToPdfPoint(l.bbox.x1, l.bbox.y0);
        const size = Math.max(4, (top - y) / 0.72);
        return { text: l.text, x, y, w: x2 - x, size, edited: false };
      });
      toast(page.ocr.length ? `Found ${page.ocr.length} lines of text` : 'No text found on this page');
      lines = null;
      await setTool('edit');
    });
  }

  async function commitLine(ln, text) {
    if (ln.ocr) return commitOcrLine(ln, text);
    const src = doc.sources[page.src];
    const before = src.bytes;
    let r = await replaceLine(before, page.index, ln.id, text, false);
    if (!r.bytes) {
      const ok = await confirmSimilar(r.missing);
      if (!ok) { renderTools(); redraw(); return; }
      r = await replaceLine(before, page.index, ln.id, text, true);
    }
    doc.textHistory = doc.textHistory || [];
    doc.textHistory.push({ pageId: page.id, src: page.src, bytes: before, annLen: page.annots.length });
    await replaceSourceBytes(doc, page.src, r.bytes);
    toast(r.offPage ? 'Changed. Some text near the bottom was pushed off the page, so check the end of it.'
      : r.similar ? 'Changed, with the closest matching font for the new letters'
      : r.moved ? 'Text changed, and the text below moved to make room'
      : r.grew ? 'Changed. The paragraph got longer, so check it doesn’t run into the text below.' : 'Text changed');
    showPage(index);
  }

  function confirmSimilar(missing) {
    return new Promise((resolve) => {
      const shown = missing.map((c) => (c === ' ' ? 'space' : c)).join('  ');
      const close = modal(h('div', {},
        h('h3', {}, 'Some letters aren’t in this font'),
        h('p', { class: 'muted' }, 'PDFs usually keep only the letters they use. These new ones are missing: ', h('b', {}, shown)),
        h('p', { class: 'muted' }, 'I can write this line in the closest standard font, or you can change your text.'),
        h('div', { class: 'row end' },
          h('button', { class: 'btn ghost', onclick: () => { resolve(false); close(); } }, 'Change text'),
          h('button', { class: 'btn primary', onclick: () => { resolve(true); close(); } }, 'Use closest font'))),
      { onClose: () => resolve(false) });
    });
  }

  function evPoint(e) {
    const rect = overlay.getBoundingClientRect();
    return [(e.clientX - rect.left) * (overlay.width / rect.width), (e.clientY - rect.top) * (overlay.height / rect.height)];
  }
  const inBox = ([x, y], [x1, y1, x2, y2], pad = 10) => x >= x1 - pad && x <= x2 + pad && y >= y1 - pad && y <= y2 + pad;

  function moveBy(a, dx, dy) {
    if (a.points) a.points = a.points.map(([x, y]) => [x + dx, y + dy]);
    else { a.x += dx; a.y += dy; }
  }

  let live = null, start = null, dragFrom = null, resizing = null;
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
    } else if (tool === 'move') {
      if (sel && (sel.type === 'image' || sel.type === 'pageimg')) {
        const [, , x2, y2] = viewBox(sel);
        if (Math.hypot(px - x2 - 4, py - y2 - 4) < 34) { // grabbed the resize handle
          overlay.setPointerCapture(e.pointerId);
          const [a1, b1, a2, b2] = viewBox(sel);
          resizing = { cx: (a1 + a2) / 2, cy: (b1 + b2) / 2, d: Math.max(8, Math.hypot(px - (a1 + a2) / 2, py - (b1 + b2) / 2)) };
          return;
        }
      }
      sel = null;
      for (let i = page.annots.length - 1; i >= 0; i--) {
        const a = page.annots[i];
        if (!a.hidden && !(a.group && a.type === 'rect') && inBox([px, py], viewBox(a))) { sel = a; break; }
      }
      if (!sel && pageImgs) {
        const hit = [...pageImgs].reverse().find((im) => inBox([px, py], rectBox([im.x, im.y, im.x + im.w, im.y + im.h]), 4));
        if (hit) sel = pickPageImg(hit);
      }
      if (sel) { overlay.setPointerCapture(e.pointerId); dragFrom = toPdf(px, py); }
      renderTools(); redraw();
    } else if (tool === 'form') {
      const f = fields && fields.find((ff) => inBox([px, py], rectBox(ff.rect), 4));
      if (f) await fillField(f);
      else if (fields && fields.length) toast('Tap a yellow box to fill it in');
    } else if (tool === 'edit') {
      if (!lines || editing) return;
      const ln = lines.find((l) => inBox([px, py], lineBox(l), 8));
      if (ln) openLineEditor(ln);
      else toast('Tap a highlighted line of text to edit it');
    } else if (tool === 'text') {
      const text = await askText('Add text');
      if (!text) return;
      const [x, y] = toPdf(px, py + textSize * pdfScale * 0.8);
      page.annots.push({ type: 'text', text, x, y, size: textSize, color, rot: viewRot });
      redraw();
    } else if (tool === 'sign' || tool === 'image') {
      let url;
      if (tool === 'sign') { if (!savedSignature) savedSignature = await drawSignature(); url = savedSignature; }
      else { [url] = await pickImagesAsDataUrls(); }
      if (!url) return;
      const img = await loadImage(url);
      const wPt = tool === 'sign' ? 150 : 200, hPt = (img.naturalHeight / img.naturalWidth) * wPt;
      const left = px - (wPt * pdfScale) / 2, bottom = py + (hPt * pdfScale) / 2;
      const [x, y] = toPdf(left, bottom);
      const a = { type: 'image', dataUrl: url, x, y, w: wPt, h: hPt, rot: viewRot };
      page.annots.push(a);
      if (tool === 'image') { tool = 'move'; sel = a; renderTools(); }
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
    } else if (tool === 'move' && sel && resizing) {
      const d = Math.max(8, Math.hypot(px - resizing.cx, py - resizing.cy));
      resize(sel, d / resizing.d);
      resizing.d = d;
      redraw();
    } else if (tool === 'move' && sel && dragFrom) {
      const p = toPdf(px, py);
      if (sel.type === 'pageimg') sel.changed = true;
      moveBy(sel, p[0] - dragFrom[0], p[1] - dragFrom[1]);
      if (sel.group) page.annots.forEach((a) => { if (a !== sel && a.group === sel.group && a.type !== 'rect') moveBy(a, p[0] - dragFrom[0], p[1] - dragFrom[1]); });
      dragFrom = p;
      redraw();
    }
  });
  const finish = () => {
    if (live && (live.type !== 'rect' || (live.w > 2 && live.h > 2))) page.annots.push(live);
    live = null; start = null; dragFrom = null; resizing = null;
    if (sel && sel.type === 'pageimg' && sel.changed) { commitPageImg(sel); return; }
    redraw();
  };
  // The page's own pictures: moving or resizing one changes where the PDF draws it (the picture data stays as it is).
  function pickPageImg(im) {
    const [x1, y1, x2, y2] = rectBox([im.x, im.y, im.x + im.w, im.y + im.h]);
    const snap = document.createElement('canvas');
    snap.width = Math.max(1, Math.round(x2 - x1)); snap.height = Math.max(1, Math.round(y2 - y1));
    snap.getContext('2d').drawImage(canvas, x1, y1, x2 - x1, y2 - y1, 0, 0, snap.width, snap.height);
    return { type: 'pageimg', id: im.id, x: im.x, y: im.y, w: im.w, h: im.h, orig: im, snap, changed: false };
  }
  let committing = false;
  async function commitPageImg(it) {
    if (committing) return; committing = true;
    const ok = await run('Moving the picture…', async () => {
      const src = doc.sources[page.src];
      const before = src.bytes;
      const bytes = await placeImage(before, page.index, it.id, { x: it.x, y: it.y, w: it.w, h: it.h });
      doc.textHistory = doc.textHistory || [];
      doc.textHistory.push({ pageId: page.id, src: page.src, bytes: before, annLen: page.annots.length });
      await replaceSourceBytes(doc, page.src, bytes);
      return true;
    });
    committing = false;
    if (ok) { keepPageImg = { pageId: page.id, id: it.id }; showPage(index); } else { sel = null; renderTools(); redraw(); }
  }
  overlay.addEventListener('pointerup', finish);
  overlay.addEventListener('pointercancel', finish);

  async function undo() {
    const hist = doc.textHistory || [];
    const last = hist[hist.length - 1];
    if (last && last.pageId === page.id && last.annLen === page.annots.length) {
      hist.pop();
      await replaceSourceBytes(doc, last.src, last.bytes);
      showPage(index);
      return;
    }
    const a = page.annots.pop();
    if (!a) return toast('Nothing to undo');
    sel = null;
    renderTools(); redraw();
  }

  async function setTool(id) {
    tool = id; sel = null;
    if (id === 'move' && !pageImgs) {
      const src = doc.sources[page.src];
      pageImgs = src.kind === 'pdf' ? await readImages(src.bytes, page.index).catch(() => []) : [];
      if (keepPageImg && keepPageImg.pageId === page.id) {
        const im = pageImgs.find((p) => p.id === keepPageImg.id);
        if (im) sel = pickPageImg(im);
      }
      keepPageImg = null;
    }
    if (id === 'form' && !fields) {
      const src = doc.sources[page.src];
      fields = src.kind === 'pdf' ? await readFields(src.bytes, page.index) : [];
    }
    if (id === 'edit' && !lines) {
      const src = doc.sources[page.src];
      lines = src.kind === 'pdf' ? await readLines(src.bytes, page.index).catch(() => []) : [];
      if (!lines.length && page.ocr) {
        lines = page.ocr.map((o, id) => ({
          id, text: o.text, ocr: true, ref: o, editable: true, lines: 1, font: 'Helvetica', size: o.size,
          corners: [[o.x, o.y - o.size * 0.25], [o.x + o.w, o.y - o.size * 0.25], [o.x + o.w, o.y + o.size * 0.85], [o.x, o.y + o.size * 0.85]],
        })).filter((l) => !l.ref.edited || l.text.trim());
      }
    }
    renderTools(); redraw();
  }

  function renderTools() {
    toolsEl.innerHTML = '';
    const T = (id, ic, label) => h('button', { class: 'tool' + (tool === id ? ' on' : ''), 'aria-pressed': String(tool === id), onclick: () => setTool(id) }, icon(ic), h('span', {}, label));
    toolsEl.append(
      T('edit', 'edit', 'Edit text'), T('form', 'form', 'Fill form'), T('text', 'text', 'Add text'), T('sign', 'sign', 'Sign'), T('pen', 'pen', 'Draw'),
      T('highlight', 'highlight', 'Highlight'), T('image', 'pic', 'Image'), T('whiteout', 'erase', 'Erase'), T('move', 'move', 'Move'),
      h('button', { class: 'tool tool-undo', onclick: undo }, icon('undo'), h('span', {}, 'Undo')),
    );
    optsEl.innerHTML = '';
    const note = (t) => optsEl.append(h('span', { class: 'muted small' }, t));
    if (tool === 'pen' || tool === 'text') {
      optsEl.append(...COLORS.map((c) => h('button', { class: 'swatch' + (c === color ? ' on' : ''), 'aria-label': 'Colour ' + ({ '#111827': 'black', '#2563eb': 'blue', '#dc2626': 'red', '#16a34a': 'green' })[c], 'aria-pressed': String(c === color), style: `background:${c}`, onclick: () => { color = c; renderTools(); } })));
      if (tool === 'pen') optsEl.append(...[1, 2, 4].map((w, i) => h('button', { class: 'chip' + (w === penWidth ? ' on' : ''), onclick: () => { penWidth = w; renderTools(); } }, ['Thin', 'Medium', 'Thick'][i])));
      if (tool === 'text') { optsEl.append(...[10, 14, 20].map((s, i) => h('button', { class: 'chip' + (s === textSize ? ' on' : ''), onclick: () => { textSize = s; renderTools(); } }, ['Small', 'Normal', 'Large'][i]))); note('Tap the page to place text'); }
    } else if (tool === 'edit') {
      if (lines && lines.length && !lines[0].ocr) note('Tap any line or paragraph to edit it in place. Its own font and style are kept.');
      else if (lines && lines.length) { note('Tap a line to change it'); optsEl.append(h('button', { class: 'chip', onclick: runOcr }, 'Read again')); }
      else { note('No text on this page yet. It looks like a scan or photo.'); optsEl.append(h('button', { class: 'chip primary', onclick: runOcr }, 'Read text (OCR)')); }
    } else if (tool === 'form') {
      note(fields && fields.length ? `Tap a yellow box to type in it or tick it (${fields.length} on this page)` : 'This page has no form boxes. Use Add text to type anywhere.');
    } else if (tool === 'sign') {
      note(savedSignature ? 'Tap the page to place your signature' : 'Tap the page, then draw your signature');
      if (savedSignature) optsEl.append(h('button', { class: 'chip', onclick: async () => { const s = await drawSignature(); if (s) savedSignature = s; renderTools(); } }, 'New signature'));
    } else if (tool === 'image') {
      note('Tap where the picture should go');
    } else if (tool === 'whiteout') {
      note('Drag a box to cover anything with white');
    } else if (tool === 'highlight') {
      note('Drag over text to highlight it');
    } else if (tool === 'move') {
      if (!sel) note(pageImgs && pageImgs.length ? 'Tap a picture or anything you added to move it. Drag the round handle to resize.' : 'Tap something you added to move or change it');
      else if (sel.type === 'pageimg') {
        optsEl.append(
          h('button', { class: 'chip', onclick: () => { resize(sel, 0.8); commitPageImg(sel); } }, 'Smaller'),
          h('button', { class: 'chip', onclick: () => { resize(sel, 1.25); commitPageImg(sel); } }, 'Bigger'));
        note('Drag to move');
      } else {
        const S = (label, fn, cls = '') => h('button', { class: 'chip ' + cls, onclick: () => { fn(); renderTools(); redraw(); } }, label);
        if (sel.type === 'image') optsEl.append(S('Smaller', () => resize(sel, 0.8)), S('Bigger', () => resize(sel, 1.25)));
        if (sel.type === 'text') optsEl.append(S('A−', () => { sel.size = Math.max(4, sel.size - 2); }), S('A+', () => { sel.size += 2; }),
          h('button', { class: 'chip', onclick: async () => { const t = await askText('Change text', sel.text); if (t) { sel.text = t; redraw(); } } }, 'Change'));
        optsEl.append(S('Delete', () => {
          page.annots = page.annots.filter((a) => a !== sel);
          sel = null;
        }, 'danger'));
      }
    }
  }
  function resize(a, k) {
    if (a.type === 'pageimg') { // around its centre
      a.x += (a.w * (1 - k)) / 2; a.y += (a.h * (1 - k)) / 2; a.changed = true;
    }
    a.w *= k; a.h *= k;
  }
  if (tool === 'edit' || tool === 'form' || tool === 'move') await setTool(tool); else { renderTools(); redraw(); }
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
  app.innerHTML = ''; app.className = '';
  const list = h('div', { class: 'grid' });
  const empty = h('div', { class: 'empty scan-empty' },
    h('div', { class: 'scan-illus' }, icon('scan')),
    h('h3', {}, 'Scan paper into a PDF'),
    h('p', { class: 'muted' }, 'Take a photo of a page. I’ll find its edges, flatten it and clean it up.'),
    h('p', { class: 'muted small' }, 'Tip: lay the paper on a darker surface in good light.'));
  app.append(
    h('header', { class: 'top' },
      h('button', { class: 'btn ghost', onclick: () => (appendToDoc ? showEditor() : showHome()) }, '‹ Back'),
      h('div', { class: 'title' }, scans.length ? `Scan · ${scans.length} page${scans.length > 1 ? 's' : ''}` : 'Scan'),
      h('button', { class: 'btn primary', onclick: finish }, appendToDoc ? 'Add pages' : 'Make PDF')),
    h('main', { class: 'editor' }, scans.length ? [h('p', { class: 'muted small hint' }, 'Tap a page to fix its corners, rotation or look.'), list] : empty),
    h('div', { class: 'actions' },
      h('button', { class: 'act big', onclick: () => capture(false) }, '📷 Camera'),
      h('button', { class: 'act', onclick: () => capture(true) }, 'From gallery')),
  );
  const again = () => showScanner(scanIntoDoc, false);
  scans.forEach((s, i) => {
    const move = (d) => { const j = i + d; [scans[i], scans[j]] = [scans[j], scans[i]]; again(); };
    const box = h('div', { class: 'thumb' }, h('img', { src: s.url, alt: 'Page ' + (i + 1) }), h('span', { class: 'num' }, String(i + 1)),
      h('button', { class: 'x', 'aria-label': 'Remove page', onclick: (e) => { e.stopPropagation(); scans.splice(i, 1); again(); } }, '×'),
      h('div', { class: 'order' },
        h('button', { 'aria-label': 'Move earlier', disabled: i === 0 ? '' : false, onclick: (e) => { e.stopPropagation(); move(-1); } }, '‹'),
        h('button', { 'aria-label': 'Move later', disabled: i === scans.length - 1 ? '' : false, onclick: (e) => { e.stopPropagation(); move(1); } }, '›')));
    box.addEventListener('click', async () => { // re-open the same photo with its corners and look
      const r = await cropScreen(s.src, s);
      if (r) scans[i] = r;
      again();
    });
    list.append(box);
  });
  async function capture(gallery) {
    if (gallery) {
      // Several photos at once: each is straightened and cleaned automatically; tap one to adjust it.
      const urls = await pickImagesAsDataUrls();
      if (!urls.length) return;
      if (urls.length === 1) { const r = await cropScreen(urls[0]); if (r) scans.push(r); return again(); }
      await run(`Scanning ${urls.length} photos…`, async () => {
        for (const u of urls) scans.push(await autoScan(u));
      });
      return again();
    }
    for (;;) { // "Next page" on the Look screen goes straight back to the camera
      const url = await takePhoto(false);
      if (!url) break;
      const r = await cropScreen(url);
      if (r) scans.push(r);
      if (!r || !r.next) break;
    }
    again();
  }
  async function finish() {
    if (!scans.length) return toast('Scan at least one page first.');
    await run('Building PDF…', async () => {
      if (!appendToDoc || !doc) doc = newDoc('scan-' + new Date().toISOString().slice(0, 10));
      for (const s of scans) await addImageSource(doc, s.url);
      scans = [];
      showEditor();
    });
  }
}

// Photos over 3000 px are shrunk first: 40+ megapixel photos can run a cheap phone out of memory.
async function loadScanPhoto(url) {
  let img = await loadImage(url);
  const big = Math.max(img.naturalWidth, img.naturalHeight);
  if (big > 3000) {
    const k = 3000 / big, c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    url = c.toDataURL('image/jpeg', 0.92);
    img = await loadImage(url);
    c.width = c.height = 0;
  }
  return { img, url };
}
// Turns a photo by quarter turns, so the crop screen shows it upright.
async function turnPhoto(img, deg) {
  const c = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight });
  c.getContext('2d').drawImage(img, 0, 0);
  const r = rotateCanvas(c, deg);
  const url = r.toDataURL('image/jpeg', 0.92);
  c.width = c.height = r.width = r.height = 0;
  return { img: await loadImage(url), url };
}
// Corners follow the photo when it turns (fractions, kept in tl, tr, br, bl order).
function turnCorners(q, deg) {
  if (deg === 90) return [q[3], q[0], q[1], q[2]].map(([x, y]) => [1 - y, x]);
  return [q[1], q[2], q[3], q[0]].map(([x, y]) => [y, 1 - x]);
}
async function autoScan(url) {
  const { img, url: src } = await loadScanPhoto(url);
  const corners = detectCorners(img);
  const flat = warp(img, corners);
  const outC = applyFilter(flat, 'enhance');
  const out = outC.toDataURL('image/jpeg', 0.85);
  flat.width = flat.height = outC.width = outC.height = 0;
  return { url: out, src, corners, filter: 'enhance', rot: 0 };
}

// Lets the user adjust the 4 corners (with a magnifier), turn the photo, pick a look.
// Returns { url, src, corners, filter, rot, next } or null.
async function cropScreen(url, prev = null) {
  let { img, url: src } = await loadScanPhoto(url);
  let corners = prev?.corners || await run('Finding page edges…', async () => detectCorners(img));
  if (!corners) corners = [[0.05, 0.05], [0.95, 0.05], [0.95, 0.95], [0.05, 0.95]];
  return new Promise((resolve) => {
    onBack = () => resolve(null);
    app.innerHTML = ''; app.className = 'scanmode';
    const wrap = h('div', { class: 'cropwrap' });
    const view = h('canvas', { class: 'cropview' });
    wrap.append(view);
    let step = 'crop', flat = null, filter = prev?.filter || 'enhance', rot = prev?.rot || 0;
    const header = h('header', { class: 'top' });
    const footer = h('div', { class: 'opts scanopts' });
    app.append(header, h('main', { class: 'pagewrap' }, wrap), footer);

    const maxW = Math.min(app.clientWidth - 24, 900), maxH = window.innerHeight - 260;
    let dw, dh;
    const layout = () => {
      const k = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
      dw = Math.round(img.naturalWidth * k); dh = Math.round(img.naturalHeight * k);
      view.width = dw * 2; view.height = dh * 2;
      view.style.width = dw + 'px'; view.style.height = dh + 'px';
    };
    layout();
    const vctx = view.getContext('2d');

    // Handles: the 4 corners, then the middle of each side (drags that whole side).
    const handles = () => {
      const P = corners.map(([x, y]) => [x * view.width, y * view.height]);
      return [...P, ...P.map((p, i) => { const q = P[(i + 1) % 4]; return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; })];
    };
    let drag = -1, dragAt = null;
    function drawCrop() {
      const W = view.width, H = view.height;
      vctx.drawImage(img, 0, 0, W, H);
      const P = corners.map(([x, y]) => [x * W, y * H]);
      // Dim everything outside the page.
      vctx.save();
      vctx.beginPath(); vctx.rect(0, 0, W, H);
      P.forEach(([x, y], i) => (i ? vctx.lineTo(x, y) : vctx.moveTo(x, y))); vctx.closePath();
      vctx.fillStyle = 'rgba(15,10,40,0.45)'; vctx.fill('evenodd');
      vctx.restore();
      vctx.strokeStyle = '#a78bfa'; vctx.lineWidth = 5;
      vctx.beginPath(); P.forEach(([x, y], i) => (i ? vctx.lineTo(x, y) : vctx.moveTo(x, y))); vctx.closePath(); vctx.stroke();
      handles().forEach(([x, y], i) => {
        vctx.beginPath();
        if (i < 4) vctx.arc(x, y, 24, 0, Math.PI * 2); else vctx.roundRect(x - 18, y - 9, 36, 18, 9);
        vctx.fillStyle = i === drag ? '#7c3aed' : 'rgba(255,255,255,0.95)'; vctx.fill();
        vctx.lineWidth = 4; vctx.strokeStyle = '#7c3aed'; vctx.stroke();
      });
      if (drag >= 0 && dragAt) drawLoupe(dragAt);
    }
    // Round magnifier: shows the photo 3x around the point being dragged, away from the finger.
    function drawLoupe([px, py]) {
      const W = view.width, H = view.height;
      const R = Math.min(130, W * 0.2), Z = 3;
      const s = W / img.naturalWidth;
      let cx = px < W / 2 ? W - R - 16 : R + 16, cy = R + 16;
      if (py < R * 2 + 40 && Math.abs(cx - px) < R * 2) cy = H - R - 16;
      vctx.save();
      vctx.beginPath(); vctx.arc(cx, cy, R, 0, Math.PI * 2); vctx.closePath();
      vctx.shadowColor = 'rgba(0,0,0,.35)'; vctx.shadowBlur = 18; vctx.fillStyle = '#fff'; vctx.fill();
      vctx.shadowBlur = 0; vctx.clip();
      const sr = R / (s * Z); // source radius in photo pixels
      vctx.drawImage(img, px / s - sr, py / s - sr, sr * 2, sr * 2, cx - R, cy - R, R * 2, R * 2);
      const map = ([x, y]) => [cx + (x - px) * Z, cy + (y - py) * Z];
      const P = corners.map(([x, y]) => map([x * W, y * H]));
      vctx.strokeStyle = '#a78bfa'; vctx.lineWidth = 3;
      vctx.beginPath(); P.forEach(([x, y], i) => (i ? vctx.lineTo(x, y) : vctx.moveTo(x, y))); vctx.closePath(); vctx.stroke();
      vctx.strokeStyle = '#fff'; vctx.lineWidth = 2;
      vctx.beginPath(); vctx.moveTo(cx - 14, cy); vctx.lineTo(cx + 14, cy); vctx.moveTo(cx, cy - 14); vctx.lineTo(cx, cy + 14); vctx.stroke();
      vctx.restore();
      vctx.beginPath(); vctx.arc(cx, cy, R, 0, Math.PI * 2); vctx.lineWidth = 5; vctx.strokeStyle = '#7c3aed'; vctx.stroke();
    }
    const evFrac = (e) => { const r = view.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
    view.addEventListener('pointerdown', (e) => {
      if (step !== 'crop') return;
      const [fx, fy] = evFrac(e);
      const r = view.getBoundingClientRect();
      let best = -1, bd = 34; // css px
      handles().forEach(([x, y], i) => { const d = Math.hypot(x / view.width * r.width - fx * r.width, y / view.height * r.height - fy * r.height); if (d < bd) { bd = d; best = i; } });
      drag = best;
      if (drag >= 0) { view.setPointerCapture(e.pointerId); dragAt = handles()[drag]; drawCrop(); }
    });
    let last = null;
    view.addEventListener('pointermove', (e) => {
      if (drag < 0) return;
      const [fx, fy] = evFrac(e).map((v) => Math.min(1, Math.max(0, v)));
      if (drag < 4) corners[drag] = [fx, fy];
      else { // a side: move both its corners by the same amount
        const a = drag - 4, b = (a + 1) % 4;
        const prevF = last || [handles()[drag][0] / view.width, handles()[drag][1] / view.height];
        const dx = fx - prevF[0], dy = fy - prevF[1];
        for (const i of [a, b]) corners[i] = [Math.min(1, Math.max(0, corners[i][0] + dx)), Math.min(1, Math.max(0, corners[i][1] + dy))];
      }
      last = [fx, fy];
      dragAt = handles()[drag];
      drawCrop();
    });
    const end = () => { if (drag < 0) return; drag = -1; dragAt = null; last = null; drawCrop(); };
    view.addEventListener('pointerup', end);
    view.addEventListener('pointercancel', end);

    function showFiltered() {
      const out = rotateCanvas(applyFilter(flat, filter), rot);
      const kk = Math.min(maxW / out.width, maxH / out.height);
      view.width = out.width; view.height = out.height;
      view.style.width = Math.round(out.width * kk) + 'px';
      view.style.height = Math.round(out.height * kk) + 'px';
      vctx.drawImage(out, 0, 0);
      return out;
    }
    async function turn(deg) {
      await run('Turning…', async () => {
        ({ img, url: src } = await turnPhoto(img, deg));
        corners = turnCorners(corners, deg);
        layout(); drawCrop();
      });
    }
    function done(next) {
      return async () => {
        const out = await run('Saving page…', async () => showFiltered().toDataURL('image/jpeg', 0.85));
        if (out) resolve({ url: out, src, corners: corners.map((c) => [...c]), filter, rot, next });
      };
    }
    const C = (label, fn, cls = '') => h('button', { class: 'chip ' + cls, onclick: fn }, label);
    function render() {
      header.innerHTML = '';
      footer.innerHTML = '';
      if (step === 'crop') {
        header.append(
          h('button', { class: 'btn ghost', onclick: () => resolve(null) }, 'Cancel'),
          h('div', { class: 'title' }, 'Adjust edges'),
          h('button', { class: 'btn primary', onclick: async () => {
            flat = await run('Flattening…', async () => warp(img, corners));
            if (!flat) return;
            step = 'filter'; render();
          } }, 'Next'));
        footer.append(
          h('div', { class: 'hint' }, 'Drag a corner or side. The circle zooms in so you can line up the edge.'),
          h('div', { class: 'srow' },
            C('⟲ Left', () => turn(270)), C('⟳ Right', () => turn(90)),
            C('Auto detect', () => { corners = detectCorners(img); drawCrop(); }),
            C('Full photo', () => { corners = [[0, 0], [1, 0], [1, 1], [0, 1]]; drawCrop(); })));
        layout(); drawCrop();
      } else {
        header.append(
          h('button', { class: 'btn ghost', onclick: () => { step = 'crop'; render(); } }, '‹ Edges'),
          h('div', { class: 'title' }, 'Look'),
          h('button', { class: 'btn primary', onclick: done(false) }, 'Keep'));
        const F = (id, label) => h('button', { class: 'chip' + (filter === id ? ' on' : ''), onclick: async () => { filter = id; await run('Applying…', async () => render()); } }, label);
        footer.append(
          h('div', { class: 'srow' }, F('enhance', 'Clean'), F('bw', 'B&W'), F('gray', 'Grey'), F('color', 'Original')),
          h('div', { class: 'srow' },
            C('⟲ Left', () => { rot = (rot + 270) % 360; render(); }), C('⟳ Right', () => { rot = (rot + 90) % 360; render(); }),
            C('Keep + next page', done(true), 'primary')));
        showFiltered();
      }
    }
    render();
  });
}

showHome();

// Ads show on the home screen only, never over a dialog, the editor or the viewer.
{
  const want = () => !!app.querySelector('.home-top') && !document.querySelector('#modal-root .modal-wrap') && document.getElementById('busy').hidden;
  const check = () => setBannerWanted(want());
  const mo = new MutationObserver(check);
  mo.observe(app, { childList: true });
  mo.observe(document.getElementById('modal-root'), { childList: true, subtree: true });
  mo.observe(document.getElementById('busy'), { attributes: true, attributeFilter: ['hidden'] });
  onProChange(() => { if (app.querySelector('.home-top')) showHome(); });
  initMonetize().then(check);
}

// A PDF tapped or shared in another app opens straight into the editor.
listenForOpenedFiles(async (bytes, name) => {
  if (doc && !confirm(`Open ${name}? Changes to ${doc.name}.pdf that aren't saved will be lost.`)) return;
  await openBytes(bytes, name);
});

// Android back button: close an open dialog, else go back one screen.
App.addListener('backButton', () => {
  const open = document.querySelector('#modal-root .modal-wrap');
  if (open) { open.click(); return; }
  if (!document.getElementById('busy').hidden) return;
  onBack && onBack();
}).catch(() => {});
