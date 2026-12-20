import type { Box } from './classes';

export type Fit = 'contain' | 'cover' | 'fill';
export interface Size { width: number; height: number }
/** Angezeigte Fläche in CSS-Pixeln. `position` entspricht `object-position` (0–1, Standard Mitte). */
export interface View extends Size { fit: Fit; position?: { x: number; y: number } }

/** Wo das ganze Quellbild relativ zur Anzeigefläche liegt. Bei `cover` ragt es über den Rand hinaus. */
export function contentRect(source: Size, view: View): Box {
  if (!(source.width > 0 && source.height > 0 && view.width > 0 && view.height > 0)) return { x: 0, y: 0, w: 0, h: 0 };
  if (view.fit === 'fill') return { x: 0, y: 0, w: view.width, h: view.height };
  const kx = view.width / source.width, ky = view.height / source.height;
  const k = view.fit === 'cover' ? Math.max(kx, ky) : Math.min(kx, ky);
  const w = source.width * k, h = source.height * k;
  const { x, y } = view.position ?? { x: 0.5, y: 0.5 };
  return { x: (view.width - w) * x, y: (view.height - h) * y, w, h };
}

/** Relative Box → CSS-Pixel in der Anzeigefläche, am sichtbaren Rand beschnitten. null = nicht sichtbar. */
export function placeBox(box: Box, source: Size, view: View): Box | null {
  const r = contentRect(source, view);
  const x0 = Math.max(0, r.x + box.x * r.w), x1 = Math.min(view.width, r.x + (box.x + box.w) * r.w);
  const y0 = Math.max(0, r.y + box.y * r.h), y1 = Math.min(view.height, r.y + (box.y + box.h) * r.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

export type FrameElement = HTMLImageElement | HTMLVideoElement;

export const sourceSize = (el: FrameElement): Size =>
  'videoWidth' in el ? { width: el.videoWidth, height: el.videoHeight } : { width: el.naturalWidth, height: el.naturalHeight };

/** Aktuelle Anzeige eines `<img>`/`<video>` ohne Innenabstand; nach jeder Größenänderung (auch Vollbild) neu messen. */
export function measureView(el: FrameElement): View {
  const css = getComputedStyle(el);
  const fit: Fit = css.objectFit === 'cover' || css.objectFit === 'contain' ? css.objectFit : 'fill';
  const [x = 0.5, y = 0.5] = css.objectPosition.split(' ').map((v) => (v.endsWith('%') ? parseFloat(v) / 100 : 0.5));
  return { width: el.clientWidth, height: el.clientHeight, fit, position: { x, y } };
}
