/**
 * Sanktionen (Bericht B, Abschnitt 4): Regime je Land aus der EU-Sanktionskarte (enthält auch die UN-Regime),
 * dazu die konsolidierten Listen des UN-Sicherheitsrats und des US-Finanzministeriums (OFAC) als Zählung je Regime
 * bzw. Programm. Einzelne gelistete Personen werden nicht angezeigt; dafür ist die Suche zuständig.
 */
import { tr } from '@/core/i18n';
import { htmlToText, parseDate } from '@/core/parse';
import { fetchSource, type SourceResult } from '@/core/source';
import type { SourceDef } from '@/core/types';

/* ── EU-Sanktionskarte ────────────────────────────────────────────────── */
const EU_MAP = 'https://www.sanctionsmap.eu/api/v1/regime';

export interface SanctionRegime {
  id: string;
  title: string;
  /** ISO alpha-2; thematische Regime (Terrorismus, Cyber, Menschenrechte) haben kein Land */
  country: string | null;
  countryName: string | null;
  /** Wer die Maßnahmen beschlossen hat: „EU“ oder „UN“ (umgesetzt durch die EU) */
  adoptedBy: string | null;
  acronym: string | null;
  amendedAt: number | null;
  expiresAt: number | null;
  notes: string | null;
  legalActs: { title: string; number: string | null; url: string | null }[];
  url: string;
}

const seconds = (v: unknown): number | null => (typeof v === 'number' && v > 0 ? v * 1000 : typeof v === 'string' && /^\d{9,10}$/.test(v) ? Number(v) * 1000 : parseDate(v as string | null));

export function parseEuSanctions(body: any): SanctionRegime[] {
  if (!Array.isArray(body?.data)) throw new Error('Sanktionskarte: data fehlt');
  return body.data.flatMap((r: any) => {
    const id = r?.id != null ? String(r.id) : '';
    const title = typeof r?.specification === 'string' ? r.specification.trim() : '';
    if (!id || !title) return [];
    const country = r.country?.data?.code;
    return [{
      id, title,
      country: typeof country === 'string' && /^[A-Z]{2}$/i.test(country) ? country.toUpperCase() : null,
      countryName: typeof r.country?.data?.title === 'string' ? r.country.data.title : null,
      adoptedBy: typeof r.adopted_by?.data?.title === 'string' ? r.adopted_by.data.title : null,
      acronym: typeof r.acronym === 'string' && r.acronym.trim() ? r.acronym.trim() : null,
      amendedAt: seconds(r.amendment), expiresAt: seconds(r.expiration),
      notes: typeof r.notes === 'string' && r.notes.trim() ? htmlToText(r.notes).replace(/\s+/g, ' ').trim() : null,
      legalActs: (Array.isArray(r.legal_acts?.data) ? r.legal_acts.data : []).map((a: any) => ({
        title: String(a?.title ?? '').trim(), number: a?.number ? String(a.number) : null, url: typeof a?.url === 'string' ? a.url : null,
      })).filter((a: { title: string }) => a.title),
      url: `https://www.sanctionsmap.eu/#/main/details/${encodeURIComponent(id)}`,
    }];
  });
}

export const fetchEuSanctions = (signal?: AbortSignal, cacheTtlSec = 86_400): Promise<SourceResult<SanctionRegime[]>> =>
  fetchSource('eu-sanctionsmap', { url: EU_MAP, expect: 'json', signal, cacheTtlSec, timeoutMs: 45_000, validate: (b) => parseEuSanctions(b) });

/* ── UN-Sicherheitsrat ────────────────────────────────────────────────── */
const UN_LIST = 'https://scsanctions.un.org/resources/xml/en/consolidated.xml';

export interface ListSummary {
  /** Stand der Liste laut Anbieter */
  generatedAt: number | null;
  individuals: number; entities: number;
  /** Einträge je Regime (UN) bzw. Programm (OFAC) */
  byRegime: Record<string, number>;
}

