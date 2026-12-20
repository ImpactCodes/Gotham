/**
 * Live-Erkennung auf Playern, deren Bild die Seite nicht auslesen darf (YouTube- und Windy-Player, Video ohne CORS-Freigabe):
 * Das Desktop-Programm erfasst dafür die **eigenen, angezeigten** Pixel seines WebViews (`src-tauri/src/capture.rs`, WebView2 über
 * `Page.captureScreenshot`), hier wird die Fläche des Players ausgeschnitten. Nie der Bildschirm, nie fremde Fenster; der Player
 * spielt unverändert im offiziellen Player, es wird kein Strom abgegriffen. Im Browser gibt es diesen Weg nicht.
 * Alle Analysen eines Fensters teilen sich eine Erfassung (höchstens eine unterwegs, eine gilt `SHOT_MS` lang).
 */
import { invoke } from '@tauri-apps/api/core';
import { tr } from '@/core/i18n';
import { IN_TAURI } from '@/core/rpc';
import { CvError } from './errors';

export const canCaptureView = (): boolean => IN_TAURI;

/** Der Player in einer Fläche: das `<iframe>`/`<video>` selbst oder das erste darin. */
export function playerIn(view: Element | null | undefined): HTMLIFrameElement | HTMLVideoElement | null {
  if (!view) return null;
  if (view instanceof HTMLIFrameElement || view instanceof HTMLVideoElement) return view;
  return view.querySelector<HTMLIFrameElement | HTMLVideoElement>('iframe, video');
}

/** Meldung, wenn ein Player nur über die Fensterpixel analysierbar wäre, es die aber hier (Browser) nicht gibt. */
export const windowOnly = () => new CvError('no_frame', 'browser', tr(
  'Live-Erkennung auf eingebetteten Playern gibt es nur im Desktop-Programm: Dort analysiert die App die eigenen Fensterpixel des Players.',
  'Live detection on embedded players is only available in the desktop program, where the app analyses its own window pixels of the player.'));

/** Größe eines JPEG aus dem Kopf (SOF-Marker), ohne es zu dekodieren */
export function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    // SOF0–SOF15 außer DHT (C4), JPG (C8) und DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
    }
    i += 2 + len;
  }
  return null;
}

/** Eine Erfassung des eigenen Fensters: JPEG und die Größe der Seite in CSS-Pixeln zum Zeitpunkt der Aufnahme */
interface Shot { at: number; blob: Blob; width: number; height: number; cssWidth: number; cssHeight: number }
/** So lange teilen sich die Analysen eines Fensters eine Erfassung */
export const SHOT_MS = 60;
let last: Shot | null = null;
let pending: Promise<Shot> | null = null;

async function takeShot(): Promise<Shot> {
  const cssWidth = window.innerWidth, cssHeight = window.innerHeight;
  let bytes: unknown;
  try {
    // Tauri liefert die Bytes als ArrayBuffer (binäre Antwort des Befehls)
    bytes = await invoke<ArrayBuffer>('capture_view', { quality: 85 });
  } catch (e) {
    const why = typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : String(e);
    throw new CvError('runtime', why, tr(`Das eigene Fenster ließ sich nicht erfassen: ${why}`, `The app’s own window could not be captured: ${why}`));
  }
  const data = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes instanceof Uint8Array ? bytes : Array.isArray(bytes) ? new Uint8Array(bytes) : null;
  const size = data && jpegSize(data);
  if (!data || !size) throw new CvError('runtime', 'kein JPEG', tr('Das eigene Fenster ließ sich nicht erfassen: kein lesbares Bild.', 'The app’s own window could not be captured: no readable image.'));
  return { at: performance.now(), blob: new Blob([data as BlobPart], { type: 'image/jpeg' }), ...size, cssWidth, cssHeight };
}

function shot(): Promise<Shot> {
  if (last && performance.now() - last.at < SHOT_MS) return Promise.resolve(last);
  pending ??= takeShot().then((s) => (last = s)).finally(() => { pending = null; });
  return pending;
}

