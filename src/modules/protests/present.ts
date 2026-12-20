/** Darstellung von Protestgruppen: Status, Zeit, Ort, Zählungen. Reine Hilfen, keine Daten. */
import { CalendarClock, CircleCheck, CircleDashed, CircleSlash, CircleStop, ClipboardCheck, type LucideIcon } from 'lucide-react';
import { fmtDate, fmtNum, fmtTime } from '@/core/format';
import { tr } from '@/core/i18n';
import type { Tone } from '@/ui';
import { KIND_LABEL, STATUS_LABEL, type ProtestGroup, type ProtestStatus } from './logic';

export const STATUSES: readonly ProtestStatus[] = ['registered', 'announced', 'unconfirmed', 'confirmed', 'cancelled', 'ended'];

export const STATUS_ICON: Record<ProtestStatus, LucideIcon> = {
  registered: ClipboardCheck, announced: CalendarClock, unconfirmed: CircleDashed, confirmed: CircleCheck, cancelled: CircleSlash, ended: CircleStop,
};
export const STATUS_TONE: Record<ProtestStatus, Tone> = {
  registered: 'info', announced: 'info', unconfirmed: 'warn', confirmed: 'accent', cancelled: 'neutral', ended: 'neutral',
};
/** Nur amtlich angezeigte und bestätigte Ereignisse gelten als gesichert; alles andere wird gestrichelt gezeigt. */
export const isSecured = (s: ProtestStatus) => s === 'registered' || s === 'confirmed';

export const statusText = (s: ProtestStatus) => tr(STATUS_LABEL[s].de, STATUS_LABEL[s].en);

export const PHASE_LABEL: Record<ProtestGroup['phase'], [string, string]> = {
  upcoming: ['bevorstehend', 'upcoming'], ongoing: ['läuft', 'ongoing'], past: ['vorbei', 'past'],
};
/**
 * Zeitliche Lage für die Anzeige. Medien nennen oft nur den Tag ohne Uhrzeit; die Logik führt solche Gruppen bis
 * Mitternacht als „bevorstehend“. Angezeigt wird dann ehrlicher „am Tag der Meldung“.
 */
export function phaseText(g: Pick<ProtestGroup, 'phase' | 'start'>): string {
  if (g.start == null && g.phase !== 'past') return tr('am Tag der Meldung, Uhrzeit unbekannt', 'on the day of the report, time unknown');
  return tr(...PHASE_LABEL[g.phase]);
}

/** Datum und Uhrzeit; Medien nennen oft nur den Tag, dann steht das dabei. */
export function whenText(g: Pick<ProtestGroup, 'start' | 'end' | 'day'>): string {
  if (g.start != null) {
    const sameDay = g.end != null && fmtDate(g.end) === fmtDate(g.start);
    const end = g.end == null ? '' : sameDay ? `–${fmtTime(g.end)}` : ` – ${fmtDate(g.end)} ${fmtTime(g.end)}`;
    return `${fmtDate(g.start)} ${fmtTime(g.start)}${end}`;
  }
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(g.day);
  const day = d ? fmtDate(Date.UTC(+d[1], +d[2] - 1, +d[3], 12)) : g.day;
  return tr(`${day} (Uhrzeit unbekannt)`, `${day} (time unknown)`);
}

/** Ort: Stadt oder Gebiet, Region, Land; ohne doppelte Teile */
export function placeText(g: Pick<ProtestGroup, 'area' | 'region' | 'countryName' | 'country'>): string {
  const country = g.countryName ? tr(g.countryName.de, g.countryName.en) : g.country ?? '';
  const parts = [g.area.label, g.region, country].filter((p): p is string => !!p);
  return [...new Set(parts)].join(' · ') || tr('Ort unbekannt', 'place unknown');
}

export const kindText = (g: Pick<ProtestGroup, 'kinds'>) => g.kinds.map((k) => tr(KIND_LABEL[k].de, KIND_LABEL[k].en)).join(', ');

export const entriesText = (n: number) => (n === 1 ? tr('1 Eintrag', '1 entry') : tr(`${fmtNum(n)} Einträge`, `${fmtNum(n)} entries`));
export const articlesText = (n: number) => (n === 1 ? tr('1 Artikel', '1 article') : tr(`${fmtNum(n)} Artikel`, `${fmtNum(n)} articles`));
export function eventsText(e: ProtestGroup['events']): string {
  const n = fmtNum(e.count);
  return e.exact
    ? (e.count === 1 ? tr('1 Veranstaltung (amtlich)', '1 event (official)') : tr(`${n} Veranstaltungen (amtlich)`, `${n} events (official)`))
    : (e.count === 1 ? tr('mind. 1 Veranstaltung (geschätzt)', 'at least 1 event (estimated)') : tr(`mind. ${n} Veranstaltungen (geschätzt)`, `at least ${n} events (estimated)`));
}

/** Zeitliche Reihenfolge für einen Monitor: läuft, dann bevorstehend (nächste zuerst), dann vorbei (neueste zuerst). */
export function byRelevance(a: ProtestGroup, b: ProtestGroup): number {
  const rank = (g: ProtestGroup) => (g.phase === 'past' ? 2 : g.phase === 'ongoing' || g.start == null ? 0 : 1);
  const r = rank(a) - rank(b);
  if (r) return r;
  const ta = a.start ?? a.updatedAt, tb = b.start ?? b.updatedAt;
  return rank(a) === 1 ? ta - tb : tb - ta;
}
