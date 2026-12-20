/**
 * Ebenen aus EMODnet Human Activities (Paket SEA2): Schiffsverkehrsdichte als Jahresmittel (WMS-Kacheln), Hafenstatistik der
 * EU-Häfen, Offshore-Windparks, Offshore-Öl- und Gasanlagen und Schiffswracks (WFS). Keine Live-Positionen: Jeder Datensatz
 * nennt seinen Stand (Jahrgang, Bezugsjahr, letzte Änderung). Lizenz CC BY 4.0, Nachweis „EMODnet Human Activities“.
 */
import { create } from 'zustand';
import { locale, tr } from '@/core/i18n';
import type { BBox, Bi, GeoItem, LayerContext, RasterSpec } from '@/core/types';
import {
  densityTiles, EMODNET_SOURCE, fetchDensityInfo, fetchFeatures, probeDensityTile,
} from '@/sources/emodnet.source';
import {
  aggregatePorts, PORT_FIELDS, readPlatform, readPortRow, readWindFarm, readWreck, WRECK_FIELDS,
  type DensityInfo, type LegendStop, type Platform, type PortTraffic, type PortTrafficSet, type WindFarm, type Wreck,
} from './emodnet-parse';

export const EMODNET_NAME = 'EMODnet Human Activities';
export const EMODNET_ATTRIBUTION = 'EMODnet Human Activities (CC BY 4.0)';
/** Wracks: Obergrenze je Abruf; der Dienst hat weltweit rund 67.000 */
export const WRECK_LIMIT = 5000;

/* ── Legenden für die Oberfläche ──────────────────────────────────────── */
/**
 * Farbstufen der Dichte, wie sie der Dienst am 18.12.2026 meldete (GetLegendGraphic, JSON; Test gegen die Probe):
 * Stunden je km² und Monat, Jahresmittel. Unter 0,5 zeichnet der Dienst nichts.
 */
export const DENSITY_LEGEND: { unit: Bi; stops: LegendStop[]; note: Bi } = {
  unit: { de: 'Stunden je km² und Monat (Jahresmittel)', en: 'hours per km² per month (annual average)' },
  stops: [
    { value: 0, color: '#0B2C7A', opacity: 0 }, { value: 0.5, color: '#20998F', opacity: 1 }, { value: 2, color: '#00DB00', opacity: 1 },
    { value: 5, color: '#FFFF00', opacity: 1 }, { value: 10, color: '#EDA113', opacity: 1 }, { value: 20, color: '#DD3A1B', opacity: 1 },
    { value: 100, color: '#9B1800', opacity: 1 },
  ],
  note: {
    de: 'Aufenthaltsdauer aller Schiffe mit AIS in 1-km-Zellen, aus gekauften AIS-Daten (CLS, ORBCOMM, vesseltracker.com). Keine Live-Positionen.',
    en: 'Time spent by all AIS-equipped ships in 1 km cells, from purchased AIS data (CLS, ORBCOMM, vesseltracker.com). No live positions.',
  },
};

const L = (de: string, en: string): Bi => ({ de, en });

/** Status der Windparks: Beschriftung und Farbe (Tokens der Palette) */
export const WINDFARM_STATUS: Record<string, { label: Bi; color: string }> = {
  Production: { label: L('In Betrieb', 'In operation'), color: 'var(--series-3)' },
  Construction: { label: L('Im Bau', 'Under construction'), color: 'var(--warn)' },
  Approved: { label: L('Genehmigt', 'Approved'), color: 'var(--series-5)' },
  Planned: { label: L('Geplant', 'Planned'), color: 'var(--text-2)' },
  'Test site': { label: L('Testfeld', 'Test site'), color: 'var(--series-4)' },
  Dismantled: { label: L('Rückgebaut', 'Dismantled'), color: 'var(--text-3)' },
};

export const PLATFORM_STATUS: Record<string, { label: Bi; color: string }> = {
  Operational: { label: L('In Betrieb', 'Operational'), color: 'var(--series-6)' },
  'Under construction': { label: L('Im Bau', 'Under construction'), color: 'var(--warn)' },
  'Closed down': { label: L('Stillgelegt', 'Closed down'), color: 'var(--text-2)' },
  Decommissioned: { label: L('Außer Dienst gestellt', 'Decommissioned'), color: 'var(--text-3)' },
  Removed: { label: L('Entfernt', 'Removed'), color: 'var(--text-3)' },
};

