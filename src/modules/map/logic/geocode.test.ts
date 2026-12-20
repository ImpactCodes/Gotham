import { afterEach, describe, expect, it } from 'vitest';
import { hasGeocoder, registerGeocoder, searchPlaces, type Geocoder } from './geocode';

let off = () => {};
afterEach(() => off());

describe('Ortssuche', () => {
  it('findet eingegebene Koordinaten ohne Geocoder', async () => {
    expect(hasGeocoder()).toBe(false);
    expect(await searchPlaces(' 54.3233, 10.1228 ')).toEqual({ status: 'ok', hits: [{ id: 'coord:10.1228,54.3233', label: '54.3233, 10.1228', lon: 10.1228, lat: 54.3233, kind: 'coordinate', source: 'Eingabe' }] });
  });
  it('meldet „nicht verfügbar", solange kein Geocoder angemeldet ist, und erfindet nichts', async () => {
    expect(await searchPlaces('Kiel')).toEqual({ status: 'unavailable' });
    expect(await searchPlaces('  ')).toEqual({ status: 'empty' });
  });
  it('reicht die Anfrage an den angemeldeten Geocoder weiter', async () => {
    const seen: unknown[] = [];
    const fn: Geocoder = async (q, o) => { seen.push([q, o.limit]); return q === 'nichts' ? [] : [{ id: 'x', label: 'Kiel', lon: 10.13, lat: 54.32, source: 'Test' }]; };
    off = registerGeocoder(fn);
    expect(await searchPlaces('Kiel', { limit: 5 })).toMatchObject({ status: 'ok', hits: [{ label: 'Kiel' }] });
    expect(await searchPlaces('nichts')).toEqual({ status: 'empty' });
    expect(seen).toEqual([['Kiel', 5], ['nichts', undefined]]);
    off();
    expect(hasGeocoder()).toBe(false);
  });
  it('trennt Fehler von „keine Treffer" und lässt Abbrüche durch', async () => {
    const boom = new Error('Abruf fehlgeschlagen');
    off = registerGeocoder(async () => { throw boom; });
    expect(await searchPlaces('Kiel')).toEqual({ status: 'error', error: boom });
    off();
    off = registerGeocoder(async () => { throw new DOMException('Aborted', 'AbortError'); });
    await expect(searchPlaces('Kiel')).rejects.toMatchObject({ name: 'AbortError' });
  });
});
