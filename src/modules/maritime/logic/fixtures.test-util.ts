/**
 * Testdaten: die Digitraffic-Proben, ergänzt um erfundene Testschiffe, damit Positionen und Stammdaten zusammenpassen
 * (die drei Proben-Positionen und die drei Proben-Stammdaten haben verschiedene MMSI). Nur für Tests.
 */
import { readFileSync } from 'node:fs';

export const sample = (f: string) => JSON.parse(readFileSync(`docs/research/samples/${f}`, 'utf8'));
/** eine Minute nach `dataUpdatedTime` der Probe */
export const NOW = Date.UTC(2026, 11, 17, 20, 58, 11);

export const LOCATIONS = sample('digitraffic_ais_locations.json');
export const STATICS = sample('digitraffic_ais_vessels.json');

const point = (mmsi: number, lon: number, lat: number, p: Record<string, unknown>) => ({
  mmsi, type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] },
  properties: { mmsi, sog: 0, cog: 360, navStat: 15, rot: -128, posAcc: true, raim: false, heading: 511, timestamp: 30, timestampExternal: NOW - 30_000, ...p },
});
const vessel = (mmsi: number, name: string, shipType: number, extra: Record<string, unknown> = {}) => ({
  callSign: '', destination: '', draught: 0, eta: 0, imo: 0, mmsi, name, posType: 1, referencePointA: 0, referencePointB: 0, referencePointC: 0,
  referencePointD: 0, shipType, timestamp: NOW - 3_600_000, ...extra,
});

/** Testschiffe (erfunden) zu den Stammdaten der Probe sowie Sonderfälle */
export const EXTRA_POSITIONS = [
  point(230982000, 24.95, 60.1, { sog: 18.5, cog: 200, heading: 199, navStat: 0, timestampExternal: NOW - 30_000 }),   // FINNMAID, Passagier, in Fahrt
  point(636023939, 26.9, 60.3, { sog: 11.2, cog: 85, heading: 86, navStat: 0, timestampExternal: NOW - 45_000 }),      // AMIS YOUTH, Fracht
  point(246457000, 22.9, 59.7, { sog: 102.3, cog: 360, heading: 511, navStat: 15, timestampExternal: NOW - 200_000 }), // WESTBORG, Fracht, ohne Bewegungsdaten
  point(211999001, 25.0, 60.0, { sog: 12, cog: 90, navStat: 0, timestampExternal: NOW - 10_000 }),                    // Militär (Typ 35)
  point(230999002, 25.2, 60.05, { sog: 9.5, cog: 120, navStat: 0, timestampExternal: NOW - 20_000 }),                  // Tanker
  point(230999003, 24.8, 60.08, { sog: 5, cog: 45, navStat: 8, timestampExternal: NOW - 15_000 }),                     // Sportboot unter Segel
  point(230999004, 24.7, 60.0, { sog: 7, cog: 300, navStat: 7, timestampExternal: NOW - 25_000 }),                     // Fischer
  point(230999005, 25.1, 60.12, { sog: 6, cog: 10, navStat: 0, timestampExternal: NOW - 2_400_000 }),                  // in Fahrt, 40 min alt: fällt weg
  point(992301234, 24.9, 60.1, {}),                                                                                     // Seezeichen (AtoN)
  point(230999006, 181, 91, { timestampExternal: NOW - 5_000 }),                                                        // Position nicht verfügbar
];
export const EXTRA_STATICS = [
  vessel(211999001, 'TEST NAVY', 35),
  vessel(230999002, 'TEST TANKER', 81, { draught: 255, referencePointA: 511, referencePointB: 20, referencePointC: 20, referencePointD: 20 }),
  vessel(230999003, 'TEST SAIL', 37),
  vessel(230999004, 'TEST FISH', 30),
];

export const ALL_LOCATIONS = { ...LOCATIONS, features: [...LOCATIONS.features, ...EXTRA_POSITIONS] };
export const ALL_STATICS = [...STATICS, ...EXTRA_STATICS];