export const PRODUCTION_LABEL: Record<string, Bi> = {
  'Crude Oil': L('Erdöl', 'Crude oil'), 'Natural Gas': L('Erdgas', 'Natural gas'), Condensate: L('Kondensat', 'Condensate'),
};

export const WRECK_CATEGORY: Record<string, { label: Bi; color: string }> = {
  'Dangerous wreck': { label: L('Gefährliches Wrack', 'Dangerous wreck'), color: 'var(--critical)' },
  'Non-dangerous wreck': { label: L('Ungefährliches Wrack', 'Non-dangerous wreck'), color: 'var(--info)' },
  'Wreck showing any portion of hull or superstructure': { label: L('Wrack, Rumpf oder Aufbauten sichtbar', 'Wreck, hull or superstructure showing'), color: 'var(--warn)' },
  'Wreck showing mast/masts': { label: L('Wrack, Mast sichtbar', 'Wreck, mast showing'), color: 'var(--warn)' },
  'Distributed remains of wreck': { label: L('Verstreute Wrackreste', 'Distributed remains of wreck'), color: 'var(--text-2)' },
};

export const WRECK_STATUS: Record<string, Bi> = {
  dead: L('nicht mehr nachgewiesen (bei Vermessungen nicht gefunden)', 'dead (not found in repeated surveys)'),
  lifted: L('gehoben', 'lifted'),
  live: L('nachgewiesen', 'live'),
};

const bi = (b: Bi | undefined, raw: string | null) => (b ? tr(b.de, b.en) : raw);
const n = (v: number | null, digits = 0) => (v == null ? null : v.toLocaleString(locale(), { maximumFractionDigits: digits }));
const km = (m: number | null) => (m == null ? null : tr(`${n(m / 1000, 1)} km vor der Küste`, `${n(m / 1000, 1)} km offshore`));
const base = (now: number) => ({ fetchedAt: now, sourceId: EMODNET_SOURCE, sourceName: EMODNET_NAME });

/* ── Kartenobjekte ────────────────────────────────────────────────────── */
export function windFarmItem(w: WindFarm, fetchedAt: number): GeoItem {
  const st = w.status ? WINDFARM_STATUS[w.status] : undefined;
  return {
    ...base(fetchedAt), id: `${EMODNET_SOURCE}:${w.fid}`, layerId: 'maritime-windfarms', lat: w.lat, lon: w.lon, geometry: w.geometry,
    title: w.name ?? tr('Offshore-Windpark ohne Namen', 'Unnamed offshore wind farm'),
    summary: [
      bi(st?.label, w.status), w.powerMw != null ? `${n(w.powerMw, 1)} MW` : null,
      w.turbines != null ? tr(`${n(w.turbines)} Anlagen`, `${n(w.turbines)} turbines`) : null,
      w.startYear != null ? tr(`ab ${w.startYear}`, `from ${w.startYear}`) : null, km(w.distCoastM),
    ].filter(Boolean).join(' · '),
    status: w.status ?? undefined, category: 'windfarm', color: st?.color, value: w.powerMw ?? undefined, unit: w.powerMw != null ? 'MW' : undefined,
    props: { ...w, geometry: undefined, statusLabel: st?.label ?? null, dataYear: w.updateYear },
  };
}

export function platformItem(p: Platform, fetchedAt: number): GeoItem {
  const st = p.status ? PLATFORM_STATUS[p.status] : undefined;
  return {
    ...base(fetchedAt), id: `${EMODNET_SOURCE}:${p.fid}`, layerId: 'maritime-oil-gas', lat: p.lat, lon: p.lon,
    title: p.name ?? p.platformId ?? tr('Offshore-Anlage', 'Offshore installation'),
    summary: [
      bi(st?.label, p.status), p.production ? bi(PRODUCTION_LABEL[p.production], p.production) : null, p.category, p.operator,
      p.waterDepthM != null ? tr(`Wassertiefe ${n(p.waterDepthM)} m`, `water depth ${n(p.waterDepthM)} m`) : null,
    ].filter(Boolean).join(' · '),
    status: p.status ?? undefined, category: 'oil-gas', color: st?.color,
    props: { icon: 'flame', ...p, statusLabel: st?.label ?? null, productionLabel: p.production ? PRODUCTION_LABEL[p.production] ?? null : null },
  };
}

