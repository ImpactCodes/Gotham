/** Luftqualitätsindex der amtlichen Messstationen (Umweltbundesamt). */
import { locale, tr } from '@/core/i18n';
import { fetchSource } from '@/core/source';
import type { GeoItem, Severity, SourceDef } from '@/core/types';
import { num, text, utc } from './nature-util';

// v3 wird laut Anbieter am 01.02.2027 abgeschaltet und antwortet schon zeitweise mit HTTP 410. v4 hat denselben Aufbau,
// stuft aber nach neuen, strengeren Grenzen ein (z. B. PM2,5 „sehr gut" nur bis 5 µg/m³).
const API = 'https://luftdaten.umweltbundesamt.de/api/air-data/v4';
const HOUR = 3_600_000;
const COMPONENTS: Record<string, string> = { 1: 'PM10', 2: 'CO', 3: 'O₃', 4: 'SO₂', 5: 'NO₂', 9: 'PM2,5' };

export interface AirStation { id: string; code: string; name: string; city?: string; lat: number; lon: number; network?: string; setting?: string; type?: string }

const record = (body: any): [string, any][] => {
  const d = body?.data;
  if (!d || typeof d !== 'object') throw new Error('Feld „data" fehlt');
  return Object.entries(d); // ohne Treffer liefert die API ein leeres Array
};

/** Stationen kommen als Werteliste; nur aktive mit Koordinaten. */
export function parseAirStations(body: unknown): Map<string, AirStation> {
  const out = new Map<string, AirStation>();
  for (const [id, s] of record(body)) {
    const lon = num(s?.[7]), lat = num(s?.[8]);
    if (s?.[6] || lat == null || lon == null) continue;
    out.set(id, { id, code: s[1], name: s[2], city: text(s[3]), lat, lon, network: text(s[13]), setting: text(s[14]), type: text(s[16]) });
  }
  if (!out.size) throw new Error('keine aktive Station im Verzeichnis');
  return out;
}

/** Der Anbieter rechnet ganzjährig in MEZ (am Tag der Zeitumstellung geprüft) und nennt das Stundenende als 1 bis 24. */
export function airHour(t: number): { date: string; hour: number } {
  const cet = new Date(t + HOUR);
  return cet.getUTCHours() === 0
    ? { date: new Date(cet.getTime() - 24 * HOUR).toISOString().slice(0, 10), hour: 24 }
    : { date: cet.toISOString().slice(0, 10), hour: cet.getUTCHours() };
}

export function parseAirQuality(body: unknown, stations: Map<string, AirStation>, fetchedAt: number): GeoItem[] {
  return record(body).flatMap(([id, hours]) => {
    const s = stations.get(id);
    const latest = Object.entries(hours as Record<string, any[]>).filter(([, v]) => num(v?.[1]) != null).sort(([a], [b]) => a.localeCompare(b)).at(-1);
    if (!s || !latest) return [];
    const [end, index, incomplete, ...parts] = latest[1];
    const level = num(index)!;
    const name = [tr('sehr gut', 'very good'), tr('gut', 'good'), tr('mäßig', 'moderate'), tr('schlecht', 'poor'), tr('sehr schlecht', 'very poor')][level];
    if (!name) return [];
    const readings = (parts as any[][]).filter((p) => num(p?.[1]) != null).map((p) => ({ component: COMPONENTS[p[0]] ?? `#${p[0]}`, value: Number(p[1]), unit: String(p[0]) === '2' ? 'mg/m³' : 'µg/m³', index: num(p[2]) }));
    const at = utc(end);
    return [{
      id: `uba-air:${id}`, layerId: 'air-quality', lat: s.lat, lon: s.lon, title: `${s.name}: ${name}`,
      summary: [readings.map((r) => `${r.component} ${r.value.toLocaleString(locale())} ${r.unit}`).join(' · '), incomplete ? tr('Daten unvollständig', 'Data incomplete') : ''].filter(Boolean).join(' · ') || undefined,
      severity: level as Severity, status: name, category: 'air-quality', eventTime: at == null ? undefined : at - HOUR, fetchedAt,
      country: 'DE', region: s.network, value: level, unit: tr('Index', 'index'), url: 'https://www.umweltbundesamt.de/daten/luft/luftdaten/luftqualitaet',
      sourceId: 'uba-air', sourceName: 'Umweltbundesamt', props: { code: s.code, city: s.city, setting: s.setting, type: s.type, incomplete: !!incomplete, readings },
    }];
  });
}

export async function loadAirQuality(signal?: AbortSignal): Promise<GeoItem[]> {
  // Messwerte kommen ein bis zwei Stunden verspätet: vier Stunden abfragen, je Station zählt die jüngste
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const from = airHour(now - 3 * HOUR), to = airHour(now);
  // Das Stationsverzeichnis ist bis zu einen Tag alt; es läuft ohne Signal, damit es die Abrufzeit der Messwerte nicht verfälscht
  const [stations, air] = await Promise.all([
    fetchSource('uba-air', { url: `${API}/stations/json?lang=de`, expect: 'json', cacheTtlSec: 86_400, validate: parseAirStations }),
    fetchSource('uba-air', {
      url: `${API}/airquality/json?date_from=${from.date}&time_from=${from.hour}&date_to=${to.date}&time_to=${to.hour}&lang=de`, expect: 'json', signal,
      validate: (b, m) => { record(b); return { body: b, fetchedAt: m.fetchedAt }; },
    }),
  ]);
  return parseAirQuality(air.data.body, stations.data, air.data.fetchedAt);
}

export default [{
  id: 'uba-air', name: 'UBA-Luftdaten', publisher: 'Umweltbundesamt und Messnetze der Länder', category: 'nature', access: 'free',
  purpose: { de: 'Luftqualitätsindex an amtlichen Messstationen', en: 'Air quality index at official German stations' },
  homepage: 'https://www.umweltbundesamt.de/daten/luft/luftdaten', docsUrl: 'https://luftdaten.umweltbundesamt.de/api/air-data/v4/doc', license: 'Datenlizenz Deutschland – Namensnennung 2.0',
  attribution: 'Umweltbundesamt, Datenquelle: Zuständige Landesbehörden und UBA', intervalSec: 1800, minIntervalSec: 600, timeoutMs: 30_000,
  test: async () => {
    const n = (await loadAirQuality()).length;
    return { ok: n > 0, count: n, message: tr(`${n} Stationen mit Index`, `${n} stations with an index`) };
  },
}] satisfies SourceDef[];
