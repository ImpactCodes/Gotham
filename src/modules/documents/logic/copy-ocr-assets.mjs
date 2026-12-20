// Kopiert die Dateien für die lokale Texterkennung und das Lesen von PDF aus node_modules nach public/ocr. Lädt nichts aus dem Netz.
// Aufruf: node src/modules/documents/logic/copy-ocr-assets.mjs
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const modules = join(root, 'node_modules'), target = join(root, 'public', 'ocr');

const dir = async (from, to, keep = () => true) => (await readdir(join(modules, from))).filter(keep).map((f) => [`${from}/${f}`, `${to}/${f}`]);

const files = [
  // SIMD + LSTM genügt: WebView2 kann SIMD auf jedem x64-Prozessor ab SSE4.1
  ['tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ['tesseract.js-core/tesseract-core-simd-lstm.js', 'tesseract-core-simd-lstm.js'],
  ['tesseract.js-core/tesseract-core-simd-lstm.wasm', 'tesseract-core-simd-lstm.wasm'],
  ['tesseract.js/LICENSE.md', 'LICENSE-tesseract.txt'],
  ['@tesseract.js-data/deu/4.0.0_best_int/deu.traineddata.gz', 'lang/deu.traineddata.gz'],
  ['@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'lang/eng.traineddata.gz'],
  // pdf.js: ostasiatische Zeichentabellen, Ersatz für nicht eingebettete Schriften, Decoder für Scans (JBIG2, JPEG 2000, Farbprofile)
  ...await dir('pdfjs-dist/cmaps', 'pdf/cmaps'),
  ...await dir('pdfjs-dist/standard_fonts', 'pdf/standard_fonts'),
  ...await dir('pdfjs-dist/wasm', 'pdf/wasm', (f) => /^(jbig2|openjpeg|qcms_bg)\.wasm$/.test(f) || (f.startsWith('LICENSE') && !f.includes('QUICKJS'))),
  ['pdfjs-dist/LICENSE', 'pdf/LICENSE'],
];

await rm(target, { recursive: true, force: true });
const sizes = {};
for (const [from, to] of files) {
  const out = join(target, to);
  await mkdir(dirname(out), { recursive: true });
  await copyFile(join(modules, from), out);
  sizes[to] = (await stat(out)).size;
}
const version = async (name) => JSON.parse(await readFile(join(modules, name, 'package.json'), 'utf8')).version;
const versions = {};
for (const name of ['tesseract.js', 'tesseract.js-core', '@tesseract.js-data/deu', '@tesseract.js-data/eng', 'pdfjs-dist']) versions[name] = await version(name);
await writeFile(join(target, 'manifest.json'), JSON.stringify({ versions, files: sizes }, null, 1));

const mb = (prefix) => (Object.entries(sizes).filter(([f]) => f.startsWith(prefix)).reduce((n, [, s]) => n + s, 0) / 1048576).toFixed(2);
console.log(`${files.length} Dateien, ${mb('')} MB gesamt, davon ${mb('pdf/')} MB für PDF`);
