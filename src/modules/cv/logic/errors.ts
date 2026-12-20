import { tr } from '@/core/i18n';

/**
 * not_allowed: Quelle nicht freigegeben · cors: Bilddaten gesperrt und kein zulässiger anderer Weg · fetch: der Weg über den Kern
 * ist gescheitert (Grund in der Meldung) · no_frame: es gibt kein analysierbares Bild (Video ohne Freigabe, Player ohne Vorschaubild)
 */
export type CvErrorKind = 'not_allowed' | 'cors' | 'fetch' | 'no_frame' | 'not_ready' | 'model_missing' | 'runtime' | 'disposed';

const text = (kind: CvErrorKind) => {
  switch (kind) {
    case 'not_allowed': return tr('Diese Quelle ist nicht zur Bildanalyse freigegeben.', 'This source is not cleared for image analysis.');
    case 'cors': return tr(
      'Der Anbieter gibt die Bilddaten nicht für die App frei (keine CORS-Freigabe), und für diese Adresse gibt es keinen anderen zulässigen Weg. Anzeigen geht, analysieren nicht.',
      'The provider does not release the image data to the app (no CORS), and there is no other permitted way for this address. It can be shown but not analysed.');
    case 'fetch': return tr('Das Bild ließ sich für die Analyse nicht über die App laden.', 'The image could not be loaded through the app for analysis.');
    case 'no_frame': return tr('Für diese Quelle gibt es kein Bild, das sich analysieren lässt.', 'There is no image of this source that can be analysed.');
    case 'not_ready': return tr('Es liegt noch kein Bild vor.', 'No image available yet.');
    case 'model_missing': return tr(
      'Das Erkennungsmodell fehlt oder ist beschädigt. Abhilfe: node scripts/fetch-model.mjs',
      'The detection model is missing or damaged. Fix: node scripts/fetch-model.mjs');
    case 'runtime': return tr('Die Objekterkennung ist fehlgeschlagen.', 'Object detection failed.');
    case 'disposed': return tr('Die Objekterkennung wurde beendet.', 'Object detection was shut down.');
  }
};

export class CvError extends Error {
  readonly kind: CvErrorKind;
  /** Technische Einzelheit für das Protokoll, nicht für die Oberfläche. */
  readonly detail?: string;
  /** `message`: genauere Meldung für die Oberfläche statt des Standardtexts der Art */
  constructor(kind: CvErrorKind, detail?: string, message?: string) {
    super(message ?? text(kind));
    this.name = 'CvError';
    this.kind = kind;
    this.detail = detail;
  }
}

/** `fetch` mit Grund: Der Weg über den Kern ist gescheitert, und die Meldung sagt genau, warum. */
export const fetchError = (de: string, en: string, detail?: string) =>
  new CvError('fetch', detail, tr(`Das Bild ließ sich für die Analyse nicht über die App laden: ${de}`, `The image could not be loaded through the app for analysis: ${en}`));
