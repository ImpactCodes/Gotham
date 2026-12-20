/**
 * EMODnet Human Activities (https://emodnet.ec.europa.eu/en/human-activities, Lizenz CC BY 4.0): Auswertung der Antworten
 * von WFS (GeoJSON) und WMS (GetCapabilities), ohne Abruf. Geprüft am 18.12.2026 gegen GetCapabilities,
 * DescribeFeatureType und echte Abfragen; Proben `docs/research/samples/emodnet_*`.
 *
 * Fehlende Werte stehen beim Anbieter teils als Zeichenkette „n/a“; sie werden zu `null`, nie zu 0.
 */
import type { BBox } from '@/core/types';

export interface FeaturePage<T> {
  items: T[];
  /** Treffer laut Dienst (`numberMatched`); null, wenn er keine Zahl nennt */
  matched: number | null;
  /** mehr Treffer als geliefert (Obergrenze `count` erreicht) */
  truncated: boolean;
}

/** GeoJSON-FeatureCollection des WFS; eine Ausnahme- oder HTML-Seite ist ein Fehler, eine leere Liste „keine Treffer“ */
export function readFeatures<T>(body: any, read: (f: any) => T | null): FeaturePage<T> {
  if (!body || typeof body !== 'object' || body.type !== 'FeatureCollection' || !Array.isArray(body.features)) {
    throw new Error('keine GeoJSON-FeatureCollection');
  }
  const items: T[] = [];
  for (const f of body.features) {
    const item = read(f);
    if (item) items.push(item);
  }
  const matched = Number.isFinite(body.numberMatched) ? Number(body.numberMatched) : Number.isFinite(body.totalFeatures) ? Number(body.totalFeatures) : null;
  return { items, matched, truncated: matched != null && matched > body.features.length };
}

/* ── Werte ────────────────────────────────────────────────────────────── */
const text = (v: unknown): string | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).trim();
  return !s || /^(?:n\/a|na|null|none|unknown|-)$/i.test(s) ? null : s;
};
const num = (v: unknown): number | null => {
  const s = text(v);
  if (s == null) return null;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const year = (v: unknown): number | null => {
  const n = num(v);
  return n != null && Number.isInteger(n) && n >= 1800 && n <= 2100 ? n : null;
};
/** „19761005“ oder „1976“ → ISO-Datum bzw. Jahr; Unplausibles → null */
export function datePart(v: unknown): string | null {
  const s = text(v);
  if (!s) return null;
  const m = /^(\d{4})(\d{2})?(\d{2})?$/.exec(s);
  if (!m) return null;
  const [, y, mo, d] = m;
  if (Number(y) < 1500 || Number(y) > 2100 || (mo && (Number(mo) < 1 || Number(mo) > 12)) || (d && (Number(d) < 1 || Number(d) > 31))) return null;
  return [y, mo, d].filter(Boolean).join('-');
}

/* ── Geometrie ────────────────────────────────────────────────────────── */
type Position = [number, number];
const isPos = (p: unknown): p is Position =>
  Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0] as number) <= 180 && Math.abs(p[1] as number) <= 90;

export function pointOf(g: any): { lat: number; lon: number } | null {
  if (g?.type !== 'Point' || !isPos(g.coordinates)) return null;
  return { lon: g.coordinates[0], lat: g.coordinates[1] };
}

