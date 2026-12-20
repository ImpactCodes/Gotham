// Lädt das Objekterkennungsmodell YOLOX-S samt Lizenz nach public/models. Aufruf: node scripts/fetch-model.mjs
// Größe und SHA-256 sind fest eingetragen; eine abweichende Datei wird verworfen, nie übernommen.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const DIR = new URL('../public/models/', import.meta.url);

/**
 * Die offizielle Datei schreibt 640x640 nur in den deklarierten Maßen fest, der Graph selbst ist rein faltend.
 * Drei Maßangaben (dim_value, 3 Byte) werden durch gleich lange symbolische Namen (dim_param) ersetzt; Gewichte
 * und Operatoren bleiben unverändert. Die für 640x640 vorberechneten Zwischenmaße (value_info) werden entwertet, weil
 * die Laufzeit sonst Puffer danach plant. Erst dadurch ist die Analyseauflösung einstellbar.
 */
const DYNAMIC_SIZE = [
  // Eingabe [1, 3, 640, 640] -> [1, 3, h, w]
  ['0a0208010a0208030a030880050a03088005', '0a0208010a0208030a031201680a03120177'],
  // Ausgabe [1, 8400, 85] -> [1, n, 85]; direkt dahinter beginnen die Zwischenmaße
  ['0a0208010a0308d0410a020855', '0a0208010a0312016e0a020855'],
];

const VALUE_INFO = 0x6a; // GraphProto-Feld 13
const RESERVED = 0x1a; // Feld 3, in ONNX reserviert: wird beim Lesen übersprungen

function makeSizeDynamic(bytes) {
  const out = Buffer.from(bytes);
  let end = 0;
  for (const [from, to] of DYNAMIC_SIZE) {
    const pattern = Buffer.from(from, 'hex');
    const at = out.indexOf(pattern);
    if (at < 0 || out.indexOf(pattern, at + 1) >= 0) throw new Error('Maßangaben im Modell nicht eindeutig gefunden');
    Buffer.from(to, 'hex').copy(out, at);
    end = at + pattern.length;
  }
  let entries = 0;
  while (out[end] === VALUE_INFO && out[end + 1] < 0x80) {
    out[end] = RESERVED;
    end += 2 + out[end + 1];
    entries++;
  }
  if (!entries) throw new Error('Zwischenmaße im Modell nicht gefunden');
  return out;
}

const FILES = [
  {
    name: 'yolox_s.onnx',
    url: 'https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.onnx',
    size: 35_858_002,
    sha256: 'c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063',
    convert: makeSizeDynamic,
    convertedSha256: '7114f38d2ea73775ea8f524480bf5e4e43164b040fbb9f8614a7dc85bfffd443',
  },
  {
    name: 'LICENSE-YOLOX.txt',
    url: 'https://raw.githubusercontent.com/Megvii-BaseDetection/YOLOX/main/LICENSE',
    size: 11_371,
    sha256: '0ec3668d3274bcf29e8a29e9576d5a2cd96fc78d3c5bec4387355a796e5d9088',
  },
];

const NOTICE = `yolox_s.onnx: YOLOX-S, trainiert auf COCO.
Copyright (c) 2021-2022 Megvii Inc. All rights reserved. Apache License 2.0, siehe LICENSE-YOLOX.txt
Quelle: https://github.com/Megvii-BaseDetection/YOLOX, Release 0.1.1rc0

Änderung gegenüber dem Original: Die deklarierten Maße von Eingabe (Höhe, Breite) und Ausgabe (Anzahl) sind
symbolisch statt fest 640 und 8400, vorberechnete Zwischenmaße sind entfernt. Gewichte und Operatoren sind unverändert (scripts/fetch-model.mjs).
`;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function ensure(file) {
  const target = new URL(file.name, DIR);
  const wanted = file.convertedSha256 ?? file.sha256;
  const existing = await readFile(target).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
  if (existing && sha256(existing) === wanted) return console.log(`${file.name}: vorhanden, Prüfsumme stimmt`);

  const res = await fetch(file.url, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`${file.name}: HTTP ${res.status} von ${file.url}`);
  let bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length !== file.size) throw new Error(`${file.name}: verworfen, ${bytes.length} statt ${file.size} Byte`);
  if (sha256(bytes) !== file.sha256) throw new Error(`${file.name}: verworfen, SHA-256 ${sha256(bytes)} statt ${file.sha256}`);
  if (file.convert) bytes = file.convert(bytes);
  if (sha256(bytes) !== wanted) throw new Error(`${file.name}: nach der Anpassung SHA-256 ${sha256(bytes)} statt ${wanted}`);

  const part = new URL(`${file.name}.part`, DIR);
  try {
    await writeFile(part, bytes);
    await rename(part, target);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
  console.log(`${file.name}: geladen, ${bytes.length} Byte, Prüfsumme stimmt`);
}

try {
  await mkdir(DIR, { recursive: true });
  for (const file of FILES) await ensure(file);
  await writeFile(new URL('NOTICE.txt', DIR), NOTICE);
} catch (e) {
  console.error(`Modell nicht bereitgestellt (${fileURLToPath(DIR)}):`, e.cause?.message ?? e.message);
  process.exitCode = 1;
}
