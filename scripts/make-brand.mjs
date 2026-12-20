// Erzeugt Logo-SVG/PNG und Windows-ICO aus der vermessenen Geometrie der Vorlage (assets/reference/logo-source.png).
import sharp from 'sharp';
import { mkdir, writeFile } from 'node:fs/promises';

const SHAPES = `<circle cx="1283.6" cy="650.6" r="70.4" fill="none" stroke="#fff" stroke-width="26.2"/><path fill="#fff" d="M1209.6 725.8 1283.6 758.2 1357.6 725.8 1370.2 749.6 1283.6 787.2 1197 749.6Z"/>`;
const BOX = { x: 1197, y: 567, w: 173.2, h: 220.2 };
const symbol = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${BOX.x} ${BOX.y} ${BOX.w} ${BOX.h}">${SHAPES}</svg>`;
/** quadratisches Icon: weißes Symbol auf Schwarz; kleine Größen füllen die Fläche stärker */
const icon = (size) => {
  const fill = size <= 24 ? 0.86 : size <= 48 ? 0.78 : 0.68;
  const side = BOX.h / fill, cx = BOX.x + BOX.w / 2, cy = BOX.y + BOX.h / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${cx - side / 2} ${cy - side / 2} ${side} ${side}"><rect x="${cx - side / 2}" y="${cy - side / 2}" width="${side}" height="${side}" fill="#000"/>${SHAPES}</svg>`;
};
const png = (svg, w, h) => sharp(Buffer.from(svg), { density: 600 }).resize(w, h).png({ compressionLevel: 9 }).toBuffer();

await mkdir('public/brand', { recursive: true }); await mkdir('src-tauri/icons', { recursive: true });
await writeFile('public/brand/symbol.svg', symbol);
await writeFile('public/brand/symbol.png', await png(symbol, 787, 1000));

const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = await Promise.all(sizes.map((s) => png(icon(s), s, s)));
const header = Buffer.alloc(6 + 16 * sizes.length); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
images.forEach((b, i) => { const o = 6 + 16 * i, s = sizes[i]; header[o] = s % 256; header[o + 1] = s % 256; header.writeUInt16LE(1, o + 4); header.writeUInt16LE(32, o + 6); header.writeUInt32LE(b.length, o + 8); header.writeUInt32LE(offset, o + 12); offset += b.length; });
await writeFile('src-tauri/icons/icon.ico', Buffer.concat([header, ...images]));
for (const [f, s] of [['32x32.png', 32], ['128x128.png', 128], ['128x128@2x.png', 256], ['icon.png', 512]]) await writeFile(`src-tauri/icons/${f}`, await png(icon(s), s, s));
await writeFile('public/favicon.png', await png(icon(64), 64, 64));

// Vergleich mit der Vorlage
const render = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="240" viewBox="1184 557 200 240"><rect x="1184" y="557" width="200" height="240"/>${SHAPES}</svg>`)).removeAlpha().greyscale().raw().toBuffer();
const src = await sharp('assets/reference/logo-source.png').extract({ left: 1184, top: 557, width: 200, height: 240 }).removeAlpha().greyscale().raw().toBuffer();
let diff = 0, big = 0; for (let i = 0; i < src.length; i++) { const d = Math.abs(src[i] - render[i]); diff += d; if (d > 128) big++; }
console.log('mittlere Abweichung', (diff / src.length).toFixed(2), '/255, Pixel >50 %:', big, 'von', src.length);
await writeFile(process.argv[2] ?? 'brand-check.png', await sharp({ create: { width: 900, height: 300, channels: 3, background: '#2a4a6a' } }).composite([{ input: await png(symbol, 189, 240), left: 20, top: 30 }, { input: images[6], left: 230, top: 20 }, { input: images[4], left: 520, top: 20 }, { input: images[3], left: 600, top: 20 }, { input: images[2], left: 670, top: 20 }, { input: images[1], left: 720, top: 20 }, { input: images[0], left: 760, top: 20 }]).png().toBuffer());
