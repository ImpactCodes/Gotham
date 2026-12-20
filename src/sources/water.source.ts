/** Wasserstände der Bundeswasserstraßen (PEGELONLINE). */
import { locale, tr } from '@/core/i18n';
import { fetchSource } from '@/core/source';
import type { GeoItem, Severity, SourceDef } from '@/core/types';
import { array, num, text, utc } from './nature-util';

const STALE_AFTER = 24 * 3_600_000;

export function parsePegel(body: unknown, fetchedAt: number): GeoItem[] {
  return array(body, 'PEGELONLINE').flatMap((s) => {
    const lat = num(s?.latitude), lon = num(s?.longitude);
    const w = s?.timeseries?.find((t: any) => t.shortname === 'W');
    const m = w?.currentMeasurement;
    const value = num(m?.value);
    if (!s?.uuid || lat == null || lon == null || value == null) return [];
    const at = utc(m.timestamp);
    const outdated = at == null || fetchedAt - at > STALE_AFTER;
    const flood = m.stateNswHsw === 'high', high = m.stateMnwMhw === 'high', low = m.stateMnwMhw === 'low' || m.stateNswHsw === 'low';
    const status = outdated ? 'outdated' : flood ? 'above_hsw' : high ? 'high' : low ? 'low' : m.stateMnwMhw === 'normal' || m.stateNswHsw === 'normal' ? 'normal' : 'unknown';
    const label = {
      outdated: tr('Messwert älter als 24 Stunden', 'Reading older than 24 hours'), above_hsw: tr('über dem höchsten Schifffahrtswasserstand', 'above highest navigable water level'),
      high: tr('über mittlerem Hochwasser', 'above mean high water'), low: tr('Niedrigwasser', 'low water'),
      normal: tr('im üblichen Bereich', 'within normal range'), unknown: tr('keine amtliche Einstufung', 'no official classification'),
    }[status];
    const water = text(s.water?.longname);
    return [{
      id: `pegelonline:${s.uuid}`, layerId: 'water-levels', lat, lon, title: `${s.longname ?? s.shortname}${water ? ` (${water})` : ''}`,
      summary: `${value.toLocaleString(locale())} ${w.unit ?? ''} · ${label}`, severity: (status === 'above_hsw' ? 3 : status === 'high' ? 2 : status === 'low' ? 1 : 0) as Severity,
      status, category: 'gauge', eventTime: at, fetchedAt, country: 'DE', region: water, value, unit: text(w.unit),
      url: `https://www.pegelonline.wsv.de/gast/stammdaten?pegelnr=${encodeURIComponent(s.number ?? '')}`, sourceId: 'pegelonline', sourceName: 'PEGELONLINE (WSV)',
      props: { number: s.number, km: s.km, agency: s.agency, stateMnwMhw: m.stateMnwMhw, stateNswHsw: m.stateNswHsw, gaugeZero: w.gaugeZero },
    }];
  });
}
export const loadPegel = async (signal?: AbortSignal) =>
  (await fetchSource('pegelonline', {
    url: 'https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?includeTimeseries=true&includeCurrentMeasurement=true',
    expect: 'json', signal, validate: (b, m) => parsePegel(b, m.fetchedAt),
  })).data;

export default [{
  id: 'pegelonline', name: 'PEGELONLINE', publisher: 'Wasserstraßen- und Schifffahrtsverwaltung des Bundes', category: 'nature', access: 'free',
  purpose: { de: 'Wasserstände an Bundeswasserstraßen und Küste', en: 'Water levels on German federal waterways and coast' },
  homepage: 'https://www.pegelonline.wsv.de/', docsUrl: 'https://www.pegelonline.wsv.de/webservice/dokuRestapi', license: 'GeoNutzV',
  attribution: 'Quelle: Wasserstraßen- und Schifffahrtsverwaltung des Bundes (WSV), www.pegelonline.wsv.de', intervalSec: 900, minIntervalSec: 300, timeoutMs: 30_000,
  test: async () => {
    const n = (await loadPegel()).length;
    return { ok: n > 0, count: n, message: tr(`${n} Messstellen mit Wasserstand`, `${n} gauges with a reading`) };
  },
}] satisfies SourceDef[];
