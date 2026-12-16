// Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) to PDF, done on the phone with no server.
// Layout is rebuilt by MagicPDF, so it is close to, but not exactly, what Office shows.
import { unzipSync, strFromU8 } from 'fflate';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const parseXml = (u8) => new DOMParser().parseFromString(strFromU8(u8), 'application/xml');
const kids = (el, name) => (el ? Array.from(el.children).filter((c) => c.localName === name) : []);
const kid = (el, name) => kids(el, name)[0];
const all = (el, name) => (el ? Array.from(el.getElementsByTagNameNS('*', name)) : []);
const attr = (el, name) => (el ? el.getAttribute(name) ?? el.getAttribute('w:' + name) ?? el.getAttributeNS(W_NS, name) : null);
const onOff = (el) => !!el && !['0', 'false', 'off'].includes(attr(el, 'val'));
const hex = (h) => { const n = parseInt(h, 16); return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };

export function officeKind(bytes, name = '') {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    if (/\.(doc|xls|ppt)$/i.test(name)) return 'old';
    return null;
  }
  try {
    const z = unzipSync(bytes, { filter: (f) => f.name === '[Content_Types].xml' });
    const ct = strFromU8(z['[Content_Types].xml'] || new Uint8Array());
    if (ct.includes('wordprocessingml.document.main')) return 'docx';
    if (ct.includes('spreadsheetml.sheet.main')) return 'xlsx';
    if (ct.includes('presentationml.presentation.main') || ct.includes('presentationml.slideshow.main')) return 'pptx';
  } catch (e) { /* not a zip */ }
  return null;
}

// ---------- Text drawing shared by all three ----------
// Standard PDF fonts cover Western letters only; any other word (Hindi, Telugu, emoji…) is drawn
// with the phone's own fonts as a small picture, so nothing turns into question marks.
class Painter {
  constructor(pdf) { this.pdf = pdf; this.fonts = {}; this.canvas = document.createElement('canvas'); this.ctx = this.canvas.getContext('2d'); this.imgs = new Map(); }
  async init() {
    const S = StandardFonts;
    const map = { sans: [S.Helvetica, S.HelveticaBold, S.HelveticaOblique, S.HelveticaBoldOblique], serif: [S.TimesRoman, S.TimesRomanBold, S.TimesRomanItalic, S.TimesRomanBoldItalic], mono: [S.Courier, S.CourierBold, S.CourierOblique, S.CourierBoldOblique] };
    for (const [fam, list] of Object.entries(map)) this.fonts[fam] = await Promise.all(list.map((f) => this.pdf.embedFont(f)));
    return this;
  }
  font(st) { return this.fonts[st.fam || 'sans'][(st.b ? 1 : 0) + (st.i ? 2 : 0)]; }
  canEncode(f, t) { try { f.encodeText(t); return true; } catch (e) { return false; } }
  cssFont(st, px) { return `${st.i ? 'italic ' : ''}${st.b ? 'bold ' : ''}${px}px ${st.fam === 'serif' ? 'serif' : st.fam === 'mono' ? 'monospace' : 'sans-serif'}`; }
  width(text, st) {
    const f = this.font(st);
    if (this.canEncode(f, text)) return f.widthOfTextAtSize(text, st.size);
    this.ctx.font = this.cssFont(st, st.size * 4); return this.ctx.measureText(text).width / 4;
  }
  async draw(page, text, x, y, st) { // y = baseline
    if (!text) return;
    const f = this.font(st);
    const color = st.color ? hex(st.color) : rgb(0, 0, 0);
    if (this.canEncode(f, text)) page.drawText(text, { x, y, size: st.size, font: f, color });
    else {
      const k = 4, w = Math.ceil(this.width(text, st) * k) + 4, h = Math.ceil(st.size * 1.5 * k);
      const c = this.canvas; c.width = w; c.height = h;
      const ctx = this.ctx; ctx.clearRect(0, 0, w, h); ctx.font = this.cssFont(st, st.size * k); ctx.fillStyle = '#' + (st.color || '000000'); ctx.textBaseline = 'alphabetic';
      ctx.fillText(text, 2, st.size * 1.15 * k);
      const png = await this.pdf.embedPng(await new Promise((r) => c.toBlob((b) => b.arrayBuffer().then((a) => r(new Uint8Array(a))), 'image/png')));
      page.drawImage(png, { x: x - 2 / k, y: y - (h / k - st.size * 1.15), width: w / k, height: h / k });
    }
    if (st.u) page.drawLine({ start: { x, y: y - st.size * 0.12 }, end: { x: x + this.width(text, st), y: y - st.size * 0.12 }, thickness: Math.max(0.5, st.size / 16), color });
  }
  async image(bytes) {
    if (this.imgs.has(bytes)) return this.imgs.get(bytes);
    let img = null;
    try {
      if (bytes[0] === 0x89 && bytes[1] === 0x50) img = await this.pdf.embedPng(bytes);
      else if (bytes[0] === 0xff && bytes[1] === 0xd8) img = await this.pdf.embedJpg(bytes);
      else { // gif, webp, bmp: let the browser decode it
        const bmp = await createImageBitmap(new Blob([bytes]));
        const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0);
        img = await this.pdf.embedPng(await new Promise((r) => c.toBlob((b) => b.arrayBuffer().then((a) => r(new Uint8Array(a))), 'image/png')));
      }
    } catch (e) { img = null; } // emf/wmf drawings can't be shown
    this.imgs.set(bytes, img);
    return img;
  }
}