const tagText = (block: string, tag: string) => [...block.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map((m) => m[1].trim()).filter(Boolean);

/** Zählt Einträge der konsolidierten UN-Liste, ohne das 2-MB-Dokument als Baum aufzubauen. */
export function parseUnSanctions(xml: string): ListSummary {
  const root = /<CONSOLIDATED_LIST\b[^>]*>/.exec(xml);
  if (!root) throw new Error('UN-Liste: CONSOLIDATED_LIST fehlt');
  const out: ListSummary = { generatedAt: parseDate(/dateGenerated="([^"]+)"/.exec(root[0])?.[1] ?? null), individuals: 0, entities: 0, byRegime: {} };
  for (const [tag, key] of [['INDIVIDUAL', 'individuals'], ['ENTITY', 'entities']] as const) {
    for (const m of xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))) {
      out[key]++;
      for (const regime of tagText(m[1], 'UN_LIST_TYPE')) out.byRegime[regime] = (out.byRegime[regime] ?? 0) + 1;
    }
  }
  return out;
}

export const fetchUnSanctions = (signal?: AbortSignal, cacheTtlSec = 86_400): Promise<SourceResult<ListSummary>> =>
  fetchSource('un-sanctions', { url: UN_LIST, expect: 'xml', signal, cacheTtlSec, timeoutMs: 90_000, validate: (b) => parseUnSanctions(b) });

/* ── OFAC SDN ─────────────────────────────────────────────────────────── */
const OFAC = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML';

export function parseOfacSdn(xml: string): ListSummary & { recordCount: number | null } {
  if (!/<sdnList\b/.test(xml)) throw new Error('OFAC: sdnList fehlt');
  const date = /<Publish_Date>([^<]+)<\/Publish_Date>/.exec(xml)?.[1];
  const md = date && /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date.trim());
  const out = {
    generatedAt: md ? Date.UTC(+md[3], +md[1] - 1, +md[2]) : null, individuals: 0, entities: 0, byRegime: {} as Record<string, number>,
    recordCount: Number(/<Record_Count>(\d+)<\/Record_Count>/.exec(xml)?.[1]) || null,
  };
  for (const m of xml.matchAll(/<sdnEntry>([\s\S]*?)<\/sdnEntry>/g)) {
    const type = /<sdnType>([^<]+)<\/sdnType>/.exec(m[1])?.[1];
    if (type === 'Individual') out.individuals++;
    else out.entities++;
    for (const program of tagText(m[1], 'program')) out.byRegime[program] = (out.byRegime[program] ?? 0) + 1;
  }
  return out;
}

export const fetchOfacSdn = (signal?: AbortSignal, cacheTtlSec = 86_400): Promise<SourceResult<ReturnType<typeof parseOfacSdn>>> =>
  fetchSource('ofac-sdn', { url: OFAC, expect: 'xml', signal, cacheTtlSec, timeoutMs: 120_000, validate: (b) => parseOfacSdn(b) });

/* ── OpenSanctions (Massendaten, nicht kommerziell) ───────────────────── */
const OPENSANCTIONS = 'https://data.opensanctions.org/datasets/latest/index.json';

export interface OpenSanctionsDataset { name: string; title: string; entities: number; updatedAt: number | null; version: string | null }
export function parseOpenSanctionsIndex(body: any, name = 'sanctions'): OpenSanctionsDataset {
  const list: any[] = Array.isArray(body?.datasets) ? body.datasets : body?.name ? [body] : [];
  if (!list.length) throw new Error('OpenSanctions: datasets fehlt');
  const d = list.find((x) => x?.name === name);
  if (!d) throw new Error(`OpenSanctions: Datensatz ${name} fehlt`);
  return { name, title: String(d.title ?? name), entities: Number(d.entity_count) || 0, updatedAt: parseDate(d.updated_at ? `${d.updated_at}Z` : null), version: d.version ? String(d.version) : null };
}
export const fetchOpenSanctions = (signal?: AbortSignal): Promise<SourceResult<OpenSanctionsDataset>> =>
  fetchSource('opensanctions', { url: OPENSANCTIONS, expect: 'json', signal, cacheTtlSec: 86_400, timeoutMs: 60_000, validate: (b) => parseOpenSanctionsIndex(b) });

/* ── Definitionen ─────────────────────────────────────────────────────── */
const listed = (s: ListSummary) => tr(`${s.individuals} Personen, ${s.entities} Organisationen in ${Object.keys(s.byRegime).length} Regimen`, `${s.individuals} individuals, ${s.entities} entities in ${Object.keys(s.byRegime).length} regimes`);

