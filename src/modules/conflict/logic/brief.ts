/**
 * Faktenblatt einer Konfliktakte für GOTHAM AI. Die Angaben stehen nach Art der Quelle getrennt (aktuelle Medien,
 * Forschungsdaten, amtliche Angaben, Nachschlagewerke), jede mit Quelle und Stand. Kein erzeugter Text.
 */
import type { ConflictFile, Fact, Section } from './conflicts';
import { KIND_LABEL, type DataKind } from './shared';

const day = (t: number | null) => (t == null ? 'ohne Datum' : new Date(t).toISOString().slice(0, 10));

const line = (label: string, f: Fact<unknown>, text: string) =>
  `- [${f.source.name}; ${KIND_LABEL[f.kind].de}; Stand ${day(f.asOf)}; abgerufen ${day(f.fetchedAt)}] ${label}: ${text}${f.url ? ` <${f.url}>` : ''}`;

function render<T>(title: string, s: Section<T>, text: (v: T) => string): string[] {
  if (!s.facts.length) return [`${title}: keine Angaben (${s.empty?.de ?? 'keine Daten'})`];
  return [`${title}:`, ...s.facts.slice(0, 30).map((f) => line(title, f, text(f.value)))];
}

export function conflictBrief(file: ConflictFile): string {
  const out: string[] = [`Konfliktakte ${file.summary.name} (${file.id}), erstellt ${new Date(file.generatedAt).toISOString()}`];
  out.push(...render('Bezeichnung', file.name, (v) => v));
  out.push(...render('Betroffene Länder', file.countries, (v) => `${v.name?.de ?? v.iso2} (${v.iso2})`));
  out.push(...render('Dokumentierte Parteien', file.parties, (v) => v.name));
  out.push(...render('Hintergrund', file.background, (v) => v.extract));
  out.push(...render('Ereignisse (Forschungsdatensatz, zeitversetzt)', file.events.researchStats, (v) => `${v.events} Ereignisse, ${v.deaths.best} Todesopfer (Spanne ${v.deaths.low}–${v.deaths.high})`));
  out.push(...render('Ereignisse (aktuelle Medienmeldungen)', file.events.media, (v) => `${v.title} (${v.publisher ?? ''}, ${day(v.publishedAt)})`));
  out.push(...render('Politische Entwicklung (Medien)', file.political, (v) => `${v.title} (${v.publisher ?? ''}, ${day(v.publishedAt)})`));
  out.push(...render('Humanitäre Auswirkungen', file.humanitarian, (v) => `${v.label.de}: ${typeof v.value === 'number' ? v.value.toLocaleString('de-DE') : v.value}${v.unit ? ` ${v.unit.de}` : ''}`));
  out.push(...render('Diplomatische Verhandlungen (Medien)', file.negotiations, (v) => `${v.title} (${v.publisher ?? ''}, ${day(v.publishedAt)})`));
  out.push(...render('Internationale Reaktionen', file.reactions, (v) => `${v.title}${v.detail ? ` – ${v.detail}` : ''}`));
  const perspectives = new Map<DataKind, number>();
  for (const s of [file.name, file.countries, file.parties, file.background, file.political, file.events.media, file.events.research, file.humanitarian, file.negotiations, file.reactions] as Section<unknown>[]) {
    for (const f of s.facts) perspectives.set(f.kind, (perspectives.get(f.kind) ?? 0) + 1);
  }
  out.push(`Quellenperspektiven: ${[...perspectives].map(([k, n]) => `${KIND_LABEL[k].de} ${n}`).join(', ')}`);
  out.push(`Quellenzustand: ${file.sources.map((s) => `${s.ref.name}: ${s.status.state}${s.status.message ? ` (${s.status.message})` : ''}`).join('; ')}`);
  return out.join('\n');
}
