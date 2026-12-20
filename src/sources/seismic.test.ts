import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inspectPage } from '@/core/source';
import { anchor, utc } from './nature-util';
import { parseGvp, parseTsunami, parseUsgs } from './seismic.source';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body></body></html>';

describe('USGS', () => {
  it('liest Stärke, Ort und getrennte Zeiten', () => {
    const [q] = parseUsgs(JSON.parse(sample('usgs_all_day.json')), 5);
    expect(q).toMatchObject({ id: 'usgs:aka2026yyazar', lat: 62.71, lon: -149.734, value: 2.2, unit: 'M', eventTime: 1797539957253, publishedAt: 1797540132791, fetchedAt: 5 });
  });
  it('unterscheidet leer von unbrauchbar', () => {
    expect(parseUsgs({ type: 'FeatureCollection', features: [] }, 1)).toEqual([]);
    expect(() => parseUsgs({}, 1)).toThrow();
    expect(() => parseUsgs(BLOCK, 1)).toThrow();
    expect(inspectPage(BLOCK)).toBe('blocked');
  });
});
describe('GVP und Tsunami', () => {
  const item = `<rss version="2.0" xmlns:georss="http://www.georss.org/georss"><channel><item><title>Pelorus Reef (Tonga) - Report for 26 November-2 December 2026 - New Eruptive Activity</title><description>&lt;p&gt;Text&lt;/p&gt;</description><pubDate>Wed, 02 Dec 2026 04:08:07 -0500</pubDate><georss:point>-22.8460 -176.4300</georss:point></item></channel></rss>`;
  it('liest den Wochenbericht', () => {
    expect(parseGvp(item, 1)[0]).toMatchObject({ title: 'Pelorus Reef (Tonga)', region: 'Tonga', status: 'New Eruptive Activity', lat: -22.846, lon: -176.43, severity: 3, summary: 'Text', publishedAt: Date.UTC(2026, 11, 2, 9, 8, 7) });
    expect(parseGvp('<rss><channel/></rss>', 1)).toEqual([]);
    expect(() => parseGvp(BLOCK, 1)).toThrow();
  });
  it('stuft eine Information nicht als Warnung ein', () => {
    const raw = sample('tsunami_PAAQAtom.xml');
    const feed = raw.includes('</feed>') ? raw : `${raw.slice(0, raw.indexOf('</summary>'))}</summary><id>urn:uuid:x</id></entry></feed>`;
    expect(parseTsunami(feed, 1, 'NTWC')[0]).toMatchObject({ lat: 51.9, lon: 178.2, status: 'information', severity: 1, publishedAt: Date.UTC(2026, 11, 16, 21, 21, 21) });
    expect(() => parseTsunami('', 1, 'NTWC')).toThrow();
  });
});
describe('Helfer', () => {
  it('deutet Zeiten ohne Zone als UTC und findet den Flächenschwerpunkt', () => {
    expect(utc('2026-12-17T18:57:20')).toBe(Date.UTC(2026, 11, 17, 18, 57, 20));
    expect(anchor({ type: 'Polygon', coordinates: [[[10, 50], [12, 50], [12, 52], [10, 52], [10, 50]]] })).toEqual({ lon: 11, lat: 51 });
  });
});
