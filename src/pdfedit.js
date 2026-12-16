// Edits a PDF page's own text in place: the text-showing commands in the page's
// content stream are rewritten using the font the PDF already embeds, so the
// result keeps the original font, size, colour and position.
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber, PDFRawStream, PDFRef,
  decodePDFRawStream, StandardFonts,
} from 'pdf-lib';

const td = new TextDecoder('latin1');

// ---------- small helpers ----------
const mul = (m, n) => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const num = (o) => (o instanceof PDFNumber ? o.asNumber() : typeof o?.asNumber === 'function' ? o.asNumber() : 0);

function streamBytes(ctx, obj) {
  const s = obj instanceof PDFRef ? ctx.lookup(obj) : obj;
  if (!s) return new Uint8Array();
  if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
  if (typeof s.getContents === 'function') return s.getContents();
  return new Uint8Array();
}

// ---------- content stream tokenizer (keeps byte offsets) ----------
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);

function tokenize(b) {
  const toks = [];
  let i = 0;
  const n = b.length;
  while (i < n) {
    const c = b[i];
    if (WS.has(c)) { i++; continue; }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; } // comment
    const start = i;
    if (c === 40) { // literal string
      let depth = 1; i++;
      const out = [];
      while (i < n && depth > 0) {
        const ch = b[i];
        if (ch === 92) {
          const e = b[i + 1];
          const map = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12, 40: 40, 41: 41, 92: 92 };
          if (e in map) { out.push(map[e]); i += 2; }
          else if (e >= 48 && e <= 55) {
            let v = 0, k = 0;
            i++;
            while (k < 3 && b[i] >= 48 && b[i] <= 55) { v = v * 8 + b[i] - 48; i++; k++; }
            out.push(v & 255);
          } else if (e === 13 || e === 10) { i += 2; if (e === 13 && b[i] === 10) i++; }
          else { i += 1; }
          continue;
        }
        if (ch === 40) depth++;
        if (ch === 41) { depth--; if (depth === 0) { i++; break; } }
        out.push(ch); i++;
      }
      toks.push({ t: 'str', v: Uint8Array.from(out), s: start, e: i });
    } else if (c === 60 && b[i + 1] === 60) { toks.push({ t: 'dict<', s: i, e: i + 2 }); i += 2; }
    else if (c === 62 && b[i + 1] === 62) { toks.push({ t: 'dict>', s: i, e: i + 2 }); i += 2; }
    else if (c === 60) { // hex string
      i++;
      let hex = '';
      while (i < n && b[i] !== 62) { if (!WS.has(b[i])) hex += String.fromCharCode(b[i]); i++; }
      i++;
      if (hex.length % 2) hex += '0';
      const v = new Uint8Array(hex.length / 2);
      for (let k = 0; k < v.length; k++) v[k] = parseInt(hex.substr(k * 2, 2), 16) || 0;
      toks.push({ t: 'str', v, s: start, e: i });
    } else if (c === 91) { toks.push({ t: '[', s: i, e: i + 1 }); i++; }
    else if (c === 93) { toks.push({ t: ']', s: i, e: i + 1 }); i++; }
    else if (c === 47) { // name
      i++;
      while (i < n && !WS.has(b[i]) && !DELIM.has(b[i])) i++;
      toks.push({ t: 'name', v: td.decode(b.subarray(start + 1, i)).replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), s: start, e: i });
    } else {
      while (i < n && !WS.has(b[i]) && !DELIM.has(b[i])) i++;
      if (i === start) { i++; continue; }
      const w = td.decode(b.subarray(start, i));
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) toks.push({ t: 'num', v: parseFloat(w), s: start, e: i });
      else {
        toks.push({ t: 'op', v: w, s: start, e: i });
        if (w === 'ID') { // inline image data: skip to EI
          i++;
          while (i < n && !(b[i] === 69 && b[i + 1] === 73 && WS.has(b[i - 1]) && (i + 2 >= n || WS.has(b[i + 2])))) i++;
          i += 2;
        }
      }
    }
  }
  return toks;
}