export function wreckItem(w: Wreck, fetchedAt: number): GeoItem {
  const cat = w.category ? WRECK_CATEGORY[w.category] : undefined;
  return {
    ...base(fetchedAt), id: `${EMODNET_SOURCE}:wreck:${w.wreckId}`, layerId: 'maritime-wrecks', lat: w.lat, lon: w.lon,
    title: w.name ?? bi(cat?.label, w.category) ?? tr('Wrack', 'Wreck'),
    summary: [
      w.name ? bi(cat?.label, w.category) : null, w.type,
      w.depthM != null ? tr(`${n(w.depthM, 1)} m unter der Oberfläche`, `${n(w.depthM, 1)} m below surface`) : null,
      w.sunk ? tr(`gesunken ${w.sunk}`, `sunk ${w.sunk}`) : null, w.status ? bi(WRECK_STATUS[w.status], w.status) : null,
    ].filter(Boolean).join(' · '),
    status: w.status ?? undefined, category: 'wreck', color: cat?.color,
    props: { icon: 'cross', ...w, categoryLabel: cat?.label ?? null, statusLabel: w.status ? WRECK_STATUS[w.status] ?? null : null },
  };
}

export function portTrafficItem(p: PortTraffic, set: Pick<PortTrafficSet, 'year' | 'partialYear'>, fetchedAt: number): GeoItem {
  const partial = set.partialYear != null ? p.byYear.find((y) => y.year === set.partialYear) : undefined;
  return {
    ...base(fetchedAt), id: `${EMODNET_SOURCE}:port:${p.portId}`, layerId: 'maritime-port-traffic', lat: p.lat, lon: p.lon,
    title: p.vessels != null ? tr(`${p.port}: ${n(p.vessels)} Schiffsankünfte (${set.year})`, `${p.port}: ${n(p.vessels)} vessel arrivals (${set.year})`) : p.port,
    summary: [
      p.vessels == null ? tr(`kein Wert für ${set.year}`, `no value for ${set.year}`) : null,
      p.grossTonnageKt != null ? tr(`${n(p.grossTonnageKt)} Tsd. BRZ`, `${n(p.grossTonnageKt)} k GT`) : null,
      partial?.vessels != null ? tr(`${set.partialYear} bisher ${n(partial.vessels)} (teilweise gemeldet)`, `${set.partialYear} so far ${n(partial.vessels)} (partly reported)`) : null,
      p.portId,
    ].filter(Boolean).join(' · '),
    category: 'port-traffic', country: p.country && /^[A-Z]{2}$/.test(p.country) ? p.country : undefined, region: p.country ?? undefined,
    value: p.vessels ?? undefined, unit: '', eventTime: Date.UTC(set.year, 0, 1),
    props: { icon: 'anchor', ...p, referenceYear: set.year, partialYear: set.partialYear },
  };
}

/* ── Ladefunktionen ───────────────────────────────────────────────────── */
type Ctx = Pick<LayerContext, 'signal'>;

/** Alle Windparkflächen Europas (rund 600, 1,8 MB), einen Tag zwischengespeichert */
export async function windFarmLayer(ctx: Ctx): Promise<GeoItem[]> {
  const r = await fetchFeatures('windfarmspoly', {}, readWindFarm, { signal: ctx.signal });
  return r.data.items.map((w) => windFarmItem(w, r.fetchedAt));
}

const PLATFORM_FIELDS = [
  'country', 'platformid', 'current_status', 'name', 'category', 'function', 'operator', 'primary_production', 'production_start', 'valid_from',
  'water_depth', 'coast_dist', 'remarks', 'the_geom',
];

