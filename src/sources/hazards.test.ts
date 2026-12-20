import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { airHour, parseAirQuality, parseAirStations } from './air.source';
import { ninaItem, parseEonet, parseFirms, parseGdacs, parseNhc, parseNinaList } from './hazards.source';
import { parseOdl } from './radiation.source';
import { parsePegel } from './water.source';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const json = (f: string) => JSON.parse(sample(f));
const NOW = Date.parse('2026-12-17T21:00:00Z');
const BLOCK = '<!DOCTYPE html><html><head><title>Access denied</title></head><body></body></html>';

describe('NINA', () => {
  it('lässt Entwarnungen weg und behält Hochwassermeldungen ohne Schweregrad', () => {
    const list = parseNinaList(json('nina_lhp_mapData.json'), NOW);
    expect(list.map((e) => e.title)).toEqual(['Hochwasser Vorwarnung']);
    const item = ninaItem(list[0], null, null, 'flood-warnings-de', 1)!;
    expect(item).toMatchObject({ severity: 2, region: 'ST', lat: 52, props: { approximate: true } });
    expect(item.summary).toContain('bundeslandgenau');
  });
  it('verbindet Liste, Fläche und Text', () => {
    const entry = parseNinaList(json('nina_mowas_mapData.json'), NOW).find((e) => e.id === 'mow.DE-SL-SLS-W038-20260904-000')!;
    // Das Beispiel der Einzelmeldung ist gekürzt, daher hier die benötigten Felder daraus
    const detail = { sent: '2026-09-04T13:05:28+02:00', info: [{ language: 'de', event: 'Gefahreninformation', headline: 'Trinkwasser', description: 'Meldung<br/><br/>Schutzchlorung', instruction: 'Abkochen' }] };
    const item = ninaItem(entry, json('nina_warning_geojson.json'), detail, 'civil-warnings', 1)!;
    expect(item.geometry?.type).toBe('Polygon');
    expect(item.lat).toBeCloseTo(49.37, 1);
    expect(item.summary).toBe('Meldung\nSchutzchlorung\n\nAbkochen');
    expect(item.publishedAt).toBe(Date.parse('2026-09-04T13:05:28+02:00'));
  });
  it('unterscheidet leer von unbrauchbar', () => {
    expect(parseNinaList([], NOW)).toEqual([]);
    expect(() => parseNinaList(BLOCK, NOW)).toThrow();
  });
});

