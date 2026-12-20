/**
 * Kartenobjekte der Schifffahrts-Ebenen. Vereinbarung mit der Karten-Engine (`src/modules/map/logic/motion.ts`):
 * `props.icon` wählt das Symbol, `props.heading` dreht es (in Fahrt Kurs über Grund, sonst Vorausrichtung), `props.extrapolate`
 * mit `props.speedMs` und `props.positionAt` lässt die Karte zwischen Abrufen weiterrechnen, `props.estimated` kennzeichnet
 * geschätzte und veraltete Positionen. `GeoItem.id` ist `quelle:nativeId`.
 */
import { locale, tr } from '@/core/i18n';
import type { GeoItem, Severity } from '@/core/types';
import { CATEGORY_LABEL } from './ais';
import { canExtrapolate } from './interpolate';
import type { Port, SeaState, Vessel, VesselCategory } from './types';
import { courseText, ktToMs } from './units';

export const SOURCE_NAME: Record<string, string> = {
  'digitraffic-ais': 'Digitraffic (Fintraffic)', 'imf-portwatch': 'IMF PortWatch', 'open-meteo-marine': 'Open-Meteo Marine',
};

/** Farbe je Kategorie (Tokens der Palette), angelehnt an die übliche Darstellung in Schiffsradaren */
export const CATEGORY_COLOR: Record<VesselCategory, string> = {
  cargo: 'var(--series-1)', tanker: 'var(--series-6)', passenger: 'var(--series-2)', fishing: 'var(--series-8)', sailing: 'var(--series-7)',
  pleasure: 'var(--series-4)', tug: 'var(--series-5)', hsc: 'var(--series-3)', special: 'var(--series-5)', wig: 'var(--series-3)',
  other: 'var(--text-2)', unknown: 'var(--text-2)', military: 'var(--text-2)',
};

function severityOf(v: Vessel): Severity {
  if (v.navStatus?.code === 14) return 3;       // Notsender an Bord aktiv
  if (v.navStatus?.code === 6) return 2;        // auf Grund
  if (v.navStatus?.code === 2) return 1;        // manövrierunfähig
  return 0;
}

const age = (sec: number | null) => (sec == null ? null : sec < 90 ? null
  : tr(`Position vor ${Math.round(sec / 60)} min`, `position ${Math.round(sec / 60)} min old`));

/** Symbolrichtung: in Fahrt der Kurs über Grund (stimmt mit der Fortschreibung überein), sonst die Vorausrichtung */
export const symbolHeading = (v: Vessel): number | undefined =>
  (v.moving ? v.cogDeg ?? v.headingDeg : v.headingDeg ?? v.cogDeg) ?? undefined;

