/**
 * DWD-Warnliste der WarnWetter-App (`warnings.json`) für die Deutschland-Ansicht (Wunsch 3 aus U12): amtliche Warnungen je
 * Warnzelle und die **Vorabinformationen** (`advance`), die es in den Warnflächen der Kartenebene nicht gibt. Ohne Flächen,
 * deshalb keine Karte; zugeordnet wird über das Bundesland.
 */
import { fetchDwdWarnapp, type DwdAppWarning } from '@/sources/weather.source';

export interface DwdWarnList {
  /** Stand laut DWD (Millisekunden) */
  time: number;
  /** amtliche Warnungen, höchste Stufe zuerst */
  warnings: DwdAppWarning[];
  /** Vorabinformationen (noch keine Warnung), frühester Beginn zuerst */
  advance: DwdAppWarning[];
  fetchedAt: number;
  stale: boolean;
}

/** Vergleichsform eines Ländernamens oder Kürzels */
const key = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z]/g, '');

/**
 * Warnliste des DWD mit Vorabinformationen. `states` schränkt auf Bundesländer ein: Name („Schleswig-Holstein") oder DWD-Kürzel
 * (`stateShort`, z. B. „SH"; Niedersachsen heißt dort „NS"). Ohne `states` alle Länder. Wirft bei Abruffehlern (`SourceError`).
 */
export async function loadDwdWarnList(opts: { signal?: AbortSignal; states?: readonly string[] } = {}): Promise<DwdWarnList> {
  const r = await fetchDwdWarnapp(opts.signal);
  const wanted = opts.states?.length ? new Set(opts.states.map(key)) : null;
  const keep = (w: DwdAppWarning) => !wanted || wanted.has(key(w.state)) || (!!w.stateShort && wanted.has(key(w.stateShort)));
  const list = r.data.warnings.filter(keep);
  const begin = (w: DwdAppWarning) => w.start ?? Number.MAX_SAFE_INTEGER;
  return {
    time: r.data.time,
    warnings: list.filter((w) => !w.advance).sort((a, b) => b.level - a.level || begin(a) - begin(b)),
    advance: list.filter((w) => w.advance).sort((a, b) => begin(a) - begin(b) || b.level - a.level),
    fetchedAt: r.fetchedAt, stale: r.stale,
  };
}
