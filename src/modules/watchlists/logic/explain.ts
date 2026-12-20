/**
 * Erklärung eines Alarms (Anforderung 24: „Jede Benachrichtigung muss nachvollziehbar erklären, welche neue Information zur
 * Auslösung geführt hat“): welches Stichwort wo getroffen hat, welche Meldung aus welcher Quelle, welche Region, warum nicht
 * ausgeschlossen, im Zeitraum, was sich gegenüber dem letzten Lauf geändert hat und wie viele unabhängige Herkünfte es gibt.
 */
import { fmtDateTime } from '@/core/format';
import type { Row } from '@/core/contracts';
import type { AlertExplanation, AlertRow } from './types';

export interface Explained {
  /** Sätze in Lesereihenfolge (deutsch), für Oberfläche, Benachrichtigung und GOTHAM AI */
  lines: string[];
  /** strukturierte Fakten; null bei Alarmen ohne lesbare Begründung */
  facts: AlertExplanation | null;
}

const FIELD: Record<string, string> = { title: 'im Titel', summary: 'im Anriss', category: 'in der Kategorie', region: 'im Gebiet', type: 'in der Art des Ereignisses' };
const BASIS: Record<string, string> = { published: 'veröffentlicht', fetched: 'abgerufen (Datum der Meldung unbekannt)', event: 'Ereigniszeit', seen: 'zuletzt gesehen' };

export function parseExplanation(text: string | null | undefined): AlertExplanation | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v && v.v === 1 && v.trigger && v.story ? (v as AlertExplanation) : null;
  } catch { return null; }
}

/** Erklärt einen Alarm aus `alerts`. */
export function explain(alert: Pick<AlertRow, 'title' | 'explanation'> | Row): Explained {
  const facts = parseExplanation(alert.explanation);
  if (!facts) return { lines: [String(alert.explanation || alert.title)], facts: null };
  const f = facts;
  const lines: string[] = [];
  const change = f.change === 'new' ? 'neue Information' : f.change === 'changed' ? 'geänderte Information' : 'nicht mehr aktuell';
  lines.push(`Watchlist „${f.watchlist.name}“: ${change}${f.previousRunAt ? ` gegenüber dem Lauf vom ${fmtDateTime(f.previousRunAt)}` : ' (erster Lauf)'}.`);
  const t = f.trigger;
  const when = [t.publishedAt != null ? `veröffentlicht ${fmtDateTime(t.publishedAt)}` : t.dateUnknown ? 'Datum unbekannt' : '', t.fetchedAt != null ? `abgerufen ${fmtDateTime(t.fetchedAt)}` : ''].filter(Boolean).join(', ');
  lines.push(`Auslöser: ${t.refKind === 'article' ? 'Meldung' : 'Ereignis'} „${t.title}“ von ${t.source || 'unbekannter Quelle'}${when ? ` (${when})` : ''}${t.severity ? `, Stufe ${t.severity}` : ''}.`);
  for (const c of f.changes) lines.push(`Änderung: ${c}.`);
  if (f.keywords.length) {
    for (const k of f.keywords) lines.push(`Stichwort „${k.term}“ ${FIELD[k.field] ?? k.field}: „${k.matched}“ in „${k.excerpt}“.`);
  } else if (f.change !== 'ended') lines.push('Keine Stichwörter festgelegt: Jede Meldung, die Region, Quelle und Zeitraum erfüllt, zählt.');
  lines.push(f.region ? `Region ${f.region.label}: ${f.region.detail}.` : 'Keine Regionsbeschränkung.');
  lines.push(f.sourceRule ? `Quelle zugelassen durch Filter ${f.sourceRule}.` : 'Alle Quellen zugelassen.');
  lines.push(`Zeitraum: letzte ${f.window.hours} h (ab ${fmtDateTime(f.window.from)}); ${BASIS[f.window.basis] ?? f.window.basis} ${fmtDateTime(f.window.time)}.`);
  if (f.exclusions.checked.length) {
    lines.push(`Nicht ausgeschlossen: Keiner der Ausschlussbegriffe ${f.exclusions.checked.map((x) => `„${x}“`).join(', ')} kommt in Titel oder Anriss der auslösenden Meldung vor.`);
  }
  for (const x of f.exclusions.excludedCopies) lines.push(`Nicht gewertet: „${x.title}“ (${x.publisher}) enthält den Ausschlussbegriff „${x.term}“.`);
  if (f.story.kind === 'news') {
    const n = f.story.articles;
    lines.push(n > 1
      ? `Herkunft: ${n} Meldungen von ${f.story.publishers.length} Redaktion(en), davon ${f.story.independent} unabhängige Herkunft(en)${f.story.agencies.length ? `; Agentur: ${f.story.agencies.join(', ')}` : ''}. Übernahmen derselben Meldung lösen keinen eigenen Alarm aus.`
      : 'Herkunft: eine Meldung, eine Herkunft.');
    if (f.story.copies.length) lines.push(`Ebenfalls berichtet (ohne eigenen Alarm): ${f.story.copies.slice(0, 5).map((c) => `„${c.title}“ (${c.publisher})`).join('; ')}${f.story.copies.length > 5 ? ` und ${f.story.copies.length - 5} weitere` : ''}.`);
  }
  return { lines, facts };
}
