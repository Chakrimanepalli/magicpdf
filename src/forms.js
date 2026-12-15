// Fills a PDF's own form boxes (text, tick boxes, choices) with pdf-lib, in place.
import { PDFDocument, PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFName } from 'pdf-lib';

const safe = (t) => String(t).replace(/[^\n\x20-\x7E\xA0-\xFF]/g, '?');

// The boxes on one page: { name, kind, value, options, onValue, rect:[x1,y1,x2,y2], multiline }.
export async function readFields(bytes, pageIndex) {
  let pdf;
  try { pdf = await PDFDocument.load(bytes, { updateMetadata: false }); } catch { return []; }
  const form = pdf.getForm();
  const page = pdf.getPage(pageIndex);
  const annots = page.node.Annots();
  const onPage = new Set();
  if (annots) for (let i = 0; i < annots.size(); i++) onPage.add(annots.lookup(i));
  const out = [];
  for (const field of form.getFields()) {
    let kind = null, value = null, options = null;
    if (field instanceof PDFTextField) { kind = 'text'; value = field.getText() || ''; }
    else if (field instanceof PDFCheckBox) { kind = 'check'; value = field.isChecked(); }
    else if (field instanceof PDFRadioGroup) { kind = 'radio'; value = field.getSelected(); options = field.getOptions(); }
    else if (field instanceof PDFDropdown || field instanceof PDFOptionList) { kind = 'choice'; value = (field.getSelected() || [])[0] || ''; options = field.getOptions(); }
    if (!kind || field.isReadOnly()) continue;
    field.acroField.getWidgets().forEach((w, wi) => {
      if (!onPage.has(w.dict)) return;
      const r = w.getRectangle();
      out.push({
        name: field.getName(), kind, value, options,
        onValue: kind === 'radio' ? (options ? options[wi] : null) : null,
        multiline: kind === 'text' && field.isMultiline(),
        rect: [r.x, r.y, r.x + r.width, r.y + r.height],
      });
    });
  }
  return out;
}

// Sets one box and returns the new PDF bytes, with the box redrawn.
export async function setField(bytes, name, value) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const form = pdf.getForm();
  const field = form.getField(name);
  if (field instanceof PDFTextField) {
    const max = field.getMaxLength();
    field.setText(safe(max ? String(value).slice(0, max) : value));
  } else if (field instanceof PDFCheckBox) value ? field.check() : field.uncheck();
  else if (field instanceof PDFRadioGroup) field.select(value);
  else if (field instanceof PDFDropdown || field instanceof PDFOptionList) field.select(value);
  // Viewers should use the new looks we just drew.
  pdf.catalog.lookup(PDFName.of('AcroForm'))?.set(PDFName.of('NeedAppearances'), pdf.context.obj(false));
  form.updateFieldAppearances();
  return pdf.save({ useObjectStreams: false });
}
