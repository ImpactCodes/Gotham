import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { airframeOf, classify, isMilitary, isSurface, isUav, UAV_TYPES, uavBasis } from './classify';
import {
  durationMin, faaDayTime, notamPeriod, parseAdsbdbAircraft, parseAdsbdbRoute, parseAdsbLol, parseFaaNas, parseHexdbAircraft, parseHexdbRoute,
  parseMetars, parseOpenSky, parseOurAirports, parseTafs, parseWikidataAirbases,
} from './parse';
import { callsignsForFlightNumber, searchAirlines } from './airlines';
import { altitudeText, flightLevel, flightLevelText, headingText, speedText, verticalRateText } from './units';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const json = (f: string) => JSON.parse(sample(f));
const FETCHED = 1_797_541_005_000;

describe('adsb.lol (adsblol_point.json)', () => {
  const snap = parseAdsbLol(json('adsblol_point.json'), FETCHED);
  const [ryr, ezy, adz] = snap.aircraft;

  it('liest alle Felder aus Anforderung 14 mit Einheit im Namen', () => {
    expect(snap).toMatchObject({ provider: 'adsblol', reportedAt: 1797541004008, total: 3, message: 'No error' });
    expect(ryr).toMatchObject({
      id: 'adsblol:4cae51', hex: '4cae51', callsign: 'RYR560P', registration: 'EI-IJA', typeCode: 'B38M', category: 'A3',
      altBaroFt: 37000, altGeomFt: 36425, gsKt: 497.8, trackDeg: 44.84, baroRateFpm: 0, geomRateFpm: 32, squawk: '5513',
      lat: 54.19672, lon: 8.955311, seenPosSec: 0.444, flightLevel: 370, onGround: false, positionSource: 'adsb_icao', emergency: 'none',
    });
    // Zeitpunkt der Position: Antwortzeit minus seen_pos
    expect(ryr.positionAt).toBe(1797541004008 - 444);
    expect(ryr.fetchedAt).toBe(FETCHED);
    expect(ryr.raw).toMatchObject({ hex: '4cae51', flight: 'RYR560P ' });
  });
  it('ordnet Silhouette, Ebene und Betreiber zu', () => {
    expect([ryr.kind, ryr.group, ryr.airline]).toEqual(['narrow', 'passenger', 'RYR']);
    expect([ezy.kind, ezy.group, ezy.airline]).toEqual(['narrow', 'passenger', 'EZY']);
    expect(adz).toMatchObject({ callsign: 'ADZ6809', flightLevel: 253, baroRateFpm: 2624 });
    expect(snap.aircraft.every((a) => !a.military && a.dbFlags === 0)).toBe(true);
  });
  it('versteht alt_baro "ground"', () => {
    const [a] = parseAdsbLol({ now: FETCHED, ac: [{ hex: 'ABC123', alt_baro: 'ground', alt_geom: 75, gs: 12, lat: 53.6, lon: 9.98, seen_pos: 1 }] }, FETCHED).aircraft;
    expect(a).toMatchObject({ hex: 'abc123', onGround: true, altBaroFt: null, altGeomFt: 75, flightLevel: null, gsKt: 12, positionAt: FETCHED - 1000 });
    // Zeitstempel in Sekunden (readsb-Dateien) werden erkannt
    expect(parseAdsbLol({ now: 1797541004.5, ac: [] }, 1).reportedAt).toBe(1797541004500);
  });
  it('liest dbFlags: militärisch nur nach Kennzeichnung des Anbieters', () => {
    const body = { now: 1, ac: [{ hex: 'ae1234', flight: 'RCH123', dbFlags: 1, lat: 1, lon: 1 }, { hex: '3c0001', dbFlags: 8, lat: 1, lon: 1 }, { hex: '3c0002', flight: 'GAF123', lat: 1, lon: 1 }] };
    const [mil, ladd, unflagged] = parseAdsbLol(body, 1).aircraft;
    expect([mil.military, ladd.military, ladd.ladd, unflagged.military]).toEqual([true, false, true, false]);
    expect([isMilitary(1), isMilitary(3), isMilitary(2), isMilitary(undefined)]).toEqual([true, true, false, false]);
  });
  it('unterscheidet leere Antwort, Fehlermeldung und unbrauchbare Struktur', () => {
    expect(parseAdsbLol({ ac: [], msg: 'No error', now: 5, total: 0 }, 1).aircraft).toEqual([]);
    expect(() => parseAdsbLol({ msg: 'radius exceeds 250 NM' }, 1)).toThrow(/radius exceeds/);
    expect(() => parseAdsbLol('<html></html>', 1)).toThrow();
    expect(() => parseAdsbLol({ ac: [{ flight: 'X' }] }, 1)).toThrow(/ohne Kennung/);
  });
  it('lässt Ziele ohne Position im Bestand, aber ohne Koordinaten', () => {
    const [a] = parseAdsbLol({ now: 1, ac: [{ hex: '3c0003', flight: 'DLH1 ' }] }, 1).aircraft;
    expect([a.lat, a.lon, a.positionAt, a.callsign]).toEqual([null, null, null, 'DLH1']);
  });
});