export function vesselItem(v: Vessel, layerId: string, interpolate = true): GeoItem {
  const type = v.hasStatic ? tr(v.shipType.label.de, v.shipType.label.en) : tr('ohne Stammdaten', 'no static data');
  const speed = v.sogKt != null ? `${v.sogAtLeast ? '≥ ' : ''}${v.sogKt.toLocaleString(locale(), { maximumFractionDigits: 1 })} kn` : null;
  const nav = v.navStatus ? tr(v.navStatus.label.de, v.navStatus.label.en) : null;
  return {
    id: v.id, layerId, lat: v.lat!, lon: v.lon!,
    title: v.name ?? `MMSI ${v.mmsi}`,
    summary: [type, speed, v.moving ? courseText(v.cogDeg) : nav, v.destination ? `→ ${v.destination}` : null, v.outdated ? age(v.ageSec) : null]
      .filter(Boolean).join(' · '),
    severity: severityOf(v), status: v.outdated ? 'outdated' : v.navStatus?.key ?? (v.moving ? 'underway' : 'unknown'), category: v.category,
    eventTime: v.positionAt ?? undefined, fetchedAt: v.fetchedAt, country: v.flag?.iso2 ?? undefined,
    sourceId: v.sourceId, sourceName: SOURCE_NAME[v.sourceId], color: CATEGORY_COLOR[v.category],
    props: {
      icon: 'ship',
      heading: symbolHeading(v),
      speedMs: v.sogKt != null ? ktToMs(v.sogKt) : undefined,
      extrapolate: interpolate && canExtrapolate(v),
      positionAt: v.positionAt ?? undefined,
      estimated: v.outdated || v.positionMode === 'dead-reckoning' || v.positionMode === 'inoperative',
      outdated: v.outdated, ageSec: v.ageSec,
      mmsi: v.mmsi, imo: v.imo, callSign: v.callSign, name: v.name, shipTypeCode: v.shipType.code, shipType: v.shipType.label, hazard: v.shipType.hazard,
      category: v.category, categoryLabel: CATEGORY_LABEL[v.category], flag: v.flag, flagDerived: true,
      sogKt: v.sogKt, sogAtLeast: v.sogAtLeast, cogDeg: v.cogDeg, headingDeg: v.headingDeg, rot: v.rot,
      navStatus: v.navStatus?.code ?? null, navStatusLabel: v.navStatus?.label ?? null, moving: v.moving,
      lengthM: v.lengthM, beamM: v.beamM, lengthAtLeast: v.lengthAtLeast, beamAtLeast: v.beamAtLeast, draughtM: v.draughtM, draughtAtLeast: v.draughtAtLeast,
      destination: v.destination, etaAt: v.eta?.at ?? null, etaPrecision: v.eta?.precision ?? null, etaYearInferred: v.eta ? true : null,
      positionAccurate: v.positionAccurate, positionMode: v.positionMode, hasStatic: v.hasStatic, staticAt: v.staticAt,
    },
  };
}

/** Verkehrsdichte: Zahl der Schiffe je Rasterzelle; Zellgröße nach Zoom (1°, 0,5°, 0,25°, 0,1°) */
export function densityItems(list: Vessel[], zoom: number, fetchedAt: number): GeoItem[] {
  const size = zoom < 5 ? 1 : zoom < 7 ? 0.5 : zoom < 9 ? 0.25 : 0.1;
  const cells = new Map<string, { i: number; j: number; n: number; moving: number }>();
  for (const v of list) {
    if (v.lat == null || v.lon == null) continue;
    const i = Math.floor(v.lat / size), j = Math.floor(v.lon / size);
    const k = `${i}_${j}`;
    const c = cells.get(k) ?? { i, j, n: 0, moving: 0 };
    c.n++;
    if (v.moving) c.moving++;
    cells.set(k, c);
  }
  return [...cells.entries()].map(([k, c]) => ({
    id: `digitraffic-ais:cell:${size}:${k}`, layerId: 'maritime-density',
    lat: Math.round((c.i + 0.5) * size * 1e6) / 1e6, lon: Math.round((c.j + 0.5) * size * 1e6) / 1e6,
    title: tr(`${c.n} Schiffe (${c.moving} in Fahrt)`, `${c.n} ships (${c.moving} under way)`), value: c.n, unit: '', category: 'density',
    fetchedAt, sourceId: 'digitraffic-ais', sourceName: SOURCE_NAME['digitraffic-ais'], props: { cellDeg: size, count: c.n, moving: c.moving },
  }));
}

const fmtInt = (n: number | null) => (n == null ? null : n.toLocaleString(locale()));

export function portItem(p: Port, layerId = 'maritime-ports'): GeoItem {
  return {
    id: p.id, layerId, lat: p.lat, lon: p.lon, title: p.name,
    summary: [p.country, p.locode, p.vesselCount.total != null ? tr(`${fmtInt(p.vesselCount.total)} Anläufe (PortWatch)`, `${fmtInt(p.vesselCount.total)} port calls (PortWatch)`) : null]
      .filter(Boolean).join(' · ') || undefined,
    category: 'port', country: p.iso2 ?? undefined, region: p.country ?? undefined, fetchedAt: p.fetchedAt,
    sourceId: 'imf-portwatch', sourceName: SOURCE_NAME['imf-portwatch'], value: p.vesselCount.total ?? undefined,
    props: {
      icon: 'anchor', portId: p.portId, locode: p.locode, fullName: p.fullName, continent: p.continent, iso3: p.iso3,
      vesselCount: p.vesselCount, industries: p.industries, shareImportPct: p.shareImportPct, shareExportPct: p.shareExportPct,
    },
  };
}

