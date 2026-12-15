// Native (Capacitor) vs web helpers: picking files, camera, saving and sharing.
import { Capacitor } from '@capacitor/core';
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

// Saves a PDF. On the phone: keeps a copy in Documents/MagicPDF when allowed
// and opens the share sheet so it can go to Files, Drive, WhatsApp and so on.
export async function savePdf(bytes, name) {
  const fileName = name.toLowerCase().endsWith('.pdf') ? name : name + '.pdf';
  if (!isNative) {
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    return 'Downloaded ' + fileName;
  }
  const data = bytesToBase64(bytes);
  let savedTo = null;
  try {
    await Filesystem.writeFile({ path: 'MagicPDF/' + fileName, data, directory: Directory.Documents, recursive: true });
    savedTo = 'Documents/MagicPDF/' + fileName;
  } catch (e) { /* not allowed on this phone; sharing still works */ }
  const cached = await Filesystem.writeFile({ path: fileName, data, directory: Directory.Cache });
  try {
    await Share.share({ title: fileName, files: [cached.uri], dialogTitle: 'Save or share PDF' });
  } catch (e) { /* share sheet closed */ }
  return savedTo ? 'Saved to ' + savedTo : 'Ready to share';
}