describe('OpenSky (opensky_states.json)', () => {
  const snap = parseOpenSky(json('opensky_states.json'), FETCHED);
  it('rechnet Meter und m/s in Fuß und Knoten um', () => {
    const bel = snap.aircraft[2];
    expect(bel).toMatchObject({ id: 'opensky:44ce66', callsign: 'BEL3TX', originCountry: 'Belgium', onGround: false, squawk: '7165', positionSource: 'adsb' });
    expect(bel.altBaroFt).toBeCloseTo(9450, 0); // 2880,36 m
    expect(bel.altGeomFt).toBeCloseTo(9375, 0);
    expect(bel.gsKt).toBeCloseTo(278.2, 1); // 143,1 m/s
    expect(bel.baroRateFpm).toBeCloseTo(-1088.6, 0); // -5,53 m/s
    expect(bel.flightLevel).toBe(95);
    expect(bel.positionAt).toBe(1797541008000);
  });
  it('erkennt Bodenmeldungen und alte Positionen', () => {
    const [, parked] = snap.aircraft;
    expect(parked).toMatchObject({ onGround: true, altBaroFt: null, flightLevel: null, seenPosSec: 73 });
  });
  it('states: null ist eine leere Antwort, kein Fehler', () => {
    expect(parseOpenSky({ time: 5, states: null }, 1).aircraft).toEqual([]);
    expect(() => parseOpenSky({ states: [] }, 1)).toThrow();
  });
});

describe('Stammdaten und Routen', () => {
  it('adsbdb Flugzeug', () => {
    expect(parseAdsbdbAircraft(json('adsbdb_aircraft.json'), '3c6444')).toMatchObject({
      hex: '3c6444', registration: 'D-AIBD', typeCode: 'A319', model: 'A319 112', manufacturer: 'Airbus', owner: 'Lufthansa', operatorCode: 'DLH', country: 'DE', sourceId: 'adsbdb',
    });
    expect(parseAdsbdbAircraft({ response: 'unknown aircraft' }, 'x')).toBeNull();
    expect(() => parseAdsbdbAircraft({}, 'x')).toThrow();
  });
  it('adsbdb Route', () => {
    const r = parseAdsbdbRoute(json('adsbdb_callsign.json'), 'DLH400')!;
    expect(r).toMatchObject({ callsign: 'DLH400', callsignIata: 'LH400', airline: { name: 'Lufthansa', icao: 'DLH', iata: 'LH' } });
    expect(r.origin).toMatchObject({ icao: 'EDDF', iata: 'FRA', lat: 50.03333, lon: 8.57056 });
    expect(r.destination).toMatchObject({ icao: 'KJFK', municipality: 'New York' });
    expect(parseAdsbdbRoute({ response: 'unknown callsign' }, 'X')).toBeNull();
  });
  it('hexdb Flugzeug und Route', () => {
    expect(parseHexdbAircraft(json('hexdb_aircraft.json'), '3c6444')).toMatchObject({ registration: 'D-AIBD', typeCode: 'A319', owner: 'Lufthansa', sourceId: 'hexdb' });
    expect(parseHexdbAircraft({ status: '404', error: 'Aircraft not found' }, 'x')).toBeNull();
    const r = parseHexdbRoute({ flight: 'DLH400', route: 'EDDF-KJFK', updatetime: 1791000000 }, 'DLH400')!;
    expect([r.origin?.icao, r.destination?.icao, r.updatedAt]).toEqual(['EDDF', 'KJFK', 1791000000000]);
  });
});