// Breaks runs of styled text into lines that fit a width. Returns [{w, h, base, parts:[{text, st, w}]}].
function wrapRuns(painter, runs, maxW) {
  const tokens = [];
  for (const r of runs) {
    if (r.br) { tokens.push({ br: true, st: r.st }); continue; }
    for (const t of r.text.split(/(\s+)/)) if (t) tokens.push({ text: t.replace(/\t/g, '    '), st: r.st, space: /^\s+$/.test(t) });
  }
  const lines = [];
  let cur = { parts: [], w: 0 };
  const push = () => { while (cur.parts.length && cur.parts[cur.parts.length - 1].space) cur.w -= cur.parts.pop().w; lines.push(cur); cur = { parts: [], w: 0 }; };
  for (const t of tokens) {
    if (t.br) { if (!cur.parts.length) cur.parts.push({ text: '', st: t.st, w: 0 }); push(); continue; }
    if (t.space && !cur.parts.length && lines.length) continue;
    let w = painter.width(t.text, t.st);
    if (!t.space && cur.w + w > maxW && cur.parts.length) push();
    if (!t.space && w > maxW) { // a very long word: split it by letters
      let piece = '';
      for (const ch of t.text) {
        if (painter.width(piece + ch, t.st) > maxW && piece) { cur.parts.push({ text: piece, st: t.st, w: painter.width(piece, t.st) }); push(); piece = ''; }
        piece += ch;
      }
      t.text = piece; w = painter.width(piece, t.st);
    }
    cur.parts.push({ text: t.text, st: t.st, w, space: t.space });
    cur.w += w;
  }
  if (cur.parts.length || !lines.length) push();
  for (const l of lines) {
    const size = Math.max(...l.parts.map((p) => p.st.size), runs[0]?.st.size || 11);
    l.h = size * 1.2; l.base = size * 0.95;
  }
  return lines;
}

// ---------- Word ----------
function fam(name = '') {
  const n = name.toLowerCase();
  if (/courier|consol|mono|code/.test(n)) return 'mono';
  if (/times|cambria|georgia|garamond|book|serif|roman|palatino|baskerville/.test(n) && !/sans/.test(n)) return 'serif';
  return 'sans';
}
function readRPr(rPr, base = {}) {
  const st = { ...base };
  if (!rPr) return st;
  const b = kid(rPr, 'b'); if (b) st.b = onOff(b);
  const i = kid(rPr, 'i'); if (i) st.i = onOff(i);
  const u = kid(rPr, 'u'); if (u) st.u = attr(u, 'val') !== 'none';
  const sz = kid(rPr, 'sz'); if (sz) st.size = parseInt(attr(sz, 'val'), 10) / 2;
  const c = kid(rPr, 'color'); if (c && /^[0-9a-f]{6}$/i.test(attr(c, 'val'))) st.color = attr(c, 'val');
  const f = kid(rPr, 'rFonts'); if (f) { const n = attr(f, 'ascii') || attr(f, 'hAnsi'); if (n) st.fam = fam(n); }
  const caps = kid(rPr, 'caps'); if (caps) st.caps = onOff(caps);
  return st;
}
function readPPr(pPr, base = {}) {
  const p = { ...base };
  if (!pPr) return p;
  const jc = kid(pPr, 'jc'); if (jc) p.align = attr(jc, 'val');
  const sp = kid(pPr, 'spacing');
  if (sp) { if (attr(sp, 'before')) p.before = +attr(sp, 'before') / 20; if (attr(sp, 'after')) p.after = +attr(sp, 'after') / 20; if (attr(sp, 'line') && (attr(sp, 'lineRule') || 'auto') === 'auto') p.line = +attr(sp, 'line') / 240; }
  const ind = kid(pPr, 'ind');
  if (ind) { const l = attr(ind, 'left') ?? attr(ind, 'start'); if (l) p.left = +l / 20; const fl = attr(ind, 'firstLine'); if (fl) p.first = +fl / 20; const hg = attr(ind, 'hanging'); if (hg) p.first = -hg / 20; }
  if (kid(pPr, 'numPr')) p.list = true;
  if (kid(pPr, 'pageBreakBefore')) p.breakBefore = onOff(kid(pPr, 'pageBreakBefore'));
  const shd = kid(pPr, 'shd'); if (shd && /^[0-9a-f]{6}$/i.test(attr(shd, 'fill') || '')) p.shade = attr(shd, 'fill');
  return p;
}

