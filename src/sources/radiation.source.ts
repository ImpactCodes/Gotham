/** Ortsdosisleistung aus dem Messnetz des Bundesamts für Strahlenschutz. */
import { fmtNum } from '@/core/format';
import { tr } from '@/core/i18n';
import { fetchSource } from '@/core/source';
import type { GeoItem, Severity, SourceDef } from '@/core/types';
import { features, num, text, utc } from './nature-util';

export function parseOdl(body: unknown, fetchedAt: number): GeoItem[] {
  return features(body).flatMap((f) => {
    const p = f.properties;
    const c = f.geometry?.type === 'Point' ? f.geometry.coordinates : null;
    // Defekte Sonden tragen teils Platzhalter wie 589/3007 als Koordinaten
    if (!c || !p.id || Math.abs(c[0]) > 180 || Math.abs(c[1]) > 90) return [];
    const value = num(p.value);
    const unit = text(p.unit) ?? 'µSv/h';
    const natural = [num(p.value_terrestrial) != null ? tr(`Boden ${fmtNum(p.value_terrestrial, 3)}`, `ground ${fmtNum(p.value_terrestrial, 3)}`) : null, num(p.value_cosmic) != null ? tr(`kosmisch ${fmtNum(p.value_cosmic, 3)}`, `cosmic ${fmtNum(p.value_cosmic, 3)}`) : null].filter(Boolean);
    return [{
      id: `bfs-odl:${p.id}`, layerId: 'radiation', lat: c[1], lon: c[0], title: `${p.name ?? p.id}${p.plz ? ` (${p.plz})` : ''}`,
      summary: value == null ? tr(`Kein Messwert: Sonde ${p.site_status_text ?? 'ohne Angabe'}`, `No reading: probe status ${p.site_status_text ?? 'unknown'}`)
        : [`${fmtNum(value, 3)} ${unit}`, ...natural].join(' · '),
      // Eigene Hervorhebung oberhalb der üblichen Schwankung (0,05 bis 0,2 µSv/h), keine amtliche Warnschwelle
      severity: (value == null ? 0 : value >= 10 ? 4 : value >= 1 ? 3 : value >= 0.3 ? 2 : 0) as Severity,
      status: text(p.site_status_text), category: 'odl', eventTime: utc(p.end_measure), fetchedAt, country: 'DE', region: text(p.name),
      url: 'https://odlinfo.bfs.de/', sourceId: 'bfs-odl', sourceName: 'Bundesamt für Strahlenschutz', value, unit: value == null ? undefined : unit,
      props: { plz: p.plz, validated: p.validated, start: utc(p.start_measure), cosmic: p.value_cosmic, terrestrial: p.value_terrestrial, heightAboveSea: p.height_above_sea },
    }];
  });
}
export const loadOdl = async (signal?: AbortSignal) =>
  (await fetchSource('bfs-odl', {
    url: 'https://www.imis.bfs.de/ogc/opendata/ows?service=WFS&version=2.0.0&request=GetFeature&typeNames=opendata:odlinfo_odl_1h_latest&outputFormat=application/json',
    expect: 'json', signal, validate: (b, m) => parseOdl(b, m.fetchedAt),
  })).data;

export default [{
  id: 'bfs-odl', name: 'BfS ODL-Messnetz', publisher: 'Bundesamt für Strahlenschutz', category: 'nature', access: 'free',
  purpose: { de: 'Gamma-Ortsdosisleistung in Deutschland', en: 'Ambient gamma dose rate in Germany' },
  homepage: 'https://odlinfo.bfs.de/', license: 'Datenlizenz Deutschland – Namensnennung 2.0',
  attribution: 'Quelle: Bundesamt für Strahlenschutz (BfS), www.imis.bfs.de', intervalSec: 3600, minIntervalSec: 600, timeoutMs: 30_000,
  test: async () => {
    const items = await loadOdl();
    const n = items.filter((i) => i.value != null).length;
    return { ok: n > 0, count: n, message: tr(`${n} von ${items.length} Sonden mit Messwert`, `${n} of ${items.length} probes with a reading`) };
  },
}] satisfies SourceDef[];