describe('aviationweather.gov', () => {
  it('METAR mit VRB-Wind, Sichtweite in Landmeilen und „6+"', () => {
    const [eddh, eddk] = parseMetars(json('aviationweather_metar.json'));
    expect(eddh).toMatchObject({ station: 'EDDH', flightCategory: 'LIFR', windVariable: true, windDirDeg: null, windKt: 2, qnhHpa: 1012, weather: 'FG', tempC: 2, observedAt: 1797540600000 });
    expect(eddh.visibility).toEqual({ sm: 0.31, plus: false, m: 499 });
    expect(eddh.clouds).toEqual([{ cover: 'OVX', baseFt: 300 }]);
    expect(eddk.visibility).toEqual({ sm: 6, plus: true, m: 9656 });
    expect(eddk).toMatchObject({ windDirDeg: 120, windVariable: false, flightCategory: 'VFR' });
    expect(parseMetars([])).toEqual([]);
    expect(() => parseMetars({ error: 'x' })).toThrow();
  });
  it('TAF mit Perioden', () => {
    const [t] = parseTafs(json('aviationweather_taf.json'));
    expect(t).toMatchObject({ station: 'EDDH', validFrom: 1797530400000, validTo: 1797638400000 });
    expect(t.periods).toHaveLength(5);
    expect(t.periods[2]).toMatchObject({ change: 'TEMPO', probability: 40, weather: 'FG' });
    expect(t.periods[3]).toMatchObject({ change: 'BECMG', becoming: 1797555600000, windDirDeg: 120, windKt: 8 });
  });
});

describe('FAA NAS Status (faa_nas_status.xml)', () => {
  const status = parseFaaNas(sample('faa_nas_status.xml'));
  it('liest Bodenverzögerung, Verspätung und Sperrungen', () => {
    expect(status.updatedAt).toBe(Date.UTC(2026, 11, 17, 20, 56, 37));
    const kinds = status.entries.map((e) => `${e.kind}:${e.arpt}`);
    expect(kinds).toEqual(expect.arrayContaining(['ground-delay:FLL', 'delay:MIA', 'closure:SNA', 'closure:LAX']));
    expect(status.entries.find((e) => e.arpt === 'FLL')).toMatchObject({ reason: 'thunderstorms', avgMin: 216, maxMin: 540 });
    expect(status.entries.find((e) => e.arpt === 'MIA')).toMatchObject({ direction: 'Departure', minMin: 30, maxMin: 44, trend: 'Decreasing' });
    expect(status.entries.find((e) => e.arpt === 'SNA')).toMatchObject({ start: Date.UTC(2026, 11, 16, 7, 30), end: Date.UTC(2026, 11, 18, 14, 15) });
  });
  it('Hilfen für Zeiten und Dauer', () => {
    expect(durationMin('3 hours and 36 minutes')).toBe(216);
    expect(durationMin('44 minutes')).toBe(44);
    expect(notamPeriod('X 2605271826-2705281600')).toEqual({ start: Date.UTC(2026, 4, 27, 18, 26), end: Date.UTC(2027, 4, 28, 16) });
    expect(faaDayTime('Dec 29 at 18:00 UTC.', Date.UTC(2026, 11, 17))).toBe(Date.UTC(2026, 11, 29, 18));
    expect(faaDayTime('Jan 02 at 01:00 UTC.', Date.UTC(2026, 11, 30))).toBe(Date.UTC(2027, 0, 2, 1));
  });
  it('lehnt fremdes XML ab, leere Liste ist gültig', () => {
    expect(parseFaaNas('<AIRPORT_STATUS_INFORMATION><Update_Time>Thu Dec 17 20:56:37 2026 GMT</Update_Time></AIRPORT_STATUS_INFORMATION>').entries).toEqual([]);
    expect(() => parseFaaNas('<rss/>')).toThrow();
  });
});

describe('OurAirports (ourairports_airports_head.csv)', () => {
  it('liest Typ, Lage und Kennungen', () => {
    const list = parseOurAirports(sample('ourairports_airports_head.csv'));
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({ ident: '00A', type: 'heliport', name: 'Total RF Heliport', lat: 40.070985, lon: -74.933689, elevationFt: 11, country: 'US', gps: 'K00A', local: '00A', icao: null });
    expect(() => parseOurAirports('a,b\n1,2')).toThrow(/Spalten/);
  });
});

