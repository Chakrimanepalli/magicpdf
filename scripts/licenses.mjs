// Writes public/licenses.txt: every open-source part bundled in MagicPDF, with its licence notice.
import fs from 'fs';
import { execSync } from 'child_process';

const NM = 'node_modules';
let listed;
try { listed = execSync('npm ls --omit=dev --all --parseable', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { listed = e.stdout || ''; }
const deps = new Set(listed
  .split(/\r?\n/).map((l) => l.trim().replace(/\\/g, '/')) // Windows paths use backslashes
  .filter((l) => l.includes('/node_modules/')) // skips the app's own folder
  .map((l) => l.split('/node_modules/').pop()));
deps.add('@capacitor/android'); // native part of the Android app
const MIT = (who) => `MIT License

Copyright (c) ${who}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.`;
let apache = '';
const parts = [];
for (const name of [...deps].sort()) {
  const dir = `${NM}/${name}`;
  const pkg = JSON.parse(fs.readFileSync(`${dir}/package.json`, 'utf8'));
  const lic = typeof pkg.license === 'string' ? pkg.license : (pkg.licenses || []).map((l) => l.type).join(' / ');
  const files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|copyrightnotice)/i.test(f)).sort();
  let text = files.filter((f) => !/notice/i.test(f) || /copyright/i.test(f)).map((f) => fs.readFileSync(`${dir}/${f}`, 'utf8').trim()).join('\n\n');
  const notice = files.filter((f) => /^notice/i.test(f)).map((f) => fs.readFileSync(`${dir}/${f}`, 'utf8').trim()).join('\n\n');
  const owners = { 'pdfjs-dist': 'Mozilla Foundation and the pdf.js contributors' };
  const who = owners[name] || ((typeof pkg.author === 'string' ? pkg.author : pkg.author?.name) || `the ${name} authors`).replace(/\s*<[^>]*>/, '');
  if (/Apache License\s+Version 2\.0/.test(text)) {
    if (!apache) apache = text.slice(text.indexOf('Apache License')).trim();
    const head = text.slice(0, text.indexOf('Apache License')).trim() || `Copyright ${who}`;
    text = (head ? head + '\n\n' : '') + 'Licensed under the Apache License 2.0 (full text at the end of this page).';
  }
  if (!text) {
    text = /MIT/.test(lic) ? MIT(who) : `Licence: ${lic}. Copyright ${who}.`;
  }
  const home = (pkg.homepage || pkg.repository?.url || pkg.repository || '').toString().replace(/^git\+/, '');
  parts.push(`${name} ${pkg.version}\n${home}\nLicence: ${lic}\n\n${text}${notice ? '\n\n' + notice : ''}`);
}
const extra = fs.readdirSync('scripts/notices').sort().map((f) => fs.readFileSync(`scripts/notices/${f}`, 'utf8').trim());
const line = '\n\n' + '-'.repeat(36) + '\n\n';
const out = `MagicPDF uses these open-source parts. Thank you to everyone who made them.
${line}${parts.join(line)}${line}PARTS BUILT INTO THE OCR AND PASSWORD ENGINES AND THE ANDROID APP${line}${extra.join(line)}${line}APACHE LICENSE 2.0 (FULL TEXT)\n\n${apache}\n`;
fs.writeFileSync('public/licenses.txt', out);
console.log('licenses.txt', parts.length, 'packages +', extra.length, 'notices,', out.length, 'chars');