describe('GDACS, EONET, NHC', () => {
  it('liest GDACS-Zeiten ohne Zone als UTC', () => {
    const [q] = parseGdacs(json('gdacs_EVENTS4APP.json'), ['EQ'], 'disasters', 1);
    expect(q).toMatchObject({ id: 'gdacs:EQ:1583105', severity: 1, eventTime: Date.UTC(2026, 11, 17, 18, 57, 20), publishedAt: Date.UTC(2026, 11, 17, 19, 37, 22) });
    expect(parseGdacs(json('gdacs_EVENTS4APP.json'), ['TS'], 'x', 1)).toEqual([]);
    expect(() => parseGdacs(BLOCK, ['EQ'], 'x', 1)).toThrow();
  });
  it('nimmt bei EONET die jüngste Position', () => {
    const [storm, fire] = parseEonet(json('eonet_v3_events.json'), 1);
    expect(storm).toMatchObject({ lat: -7.6, lon: -171.1, value: 40, unit: 'kts', eventTime: Date.UTC(2026, 11, 12) });
    expect(fire.category).toBe('wildfires');
    expect(parseEonet({ events: [] }, 1)).toEqual([]);
    expect(() => parseEonet({}, 1)).toThrow();
  });
  it('EONET live (18.12.2026): HTML-Entitäten im Titel werden aufgelöst', () => {
    const [fire, other] = parseEonet(json('eonet_v3_events_live_2026-12-18.json'), 1);
    expect(fire.title).toBe('Prescribed Fire Holly Springs 119-1 & 84-2 RX, Lafayette, Mississippi');
    expect(other.title).not.toMatch(/&[a-z#0-9]+;/i);
  });
  it('unterscheidet bei NHC „kein Sturm" von einer fremden Antwort', () => {
    expect(parseNhc(json('nhc_CurrentStorms.json'), 1)).toEqual([]);
    expect(() => parseNhc(BLOCK, 1)).toThrow();
    expect(() => parseNhc({ activeStorms: [{ id: 'al01' }] }, 1)).toThrow();
  });
});

describe('FIRMS', () => {
  it('liest VIIRS und MODIS', () => {
    expect(parseFirms(sample('firms_viirs_noaa20_europe_24h.csv'), 'VIIRS NOAA-20', 1)[0])
      .toMatchObject({ lat: 48.27835, lon: 14.33495, status: 'nominal', value: 1.54, eventTime: Date.UTC(2026, 11, 16, 0, 30) });
    const modis = parseFirms(sample('firms_modis_europe_24h.csv'), 'MODIS', 1);
    expect(modis).toHaveLength(3);
    expect(modis[0].eventTime).toBe(Date.UTC(2026, 11, 16, 3, 49));
  });
  it('nur Kopfzeile heißt keine Treffer, fremder Inhalt ist ein Fehler', () => {
    expect(parseFirms(`${sample('firms_modis_europe_24h.csv').split(/\r?\n/)[0]}\n`, 'MODIS', 1)).toEqual([]);
    expect(() => parseFirms(BLOCK, 'MODIS', 1)).toThrow();
  });
});

describe('Messnetze', () => {
  it('PEGELONLINE: Stand, Einstufung und veraltete Werte', () => {
    const body = json('pegelonline_stations_includeTimeseries.json');
    expect(parsePegel(body, NOW)[0]).toMatchObject({ value: 253, unit: 'cm', status: 'normal', eventTime: Date.parse('2026-12-17T21:30:00+01:00') });
    expect(parsePegel(body, NOW + 3 * 86_400_000)[0].status).toBe('outdated');
    expect(parsePegel([], NOW)).toEqual([]);
    expect(() => parsePegel(BLOCK, NOW)).toThrow();
  });
  it('BfS: Messwert und defekte Sonde ohne Wert', () => {
    const body = json('bfs_odl_1h_latest.json');
    expect(parseOdl(body, 1)[0]).toMatchObject({ value: 0.089, severity: 0, eventTime: Date.UTC(2026, 11, 17, 20) });
    body.features[0].properties.value = null;
    expect(parseOdl(body, 1)[0].value).toBeUndefined();
    expect(() => parseOdl({}, 1)).toThrow();
  });
  it('UBA: jüngste Stunde je Station, MEZ nach UTC', () => {
    const list = json('uba_stations_head.json');
    list.data['282'] = ['282', 'DEXX282', 'Teststation', 'Ort', '', '2000-01-01', null, '9.5', '51.5', '1', '1', '1', 'XX', 'Netz', 'städtisch', 'st', 'Hintergrund', '', '', ''];
    const stations = parseAirStations(list);
    expect([...stations.keys()]).toEqual(['282']); // geschlossene Stationen fehlen
    const [s] = parseAirQuality(json('uba_airquality.json'), stations, 1);
    expect(s).toMatchObject({ value: 2, severity: 2, eventTime: Date.UTC(2026, 11, 17, 11), props: { incomplete: true } });
    expect(parseAirQuality({ data: [] }, stations, 1)).toEqual([]);
    expect(() => parseAirQuality(BLOCK, stations, 1)).toThrow();
    expect(airHour(Date.UTC(2026, 11, 17, 23))).toEqual({ date: '2026-12-17', hour: 24 });
    expect(airHour(Date.UTC(2026, 11, 17, 11))).toEqual({ date: '2026-12-17', hour: 12 });
  });
});
