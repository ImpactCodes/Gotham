/**
 * Militärflugplätze (AIR2): Abgleich Wikidata ↔ OurAirports gegen die echten Proben vom 19.12.2026
 * (`wikidata_airbases_de.json`: deutscher Teil der Wikidata-Antwort, `ourairports_airbases_de.csv`: alle OurAirports-Zeilen
 * mit einer dieser ICAO-Kennungen).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { combineAirbases, militaryEvidence } from './airbases';
import { buildIndex } from './airports';
import { parseOurAirports, parseWikidataAirbases } from './parse';
import type { WikidataAirbase } from './types';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const WD = parseWikidataAirbases(JSON.parse(sample('wikidata_airbases_de.json')));
const INDEX = buildIndex(parseOurAirports(sample('ourairports_airbases_de.csv')));

/** Aktive Militärflugplätze in Deutschland, wie sie der Abgleich am 19.12.2026 ergab (von Hand gegengeprüft) */
const GERMANY = [
  'ETAD', 'ETAR', 'ETHA', 'ETHB', 'ETHC', 'ETHF', 'ETHL', 'ETHN', 'ETHS', 'ETIC', 'ETIH', 'ETIK', 'ETMN', 'ETND', 'ETNG', 'ETNH', 'ETNL', 'ETNN', 'ETNS', 'ETNT',
  'ETNW', 'ETOI', 'ETOU', 'ETSB', 'ETSH', 'ETSI', 'ETSL', 'ETSN', 'ETWM',
];

describe('Abgleich Wikidata und OurAirports (Deutschland)', () => {
  const { airfields, skipped } = combineAirbases(WD, INDEX);
  const by = (ident: string) => airfields.find((a) => a.ident === ident);

  it('29 aktive Plätze, keine aufgelassenen', () => {
    expect(airfields.map((a) => a.ident).sort()).toEqual(GERMANY);
    expect(airfields.every((a) => a.country === 'DE' && a.offsetKm <= 1)).toBe(true);
    expect(skipped.closed + skipped.noAirport + skipped.far + skipped.noEvidence + airfields.reduce((n, a) => n + a.wikidata.length, 0)).toBe(WD.length);
  });
  it('Fliegerhorste Schleswig (Jagel), Hohn, Nörvenich, Büchel und Ramstein mit Lage aus OurAirports', () => {
    expect(by('ETNS')).toMatchObject({
      icao: 'ETNS', iata: 'WBG', name: 'Schleswig Air Base', nameDe: 'Fliegerhorst Schleswig', municipality: 'Jagel', lat: 54.459301, lon: 9.51633,
      operators: [{ de: 'Luftwaffe' }], wikidata: ['Q325692'], evidence: 'et-prefix', type: 'medium_airport',
    });
    expect(by('ETNH')).toMatchObject({ nameDe: 'Fliegerhorst Hohn', lat: 54.312199, lon: 9.53817 });
    expect(by('ETNN')).toMatchObject({ nameDe: 'Fliegerhorst Nörvenich', lat: 50.8312, lon: 6.65817 });
    expect(by('ETSB')).toMatchObject({ nameDe: 'Fliegerhorst Büchel', lat: 50.173801, lon: 7.06333 });
    expect(by('ETAR')).toMatchObject({ name: 'Ramstein Air Base', lat: 49.436901, lon: 7.60028, operators: [{ en: 'United States Air Force' }] });
  });
  it('Rostock-Laage (ETNL) gilt, Leck (früher ETNL, 236 km entfernt) nicht', () => {
    expect(by('ETNL')).toMatchObject({ name: 'Rostock-Laage Airport', wikidata: ['Q820223'] });
    expect(skipped.far).toBeGreaterThanOrEqual(1);
  });
  it('aufgelassene Plätze fehlen: Bitburg, Bamberg, Giebelstadt, Griesheim (heute zivil), Coleman (geschlossen), Rhein-Main, Hopsten', () => {
    for (const code of ['EDRB', 'EDQA', 'EDQG', 'DE-0003', 'ETOR', 'EDAF', 'ETNP']) expect(by(code), code).toBeUndefined();
    expect(skipped.noEvidence).toBeGreaterThanOrEqual(4);
    expect(skipped.closed).toBeGreaterThanOrEqual(6);
  });
  it('führt doppelte Wikidata-Einträge desselben Platzes zusammen', () => {
    const base = WD.find((w) => w.qid === 'Q325692')!;
    const twin: WikidataAirbase = { ...base, qid: 'Q999999', labelDe: null, operators: [{ qid: 'Q1', de: 'Test', en: 'Test' }], coords: [{ lat: 54.46, lon: 9.52 }] };
    const r = combineAirbases([base, twin], INDEX);
    expect(r.airfields).toHaveLength(1);
    expect(r.airfields[0]).toMatchObject({ wikidata: ['Q325692', 'Q999999'], nameDe: 'Fliegerhorst Schleswig' });
    expect(r.airfields[0].operators.map((o) => o.qid)).toEqual(['Q56013', 'Q1']);
  });
});

describe('Beleg im Namen', () => {
  it('militärische Namen in mehreren Sprachen, Abkürzungen nur groß', () => {
    const ev = (name: string, country = 'GB', ident = 'XXXX') => militaryEvidence({ name, country, ident });
    expect(ev('RAF Lakenheath')).toBe('name');
    expect(ev('Naval Air Station Pensacola Forrest Sherman Field', 'US')).toBe('name');
    expect(ev('Base Aérienne 113 Saint-Dizier-Robinson', 'FR')).toBe('name');
    expect(ev('JGSDF Camp Asahikawa Airfield', 'JP')).toBe('name');
    expect(ev('Nörvenich Air Base', 'DE', 'ETNN')).toBe('et-prefix');
    expect(ev('Ingolstadt Manching Airport', 'DE', 'ETSI')).toBe('et-prefix');
  });
  it('kein Beleg: zivile Namen, frühere Plätze, Wortteile', () => {
    const ev = (name: string, country = 'GB', ident = 'XXXX') => militaryEvidence({ name, country, ident });
    expect(ev('Dunkeswell Airfield')).toBeNull(); // Schlagwort „RAF Dunkeswell" zählt nicht
    expect(ev('Zarzaitine - In Aménas Airport', 'DZ')).toBeNull(); // „nas" in „Aménas"
    expect(ev('Bitburg Airport', 'DE', 'EDRB')).toBeNull();
    expect(ev('Former RAF Upwood')).toBeNull();
    expect(ev('Coleman Army Air Field (closed)', 'DE', 'ETOR')).toBeNull();
    expect(ev('Tins Airfield')).toBeNull(); // INS nur als eigenes Wort in Großschreibung
  });
});
