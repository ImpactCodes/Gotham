import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import NAMESAKES from '../data/namesakes.json';
import { loadGazetteer, locate } from './index';

beforeAll(loadGazetteer, 30_000);

const brief = (text: string, country?: string) => {
  const r = locate(text, { country });
  return r && `${r.precision}:${r.country}:${r.name}`;
};
const check = (cases: [string, string | null, string?][]) => {
  for (const [text, expected, country] of cases) expect.soft(brief(text, country), text).toBe(expected);
};

describe('locate', () => {
  it('findet eindeutige Orte', () => check([
    ['Sturmflut trifft Husum', 'city:DE:Husum'],
    ['Unfall in Flensburg: Zwei Verletzte', 'city:DE:Flensburg'],
    ['Flensburg: Hafen gesperrt', 'city:DE:Flensburg'],
    ['Brand in Kiel gelöscht', 'city:DE:Kiel'],
    ['POL-KI: 261217.1 Kiel: Zeugen gesucht', 'city:DE:Kiel'],
    ['Explosion in Charkiw', 'city:UA:Charkiw'],
    ['Attack on Kharkiv kills three', 'city:UA:Charkiw'],
    ['Angriff der Huthi-Miliz auf Riad: Wolkenkratzer getroffen', 'city:SA:Riad'],
    ['Protesters gather in São Paulo', 'city:BR:São Paulo'],
    ['Feuer auf Sylt', 'city:DE:Sylt'],
    ['Brand in Muenchen', 'city:DE:München'],
    ['Polizei in Berlin-Mitte im Einsatz', 'city:DE:Berlin'],
    ['Brand in Kiel-Gaarden', 'city:DE:Kiel'],
  ]));
  it('setzt Husum an die Nordsee', () => {
    const r = locate('Sturmflut in Husum')!;
    expect(r.lat).toBeCloseTo(54.486, 2);
    expect(r.lon).toBeCloseTo(9.052, 2);
  });
  it('hält Wörter und Nachnamen nicht für Orte', () => check([
    ['Essen wird teurer', null],
    ['Gemeinsam in Essen und Trinken schwelgen', null],
    ['Das Essen in der Kantine', null],
    ['Weil es regnet, fällt das Spiel aus', null],
    ['Singen macht glücklich', null],
    ['Wissen ist Macht', null],
    ['Daten in Wissen verwandeln', null],
    ['Die Halle brannte nieder', null],
    ['Messe in Halle 3 eröffnet', null],
    ['Kanzler Merz kritisiert Opposition', null],
    ['Friedrich Merz spricht', null],
    ['Haus in Flammen', null],
    ['Mann in Haft', null],
    ['Lincoln Memorial beschädigt', null],
    ['Jordan scores 30 points', null],
    ['Merz in Kiel erwartet', 'city:DE:Kiel'],
    ['Paris Hilton kommt', null],
    ['Hamburger bei McDonald’s teurer', null],
    ['Borussia Dortmund gewinnt', null],
    ['SG Flensburg-Handewitt wirft Frisch Auf Göppingen aus dem Pokal', null],
    ['Regen und Sturm im Norden', null],
    ['Haus in Brand geraten', null],
  ]));
  it('erkennt dieselben Wörter als Ort, wenn der Text es sagt', () => check([
    ['Bombenfund in Essen', 'city:DE:Essen'],
    ['Polizei Essen sucht Zeugen', 'city:DE:Essen'],
    ['Unfall in Leer', 'city:DE:Leer (Ostfriesland)'],
    ['Unfall in Singen', 'city:DE:Singen (Hohentwiel)'],
    ['Feuer in Weil am Rhein', 'city:DE:Weil am Rhein'],
    ['Brand in Wissen (Kreis Altenkirchen)', 'city:DE:Wissen'],
    ['Anschlag in Halle (Saale)', 'city:DE:Halle (Saale)'],
    ['Unfall in Halle (Westf.)', 'city:DE:Halle (Westf.)'],
  ]));
  it('rät bei gleichnamigen Orten nicht', () => check([
    ['Großbrand in Frankfurt', 'country:DE:Deutschland'],
    ['Frankfurt wächst', null],
    ['Großbrand in Frankfurt am Main', 'city:DE:Frankfurt am Main'],
    ['Großbrand in Frankfurt a. M.', 'city:DE:Frankfurt am Main'],
    ['Großbrand in Frankfurt (Oder)', 'city:DE:Frankfurt (Oder)'],
    ['Großbrand in Frankfurt an der Oder', 'city:DE:Frankfurt (Oder)'],
    ['Großbrand in Frankfurt, Brandenburg', 'city:DE:Frankfurt (Oder)'],
    ['Unfall in Neustadt', 'country:DE:Deutschland'],
    ['Unfall in Neustadt in Holstein', 'city:DE:Neustadt in Holstein'],
    ['Unfall in Neustadt an der Weinstraße', 'city:DE:Neustadt an der Weinstraße'],
    ['POL-IZ: 261217.5 Burg (Dithmarschen): 11-Jährige vermisst', 'city:DE:Burg (Dithmarschen)'],
    ['POL-IZ: 261217.3 Wesselburen: Tonnenschwere Baumaschine unzureichend gesichert', 'city:DE:Wesselburen'],
    ['Explosion in Paris', 'city:FR:Paris'],
    ['Tornado in Paris, Texas', 'city:US:Paris'],
    ['Tornado in Paris (Texas)', 'city:US:Paris'],
    ['Explosion in Paris', 'city:US:Paris', 'US'],
    ['Attack in Georgia', null],
  ]));
  it('findet Burg (Dithmarschen) in den üblichen Schreibweisen', () => check([
    ['in Burg (Dithmarschen)', 'city:DE:Burg (Dithmarschen)', 'DE'],
    ['Großbrand in Burg (Dithmarschen)', 'city:DE:Burg (Dithmarschen)'],
    ['POL-IZ: 261217.5 Burg (Dithmarschen) - 11-Jährige vermisst', 'city:DE:Burg (Dithmarschen)'],
    ['Unfall in Burg in Dithmarschen', 'city:DE:Burg (Dithmarschen)'],
    ['Brand in Burg/Dithmarschen', 'city:DE:Burg (Dithmarschen)'],
    ['Unfall in Burg, Kreis Dithmarschen', 'city:DE:Burg (Dithmarschen)'],
    ['Feuer in Burg', 'country:DE:Deutschland'],
  ]));
  it('wählt bei zweimal Schenefeld in Schleswig-Holstein nur mit Hinweis', () => {
    check([
      ['Unfall in Schenefeld', 'region:DE:Schleswig-Holstein'],
      ['Neue Schule in Schenefeld', 'region:DE:Schleswig-Holstein', 'DE'],
      ['POL-IZ: 261217.2 Schenefeld: Einbruch in Wohnhaus', 'region:DE:Schleswig-Holstein'],
      ['Schenefeld feiert Stadtfest', null],
      ['Unfall in Schenefeld (Kreis Steinburg)', 'city:DE:Schenefeld'],
      ['Einbruch in Schenefeld im Kreis Steinburg', 'city:DE:Schenefeld'],
      // Für Schenefeld im Kreis Pinneberg fehlen Koordinaten im Ortsverzeichnis (src/core/data/namesakes.json): nur der Kreis ist sicher
      ['Unfall in Schenefeld (Kreis Pinneberg)', 'region:DE:Pinneberg'],
      ['Kreis Pinneberg: Unfall in Schenefeld', 'region:DE:Pinneberg'],
    ]);
    expect(locate('Unfall in Schenefeld (Kreis Steinburg)')).toMatchObject({ lat: 54.046, lon: 9.481 });
  });
  it('kennt den Kreis jedes Eintrags in namesakes.json', () => {
    const districts = new Set(readFileSync('src/core/data/gazetteer.txt', 'utf8').split('\n').filter((l) => l.startsWith('K\t')).map((l) => l.split('\t')[1]));
    for (const n of NAMESAKES) expect(districts.has(n.district), `${n.name}: Kreis ${n.district}`).toBe(true);
  });
  it('versteht gebeugte Formen', () => check([
    ['Hamburger Hafen bestreikt', 'city:DE:Hamburg'],
    ['Messerangriff in Kieler Innenstadt', 'city:DE:Kiel'],
    ['Münchner Polizei nimmt Mann fest', 'city:DE:München'],
    ['Kiels Innenstadt gesperrt', 'city:DE:Kiel'],
    ['Feuer im Pariser Norden', 'city:FR:Paris'],
    ['Unfall in der Berliner Straße', null],
    ['Wie die Berliner Zeitung berichtet', null],
    ['Streit um das Pariser Abkommen', null],
    ['Im niedersächsischen Husum brennt es', 'city:DE:Husum'],
  ]));
  it('liest Länderadjektive als Beteiligte, nicht als Ort', () => check([
    ['Ukrainische Armee meldet Erfolge', null],
    ['Ukrainische Armee meldet Angriff auf Charkiw', 'city:UA:Charkiw'],
    ['Explosion in ukrainischer Hafenstadt', 'country:UA:Ukraine'],
    ['In der ukrainischen Stadt Sumy', 'city:UA:Sumy'],
    ['US-Präsident trifft Minister', null],
  ]));
  it('liefert Regionen und Länder als solche', () => check([
    ['Erdbeben in der Türkei', 'country:TR:Türkei'],
    ['Streik im Iran', 'country:IR:Iran'],
    ['Waldbrände in Kalifornien', null],
    ['Wildfires in Texas', 'region:US:Texas'],
    ['Hochwasser in Schleswig-Holstein', 'region:DE:Schleswig-Holstein'],
    ['Unfall im Kreis Dithmarschen', 'region:DE:Dithmarschen'],
    ['Luftangriffe im Gazastreifen', 'region:PS:Gazastreifen'],
    ['Airstrikes in Gaza', 'region:PS:Gazastreifen'],
    ['Berlin will Steuern senken', 'country:DE:Deutschland'],
  ]));
  it('ein bloßer Ortsname ist eine Ortssuche, keine Regierung: Prioritätsstädte samt Berlin, Hamburg, Bremen (Stadtdialog, U11b)', () => {
    const priority = ['Flensburg', 'Schleswig', 'Kiel', 'Lübeck', 'Hamburg', 'Bremen', 'Rostock', 'Hannover', 'Berlin', 'Frankfurt am Main', 'Köln', 'Düsseldorf', 'München', 'Stuttgart', 'Leipzig', 'Dresden'];
    check(priority.map((name) => [name, `city:DE:${name}`, 'DE'] as [string, string, string]));
    check([
      ['Berlin', 'city:DE:Berlin'],
      ['Moskau', 'city:RU:Moskau'],
      // im Satz bleibt die Hauptstadt die Regierung
      ['Berlin will Steuern senken', 'country:DE:Deutschland'],
      ['Moskau droht Kiew', null],
    ]);
    const r = locate('Berlin', { country: 'DE' })!;
    expect([r.lat, r.lon].map((v) => Math.round(v * 10) / 10)).toEqual([52.5, 13.4]);
  });
  it('wird bei mehreren Orten gröber oder gibt auf', () => check([
    ['Zug zwischen Hamburg und Kiel', 'country:DE:Deutschland'],
    ['Israel greift Iran an', null],
    ['Moskau droht Kiew', null],
    ['Kiel: Mann aus Hamburg festgenommen', 'city:DE:Kiel'],
  ]));
  it('hält sich an das vorgegebene Land', () => check([
    ['Explosion in Paris', null, 'DE'],
    ['Unfall in Kiel', 'city:DE:Kiel', 'DE'],
  ]));
  it('kommt mit leerem Text zurecht', () => check([['', null], ['   ', null], ['12345 !!', null]]));
  it('wählt nur unter Orten in der vorgegebenen Region (admin1)', () => {
    const within = (text: string, admin1: string | string[], country?: string) => {
      const r = locate(text, { admin1, country });
      return r && `${r.precision}:${r.country}:${r.name}`;
    };
    // Ohne Region gewinnt der größte Namensvetter, mit Region nie ein Ort außerhalb
    expect(brief('Unfall in Buchholz: Zwei Verletzte', 'DE')).toBe('city:DE:Buchholz in der Nordheide');
    expect(within('Unfall in Buchholz: Zwei Verletzte', 'DE.10')).not.toMatch(/Nordheide/);
    expect(within('Unfall in Buchholz: Zwei Verletzte', 'DE.06', 'DE')).toBe('city:DE:Buchholz in der Nordheide');
    expect(within('Brand in Mölln', 'DE.10')).toBe('city:DE:Mölln');
    // Mölln in Mecklenburg-Vorpommern ist klein und hat Namensvettern: kein Ort, aber nie der in Schleswig-Holstein
    const mv = locate('Brand in Mölln', { admin1: 'DE.12' });
    expect(mv?.precision === 'city' ? mv.lon : 13).toBeGreaterThan(12);
    expect(within('Explosion in Paris', 'DE.10')).toBeNull();
    expect(within('Großbrand in Hamburg', 'DE.10')).toBeNull();
    expect(within('Unfall in Leipzig', ['DE.13', 'DE.14', 'DE.15'])).toBe('city:DE:Leipzig');
    expect(within('Hochwasser in Niedersachsen', 'DE.10')).toBeNull();
    expect(within('Hochwasser in Schleswig-Holstein', 'de.10')).toBe('region:DE:Schleswig-Holstein');
    expect(within('Unfall im Kreis Dithmarschen', 'DE.10')).toBe('region:DE:Dithmarschen');
    // Ein eindeutiger Ort außerhalb zählt als zweite Nennung, wird aber nie Ergebnis
    expect(within('Kiel/Hamburg: Streik bei der Bahn', 'DE.10')).toBeNull();
    expect(within('Kiel: Mann aus Hamburg festgenommen', 'DE.10')).toBe('city:DE:Kiel');
    // Leere Angabe heißt keine Einschränkung
    expect(within('Explosion in Paris', [])).toBe('city:FR:Paris');
  });
  it('liest „Ort / Kreis:“ in Dienststellenzeilen', () => check([
    ['POL-IZ: 261217.5 Burg / Dithmarschen: 11-Jährige vermisst', 'city:DE:Burg (Dithmarschen)'],
    ['POL-IZ: 261217.5 Burg/Dithmarschen: 11-Jährige vermisst', 'city:DE:Burg (Dithmarschen)'],
    ['Unfall in Burg / Dithmarschen', 'city:DE:Burg (Dithmarschen)'],
  ]));
});
