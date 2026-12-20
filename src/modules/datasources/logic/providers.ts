/**
 * Die Anbieter aus Anforderung 29 und was die App daraus macht: vorhandene Quelle(n) oder der Grund, warum nicht.
 * Die Zuordnung nennt Kennungen registrierter Quellen; `providerTable()` löst sie gegen das tatsächliche Register auf,
 * damit die Tabelle nie etwas behauptet, was nicht eingebaut ist.
 */
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import type { Bi } from '@/core/types';
import { ACCESS_LABEL, type SourceAccess } from './manager';

export interface ProviderDef {
  provider: string;
  purpose: Bi;
  /** Kennungen der Quellen; `news-*` steht für alle Quellen mit diesem Anfang */
  sourceIds: string[];
  /** Hinweis, wenn keine der Quellen registriert ist */
  pending?: Bi;
}

export const PROVIDERS: ProviderDef[] = [
  { provider: 'Wikidata', purpose: { de: 'Strukturierte Informationen', en: 'Structured information' }, sourceIds: ['wikidata', 'conflict-wikidata'] },
  { provider: 'Wikipedia API', purpose: { de: 'Hintergrundinformationen', en: 'Background information' }, sourceIds: ['wikipedia', 'conflict-wikipedia'] },
  { provider: 'GLEIF', purpose: { de: 'Unternehmensdaten', en: 'Company data' }, sourceIds: ['gleif'] },
  { provider: 'OpenStreetMap', purpose: { de: 'Geodaten', en: 'Geodata' }, sourceIds: ['nominatim', 'photon', 'overpass', 'openfreemap', 'openseamap', 'openrailwaymap'] },
  { provider: 'Geoapify', purpose: { de: 'Adressen und POIs', en: 'Addresses and POIs' }, sourceIds: ['geoapify'] },
  { provider: 'GovData', purpose: { de: 'Deutsche Verwaltungsdaten', en: 'German administrative data' }, sourceIds: ['govdata'] },
  { provider: 'data.europa.eu', purpose: { de: 'Europäische Open Data', en: 'European open data' }, sourceIds: ['data-europa'] },
  { provider: 'TED', purpose: { de: 'Öffentliche Ausschreibungen', en: 'Public tenders' }, sourceIds: ['ted'] },
  { provider: 'Deutscher Bundestag', purpose: { de: 'Parlamentarische Dokumente', en: 'Parliamentary documents' }, sourceIds: ['bundestag-dip', 'bundestag-web', 'lobbyregister'] },
  { provider: 'GDELT', purpose: { de: 'Nachrichten und Ereignisse', en: 'News and events' }, sourceIds: ['gdelt-events', 'gdelt-doc', 'gdelt-gkg'] },
  { provider: 'UCDP', purpose: { de: 'Konfliktdatensätze', en: 'Conflict datasets' }, sourceIds: ['ucdp', 'ucdp-api'] },
  { provider: 'ACLED', purpose: { de: 'Konflikte und Proteste', en: 'Conflicts and protests' }, sourceIds: ['acled'] },
  { provider: 'UNHCR', purpose: { de: 'Fluchtstatistiken', en: 'Refugee statistics' }, sourceIds: ['unhcr'] },
  { provider: 'ReliefWeb', purpose: { de: 'Humanitäre Lage', en: 'Humanitarian situation' }, sourceIds: ['reliefweb', 'ocha-feeds'] },
  { provider: 'GDACS', purpose: { de: 'Naturkatastrophen', en: 'Natural disasters' }, sourceIds: ['gdacs'] },
  { provider: 'USGS', purpose: { de: 'Erdbeben', en: 'Earthquakes' }, sourceIds: ['usgs'] },
  { provider: 'NASA FIRMS', purpose: { de: 'Waldbrände', en: 'Wildfires' }, sourceIds: ['firms'] },
  { provider: 'DWD', purpose: { de: 'Wetterwarnungen', en: 'Weather warnings' }, sourceIds: ['dwd-warnings', 'dwd-radar'] },
  { provider: 'Open-Meteo', purpose: { de: 'Wetter', en: 'Weather' }, sourceIds: ['open-meteo', 'open-meteo-marine'] },
  { provider: 'PEGELONLINE', purpose: { de: 'Wasserstände', en: 'Water levels' }, sourceIds: ['pegelonline'] },
  { provider: 'BfS ODL', purpose: { de: 'Strahlungsmessungen', en: 'Radiation measurements' }, sourceIds: ['bfs-odl'] },
  { provider: 'Umweltbundesamt', purpose: { de: 'Luftqualität', en: 'Air quality' }, sourceIds: ['uba-air'] },
  { provider: 'IODA', purpose: { de: 'Internetstörungen', en: 'Internet outages' }, sourceIds: ['ioda'] },
  { provider: 'Cloudflare Radar', purpose: { de: 'Netzwerkverfügbarkeit', en: 'Network availability' }, sourceIds: ['cloudflare-radar'] },
  { provider: 'GPSJam', purpose: { de: 'Regionale Navigationsstörungen', en: 'Regional navigation interference' }, sourceIds: ['gpsjam'] },
  { provider: 'Windy Webcams', purpose: { de: 'Webcam-Verzeichnis', en: 'Webcam directory' }, sourceIds: ['windy'] },
  { provider: 'ADSB.lol', purpose: { de: 'Flugverkehr', en: 'Air traffic' }, sourceIds: ['adsblol'] },
  { provider: 'Wingbits', purpose: { de: 'Flugzeuginformationen', en: 'Aircraft information' }, sourceIds: ['wingbits'] },
  { provider: 'VesselFinder', purpose: { de: 'Schiffsverkehr', en: 'Vessel traffic' }, sourceIds: ['vesselfinder-embed', 'vesselfinder-api'] },
  { provider: 'AISHub', purpose: { de: 'AIS-Daten', en: 'AIS data' }, sourceIds: ['aishub'] },
  { provider: 'Digitraffic', purpose: { de: 'Regionale Schifffahrt', en: 'Regional shipping' }, sourceIds: ['digitraffic-ais', 'digitraffic-ports', 'digitraffic-cams'] },
  { provider: 'IMF PortWatch', purpose: { de: 'Seehandel', en: 'Maritime trade' }, sourceIds: ['imf-portwatch'] },
  { provider: 'World Bank', purpose: { de: 'Wirtschaftsstatistiken', en: 'Economic statistics' }, sourceIds: ['worldbank', 'worldbank-commodities'] },
  { provider: 'Eurostat', purpose: { de: 'Europäische Statistiken', en: 'European statistics' }, sourceIds: ['eurostat'] },
  { provider: 'RSS und Atom', purpose: { de: 'Nachrichtenfeeds', en: 'News feeds' }, sourceIds: ['news-*'] },
  {
    provider: 'Anthropic', purpose: { de: 'KI-Analyse', en: 'AI analysis' }, sourceIds: ['anthropic'],
    pending: { de: 'Der Adapter gehört zum Paket GOTHAM AI (L-AI) und ist noch nicht registriert.', en: 'The adapter belongs to the GOTHAM AI package (L-AI) and is not registered yet.' },
  },
];

