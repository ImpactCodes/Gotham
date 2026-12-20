/**
 * Monatswerte über alle Konflikte (Wunsch 4 aus U12) für eine historische Kartenansicht je Monat: Ereignisse und Todesopfer
 * je Monat und je Land/Provinz aus dem Forschungsdatensatz UCDP Candidate. **Nur zusammengefasst**, keine Einzelereignisse,
 * und zeitversetzt (die Candidate-Dateien erscheinen ein bis zwei Monate nach dem Monat).
 */
import type { Bi } from '@/core/types';
import { loadUcdpRecent, type UcdpRecent } from '@/sources/conflict.source';
import { VIOLENCE_LABEL, type UcdpEvent, type Violence } from './parse';
import { fold, sourceRef, type SourceRef } from './shared';

/** Höchstens so viele Monate (je Monat eine Candidate-Datei, 7 Tage zwischengespeichert) */
export const CONFLICT_MONTHS_MAX = 24;

export interface ConflictMonthRegion {
  /** `<Land>:<Provinz>` in Vergleichsform */
  key: string;
  country: string | null;
  countryName: string;
  /** Provinz laut UCDP (`adm_1`); leer, wenn UCDP nur eine Gegend nennt */
  adm1: string;
  /** Mittel der Ereignisorte dieser Provinz im Monat (nur Orte mit Genauigkeit Ort oder Provinz) */
  lat: number; lon: number;
  events: number;
  deaths: number;
  conflicts: number;
}

export interface ConflictMonth {
  /** `YYYY-MM` nach Beginn der Ereignisse (UTC) */
  month: string;
  events: number;
  deaths: { best: number; low: number; high: number };
  byViolence: { violence: Bi; events: number; deaths: number }[];
  conflicts: number;
  /** Provinzen, meiste Todesopfer zuerst */
  regions: ConflictMonthRegion[];
  /** Ereignisse ohne verwertbaren Ort (nur Land, unscharf, internationale Gewässer): gezählt, nicht auf der Karte */
  notPlaced: number;
}

export interface ConflictMonths {
  /** alle Monate der gelesenen Dateien, auch ohne Ereignis; älteste zuerst */
  months: ConflictMonth[];
  /** Ereignisse ohne Beginn: in keinem Monat gezählt */
  undated: number;
  versions: string[];
  coversFrom: number | null; coversTo: number | null;
  fetchedAt: number; stale: boolean;
  /** Download-Seite nicht lesbar, Dateinamen aus dem Monat erschlossen */
  guessed: boolean;
  source: SourceRef;
  note: Bi;
}

const NOTE: Bi = {
  de: 'Forschungsdatensatz UCDP Candidate: zeitversetzt (ein bis zwei Monate), vorläufige Kodierung, Todesopfer als beste Schätzung (niedrig bis hoch). Nur zusammengefasst je Monat und Provinz.',
  en: 'Research dataset UCDP Candidate: delayed (one to two months), preliminary coding, fatalities as best estimate (low to high). Aggregated per month and province only.',
};

const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7);
const placed = (e: UcdpEvent) => e.lat != null && e.lon != null && (e.precision === 'city' || e.precision === 'region');

function monthValues(month: string, list: UcdpEvent[]): ConflictMonth {
  const regions = new Map<string, UcdpEvent[]>();
  for (const e of list) {
    if (!placed(e)) continue;
    const key = `${e.country ?? fold(e.countryName)}:${fold(e.adm1 || e.countryName)}`;
    const group = regions.get(key);
    if (group) group.push(e);
    else regions.set(key, [e]);
  }
  const sum = (l: UcdpEvent[], f: (e: UcdpEvent) => number) => l.reduce((n, e) => n + f(e), 0);
  return {
    month, events: list.length,
    deaths: { best: sum(list, (e) => e.deaths.best), low: sum(list, (e) => e.deaths.low), high: sum(list, (e) => e.deaths.high) },
    byViolence: ([1, 2, 3] as Violence[]).map((v) => {
      const of = list.filter((e) => e.violence === v);
      return { violence: VIOLENCE_LABEL[v], events: of.length, deaths: sum(of, (e) => e.deaths.best) };
    }).filter((x) => x.events),
    conflicts: new Set(list.map((e) => e.conflictId)).size,
    regions: [...regions].map(([key, l]): ConflictMonthRegion => ({
      key, country: l[0].country, countryName: l[0].countryName, adm1: l[0].adm1,
      lat: sum(l, (e) => e.lat!) / l.length, lon: sum(l, (e) => e.lon!) / l.length,
      events: l.length, deaths: sum(l, (e) => e.deaths.best), conflicts: new Set(l.map((e) => e.conflictId)).size,
    })).sort((a, b) => b.deaths - a.deaths || b.events - a.events || (a.key < b.key ? -1 : 1)),
    notPlaced: list.filter((e) => !placed(e)).length,
  };
}

/** Fasst gelesene Candidate-Daten je Monat zusammen (rein, ohne Abruf) */
export function aggregateMonths(r: UcdpRecent): ConflictMonths {
  const byMonth = new Map<string, UcdpEvent[]>();
  for (const f of r.files) byMonth.set(`${f.year}-${String(f.month).padStart(2, '0')}`, []);
  let undated = 0;
  for (const e of r.events) {
    if (e.start == null) { undated++; continue; }
    const m = monthOf(e.start);
    const list = byMonth.get(m);
    if (list) list.push(e);
    else byMonth.set(m, [e]);
  }
  return {
    months: [...byMonth].sort(([a], [b]) => (a < b ? -1 : 1)).map(([m, list]) => monthValues(m, list)),
    undated, versions: r.files.map((f) => f.version), coversFrom: r.coversFrom, coversTo: r.coversTo,
    fetchedAt: r.fetchedAt, stale: r.stale, guessed: r.guessed, source: sourceRef('ucdp', 'research'), note: NOTE,
  };
}

/**
 * Monatswerte der neuesten `months` Candidate-Monate (Standard 12, höchstens `CONFLICT_MONTHS_MAX`). Wirft bei Abruffehlern
 * (`SourceError`); einzelne fehlende Monate sind nur bei erschlossenen Dateinamen erlaubt (siehe `loadUcdpRecent`).
 */
export async function conflictMonths(opts: { months?: number; signal?: AbortSignal; now?: number } = {}): Promise<ConflictMonths> {
  const n = Math.min(CONFLICT_MONTHS_MAX, Math.max(1, Math.round(opts.months ?? 12)));
  return aggregateMonths(await loadUcdpRecent(n, opts.signal, opts.now));
}
