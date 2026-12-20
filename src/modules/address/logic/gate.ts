/**
 * Abstandsregeln vor Abrufen, die die Nutzungsbedingungen verlangen. Nominatim erlaubt höchstens eine Anfrage je Sekunde
 * (operations.osmfoundation.org/policies/nominatim); die Logik hält 1,1 s Abstand, auch bei gleichzeitigen Aufrufen.
 * Der Kern hält zusätzlich je Host den Mindestabstand aus `hosts.json` ein.
 */
import { tr } from '@/core/i18n';
import { SourceError } from '@/core/source';

export const NOMINATIM_GAP_MS = 1100;
/** Länger wartet niemand in der Schlange: Dauerfeuer wird abgewiesen statt aufgestaut. */
export const NOMINATIM_MAX_WAIT_MS = 4500;

let nextSlot = 0;

const aborted = () => new DOMException('Aborted', 'AbortError');

/** Wartet abbrechbar. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(aborted());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); reject(aborted()); };
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/**
 * Reserviert den nächsten freien Zeitpunkt für eine Nominatim-Anfrage und wartet bis dahin. Die Reservierung geschieht
 * sofort, damit zwei gleichzeitige Aufrufe nie in dieselbe Sekunde fallen. Wäre die Wartezeit zu lang, gibt es einen
 * Fehler `rate_limited` statt einer langen Schlange.
 */
export async function nominatimTurn(signal?: AbortSignal): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  if (at - now > NOMINATIM_MAX_WAIT_MS) {
    throw new SourceError('rate_limited', 'nominatim', tr(
      'Nominatim erlaubt höchstens eine Suche je Sekunde; zu viele Suchen in kurzer Folge.',
      'Nominatim allows at most one search per second; too many searches in quick succession.',
    ), { retryAt: at });
  }
  nextSlot = at + NOMINATIM_GAP_MS;
  await sleep(at - now, signal);
}

/** Nur für Tests */
export const resetGates = () => { nextSlot = 0; };