// Groups tokens into operations: { op, args: [...], s, e }; arrays become { t:'arr', items, s, e }.
function parseOps(toks) {
  const ops = [];
  let args = [];
  let argStart = null;
  const stack = [];
  for (const tk of toks) {
    if (tk.t === '[') { stack.push({ t: 'arr', items: [], s: tk.s }); if (argStart === null) argStart = tk.s; continue; }
    if (tk.t === ']') {
      const a = stack.pop();
      if (!a) continue;
      a.e = tk.e;
      (stack.length ? stack[stack.length - 1].items : args).push(a);
      continue;
    }
    if (stack.length) { stack[stack.length - 1].items.push(tk); continue; }
    if (tk.t === 'op') { ops.push({ op: tk.v, args, s: argStart ?? tk.s, e: tk.e }); args = []; argStart = null; continue; }
    if (argStart === null) argStart = tk.s;
    args.push(tk);
  }
  return ops;
}

// ---------- fonts ----------
const WIN_HI = { 0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ' };
const GLYPH = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", quoteright: '’', quoteleft: '‘',
  parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', period: '.', slash: '/', colon: ':', semicolon: ';',
  less: '<', equal: '=', greater: '>', question: '?', at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', underscore: '_',
  braceleft: '{', bar: '|', braceright: '}', asciitilde: '~', bullet: '•', endash: '–', emdash: '—', quotedblleft: '“', quotedblright: '”',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', copyright: '©', registered: '®', degree: '°',
};
const glyphToUni = (g) => (g.length === 1 ? g : GLYPH[g] || (/^uni([0-9A-F]{4})$/i.test(g) ? String.fromCharCode(parseInt(g.slice(3), 16)) : null));

function parseCMap(text) {
  const map = new Map();
  let bytes = 1;
  const hexToStr = (h) => { let s = ''; for (let i = 0; i + 3 < h.length + 0; i += 4) s += String.fromCharCode(parseInt(h.substr(i, 4), 16)); return s || String.fromCharCode(parseInt(h, 16)); };
  const cs = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(text);
  if (cs) { const m = /<([0-9a-f]+)>/i.exec(cs[1]); if (m) bytes = m[1].length / 2; }
  for (const blk of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of blk[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>/gi)) { map.set(parseInt(m[1], 16), hexToStr(m[2])); bytes = m[1].length / 2; }
  }
  for (const blk of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of blk[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(<[0-9a-f]+>|\[[^\]]*\])/gi)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
      bytes = m[1].length / 2;
      if (hi - lo > 65535) continue;
      if (m[3][0] === '[') {
        const items = [...m[3].matchAll(/<([0-9a-f]+)>/gi)].map((x) => hexToStr(x[1]));
        items.forEach((s, k) => map.set(lo + k, s));
      } else {
        const base = hexToStr(m[3].slice(1, -1));
        const last = base.charCodeAt(base.length - 1);
        for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(last + c - lo));
      }
    }
  }
  return { map, bytes };
}

