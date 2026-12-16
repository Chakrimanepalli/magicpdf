// PDF to pictures and PDF to Word (.docx), done on the phone.
import { zipSync, strToU8 } from 'fflate';
import { pdfjsLib } from './pdfcore.js';

async function open(bytes) {
  return pdfjsLib.getDocument({ data: bytes.slice() }).promise;
}

export async function pdfToImages(bytes, name, onProgress) {
  const pdf = await open(bytes);
  const files = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress && onProgress(i, pdf.numPages);
    const p = await pdf.getPage(i);
    const vp = p.getViewport({ scale: 2 }); // about 144 dpi
    const c = document.createElement('canvas');
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await p.render({ canvasContext: ctx, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
    files.push({ bytes: new Uint8Array(await blob.arrayBuffer()), name: `${name}-page-${i}.jpg`, mime: 'image/jpeg' });
  }
  pdf.destroy();
  return files;
}

const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

// Text and paragraphs go across; the layout is simplified.
export async function pdfToDocx(bytes, name, onProgress) {
  const pdf = await open(bytes);
  const body = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress && onProgress(i, pdf.numPages);
    const p = await pdf.getPage(i);
    const tc = await p.getTextContent();
    const items = tc.items.filter((it) => it.str && it.str.trim() || it.hasEOL).map((it) => ({
      str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, size: Math.hypot(it.transform[2], it.transform[3]) || 10,
    })).filter((it) => it.str);
    // Lines, top to bottom.
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const ln = lines.find((l) => Math.abs(l.y - it.y) < Math.max(l.size, it.size) * 0.4);
      if (ln) { ln.items.push(it); ln.size = Math.max(ln.size, it.size); } else lines.push({ y: it.y, size: it.size, items: [it] });
    }
    lines.sort((a, b) => b.y - a.y);
    const sizes = lines.map((l) => l.size).sort((a, b) => a - b);
    const body0 = sizes[Math.floor(sizes.length / 2)] || 11;
    // Paragraphs: lines close together with the same size.
    let para = null;
    const paras = [];
    for (const l of lines) {
      l.items.sort((a, b) => a.x - b.x);
      let text = '';
      let end = null;
      for (const it of l.items) {
        if (end !== null && it.x - end > l.size * 0.2 && !text.endsWith(' ') && !it.str.startsWith(' ')) text += ' ';
        text += it.str; end = it.x + it.w;
      }
      text = text.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (para && Math.abs(para.size - l.size) < 0.5 && para.lastY - l.y < l.size * 1.7) {
        para.text += para.text.endsWith('-') ? text : ' ' + text;
        para.text = para.text.replace(/-(\S)$/, '$1');
        para.lastY = l.y;
      } else { para = { text, size: l.size, lastY: l.y }; paras.push(para); }
    }
    for (const pa of paras) {
      const sz = Math.round(Math.min(72, Math.max(7, pa.size)) * 2);
      const bold = pa.size > body0 * 1.25 ? '<w:b/>' : '';
      body.push(`<w:p><w:r><w:rPr>${bold}<w:sz w:val="${sz}"/></w:rPr><w:t xml:space="preserve">${esc(pa.text)}</w:t></w:r></w:p>`);
    }
    if (i < pdf.numPages) body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  }
  pdf.destroy();
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const files = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body>${body.join('') || '<w:p/>'}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`),
  };
  return { bytes: zipSync(files), name: name + '.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
}

// Text items on a page, grouped into lines from top to bottom.
async function pageLines(p) {
  const tc = await p.getTextContent();
  const items = tc.items.filter((it) => it.str && it.str.trim()).map((it) => ({
    str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, size: Math.hypot(it.transform[2], it.transform[3]) || 10,
  }));
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of items) {
    const ln = lines.find((l) => Math.abs(l.y - it.y) < Math.max(l.size, it.size) * 0.4);
    if (ln) { ln.items.push(it); ln.size = Math.max(ln.size, it.size); } else lines.push({ y: it.y, size: it.size, items: [it] });
  }
  lines.sort((a, b) => b.y - a.y);
  for (const l of lines) l.items.sort((a, b) => a.x - b.x);
  return lines;
}

const NUM = /^\(?-?[₹$€£]?\s?\d{1,3}(,\d{2,3})*(\.\d+)?\)?%?$|^-?\d+(\.\d+)?$/;
function cellValue(s) {
  const t = s.trim();
  if (NUM.test(t)) {
    const neg = /^\(.*\)$/.test(t) || t.startsWith('-');
    const n = parseFloat(t.replace(/[()₹$€£,%\s-]/g, ''));
    if (!isNaN(n)) return { n: (neg ? -n : n) / (t.endsWith('%') ? 100 : 1) };
  }
  return { s: t };
}
const colName = (i) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

// PDF to Excel: one sheet per page. Text that lines up in columns goes into separate cells.
export async function pdfToXlsx(bytes, name, onProgress) {
  const pdf = await open(bytes);
  const sheets = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress && onProgress(i, pdf.numPages);
    const lines = await pageLines(await pdf.getPage(i));
    // Split each line into cells wherever there is a wide gap.
    const rows = lines.map((l) => {
      const cells = [];
      for (const it of l.items) {
        const last = cells[cells.length - 1];
        if (last && it.x - last.end < l.size * 1.2) { last.text += (it.x - last.end > l.size * 0.15 ? ' ' : '') + it.str; last.end = it.x + it.w; }
        else cells.push({ x: it.x, end: it.x + it.w, text: it.str });
      }
      return cells;
    });
    // Columns shared across the page: join the side-to-side spans of cells from table-like lines
    // (2 or more cells), so left-, right- and centre-aligned cells of one column land together.
    const spans = rows.filter((c) => c.length > 1).flat().map((c) => [c.x, c.end]).sort((a, b) => a[0] - b[0]);
    const bands = [];
    for (const [a, b] of spans) { const last = bands[bands.length - 1]; if (last && a <= last[1] - 1) last[1] = Math.max(last[1], b); else bands.push([a, b]); }
    // Neighbouring bands that no line uses together are one column (e.g. a left-aligned header over right-aligned numbers).
    for (let j = 0; j + 1 < bands.length;) {
      const inA = (c) => c.end > bands[j][0] && c.x < bands[j][1], inB = (c) => c.end > bands[j + 1][0] && c.x < bands[j + 1][1];
      const clash = rows.some((cells) => cells.some(inA) && cells.some(inB));
      if (!clash && bands[j + 1][0] - bands[j][1] < 48) { bands[j][1] = bands[j + 1][1]; bands.splice(j + 1, 1); } else j++;
    }
    const bandOf = (c) => {
      const mid = (c.x + c.end) / 2;
      let best = 0, bestD = Infinity;
      bands.forEach(([a, b], j) => { const d = mid < a ? a - mid : mid > b ? mid - b : 0; if (d < bestD) { bestD = d; best = j; } });
      return best;
    };
    const grid = rows.map((cells) => {
      const r = [];
      for (const c of cells) {
        let k = cells.length > 1 && bands.length ? bandOf(c) : 0;
        while (r[k] !== undefined) k++;
        r[k] = c.text.replace(/\s+/g, ' ').trim();
      }
      return r;
    });
    sheets.push({ name: 'Page ' + i, grid });
  }
  pdf.destroy();
  const files = {};
  sheets.forEach((sh, si) => {
    const width = Math.max(1, ...sh.grid.map((r) => r.length));
    const colW = Array.from({ length: width }, (_, c) => Math.min(60, Math.max(8, ...sh.grid.map((r) => (r[c] || '').length + 2))));
    const rowsXml = sh.grid.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
      if (v === undefined || v === '') return '';
      const ref = colName(ci) + (ri + 1); const cv = cellValue(v);
      return cv.n !== undefined ? `<c r="${ref}"><v>${cv.n}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(cv.s)}</t></is></c>`;
    }).join('')}</row>`).join('');
    files[`xl/worksheets/sheet${si + 1}.xml`] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${colW.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rowsXml}</sheetData></worksheet>`);
  });
  const n = sheets.length;
  files['[Content_Types].xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
  files['_rels/.rels'] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  files['xl/workbook.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  files['xl/_rels/workbook.xml.rels'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  files['xl/styles.xml'] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>');
  return { bytes: zipSync(files), name: name + '.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

// PDF to PowerPoint: each page becomes a slide holding a sharp picture of it, so it looks the same.
export async function pdfToPptx(bytes, name, onProgress) {
  const pdf = await open(bytes);
  const EMU = 12700; // per point
  const files = {};
  let sw = 0, sh = 0;
  const slides = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress && onProgress(i, pdf.numPages);
    const p = await pdf.getPage(i);
    const base = p.getViewport({ scale: 1 });
    if (i === 1) { sw = Math.round(base.width * EMU); sh = Math.round(base.height * EMU); }
    const vp = p.getViewport({ scale: 2.2 });
    const c = document.createElement('canvas');
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await p.render({ canvasContext: ctx, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
    files[`ppt/media/image${i}.jpeg`] = new Uint8Array(await blob.arrayBuffer());
    // Fit the page inside the slide size of page 1, centred.
    const k = Math.min(sw / (base.width * EMU), sh / (base.height * EMU));
    const w = Math.round(base.width * EMU * k), hh = Math.round(base.height * EMU * k);
    slides.push({ x: Math.round((sw - w) / 2), y: Math.round((sh - hh) / 2), w, h: hh });
    c.width = c.height = 0;
  }
  pdf.destroy();
  const P = 'http://schemas.openxmlformats.org/presentationml/2006/main', A = 'http://schemas.openxmlformats.org/drawingml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const xml = (s) => strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + s);
  const emptyTree = `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`;
  slides.forEach((s, i) => {
    const n = i + 1;
    files[`ppt/slides/slide${n}.xml`] = xml(`<p:sld xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"><p:cSld><p:spTree>${emptyTree}<p:pic><p:nvPicPr><p:cNvPr id="2" name="Page ${n}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${s.x}" y="${s.y}"/><a:ext cx="${s.w}" cy="${s.h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
    files[`ppt/slides/_rels/slide${n}.xml.rels`] = xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${REL}/image" Target="../media/image${n}.jpeg"/></Relationships>`);
  });
  const N = slides.length;
  files['[Content_Types].xml'] = xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}</Types>`);
  files['_rels/.rels'] = xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`);
  files['ppt/presentation.xml'] = xml(`<p:presentation xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}" saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${sw}" cy="${sh}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
  files['ppt/_rels/presentation.xml.rels'] = xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="${REL}/theme" Target="theme/theme1.xml"/>${slides.map((_, i) => `<Relationship Id="rId${i + 3}" Type="${REL}/slide" Target="slides/slide${i + 1}.xml"/>`).join('')}</Relationships>`);
  files['ppt/slideMasters/slideMaster1.xml'] = xml(`<p:sldMaster xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${emptyTree}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`);
  files['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${REL}/theme" Target="../theme/theme1.xml"/></Relationships>`);
  files['ppt/slideLayouts/slideLayout1.xml'] = xml(`<p:sldLayout xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${emptyTree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
  files['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] = xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`);
  const clr = (n, v) => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`;
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const ln = '<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>';
  files['ppt/theme/theme1.xml'] = xml(`<a:theme xmlns:a="${A}" name="MagicPDF"><a:themeElements><a:clrScheme name="MagicPDF"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>${clr('dk2', '1F2937')}${clr('lt2', 'F3F4F6')}${clr('accent1', '7C3AED')}${clr('accent2', 'EC4899')}${clr('accent3', 'F59E0B')}${clr('accent4', '10B981')}${clr('accent5', '3B82F6')}${clr('accent6', 'EF4444')}${clr('hlink', '2563EB')}${clr('folHlink', '7C3AED')}</a:clrScheme><a:fontScheme name="MagicPDF"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="MagicPDF"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst><a:lnStyleLst>${ln}${ln}${ln}</a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`);
  return { bytes: zipSync(files, { level: 0 }), name: name + '.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', slides: N };
}
