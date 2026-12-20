/**
 * Darstellungshilfen der Wirtschaftsansicht: Werte mit Einheit, Frequenz, Prüfstand, Zeitpunkte fehlender Werte.
 * Rechnet nichts neu: Werte, Veränderungen und Verzögerung kommen unverändert aus `series()`.
 */
import { fmtNum, fmtTime } from '@/core/format';
import { failLabel, type FailKind } from '@/core/source';
import { locale, tr } from '@/core/i18n';
import type { Bi } from '@/core/types';
import { moneyText, rangesFor, type Frequency, type Range, type SeriesDef, type Verification } from './logic';

export const FREQUENCY_LABEL: Record<Frequency, Bi> = {
  quarterhour: { de: 'Viertelstundenwerte', en: 'quarter-hourly' },
  hour: { de: 'Stundenwerte', en: 'hourly' },
  'business-daily': { de: 'Handelstage', en: 'trading days' },
  daily: { de: 'täglich', en: 'daily' },
  weekly: { de: 'wöchentlich', en: 'weekly' },
  monthly: { de: 'monatlich', en: 'monthly' },
  quarterly: { de: 'vierteljährlich', en: 'quarterly' },
  annual: { de: 'jährlich', en: 'annual' },
};

export const VERIFICATION_LABEL: Record<Verification, Bi> = {
  sample: { de: 'Antwort als Probe geprüft', en: 'response checked as a sample' },
  report: { de: 'im Quellenbericht live abgerufen', en: 'retrieved live in the source report' },
  doc: { de: 'nur nach Dokumentation des Anbieters gebaut', en: 'built from provider documentation only' },
};

/** Große US-Dollar-Beträge (Handel, BIP) in Mrd./Bio., sonst Zahl mit den Nachkommastellen der Reihe */
export function valueText(v: number | null | undefined, def: Pick<SeriesDef, 'unit' | 'decimals'>): string {
  if (v == null || !Number.isFinite(v)) return '–';
  if (def.unit === 'USD' && Math.abs(v) >= 1e6) return moneyText(v);
  return fmtNum(v, def.decimals);
}

/** Wert samt Einheit; bei Geldbeträgen steckt die Einheit schon im Text */
export function valueWithUnit(v: number | null | undefined, def: Pick<SeriesDef, 'unit' | 'decimals'>, unit: string): string {
  const text = valueText(v, def);
  if (text === '–') return text;
  if (def.unit === 'USD' && v != null && Math.abs(v) >= 1e6) return text;
  return unit === '%' ? `${text} %` : `${text} ${unit}`;
}

/** Achsenbeschriftung: kompakt, damit lange Zahlen nicht abgeschnitten werden */
const compactFmt = new Map<string, Intl.NumberFormat>();
export function axisText(v: number, decimals: number): string {
  const loc = locale();
  let f = compactFmt.get(loc);
  if (!f) compactFmt.set(loc, (f = new Intl.NumberFormat(loc, { notation: 'compact', maximumFractionDigits: 2 })));
  if (Math.abs(v) >= 10_000) return f.format(v);
  // gleiche Stellenzahl an allen Strichen; große Werte ohne Nachkommastellen
  return fmtNum(v, Math.abs(v) >= 1000 ? 0 : Math.min(decimals, 4));
}

/**
 * Beginn eines Zeitraums aus der Schreibweise der Logik (`2026-12-16`, `2026-11`, `2026-Q3`, `2026`, `2026-12-17T13:15Z`).
 * Damit stehen fehlende Werte als Lücke an der richtigen Stelle der Zeitachse; null, wenn die Schreibweise unbekannt ist.
 */
export function periodStart(period: string): number | null {
  const s = period.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})Z$/.exec(s);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  m = /^(\d{4})-(\d{2})$/.exec(s);
  if (m) return Date.UTC(+m[1], +m[2] - 1, 1);
  m = /^(\d{4})-?Q([1-4])$/.exec(s);
  if (m) return Date.UTC(+m[1], (+m[2] - 1) * 3, 1);
  m = /^(\d{4})$/.exec(s);
  if (m) return Date.UTC(+m[1], 0, 1);
  return null;
}

/** Vorgabe-Zeitraum einer Reihe: ein Jahr, bei Viertelstundenwerten eine Woche, sonst der längste angebotene */
export function defaultRange(id: string): Range | null {
  const ranges = rangesFor(id);
  if (!ranges.length) return null;
  if (ranges.includes('1D')) return ranges.includes('1W') ? '1W' : '1D';
  if (ranges.includes('1Y')) return '1Y';
  if (ranges.includes('5Y')) return '5Y';
  return ranges[ranges.length - 1];
}

/** Fehler eines Abrufs als Text: Art, Meldung, bei Drosselung der früheste nächste Versuch */
export function errorText(e: { kind: FailKind; message: string; retryAt?: number } | null | undefined): string {
  if (!e) return tr('Abruf fehlgeschlagen', 'Request failed');
  const next = e.retryAt && e.retryAt > Date.now() ? tr(` Nächster Versuch ab ${fmtTime(e.retryAt)} Uhr.`, ` Next attempt from ${fmtTime(e.retryAt)}.`) : '';
  return `${failLabel(e.kind)}: ${e.message}${next}`;
}

/** Abstand in Minuten als kurzer Text („3 h“, „18 Tage“) */
export const ageWords = (minutes: number | null): string => {
  if (minutes == null) return '–';
  if (minutes < 60) return tr(`${minutes} min`, `${minutes} min`);
  const h = Math.round(minutes / 60);
  if (h < 48) return tr(`${h} h`, `${h} h`);
  return tr(`${Math.round(minutes / 1440)} Tage`, `${Math.round(minutes / 1440)} days`);
};
