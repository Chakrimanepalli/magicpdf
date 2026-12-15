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