export async function docxToPdf(bytes, onProgress) {
  const z = unzipSync(bytes);
  const doc = parseXml(z['word/document.xml']);
  const rels = {};
  if (z['word/_rels/document.xml.rels']) for (const r of all(parseXml(z['word/_rels/document.xml.rels']), 'Relationship')) rels[r.getAttribute('Id')] = r.getAttribute('Target');
  // Styles: defaults, then each paragraph style (following basedOn).
  const styles = {};
  let defR = { size: 11, fam: 'sans' }, defP = { after: 8, line: 1.08 };
  if (z['word/styles.xml']) {
    const sx = parseXml(z['word/styles.xml']);
    const dd = all(sx, 'docDefaults')[0];
    if (dd) { defR = readRPr(all(dd, 'rPr')[0], defR); defP = readPPr(all(dd, 'pPr')[0], defP); }
    const raw = {};
    for (const s of all(sx, 'style')) raw[attr(s, 'styleId')] = s;
    const get = (id, depth = 0) => {
      if (!id || !raw[id] || depth > 8) return { r: {}, p: {} };
      if (styles[id]) return styles[id];
      const s = raw[id]; const parent = get(attr(kid(s, 'basedOn'), 'val'), depth + 1);
      return (styles[id] = { r: readRPr(kid(s, 'rPr'), parent.r), p: readPPr(kid(s, 'pPr'), parent.p) });
    };
    for (const id of Object.keys(raw)) get(id);
  }
  const body = all(doc, 'body')[0];
  const sect = kid(body, 'sectPr') || all(doc, 'sectPr').pop();
  const pg = kid(sect, 'pgSz'), mar = kid(sect, 'pgMar');
  let pw = pg ? +attr(pg, 'w') / 20 : 595, ph = pg ? +attr(pg, 'h') / 20 : 842;
  if (!(pw > 100 && ph > 100)) { pw = 595; ph = 842; }
  const m = { t: mar ? +attr(mar, 'top') / 20 : 72, b: mar ? +attr(mar, 'bottom') / 20 : 72, l: mar ? +attr(mar, 'left') / 20 : 72, r: mar ? +attr(mar, 'right') / 20 : 72 };
  for (const k of Object.keys(m)) if (!(m[k] >= 0 && m[k] < 200)) m[k] = 54;

  const pdf = await PDFDocument.create();
  const painter = await new Painter(pdf).init();
  let page, y;
  const newPage = () => { page = pdf.addPage([pw, ph]); y = ph - m.t; };
  newPage();
  const cw = pw - m.l - m.r;

  const paraModel = (p) => {
    const pPr = kid(p, 'pPr');
    const sid = attr(kid(pPr, 'pStyle'), 'val');
    const s = styles[sid] || { r: {}, p: {} };
    const pp = readPPr(pPr, { ...defP, ...s.p });
    const baseSt = { ...defR, ...s.r };
    if (/^heading/i.test(sid || '') && !s.r.size) { const lvl = +(sid.match(/\d/) || [1])[0]; baseSt.size = [0, 18, 15, 13, 12, 11, 11][lvl] || 12; baseSt.b = true; }
    if (/^title$/i.test(sid || '') && !s.r.size) baseSt.size = 26;
    const runs = []; const images = []; let pageBreak = false;
    const walk = (el, hyperlink) => {
      for (const c of Array.from(el.children)) {
        const n = c.localName;
        if (n === 'r') {
          const st = readRPr(kid(c, 'rPr'), baseSt);
          if (hyperlink) { st.u = true; st.color = st.color || '0563C1'; }
          for (const rc of Array.from(c.children)) {
            const rn = rc.localName;
            if (rn === 't') runs.push({ text: st.caps ? rc.textContent.toUpperCase() : rc.textContent, st });
            else if (rn === 'tab') runs.push({ text: '\t', st });
            else if (rn === 'br' || rn === 'cr') { if (attr(rc, 'type') === 'page') pageBreak = true; else runs.push({ br: true, st }); }
            else if (rn === 'drawing' || rn === 'pict') {
              const blip = all(rc, 'blip')[0] || all(rc, 'imagedata')[0];
              const id = blip && (blip.getAttribute('r:embed') || blip.getAttribute('r:id'));
              const ext = all(rc, 'extent')[0];
              if (id && rels[id]) {
                const path = ('word/' + rels[id]).replace(/\/[^/]+\/\.\.\//g, '/');
                images.push({ data: z[path], w: ext ? +ext.getAttribute('cx') / 12700 : 200, h: ext ? +ext.getAttribute('cy') / 12700 : 150 });
              }
            }
          }
        } else if (n === 'hyperlink') walk(c, true);
        else if (['ins', 'smartTag', 'sdt', 'sdtContent', 'fldSimple', 'customXml'].includes(n)) walk(c, hyperlink);
      }
    };
    walk(p, false);
    if (pp.list && runs.length) runs.unshift({ text: '•\t', st: { ...baseSt, b: false, u: false } });
    return { pp, runs, images, pageBreak, baseSt };
  };

  const layoutPara = (model, width) => {
    const ind = (model.pp.left || 0);
    const lines = model.runs.length ? wrapRuns(painter, model.runs, Math.max(20, width - ind - Math.max(0, model.pp.first || 0))) : [];
    const lh = model.pp.line || 1.08;
    let h = (model.pp.before || 0) + (model.pp.after || 0);
    for (const l of lines) h += l.h * lh;
    if (!lines.length && !model.images.length) h += model.baseSt.size * 1.2 * lh;
    for (const im of model.images) { const k = Math.min(1, width / im.w); h += im.h * k + 4; }
    return { lines, h, lh, ind };
  };
  const drawPara = async (pg, model, lay, x, top, width) => {
    let yy = top - (model.pp.before || 0);
    if (model.pp.shade) pg.drawRectangle({ x, y: top - lay.h, width, height: lay.h, color: hex(model.pp.shade) });
    lay.lines.forEach((l, li) => { l.top = yy; yy -= l.h * lay.lh; l.li = li; });
    for (const l of lay.lines) {
      const startX = x + lay.ind + (l.li === 0 ? (model.pp.first || 0) : 0);
      const avail = width - lay.ind;
      let lx = startX;
      if (model.pp.align === 'center') lx = x + lay.ind + (avail - l.w) / 2;
      else if (model.pp.align === 'right' || model.pp.align === 'end') lx = x + width - l.w;
      for (const p of l.parts) { if (!p.space) await painter.draw(pg, p.text, lx, l.top - l.base, p.st); lx += p.w; }
    }
    if (!lay.lines.length && !model.images.length) yy -= model.baseSt.size * 1.2 * lay.lh;
    for (const im of model.images) {
      const img = im.data && (await painter.image(im.data));
      const k = Math.min(1, width / im.w);
      if (img) {
        let ix = x; if (model.pp.align === 'center') ix = x + (width - im.w * k) / 2; else if (model.pp.align === 'right') ix = x + width - im.w * k;
        pg.drawImage(img, { x: ix, y: yy - im.h * k, width: im.w * k, height: im.h * k });
      }
      yy -= im.h * k + 4;
    }
  };

  const blocks = Array.from(body.children).filter((c) => c.localName === 'p' || c.localName === 'tbl' || c.localName === 'sdt');
  const flat = [];
  for (const b of blocks) { if (b.localName === 'sdt') flat.push(...Array.from(kid(b, 'sdtContent')?.children || []).filter((c) => c.localName === 'p' || c.localName === 'tbl')); else flat.push(b); }
  let i = 0;
  for (const b of flat) {
    onProgress && onProgress(++i, flat.length);
    if (b.localName === 'p') {
      const model = paraModel(b);
      if (model.pp.breakBefore && y < ph - m.t - 1) newPage();
      const lay = layoutPara(model, cw);
      if (y - lay.h < m.b && lay.h <= ph - m.t - m.b) newPage();
      else if (y - lay.h < m.b) { // taller than a page: place line by line
        const one = { ...model, images: [] };
        for (const l of lay.lines) {
          if (y - l.h * lay.lh < m.b) newPage();
          await drawPara(page, one, { ...lay, lines: [l], h: l.h * lay.lh }, m.l, y, cw);
          l.li = 1; y -= l.h * lay.lh;
        }
        for (const im of model.images) { const lay2 = layoutPara({ ...model, runs: [], images: [im], pp: { ...model.pp, before: 0, after: 0 } }, cw); if (y - lay2.h < m.b) newPage(); await drawPara(page, { ...model, runs: [], images: [im] }, lay2, m.l, y, cw); y -= lay2.h; }
        if (model.pageBreak) newPage();
        continue;
      }
      await drawPara(page, model, lay, m.l, y, cw);
      y -= lay.h;
      if (model.pageBreak) newPage();
    } else { // table
      const grid = kids(kid(b, 'tblGrid'), 'gridCol').map((g) => +attr(g, 'w') / 20);
      let total = grid.reduce((a, c) => a + c, 0);
      const rows = kids(b, 'tr');
      const ncol = Math.max(grid.length, ...rows.map((r) => kids(r, 'tc').reduce((a, tc) => a + (+attr(kid(kid(tc, 'tcPr'), 'gridSpan'), 'val') || 1), 0)));
      let widths = grid.length === ncol && total > 0 ? grid : Array(ncol).fill(cw / ncol);
      total = widths.reduce((a, c) => a + c, 0);
      if (total > cw || total <= 0) widths = widths.map((w) => (w * cw) / total);
      const pad = 4;
      for (const tr of rows) {
        let col = 0;
        const cells = kids(tr, 'tc').map((tc) => {
          const span = +attr(kid(kid(tc, 'tcPr'), 'gridSpan'), 'val') || 1;
          const w = widths.slice(col, col + span).reduce((a, c) => a + c, 0); const x = m.l + widths.slice(0, col).reduce((a, c) => a + c, 0);
          col += span;
          const shd = kid(kid(tc, 'tcPr'), 'shd');
          const paras = all(tc, 'p').filter((p) => p.parentNode === tc || p.parentNode.localName === 'sdtContent').map((p) => { const md = paraModel(p); md.pp = { ...md.pp, before: 0, after: Math.min(md.pp.after || 0, 2) }; return md; });
          const lays = paras.map((md) => layoutPara(md, w - pad * 2));
          return { x, w, paras, lays, h: lays.reduce((a, l) => a + l.h, 0) + pad * 2, fill: shd && /^[0-9a-f]{6}$/i.test(attr(shd, 'fill') || '') ? attr(shd, 'fill') : null };
        });
        const rh = Math.max(14, ...cells.map((c) => c.h));
        if (y - rh < m.b) newPage();
        for (const c of cells) {
          if (c.fill) page.drawRectangle({ x: c.x, y: y - rh, width: c.w, height: rh, color: hex(c.fill) });
          page.drawRectangle({ x: c.x, y: y - rh, width: c.w, height: rh, borderColor: rgb(0.55, 0.55, 0.55), borderWidth: 0.5 });
          let cy = y - pad;
          for (let k = 0; k < c.paras.length; k++) { await drawPara(page, c.paras[k], c.lays[k], c.x + pad, cy, c.w - pad * 2); cy -= c.lays[k].h; }
        }
        y -= rh;
      }
      y -= 6;
    }
  }
  return pdf.save({ useObjectStreams: true });
}

// ---------- Excel ----------
const BUILTIN_DATES = new Set([14, 15, 16, 17, 22, 27, 30, 36, 50, 57]);
function fmtNumber(v, fmt, isDate) {
  const n = Number(v);
  if (isNaN(n)) return String(v);
  if (isDate) {
    const d = new Date(Math.round((n - 25569) * 86400000));
    const p = (x) => String(x).padStart(2, '0');
    const date = `${p(d.getUTCDate())}-${p(d.getUTCMonth() + 1)}-${d.getUTCFullYear()}`;
    const frac = n % 1;
    return frac && /h/i.test(fmt || '') ? `${n >= 1 ? date + ' ' : ''}${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` : date;
  }
  const f = fmt || '';
  const pct = f.includes('%');
  const val = pct ? n * 100 : n;
  const dec = (f.match(/\.(0+)/) || [, ''])[1].length;
  let s;
  if (f && f !== 'General' && /[0#]/.test(f)) s = val.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: f.includes(',') });
  else s = Math.abs(val) >= 1e11 || (Math.abs(val) < 1e-4 && val !== 0) ? val.toExponential(4) : String(+val.toPrecision(11));
  if (f.includes('₹') || /\[\$₹/.test(f)) s = '₹' + s; else if (/^"?\$|\[\$\$/.test(f)) s = '$' + s;
  return s + (pct ? '%' : '');
}
const colIdx = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

export async function xlsxToPdf(bytes, onProgress) {
  const z = unzipSync(bytes);
  const wb = parseXml(z['xl/workbook.xml']);
  const wrels = {};
  for (const r of all(parseXml(z['xl/_rels/workbook.xml.rels']), 'Relationship')) wrels[r.getAttribute('Id')] = r.getAttribute('Target');
  const shared = z['xl/sharedStrings.xml'] ? all(parseXml(z['xl/sharedStrings.xml']), 'si').map((si) => all(si, 't').map((t) => t.textContent).join('')) : [];
  const xfs = [], fmts = {}, fonts = [];
  if (z['xl/styles.xml']) {
    const sx = parseXml(z['xl/styles.xml']);
    for (const f of all(sx, 'numFmt')) fmts[f.getAttribute('numFmtId')] = f.getAttribute('formatCode');
    for (const f of kids(all(sx, 'fonts')[0], 'font')) fonts.push({ b: !!kid(f, 'b'), i: !!kid(f, 'i'), color: (kid(f, 'color')?.getAttribute('rgb') || '').slice(-6) });
    for (const x of kids(all(sx, 'cellXfs')[0], 'xf')) xfs.push({ fmt: +x.getAttribute('numFmtId'), font: +x.getAttribute('fontId') || 0, align: kid(x, 'alignment')?.getAttribute('horizontal'), fill: x.getAttribute('fillId') });
  }
  const pdf = await PDFDocument.create();
  const painter = await new Painter(pdf).init();
  const sheets = kids(all(wb, 'sheets')[0], 'sheet').filter((s) => s.getAttribute('state') !== 'hidden');
  let si = 0;
  for (const s of sheets) {
    onProgress && onProgress(++si, sheets.length);
    const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    const target = wrels[rid]; if (!target) continue;
    const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
    if (!z[path]) continue;
    const sh = parseXml(z[path]);
    const cells = []; let maxC = -1;
    for (const row of all(sh, 'row')) {
      const r = (+row.getAttribute('r') || cells.length + 1) - 1;
      const out = (cells[r] = cells[r] || []);
      for (const c of kids(row, 'c')) {
        const ci = c.getAttribute('r') ? colIdx(c.getAttribute('r')) : out.length;
        const t = c.getAttribute('t'); const fx = kid(c, 'f')?.textContent; const v = kid(c, 'v')?.textContent ?? (fx ? '' : '');
        const xf = xfs[+c.getAttribute('s') || 0] || { fmt: 0, font: 0 };
        let text = '', num = false;
        if (t === 's') text = shared[+v] ?? '';
        else if (t === 'inlineStr') text = all(c, 't').map((x) => x.textContent).join('');
        else if (t === 'str' || t === 'e') text = v;
        else if (t === 'b') text = v === '1' ? 'TRUE' : 'FALSE';
        else if (v !== '') {
          const code = fmts[xf.fmt] || '';
          const isDate = BUILTIN_DATES.has(xf.fmt) || (/[dmy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, '')) && !/^[#0.,%]+$/.test(code));
          text = fmtNumber(v, code || (xf.fmt === 9 ? '0%' : xf.fmt === 10 ? '0.00%' : xf.fmt === 2 ? '0.00' : xf.fmt === 3 ? '#,##0' : xf.fmt === 4 ? '#,##0.00' : ''), isDate);
          num = true;
        }
        if (text === '' && fx) text = '=' + fx; // never calculated (made by a tool, not Excel)
        if (text === '') continue;
        out[ci] = { text, num, font: fonts[xf.font] || {}, align: xf.align };
        maxC = Math.max(maxC, ci);
      }
    }
    if (maxC < 0) continue;
    const colW = Array(maxC + 1).fill(8.43 * 6);
    for (const col of all(sh, 'col')) {
      const w = parseFloat(col.getAttribute('width')); if (!w) continue;
      for (let c = +col.getAttribute('min') - 1; c < Math.min(+col.getAttribute('max'), maxC + 1); c++) colW[c] = col.getAttribute('hidden') === '1' ? 0 : w * 6;
    }
    const size = 9, rowH = 15, pad = 3;
    // Pages: landscape A4; columns that don't fit go onto following pages.
    const PW = 842, PH = 595, M = 30, CW = PW - M * 2;
    const scale = Math.min(1, Math.max(0.6, CW / colW.reduce((a, c) => a + c, 0)));
    const chunks = []; let cur = [], acc = 0;
    colW.forEach((w, c) => { if (acc + w * scale > CW && cur.length) { chunks.push(cur); cur = []; acc = 0; } cur.push(c); acc += w * scale; });
    if (cur.length) chunks.push(cur);
    const nRows = cells.length;
    const perPage = Math.floor((PH - M * 2 - 20) / (rowH * scale));
    for (const ch of chunks) {
      for (let r0 = 0; r0 < nRows; r0 += perPage) {
        const page = pdf.addPage([PW, PH]);
        await painter.draw(page, s.getAttribute('name') || 'Sheet', M, PH - M + 6, { size: 10, b: true, color: '6B7280' });
        let yy = PH - M - 14;
        for (let r = r0; r < Math.min(nRows, r0 + perPage); r++) {
          let x = M; const h = rowH * scale;
          for (const c of ch) {
            const w = colW[c] * scale;
            if (w > 0) {
              page.drawRectangle({ x, y: yy - h, width: w, height: h, borderColor: rgb(0.82, 0.82, 0.86), borderWidth: 0.4 });
              const cell = cells[r] && cells[r][c];
              if (cell) {
                const st = { size: size * scale, b: cell.font.b, i: cell.font.i, color: /^[0-9a-f]{6}$/i.test(cell.font.color || '') && cell.font.color !== '000000' ? cell.font.color : null };
                let t = cell.text.replace(/\s*\n\s*/g, ' ');
                const max = w - pad * 2 * scale;
                while (t.length > 1 && painter.width(t, st) > max) t = t.slice(0, -2) + '…';
                const tw = painter.width(t, st);
                const al = cell.align || (cell.num ? 'right' : 'left');
                const tx = al === 'right' ? x + w - pad * scale - tw : al === 'center' ? x + (w - tw) / 2 : x + pad * scale;
                await painter.draw(page, t, tx, yy - h + 4 * scale, st);
              }
            }
            x += w;
          }
          yy -= h;
        }
      }
    }
  }
  if (!pdf.getPageCount()) { const p = pdf.addPage([595, 842]); await painter.draw(p, 'This workbook has no cells with data.', 60, 760, { size: 12 }); }
  return pdf.save({ useObjectStreams: true });
}

// ---------- PowerPoint ----------
export async function pptxToPdf(bytes, onProgress) {
  const z = unzipSync(bytes);
  const relsOf = (path) => {
    const rp = path.replace(/([^/]+)$/, '_rels/$1.rels'); const out = {};
    if (z[rp]) for (const r of all(parseXml(z[rp]), 'Relationship')) out[r.getAttribute('Id')] = { type: r.getAttribute('Type'), target: new URL(r.getAttribute('Target'), 'http://x/' + path).pathname.slice(1) };
    return out;
  };
  const pres = parseXml(z['ppt/presentation.xml']);
  const sz = all(pres, 'sldSz')[0];
  const EMU = 12700;
  const SW = sz ? +sz.getAttribute('cx') / EMU : 720, SH = sz ? +sz.getAttribute('cy') / EMU : 540;
  const prels = relsOf('ppt/presentation.xml');
  const slidePaths = all(pres, 'sldId').map((s) => prels[s.getAttribute('r:id')]?.target).filter((p) => p && z[p]);
  const pdf = await PDFDocument.create();
  const painter = await new Painter(pdf).init();
  const xfrmOf = (el) => { const x = all(el, 'xfrm')[0]; const off = kid(x, 'off'), ext = kid(x, 'ext'); return off && ext ? { x: +off.getAttribute('x') / EMU, y: +off.getAttribute('y') / EMU, w: +ext.getAttribute('cx') / EMU, h: +ext.getAttribute('cy') / EMU } : null; };
  const phKey = (sp) => { const ph = all(sp, 'ph')[0]; return ph ? { type: ph.getAttribute('type') || 'body', idx: ph.getAttribute('idx') } : null; };
  const findPh = (docs, key) => {
    for (const d of docs) for (const sp of all(d, 'sp')) { const k = phKey(sp); if (k && (k.idx && k.idx === key.idx || k.type === key.type || (key.type === 'ctrTitle' && k.type === 'title') || (key.type === 'subTitle' && k.type === 'body'))) { const x = xfrmOf(kid(sp, 'spPr') || sp); if (x) return x; } }
    return null;
  };
  const solid = (el) => { const sf = el && kid(el, 'solidFill'); const c = sf && (kid(sf, 'srgbClr')); return c ? c.getAttribute('val') : null; };
  let n = 0;
  for (const sp of slidePaths) {
    onProgress && onProgress(++n, slidePaths.length);
    const slide = parseXml(z[sp]); const rels = relsOf(sp);
    const layoutPath = Object.values(rels).find((r) => r.type.endsWith('/slideLayout'))?.target;
    const layout = layoutPath && z[layoutPath] ? parseXml(z[layoutPath]) : null;
    const masterPath = layoutPath && Object.values(relsOf(layoutPath)).find((r) => r.type.endsWith('/slideMaster'))?.target;
    const master = masterPath && z[masterPath] ? parseXml(z[masterPath]) : null;
    const page = pdf.addPage([SW, SH]);
    const bg = solid(all(slide, 'bgPr')[0]) || (layout && solid(all(layout, 'bgPr')[0])) || (master && solid(all(master, 'bgPr')[0]));
    if (bg) page.drawRectangle({ x: 0, y: 0, width: SW, height: SH, color: hex(bg) });
    const drawTree = async (tree, map, relsMap, isMaster) => {
      for (const el of Array.from(tree.children)) {
        const nm = el.localName;
        if (nm === 'grpSp') {
          const gx = all(kid(el, 'grpSpPr'), 'xfrm')[0];
          let sub = map;
          if (gx) {
            const off = kid(gx, 'off'), ext = kid(gx, 'ext'), cho = kid(gx, 'chOff'), che = kid(gx, 'chExt');
            if (off && ext && cho && che) {
              const sx = (+ext.getAttribute('cx') || 1) / (+che.getAttribute('cx') || 1), sy = (+ext.getAttribute('cy') || 1) / (+che.getAttribute('cy') || 1);
              const ox = +off.getAttribute('x') / EMU, oy = +off.getAttribute('y') / EMU, cx = +cho.getAttribute('x') / EMU, cy = +cho.getAttribute('y') / EMU;
              sub = (b) => map({ x: ox + (b.x - cx) * sx, y: oy + (b.y - cy) * sy, w: b.w * sx, h: b.h * sy });
            }
          }
          await drawTree(el, sub, relsMap, isMaster);
        } else if (nm === 'sp') {
          const key = phKey(el);
          if (isMaster && key) continue; // placeholders on layouts are only prompts
          let box = xfrmOf(kid(el, 'spPr'));
          if (!box && key) box = findPh([layout, master].filter(Boolean), key);
          if (!box) continue;
          box = map(box);
          const spPr = kid(el, 'spPr');
          const fill = solid(spPr);
          const top = SH - box.y;
          if (fill) page.drawRectangle({ x: box.x, y: top - box.h, width: box.w, height: box.h, color: hex(fill) });
          const lnC = solid(kid(spPr, 'ln'));
          if (lnC) page.drawRectangle({ x: box.x, y: top - box.h, width: box.w, height: box.h, borderColor: hex(lnC), borderWidth: 1 });
          const tx = kid(el, 'txBody'); if (!tx) continue;
          const isTitle = key && /title/i.test(key.type);
          const bodyPr = kid(tx, 'bodyPr');
          const scale = (+kid(bodyPr, 'normAutofit')?.getAttribute('fontScale') || 100000) / 100000;
          const ins = 7.2; let yy = top - ins; const w = box.w - ins * 2;
          const parasOut = [];
          for (const p of kids(tx, 'p')) {
            const pPr = kid(p, 'pPr');
            const lvl = +pPr?.getAttribute('lvl') || 0;
            const runs = [];
            for (const r of Array.from(p.children)) {
              if (r.localName === 'r' || r.localName === 'fld') {
                const rPr = kid(r, 'rPr');
                const size = ((+rPr?.getAttribute('sz') || (isTitle ? 3600 : key ? 2000 : 1800)) / 100) * scale;
                runs.push({ text: kid(r, 't')?.textContent || '', st: { size, b: rPr?.getAttribute('b') === '1' || (isTitle && rPr?.getAttribute('b') !== '0' && false), i: rPr?.getAttribute('i') === '1', u: !!rPr?.getAttribute('u') && rPr.getAttribute('u') !== 'none', color: solid(rPr) } });
              } else if (r.localName === 'br') runs.push({ br: true, st: runs[runs.length - 1]?.st || { size: 18 } });
            }
            const bullet = key && !isTitle && key.type === 'body' && !kid(pPr, 'buNone') && runs.some((r) => r.text && r.text.trim());
            if (bullet || kid(pPr, 'buChar')) runs.unshift({ text: (kid(pPr, 'buChar')?.getAttribute('char') || '•') + ' ', st: runs[0]?.st || { size: 18 } });
            const lines = runs.length ? wrapRuns(painter, runs, Math.max(10, w - lvl * 20)) : [{ parts: [], w: 0, h: 18 * scale * 1.2, base: 0 }];
            parasOut.push({ lines, algn: pPr?.getAttribute('algn'), lvl });
          }
          const totalH = parasOut.reduce((a, p) => a + p.lines.reduce((b, l) => b + l.h, 0), 0);
          const anchor = bodyPr?.getAttribute('anchor') || (isTitle ? 'ctr' : 't');
          if (anchor === 'ctr') yy = top - (box.h - totalH) / 2; else if (anchor === 'b') yy = top - box.h + ins + totalH;
          for (const p of parasOut) for (const l of p.lines) {
            let lx = box.x + ins + p.lvl * 20;
            if (p.algn === 'ctr') lx = box.x + (box.w - l.w) / 2; else if (p.algn === 'r') lx = box.x + box.w - ins - l.w;
            for (const part of l.parts) { if (!part.space) await painter.draw(page, part.text, lx, yy - l.base, part.st); lx += part.w; }
            yy -= l.h;
          }
        } else if (nm === 'pic') {
          let box = xfrmOf(kid(el, 'spPr')); if (!box) continue; box = map(box);
          const id = all(el, 'blip')[0]?.getAttribute('r:embed');
          const t = id && relsMap[id]?.target;
          const img = t && z[t] && (await painter.image(z[t]));
          if (img) page.drawImage(img, { x: box.x, y: SH - box.y - box.h, width: box.w, height: box.h });
        } else if (nm === 'graphicFrame') {
          const tbl = all(el, 'tbl')[0]; let box = xfrmOf(el); if (!tbl || !box) continue; box = map(box);
          const cols = all(tbl, 'gridCol').map((g) => +g.getAttribute('w') / EMU);
          let yy = SH - box.y;
          for (const tr of kids(tbl, 'tr')) {
            const h = +tr.getAttribute('h') / EMU || 24; let x = box.x;
            kids(tr, 'tc').forEach((tc, ci) => { tc._x = x; tc._w = cols[ci] || 60; x += tc._w; });
            for (const tc of kids(tr, 'tc')) {
              page.drawRectangle({ x: tc._x, y: yy - h, width: tc._w, height: h, borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.6, color: solid(kid(tc, 'tcPr')) ? hex(solid(kid(tc, 'tcPr'))) : undefined });
              const text = all(tc, 't').map((t) => t.textContent).join(' ');
              const rPr = all(tc, 'rPr')[0];
              const st = { size: (+rPr?.getAttribute('sz') || 1400) / 100, b: rPr?.getAttribute('b') === '1' };
              const lines = wrapRuns(painter, [{ text, st }], tc._w - 8);
              let ty = yy - 4;
              for (const l of lines) { if (ty - l.h < yy - h) break; let lx = tc._x + 4; for (const p of l.parts) { if (!p.space) await painter.draw(page, p.text, lx, ty - l.base, p.st); lx += p.w; } ty -= l.h; }
            }
            yy -= h;
          }
        }
      }
    };
    const id = (b) => b;
    if (master) await drawTree(all(master, 'spTree')[0], id, relsOf(masterPath), true);
    if (layout) await drawTree(all(layout, 'spTree')[0], id, relsOf(layoutPath), true);
    await drawTree(all(slide, 'spTree')[0], id, rels, false);
  }
  if (!pdf.getPageCount()) pdf.addPage([SW, SH]);
  return pdf.save({ useObjectStreams: true });
}

export async function officeToPdf(kind, bytes, onProgress) {
  if (kind === 'docx') return docxToPdf(bytes, onProgress);
  if (kind === 'xlsx') return xlsxToPdf(bytes, onProgress);
  if (kind === 'pptx') return pptxToPdf(bytes, onProgress);
  throw new Error('Unsupported file');
}