export default [
  {
    id: 'eu-sanctionsmap', name: 'EU-Sanktionskarte', publisher: 'Europäische Kommission (EU Sanctions Map)', category: 'registry', access: 'free',
    purpose: { de: 'Sanktionsregime der EU und der UN je Land mit Rechtsakten', en: 'EU and UN sanctions regimes per country with legal acts' },
    homepage: 'https://www.sanctionsmap.eu/', license: 'Weiterverwendung der EU mit Quellenangabe (nicht geprüft)', attribution: 'EU Sanctions Map (sanctionsmap.eu)',
    accessNote: {
      de: 'Nicht dokumentierte Schnittstelle der Karte; Aufbau kann sich ändern. Regime gelten je Land, nicht je Person.',
      en: 'Undocumented interface of the map; its structure may change. Regimes apply per country, not per person.',
    },
    intervalSec: 86_400, minIntervalSec: 3600, timeoutMs: 45_000,
    async test() {
      const { data } = await fetchEuSanctions(undefined, 0);
      return { ok: true, count: data.length, message: tr(`${data.length} Regime, ${new Set(data.map((r) => r.country).filter(Boolean)).size} Länder`, `${data.length} regimes, ${new Set(data.map((r) => r.country).filter(Boolean)).size} countries`) };
    },
  },
  {
    id: 'un-sanctions', name: 'UN-Sanktionsliste', publisher: 'Sicherheitsrat der Vereinten Nationen', category: 'registry', access: 'free',
    purpose: { de: 'Konsolidierte Liste des UN-Sicherheitsrats (Zählung je Regime)', en: 'Consolidated UN Security Council list (count per regime)' },
    homepage: 'https://www.un.org/securitycouncil/content/un-sc-consolidated-list', license: 'Nutzungsbedingungen der UN, frei mit Quellenangabe (nicht geprüft)',
    attribution: 'United Nations Security Council Consolidated List',
    accessNote: { de: 'Rund 2 MB XML, täglich neu erzeugt.', en: 'About 2 MB of XML, regenerated daily.' },
    intervalSec: 86_400, minIntervalSec: 3600, timeoutMs: 90_000,
    async test() {
      const { data } = await fetchUnSanctions(undefined, 0);
      return { ok: true, count: data.individuals + data.entities, message: listed(data) };
    },
  },
  {
    id: 'ofac-sdn', name: 'OFAC SDN-Liste', publisher: 'U.S. Department of the Treasury, OFAC', category: 'registry', access: 'free', defaultEnabled: false,
    purpose: { de: 'Sanktionsliste der USA (Zählung je Programm)', en: 'US sanctions list (count per programme)' },
    homepage: 'https://sanctionssearch.ofac.treas.gov/', license: 'Public Domain (US Government)', attribution: 'U.S. Treasury OFAC, SDN List',
    accessNote: { de: 'Rund 7,5 MB XML; deshalb standardmäßig aus.', en: 'About 7.5 MB of XML; therefore off by default.' },
    intervalSec: 86_400, minIntervalSec: 3600, timeoutMs: 120_000,
    async test() {
      const { data } = await fetchOfacSdn(undefined, 0);
      return { ok: true, count: data.individuals + data.entities, message: listed(data) };
    },
  },
  {
    id: 'opensanctions', name: 'OpenSanctions (Massendaten)', publisher: 'OpenSanctions.org', category: 'registry', access: 'free', defaultEnabled: false,
    purpose: { de: 'Umfang und Stand der zusammengeführten Sanktionslisten', en: 'Size and date of the consolidated sanctions lists' },
    homepage: 'https://www.opensanctions.org/', license: 'CC BY-NC 4.0 (nur nicht kommerziell)', attribution: 'OpenSanctions.org',
    accessNote: {
      de: 'Massendaten nur für nicht kommerzielle Nutzung; die Such-API verlangt einen Schlüssel und ist nicht angebunden. Index rund 2 MB, standardmäßig aus.',
      en: 'Bulk data for non-commercial use only; the search API needs a key and is not connected. Index about 2 MB, off by default.',
    },
    intervalSec: 86_400, minIntervalSec: 3600, timeoutMs: 60_000,
    async test() {
      const { data } = await fetchOpenSanctions();
      return { ok: true, count: data.entities, message: tr(`${data.title}: ${data.entities} Einträge`, `${data.title}: ${data.entities} entities`) };
    },
  },
] satisfies SourceDef[] as SourceDef[];
