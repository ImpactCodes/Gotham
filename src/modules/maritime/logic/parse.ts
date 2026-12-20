/**
 * Parser der Schifffahrtsquellen. Jeder wirft bei falscher Struktur (Abruf unbrauchbar); eine leere Liste heißt „keine Treffer".
 * Proben: `docs/research/samples/digitraffic_ais_{locations,vessels}.json`, `digitraffic_ports.json`, `portwatch_ports.json`,
 * `open-meteo_marine.json`.
 */
import { iso3ToIso2 } from '@/core/parse/countries';
import type { Bi } from '@/core/types';
import {
  aisText, cog, decodeEta, dimensions, draught, heading, imoOf, mmsiOf, navStatus, num, positionMode, rateOfTurn, shipType, sog, validImo,
} from './ais';
import type { LocationSnapshot, Port, PortLocation, SeaState, VesselPosition, VesselStatic } from './types';

const isoTime = (v: unknown): number | null => {
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim();
  // Zeitangaben ohne Zone (Open-Meteo mit timezone=GMT) gelten als UTC
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s}Z` : s);
  return Number.isNaN(t) ? null : t;
};
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

/* ── Digitraffic AIS ──────────────────────────────────────────────────── */
/** `GET /api/ais/v1/locations`: GeoJSON, je Schiff die letzte Position */
export function parseLocations(body: any, fetchedAt: number): LocationSnapshot {
  if (body?.type !== 'FeatureCollection' || !Array.isArray(body.features)) throw new Error('keine FeatureCollection mit Schiffspositionen');
  const positions: VesselPosition[] = [];
  let unreadable = 0;
  for (const f of body.features) {
    const p = f?.properties ?? {};
    const mmsi = mmsiOf(p.mmsi ?? f?.mmsi);
    if (!mmsi) { unreadable++; continue; }
    const c = f?.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : [];
    const speed = sog(p.sog);
    positions.push({
      mmsi, lon: num(c[0]), lat: num(c[1]),
      sogKt: speed.kt, sogAtLeast: speed.atLeast, cogDeg: cog(p.cog), headingDeg: heading(p.heading), rot: rateOfTurn(p.rot),
      navStatus: navStatus(p.navStat), positionAccurate: bool(p.posAcc), raim: bool(p.raim), positionMode: positionMode(p.timestamp),
      positionAt: num(p.timestampExternal),
    });
  }
  if (body.features.length && !positions.length) throw new Error(`${unreadable} Positionen ohne gültige MMSI`);
  // Ohne Meldezeit lässt sich das Alter nicht prüfen; alle Positionen ohne Zeit heißt: Format geändert, nicht „keine Schiffe"
  if (positions.length && positions.every((p) => p.positionAt == null)) throw new Error('Positionen ohne Meldezeit (timestampExternal)');
  return { positions, reportedAt: isoTime(body.dataUpdatedTime), fetchedAt };
}

/** `GET /api/ais/v1/vessels`: statische und reisebezogene Daten je MMSI */
export function parseVesselStatics(body: any): VesselStatic[] {
  if (!Array.isArray(body)) throw new Error('Liste der Schiffsstammdaten erwartet');
  const out: VesselStatic[] = [];
  for (const v of body) {
    const mmsi = mmsiOf(v?.mmsi);
    if (!mmsi) continue;
    const updatedAt = num(v.timestamp);
    const imo = imoOf(v.imo);
    const d = draught(v.draught);
    const fix = num(v.posType);
    out.push({
      mmsi, name: aisText(v.name), callSign: aisText(v.callSign), imo, imoValid: imo ? validImo(imo) : null,
      shipType: shipType(v.shipType), destination: aisText(v.destination), draughtM: d.m, draughtAtLeast: d.atLeast,
      eta: decodeEta(v.eta, updatedAt ?? Date.now()),
      dimensions: dimensions(v.referencePointA, v.referencePointB, v.referencePointC, v.referencePointD),
      positionFixType: fix != null && fix > 0 && fix < 15 ? fix : null, updatedAt,
    });
  }
  if (body.length && !out.length) throw new Error('keine Stammdaten mit gültiger MMSI');
  return out;
}

/** Art des Ortungsgeräts (AIS „type of electronic position fixing device") */
export const FIX_TYPE: Record<number, Bi> = {
  1: { de: 'GPS', en: 'GPS' }, 2: { de: 'GLONASS', en: 'GLONASS' }, 3: { de: 'GPS/GLONASS', en: 'GPS/GLONASS' },
  4: { de: 'Loran-C', en: 'Loran-C' }, 5: { de: 'Chayka', en: 'Chayka' },
  6: { de: 'Integriertes Navigationssystem', en: 'Integrated navigation system' }, 7: { de: 'Vermessen (fest)', en: 'Surveyed' },
  8: { de: 'Galileo', en: 'Galileo' },
};

/** `GET /api/port-call/v1/ports`: UN/LOCODE-Orte (SSN). Einträge ohne Geometrie bleiben mit Namen erhalten. */
export function parsePortLocations(body: any): { locations: PortLocation[]; updatedAt: number | null } {
  const fc = body?.ssnLocations;
  if (fc?.type !== 'FeatureCollection' || !Array.isArray(fc.features)) throw new Error('ssnLocations fehlt');
  const locations: PortLocation[] = [];
  for (const f of fc.features) {
    const p = f?.properties ?? {};
    const locode = typeof (p.locode ?? f?.locode) === 'string' ? String(p.locode ?? f.locode).trim().toUpperCase() : '';
    const name = typeof p.locationName === 'string' ? p.locationName.trim() : '';
    if (!/^[A-Z]{2}[A-Z0-9]{3}$/.test(locode) || !name) continue;
    const c = f.geometry?.type === 'Point' ? f.geometry.coordinates : null;
    const lat = num(c?.[1]), lon = num(c?.[0]);
    locations.push({ locode, name, country: typeof p.country === 'string' ? p.country.trim() || null : null, lat, lon });
  }
  return { locations, updatedAt: isoTime(body.dataUpdatedTime ?? fc.dataUpdatedTime) };
}

/* ── IMF PortWatch (ArcGIS FeatureServer) ─────────────────────────────── */
/** ArcGIS meldet Fehler mit HTTP 200 als `{ error: { code, message } }` */
function arcgisFeatures(body: any): any[] {
  if (body?.error) throw new Error(`ArcGIS-Fehler ${body.error.code ?? ''}: ${body.error.message ?? 'ohne Text'}`.trim());
  if (!Array.isArray(body?.features)) throw new Error('features fehlt');
  return body.features;
}

const words = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Eine Seite der Hafendatenbank; `more`: weitere Seiten (`exceededTransferLimit`) */
export function parsePortWatchPorts(body: any, fetchedAt: number): { ports: Port[]; more: boolean; read: number } {
  const features = arcgisFeatures(body);
  const ports: Port[] = [];
  for (const f of features) {
    const a = f?.attributes ?? {};
    const portId = words(a.portid);
    const name = words(a.portname);
    const lat = num(a.lat), lon = num(a.lon);
    if (!portId || !name || lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const iso3 = words(a.ISO3)?.toUpperCase() ?? null;
    const locode = words(a.LOCODE)?.replace(/\s+/g, '').toUpperCase() ?? null;
    ports.push({
      id: `imf-portwatch:${portId}`, portId, name, fullName: words(a.fullname), country: words(a.country), iso2: iso3ToIso2(iso3), iso3,
      continent: words(a.continent), lat, lon, locode: locode && /^[A-Z]{2}[A-Z0-9]{3}$/.test(locode) ? locode : null,
      vesselCount: {
        total: num(a.vessel_count_total), container: num(a.vessel_count_container), dryBulk: num(a.vessel_count_dry_bulk),
        generalCargo: num(a.vessel_count_general_cargo), roro: num(a.vessel_count_RoRo), tanker: num(a.vessel_count_tanker),
      },
      industries: [a.industry_top1, a.industry_top2, a.industry_top3].map(words).filter((x): x is string => !!x),
      shareImportPct: num(a.share_country_maritime_import), shareExportPct: num(a.share_country_maritime_export), fetchedAt,
    });
  }
  if (features.length && !ports.length) throw new Error('keine Häfen mit Kennung und Koordinaten');
  return { ports, more: body.exceededTransferLimit === true && features.length > 0, read: features.length };
}

/* ── Open-Meteo Marine ────────────────────────────────────────────────── */
export interface SeaPoint { id: string; name: Bi; lat: number; lon: number }

/** Eine Antwort je Punkt; bei mehreren Punkten eine Liste in derselben Reihenfolge. Fehlende Werte bleiben null. */
export function parseMarine(body: any, points: SeaPoint[], fetchedAt: number): SeaState[] {
  if (body && !Array.isArray(body) && body.error) throw new Error(`Open-Meteo: ${body.reason ?? 'Fehler'}`);
  const list = Array.isArray(body) ? body : [body];
  if (list.length !== points.length) throw new Error(`${points.length} Punkte angefragt, ${list.length} erhalten`);
  return list.map((r, i) => {
    const cur = r?.current;
    if (!cur || typeof cur !== 'object' || typeof cur.time !== 'string') throw new Error('current fehlt');
    const p = points[i];
    const dir = num(cur.wave_direction);
    return {
      areaId: p.id, name: p.name, lat: p.lat, lon: p.lon, gridLat: num(r.latitude), gridLon: num(r.longitude),
      waveHeightM: num(cur.wave_height), waveDirectionDeg: dir != null && dir >= 0 && dir <= 360 ? dir % 360 : null,
      validAt: isoTime(cur.time), intervalSec: num(cur.interval), fetchedAt,
    };
  });
}
