import { CvError, fetchError } from './errors';
import { sourceSize, type FrameElement } from './geometry';
import { frameOrigin } from './origin';
import { analysisBasis, type AnalysisBasis } from './permission';

/**
 * Herkunft eines Bildes. Freigegeben ist es nur mit `analysisAllowed: true` (Lizenz) oder über eine eigene Erlaubnis des Nutzers
 * für die Quelle (`cv.analysisGrants`); die Quellen-ID kommt aus `sourceId` oder aus der angemeldeten Bildherkunft (`origin.ts`).
 */
export interface AnalysisSource { id: string; analysisAllowed?: boolean; sourceId?: string }

/** Grundlage der Freigabe dieser Quelle, bei jedem Aufruf neu gelesen (die Einstellung kann sich jederzeit ändern). */
export function sourceBasis(source: AnalysisSource): AnalysisBasis {
  return analysisBasis({ analysisAllowed: source.analysisAllowed, sourceId: source.sourceId ?? frameOrigin(source.id)?.sourceId });
}

export const isAnalysisAllowed = (source: AnalysisSource): boolean => sourceBasis(source) !== 'none';

/** Freigegebene Einzelbilder. `detect()` nimmt nichts anderes an, deshalb lässt sich die Prüfung nicht umgehen. */
const cleared = new WeakSet<ImageBitmap>();

/** Gibt ein Bild genau einmal zur Analyse frei; wirft, wenn es nicht aus `captureFrame` stammt. */
export function redeem(bitmap: ImageBitmap): void {
  if (!cleared.delete(bitmap)) throw new CvError('not_allowed', 'Bild stammt nicht aus captureFrame()');
}

/** Wirft `cors`, wenn der Browser die Bilddaten wegen fremder Herkunft sperrt. */
function assertReadable(bitmap: ImageBitmap) {
  const ctx = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new CvError('runtime', 'Kein 2D-Kontext');
  ctx.drawImage(bitmap, 0, 0, 1, 1, 0, 0, 1, 1);
  try {
    ctx.getImageData(0, 0, 1, 1);
  } catch (e) {
    throw (e as Error).name === 'SecurityError' ? new CvError('cors', (e as Error).message) : e;
  }
}

/**
 * Einziger Weg zu einem analysierbaren Bild: prüft zuerst die Freigabe der Quelle, dann den Zugriff auf die Bilddaten.
 * `<img>` und `<video>` fremder Herkunft brauchen `crossOrigin="anonymous"`, sonst sperrt der Browser die Daten; dann holt
 * `still.ts` das Bild über den Kern (als `Blob`) bzw. `region.ts` die eigenen Fensterpixel (als `ImageBitmap`) und gibt sie hierher.
 */
export async function captureFrame(source: AnalysisSource, from: FrameElement | Blob | ImageBitmap): Promise<ImageBitmap> {
  if (!isAnalysisAllowed(source)) throw new CvError('not_allowed', source.id);
  // Ein schon ausgeschnittenes Bild (Fenstererfassung) wird übernommen, nicht kopiert
  const own = typeof ImageBitmap !== 'undefined' && from instanceof ImageBitmap;
  if (!own && !(from instanceof Blob)) {
    const el = from as FrameElement;
    const { width, height } = sourceSize(el);
    const loaded = el instanceof HTMLVideoElement ? el.readyState >= 2 : el.complete;
    if (!loaded || !width || !height) throw new CvError('not_ready', source.id);
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = own ? (from as ImageBitmap) : await createImageBitmap(from as FrameElement | Blob);
  } catch (e) {
    const err = e as Error;
    if (err.name === 'SecurityError') throw new CvError('cors', err.message);
    // Ein Blob, der sich nicht dekodieren lässt, ist kein Bild; bei Elementen fehlt meist nur noch das Bild
    throw from instanceof Blob
      ? fetchError('Die Antwort ist kein lesbares Bild.', 'the answer is not a readable image.', err.message)
      : new CvError('not_ready', err.message);
  }
  try {
    assertReadable(bitmap);
  } catch (e) {
    bitmap.close();
    throw e;
  }
  cleared.add(bitmap);
  return bitmap;
}