/** Fläche (Polygon oder MultiPolygon) mit gültigen Koordinaten und einem Punkt darauf (Mittel der Außenlinie des größten Teils) */
export function areaOf(g: any): { geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon; lat: number; lon: number } | null {
  const polys: Position[][][] = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : [];
  if (!Array.isArray(polys) || !polys.length) return null;
  for (const poly of polys) {
    if (!Array.isArray(poly) || !poly.length || !poly.every((ring) => Array.isArray(ring) && ring.length >= 4 && ring.every(isPos))) return null;
  }
  const outer = polys.map((p) => p[0]).sort((a, b) => b.length - a.length)[0];
  const ring = outer.slice(0, -1);
  const lon = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  const lat = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  return { geometry: g as GeoJSON.Polygon | GeoJSON.MultiPolygon, lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
}

/* ── Offshore-Windparks (`emodnet:windfarmspoly`) ─────────────────────── */
export interface WindFarm {
  /** Kennung des Dienstes (`windfarmspoly.12`) */
  fid: string;
  name: string | null;
  country: string | null;
  /** Approved, Planned, Dismantled, Construction, Production, Test site (wie geliefert) */
  status: string | null;
  powerMw: number | null;
  turbines: number | null;
  /** Inbetriebnahme bzw. geplantes Jahr laut Datensatz */
  startYear: number | null;
  /** Jahr der letzten Aktualisierung des Eintrags */
  updateYear: number | null;
  installation: string | null;
  distCoastM: number | null;
  areaKm2: number | null;
  notes: string | null;
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
  lat: number;
  lon: number;
}

export function readWindFarm(f: any): WindFarm | null {
  const area = areaOf(f?.geometry);
  if (!area || typeof f.id !== 'string') return null;
  const p = f.properties ?? {};
  return {
    fid: f.id, name: text(p.name), country: text(p.country), status: text(p.status), powerMw: num(p.power_mw), turbines: num(p.n_turbines),
    startYear: year(p.year), updateYear: year(p.updateyear), installation: text(p.type_inst), distCoastM: num(p.dist_coast), areaKm2: num(p.area_sqkm),
    notes: text(p.notes), ...area,
  };
}

/* ── Offshore-Öl- und Gasanlagen (`emodnet:platforms`) ────────────────── */
export interface Platform {
  fid: string;
  platformId: string | null;
  name: string | null;
  country: string | null;
  /** Operational, Under construction, Closed down, Decommissioned, Removed (wie geliefert) */
  status: string | null;
  category: string | null;
  function: string | null;
  operator: string | null;
  /** Crude Oil, Natural Gas, Condensate */
  production: string | null;
  productionStart: string | null;
  validFrom: string | null;
  waterDepthM: number | null;
  distCoastM: number | null;
  remarks: string | null;
  lat: number;
  lon: number;
}

export function readPlatform(f: any): Platform | null {
  const pt = pointOf(f?.geometry);
  if (!pt || typeof f.id !== 'string') return null;
  const p = f.properties ?? {};
  return {
    fid: f.id, platformId: text(p.platformid), name: text(p.name), country: text(p.country), status: text(p.current_status), category: text(p.category),
    function: text(p.function), operator: text(p.operator), production: text(p.primary_production), productionStart: datePart(p.production_start),
    validFrom: datePart(p.valid_from), waterDepthM: num(p.water_depth), distCoastM: num(p.coast_dist), remarks: text(p.remarks), ...pt,
  };
}

/* ── Schiffswracks (`emodnet:wwshipwrecks`, UK Hydrographic Office) ───── */
export interface Wreck {
  wreckId: string;
  name: string | null;
  /** Dangerous wreck, Non-dangerous wreck, … (wie geliefert) */
  category: string | null;
  /** dead (nicht mehr nachgewiesen), lifted (gehoben); sonst null */
  status: string | null;
  /** geringste Tiefe über dem Wrack in Metern */
  depthM: number | null;
  depthQuality: string | null;
  waterDepthM: number | null;
  type: string | null;
  flag: string | null;
  lengthM: number | null;
  beamM: number | null;
  tonnage: number | null;
  tonnageType: string | null;
  cargo: string | null;
  sunk: string | null;
  circumstances: string | null;
  lastAmended: string | null;
  lat: number;
  lon: number;
}

/** Felder, die der Abruf anfordert (`propertyName`); der Rest des Datensatzes bleibt beim Anbieter */
export const WRECK_FIELDS = [
  'wreck_id', 'wreck_cate', 'status', 'depth', 'depth_qual', 'water_dept', 'name', 'type', 'flag', 'length', 'width', 'tonnage', 'tonnage_ty', 'cargo',
  'date_sunk', 'circumstan', 'last_amend', 'the_geom',
] as const;

export function readWreck(f: any): Wreck | null {
  const pt = pointOf(f?.geometry);
  const p = f?.properties ?? {};
  const wreckId = text(p.wreck_id);
  if (!pt || !wreckId) return null;
  return {
    wreckId, name: text(p.name), category: text(p.wreck_cate), status: text(p.status), depthM: num(p.depth), depthQuality: text(p.depth_qual),
    waterDepthM: num(p.water_dept), type: text(p.type), flag: text(p.flag), lengthM: num(p.length), beamM: num(p.width), tonnage: num(p.tonnage),
    tonnageType: text(p.tonnage_ty), cargo: text(p.cargo), sunk: datePart(p.date_sunk), circumstances: text(p.circumstan), lastAmended: datePart(p.last_amend), ...pt,
  };
}

/* ── Hafenstatistik (`emodnet:portvesselsbytype`, Schiffstyp „Total“) ─── */
export interface PortTrafficRow { portId: string; port: string; country: string | null; year: number; vessels: number | null; grossTonnageKt: number | null; lat: number; lon: number }

export const PORT_FIELDS = ['port', 'port_id', 'country', 'year', 'nofvessels', 'gross_tonnage__gt_thousand', 'the_geom'] as const;

export function readPortRow(f: any): PortTrafficRow | null {
  const pt = pointOf(f?.geometry);
  const p = f?.properties ?? {};
  const portId = text(p.port_id), port = text(p.port), y = year(p.year);
  if (!pt || !portId || !port || y == null) return null;
  return { portId, port, country: text(p.country), year: y, vessels: num(p.nofvessels), grossTonnageKt: num(p.gross_tonnage__gt_thousand), ...pt };
}

export interface PortTraffic {
  portId: string;
  port: string;
  country: string | null;
  lat: number;
  lon: number;
  /** Schiffsankünfte im Bezugsjahr; null, wenn der Hafen dafür keinen Wert meldet */
  vessels: number | null;
  grossTonnageKt: number | null;
  year: number;
  /** alle geladenen Jahre dieses Hafens */
  byYear: { year: number; vessels: number | null; grossTonnageKt: number | null }[];
}

export interface PortTrafficSet {
  ports: PortTraffic[];
  /** letztes vollständiges Jahr (Bezugsjahr der Werte) */
  year: number;
  /** jüngeres Jahr, das nur teilweise gemeldet ist (Summe unter drei Vierteln des Vorjahrs); null, wenn keins */
  partialYear: number | null;
  /** Summe aller Häfen je Jahr, Grundlage der Einschätzung */
  totals: { year: number; vessels: number; ports: number }[];
}

/**
 * Häfen mit Schiffsankünften. Der Anbieter summiert vierteljährliche Eurostat-Meldungen je Jahr; das jüngste Jahr ist oft erst
 * teilweise gemeldet (Hamburg 2025: 1.622 gegenüber 6.785 im Jahr 2024). Bezugsjahr ist deshalb das jüngste Jahr, dessen Summe
 * über alle Häfen mindestens drei Viertel des Vorjahrs erreicht; ein jüngeres Jahr darunter heißt „teilweise gemeldet“.
 */
export function aggregatePorts(rows: PortTrafficRow[]): PortTrafficSet | null {
  if (!rows.length) return null;
  const totals = new Map<number, { vessels: number; ports: number }>();
  for (const r of rows) {
    const t = totals.get(r.year) ?? { vessels: 0, ports: 0 };
    if (r.vessels != null) { t.vessels += r.vessels; t.ports++; }
    totals.set(r.year, t);
  }
  const years = [...totals.keys()].sort((a, b) => b - a);
  let year = years[years.length - 1];
  let partialYear: number | null = null;
  for (const y of years) {
    const prev = totals.get(y - 1);
    if (!prev || totals.get(y)!.vessels >= 0.75 * prev.vessels) { year = y; break; }
    partialYear ??= y;
  }
  const byPort = new Map<string, PortTrafficRow[]>();
  for (const r of rows) byPort.set(r.portId, [...(byPort.get(r.portId) ?? []), r]);
  const ports: PortTraffic[] = [];
  for (const [portId, list] of byPort) {
    const ref = list.find((r) => r.year === year);
    const any = ref ?? list[0];
    ports.push({
      portId, port: any.port, country: any.country, lat: any.lat, lon: any.lon, vessels: ref?.vessels ?? null, grossTonnageKt: ref?.grossTonnageKt ?? null, year,
      byYear: list.map((r) => ({ year: r.year, vessels: r.vessels, grossTonnageKt: r.grossTonnageKt })).sort((a, b) => a.year - b.year),
    });
  }
  return {
    ports, year, partialYear,
    totals: years.map((y) => ({ year: y, vessels: totals.get(y)!.vessels, ports: totals.get(y)!.ports })),
  };
}

/* ── Schiffsverkehrsdichte (WMS `vesseldensity_allavg`) ───────────────── */
export const DENSITY_LAYER = 'vesseldensity_allavg';

export interface DensityInfo {
  /** Jahrgänge laut GetCapabilities (Dimension `time`), aufsteigend */
  years: number[];
  /** Jahrgänge, für die der Anbieter Datenverluste nennt */
  flagged: number[];
  /** gewählter Jahrgang: der jüngste ohne genannten Datenverlust, sonst der jüngste */
  year: number;
  /** Ausdehnung laut Dienst (Grad) */
  bounds: BBox | null;
  /** Beschreibung des Anbieters (Englisch) */
  abstract: string;
}

const xmlText = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();

/** Jahrgänge, Ausdehnung und Beschreibung der Dichte-Ebene aus GetCapabilities */
export function readDensityCapabilities(xml: unknown): DensityInfo {
  const doc = typeof xml === 'string' ? xml : '';
  if (!/<WMS_Capabilities[\s>]/.test(doc)) throw new Error('keine WMS-GetCapabilities-Antwort');
  const at = doc.indexOf(`<Name>${DENSITY_LAYER}</Name>`);
  if (at < 0) throw new Error(`Ebene ${DENSITY_LAYER} fehlt im Dienst`);
  const end = doc.indexOf('</Layer>', at);
  const block = doc.slice(at, end < 0 ? undefined : end);
  const dim = /<Dimension[^>]*name="time"[^>]*>([^<]*)<\/Dimension>/.exec(block)?.[1] ?? '';
  const years = [...new Set(dim.split(',').map((s) => /^(\d{4})-01-01/.exec(s.trim())?.[1]).filter(Boolean).map(Number))].sort((a, b) => a - b);
  if (!years.length) throw new Error('keine Jahrgänge in der Zeitdimension');
  const abstract = xmlText(/<Abstract>([\s\S]*?)<\/Abstract>/.exec(block)?.[1] ?? '');
  // „For the 2024 the AIS data provider experienced a loss of satellite data …“
  const flagged = [...abstract.matchAll(/(?:for|in)\s+(?:the\s+)?(\d{4})\b[^.]*\b(?:loss|lack|gap|decrease)\b/gi)].map((m) => Number(m[1])).filter((y) => years.includes(y));
  const clean = years.filter((y) => !flagged.includes(y));
  const box = (k: string) => Number(new RegExp(`<${k}>([^<]+)</${k}>`).exec(block)?.[1]);
  const b: BBox = [box('westBoundLongitude'), box('southBoundLatitude'), box('eastBoundLongitude'), box('northBoundLatitude')];
  return {
    years, flagged: [...new Set(flagged)], year: (clean.length ? clean : years)[(clean.length ? clean : years).length - 1],
    bounds: b.every(Number.isFinite) ? b : null, abstract,
  };
}

/** Farbstufen laut GetLegendGraphic (JSON) des Dienstes, Stunden je km² und Monat; unter 0,5 durchsichtig */
export interface LegendStop { value: number; color: string; opacity: number }

export function readLegend(body: any): LegendStop[] {
  const entries = body?.Legend?.[0]?.rules?.[0]?.symbolizers?.[0]?.Raster?.colormap?.entries;
  if (!Array.isArray(entries) || !entries.length) throw new Error('keine Farbstufen in der Legende');
  return entries.map((e: any) => {
    const value = Number(e?.quantity), color = String(e?.color ?? '');
    if (!Number.isFinite(value) || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error('unlesbare Farbstufe');
    const opacity = e?.opacity == null ? 1 : Number(e.opacity);
    return { value, color: color.toUpperCase(), opacity: Number.isFinite(opacity) ? opacity : 1 };
  });
}