describe('Einheiten', () => {
  it('Flight Level nur aus der Druckhöhe', () => {
    expect([flightLevel(37000), flightLevel(36992), flightLevel(4550), flightLevel(-200), flightLevel(null)]).toEqual([370, 370, 46, null, null]);
    expect([flightLevelText(370), flightLevelText(45), flightLevelText(null)]).toEqual(['FL370', 'FL045', '–']);
  });
  it('rechnet und benennt Einheiten', () => {
    expect(altitudeText(37000, 'metric')).toMatch(/^11[.,\s]?278 m$/);
    expect(altitudeText(37000, 'nautical')).toMatch(/^37[.,\s]?000 ft$/);
    expect(speedText(100, 'metric')).toBe('185 km/h');
    expect(speedText(100, 'nautical')).toBe('100 kt');
    expect(verticalRateText(2624, 'metric')).toMatch(/^\+13[.,]3 m\/s$/);
    expect(verticalRateText(-500, 'nautical')).toBe('−500 ft/min');
    expect(headingText(44.84)).toBe('045°');
    expect(headingText(359.7)).toBe('000°');
  });
});

describe('adsb.lol /v2/mil (adsblol_mil.json, echte Antwort vom 18.12.2026)', () => {
  const snap = parseAdsbLol(json('adsblol_mil.json'), FETCHED);
  it('liest alle 135 Ziele, alle mit dbFlags 1', () => {
    expect(snap).toMatchObject({ provider: 'adsblol', reportedAt: 1797636211001, total: 135, message: 'No error' });
    expect(snap.aircraft).toHaveLength(135);
    expect(snap.aircraft.every((a) => a.military && (a.dbFlags & 1) === 1)).toBe(true);
  });
  it('Regierungsflugzeug über Berlin, Transporter, Hubschrauber', () => {
    const by = (hex: string) => snap.aircraft.find((a) => a.hex === hex)!;
    expect(by('3f551d')).toMatchObject({ callsign: 'GAF876', typeCode: 'A319', lat: 52.342667, lon: 13.379822, altBaroFt: 1900, trackDeg: 69.31, kind: 'military', group: 'military', uav: false });
    expect(by('ae4f13')).toMatchObject({ callsign: 'RCH3228', typeCode: 'C17', kind: 'military', airframe: 'wide' });
    expect(by('ae2746')).toMatchObject({ callsign: 'LASSO03', typeCode: 'H60', kind: 'helicopter', group: 'military' });
  });
});

describe('Wikidata: Militärflugplätze (wikidata_airbases_de.json, deutscher Teil der echten Antwort)', () => {
  const list = parseWikidataAirbases(json('wikidata_airbases_de.json'));
  const by = (qid: string) => list.find((a) => a.qid === qid)!;
  it('fasst Zeilen je Eintrag zusammen', () => {
    expect(list).toHaveLength(60);
    expect(by('Q325692')).toEqual({
      qid: 'Q325692', icao: ['ETNS'], coords: [{ lat: 54.45935, lon: 9.516363333 }], country: 'DE', labelDe: 'Fliegerhorst Schleswig', labelEn: 'Schleswig Air Base',
      operators: [{ qid: 'Q56013', de: 'Luftwaffe', en: 'German Air Force' }], closed: false,
    });
    expect(by('Q161348')).toMatchObject({ icao: ['ETAR'], operators: [{ en: 'United States Air Force' }], closed: false });
  });
  it('erkennt Auflösung, Schließung und Nutzungszustand', () => {
    expect(by('Q455936').closed).toBe(true); // Rhein-Main Air Base, aufgelöst 2005
    expect(by('Q994759').closed).toBe(true); // Fliegerhorst Hopsten, geschlossen 2006, stillgelegt
    expect(by('Q869908')).toBeUndefined(); // Hahn Air Base: keine ICAO-Kennung in Wikidata
    expect(list.filter((a) => a.closed).length).toBeGreaterThan(5);
  });
  it('Struktur: Fehler ohne results.bindings, leere Liste ist gültig', () => {
    expect(() => parseWikidataAirbases({ head: {} })).toThrow(/results.bindings/);
    expect(parseWikidataAirbases({ results: { bindings: [] } })).toEqual([]);
    expect(parseWikidataAirbases({ results: { bindings: [{ item: { value: 'x' } }, { item: { value: 'http://www.wikidata.org/entity/Q1' }, coord: { value: 'Point(1 2)' } }] } })).toEqual([]);
  });
});

