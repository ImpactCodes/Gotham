/**
 * Herkunft der Bilder einer Analysequelle. Die Oberfläche nennt der Analyse nur die Kennung (`AnalysisSource.id`); woher das Bild
 * stammt, welche Adressen dazugehören und wie oft der Anbieter es erneuert, meldet das zuständige Modul hier an (Webcams:
 * `src/modules/webcams/logic/analysis.ts`). Ohne Anmeldung gibt es weder eigene Erlaubnis noch den Weg über den Kern.
 */

/** Bild ohne Bildelement: offizielles Live-Vorschaubild eines Videos (YouTube) oder Standbild des Anbieters zu einem Player */
export interface RemoteFrame {
  kind: 'live-thumbnail' | 'still';
  /** Adressen in der Reihenfolge der Wahl; die nächste gilt, wenn der Anbieter die vorige nicht liefert (HTTP 404) */
  urls: string[];
  /** Frühestens so oft wird das Bild neu geholt, in Sekunden */
  refreshSec: number;
}

export interface FrameOrigin {
  /** Quellen-ID beim Kern: Freigabe, Abruf und Protokoll laufen darüber */
  sourceId: string;
  /** Lizenz der Quelle erlaubt die Analyse */
  analysisAllowed: boolean;
  /** Takt, in dem der Anbieter das Standbild erneuert, in Sekunden; 0 = fortlaufend */
  refreshSec: number;
  /** Bildadressen der Quelle (Standbild, Blickrichtungen). Nur diese lädt der Weg über den Kern für ein angezeigtes Bild. */
  urls: string[];
  /** Signierte Adressen gelten nur bis dahin; danach wartet die Analyse auf die neue Adresse der Anzeige. */
  urlExpiresAt?: number;
  /** Rückfall, wenn es kein analysierbares Bildelement gibt und das Fenster nicht erfasst werden kann (eingebetteter Player) */
  remote?: RemoteFrame;
  /**
   * Angezeigter Player (iframe/video) dieser Quelle im eigenen Fenster. Im Desktop-Programm analysiert die Erkennung dann die
   * eigenen Fensterpixel dieser Fläche (`region.ts`); es wird kein Strom abgegriffen und nichts am Player vorbei geladen.
   */
  view?: () => Element | null;
}

let resolver: ((id: string) => FrameOrigin | undefined) | null = null;

/** Meldet an, wie sich Kennungen in Bildherkunft übersetzen. Ein späterer Aufruf ersetzt den früheren. */
export function provideFrameOrigins(fn: ((id: string) => FrameOrigin | undefined) | null): void {
  resolver = fn;
}

export function frameOrigin(id: string): FrameOrigin | undefined {
  try {
    return resolver?.(id);
  } catch {
    return undefined;
  }
}

/** Die Analyse kann ohne Bildelement laufen (Player): über die eigenen Fensterpixel oder das Rückfallbild der Quelle. */
export function analysableWithoutElement(id: string): boolean {
  const origin = frameOrigin(id);
  return !!origin && (!!origin.view || !!origin.remote?.urls.length);
}