function loadFont(ctx, dict, name) {
  const get = (k) => dict.lookup(PDFName.of(k));
  const sub = get('Subtype')?.asString?.() || '';
  const base = (get('BaseFont')?.asString?.() || '').replace(/^\/?([A-Z]{6}\+)?/, '');
  const f = { name, base, bytes: 1, toUni: new Map(), widths: new Map(), dw: 500, editable: true };
  if (sub === '/Type3') f.editable = false;
  if (sub === '/Type0') {
    f.bytes = 2;
    const enc = get('Encoding');
    if (!(enc instanceof PDFName) || !/Identity-[HV]/.test(enc.asString())) f.editable = false;
    const desc = get('DescendantFonts');
    const d = desc instanceof PDFArray ? desc.lookup(0, PDFDict) : null;
    if (d) {
      f.dw = d.lookup(PDFName.of('DW')) ? num(d.lookup(PDFName.of('DW'))) : 1000;
      const w = d.lookup(PDFName.of('W'));
      if (w instanceof PDFArray) {
        for (let i = 0; i < w.size();) {
          const c = num(w.lookup(i));
          const nx = w.lookup(i + 1);
          if (nx instanceof PDFArray) { for (let k = 0; k < nx.size(); k++) f.widths.set(c + k, num(nx.lookup(k))); i += 2; }
          else { const c2 = num(nx), wv = num(w.lookup(i + 2)); for (let k = c; k <= c2 && k - c < 65536; k++) f.widths.set(k, wv); i += 3; }
        }
      }
    }
  } else {
    const fc = num(get('FirstChar'));
    const ws = get('Widths');
    if (ws instanceof PDFArray) for (let k = 0; k < ws.size(); k++) f.widths.set(fc + k, num(ws.lookup(k)));
    // Simple font: start from WinAnsi (close to Latin-1), then apply Differences.
    for (let c = 32; c < 256; c++) f.toUni.set(c, WIN_HI[c] || (c < 127 || c >= 160 ? String.fromCharCode(c) : null));
    const enc = get('Encoding');
    if (enc instanceof PDFDict) {
      const diff = enc.lookup(PDFName.of('Differences'));
      if (diff instanceof PDFArray) {
        let code = 0;
        for (let k = 0; k < diff.size(); k++) {
          const o = diff.lookup(k);
          if (o instanceof PDFNumber) code = o.asNumber();
          else if (o instanceof PDFName) { f.toUni.set(code, glyphToUni(o.asString().slice(1))); code++; }
        }
      }
    }
  }
  const tu = get('ToUnicode');
  if (tu) {
    const cm = parseCMap(td.decode(streamBytes(ctx, dict.get(PDFName.of('ToUnicode')))));
    for (const [c, s] of cm.map) f.toUni.set(c, s);
  } else if (sub === '/Type0') f.editable = false; // no way to know which glyph is which letter
  // Reverse map, preferring the lowest code for each character.
  f.fromUni = new Map();
  for (const [c, s] of [...f.toUni].sort((a, b) => a[0] - b[0])) if (s && s.length === 1 && !f.fromUni.has(s)) f.fromUni.set(s, c);
  f.width = (code) => (f.widths.has(code) ? f.widths.get(code) : f.dw);
  f.bold = /bold|black|heavy|semibold|demi/i.test(base);
  f.italic = /italic|oblique/i.test(base);
  f.serif = /times|serif|georgia|garamond|roman|cambria|book/i.test(base) && !/sans/i.test(base);
  f.mono = /courier|mono|consol/i.test(base);
  return f;
}

function decode(f, bytes) {
  const codes = [];
  for (let i = 0; i + f.bytes - 1 < bytes.length; i += f.bytes) codes.push(f.bytes === 2 ? (bytes[i] << 8) | bytes[i + 1] : bytes[i]);
  return codes;
}

// ---------- page analysis ----------
function pageResources(page) {
  let node = page.node;
  while (node) {
    const r = node.lookup(PDFName.of('Resources'));
    if (r instanceof PDFDict) return r;
    node = node.lookup(PDFName.of('Parent'));
  }
  return null;
}

function contentBytes(pdf, page) {
  const c = page.node.get(PDFName.of('Contents'));
  const obj = c instanceof PDFRef ? pdf.context.lookup(c) : c;
  const parts = obj instanceof PDFArray ? obj.asArray() : [c];
  const chunks = parts.map((p) => streamBytes(pdf.context, p));
  const total = chunks.reduce((n, x) => n + x.length + 1, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const ch of chunks) { out.set(ch, o); o += ch.length; out[o++] = 10; }
  return out;
}