/** Alle Öl- und Gasanlagen (rund 1.600 Punkte) */
export async function platformLayer(ctx: Ctx): Promise<GeoItem[]> {
  const r = await fetchFeatures('platforms', { properties: PLATFORM_FIELDS }, readPlatform, { signal: ctx.signal });
  return r.data.items.map((p) => platformItem(p, r.fetchedAt));
}

/** Wracks im Ausschnitt, höchstens `WRECK_LIMIT`; meldet der Dienst mehr, steht es in der Konsole und im Ergebnis fehlen welche */
export async function wreckLayer(ctx: Pick<LayerContext, 'signal' | 'bbox'>): Promise<GeoItem[]> {
  const r = await fetchFeatures('wwshipwrecks', { bbox: ctx.bbox, properties: WRECK_FIELDS, count: WRECK_LIMIT }, readWreck, { signal: ctx.signal });
  if (r.data.truncated) console.warn(`Wracks: ${r.data.matched} im Ausschnitt, gezeigt ${r.data.items.length} (Obergrenze ${WRECK_LIMIT})`);
  return r.data.items.map((w) => wreckItem(w, r.fetchedAt));
}

/** Zuletzt geladene Hafenstatistik (Bezugsjahr, Teiljahr) für Legende und Inspektor */
export const usePortTrafficInfo = create<{ year: number | null; partialYear: number | null; totals: PortTrafficSet['totals'] }>(() => ({ year: null, partialYear: null, totals: [] }));

/** Schiffsankünfte je Hafen (Eurostat über EMODnet), die letzten Jahre; Bezugsjahr ist das letzte vollständig gemeldete */
export async function portTrafficLayer(ctx: Ctx, now = Date.now()): Promise<GeoItem[]> {
  const from = new Date(now).getUTCFullYear() - 3;
  const r = await fetchFeatures('portvesselsbytype', { cql: `vesseltype='Total' AND year>=${from}`, properties: PORT_FIELDS }, readPortRow, { signal: ctx.signal });
  const set = aggregatePorts(r.data.items);
  usePortTrafficInfo.setState({ year: set?.year ?? null, partialYear: set?.partialYear ?? null, totals: set?.totals ?? [] });
  if (!set) return [];
  return set.ports.map((p) => portTrafficItem(p, set, r.fetchedAt));
}

/** Jahrgang der gezeigten Dichte, für Legende und Beschreibung */
export const useDensityInfo = create<{ info: DensityInfo | null }>(() => ({ info: null }));

/** Hinweis zum Jahrgang: welche Jahre es gibt und welche der Anbieter als lückenhaft nennt */
export function densityNote(info: DensityInfo): Bi {
  const flagged = info.flagged.length ? info.flagged.join(', ') : null;
  return {
    de: `Jahresmittel ${info.year} (verfügbar ${info.years[0]}–${info.years[info.years.length - 1]})${flagged ? `; ${flagged} laut Anbieter mit fehlenden Satellitendaten, deshalb nicht gewählt` : ''}.`,
    en: `Annual average ${info.year} (available ${info.years[0]}–${info.years[info.years.length - 1]})${flagged ? `; ${flagged} with missing satellite data according to the provider, therefore not chosen` : ''}.`,
  };
}

/**
 * Kacheln der Dichte für den gewählten Jahrgang: Jahrgänge aus GetCapabilities, eine Probekachel über den Kern (der Dienst
 * meldet Fehler mit HTTP 200 als XML). Die Karte lädt die Kacheln danach selbst (CSP `connect-src` …/wms).
 */
export async function densityRaster(): Promise<RasterSpec> {
  const { data: info } = await fetchDensityInfo();
  await probeDensityTile(info.year);
  useDensityInfo.setState({ info });
  // Web-Mercator reicht bis etwa 85° N/S; die Angabe des Dienstes geht darüber hinaus
  const b = info.bounds;
  const bounds: BBox | undefined = b ? [b[0], Math.max(-85, b[1]), b[2], Math.min(85, b[3])] : undefined;
  return {
    tiles: [densityTiles(info.year)], tileSize: 256, opacity: 0.75, bounds,
    attribution: `EMODnet Human Activities, Vessel Density ${info.year} (${tr('Jahresmittel', 'annual average')}), CC BY 4.0`,
  };
}
