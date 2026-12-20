/** AIS-Kodierung: Sonderwerte, Schiffstypen, ETA ohne Jahr, Maße, Tiefgang in Dezimetern, MMSI, IMO, Flaggenstaat; Parser gegen die Proben. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  aisText, cog, decodeEta, dimensions, draught, heading, isMoving, isVesselStation, mmsiOf, navStatus, positionMode, rateOfTurn, shipType, sog,
  stationKind, validImo, validPosition,
} from './ais';
import { flagFromMmsi, MID_COUNT, midOf } from './mid';
import { parseLocations, parseMarine, parsePortLocations, parsePortWatchPorts, parseVesselStatics } from './parse';

const sample = (f: string) => JSON.parse(readFileSync(`docs/research/samples/${f}`, 'utf8'));
const FETCHED = Date.UTC(2026, 11, 17, 20, 58);

describe('Sonderwerte „nicht verfügbar"', () => {
  it('Kurs 360, Vorausrichtung 511, Fahrt 102,3, Drehrate −128 werden null, nie 0', () => {
    expect([cog(360), cog(360.0), cog(359.9), cog(0), cog(-1), cog(null)]).toEqual([null, null, 359.9, 0, null, null]);
    expect([heading(511), heading(360), heading(359), heading(0)]).toEqual([null, null, 359, 0]);
    expect(sog(102.3)).toEqual({ kt: null, atLeast: false });
    expect(sog(102.2)).toEqual({ kt: 102.2, atLeast: true });
    expect(sog(0)).toEqual({ kt: 0, atLeast: false });
    expect(sog(12.34)).toEqual({ kt: 12.3, atLeast: false });
    expect(rateOfTurn(-128)).toBeNull();
    expect(rateOfTurn(0)).toEqual({ degPerMin: 0, direction: null, fast: false });
    expect(rateOfTurn(127)).toEqual({ degPerMin: null, direction: 'right', fast: true });
    expect(rateOfTurn(-127)).toEqual({ degPerMin: null, direction: 'left', fast: true });
    expect(rateOfTurn(8)!.degPerMin).toBeCloseTo((8 / 4.733) ** 2, 1);
    expect(rateOfTurn(-20)!.degPerMin).toBeCloseTo(-((20 / 4.733) ** 2), 1);
  });
  it('Sekundenfeld 60 bis 63 und ungültige Positionen', () => {
    expect([positionMode(7), positionMode(60), positionMode(61), positionMode(62), positionMode(63)]).toEqual(['normal', 'unknown', 'manual', 'dead-reckoning', 'inoperative']);
    expect([validPosition(91, 181), validPosition(0, 0), validPosition(60.1, 24.9), validPosition(null, 24)]).toEqual([false, false, true, false]);
  });
  it('Navigationsstatus 15 heißt nicht definiert', () => {
    expect(navStatus(15)).toBeNull();
    expect(navStatus(5)).toMatchObject({ code: 5, key: 'moored', label: { de: 'Festgemacht' } });
    expect(navStatus(1)!.label.en).toBe('At anchor');
    expect(isMoving(0.2, navStatus(1))).toBe(false);
    expect(isMoving(12, navStatus(0))).toBe(true);
    expect(isMoving(3, navStatus(5))).toBe(false);
    expect(isMoving(null, null)).toBe(false);
  });
  it('Text ohne AIS-Füllzeichen', () => {
    expect([aisText('FINNMAID@@@@@'), aisText('  DE  TRAVEMUNDE '), aisText('@@@@'), aisText(5)]).toEqual(['FINNMAID', 'DE TRAVEMUNDE', null, null]);
  });
});

describe('Schiffstypen', () => {
  it('Kategorien nur so fein, wie der Code es hergibt', () => {
    expect(shipType(70)).toMatchObject({ code: 70, category: 'cargo', hazard: null, label: { de: 'Frachtschiff' } });
    expect(shipType(71)).toMatchObject({ category: 'cargo', hazard: 'A', label: { de: 'Frachtschiff, Gefahrgut Kategorie A' } });
    expect(shipType(84)).toMatchObject({ category: 'tanker', hazard: 'D' });
    expect(shipType(60).category).toBe('passenger');
    expect(shipType(69).label.en).toBe('Passenger ship');
    expect(shipType(30).category).toBe('fishing');
    expect(shipType(36).category).toBe('sailing');
    expect(shipType(37).category).toBe('pleasure');
    expect(shipType(52).category).toBe('tug');
    expect(shipType(55)).toMatchObject({ category: 'special', label: { de: 'Behördenfahrzeug (Strafverfolgung)' } });
    expect(shipType(35).category).toBe('military');
    expect(shipType(45)).toMatchObject({ category: 'hsc', label: { de: 'Hochgeschwindigkeitsfahrzeug (HSC) (reservierter Untertyp)' } });
    expect(shipType(0)).toMatchObject({ code: null, category: 'unknown' });
    expect(shipType(null).category).toBe('unknown');
    expect(shipType(12)).toMatchObject({ code: 12, category: 'other' });
    expect(shipType(150)).toMatchObject({ category: 'unknown' });
  });
});

describe('Maße, Tiefgang, ETA', () => {
  it('Länge A + B, Breite C + D, Obergrenzen als „oder mehr"', () => {
    expect(dimensions(27, 192, 15, 16)).toMatchObject({ lengthM: 219, beamM: 31, lengthAtLeast: false, beamAtLeast: false, toBowM: 27 });
    expect(dimensions(0, 0, 0, 0)).toMatchObject({ lengthM: null, beamM: null, toBowM: null });
    expect(dimensions(0, 85, 0, 14)).toMatchObject({ lengthM: 85, beamM: 14 });
    expect(dimensions(511, 30, 63, 2)).toMatchObject({ lengthM: 541, lengthAtLeast: true, beamM: 65, beamAtLeast: true });
  });
  it('Tiefgang kommt in Dezimetern', () => {
    expect(draught(68)).toEqual({ m: 6.8, atLeast: false });
    expect(draught(0)).toEqual({ m: null, atLeast: false });
    expect(draught(255)).toEqual({ m: 25.5, atLeast: true });
  });
  it('ETA aus dem Bitfeld, Jahr nach dem Meldezeitpunkt ergänzt', () => {
    const ref = Date.UTC(2026, 11, 16, 21, 21);
    expect(decodeEta(822528, ref)).toMatchObject({ at: Date.UTC(2026, 11, 17, 20, 0), month: 12, day: 17, hour: 20, minute: 0, precision: 'minute', yearInferred: true });
    // Januar-ETA im Dezember: nächstes Jahr
    const jan5 = (1 << 16) | (5 << 11) | (8 << 6) | 30;
    expect(decodeEta(jan5, ref)!.at).toBe(Date.UTC(2027, 0, 5, 8, 30));
    // Dezember-ETA im Januar: Vorjahr
    expect(decodeEta(822528, Date.UTC(2027, 0, 3))!.at).toBe(Date.UTC(2026, 11, 17, 20, 0));
    // Stunde 24 und Minute 60: nur Datum bzw. ohne Minute
    expect(decodeEta((12 << 16) | (24 << 11) | (24 << 6) | 60, ref)).toMatchObject({ precision: 'day', hour: null, minute: null, at: Date.UTC(2026, 11, 24) });
    expect(decodeEta((12 << 16) | (24 << 11) | (9 << 6) | 60, ref)).toMatchObject({ precision: 'hour', hour: 9, minute: null });
    // Monat oder Tag 0 und der 31. Februar: nicht verfügbar
    expect(decodeEta((0 << 16) | (5 << 11), ref)).toBeNull();
    expect(decodeEta((3 << 16) | (0 << 11), ref)).toBeNull();
    expect(decodeEta((2 << 16) | (31 << 11), ref)).toBeNull();
    expect(decodeEta(0, ref)).toBeNull();
  });
});

describe('MMSI, IMO, Flaggenstaat', () => {
  it('Art der Funkstelle aus dem Aufbau der MMSI', () => {
    expect([stationKind('230982000'), stationKind('982309999'), stationKind('992301234'), stationKind('970123456'), stationKind('972123456'),
      stationKind('974123456'), stationKind('002301234'), stationKind('023012345'), stationKind('111230123'), stationKind('12345'), stationKind('123456789')])
      .toEqual(['ship', 'aux-craft', 'aton', 'sart', 'mob', 'epirb', 'coast', 'group', 'sar-aircraft', 'invalid', 'invalid']);
    expect(isVesselStation('ship') && isVesselStation('aux-craft') && !isVesselStation('aton')).toBe(true);
    expect([mmsiOf(276861000), mmsiOf('230108270'), mmsiOf(2309820), mmsiOf(1e10), mmsiOf('x')]).toEqual(['276861000', '230108270', '002309820', null, null]);
  });
  it('IMO-Prüfziffer', () => {
    expect([validImo('9319466'), validImo('9979242'), validImo('9196187'), validImo('9319467'), validImo('123'), validImo(null)]).toEqual([true, true, true, false, false, false]);
  });
  it('Flaggenstaat aus der MID, als abgeleitet gekennzeichnet', () => {
    expect(flagFromMmsi('230982000')).toEqual({ mid: '230', iso2: 'FI', name: { de: 'Finnland', en: 'Finland' }, derived: true });
    expect(flagFromMmsi('276861000')?.iso2).toBe('EE');
    expect(flagFromMmsi('538012078')?.iso2).toBe('MH');
    expect(flagFromMmsi('636023939')?.iso2).toBe('LR');
    expect(flagFromMmsi('246457000')?.iso2).toBe('NL');
    expect(flagFromMmsi('211234560')?.name.de).toBe('Deutschland');
    expect(flagFromMmsi('218234560')?.iso2).toBe('DE');
    expect(flagFromMmsi('219000000')?.iso2).toBe('DK');
    expect(flagFromMmsi('306123456')).toMatchObject({ iso2: null, derived: true });
    expect(flagFromMmsi('982111111')).toMatchObject({ mid: '211', iso2: 'DE' });
    expect(flagFromMmsi('200000000')).toBeNull();
    expect(midOf('111230123')).toBe('230');
    expect(MID_COUNT).toBeGreaterThan(280);
  });
});

describe('Parser gegen die Proben', () => {
  it('Digitraffic-Positionen', () => {
    const snap = parseLocations(sample('digitraffic_ais_locations.json'), FETCHED);
    expect(snap.reportedAt).toBe(Date.UTC(2026, 11, 17, 20, 57, 11));
    expect(snap.positions).toHaveLength(3);
    const [a, b, c] = snap.positions;
    expect(a).toMatchObject({ mmsi: '276861000', lat: 59.497252, lon: 24.940857, sogKt: 0, cogDeg: 291, headingDeg: 15, positionAccurate: true, positionMode: 'normal', positionAt: 1797540968117 });
    expect(a.navStatus?.key).toBe('moored');
    expect(b).toMatchObject({ mmsi: '230108270', headingDeg: null, rot: null, positionAccurate: false });
    expect(c).toMatchObject({ mmsi: '538012078', cogDeg: null, sogKt: 0.2, headingDeg: 317 });
    expect(c.navStatus?.key).toBe('anchored');
  });
  it('Digitraffic-Stammdaten', () => {
    const list = parseVesselStatics(sample('digitraffic_ais_vessels.json'));
    expect(list.map((v) => v.name)).toEqual(['FINNMAID', 'AMIS YOUTH', 'WESTBORG']);
    expect(list[0]).toMatchObject({
      mmsi: '230982000', callSign: 'OJMI', imo: '9319466', imoValid: true, destination: 'DE TRAVEMUNDE', draughtM: 6.8, positionFixType: 1,
      shipType: { code: 60, category: 'passenger' }, dimensions: { lengthM: 219, beamM: 31 },
      eta: { at: Date.UTC(2026, 11, 17, 20, 0), yearInferred: true },
    });
    expect(list[1]).toMatchObject({ shipType: { category: 'cargo' }, draughtM: 7.4, dimensions: { lengthM: 199, beamM: 32 }, eta: { at: Date.UTC(2026, 11, 19, 17, 0) } });
    expect(list[2]).toMatchObject({ destination: 'LVRIX', dimensions: { lengthM: 89, beamM: 13 } });
  });
  it('Hafenverzeichnis, PortWatch, Seegang', () => {
    const loc = parsePortLocations(sample('digitraffic_ports.json'));
    expect(loc.locations.map((l) => [l.locode, l.lat])).toEqual([['DEHEI', 49.41667], ['DEHEN', null], ['DEHGE', 54.56667]]);
    const pw = parsePortWatchPorts(sample('portwatch_ports.json'), FETCHED);
    expect(pw.more).toBe(true);
    expect(pw.ports[0]).toMatchObject({
      id: 'imf-portwatch:port1325', name: 'Tsuruga', iso2: 'JP', iso3: 'JPN', locode: 'JPTRG', lat: 35.66719379,
      vesselCount: { total: 529, container: 77, dryBulk: 96, generalCargo: 115, roro: 187, tanker: 54 },
      industries: ['Mineral Products', 'Wood & Wood Products', 'Vegetable Products'], shareImportPct: 0.42,
    });
    const sea = parseMarine(sample('open-meteo_marine.json'), [{ id: 'h', name: { de: 'H', en: 'H' }, lat: 54.2, lon: 7.9 }], FETCHED);
    expect(sea[0]).toMatchObject({ waveHeightM: 0.82, waveDirectionDeg: 270, validAt: Date.UTC(2026, 11, 17, 20, 45), gridLat: 54.208336, intervalSec: 900 });
  });
  it('falsche Struktur ist ein Fehler, leere Listen sind keine', () => {
    expect(() => parseLocations({ features: [] }, FETCHED)).toThrow(/FeatureCollection/);
    expect(parseLocations({ type: 'FeatureCollection', features: [] }, FETCHED).positions).toEqual([]);
    expect(() => parseLocations({ type: 'FeatureCollection', features: [{ properties: { mmsi: 230982000 }, geometry: { type: 'Point', coordinates: [24, 60] } }] }, FETCHED))
      .toThrow(/Meldezeit/);
    expect(() => parseVesselStatics({ vessels: [] })).toThrow();
    expect(parseVesselStatics([])).toEqual([]);
    expect(() => parsePortWatchPorts({ error: { code: 400, message: 'Invalid query' } }, FETCHED)).toThrow(/ArcGIS-Fehler 400/);
    expect(() => parseMarine([{ current: { time: 'x' } }], [], FETCHED)).toThrow(/1 erhalten/);
    expect(() => parsePortLocations({}, )).toThrow(/ssnLocations/);
  });
});
