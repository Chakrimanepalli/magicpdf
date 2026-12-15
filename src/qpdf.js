// Opening and adding PDF passwords with qpdf (compiled to WebAssembly, runs offline).
import createQpdf from '@neslinesli93/qpdf-wasm';
import wasmUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url';

async function runQpdf(input, args) {
  const errors = [];
  const q = await createQpdf({ locateFile: () => wasmUrl, print: () => {}, printErr: (t) => errors.push(t) });
  q.FS.writeFile('/in.pdf', input);
  let rc;
  try { rc = q.callMain([...args.map((a) => (a === '$in' ? '/in.pdf' : a === '$out' ? '/out.pdf' : a))]); }
  catch (e) { rc = 2; errors.push(String(e && e.message || e)); }
  // qpdf exit code 3 means it worked with warnings.
  if (rc !== 0 && rc !== 3) {
    const err = new Error(errors.join(' ') || 'qpdf failed');
    if (/invalid password/i.test(err.message)) err.name = 'PasswordException';
    throw err;
  }
  return q.FS.readFile('/out.pdf');
}

export function decryptPdf(bytes, password) {
  return runQpdf(bytes, ['--password=' + password, '--decrypt', '$in', '$out']);
}

// AES-256. The same password is used to open the file and to change it.
export function encryptPdf(bytes, password) {
  return runQpdf(bytes, ['--encrypt', password, password, '256', '--', '$in', '$out']);
}