/** Hafenstatistik als Heatmap-Punkt: eigene Kennung, damit „Häfen" und „Hafenstatistiken" nebeneinander bestehen */
export function portStatsItem(p: Port): GeoItem | null {
  const total = p.vesselCount.total;
  if (total == null || total <= 0) return null;
  return {
    id: `imf-portwatch:calls:${p.portId}`, layerId: 'maritime-port-stats', lat: p.lat, lon: p.lon,
    title: tr(`${p.name}: ${fmtInt(total)} Anläufe`, `${p.name}: ${fmtInt(total)} port calls`),
    summary: [
      p.vesselCount.container != null ? tr(`Container ${fmtInt(p.vesselCount.container)}`, `container ${fmtInt(p.vesselCount.container)}`) : null,
      p.vesselCount.dryBulk != null ? tr(`Massengut ${fmtInt(p.vesselCount.dryBulk)}`, `dry bulk ${fmtInt(p.vesselCount.dryBulk)}`) : null,
      p.vesselCount.generalCargo != null ? tr(`Stückgut ${fmtInt(p.vesselCount.generalCargo)}`, `general cargo ${fmtInt(p.vesselCount.generalCargo)}`) : null,
      p.vesselCount.roro != null ? `Ro-Ro ${fmtInt(p.vesselCount.roro)}` : null,
      p.vesselCount.tanker != null ? tr(`Tanker ${fmtInt(p.vesselCount.tanker)}`, `tanker ${fmtInt(p.vesselCount.tanker)}`) : null,
    ].filter(Boolean).join(' · ') || undefined,
    category: 'port-calls', country: p.iso2 ?? undefined, region: p.country ?? undefined, fetchedAt: p.fetchedAt, value: total, unit: '',
    sourceId: 'imf-portwatch', sourceName: SOURCE_NAME['imf-portwatch'],
    props: { portId: p.portId, port: p.name, locode: p.locode, vesselCount: p.vesselCount, industries: p.industries, shareImportPct: p.shareImportPct, shareExportPct: p.shareExportPct },
  };
}

/** Seegang: Farbe nach Wellenhöhe (bis 1 m, bis 2,5 m, bis 4 m, darüber) */
export function seaStateItem(s: SeaState): GeoItem | null {
  if (s.waveHeightM == null) return null;
  const h = s.waveHeightM;
  const [severity, color]: [Severity, string] = h < 1 ? [0, 'var(--info)'] : h < 2.5 ? [1, 'var(--series-5)'] : h < 4 ? [2, 'var(--warn)'] : [3, 'var(--critical)'];
  const height = h.toLocaleString(locale(), { maximumFractionDigits: 1 });
  return {
    id: `open-meteo-marine:${s.areaId}`, layerId: 'maritime-weather', lat: s.lat, lon: s.lon,
    title: tr(`${s.name.de}: ${height} m`, `${s.name.en}: ${height} m`),
    summary: [tr(`Wellenhöhe ${height} m`, `wave height ${height} m`), s.waveDirectionDeg != null ? tr(`Wellenrichtung ${courseText(s.waveDirectionDeg)}`, `wave direction ${courseText(s.waveDirectionDeg)}`) : null, tr('Modellwert', 'model value')]
      .filter(Boolean).join(' · '),
    severity, color, category: 'sea-state', eventTime: s.validAt ?? undefined, fetchedAt: s.fetchedAt, value: h, unit: 'm',
    sourceId: 'open-meteo-marine', sourceName: SOURCE_NAME['open-meteo-marine'],
    props: { icon: 'wave', waveHeightM: h, waveDirectionDeg: s.waveDirectionDeg, gridLat: s.gridLat, gridLon: s.gridLon, intervalSec: s.intervalSec },
  };
}
