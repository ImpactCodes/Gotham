/** Faktenblatt einer Protestgruppe für GOTHAM AI: nur Angaben aus den Quellen, je mit Herkunft; kein erzeugter Fließtext. */
import { KIND_LABEL } from './gdelt';
import { STATUS_LABEL, type ProtestGroup } from './types';

const time = (t: number | null) => (t == null ? 'unbekannt' : new Date(t).toISOString().replace('T', ' ').slice(0, 16) + ' UTC');

export function protestBrief(g: ProtestGroup): string {
  const lines = [
    `Ereignisgruppe: ${g.title}`,
    `Art: ${g.kinds.map((k) => KIND_LABEL[k].de).join(', ')}`,
    `Ort: ${[g.area.label, g.region, g.countryName?.de].filter(Boolean).join(', ')} (Genauigkeit: ${g.precision})`,
    `Zeit: ${time(g.start)} bis ${time(g.end)} (Tag ${g.day})`,
    `Status: ${STATUS_LABEL[g.status].de}. Begründung: ${g.statusReason.de}`,
    `Einträge: ${g.entries}; Artikel: ${g.articleCount}${g.reportedArticles != null ? ` (laut GDELT bis zu ${g.reportedArticles})` : ''}; Veranstaltungen: ${g.events.count} (${g.events.exact ? 'amtlich' : 'geschätzt'}: ${g.events.basis.de})`,
    `Unabhängige Herkünfte: ${g.origins}, davon prüfbar: ${g.checkableOrigins}`,
    ...(g.purposes.length ? [`Anliegen laut Kodierung: ${g.purposes.map((p) => p.de).join(', ')}`] : []),
    ...(g.groups.length ? [`Beteiligte Gruppen laut Kodierung: ${g.groups.map((p) => p.de).join(', ')}`] : []),
    ...(g.addresses.length ? [`Anschrift laut Anzeige: ${g.addresses.join('; ')}`] : []),
    `Quellen: ${g.sources.map((s) => `${s.name} (${s.kind}, ${s.license || 'Lizenz unbekannt'})`).join('; ')}`,
    'Artikel:',
    ...g.articles.slice(0, 15).map((a) => `- ${a.title ?? '(ohne Titel, GDELT)'} | ${a.publisher ?? ''} | ${time(a.publishedAt)} | ${a.url}`),
    `Stand: ${time(g.updatedAt)}${g.historic ? ' (aus dem lokalen Verlauf)' : ''}`,
  ];
  return lines.join('\n');
}
