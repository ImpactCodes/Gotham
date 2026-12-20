/** Lesende Abfragen an den Kern für Quellenmanager und Einstellungen: ein Hook mit Lade-, Fehler- und Neuladezustand. */
import { useEffect, useRef, useState } from 'react';
import { bus } from '@/core/bus';
import { CoreError } from '@/core/rpc';
import { tr } from '@/core/i18n';

export interface Loaded<T> { data: T | null; error: string | null; loading: boolean; reload(): void }

/**
 * Lädt beim Einbinden und nach `reload()`; mit `tables` zusätzlich, sobald eine dieser Tabellen sich ändert (`data:changed`,
 * auch aus anderen Fenstern). Ein älterer Lauf überschreibt nie einen neueren.
 */
export function useLoad<T>(load: () => Promise<T>, tables: string[] = []): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  const fn = useRef(load);
  fn.current = load;
  const key = tables.join('|');
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    fn.current().then(
      (data) => { if (live) setState({ data, error: null, loading: false }); },
      (e) => { if (live) setState((s) => ({ data: s.data, error: errorText(e), loading: false })); },
    );
    return () => { live = false; };
  }, [tick]);
  useEffect(() => {
    if (!key) return;
    const watch = new Set(key.split('|'));
    return bus.on('data:changed', ({ table }) => { if (table === '*' || watch.has(table)) setTick((n) => n + 1); });
  }, [key]);
  return { ...state, reload: () => setTick((n) => n + 1) };
}

/** Fehler des Kerns in einem Satz; unbekannte Befehle (ältere Brücke) deutlich benannt */
export function errorText(e: unknown): string {
  if (e instanceof CoreError) {
    if (e.code === 'not_found' && /unknown command/i.test(e.message)) {
      return tr(`Der laufende Kern kennt diesen Befehl noch nicht (${e.message.replace(/^unknown command:\s*/i, '')}). Er steht nach dem nächsten Neubau des Kerns bereit.`, `The running core does not know this command yet (${e.message.replace(/^unknown command:\s*/i, '')}). It becomes available after the next core rebuild.`);
    }
    if (e.code === 'network') return tr('Der lokale Kern ist nicht erreichbar.', 'The local core is not reachable.');
    return `${e.message} (${e.code})`;
  }
  return e instanceof Error ? e.message : String(e);
}

