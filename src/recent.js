// Recently opened and saved files, kept only on this device (IndexedDB) so they can be reopened from home.
const DB = 'magicpdf', STORE = 'recent';
const MAX_FILES = 8, MAX_BYTES = 25 * 1024 * 1024;

let dbp;
function db() {
  return (dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'name' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = t.onabort = () => reject(t.error);
  });
}

// Every call is best-effort: private browsing or a full phone must never block opening or saving.
export async function listRecent() {
  try { return (await tx('readonly', (s) => s.getAll())).sort((a, b) => b.time - a.time); } catch { return []; }
}
export async function addRecent({ name, bytes, thumb = '', pages = 0 }) {
  if (bytes.length > MAX_BYTES) return;
  try {
    // A copy: pdf.js may take over the original buffer.
    await tx('readwrite', (s) => s.put({ name, bytes: bytes.slice(), thumb, pages, size: bytes.length, time: Date.now() }));
    for (const old of (await listRecent()).slice(MAX_FILES)) await removeRecent(old.name);
  } catch (e) { console.warn('recent', e); }
}
export async function removeRecent(name) {
  try { await tx('readwrite', (s) => s.delete(name)); } catch (e) { console.warn('recent', e); }
}
export async function clearRecent() {
  try { await tx('readwrite', (s) => s.clear()); } catch (e) { console.warn('recent', e); }
}