export interface ProviderSource { id: string; name: string; access: SourceAccess; note: Bi | null }
export interface ProviderRow {
  provider: string; purpose: Bi;
  /**
   * free: mindestens eine frei nutzbare Quelle · key: nur mit Schlüssel · paid: nur kostenpflichtig ·
   * unavailable: geprüft, nicht nutzbar (Grund in `reason`) · missing: keine Quelle registriert
   */
  status: SourceAccess | 'missing';
  sources: ProviderSource[];
  /** Grund, wenn der Anbieter nicht oder nur eingeschränkt nutzbar ist */
  reason: Bi | null;
}

function resolve(pattern: string): ProviderSource[] {
  const defs = pattern.endsWith('*')
    ? [...registry.sources.values()].filter((d) => d.id.startsWith(pattern.slice(0, -1)))
    : [registry.sources.get(pattern)].filter((d) => d != null);
  return defs.map((d) => ({ id: d.id, name: d.name, access: d.access, note: d.accessNote ?? null }));
}

/** Tabelle „Anbieter → vorhandene Quelle(n) oder Grund“ gegen die tatsächlich registrierten Quellen */
export function providerTable(): ProviderRow[] {
  return PROVIDERS.map((p): ProviderRow => {
    const sources = p.sourceIds.flatMap(resolve);
    if (!sources.length) {
      return { provider: p.provider, purpose: p.purpose, status: 'missing', sources, reason: p.pending ?? { de: 'Keine Quelle registriert.', en: 'No source registered.' } };
    }
    const best = (['free', 'key', 'paid', 'unavailable'] as SourceAccess[]).find((a) => sources.some((s) => s.access === a))!;
    // der Grund kommt von der Quelle, die den Zugang begrenzt: bei nicht nutzbaren von der ersten, sonst von der mit Schlüssel
    const limiting = best === 'free' ? null : sources.find((s) => s.access === best && s.note) ?? null;
    return { provider: p.provider, purpose: p.purpose, status: best, sources, reason: limiting?.note ?? null };
  });
}

/** Die Tabelle als Markdown für `docs/DATENQUELLEN.md` */
export function providerTableMarkdown(rows = providerTable()): string {
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const status = (r: ProviderRow) => (r.status === 'missing' ? tr('nicht eingebaut', 'not built in') : tr(ACCESS_LABEL[r.status].de, ACCESS_LABEL[r.status].en));
  const sources = (r: ProviderRow) => {
    if (!r.sources.length) return '–';
    if (r.sources.length > 8) return tr(`${r.sources.length} Quellen (${r.sources.filter((s) => s.access === 'free').length} frei)`, `${r.sources.length} sources (${r.sources.filter((s) => s.access === 'free').length} free)`);
    return r.sources.map((s) => `\`${s.id}\`${s.access === 'free' ? '' : ` (${tr(ACCESS_LABEL[s.access].de, ACCESS_LABEL[s.access].en)})`}`).join(', ');
  };
  const head = [tr('Anbieter', 'Provider'), tr('Zweck', 'Purpose'), tr('Stand', 'Status'), tr('Quelle(n) in der App', 'Source(s) in the app'), tr('Grund oder Einschränkung', 'Reason or limitation')];
  return [
    `| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${cell(r.provider)} | ${cell(tr(r.purpose.de, r.purpose.en))} | ${status(r)} | ${cell(sources(r))} | ${cell(r.reason ? tr(r.reason.de, r.reason.en) : '')} |`),
  ].join('\n');
}
