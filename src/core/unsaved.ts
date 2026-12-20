/**
 * Änderungen, deren Speichern beim Entladen der Seite noch aussteht, über ein Neuladen retten (Befund aus T1, FIX4).
 *
 * Ein Schreibvorgang aus `pagehide` ist nicht verlässlich: Ein normaler `fetch` an die Dev-Brücke kommt beim Neuladen nie an
 * (Edge 159: 0 von 5), im Desktop-Fenster läuft der IPC-Aufruf ebenfalls über eine Anfrage, die das Entladen abbricht.
 * Deshalb merkt sich das Fenster beim Entladen synchron, was noch nicht sicher gespeichert ist, in `sessionStorage`: Das
 * übersteht das Neuladen desselben Fensters (Browser und WebView2), gehört nur diesem Fenster und verschwindet mit ihm.
 * Der erste Start danach trägt davon nur nach, was der Kern noch nicht hat. So wird nichts doppelt geschrieben.
 *
 * Fenster, die der Browser mit `window.open` öffnet, erben eine Kopie des `sessionStorage`. Jeder Eintrag nennt deshalb das
 * Fenster (`?window=`), das ihn geschrieben hat; ein anderes Fenster verwirft ihn.
 */
const PREFIX = 'gotham.unsaved:';

interface Entry<T> { t: string | null; at: number; data: T }

const storage = (): Storage | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null; // gesperrt (z. B. Datenschutzeinstellungen)
  }
};

/** `?window=` dieses Fensters; null im Hauptfenster (wie `windowTarget` in settings.ts, ohne dessen Import) */
function target(): string | null {
  try {
    return typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('window');
  } catch {
    return null;
  }
}

/** Merkt sich `data` unter `name` für das nächste Laden dieses Fensters; null entfernt den Eintrag. Wirft nie. */
export function keepUnsaved(name: string, data: unknown): void {
  const store = storage();
  if (!store) return;
  try {
    if (data == null) store.removeItem(PREFIX + name);
    else store.setItem(PREFIX + name, JSON.stringify({ t: target(), at: Date.now(), data } satisfies Entry<unknown>));
  } catch (e) {
    console.error('Ungespeicherte Änderung nicht gemerkt', name, e); // Speicher voll: wie bisher, nur dieser Stand fehlt nach dem Neuladen
  }
}

/** Liest und entfernt den Eintrag. null, wenn es keinen gibt, er beschädigt ist oder von einem anderen Fenster stammt. */
export function takeUnsaved<T>(name: string): T | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(PREFIX + name);
    if (raw == null) return null;
    store.removeItem(PREFIX + name);
    const entry = JSON.parse(raw) as Partial<Entry<T>> | null;
    if (!entry || typeof entry !== 'object' || !('data' in entry) || (entry.t ?? null) !== target()) return null;
    return entry.data ?? null;
  } catch {
    return null;
  }
}

/** Verwirft alle gemerkten Stände dieses Fensters. */
export function dropUnsaved(): void {
  const store = storage();
  if (!store) return;
  try {
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (key?.startsWith(PREFIX)) store.removeItem(key);
    }
  } catch { /* nicht verfügbar */ }
}

/** JSON mit sortierten Schlüsseln: Der Kern gibt gespeicherte Objekte nicht unbedingt in derselben Reihenfolge zurück. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => [k, canonical((value as Record<string, unknown>)[k])]));
  }
  return value;
}
/** Gleicher Inhalt nach JSON (Reihenfolge der Schlüssel egal, `undefined` wie fehlend) */
export const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

// Kehrt die Seite aus dem Verlauf zurück (bfcache), lebt sie mit ihrem Zustand weiter: Gemerktes wäre dann veraltet.
if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', (e) => { if ((e as PageTransitionEvent).persisted) dropUnsaved(); });
}