// Reads every text-showing command on a page with its font, text, and position.
function analyse(pdf, pageIndex) {
  const page = pdf.getPage(pageIndex);
  const bytes = contentBytes(pdf, page);
  const ops = parseOps(tokenize(bytes));
  const res = pageResources(page);
  const fontDict = res?.lookup(PDFName.of('Font'));
  const fonts = new Map();
  const getFont = (name) => {
    if (!fonts.has(name)) {
      const d = fontDict instanceof PDFDict ? fontDict.lookup(PDFName.of(name)) : null;
      fonts.set(name, d instanceof PDFDict ? loadFont(pdf.context, d, name) : null);
    }
    return fonts.get(name);
  };
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  let tm = [1, 0, 0, 1, 0, 0], tlm = tm;
  let st = { font: null, fontName: '', size: 12, tc: 0, tw: 0, th: 1, tl: 0, rise: 0 };
  const shows = [];
  const images = [];
  const xobjDict = res?.lookup(PDFName.of('XObject'));
  const isImage = (name) => {
    const x = xobjDict instanceof PDFDict ? xobjDict.lookup(PDFName.of(name)) : null;
    const dict = x?.dict || (x instanceof PDFDict ? x : null);
    return !!dict && dict.get(PDFName.of('Subtype'))?.toString() === '/Image';
  };
  const newLine = (tx, ty) => { tlm = mul([1, 0, 0, 1, tx, ty], tlm); tm = tlm; };
  const showStr = (op, strTok) => {
    const f = st.font;
    if (!f) return;
    const codes = decode(f, strTok.v);
    const startTm = tm;
    let adv = 0;
    let text = '';
    for (const c of codes) {
      const w = f.width(c) / 1000;
      adv += (w * st.size + st.tc + (f.bytes === 1 && c === 32 ? st.tw : 0)) * st.th;
      text += f.toUni.get(c) ?? '�';
    }
    tm = mul([1, 0, 0, 1, adv, 0], tm);
    return { startTm, adv, text };
  };
  for (let k = 0; k < ops.length; k++) {
    const { op, args } = ops[k];
    const a = (i) => args[i]?.v;
    switch (op) {
      case 'q': stack.push({ ctm, st: { ...st } }); break;
      case 'Q': { const s = stack.pop(); if (s) { ctm = s.ctm; st = s.st; } break; }
      case 'cm': ctm = mul(args.map((x) => x.v), ctm); break;
      case 'BT': tm = tlm = [1, 0, 0, 1, 0, 0]; break;
      case 'Do': if (args[0]?.t === 'name' && isImage(a(0))) images.push({ k, ctm, s: ops[k].s, e: ops[k].e }); break;
      case 'Tf': st.fontName = a(0); st.size = a(1); st.font = getFont(a(0)); break;
      case 'Tc': st.tc = a(0); break;
      case 'Tw': st.tw = a(0); break;
      case 'Tz': st.th = a(0) / 100; break;
      case 'TL': st.tl = a(0); break;
      case 'Ts': st.rise = a(0); break;
      case 'Td': newLine(a(0), a(1)); break;
      case 'TD': st.tl = -a(1); newLine(a(0), a(1)); break;
      case 'Tm': tm = tlm = args.map((x) => x.v); break;
      case 'T*': newLine(0, -st.tl); break;
      case "'": case '"': case 'Tj': case 'TJ': {
        if (op === "'" || op === '"') {
          if (op === '"') { st.tw = a(0); st.tc = a(1); }
          newLine(0, -st.tl);
        }
        const strArg = op === 'TJ' ? args[0] : args[args.length - 1];
        if (!strArg) break;
        const f = st.font;
        const startTm = tm;
        let adv = 0, text = '';
        if (op === 'TJ' && strArg.t === 'arr') {
          for (const it of strArg.items) {
            if (it.t === 'num') {
              const d = (-it.v / 1000) * st.size * st.th;
              adv += d; tm = mul([1, 0, 0, 1, d, 0], tm);
              if (it.v < -250) text += ' '; // big gap used as a word space
            } else if (it.t === 'str') { const r = showStr(op, it); if (r) { adv += r.adv; text += r.text; } }
          }
        } else if (strArg.t === 'str') { const r = showStr(op, strArg); if (r) { adv = r.adv; text = r.text; } }
        if (f) shows.push({ k, op, strArg, font: f, fontName: st.fontName, size: st.size, th: st.th, rise: st.rise, tc: st.tc, tw: st.tw, m: mul(startTm, ctm), tm: startTm, tlm, adv, text });
        break;
      }
      default: break;
    }
  }
  return { page, bytes, ops, shows, fonts, images };
}

