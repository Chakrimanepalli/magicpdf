// Native (Capacitor) vs web helpers: picking files, camera, saving and sharing.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export const isNative = Capacitor.isNativePlatform();

export function pickFiles({ accept, multiple = false, capture } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept || '*/*';
    input.multiple = multiple;
    if (capture) input.setAttribute('capture', capture);
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', () => {
      const files = Array.from(input.files || []);
      input.remove();
      resolve(files);
    });
    input.click();
  });
}

export async function fileToBytes(file) {
  return new Uint8Array(await file.arrayBuffer());
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// Returns a data URL of a photo, or null if cancelled.
export async function takePhoto(fromGallery = false) {
  if (isNative) {
    try {
      const photo = await Camera.getPhoto({
        source: fromGallery ? CameraSource.Photos : CameraSource.Camera,
        resultType: CameraResultType.DataUrl,
        quality: 90,
        width: 2400,
        correctOrientation: true,
      });
      return photo.dataUrl;
    } catch (e) {
      return null; // user cancelled
    }
  }
  const files = await pickFiles({ accept: 'image/*', capture: fromGallery ? undefined : 'environment' });
  return files[0] ? fileToDataUrl(files[0]) : null;
}

export async function pickImagesAsDataUrls() {
  if (isNative) {
    try {
      const res = await Camera.pickImages({ quality: 90, width: 2400 });
      const out = [];
      for (const p of res.photos) {
        const blob = await (await fetch(p.webPath)).blob();
        out.push(await fileToDataUrl(blob));
      }
      return out;
    } catch (e) {
      return [];
    }
  }
  const files = await pickFiles({ accept: 'image/*', multiple: true });
  return Promise.all(files.map(fileToDataUrl));
}

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

// Saves files. On the phone: keeps copies in Documents/MagicPDF when allowed and
// opens the share sheet so they can go to Files, Drive, WhatsApp and so on.
export async function saveFiles(files, dialogTitle = 'Save or share') {
  if (!isNative) {
    for (const f of files) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([f.bytes], { type: f.mime }));
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      if (files.length > 1) await new Promise((r) => setTimeout(r, 250));
    }
    return files.length === 1 ? 'Downloaded ' + files[0].name : `Downloaded ${files.length} files`;
  }
  let saved = 0;
  const uris = [];
  for (const f of files) {
    const data = bytesToBase64(f.bytes);
    try {
      await Filesystem.writeFile({ path: 'MagicPDF/' + f.name, data, directory: Directory.Documents, recursive: true });
      saved++;
    } catch (e) { /* not allowed on this phone; sharing still works */ }
    uris.push((await Filesystem.writeFile({ path: f.name, data, directory: Directory.Cache })).uri);
  }
  try {
    await Share.share({ title: files[0].name, files: uris, dialogTitle });
  } catch (e) { /* share sheet closed */ }
  if (!saved) return 'Ready to share';
  return files.length === 1 ? 'Saved to Documents/MagicPDF/' + files[0].name : `Saved ${saved} files to Documents/MagicPDF`;
}

export function savePdf(bytes, name) {
  const fileName = name.toLowerCase().endsWith('.pdf') ? name : name + '.pdf';
  return saveFiles([{ bytes, name: fileName, mime: 'application/pdf' }], 'Save or share PDF');
}

// PDFs tapped or shared in other apps arrive through the OpenedFile native plugin.
const OpenedFile = registerPlugin('OpenedFile');
export function listenForOpenedFiles(onFile) {
  if (!isNative) return;
  const check = async () => {
    try {
      const r = await OpenedFile.take();
      if (!r || !r.path) return;
      const res = await fetch(Capacitor.convertFileSrc(r.path));
      onFile(new Uint8Array(await res.arrayBuffer()), r.name || 'document.pdf');
    } catch (e) { console.error(e); }
  };
  OpenedFile.addListener('fileOpened', check);
  check();
}