/** Sichtbarer Ausschnitt des Elements (geschnitten mit `within` und der Seite) in CSS-Pixeln, oder null */
export function visibleRect(target: Element, within?: Element | null): DOMRect | null {
  const r = target.getBoundingClientRect();
  const w = within?.getBoundingClientRect();
  const x0 = Math.max(0, r.left, w?.left ?? 0), y0 = Math.max(0, r.top, w?.top ?? 0);
  const x1 = Math.min(window.innerWidth, r.right, w?.right ?? Infinity), y1 = Math.min(window.innerHeight, r.bottom, w?.bottom ?? Infinity);
  return x1 - x0 >= 32 && y1 - y0 >= 32 ? new DOMRect(x0, y0, x1 - x0, y1 - y0) : null;
}

/**
 * Liegt etwas anderes über der Fläche (ein anderes Fenster der App)? Geprüft an fünf Punkten; die Fläche gilt als frei, wenn die
 * Mitte und mindestens vier Punkte zu ihr gehören. Ohne `elementFromPoint` (Tests) gilt sie als frei.
 */
export function isCovered(target: Element, within?: Element | null): boolean {
  const r = visibleRect(target, within);
  if (!r || typeof document.elementFromPoint !== 'function') return false;
  const own = (el: Element | null) => !el || el === target || target.contains(el) || !!within?.contains(el);
  const points = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
  const hits = points.map(([fx, fy]) => own(document.elementFromPoint(r.x + r.width * fx, r.y + r.height * fy)));
  return !hits[0] || hits.filter(Boolean).length < 4;
}

/**
 * Schneidet die angezeigte Fläche des Elements aus der Erfassung des eigenen Fensters, höchstens `maxWidth` Pixel breit.
 * Ist sie von einem anderen Fenster der App verdeckt, wartet die Analyse (`not_ready`), statt fremde Pixel zu analysieren.
 * `within`: nur der Teil, der auch in dieser Fläche liegt (Bildfläche ohne Bedienleiste). Wirft `not_ready`, solange nichts sichtbar ist.
 */
export async function captureView(target: Element, maxWidth: number, within?: Element | null): Promise<ImageBitmap> {
  if (!IN_TAURI) throw windowOnly();
  if (!target.isConnected || !visibleRect(target, within)) throw new CvError('not_ready', 'Player nicht sichtbar');
  if (isCovered(target, within)) throw new CvError('not_ready', 'Player verdeckt');
  const s = await shot();
  // Lage erst nach der Aufnahme messen: so passt sie zur Aufnahme, auch wenn sich die Seite gerade bewegt hat
  const r = visibleRect(target, within);
  if (!r || isCovered(target, within)) throw new CvError('not_ready', 'Player nicht sichtbar oder verdeckt');
  const kx = s.width / s.cssWidth, ky = s.height / s.cssHeight;
  const sx = Math.round(r.x * kx), sy = Math.round(r.y * ky);
  const sw = Math.min(s.width - sx, Math.round(r.width * kx)), sh = Math.min(s.height - sy, Math.round(r.height * ky));
  if (sw < 16 || sh < 16) throw new CvError('not_ready', 'Player außerhalb der Erfassung');
  const resize = sw > maxWidth ? { resizeWidth: maxWidth, resizeHeight: Math.max(1, Math.round((sh * maxWidth) / sw)), resizeQuality: 'medium' as const } : {};
  try {
    return await createImageBitmap(s.blob, sx, sy, sw, sh, resize);
  } catch (e) {
    throw new CvError('runtime', (e as Error).message, tr('Das eigene Fenster ließ sich nicht erfassen: Bild nicht lesbar.', 'The app’s own window could not be captured: image not readable.'));
  }
}

/** Nur für Tests: vergisst die letzte Erfassung. */
export function clearShot(): void {
  last = null;
  pending = null;
}