// Joins commands that continue each other on one line, so the user edits whole lines.
function groupLines(shows) {
  const lines = [];
  for (const s of shows) {
    const prev = lines[lines.length - 1];
    if (prev) {
      const p = prev.parts[prev.parts.length - 1];
      const end = apply(p.m, p.adv, 0);
      const start = apply(s.m, 0, 0);
      const scale = Math.hypot(s.m[0], s.m[1]) * s.size || s.size;
      const sameDir = Math.abs(p.m[0] * s.m[1] - p.m[1] * s.m[0]) < 1e-3 * Math.abs(p.m[0] * s.m[0] + p.m[1] * s.m[1] || 1);
      // Distance along and across the line, in the line's own direction.
      const ux = p.m[0] / (Math.hypot(p.m[0], p.m[1]) || 1), uy = p.m[1] / (Math.hypot(p.m[0], p.m[1]) || 1);
      const dx = start[0] - end[0], dy = start[1] - end[1];
      const along = dx * ux + dy * uy, across = -dx * uy + dy * ux;
      if (s.fontName === p.fontName && s.size === p.size && sameDir && Math.abs(across) < scale * 0.2 && along > -scale * 0.3 && along < scale * 0.9) {
        const gap = along > scale * 0.15 && !prev.text.endsWith(' ') && !s.text.startsWith(' ') ? ' ' : '';
        prev.text += gap + s.text;
        prev.parts.push(s);
        continue;
      }
    }
    lines.push({ parts: [s], text: s.text });
  }
  return lines;
}

// Joins lines that form one paragraph: same font and size, same left edge, even spacing.
function groupBlocks(lines) {
  const blocks = [];
  for (const ln of lines) {
    const b = blocks[blocks.length - 1];
    const s0 = ln.parts[0];
    if (b) {
      const f0 = b.lines[0].parts[0];
      const prev = b.lines[b.lines.length - 1].parts[0];
      const inv = invert(f0.m);
      const [x, y] = apply(inv, ...apply(s0.m, 0, 0));
      const [, py] = apply(inv, ...apply(prev.m, 0, 0));
      const step = py - y;
      const same = s0.fontName === f0.fontName && s0.size === f0.size && Math.abs(s0.m[0] - f0.m[0]) + Math.abs(s0.m[1] - f0.m[1]) + Math.abs(s0.m[2] - f0.m[2]) + Math.abs(s0.m[3] - f0.m[3]) < 1e-3;
      const lead = b.lead ?? step;
      if (same && Math.abs(x) < f0.size * 1.6 && step > f0.size * 0.9 && step < f0.size * 2.2 && Math.abs(step - lead) < f0.size * 0.15) {
        b.lines.push(ln);
        b.lead = lead;
        continue;
      }
    }
    blocks.push({ lines: [ln], lead: null });
  }
  for (const b of blocks) {
    b.text = b.lines.map((l) => l.text.trim()).reduce((acc, t) => (!acc ? t : acc.endsWith('-') ? acc.slice(0, -1) + t : acc + ' ' + t), '');
  }
  return blocks;
}

function lineWidth(ln) {
  const first = ln.parts[0], last = ln.parts[ln.parts.length - 1];
  return apply(invert(first.m), ...apply(last.m, last.adv, 0))[0];
}

function pageBlocks(pdf, pageIndex) {
  const a = analyse(pdf, pageIndex);
  const blocks = groupBlocks(groupLines(a.shows).filter((l) => l.text.trim()));
  return { ...a, blocks };
}

// ---------- public API ----------

// Lists the editable text blocks (paragraphs or single lines) of a page.
// Corners are in PDF user space.
export async function readLines(bytes, pageIndex) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const { blocks } = pageBlocks(pdf, pageIndex);
  return blocks.map((b, id) => {
    const first = b.lines[0].parts[0];
    const f = first.font;
    const inv = invert(first.m);
    const lo = -0.22 * first.size + first.rise, hi = 0.82 * first.size + first.rise;
    let x0 = 0, x1 = 0, y0 = lo, y1 = hi;
    for (const ln of b.lines) {
      const p = ln.parts[0];
      const [sx, sy] = apply(inv, ...apply(p.m, 0, 0));
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx + lineWidth(ln));
      y0 = Math.min(y0, sy + lo); y1 = Math.max(y1, sy + hi);
    }
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => apply(first.m, x, y));
    return {
      id, text: b.text.replace(/�/g, '?'), corners, lines: b.lines.length,
      size: first.size * Math.hypot(first.m[2], first.m[3]),
      editable: b.lines.every((l) => l.parts.every((p) => p.font.editable)) && !b.text.includes('�'),
      font: f.base, bold: f.bold, italic: f.italic,
    };
  });
}

