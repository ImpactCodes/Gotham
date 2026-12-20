import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import germany from '@/layers/germany-hazards.layers';
import nature from '@/layers/nature.layers';
import air from './air.source';
import hazards from './hazards.source';
import { assertPng } from './nature-util';
import radiation from './radiation.source';
import seismic from './seismic.source';
import water from './water.source';
import weather, { parseDwdWarnapp, parseDwdWarnings, parseOpenMeteo, parseRainViewer, weatherGrid } from './weather.source';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const BLOCK = '<!DOCTYPE html><html><head><title>Attention Required!</title></head><body></body></html>';

describe('DWD', () => {
  it('liest Warnflächen und lässt abgelaufene weg', () => {
    const body = JSON.parse(sample('dwd_wfs_Warnungen_Landkreise.json'));
    // Im Beispiel sind die Koordinaten gekürzt
    for (const f of body.features) f.geometry = { type: 'Polygon', coordinates: [[[12, 48], [13, 48], [13, 49], [12, 49], [12, 48]]] };
    const [w] = parseDwdWarnings(body, Date.parse('2026-12-17T20:55:00Z'));
    expect(w).toMatchObject({
      lat: 48.5, lon: 12.5, severity: 1, status: 'active', color: 'rgb(255,235,59)', eventTime: Date.UTC(2026, 11, 17, 19), publishedAt: Date.UTC(2026, 11, 17, 20, 50),
    });
    expect(parseDwdWarnings(body, Date.parse('2027-01-17T00:00:00Z'))).toEqual([]);
    expect(() => parseDwdWarnings(BLOCK, 1)).toThrow();
  });
  it('entfernt die JSONP-Hülle', () => {
    expect(sample('dwd_warnings_json_head.txt').startsWith('warnWetter.loadWarnings(')).toBe(true);
    const entry = { state: 'Niedersachsen', level: 2, start: 1, end: 2, regionName: 'Stadt Delmenhorst', event: 'NEBEL', headline: 'x' };
    const r = parseDwdWarnapp(`warnWetter.loadWarnings(${JSON.stringify({ time: 5, warnings: { 103401000: [entry] }, vorabInformation: {} })});`);
    expect(r.warnings[0]).toMatchObject({ cellId: '103401000', level: 2, region: 'Stadt Delmenhorst', advance: false });
    expect(parseDwdWarnapp('warnWetter.loadWarnings({"time":5,"warnings":{},"vorabInformation":{}});').warnings).toEqual([]);
    expect(() => parseDwdWarnapp(BLOCK)).toThrow();
    expect(() => parseDwdWarnapp('')).toThrow();
  });
});

describe('Open-Meteo', () => {
  it('liest mehrere Punkte und blendet fehlenden Schneefall aus', () => {
    const body = JSON.parse(sample('open-meteo_multi_coord.json'));
    expect(parseOpenMeteo(body, 'temperature', 1).map((i) => i.value)).toEqual([7.8, 3.9]);
    expect(parseOpenMeteo(body, 'snowfall', 1)).toEqual([]);
    expect(() => parseOpenMeteo({ error: true, reason: 'limit' }, 'wind', 1)).toThrow('limit');
    expect(() => parseOpenMeteo(BLOCK, 'wind', 1)).toThrow();
  });
  it('hält das Raster klein und gültig', () => {
    for (const box of [[-180, -85, 180, 85], [5, 47, 15, 55], [170, -20, -170, 10], [13.4, 52.5, 13.41, 52.51], [-250, -60, 250, 80]] as const) {
      const grid = weatherGrid([...box]);
      expect(grid.length).toBeGreaterThan(0);
      expect(grid.length).toBeLessThanOrEqual(48);
      expect(grid.every((p) => Math.abs(p.lat) <= 85 && p.lon >= -180 && p.lon <= 180)).toBe(true);
    }
    expect(weatherGrid([5.01, 47.01, 15.01, 55.01])).toEqual(weatherGrid([5.02, 47.02, 15.02, 55.02]));
  });
});

describe('Raster', () => {
  it('prüft das RainViewer-Verzeichnis', () => {
    expect(parseRainViewer(JSON.parse(sample('rainviewer_weather-maps.json'))).frames.at(-1)).toEqual({ time: 1797540600000, path: '/v2/radar/e5d64c5ef49a' });
    expect(() => parseRainViewer({ host: 'https://tilecache.rainviewer.com', radar: { past: [] } })).toThrow();
    expect(() => parseRainViewer({ host: 'https://example.org', radar: { past: [{ time: 1, path: '/x' }] } })).toThrow();
  });
  it('erkennt Fehlermeldungen statt Bildern', () => {
    expect(() => assertPng(new TextEncoder().encode('<ServiceException>'))).toThrow();
  });
});

describe('Definitionen', () => {
  const layers = [...nature, ...germany];
  const ids = new Set<string>([...air, ...hazards, ...radiation, ...seismic, ...water, ...weather].map((s) => s.id));
  it('jede Ebene hat eine eindeutige Kennung, vorhandene Quellen und eine Ladefunktion', () => {
    expect(new Set(layers.map((l) => l.id)).size).toBe(layers.length);
    for (const l of layers) {
      expect(l.sourceIds.every((s) => ids.has(s)), l.id).toBe(true);
      expect(l.render === 'raster' ? l.raster : l.load, l.id).toBeTypeOf('function');
      expect(l.refreshSec, l.id).toBeGreaterThan(0);
      expect(l.coverage.de && l.description.de && l.description.en && l.attribution, l.id).toBeTruthy();
    }
  });
});
