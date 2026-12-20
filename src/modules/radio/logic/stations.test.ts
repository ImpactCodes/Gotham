/** Weltradio: Einträge aus echten Antworten von Radio Browser (18./19.12.2026, gekürzt), Rubriken, Auswahl und Reihenfolge. */
import { describe, expect, it } from 'vitest';
import top from './fixtures/search_top.json';
import kiel from './fixtures/search_kiel.json';
import stats from './fixtures/stats.json';
import {
  categoriesOf, centerOf, cleanText, distanceKm, inBbox, mergeCatalog, playableUrl, rankByDistance, readStation, readStations, readStats, stepIn,
  topByClicks,
} from './stations';
import type { RadioStation } from './types';

const DLF = '1c3e8be2-5b14-4933-bad3-87cbc227cba4';
const dlfRaw = () => structuredClone(top.find((s) => s.stationuuid === DLF)!);

describe('Einträge', () => {
  it('nimmt nur abspielbare Sender: MP3/AAC, kein HLS, kein Ogg', () => {
    const { stations, rejected } = readStations(top);
    expect(stations.map((s) => s.codec).sort()).toEqual(['AAC', 'AAC', 'AAC+', 'AAC+', 'MP3', 'MP3', 'MP3', 'MP3']);
    expect(rejected).toBe(3); // Opus/Ogg, TRT Türkü (HLS), FIP (HLS)
    expect(stations.some((s) => s.name === 'FIP' || s.name.includes('Opus'))).toBe(false);
  });

  it('liest Deutschlandfunk vollständig', () => {
    const s = readStation(dlfRaw())!;
    expect(s).toMatchObject({
      uuid: DLF, name: 'Deutschlandfunk | DLF | MP3 128k', codec: 'MP3', bitrate: 128, homepage: 'https://www.deutschlandfunk.de/',
      country: 'Germany', countryCode: 'DE', state: 'Berlin', lat: 52.4802578, lon: 13.3347639, clicks: 1200,
    });
    expect(s.tags).toEqual(['culture', 'information', 'news', 'public service']);
    expect(s.categories[0]).toBe('news');
    expect(s.lastCheckOkAt).toBe(Date.parse(dlfRaw().lastcheckoktime_iso8601));
    // die Adresse des Tons gibt die Logik nicht weiter: Der Kern holt sie selbst
    expect(JSON.stringify(s)).not.toContain('sslstream.dlf.de');
  });

  it('blendet gestörte, unsichere und ortlose Einträge aus', () => {
    const variants: [string, Record<string, unknown>][] = [
      ['gestört', { lastcheckok: 0 }], ['HLS', { hls: 1 }], ['Ogg', { codec: 'OGG' }], ['http', { url_resolved: 'http://st01.example/stream.mp3' }],
      ['private Adresse', { url_resolved: 'https://192.168.1.20:8000/live' }], ['localhost', { url_resolved: 'https://localhost/live' }],
      ['Zugangsdaten', { url_resolved: 'https://user:pw@radio.example/live' }], ['ohne Standort', { geo_lat: null, geo_long: null }],
      ['Nullinsel', { geo_lat: 0, geo_long: 0 }], ['Breite außerhalb', { geo_lat: 95 }], ['ohne Namen', { name: '  \n ' }],
      ['UUID kaputt', { stationuuid: '../../etc' }],
    ];
    for (const [why, patch] of variants) expect(readStation({ ...dlfRaw(), ...patch }), why).toBeNull();
    expect(readStation({ ...dlfRaw(), url_resolved: '', url: 'https://radio.example/live' })?.uuid, 'url, wenn url_resolved fehlt').toBe(DLF);
    expect(readStation({ ...dlfRaw(), homepage: 'javascript:alert(1)' })?.homepage).toBeNull();
    expect(readStation({ ...dlfRaw(), bitrate: 0 })?.bitrate).toBeNull();
    expect(() => readStations({ error: 'x' })).toThrow('keine Liste');
  });

  it('säubert Texte und prüft Adressen', () => {
    expect(cleanText(' a\u0000b\n\n c ', 10)).toBe('a b c');
    expect(cleanText('x'.repeat(300), 140)).toHaveLength(140);
    expect(playableUrl('https://stream.example:8443/live.aac')).toBe(true);
    expect(playableUrl('https://10.0.0.1/live')).toBe(false);
    expect(playableUrl('https://[::1]/live')).toBe(false);
    expect(playableUrl('ftp://x.example/a')).toBe(false);
    expect(playableUrl(42)).toBe(false);
  });

  it('Statistik des Verzeichnisses', () => {
    expect(readStats(stats)).toMatchObject({ stations: 69_345, broken: 96, software: '0.8.12' });
    expect(() => readStats({ status: 'OK' })).toThrow();
  });
});