function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-9;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

const hex = (codes, n) => '<' + codes.map((c) => c.toString(16).padStart(n * 2, '0')).join('') + '>';
const STD = (f) => {
  const fam = f.mono ? 'Courier' : f.serif ? 'Times' : 'Helvetica';
  const key = fam + (f.bold ? 'B' : '') + (f.italic ? 'I' : '');
  return {
    Helvetica: StandardFonts.Helvetica, HelveticaB: StandardFonts.HelveticaBold, HelveticaI: StandardFonts.HelveticaOblique, HelveticaBI: StandardFonts.HelveticaBoldOblique,
    Times: StandardFonts.TimesRoman, TimesB: StandardFonts.TimesRomanBold, TimesI: StandardFonts.TimesRomanItalic, TimesBI: StandardFonts.TimesRomanBoldItalic,
    Courier: StandardFonts.Courier, CourierB: StandardFonts.CourierBold, CourierI: StandardFonts.CourierOblique, CourierBI: StandardFonts.CourierBoldOblique,
  }[key];
};
const SPACE_GAP = 280; // thousandths of the font size, used when a font has no space glyph
const stdSafe = (t) => t.replace(/[^\x20-\x7E\xA0-\xFF€‘-”–—•]/g, '?');

// Replaces a block's text inside the page and returns the new PDF bytes. Text wraps
// to the block's width and line spacing; extra lines are added below, unused ones emptied.
// When the original font lacks letters and `allowSimilar` is set, the closest standard
// font is used for the block (still real text in the page).
export async function replaceLine(bytes, pageIndex, blockId, newText, allowSimilar = false) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const a = pageBlocks(pdf, pageIndex);
  const { page, bytes: content, blocks } = a;
  const block = blocks[blockId];
  if (!block) throw new Error('That text could not be found.');
  const first = block.lines[0].parts[0];
  const f = first.font;
  const size = first.size, th = first.th;
  const allTJ = block.lines.every((l) => l.parts[0].op === 'Tj' || l.parts[0].op === 'TJ');
  const missing = [...new Set([...newText.replace(/\n/g, '')].filter((ch) => !f.fromUni.has(ch) && !(ch === ' ' && allTJ)))];
  if (missing.length && !allowSimilar) return { missing };
  const enc = new TextEncoder();

  // How a piece of text is shown: with the PDF's own font, or the stand-in.
  let std = null, stdKey = null;
  if (missing.length) {
    std = await pdf.embedFont(STD(f));
    const res = pageResources(page);
    let fd = res.lookup(PDFName.of('Font'));
    if (!(fd instanceof PDFDict)) { fd = pdf.context.obj({}); res.set(PDFName.of('Font'), fd); }
    stdKey = 'MPF';
    for (let i = 1; fd.has(PDFName.of(stdKey)); i++) stdKey = 'MPF' + i;
    fd.set(PDFName.of(stdKey), std.ref);
  }
  const origName = '/' + first.fontName.replace(/[^A-Za-z0-9_.+-]/g, (c) => '#' + c.charCodeAt(0).toString(16).padStart(2, '0'));
  const widthOf = (t) => {
    if (std) return std.widthOfTextAtSize(stdSafe(t), size) * th;
    let w = 0;
    for (const ch of t) {
      if (f.fromUni.has(ch)) { const c = f.fromUni.get(ch); w += (f.width(c) / 1000) * size + first.tc + (f.bytes === 1 && c === 32 ? first.tw : 0); }
      else w += (SPACE_GAP / 1000) * size;
    }
    return w * th;
  };
  const showOp = (t, op = 'TJ') => {
    if (std) return `${stdKey === null ? '' : `/${stdKey} ${size} Tf `}${std.encodeText(stdSafe(t)).toString()} ${op === "'" ? "'" : 'Tj'} ${origName} ${size} Tf`;
    if (op === "'") return `${hex([...t].map((ch) => f.fromUni.get(ch)), f.bytes)} '`;
    const items = [];
    let run = [];
    for (const ch of t) {
      if (f.fromUni.has(ch)) run.push(f.fromUni.get(ch));
      else { if (run.length) items.push(hex(run, f.bytes)); run = []; items.push('-' + SPACE_GAP); }
    }
    if (run.length) items.push(hex(run, f.bytes));
    return `[${items.join(' ')}] TJ`;
  };

  // Wrap to the widest original line (single lines only break where the user typed a new line).
  const maxW = Math.max(...block.lines.map(lineWidth)) * 1.02;
  const out = [];
  for (const para of newText.split('\n')) {
    if (block.lines.length === 1) { out.push(para); continue; }
    let cur = '';
    for (const word of para.split(/ +/)) {
      const tryLine = cur ? cur + ' ' + word : word;
      if (cur && widthOf(tryLine) > maxW) { out.push(cur); cur = word; } else cur = tryLine;
    }
    out.push(cur);
  }
  const lead = block.lead ?? size * 1.2;

  const edits = [];
  const opEnd = (p) => findOpEnd(content, p.strArg.e, p.op);
  block.lines.forEach((ln, i) => {
    ln.parts.forEach((p, j) => {
      const text = j === 0 && i < out.length ? out[i] : null;
      if (text === null) { edits.push({ s: p.strArg.s, e: p.strArg.e, text: p.op === 'TJ' ? '[]' : '<>' }); return; }
      if (p.op === 'Tj' || p.op === 'TJ') edits.push({ s: p.strArg.s, e: opEnd(p), text: showOp(text) });
      else if (p.op === "'") edits.push({ s: p.strArg.s, e: opEnd(p), text: showOp(text, "'") });
      else { // " keeps its spacing numbers
        const s0 = findPrevNumbersStart(content, p.strArg.s, 2);
        edits.push({ s: s0, e: opEnd(p), text: `${td.decode(content.subarray(s0, p.strArg.s))}${showOp(text, "'").replace(/ '( |$)/, ' "$1')}` });
      }
    });
  });
  if (out.length > block.lines.length) {
    // New lines go below the last one, then the line position is put back for the text after it.
    const lastLine = block.lines[block.lines.length - 1];
    const lp = lastLine.parts[0], end = lastLine.parts[lastLine.parts.length - 1];
    const fmt = (m) => m.map((v) => +v.toFixed(4)).join(' ');
    let extra = '';
    for (let k = block.lines.length; k < out.length; k++) {
      extra += `\n${fmt(mul([1, 0, 0, 1, 0, -lead * (k - block.lines.length + 1)], lp.tm))} Tm ${showOp(out[k])}`;
    }
    extra += `\n${fmt(end.tlm)} Tm\n`;
    const at = opEnd(end);
    edits.push({ s: at, e: at, text: extra });
  }
  // Reflow: when the paragraph gains or loses lines, the text below it (in the same column) moves
  // down or up by the same amount, so nothing overlaps. Each moved command gets an exact position.
  const delta = out.length - block.lines.length;
  let moved = 0, offPage = false;
  if (delta !== 0) {
    const upright = Math.abs(first.m[1]) < 1e-6 && Math.abs(first.m[2]) < 1e-6 && first.m[3] > 0;
    const inBlock = new Set(block.lines.flatMap((l) => l.parts));
    if (upright) {
      const [vx0, vy0] = apply(first.m, 0, 0), [vx1, vy1] = apply(first.m, 0, -lead * delta);
      const vx = vx1 - vx0, vy = vy1 - vy0;
      let bx0 = Infinity, bx1 = -Infinity, bottom = Infinity;
      for (const ln of block.lines) {
        const p = ln.parts[0];
        const [x, y] = apply(p.m, 0, 0);
        bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, apply(p.m, lineWidth(ln), 0)[0]); bottom = Math.min(bottom, y);
      }
      const pageSize = first.size * first.m[3];
      const box = page.getMediaBox();
      const btOf = []; let bt = 0;
      for (const [k, o] of a.ops.entries()) { if (o.op === 'BT') bt++; btOf[k] = bt; }
      const below = (p) => {
        const [x, y] = apply(p.m, 0, 0), x2 = apply(p.m, p.adv, 0)[0];
        return y < bottom - pageSize * 0.5 && x2 > bx0 - 2 && x < bx1 + 2;
      };
      const targets = a.shows.filter((p) => !inBlock.has(p) && below(p));
      if (targets.length) {
        const groups = new Set(targets.map((p) => btOf[p.k]));
        const firstK = {};
        for (const p of targets) firstK[btOf[p.k]] = Math.min(firstK[btOf[p.k]] ?? Infinity, p.k);
        const touched = a.shows.filter((p) => !inBlock.has(p) && groups.has(btOf[p.k]) && p.k >= firstK[btOf[p.k]]);
        if (touched.every((p) => p.op === 'Tj' || p.op === 'TJ')) {
          const fmt = (m) => m.map((v) => +v.toFixed(4)).join(' ');
          const tset = new Set(targets);
          for (const p of touched) {
            let tmNew = p.tm;
            if (tset.has(p)) {
              const ctm = mul(invert(p.tm), p.m);
              tmNew = mul(mul(p.m, [1, 0, 0, 1, vx, vy]), invert(ctm));
              if (apply(p.m, 0, 0)[1] + vy < box.y) offPage = true;
              moved++;
            }
            edits.push({ s: p.strArg.s, e: p.strArg.s, text: `${fmt(tmNew)} Tm ` });
          }
        }
      }
    }
  }
  edits.sort((x, y) => x.s - y.s || x.e - y.e);
  const pieces = [];
  let pos = 0;
  for (const ed of edits) { pieces.push(content.subarray(pos, ed.s), enc.encode(ed.text)); pos = ed.e; }
  pieces.push(content.subarray(pos));
  const outBytes = new Uint8Array(pieces.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of pieces) { outBytes.set(x, o); o += x.length; }
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(outBytes)));
  return { bytes: await pdf.save({ useObjectStreams: false }), similar: !!std, missing: std ? missing : [], grew: out.length > block.lines.length, moved, offPage, reflowed: moved > 0 };
}

