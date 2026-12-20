import { corrupt, DocumentError } from './errors';
import { MAX_IMAGE_PIXELS, MAX_OCR_PIXELS } from './limits';
import type { Extracted } from './plain';
import { cleanText } from './text';
import type { DocumentFormat, Recognize } from './types';

const IMAGE = { de: 'Das Bild', en: 'The image' };
/** Kleinere Bilder (Bildschirmfotos) werden verdoppelt, weil die Texterkennung etwa 30 px hohe Buchstaben braucht. */
const UPSCALE_BELOW_PIXELS = 2_000_000;

/** Bildgröße aus dem Dateikopf, damit ein kleines PNG mit riesiger Fläche gar nicht erst entpackt wird */
export function imageSize(bytes: Uint8Array, format: DocumentFormat): { width: number; height: number } | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  try {
    switch (format) {
      case 'png': return tag(12) === 'IHDR' ? { width: v.getUint32(16), height: v.getUint32(20) } : null;
      case 'gif': return { width: v.getUint16(6, true), height: v.getUint16(8, true) };
      case 'bmp': return { width: Math.abs(v.getInt32(18, true)), height: Math.abs(v.getInt32(22, true)) };
      case 'webp': {
        const u24 = (at: number) => v.getUint16(at, true) | (bytes[at + 2] << 16);
        if (tag(12) === 'VP8X') return { width: u24(24) + 1, height: u24(27) + 1 };
        if (tag(12) === 'VP8L') { const b = v.getUint32(21, true); return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 }; }
        return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff };
      }
      case 'jpeg':
        for (let i = 2; i < bytes.length;) {
          if (bytes[i] !== 0xff) return null;
          const marker = bytes[i + 1];
          if (marker === 0xff) { i++; continue; }
          if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: v.getUint16(i + 7), height: v.getUint16(i + 5) };
          i += marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8) ? 2 : 2 + v.getUint16(i + 2);
        }
        return null;
      default: return null;
    }
  } catch {
    return null; // Kopf endet vorzeitig
  }
}

/** Dekodiert das Bild (einschließlich EXIF-Drehung) und liefert es auf weißem Grund in OCR-tauglicher Größe. */
async function toPng(bytes: Uint8Array, mime: string): Promise<Blob> {
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime })); } catch (e) { throw corrupt(IMAGE, e); }
  const pixels = bitmap.width * bitmap.height;
  const scale = pixels < UPSCALE_BELOW_PIXELS ? 2 : Math.min(1, Math.sqrt(MAX_OCR_PIXELS / pixels));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.convertToBlob({ type: 'image/png' });
}

export async function extractImage(bytes: Uint8Array, format: DocumentFormat, mime: string, recognize?: Recognize): Promise<Extracted> {
  const size = imageSize(bytes, format);
  if (!size || !size.width || !size.height) throw corrupt(IMAGE, 'Bildgröße nicht lesbar');
  if (size.width * size.height > MAX_IMAGE_PIXELS) {
    throw new DocumentError('too_large', `Das Bild hat ${size.width} × ${size.height} Pixel; erlaubt sind ${MAX_IMAGE_PIXELS / 1e6} Megapixel.`,
      `The image has ${size.width} × ${size.height} pixels; the limit is ${MAX_IMAGE_PIXELS / 1e6} megapixels.`);
  }
  if (!recognize) return { pages: [''], meta: { pageUnit: 'image', ...size, textlessPages: [1] } };
  const { text, confidence } = await recognize(await toPng(bytes, mime), 1);
  const found = cleanText(text).trim();
  return {
    pages: [found],
    meta: { pageUnit: 'image', ...size, ...(found ? { ocr: { languages: 'deu+eng', pages: [{ page: 1, confidence }] } } : { textlessPages: [1] }) },
  };
}