describe('Rubriken', () => {
  it('nach Schlagwörtern, Nachrichten vor Musik, sonst „Sonstige"', () => {
    expect(categoriesOf(['sports news'])).toEqual(['news']);
    expect(categoriesOf(['charts', 'hits', 'nachrichten', 'verkehr', 'weather'])).toEqual(['news', 'weather', 'traffic-transit', 'music']);
    expect(categoriesOf(['police scanner', 'fire'])).toEqual(['public-safety']);
    expect(categoriesOf(['newsletter'])).toEqual(['other']);
    expect(categoriesOf([])).toEqual(['other']);
    const kielStations = readStations(kiel).stations;
    expect(kielStations.find((s) => s.name === 'bigFM Hamburg')!.categories).toEqual(['news', 'weather', 'traffic-transit', 'music']);
  });
});

describe('Auswahl und Reihenfolge', () => {
  const mk = (uuid: string, clicks: number, lat = 50, lon = 10): RadioStation => ({
    uuid, name: uuid, lat, lon, codec: 'MP3', bitrate: 128, homepage: null, country: '', countryCode: '', state: '', tags: [], languages: [],
    clicks, votes: 0, lastCheckOkAt: null, categories: ['other'],
  });

  it('Fachabfragen bekommen Plätze, der Rest nach Beliebtheit, keine Dubletten', () => {
    const broad = Array.from({ length: 10 }, (_, i) => mk(`b${i}`, 1000 - i));
    const news = [mk('n1', 5), mk('n2', 4), mk('b0', 1000)];
    const merged = mergeCatalog(broad, [news], 6, 2);
    expect(merged.map((s) => s.uuid)).toEqual(['b0', 'n1', 'b1', 'b2', 'b3', 'b4']);
    expect(topByClicks(broad, 3).map((s) => s.uuid)).toEqual(['b0', 'b1', 'b2']);
  });

  it('Ausschnitt auch über die Datumsgrenze', () => {
    expect(inBbox({ lat: 0, lon: 179 }, [170, -10, -170, 10])).toBe(true);
    expect(inBbox({ lat: 0, lon: -175 }, [170, -10, -170, 10])).toBe(true);
    expect(inBbox({ lat: 0, lon: 0 }, [170, -10, -170, 10])).toBe(false);
    expect(centerOf([170, -10, -170, 10])).toEqual({ lat: 0, lon: 180 });
    expect(centerOf([5, 47, 15, 55])).toEqual({ lat: 51, lon: 10 });
  });

  it('Tuner: nächste zuerst, im Kreis', () => {
    const kielCentre = { lat: 54.32, lon: 10.13 };
    const ranked = rankByDistance(readStations(kiel).stations, kielCentre);
    expect(ranked[0].name).toBe('R.SH Live');
    expect(distanceKm(kielCentre, { lat: 53.55, lon: 10.0 })).toBeGreaterThan(80);
    expect(stepIn(ranked, ranked[0].uuid, 1)).toBe(ranked[1]);
    expect(stepIn(ranked, ranked[0].uuid, -1)).toBe(ranked[ranked.length - 1]);
    expect(stepIn(ranked, null, 1)).toBe(ranked[0]);
    expect(stepIn([], null, 1)).toBeNull();
  });
});