function findPrevNumbersStart(b, from, count) {
  let i = from - 1;
  for (let c = 0; c < count; c++) {
    while (i >= 0 && WS.has(b[i])) i--;
    while (i >= 0 && !WS.has(b[i])) i--;
  }
  return i + 1;
}
function findOpEnd(b, from, op) {
  let i = from;
  while (i < b.length && WS.has(b[i])) i++;
  return i + op.length;
}

// ---------- the page's own pictures ----------

// Lists pictures drawn on a page, as boxes in PDF user space: { id, x, y, w, h }.
// Pictures that fill most of the page (a scanned page) are left out.
export async function readImages(bytes, pageIndex) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const { images, page } = analyse(pdf, pageIndex);
  const box = page.getMediaBox();
  return images.map((im, id) => ({ id, ...bbox(im.ctm) })).filter((r) => r.w * r.h < box.width * box.height * 0.85 && r.w > 2 && r.h > 2);
}
function bbox(m) {
  const pts = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => apply(m, x, y));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
// Moves or resizes one of the page's pictures to a new box (PDF user space). The picture itself is untouched.
export async function placeImage(bytes, pageIndex, imageId, to) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const { images, page, bytes: content } = analyse(pdf, pageIndex);
  const im = images[imageId];
  if (!im) throw new Error('That picture could not be found.');
  const from = bbox(im.ctm);
  // Page-space change A (old box to new box); the command needs C·A·C⁻¹ in front of the current matrix.
  const A = mul(mul([1, 0, 0, 1, -from.x, -from.y], [to.w / from.w, 0, 0, to.h / from.h, 0, 0]), [1, 0, 0, 1, to.x, to.y]);
  const X = mul(mul(im.ctm, A), invert(im.ctm));
  const fmt = (m) => m.map((v) => +v.toFixed(5)).join(' ');
  const enc = new TextEncoder();
  const pre = enc.encode(`q ${fmt(X)} cm `), post = enc.encode(' Q');
  const outBytes = new Uint8Array(content.length + pre.length + post.length);
  outBytes.set(content.subarray(0, im.s), 0);
  outBytes.set(pre, im.s);
  outBytes.set(content.subarray(im.s, im.e), im.s + pre.length);
  outBytes.set(post, im.e + pre.length);
  outBytes.set(content.subarray(im.e), im.e + pre.length + post.length);
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(outBytes)));
  return pdf.save({ useObjectStreams: false });
}