describe('Einordnung', () => {
  it('Silhouette nach Muster, sonst nach Kategorie', () => {
    expect([airframeOf('A388', 'A5'), airframeOf('AT76', null), airframeOf('C172', 'A1'), airframeOf('EC35', null), airframeOf(null, 'A7'), airframeOf(null, 'B1'), airframeOf('ZZZZ', 'A2')])
      .toEqual(['wide', 'turboprop', 'prop', 'helicopter', 'helicopter', 'glider', 'unknown']);
  });
  it('Fracht am Betreiber, Allgemeine Luftfahrt ohne Betreiber-Rufzeichen', () => {
    expect(classify({ typeCode: 'B77L', category: 'A5', callsign: 'FDX5' })).toEqual({ kind: 'cargo', airframe: 'wide', group: 'cargo', airline: 'FDX' });
    expect(classify({ typeCode: 'C172', category: 'A1', callsign: 'DEABC' })).toMatchObject({ kind: 'prop', group: 'ga', airline: null });
    expect(classify({ typeCode: 'EC45', category: 'A7', callsign: 'CHX17' })).toMatchObject({ kind: 'helicopter', group: 'helicopter' });
    expect(classify({ typeCode: null, category: 'B2', callsign: null })).toMatchObject({ group: 'other' });
  });
  it('Militär nur mit dbFlags Bit 1: Kampfjet-Silhouette, Hubschrauber bleiben Hubschrauber (AIR2)', () => {
    expect(classify({ typeCode: 'C17', category: 'A5', callsign: 'RCH429', dbFlags: 1 })).toEqual({ kind: 'military', airframe: 'wide', group: 'military', airline: 'RCH' });
    expect(classify({ typeCode: 'H60', category: 'A7', callsign: 'LASSO03', dbFlags: 1 })).toMatchObject({ kind: 'helicopter', group: 'military' });
    expect(classify({ typeCode: 'A319', category: 'A3', callsign: 'GAF876', dbFlags: 3 })).toMatchObject({ kind: 'military', group: 'military' });
    // ohne Kennzeichnung zivil, auch mit militärisch klingendem Rufzeichen
    expect(classify({ typeCode: 'A319', category: 'A3', callsign: 'GAF876', dbFlags: 2 })).toMatchObject({ group: 'passenger' });
  });
  it('Drohnen: Emitterkategorie B6 oder Drohnenmuster nach ICAO Doc 8643, nicht der bemannte Q-5 (AIR2)', () => {
    expect(classify({ typeCode: null, category: 'B6', callsign: null })).toMatchObject({ kind: 'drone', group: 'drone' });
    expect(classify({ typeCode: 'Q4', category: 'A3', callsign: 'FORTE10', dbFlags: 1 })).toMatchObject({ kind: 'drone', group: 'military' });
    expect(classify({ typeCode: 'Q9', category: null, callsign: null })).toMatchObject({ kind: 'drone', group: 'drone' });
    expect(classify({ typeCode: 'Q5', category: 'A3', callsign: null })).toMatchObject({ group: 'ga' });
    expect([...UAV_TYPES].sort()).toEqual(['AKNC', 'ANKA', 'BTB2', 'BTB3', 'FLCO', 'HRM9', 'HRON', 'KZLA', 'Q1', 'Q25', 'Q28', 'Q4', 'Q58', 'Q9']);
    expect(isUav({ category: 'b6', typeCode: null })).toBe(true);
    expect(uavBasis({ category: 'B6', typeCode: 'q9' })?.de).toBe('Unbemannt (Emitterkategorie B6, Muster Q9 laut ICAO Doc 8643).');
    expect(uavBasis({ category: 'A3', typeCode: 'A320' })).toBeNull();
  });
  it('Bodenstationen (Muster TWR, Kategorie C0) und Bodenfahrzeuge sind keine Luftfahrzeuge', () => {
    expect([isSurface('C0', 'TWR'), isSurface('C3', null), isSurface('C0', null), isSurface('A3', 'A320'), isSurface(null, 'twr')]).toEqual([true, true, false, false, true]);
  });
  it('Flugnummer und Betreiber finden', () => {
    expect(callsignsForFlightNumber('LH 400')).toEqual(expect.arrayContaining(['DLH400', 'GEC400']));
    expect(callsignsForFlightNumber('U2 1234')).toEqual(['EZY1234']);
    expect(searchAirlines('lufthansa').map((a) => a.icao)).toEqual(expect.arrayContaining(['DLH', 'CLH', 'GEC']));
  });
});
